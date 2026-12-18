import type { Core } from './types'

/** Converts a value expressed in core.primary into `currency`; null when the rate is unknown. */
export function convertValue(valuePrimary: number, core: Core, currency: string): number | null {
  if (currency === core.primary) return valuePrimary
  const rate = core.rates[currency]
  return typeof rate === 'number' ? valuePrimary * rate : null
}

/** <1 -> 2 significant digits, >=1000 -> "1.2k", otherwise up to 1 decimal below 100. */
export function formatNumber(n: number): string {
  if (!Number.isFinite(n)) return '-'
  const a = Math.abs(n)
  if (a === 0) return '0'
  if (a < 1) return String(Number(n.toPrecision(2)))
  if (a >= 1_000_000) return `${trimZero(n / 1_000_000)}M`
  if (a >= 1000) return `${trimZero(n / 1000)}k`
  if (a >= 100) return String(Math.round(n))
  return trimZero(n)
}

function trimZero(n: number): string {
  return String(Number(n.toFixed(1)))
}

export function formatPercent(n: number): string {
  const s = Math.abs(n) >= 100 ? Math.round(n).toString() : n.toFixed(1)
  return `${n > 0 ? '+' : ''}${s}%`
}

/** "updated ..." text for the age of `fetchedAt` (ISO time) at `now` (ms); '' when unknown. Compact is the short form. */
export function formatUpdated(fetchedAt: string | null | undefined, now: number, compact: boolean): string {
  if (!fetchedAt) return ''
  const mins = Math.max(0, Math.floor((now - Date.parse(fetchedAt)) / 60_000))
  if (mins < 1) return compact ? '<1min.' : 'updated just now'
  if (mins < 60) return compact ? `${mins}min.` : `updated ${mins} min ago`
  const h = Math.floor(mins / 60)
  return compact ? `${h}h ${mins % 60}min.` : `updated ${h} h ${mins % 60} min ago`
}
