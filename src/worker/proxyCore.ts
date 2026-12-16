import { findCategory } from '../shared/categories'
import { NinjaClient } from '../shared/ninja/client'
import { fetchSources, getLeaguesResult, type SourcesData } from '../shared/resolveService'
import { sourceKey } from '../shared/resolve'
import { slimOverview } from '../shared/slim'
import type { LeaguesResult, SourceKind } from '../shared/types'
import { userAgentFor } from '../shared/userAgent'
import { DoCacheStore, type KeyValueStorage } from './doCacheStore'

/** The web proxy is stricter than the desktop app: a forced refresh never reaches poe.ninja within 15 minutes. */
export const WEB_FORCE_FLOOR_MS = 15 * 60 * 1000
/**
 * In-memory entries; storage stays the source of truth. Sized for the whole working set: 24 categories x 6 leagues
 * + the league list = 145 URLs. Only slim bodies are ever kept (see `slimOverview`): one league's 24 categories are
 * about 612 KB of JSON (measured), so all 6 leagues are roughly 3.7 MB of JSON, on the order of 10 MB as JS objects,
 * far below a Durable Object's 128 MB.
 */
export const MAX_MEMORY_ENTRIES = 160
export const MAX_SOURCES_PER_CALL = 25

export interface ProxyConfig {
  version: string
  /** NINJA_CONTACT; appended to the User-Agent. */
  contact?: string
  /**
   * Local development only (`ALLOW_MISSING_CONTACT=true`): fetch without a contact instead of refusing. Only
   * honored when there is no usable contact (a set contact always wins).
   */
  allowMissingContact?: boolean
}

const PLACEHOLDER_DOMAINS = ['example.com', 'example.org', 'example.net']
const PLACEHOLDER_SUFFIXES = ['.example', '.test', '.invalid']

/** `you@example.com` and friends: the contact of `.dev.vars.example`, not a person poe.ninja can reach. */
export function isPlaceholderContact(contact: string): boolean {
  const text = contact.trim().toLowerCase()
  if (text === 'you@example.com') return true
  for (const token of text.split(/[\s,;<>()]+/)) {
    if (!token) continue
    // user@host, scheme://host/path or a bare host
    const host = token.replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/^.*@/, '').split(/[/?#:]/)[0].replace(/\.$/, '')
    if (!host.includes('.')) continue
    if (PLACEHOLDER_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`))) return true
    if (PLACEHOLDER_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true
  }
  return false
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
    if (!this.usableContact() && config.allowMissingContact)
      this.log().error(
        '[ninja] ALLOW_MISSING_CONTACT is honored: NINJA_CONTACT is missing or a placeholder and poe.ninja will see an anonymous User-Agent. Never use this in production.'
      )
  }

  /** The sanitized contact, or '' when it is empty or a placeholder (both count as missing). */
  private usableContact(): string {
    const contact = (this.config.contact ?? '').replace(/[^ -~]/g, '').trim()
    return contact && !isPlaceholderContact(contact) ? contact : ''
  }

  private log(): NonNullable<ProxyDeps['log']> {
    return this.deps.log ?? { warn: (m) => console.warn(m), error: (m) => console.error(m) }
  }

  /** Called before every upstream request; throwing refuses the request (cached data is still served). */
  private userAgent(): string {
    const contact = this.usableContact()
    if (!contact) {
      if (!this.config.allowMissingContact) {
        if (!this.contactWarned) {
          this.contactWarned = true
          this.log().error('[ninja] NINJA_CONTACT is not configured (empty or a placeholder): refusing to fetch from poe.ninja')
        }
        throw new Error('NINJA_CONTACT is not configured (empty or a placeholder)')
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
    // The client caches only the slim projection: memory and DO storage never hold a raw overview.
    Object.assign(out, await fetchSources(this.client, league, valid, force === true, slimOverview))
    return { sources: out }
  }
}
