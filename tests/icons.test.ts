import { describe, expect, it } from 'vitest'
import {
  ICON_BUCKET_PREFIX,
  ICON_CDN_BASE,
  ICON_CDN_ORIGIN,
  iconSources,
  iconSrc,
  isIconKey,
  ninjaIconKey,
  PRODUCTION_ORIGIN
} from '@shared/icons'

const NINJA = 'https://assets.poe.ninja/poe2/items/stackablecurrency/currencyupgradetorare.webp'
const KEY = 'poe2/items/stackablecurrency/currencyupgradetorare.webp'

describe('ninjaIconKey', () => {
  it('returns the path of a poe.ninja item icon', () => {
    expect(ninjaIconKey(NINJA)).toBe(KEY)
    expect(ninjaIconKey('https://assets.poe.ninja/poe2/items/runes/rune_of_renown.v2.webp')).toBe(
      'poe2/items/runes/rune_of_renown.v2.webp'
    )
  })

  it.each([
    ['another host', 'https://web.poecdn.com/gen/image/abc/def.png'],
    ['a look-alike host', 'https://assets.poe.ninja.evil.test/poe2/items/a/b.webp'],
    ['a subdomain', 'https://x.assets.poe.ninja/poe2/items/a/b.webp'],
    ['http', 'http://assets.poe.ninja/poe2/items/a/b.webp'],
    ['a port', 'https://assets.poe.ninja:8443/poe2/items/a/b.webp'],
    ['a query string', `${NINJA}?v=2`],
    ['a fragment', `${NINJA}#x`],
    ['an odd extension', 'https://assets.poe.ninja/poe2/items/a/b.png'],
    ['another folder', 'https://assets.poe.ninja/poe1/items/a/b.webp'],
    ['a deeper path', 'https://assets.poe.ninja/poe2/items/a/b/c.webp'],
    ['an uppercase path', 'https://assets.poe.ninja/poe2/items/A/b.webp'],
    ['an encoded dot-dot', 'https://assets.poe.ninja/poe2/items/%2e%2e/b.webp'],
    ['a dot-dot in the name', 'https://assets.poe.ninja/poe2/items/a/b..webp'],
    ['an empty folder', 'https://assets.poe.ninja/poe2/items//b.webp'],
    ['not a URL', 'poe2/items/a/b.webp'],
    ['an empty string', '']
  ])('is null for %s', (_name, url) => {
    expect(ninjaIconKey(url)).toBeNull()
  })

  it('is null for undefined', () => {
    expect(ninjaIconKey(undefined)).toBeNull()
  })
})

describe('isIconKey', () => {
  it('accepts exactly the keys the Worker serves', () => {
    expect(isIconKey(KEY)).toBe(true)
    expect(isIconKey('poe2/items/a/b.webp')).toBe(true)
    expect(isIconKey('/poe2/items/a/b.webp')).toBe(false)
    expect(isIconKey('poe2/items/a/..b.webp')).toBe(false)
    expect(isIconKey('poe2/items/a/b.webp/')).toBe(false)
    expect(isIconKey('poe2/items/a/b.webp\n')).toBe(false)
  })
})

describe('iconSrc', () => {
  it('maps poe.ninja icons onto the base (web: same origin, desktop: the production origin)', () => {
    expect(iconSrc(NINJA, '/icons/')).toBe(`/icons/${KEY}`)
    expect(iconSrc(NINJA, `${PRODUCTION_ORIGIN}/icons/`)).toBe(`${PRODUCTION_ORIGIN}/icons/${KEY}`)
  })

  it('leaves everything else alone', () => {
    for (const url of [
      'https://web.poecdn.com/gen/image/abc/def.png',
      'http://assets.poe.ninja/poe2/items/a/b.webp',
      `${NINJA}?v=2`,
      'https://assets.poe.ninja/poe2/items/../b.webp',
      'https://example.com/a.webp',
      'not a url'
    ])
      expect(iconSrc(url, '/icons/')).toBe(url)
  })

  it('passes undefined through', () => {
    expect(iconSrc(undefined, '/icons/')).toBeUndefined()
  })
})

describe('the icon CDN', () => {
  it('is the shared static bucket under the prefix of this project', () => {
    expect(ICON_CDN_ORIGIN).toBe('https://static.itsgmee.com')
    expect(ICON_BUCKET_PREFIX).toBe('poe2-econ/icons/')
    expect(ICON_CDN_BASE).toBe('https://static.itsgmee.com/poe2-econ/icons/')
    expect(iconSrc(NINJA, ICON_CDN_BASE)).toBe(`https://static.itsgmee.com/poe2-econ/icons/${KEY}`)
  })
})

describe('iconSources', () => {
  const bases = [ICON_CDN_BASE, '/icons/']

  it('lists the CDN first, then the Worker, for a poe.ninja icon', () => {
    expect(iconSources(NINJA, bases)).toEqual([`${ICON_CDN_BASE}${KEY}`, `/icons/${KEY}`])
    expect(iconSources(NINJA, [ICON_CDN_BASE, `${PRODUCTION_ORIGIN}/icons/`])).toEqual([
      `${ICON_CDN_BASE}${KEY}`,
      `${PRODUCTION_ORIGIN}/icons/${KEY}`
    ])
  })

  it('leaves everything else as the single source', () => {
    for (const url of ['https://web.poecdn.com/gen/image/abc/def.png', `${NINJA}?v=2`, 'not a url'])
      expect(iconSources(url, bases)).toEqual([url])
  })

  it('is empty without a URL', () => {
    expect(iconSources(undefined, bases)).toEqual([])
    expect(iconSources('', bases)).toEqual([])
  })
})
