import { describe, expect, it } from 'vitest'
import { FORCE_FLOOR_MS, NinjaClient, type CacheEntry } from '@shared/ninja/client'
import { DoCacheStore, type KeyValueStorage } from '../src/worker/doCacheStore'

const URL1 = 'https://poe.ninja/poe2/api/economy/exchange/current/overview?league=Test&type=Currency'
const entry: CacheEntry = { url: URL1, etag: '"e1"', fetchedAt: 1_000_000_000, body: { v: 1 } }

class FakeStorage implements KeyValueStorage {
  readonly map = new Map<string, unknown>()
  readonly puts: string[] = []
  failPut: Error | null = null
  failGet: Error | null = null
  async get<T>(key: string): Promise<T | undefined> {
    if (this.failGet) throw this.failGet
    return this.map.get(key) as T | undefined
  }
  async put<T>(key: string, value: T): Promise<void> {
    if (this.failPut) throw this.failPut
    this.puts.push(key)
    this.map.set(key, structuredClone(value))
  }
}

describe('DoCacheStore', () => {
  it('keeps the body and the metadata in separate rows keyed by URL, and reads them back', async () => {
    const storage = new FakeStorage()
    const store = new DoCacheStore(storage)
    expect(await store.read(URL1)).toBeNull()
    await store.write(entry)
    expect([...storage.map.keys()].sort()).toEqual([`body:${URL1}`, `meta:${URL1}`])
    expect(storage.map.get(`body:${URL1}`)).toEqual({ v: 1 })
    expect(storage.map.get(`meta:${URL1}`)).toEqual({ url: URL1, etag: '"e1"', fetchedAt: 1_000_000_000 })
    expect(await store.read(URL1)).toEqual(entry)
    expect(await store.read(`${URL1}&other=1`)).toBeNull()
  })

  it('touch rewrites only the small metadata row', async () => {
    const storage = new FakeStorage()
    const store = new DoCacheStore(storage)
    await store.write(entry)
    storage.puts.length = 0
    await store.touch(URL1, 1_000_999_999)
    expect(storage.puts).toEqual([`meta:${URL1}`])
    expect(await store.read(URL1)).toEqual({ ...entry, fetchedAt: 1_000_999_999 })
    // touching something that is not stored writes nothing
    await store.touch(`${URL1}&nope=1`, 5)
    expect(storage.puts).toHaveLength(1)
  })

  it('treats missing halves, corrupt or mismatched values as a miss', async () => {
    const storage = new FakeStorage()
    const store = new DoCacheStore(storage)
    storage.map.set(`meta:${URL1}`, { url: URL1, etag: null, fetchedAt: 1 })
    expect(await store.read(URL1)).toBeNull() // no body
    storage.map.set(`body:${URL1}`, { v: 1 })
    expect(await store.read(URL1)).not.toBeNull()
    storage.map.set(`meta:${URL1}`, 'garbage')
    expect(await store.read(URL1)).toBeNull()
    storage.map.set(`meta:${URL1}`, { url: 'https://poe.ninja/other', etag: null, fetchedAt: 1 })
    expect(await store.read(URL1)).toBeNull()
    storage.map.set(`meta:${URL1}`, { url: URL1, etag: null, fetchedAt: 'x' })
    expect(await store.read(URL1)).toBeNull()
  })

  it('logs and ignores a failed write (for example a value over the storage limit)', async () => {
    const storage = new FakeStorage()
    storage.failPut = new Error('Value too large')
    const warnings: string[] = []
    const store = new DoCacheStore(storage, (m) => warnings.push(m))
    await expect(store.write(entry)).resolves.toBeUndefined()
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toMatch(/Value too large/)
    expect(storage.map.size).toBe(0)
    await expect(store.touch(URL1, 1)).resolves.toBeUndefined()
  })

  it('treats a failed read as a miss', async () => {
    const storage = new FakeStorage()
    storage.failGet = new Error('boom')
    const warnings: string[] = []
    expect(await new DoCacheStore(storage, (m) => warnings.push(m)).read(URL1)).toBeNull()
    expect(warnings).toHaveLength(1)
  })
})

describe('NinjaClient on top of DoCacheStore', () => {
  function setup(storage: KeyValueStorage, now: () => number, calls: string[], status = 200) {
    const fetchImpl = (async (input: unknown) => {
      calls.push(String(input))
      return status === 304
        ? new Response(null, { status: 304 })
        : new Response(JSON.stringify({ v: 1 }), { status, headers: { etag: '"e1"' } })
    }) as unknown as typeof fetch
    // a new client per call simulates the Durable Object being evicted and recreated
    return (extra: { forceFloorMs?: number } = {}) =>
      new NinjaClient({ store: new DoCacheStore(storage, () => {}), userAgent: () => 'test', fetchImpl, now, ...extra })
  }

  it('keeps serving from memory when persisting fails', async () => {
    const storage = new FakeStorage()
    storage.failPut = new Error('Value too large')
    const calls: string[] = []
    const client = setup(storage, () => 1_000_000_000, calls)()
    await client.get(URL1)
    const again = await client.get(URL1)
    expect(again).toMatchObject({ fromCache: true, stale: false })
    expect(calls).toHaveLength(1)
  })

  it('honours the force floor (no request, no write) even after the in-memory state is lost', async () => {
    const storage = new FakeStorage()
    let clock = 1_000_000_000
    const calls: string[] = []
    const floor = 15 * 60_000
    const make = setup(storage, () => clock, calls)
    await make({ forceFloorMs: floor }).get(URL1)
    storage.puts.length = 0
    clock += floor - 1
    const forced = await make({ forceFloorMs: floor }).get(URL1, { force: true })
    expect(forced.fromCache).toBe(true)
    expect(calls).toHaveLength(1)
    expect(storage.puts).toEqual([])
    // past the default 5 minute floor it is still served because this client uses a 15 minute floor
    expect(FORCE_FLOOR_MS).toBeLessThan(floor)
  })

  it('a 304 revalidation writes only the metadata row', async () => {
    const storage = new FakeStorage()
    let clock = 1_000_000_000
    const calls: string[] = []
    await setup(storage, () => clock, calls)().get(URL1)
    storage.puts.length = 0
    clock += FORCE_FLOOR_MS + 1
    const res = await setup(storage, () => clock, calls, 304)().get(URL1, { force: true })
    expect(res).toMatchObject({ body: { v: 1 }, fromCache: true, stale: false, fetchedAt: clock })
    expect(calls).toHaveLength(2)
    expect(storage.puts).toEqual([`meta:${URL1}`])
  })
})
