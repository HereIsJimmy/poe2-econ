import { beforeEach, describe, expect, it } from 'vitest'
import { FORCE_FLOOR_MS, NinjaClient, DEFAULT_TTL_MS, LEAGUES_TTL_MS, MAX_BACKOFF_MS } from '@shared/ninja/client'
import { userAgentFor } from '@shared/userAgent'
import { MemoryCacheStore, TouchingMemoryStore } from './helpers'

const URL1 = 'https://poe.ninja/poe2/api/economy/exchange/current/overview?league=Test&type=Currency'
const LEAGUES = 'https://poe.ninja/poe2/api/economy/leagues'

type Call = { url: string; headers: Record<string, string> }

function jsonResponse(body: unknown, init: { status?: number; etag?: string } = {}): Response {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: init.etag ? { etag: init.etag } : {}
  })
}

let store: MemoryCacheStore
let clock: number
let calls: Call[]
let responder: (call: Call, signal?: AbortSignal | null) => Promise<Response> | Response

const fakeFetch = (async (input: unknown, init?: RequestInit) => {
  const call: Call = { url: String(input), headers: { ...((init?.headers as Record<string, string>) ?? {}) } }
  calls.push(call)
  return responder(call, init?.signal)
}) as unknown as typeof fetch

function makeClient(
  extra: {
    userAgent?: () => string
    timeoutMs?: number
    failureBackoffMs?: number
    forceFloorMs?: number
    maxMemoryEntries?: number
    store?: MemoryCacheStore
  } = {}
) {
  return new NinjaClient({
    store: extra.store ?? store,
    forceFloorMs: extra.forceFloorMs,
    maxMemoryEntries: extra.maxMemoryEntries,
    userAgent: extra.userAgent ?? (() => 'test-agent'),
    fetchImpl: fakeFetch,
    now: () => clock,
    timeoutMs: extra.timeoutMs,
    failureBackoffMs: extra.failureBackoffMs ?? 60_000
  })
}

beforeEach(async () => {
  store = new MemoryCacheStore()
  clock = 1_000_000_000
  calls = []
  responder = () => jsonResponse({ v: 1 }, { etag: '"e1"' })
})

describe('NinjaClient cache policy', () => {
  it('fetches on a miss, then serves from cache within the TTL without fetching', async () => {
    const c = makeClient()
    const a = await c.get(URL1)
    expect(a).toMatchObject({ body: { v: 1 }, fromCache: false, stale: false, fetchedAt: clock })
    clock += DEFAULT_TTL_MS - 1
    const b = await c.get(URL1)
    expect(b).toMatchObject({ body: { v: 1 }, fromCache: true, stale: false })
    expect(calls).toHaveLength(1)
  })

  it('persists to the store and reads it back in a new client', async () => {
    await makeClient().get(URL1)
    expect(store.entries.get(URL1)).toEqual({ url: URL1, etag: '"e1"', fetchedAt: clock, body: { v: 1 } })

    calls = []
    const fresh = await makeClient().get(URL1)
    expect(fresh.fromCache).toBe(true)
    expect(calls).toHaveLength(0)
  })

  it('uses a 6 h TTL for the leagues endpoint', async () => {
    const c = makeClient()
    await c.get(LEAGUES)
    clock += LEAGUES_TTL_MS - 1
    await c.get(LEAGUES)
    expect(calls).toHaveLength(1)
    clock += 2
    await c.get(LEAGUES)
    expect(calls).toHaveLength(2)
  })

  it('sends If-None-Match after the TTL and refreshes fetchedAt on 304', async () => {
    const c = makeClient()
    await c.get(URL1)
    clock += DEFAULT_TTL_MS + 1
    responder = () => new Response(null, { status: 304 })
    const r = await c.get(URL1)
    expect(calls).toHaveLength(2)
    expect(calls[1].headers['If-None-Match']).toBe('"e1"')
    expect(r).toMatchObject({ body: { v: 1 }, fromCache: true, stale: false, fetchedAt: clock })
    // the refreshed timestamp makes it fresh again
    await c.get(URL1)
    expect(calls).toHaveLength(2)
  })

  it('stores the new body and etag on 200', async () => {
    const c = makeClient()
    await c.get(URL1)
    clock += DEFAULT_TTL_MS + 1
    responder = () => jsonResponse({ v: 2 }, { etag: '"e2"' })
    const r = await c.get(URL1)
    expect(r).toMatchObject({ body: { v: 2 }, fromCache: false })
    clock += DEFAULT_TTL_MS + 1
    responder = () => new Response(null, { status: 304 })
    await c.get(URL1)
    expect(calls[2].headers['If-None-Match']).toBe('"e2"')
  })

  it('force within 5 minutes still returns the cache without a request', async () => {
    const c = makeClient()
    await c.get(URL1)
    clock += FORCE_FLOOR_MS - 1
    const r = await c.get(URL1, { force: true })
    expect(r.fromCache).toBe(true)
    expect(calls).toHaveLength(1)
  })

  it('force after 5 minutes revalidates even though the TTL has not expired', async () => {
    const c = makeClient()
    await c.get(URL1)
    clock += FORCE_FLOOR_MS + 1
    responder = () => new Response(null, { status: 304 })
    await c.get(URL1, { force: true })
    expect(calls).toHaveLength(2)
    expect(calls[1].headers['If-None-Match']).toBe('"e1"')
  })
})

