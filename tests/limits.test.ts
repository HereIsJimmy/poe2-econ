import { describe, expect, it } from 'vitest'
import { BUILTIN_ENVIRONMENTS, environmentsFromText } from '@shared/environments'
import type { ResolvedEnvironment, Row } from '@shared/types'
import { MAX_RESOLVE_BODY_BYTES } from '@shared/webApi'
import {
  capResolved,
  environmentLimitErrors,
  MAX_RESPONSE_ROWS,
  MAX_SPARKLINE_ROWS,
  MAX_ENVIRONMENT_SOURCES,
  MAX_REGEXES_PER_ENVIRONMENT,
  regexRisk,
  webEnvironmentErrors
} from '@shared/limits'

describe('regexRisk', () => {
  it('accepts the kinds of regexes environments really use', () => {
    const fine = [
      'expedition',
      '/expedition',
      'specialexpeditionpage',
      'breach|ritual',
      '^(?:foo|bar)$',
      '(?:ab)?c',
      '(?<kind>ab)c',
      '[a-z]+\\d{2}',
      '[^\\]]+x',
      '\\.webp$',
      '^.*foo.*$',
      '((a))+',
      'a{2,3}b',
      'x{',
      '(?:a|b)',
      '(?i:abc)'
    ]
    for (const p of fine) expect(regexRisk(p), p).toBeNull()
  })

  it('rejects nested quantifiers and quantified alternations (exponential)', () => {
    const bad = [
      '(a+)+$',
      '(.*)*',
      '(\\w|\\w)+!',
      '(a|aa)+',
      '(?:a|b)*c',
      '(a*)*',
      '((a+))+',
      '(a?){30}a{30}',
      '(?:a+){2,}',
      '(a|b){2}'
    ]
    for (const p of bad) expect(regexRisk(p), p).not.toBeNull()
  })

  it('rejects many unbounded repeats (polynomial) without any nesting', () => {
    expect(regexRisk('.*.*.*.*.*.*.*.*!')).toMatch(/unbounded/)
    expect(regexRisk('a+b+c+')).toMatch(/unbounded/)
    expect(regexRisk('a{1,}b{2,}c*')).toMatch(/unbounded/)
    expect(regexRisk('.*a.*')).toBeNull()
  })

  it('rejects bounded-quantifier bypasses: every variable-width quantifier counts toward one budget', () => {
    const bad = [
      '\\w?'.repeat(30) + '!', // 30 optional atoms: exponential
      '\\w{0,99}'.repeat(6) + '!', // upper bound far over 10
      '[\\w/]{1,150}'.repeat(3) + '!',
      'a?a?a?a?!', // four variable quantifiers
      'a{1,3}b{1,3}c{1,3}d{1,3}',
      '(?:ab)?(?:cd)?(?:ef)?(?:gh)?',
      'a*?b*?c*?d*?',
      'a{1,11}',
      'a{0,1000}',
      '(?:a{2,})',
      '(a{1,})b'
    ]
    for (const p of bad) expect(regexRisk(p), p).not.toBeNull()
    expect(regexRisk('a?a?a?a?')).toMatch(/at most 3 variable-width/)
    expect(regexRisk('a{1,11}')).toMatch(/upper bound of 10/)
    expect(regexRisk('(?:a{2,})')).toMatch(/inside a group/)
  })

  it('keeps simple legitimate patterns, bounded repeats up to 10 and three quantifiers', () => {
    const fine = [
      '^Perfect',
      'flux$',
      '/expedition',
      'specialexpeditionpage',
      '\\d{1,3}',
      'a{1,10}',
      'a{3}b{2}c{5}d{9}', // fixed counts are not variable
      'a?b?c?',
      '^(?:Perfect|Void) Flux$',
      'x{2,}'
    ]
    for (const p of fine) expect(regexRisk(p), p).toBeNull()
  })

  it('the cost of everything accepted stays small on a real image URL', () => {
    const url = `https://assets.poe.ninja/poe2/items/stackablecurrency/${'a'.repeat(60)}.webp`
    for (const p of ['\\w?\\w?\\w?!', '\\w{0,10}\\w{0,10}\\w{0,10}!', '.*.*a?!', '[\\w/]*[\\w/]*!', 'a?a?a?a?'.slice(0, 6)]) {
      if (regexRisk(p) !== null) continue
      const t = performance.now()
      new RegExp(p, 'i').test(url)
      expect(performance.now() - t, p).toBeLessThan(50)
    }
  })

  it('rejects backreferences and lookarounds', () => {
    for (const p of ['(a)\\1', '(?<n>a)\\k<n>', '(?=a)b', '(?!a)b', '(?<=a)b', '(?<!a)b']) {
      expect(regexRisk(p), p).not.toBeNull()
    }
  })

  it('every accepted regex stays fast on a 150 character image URL', () => {
    const url = `https://assets.poe.ninja/poe2/items/${'a'.repeat(110)}.webp`
    for (const p of ['.*.*!', '^.*a.*b$', 'a*a*!', '(?:ab)?c', '[a-z]+\\d{2}!']) {
      expect(regexRisk(p), p).toBeNull()
      const t = performance.now()
      new RegExp(p, 'i').test(url)
      expect(performance.now() - t, p).toBeLessThan(50)
    }
  })
})

