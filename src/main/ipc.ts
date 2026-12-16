import { ipcMain, shell, type App } from 'electron'
import { join } from 'node:path'
import { IPC } from '@shared/ipc'
import type {
  EnvironmentsResult,
  LeaguesResult,
  OpenEnvironmentsResult,
  ResolvedEnvironment,
  ResolveRequest
} from '@shared/types'
import { NinjaClient } from '@shared/ninja/client'
import { getLeaguesResult, resolveEnvironmentData } from '@shared/resolveService'
import { userAgentFor } from '@shared/userAgent'
import { ensureEnvironmentsFile, loadEnvironments, readEnvironmentsText, saveEnvironmentsText } from './environments'
import { FsCacheStore } from './ninja/fsCacheStore'
import { SettingsStore } from './settings'

const MAX_ENVIRONMENTS_TEXT = 1_000_000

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
    const env = loadEnvironments(environmentsFile).environments.find((e) => e.id === req.envId)
    if (!env) throw new Error(`Unknown environment "${req.envId}"`)
    return resolveEnvironmentData(client, env, req.league, req.force === true)
  })

  ipcMain.handle(IPC.readEnvironmentsText, () => readEnvironmentsText(environmentsFile))
  ipcMain.handle(IPC.saveEnvironmentsText, (_e, text: unknown): EnvironmentsResult => {
    if (typeof text !== 'string' || text.length > MAX_ENVIRONMENTS_TEXT) throw new Error('Invalid environments text')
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
}