describe('NinjaClient failures', () => {
  it('returns the stale cache with the error on a network error', async () => {
    const c = makeClient()
    await c.get(URL1)
    clock += DEFAULT_TTL_MS + 1
    responder = () => {
      throw new TypeError('fetch failed')
    }
    const r = await c.get(URL1)
    expect(r).toMatchObject({ body: { v: 1 }, fromCache: true, stale: true, error: 'fetch failed' })
  })

  it('returns the stale cache on a non-OK status', async () => {
    const c = makeClient()
    await c.get(URL1)
    clock += DEFAULT_TTL_MS + 1
    responder = () => new Response('nope', { status: 429 })
    const r = await c.get(URL1)
    expect(r.stale).toBe(true)
    expect(r.error).toMatch(/HTTP 429/)
  })

  it('backs off after a failure instead of hammering the server', async () => {
    const c = makeClient()
    await c.get(URL1)
    clock += DEFAULT_TTL_MS + 1
    responder = () => new Response('', { status: 503 })
    await c.get(URL1)
    const r = await c.get(URL1)
    expect(calls).toHaveLength(2)
    expect(r.stale).toBe(true)
    clock += 60_001
    await c.get(URL1)
    expect(calls).toHaveLength(3)
  })

  it('throws when there is no cache to fall back to', async () => {
    const c = makeClient()
    responder = () => {
      throw new TypeError('fetch failed')
    }
    await expect(c.get(URL1)).rejects.toThrow(/fetch failed/)
    responder = () => new Response('', { status: 500 })
    await expect(makeClient().get(URL1)).rejects.toThrow(/HTTP 500/)
  })

  it('aborts after the timeout', async () => {
    responder = (_c, signal) =>
      new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
      })
    await expect(makeClient({ timeoutMs: 20 }).get(URL1)).rejects.toThrow(/timed out/)
  })
})

describe('NinjaClient concurrency', () => {
  it('dedupes in-flight requests for the same URL', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    responder = async () => {
      await gate
      return jsonResponse({ v: 1 })
    }
    const c = makeClient()
    const p = [c.get(URL1), c.get(URL1, { force: true }), c.get(URL1)]
    release()
    const results = await Promise.all(p)
    expect(calls).toHaveLength(1)
    expect(results.every((r) => r.body && (r.body as { v: number }).v === 1)).toBe(true)
  })

  it('runs at most 2 requests at the same time', async () => {
    let active = 0
    let peak = 0
    responder = async () => {
      active++
      peak = Math.max(peak, active)
      await new Promise((r) => setTimeout(r, 10))
      active--
      return jsonResponse({ v: 1 })
    }
    const c = makeClient()
    await Promise.all([1, 2, 3, 4, 5].map((i) => c.get(`${URL1}&n=${i}`)))
    expect(calls).toHaveLength(5)
    expect(peak).toBe(2)
  })
})

describe('User-Agent', () => {
  it('is sent on every request and includes the contact only when set', async () => {
    let contact = ''
    const c = makeClient({ userAgent: () => userAgentFor('0.1.0', contact) })
    await c.get(URL1)
    contact = 'me@example.test'
    await c.get(`${URL1}&x=1`)
    expect(calls[0].headers['User-Agent']).toBe('poe2-econ/0.1.0 (personal desktop app)')
    expect(calls[1].headers['User-Agent']).toBe('poe2-econ/0.1.0 (personal desktop app); contact: me@example.test')
  })
})

