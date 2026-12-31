import { categoryLabel, findCategory } from './categories'
import { ninjaIconKey } from './icons'
import type { Environment, EnvironmentSource, EnvironmentsResult, ItemMatcher } from './types'

/**
 * Hosts an environment icon URL may be stored with. web.poecdn.com is loaded directly (it is in `img-src` in
 * src/renderer/index.html); assets.poe.ninja icons are never loaded from there but shown through our own mirror
 * (see src/shared/icons.ts), so only those that the mirror can serve are accepted (`isIconUrl`).
 */
export const ICON_HOSTS = ['assets.poe.ninja', 'web.poecdn.com'] as const

export const BUILTIN_ENVIRONMENTS: Environment[] = [
  {
    id: 'expedition',
    name: 'Expedition',
    description:
      'Fluxes, logbooks, Verisium alloys and ores, crests, runes from Expedition and the core drop pool, Sagas and the Reliquary Key.',
    icon:
      'https://web.poecdn.com/gen/image/WzI1LDE0LHsiZiI6IjJESXRlbXMvQ3VycmVuY3kvRXhwZWRpdGlvbi9CYXJ0ZXJSZWZyZXNoQ3VycmVuY3kiLCJzY2FsZSI6MSwicmVhbG0iOiJwb2UyIn1d/8a4fe1f468/BarterRefreshCurrency.png',
    sources: [
      { kind: 'exchange', type: 'Expedition' },
      { kind: 'exchange', type: 'Verisium' },
      // Runes whose source is Expedition or Core Drop Pool (per poe.ninja's item-source data, checked 2026-12-17);
      // every other rune is excluded by exact name: the 14 Perfect runes crafted from a Greater rune + Masterwork
      // Rune and the 4 Greater runes from The Ezomyte Megaliths. Exact names, so a future rune with another
      // source is not hidden by accident.
      {
        kind: 'exchange',
        type: 'Runes',
        exclude: {
          names: [
            'Perfect Adept Rune',
            'Perfect Body Rune',
            'Perfect Charging Rune',
            'Perfect Desert Rune',
            'Perfect Glacial Rune',
            'Perfect Inspiration Rune',
            'Perfect Iron Rune',
            'Perfect Mind Rune',
            'Perfect Rebirth Rune',
            'Perfect Resolve Rune',
            'Perfect Robust Rune',
            'Perfect Stone Rune',
            'Perfect Storm Rune',
            'Perfect Ward Rune',
            'Greater Rune of Alacrity',
            'Greater Rune of Leadership',
            'Greater Rune of Nobility',
            'Greater Rune of Tithing'
          ]
        }
      },
      { kind: 'exchange', type: 'Ritual', include: { imageRegex: 'specialexpeditionpage' } },
      { kind: 'exchange', type: 'Fragments', include: { imageRegex: 'expedition' } }
    ]
  },
  {
    id: 'currency',
    name: 'Currency',
    description: 'Orbs, shards, and the other stackable currency.',
    icon:
      'https://web.poecdn.com/gen/image/WzI1LDE0LHsiZiI6IjJESXRlbXMvQ3VycmVuY3kvQ3VycmVuY3lNb2RWYWx1ZXMiLCJzY2FsZSI6MSwicmVhbG0iOiJwb2UyIn1d/2986e220b3/CurrencyModValues.png',
    sources: [{ kind: 'exchange', type: 'Currency' }]
  },
  {
    id: 'fragments',
    name: 'Fragments',
    description: 'Fragments, keys, invitations and signets for bosses and encounters.',
    icon:
      'https://web.poecdn.com/gen/image/WzI1LDE0LHsiZiI6IjJESXRlbXMvQ3VycmVuY3kvQnJlYWNoL0JyZWFjaHN0b25lIiwic2NhbGUiOjEsInJlYWxtIjoicG9lMiJ9XQ/d60587d724/Breachstone.png',
    sources: [{ kind: 'exchange', type: 'Fragments' }]
  },
  {
    id: 'abyssal',
    name: 'Abyssal',
    description: 'Abyssal bones and gazes, plus the Abyss omens.',
    icon:
      'https://assets.poe.ninja/poe2/items/stackablecurrency/preservedjawbone.webp',
    sources: [
      { kind: 'exchange', type: 'Abyss' },
      // The 8 omens whose source is Abyss (per poe.ninja's item-source data, checked 2026-12-17; every omen has
      // exactly one mechanic). Exact names: this picks a few omens out of a mostly-Ritual category.
      {
        kind: 'exchange',
        type: 'Ritual',
        include: {
          names: [
            'Omen of Light',
            'Omen of Abyssal Echoes',
            'Omen of Sinistral Necromancy',
            'Omen of Putrefaction',
            'Omen of Dextral Necromancy',
            'Omen of the Blackblooded',
            'Omen of the Liege',
            'Omen of the Sovereign'
          ]
        }
      }
    ]
  },
  {
    id: 'uncut-gems',
    name: 'Uncut Gems',
    description: 'Uncut gems of every level.',
    icon:
      'https://web.poecdn.com/gen/image/WzI1LDE0LHsiZiI6IjJESXRlbXMvR2Vtcy9VbmN1dFN1cHBvcnRHZW0iLCJzY2FsZSI6MSwicmVhbG0iOiJwb2UyIn1d/d1ffe1c951/UncutSupportGem.png',
    sources: [{ kind: 'exchange', type: 'UncutGems' }]
  },
  {
    id: 'lineage-gems',
    name: 'Lineage Gems',
    description: 'Lineage support gems.',
    icon:
      'https://web.poecdn.com/gen/image/WzI1LDE0LHsiZiI6IjJESXRlbXMvR2Vtcy9OZXcvTmV3U3VwcG9ydC9MaW5lYWdlL1dpbGRzaGFyZHMiLCJzY2FsZSI6MSwicmVhbG0iOiJwb2UyIn1d/6d700adf17/Wildshards.png',
    sources: [{ kind: 'exchange', type: 'LineageSupportGems' }]
  },
  {
    id: 'essences',
    name: 'Essences',
    description: 'Essences, including the greater and perfect ones.',
    icon:
      'https://web.poecdn.com/gen/image/WzI1LDE0LHsiZiI6IjJESXRlbXMvQ3VycmVuY3kvRXNzZW5jZS9HcmVhdGVyQXR0cmlidXRlRXNzZW5jZSIsInNjYWxlIjoxLCJyZWFsbSI6InBvZTIifV0/8a8cb823af/GreaterAttributeEssence.png',
    sources: [{ kind: 'exchange', type: 'Essences' }]
  },
  {
    id: 'soul-cores-idols',
    name: 'Soul Cores & Idols',
    description: 'Soul cores and idols.',
    icon:
      'https://web.poecdn.com/gen/image/WzI1LDE0LHsiZiI6IjJESXRlbXMvQ3VycmVuY3kvU291bENvcmVzL0dyZWF0ZXJTb3VsQ29yZU1hbmEiLCJzY2FsZSI6MSwicmVhbG0iOiJwb2UyIn1d/1437190de2/GreaterSoulCoreMana.png',
    sources: [
      { kind: 'exchange', type: 'SoulCores' },
      { kind: 'exchange', type: 'Idols' }
    ]
  },
  {
    id: 'ritual-omens',
    name: 'Ritual Omens',
    description: 'Omens from the Ritual mechanic (not the Abyss omens or the Expedition Sagas).',
    icon:
      'https://web.poecdn.com/gen/image/WzI1LDE0LHsiZiI6IjJESXRlbXMvQ3VycmVuY3kvT21lbnMvVm9vZG9vT21lbnMzUmVkIiwic2NhbGUiOjEsInJlYWxtIjoicG9lMiJ9XQ/9cfdcc9e1a/VoodooOmens3Red.png',
    sources: [
      // Every Ritual-category item except the 8 Abyss omens and the 4 Expedition Sagas (per poe.ninja's
      // item-source data, checked 2026-12-17). Exact names, so a brand-new omen shows up until it is checked.
      {
        kind: 'exchange',
        type: 'Ritual',
        exclude: {
          names: [
            'Omen of Light',
            'Omen of Abyssal Echoes',
            'Omen of Sinistral Necromancy',
            'Omen of Putrefaction',
            'Omen of Dextral Necromancy',
            'Omen of the Blackblooded',
            'Omen of the Liege',
            'Omen of the Sovereign',
            "Uhtred's Saga",
            "Olroth's Saga",
            "Vorana's Saga",
            "Medved's Saga"
          ]
        }
      }
    ]
  },
  {
    id: 'liquid-emotions',
    name: 'Liquid Emotions',
    description: 'Liquid emotions for Delirium.',
    icon:
      'https://web.poecdn.com/gen/image/WzI1LDE0LHsiZiI6IjJESXRlbXMvQ3VycmVuY3kvRGlzdGlsbGVkRW1vdGlvbnMvRGlzdGlsbGVkUGFyYW5vaWEiLCJzY2FsZSI6MSwicmVhbG0iOiJwb2UyIn1d/279e807e8f/DistilledParanoia.png',
    sources: [{ kind: 'exchange', type: 'Delirium' }]
  },
  {
    id: 'catalysts',
    name: 'Catalysts',
    description: 'Catalysts, Breach splinters and breachstones.',
    icon:
      'https://web.poecdn.com/gen/image/WzI1LDE0LHsiZiI6IjJESXRlbXMvQ3VycmVuY3kvQnJlYWNoL0JyZWFjaENhdGFseXN0TWFuYSIsInNjYWxlIjoxLCJyZWFsbSI6InBvZTIifV0/61d3a7a832/BreachCatalystMana.png',
    sources: [{ kind: 'exchange', type: 'Breach' }]
  },
  {
    id: 'forgemarks',
    name: 'Forgemarks & Bloodmarks',
    description: 'Forgemarks and Bloodmarks.',
    icon:
      'https://assets.poe.ninja/poe2/items/stackablecurrency/crimsoniron.webp',
    sources: [{ kind: 'exchange', type: 'Forgemarks' }]
  }
]

