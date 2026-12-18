import { ipcMain, shell, type App, type BrowserWindow, type IpcMainEvent } from 'electron'
import { join } from 'node:path'
import { IPC } from '@shared/ipc'
import type {
  Environment,
  EnvironmentsResult,
  LeaguesResult,
  LinkPanelRect,
  LinkPanelState,
  OpenEnvironmentsResult,
  ResolvedEnvironment,
  ResolveRequest
} from '@shared/types'
import { NinjaClient } from '@shared/ninja/client'
import { environmentFromItems } from '@shared/customEnvironments'
import { getLeaguesResult, resolveEnvironmentData } from '@shared/resolveService'
import { userAgentFor } from '@shared/userAgent'
import { ensureEnvironmentsFile, loadEnvironments, readEnvironmentsText, saveEnvironmentsText } from './environments'
import { FsCacheStore } from './ninja/fsCacheStore'
import { createLinkPanel, type LinkPanel } from './linkPanel'
import { parseOpenRequest } from './linkPanelPolicy'
import { SettingsStore } from './settings'

const MAX_ENVIRONMENTS_TEXT = 1_000_000

// One link panel per window, found by the sender of each message (windows are recreated on macOS `activate`).
const linkPanels = new Map<number, LinkPanel>()

/** Creates the link panel of `win` and routes that window's panel messages to it. */
export function attachLinkPanel(win: BrowserWindow): LinkPanel {
  const panel = createLinkPanel(win)
  const id = win.webContents.id
  linkPanels.set(id, panel)
  win.on('closed', () => linkPanels.delete(id))
  return panel
}

/** The panel of the window that sent `event`, only when it came from that window's own top-level page. */
function panelFor(event: IpcMainEvent): LinkPanel | null {
  const panel = linkPanels.get(event.sender.id)
  if (!panel || event.senderFrame !== event.sender.mainFrame) return null
  return panel
}

function isFiniteRect(raw: unknown): raw is LinkPanelRect {
  if (!raw || typeof raw !== 'object') return false
  const r = raw as Record<string, unknown>
  return ['x', 'y', 'width', 'height'].every((k) => typeof r[k] === 'number' && Number.isFinite(r[k]))
}

function registerLinkPanelIpc(): void {
  ipcMain.on(IPC.linkPanelOpen, (e, raw: unknown) => {
    const panel = panelFor(e)
    if (!panel) return
    const req = parseOpenRequest(raw)
    if (req) {
      panel.open(req)
    } else {
      // Tell the renderer, which already shows the panel as loading.
      panel.close()
      e.sender.send(IPC.linkPanelState, { open: false } satisfies LinkPanelState)
    }
  })
  ipcMain.on(IPC.linkPanelClose, (e) => panelFor(e)?.close())
  ipcMain.on(IPC.linkPanelSetBounds, (e, raw: unknown) => {
    if (raw !== null && !isFiniteRect(raw)) return
    panelFor(e)?.setBounds(raw)
  })
  ipcMain.on(IPC.linkPanelBack, (e) => panelFor(e)?.back())
  ipcMain.on(IPC.linkPanelOpenExternal, (e) => panelFor(e)?.openExternal())
}

export interface IpcDeps {
  app: App
  onRendered: () => void
}

export function registerIpc({ app, onRendered }: IpcDeps): void {
  const userData = app.getPath('userData')
  const settings = new SettingsStore(join(userData, 'settings.json'))
  const environmentsFile = join(userData, 'environments.json')
  const client = new NinjaClient({
    store: new FsCacheStore(join(userData, 'ninja-cache')),
    userAgent: () => userAgentFor(app.getVersion(), settings.get().contact)
  })

  ipcMain.handle(IPC.getLeagues, (): Promise<LeaguesResult> => getLeaguesResult(client))

  ipcMain.handle(IPC.getSettings, () => settings.get())
  ipcMain.handle(IPC.updateSettings, (_e, patch: unknown) => settings.update(patch))
  ipcMain.handle(IPC.listEnvironments, () => loadEnvironments(environmentsFile))

  ipcMain.handle(IPC.resolveEnvironment, async (_e, req: ResolveRequest): Promise<ResolvedEnvironment> => {
    if (!req || typeof req.envId !== 'string' || typeof req.league !== 'string' || !req.league)
      throw new Error('Invalid resolve request')
    let env: Environment | undefined
    if (req.items !== undefined) {
      // A user-made environment: built from built-in item type keys only.
      const r = environmentFromItems(req.envId, req.items)
      if (!r.env) throw new Error(`Invalid environment: ${r.error}`)
      env = r.env
    } else {
      env = loadEnvironments(environmentsFile).environments.find((e) => e.id === req.envId)
      if (!env) throw new Error(`Unknown category "${req.envId}"`)
    }
    return resolveEnvironmentData(client, env, req.league, req.force === true)
  })

  ipcMain.handle(IPC.readEnvironmentsText, () => readEnvironmentsText(environmentsFile))
  ipcMain.handle(IPC.saveEnvironmentsText, (_e, text: unknown): EnvironmentsResult => {
    if (typeof text !== 'string' || text.length > MAX_ENVIRONMENTS_TEXT) throw new Error('Invalid categories text')
    return saveEnvironmentsText(environmentsFile, text)
  })

  ipcMain.handle(IPC.openEnvironmentsFile, async (): Promise<OpenEnvironmentsResult> => {
    try {
      ensureEnvironmentsFile(environmentsFile)
    } catch (e) {
      return { path: environmentsFile, error: (e as Error).message }
    }
    const error = await shell.openPath(environmentsFile)
    return { path: environmentsFile, ...(error ? { error } : {}) }
  })

  ipcMain.on(IPC.notifyRendered, () => onRendered())
  registerLinkPanelIpc()
}
