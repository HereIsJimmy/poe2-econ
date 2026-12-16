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
  readEnvironmentsText: 'environments:read-text',
  saveEnvironmentsText: 'environments:save-text',
  openEnvironmentsFile: 'environments:open-file',
  notifyRendered: 'app:rendered'
} as const

/**
 * The API the renderer talks to: `window.api` (preload) on Electron, `createWebApi()` in the browser.
 * Both implement the same contract.
 */
export interface Api {
  readonly platform: 'electron' | 'web'
  getLeagues(): Promise<LeaguesResult>
  getSettings(): Promise<Settings>
  updateSettings(patch: Partial<Settings>): Promise<Settings>
  listEnvironments(): Promise<EnvironmentsResult>
  resolveEnvironment(req: ResolveRequest): Promise<ResolvedEnvironment>
  /** The user's environments as JSONC text (a commented template when nothing is saved yet). */
  readEnvironmentsText(): Promise<string>
  /** Saves `text` as-is (even if invalid) and returns the reloaded environments with their warnings. */
  saveEnvironmentsText(text: string): Promise<EnvironmentsResult>
  /** Electron only: opens environments.json in the system editor (the web version rejects). */
  openEnvironmentsFile(): Promise<OpenEnvironmentsResult>
  /** Tells the main process the first environment is on screen (used by the smoke-screenshot mode). */
  notifyRendered(): void
}
