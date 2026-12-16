import { describe, expect, it, vi } from 'vitest'
import { BUILTIN_ENVIRONMENTS } from '@shared/environments'
import { resolveEnvironment, sourceKey } from '@shared/resolve'
import { buildResolved } from '@shared/resolveService'
import type { Overview } from '@shared/types'
import { DoCacheStore, type KeyValueStorage } from '../src/worker/doCacheStore'
import {
  isPlaceholderContact,
  MAX_MEMORY_ENTRIES,
  MAX_SOURCES_PER_CALL,
  ProxyCore,
  WEB_FORCE_FLOOR_MS,
  type ProxyConfig
} from '../src/worker/proxyCore'
import { overviewUrl } from '@shared/urls'
import { allExpeditionOverviews, exchangeFixture, fixture, stashFixture } from './helpers'

const LEAGUE = 'Conquerors of Wraeclast'
const expedition = BUILTIN_ENVIRONMENTS[0]
const expeditionSources = expedition.sources.map((s) => ({ kind: s.kind, type: s.type }))

class FakeStorage implements KeyValueStorage {
  readonly map = new Map<string, unknown>()
  readonly puts: string[] = []
  async get<T>(key: string): Promise<T | undefined> {
    return this.map.get(key) as T | undefined
  }
  async put<T>(key: string, value: T): Promise<void> {
    this.puts.push(key)
    this.map.set(key, structuredClone(value))
  }
}

interface Upstream {
  url: string
  userAgent: string
  ifNoneMatch: string | null
}

function setup(config: Partial<ProxyConfig> = {}, storage = new FakeStorage()) {
  let clock = 1_000_000_000
  const upstream: Upstream[] = []
  let status = 200
  const log = { warn: vi.fn(), error: vi.fn() }
  const fetchImpl = (async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input))
    const headers = (init?.headers ?? {}) as Record<string, string>
    upstream.push({ url: url.href, userAgent: headers['User-Agent'], ifNoneMatch: headers['If-None-Match'] ?? null })
    if (status === 304) return new Response(null, { status: 304 })
    if (status !== 200) return new Response('', { status })
    if (url.pathname.endsWith('/leagues')) return new Response(JSON.stringify(fixture('leagues')), { status: 200 })
    const type = url.searchParams.get('type')!
    const body = url.pathname.includes('/stash/') ? stashFixture(type) : exchangeFixture(type)
    return new Response(JSON.stringify(body), { status: 200, headers: { etag: `"${type}"` } })
  }) as unknown as typeof fetch
  const core = new ProxyCore(storage, { version: '9.9.9', contact: 'ops@ops-team.dev', ...config }, {
    fetchImpl,
    now: () => clock,
    log
  })
  return {
    core,
    storage,
    upstream,
    log,
    advance: (ms: number) => (clock += ms),
    answer: (s: number) => (status = s),
    overviewCalls: () => upstream.filter((u) => !u.url.endsWith('/leagues'))
  }
}

