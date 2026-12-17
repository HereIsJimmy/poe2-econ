#!/usr/bin/env node
// Dev tooling (never used by the app at runtime): looks up poe.ninja's item "Source:" data, filters items by
// source / crafting input, and checks that the built-in environments are still in sync with it (the rules and
// coverage checks of config.json: item lists chosen by source, such as the Expedition runes or the Abyss omens).
// The source data is poe.ninja INTERNAL static data (assets.poe.ninja/d/<hash>.json), not the documented API.
// See SKILL.md for the workflow. Node 24+, no dependencies.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { register } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const skillDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = resolve(skillDir, '..', '..', '..')
const ASSETS = 'https://assets.poe.ninja'
const MAX_API_REQUESTS_CEILING = 25
const MAX_CHECK_API_REQUESTS = 16
const DEFAULT_MAX_AGE_DAYS = 7
const MAX_NO_SOURCE_SHARE = 0.05
const MAX_CONCURRENT = 2
const STALE_MESSAGE = 'stale cache: run discovery (see SKILL.md)'
// Layout guard names used when config.json is not loaded (everything but --check): the 14 Perfect runes and some omens.
const FALLBACK_LAYOUT_NAMES = [
  'Perfect Adept Rune', 'Perfect Body Rune', 'Perfect Charging Rune', 'Perfect Desert Rune', 'Perfect Glacial Rune',
  'Perfect Inspiration Rune', 'Perfect Iron Rune', 'Perfect Mind Rune', 'Perfect Rebirth Rune', 'Perfect Resolve Rune',
  'Perfect Robust Rune', 'Perfect Stone Rune', 'Perfect Storm Rune', 'Perfect Ward Rune',
  'Omen of Chance', 'Omen of Light', 'Omen of Whittling', 'Omen of Abyssal Echoes', "Uhtred's Saga"
]

class ExitError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

const HELP = `Usage: node item-sources.mjs [mode] [options]

Modes (default: --check)
  --check                  Are the built-in environments in sync with poe.ninja's item sources (rules, coverage and orphan
                           checks; reads config.json, which only this mode needs)?
  --check-expedition       Alias of --check
  --item "<name>"          Sources of an item (repeatable; bases exact-or-case-insensitive, uniques case-insensitive)
  --category <Type>        Group a category's live items by source (repeatable, e.g. Runes, Fragments, UniqueWeapons)
  --all-exchange           Same for every exchange category
  --save-discovery <f|->   Validate a discovery JSON (from discover-item-info.js) and store it in the cache

Filters (with --category / --all-exchange)
  --source <text>          Keep sources whose top-level path element equals <text> (case-insensitive)
  --via <text>             Keep sources whose via / socketed / path contains <text> (case-insensitive)

Options
  --league <id>            League id (default: the first league poe.ninja returns)
  --json                   Machine-readable output
  --cache-dir <dir>        Cache directory (default: .claude/skills/poe-item-sources/.cache)
  --config <file>          Rules file for --check (default: config.json next to SKILL.md)
  --max-age-days <n>       Treat a discovery older than <n> days as stale, exit 3 (default 7, 0 disables)
  --shared <dir>           Use another copy of src/shared (testing, e.g. to simulate drift)

Exit codes: 0 in sync / ok, 1 drift, 2 error, 3 stale or missing cache (run discovery).`

// ---------------------------------------------------------------------------------------------------------------
// cache: discovery + immutable d/<hash>.json files

function discoveryShapeError(d) {
  if (typeof d !== 'object' || d === null || Array.isArray(d)) return 'not a JSON object'
  if (typeof d.files !== 'object' || d.files === null) return 'missing "files"'
  const hash = /^[0-9a-f]{8,}$/
  if (!hash.test(String(d.files.core ?? ''))) return 'files.core is missing or not a hash'
  const shards = Object.keys(d.files).filter((k) => /^bases-/.test(k))
  if (!shards.length) return 'no files.bases-* entries'
  for (const k of ['core', ...shards]) if (!hash.test(String(d.files[k] ?? ''))) return `files.${k} is not a hash`
  if (typeof d.discoveredAt !== 'string') return 'missing "discoveredAt"'
  return null
}

/** The browser result may arrive JSON-encoded once more (a string holding the JSON, or an "ERROR: ..." string). */
function decodeDiscovery(text) {
  let value = JSON.parse(text)
  if (typeof value === 'string') {
    if (value.trim().startsWith('ERROR')) throw new ExitError(2, `discovery failed in the browser: ${value.trim().slice(0, 200)}`)
    value = JSON.parse(value)
  }
  return value
}

function saveDiscovery(cacheDir, source) {
  let text
  try {
    text = source === '-' ? readFileSync(0, 'utf8') : readFileSync(source, 'utf8')
  } catch (e) {
    throw new ExitError(2, `cannot read discovery from ${source}: ${e.message}`)
  }
  let value
  const trimmed = text.replace(/^\uFEFF/, '').trim()
  try {
    value = decodeDiscovery(trimmed)
  } catch (e) {
    if (e instanceof ExitError) throw e
    const hint = trimmed.startsWith('ERROR') ? `: ${trimmed.slice(0, 200)}` : ''
    throw new ExitError(2, `discovery is not valid JSON${hint}`)
  }
  const problem = discoveryShapeError(value)
  if (problem) throw new ExitError(2, `discovery rejected: ${problem}`)
  mkdirSync(cacheDir, { recursive: true })
  writeFileSync(join(cacheDir, 'item-info.json'), JSON.stringify(value, null, 2))
  return value
}

