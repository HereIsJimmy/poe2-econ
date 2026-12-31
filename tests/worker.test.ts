import { describe, expect, it, vi } from 'vitest'
import type { ProxyLike } from '../src/worker/api'
import {
  handleIcons,
  ICON_BAD_KEY_CACHE_CONTROL,
  ICON_CACHE_CONTROL,
  ICON_MISSING_CACHE_CONTROL,
  type IconBucket,
  type IconObject
} from '../src/worker/icons'
import { routeRequest, type RouteDeps } from '../src/worker/router'

const ORIGIN = 'https://app.test'
const KEY = 'poe2/items/stackablecurrency/currencyupgradetorare.webp'
// the bucket is shared: our icons are stored under this prefix (the route's `<key>` is without it)
const BUCKET_KEY = `poe2-econ/icons/${KEY}`
const BYTES = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3])
const ETAG = '"abc123"'

function stream(bytes: Uint8Array): ReadableStream {
  return new Response(bytes).body!
}

/** Whether R2's `onlyIf` (an If-None-Match header here) fails for an object with `ETAG`. */
function preconditionFails(onlyIf: Headers | undefined): boolean {
  const header = onlyIf?.get('if-none-match')
  if (!header) return false
  const strip = (t: string): string => t.trim().replace(/^W\//, '')
  return header.trim() === '*' || header.split(',').some((t) => strip(t) === ETAG)
}

function fakeBucket(objects: Record<string, { contentType?: string }> = { [BUCKET_KEY]: { contentType: 'image/webp' } }) {
  const get = vi.fn(async (key: string, options?: { onlyIf?: Headers }): Promise<IconObject | null> => {
    const o = objects[key]
    if (!o) return null
    const httpMetadata = o.contentType ? { contentType: o.contentType } : {}
    // like R2: an object without a body when the precondition fails
    if (preconditionFails(options?.onlyIf)) return { httpEtag: ETAG, httpMetadata }
    return { body: stream(BYTES), httpEtag: ETAG, httpMetadata }
  })
  return { bucket: { get } as IconBucket, get }
}

/** A bucket that fails the way R2 does when it is unavailable. */
function failingBucket() {
  const get = vi.fn(async (): Promise<IconObject | null> => {
    throw new Error('R2 is down')
  })
  return { bucket: { get } as IconBucket, get }
}

const req = (path: string, init?: RequestInit) => new Request(`${ORIGIN}${path}`, init)

describe('handleIcons', () => {
  it('reads the object under the project prefix, not the bare key', async () => {
    const { bucket } = fakeBucket({ [KEY]: { contentType: 'image/webp' } })
    const res = await handleIcons(req(`/icons/${KEY}`), bucket)
    expect(res.status).toBe(404)
  })

  it('serves an icon with its headers', async () => {
    const { bucket, get } = fakeBucket()
    const res = await handleIcons(req(`/icons/${KEY}`), bucket)
    expect(res.status).toBe(200)
    expect(get).toHaveBeenCalledWith(BUCKET_KEY, { onlyIf: expect.any(Headers) })
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(BYTES)
    expect(res.headers.get('content-type')).toBe('image/webp')
    expect(res.headers.get('etag')).toBe(ETAG)
    expect(res.headers.get('cache-control')).toBe(ICON_CACHE_CONTROL)
    expect(res.headers.get('cache-control')).toBe('public, max-age=2592000')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('vary')).toBe('Referer')
  })

  it('falls back to image/webp when the object has no content type', async () => {
    const { bucket } = fakeBucket({ [BUCKET_KEY]: {} })
    const res = await handleIcons(req(`/icons/${KEY}`), bucket)
    expect(res.headers.get('content-type')).toBe('image/webp')
  })

  it('answers HEAD with the headers and no body', async () => {
    const { bucket } = fakeBucket()
    const res = await handleIcons(req(`/icons/${KEY}`, { method: 'HEAD' }), bucket)
    expect(res.status).toBe(200)
    expect(res.headers.get('etag')).toBe(ETAG)
    expect(res.headers.get('content-type')).toBe('image/webp')
    expect((await res.arrayBuffer()).byteLength).toBe(0)
  })

  it('answers 304 to a matching If-None-Match', async () => {
    const { bucket } = fakeBucket()
    for (const header of [ETAG, `W/${ETAG}`, `"zzz", ${ETAG}`, '*']) {
      const res = await handleIcons(req(`/icons/${KEY}`, { headers: { 'if-none-match': header } }), bucket)
      expect(res.status).toBe(304)
      expect(res.headers.get('etag')).toBe(ETAG)
      expect(res.headers.get('cache-control')).toBe(ICON_CACHE_CONTROL)
      expect(res.headers.get('vary')).toBe('Referer')
      expect((await res.arrayBuffer()).byteLength).toBe(0)
    }
  })

  it('hands the request headers to R2 as the precondition (no body is read for a 304)', async () => {
    const { bucket, get } = fakeBucket()
    await handleIcons(req(`/icons/${KEY}`, { headers: { 'if-none-match': ETAG } }), bucket)
    expect(get).toHaveBeenCalledTimes(1)
    expect(get.mock.calls[0][1]?.onlyIf?.get('if-none-match')).toBe(ETAG)
  })

  it('answers HEAD 304 to a matching If-None-Match', async () => {
    const { bucket } = fakeBucket()
    const res = await handleIcons(req(`/icons/${KEY}`, { method: 'HEAD', headers: { 'if-none-match': ETAG } }), bucket)
    expect(res.status).toBe(304)
    expect(res.headers.get('etag')).toBe(ETAG)
  })

  it('serves the icon when If-None-Match does not match', async () => {
    const { bucket } = fakeBucket()
    const res = await handleIcons(req(`/icons/${KEY}`, { headers: { 'if-none-match': '"other"' } }), bucket)
    expect(res.status).toBe(200)
  })

  it('answers 404 with a short cache for a missing object', async () => {
    const { bucket, get } = fakeBucket()
    const res = await handleIcons(req('/icons/poe2/items/stackablecurrency/newitem.webp'), bucket)
    expect(res.status).toBe(404)
    expect(get).toHaveBeenCalledTimes(1)
    expect(res.headers.get('cache-control')).toBe(ICON_MISSING_CACHE_CONTROL)
    expect(res.headers.get('cache-control')).toBe('public, max-age=60')
  })

  it('answers 503 without caching when R2 fails', async () => {
    const { bucket, get } = failingBucket()
    const res = await handleIcons(req(`/icons/${KEY}`), bucket)
    expect(res.status).toBe(503)
    expect(get).toHaveBeenCalledTimes(1)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.text()).toBe('Icon storage unavailable')
  })

  describe('hotlink guard', () => {
    const withReferer = (referer: string, init: RequestInit = {}) =>
      req(`/icons/${KEY}`, { ...init, headers: { referer, ...(init.headers as Record<string, string> | undefined) } })

    it.each([
      `${ORIGIN}/`,
      `${ORIGIN}/some/page?x=1`,
      'http://localhost:5173/',
      'http://localhost/',
      'http://localhost:8787/index.html',
      'http://127.0.0.1:5173/',
      'http://127.0.0.1/'
    ])('serves a request whose Referer is %s', async (referer) => {
      const { bucket } = fakeBucket()
      const res = await handleIcons(withReferer(referer), bucket)
      expect(res.status).toBe(200)
      expect(res.headers.get('vary')).toBe('Referer')
    })

    it('serves a request without a Referer (the desktop app loads from file://)', async () => {
      const { bucket } = fakeBucket()
      expect((await handleIcons(req(`/icons/${KEY}`), bucket)).status).toBe(200)
    })

    it.each([
      'https://evil.example/',
      'https://evil.example/page',
      'http://app.test/', // same host, other scheme: not our origin
      'https://app.test:8443/',
      'https://localhost:5173/', // only plain-http dev servers
      'http://localhost.evil.example/',
      'http://evil.example/http://localhost:5173/',
      'http://[::1]:5173/',
      'null',
      'not a url'
    ])('answers 403 to a request whose Referer is %s', async (referer) => {
      const { bucket, get } = fakeBucket()
      const res = await handleIcons(withReferer(referer), bucket)
      expect(res.status).toBe(403)
      expect(res.headers.get('cache-control')).toBe('no-store')
      expect(res.headers.get('vary')).toBe('Referer')
      expect(get).not.toHaveBeenCalled()
    })

    it('answers 403 to a foreign Referer even for HEAD and conditional requests', async () => {
      const { bucket, get } = fakeBucket()
      const head = await handleIcons(withReferer('https://evil.example/', { method: 'HEAD' }), bucket)
      const cond = await handleIcons(withReferer('https://evil.example/', { headers: { 'if-none-match': ETAG } }), bucket)
      expect(head.status).toBe(403)
      expect(cond.status).toBe(403)
      expect(get).not.toHaveBeenCalled()
    })
  })

  it.each([
    '/icons/',
    '/icons/poe2/items/a/b.png',
    '/icons/poe2/items/a/b.webp/extra',
    '/icons/poe2/items/a/b..webp',
    '/icons/poe2/items/A/b.webp',
    '/icons/poe2/other/a/b.webp',
    '/icons/poe1/items/a/b.webp',
    '/icons/poe2/items/a/b%00.webp',
    '/icons/poe2/items/a/%zz.webp',
    `/icons/poe2/items/${'a'.repeat(61)}/b.webp`,
    `/icons/poe2/items/a/${'b'.repeat(101)}.webp`
  ])('answers 404 without touching the bucket for %s', async (path) => {
    const { bucket, get } = fakeBucket()
    const res = await handleIcons(req(path), bucket)
    expect(res.status).toBe(404)
    expect(res.headers.get('cache-control')).toBe(ICON_BAD_KEY_CACHE_CONTROL)
    expect(get).not.toHaveBeenCalled()
  })

  // The URL parser resolves these dot segments (also when percent-encoded) before the route sees the path, so they
  // end up as other, invalid keys.
  it.each([
    '/icons/poe2/items/a/../../secret.webp',
    '/icons/poe2/items/%2e%2e/b.webp',
    '/icons/poe2/items/a/%2E%2E/%2e%2e/b.webp'
  ])('answers 404 for %s (path normalised by the URL parser)', async (path) => {
    const { bucket, get } = fakeBucket()
    const res = await handleIcons(req(path), bucket)
    expect(res.status).toBe(404)
    expect(get).not.toHaveBeenCalled()
  })

  // These survive URL normalisation: the decoded key still holds `..` (or a slash), which the key check rejects.
  it.each([
    '/icons/poe2/items/a/b%2e%2ewebp', // decodes to b..webp: matches the key pattern, rejected by the `..` check
    '/icons/poe2/items/a/%2e%2e.webp',
    '/icons/poe2/items/a/%2e%2e%2fb.webp', // decodes to ../b.webp: a slash in the file name
    '/icons/poe2/items/a%2f%2e%2e%2fb/c.webp'
  ])('answers 404 for the encoded %s (rejected by the key check)', async (path) => {
    const { bucket, get } = fakeBucket()
    const res = await handleIcons(req(path), bucket)
    expect(res.status).toBe(404)
    expect(get).not.toHaveBeenCalled()
  })

  it.each(['POST', 'PUT', 'DELETE', 'PATCH'])('answers 405 to %s', async (method) => {
    const { bucket, get } = fakeBucket()
    const res = await handleIcons(req(`/icons/${KEY}`, { method, body: '{}' }), bucket)
    expect(res.status).toBe(405)
    expect(res.headers.get('allow')).toBe('GET, HEAD')
    expect(get).not.toHaveBeenCalled()
  })
})

