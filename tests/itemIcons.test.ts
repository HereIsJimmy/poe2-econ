import { describe, expect, it } from 'vitest'
import { createItemIconLoader, iconsOfRows, type IconChoice } from '../src/renderer/src/utils/itemIcons'

const ICON = (n: string) => `https://assets.poe.ninja/poe2/items/stackablecurrency/${n}.webp`

/** A resolver whose requests finish only when the test says so. */
function controlled() {
  const calls: Array<{ league: string; key: string; done: (icons: IconChoice[]) => void; fail: (e: Error) => void }> = []
  const resolve = (league: string, key: string) =>
    new Promise<IconChoice[]>((done, fail) => calls.push({ league, key, done, fail }))
  return { calls, resolve }
}
const tick = () => new Promise((r) => setTimeout(r, 0))

describe('iconsOfRows', () => {
  it('keeps unique valid icon urls, named after the first item that has each', () => {
    expect(
      iconsOfRows([
        { icon: ICON('a'), name: 'A' },
        { icon: ICON('a'), name: 'A again' },
        { icon: 'https://evil.example/x.png', name: 'Evil' },
        { name: 'No icon' },
        { icon: ICON('b'), name: 'B' }
      ])
    ).toEqual([
      { url: ICON('a'), name: 'A' },
      { url: ICON('b'), name: 'B' }
    ])
  })
})

describe('createItemIconLoader', () => {
  it('sends at most one request per key and league, however many times it is asked', async () => {
    const { calls, resolve } = controlled()
    const loader = createItemIconLoader(resolve)
    const a = loader.load('L1', 'currency:Currency')
    const b = loader.load('L1', 'currency:Currency')
    expect(calls).toHaveLength(1)
    calls[0].done([{ url: ICON('a'), name: 'A' }])
    await Promise.all([a, b])
    await loader.load('L1', 'currency:Currency') // cached: no new request
    expect(calls).toHaveLength(1)
    expect(loader.get('L1', 'currency:Currency')).toEqual([{ url: ICON('a'), name: 'A' }])
    expect(loader.get('L2', 'currency:Currency')).toBeUndefined()
    void loader.load('L2', 'currency:Currency') // another league is another entry
    expect(calls).toHaveLength(2)
  })

  it('runs at most two requests at a time and starts the next as one finishes', async () => {
    const { calls, resolve } = controlled()
    const loader = createItemIconLoader(resolve)
    const keys = ['a:A', 'b:B', 'c:C', 'd:D']
    const all = keys.map((k) => loader.load('L', k))
    expect(calls.map((c) => c.key)).toEqual(['a:A', 'b:B'])
    calls[0].done([])
    await tick()
    expect(calls.map((c) => c.key)).toEqual(['a:A', 'b:B', 'c:C'])
    calls[1].done([])
    calls[2].done([])
    await tick()
    expect(calls.map((c) => c.key)).toEqual(['a:A', 'b:B', 'c:C', 'd:D'])
    calls[3].done([])
    await Promise.all(all)
  })

  it('stores a response nobody is waiting for any more', async () => {
    const { calls, resolve } = controlled()
    const loader = createItemIconLoader(resolve)
    void loader.load('L', 'a:A').catch(() => {}) // the form that asked is long gone
    calls[0].done([{ url: ICON('late'), name: 'Late' }])
    await tick()
    expect(loader.get('L', 'a:A')).toEqual([{ url: ICON('late'), name: 'Late' }])
  })

  it('does not cache a failure: it rejects, frees its slot and can be asked for again', async () => {
    const { calls, resolve } = controlled()
    const loader = createItemIconLoader(resolve, 1)
    const first = loader.load('L', 'a:A')
    const queued = loader.load('L', 'b:B')
    calls[0].fail(new Error('HTTP 503'))
    await expect(first).rejects.toThrow('HTTP 503')
    await tick()
    expect(calls.map((c) => c.key)).toEqual(['a:A', 'b:B']) // the slot went on to the next one
    calls[1].done([])
    await queued
    expect(loader.get('L', 'a:A')).toBeUndefined()
    await tick()
    void loader.load('L', 'a:A')
    expect(calls).toHaveLength(3)
  })
})
