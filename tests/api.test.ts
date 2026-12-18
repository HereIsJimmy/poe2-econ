import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BUILTIN_ENVIRONMENTS, BUILTIN_ITEM_TYPES, expandItemTypes } from '@shared/environments'
import { MAX_RESOLVE_BODY_BYTES } from '@shared/webApi'
import { MAX_SOURCES_PER_CALL } from '../src/worker/proxyCore'
import type { LeaguesResult, ResolvedEnvironment } from '@shared/types'
import {
  createApiContext,
  handleApi,
  LEAGUES_CACHE_MS,
  LEAGUES_LIMIT_PER_MIN,
  RESOLVE_LIMIT_PER_MIN,
  type ApiContext,
  type ProxyLike
} from '../src/worker/api'
import type { SourcesData } from '../src/shared/resolveService'
import { allExpeditionOverviews, exchangeFixture } from './helpers'

const ORIGIN = 'https://app.test'
const expedition = BUILTIN_ENVIRONMENTS[0]
const LEAGUE = 'Conquerors of Wraeclast'

const leagues: LeaguesResult = {
  leagues: [
    { id: LEAGUE, name: LEAGUE },
    { id: 'Standard', name: 'Standard' }
  ],
  fetchedAt: '2026-12-16T10:00:00.000Z',
  stale: false
}
const FETCHED_AT = Date.parse('2026-12-16T10:00:00.000Z')
const expeditionData: SourcesData = Object.fromEntries(
  Object.entries(allExpeditionOverviews()).map(([key, body]) => [key, { body, fetchedAt: FETCHED_AT }])
)

let proxy: { getLeagues: ReturnType<typeof vi.fn>; getSources: ReturnType<typeof vi.fn> }
let clock: number
let ctx: ApiContext
beforeEach(() => {
  clock = 1_000_000_000
  ctx = createApiContext(() => clock)
  proxy = {
    getLeagues: vi.fn(async () => leagues),
    getSources: vi.fn(async () => ({ sources: expeditionData }))
  }
})

const call = (req: Request) => handleApi(req, proxy as unknown as ProxyLike, ctx)
const get = (path: string, headers: Record<string, string> = {}) => call(new Request(`${ORIGIN}${path}`, { headers }))
const post = (body: unknown, headers: Record<string, string> = {}, path = '/api/resolve') =>
  call(
    new Request(`${ORIGIN}${path}`, {
      method: 'POST',
      headers,
      body: typeof body === 'string' ? body : JSON.stringify(body)
    })
  )
const validBody = (extra: Record<string, unknown> = {}) => ({ league: LEAGUE, envId: 'expedition', ...extra })

function expectJsonHeaders(res: Response): void {
  expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8')
  expect(res.headers.get('cache-control')).toBe('no-store')
}

describe('handleApi routing', () => {
  it('GET /api/leagues returns the proxy result', async () => {
    const res = await get('/api/leagues')
    expect(res.status).toBe(200)
    expectJsonHeaders(res)
    expect(await res.json()).toEqual(leagues)
  })

  it('answers unknown /api paths with a JSON 404', async () => {
    for (const path of ['/api', '/api/', '/api/nope', '/api/leagues/', '/api/resolve/x']) {
      const res = await get(path)
      expect(res.status, path).toBe(404)
      expectJsonHeaders(res)
      expect(await res.json()).toEqual({ error: 'Not found' })
    }
  })

  it('answers the wrong method with 405 and an Allow header', async () => {
    const a = await call(new Request(`${ORIGIN}/api/leagues`, { method: 'POST', body: '{}' }))
    expect(a.status).toBe(405)
    expect(a.headers.get('allow')).toBe('GET')
    expectJsonHeaders(a)
    const b = await get('/api/resolve')
    expect(b.status).toBe(405)
    expect(b.headers.get('allow')).toBe('POST')
    const c = await call(new Request(`${ORIGIN}/api/resolve`, { method: 'DELETE' }))
    expect(c.status).toBe(405)
    expect(proxy.getLeagues).not.toHaveBeenCalled()
  })
})

