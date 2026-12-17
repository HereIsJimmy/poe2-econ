/** Body of `POST /api/resolve` (web version): only built-in environments exist there, so it names one by id. */
export interface WebResolveBody {
  league: string
  /** Id of a built-in environment (`BUILTIN_ENVIRONMENTS`). */
  envId: string
  force?: boolean
}

/** The Worker rejects request bodies larger than this (the body is a league name, an id and a flag). */
export const MAX_RESOLVE_BODY_BYTES = 2 * 1024