/**
 * One selectable item type of a user-made environment: a source of a built-in category (so "Omens" appears under
 * Abyssal, Expedition and Ritual Omens, each with that category's own matchers).
 */
export interface ItemType {
  /** Stable key, `${categoryId}:${source.type}`; what a `CustomEnvironment` stores and `/api/resolve` accepts. */
  key: string
  categoryId: string
  categoryName: string
  categoryIcon?: string
  /** `categoryLabel(kind, type)`, e.g. "Runes" or "Omens". */
  label: string
}

/** The key of a source of the built-in category `categoryId`. */
export const itemTypeKey = (categoryId: string, source: { type: string }): string => `${categoryId}:${source.type}`

/** Every source of every built-in category, in built-in order. */
export const BUILTIN_ITEM_TYPES: ItemType[] = BUILTIN_ENVIRONMENTS.flatMap((env) =>
  env.sources.map((s) => ({
    key: itemTypeKey(env.id, s),
    categoryId: env.id,
    categoryName: env.name,
    ...(env.icon ? { categoryIcon: env.icon } : {}),
    label: categoryLabel(s.kind, s.type)
  }))
)

const SOURCE_BY_ITEM_KEY = new Map<string, EnvironmentSource>(
  BUILTIN_ENVIRONMENTS.flatMap((env) => env.sources.map((s) => [itemTypeKey(env.id, s), s] as const))
)

