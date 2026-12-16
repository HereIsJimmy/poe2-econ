import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BUILTIN_ENVIRONMENTS } from '@shared/environments'
import { MAX_RESOLVE_BODY_BYTES } from '@shared/webApi'
import type { Environment, LeaguesResult, ResolvedEnvironment } from '@shared/types'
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
import { allExpeditionOverviews } from './helpers'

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
const validBody = (extra: Record<string, unknown> = {}) => ({ league: LEAGUE, environment: expedition, ...extra })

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
  it('makes exactly one proxy call and resolves the rows in the Worker', async () => {
    const res = await post(validBody())
    expect(res.status).toBe(200)
    expectJsonHeaders(res)
    const body = (await res.json()) as ResolvedEnvironment
    expect(body.envId).toBe('expedition')
    expect(body.league).toBe(LEAGUE)
    expect(body.rows.length).toBeGreaterThan(40)
    expect(body.rows.some((r) => r.name === 'Perfect Flux')).toBe(true)
    expect(body.errors).toEqual([])
    expect(body.fetchedAt).toBe(new Date(FETCHED_AT).toISOString())
    expect(proxy.getSources).toHaveBeenCalledTimes(1)
    expect(proxy.getLeagues).not.toHaveBeenCalled()
  })

  it('only sends kind/type pairs to the proxy: user matchers never reach the Durable Object', async () => {
    await post(validBody())
    expect(proxy.getSources).toHaveBeenCalledWith(
      LEAGUE,
      expedition.sources.map((s) => ({ kind: s.kind, type: s.type })),
      false
    )
    const sent = JSON.stringify(proxy.getSources.mock.calls[0])
    expect(sent).not.toMatch(/imageRegex|nameRegex|include|exclude|expedition"\)/)
  })

  it('applies the include/exclude matchers itself (regexes run in the Worker)', async () => {
    const environment = {
      id: 'only-flux',
      name: 'Only flux',
      sources: [{ kind: 'exchange', type: 'Expedition', include: { nameRegex: '^Perfect Flux$' } }]
    }
    const res = await post(validBody({ environment }))
    const body = (await res.json()) as ResolvedEnvironment
    expect(body.rows.map((r) => r.name)).toEqual(['Perfect Flux'])
    expect(JSON.stringify(proxy.getSources.mock.calls[0])).not.toContain('Perfect Flux')
  })

  it('passes force through only when it is exactly true', async () => {
    await post(validBody({ force: true }))
    expect(proxy.getSources.mock.lastCall![2]).toBe(true)
    await post(validBody({ force: false }))
    expect(proxy.getSources.mock.lastCall![2]).toBe(false)
    expect((await post(validBody({ force: 'yes' }))).status).toBe(400)
  })

  it('sends the validated (normalised) sources', async () => {
    const res = await post(
      validBody({ environment: { id: ' x ', name: ' X ', sources: [{ kind: 'exchange', type: 'Breach', junk: 1 }], extra: true } })
    )
    expect(res.status).toBe(200)
    expect(proxy.getSources).toHaveBeenCalledWith(LEAGUE, [{ kind: 'exchange', type: 'Breach' }], false)
    // the fake returned Expedition data: Breach has none, which shows up as a source error, not a crash
    expect(((await res.json()) as ResolvedEnvironment).errors[0].source).toBe('exchange:Breach')
  })

  it('maps an unknown league (decided by the proxy) to 400', async () => {
    proxy.getSources.mockResolvedValue({ unknownLeague: true })
    const res = await post(validBody({ league: 'Totally Made Up' }))
    expect(res.status).toBe(400)
    expect(((await res.json()) as { error: string }).error).toMatch(/Unknown league/)
    expect((await post(validBody({ league: '' }))).status).toBe(400)
    expect((await post(validBody({ league: 5 }))).status).toBe(400)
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

  it('rejects bodies over 32 KB with 413, with or without a declared length', async () => {
    const big = JSON.stringify(validBody({ pad: 'x'.repeat(MAX_RESOLVE_BODY_BYTES) }))
    const streamed = await post(big)
    expect(streamed.status).toBe(413)
    expectJsonHeaders(streamed)
    const declared = await post(big, { 'content-length': String(big.length) })
    expect(declared.status).toBe(413)
    const lying = await post('{}', { 'content-length': String(MAX_RESOLVE_BODY_BYTES + 1) })
    expect(lying.status).toBe(413)
    expect(proxy.getSources).not.toHaveBeenCalled()
  })

  it('accepts a body just under the limit', async () => {
    const pad = 'x'.repeat(MAX_RESOLVE_BODY_BYTES - JSON.stringify(validBody({ pad: '' })).length - 10)
    expect((await post(validBody({ pad }))).status).toBe(200)
  })

  it('rejects an invalid environment with the validation messages', async () => {
    const bad = { id: 'bad', name: 'Bad', sources: [{ kind: 'exchange', type: 'Nope' }] }
    const res = await post(validBody({ environment: bad }))
    expect(res.status).toBe(400)
    const body = (await res.json()) as { error: string; messages: string[] }
    expect(body.error).toBe('Invalid environment')
    expect(body.messages[0]).toMatch(/not a known exchange category/)
    for (const environment of [null, 'x', [], {}, { id: 'a', name: 'b', sources: [] }]) {
      expect((await post(validBody({ environment }))).status).toBe(400)
    }
    expect(proxy.getSources).not.toHaveBeenCalled()
  })

  it('caps the number of sources at 25', async () => {
    const source = { kind: 'exchange', type: 'Breach' }
    const ok: Environment = { id: 'a', name: 'A', sources: Array.from({ length: 25 }, () => source) } as Environment
    expect((await post(validBody({ environment: ok }))).status).toBe(200)
    const tooMany = { ...ok, sources: Array.from({ length: 26 }, () => source) }
    const res = await post(validBody({ environment: tooMany }))
    expect(res.status).toBe(400)
    expect(((await res.json()) as { messages: string[] }).messages[0]).toMatch(/at most 25 sources/)
  })

  it('rejects risky regexes before anything is compiled or run', async () => {
    const withRegex = (nameRegex: string, key = 'nameRegex') => ({
      id: 'r',
      name: 'R',
      sources: [{ kind: 'exchange', type: 'Breach', include: { [key]: nameRegex } }]
    })
    expect((await post(validBody({ environment: withRegex('breach|ritual') }))).status).toBe(200)
    for (const bad of ['(a+)+$', '(.*)*', '(\\w|\\w)+!', '.*.*.*.*.*.*.*.*!', 'a'.repeat(201)]) {
      const res = await post(validBody({ environment: withRegex(bad, 'imageRegex') }))
      expect(res.status, bad).toBe(400)
    }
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