describe('environmentLimitErrors', () => {
  const source = { kind: 'exchange', type: 'Breach' }

  it('is empty for the built-ins and for junk input', () => {
    for (const e of BUILTIN_ENVIRONMENTS) expect(environmentLimitErrors(e)).toEqual([])
    expect(environmentLimitErrors(null)).toEqual([])
    expect(environmentLimitErrors('x')).toEqual([])
    expect(environmentLimitErrors({})).toEqual([])
  })

  it('reports the sources cap, list caps, regex length and the guard', () => {
    const many = { sources: Array.from({ length: MAX_ENVIRONMENT_SOURCES + 1 }, () => source) }
    expect(environmentLimitErrors(many)[0]).toMatch(/at most 25 sources/)

    const longList = { sources: [{ ...source, include: { ids: Array.from({ length: 501 }, (_, i) => String(i)) } }] }
    expect(environmentLimitErrors(longList)[0]).toMatch(/sources\[0\]\.include\.ids/)

    const regex = (r: string) => ({ sources: [{ ...source, exclude: { imageRegex: r } }] })
    expect(environmentLimitErrors(regex('a'.repeat(201)))[0]).toMatch(/longer than 200/)
    expect(environmentLimitErrors(regex('(\\w|\\w)+!'))[0]).toMatch(/sources\[0\]\.exclude\.imageRegex: a repeated group/)
    expect(environmentLimitErrors(regex('fine'))).toEqual([])
  })

  it('caps the number of regexes per environment', () => {
    const sources = Array.from({ length: MAX_REGEXES_PER_ENVIRONMENT + 1 }, () => ({
      ...source,
      include: { nameRegex: 'x' }
    }))
    expect(environmentLimitErrors({ sources }).join()).toMatch(/at most 20 regular expressions/)
  })
})

describe('environmentsFromText with a check', () => {
  it('skips user entries the check refuses and says why', () => {
    const text = JSON.stringify([
      { id: 'ok', name: 'Ok', sources: [{ kind: 'exchange', type: 'Breach' }] },
      { id: 'evil', name: 'Evil', sources: [{ kind: 'exchange', type: 'Breach', include: { nameRegex: '(a+)+' } }] }
    ])
    const res = environmentsFromText(text, BUILTIN_ENVIRONMENTS, environmentLimitErrors)
    expect(res.environments.map((e) => e.id)).toEqual(['expedition', 'ok'])
    expect(res.warnings).toHaveLength(1)
    expect(res.warnings[0]).toMatch(/environment "evil" skipped: sources\[0\]\.include\.nameRegex/)
  })
})