/** Copies of the built-in sources the keys name, in the given order; null if any key is unknown. */
export function expandItemTypes(keys: readonly string[]): EnvironmentSource[] | null {
  const out: EnvironmentSource[] = []
  for (const key of keys) {
    const source = typeof key === 'string' ? SOURCE_BY_ITEM_KEY.get(key) : undefined
    if (!source) return null
    out.push(structuredClone(source))
  }
  return out
}

/** Content written to <userData>/environments.json when it does not exist (JSON with comments). */
export const ENVIRONMENTS_FILE_TEMPLATE = `// poe2-econ custom categories (JSON with // and /* */ comments allowed).
// An entry with the same "id" as a built-in category overrides it.
// Remove the leading "//" of the example below to enable it, then restart or refresh the app.
//
// "icon" is optional: an https image URL on web.poecdn.com, or a poe.ninja item icon (https://assets.poe.ninja/poe2/items/...).
//
// Each source is one poe.ninja item type ("kind": "exchange" | "stash"; "type" as in the README).
// Without "include" every item of that type is used; "exclude" is applied after "include".
// A matcher matches an item if ANY of its criteria match (regexes are case-insensitive):
//   ids        exchange id / stash detailsId
//   names      exact item names
//   nameRegex  regex on the item name
//   imageRegex regex on the item image / icon URL
[
  // {
  //   "id": "my-breach",
  //   "name": "Breach (mine)",
  //   "description": "Catalysts plus a few fragments",
  //   "icon": "https://web.poecdn.com/gen/image/WzI1LDE0LHsiZiI6IjJESXRlbXMvQ3VycmVuY3kvQnJlYWNoL0JyZWFjaENhdGFseXN0TWFuYSIsInNjYWxlIjoxLCJyZWFsbSI6InBvZTIifV0/61d3a7a832/BreachCatalystMana.png",
  //   "sources": [
  //     { "kind": "exchange", "type": "Breach" },
  //     {
  //       "kind": "exchange",
  //       "type": "Fragments",
  //       "include": { "nameRegex": "breach" },
  //       "exclude": { "names": ["Breachlord Sac"] }
  //     }
  //   ]
  // }
]
`

