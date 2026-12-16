import { isCacheEntryFor, type CacheEntry, type CacheStore } from '../shared/ninja/client'

/** The subset of the Durable Object storage API used here (`ctx.storage` satisfies it). */
export interface KeyValueStorage {
  get<T = unknown>(key: string): Promise<T | undefined>
  put<T>(key: string, value: T): Promise<void>
}

/**
 * Bump when the shape of the stored bodies changes (v2: slim projections), so rows written by an older format are
 * never read as the new one.
 */
export const STORAGE_VERSION = 'v2'
const META = `${STORAGE_VERSION}:meta:`
const BODY = `${STORAGE_VERSION}:body:`

interface Meta {
  url: string
  etag: string | null
  fetchedAt: number
}

/** The body row repeats the etag so a body and a meta row that do not belong together are detected. */
interface BodyRow {
  etag: string | null
  body: unknown
}

/**
 * Persists poe.ninja responses in Durable Object storage, keyed by URL. The body (`body:<url>`) and the small
 * metadata (`meta:<url>` = url, etag, fetchedAt) live in separate rows, so a 304 revalidation only rewrites the
 * metadata. A write puts the body first and the meta only after that succeeded, and a read only trusts a pair whose
 * etags match. Writing is best effort: a failed `put` (for example a body over the storage limit) is logged and
 * ignored, the client's memory layer still serves it.
 */
export class DoCacheStore implements CacheStore {
  constructor(
    private readonly storage: KeyValueStorage,
    private readonly warn: (message: string) => void = (m) => console.warn(m)
  ) {}

  async read(url: string): Promise<CacheEntry | null> {
    try {
      const [meta, row] = await Promise.all([
        this.storage.get<Meta>(META + url),
        this.storage.get<BodyRow>(BODY + url)
      ])
      if (!meta || typeof meta !== 'object' || !row || typeof row !== 'object' || row.body === undefined) return null
      if ((meta.etag ?? null) !== (row.etag ?? null)) return null
      const entry = { url: meta.url, etag: meta.etag ?? null, fetchedAt: meta.fetchedAt, body: row.body }
      return isCacheEntryFor(entry, url) ? entry : null
    } catch (e) {
      this.warn(`[ninja] could not read cache: ${(e as Error).message}`)
      return null
    }
  }

  async write(entry: CacheEntry): Promise<void> {
    try {
      // Sequential on purpose: if the body cannot be stored, no fresh meta may point at an older body.
      await this.storage.put(BODY + entry.url, { etag: entry.etag, body: entry.body } satisfies BodyRow)
      await this.storage.put(META + entry.url, { url: entry.url, etag: entry.etag, fetchedAt: entry.fetchedAt } satisfies Meta)
    } catch (e) {
      this.warn(`[ninja] could not persist cache entry for ${entry.url}: ${(e as Error).message}`)
    }
  }

  async touch(url: string, fetchedAt: number, etag: string | null): Promise<void> {
    try {
      const meta = await this.storage.get<Meta>(META + url)
      // Only the entry that was revalidated may be refreshed: another etag means the stored body is another one.
      if (meta && (meta.etag ?? null) === (etag ?? null)) await this.storage.put(META + url, { ...meta, fetchedAt })
    } catch (e) {
      this.warn(`[ninja] could not touch cache entry for ${url}: ${(e as Error).message}`)
    }
  }
}