function loadDiscovery(cacheDir, maxAgeDays) {
  const file = join(cacheDir, 'item-info.json')
  if (!existsSync(file)) throw new ExitError(3, STALE_MESSAGE)
  let value
  try {
    value = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    throw new ExitError(3, STALE_MESSAGE)
  }
  if (discoveryShapeError(value)) throw new ExitError(3, STALE_MESSAGE)
  if (maxAgeDays > 0) {
    const age = (Date.now() - Date.parse(value.discoveredAt)) / 86_400_000
    if (!Number.isFinite(age)) throw new ExitError(3, STALE_MESSAGE)
    if (age > maxAgeDays) throw new ExitError(3, `stale cache: discovery is ${Math.floor(age)} days old, run discovery (see SKILL.md)`)
  }
  return value
}

// ---------------------------------------------------------------------------------------------------------------
// network: at most 2 concurrent requests, no retries, descriptive User-Agent

function makeHttp() {
  const version = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')).version
  const headers = { 'user-agent': `poe2-econ/${version} (dev tooling)`, accept: 'application/json' }
  let active = 0
  const queue = []
  const limited = (fn) =>
    new Promise((resolveFn, reject) => {
      const run = () => {
        active++
        fn().then(resolveFn, reject).finally(() => {
          active--
          queue.shift()?.()
        })
      }
      if (active < MAX_CONCURRENT) run()
      else queue.push(run)
    })
  let apiRequests = 0
  let budget = 0
  return {
    /** The run's economy API budget: 1 (league list) + the distinct categories needed, at most the hard ceiling. */
    setBudget(n) {
      if (n > MAX_API_REQUESTS_CEILING) throw new ExitError(2, `this run would need ${n} economy API calls (ceiling ${MAX_API_REQUESTS_CEILING})`)
      budget = n
    },
    /** Documented economy API (counted against the request budget). */
    api(url) {
      if (++apiRequests > budget) throw new ExitError(2, `request budget of ${budget} economy API calls exceeded`)
      return limited(async () => {
        const res = await fetch(url, { headers })
        if (!res.ok) {
          await res.body?.cancel().catch(() => {})
          throw new ExitError(2, `HTTP ${res.status} from ${url}`)
        }
        return res.json()
      })
    },
    /** Static item data. 403/404 means the hashes moved: the discovery cache is stale. */
    data(url) {
      return limited(async () => {
        const res = await fetch(url, { headers })
        if (res.status === 403 || res.status === 404) {
          await res.body?.cancel().catch(() => {})
          throw new ExitError(3, STALE_MESSAGE)
        }
        if (!res.ok) {
          await res.body?.cancel().catch(() => {})
          throw new ExitError(2, `HTTP ${res.status} from ${url}`)
        }
        return res.json()
      })
    },
    apiRequests: () => apiRequests
  }
}

async function loadFile(http, cacheDir, hash) {
  const file = join(cacheDir, 'd', `${hash}.json`)
  if (existsSync(file)) {
    try {
      return JSON.parse(readFileSync(file, 'utf8'))
    } catch {
      /* corrupt cache file: download it again */
    }
  }
  const body = await http.data(`${ASSETS}/d/${hash}.json`)
  mkdirSync(join(cacheDir, 'd'), { recursive: true })
  writeFileSync(file, JSON.stringify(body))
  return body
}

// ---------------------------------------------------------------------------------------------------------------
// the source index: item name -> sources

/** Collects every `name -> [int, ...]` map found anywhere in `node` (the layout of the shards may change). */
function collectIndexMaps(node, into, depth = 0) {
  if (typeof node !== 'object' || node === null || depth > 6) return
  for (const [key, value] of Object.entries(node)) {
    if (Array.isArray(value)) {
      if (value.length && value.every((v) => Number.isInteger(v))) into.push([key, value])
    } else collectIndexMaps(value, into, depth + 1)
  }
}

function buildIndex(core, shards) {
  const entries = core.sources?.entries
  if (!Array.isArray(entries)) throw new ExitError(2, 'unexpected core.json layout (no sources.entries)')
  const byName = new Map()
  for (const shard of shards) {
    const pairs = []
    collectIndexMaps(shard, pairs)
    for (const [name, idx] of pairs) {
      const set = byName.get(name) ?? new Set()
      for (const i of idx) set.add(i)
      byName.set(name, set)
    }
  }
  const lowerName = new Map()
  for (const name of byName.keys()) if (!lowerName.has(name.toLowerCase())) lowerName.set(name.toLowerCase(), name)
  const uniques = core.sources.uniques ?? {}
  return { entries, byName, lowerName, uniques, baseCount: byName.size, uniqueCount: Object.keys(uniques).length }
}

/**
 * Guards against a changed shard layout (the index is found heuristically): exact names that must resolve. With a
 * config these are the include.names / exclude.names of the environments its rules check, without one (everything
 * but --check) a fixed list, so a config typo cannot break plain lookups.
 */
