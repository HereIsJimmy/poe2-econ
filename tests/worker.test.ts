import { describe, expect, it, vi } from 'vitest'
import type { ProxyLike } from '../src/worker/api'
import { routeRequest, type RouteDeps } from '../src/worker/router'

const ORIGIN = 'https://app.test'
const KEY = 'poe2/items/stackablecurrency/currencyupgradetorare.webp'

const req = (path: string, init?: RequestInit) => new Request(`${ORIGIN}${path}`, init)

describe('routeRequest', () => {
  const makeDeps = () => {
    const proxy = {
      getLeagues: vi.fn(async () => ({
        leagues: [{ id: 'Standard', name: 'Standard' }],
        fetchedAt: '2026-12-16T10:00:00.000Z',
        stale: false
      })),
      getSources: vi.fn()
    }
    const assets = { fetch: vi.fn(async () => new Response('asset')) }
    const deps: RouteDeps = { proxy: () => proxy as unknown as ProxyLike, assets }
    return { deps, proxy, assets }
  }

  it('still routes /api/* to the API', async () => {
    const { deps, proxy, assets } = makeDeps()
    const res = await routeRequest(req('/api/leagues'), deps)
    expect(res.status).toBe(200)
    expect(((await res.json()) as { leagues: unknown[] }).leagues).toHaveLength(1)
    expect(proxy.getLeagues).toHaveBeenCalled()
    expect(assets.fetch).not.toHaveBeenCalled()
  })

  it('hands /icons/* to the assets like any other non-API path (the Worker no longer serves icons)', async () => {
    const { deps, proxy, assets } = makeDeps()
    const spy = vi.spyOn(deps, 'proxy')
    const res = await routeRequest(req(`/icons/${KEY}`), deps)
    expect(await res.text()).toBe('asset')
    expect(assets.fetch).toHaveBeenCalledTimes(1)
    expect(spy).not.toHaveBeenCalled()
    expect(proxy.getLeagues).not.toHaveBeenCalled()
  })

  it('hands everything else to the assets', async () => {
    const { deps, assets } = makeDeps()
    const res = await routeRequest(req('/'), deps)
    expect(await res.text()).toBe('asset')
    expect(assets.fetch).toHaveBeenCalledTimes(1)
  })
})
