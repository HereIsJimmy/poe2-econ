import { leaguesUrl, overviewUrl } from './urls'
import { resolveEnvironment, sourceKey } from './resolve'
import { isLeagues, overviewValidator } from './validate'
import type {
  Environment,
  League,
  LeaguesResult,
  Overview,
  ResolvedEnvironment,
  SourceError,
  SourceKind
} from './types'
import type { NinjaClient } from './ninja/client'

/** What fetching one source produced: a body (possibly stale), or only an error. */
export interface SourceData {
  body?: Overview
  /** Epoch ms of the last successful fetch or revalidation of `body`. */
  fetchedAt?: number
  /** The body is a cached one served after a failed refresh; `error` says why. */
  stale?: boolean
  error?: string
}

/** Per source key (`kind:type`). */
export type SourcesData = Record<string, SourceData>

/**
 * Fetches every distinct source through the client. `transform` replaces each validated body before the client
 * caches it (the Durable Object uses it to keep only slim overviews). Never throws for a failed source: that
 * source just has an `error`.
 */
export async function fetchSources(
  client: NinjaClient,
  league: string,
  sources: ReadonlyArray<{ kind: SourceKind; type: string }>,
  force: boolean,
  transform?: (kind: SourceKind, body: Overview) => Overview
): Promise<SourcesData> {
  const distinct = new Map<string, { kind: SourceKind; type: string }>()
  for (const s of sources) distinct.set(sourceKey(s), s)
  const out: SourcesData = {}
  await Promise.all(
    [...distinct].map(async ([key, source]) => {
      const url = overviewUrl(source.kind, league, source.type)
      try {
        const res = await client.get<Overview>(url, {
          force,
          validate: overviewValidator(source.kind),
          transform: transform ? (body) => transform(source.kind, body as Overview) : undefined
        })
        const data: SourceData = { body: res.body, fetchedAt: res.fetchedAt }
        if (res.stale) {
          data.stale = true
          data.error = res.error ?? 'refresh failed'
        }
        out[key] = data
      } catch (e) {
        out[key] = { error: (e as Error).message }
      }
    })
  )
  return out
}

/** Pure: resolves the rows of `env` from the fetched sources (all user-controlled matching happens here). */
export function buildResolved(env: Environment, league: string, data: SourcesData): ResolvedEnvironment {
  const overviews: Record<string, Overview> = {}
  const failures: Record<string, string> = {}
  const warnings: SourceError[] = []
  let oldest = Infinity
  let stale = false

  for (const source of env.sources) {
    const key = sourceKey(source)
    if (key in overviews || key in failures) continue // the same type listed twice: handled once
    const d = data[key]
    if (d?.body) {
      overviews[key] = d.body
      if (d.fetchedAt !== undefined) oldest = Math.min(oldest, d.fetchedAt)
      if (d.stale) {
        stale = true
        warnings.push({ source: key, message: `Showing cached data: ${d.error ?? 'refresh failed'}` })
      }
    } else {
      failures[key] = d?.error ?? 'No data available for this source'
    }
  }

  let resolved: ReturnType<typeof resolveEnvironment>
  try {
    resolved = resolveEnvironment(env, overviews, failures)
  } catch (e) {
    resolved = { core: null, rows: [], errors: [{ source: env.id, message: (e as Error).message }] }
  }
  const { core, rows, errors } = resolved
  return {
    envId: env.id,
    league,
    core,
    rows,
    fetchedAt: Number.isFinite(oldest) ? new Date(oldest).toISOString() : null,
    stale,
    errors: [...errors, ...warnings]
  }
}

/** Fetches every source of `env` through the client and resolves the rows (the desktop app, in-process). */
export async function resolveEnvironmentData(
  client: NinjaClient,
  env: Environment,
  league: string,
  force: boolean
): Promise<ResolvedEnvironment> {
  return buildResolved(env, league, await fetchSources(client, league, env.sources, force))
}

/** The poe.ninja league list in the shape the app uses. */
export async function getLeaguesResult(client: NinjaClient): Promise<LeaguesResult> {
  const res = await client.get<League[]>(leaguesUrl(), { validate: isLeagues })
  const leagues = Array.isArray(res.body)
    ? res.body.filter((l) => l && typeof l.id === 'string').map((l) => ({ id: l.id, name: l.name ?? l.id }))
    : []
  return { leagues, fetchedAt: new Date(res.fetchedAt).toISOString(), stale: res.stale, error: res.error }
}