/** Removes // and /* *\/ comments outside of string literals. */
export function stripJsonComments(text: string): string {
  let out = ''
  let i = 0
  let inString = false
  while (i < text.length) {
    const c = text[i]
    const n = text[i + 1]
    if (inString) {
      out += c
      if (c === '\\' && i + 1 < text.length) {
        out += n
        i += 2
        continue
      }
      if (c === '"') inString = false
      i++
    } else if (c === '"') {
      inString = true
      out += c
      i++
    } else if (c === '/' && n === '/') {
      while (i < text.length && text[i] !== '\n') i++
    } else if (c === '/' && n === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++
      i += 2
    } else {
      out += c
      i++
    }
  }
  return out
}

/** Removes commas that directly precede `]` or `}` (outside strings). Expects comment-free text. */
export function stripTrailingCommas(text: string): string {
  let out = ''
  let inString = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (inString) {
      out += c
      if (c === '\\' && i + 1 < text.length) out += text[++i]
      else if (c === '"') inString = false
    } else if (c === '"') {
      inString = true
      out += c
    } else if (c === ',') {
      let j = i + 1
      while (j < text.length && /\s/.test(text[j])) j++
      if (text[j] === ']' || text[j] === '}') continue
      out += c
    } else {
      out += c
    }
  }
  return out
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const isStringArray = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === 'string')

/** An icon we can display: an https URL on web.poecdn.com, or a poe.ninja item icon that the icon mirror can serve. */
export function isIconUrl(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > 1000) return false
  if (ninjaIconKey(v) !== null) return true
  try {
    const u = new URL(v)
    return u.protocol === 'https:' && u.hostname === 'web.poecdn.com'
  } catch {
    return false
  }
}

function validateMatcher(raw: unknown, where: string): { matcher?: ItemMatcher; error?: string } {
  if (!isObj(raw)) return { error: `${where} must be an object` }
  const m: ItemMatcher = {}
  if (raw.ids !== undefined) {
    if (!isStringArray(raw.ids)) return { error: `${where}.ids must be an array of strings` }
    m.ids = raw.ids
  }
  if (raw.names !== undefined) {
    if (!isStringArray(raw.names)) return { error: `${where}.names must be an array of strings` }
    m.names = raw.names
  }
  for (const k of ['nameRegex', 'imageRegex'] as const) {
    const v = raw[k]
    if (v === undefined) continue
    if (typeof v !== 'string') return { error: `${where}.${k} must be a string` }
    try {
      new RegExp(v, 'i')
    } catch {
      return { error: `${where}.${k} is not a valid regular expression` }
    }
    m[k] = v
  }
  return { matcher: m }
}

