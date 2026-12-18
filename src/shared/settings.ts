import { validateCustomEnvironments } from './customEnvironments'
import type { DisplayCurrency, DisplayMode, Settings, ViewSettings } from './types'

export const DEFAULT_SETTINGS: Settings = {
  league: null,
  displayCurrency: 'exalted',
  lootThreshold: 10,
  lootCurrency: 'exalted',
  environmentViews: {},
  minVolume: 1,
  minListings: 5,
  displayMode: 'normal',
  categoryOrder: [],
  customEnvironments: [],
  contact: ''
}

export const DISPLAY_CURRENCIES: DisplayCurrency[] = ['exalted', 'divine', 'chaos']
export const DISPLAY_MODES: DisplayMode[] = ['normal', 'compact']

const nonNegative = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0

export const VIEW_KEYS = ['displayCurrency', 'lootThreshold', 'lootCurrency'] as const
export const MAX_ENVIRONMENT_VIEWS = 200
export const MAX_ENVIRONMENT_ID_LENGTH = 100
export const MAX_CATEGORY_ORDER = 300

/**
 * Strict (a patch): an entry that is not a 1 to 100 character string, or a repeated id, rejects the whole list.
 * Lenient (loading saved settings): bad entries and repeats are dropped and entries past the limit are ignored.
 */
function validateCategoryOrder(raw: unknown, lenient: boolean): { valid?: string[]; errors: string[] } {
  if (!Array.isArray(raw)) return { errors: ['categoryOrder must be an array of ids'] }
  let entries: unknown[] = raw
  if (entries.length > MAX_CATEGORY_ORDER) {
    if (!lenient) return { errors: [`categoryOrder can have at most ${MAX_CATEGORY_ORDER} entries`] }
    entries = entries.slice(0, MAX_CATEGORY_ORDER)
  }
  const errors: string[] = []
  const out: string[] = []
  const seen = new Set<string>()
  for (const id of entries) {
    if (typeof id !== 'string' || !id || id.length > MAX_ENVIRONMENT_ID_LENGTH) {
      errors.push(`categoryOrder entries must be 1 to ${MAX_ENVIRONMENT_ID_LENGTH} character strings`)
    } else if (seen.has(id)) {
      errors.push(`categoryOrder repeats "${id}"`)
    } else {
      seen.add(id)
      out.push(id)
    }
  }
  return errors.length && !lenient ? { errors: [...new Set(errors)] } : { valid: out, errors: [...new Set(errors)] }
}

/** Validates the view fields present in `r` (the same rules at the top level and inside an environment override). */
function validateViewFields(r: Record<string, unknown>, label = ''): { valid: Partial<ViewSettings>; errors: string[] } {
  const valid: Partial<ViewSettings> = {}
  const errors: string[] = []
  if ('displayCurrency' in r) {
    if (DISPLAY_CURRENCIES.includes(r.displayCurrency as DisplayCurrency))
      valid.displayCurrency = r.displayCurrency as DisplayCurrency
    else errors.push(`${label}displayCurrency must be exalted, divine or chaos`)
  }
  if ('lootThreshold' in r) {
    if (nonNegative(r.lootThreshold)) valid.lootThreshold = r.lootThreshold
    else errors.push(`${label}lootThreshold must be a number >= 0`)
  }
  if ('lootCurrency' in r) {
    if (DISPLAY_CURRENCIES.includes(r.lootCurrency as DisplayCurrency))
      valid.lootCurrency = r.lootCurrency as DisplayCurrency
    else errors.push(`${label}lootCurrency must be exalted, divine or chaos`)
  }
  return { valid, errors }
}

/**
 * Strict (a patch): any invalid entry rejects the whole map. Lenient (loading saved settings): invalid entries are
 * dropped one by one and entries past the limit are ignored, so one bad override cannot wipe all the others.
 */