describe('failure back-off without a cache entry', () => {
  it('does not re-request a URL that just failed and has no cache', async () => {
    responder = () => new Response('', { status: 503 })
    const c = makeClient()
    await expect(c.get(URL1)).rejects.toThrow(/HTTP 503/)
    await expect(c.get(URL1, { force: true })).rejects.toThrow(/HTTP 503.*poe\.ninja/)
    expect(calls).toHaveLength(1)
    clock += 60_001
    responder = () => jsonResponse({ v: 1 })
    await expect(c.get(URL1)).resolves.toMatchObject({ body: { v: 1 } })
    expect(calls).toHaveLength(2)
  })

  it('extends the window with Retry-After in seconds', async () => {
    responder = () => new Response('', { status: 429, headers: { 'retry-after': '120' } })
    const c = makeClient()
    await expect(c.get(URL1)).rejects.toThrow(/429/)
    clock += 119_000
    await expect(c.get(URL1)).rejects.toThrow(/429/)
    expect(calls).toHaveLength(1)
    clock += 2_000
    await expect(c.get(URL1)).rejects.toThrow(/429/)
    expect(calls).toHaveLength(2)
  })

  it('understands an HTTP-date Retry-After and caps the window at 10 minutes', async () => {
    responder = () =>
      new Response('', { status: 503, headers: { 'retry-after': new Date(clock + 300_000).toUTCString() } })
    const c = makeClient()
    await expect(c.get(URL1)).rejects.toThrow()
    clock += 299_000
    await expect(c.get(URL1)).rejects.toThrow()
    expect(calls).toHaveLength(1)

    calls = []
    responder = () => new Response('', { status: 429, headers: { 'retry-after': '86400' } })
    const c2 = makeClient()
    const other = `${URL1}&other=1`
    await expect(c2.get(other)).rejects.toThrow()
    clock += MAX_BACKOFF_MS - 1
    await expect(c2.get(other)).rejects.toThrow()
    expect(calls).toHaveLength(1)
    clock += 2
    await expect(c2.get(other)).rejects.toThrow()
    expect(calls).toHaveLength(2)
  })

  it('ignores Retry-After on other statuses', async () => {
    responder = () => new Response('', { status: 500, headers: { 'retry-after': '3600' } })
    const c = makeClient()
    await expect(c.get(URL1)).rejects.toThrow()
    clock += 60_001
    await expect(c.get(URL1)).rejects.toThrow()
    expect(calls).toHaveLength(2)
  })
})

describe('response validation', () => {
  const isV = (b: unknown) => typeof b === 'object' && b !== null && 'v' in b

  it('does not cache a 200 that fails validation and treats it as a failure', async () => {
    responder = () => jsonResponse({ nope: true }, { etag: '"bad"' })
    const c = makeClient()
    await expect(c.get(URL1, { validate: isV })).rejects.toThrow(/Unexpected response shape/)
    expect(store.entries.size).toBe(0)
    // a later good response is stored normally
    clock += 60_001
    responder = () => jsonResponse({ v: 1 })
    await expect(c.get(URL1, { validate: isV })).resolves.toMatchObject({ body: { v: 1 }, fromCache: false })
  })

  it('keeps the previous good cache (stale) when a refresh returns a bad shape', async () => {
    const c = makeClient()
    await c.get(URL1, { validate: isV })
    clock += DEFAULT_TTL_MS + 1
    responder = () => jsonResponse({ nope: true })
    const r = await c.get(URL1, { validate: isV })
    expect(r).toMatchObject({ body: { v: 1 }, stale: true })
    expect(r.error).toMatch(/Unexpected response shape/)
  })

  it('ignores an invalid cached body from the store', async () => {
    await makeClient().get(URL1)
    responder = () => jsonResponse({ v: 2 })
    const r = await makeClient().get(URL1, { validate: (b) => (b as { v: number }).v === 2 })
    expect(r).toMatchObject({ body: { v: 2 }, fromCache: false })
  })
})