function checkLayout(index, project, config) {
  const known = new Set()
  if (!config) for (const n of FALLBACK_LAYOUT_NAMES) known.add(n)
  else
    for (const rule of config.rules) {
      const env = project.BUILTIN_ENVIRONMENTS.find((e) => e.id === rule.environment)
      for (const src of env?.sources ?? [])
        if (src.kind === 'exchange' && src.type.toLowerCase() === rule.category.toLowerCase())
          for (const n of src[rule.mode]?.names ?? []) known.add(n)
    }
  if (!known.size) return
  const found = [...known].filter((n) => index.byName.has(n) || index.lowerName.has(n.toLowerCase()))
  if (found.length < Math.ceil(known.size * 0.8))
    throw new ExitError(2, `unexpected item data layout: only ${found.length} of ${known.size} names the ${config ? 'config rules rely on' : 'layout guard expects'} resolve (the data format may have changed; the script needs updating)`)
}

/** Too many live items without any source data means the cached hashes predate the current game data. */
function checkCoverage(names, index) {
  if (!names.length) return
  const missing = names.filter((n) => !lookup(index, n).sources.length)
  if (missing.length / names.length > MAX_NO_SOURCE_SHARE)
    throw new ExitError(3, `stale cache: item data looks outdated (${missing.length} of ${names.length} live items have no source data): run discovery (see SKILL.md)`)
}

function recordsOf(entry) {
  const paths = Array.isArray(entry.paths) && entry.paths.length ? entry.paths : [[]]
  return paths.map((path) => ({
    relation: entry.relation,
    path,
    via: entry.via ?? null,
    socketed: entry.socketed ?? null,
    certainty: entry.certainty ?? 'sourced'
  }))
}

function describe(r) {
  let s = `${r.relation}: ${r.path.join(' > ')}`
  if (r.via) s += ` via ${r.via}`
  if (r.socketed) s += ` socketed ${r.socketed}`
  if (r.certainty !== 'sourced') s += ' [unverified]'
  return s
}

/** Sources of one item name: bases (exact, then case-insensitive) plus uniques (case-insensitive). */
function lookup(index, name) {
  const indexes = new Set()
  const kinds = []
  const baseName = index.byName.has(name) ? name : index.lowerName.get(name.toLowerCase())
  if (baseName) {
    kinds.push('base')
    for (const i of index.byName.get(baseName)) indexes.add(i)
  }
  const unique = index.uniques[name.toLowerCase()]
  if (unique && Array.isArray(unique.entries)) {
    kinds.push('unique')
    for (const i of unique.entries) indexes.add(i)
  }
  const seen = new Set()
  const sources = []
  for (const i of indexes) {
    const entry = index.entries[i]
    if (!entry) continue
    for (const r of recordsOf(entry)) {
      const text = describe(r)
      if (seen.has(text)) continue
      seen.add(text)
      sources.push({ ...r, text })
    }
  }
  return { found: kinds.length > 0, kinds, sources }
}

// ---------------------------------------------------------------------------------------------------------------
// project code (TypeScript, loaded with Node's type stripping)

async function loadProject(sharedDir) {
  // Drop only Node's "Type Stripping is an experimental feature" warning; every other warning still shows.
  const emitWarning = process.emitWarning
  process.emitWarning = (warning, ...args) => {
    const type = typeof args[0] === 'string' ? args[0] : args[0]?.type
    if (type === 'ExperimentalWarning' && /type stripping/i.test(String(warning?.message ?? warning))) return
    return emitWarning.call(process, warning, ...args)
  }
  register(pathToFileURL(join(skillDir, 'scripts', 'ts-resolve.mjs')))
  const load = (name) => import(pathToFileURL(join(sharedDir, name)).href)
  try {
    const [categories, resolveMod, environments, urls, validate] = await Promise.all(
      ['categories.ts', 'resolve.ts', 'environments.ts', 'urls.ts', 'validate.ts'].map(load)
    )
    return {
      CATEGORIES: categories.CATEGORIES,
      resolveEnvironment: resolveMod.resolveEnvironment,
      sourceKey: resolveMod.sourceKey,
      BUILTIN_ENVIRONMENTS: environments.BUILTIN_ENVIRONMENTS,
      leaguesUrl: urls.leaguesUrl,
      exchangeOverviewUrl: urls.exchangeOverviewUrl,
      stashOverviewUrl: urls.stashOverviewUrl,
      isLeagues: validate.isLeagues,
      overviewValidator: validate.overviewValidator
    }
  } catch (e) {
    throw new ExitError(2, `cannot load the project's TypeScript from ${sharedDir}: ${e.message}`)
  }
}

// ---------------------------------------------------------------------------------------------------------------
// live items (documented economy API)

async function pickLeague(http, project, wanted) {
  if (wanted) return wanted
  const body = await http.api(project.leaguesUrl())
  if (!project.isLeagues(body) || !body.length) throw new ExitError(2, 'unexpected leagues response from poe.ninja')
  return body[0].id
}

/**
 * Rules that live next to the script (config.json): per environment and category, which item sources a rule
 * allows (and whether the environment lists the others as an exclude or the allowed ones as an include), plus the
 * coverage checks (every item with one of these sources must be included by the environment).
 */
