import type {
  EnvironmentsResult,
  LeaguesResult,
  OpenEnvironmentsResult,
  ResolvedEnvironment,
  ResolveRequest,
  Settings
} from './types'

export const IPC = {
  getLeagues: 'ninja:get-leagues',
  getSettings: 'settings:get',
  updateSettings: 'settings:update',
  listEnvironments: 'environments:list',
  resolveEnvironment: 'environments:resolve',
  openEnvironmentsFile: 'environments:open-file',
  notifyRendered: 'app:rendered'
} as const

/** The API the preload exposes as `window.api`. */
export interface Api {
  getLeagues(): Promise<LeaguesResult>
  getSettings(): Promise<Settings>
  updateSettings(patch: Partial<Settings>): Promise<Settings>
  listEnvironments(): Promise<EnvironmentsResult>
  resolveEnvironment(req: ResolveRequest): Promise<ResolvedEnvironment>
  openEnvironmentsFile(): Promise<OpenEnvironmentsResult>
  /** Tells the main process the first environment is on screen (used by the smoke-screenshot mode). */
  notifyRendered(): void
}