describe('routeRequest', () => {
  const makeDeps = () => {
    const { bucket, get } = fakeBucket()
    const proxy = {
      getLeagues: vi.fn(async () => ({
        leagues: [{ id: 'Standard', name: 'Standard' }],
        fetchedAt: '2026-12-16T10:00:00.000Z',
        stale: false
      })),
      getSources: vi.fn()
    }
    const assets = { fetch: vi.fn(async () => new Response('asset')) }
    const deps: RouteDeps = { proxy: () => proxy as unknown as ProxyLike, icons: bucket, assets }
    return { deps, proxy, get, assets }
  }

  it('still routes /api/* to the API', async () => {
    const { deps, proxy, get, assets } = makeDeps()
    const res = await routeRequest(req('/api/leagues'), deps)
    expect(res.status).toBe(200)
    expect(((await res.json()) as { leagues: unknown[] }).leagues).toHaveLength(1)
    expect(proxy.getLeagues).toHaveBeenCalled()
    expect(get).not.toHaveBeenCalled()
    expect(assets.fetch).not.toHaveBeenCalled()
  })

  it('routes /icons/* to the bucket without asking for the proxy', async () => {
    const { deps, get, assets } = makeDeps()
    const spy = vi.spyOn(deps, 'proxy')
    const res = await routeRequest(req(`/icons/${KEY}`), deps)
    expect(res.status).toBe(200)
    expect(get).toHaveBeenCalledWith(BUCKET_KEY, { onlyIf: expect.any(Headers) })
    expect(spy).not.toHaveBeenCalled()
    expect(assets.fetch).not.toHaveBeenCalled()
  })

  it('hands everything else to the assets', async () => {
    const { deps, assets } = makeDeps()
    const res = await routeRequest(req('/'), deps)
    expect(await res.text()).toBe('asset')
    expect(assets.fetch).toHaveBeenCalledTimes(1)
  })
})
