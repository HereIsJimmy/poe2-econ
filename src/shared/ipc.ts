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
  /** Desktop only (the web version rejects): the user's environments as JSONC text (commented template if new). */
  readEnvironmentsText(): Promise<string>
  /** Desktop only (the web version rejects): saves `text` as-is (even if invalid), returns the reloaded environments. */
  saveEnvironmentsText(text: string): Promise<EnvironmentsResult>
  /** Desktop only (the web version rejects): opens environments.json in the system editor. */
  openEnvironmentsFile(): Promise<OpenEnvironmentsResult>
  /** Tells the main process the first environment is on screen (used by the smoke-screenshot mode). */
  notifyRendered(): void
}
