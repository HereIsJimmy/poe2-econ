import type { DisplayCurrency, Settings } from './types'

export const DEFAULT_SETTINGS: Settings = {
  league: null,
  displayCurrency: 'exalted',
  lootThreshold: 10,
  lootCurrency: 'exalted',
  minVolume: 1,
  minListings: 5,
  contact: ''
}

export const DISPLAY_CURRENCIES: DisplayCurrency[] = ['exalted', 'divine', 'chaos']

const nonNegative = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0

/** Validates a (partial) settings object. Unknown keys are ignored. */
export function validateSettingsPatch(raw: unknown): { valid: Partial<Settings>; errors: string[] } {
  const valid: Partial<Settings> = {}
  const errors: string[] = []
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { valid, errors: ['settings must be an object'] }
  const r = raw as Record<string, unknown>

  if ('league' in r) {
    if (r.league === null) valid.league = null
    else if (typeof r.league === 'string' && r.league.trim()) valid.league = r.league.trim()
    else errors.push('league must be a non-empty string or null')
  }
  if ('displayCurrency' in r) {
    if (DISPLAY_CURRENCIES.includes(r.displayCurrency as DisplayCurrency))
      valid.displayCurrency = r.displayCurrency as DisplayCurrency
    else errors.push('displayCurrency must be exalted, divine or chaos')
  }
  if ('lootThreshold' in r) {
    if (nonNegative(r.lootThreshold)) valid.lootThreshold = r.lootThreshold
    else errors.push('lootThreshold must be a number >= 0')
  }
  if ('lootCurrency' in r) {
    if (DISPLAY_CURRENCIES.includes(r.lootCurrency as DisplayCurrency))
      valid.lootCurrency = r.lootCurrency as DisplayCurrency
    else errors.push('lootCurrency must be exalted, divine or chaos')
  }
  if ('minVolume' in r) {
    if (nonNegative(r.minVolume)) valid.minVolume = r.minVolume
    else errors.push('minVolume must be a number >= 0')
  }
  if ('minListings' in r) {
    if (nonNegative(r.minListings)) valid.minListings = Math.round(r.minListings)
    else errors.push('minListings must be a number >= 0')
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
