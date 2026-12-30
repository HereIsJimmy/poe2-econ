import { describe, expect, it } from 'vitest'
import {
  BUILTIN_ENVIRONMENTS,
  ENVIRONMENTS_FILE_TEMPLATE,
  ICON_HOSTS,
  isIconUrl,
  mergeEnvironments,
  parseUserEnvironments,
  stripJsonComments,
  stripTrailingCommas,
  validateEnvironment
} from '@shared/environments'
import { formatNumber, formatPercent, formatUpdated } from '@shared/format'
import { DEFAULT_SETTINGS, validateSettingsPatch } from '@shared/settings'
import { exchangeOverviewUrl } from '@shared/urls'
import { isExchangeOverview, isLeagues, isStashOverview } from '@shared/validate'
import { userAgentFor } from '@shared/userAgent'
import { exchangeFixture, fixture, stashFixture } from './helpers'

describe('formatNumber', () => {
  it('uses 2 significant digits below 1 and k above 1000', () => {
    expect(formatNumber(0.06565)).toBe('0.066')
    expect(formatNumber(0.5)).toBe('0.5')
    expect(formatNumber(7.61)).toBe('7.6')
    expect(formatNumber(193.5)).toBe('194')
    expect(formatNumber(1472)).toBe('1.5k')
    expect(formatNumber(1200)).toBe('1.2k')
    expect(formatNumber(0)).toBe('0')
  })
  it('formats percentages with sign', () => {
    expect(formatPercent(14.62)).toBe('+14.6%')
    expect(formatPercent(-8.67)).toBe('-8.7%')
    expect(formatPercent(303.8)).toBe('+304%')
  })
})

describe('formatUpdated', () => {
  const t0 = Date.parse('2026-01-01T12:00:00Z')
  const ago = (mins: number): string => new Date(t0 - mins * 60_000).toISOString()
  it('writes the long text in normal mode', () => {
    expect(formatUpdated(ago(0), t0, false)).toBe('updated just now')
    expect(formatUpdated(ago(5), t0, false)).toBe('updated 5 min ago')
    expect(formatUpdated(ago(65), t0, false)).toBe('updated 1 h 5 min ago')
    expect(formatUpdated(null, t0, false)).toBe('')
    expect(formatUpdated(undefined, t0, false)).toBe('')
  })
  it('writes the short text in compact mode', () => {
    expect(formatUpdated(ago(0), t0, true)).toBe('<1min.')
    expect(formatUpdated(ago(5), t0, true)).toBe('5min.')
    expect(formatUpdated(ago(65), t0, true)).toBe('1h 5min.')
    expect(formatUpdated(null, t0, true)).toBe('')
  })
  it('treats a future fetch time as just now', () => {
    expect(formatUpdated(ago(-3), t0, false)).toBe('updated just now')
    expect(formatUpdated(ago(-3), t0, true)).toBe('<1min.')
  })
})

