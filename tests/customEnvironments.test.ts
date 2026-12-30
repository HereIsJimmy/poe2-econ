import { describe, expect, it } from 'vitest'
import { moveId, moveToIndex, orderCategories } from '@shared/categoryOrder'
import {
  CUSTOM_ENV_ID_RE,
  customToEnvironment,
  environmentFromItems,
  isKnownItemKey,
  ITEM_KEY_RE,
  knownItemKeys,
  newCustomEnvironmentId,
  validateCustomEnvironments,
  validateItemKeys
} from '@shared/customEnvironments'
import {
  BUILTIN_ENVIRONMENTS,
  BUILTIN_ITEM_TYPES,
  expandItemTypes,
  isIconUrl,
  validateEnvironment
} from '@shared/environments'
import { categoryLabel } from '@shared/categories'
import { DEFAULT_SETTINGS, validateSettingsPatch } from '@shared/settings'
import type { CustomEnvironment } from '@shared/types'

const ICON = 'https://assets.poe.ninja/poe2/items/stackablecurrency/preservedjawbone.webp'
const entry = (extra: Partial<CustomEnvironment> = {}): CustomEnvironment => ({
  id: 'env-mine-ab12',
  name: 'Mine',
  items: ['currency:Currency', 'abyssal:Abyss'],
  ...extra
})

describe('built-in item types', () => {
  it('has one unique key per built-in source, `${envId}:${type}`, in built-in order', () => {
    const expected = BUILTIN_ENVIRONMENTS.flatMap((e) => e.sources.map((s) => `${e.id}:${s.type}`))
    expect(BUILTIN_ITEM_TYPES.map((t) => t.key)).toEqual(expected)
    expect(new Set(expected).size).toBe(expected.length)
  })

  it('describes each key with its category and the category label of its type', () => {
    const byKey = new Map(BUILTIN_ITEM_TYPES.map((t) => [t.key, t]))
    expect(byKey.get('abyssal:Ritual')).toMatchObject({
      categoryId: 'abyssal',
      categoryName: 'Abyssal',
      label: 'Omens'
    })
    expect(byKey.get('expedition:Runes')?.label).toBe('Runes')
    expect(byKey.get('expedition:Ritual')?.label).toBe(categoryLabel('exchange', 'Ritual'))
    for (const t of BUILTIN_ITEM_TYPES) {
      const env = BUILTIN_ENVIRONMENTS.find((e) => e.id === t.categoryId)!
      expect(t.categoryName).toBe(env.name)
      expect(t.categoryIcon).toBe(env.icon)
      expect(isIconUrl(t.categoryIcon)).toBe(true)
    }
  })

  it('expands keys into copies of the built-in sources, in the given order', () => {
    const out = expandItemTypes(['abyssal:Ritual', 'currency:Currency'])!
    expect(out.map((s) => s.type)).toEqual(['Ritual', 'Currency'])
    expect(out[0].include?.names).toContain('Omen of Light') // the category's own matcher travels with the key
    const abyssal = BUILTIN_ENVIRONMENTS.find((e) => e.id === 'abyssal')!
    expect(out[0]).toEqual(abyssal.sources[1])
    expect(out[0]).not.toBe(abyssal.sources[1]) // a copy: changing it never changes the built-in
    expect(expandItemTypes([])).toEqual([])
  })

  it('returns null when any key is unknown', () => {
    expect(expandItemTypes(['currency:Currency', 'nope:Currency'])).toBeNull()
    expect(expandItemTypes(['__proto__'])).toBeNull()
    expect(expandItemTypes([5 as never])).toBeNull()
  })
})

