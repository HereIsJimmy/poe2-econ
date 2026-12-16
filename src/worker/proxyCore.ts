import { findCategory } from '../shared/categories'
import { NinjaClient } from '../shared/ninja/client'
import { fetchSources, getLeaguesResult, type SourcesData } from '../shared/resolveService'
import { sourceKey } from '../shared/resolve'
import { slimOverview } from '../shared/slim'
import type { LeaguesResult, Overview, SourceKind } from '../shared/types'
import { userAgentFor } from '../shared/userAgent'
import { DoCacheStore, type KeyValueStorage } from './doCacheStore'

/** The web proxy is stricter than the desktop app: a forced refresh never reaches poe.ninja within 15 minutes. */
export const WEB_FORCE_FLOOR_MS = 15 * 60 * 1000
/** In-memory entries (raw overviews and their slim projections); storage stays the source of truth. */
export const MAX_MEMORY_ENTRIES = 40
export const MAX_SOURCES_PER_CALL = 25

export interface ProxyConfig {
  version: string
  /** NINJA_CONTACT; appended to the User-Agent. */
  contact?: string
  /** Local development only (`ALLOW_MISSING_CONTACT=true`): fetch without a contact instead of refusing. */
  allowMissingContact?: boolean
}

export interface ProxyDeps {
  fetchImpl?: typeof fetch
  now?: () => number
  log?: { warn(message: string): void; error(message: string): void }
}

export type GetSourcesResult = { unknownLeague: true } | { unknownLeague?: false; sources: SourcesData }

/**
 * The logic of the NinjaProxy Durable Object, free of Cloudflare imports so it can be tested. It owns the one
 * NinjaClient of the web version and never looks at user-supplied matchers: it only fetches whole categories.
 */
export class ProxyCore {
  private readonly client: NinjaClient
  private readonly slim = new Map<string, { raw: Overview; slim: Overview }>()
  private contactWarned = false

  constructor(
    storage: KeyValueStorage,
    private readonly config: ProxyConfig,
    private readonly deps: ProxyDeps = {}
  ) {
    this.client = new NinjaClient({
      store: new DoCacheStore(storage, (m) => this.log().warn(m)),
      userAgent: () => this.userAgent(),
      fetchImpl: deps.fetchImpl,
      now: deps.now,
      forceFloorMs: WEB_FORCE_FLOOR_MS,
      maxMemoryEntries: MAX_MEMORY_ENTRIES
    })
  }

  private log(): NonNullable<ProxyDeps['log']> {
    return this.deps.log ?? { warn: (m) => console.warn(m), error: (m) => console.error(m) }
  }

  /** Called before every upstream request; throwing refuses the request (cached data is still served). */
  private userAgent(): string {
    const contact = (this.config.contact ?? '').replace(/[^ -~]/g, '').trim()
    if (!contact) {
      if (!this.config.allowMissingContact) {
        if (!this.contactWarned) {
          this.contactWarned = true
          this.log().error('[ninja] NINJA_CONTACT is not configured: refusing to fetch from poe.ninja')
        }
        throw new Error('NINJA_CONTACT is not configured')
      }
      if (!this.contactWarned) {
        this.contactWarned = true
        this.log().warn('[ninja] NINJA_CONTACT is not set; fetching without a contact (ALLOW_MISSING_CONTACT)')
      }
    }
    return userAgentFor(this.config.version, contact, 'web app proxy')
  }

  getLeagues(): Promise<LeaguesResult> {
    return getLeaguesResult(this.client)
  }

  private project(info: { url: string; kind: SourceKind }, body: Overview): Overview {
    const hit = this.slim.get(info.url)
    if (hit && hit.raw === body) {
      this.slim.delete(info.url) // refresh the LRU position
      this.slim.set(info.url, hit)
      return hit.slim
    }
    const slim = slimOverview(info.kind, body)
    this.slim.delete(info.url)
    this.slim.set(info.url, { raw: body, slim })
    while (this.slim.size > MAX_MEMORY_ENTRIES) this.slim.delete(this.slim.keys().next().value as string)
    return slim
  }

  /**
   * The only data RPC the Worker needs: validates `league` against the league list cached here (an unknown league
   * never reaches poe.ninja), dedupes the sources and returns a slim overview (or an error) per `kind:type`.
   */
  async getSources(
    league: string,
    sources: ReadonlyArray<{ kind: SourceKind; type: string }>,
    force: boolean
  ): Promise<GetSourcesResult> {
    const { leagues } = await this.getLeagues()
    if (typeof league !== 'string' || !leagues.some((l) => l.id === league)) return { unknownLeague: true }

    const valid: Array<{ kind: SourceKind; type: string }> = []
    const out: SourcesData = {}
    for (const s of sources.slice(0, MAX_SOURCES_PER_CALL)) {
      if (s && findCategory(s.kind, s.type)) valid.push({ kind: s.kind, type: s.type })
      else if (s) out[sourceKey(s)] = { error: `Unknown category ${String(s.kind)}:${String(s.type)}` }
    }
    Object.assign(out, await fetchSources(this.client, league, valid, force === true, (info, body) => this.project(info, body)))
    return { sources: out }
  }
}
