import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ICON_CDN_BASE } from '@shared/icons'

const KEY = 'poe2/items/stackablecurrency/currencyupgradetorare.webp'
const NINJA = `https://assets.poe.ninja/${KEY}`
const POECDN = 'https://web.poecdn.com/gen/image/abc/def.png'

async function load(platform: 'web' | 'electron') {
  vi.resetModules()
  vi.doMock('../src/renderer/src/api', () => ({ api: { platform } }))
  return import('../src/renderer/src/utils/iconSrc')
}

describe('iconSrc (renderer)', () => {
  beforeEach(() => vi.resetModules())

  it('web and desktop alike: poe.ninja icons come from the CDN only', async () => {
    for (const platform of ['web', 'electron'] as const) {
      const { iconSrc } = await load(platform)
      expect(iconSrc(NINJA)).toBe(`${ICON_CDN_BASE}${KEY}`)
    }
  })

  it('leaves other URLs unchanged on both platforms', async () => {
    for (const platform of ['web', 'electron'] as const) {
      const { iconSrc } = await load(platform)
      expect(iconSrc(POECDN)).toBe(POECDN)
      expect(iconSrc(undefined)).toBeUndefined()
    }
  })
})

describe('useIconSources', () => {
  it('shows the CDN URL, and is failed once its image failed', async () => {
    const { useIconSources } = await load('web')
    const icons = useIconSources()
    expect(icons.src(NINJA)).toBe(`${ICON_CDN_BASE}${KEY}`)
    expect(icons.failed(NINJA)).toBe(false)
    icons.onError(NINJA)
    expect(icons.failed(NINJA)).toBe(true)
    expect(icons.src(NINJA)).toBe(`${ICON_CDN_BASE}${KEY}`)
  })

  it('is keyed by URL: another icon keeps its own state', async () => {
    const { useIconSources } = await load('web')
    const icons = useIconSources()
    const other = `https://assets.poe.ninja/poe2/items/runes/other.webp`
    icons.onError(NINJA)
    expect(icons.failed(other)).toBe(false)
    expect(icons.src(other)).toBe(`${ICON_CDN_BASE}poe2/items/runes/other.webp`)
  })

  it('a non-poe.ninja icon fails on its first error; no URL never fails', async () => {
    const { useIconSources } = await load('web')
    const icons = useIconSources()
    icons.onError(POECDN)
    expect(icons.failed(POECDN)).toBe(true)
    icons.onError(undefined)
    expect(icons.failed(undefined)).toBe(false)
    expect(icons.src(undefined)).toBeUndefined()
  })
})
