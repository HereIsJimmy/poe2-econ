// User-made environments (the UI's "Environments"): a named set of built-in item types. Pure helpers shared by the
// settings validation, the desktop IPC handler, the Worker and the renderer. No I/O.
import { BUILTIN_ITEM_TYPES, expandItemTypes, isIconUrl } from './environments'
import type { CustomEnvironment, Environment } from './types'

export const CUSTOM_ENV_ID_RE = /^env-[a-z0-9-]{1,60}$/
export const MAX_CUSTOM_ENVIRONMENTS = 50
export const MAX_CUSTOM_ENV_ITEMS = 40
export const MAX_CUSTOM_ENV_NAME = 60
export const MAX_CUSTOM_ENV_DESCRIPTION = 200

/** The shape of an item type key (`<built-in category id>:<poe.ninja type>`); saved settings accept any key of this shape. */
export const ITEM_KEY_RE = /^[a-z0-9-]{1,60}:[A-Za-z0-9]{1,40}$/

const KNOWN_ITEM_KEYS: ReadonlySet<string> = new Set(BUILTIN_ITEM_TYPES.map((t) => t.key))
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Whether `key` is a key of `BUILTIN_ITEM_TYPES` that exists in this build. */
export function isKnownItemKey(key: unknown): key is string {
  return typeof key === 'string' && KNOWN_ITEM_KEYS.has(key)
}

/** The keys of `items` that exist in this build, in their order. */
export function knownItemKeys(items: readonly string[]): string[] {
  return items.filter(isKnownItemKey)
}

/** Strict check of a list of item type keys (a resolve request): 1 to 40 unique keys, all of `BUILTIN_ITEM_TYPES`. */
export function validateItemKeys(raw: unknown): { items?: string[]; error?: string } {
  if (!Array.isArray(raw)) return { error: 'items must be an array of item type keys' }
  if (raw.length < 1 || raw.length > MAX_CUSTOM_ENV_ITEMS)
    return { error: `items must have 1 to ${MAX_CUSTOM_ENV_ITEMS} entries` }
  const seen = new Set<string>()
  for (const k of raw) {
    // Never String(k): an object with a broken toString would throw (a 500 instead of a 400).
    if (!isKnownItemKey(k)) return { error: `unknown item type ${JSON.stringify(typeof k === 'string' ? k.slice(0, 80) : typeof k)}` }
    if (seen.has(k)) return { error: `duplicate item type ${JSON.stringify(k)}` }
    seen.add(k)
  }
  return { items: [...raw] as string[] }
}

/**
 * The environment of a resolve request that carries `items`: built from the built-in sources the keys name (never from
 * anything the caller defines). `envId` only labels the result, so it must look like a custom id.
 */
export function environmentFromItems(envId: unknown, items: unknown): { env?: Environment; error?: string } {
  if (typeof envId !== 'string' || !CUSTOM_ENV_ID_RE.test(envId))
    return { error: 'envId must be "env-" followed by lowercase letters, digits and hyphens when items are given' }
  const v = validateItemKeys(items)
  if (!v.items) return { error: v.error }
  return { env: { id: envId, name: envId, sources: expandItemTypes(v.items) ?? [] } }
}

/**
 * The item keys of a SAVED environment: 1 to 40 unique keys of the right shape, known or not (a renamed or removed
 * built-in item type must never delete the user's environment; it is just ignored when resolving). Lenient: keys of the
 * wrong shape, repeats and surplus keys are dropped (an error only if none remain).
 */
function validateStoredItemKeys(raw: unknown, lenient: boolean): { items?: string[]; error?: string } {
  if (!Array.isArray(raw)) return { error: 'items must be an array of item type keys' }
  const seen = new Set<string>()
  for (const k of raw) {
    if (typeof k !== 'string' || !ITEM_KEY_RE.test(k)) {
      if (lenient) continue
      return { error: `invalid item type ${JSON.stringify(typeof k === 'string' ? k.slice(0, 80) : typeof k)}` }
    }
    if (seen.has(k)) {
      if (lenient) continue
      return { error: `duplicate item type ${JSON.stringify(k)}` }
    }
    if (lenient && seen.size >= MAX_CUSTOM_ENV_ITEMS) break
    seen.add(k)
  }
  if (!seen.size || seen.size > MAX_CUSTOM_ENV_ITEMS) return { error: `items must have 1 to ${MAX_CUSTOM_ENV_ITEMS} entries` }
  return { items: [...seen] }
}

