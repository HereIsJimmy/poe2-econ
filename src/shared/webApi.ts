import type { Environment } from './types'

/** Body of `POST /api/resolve` (web version). The server resolves the full environment definition it is sent. */
export interface WebResolveBody {
  league: string
  environment: Environment
  force?: boolean
}

/** The Worker rejects request bodies larger than this. */
export const MAX_RESOLVE_BODY_BYTES = 32 * 1024