describe('ProxyCore.getSources', () => {
  it('returns slim overviews per source key that resolve exactly like the raw ones', async () => {
    const { core } = setup()
    const res = await core.getSources(LEAGUE, expeditionSources, false)
    if (res.unknownLeague) throw new Error('league should be known')
    expect(Object.keys(res.sources).sort()).toEqual(expeditionSources.map(sourceKey).sort())
    for (const d of Object.values(res.sources)) {
      expect(d.error).toBeUndefined()
      expect(d.stale).toBeUndefined()
      expect(d.fetchedAt).toBe(1_000_000_000)
    }
    const raw = allExpeditionOverviews()
    const slimBytes = JSON.stringify(res.sources).length
    expect(slimBytes).toBeLessThan(JSON.stringify(raw).length)

    const fromSlim = buildResolved(expedition, LEAGUE, res.sources)
    const fromRaw = resolveEnvironment(expedition, raw)
    expect(fromSlim.rows).toEqual(fromRaw.rows)
    expect(fromSlim.core).toEqual(fromRaw.core)
    expect(fromSlim.errors).toEqual([])
  })

  it('slims stash overviews down to the fields resolve reads', async () => {
    const { core } = setup()
    const res = await core.getSources(LEAGUE, [{ kind: 'stash', type: 'UniqueWeapons' }], false)
    if (res.unknownLeague) throw new Error('league should be known')
    const body = res.sources['stash:UniqueWeapons'].body as Overview & { lines: Array<Record<string, unknown>> }
    const allowed = new Set(['id', 'detailsId', 'name', 'baseType', 'variant', 'corrupted', 'icon', 'primaryValue', 'listingCount', 'sparkLine', 'category'])
    expect(body.lines.length).toBeGreaterThan(0)
    for (const line of body.lines) for (const k of Object.keys(line)) expect(allowed.has(k), k).toBe(true)
    expect(JSON.stringify(body).length).toBeLessThan(JSON.stringify(stashFixture('UniqueWeapons')).length)
  })

  it('rejects an unknown league inside the proxy, before any overview is requested', async () => {
    const { core, overviewCalls, upstream } = setup()
    expect(await core.getSources('Made Up League', expeditionSources, false)).toEqual({ unknownLeague: true })
    expect(overviewCalls()).toHaveLength(0)
    expect(upstream).toHaveLength(1) // only the league list was needed to decide
    expect(await core.getSources('', expeditionSources, false)).toEqual({ unknownLeague: true })
  })

  it('dedupes sources and refuses unknown categories without fetching them', async () => {
    const { core, overviewCalls } = setup()
    const res = await core.getSources(
      LEAGUE,
      [
        { kind: 'exchange', type: 'Expedition' },
        { kind: 'exchange', type: 'Expedition' },
        { kind: 'exchange', type: 'Nope' },
        { kind: 'stash', type: 'Expedition' }
      ],
      false
    )
    if (res.unknownLeague) throw new Error('league should be known')
    expect(overviewCalls()).toHaveLength(1)
    expect(Object.keys(res.sources).sort()).toEqual(['exchange:Expedition', 'exchange:Nope', 'stash:Expedition'])
    expect(res.sources['exchange:Nope'].error).toMatch(/Unknown category/)
    expect(res.sources['stash:Expedition'].error).toMatch(/Unknown category/)
  })

  it('caps the number of sources per call', async () => {
    const { core, overviewCalls } = setup()
    const many = Array.from({ length: MAX_SOURCES_PER_CALL + 5 }, (_, i) => ({ kind: 'exchange' as const, type: `Junk${i}` }))
    const res = await core.getSources(LEAGUE, many, false)
    if (res.unknownLeague) throw new Error('league should be known')
    expect(Object.keys(res.sources)).toHaveLength(MAX_SOURCES_PER_CALL)
    expect(res.sources[`exchange:Junk${MAX_SOURCES_PER_CALL}`]).toBeUndefined()
    expect(overviewCalls()).toHaveLength(0)
  })

  it('uses one client per instance: a second call is served from its cache', async () => {
    const { core, overviewCalls, upstream } = setup()
    await core.getSources(LEAGUE, expeditionSources, false)
    const afterFirst = upstream.length
    expect(overviewCalls()).toHaveLength(5)
    const second = await core.getSources(LEAGUE, expeditionSources, false)
    expect(upstream).toHaveLength(afterFirst)
    if (second.unknownLeague) throw new Error('league should be known')
    expect(Object.keys(second.sources)).toHaveLength(5)
  })

  it('caches only slim bodies: DO storage never holds a raw overview', async () => {
    const { core, storage } = setup()
    await core.getSources(LEAGUE, expeditionSources, false)
    const rawSize = JSON.stringify(exchangeFixture('Expedition')).length
    const row = storage.map.get(`v2:body:${overviewUrl('exchange', LEAGUE, 'Expedition')}`) as { body: { items: unknown[]; lines: Array<Record<string, unknown>> } }
    expect(JSON.stringify(row).length).toBeLessThan(rawSize)
    const allowed = new Set(['id', 'primaryValue', 'volumePrimaryValue', 'sparkline'])
    for (const line of row.body.lines) for (const k of Object.keys(line)) expect(allowed.has(k), k).toBe(true)
    // and the memory layer returns the same slim body on every call (no second projection)
    const a = await core.getSources(LEAGUE, expeditionSources, false)
    const b = await core.getSources(LEAGUE, expeditionSources, false)
    if (a.unknownLeague || b.unknownLeague) throw new Error('league should be known')
    expect(b.sources['exchange:Expedition'].body).toBe(a.sources['exchange:Expedition'].body)
  })

  it('keeps the whole working set in memory (24 categories x 6 leagues + the league list)', () => {
    expect(MAX_MEMORY_ENTRIES).toBeGreaterThanOrEqual(24 * 6 + 1)
  })

  it('does not read raw-format rows left by an older version', async () => {
    const storage = new FakeStorage()
    const url = overviewUrl('exchange', LEAGUE, 'Expedition')
    storage.map.set(`meta:${url}`, { url, etag: '"x"', fetchedAt: 1_000_000_000 })
    storage.map.set(`body:${url}`, exchangeFixture('Expedition'))
    const { core, overviewCalls } = setup({}, storage)
    await core.getSources(LEAGUE, [{ kind: 'exchange', type: 'Expedition' }], false)
    expect(overviewCalls()).toHaveLength(1) // refetched instead of trusting the old row
  })

  it('applies a 15 minute force floor: no request and no write, then a cheap 304', async () => {
    const { core, upstream, storage, advance, answer } = setup()
    await core.getSources(LEAGUE, expeditionSources, false)
    const requests = upstream.length
    storage.puts.length = 0

    advance(WEB_FORCE_FLOOR_MS - 1)
    await core.getSources(LEAGUE, expeditionSources, true)
    expect(upstream).toHaveLength(requests)
    expect(storage.puts).toEqual([])

    advance(2)
    answer(304)
    const res = await core.getSources(LEAGUE, expeditionSources, true)
    if (res.unknownLeague) throw new Error('league should be known')
    expect(upstream.length).toBeGreaterThan(requests)
    expect(upstream.slice(requests).every((u) => u.ifNoneMatch !== null || u.url.endsWith('/leagues'))).toBe(true)
    expect(Object.values(res.sources).every((d) => d.body && !d.stale)).toBe(true)
    // only metadata rows were written for the revalidated overviews
    expect(storage.puts.length).toBeGreaterThan(0)
    expect(storage.puts.every((k) => k.startsWith('v2:meta:'))).toBe(true)
  })

  it('restores from storage after the instance is recreated (no new upstream requests)', async () => {
    const first = setup()
    await first.core.getSources(LEAGUE, expeditionSources, false)
    const second = setup({}, first.storage)
    await second.core.getSources(LEAGUE, expeditionSources, false)
    expect(second.upstream).toHaveLength(0)
  })

  it('reports a per-source error when poe.ninja fails and there is no cache', async () => {
    const { core, answer } = setup()
    await core.getSources(LEAGUE, [], false) // loads the league list
    answer(503)
    const res = await core.getSources(LEAGUE, [{ kind: 'exchange', type: 'Breach' }], false)
    if (res.unknownLeague) throw new Error('league should be known')
    expect(res.sources['exchange:Breach'].body).toBeUndefined()
    expect(res.sources['exchange:Breach'].error).toMatch(/HTTP 503/)
  })
})