describe('handleApi origin check', () => {
  it('rejects a present Origin that differs from the request origin', async () => {
    for (const origin of ['https://evil.test', 'http://app.test', 'https://app.test:8443', 'null']) {
      const res = await post(validBody(), { origin })
      expect(res.status, origin).toBe(403)
      expectJsonHeaders(res)
    }
    expect((await get('/api/leagues', { origin: 'https://evil.test' })).status).toBe(403)
    expect(proxy.getLeagues).not.toHaveBeenCalled()
    expect(proxy.getSources).not.toHaveBeenCalled()
  })

  it('accepts the same origin and requests without an Origin header', async () => {
    expect((await post(validBody(), { origin: ORIGIN })).status).toBe(200)
    expect((await post(validBody())).status).toBe(200)
    expect((await get('/api/leagues', { origin: ORIGIN })).status).toBe(200)
  })
})

describe('POST /api/resolve', () => {
  it('makes one data call (getSources) and resolves the rows in the Worker', async () => {
    const res = await post(validBody())
    expect(res.status).toBe(200)
    expectJsonHeaders(res)
    const body = (await res.json()) as ResolvedEnvironment
    expect(body.envId).toBe('expedition')
    expect(body.league).toBe(LEAGUE)
    // 13 Expedition + 24 Verisium + 8 Runes (fixture minus Perfect Adept Rune and Greater Rune of Tithing) + 4 Ritual + 1 Fragments
    expect(body.rows).toHaveLength(50)
    expect(body.rows.some((r) => r.name === 'Perfect Flux')).toBe(true)
    expect(body.errors).toEqual([])
    expect(body.fetchedAt).toBe(new Date(FETCHED_AT).toISOString())
    expect(proxy.getSources).toHaveBeenCalledTimes(1)
    // the league was checked against the Worker's cached list: one getLeagues while it was cold, none afterwards
    expect(proxy.getLeagues).toHaveBeenCalledTimes(1)
    await post(validBody())
    await post(validBody({ force: true }))
    expect(proxy.getSources).toHaveBeenCalledTimes(3)
    expect(proxy.getLeagues).toHaveBeenCalledTimes(1)
  })

  it('resolves another built-in environment by id with one proxy call carrying its kind/type pairs', async () => {
    proxy.getSources.mockImplementation(async () => ({
      sources: {
        ...expeditionData,
        'exchange:Abyss': { body: exchangeFixture('Abyss'), fetchedAt: FETCHED_AT }
      }
    }))
    const res = await post(validBody({ envId: 'abyssal' }))
    expect(res.status).toBe(200)
    const body = (await res.json()) as ResolvedEnvironment
    expect(body.envId).toBe('abyssal')
    expect(body.errors).toEqual([])
    // 5 Abyss items + the 2 Abyss omens of the Ritual fixture
    expect(body.rows).toHaveLength(7)
    expect(proxy.getSources).toHaveBeenCalledTimes(1)
    expect(proxy.getSources).toHaveBeenCalledWith(
      LEAGUE,
      [
        { kind: 'exchange', type: 'Abyss' },
        { kind: 'exchange', type: 'Ritual' }
      ],
      false
    )
  })

  it('only sends kind/type pairs to the proxy: matchers never reach the Durable Object', async () => {
    await post(validBody())
    expect(proxy.getSources).toHaveBeenCalledTimes(1)
    expect(proxy.getSources).toHaveBeenCalledWith(
      LEAGUE,
      expedition.sources.map((s) => ({ kind: s.kind, type: s.type })),
      false
    )
    expect(JSON.stringify(proxy.getSources.mock.calls[0])).not.toMatch(/imageRegex|nameRegex|include|exclude/)
  })

  it("applies the built-in environment's matchers in the Worker", async () => {
    const body = (await (await post(validBody())).json()) as ResolvedEnvironment
    // Ritual/Fragments are narrowed by imageRegex matchers; Runes drops the runes sourced elsewhere than Expedition / the core drop pool
    const count = (type: string) => body.rows.filter((r) => r.sourceType === type).length
    expect(count('Runes')).toBe(allExpeditionOverviews()['exchange:Runes'].lines.length - 2)
    expect(body.rows.some((r) => r.name === 'Perfect Adept Rune')).toBe(false)
    expect(body.rows.some((r) => r.name === 'Greater Rune of Tithing')).toBe(false)
    expect(count('Ritual')).toBe(4)
    expect(count('Fragments')).toBe(1)
  })

  it('passes force through only when it is exactly true', async () => {
    await post(validBody({ force: true }))
    expect(proxy.getSources.mock.lastCall![2]).toBe(true)
    await post(validBody({ force: false }))
    expect(proxy.getSources.mock.lastCall![2]).toBe(false)
    expect((await post(validBody({ force: 'yes' }))).status).toBe(400)
  })

  it('answers an unknown environment id with 404 and no proxy call at all', async () => {
    for (const envId of ['nope', 'Expedition', 'expedition ', '__proto__', 'constructor']) {
      const res = await post(validBody({ envId }))
      expect(res.status, envId).toBe(404)
      expectJsonHeaders(res)
      expect(((await res.json()) as { error: string }).error).toMatch(/Unknown category/)
    }
    expect(proxy.getSources).not.toHaveBeenCalled()
    expect(proxy.getLeagues).not.toHaveBeenCalled()
  })

  it('rejects a body that carries an environment definition instead of an id', async () => {
    const withEnvironment = await post({ league: LEAGUE, environment: expedition })
    expect(withEnvironment.status).toBe(400)
    expect(((await withEnvironment.json()) as { error: string }).error).toMatch(/Unexpected properties: environment/)
    // even next to a valid id: the definition is never used
    const both = await post({ league: LEAGUE, envId: 'expedition', environment: { id: 'x', name: 'X', sources: [] } })
    expect(both.status).toBe(400)
    expect((await post({ league: LEAGUE, envId: 5 })).status).toBe(400)
    expect((await post({ league: LEAGUE, envId: '' })).status).toBe(400)
    expect((await post({ league: LEAGUE })).status).toBe(400)
    expect(proxy.getSources).not.toHaveBeenCalled()
    expect(proxy.getLeagues).not.toHaveBeenCalled()
  })

  it('rejects a league poe.ninja does not list before any Durable Object data call', async () => {
    await get('/api/leagues') // warms the leagues cache
    expect(proxy.getLeagues).toHaveBeenCalledTimes(1)
    for (const league of ['Totally Made Up', 'conquerors of wraeclast', ' Standard']) {
      const res = await post(validBody({ league }))
      expect(res.status, league).toBe(400)
      expect(((await res.json()) as { error: string }).error).toMatch(/Unknown league/)
    }
    expect((await post(validBody({ league: '' }))).status).toBe(400)
    expect((await post(validBody({ league: 5 }))).status).toBe(400)
    expect(proxy.getSources).not.toHaveBeenCalled()
    expect(proxy.getLeagues).toHaveBeenCalledTimes(1) // zero extra Durable Object requests for garbage leagues
  })

  it('a league missing from the proxy is still refused (defense in depth)', async () => {
    proxy.getSources.mockResolvedValue({ unknownLeague: true })
    const res = await post(validBody())
    expect(res.status).toBe(400)
    expect(proxy.getSources).toHaveBeenCalledTimes(1)
  })

  it('reports per-source failures and stale data in the result', async () => {
    proxy.getSources.mockResolvedValue({
      sources: {
        ...expeditionData,
        'exchange:Verisium': { error: 'HTTP 503 (https://poe.ninja/x)' },
        'exchange:Ritual': { ...expeditionData['exchange:Ritual'], stale: true, error: 'HTTP 429' }
      }
    })
    const body = (await (await post(validBody())).json()) as ResolvedEnvironment
    expect(body.stale).toBe(true)
    expect(body.errors.map((e) => e.source).sort()).toEqual(['exchange:Ritual', 'exchange:Verisium'])
    expect(body.rows.some((r) => r.sourceType === 'Verisium')).toBe(false)
  })

  it('rejects non-JSON and non-object bodies with 400', async () => {
    for (const body of ['not json', '', '[1,2]', 'null', '"str"']) {
      const res = await post(body)
      expect(res.status, body).toBe(400)
      expectJsonHeaders(res)
    }
    expect(proxy.getSources).not.toHaveBeenCalled()
  })

  it('rejects bodies over the 2 KB cap with 413, with or without a declared length', async () => {
    expect(MAX_RESOLVE_BODY_BYTES).toBe(2048)
    const big = JSON.stringify(validBody({ pad: 'x'.repeat(MAX_RESOLVE_BODY_BYTES) }))
    const streamed = await post(big)
    expect(streamed.status).toBe(413)
    expectJsonHeaders(streamed)
    expect((await post(big, { 'content-length': String(big.length) })).status).toBe(413)
    expect((await post('{}', { 'content-length': String(MAX_RESOLVE_BODY_BYTES + 1) })).status).toBe(413)
    expect(proxy.getSources).not.toHaveBeenCalled()
  })

  it('accepts a normal body, which is far below the cap', async () => {
    expect(JSON.stringify(validBody({ force: true })).length).toBeLessThan(MAX_RESOLVE_BODY_BYTES / 10)
    expect((await post(validBody({ force: true }))).status).toBe(200)
  })
})

