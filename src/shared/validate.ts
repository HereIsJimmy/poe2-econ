// Cheap shape checks for poe.ninja responses; a body failing them is never cached or resolved.
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function hasCore(v: Record<string, unknown>): boolean {
  const core = v.core
  return isObj(core) && typeof core.primary === 'string' && isObj(core.rates)
}

export function isLeagues(body: unknown): boolean {
  return Array.isArray(body) && body.every((l) => isObj(l) && typeof l.id === 'string')
}

export function isExchangeOverview(body: unknown): boolean {
  return isObj(body) && hasCore(body) && Array.isArray(body.lines) && Array.isArray(body.items)
}

export function isStashOverview(body: unknown): boolean {
  return isObj(body) && hasCore(body) && Array.isArray(body.lines)
}

export function overviewValidator(kind: 'exchange' | 'stash'): (body: unknown) => boolean {
  return kind === 'exchange' ? isExchangeOverview : isStashOverview
}
