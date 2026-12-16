// Limits the web version puts on user-supplied environments. They are enforced by the Worker (defense in depth:
// matching itself also runs inside the Worker, never in the Durable Object) and shown up front in the editor.
import type { Environment, ResolvedEnvironment } from './types'
import { MAX_RESOLVE_BODY_BYTES } from './webApi'

/** Upper bound for the number of sources of one environment accepted by the web API. */
export const MAX_ENVIRONMENT_SOURCES = 25
export const MAX_REGEX_LENGTH = 200
export const MAX_MATCHER_LIST = 500
/** Regex criteria per environment (nameRegex + imageRegex over all include/exclude matchers). */
export const MAX_REGEXES_PER_ENVIRONMENT = 20
/** Unbounded repeats (`*`, `+`, `{n,}`) per regex: each one multiplies the worst-case backtracking by the input size. */
export const MAX_UNBOUNDED_QUANTIFIERS = 2
/**
 * Variable-width quantifiers per regex (`?`, `*`, `+`, `{n,}`, `{n,m}` with m > n, lazy forms included). Bounded ones
 * multiply the backtracking too (`\w?` x 30, `\w{0,99}` x 6), so every one counts toward this single budget.
 */
export const MAX_VARIABLE_QUANTIFIERS = 3
/** Largest upper bound accepted in `{n,m}`. */
export const MAX_QUANTIFIER_BOUND = 10

interface Group {
  quantified: boolean // something inside is repeated (`* + ? {}`)
  alternation: boolean // a `|` appears inside
}

/**
 * A conservative static check for regexes that can backtrack catastrophically. Returns the reason a pattern is
 * refused, or null. It refuses: backreferences and lookarounds, a repeated (`* + {`) group that contains a repeat
 * or an alternation (exponential: `(\w|\w)+!`, `(a+)+`, `(a?){30}`), more than MAX_UNBOUNDED_QUANTIFIERS unbounded
 * repeats (polynomial: `.*.*.*.*!`), more than MAX_VARIABLE_QUANTIFIERS variable-width quantifiers of any kind
 * (`\w?` x 30, `\w{0,99}` x 6), `{n,m}` with m over MAX_QUANTIFIER_BOUND and `{n,}` inside a group. Plain literals,
 * classes, anchors, `a|b`, `\d{1,3}` and `(?:ab)?` pass.
 */
export function regexRisk(pattern: string): string | null {
  const stack: Group[] = []
  let top: Group = { quantified: false, alternation: false }
  let unbounded = 0
  let variable = 0
  let i = 0
  const n = pattern.length

  /** Length of a `{n}`, `{n,}` or `{n,m}` quantifier starting at `at`, or 0 when it is a literal brace. */
  const braceQuantifier = (at: number): { len: number; min: number; max: number | null; variable: boolean } | null => {
    const m = /^\{(\d+)(,(\d*))?\}/.exec(pattern.slice(at, at + 24))
    if (!m) return null
    const min = Number(m[1])
    const max = m[2] === undefined ? min : m[3] === '' ? null : Number(m[3])
    return { len: m[0].length, min, max, variable: max === null || max > min }
  }

  while (i < n) {
    const c = pattern[i]
    if (c === '\\') {
      const next = pattern[i + 1] ?? ''
      if (/[1-9]/.test(next) || next === 'k') return 'backreferences are not allowed'
      i += 2
      continue
    }
    if (c === '[') {
      i++
      if (pattern[i] === '^') i++
      if (pattern[i] === ']') i++
      while (i < n && pattern[i] !== ']') i += pattern[i] === '\\' ? 2 : 1
      i++
      continue
    }
    if (c === '(') {
      i++
      if (pattern[i] === '?') {
        // Group prefix: (?: ) (?<name> ) (?i: ) are fine, lookarounds are not. The prefix is not a quantifier.
        const kind = pattern[i + 1] ?? ''
        const namedGroup = kind === '<' && /[A-Za-z_$]/.test(pattern[i + 2] ?? '')
        if ((kind === '=' || kind === '!' || kind === '<') && !namedGroup)
          return 'lookaheads and lookbehinds are not allowed'
        i += namedGroup ? Math.max(pattern.indexOf('>', i) - i + 1, 2) : 2
      }
      stack.push(top)
      top = { quantified: false, alternation: false }
      continue
    }
    if (c === '|') {
      top.alternation = true
      i++
      continue
    }
    let repeat: 'unbounded' | 'bounded' | 'fixed' | null = null
    let len = 1
    if (c === '*' || c === '+') repeat = 'unbounded'
    else if (c === '?') repeat = 'bounded'
    else if (c === '{') {
      const b = braceQuantifier(i)
      if (b) {
        len = b.len
        if (b.max === null) {
          if (stack.length > 0) return 'an open-ended {n,} repeat is not allowed inside a group'
          repeat = 'unbounded'
        } else if (b.max > MAX_QUANTIFIER_BOUND && b.variable) {
          return `{n,m} repeats are limited to an upper bound of ${MAX_QUANTIFIER_BOUND}`
        } else repeat = b.variable ? 'bounded' : 'fixed'
      }
    }
    if (repeat) {
      // A lazy suffix (`*?`, `{1,5}?`, `??`) belongs to the same quantifier.
      if (pattern[i + len] === '?' && repeat !== 'fixed') len++
      if (repeat === 'unbounded') unbounded++
      if (repeat !== 'fixed') variable++
      if (repeat !== 'fixed') top.quantified = true
      i += len
      continue
    }
    if (c === ')') {
      const inner = top
      top = stack.pop() ?? { quantified: false, alternation: false }
      const q = pattern[i + 1]
      const repeated = q === '*' || q === '+' || (q === '{' && braceQuantifier(i + 1) !== null)
      if (repeated && (inner.quantified || inner.alternation))
        return 'a repeated group may not contain another repeat or an alternation'
      top.quantified ||= inner.quantified || repeated
      top.alternation ||= inner.alternation
      i++
      continue
    }
    i++
  }
  if (unbounded > MAX_UNBOUNDED_QUANTIFIERS)
    return `at most ${MAX_UNBOUNDED_QUANTIFIERS} unbounded repeats (*, +, {n,}) are allowed per regex`
  if (variable > MAX_VARIABLE_QUANTIFIERS)
    return `at most ${MAX_VARIABLE_QUANTIFIERS} variable-width quantifiers (?, *, +, {n,m}) are allowed per regex`
  return null
}

