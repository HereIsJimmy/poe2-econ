#!/usr/bin/env node
// Dev tooling (never used by the app at runtime): looks up poe.ninja's item "Source:" data, filters items by
// source / crafting input, and checks that the built-in Expedition environment is still in sync with it.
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
const DEFAULT_MAX_AGE_DAYS = 7
const MAX_NO_SOURCE_SHARE = 0.05
const MAX_CONCURRENT = 2
const STALE_MESSAGE = 'stale cache: run discovery (see SKILL.md)'

class ExitError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

const HELP = `Usage: node item-sources.mjs [mode] [options]

Modes (default: --check-expedition)
  --check-expedition       Is the built-in Expedition environment in sync with poe.ninja's item sources?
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
 * Guards against a changed shard layout (the index is found heuristically): names the project itself already
 * relies on (the Runes exclude list and every other exact name in the built-in environments) must resolve.
 */
function checkLayout(index, project) {
  const known = new Set()
  for (const env of project.BUILTIN_ENVIRONMENTS)
    for (const src of env.sources) for (const m of [src.include, src.exclude]) for (const n of m?.names ?? []) known.add(n)
  if (!known.size) return
  const found = [...known].filter((n) => index.byName.has(n) || index.lowerName.has(n.toLowerCase()))
  if (found.length < Math.ceil(known.size * 0.8))
    throw new ExitError(2, `unexpected item data layout: only ${found.length} of ${known.size} names the environments rely on resolve (the data format may have changed; the script needs updating)`)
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

/** Rules that live next to the script (config.json): today the sources the Expedition environment accepts for runes. */
function loadConfig() {
  const file = join(skillDir, 'config.json')
  let value
  try {
    value = JSON.parse(readFileSync(file, 'utf8'))
  } catch (e) {
    throw new ExitError(2, `cannot read ${file}: ${e.message}`)
  }
  const allowed = value?.expedition?.runes?.allowedSources
  if (!Array.isArray(allowed) || !allowed.length || !allowed.every((x) => typeof x === 'string' && x.trim()))
    throw new ExitError(2, `${file}: expedition.runes.allowedSources must be a non-empty array of source names`)
  return { runesAllowedSources: allowed.map((x) => x.trim()) }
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
 * Expedition environment vs. poe.ninja's sources:
 *  1. the Runes exclude list must equal the live runes that have source data but none from an allowed source
 *     (config.json, matched on the top-level path element, case-insensitively);
 *  2. every item with an Expedition source must be in the environment (using the project's real resolveEnvironment).
 */
async function checkExpedition(ctx) {
  const { project, index } = ctx
  const env = project.BUILTIN_ENVIRONMENTS.find((e) => e.id === 'expedition')
  if (!env) throw new ExitError(2, 'no built-in environment with id "expedition"')
  const exchange = project.CATEGORIES.filter((c) => c.kind === 'exchange')
  const overviews = new Map()
  for (const c of exchange) overviews.set(c.type, await fetchOverview(ctx, c))
  const priced = new Map(exchange.map((c) => [c.type, liveNames(c, overviews.get(c.type))]))
  const hasExpedition = (name) => lookup(index, name).sources.some((s) => (s.path[0] ?? '').toLowerCase() === 'expedition')

  // (2) first: the project's real resolve over the live overviews. Its errors mean the check cannot be trusted.
  const overviewsByKey = {}
  for (const s of env.sources) if (overviews.has(s.type) && s.kind === 'exchange') overviewsByKey[project.sourceKey(s)] = overviews.get(s.type)
  const resolved = project.resolveEnvironment(env, overviewsByKey)
  if (resolved.errors.length)
    throw new ExitError(2, `resolving the Expedition environment reported errors, so the check is not trustworthy:\n${resolved.errors.map((e) => `  ${e.source}: ${e.message}`).join('\n')}`)

  // Coverage canary: the Runes category and everything the environment shows should all have source data.
  checkCoverage([...new Set([...priced.get('Runes'), ...resolved.rows.map((r) => r.name)])], index)

  // (1) Runes exclude list. Membership comes from the overview's `items` (priced or not), so a rune that is
  // momentarily unpriced does not flap between "remove" and "add".
  const runesSource = env.sources.find((s) => s.kind === 'exchange' && s.type === 'Runes')
  const excluded = runesSource?.exclude?.names ?? []
  const runeCategory = exchange.find((c) => c.type === 'Runes')
  const listed = listedNames(runeCategory, overviews.get('Runes'), priced.get('Runes'))
  const allowedLower = new Set(ctx.config.runesAllowedSources.map((x) => x.toLowerCase()))
  const hasAllowedSource = (sources) => sources.some((r) => allowedLower.has((r.path[0] ?? '').toLowerCase()))
  // Runes without any source data are never auto-excluded: they are reported as info only.
  const noSourceData = [...listed].filter((n) => !lookup(index, n).sources.length)
  const noSourceLower = new Set(noSourceData.map((n) => n.toLowerCase()))
  const shouldExclude = [...listed].filter((n) => {
    const sources = lookup(index, n).sources
    return sources.length > 0 && !hasAllowedSource(sources)
  })
  // resolve.ts compares exclude names case-insensitively, so do the same
  const excludedLower = new Set(excluded.map((n) => n.toLowerCase()))
  const shouldExcludeLower = new Set(shouldExclude.map((n) => n.toLowerCase()))
  const listedLower = new Set([...listed].map((n) => n.toLowerCase()))
  const toAdd = shouldExclude
    .filter((n) => !excludedLower.has(n.toLowerCase()))
    .map((name) => ({ name, sources: lookup(index, name).sources.map((s) => s.text) }))
  const toRemove = []
  const notListed = []
  const excludedNoSource = []
  for (const name of excluded) {
    const lower = name.toLowerCase()
    if (shouldExcludeLower.has(lower)) continue
    if (noSourceLower.has(lower)) excludedNoSource.push(name)
    else if (listedLower.has(lower))
      toRemove.push({ name, reason: 'has an allowed source', sources: lookup(index, name).sources.map((s) => s.text) })
    else notListed.push(name)
  }
  const notes = []
  if (!runesSource) notes.push('the environment has no exchange Runes source')
  else if (runesSource.include) notes.push('the Runes source has an include matcher; this check assumes all runes are included')
  const runes = {
    live: priced.get('Runes').length,
    listed: listed.size,
    allowedSources: ctx.config.runesAllowedSources,
    shouldExclude: shouldExclude.length,
    excluded: excluded.length,
    toAdd,
    toRemove,
    notListed,
    noSourceData: noSourceData.filter((n) => !excludedLower.has(n.toLowerCase())),
    excludedNoSource,
    notes,
    inSync: !toAdd.length && !toRemove.length && !notes.length
  }

  const included = new Set(resolved.rows.map((r) => `${r.sourceType}\u0000${r.name}`))
  const missing = []
  for (const c of exchange) {
    for (const name of priced.get(c.type)) {
      const sources = lookup(index, name).sources
      const expedition = sources.filter((s) => (s.path[0] ?? '').toLowerCase() === 'expedition')
      if (expedition.length && !included.has(`${c.type}\u0000${name}`))
        missing.push({ category: c.type, name, sources: expedition.map((s) => s.text), onlyExpedition: expedition.length === sources.length })
    }
  }
  const withoutExpeditionSource = resolved.rows
    .filter((r) => r.sourceType !== 'Runes' && !hasExpedition(r.name))
    .map((r) => ({ category: r.sourceType, name: r.name, sources: lookup(index, r.name).sources.map((s) => s.text) }))

  return {
    league: ctx.league,
    categoriesChecked: exchange.length,
    environmentRows: resolved.rows.length,
    runes,
    missing,
    withoutExpeditionSource,
    drift: !runes.inSync || missing.length > 0
  }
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

function printCheck(c, ctx) {
  header(ctx)
  out('\nExpedition environment vs poe.ninja item sources')
  out(`\n[1] Runes: allowed sources ${c.runes.allowedSources.join(', ')}`)
  out(`    runes listed ${c.runes.listed} (${c.runes.live} priced); with source data but none allowed ${c.runes.shouldExclude}; exclude.names ${c.runes.excluded}`)
  if (c.runes.inSync) out('    IN SYNC')
  for (const n of c.runes.notes) out(`    NOTE: ${n}`)
  if (c.runes.toAdd.length) {
    out('    ADD to exclude.names:')
    for (const r of c.runes.toAdd) out(`      + ${r.name}  (sources: ${r.sources.join('; ')})`)
  }
  if (c.runes.toRemove.length) {
    out('    REMOVE from exclude.names:')
    for (const r of c.runes.toRemove) out(`      - ${r.name}  (${r.reason}${r.sources.length ? `; sources: ${r.sources.join('; ')}` : ''})`)
  }
  for (const n of c.runes.noSourceData) out(`    info: "${n}" has no source data, so it stays included (not auto-excluded)`)
  for (const n of c.runes.excludedNoSource) out(`    info: "${n}" is in exclude.names but has no source data to verify it (not drift)`)
  for (const n of c.runes.notListed) out(`    info: "${n}" is in exclude.names but not currently listed by poe.ninja (not drift)`)
  out(`\n[2] Expedition-sourced items missing from the environment (all ${c.categoriesChecked} exchange categories)`)
  if (!c.missing.length) out('    none')
  for (const m of c.missing) out(`    ${m.category}: ${m.name}  <-  ${m.sources.join('; ')}${m.onlyExpedition ? ' (Expedition only)' : ''}`)
  out(`\n    info: environment items outside Runes without an Expedition source: ${c.withoutExpeditionSource.length} (not drift)`)
  for (const m of c.withoutExpeditionSource) out(`      ${m.category}: ${m.name}  [${m.sources.join('; ') || 'no source data'}]`)
  out(`\nenvironment resolves to ${c.environmentRows} rows. RESULT: ${c.drift ? 'DRIFT (see above)' : 'in sync'}`)
}

// ---------------------------------------------------------------------------------------------------------------

async function main() {
  const { values } = parseArgs({
    options: {
      item: { type: 'string', multiple: true },
      category: { type: 'string', multiple: true },
      'all-exchange': { type: 'boolean' },
      'check-expedition': { type: 'boolean' },
      'save-discovery': { type: 'string' },
      source: { type: 'string' },
      via: { type: 'string' },
      league: { type: 'string' },
      json: { type: 'boolean' },
      'cache-dir': { type: 'string' },
      shared: { type: 'string' },
      'max-age-days': { type: 'string' },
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
  const checkMode = values['check-expedition'] || (!items.length && !categoriesWanted.length && !values['all-exchange'])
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
  checkLayout(index, project)
  const ctx = { http, project, index, discovery, cacheDir, league: null, overviews: new Map(), config: loadConfig() }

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
  if (checkMode) for (const c of project.CATEGORIES) if (c.kind === 'exchange') needed.set(`${c.kind}:${c.type}`, c)
  // Category lookups also fetch the Runes category once as the data-coverage canary.
  const runes = project.CATEGORIES.find((c) => c.kind === 'exchange' && c.type === 'Runes')
  if (wantedCategories.length && runes) needed.set(`${runes.kind}:${runes.type}`, runes)
  const needsLive = needed.size > 0
  http.setBudget(needsLive ? (values.league ? 0 : 1) + needed.size : 0)
  if (needsLive) ctx.league = await pickLeague(http, project, values.league)

  const result = {}
  let code = 0
  if (items.length) result.items = itemMode(index, items)
  if (wantedCategories.length) {
    // Not every category has full source data (some Fragments and Lineage gems legitimately have none), so the
    // staleness canary is the Runes category, which is fully covered.
    if (runes) {
      const ov = await fetchOverview(ctx, runes)
      checkCoverage(liveNames(runes, ov), index)
    }
    result.categories = await categoryMode(ctx, wantedCategories, filter)
  }
  if (checkMode) {
    result.check = await checkExpedition(ctx)
    if (result.check.drift) code = 1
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
