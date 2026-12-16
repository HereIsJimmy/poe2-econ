import { describe, expect, it } from 'vitest'
import { BUILTIN_ENVIRONMENTS, environmentsFromText } from '@shared/environments'
import type { ResolvedEnvironment, Row } from '@shared/types'
import {
  capResolved,
  environmentLimitErrors,
  MAX_RESPONSE_ROWS,
  MAX_SPARKLINE_ROWS,
  MAX_ENVIRONMENT_SOURCES,
  MAX_REGEXES_PER_ENVIRONMENT,
  regexRisk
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
    expect(out.errors).toEqual([])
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
    expect(out.errors).toEqual([{ source: 'limit', message: 'Too many rows: showing the 500 most valuable of 1444' }])
    expect(r.rows).toHaveLength(1444) // the input is not mutated
    expect(r.rows[0].sparkline).toBeDefined()
  })
})
