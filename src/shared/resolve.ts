// Pure: turns the raw poe.ninja overviews into the rows of one environment. No I/O.
import { categoryLabel } from './categories'
import type {
  Core,
  Environment,
  EnvironmentSource,
  ExchangeOverview,
  ItemMatcher,
  Overview,
  ResolveResult,
  Row,
  SourceError,
  SourceKind,
  StashOverview
} from './types'

export function sourceKey(s: { kind: SourceKind; type: string }): string {
  return `${s.kind}:${s.type}`
}

interface Candidate {
  /** exchange id, or stash detailsId */
  id: string
  name: string
  image: string
}

interface CompiledMatcher {
  ids: Set<string>
  names: Set<string>
  nameRe: RegExp | null
  imageRe: RegExp | null
  /** A regex criterion that failed to compile: counts as a criterion that never matches. */
  hasBrokenRegex: boolean
}

function compileRegex(src: string | undefined): { re: RegExp | null; broken: boolean } {
  if (!src) return { re: null, broken: false }
  try {
    return { re: new RegExp(src, 'i'), broken: false }
  } catch {
    return { re: null, broken: true }
  }
}

/** Returns null when the matcher has no non-empty criteria (= "no filter"). */
function compileMatcher(m: ItemMatcher | undefined): CompiledMatcher | null {
  if (!m) return null
  const ids = new Set((m.ids ?? []).filter(Boolean))
  const names = new Set((m.names ?? []).filter(Boolean).map((n) => n.toLowerCase()))
  const nameRe = compileRegex(m.nameRegex)
  const imageRe = compileRegex(m.imageRegex)
  const hasBrokenRegex = nameRe.broken || imageRe.broken
  if (!ids.size && !names.size && !nameRe.re && !imageRe.re && !hasBrokenRegex) return null
  return { ids, names, nameRe: nameRe.re, imageRe: imageRe.re, hasBrokenRegex }
}

function matches(m: CompiledMatcher, c: Candidate): boolean {
  if (m.ids.has(c.id)) return true
  if (m.names.has(c.name.toLowerCase())) return true
  if (m.nameRe?.test(c.name)) return true
  if (m.imageRe?.test(c.image)) return true
  return false
}

function selected(source: EnvironmentSource): (c: Candidate) => boolean {
  const include = compileMatcher(source.include)
  const exclude = compileMatcher(source.exclude)
  return (c) => (!include || matches(include, c)) && !(exclude && matches(exclude, c))
}

function sparkFields(s: { data?: (number | null)[]; totalChange?: number | null } | undefined) {
  const out: { change7d?: number; sparkline?: (number | null)[] } = {}
  if (s && Array.isArray(s.data)) out.sparkline = s.data
  if (s && typeof s.totalChange === 'number') out.change7d = s.totalChange
  return out
}

/** `scale` converts the source's primary currency into the chosen core's primary. */
function exchangeRows(source: EnvironmentSource, ov: ExchangeOverview, scale: number): Row[] {
  const keep = selected(source)
  const items = new Map(ov.items.map((i) => [i.id, i]))
  const label = categoryLabel('exchange', source.type)
  const rows: Row[] = []
  for (const line of ov.lines) {
    const item = items.get(line.id)
    if (!item || typeof item.name !== 'string' || !Number.isFinite(line.primaryValue)) continue
    if (!keep({ id: item.id, name: item.name, image: item.image })) continue
    const row: Row = {
      key: `exchange:${source.type}:${item.id}`,
      kind: 'exchange',
      sourceType: source.type,
      categoryLabel: label,
      id: item.id,
      detailsId: item.detailsId,
      name: item.name,
      icon: item.image,
      valuePrimary: line.primaryValue * scale,
      ...sparkFields(line.sparkline)
    }
    if (Number.isFinite(line.volumePrimaryValue)) row.volumePrimary = line.volumePrimaryValue! * scale
    rows.push(row)
  }
  return rows
}

function stashRows(source: EnvironmentSource, ov: StashOverview, scale: number): Row[] {
  const keep = selected(source)
  const label = categoryLabel('stash', source.type)
  const rows: Row[] = []
  for (const line of ov.lines) {
    if (typeof line.name !== 'string' || !Number.isFinite(line.primaryValue)) continue
    if (!keep({ id: line.detailsId, name: line.name, image: line.icon ?? '' })) continue
    const row: Row = {
      key: `stash:${source.type}:${line.id}`,
      kind: 'stash',
      sourceType: source.type,
      categoryLabel: label,
      id: String(line.id),
      detailsId: line.detailsId,
      name: line.name,
      icon: line.icon,
      valuePrimary: line.primaryValue * scale,
      ...sparkFields(line.sparkLine)
    }
    if (line.baseType) row.baseType = line.baseType
    if (line.variant) row.variant = line.variant
    if (typeof line.corrupted === 'boolean') row.corrupted = line.corrupted
    if (typeof line.listingCount === 'number') row.listingCount = line.listingCount
    rows.push(row)
  }
  return rows
}

export function resolveEnvironment(
  env: Environment,
  overviewsBySourceKey: Record<string, Overview | undefined>,
  errorsBySourceKey: Record<string, string | undefined> = {}
): ResolveResult {
  const errors: SourceError[] = []
  // Sources of one environment can overlap (the same item type from two built-in categories): rows are unique by `row.key`, the first wins.
  const byKey = new Map<string, Row>()

  // The core is taken from the first exchange overview, falling back to stash.
  let core: Core | null = null
  for (const kind of ['exchange', 'stash'] as const) {
    for (const source of env.sources) {
      const ov = overviewsBySourceKey[sourceKey(source)]
      if (!core && source.kind === kind && ov?.core) core = ov.core
    }
  }

  for (const source of env.sources) {
    const key = sourceKey(source)
    const ov = overviewsBySourceKey[key]
    if (!ov) {
      errors.push({ source: key, message: errorsBySourceKey[key] ?? 'No data available for this source' })
      continue
    }
    try {
      // Values are expressed in the source's own primary currency; rescale them into the chosen core's.
      let scale = 1
      if (core && ov.core.primary !== core.primary) {
        const rate = core.rates[ov.core.primary]
        if (!Number.isFinite(rate) || rate <= 0) {
          errors.push({
            source: key,
            message: `Cannot convert prices from ${ov.core.primary} to ${core.primary}: no exchange rate`
          })
          continue
        }
        scale = 1 / rate
      }
      const rows =
        source.kind === 'exchange'
          ? exchangeRows(source, ov as ExchangeOverview, scale)
          : stashRows(source, ov as StashOverview, scale)
      for (const row of rows) if (!byKey.has(row.key)) byKey.set(row.key, row)
    } catch (e) {
      errors.push({ source: key, message: `Unexpected data: ${(e as Error).message}` })
    }
  }

  // Two sources may share a poe.ninja type (e.g. the Omens of Abyssal and of Ritual Omens): report each failure once.
  const seenErrors = new Set<string>()
  const distinct = errors.filter((e) => {
    const id = `${e.source}|${e.message}`
    if (seenErrors.has(id)) return false
    seenErrors.add(id)
    return true
  })
  return { core, rows: [...byKey.values()], errors: distinct }
}
