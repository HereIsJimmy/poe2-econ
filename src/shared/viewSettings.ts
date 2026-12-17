import { VIEW_KEYS } from './settings'
import type { Settings, ViewSettings } from './types'

type ViewSource = Pick<Settings, 'displayCurrency' | 'lootThreshold' | 'lootCurrency' | 'environmentViews'>

const overrideOf = (settings: ViewSource, envId: string | null): Partial<ViewSettings> | undefined =>
  envId !== null && Object.hasOwn(settings.environmentViews, envId) ? settings.environmentViews[envId] : undefined

/** The defaults of `settings` overlaid with the override of `envId` (if any). */
export function viewSettingsFor(settings: ViewSource, envId: string | null): ViewSettings {
  return {
    displayCurrency: settings.displayCurrency,
    lootThreshold: settings.lootThreshold,
    lootCurrency: settings.lootCurrency,
    ...overrideOf(settings, envId)
  }
}

/** True when `envId` has its own override. */
export const hasEnvironmentView = (settings: ViewSource, envId: string | null): boolean =>
  overrideOf(settings, envId) !== undefined

/**
 * The settings patch that applies `patch` to one environment: the override keeps only the fields that differ from the
 * defaults, and an environment whose override becomes empty is dropped. The patch replaces the whole map.
 */
export function setEnvironmentView(
  settings: ViewSource,
  envId: string,
  patch: Partial<ViewSettings>
): Pick<Settings, 'environmentViews'> {
  const next = { ...viewSettingsFor(settings, envId), ...patch }
  const override: Partial<ViewSettings> = {}
  for (const k of VIEW_KEYS) if (next[k] !== settings[k]) (override as Record<string, unknown>)[k] = next[k]
  // Copy every kept override: the caller's settings may be a reactive (Proxy) object, which Electron's IPC cannot clone.
  const rest = Object.entries(settings.environmentViews)
    .filter(([id]) => id !== envId)
    .map(([id, v]): [string, Partial<ViewSettings>] => [id, { ...v }])
  return { environmentViews: Object.fromEntries(Object.keys(override).length ? [...rest, [envId, override]] : rest) }
}

/** The patch behind "Set to All environments": `view` becomes the default and every override is dropped. */
export function applyViewToAll(
  _settings: ViewSource,
  view: ViewSettings
): ViewSettings & Pick<Settings, 'environmentViews'> {
  return {
    displayCurrency: view.displayCurrency,
    lootThreshold: view.lootThreshold,
    lootCurrency: view.lootCurrency,
    environmentViews: {}
  }
}

/**
 * True when "Set to All environments" would change something: `view` differs from the defaults or an environment has an
 * override. With `knownIds`, overrides of environments that no longer exist (e.g. a deleted user environment) are ignored.
 */
export function viewDiffersFromAll(settings: ViewSource, view: ViewSettings, knownIds?: Iterable<string>): boolean {
  if (VIEW_KEYS.some((k) => view[k] !== settings[k])) return true
  const ids = Object.keys(settings.environmentViews)
  if (!knownIds) return ids.length > 0
  const known = new Set(knownIds)
  return ids.some((id) => known.has(id))
}