export function validateEnvironment(raw: unknown): { env?: Environment; error?: string } {
  if (!isObj(raw)) return { error: 'entry is not an object' }
  if (typeof raw.id !== 'string' || !raw.id.trim()) return { error: 'missing "id"' }
  if (typeof raw.name !== 'string' || !raw.name.trim()) return { error: 'missing "name"' }
  if (raw.description !== undefined && typeof raw.description !== 'string')
    return { error: '"description" must be a string' }
  if (raw.icon !== undefined && !isIconUrl(raw.icon))
    return { error: '"icon" must be an https URL on web.poecdn.com or a poe.ninja item icon' }
  if (!Array.isArray(raw.sources) || raw.sources.length === 0)
    return { error: '"sources" must be a non-empty array' }
  const sources: EnvironmentSource[] = []
  for (const [i, s] of raw.sources.entries()) {
    const where = `sources[${i}]`
    if (!isObj(s)) return { error: `${where} must be an object` }
    if (s.kind !== 'exchange' && s.kind !== 'stash') return { error: `${where}.kind must be "exchange" or "stash"` }
    if (typeof s.type !== 'string' || !findCategory(s.kind, s.type))
      return { error: `${where}.type "${String(s.type)}" is not a known ${s.kind} category` }
    const src: EnvironmentSource = { kind: s.kind, type: s.type }
    for (const k of ['include', 'exclude'] as const) {
      if (s[k] === undefined) continue
      const r = validateMatcher(s[k], `${where}.${k}`)
      if (r.error) return { error: r.error }
      src[k] = r.matcher
    }
    sources.push(src)
  }
  const env: Environment = { id: raw.id.trim(), name: raw.name.trim(), sources }
  if (raw.description) env.description = raw.description
  if (raw.icon !== undefined) env.icon = raw.icon as string
  return { env }
}

/** Parses the user's environments file; invalid entries are skipped and reported through `warn`. */
const withoutBom = (t: string): string => (t.charCodeAt(0) === 0xfeff ? t.slice(1) : t)

export function parseUserEnvironments(text: string, warn: (msg: string) => void = () => {}): Environment[] {
  let data: unknown
  try {
    data = JSON.parse(stripTrailingCommas(stripJsonComments(withoutBom(text))))
  } catch (e) {
    warn(`environments.json is not valid JSON: ${(e as Error).message}`)
    return []
  }
  if (!Array.isArray(data)) {
    warn('environments.json must contain an array of categories')
    return []
  }
  const out: Environment[] = []
  const seen = new Set<string>()
  for (const [i, raw] of data.entries()) {
    const r = validateEnvironment(raw)
    if (!r.env) {
      warn(`environments.json entry #${i}: ${r.error}`)
    } else if (seen.has(r.env.id)) {
      warn(`environments.json entry #${i}: duplicate id "${r.env.id}" ignored (the first occurrence wins)`)
    } else {
      seen.add(r.env.id)
      out.push(r.env)
    }
  }
  return out
}

/**
 * A user entry with the same id replaces the built-in (keeping its position); new ids are appended.
 * If the user list repeats an id, the first occurrence wins.
 */
export function mergeEnvironments(builtins: Environment[], user: Environment[]): Environment[] {
  const byId = new Map<string, Environment>()
  for (const e of user) if (!byId.has(e.id)) byId.set(e.id, e)
  const merged = builtins.map((b) => byId.get(b.id) ?? b)
  const known = new Set(builtins.map((b) => b.id))
  const seen = new Set<string>()
  for (const u of user) {
    if (known.has(u.id) || seen.has(u.id)) continue
    seen.add(u.id)
    merged.push(u)
  }
  return merged
}

/** Built-ins merged with the user's environments text; problems are returned as warnings (nothing throws). */
export function environmentsFromText(text: string, builtins: Environment[] = BUILTIN_ENVIRONMENTS): EnvironmentsResult {
  const warnings: string[] = []
  const user = parseUserEnvironments(text, (m) => warnings.push(m))
  return { environments: mergeEnvironments(builtins, user), warnings }
}