describe('POST /api/resolve with items (user-made environments)', () => {
  const CUSTOM = 'env-mine-ab12'
  const withAbyss = {
    ...expeditionData,
    'exchange:Abyss': { body: exchangeFixture('Abyss'), fetchedAt: FETCHED_AT }
  }
  const itemsBody = (items: unknown, extra: Record<string, unknown> = {}) => ({
    league: LEAGUE,
    envId: CUSTOM,
    items,
    ...extra
  })
  const expectRejected = async (body: unknown, status = 400) => {
    const res = await post(body)
    expect(res.status, JSON.stringify(body).slice(0, 80)).toBe(status)
    expectJsonHeaders(res)
    expect(proxy.getSources).not.toHaveBeenCalled()
    return (await res.json()) as { error: string }
  }

  it('resolves exactly the named built-in item types, labelled with the custom id', async () => {
    proxy.getSources.mockResolvedValue({ sources: withAbyss })
    const res = await post(itemsBody(['abyssal:Abyss', 'abyssal:Ritual']))
    expect(res.status).toBe(200)
    expectJsonHeaders(res)
    const body = (await res.json()) as ResolvedEnvironment
    expect(body.envId).toBe(CUSTOM)
    expect(body.errors).toEqual([])
    // 5 Abyss items + the 2 Abyss omens: the category's own matcher travels with its key
    expect(body.rows).toHaveLength(7)
    expect(proxy.getSources).toHaveBeenCalledTimes(1)
    expect(proxy.getSources).toHaveBeenCalledWith(
      LEAGUE,
      [
        { kind: 'exchange', type: 'Abyss' },
        { kind: 'exchange', type: 'Ritual' }
      ],
      false
    )
  })

  it('never needs a matcher from the client: only kind/type pairs reach the Durable Object', async () => {
    await post(itemsBody(['expedition:Runes', 'expedition:Ritual'], { force: true }))
    expect(proxy.getSources).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(proxy.getSources.mock.calls[0])).not.toMatch(/imageRegex|nameRegex|include|exclude|names/)
    expect(proxy.getSources.mock.lastCall![2]).toBe(true)
  })

  it('sends each distinct type once when two item types read the same poe.ninja type, and does not repeat rows', async () => {
    const res = await post(itemsBody(['fragments:Fragments', 'expedition:Fragments', 'abyssal:Ritual', 'expedition:Ritual']))
    expect(res.status).toBe(200)
    expect(proxy.getSources.mock.lastCall![1]).toEqual([
      { kind: 'exchange', type: 'Fragments' },
      { kind: 'exchange', type: 'Ritual' }
    ])
    const body = (await res.json()) as ResolvedEnvironment
    const keys = body.rows.map((r) => r.key)
    expect(new Set(keys).size).toBe(keys.length)
    expect(body.rows.filter((r) => r.sourceType === 'Fragments')).toHaveLength(exchangeFixture('Fragments').lines.length)
  })

  it('resolves a single known key', async () => {
    expect((await post(itemsBody(['currency:Currency']))).status).toBe(200)
  })

  it('accepts the largest valid body (every key, the longest id and league, force) below the size cap', async () => {
    const all = BUILTIN_ITEM_TYPES.map((t) => t.key)
    expect(all.length).toBeLessThanOrEqual(40)
    const league = 'L'.repeat(200)
    proxy.getLeagues.mockResolvedValue({ ...leagues, leagues: [...leagues.leagues, { id: league, name: league }] })
    const body = { league, envId: `env-${'a'.repeat(60)}`, force: true, items: all }
    expect(JSON.stringify(body).length).toBeLessThan(MAX_RESOLVE_BODY_BYTES)
    const res = await post(body)
    expect(res.status).toBe(200)
    expect(((await res.json()) as ResolvedEnvironment).envId).toBe(`env-${'a'.repeat(60)}`)
    // however many keys there are, the Durable Object gets at most MAX_SOURCES_PER_CALL distinct { kind, type } pairs
    expect(proxy.getSources.mock.lastCall![1].length).toBeLessThanOrEqual(MAX_SOURCES_PER_CALL)
  })

  it('the built-in item types name no more distinct sources than one Durable Object call accepts', () => {
    // a custom environment with every item type sends each distinct { kind, type } once, and the proxy caps the list
    const sources = expandItemTypes(BUILTIN_ITEM_TYPES.map((t) => t.key))!
    const distinct = new Set(sources.map((s) => `${s.kind}:${s.type}`))
    expect(sources.length).toBe(BUILTIN_ITEM_TYPES.length)
    expect(distinct.size).toBeLessThanOrEqual(MAX_SOURCES_PER_CALL)
  })

  it('rejects an unknown item type key', async () => {
    expect((await expectRejected(itemsBody(['currency:Currency', 'nope:Nope']))).error).toMatch(/unknown item type/)
    await expectRejected(itemsBody(['Currency']))
    await expectRejected(itemsBody(['__proto__']))
    await expectRejected(itemsBody([5]))
    await expectRejected(itemsBody([null]))
  })

  it('answers 400, not 500, for items that are not strings (an object with a broken toString)', async () => {
    for (const bad of [{ toString: 1 }, { toString: null }, {}, [], [[]], { a: { toString: 1 } }]) {
      const body = JSON.stringify({ league: LEAGUE, envId: CUSTOM, items: [bad] })
      const res = await post(body)
      expect(res.status, body).toBe(400)
      expect(((await res.json()) as { error: string }).error).toMatch(/unknown item type "object"/)
    }
    expect(proxy.getSources).not.toHaveBeenCalled()
  })

  it('names a long unknown key only by its first 80 characters', async () => {
    const res = await post(itemsBody(['x'.repeat(5000)]))
    expect(res.status).toBe(413) // over the body cap before it is even parsed
    const long = await expectRejected(itemsBody(['x'.repeat(1000)]))
    expect(long.error.length).toBeLessThan(200)
  })

  it('rejects more than 40 keys with the limit error (not the unknown-key one), none, duplicates and a non-array', async () => {
    expect((await expectRejected(itemsBody(Array.from({ length: 41 }, (_, i) => `currency:Currency${i}`)))).error).toMatch(/1 to 40 entries/)
    expect((await expectRejected(itemsBody(Array(41).fill('currency:Currency')))).error).toMatch(/1 to 40 entries/)
    expect((await expectRejected(itemsBody([]))).error).toMatch(/1 to 40 entries/)
    expect((await expectRejected(itemsBody(['currency:Currency', 'currency:Currency']))).error).toMatch(/duplicate/)
    for (const items of ['currency:Currency', { 0: 'currency:Currency' }, 5, null, true]) await expectRejected(itemsBody(items))
  })

  it('rejects an envId that is not a custom id when items are given', async () => {
    for (const envId of ['expedition', 'env-', 'ENV-x', 'env-A', 'env-a b', `env-${'a'.repeat(61)}`, '']) {
      expect((await expectRejected(itemsBody(['currency:Currency'], { envId }))).error, envId).toMatch(/envId/)
    }
    await expectRejected(itemsBody(['currency:Currency'], { envId: 5 }))
    await expectRejected({ league: LEAGUE, items: ['currency:Currency'] })
  })

  it('still rejects any other property, with or without items', async () => {
    const withSources = await expectRejected(
      itemsBody(['currency:Currency'], { sources: [{ kind: 'exchange', type: 'Currency', include: { nameRegex: '.' } }] })
    )
    expect(withSources.error).toMatch(/Unexpected properties: sources/)
    expect((await expectRejected(itemsBody(['currency:Currency'], { environment: expedition }))).error).toMatch(/Unexpected properties/)
    expect((await expectRejected(itemsBody(['currency:Currency'], { matchers: {} }))).error).toMatch(/matchers/)
  })

  it('checks the league before any data call, like a built-in', async () => {
    const res = await post(itemsBody(['currency:Currency'], { league: 'Made Up' }))
    expect(res.status).toBe(400)
    expect(proxy.getSources).not.toHaveBeenCalled()
  })

  it('without items an unknown id is still a 404 and a custom id is not a built-in', async () => {
    expect((await post(validBody({ envId: CUSTOM }))).status).toBe(404)
  })
})

