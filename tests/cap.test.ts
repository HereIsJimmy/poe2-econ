import { describe, expect, it } from 'vitest'
import { capResolved, MAX_RESPONSE_ROWS, MAX_SPARKLINE_ROWS } from '@shared/cap'
import type { ResolvedEnvironment, Row } from '@shared/types'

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
