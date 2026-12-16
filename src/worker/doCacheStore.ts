import { isCacheEntryFor, type CacheEntry, type CacheStore } from '../shared/ninja/client'

/** The subset of the Durable Object storage API used here (`ctx.storage` satisfies it). */
export interface KeyValueStorage {
  get<T = unknown>(key: string): Promise<T | undefined>
  put<T>(key: string, value: T): Promise<void>
}

const META = 'meta:'
const BODY = 'body:'

interface Meta {
  url: string
  etag: string | null
  fetchedAt: number
}

/**
 * Persists poe.ninja responses in Durable Object storage, keyed by URL. The body (`body:<url>`) and the small
 * metadata (`meta:<url>` = url, etag, fetchedAt) live in separate rows, so a 304 revalidation only rewrites the
 * metadata. Writing is best effort: a failed `put` (for example a body over the storage limit) is logged and
 * ignored, the client's memory layer still serves it.
 */
export class DoCacheStore implements CacheStore {
  constructor(
    private readonly storage: KeyValueStorage,
    private readonly warn: (message: string) => void = (m) => console.warn(m)
  ) {}

  async read(url: string): Promise<CacheEntry | null> {
    try {
      const [meta, body] = await Promise.all([
        this.storage.get<Meta>(META + url),
        this.storage.get<unknown>(BODY + url)
      ])
      if (!meta || typeof meta !== 'object' || body === undefined) return null
      const entry = { url: meta.url, etag: meta.etag ?? null, fetchedAt: meta.fetchedAt, body }
      return isCacheEntryFor(entry, url) ? entry : null
    } catch (e) {
      this.warn(`[ninja] could not read cache: ${(e as Error).message}`)
      return null
    }
  }

  async write(entry: CacheEntry): Promise<void> {
    try {
      // Both puts are issued in the same tick so Durable Object storage coalesces them into one atomic write.
      await Promise.all([
        this.storage.put(BODY + entry.url, entry.body),
        this.storage.put(META + entry.url, { url: entry.url, etag: entry.etag, fetchedAt: entry.fetchedAt } satisfies Meta)
      ])
    } catch (e) {
      this.warn(`[ninja] could not persist cache entry for ${entry.url}: ${(e as Error).message}`)
    }
  }

  async touch(url: string, fetchedAt: number): Promise<void> {
    try {
      const meta = await this.storage.get<Meta>(META + url)
      if (meta) await this.storage.put(META + url, { ...meta, fetchedAt })
    } catch (e) {
      this.warn(`[ninja] could not touch cache entry for ${url}: ${(e as Error).message}`)
    }
  }
}