describe('ProxyCore contact (User-Agent)', () => {
  it('sends the contact, the version and the proxy kind in the User-Agent', async () => {
    const { core, upstream } = setup()
    await core.getLeagues()
    expect(upstream[0].userAgent).toBe('poe2-econ/9.9.9 (web app proxy); contact: ops@ops-team.dev')
  })

  it('refuses to fetch from poe.ninja without NINJA_CONTACT and logs it once', async () => {
    for (const contact of [undefined, '', '   ', 'é']) {
      const { core, upstream, log } = setup({ contact })
      await expect(core.getLeagues()).rejects.toThrow(/NINJA_CONTACT is not configured/)
      await expect(core.getSources(LEAGUE, expeditionSources, false)).rejects.toThrow(/NINJA_CONTACT is not configured/)
      expect(upstream).toHaveLength(0)
      expect(log.error).toHaveBeenCalledTimes(1)
      expect(log.error.mock.calls[0][0]).toMatch(/NINJA_CONTACT is not configured/)
      expect(log.warn).not.toHaveBeenCalled()
    }
  })

  it('with ALLOW_MISSING_CONTACT it fetches without a contact, warns once and logs an error on every construction', async () => {
    const { core, upstream, log } = setup({ contact: undefined, allowMissingContact: true })
    expect(log.error).toHaveBeenCalledTimes(1) // at construction
    expect(log.error.mock.calls[0][0]).toMatch(/ALLOW_MISSING_CONTACT is honored/)
    await core.getSources(LEAGUE, expeditionSources, false)
    expect(upstream.length).toBeGreaterThan(1)
    expect(upstream.every((u) => u.userAgent === 'poe2-econ/9.9.9 (web app proxy)')).toBe(true)
    expect(log.warn).toHaveBeenCalledTimes(1)
    expect(log.error).toHaveBeenCalledTimes(1)
    // another construction (a new Durable Object instance) logs again
    const second = setup({ contact: '', allowMissingContact: true })
    expect(second.log.error).toHaveBeenCalledTimes(1)
  })

  it('ignores ALLOW_MISSING_CONTACT when a real contact is set (no log, contact is sent)', async () => {
    const { core, upstream, log } = setup({ allowMissingContact: true })
    await core.getLeagues()
    expect(log.error).not.toHaveBeenCalled()
    expect(log.warn).not.toHaveBeenCalled()
    expect(upstream[0].userAgent).toContain('contact: ops@ops-team.dev')
  })

  it('treats a placeholder contact as missing: refused in production, honored (and logged) in dev', async () => {
    for (const contact of ['you@example.com', 'a@b.example.org', 'me@host.test', 'x@nowhere.invalid']) {
      const prod = setup({ contact })
      await expect(prod.core.getLeagues(), contact).rejects.toThrow(/NINJA_CONTACT is not configured/)
      expect(prod.upstream).toHaveLength(0)
      const dev = setup({ contact, allowMissingContact: true })
      expect(dev.log.error).toHaveBeenCalledTimes(1)
      await dev.core.getLeagues()
      expect(dev.upstream[0].userAgent, contact).toBe('poe2-econ/9.9.9 (web app proxy)') // the placeholder is not sent
    }
  })

  it('still serves what is already cached when the contact is missing', async () => {
    const first = setup()
    await first.core.getSources(LEAGUE, expeditionSources, false)
    const noContact = setup({ contact: undefined }, first.storage)
    const res = await noContact.core.getSources(LEAGUE, expeditionSources, false)
    if (res.unknownLeague) throw new Error('league should be known')
    expect(Object.values(res.sources).every((d) => d.body)).toBe(true)
    expect(noContact.upstream).toHaveLength(0)
  })

  it('the storage layer is the DoCacheStore (body and meta rows)', async () => {
    const { core, storage } = setup()
    await core.getLeagues()
    const keys = [...storage.map.keys()]
    expect(keys.some((k) => k.startsWith('v2:body:'))).toBe(true)
    expect(keys.some((k) => k.startsWith('v2:meta:'))).toBe(true)
    expect(new DoCacheStore(storage)).toBeDefined()
  })
})

describe('isPlaceholderContact', () => {
  it('flags the example placeholders and reserved domains', () => {
    for (const c of [
      'you@example.com',
      'YOU@EXAMPLE.COM',
      'ops@example.org',
      'ops@example.net',
      'ops@mail.example.com',
      'https://example.com/contact',
      'ops@host.example',
      'ops@host.test',
      'ops@host.invalid',
      'Discord: foo, mail ops@example.net'
    ])
      expect(isPlaceholderContact(c), c).toBe(true)
  })

  it('accepts real contacts', () => {
    for (const c of ['ops@ops-team.dev', 'https://github.com/someone/repo', 'discord: someone#1234', 'me@examples.com', 'me@myexample.com', 'a@test.dev'])
      expect(isPlaceholderContact(c), c).toBe(false)
  })
})