function loadConfig(file) {
  let value
  try {
    value = JSON.parse(readFileSync(file, 'utf8'))
  } catch (e) {
    throw new ExitError(2, `cannot read ${file}: ${e.message}`)
  }
  const bad = (msg) => new ExitError(2, `${file}: ${msg}`)
  const sourceNames = (v, where) => {
    if (!Array.isArray(v) || !v.length || !v.every((x) => typeof x === 'string' && x.trim()))
      throw bad(`${where} must be a non-empty array of source names`)
    return v.map((x) => x.trim())
  }
  if (!Array.isArray(value?.rules)) throw bad('"rules" must be an array')
  if (!Array.isArray(value?.coverage)) throw bad('"coverage" must be an array')
  const seen = new Set()
  const rules = value.rules.map((r, i) => {
    const where = `rules[${i}]`
    if (typeof r?.environment !== 'string' || typeof r?.category !== 'string') throw bad(`${where} needs "environment" and "category" strings`)
    if (r.mode !== 'include' && r.mode !== 'exclude') throw bad(`${where}.mode must be "include" or "exclude"`)
    const key = `${r.environment}\u0000${r.category.toLowerCase()}`
    if (seen.has(key)) throw bad(`${where} repeats environment "${r.environment}" + category "${r.category}"`)
    seen.add(key)
    return { environment: r.environment, category: r.category, mode: r.mode, allowedSources: sourceNames(r.allowedSources, `${where}.allowedSources`) }
  })
  const coverage = value.coverage.map((c, i) => {
    if (typeof c?.environment !== 'string') throw bad(`coverage[${i}] needs an "environment" string`)
    return { environment: c.environment, sources: sourceNames(c.sources, `coverage[${i}].sources`) }
  })
  return { rules, coverage }
}

/** One request per `kind:type` per run, however many modes need it. */
function fetchOverview(ctx, category) {
  const key = `${category.kind}:${category.type}`
  if (!ctx.overviews.has(key)) ctx.overviews.set(key, fetchOverviewUncached(ctx.http, ctx.project, ctx.league, category))
  return ctx.overviews.get(key)
}

async function fetchOverviewUncached(http, project, league, category) {
  const url = (category.kind === 'exchange' ? project.exchangeOverviewUrl : project.stashOverviewUrl)(league, category.type)
  const body = await http.api(url)
  if (!project.overviewValidator(category.kind)(body)) throw new ExitError(2, `unexpected overview shape for ${category.type}`)
  return body
}

/** Names the overview lists at all (exchange `items`), priced or not; stash has priced lines only. */
function listedNames(category, overview, priced) {
  if (category.kind !== 'exchange') return new Set(priced)
  return new Set([...overview.items.map((i) => i.name).filter((n) => typeof n === 'string'), ...priced])
}

/** Names of the items that have a price line, in poe.ninja's order, without duplicates. */
function liveNames(category, overview) {
  const names = []
  if (category.kind === 'exchange') {
    const items = new Map(overview.items.map((i) => [i.id, i]))
    for (const line of overview.lines) {
      const item = items.get(line.id)
      if (item && typeof item.name === 'string') names.push(item.name)
    }
  } else {
    for (const line of overview.lines) if (typeof line.name === 'string') names.push(line.name)
  }
  return [...new Set(names)]
}

// ---------------------------------------------------------------------------------------------------------------
// filters

function makeFilter(opts) {
  const source = opts.source?.toLowerCase()
  const via = opts.via?.toLowerCase()
  const active = Boolean(source || via)
  const matches = (r) => {
    if (source && (r.path[0] ?? '').toLowerCase() !== source) return false
    if (via) {
      const hay = [r.via, r.socketed, r.path.join(' > ')].filter(Boolean).join(' | ').toLowerCase()
      if (!hay.includes(via)) return false
    }
    return true
  }
  return { active, matches }
}

// ---------------------------------------------------------------------------------------------------------------
// modes

function itemMode(index, names) {
  return names.map((name) => {
    const r = lookup(index, name)
    return { name, found: r.found, kinds: r.kinds, sources: r.sources }
  })
}

async function categoryMode(ctx, categories, filter) {
  const results = []
  for (const category of categories) {
    const overview = await fetchOverview(ctx, category)
    const names = liveNames(category, overview)
    const rows = names.map((name) => ({ name, ...lookup(ctx.index, name) }))
    if (!filter.active) {
      const groups = new Map()
      let unsourced = 0
      for (const row of rows) {
        if (!row.sources.length) unsourced++
        for (const s of row.sources) groups.set(s.text, (groups.get(s.text) ?? 0) + 1)
      }
      results.push({
        type: category.type,
        kind: category.kind,
        live: names.length,
        groups: [...groups].map(([source, count]) => ({ source, count })).sort((a, b) => b.count - a.count || a.source.localeCompare(b.source)),
        noSourceData: unsourced
      })
    } else {
      const matching = []
      for (const row of rows) {
        const hits = row.sources.filter(filter.matches)
        if (hits.length) matching.push({ name: row.name, only: hits.length === row.sources.length, sources: hits.map((h) => h.text) })
      }
      results.push({ type: category.type, kind: category.kind, live: names.length, matching })
    }
  }
  return results
}

/**
 * Environments vs. poe.ninja's sources, driven by config.json:
 *  rules     the environment's include.names / exclude.names for a category must equal what the allowed sources
 *            imply (matched on the top-level path element of an item's sources, case-insensitively);
 *  coverage  every exchange item with one of the listed sources must be included by the environment (using the
 *            project's real resolveEnvironment);
 *  orphans   for a category used by several rules, every listed item with source data must be shown by at least one
 *            built-in environment (overlaps are only reported).
 */
