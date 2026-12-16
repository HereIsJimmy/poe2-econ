import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { NinjaClient } from '@shared/ninja/client'
import { FsCacheStore } from '../src/main/ninja/fsCacheStore'

const URL1 = 'https://poe.ninja/poe2/api/economy/exchange/current/overview?league=Test&type=Currency'
const entry = { url: URL1, etag: '"e1"', fetchedAt: 1_000_000_000, body: { v: 1 } }
const fileFor = (url: string): string => `${createHash('sha1').update(url).digest('hex')}.json`

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'poe2econ-fs-'))
})
afterEach(() => rm(dir, { recursive: true, force: true }))

describe('FsCacheStore', () => {
  it('writes <dir>/<sha1(url)>.json atomically and reads it back', async () => {
    const store = new FsCacheStore(join(dir, 'nested', 'cache'))
    expect(await store.read(URL1)).toBeNull()
    await store.write(entry)
    const files = await readdir(join(dir, 'nested', 'cache'))
    expect(files).toEqual([fileFor(URL1)]) // mkdir -p worked and no .tmp is left behind
    expect(JSON.parse(await readFile(join(dir, 'nested', 'cache', fileFor(URL1)), 'utf8'))).toEqual(entry)
    expect(await store.read(URL1)).toEqual(entry)
  })

  it('ignores corrupt, mismatched and incomplete files', async () => {
    const store = new FsCacheStore(dir)
    const file = join(dir, fileFor(URL1))

    await writeFile(file, '{ not json')
    expect(await store.read(URL1)).toBeNull()

    await writeFile(file, JSON.stringify({ ...entry, url: 'https://poe.ninja/other' }))
    expect(await store.read(URL1)).toBeNull()

    await writeFile(file, JSON.stringify({ ...entry, fetchedAt: 'yesterday' }))
    expect(await store.read(URL1)).toBeNull()

    await writeFile(file, JSON.stringify({ url: URL1, etag: null, fetchedAt: 1 }))
    expect(await store.read(URL1)).toBeNull()

    await writeFile(file, 'null')
    expect(await store.read(URL1)).toBeNull()
  })

  it('lets a new client reuse the disk cache without a request', async () => {
    let calls = 0
    const fetchImpl = (async () => {
      calls++
      return new Response(JSON.stringify({ v: 1 }), { status: 200 })
    }) as unknown as typeof fetch
    const make = () => new NinjaClient({ store: new FsCacheStore(dir), userAgent: () => 'test', fetchImpl })
    await make().get(URL1)
    const again = await make().get(URL1)
    expect(again).toMatchObject({ body: { v: 1 }, fromCache: true })
    expect(calls).toBe(1)
  })

  it('does not break the client when the directory cannot be written', async () => {
    const blocker = join(dir, 'file-not-dir')
    await writeFile(blocker, 'x')
    const fetchImpl = (async () => new Response(JSON.stringify({ v: 1 }), { status: 200 })) as unknown as typeof fetch
    const client = new NinjaClient({ store: new FsCacheStore(join(blocker, 'cache')), userAgent: () => 'test', fetchImpl })
    await expect(client.get(URL1)).resolves.toMatchObject({ body: { v: 1 }, fromCache: false })
    await expect(client.get(URL1)).resolves.toMatchObject({ fromCache: true }) // memory layer
  })

  it('has no cheap touch: a 304 rewrites the whole entry (the desktop behaviour)', async () => {
    let clock = 1_000_000_000
    let status = 200
    const fetchImpl = (async () =>
      status === 304
        ? new Response(null, { status: 304 })
        : new Response(JSON.stringify({ v: 1 }), { status: 200, headers: { etag: '"e1"' } })) as unknown as typeof fetch
    const store = new FsCacheStore(dir)
    expect('touch' in store).toBe(false)
    const client = new NinjaClient({ store, userAgent: () => 'test', fetchImpl, now: () => clock })
    await client.get(URL1)
    clock += 31 * 60_000
    status = 304
    await client.get(URL1)
    expect(await store.read(URL1)).toEqual({ url: URL1, etag: '"e1"', fetchedAt: clock, body: { v: 1 } })
  })
})
