import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FORCE_FLOOR_MS, NinjaClient, DEFAULT_TTL_MS, LEAGUES_TTL_MS, MAX_BACKOFF_MS } from '../src/main/ninja/client'
import { userAgentFor } from '../src/main/userAgent'

const URL1 = 'https://poe.ninja/poe2/api/economy/exchange/current/overview?league=Test&type=Currency'
const LEAGUES = 'https://poe.ninja/poe2/api/economy/leagues'

type Call = { url: string; headers: Record<string, string> }

function jsonResponse(body: unknown, init: { status?: number; etag?: string } = {}): Response {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: init.etag ? { etag: init.etag } : {}
  })
}

let dir: string
let clock: number
let calls: Call[]
let responder: (call: Call, signal?: AbortSignal | null) => Promise<Response> | Response

const fakeFetch = (async (input: unknown, init?: RequestInit) => {
  const call: Call = { url: String(input), headers: { ...((init?.headers as Record<string, string>) ?? {}) } }
  calls.push(call)
  return responder(call, init?.signal)
}) as unknown as typeof fetch

function makeClient(extra: { userAgent?: () => string; timeoutMs?: number; failureBackoffMs?: number } = {}) {
  return new NinjaClient({
    cacheDir: dir,
    userAgent: extra.userAgent ?? (() => 'test-agent'),
    fetchImpl: fakeFetch,
    now: () => clock,
    timeoutMs: extra.timeoutMs,
    failureBackoffMs: extra.failureBackoffMs ?? 60_000
  })
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'poe2econ-test-'))
  clock = 1_000_000_000
  calls = []
  responder = () => jsonResponse({ v: 1 }, { etag: '"e1"' })
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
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

  it('persists to <cacheDir>/<sha1(url)>.json and reads it back in a new client', async () => {
    await makeClient().get(URL1)
    const file = `${createHash('sha1').update(URL1).digest('hex')}.json`
    expect(await readdir(dir)).toContain(file)
    const stored = JSON.parse(await readFile(join(dir, file), 'utf8'))
    expect(stored).toEqual({ url: URL1, etag: '"e1"', fetchedAt: clock, body: { v: 1 } })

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
    expect(await readdir(dir)).toEqual([])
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

  it('ignores an invalid cached body from disk', async () => {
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

  it('ignores a disk entry with a non-finite fetchedAt', async () => {
    const file = join(dir, `${createHash('sha1').update(URL1).digest('hex')}.json`)
    await writeFile(file, JSON.stringify({ url: URL1, etag: null, fetchedAt: 'yesterday', body: { v: 0 } }))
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
    const c = new NinjaClient({ cacheDir: dir, userAgent: () => 'x', fetchImpl: fake, now: () => clock })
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