function planCheck(project, config) {
  const category = (kind, type) => project.CATEGORIES.find((x) => x.kind === kind && x.type === type)
  const envs = new Map()
  for (const id of [...config.rules.map((r) => r.environment), ...config.coverage.map((c) => c.environment)]) {
    if (envs.has(id)) continue
    const env = project.BUILTIN_ENVIRONMENTS.find((e) => e.id === id)
    if (!env) throw new ExitError(2, `config.json refers to environment "${id}", which is not a built-in environment`)
    envs.set(id, env)
  }
  const needed = new Map()
  const add = (c) => needed.set(`${c.kind}:${c.type}`, c)
  const rules = config.rules.map((rule) => {
    const c = project.CATEGORIES.find((x) => x.kind === 'exchange' && x.type.toLowerCase() === rule.category.toLowerCase())
    if (!c) throw new ExitError(2, `config.json: the rule for "${rule.environment}" names an unknown exchange category "${rule.category}"`)
    add(c)
    return { ...rule, category: c.type }
  })
  // Categories used by several rules: every built-in environment showing them takes part in the orphan check.
  const resolveEnvs = new Map(envs)
  const shared = new Map()
  for (const type of new Set(rules.map((r) => r.category)))
    if (rules.filter((r) => r.category === type).length > 1) {
      const showing = project.BUILTIN_ENVIRONMENTS.filter((e) => e.sources.some((s) => s.kind === 'exchange' && s.type === type))
      shared.set(type, showing.map((e) => e.id))
      for (const e of showing) resolveEnvs.set(e.id, e)
    }
  for (const env of resolveEnvs.values())
    for (const s of env.sources) {
      const c = category(s.kind, s.type)
      if (!c) throw new ExitError(2, `environment "${env.id}" uses an unknown category ${s.kind}:${s.type}`)
      add(c)
    }
  // coverage looks at every exchange item, wherever it is listed
  if (config.coverage.length) for (const c of project.CATEGORIES) if (c.kind === 'exchange') add(c)
  return { envs, resolveEnvs, shared, needed, rules }
}

/**
 * The names list of the source a rule is about. Exits 2 (structural error, not drift) when the environment does not
 * look as the rule expects: missing or ambiguous source, no names list, or matcher criteria this check cannot compare.
 */
function ruleTarget(rule, env) {
  const where = `rule ${rule.environment}/${rule.category} (${rule.mode})`
  const sources = env.sources.filter((s) => s.kind === 'exchange' && s.type === rule.category)
  if (!sources.length) throw new ExitError(2, `${where}: environment "${env.id}" has no exchange ${rule.category} source`)
  if (sources.length > 1) throw new ExitError(2, `${where}: environment "${env.id}" has several exchange ${rule.category} sources (ambiguous)`)
  const source = sources[0]
  const names = source[rule.mode]?.names
  if (!Array.isArray(names)) throw new ExitError(2, `${where}: the ${rule.category} source of "${env.id}" has no ${rule.mode}.names list`)
  const other = rule.mode === 'include' ? 'exclude' : 'include'
  if (source[other]) throw new ExitError(2, `${where}: the ${rule.category} source of "${env.id}" also has an ${other} matcher, which this check does not model`)
  const extra = Object.keys(source[rule.mode]).filter((k) => k !== 'names')
  if (extra.length) throw new ExitError(2, `${where}: the ${rule.mode} matcher of "${env.id}" also uses ${extra.join(', ')}, but this check only compares ${rule.mode}.names`)
  return names
}

function evalRule(ctx, rule, env, overview) {
  const { index } = ctx
  const category = ctx.project.CATEGORIES.find((c) => c.kind === 'exchange' && c.type === rule.category)
  const current = ruleTarget(rule, env)
  // Membership comes from the overview's `items` (priced or not), so an item that is momentarily unpriced does
  // not flap between "remove" and "add".
  const listed = [...listedNames(category, overview, liveNames(category, overview))]
  const allowedLower = new Set(rule.allowedSources.map((x) => x.toLowerCase()))
  const allowed = (sources) => sources.some((r) => allowedLower.has((r.path[0] ?? '').toLowerCase()))
  const sourcesOf = (n) => lookup(index, n).sources
  const noData = listed.filter((n) => !sourcesOf(n).length)
  const expected = listed.filter((n) => {
    const s = sourcesOf(n)
    return s.length > 0 && (rule.mode === 'include' ? allowed(s) : !allowed(s))
  })
  // resolve.ts compares matcher names case-insensitively, so do the same
  const lower = (arr) => new Set(arr.map((n) => n.toLowerCase()))
  const currentLower = lower(current)
  const expectedLower = lower(expected)
  const listedLower = lower(listed)
  const noDataLower = lower(noData)
  const toAdd = expected
    .filter((n) => !currentLower.has(n.toLowerCase()))
    .map((name) => ({ name, sources: sourcesOf(name).map((s) => s.text) }))
  const toRemove = []
  const notListed = []
  const unverifiable = []
  for (const name of current) {
    const l = name.toLowerCase()
    if (expectedLower.has(l)) continue
    if (noDataLower.has(l)) unverifiable.push(name)
    else if (listedLower.has(l))
      toRemove.push({ name, reason: rule.mode === 'include' ? 'has no allowed source' : 'has an allowed source', sources: sourcesOf(name).map((s) => s.text) })
    else notListed.push(name)
  }
  return {
    environment: rule.environment,
    category: rule.category,
    mode: rule.mode,
    allowedSources: rule.allowedSources,
    listed: listed.length,
    expected: expected.length,
    current: current.length,
    toAdd,
    toRemove,
    notListed,
    unverifiable,
    noSourceData: noData.filter((n) => !currentLower.has(n.toLowerCase())),
    inSync: !toAdd.length && !toRemove.length
  }
}