describe('validateItemKeys / environmentFromItems', () => {
  it('accepts 1 to 40 unique known keys only', () => {
    expect(validateItemKeys(['currency:Currency']).items).toEqual(['currency:Currency'])
    expect(validateItemKeys([]).error).toMatch(/1 to 40/)
    expect(validateItemKeys('currency:Currency').error).toMatch(/array/)
    expect(validateItemKeys(['currency:Currency', 'currency:Currency']).error).toMatch(/duplicate/)
    expect(validateItemKeys(['nope']).error).toMatch(/unknown/)
    expect(validateItemKeys([1]).error).toMatch(/unknown/)
    expect(validateItemKeys([{ toString: 1 }]).error).toBe('unknown item type "object"') // String() of it would throw
    expect(validateItemKeys(['x'.repeat(500)]).error!.length).toBeLessThan(120)
    expect(validateItemKeys(Array.from({ length: 41 }, (_, i) => `k${i}`)).error).toMatch(/1 to 40/)
  })

  it('tells known keys from unknown ones', () => {
    expect(isKnownItemKey('currency:Currency')).toBe(true)
    expect(isKnownItemKey('gone:Type')).toBe(false)
    expect(isKnownItemKey(5)).toBe(false)
    expect(knownItemKeys(['gone:Type', 'currency:Currency', 'nope', 'abyssal:Abyss'])).toEqual(['currency:Currency', 'abyssal:Abyss'])
  })

  it('builds the environment from built-in sources only, labelled with the custom id', () => {
    const r = environmentFromItems('env-mine-ab12', ['expedition:Runes', 'currency:Currency'])
    expect(r.env?.id).toBe('env-mine-ab12')
    expect(r.env?.sources).toEqual(expandItemTypes(['expedition:Runes', 'currency:Currency']))
    expect(r.env?.custom).toBeUndefined()
  })

  it('requires an id that looks like a custom one', () => {
    for (const id of ['expedition', 'env-', 'ENV-x', 'env-A', 'env-a b', `env-${'a'.repeat(61)}`, '', 5, null]) {
      expect(environmentFromItems(id, ['currency:Currency']).error, String(id)).toMatch(/envId/)
    }
    expect(environmentFromItems(`env-${'a'.repeat(60)}`, ['currency:Currency']).env).toBeDefined()
    expect(CUSTOM_ENV_ID_RE.test('env-x')).toBe(true)
  })
})