/**
 * Messages for everything in `env` the server would refuse. Works on unvalidated input (it runs before
 * `validateEnvironment` so nothing hostile is compiled or executed first).
 */
export function environmentLimitErrors(env: unknown): string[] {
  if (typeof env !== 'object' || env === null) return []
  const errors: string[] = []
  const sources = Array.isArray((env as Environment).sources) ? ((env as Environment).sources as unknown[]) : []
  if (sources.length > MAX_ENVIRONMENT_SOURCES) errors.push(`an environment can have at most ${MAX_ENVIRONMENT_SOURCES} sources`)
  let regexes = 0
  for (const [i, s] of sources.slice(0, MAX_ENVIRONMENT_SOURCES).entries()) {
    if (typeof s !== 'object' || s === null) continue
    for (const k of ['include', 'exclude'] as const) {
      const m = (s as Record<string, unknown>)[k]
      if (typeof m !== 'object' || m === null) continue
      const matcher = m as Record<string, unknown>
      const where = `sources[${i}].${k}`
      for (const list of ['ids', 'names'] as const) {
        const v = matcher[list]
        if (Array.isArray(v) && v.length > MAX_MATCHER_LIST)
          errors.push(`${where}.${list} can have at most ${MAX_MATCHER_LIST} entries`)
      }
      for (const re of ['nameRegex', 'imageRegex'] as const) {
        const v = matcher[re]
        if (typeof v !== 'string' || !v) continue
        regexes++
        if (v.length > MAX_REGEX_LENGTH) errors.push(`${where}.${re} is longer than ${MAX_REGEX_LENGTH} characters`)
        else {
          const risk = regexRisk(v)
          if (risk) errors.push(`${where}.${re}: ${risk}`)
        }
      }
    }
  }
  if (regexes > MAX_REGEXES_PER_ENVIRONMENT)
    errors.push(`an environment can have at most ${MAX_REGEXES_PER_ENVIRONMENT} regular expressions`)
  return errors
}

/**
 * Everything the web server would refuse about `env`, including a resolve request body over the size limit (it is
 * measured with the longest league name the editor allows and `force` set). The in-app editor uses this one.
 */
export function webEnvironmentErrors(env: unknown): string[] {
  const errors = environmentLimitErrors(env)
  const bytes = new TextEncoder().encode(JSON.stringify({ league: 'x'.repeat(64), environment: env, force: true })).length
  if (bytes > MAX_RESOLVE_BODY_BYTES)
    errors.push(`its resolve request would be ${bytes} bytes, over the ${MAX_RESOLVE_BODY_BYTES} byte limit`)
  return errors
}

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