async function checkEnvironments(ctx, plan) {
  const { project, index, config } = ctx
  const exchange = project.CATEGORIES.filter((c) => c.kind === 'exchange')
  const overviews = new Map()
  for (const c of plan.needed.values()) overviews.set(`${c.kind}:${c.type}`, await fetchOverview(ctx, c))
  const priced = (c) => liveNames(c, overviews.get(`${c.kind}:${c.type}`))

  // The project's real resolve over the live overviews. Its errors mean the check cannot be trusted.
  const resolved = new Map()
  for (const env of plan.resolveEnvs.values()) {
    const byKey = {}
    for (const s of env.sources) byKey[project.sourceKey(s)] = overviews.get(`${s.kind}:${s.type}`)
    const r = project.resolveEnvironment(env, byKey)
    if (r.errors.length)
      throw new ExitError(2, `resolving the "${env.id}" environment reported errors, so the check is not trustworthy:\n${r.errors.map((e) => `  ${e.source}: ${e.message}`).join('\n')}`)
    resolved.set(env.id, r)
  }

  // Staleness canary: everything the rules look at, and everything the covered environments show, should have source
  // data. It runs before the layout guard: a stale cache is exit 3, not a layout error.
  const canary = new Set()
  for (const rule of plan.rules) for (const c of exchange) if (c.type === rule.category) for (const n of priced(c)) canary.add(n)
  for (const cov of config.coverage) for (const r of resolved.get(cov.environment).rows) canary.add(r.name)
  checkCoverage([...canary], index)
  ctx.guard()

  const environments = []
  for (const [id, env] of plan.envs) {
    const rules = plan.rules
      .filter((r) => r.environment === id)
      .map((r) => evalRule(ctx, r, env, overviews.get(`exchange:${r.category}`)))
    const cov = config.coverage.find((c) => c.environment === id)
    let coverage = null
    if (cov) {
      const sourcesLower = new Set(cov.sources.map((x) => x.toLowerCase()))
      const matches = (sources) => sources.filter((s) => sourcesLower.has((s.path[0] ?? '').toLowerCase()))
      const rows = resolved.get(id).rows
      const included = new Set(rows.map((r) => `${r.sourceType}\u0000${r.name}`))
      const missing = []
      for (const c of exchange)
        for (const name of priced(c)) {
          const sources = lookup(index, name).sources
          const hit = matches(sources)
          if (hit.length && !included.has(`${c.type}\u0000${name}`))
            missing.push({ category: c.type, name, sources: hit.map((s) => s.text), onlyThese: hit.length === sources.length })
        }
      // categories governed by a rule are shown by their rule, not by the coverage sources
      const governed = new Set(rules.map((r) => r.category))
      const withoutSource = rows
        .filter((r) => !governed.has(r.sourceType) && !matches(lookup(index, r.name).sources).length)
        .map((r) => ({ category: r.sourceType, name: r.name, sources: lookup(index, r.name).sources.map((s) => s.text) }))
      coverage = { sources: cov.sources, categoriesChecked: exchange.length, missing, withoutSource }
    }
    environments.push({ id, name: env.name, rows: resolved.get(id).rows.length, rules, coverage })
  }

  // Orphans and overlaps in categories shared by several rules: which built-in environment shows each listed item.
  const shared = []
  for (const [type, envIds] of plan.shared) {
    const category = exchange.find((c) => c.type === type)
    const shownBy = new Map()
    for (const id of envIds)
      for (const r of resolved.get(id).rows)
        if (r.sourceType === type) shownBy.set(r.name.toLowerCase(), [...(shownBy.get(r.name.toLowerCase()) ?? []), id])
    const listed = [...listedNames(category, overviews.get(`exchange:${type}`), priced(category))]
    const orphans = []
    const overlaps = []
    for (const name of listed) {
      const sources = lookup(index, name).sources
      if (!sources.length) continue
      const by = shownBy.get(name.toLowerCase()) ?? []
      if (!by.length) orphans.push({ name, sources: sources.map((s) => s.text) })
      else if (by.length > 1) overlaps.push({ name, environments: by })
    }
    // adding an item to an exclude list hides it from that environment: flag it when no other one shows it
    for (const e of environments)
      for (const r of e.rules)
        if (r.category === type && r.mode === 'exclude')
          for (const a of r.toAdd) a.orphanIfApplied = !(shownBy.get(a.name.toLowerCase()) ?? []).some((id) => id !== e.id)
    shared.push({ category: type, environments: envIds, orphans, overlaps })
  }
  const drift =
    environments.some((e) => e.rules.some((r) => !r.inSync) || (e.coverage?.missing.length ?? 0) > 0) ||
    shared.some((x) => x.orphans.length > 0)
  return { league: ctx.league, environments, shared, drift }
}