describe('customEnvironments validation', () => {
  it('has the defaults', () => {
    expect(DEFAULT_SETTINGS.categoryOrder).toEqual([])
    expect(DEFAULT_SETTINGS.customEnvironments).toEqual([])
  })

  it('accepts a valid list (strict) and normalizes name and description', () => {
    const r = validateSettingsPatch({
      customEnvironments: [entry({ name: '  Mine  ', description: '  desc ', icon: ICON }), entry({ id: 'env-b', description: '   ' })]
    })
    expect(r.errors).toEqual([])
    expect(r.valid.customEnvironments).toEqual([
      { id: 'env-mine-ab12', name: 'Mine', description: 'desc', icon: ICON, items: ['currency:Currency', 'abyssal:Abyss'] },
      { id: 'env-b', name: 'Mine', items: ['currency:Currency', 'abyssal:Abyss'] }
    ])
  })

  it('rejects the whole list on any invalid entry (strict)', () => {
    const bad: Array<[string, unknown]> = [
      ['not an array', {}],
      ['bad id pattern', [entry({ id: 'mine' })]],
      ['uppercase id', [entry({ id: 'env-Mine' })]],
      ['id too long', [entry({ id: `env-${'a'.repeat(61)}` })]],
      ['empty name', [entry({ name: '   ' })]],
      ['long name', [entry({ name: 'x'.repeat(61) })]],
      ['non-string name', [{ ...entry(), name: 5 }]],
      ['long description', [entry({ description: 'x'.repeat(201) })]],
      ['bad icon host', [entry({ icon: 'https://evil.example/x.png' })]],
      ['http icon', [entry({ icon: 'http://assets.poe.ninja/poe2/items/stackablecurrency/x.webp' })]],
      ['poe.ninja icon the mirror cannot serve', [entry({ icon: 'https://assets.poe.ninja/x.png' })]],
      ['no items', [entry({ items: [] })]],
      ['badly shaped item', [entry({ items: ['currency:Currency', 'nope'] })]],
      ['item with a space', [entry({ items: ['currency:Cur rency'] })]],
      ['uppercase category in a key', [entry({ items: ['Currency:Currency'] })]],
      ['non-string item', [entry({ items: ['currency:Currency', 5] as never })]],
      ['item with an object', [entry({ items: [{ toString: 1 }] as never })]],
      ['41 items', [entry({ items: Array.from({ length: 41 }, (_, i) => `gone:Type${i}`) })]],
      ['repeated item', [entry({ items: ['currency:Currency', 'currency:Currency'] })]],
      ['items not an array', [{ ...entry(), items: 'currency:Currency' }]],
      ['repeated id', [entry(), entry()]],
      ['not an object', ['x']]
    ]
    for (const [label, value] of bad) {
      const r = validateSettingsPatch({ customEnvironments: value })
      expect(r.errors.length, label).toBeGreaterThan(0)
      expect(r.errors[0], label).toMatch(/customEnvironments/)
      expect(r.valid.customEnvironments, label).toBeUndefined()
    }
    // a valid one next to an invalid one is rejected too
    expect(validateSettingsPatch({ customEnvironments: [entry(), entry({ id: 'env-x', name: '' })] }).valid.customEnvironments).toBeUndefined()
  })

  it('keeps item keys this build does not know, so a renamed or removed built-in never deletes the environment', () => {
    const items = ['currency:Currency', 'gone:Removed', 'a'.repeat(60) + ':' + 'B'.repeat(40)]
    for (const lenient of [false, true]) {
      const r = validateSettingsPatch({ customEnvironments: [entry({ items })] }, { lenient })
      expect(r.errors).toEqual([])
      expect(r.valid.customEnvironments?.[0].items).toEqual(items)
    }
    const forty = Array.from({ length: 40 }, (_, i) => `gone:Type${i}`)
    expect(validateSettingsPatch({ customEnvironments: [entry({ items: forty })] }).errors).toEqual([])
    expect(ITEM_KEY_RE.test('a:b')).toBe(true)
    expect(ITEM_KEY_RE.test(`${'a'.repeat(61)}:b`)).toBe(false)
    expect(ITEM_KEY_RE.test(`a:${'b'.repeat(41)}`)).toBe(false)
  })

  it('allows at most 50 environments (strict)', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => entry({ id: `env-e${i}` }))
    expect(validateSettingsPatch({ customEnvironments: many(50) }).errors).toEqual([])
    expect(validateSettingsPatch({ customEnvironments: many(51) }).errors[0]).toMatch(/at most 50/)
    // lenient keeps the first 50
    expect(validateSettingsPatch({ customEnvironments: many(60) }, { lenient: true }).valid.customEnvironments).toHaveLength(50)
  })

  it('drops invalid entries one by one when loading (lenient)', () => {
    const r = validateSettingsPatch(
      {
        customEnvironments: [
          entry({ id: 'env-ok' }),
          entry({ id: 'bad id' }),
          entry({ id: 'env-noname', name: '' }),
          entry({ id: 'env-ok' }), // repeated id: the first one wins
          entry({ id: 'env-noitems', items: ['nope', 5 as never, ''] }),
          entry({ id: 'env-partial', items: ['nope', 'currency:Currency', 'currency:Currency', 'gone:Type'] }),
          entry({ id: 'env-badicon', icon: 'https://evil.example/x.png' }),
          'junk'
        ]
      },
      { lenient: true }
    )
    expect(r.valid.customEnvironments?.map((c) => c.id)).toEqual(['env-ok', 'env-partial', 'env-badicon'])
    expect(r.valid.customEnvironments?.[1].items).toEqual(['currency:Currency', 'gone:Type'])
    expect(r.valid.customEnvironments?.[2].icon).toBeUndefined()
    expect(validateSettingsPatch({ customEnvironments: 'x' }, { lenient: true }).valid.customEnvironments).toBeUndefined()
  })

  it('truncates an over-long name and description when loading instead of dropping the entry', () => {
    const r = validateSettingsPatch(
      { customEnvironments: [entry({ name: `  ${'n'.repeat(80)}`, description: 'd'.repeat(300) }), entry({ id: 'env-b', name: '   ' })] },
      { lenient: true }
    )
    expect(r.valid.customEnvironments).toHaveLength(1)
    expect(r.valid.customEnvironments?.[0].name).toBe('n'.repeat(60))
    expect(r.valid.customEnvironments?.[0].description).toBe('d'.repeat(200))
    // a description that is not a string is just left out when loading; strict still rejects it
    const odd = [{ ...entry(), description: 5 }]
    expect(validateSettingsPatch({ customEnvironments: odd }, { lenient: true }).valid.customEnvironments?.[0].description).toBeUndefined()
    expect(validateSettingsPatch({ customEnvironments: odd }).errors.length).toBeGreaterThan(0)
  })

  it('validateCustomEnvironments is the same function the settings call', () => {
    expect(validateCustomEnvironments([entry()], false).valid).toEqual([entry()])
  })
})