/**
 * Validates one entry. Strict: any problem is an error. Lenient (saved settings): an over-long name or description is
 * truncated, bad / repeated / surplus item keys are dropped (the entry goes only if none remain) and an invalid icon is
 * dropped (it is cosmetic). Item keys are checked for shape only, never against the current built-ins.
 */
function validateEntry(raw: unknown, where: string, lenient: boolean): { env?: CustomEnvironment; error?: string } {
  if (!isObj(raw)) return { error: `${where} must be an object` }
  if (typeof raw.id !== 'string' || !CUSTOM_ENV_ID_RE.test(raw.id))
    return { error: `${where}.id must be "env-" followed by 1 to 60 lowercase letters, digits or hyphens` }
  let name = typeof raw.name === 'string' ? raw.name.trim() : ''
  if (lenient) name = name.slice(0, MAX_CUSTOM_ENV_NAME).trim()
  if (!name || name.length > MAX_CUSTOM_ENV_NAME) return { error: `${where}.name must be 1 to ${MAX_CUSTOM_ENV_NAME} characters` }

  const out: CustomEnvironment = { id: raw.id, name, items: [] }
  if (raw.description !== undefined) {
    if (typeof raw.description !== 'string') {
      if (!lenient) return { error: `${where}.description must be a string` }
    } else {
      let d = raw.description.trim()
      if (lenient) d = d.slice(0, MAX_CUSTOM_ENV_DESCRIPTION).trim()
      else if (d.length > MAX_CUSTOM_ENV_DESCRIPTION)
        return { error: `${where}.description must be at most ${MAX_CUSTOM_ENV_DESCRIPTION} characters` }
      if (d) out.description = d
    }
  }
  if (raw.icon !== undefined) {
    if (isIconUrl(raw.icon)) out.icon = raw.icon
    else if (!lenient) return { error: `${where}.icon must be an https URL on web.poecdn.com or a poe.ninja item icon` }
  }

  const v = validateStoredItemKeys(raw.items, lenient)
  if (!v.items) return { error: `${where}: ${v.error}` }
  out.items = v.items
  return { env: out }
}

/**
 * Strict (a patch): any invalid entry or a repeated id rejects the whole list. Lenient (loading saved settings):
 * invalid entries are dropped one by one, a repeated id keeps the first, and entries past the limit are ignored.
 */
export function validateCustomEnvironments(raw: unknown, lenient: boolean): { valid?: CustomEnvironment[]; errors: string[] } {
  if (!Array.isArray(raw)) return { errors: ['customEnvironments must be an array'] }
  let entries: unknown[] = raw
  if (entries.length > MAX_CUSTOM_ENVIRONMENTS) {
    if (!lenient) return { errors: [`customEnvironments can have at most ${MAX_CUSTOM_ENVIRONMENTS} entries`] }
    entries = entries.slice(0, MAX_CUSTOM_ENVIRONMENTS)
  }
  const errors: string[] = []
  const out: CustomEnvironment[] = []
  const ids = new Set<string>()
  entries.forEach((entry, i) => {
    const r = validateEntry(entry, `customEnvironments[${i}]`, lenient)
    if (!r.env) {
      errors.push(r.error!)
    } else if (ids.has(r.env.id)) {
      errors.push(`customEnvironments[${i}].id "${r.env.id}" is repeated`)
    } else {
      ids.add(r.env.id)
      out.push(r.env)
    }
  })
  return errors.length && !lenient ? { errors } : { valid: out, errors }
}

/** The sidebar entry of a custom environment (`custom` marks it as user-made and editable). Unknown keys add no sources. */
export function customToEnvironment(c: CustomEnvironment): Environment {
  return {
    id: c.id,
    name: c.name,
    ...(c.description ? { description: c.description } : {}),
    ...(c.icon ? { icon: c.icon } : {}),
    sources: expandItemTypes(knownItemKeys(c.items)) ?? [],
    custom: true
  }
}

/** `env-` + the slugified name (a-z0-9-, at most 40 characters) + `-` + 4 random base36 characters. */
export function newCustomEnvironmentId(name: string, taken: ReadonlySet<string>, random: () => number = Math.random): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, 40)
    .replace(/-+$/, '')
  const rand4 = (): string => Math.floor(random() * 36 ** 4).toString(36).padStart(4, '0')
  for (let attempt = 0; attempt < 1000; attempt++) {
    const id = slug ? `env-${slug}-${rand4()}` : `env-${rand4()}`
    if (!taken.has(id)) return id
  }
  // Practically unreachable (1.6 million suffixes per name); keeps the function total.
  let n = 1
  while (taken.has(`env-${slug || 'x'}-${n}`)) n++
  return `env-${slug || 'x'}-${n}`
}
