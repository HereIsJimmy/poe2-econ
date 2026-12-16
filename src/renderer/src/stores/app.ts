import { computed, nextTick, ref } from 'vue'
import { defineStore } from 'pinia'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { api } from '../api'
import type { Environment, EnvironmentsResult, League, ResolvedEnvironment, Settings } from '@shared/types'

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

  const selectedEnv = computed(() => environments.value.find((e) => e.id === selectedEnvId.value) ?? null)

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
      settings.value = await api.updateSettings(patch)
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
    league,
    resolved,
    loading,
    error,
    initialized,
    init,
    selectEnvironment,
    refresh,
    updateSettings,
    openEnvironmentsFile,
    reloadEnvironments,
    readEnvironmentsText,
    saveEnvironmentsText
  }
})