describe('categoryOrder validation', () => {
  it('accepts unique non-empty ids up to 100 characters (strict)', () => {
    const r = validateSettingsPatch({ categoryOrder: ['expedition', 'env-x', 'a'.repeat(100)] })
    expect(r.errors).toEqual([])
    expect(r.valid.categoryOrder).toEqual(['expedition', 'env-x', 'a'.repeat(100)])
    expect(validateSettingsPatch({ categoryOrder: [] }).valid.categoryOrder).toEqual([])
  })

  it('rejects bad entries, repeats, a non-array and more than 300 ids (strict)', () => {
    for (const bad of [[''], [5], ['a'.repeat(101)], ['a', 'a'], 'a', {}, null, [null]]) {
      const r = validateSettingsPatch({ categoryOrder: bad })
      expect(r.errors.length, JSON.stringify(bad)).toBeGreaterThan(0)
      expect(r.valid.categoryOrder).toBeUndefined()
    }
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `id${i}`)
    expect(validateSettingsPatch({ categoryOrder: ids(300) }).errors).toEqual([])
    expect(validateSettingsPatch({ categoryOrder: ids(301) }).errors[0]).toMatch(/at most 300/)
  })

  it('drops bad entries and repeats when loading (lenient)', () => {
    const r = validateSettingsPatch({ categoryOrder: ['a', '', 5, 'b', 'a', 'c'.repeat(101), 'd'] }, { lenient: true })
    expect(r.valid.categoryOrder).toEqual(['a', 'b', 'd'])
    const long = Array.from({ length: 400 }, (_, i) => `id${i}`)
    expect(validateSettingsPatch({ categoryOrder: long }, { lenient: true }).valid.categoryOrder).toHaveLength(300)
    expect(validateSettingsPatch({ categoryOrder: 'x' }, { lenient: true }).valid.categoryOrder).toBeUndefined()
  })
})

describe('customToEnvironment', () => {
  it('builds the sidebar entry, marked custom, with the expanded sources', () => {
    const env = customToEnvironment(entry({ description: 'd', icon: ICON }))
    expect(env).toEqual({
      id: 'env-mine-ab12',
      name: 'Mine',
      description: 'd',
      icon: ICON,
      sources: expandItemTypes(['currency:Currency', 'abyssal:Abyss']),
      custom: true
    })
    expect('description' in customToEnvironment(entry())).toBe(false)
    expect('icon' in customToEnvironment(entry())).toBe(false)
  })

  it('ignores item keys this build does not know (no sources, no throw)', () => {
    const env = customToEnvironment(entry({ items: ['gone:Removed', 'currency:Currency', 'nope'] }))
    expect(env.sources).toEqual(expandItemTypes(['currency:Currency']))
    expect(customToEnvironment(entry({ items: ['gone:Removed'] })).sources).toEqual([])
  })

  it('is never set on built-in environments or entries read from environments.json', () => {
    expect(BUILTIN_ENVIRONMENTS.some((e) => e.custom)).toBe(false)
    const parsed = validateEnvironment({ id: 'x', name: 'X', custom: true, sources: [{ kind: 'exchange', type: 'Breach' }] })
    expect(parsed.env?.custom).toBeUndefined()
  })
})

