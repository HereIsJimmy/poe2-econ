import type {
  EnvironmentsResult,
  LeaguesResult,
  LinkPanelRect,
  LinkPanelRequest,
  LinkPanelState,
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
  notifyRendered: 'app:rendered',
  linkPanelOpen: 'linkPanel:open',
  linkPanelClose: 'linkPanel:close',
  linkPanelSetBounds: 'linkPanel:setBounds',
  linkPanelBack: 'linkPanel:back',
  linkPanelOpenExternal: 'linkPanel:openExternal',
  /** main -> renderer */
  linkPanelState: 'linkPanel:state',
  /** main -> renderer (smoke test only): open the panel as a click would */
  linkPanelSmokeOpen: 'linkPanel:smokeOpen'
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
  /** True on desktop: Wiki / PoE2DB open in a panel next to the table (the web version opens a new tab). */
  readonly hasLinkPanel: boolean
  openLinkPanel(req: LinkPanelRequest): void
  closeLinkPanel(): void
  /** The panel body rect in CSS px, or null to hide the native view (a dialog is open, or the panel is gone). */
  setLinkPanelBounds(rect: LinkPanelRect | null): void
  linkPanelBack(): void
  linkPanelOpenExternal(): void
  /** Returns an unsubscribe function. */
  onLinkPanelState(cb: (state: LinkPanelState) => void): () => void
  /** Smoke-test hook: the main process asks the renderer to open the panel. Returns an unsubscribe function. */
  onLinkPanelSmokeOpen(cb: (req: LinkPanelRequest) => void): () => void
}
