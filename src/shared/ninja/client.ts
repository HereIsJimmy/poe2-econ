export const DEFAULT_TTL_MS = 30 * 60 * 1000
export const LEAGUES_TTL_MS = 6 * 60 * 60 * 1000
/** Default: a forced refresh never hits the network when the cache is younger than this (politeness floor). */
export const FORCE_FLOOR_MS = 5 * 60 * 1000
export const REQUEST_TIMEOUT_MS = 15_000
/** After a failed request, the same URL is not requested again for this long. */
export const FAILURE_BACKOFF_MS = 60 * 1000
/** Upper bound for a back-off extended by a Retry-After header. */
export const MAX_BACKOFF_MS = 10 * 60 * 1000
const MAX_CONCURRENT = 2

export interface CacheEntry {
  url: string
  etag: string | null
  fetchedAt: number
  body: unknown
}

/** Where the client persists responses. Implementations decide how (disk, Durable Object storage, ...). */
export interface CacheStore {
  /** Returns the stored entry for `url`, or null when missing or unusable. */
  read(url: string): Promise<CacheEntry | null>
  write(entry: CacheEntry): Promise<void>
  /**
   * Optional cheap path for a 304 revalidation: only `fetchedAt` changed, the body and etag did not.
   * Stores that keep the body apart from the metadata implement it to avoid rewriting the body. `etag` is the etag
   * the caller revalidated; a store whose current entry has another etag must leave it alone.
   */
  touch?(url: string, fetchedAt: number, etag: string | null): Promise<void>
}

/** True when `v` is a usable cache entry for `url` (guards against corrupt or mismatched stored values). */
export function isCacheEntryFor(v: unknown, url: string): v is CacheEntry {
  if (typeof v !== 'object' || v === null) return false
  const e = v as Partial<CacheEntry>
  return e.url === url && typeof e.fetchedAt === 'number' && Number.isFinite(e.fetchedAt) && 'body' in e
}

export interface NinjaResult<T = unknown> {
  body: T
  /** Epoch ms of the last successful fetch or 304 revalidation. */
  fetchedAt: number
  fromCache: boolean
  stale: boolean
  error?: string
}

export interface GetOptions {
  force?: boolean
  /** Overrides the default TTL for this URL. */
  ttlMs?: number
  /** A 200 body failing this check is not cached and counts as a failed request. It runs on the raw body. */
  validate?: (body: unknown) => boolean
  /**
   * Replaces a validated 200 body (for example with a slim projection) BEFORE it goes into memory and the store,
   * so only the transformed body is ever kept. Bodies already cached are not transformed again.
   */
  transform?: (body: unknown) => unknown
}

export interface NinjaClientOptions {
  store: CacheStore
  /** Called per request so a changed contact setting applies immediately. */
  userAgent: () => string
  fetchImpl?: typeof fetch
  now?: () => number
  timeoutMs?: number
  failureBackoffMs?: number
  /** Overrides FORCE_FLOOR_MS. */
  forceFloorMs?: number
  /**
   * Caps the in-memory layer (least recently used entries are dropped; the store stays the source of truth).
   * Unlimited when omitted.
   */
  maxMemoryEntries?: number
}

interface RawResponse {
  status: number
  ok: boolean
  statusText: string
  etag: string | null
  retryAfter: string | null
  body?: unknown
}

class HttpError extends Error {
  constructor(
    message: string,
    readonly retryAfterMs?: number
  ) {
    super(message)
  }
}

/** Retry-After is either delta-seconds or an HTTP date. */
function parseRetryAfter(value: string | null, now: number): number | undefined {
  if (!value) return undefined
  const v = value.trim()
  if (/^[0-9]+$/.test(v)) return Number(v) * 1000
  const at = Date.parse(v)
  return Number.isFinite(at) ? Math.max(0, at - now) : undefined
}

export class NinjaClient {
  private readonly store: CacheStore
  private readonly userAgent: () => string
  private readonly fetchImpl: typeof fetch
  private readonly now: () => number
  private readonly timeoutMs: number
  private readonly failureBackoffMs: number
  private readonly forceFloorMs: number
  private readonly maxMemoryEntries: number
  private readonly memory = new Map<string, CacheEntry>()
  private readonly inflight = new Map<string, Promise<NinjaResult>>()
  private readonly failures = new Map<string, { until: number; error: string }>()
  private active = 0
  private readonly waiting: Array<() => void> = []

  constructor(opts: NinjaClientOptions) {
    this.store = opts.store
    this.userAgent = opts.userAgent
    this.fetchImpl = opts.fetchImpl ?? ((...args) => fetch(...args))
    this.now = opts.now ?? Date.now
    this.timeoutMs = opts.timeoutMs ?? REQUEST_TIMEOUT_MS
    this.failureBackoffMs = opts.failureBackoffMs ?? FAILURE_BACKOFF_MS
    this.forceFloorMs = opts.forceFloorMs ?? FORCE_FLOOR_MS
    this.maxMemoryEntries = Math.max(1, opts.maxMemoryEntries ?? Infinity)
  }

  get<T = unknown>(url: string, opts: GetOptions = {}): Promise<NinjaResult<T>> {
    const existing = this.inflight.get(url)
    if (existing) return existing as Promise<NinjaResult<T>>
    const p = this.load(url, opts).finally(() => this.inflight.delete(url))
    this.inflight.set(url, p)
    return p as Promise<NinjaResult<T>>
  }

  private ttlFor(url: string, opts: GetOptions): number {
    if (opts.ttlMs !== undefined) return opts.ttlMs
    try {
      if (new URL(url).pathname.endsWith('/economy/leagues')) return LEAGUES_TTL_MS
    } catch {
      /* fall through */
    }
    return DEFAULT_TTL_MS
  }

