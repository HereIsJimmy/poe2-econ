import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { CacheEntry, CacheStore } from '@shared/ninja/client'
import type { ExchangeOverview, Overview, StashOverview } from '@shared/types'

export function fixture<T = unknown>(name: string): T {
  return JSON.parse(readFileSync(join(__dirname, 'fixtures', `${name}.json`), 'utf8')) as T
}

export const exchangeFixture = (type: string) => fixture<ExchangeOverview>(`exchange-${type}`)
export const stashFixture = (type: string) => fixture<StashOverview>(`stash-${type}`)

export function allExpeditionOverviews(): Record<string, Overview> {
  return {
    'exchange:Expedition': exchangeFixture('Expedition'),
    'exchange:Verisium': exchangeFixture('Verisium'),
    'exchange:Runes': exchangeFixture('Runes'),
    'exchange:Ritual': exchangeFixture('Ritual'),
    'exchange:Fragments': exchangeFixture('Fragments')
  }
}

/** In-memory CacheStore; `entries` is inspectable and shared by clients created on the same store. */
export class MemoryCacheStore implements CacheStore {
  readonly entries = new Map<string, CacheEntry>()
  /** URLs passed to write(), in order. */
  readonly writes: string[] = []
  async read(url: string): Promise<CacheEntry | null> {
    return this.entries.get(url) ?? null
  }
  async write(entry: CacheEntry): Promise<void> {
    this.writes.push(entry.url)
    this.entries.set(entry.url, entry)
  }
}

/** Like MemoryCacheStore but with the optional cheap `touch` (as DoCacheStore has). */
export class TouchingMemoryStore extends MemoryCacheStore {
  /** URLs passed to touch(), in order. */
  readonly touches: string[] = []
  /** Etags passed to touch(), in order. */
  readonly touchEtags: Array<string | null> = []
  async touch(url: string, fetchedAt: number, etag: string | null): Promise<void> {
    this.touches.push(url)
    this.touchEtags.push(etag)
    const e = this.entries.get(url)
    if (e && e.etag === etag) this.entries.set(url, { ...e, fetchedAt })
  }
}
