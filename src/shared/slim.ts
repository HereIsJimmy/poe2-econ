// Slim projections of poe.ninja overviews: only the fields `resolveEnvironment` reads. They keep the payload that
// crosses from the Durable Object to the Worker (and the Worker's own CPU) small. Pure and input-independent.
import type {
  ExchangeItem,
  ExchangeLine,
  ExchangeOverview,
  Overview,
  SourceKind,
  Sparkline,
  StashLine,
  StashOverview
} from './types'

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function slimSparkline(s: unknown): Sparkline | undefined {
  if (!isObj(s)) return undefined
  return { data: Array.isArray(s.data) ? (s.data as (number | null)[]) : [], totalChange: (s.totalChange as number | null) ?? null }
}

function slimExchange(body: ExchangeOverview): ExchangeOverview {
  const lines: ExchangeLine[] = []
  const wanted = new Set<string>()
  for (const l of body.lines) {
    if (!isObj(l)) continue
    const line: ExchangeLine = { id: l.id as string, primaryValue: l.primaryValue as number }
    if (l.volumePrimaryValue !== undefined) line.volumePrimaryValue = l.volumePrimaryValue as number
    const sp = slimSparkline(l.sparkline)
    if (sp) line.sparkline = sp
    lines.push(line)
    wanted.add(line.id)
  }
  const items: ExchangeItem[] = []
  for (const i of body.items) {
    if (!isObj(i) || !wanted.has(i.id as string)) continue
    items.push({
      id: i.id as string,
      name: i.name as string,
      image: i.image as string,
      category: i.category as string,
      detailsId: i.detailsId as string
    })
  }
  return { core: body.core, lines, items }
}

function slimStash(body: StashOverview): StashOverview {
  const lines: StashLine[] = []
  for (const l of body.lines) {
    if (!isObj(l)) continue
    const line = { id: l.id, detailsId: l.detailsId, name: l.name, icon: l.icon, primaryValue: l.primaryValue } as StashLine
    for (const k of ['baseType', 'variant', 'corrupted', 'listingCount', 'category'] as const) if (l[k] !== undefined) (line as Record<string, unknown>)[k] = l[k]
    const sp = slimSparkline(l.sparkLine)
    if (sp) line.sparkLine = sp
    lines.push(line)
  }
  return { core: body.core, lines }
}

/** Expects a body that already passed `overviewValidator(kind)`. */
export function slimOverview(kind: SourceKind, body: Overview): Overview {
  return kind === 'exchange' ? slimExchange(body as ExchangeOverview) : slimStash(body as StashOverview)
}
