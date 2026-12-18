
import { capResolved } from '../shared/cap'
import { environmentFromItems } from '../shared/customEnvironments'
import { BUILTIN_ENVIRONMENTS } from '../shared/environments'
import { sourceKey } from '../shared/resolve'
import { buildResolved } from '../shared/resolveService'
import type { Environment, LeaguesResult, SourceKind } from '../shared/types'
import { MAX_RESOLVE_BODY_BYTES } from '../shared/webApi'
import type { GetSourcesResult } from './proxyCore'
import { clientKey, RateLimiter } from './rateLimiter'

/** What the API needs from the NinjaProxy Durable Object stub (injected so the routing is testable). */
export interface ProxyLike {
  getLeagues(): Promise<LeaguesResult>
  getSources(
    league: string,
    sources: Array<{ kind: SourceKind; type: string }>,
    force: boolean
  ): Promise<GetSourcesResult>
}

const MAX_ERROR_LENGTH = 300
export const LEAGUES_CACHE_MS = 5 * 60 * 1000
export const RESOLVE_LIMIT_PER_MIN = 30
export const LEAGUES_LIMIT_PER_MIN = 60

/** Per-isolate state of the API: the leagues cache and the rate limiter. Tests make their own. */
export interface ApiContext {
  now: () => number
  limiter: RateLimiter
  leagues: { at: number; value: Promise<LeaguesResult> } | null
}

export function createApiContext(now: () => number = Date.now): ApiContext {
  return {
    now,
    limiter: new RateLimiter({
      resolve: { limit: RESOLVE_LIMIT_PER_MIN, windowMs: 60_000 },
      leagues: { limit: LEAGUES_LIMIT_PER_MIN, windowMs: 60_000 }
    }),
    leagues: null
  }
}

function json(status: number, body: unknown, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra }
  })
}

const fail = (status: number, error: string, messages?: string[], extra?: Record<string, string>): Response =>
  json(status, messages ? { error, messages } : { error }, extra)

/** Reads the request body as text, giving up as soon as it exceeds `limit` bytes. Returns null when too large. */
async function readLimited(request: Request, limit: number): Promise<string | null> {
  const declared = Number(request.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > limit) return null
  if (!request.body) return ''
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > limit) {
      await reader.cancel().catch(() => {})
      return null
    }
    chunks.push(value)
  }
  const all = new Uint8Array(total)
  let at = 0
  for (const c of chunks) {
    all.set(c, at)
    at += c.byteLength
  }
  return new TextDecoder().decode(all)
}

function limited(ctx: ApiContext, request: Request, rule: 'resolve' | 'leagues'): Response | null {
  const key = clientKey(request.headers.get('cf-connecting-ip'))
  const d = ctx.limiter.check(rule, key, ctx.now())
  if (d.allowed) return null
  return fail(429, 'Too many requests, slow down', undefined, { 'retry-after': String(d.retryAfterSec) })
}

/** The leagues result is cached in this isolate for 5 minutes, so most calls never reach the Durable Object. */
async function cachedLeagues(ctx: ApiContext, proxy: ProxyLike): Promise<LeaguesResult> {
  const now = ctx.now()
  if (ctx.leagues && now - ctx.leagues.at >= 0 && now - ctx.leagues.at < LEAGUES_CACHE_MS) return ctx.leagues.value
  const entry = { at: now, value: proxy.getLeagues() }
  ctx.leagues = entry
  try {
    return await entry.value
  } catch (e) {
    if (ctx.leagues === entry) ctx.leagues = null
    throw e
  }
}

async function resolve(request: Request, proxy: ProxyLike, ctx: ApiContext): Promise<Response> {
  const text = await readLimited(request, MAX_RESOLVE_BODY_BYTES)
  if (text === null) return fail(413, `Request body is larger than ${MAX_RESOLVE_BODY_BYTES} bytes`)
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    return fail(400, 'Request body is not valid JSON')
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return fail(400, 'Request body must be a JSON object')
  const { league, envId, force, items, ...unexpected } = body as Record<string, unknown>

  // Only built-in sources exist on the web: a body carrying an environment definition (matchers) is refused.
  // `items` is a list of built-in item type keys, never a definition.
  if (Object.keys(unexpected).length)
    return fail(400, `Unexpected properties: ${Object.keys(unexpected).slice(0, 5).join(', ')}. Send { league, envId, force?, items? }`)
  if (typeof league !== 'string' || !league.trim()) return fail(400, '"league" must be a non-empty string')
  if (typeof envId !== 'string' || !envId.trim()) return fail(400, '"envId" must be a non-empty string')
  if (force !== undefined && typeof force !== 'boolean') return fail(400, '"force" must be a boolean')

  let env: Environment | undefined
  if (items !== undefined) {
    // A user-made environment: the server builds it from the named built-in sources, nothing else.
    const r = environmentFromItems(envId, items)
    if (!r.env) return fail(400, `Invalid environment: ${r.error}`)
    env = r.env
  } else {
    env = BUILTIN_ENVIRONMENTS.find((e) => e.id === envId)
    if (!env) return fail(404, `Unknown category "${envId.slice(0, 100)}"`)
  }

  // A league that poe.ninja does not list never costs a Durable Object request: check it against the league list
  // cached in this isolate (one `getLeagues` call when that cache is cold). The Durable Object checks again.
  const known = await cachedLeagues(ctx, proxy)
  if (!known.leagues.some((l) => l.id === league)) return fail(400, `Unknown league "${league.slice(0, 100)}"`)

  // ONE Durable Object data call. It only ever sees `{ kind, type }` pairs: the environment's matchers run below,
  // in this Worker request, never inside the (single, global) Durable Object.
  const res = await proxy.getSources(
    league,
    [...new Map(env.sources.map((s) => [sourceKey(s), { kind: s.kind, type: s.type }])).values()],
    force === true
  )
  if (res.unknownLeague) return fail(400, `Unknown league "${league.slice(0, 100)}"`)
  return json(200, capResolved(buildResolved(env, league, res.sources)))
}

/** Routes `/api/*`. The caller passes the NinjaProxy stub; nothing here touches the network directly. */
export async function handleApi(
  request: Request,
  proxy: ProxyLike,
  ctx: ApiContext = defaultContext()
): Promise<Response> {
  try {
    const url = new URL(request.url)
    const origin = request.headers.get('origin')
    if (origin !== null && origin !== url.origin) return fail(403, 'Cross-origin requests are not allowed')

    if (url.pathname === '/api/leagues') {
      if (request.method !== 'GET') return fail(405, 'Method not allowed', undefined, { allow: 'GET' })
      return limited(ctx, request, 'leagues') ?? json(200, await cachedLeagues(ctx, proxy))
    }
    if (url.pathname === '/api/resolve') {
      if (request.method !== 'POST') return fail(405, 'Method not allowed', undefined, { allow: 'POST' })
      return limited(ctx, request, 'resolve') ?? (await resolve(request, proxy, ctx))
    }
    return fail(404, 'Not found')
  } catch (e) {
    // Never leak stack traces; the message is kept because upstream failures ("HTTP 503 ...") are useful to users.
    const message = e instanceof Error ? e.message : String(e)
    console.error(`[api] ${e instanceof Error ? (e.stack ?? message) : message}`)
    return fail(500, `Internal error: ${message.slice(0, MAX_ERROR_LENGTH)}`)
  }
}

let shared: ApiContext | undefined
/** The module-scope context of the running isolate (leagues cache and rate limiter). */
function defaultContext(): ApiContext {
  return (shared ??= createApiContext())
}