// ---------------------------------------------------------------------------------------------------------------
// text output

const out = (line = '') => process.stdout.write(`${line}\n`)

function header(ctx) {
  const d = ctx.discovery
  out(`poe.ninja item sources (internal data, offline dev tool) | discovery ${d.discoveredAt} v${d.version} | ${ctx.index.baseCount} items + ${ctx.index.uniqueCount} uniques indexed`)
  if (ctx.league) out(`league: ${ctx.league}`)
}

function printItems(results) {
  for (const r of results) {
    out(`${r.name}${r.found ? ` (${r.kinds.join(' + ')})` : ''}`)
    if (!r.sources.length) out(r.found ? '  no source recorded' : '  not found in poe.ninja item data')
    for (const s of r.sources) out(`  ${s.text}`)
  }
}

function printCategories(results, filter) {
  for (const r of results) {
    if (!filter.active) {
      out(`\n== ${r.type} (${r.kind}): ${r.live} live items ==`)
      for (const g of r.groups) out(`  ${String(g.count).padStart(4)}  ${g.source}`)
      if (r.noSourceData) out(`  ${String(r.noSourceData).padStart(4)}  (no source data)`)
    } else {
      const only = r.matching.filter((m) => m.only).length
      out(`\n== ${r.type} (${r.kind}): ${r.matching.length} of ${r.live} live items match${only ? `, ${only} only match` : ''} ==`)
      for (const m of r.matching) out(`  ${m.name}${m.only ? ' (only)' : ''}  <-  ${m.sources.join('; ')}`)
    }
  }
}

function printRule(r) {
  out(`  [rules] ${r.category} (${r.mode}): allowed sources ${r.allowedSources.join(', ')}`)
  out(`    ${r.listed} listed; expected ${r.mode}.names ${r.expected}; current ${r.current}`)
  if (r.inSync) out('    IN SYNC')
  if (r.toAdd.length) {
    out(`    ADD to ${r.mode}.names:`)
    for (const x of r.toAdd)
      out(`      + ${x.name}  (sources: ${x.sources.join('; ')})${x.orphanIfApplied ? '  [excluded here and not shown by any other environment]' : ''}`)
  }
  if (r.toRemove.length) {
    out(`    REMOVE from ${r.mode}.names:`)
    for (const x of r.toRemove) out(`      - ${x.name}  (${x.reason}${x.sources.length ? `; sources: ${x.sources.join('; ')}` : ''})`)
  }
  const noDataText = r.mode === 'include' ? 'so it is not included (never auto-included)' : 'so it stays included (never auto-excluded)'
  for (const n of r.noSourceData) out(`    info: "${n}" has no source data, ${noDataText}`)
  for (const n of r.unverifiable) out(`    info: "${n}" is in ${r.mode}.names but has no source data to verify it (not drift)`)
  for (const n of r.notListed) out(`    info: "${n}" is in ${r.mode}.names but not currently listed by poe.ninja (not drift)`)
}

function printCheck(c, ctx) {
  header(ctx)
  for (const e of c.environments) {
    out(`\n== Environment ${e.id} (${e.name}): resolves to ${e.rows} rows ==`)
    for (const r of e.rules) printRule(r)
    if (e.coverage) {
      const cv = e.coverage
      out(`  [coverage] items with source ${cv.sources.join(' / ')} missing from the environment (all ${cv.categoriesChecked} exchange categories)`)
      if (!cv.missing.length) out('    none')
      for (const m of cv.missing) out(`    ${m.category}: ${m.name}  <-  ${m.sources.join('; ')}${m.onlyThese ? ' (only this source)' : ''}`)
      out(`    info: environment items not from ${cv.sources.join(' / ')}: ${cv.withoutSource.length} (not drift)`)
      for (const m of cv.withoutSource) out(`      ${m.category}: ${m.name}  [${m.sources.join('; ') || 'no source data'}]`)
    }
  }
  for (const x of c.shared) {
    out(`\n== Shared category ${x.category} (shown by: ${x.environments.join(', ')}) ==`)
    if (!x.orphans.length) out('  no orphans: every listed item with source data is shown by a built-in environment')
    else out('  ORPHANS (listed with source data, shown by no built-in environment):')
    for (const o of x.orphans) out(`    - ${o.name}  (sources: ${o.sources.join('; ')})`)
    for (const o of x.overlaps) out(`  info: "${o.name}" is shown by several environments: ${o.environments.join(', ')} (not drift)`)
  }
  out(`\nRESULT: ${c.drift ? 'DRIFT (see above)' : 'in sync'}`)
}

// ---------------------------------------------------------------------------------------------------------------

