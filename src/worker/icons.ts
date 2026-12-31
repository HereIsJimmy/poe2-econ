import { ICON_BUCKET_PREFIX, isIconKey } from '../shared/icons'

/**
 * The part of an R2 object the icon route needs (injected so the route is testable with a fake bucket).
 * R2 returns an object without a `body` when the `onlyIf` precondition of the request fails.
 */
export interface IconObject {
  body?: ReadableStream | null
  httpEtag: string
  httpMetadata?: { contentType?: string }
}

/** The part of the R2 bucket the icon route needs. */
export interface IconBucket {
  get(key: string, options?: { onlyIf?: Headers }): Promise<IconObject | null>
}

export const ICON_CACHE_CONTROL = 'public, max-age=2592000'
// Short, so that a freshly uploaded icon shows up within a minute.
export const ICON_MISSING_CACHE_CONTROL = 'public, max-age=60'
// Keys that cannot be an icon at all: nothing to wait for.
export const ICON_BAD_KEY_CACHE_CONTROL = 'public, max-age=300'
const ICON_PREFIX = '/icons/'

/**
 * Whether the `Referer` may load our copy of the icons: only our own origin. A missing Referer is allowed by the caller:
 * the app loads every icon with `referrerpolicy="no-referrer"` (and the desktop app from file:// sends none anyway), so
 * dev servers need no exception here and someone else's localhost page is refused. An unparsable Referer is refused.
 */
function refererAllowed(referer: string, ownOrigin: string): boolean {
  try {
    return new URL(referer).origin === ownOrigin
  } catch {
    return false
  }
}

/** `GET`/`HEAD /icons/<key>`: the mirrored poe.ninja item icons, served from R2 (the fallback for the CDN custom domain). */
export async function handleIcons(request: Request, bucket: IconBucket): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405, headers: { allow: 'GET, HEAD' } })
  }
  const notFound = (cacheControl = ICON_BAD_KEY_CACHE_CONTROL): Response =>
    new Response('Not found', { status: 404, headers: { 'cache-control': cacheControl, 'x-content-type-options': 'nosniff' } })

  const { pathname, origin } = new URL(request.url)

  // We re-host poe.ninja's icons: other sites must not embed our copy.
  const referer = request.headers.get('referer')
  if (referer && !refererAllowed(referer, origin)) {
    return new Response('Forbidden', { status: 403, headers: { 'cache-control': 'no-store', vary: 'Referer' } })
  }

  let key: string
  try {
    key = decodeURIComponent(pathname.slice(ICON_PREFIX.length))
  } catch {
    return notFound()
  }
  // (no R2 call for anything that cannot be an icon)
  if (!pathname.startsWith(ICON_PREFIX) || !isIconKey(key)) return notFound()

  let object: IconObject | null
  try {
    // `onlyIf` lets R2 evaluate If-None-Match / If-Modified-Since itself: no body is read for a 304.
    // (the bucket is shared with other projects: our icons live under ICON_BUCKET_PREFIX)
    object = await bucket.get(ICON_BUCKET_PREFIX + key, { onlyIf: request.headers })
  } catch {
    return new Response('Icon storage unavailable', {
      status: 503,
      headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
    })
  }
  if (!object) return notFound(ICON_MISSING_CACHE_CONTROL)

  const headers: Record<string, string> = {
    etag: object.httpEtag,
    'cache-control': ICON_CACHE_CONTROL,
    vary: 'Referer',
    'x-content-type-options': 'nosniff'
  }
  // No body: the precondition failed (the client's copy is current).
  if (!object.body) return new Response(null, { status: 304, headers })
  headers['content-type'] = object.httpMetadata?.contentType || 'image/webp'
  if (request.method === 'HEAD') {
    await object.body.cancel().catch(() => {})
    return new Response(null, { status: 200, headers })
  }
  return new Response(object.body, { status: 200, headers })
}