describe('newCustomEnvironmentId', () => {
  const fixed = (...values: number[]) => {
    let i = 0
    return () => values[Math.min(i++, values.length - 1)]
  }

  it('is env- + slug + - + 4 base36 characters and matches the id pattern', () => {
    const id = newCustomEnvironmentId('My Cool  Env!', new Set(), fixed(0.5))
    expect(id).toMatch(/^env-my-cool-env-[a-z0-9]{4}$/)
    expect(CUSTOM_ENV_ID_RE.test(id)).toBe(true)
  })

  it('limits the slug to 40 characters and copes with names that have no usable letters', () => {
    const long = newCustomEnvironmentId('a'.repeat(100), new Set())
    expect(long).toMatch(/^env-a{40}-[a-z0-9]{4}$/)
    expect(newCustomEnvironmentId('Café Ritual', new Set())).toMatch(/^env-cafe-ritual-[a-z0-9]{4}$/)
    for (const name of ['', '!!!', '\u{1F600}']) expect(newCustomEnvironmentId(name, new Set())).toMatch(/^env-[a-z0-9]{4}$/)
  })

  it('retries on a collision', () => {
    const first = newCustomEnvironmentId('X', new Set(), fixed(0.1))
    const second = newCustomEnvironmentId('X', new Set([first]), fixed(0.1, 0.2))
    expect(second).not.toBe(first)
    expect(second).toMatch(/^env-x-[a-z0-9]{4}$/)
  })
})

describe('orderCategories', () => {
  const list = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id }))
  const ids = (l: { id: string }[]) => l.map((x) => x.id)

  it('puts the ordered ids first and keeps every other item in its default order after them', () => {
    expect(ids(orderCategories(list, ['d', 'b']))).toEqual(['d', 'b', 'a', 'c', 'e'])
    expect(ids(orderCategories(list, ['e']))).toEqual(['e', 'a', 'b', 'c', 'd'])
  })

  it('ignores unknown and repeated ids and an empty order, and does not change the list', () => {
    expect(ids(orderCategories(list, []))).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(ids(orderCategories(list, ['zzz', 'c', 'c', 'nope']))).toEqual(['c', 'a', 'b', 'd', 'e'])
    expect(ids(list)).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(orderCategories([], ['a'])).toEqual([])
  })

  it('returns the same item objects', () => {
    expect(orderCategories(list, ['c'])[0]).toBe(list[2])
  })

  it('moveId moves one place, clamped, without changing the input', () => {
    const order = ['a', 'b', 'c']
    expect(moveId(order, 'b', -1)).toEqual(['b', 'a', 'c'])
    expect(moveId(order, 'b', 1)).toEqual(['a', 'c', 'b'])
    expect(moveId(order, 'a', -1)).toEqual(['a', 'b', 'c'])
    expect(moveId(order, 'c', 1)).toEqual(['a', 'b', 'c'])
    expect(moveId(order, 'zzz', 1)).toEqual(['a', 'b', 'c'])
    expect(order).toEqual(['a', 'b', 'c'])
  })

  it('moveToIndex puts the id at that index of the result, clamped', () => {
    const order = ['a', 'b', 'c', 'd']
    expect(moveToIndex(order, 'a', 2)).toEqual(['b', 'c', 'a', 'd'])
    expect(moveToIndex(order, 'd', 0)).toEqual(['d', 'a', 'b', 'c'])
    expect(moveToIndex(order, 'b', 99)).toEqual(['a', 'c', 'd', 'b'])
    expect(moveToIndex(order, 'b', -5)).toEqual(['b', 'a', 'c', 'd'])
    expect(moveToIndex(order, 'c', 2)).toEqual(order)
    expect(moveToIndex(order, 'x', 1)).toEqual(order)
    expect(order).toEqual(['a', 'b', 'c', 'd'])
  })
})
