import { computed, nextTick, ref, toRaw } from 'vue'
import { defineStore } from 'pinia'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { applyViewToAll, hasEnvironmentView, setEnvironmentView, viewDiffersFromAll, viewSettingsFor } from '@shared/viewSettings'
import { api } from '../api'
import type {
  DisplayMode,
  Environment,
  EnvironmentsResult,
  League,
  LinkPanelRequest,
  LinkPanelState,
  LinkSite,
  ResolvedEnvironment,
  Settings,
  ViewSettings
} from '@shared/types'

/** Electron wraps errors thrown in IPC handlers; show only the original message. */
function messageOf(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e)
  return m.replace(/^Error invoking remote method '[^']*': (Error: )?/, '')
}

export const useAppStore = defineStore('app', () => {
  const leagues = ref<League[]>([])
  const settings = ref<Settings>({ ...DEFAULT_SETTINGS })
  const environments = ref<Environment[]>([])
  const environmentWarnings = ref<string[]>([])
  const selectedEnvId = ref<string | null>(null)
  const league = ref<string | null>(null)
  const resolved = ref<ResolvedEnvironment | null>(null)
  const loading = ref(false)
  const error = ref<string | null>(null)
  const initialized = ref(false)
  const platform = api.platform
  let requestSeq = 0

  // Desktop link panel (Wiki / PoE2DB shown next to the table). `linkState` is what the main process reports.
  const linkPanel = ref<LinkPanelRequest | null>(null)
  const linkState = ref<LinkPanelState | null>(null)
  // Dialogs that cover the app (settings, the categories editor): the native panel view would draw over them.
  const overlays = ref(new Set<string>())
  const overlayOpen = computed(() => overlays.value.size > 0)

  const compact = computed(() => settings.value.displayMode === 'compact')

  const selectedEnv = computed(() => environments.value.find((e) => e.id === selectedEnvId.value) ?? null)

  // Displayed currency and loot filter of the selected environment (the defaults overlaid with its own override).
  const view = computed(() => viewSettingsFor(settings.value, selectedEnvId.value))
  const hasCustomView = computed(() => hasEnvironmentView(settings.value, selectedEnvId.value))
  // Overrides of environments that no longer exist (a deleted user environment) do not keep the button enabled.
  const canApplyViewToAll = computed(() =>
    viewDiffersFromAll(settings.value, view.value, environments.value.map((e) => e.id))
  )

  async function resolveSelected(force: boolean): Promise<void> {
    const envId = selectedEnvId.value
    const lg = league.value
    if (!envId || !lg) return
    const seq = ++requestSeq
    loading.value = true
    error.value = null
    try {
      const res = await api.resolveEnvironment({ envId, league: lg, force })
      if (seq !== requestSeq) return
      resolved.value = res
    } catch (e) {
      if (seq !== requestSeq) return
      error.value = messageOf(e)
      resolved.value = null
    } finally {
      if (seq === requestSeq) loading.value = false
    }
  }

  async function init(): Promise<void> {
    loading.value = true
    error.value = null
    try {
      const [s, envRes] = await Promise.all([api.getSettings(), api.listEnvironments()])
      const envs = envRes.environments
      settings.value = s
      environments.value = envs
      environmentWarnings.value = envRes.warnings
      const res = await api.getLeagues()
      leagues.value = res.leagues
      if (!res.leagues.length) throw new Error('poe.ninja returned no leagues')
      league.value =
        s.league && res.leagues.some((l) => l.id === s.league) ? s.league : res.leagues[0].id
      // The user may already have picked an environment while this was loading.
      selectedEnvId.value ??= envs[0]?.id ?? null
      initialized.value = true
      await resolveSelected(false)
    } catch (e) {
      error.value = messageOf(e)
      loading.value = false
    } finally {
      // Lets the main process take its smoke screenshot once the first environment is on screen.
      await nextTick()
      setTimeout(() => api.notifyRendered(), 1500)
    }
  }

  async function selectEnvironment(id: string): Promise<void> {
    if (id === selectedEnvId.value && resolved.value) return
    selectedEnvId.value = id
    resolved.value = null
    await resolveSelected(false)
  }

  async function refresh(force = true): Promise<void> {
    if (!initialized.value) return init()
    await resolveSelected(force)
  }

  /** Returns an error message when the patch was rejected (nothing is changed in that case). */
  async function updateSettings(patch: Partial<Settings>): Promise<string | null> {
    try {
      // Plain data only: Electron's IPC cannot clone Vue's reactive proxies, and settings are JSON-safe.
      settings.value = await api.updateSettings(JSON.parse(JSON.stringify(patch)) as Partial<Settings>)
    } catch (e) {
      return messageOf(e)
    }
    if ('league' in patch && patch.league && patch.league !== league.value) {
      league.value = patch.league
      resolved.value = null
      await resolveSelected(false)
    }
    return null
  }

  // View changes replace the whole overrides map, so they run one at a time, each built from the settings as they are
  // when it runs: two quick changes cannot overwrite each other.
  let viewQueue: Promise<unknown> = Promise.resolve()
  function queued<T>(task: () => Promise<T>): Promise<T> {
    const run = viewQueue.then(task)
    viewQueue = run.catch(() => undefined)
    return run
  }

  /** Changes the view settings of the selected environment only; same return value as `updateSettings`. */
  function updateView(patch: Partial<ViewSettings>): Promise<string | null> {
    const envId = selectedEnvId.value // the environment selected when the change was made
    // before an environment is selected there is nothing to override: change the defaults
    return queued(() => updateSettings(envId ? setEnvironmentView(toRaw(settings.value), envId, patch) : patch))
  }

  /** "Set to All categories": the selected environment's view becomes the default and every override goes. */
  function applyViewToAllEnvironments(): Promise<string | null> {
    const current = { ...view.value } // the view on screen when the button was pressed
    return queued(() => updateSettings(applyViewToAll(toRaw(settings.value), current)))
  }

  /** Switches the layout (global, not per category); same return value as `updateSettings`. */
  function setDisplayMode(mode: DisplayMode): Promise<string | null> {
    return updateSettings({ displayMode: mode })
  }

  function setOverlay(key: string, open: boolean): void {
    const next = new Set(overlays.value)
    if (open) next.add(key)
    else next.delete(key)
    overlays.value = next
  }

  /** Shows the item's page in the panel; false (nothing done) where the panel does not exist, i.e. on the web. */
  function openLink(site: LinkSite, name: string): boolean {
    if (!api.hasLinkPanel) return false
    linkPanel.value = { site, name }
    linkState.value = null
    api.openLinkPanel({ site, name })
    return true
  }

  function closeLink(): void {
    api.closeLinkPanel()
    linkPanel.value = null
    linkState.value = null
  }

  // The panel state comes from the main process (page title, loading, Back, closed by Escape or an app reload).
  api.onLinkPanelState((state) => {
    if (!state.open) {
      linkPanel.value = null
      linkState.value = null
    } else if (linkPanel.value) {
      linkState.value = state
    }
  })
  api.onLinkPanelSmokeOpen((req) => void openLink(req.site, req.name))

  async function openEnvironmentsFile(): Promise<void> {
    const res = await api.openEnvironmentsFile()
    if (res.error) error.value = `Could not open ${res.path}: ${res.error}`
  }

  function applyEnvironments(res: EnvironmentsResult): void {
    environments.value = res.environments
    environmentWarnings.value = res.warnings
    if (!environments.value.some((e) => e.id === selectedEnvId.value)) {
      selectedEnvId.value = environments.value[0]?.id ?? null
      resolved.value = null
    }
  }

  async function reloadEnvironments(): Promise<void> {
    applyEnvironments(await api.listEnvironments())
    await resolveSelected(false)
  }

  async function readEnvironmentsText(): Promise<string> {
    return api.readEnvironmentsText()
  }

  /** Saves the editor text as-is; returns the warnings found in it (rejects when it could not be saved). */
  async function saveEnvironmentsText(text: string): Promise<string[]> {
    const res = await api.saveEnvironmentsText(text)
    applyEnvironments(res)
    // The editor must not wait for the (possibly network-bound) refresh of the selected environment.
    void resolveSelected(false)
    return res.warnings
  }

  return {
    platform,
    leagues,
    settings,
    environments,
    environmentWarnings,
    selectedEnvId,
    selectedEnv,
    compact,
    view,
    hasCustomView,
    canApplyViewToAll,
    league,
    resolved,
    loading,
    error,
    initialized,
    linkPanel,
    linkState,
    overlays,
    overlayOpen,
    init,
    selectEnvironment,
    refresh,
    updateSettings,
    updateView,
    setDisplayMode,
    applyViewToAllEnvironments,
    setOverlay,
    openLink,
    closeLink,
    openEnvironmentsFile,
    reloadEnvironments,
    readEnvironmentsText,
    saveEnvironmentsText
  }
})