describe('settings validation', () => {
  it('accepts valid patches and ignores unknown keys', () => {
    const { valid, errors } = validateSettingsPatch({ lootThreshold: 25, league: null, bogus: 1, contact: '  me@example.test ' })
    expect(errors).toEqual([])
    expect(valid).toEqual({ lootThreshold: 25, league: null, contact: 'me@example.test' })
  })
  it('rejects a contact that is not printable ASCII (it would break the User-Agent header)', () => {
    for (const bad of ['Łukasz', 'café', 'a\r\nb', 'x\ty', 'smile \u{1F600}', 'a'.repeat(201)]) {
      const { valid, errors } = validateSettingsPatch({ contact: bad })
      expect(errors, bad).toHaveLength(1)
      expect(errors[0]).toMatch(/contact/)
      expect(valid.contact).toBeUndefined()
    }
    expect(validateSettingsPatch({ contact: '' }).valid.contact).toBe('')
  })
  it('rejects invalid values', () => {
    const { errors } = validateSettingsPatch({ displayCurrency: 'usd', lootThreshold: -1, minListings: 'x', lootCurrency: 'mirror' })
    expect(errors).toHaveLength(4)
  })
  it('accepts a loot threshold currency independent of the display currency', () => {
    const { valid, errors } = validateSettingsPatch({ displayCurrency: 'exalted', lootCurrency: 'divine', lootThreshold: 0.5 })
    expect(errors).toEqual([])
    expect(valid).toEqual({ displayCurrency: 'exalted', lootCurrency: 'divine', lootThreshold: 0.5 })
  })
  it('has the documented defaults', () => {
    expect(DEFAULT_SETTINGS).toEqual({
      league: null,
      displayCurrency: 'exalted',
      lootThreshold: 10,
      lootCurrency: 'exalted',
      environmentViews: {},
      minVolume: 1,
      minListings: 5,
      displayMode: 'normal',
      categoryOrder: [],
      customEnvironments: [],
      contact: ''
    })
  })
  it('accepts the two display modes', () => {
    for (const mode of ['normal', 'compact']) {
      const { valid, errors } = validateSettingsPatch({ displayMode: mode })
      expect(errors).toEqual([])
      expect(valid).toEqual({ displayMode: mode })
    }
  })
  it('rejects an invalid display mode', () => {
    for (const bad of ['tiny', 1, null]) {
      const { valid, errors } = validateSettingsPatch({ displayMode: bad })
      expect(errors).toEqual(['displayMode must be normal or compact'])
      expect(valid.displayMode).toBeUndefined()
    }
  })
  it('validates per-environment view overrides', () => {
    const ok = validateSettingsPatch({
      environmentViews: { expedition: { displayCurrency: 'divine', lootThreshold: 1 }, currency: { lootCurrency: 'chaos' } }
    })
    expect(ok.errors).toEqual([])
    expect(ok.valid.environmentViews).toEqual({
      expedition: { displayCurrency: 'divine', lootThreshold: 1 },
      currency: { lootCurrency: 'chaos' }
    })
    const bad: unknown[] = [
      null,
      [],
      'x',
      { expedition: { displayCurrency: 'gold' } },
      { expedition: { lootThreshold: -1 } },
      { expedition: { minVolume: 3 } },
      { expedition: 'divine' },
      { ['x'.repeat(101)]: {} },
      { '': {} },
      Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`env-${i}`, {}]))
    ]
    for (const environmentViews of bad) {
      const r = validateSettingsPatch({ environmentViews })
      expect(r.errors.length, JSON.stringify(environmentViews).slice(0, 60)).toBeGreaterThan(0)
      expect(r.valid.environmentViews).toBeUndefined()
    }
  })
  it('loads saved overrides leniently: invalid entries are dropped one by one, extra entries ignored', () => {
    const raw = {
      environmentViews: { ok: { lootThreshold: 3 }, bad: { displayCurrency: 'gold' }, unknown: { minVolume: 1 }, notObj: 7 }
    }
    const strict = validateSettingsPatch(raw)
    expect(strict.valid.environmentViews).toBeUndefined()
    expect(strict.errors.length).toBeGreaterThan(0)
    const lenient = validateSettingsPatch(raw, { lenient: true })
    expect(lenient.valid.environmentViews).toEqual({ ok: { lootThreshold: 3 } })

    const many = Object.fromEntries(Array.from({ length: 205 }, (_, i) => [`env-${i}`, { lootThreshold: i }]))
    expect(Object.keys(validateSettingsPatch({ environmentViews: many }, { lenient: true }).valid.environmentViews!)).toHaveLength(200)
    expect(validateSettingsPatch({ environmentViews: many }).valid.environmentViews).toBeUndefined()
  })
  it('keeps a "__proto__" environment id as a plain entry', () => {
    const r = validateSettingsPatch(JSON.parse('{"environmentViews":{"__proto__":{"lootThreshold":3}}}'))
    expect(r.errors).toEqual([])
    expect(Object.hasOwn(r.valid.environmentViews!, '__proto__')).toBe(true)
    expect(({} as Record<string, unknown>).lootThreshold).toBeUndefined()
  })
})

