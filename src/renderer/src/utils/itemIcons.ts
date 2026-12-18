// The item icons the environment form offers, fetched one item type key at a time and kept for the whole session.
// No Vue and no api import, so it can be unit-tested with a fake resolver (the tests run in node).
import { isIconUrl } from '@shared/environments'

export interface IconChoice {
  url: string
  name: string
}

/** The icons of the items one item type key resolves to (one resolve request). Rejects when the request fails. */
export type IconResolver = (league: string, key: string) => Promise<IconChoice[]>

export interface ItemIconLoader {
  /** The cached icons of `key` in `league`; undefined while none were fetched yet. */
  get(league: string, key: string): IconChoice[] | undefined
  /** Fetches `key` in `league` unless it is cached or already on its way; resolves when its data is cached. */
  load(league: string, key: string): Promise<void>
}

export const MAX_ICON_REQUESTS_AT_ONCE = 2

/** The icons of resolved rows: unique valid urls, with the name of the first item that has each. */
export function iconsOfRows(rows: ReadonlyArray<{ icon?: string; name: string }>): IconChoice[] {
  const byUrl = new Map<string, IconChoice>()
  for (const r of rows) if (isIconUrl(r.icon) && !byUrl.has(r.icon)) byUrl.set(r.icon, { url: r.icon, name: r.name })
  return [...byUrl.values()]
}

/**
 * At most one request per `${league}|${key}` for the life of the loader (a failed one may be asked for again), at most
 * `MAX_ICON_REQUESTS_AT_ONCE` running at a time. A response is cached even when nobody is waiting for it any more.
 */
export function createItemIconLoader(resolve: IconResolver, maxAtOnce = MAX_ICON_REQUESTS_AT_ONCE): ItemIconLoader {
  const cache = new Map<string, IconChoice[]>()
  const inflight = new Map<string, Promise<void>>()
  const waiting: Array<() => void> = []
  let running = 0

  const pump = (): void => {
    while (running < maxAtOnce && waiting.length) {
      running++
      waiting.shift()!()
    }
  }

  return {
    get: (league, key) => cache.get(`${league}|${key}`),
    load(league, key) {
      const id = `${league}|${key}`
      if (cache.has(id)) return Promise.resolve()
      const pending = inflight.get(id)
      if (pending) return pending
      const p = new Promise<void>((done, fail) => {
        waiting.push(() => {
          resolve(league, key).then(
            (icons) => {
              cache.set(id, icons)
              done()
            },
            (e) => fail(e)
          ).finally(() => {
            running--
            inflight.delete(id)
            pump()
          })
        })
      })
      inflight.set(id, p)
      pump()
      return p
    }
  }
}
