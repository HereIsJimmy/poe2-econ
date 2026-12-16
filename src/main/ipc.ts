import { ipcMain, shell, type App } from 'electron'
import { join } from 'node:path'
import { IPC } from '@shared/ipc'
import { leaguesUrl } from '@shared/urls'
import { isLeagues } from '@shared/validate'
import type { League, LeaguesResult, OpenEnvironmentsResult, ResolvedEnvironment, ResolveRequest } from '@shared/types'
import { ensureEnvironmentsFile, loadEnvironments } from './environments'
import { NinjaClient } from './ninja/client'
import { resolveEnvironmentData } from './resolveService'
import { SettingsStore } from './settings'
import { userAgentFor } from './userAgent'

export interface IpcDeps {
  app: App
  onRendered: () => void
}

export function registerIpc({ app, onRendered }: IpcDeps): void {
  const userData = app.getPath('userData')
  const settings = new SettingsStore(join(userData, 'settings.json'))
  const environmentsFile = join(userData, 'environments.json')
  const client = new NinjaClient({
    cacheDir: join(userData, 'ninja-cache'),
    userAgent: () => userAgentFor(app.getVersion(), settings.get().contact)
  })

  ipcMain.handle(IPC.getLeagues, async (): Promise<LeaguesResult> => {
    const res = await client.get<League[]>(leaguesUrl(), { validate: isLeagues })
    const leagues = Array.isArray(res.body)
      ? res.body.filter((l) => l && typeof l.id === 'string').map((l) => ({ id: l.id, name: l.name ?? l.id }))
      : []
    return { leagues, fetchedAt: new Date(res.fetchedAt).toISOString(), stale: res.stale, error: res.error }
  })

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