function validateEnvironmentViews(raw: unknown, lenient: boolean): { valid?: Settings['environmentViews']; errors: string[] } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { errors: ['environmentViews must be an object'] }
  let entries = Object.entries(raw)
  if (entries.length > MAX_ENVIRONMENT_VIEWS) {
    if (!lenient) return { errors: [`environmentViews can have at most ${MAX_ENVIRONMENT_VIEWS} entries`] }
    entries = entries.slice(0, MAX_ENVIRONMENT_VIEWS)
  }
  const errors: string[] = []
  const out: [string, Partial<ViewSettings>][] = []
  for (const [id, value] of entries) {
    if (!id || id.length > MAX_ENVIRONMENT_ID_LENGTH) {
      errors.push(`environmentViews keys must be 1 to ${MAX_ENVIRONMENT_ID_LENGTH} characters`)
      continue
    }
    const label = `environmentViews[${JSON.stringify(id)}]`
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      errors.push(`${label} must be an object`)
      continue
    }
    const unknown = Object.keys(value).filter((k) => !(VIEW_KEYS as readonly string[]).includes(k))
    if (unknown.length) {
      errors.push(`${label} has unknown keys: ${unknown.join(', ')}`)
      continue
    }
    const r = validateViewFields(value as Record<string, unknown>, `${label}.`)
    errors.push(...r.errors)
    if (r.errors.length) continue
    out.push([id, r.valid])
  }
  // fromEntries defines own properties, so a key such as "__proto__" stays a plain entry
  return errors.length && !lenient ? { errors } : { valid: Object.fromEntries(out), errors }
}

export interface ValidateOptions {
  /** For loading saved settings: keep the valid per-environment overrides and drop only the invalid ones. */
  lenient?: boolean
}

/** Validates a (partial) settings object. Unknown keys are ignored. */
export function validateSettingsPatch(raw: unknown, opts: ValidateOptions = {}): { valid: Partial<Settings>; errors: string[] } {
  const valid: Partial<Settings> = {}
  const errors: string[] = []
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { valid, errors: ['settings must be an object'] }
  const r = raw as Record<string, unknown>

  if ('league' in r) {
    if (r.league === null) valid.league = null
    else if (typeof r.league === 'string' && r.league.trim()) valid.league = r.league.trim()
    else errors.push('league must be a non-empty string or null')
  }
  const view = validateViewFields(r)
  Object.assign(valid, view.valid)
  errors.push(...view.errors)
  if ('environmentViews' in r) {
    const ev = validateEnvironmentViews(r.environmentViews, opts.lenient === true)
    if (ev.valid) valid.environmentViews = ev.valid
    errors.push(...ev.errors)
  }
  if ('categoryOrder' in r) {
    const co = validateCategoryOrder(r.categoryOrder, opts.lenient === true)
    if (co.valid) valid.categoryOrder = co.valid
    errors.push(...co.errors)
  }
  if ('customEnvironments' in r) {
    const ce = validateCustomEnvironments(r.customEnvironments, opts.lenient === true)
    if (ce.valid) valid.customEnvironments = ce.valid
    errors.push(...ce.errors)
  }
  if ('minVolume' in r) {
    if (nonNegative(r.minVolume)) valid.minVolume = r.minVolume
    else errors.push('minVolume must be a number >= 0')
  }
  if ('minListings' in r) {
    if (nonNegative(r.minListings)) valid.minListings = Math.round(r.minListings)
    else errors.push('minListings must be a number >= 0')
  }
  if ('displayMode' in r) {
    if (DISPLAY_MODES.includes(r.displayMode as DisplayMode)) valid.displayMode = r.displayMode as DisplayMode
    else errors.push('displayMode must be normal or compact')
  }
  if ('contact' in r) {
    if (typeof r.contact !== 'string') errors.push('contact must be a string')
    else {
      // It goes into an HTTP header: Node's fetch rejects anything outside Latin-1, so only printable ASCII is allowed.
      const c = r.contact.trim()
      if (!/^[ -~]*$/.test(c)) errors.push('contact may only contain printable ASCII characters (no accents or emoji)')
      else if (c.length > 200) errors.push('contact must be at most 200 characters')
      else valid.contact = c
    }
  }
  return { valid, errors }
}
