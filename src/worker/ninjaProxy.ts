import { DurableObject } from 'cloudflare:workers'
import { version } from '../../package.json'
import type { LeaguesResult, SourceKind } from '../shared/types'
import { ProxyCore, type GetSourcesResult } from './proxyCore'

/** NINJA_CONTACT is a secret and ALLOW_MISSING_CONTACT a local-only variable, so neither is in the generated `Env`. */
type ProxyEnv = Env & { NINJA_CONTACT?: string; ALLOW_MISSING_CONTACT?: string }

/**
 * The single global poe.ninja client of the web version (`idFromName('global')`). Every user shares its cache,
 * its ETags, its 15-minute force floor and its failure back-off, so poe.ninja sees one polite client. The logic
 * lives in ProxyCore.
 */
export class NinjaProxy extends DurableObject<ProxyEnv> {
  private readonly core: ProxyCore

  constructor(ctx: DurableObjectState, env: ProxyEnv) {
    super(ctx, env)
    this.core = new ProxyCore(ctx.storage, {
      version,
      contact: env.NINJA_CONTACT,
      allowMissingContact: env.ALLOW_MISSING_CONTACT === 'true'
    })
  }

  getLeagues(): Promise<LeaguesResult> {
    return this.core.getLeagues()
  }

  getSources(
    league: string,
    sources: Array<{ kind: SourceKind; type: string }>,
    force: boolean
  ): Promise<GetSourcesResult> {
    return this.core.getSources(league, sources, force)
  }
}
