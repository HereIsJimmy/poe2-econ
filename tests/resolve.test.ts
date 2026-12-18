import { describe, expect, it } from 'vitest'
import { BUILTIN_ENVIRONMENTS } from '@shared/environments'
import { convertValue } from '@shared/format'
import { resolveEnvironment } from '@shared/resolve'
import type { Environment, Overview } from '@shared/types'
import { allExpeditionOverviews, exchangeFixture, stashFixture } from './helpers'

const expedition = BUILTIN_ENVIRONMENTS.find((e) => e.id === 'expedition')!
const names = (rows: { name: string }[]) => rows.map((r) => r.name)

function env(sources: Environment['sources']): Environment {
  return { id: 't', name: 'T', sources }
}

describe('Expedition environment', () => {
  const res = resolveEnvironment(expedition, allExpeditionOverviews())
  const byName = new Map(res.rows.map((r) => [r.name, r]))

  it('includes the expected items from every source', () => {
    expect(res.errors).toEqual([])
    for (const n of [
      'Perfect Flux',
      'Expedition Logbook',
      'Emergent Vigour',
      'Emergent Possibility',
      "Uhtred's Saga",
      "Medved's Saga",
      "Olroth's Reliquary Key",
      'Liquid Verisium'
    ])
      expect(byName.has(n), n).toBe(true)
  })

  it('includes the whole Verisium and Expedition categories', () => {
    expect(res.rows.filter((r) => r.sourceType === 'Verisium')).toHaveLength(
      exchangeFixture('Verisium').lines.length
    )
    expect(res.rows.filter((r) => r.sourceType === 'Expedition')).toHaveLength(
      exchangeFixture('Expedition').lines.length
    )
  })

  it('excludes non-matching items of the filtered categories', () => {
    expect(res.rows.filter((r) => r.sourceType === 'Ritual')).toHaveLength(4)
    expect(res.rows.filter((r) => r.sourceType === 'Fragments')).toHaveLength(1)
    for (const n of ['Omen of Chance', 'Breachlord Sac', 'An Audience With The King'])
      expect(byName.has(n), n).toBe(false)
  })

  it('includes the Expedition and core drop pool runes, not the Masterwork-crafted or Megaliths ones', () => {
    const runes = exchangeFixture('Runes')
    for (const n of ['Perfect Adept Rune', 'Greater Rune of Tithing'])
      expect(runes.items.some((i) => i.name === n), n).toBe(true)
    expect(res.rows.filter((r) => r.sourceType === 'Runes')).toHaveLength(runes.lines.length - 2)
    expect(byName.has('Perfect Adept Rune')).toBe(false)
    expect(byName.has('Greater Rune of Tithing')).toBe(false)
    for (const n of ['Adept Rune', "Aldur's Legacy", 'Ancient Rune of Blades', 'Emergent Vigour'])
      expect(byName.has(n), n).toBe(true)
  })

  it('normalizes exchange rows', () => {
    const flux = byName.get('Perfect Flux')!
    expect(flux.kind).toBe('exchange')
    expect(flux.key).toBe(`exchange:Expedition:${flux.id}`)
    expect(flux.categoryLabel).toBe('Expedition')
    expect(flux.icon).toMatch(/^https:\/\/assets\.poe\.ninja\//)
    expect(flux.valuePrimary).toBeGreaterThan(0)
    expect(flux.volumePrimary).toBeTypeOf('number')
    expect(flux.listingCount).toBeUndefined()
    expect(Array.isArray(flux.sparkline)).toBe(true)
    expect(flux.change7d).toBeTypeOf('number')
    expect(byName.get("Uhtred's Saga")!.categoryLabel).toBe('Omens')
  })

  it('takes core from the first exchange overview, enabling conversion', () => {
    expect(res.core?.primary).toBe('divine')
    expect(res.core?.items.map((i) => i.id)).toEqual(['divine', 'exalted', 'chaos'])
    expect(convertValue(1, res.core!, 'divine')).toBe(1)
    expect(convertValue(7.61, res.core!, 'exalted')).toBeCloseTo(7.61 * res.core!.rates.exalted)
    expect(convertValue(1, res.core!, 'nope')).toBeNull()
  })
})

describe('matcher semantics', () => {
  const ov = { 'exchange:Expedition': exchangeFixture('Expedition') }

  it('no include = whole category', () => {
    const r = resolveEnvironment(env([{ kind: 'exchange', type: 'Expedition' }]), ov)
    expect(r.rows).toHaveLength(exchangeFixture('Expedition').lines.length)
  })

  it('matches ids, names and regexes with OR semantics, case-insensitively', () => {
    const r = resolveEnvironment(
      env([
        {
          kind: 'exchange',
          type: 'Expedition',
          include: { ids: ['blazing-flux'], names: ['perfect flux'], nameRegex: '^VOID', imageRegex: 'logbook' }
        }
      ]),
      ov
    )
    expect(names(r.rows).sort()).toEqual(['Blazing Flux', 'Expedition Logbook', 'Perfect Flux', 'Void Flux'])
  })

  it('applies exclude after include', () => {
    const r = resolveEnvironment(
      env([
        {
          kind: 'exchange',
          type: 'Expedition',
          include: { nameRegex: 'flux' },
          exclude: { nameRegex: 'thaumaturgic', ids: ['void-flux'] }
        }
      ]),
      ov
    )
    expect(names(r.rows).sort()).toEqual(['Blazing Flux', 'Chilling Flux', 'Crackling Flux', 'Perfect Flux'])
  })

  it('an empty matcher is no filter, a broken regex matches nothing', () => {
    const all = resolveEnvironment(env([{ kind: 'exchange', type: 'Expedition', include: {}, exclude: {} }]), ov)
    expect(all.rows).toHaveLength(13)
    const none = resolveEnvironment(env([{ kind: 'exchange', type: 'Expedition', include: { nameRegex: '(' } }]), ov)
    expect(none.rows).toEqual([])
  })

  it('dedupes rows by key across sources', () => {
    const r = resolveEnvironment(
      env([
        { kind: 'exchange', type: 'Expedition' },
        { kind: 'exchange', type: 'Expedition', include: { names: ['Perfect Flux'] } }
      ]),
      ov
    )
    expect(r.rows).toHaveLength(13)
  })
})

describe('stash normalization', () => {
  const stash = stashFixture('UniqueWeapons')
  const ov: Record<string, Overview> = { 'stash:UniqueWeapons': stash }

  it('normalizes stash lines (sparkLine with capital L)', () => {
    const r = resolveEnvironment(env([{ kind: 'stash', type: 'UniqueWeapons' }]), ov)
    expect(r.rows).toHaveLength(3)
    const row = r.rows[0]
    expect(row).toMatchObject({
      kind: 'stash',
      sourceType: 'UniqueWeapons',
      categoryLabel: 'Unique Weapons',
      name: "Runeseeker's Call",
      baseType: 'Runemastered Runic Fork',
      detailsId: 'runeseekers-call-runemastered-runic-fork',
      valuePrimary: 94.4,
      listingCount: 5,
      corrupted: false,
      change7d: -36.22
    })
    expect(row.key).toBe('stash:UniqueWeapons:729')
    expect(row.sparkline).toEqual([null, null, null, null, 0, -45.95, -36.22])
    expect(row.volumePrimary).toBeUndefined()
  })

  it('stash ids match detailsId', () => {
    const r = resolveEnvironment(
      env([{ kind: 'stash', type: 'UniqueWeapons', include: { ids: ['belmunds-bane-winged-dagger'] } }]),
      ov
    )
    expect(names(r.rows)).toEqual(["Belmund's Bane"])
  })

  it('falls back to the stash core when there is no exchange source', () => {
    const r = resolveEnvironment(env([{ kind: 'stash', type: 'UniqueWeapons' }]), ov)
    expect(r.core).toBe(stash.core)
  })
})

describe('failed sources', () => {
  it('reports an error but keeps the other rows', () => {
    const ovs = allExpeditionOverviews()
    delete ovs['exchange:Verisium']
    const r = resolveEnvironment(expedition, ovs, { 'exchange:Verisium': 'HTTP 503' })
    expect(r.errors).toEqual([{ source: 'exchange:Verisium', message: 'HTTP 503' }])
    expect(r.rows.some((x) => x.sourceType === 'Verisium')).toBe(false)
    expect(r.rows.some((x) => x.name === 'Perfect Flux')).toBe(true)
  })

  it('reports a source that is simply missing', () => {
    const r = resolveEnvironment(expedition, {})
    expect(r.errors).toHaveLength(5)
    expect(r.rows).toEqual([])
    expect(r.core).toBeNull()
  })
})

describe('malformed and mismatched data', () => {
  it('skips lines without a name or with a non-finite value', () => {
    const ov = exchangeFixture('Expedition')
    const badItem = ov.items.find((i) => i.id === 'blazing-flux')!
    delete (badItem as { name?: string }).name
    ov.lines.find((l) => l.id === 'void-flux')!.primaryValue = NaN
    const r = resolveEnvironment(env([{ kind: 'exchange', type: 'Expedition' }]), { 'exchange:Expedition': ov })
    expect(r.errors).toEqual([])
    expect(r.rows).toHaveLength(11)
    expect(names(r.rows)).not.toContain('Void Flux')

    const stash = stashFixture('UniqueWeapons')
    delete (stash.lines[1] as { name?: string }).name
    stash.lines[2].primaryValue = null as unknown as number
    const s = resolveEnvironment(env([{ kind: 'stash', type: 'UniqueWeapons' }]), { 'stash:UniqueWeapons': stash })
    expect(s.rows).toHaveLength(1)
  })

  it('turns an unexpected exception in one source into a source error', () => {
    const broken = { core: { primary: 'divine', rates: {} }, lines: [{ id: 'x', primaryValue: 1 }], items: null } as unknown as Overview
    const r = resolveEnvironment(expedition, { ...allExpeditionOverviews(), 'exchange:Fragments': broken })
    expect(r.errors).toHaveLength(1)
    expect(r.errors[0].source).toBe('exchange:Fragments')
    expect(r.rows.some((x) => x.name === 'Perfect Flux')).toBe(true)
  })

  it('rescales a source whose primary currency differs from the chosen core', () => {
    const ex = exchangeFixture('Expedition') // primary divine, exalted rate 193.5
    const stash = stashFixture('UniqueWeapons')
    const rate = ex.core.rates.exalted
    stash.core = { ...stash.core, primary: 'exalted', rates: { divine: 1 / rate } }
    stash.lines[0].primaryValue = rate * 2 // 2 divine expressed in exalted
    const r = resolveEnvironment(
      env([
        { kind: 'exchange', type: 'Expedition', include: { names: ['Perfect Flux'] } },
        { kind: 'stash', type: 'UniqueWeapons' }
      ]),
      { 'exchange:Expedition': ex, 'stash:UniqueWeapons': stash }
    )
    expect(r.core?.primary).toBe('divine')
    expect(r.errors).toEqual([])
    expect(r.rows.find((x) => x.kind === 'stash')!.valuePrimary).toBeCloseTo(2)
  })

  it('reports an error instead of wrong numbers when the rate is missing', () => {
    const ex = exchangeFixture('Expedition')
    const stash = stashFixture('UniqueWeapons')
    stash.core = { ...stash.core, primary: 'mirror', rates: {} }
    const r = resolveEnvironment(
      env([
        { kind: 'exchange', type: 'Expedition', include: { names: ['Perfect Flux'] } },
        { kind: 'stash', type: 'UniqueWeapons' }
      ]),
      { 'exchange:Expedition': ex, 'stash:UniqueWeapons': stash }
    )
    expect(r.errors).toHaveLength(1)
    expect(r.errors[0]).toMatchObject({ source: 'stash:UniqueWeapons' })
    expect(r.errors[0].message).toMatch(/mirror/)
    expect(names(r.rows)).toEqual(['Perfect Flux'])
  })
})

const builtin = (id: string) => BUILTIN_ENVIRONMENTS.find((e) => e.id === id)!
const ABYSS_OMENS = [
  'Omen of Light',
  'Omen of Abyssal Echoes',
  'Omen of Sinistral Necromancy',
  'Omen of Putrefaction',
  'Omen of Dextral Necromancy',
  'Omen of the Blackblooded',
  'Omen of the Liege',
  'Omen of the Sovereign'
]
const SAGAS = ["Uhtred's Saga", "Olroth's Saga", "Vorana's Saga", "Medved's Saga"]
const sourceOverviews = (...types: string[]): Record<string, Overview> =>
  Object.fromEntries(types.map((t) => [`exchange:${t}`, exchangeFixture(t)]))

describe('Abyssal environment', () => {
  const res = resolveEnvironment(builtin('abyssal'), sourceOverviews('Abyss', 'Ritual'))
  const ritualRows = res.rows.filter((r) => r.sourceType === 'Ritual')

  it('includes the whole Abyss category', () => {
    expect(res.errors).toEqual([])
    expect(res.rows.filter((r) => r.sourceType === 'Abyss')).toHaveLength(exchangeFixture('Abyss').lines.length)
  })

  it('includes only the Abyss omens from the Ritual category', () => {
    const ritual = exchangeFixture('Ritual')
    for (const n of ['Omen of Light', 'Omen of Abyssal Echoes']) expect(ritual.items.some((i) => i.name === n), n).toBe(true)
    expect(names(ritualRows).sort()).toEqual(['Omen of Abyssal Echoes', 'Omen of Light'])
    expect(names(ritualRows).every((n) => ABYSS_OMENS.includes(n))).toBe(true)
  })
})

const allOverviews = { ...allExpeditionOverviews(), ...sourceOverviews('Abyss') }

describe('Ritual Omens environment', () => {
  const res = resolveEnvironment(builtin('ritual-omens'), sourceOverviews('Ritual'))
  const rowNames = names(res.rows)

  it('includes the Ritual omens', () => {
    expect(res.errors).toEqual([])
    expect(rowNames.sort()).toEqual(['Omen of Chance', 'Omen of Dextral Annulment', 'Omen of Whittling'])
  })

  it('excludes the Abyss omens and the Expedition Sagas', () => {
    const ritual = exchangeFixture('Ritual')
    for (const n of [...ABYSS_OMENS.slice(0, 2), ...SAGAS]) {
      expect(ritual.items.some((i) => i.name === n), n).toBe(true)
      expect(rowNames.includes(n), n).toBe(false)
    }
    expect(res.rows).toHaveLength(ritual.lines.length - 6)
  })

  it('lists each Ritual-category omen in exactly one of Abyssal, Ritual Omens and Expedition', () => {
    const ritual = exchangeFixture('Ritual')
    const inEnv = (id: string) => {
      const r = resolveEnvironment(builtin(id), allOverviews)
      return new Set(r.rows.filter((x) => x.sourceType === 'Ritual').map((x) => x.name))
    }
    const envs = ['abyssal', 'ritual-omens', 'expedition'].map(inEnv)
    for (const item of ritual.items) expect(envs.filter((s) => s.has(item.name)).length, item.name).toBe(1)
  })
})

describe('whole-category built-in environments', () => {
  it.each([
    ['fragments', 'Fragments'],
    ['abyssal', 'Abyss']
  ])('%s includes every item of the %s category', (id, type) => {
    const res = resolveEnvironment(builtin(id), sourceOverviews('Abyss', 'Ritual', 'Fragments'))
    expect(res.errors).toEqual([])
    expect(res.rows.filter((r) => r.sourceType === type)).toHaveLength(exchangeFixture(type).lines.length)
  })

  it('maps every other whole-category environment to exactly its categories without matchers', () => {
    const expected: Record<string, string[]> = {
      currency: ['Currency'],
      fragments: ['Fragments'],
      'uncut-gems': ['UncutGems'],
      'lineage-gems': ['LineageSupportGems'],
      essences: ['Essences'],
      'soul-cores-idols': ['SoulCores', 'Idols'],
      'liquid-emotions': ['Delirium'],
      catalysts: ['Breach'],
      forgemarks: ['Forgemarks']
    }
    for (const [id, types] of Object.entries(expected)) {
      const e = builtin(id)
      expect(e.sources.map((s) => s.type), id).toEqual(types)
      expect(e.sources.every((s) => s.kind === 'exchange' && !s.include && !s.exclude), id).toBe(true)
    }
  })
})

describe('sources that share a poe.ninja type (user-made environments)', () => {
  const key = (r: { key: string }) => r.key

  it('has unique row keys, and the first source wins, when two sources read the same type', () => {
    // fragments:Fragments (whole category) + expedition:Fragments (only the Expedition ones) both read exchange:Fragments
    const custom: Environment = {
      id: 'env-t',
      name: 'T',
      sources: [builtin('expedition').sources[4], builtin('fragments').sources[0]]
    }
    const res = resolveEnvironment(custom, sourceOverviews('Fragments'))
    const keys = res.rows.map(key)
    expect(new Set(keys).size).toBe(keys.length)
    expect(res.rows).toHaveLength(exchangeFixture('Fragments').lines.length)
    expect(res.errors).toEqual([])

    // the same rows come out in either order, since a row is the same whichever source finds it
    const reversed = resolveEnvironment({ ...custom, sources: [...custom.sources].reverse() }, sourceOverviews('Fragments'))
    expect(reversed.rows.map(key).sort()).toEqual(keys.slice().sort())
  })

  it('does not repeat a failure when two sources read the same missing type', () => {
    const custom: Environment = {
      id: 'env-t',
      name: 'T',
      sources: [builtin('expedition').sources[3], builtin('abyssal').sources[1], builtin('ritual-omens').sources[0]]
    }
    const res = resolveEnvironment(custom, {}, { 'exchange:Ritual': 'HTTP 503' })
    expect(res.errors).toEqual([{ source: 'exchange:Ritual', message: 'HTTP 503' }])

    const ritual = resolveEnvironment(custom, sourceOverviews('Ritual'))
    const all = new Set(ritual.rows.map(key))
    expect(all.size).toBe(ritual.rows.length)
    // Abyssal + Ritual Omens + Expedition omens together cover every Ritual item exactly once
    expect(ritual.rows).toHaveLength(exchangeFixture('Ritual').lines.length)
  })
})
