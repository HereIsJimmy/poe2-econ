import { app, BrowserWindow, session, shell } from 'electron'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { IPC } from '@shared/ipc'
import type { LinkPanelRequest } from '@shared/types'
import { attachLinkPanel, registerIpc } from './ipc'
import type { LinkPanel } from './linkPanel'
import { isAllowedPanelUrl, isChallengeTitle, isChallengeUrl, parseOpenRequest } from './linkPanelPolicy'

// Throwaway profile for test runs. Must be set before the app is ready.
if (process.env.POE2ECON_USER_DATA) app.setPath('userData', process.env.POE2ECON_USER_DATA)

const screenshotPath = process.env.POE2ECON_SCREENSHOT || null
// POE2ECON_SMOKE_PANEL="wiki|Preserved Jawbone": open the link panel on that item before the screenshot.
const smokePanel = parseSmokePanel(process.env.POE2ECON_SMOKE_PANEL)
const SCREENSHOT_FALLBACK_MS = smokePanel ? 45_000 : 25_000
const SMOKE_PANEL_LOAD_TIMEOUT_MS = 30_000
const SMOKE_PANEL_SETTLE_MS = 1_500
const devUrl = process.env.ELECTRON_RENDERER_URL

let mainWindow: BrowserWindow | null = null
let mainPanel: LinkPanel | null = null
let screenshotTaken = false
let smokeStarted = false

function parseSmokePanel(raw: string | undefined): LinkPanelRequest | null {
  if (!raw) return null
  const bar = raw.indexOf('|')
  return bar < 0 ? null : parseOpenRequest({ site: raw.slice(0, bar), name: raw.slice(bar + 1) })
}

/**
 * Resolves once the panel's page finished loading a real page (not the wiki's bot check) and stayed quiet for a while
 * (the bot check reloads the same URL once it is solved), or after the timeout.
 */
function waitForPanelPage(panel: LinkPanel): Promise<void> {
  return new Promise((resolve) => {
    const wc = panel.webContents
    let settle: ReturnType<typeof setTimeout> | undefined
    const done = (): void => {
      clearTimeout(timer)
      clearTimeout(settle)
      if (!wc.isDestroyed()) {
        wc.off('did-stop-loading', stopped)
        wc.off('did-start-loading', started)
      }
      resolve()
    }
    const started = (): void => clearTimeout(settle)
    // The bot check is served at the requested URL: the URL alone cannot tell it from the page, its title can.
    const onRealPage = (): boolean => {
      const url = wc.getURL()
      return isAllowedPanelUrl(url) && !isChallengeUrl(url) && !isChallengeTitle(wc.getTitle())
    }
    const stopped = (): void => {
      clearTimeout(settle)
      if (onRealPage()) settle = setTimeout(() => (onRealPage() ? done() : undefined), SMOKE_PANEL_SETTLE_MS)
    }
    const timer = setTimeout(() => {
      console.error('[smoke] the link panel page did not finish loading in time')
      done()
    }, SMOKE_PANEL_LOAD_TIMEOUT_MS)
    wc.on('did-stop-loading', stopped)
    wc.on('did-start-loading', started)
  })
}

/** Opens the panel as a click would (through the renderer), then waits for its page. */
async function runSmokePanel(win: BrowserWindow, panel: LinkPanel, req: LinkPanelRequest): Promise<void> {
  const loaded = waitForPanelPage(panel)
  win.webContents.send(IPC.linkPanelSmokeOpen, req)
  await loaded
}

async function onRendered(): Promise<void> {
  if (screenshotPath && smokePanel && mainWindow && mainPanel && !smokeStarted && !screenshotTaken) {
    smokeStarted = true
    await runSmokePanel(mainWindow, mainPanel, smokePanel)
  }
  await takeScreenshot()
}

async function takeScreenshot(): Promise<void> {
  if (!screenshotPath || screenshotTaken) return
  screenshotTaken = true
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      const image = await mainWindow.webContents.capturePage()
      await writeFile(screenshotPath, image.toPNG())
      console.log(`[smoke] screenshot written to ${screenshotPath}`)
      if (smokePanel && mainPanel && !mainPanel.webContents.isDestroyed()) {
        const panelPath = screenshotPath.replace(/\.png$/i, '') + '-panel.png'
        const panelImage = await mainPanel.webContents.capturePage()
        await writeFile(panelPath, panelImage.toPNG())
        console.log(`[smoke] link panel screenshot written to ${panelPath}`)
      }
    }
  } catch (e) {
    console.error(`[smoke] screenshot failed: ${(e as Error).message}`)
    process.exitCode = 1
  }
  app.quit()
}

function isDevOrigin(url: string): boolean {
  if (!devUrl) return false
  try {
    return new URL(url).origin === new URL(devUrl).origin
  } catch {
    return false
  }
}

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    show: false,
    backgroundColor: '#14110f',
    title: 'poe2-econ',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  mainWindow = win
  const panel = attachLinkPanel(win)
  mainPanel = panel
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null
    if (mainPanel === panel) mainPanel = null
  })
  win.once('ready-to-show', () => win.show())

  // External https links open in the default browser; the app never opens child windows.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })
  // Block in-app navigation away from the app (only the dev server origin is allowed while developing).
  win.webContents.on('will-navigate', (event, url) => {
    if (isDevOrigin(url)) return
    event.preventDefault()
    if (url.startsWith('https://')) void shell.openExternal(url)
  })

  if (devUrl) void win.loadURL(devUrl)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock && !screenshotPath) {
  app.quit()
} else {
  app.whenReady().then(() => {
    // The app needs no web permissions (camera, geolocation, notifications...).
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
    session.defaultSession.setPermissionCheckHandler(() => false)
    // The app never downloads anything (the link panel's own session denies them too).
    session.defaultSession.on('will-download', (event) => event.preventDefault())
    registerIpc({ app, onRendered: () => void onRendered() })
    createWindow()
    if (screenshotPath) setTimeout(() => void takeScreenshot(), SCREENSHOT_FALLBACK_MS)
    app.on('second-instance', () => {
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore()
        mainWindow.focus()
      }
    })
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
