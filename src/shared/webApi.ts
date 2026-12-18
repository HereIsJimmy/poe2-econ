/**
 * Body of `POST /api/resolve` (web version). Only built-in sources exist there: it names a built-in environment by id,
 * or (with `items`) a user-made environment as a list of built-in item type keys.
 */
export interface WebResolveBody {
  league: string
  /** Id of a built-in environment (`BUILTIN_ENVIRONMENTS`); with `items`, the custom id (`env-...`) that labels the result. */
  envId: string
  force?: boolean
  /** Keys of built-in item types (`BUILTIN_ITEM_TYPES`), at most 40. The server builds the environment from them. */
  items?: string[]
}

/** The Worker rejects request bodies larger than this (a league name, an id, a flag and at most 40 short keys). */
export const MAX_RESOLVE_BODY_BYTES = 2 * 1024