  private async load(url: string, opts: GetOptions): Promise<NinjaResult> {
    let entry = await this.readEntry(url)
    // A cached body that no longer passes validation is treated as absent.
    if (entry && opts.validate && !opts.validate(entry.body)) entry = null
    const cached = (stale: boolean, error?: string): NinjaResult => ({
      body: entry!.body,
      fetchedAt: entry!.fetchedAt,
      fromCache: true,
      stale,
      ...(error ? { error } : {})
    })

    if (entry) {
      // A negative age (fetchedAt in the future) counts as expired.
      const age = this.now() - entry.fetchedAt
      if (!opts.force && age >= 0 && age < this.ttlFor(url, opts)) return cached(false)
      if (opts.force && age >= 0 && age < this.forceFloorMs) return cached(false)
    }

    const failure = this.failures.get(url)
    if (failure && this.now() < failure.until) {
      if (entry) return cached(true, failure.error)
      throw new Error(`${failure.error} (${url})`)
    }

    try {
      const res = await this.request(url, entry?.etag ?? null)
      if (res.status === 304 && entry) {
        this.failures.delete(url)
        const refreshed: CacheEntry = { ...entry, fetchedAt: this.now() }
        await this.touchEntry(refreshed)
        return { body: refreshed.body, fetchedAt: refreshed.fetchedAt, fromCache: true, stale: false }
      }
      if (!res.ok) {
        const retryAfterMs =
          res.status === 429 || res.status === 503 ? parseRetryAfter(res.retryAfter, this.now()) : undefined
        throw new HttpError(`HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}`, retryAfterMs)
      }
      if (opts.validate && !opts.validate(res.body)) throw new Error('Unexpected response shape from poe.ninja')
      const body = opts.transform ? opts.transform(res.body) : res.body
      this.failures.delete(url)
      const fresh: CacheEntry = { url, etag: res.etag, fetchedAt: this.now(), body }
      await this.writeEntry(fresh)
      return { body, fetchedAt: fresh.fetchedAt, fromCache: false, stale: false }
    } catch (e) {
      const message = errorMessage(e)
      const window = Math.min(
        MAX_BACKOFF_MS,
        Math.max(this.failureBackoffMs, e instanceof HttpError ? (e.retryAfterMs ?? 0) : 0)
      )
      this.failures.set(url, { until: this.now() + window, error: message })
      if (entry) return cached(true, message)
      throw new Error(`${message} (${url})`)
    }
  }

  private async request(url: string, etag: string | null): Promise<RawResponse> {
    await this.acquire()
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const headers: Record<string, string> = { 'User-Agent': this.userAgent(), Accept: 'application/json' }
      if (etag) headers['If-None-Match'] = etag
      const res = await this.fetchImpl(url, { headers, signal: controller.signal })
      const raw: RawResponse = {
        status: res.status,
        ok: res.ok,
        statusText: res.statusText,
        etag: res.headers.get('etag'),
        retryAfter: res.headers.get('retry-after')
      }
      // Read the body inside the timeout window too.
      if (res.ok) raw.body = await res.json()
      else {
        // Release the connection: unread bodies keep the socket busy.
        try {
          await res.body?.cancel()
        } catch {
          /* ignore */
        }
      }
      return raw
    } catch (e) {
      if (controller.signal.aborted) throw new Error(`Request timed out after ${this.timeoutMs} ms`)
      throw e
    } finally {
      clearTimeout(timer)
      this.release()
    }
  }

  private acquire(): Promise<void> {
    if (this.active < MAX_CONCURRENT) {
      this.active++
      return Promise.resolve()
    }
    return new Promise((resolve) => this.waiting.push(resolve))
  }

  private release(): void {
    const next = this.waiting.shift()
    if (next) next()
    else this.active--
  }

  private remember(entry: CacheEntry): void {
    // Re-inserting moves the entry to the most recently used end of the Map.
    this.memory.delete(entry.url)
    this.memory.set(entry.url, entry)
    while (this.memory.size > this.maxMemoryEntries) {
      const oldest = this.memory.keys().next().value
      if (oldest === undefined) break
      this.memory.delete(oldest)
    }
  }

  private async readEntry(url: string): Promise<CacheEntry | null> {
    const mem = this.memory.get(url)
    if (mem) {
      this.remember(mem)
      return mem
    }
    try {
      const stored = await this.store.read(url)
      if (isCacheEntryFor(stored, url)) {
        this.remember(stored)
        return stored
      }
    } catch {
      /* no usable stored entry */
    }
    return null
  }

  private async writeEntry(entry: CacheEntry): Promise<void> {
    this.remember(entry)
    try {
      await this.store.write(entry)
    } catch (e) {
      console.warn(`[ninja] could not write cache: ${errorMessage(e)}`)
    }
  }

  /** A 304: only the timestamp changed. Uses the store's cheap `touch` when it has one. */
  private async touchEntry(entry: CacheEntry): Promise<void> {
    if (!this.store.touch) return this.writeEntry(entry)
    this.remember(entry)
    try {
      await this.store.touch(entry.url, entry.fetchedAt, entry.etag)
    } catch (e) {
      console.warn(`[ninja] could not touch cache: ${errorMessage(e)}`)
    }
  }
}

function errorMessage(e: unknown): string {
  if (e instanceof Error) {
    const cause = (e as Error & { cause?: unknown }).cause
    return cause instanceof Error && cause.message ? `${e.message}: ${cause.message}` : e.message
  }
  return String(e)
}
