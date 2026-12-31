import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ICON_CDN_BASE, PRODUCTION_ORIGIN } from '@shared/icons'

const KEY = 'poe2/items/stackablecurrency/currencyupgradetorare.webp'
const NINJA = `https://assets.poe.ninja/${KEY}`
const POECDN = 'https://web.poecdn.com/gen/image/abc/def.png'

async function load(platform: 'web' | 'electron') {
  vi.resetModules()
  vi.doMock('../src/renderer/src/api', () => ({ api: { platform } }))
  return import('../src/renderer/src/utils/iconSrc')
}

describe('iconSources (renderer)', () => {
  beforeEach(() => vi.resetModules())

  it('web: the CDN, then the Worker on the same origin', async () => {
    const { iconSources, iconSrc } = await load('web')
    expect(iconSources(NINJA)).toEqual([`${ICON_CDN_BASE}${KEY}`, `/icons/${KEY}`])
    expect(iconSrc(NINJA)).toBe(`${ICON_CDN_BASE}${KEY}`)
  })

  it('desktop: the CDN, then the Worker of the production web app', async () => {
    const { iconSources } = await load('electron')
    expect(iconSources(NINJA)).toEqual([`${ICON_CDN_BASE}${KEY}`, `${PRODUCTION_ORIGIN}/icons/${KEY}`])
  })

  it('leaves other URLs unchanged on both platforms', async () => {
    for (const platform of ['web', 'electron'] as const) {
      const { iconSources } = await load(platform)
      expect(iconSources(POECDN)).toEqual([POECDN])
      expect(iconSources(undefined)).toEqual([])
    }
  })
})

describe('useIconSources', () => {
  it('moves on to the Worker URL, and is failed only after every source failed', async () => {
    const { useIconSources } = await load('web')
    const icons = useIconSources()
    expect(icons.src(NINJA)).toBe(`${ICON_CDN_BASE}${KEY}`)
    expect(icons.failed(NINJA)).toBe(false)
    icons.onError(NINJA)
    expect(icons.src(NINJA)).toBe(`/icons/${KEY}`)
    expect(icons.failed(NINJA)).toBe(false)
    icons.onError(NINJA)
    expect(icons.failed(NINJA)).toBe(true)
    expect(icons.src(NINJA)).toBe(`/icons/${KEY}`)
  })

  it('is keyed by URL: another icon keeps its own state', async () => {
    const { useIconSources } = await load('web')
    const icons = useIconSources()
    const other = `https://assets.poe.ninja/poe2/items/runes/other.webp`
    icons.onError(NINJA)
    icons.onError(NINJA)
    expect(icons.failed(other)).toBe(false)
    expect(icons.src(other)).toBe(`${ICON_CDN_BASE}poe2/items/runes/other.webp`)
  })

  it('a single-source icon fails on its first error; no URL never fails', async () => {
    const { useIconSources } = await load('web')
    const icons = useIconSources()
    icons.onError(POECDN)
    expect(icons.failed(POECDN)).toBe(true)
    icons.onError(undefined)
    expect(icons.failed(undefined)).toBe(false)
    expect(icons.src(undefined)).toBeUndefined()
  })
})