describe('clock and disk cache robustness', () => {
  it('treats a fetchedAt in the future as expired', async () => {
    const c = makeClient()
    await c.get(URL1)
    clock -= 3_600_000 // the system clock moved back: the entry is now dated in the future
    responder = () => jsonResponse({ v: 2 })
    const r = await c.get(URL1)
    expect(calls).toHaveLength(2)
    expect(r).toMatchObject({ body: { v: 2 }, fromCache: false, fetchedAt: clock })
    // the force floor does not freeze it either
    clock -= 3_600_000
    await c.get(URL1, { force: true })
    expect(calls).toHaveLength(3)
  })

  it('ignores a stored entry with a non-finite fetchedAt', async () => {
    store.entries.set(URL1, { url: URL1, etag: null, fetchedAt: 'yesterday' as unknown as number, body: { v: 0 } })
    const r = await makeClient().get(URL1)
    expect(r).toMatchObject({ body: { v: 1 }, fromCache: false })
  })

  it('consumes the body of non-OK responses', async () => {
    let cancelled = false
    responder = () => {
      const stream = new ReadableStream({
        cancel() {
          cancelled = true
        }
      })
      return new Response(stream, { status: 500 })
    }
    await expect(makeClient().get(URL1)).rejects.toThrow(/HTTP 500/)
    expect(cancelled).toBe(true)
  })

  it('tolerates fakes whose non-OK response has no body', async () => {
    const fake = (async () => ({ status: 500, ok: false, statusText: '', headers: new Headers() })) as unknown as typeof fetch
    const c = new NinjaClient({ store, userAgent: () => 'x', fetchImpl: fake, now: () => clock })
    await expect(c.get(URL1)).rejects.toThrow(/HTTP 500/)
  })
})

describe('limiter slot leaks', () => {
  it('keeps serving after requests that timed out or errored', async () => {
    let n = 0
    responder = (_c, signal) => {
      n++
      if (n <= 3)
        return new Promise((_res, reject) => {
          signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
        })
      if (n <= 5) throw new TypeError('fetch failed')
      return jsonResponse({ v: n })
    }
    const c = makeClient({ timeoutMs: 20 })
    const failing = [1, 2, 3, 4, 5].map((i) => c.get(`${URL1}&f=${i}`).then(() => 'ok', () => 'failed'))
    expect(await Promise.all(failing)).toEqual(['failed', 'failed', 'failed', 'failed', 'failed'])
    const later = await Promise.all([6, 7, 8, 9].map((i) => c.get(`${URL1}&g=${i}`)))
    expect(later).toHaveLength(4)
    expect(calls).toHaveLength(9)
  })
})

describe('force floor option', () => {
  it('uses the configured floor instead of 5 minutes, with no request and no write inside it', async () => {
    const floor = 15 * 60_000
    const c = makeClient({ forceFloorMs: floor })
    await c.get(URL1)
    expect(store.writes).toHaveLength(1)
    clock += FORCE_FLOOR_MS + 1 // past the default floor, inside the configured one
    const r = await c.get(URL1, { force: true })
    expect(r.fromCache).toBe(true)
    expect(calls).toHaveLength(1)
    expect(store.writes).toHaveLength(1)
    clock = 1_000_000_000 + floor + 1
    responder = () => new Response(null, { status: 304 })
    await c.get(URL1, { force: true })
    expect(calls).toHaveLength(2)
  })
})

describe('304 revalidation and the store', () => {
  it('calls touch() instead of rewriting the body when the store supports it', async () => {
    const touching = new TouchingMemoryStore()
    const c = makeClient({ store: touching })
    await c.get(URL1)
    expect(touching.writes).toHaveLength(1)
    clock += DEFAULT_TTL_MS + 1
    responder = () => new Response(null, { status: 304 })
    const r = await c.get(URL1)
    expect(r).toMatchObject({ body: { v: 1 }, fromCache: true, stale: false, fetchedAt: clock })
    expect(touching.writes).toHaveLength(1) // not written again
    expect(touching.touches).toEqual([URL1])
    expect(touching.touchEtags).toEqual(['"e1"']) // the etag that was revalidated
    expect(touching.entries.get(URL1)?.fetchedAt).toBe(clock)
    // and the touched timestamp is what a fresh client sees
    const fresh = await makeClient({ store: touching }).get(URL1)
    expect(fresh).toMatchObject({ fromCache: true, fetchedAt: clock })
    expect(calls).toHaveLength(2)
  })

  it('falls back to a full write when the store has no touch()', async () => {
    const c = makeClient()
    await c.get(URL1)
    clock += DEFAULT_TTL_MS + 1
    responder = () => new Response(null, { status: 304 })
    await c.get(URL1)
    expect(store.writes).toEqual([URL1, URL1])
  })

  it('survives a failing touch()', async () => {
    const touching = new TouchingMemoryStore()
    touching.touch = async () => {
      throw new Error('disk full')
    }
    const c = makeClient({ store: touching })
    await c.get(URL1)
    clock += DEFAULT_TTL_MS + 1
    responder = () => new Response(null, { status: 304 })
    await expect(c.get(URL1)).resolves.toMatchObject({ fromCache: true, stale: false })
    await expect(c.get(URL1)).resolves.toMatchObject({ fromCache: true }) // memory has the new timestamp
    expect(calls).toHaveLength(2)
  })
})