describe('environments', () => {
  it('validates the built-ins', () => {
    for (const e of BUILTIN_ENVIRONMENTS) expect(validateEnvironment(e).error).toBeUndefined()
  })
  it('has unique built-in ids, in the documented order', () => {
    const ids = BUILTIN_ENVIRONMENTS.map((e) => e.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toEqual([
      'expedition',
      'currency',
      'fragments',
      'abyssal',
      'uncut-gems',
      'lineage-gems',
      'essences',
      'soul-cores-idols',
      'ritual-omens',
      'liquid-emotions',
      'catalysts',
      'forgemarks'
    ])
  })
  it('strips comments but not slashes inside strings', () => {
    expect(JSON.parse(stripJsonComments('[ // c\n "http://x//y" /* z */ ]'))).toEqual(['http://x//y'])
  })
  it('the generated template parses to an empty list', () => {
    const warnings: string[] = []
    expect(parseUserEnvironments(ENVIRONMENTS_FILE_TEMPLATE, (m) => warnings.push(m))).toEqual([])
    expect(warnings).toEqual([])
  })
  it('skips invalid entries with a warning and merges overrides', () => {
    const warnings: string[] = []
    const user = parseUserEnvironments(
      JSON.stringify([
        { id: 'expedition', name: 'My Expedition', sources: [{ kind: 'exchange', type: 'Expedition' }] },
        { id: 'bad', name: 'Bad', sources: [{ kind: 'exchange', type: 'Nope' }] },
        { id: 'bad2', name: 'Bad2', sources: [{ kind: 'exchange', type: 'Runes', include: { nameRegex: '(' } }] },
        { id: 'new', name: 'New', sources: [{ kind: 'stash', type: 'UniqueWeapons' }] }
      ]),
      (m) => warnings.push(m)
    )
    expect(warnings).toHaveLength(2)
    const merged = mergeEnvironments(BUILTIN_ENVIRONMENTS, user)
    expect(merged.map((e) => [e.id, e.name])).toEqual([
      ['expedition', 'My Expedition'],
      ...BUILTIN_ENVIRONMENTS.slice(1).map((e) => [e.id, e.name]),
      ['new', 'New']
    ])
  })
  it('accepts a BOM and trailing commas', () => {
    const warnings: string[] = []
    const text =
      String.fromCharCode(0xfeff) +
      '[ // c\n { "id": "a", "name": "A, ]", "sources": [ { "kind": "exchange", "type": "Breach", }, ], }, ]'
    const envs = parseUserEnvironments(text, (m) => warnings.push(m))
    expect(warnings).toEqual([])
    expect(envs.map((e) => [e.id, e.name])).toEqual([['a', 'A, ]']])
  })
  it('keeps commas inside strings and escaped quotes intact', () => {
    expect(JSON.parse(stripTrailingCommas('{"a": "x,}\\",", }'))).toEqual({ a: 'x,}",' })
  })
  it('first duplicate id in the user file wins, with a warning per duplicate', () => {
    const warnings: string[] = []
    const mk = (id: string, name: string) => ({ id, name, sources: [{ kind: 'exchange', type: 'Breach' }] })
    const user = parseUserEnvironments(
      JSON.stringify([mk('expedition', 'First'), mk('expedition', 'Second'), mk('x', 'X1'), mk('x', 'X2')]),
      (m) => warnings.push(m)
    )
    expect(warnings).toHaveLength(2)
    expect(warnings[0]).toMatch(/duplicate id "expedition"/)
    expect(mergeEnvironments(BUILTIN_ENVIRONMENTS, user).map((e) => e.name)).toEqual([
      'First',
      ...BUILTIN_ENVIRONMENTS.slice(1).map((e) => e.name),
      'X1'
    ])
    // mergeEnvironments is also safe on its own with duplicates
    const raw = [mk('expedition', 'A'), mk('expedition', 'B')].map((e) => validateEnvironment(e).env!)
    expect(mergeEnvironments(BUILTIN_ENVIRONMENTS, raw).map((e) => e.name)).toEqual([
      'A',
      ...BUILTIN_ENVIRONMENTS.slice(1).map((e) => e.name)
    ])
  })
  it('warns on malformed JSON', () => {
    const warnings: string[] = []
    expect(parseUserEnvironments('{ not json', (m) => warnings.push(m))).toEqual([])
    expect(warnings).toHaveLength(1)
  })
  it('gives every built-in an https icon on an allowed host that isIconUrl accepts', () => {
    for (const e of BUILTIN_ENVIRONMENTS) {
      expect(e.icon, e.id).toBeTruthy()
      expect(isIconUrl(e.icon), e.id).toBe(true)
      const u = new URL(e.icon!)
      expect(u.protocol, e.id).toBe('https:')
      expect(ICON_HOSTS as readonly string[], e.id).toContain(u.hostname)
    }
    const icon = (id: string) => BUILTIN_ENVIRONMENTS.find((e) => e.id === id)!.icon!
    expect(icon('abyssal').endsWith('preservedjawbone.webp')).toBe(true)
    expect(icon('ritual-omens')).toContain('VoodooOmens3Red')
  })
  it('keeps a valid icon and rejects invalid ones', () => {
    const mk = (icon: unknown) => ({ id: 'a', name: 'A', icon, sources: [{ kind: 'exchange', type: 'Breach' }] })
    const url = 'https://web.poecdn.com/gen/image/x/y/z.png'
    expect(validateEnvironment(mk(url)).env?.icon).toBe(url)
    expect(
      validateEnvironment(mk('https://assets.poe.ninja/poe2/items/stackablecurrency/preservedjawbone.webp')).error
    ).toBeUndefined()
    const msg = '"icon" must be an https URL on web.poecdn.com or a poe.ninja item icon'
    for (const bad of [
      'http://web.poecdn.com/a.png',
      // poe.ninja URLs the icon mirror cannot serve are not displayable, so not accepted
      'https://assets.poe.ninja/poe2/items/a.webp',
      'https://assets.poe.ninja/poe2/items/stackablecurrency/a.png',
      'https://assets.poe.ninja/poe2/items/stackablecurrency/a.webp?x=1',
      'https://assets.poe.ninja/other/a.webp',
      'http://assets.poe.ninja/poe2/items/stackablecurrency/a.webp',
      'https://assets.poe.ninja.evil.example/poe2/items/stackablecurrency/a.webp',
      'https://example.com/a.png',
      7,
      'not a url',
      'https://web.poecdn.com/' + 'a'.repeat(1001)
    ])
      expect(validateEnvironment(mk(bad)).error, String(bad)).toBe(msg)
    expect(validateEnvironment({ id: 'a', name: 'A', sources: [{ kind: 'exchange', type: 'Breach' }] }).env?.icon).toBeUndefined()
  })
})

describe('userAgentFor', () => {
  it('drops characters outside printable ASCII', () => {
    const accent = String.fromCharCode(0x141)
    expect(userAgentFor('1.0.0', `ab${accent}c\r\n d`)).toBe('poe2-econ/1.0.0 (personal desktop app); contact: abc d')
    expect(userAgentFor('1.0.0', accent + accent)).toBe('poe2-econ/1.0.0 (personal desktop app)')
    expect(userAgentFor('1.0.0', '')).toBe('poe2-econ/1.0.0 (personal desktop app)')
  })
})

describe('response validators', () => {
  it('accept the real fixtures', () => {
    expect(isLeagues(fixture('leagues'))).toBe(true)
    expect(isExchangeOverview(exchangeFixture('Expedition'))).toBe(true)
    expect(isStashOverview(stashFixture('UniqueWeapons'))).toBe(true)
  })
  it('reject unexpected shapes', () => {
    expect(isLeagues({ id: 'x' })).toBe(false)
    expect(isLeagues([{ name: 'x' }])).toBe(false)
    expect(isExchangeOverview({ core: { primary: 'divine', rates: {} }, lines: [] })).toBe(false)
    expect(isExchangeOverview({ core: { primary: 1, rates: {} }, lines: [], items: [] })).toBe(false)
    expect(isExchangeOverview({ lines: [], items: [] })).toBe(false)
    expect(isExchangeOverview(null)).toBe(false)
    expect(isStashOverview({ core: { primary: 'divine', rates: {} }, lines: {} })).toBe(false)
    expect(isStashOverview({ core: { primary: 'divine' }, lines: [] })).toBe(false)
  })
})

describe('urls', () => {
  it('encodes the league id (not a slug)', () => {
    expect(exchangeOverviewUrl('Conquerors of Wraeclast', 'Expedition')).toBe(
      'https://poe.ninja/poe2/api/economy/exchange/current/overview?league=Conquerors%20of%20Wraeclast&type=Expedition'
    )
  })
})