describe('capResolved', () => {
  const row = (i: number): Row => ({
    key: `exchange:X:${i}`,
    kind: 'exchange',
    sourceType: 'X',
    categoryLabel: 'X',
    id: String(i),
    detailsId: String(i),
    name: `Item ${i}`,
    icon: '',
    valuePrimary: i,
    change7d: 1,
    sparkline: [0, 1]
  })
  const result = (n: number): ResolvedEnvironment => ({
    envId: 'e',
    league: 'L',
    core: null,
    rows: Array.from({ length: n }, (_, i) => row(i)),
    fetchedAt: null,
    stale: false,
    errors: []
  })

  it('returns small results untouched', () => {
    const r = result(MAX_SPARKLINE_ROWS)
    expect(capResolved(r)).toBe(r)
  })

  it('drops sparklines beyond the most valuable rows but keeps the rows and the % change', () => {
    const out = capResolved(result(MAX_RESPONSE_ROWS))
    expect(out.rows).toHaveLength(MAX_RESPONSE_ROWS)
    // nothing was cut, but the sparklines were: that is said
    expect(out.errors).toHaveLength(1)
    expect(out.errors[0]).toMatchObject({ source: 'limit', message: expect.stringMatching(/sparklines are only shown for the 250 most valuable/) })
    expect(out.categoryTotals).toEqual({ X: MAX_RESPONSE_ROWS })
    expect(out.rows[0].valuePrimary).toBe(MAX_RESPONSE_ROWS - 1) // sorted by value, descending
    expect(out.rows[MAX_SPARKLINE_ROWS - 1].sparkline).toBeDefined()
    expect(out.rows[MAX_SPARKLINE_ROWS].sparkline).toBeUndefined()
    expect(out.rows[MAX_SPARKLINE_ROWS].change7d).toBe(1)
  })

  it('keeps the most valuable rows and says that it cut the rest', () => {
    const r = result(1444)
    const out = capResolved(r)
    expect(out.rows).toHaveLength(MAX_RESPONSE_ROWS)
    expect(Math.min(...out.rows.map((x) => x.valuePrimary))).toBe(1444 - MAX_RESPONSE_ROWS)
    expect(out.errors.map((e) => e.message)).toEqual([
      'Too many rows: showing the 500 most valuable of 1444',
      '7-day sparklines are only shown for the 250 most valuable rows (the % change is kept)'
    ])
    expect(out.categoryTotals).toEqual({ X: 1444 })
    expect(r.rows).toHaveLength(1444) // the input is not mutated
    expect(r.rows[0].sparkline).toBeDefined()
  })
})

describe('capResolved category totals', () => {
  it('counts every category before the cut, including categories that lose all their rows', () => {
    const mk = (i: number, label: string, value: number): Row => ({
      key: `k${i}`,
      kind: 'exchange',
      sourceType: label,
      categoryLabel: label,
      id: String(i),
      detailsId: String(i),
      name: `n${i}`,
      icon: '',
      valuePrimary: value
    })
    const rows = [
      ...Array.from({ length: 800 }, (_, i) => mk(i, 'Big', 1000 + i)),
      ...Array.from({ length: 300 }, (_, i) => mk(1000 + i, 'Cheap', i))
    ]
    const out = capResolved({ envId: 'e', league: 'L', core: null, rows, fetchedAt: null, stale: false, errors: [] })
    expect(out.rows).toHaveLength(MAX_RESPONSE_ROWS)
    expect(out.rows.every((r) => r.categoryLabel === 'Big')).toBe(true)
    expect(out.categoryTotals).toEqual({ Big: 800, Cheap: 300 })
  })

  it('leaves small results (and the desktop app, which never calls it) without totals or notices', () => {
    const r: ResolvedEnvironment = { envId: 'e', league: 'L', core: null, rows: [], fetchedAt: null, stale: false, errors: [] }
    expect(capResolved(r)).toBe(r)
    expect(r.categoryTotals).toBeUndefined()
  })
})

describe('webEnvironmentErrors', () => {
  const source = { kind: 'exchange', type: 'Breach' }

  it('includes the structural limits', () => {
    const env = { id: 'a', name: 'A', sources: [{ ...source, include: { nameRegex: '(a+)+' } }] }
    expect(webEnvironmentErrors(env)[0]).toMatch(/nameRegex: a repeated group/)
    expect(webEnvironmentErrors(BUILTIN_ENVIRONMENTS[0])).toEqual([])
  })

  it('rejects an environment whose resolve request body would exceed 32 KB', () => {
    const ids = Array.from({ length: 400 }, (_, i) => `an-item-id-that-is-quite-long-${i}`.padEnd(40, 'x'))
    const big = { id: 'a', name: 'A', sources: [{ ...source, include: { ids }, exclude: { ids: [...ids] } }] }
    expect(environmentLimitErrors(big)).toEqual([]) // each list is under its own cap...
    const errors = webEnvironmentErrors(big)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatch(/resolve request would be \d+ bytes, over the 32768 byte limit/)
    // just under the limit passes (the 64 character league name and force are counted)
    const fits = { id: 'a', name: 'A', sources: [{ ...source, include: { ids: ids.slice(0, 300) } }] }
    const size = new TextEncoder().encode(JSON.stringify({ league: 'x'.repeat(64), environment: fits, force: true })).length
    expect(size).toBeLessThan(MAX_RESOLVE_BODY_BYTES)
    expect(webEnvironmentErrors(fits)).toEqual([])
  })

  it('counts bytes, not characters', () => {
    const env = { id: 'a', name: 'é'.repeat(16_400), sources: [source] }
    expect(JSON.stringify(env).length).toBeLessThan(MAX_RESOLVE_BODY_BYTES)
    expect(webEnvironmentErrors(env)[0]).toMatch(/over the 32768 byte limit/)
  })
})
