import { overviewUrl } from '@shared/urls'
import { resolveEnvironment, sourceKey } from '@shared/resolve'
import { overviewValidator } from '@shared/validate'
import type { Environment, Overview, ResolvedEnvironment, SourceError } from '@shared/types'
import type { NinjaClient } from './ninja/client'

/** Fetches every source of `env` through the client and resolves the rows. */
export async function resolveEnvironmentData(
  client: NinjaClient,
  env: Environment,
  league: string,
  force: boolean
): Promise<ResolvedEnvironment> {
  const overviews: Record<string, Overview> = {}
  const failures: Record<string, string> = {}
  const warnings: SourceError[] = []
  let oldest = Infinity
  let stale = false

  await Promise.all(
    env.sources.map(async (source) => {
      const key = sourceKey(source)
      try {
        const res = await client.get<Overview>(overviewUrl(source.kind, league, source.type), {
          force,
          validate: overviewValidator(source.kind)
        })
        overviews[key] = res.body
        oldest = Math.min(oldest, res.fetchedAt)
        if (res.stale) {
          stale = true
          warnings.push({ source: key, message: `Showing cached data: ${res.error ?? 'refresh failed'}` })
        }
      } catch (e) {
        failures[key] = (e as Error).message
      }
    })
  )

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
