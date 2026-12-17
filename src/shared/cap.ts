// Keeps a web response small: the Worker caps what it sends so a big environment stays within its CPU budget.
import type { ResolvedEnvironment } from './types'

/** Rows one web response may carry; beyond this the most valuable rows are kept. */
export const MAX_RESPONSE_ROWS = 500
/** Only this many (most valuable) rows keep their 7-day sparkline in a web response; the % change stays on all. */
export const MAX_SPARKLINE_ROWS = 250

/**
 * Keeps the Worker's CPU and the response small for big environments (for example all 24 categories, ~1450 rows):
 * the most valuable rows win and only the top rows keep their sparkline. `categoryTotals` (rows per category label,
 * counted before any cut) lets the UI show real totals on its chips. Returns the result unchanged when it is within
 * the limits. Only the web Worker uses it; the desktop app is never capped.
 */
export function capResolved(r: ResolvedEnvironment): ResolvedEnvironment {
  if (r.rows.length <= MAX_SPARKLINE_ROWS) return r
  const categoryTotals: Record<string, number> = {}
  for (const row of r.rows) categoryTotals[row.categoryLabel] = (categoryTotals[row.categoryLabel] ?? 0) + 1
  const rows = [...r.rows].sort((a, b) => b.valuePrimary - a.valuePrimary)
  const total = rows.length
  rows.length = Math.min(rows.length, MAX_RESPONSE_ROWS)
  for (let i = MAX_SPARKLINE_ROWS; i < rows.length; i++) {
    const { sparkline: _dropped, ...rest } = rows[i]
    rows[i] = rest
  }
  const errors = [...r.errors]
  if (total > rows.length)
    errors.push({ source: 'limit', message: `Too many rows: showing the ${rows.length} most valuable of ${total}` })
  errors.push({
    source: 'limit',
    message: `7-day sparklines are only shown for the ${MAX_SPARKLINE_ROWS} most valuable rows (the % change is kept)`
  })
  return { ...r, rows, errors, categoryTotals }
}