describe('memory layer cap', () => {
  const urlN = (n: number) => `${URL1}&n=${n}`

  it('evicts the least recently used entries and falls back to the store', async () => {
    const c = makeClient({ maxMemoryEntries: 2 })
    await c.get(urlN(1))
    await c.get(urlN(2))
    await c.get(urlN(1)) // 1 is now more recent than 2
    await c.get(urlN(3)) // evicts 2
    expect(calls).toHaveLength(3)
    // 2 left memory but the store still has it: no request
    const again = await c.get(urlN(2))
    expect(again).toMatchObject({ fromCache: true, stale: false })
    expect(calls).toHaveLength(3)
    // proof that it came from the store, not memory
    const reads: string[] = []
    const original = store.read.bind(store)
    store.read = async (u) => (reads.push(u), original(u))
    await c.get(urlN(1)) // was evicted by the read of 2 (cap 2: now holds 3 and 2)
    expect(reads).toContain(urlN(1))
    expect(calls).toHaveLength(3)
  })

  it('keeps serving a stale entry after eviction when the refresh fails', async () => {
    const c = makeClient({ maxMemoryEntries: 1 })
    await c.get(urlN(1))
    await c.get(urlN(2))
    clock += DEFAULT_TTL_MS + 1
    responder = () => new Response('', { status: 503 })
    const r = await c.get(urlN(1))
    expect(r).toMatchObject({ stale: true, body: { v: 1 } })
  })
})

describe('transform', () => {
  const isV = (b: unknown) => typeof b === 'object' && b !== null && 'v' in b
  const slim = (b: unknown) => ({ slim: (b as { v: number }).v })

  it('runs after validate on the raw body and before the entry reaches memory and the store', async () => {
    const seen: unknown[] = []
    responder = () => jsonResponse({ v: 1, big: 'x'.repeat(100) }, { etag: '"e1"' })
    const c = makeClient()
    const r = await c.get(URL1, {
      validate: (b) => (seen.push(['validate', b]), isV(b)),
      transform: (b) => (seen.push(['transform', b]), slim(b))
    })
    expect(r.body).toEqual({ slim: 1 })
    expect(seen.map((s) => (s as [string, unknown])[0])).toEqual(['validate', 'transform'])
    expect((seen[0] as [string, { big: string }])[1].big).toHaveLength(100) // validate saw the raw body
    expect(store.entries.get(URL1)?.body).toEqual({ slim: 1 }) // the store never saw the raw one
    // memory serves the transformed body without asking the store or transforming again
    let transforms = 0
    const again = await c.get(URL1, { transform: (b) => (transforms++, b) })
    expect(again.body).toEqual({ slim: 1 })
    expect(transforms).toBe(0)
  })

  it('does not transform or cache a body that fails validation', async () => {
    responder = () => jsonResponse({ nope: true })
    let transforms = 0
    await expect(makeClient().get(URL1, { validate: isV, transform: (b) => (transforms++, b) })).rejects.toThrow(
      /Unexpected response shape/
    )
    expect(transforms).toBe(0)
    expect(store.entries.size).toBe(0)
  })

  it('still revalidates a transformed entry with its etag (304 keeps the transformed body)', async () => {
    const touching = new TouchingMemoryStore()
    const c = makeClient({ store: touching })
    await c.get(URL1, { transform: slim })
    clock += DEFAULT_TTL_MS + 1
    responder = () => new Response(null, { status: 304 })
    const r = await c.get(URL1, { transform: slim })
    expect(calls[1].headers['If-None-Match']).toBe('"e1"')
    expect(r).toMatchObject({ body: { slim: 1 }, fromCache: true, stale: false, fetchedAt: clock })
    expect(touching.entries.get(URL1)?.body).toEqual({ slim: 1 })
    // a fresh client reads the transformed entry from the store
    const fresh = await makeClient({ store: touching }).get(URL1, { transform: slim })
    expect(fresh.body).toEqual({ slim: 1 })
    expect(calls).toHaveLength(2)
  })

  it('a transform that throws counts as a failed request and keeps the older entry', async () => {
    const c = makeClient()
    await c.get(URL1, { transform: slim })
    clock += DEFAULT_TTL_MS + 1
    responder = () => jsonResponse({ v: 2 })
    const r = await c.get(URL1, {
      transform: () => {
        throw new Error('cannot slim')
      }
    })
    expect(r).toMatchObject({ stale: true, body: { slim: 1 }, error: 'cannot slim' })
  })
})