async function main() {
  const { values } = parseArgs({
    options: {
      item: { type: 'string', multiple: true },
      category: { type: 'string', multiple: true },
      'all-exchange': { type: 'boolean' },
      check: { type: 'boolean' },
      'check-expedition': { type: 'boolean' },
      'save-discovery': { type: 'string' },
      source: { type: 'string' },
      via: { type: 'string' },
      league: { type: 'string' },
      json: { type: 'boolean' },
      'cache-dir': { type: 'string' },
      shared: { type: 'string' },
      'max-age-days': { type: 'string' },
      config: { type: 'string' },
      help: { type: 'boolean', short: 'h' }
    },
    strict: true
  })
  if (values.help) return out(HELP)
  const cacheDir = resolve(values['cache-dir'] ?? join(skillDir, '.cache'))

  if (values['save-discovery'] !== undefined) {
    const d = saveDiscovery(cacheDir, values['save-discovery'])
    out(`saved discovery (${d.discoveredAt}, v${d.version}, ${Object.keys(d.files).length} files) to ${join(cacheDir, 'item-info.json')}`)
    return
  }

  const items = values.item ?? []
  const categoriesWanted = values.category ?? []
  const filter = makeFilter(values)
  const checkMode = values.check || values['check-expedition'] || (!items.length && !categoriesWanted.length && !values['all-exchange'])
  if (filter.active && !categoriesWanted.length && !values['all-exchange'])
    throw new ExitError(2, '--source/--via need --category or --all-exchange')

  const maxAge = values['max-age-days'] === undefined ? DEFAULT_MAX_AGE_DAYS : Number(values['max-age-days'])
  if (!Number.isFinite(maxAge) || maxAge < 0) throw new ExitError(2, '--max-age-days needs a number >= 0 (0 disables the age check)')
  const discovery = loadDiscovery(cacheDir, maxAge)
  const http = makeHttp()
  const project = await loadProject(resolve(values.shared ?? join(repoRoot, 'src', 'shared')))
  const core = await loadFile(http, cacheDir, discovery.files.core)
  const shardKeys = Object.keys(discovery.files).filter((k) => /^bases-/.test(k)).sort()
  const shards = await Promise.all(shardKeys.map((k) => loadFile(http, cacheDir, discovery.files[k])))
  const index = buildIndex(core, shards)
  // config.json is only needed (and only validated) by --check
  const config = checkMode ? loadConfig(resolve(values.config ?? join(skillDir, 'config.json'))) : null
  // The layout guard runs after the staleness canary (a stale cache also makes names stop resolving), so it is
  // triggered by whichever mode runs the canary first; lookups without live data run it right away.
  let guarded = false
  const guard = () => {
    if (guarded) return
    guarded = true
    checkLayout(index, project, config)
  }
  const ctx = { http, project, index, discovery, cacheDir, league: null, overviews: new Map(), config, guard }

  // Which categories this run needs (deduplicated), and with them the economy API budget.
  const wantedCategories = values['all-exchange']
    ? project.CATEGORIES.filter((c) => c.kind === 'exchange')
    : [
        ...new Map(
          categoriesWanted.map((t) => {
            const c = project.CATEGORIES.find((x) => x.type.toLowerCase() === t.toLowerCase())
            if (!c) throw new ExitError(2, `unknown category "${t}" (known: ${project.CATEGORIES.map((x) => x.type).join(', ')})`)
            return [`${c.kind}:${c.type}`, c]
          })
        ).values()
      ]
  const needed = new Map(wantedCategories.map((c) => [`${c.kind}:${c.type}`, c]))
  const plan = checkMode ? planCheck(project, config) : null
  if (plan) {
    const calls = (values.league ? 0 : 1) + plan.needed.size
    if (calls > MAX_CHECK_API_REQUESTS)
      throw new ExitError(2, `config.json and the built-in environments would need ${calls} economy API calls for the check (limit ${MAX_CHECK_API_REQUESTS}); trim the rules, coverage or environments`)
    for (const [k, c] of plan.needed) needed.set(k, c)
  }
  // Category lookups also fetch the Runes category once as the data-coverage canary.
  const runes = project.CATEGORIES.find((c) => c.kind === 'exchange' && c.type === 'Runes')
  if (wantedCategories.length && runes) needed.set(`${runes.kind}:${runes.type}`, runes)
  const needsLive = needed.size > 0
  http.setBudget(needsLive ? (values.league ? 0 : 1) + needed.size : 0)
  if (needsLive) ctx.league = await pickLeague(http, project, values.league)

  const result = {}
  let code = 0
  if (wantedCategories.length) {
    // Not every category has full source data (some Fragments and Lineage gems legitimately have none), so the
    // staleness canary is the Runes category, which is fully covered.
    if (runes) {
      const ov = await fetchOverview(ctx, runes)
      checkCoverage(liveNames(runes, ov), index)
    }
    guard()
    result.categories = await categoryMode(ctx, wantedCategories, filter)
  }
  if (checkMode) {
    result.check = await checkEnvironments(ctx, plan)
    if (result.check.drift) code = 1
  }
  if (items.length) {
    guard()
    result.items = itemMode(index, items)
  }

  if (values.json) {
    out(JSON.stringify({ league: ctx.league, discoveredAt: discovery.discoveredAt, apiRequests: http.apiRequests(), ...result }, null, 2))
  } else {
    if (result.check) printCheck(result.check, ctx)
    else header(ctx)
    if (result.items) printItems(result.items)
    if (result.categories) printCategories(result.categories, filter)
    if (needsLive) out(`\neconomy API requests: ${http.apiRequests()} (budget ${(values.league ? 0 : 1) + needed.size})`)
  }
  process.exitCode = code
}

// Set the exit code and let in-flight requests finish instead of calling process.exit(): on Windows an abrupt exit
// during an open fetch can trip a libuv assertion.
main().catch((e) => {
  process.exitCode = e instanceof ExitError ? e.code : 2
  process.stderr.write(`${e instanceof ExitError ? e.message : `error: ${e?.message ?? e}`}
`)
})