describe('GET /api/leagues caching', () => {
  it('hits the proxy only once within 5 minutes', async () => {
    for (let i = 0; i < 5; i++) expect(await (await get('/api/leagues')).json()).toEqual(leagues)
    expect(proxy.getLeagues).toHaveBeenCalledTimes(1)
    clock += LEAGUES_CACHE_MS - 1
    await get('/api/leagues')
    expect(proxy.getLeagues).toHaveBeenCalledTimes(1)
    clock += 2
    await get('/api/leagues')
    expect(proxy.getLeagues).toHaveBeenCalledTimes(2)
  })

  it('shares one in-flight call and does not cache a failure', async () => {
    let fail = true
    proxy.getLeagues.mockImplementation(async () => {
      if (fail) throw new Error('boom')
      return leagues
    })
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect((await get('/api/leagues')).status).toBe(500)
      fail = false
      expect((await get('/api/leagues')).status).toBe(200)
      expect((await get('/api/leagues')).status).toBe(200)
      expect(proxy.getLeagues).toHaveBeenCalledTimes(2)
    } finally {
      spy.mockRestore()
    }
  })
})

describe('rate limiting', () => {
  it('answers 429 with Retry-After once a client exceeds the resolve limit', async () => {
    const ip = { 'cf-connecting-ip': '203.0.113.7' }
    for (let i = 0; i < RESOLVE_LIMIT_PER_MIN; i++) expect((await post(validBody(), ip)).status).toBe(200)
    const res = await post(validBody(), ip)
    expect(res.status).toBe(429)
    expectJsonHeaders(res)
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0)
    expect(Number(res.headers.get('retry-after'))).toBeLessThanOrEqual(60)
    expect(await res.json()).toMatchObject({ error: expect.stringMatching(/Too many requests/) })
    expect(proxy.getSources).toHaveBeenCalledTimes(RESOLVE_LIMIT_PER_MIN)
    // another client is unaffected, and the window resets
    expect((await post(validBody(), { 'cf-connecting-ip': '203.0.113.8' })).status).toBe(200)
    clock += 60_000
    expect((await post(validBody(), ip)).status).toBe(200)
  })

  it('limits leagues separately and counts cache hits too', async () => {
    const ip = { 'cf-connecting-ip': '203.0.113.9' }
    for (let i = 0; i < LEAGUES_LIMIT_PER_MIN; i++) expect((await get('/api/leagues', ip)).status).toBe(200)
    expect((await get('/api/leagues', ip)).status).toBe(429)
    expect(proxy.getLeagues).toHaveBeenCalledTimes(1)
    expect((await post(validBody(), ip)).status).toBe(200) // resolve has its own bucket
  })

  it('limits an IPv6 client by its /64: other addresses of the same prefix share the bucket', async () => {
    const at = (suffix: string) => ({ 'cf-connecting-ip': `2001:db8:abcd:12:${suffix}` })
    for (let i = 0; i < RESOLVE_LIMIT_PER_MIN; i++)
      expect((await post(validBody(), at(`${i}:aaaa:bbbb:cccc`))).status).toBe(200)
    expect((await post(validBody(), at('ffff:1:2:3'))).status).toBe(429)
    // a different /64 is a different client
    expect((await post(validBody(), { 'cf-connecting-ip': '2001:db8:abcd:13::1' })).status).toBe(200)
  })

  it('limits IPv4 clients by their full address', async () => {
    for (let i = 0; i < RESOLVE_LIMIT_PER_MIN; i++) await post(validBody(), { 'cf-connecting-ip': '198.51.100.1' })
    expect((await post(validBody(), { 'cf-connecting-ip': '198.51.100.1' })).status).toBe(429)
    expect((await post(validBody(), { 'cf-connecting-ip': '198.51.100.2' })).status).toBe(200)
  })

  it('does not count 404s, 405s or cross-origin requests', async () => {
    const ip = { 'cf-connecting-ip': '203.0.113.10' }
    for (let i = 0; i < 100; i++) {
      await get('/api/nope', ip)
      await get('/api/resolve', ip)
      await post(validBody(), { ...ip, origin: 'https://evil.test' })
    }
    expect((await post(validBody(), ip)).status).toBe(200)
  })
})

describe('handleApi errors', () => {
  it('maps exceptions to a JSON 500 without a stack trace', async () => {
    const err = new Error('HTTP 503 Service Unavailable (https://poe.ninja/x)')
    err.stack = 'Error: secret\n    at internalFunction (/srv/worker/index.js:10:5)'
    proxy.getLeagues.mockRejectedValue(err)
    proxy.getSources.mockRejectedValue(err)
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      for (const res of [await get('/api/leagues'), await post(validBody())]) {
        expect(res.status).toBe(500)
        expectJsonHeaders(res)
        const text = await res.text()
        expect(text).toContain('HTTP 503')
        expect(text).not.toContain('internalFunction')
        expect(text).not.toContain('/srv/worker')
        expect(text).not.toMatch(/\bat\s/)
      }
    } finally {
      spy.mockRestore()
    }
  })

  it('also maps a non-Error rejection to 500', async () => {
    proxy.getSources.mockRejectedValue('weird non-error')
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const res = await post(validBody())
      expect(res.status).toBe(500)
      expect(((await res.json()) as { error: string }).error).toMatch(/Internal error/)
    } finally {
      spy.mockRestore()
    }
  })
})
