import { shell, session, WebContentsView, type BrowserWindow, type Session, type WebContents } from 'electron'
import { IPC } from '@shared/ipc'
import type { LinkPanelRect, LinkPanelRequest, LinkPanelState } from '@shared/types'
import {
  boundsFromAnchors,
  externalUrlFor,
  GestureGate,
  isAllowedPanelUrl,
  isChallengeTitle,
  panelUrlFor,
  toAnchors,
  type PanelAnchors
} from './linkPanelPolicy'

const PARTITION = 'persist:links'
const PANEL_BACKGROUND = '#14110f'

/** The panel's own session (cookies of the wiki bot check, PoE2DB consent...) is locked down once. */
const hardened = new WeakSet<Session>()
function hardenSession(ses: Session): void {
  if (hardened.has(ses)) return
  hardened.add(ses)
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
  ses.setPermissionCheckHandler(() => false)
  ses.on('will-download', (event) => event.preventDefault())
}

export interface LinkPanel {
  /** The embedded page (the smoke test waits for it and screenshots it). */
  readonly webContents: WebContents
  open(req: LinkPanelRequest): void
  close(): void
  setBounds(rect: LinkPanelRect | null): void
  back(): void
  openExternal(): void
}

/** A link panel bound to `win`: a native view over the right part of the window, driven by the renderer's layout. */
export function createLinkPanel(win: BrowserWindow): LinkPanel {
  hardenSession(session.fromPartition(PARTITION))

  const view = new WebContentsView({
    webPreferences: {
      partition: PARTITION,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      safeDialogs: true
    }
  })
  view.setBackgroundColor(PANEL_BACKGROUND)
  view.setVisible(false)
  win.contentView.addChildView(view)

  const wc = view.webContents
  const gate = new GestureGate()
  let isOpen = false
  let request: LinkPanelRequest | null = null
  let requested = ''
  // Each open starts with an empty history, so Back never returns to the previously shown item. Until it is cleared
  // (first committed page or load failure), Back is reported as unavailable and ignored.
  let clearHistoryPending = false
  // The wiki's bot check was shown during this open: the reload that follows its solution may add a Back entry.
  let challengeSeen = false
  let anchors: PanelAnchors | null = null

  function currentUrl(): string | undefined {
    if (wc.isDestroyed()) return undefined
    const url = wc.getURL()
    return url && url !== 'about:blank' ? url : undefined
  }

  function push(state: LinkPanelState): void {
    if (win.isDestroyed() || win.webContents.isDestroyed()) return
    win.webContents.send(IPC.linkPanelState, state)
  }

  function pushState(): void {
    if (!isOpen || !request || wc.isDestroyed()) return
    const url = currentUrl()
    const title = wc.getTitle()
    push({
      open: true,
      site: request.site,
      ...(url ? { url } : {}),
      ...(title ? { title } : {}),
      loading: wc.isLoading(),
      canGoBack: !clearHistoryPending && wc.navigationHistory.canGoBack()
    })
  }

  function openExternalChecked(url: string, gated: boolean): void {
    if (!url.startsWith('https://')) return
    if (gated && !gate.allowExternal(Date.now())) return
    void shell.openExternal(url)
  }

  function applyBounds(): void {
    if (wc.isDestroyed()) return
    const [width, height] = win.getContentSize()
    const bounds = anchors ? boundsFromAnchors(anchors, { width, height }) : null
    if (!bounds) {
      view.setVisible(false)
      return
    }
    view.setBounds(bounds)
    view.setVisible(isOpen)
  }

  function close(): void {
    view.setVisible(false)
    if (!isOpen) return
    isOpen = false
    request = null
    requested = ''
    clearHistoryPending = false
    challengeSeen = false
    anchors = null
    if (!wc.isDestroyed()) {
      // stops audio / video of the page that was shown
      void wc.loadURL('about:blank').catch(() => {
        /* superseded by an open() right away */
      })
    }
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.focus()
    push({ open: false })
  }

  function back(): void {
    if (isOpen && !clearHistoryPending && !wc.isDestroyed() && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack()
  }

  // ---- what the embedded page may do ----

  wc.on('input-event', (_e, input) => {
    if (input.type === 'mouseDown' || input.type === 'mouseUp' || input.type === 'keyDown' || input.type === 'rawKeyDown')
      gate.noteInput(Date.now())
  })

  // An unload prompt must never keep close() / open() from navigating away.
  wc.on('will-prevent-unload', (e) => e.preventDefault())

  // Links that want a new window: the system browser, but only right after a real click or key press.
  wc.setWindowOpenHandler(({ url }) => {
    openExternalChecked(url, true)
    return { action: 'deny' }
  })

  // Main-frame navigations stay inside the wiki / PoE2DB. Sub-frames are not restricted: PoE2DB's consent
  // dialog and ads live in iframes of other hosts.
  const guardNavigation = (details: { url: string; isMainFrame: boolean; preventDefault: () => void }): void => {
    if (!details.isMainFrame || isAllowedPanelUrl(details.url)) return
    details.preventDefault()
    openExternalChecked(details.url, true)
  }
  wc.on('will-navigate', guardNavigation)
  wc.on('will-redirect', guardNavigation)

  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return
    gate.noteInput(Date.now())
    const plain = !input.control && !input.meta && !input.alt && !input.shift
    if (plain && !input.isAutoRepeat && input.key === 'Escape') {
      event.preventDefault()
      close()
    } else if (((input.control || input.meta) && input.code === 'KeyR') || input.key === 'F5' || input.code === 'F5') {
      // Never let a reload shortcut reach the app's own menu: reload the page only.
      event.preventDefault()
      if (!input.isAutoRepeat && isOpen) wc.reload()
    } else if (input.alt && !input.control && !input.meta && input.key === 'ArrowLeft') {
      event.preventDefault()
      back()
    }
  })

  win.on('app-command', (_e, command) => {
    if (command === 'browser-backward' && isOpen) back()
  })

  // ---- state for the renderer ----

  wc.on('did-start-loading', pushState)
  wc.on('did-stop-loading', pushState)
  wc.on('did-navigate-in-page', pushState)
  wc.on('page-title-updated', pushState)
  // The first committed page of an open (the wiki's bot check is served at the requested URL, so it counts) is where Back
  // stops. A solved bot check reloads the page: when that adds an entry, the page that showed the challenge title is cleared too.
  wc.on('did-navigate', (_e, url) => {
    if (isOpen && url !== 'about:blank' && (clearHistoryPending || challengeSeen)) {
      clearHistoryPending = false
      challengeSeen = false
      wc.navigationHistory.clear()
    }
    pushState()
  })
  // Error pages commit no did-navigate. An aborted load (-3) is a newer navigation replacing this one: that one reports itself.
  wc.on('did-fail-load', (_e, errorCode, _description, _url, isMainFrame) => {
    if (!isMainFrame || !isOpen || errorCode === -3) return
    if (clearHistoryPending) {
      clearHistoryPending = false
      wc.navigationHistory.clear()
    }
    pushState()
  })
  wc.on('page-title-updated', (_e, title) => {
    // Only the bot check that opens the panel: a later one (a click inside the wiki) must keep the page before it in Back.
    if (isOpen && isChallengeTitle(title) && !wc.navigationHistory.canGoBack()) challengeSeen = true
  })
  wc.on('render-process-gone', () => close())

  // ---- window lifecycle ----

  win.on('resize', applyBounds)
  // The app's own page going away (a committed reload / navigation, a crash) leaves no renderer to drive the panel.
  win.webContents.on('did-navigate', () => close())
  win.webContents.on('render-process-gone', () => close())
  win.on('closed', () => {
    if (!wc.isDestroyed()) wc.close()
  })

  return {
    webContents: wc,

    open(req) {
      request = req
      requested = panelUrlFor(req)
      isOpen = true
      clearHistoryPending = true
      challengeSeen = false
      void wc.loadURL(requested).catch(() => {
        /* aborted by a newer navigation, or the page failed to load: did-stop-loading still reports it */
      })
      pushState()
    },

    close,

    setBounds(rect) {
      if (!rect) {
        anchors = null
      } else {
        const [width, height] = win.getContentSize()
        anchors = toAnchors(rect, win.webContents.getZoomFactor(), { width, height })
      }
      applyBounds()
    },

    back,

    openExternal() {
      if (!isOpen) return
      const url = externalUrlFor(currentUrl(), requested)
      if (isAllowedPanelUrl(url)) openExternalChecked(url, false)
    }
  }
}
