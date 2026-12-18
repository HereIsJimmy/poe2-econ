import { computed, nextTick, ref, toRaw } from 'vue'
import { defineStore } from 'pinia'
import { moveToIndex, orderCategories } from '@shared/categoryOrder'
import { customToEnvironment, knownItemKeys, newCustomEnvironmentId } from '@shared/customEnvironments'
import { DEFAULT_SETTINGS, MAX_CATEGORY_ORDER, MAX_ENVIRONMENT_ID_LENGTH } from '@shared/settings'
import { applyViewToAll, hasEnvironmentView, setEnvironmentView, viewDiffersFromAll, viewSettingsFor } from '@shared/viewSettings'
import { api } from '../api'
import type {
  CustomEnvironment,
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
  // Built-ins plus the environments.json entries (desktop): what `api.listEnvironments()` returned.
  const baseEnvironments = ref<Environment[]>([])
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

  // Everything the sidebar shows: the categories above plus the user-made environments (a custom id that is already
  // taken is skipped), in the order the user dragged them to.
  const environments = computed<Environment[]>(() => {
    const taken = new Set(baseEnvironments.value.map((e) => e.id))
    const custom: Environment[] = []
    for (const c of settings.value.customEnvironments) {
      if (taken.has(c.id)) continue
      taken.add(c.id)
      custom.push(customToEnvironment(c))
    }
    return orderCategories([...baseEnvironments.value, ...custom], settings.value.categoryOrder)
  })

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
    // A custom environment is sent as its item type keys (plain strings: Electron's IPC cannot clone Vue proxies).
    // Keys that no longer exist in this build are left out; an environment with none left is not resolved at all.
    let items: string[] | undefined
    if (selectedEnv.value?.custom) {
      items = knownItemKeys(settings.value.customEnvironments.find((c) => c.id === envId)?.items ?? [])
      if (!items.length) {
        resolved.value = null
        loading.value = false
        error.value = "None of this environment's item types exist anymore; edit it to pick new ones"
        return
      }
    }
    loading.value = true
    error.value = null
    try {
      const res = await api.resolveEnvironment({ envId, league: lg, force, ...(items ? { items } : {}) })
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
      settings.value = s
      baseEnvironments.value = envRes.environments
      environmentWarnings.value = envRes.warnings
      const res = await api.getLeagues()
      leagues.value = res.leagues
      if (!res.leagues.length) throw new Error('poe.ninja returned no leagues')
      league.value =
        s.league && res.leagues.some((l) => l.id === s.league) ? s.league : res.leagues[0].id
      // The user may already have picked an environment while this was loading.
      selectedEnvId.value ??= environments.value[0]?.id ?? null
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

  /**
   * Moves category `id` to index `to` of the list shown (clamped), or by `to` places when `relative`. The new order is
   * computed when the task runs, from the settings as they are then, so quick repeated moves never lose one. Ids that
   * do not fit the settings limits (longer than 100 characters, more than 300 ids) are left out of the saved order.
   * `moved` is false when nothing changed (the id is unknown or already there).
   */
  function moveCategory(
    id: string,
    to: number,
    relative = false
  ): Promise<{ error: string | null; moved: boolean; index: number; total: number }> {
    return queued(async () => {
      const ids = environments.value.map((e) => e.id)
      const from = ids.indexOf(id)
      if (from < 0) return { error: null, moved: false, index: -1, total: ids.length }
      const target = Math.max(0, Math.min(ids.length - 1, relative ? from + to : to))
      if (target === from) return { error: null, moved: false, index: from, total: ids.length }
      const next = moveToIndex(ids, id, target)
      const order = next.filter((x) => x.length <= MAX_ENVIRONMENT_ID_LENGTH).slice(0, MAX_CATEGORY_ORDER)
      const error = await updateSettings({ categoryOrder: order })
      return { error, moved: !error, index: error ? from : target, total: ids.length }
    })
  }

  /** Ids of every environment the sidebar knows, shown or not (for new-id collision checks). */
  function takenIds(): Set<string> {
    return new Set([...environments.value.map((e) => e.id), ...settings.value.customEnvironments.map((c) => c.id)])
  }

  /** A fresh `env-...` id for a new custom environment named `name`. */
  function newEnvironmentId(name: string): string {
    return newCustomEnvironmentId(name, takenIds())
  }

  /**
   * Creates the custom environment `c` or, when its id exists, replaces it (the whole list goes in one settings
   * patch). A new one is selected; an edited one that is on screen is resolved again. Returns an error message
   * when it was rejected, as `updateSettings` does.
   */
  function saveCustomEnvironment(c: CustomEnvironment): Promise<string | null> {
    return queued(async () => {
      const current = toRaw(settings.value).customEnvironments
      const previous = current.find((e) => e.id === c.id)
      const exists = previous !== undefined
      const next = exists ? current.map((e) => (e.id === c.id ? c : e)) : [...current, c]
      const err = await updateSettings({ customEnvironments: next })
      if (err) return err
      // The form must not wait for the (possibly network-bound) load of the environment.
      if (!exists) void selectEnvironment(c.id)
      // Only a change of its item types needs new data: a new name, description or icon does not.
      else if (c.id === selectedEnvId.value && previous.items.join(',') !== c.items.join(',')) void resolveSelected(false)
      return null
    })
  }

  /**
   * Deletes a custom environment together with its per-environment view override and its place in the category order,
   * in ONE settings patch. When it was selected, the first category takes over.
   */
  function deleteCustomEnvironment(id: string): Promise<string | null> {
    return queued(async () => {
      const s = toRaw(settings.value)
      const err = await updateSettings({
        customEnvironments: s.customEnvironments.filter((e) => e.id !== id),
        environmentViews: Object.fromEntries(Object.entries(s.environmentViews).filter(([k]) => k !== id)),
        categoryOrder: s.categoryOrder.filter((k) => k !== id)
      })
      if (err) return err
      if (selectedEnvId.value === id) {
        selectedEnvId.value = environments.value[0]?.id ?? null
        resolved.value = null
        void resolveSelected(false)
      }
      return null
    })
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
    baseEnvironments.value = res.environments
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
    newEnvironmentId,
    moveCategory,
    saveCustomEnvironment,
    deleteCustomEnvironment,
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
