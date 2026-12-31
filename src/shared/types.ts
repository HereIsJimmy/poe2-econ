// ---- poe.ninja API DTOs (only the fields the app uses) ----

export interface League {
  id: string
  name: string
}

export interface Sparkline {
  /** Cumulative % change vs. 7 days ago, one entry per day; null = no data. */
  data: (number | null)[]
  totalChange: number | null
}

export interface CoreItem {
  id: string
  name: string
  image: string
  category: string
  detailsId: string
}

/** Pricing context of an overview: every primaryValue is expressed in `primary`. */
export interface Core {
  primary: string
  secondary: string
  /** value in X = primaryValue * rates[X]; the rate of `primary` itself is implicit (1). */
  rates: Record<string, number>
  items: CoreItem[]
}

export interface ExchangeLine {
  id: string
  primaryValue: number
  volumePrimaryValue?: number
  maxVolumeCurrency?: string
  maxVolumeRate?: number
  /** lowercase "sparkline" on this endpoint */
  sparkline?: Sparkline
}

export interface ExchangeItem {
  id: string
  name: string
  image: string
  category: string
  detailsId: string
}

export interface ExchangeOverview {
  core: Core
  lines: ExchangeLine[]
  items: ExchangeItem[]
}

export interface StashLine {
  id: number
  itemId?: string
  detailsId: string
  name: string
  baseType?: string
  variant?: string
  category?: string
  primaryValue: number
  listingCount?: number
  corrupted?: boolean
  icon: string
  /** capital L on this endpoint */
  sparkLine?: Sparkline
  [extra: string]: unknown
}

export interface StashOverview {
  core: Core
  lines: StashLine[]
}

export type Overview = ExchangeOverview | StashOverview

// ---- Settings ----

export type DisplayCurrency = 'exalted' | 'divine' | 'chaos'

/** How the UI is laid out: `compact` shrinks the sidebar and drops secondary columns and controls. */
export type DisplayMode = 'normal' | 'compact'

/** The settings that can differ per environment: the displayed currency and the loot filter. */
export interface ViewSettings {
  displayCurrency: DisplayCurrency
  /** In `lootCurrency`. Rows worth at least this much are highlighted as LOOT. */
  lootThreshold: number
  /** Currency the loot threshold is expressed in (independent of the display currency). */
  lootCurrency: DisplayCurrency
}

export interface Settings extends ViewSettings {
  /** League id; null = use the first league returned by poe.ninja (current challenge league). */
  league: string | null
  /**
   * `displayCurrency`, `lootThreshold` and `lootCurrency` above are the defaults for every environment; an
   * environment listed here (by id) overrides the fields it names. Only values that differ from the defaults are stored.
   */
  environmentViews: Record<string, Partial<ViewSettings>>
  /** In primary currency per hour; exchange rows below are dimmed as low confidence. */
  minVolume: number
  /** Stash rows with fewer listings are dimmed as low confidence. */
  minListings: number
  /** Layout of the UI. Global: it does not change per category. */
  displayMode: DisplayMode
  /** Ids of the sidebar entries in the order the user dragged them to; ids not listed keep the default order after these. */
  categoryOrder: string[]
  /** The user's own groupings of built-in item types (shown as Environments in the UI, as categories in the sidebar). */
  customEnvironments: CustomEnvironment[]
  /** Optional contact appended to the User-Agent sent to poe.ninja. */
  contact: string
}

// ---- Environments ----

/** A user-made grouping (the UI's "Environment"): a set of built-in item types, referenced by `ItemType.key`. */
export interface CustomEnvironment {
  /** `env-` + lowercase letters, digits and hyphens. */
  id: string
  name: string
  description?: string
  /** An icon URL that passes `isIconUrl` (an https URL on web.poecdn.com or a poe.ninja item icon). */
  icon?: string
  /** Keys of `BUILTIN_ITEM_TYPES` (`<built-in category id>:<poe.ninja type>`). */
  items: string[]
}

export type SourceKind = 'exchange' | 'stash'

/** Regexes are case-insensitive. An item matches if ANY of the non-empty criteria match. */
export interface ItemMatcher {
  /** Exchange item id, or stash detailsId. */
  ids?: string[]
  /** Exact item names (case-insensitive). */
  names?: string[]
  nameRegex?: string
  /** Matched against the exchange item image URL or the stash icon URL. */
  imageRegex?: string
}

export interface EnvironmentSource {
  kind: SourceKind
  /** poe.ninja category type, e.g. "Expedition" or "UniqueWeapons". */
  type: string
  /** No include = the whole category. */
  include?: ItemMatcher
  /** Applied after include. */
  exclude?: ItemMatcher
}

export interface Environment {
  id: string
  name: string
  description?: string
  /** Image URL shown next to the name in the sidebar (an https URL on web.poecdn.com, or a poe.ninja item icon that the icon mirror serves; see `isIconUrl`). */
  icon?: string
  sources: EnvironmentSource[]
  /** Set only on environments made from a user's `CustomEnvironment` (editable in the UI); never on built-ins or environments.json entries. */
  custom?: true
}

// ---- Resolved data ----

export interface Row {
  /** kind:type:id */
  key: string
  kind: SourceKind
  sourceType: string
  categoryLabel: string
  id: string
  detailsId: string
  name: string
  baseType?: string
  variant?: string
  corrupted?: boolean
  icon: string
  /** In core.primary. */
  valuePrimary: number
  /** Traded per hour, in core.primary (exchange only). */
  volumePrimary?: number
  /** Stash only. */
  listingCount?: number
  change7d?: number
  sparkline?: (number | null)[]
}

export interface SourceError {
  /** kind:type */
  source: string
  message: string
}

export interface ResolveResult {
  core: Core | null
  rows: Row[]
  errors: SourceError[]
}

export interface ResolvedEnvironment {
  envId: string
  league: string
  core: Core | null
  rows: Row[]
  /** ISO timestamp of the oldest source fetch; null when every source failed. */
  fetchedAt: string | null
  /** True when any source was served from a stale cache after a failed refresh. */
  stale: boolean
  errors: SourceError[]
  /** Web version only: rows per category label counted before the response was capped (see capResolved). */
  categoryTotals?: Record<string, number>
}

export interface ResolveRequest {
  envId: string
  league: string
  force: boolean
  /**
   * A custom environment: keys of built-in item types (`BUILTIN_ITEM_TYPES`). `envId` is then only the label of the
   * result (it must look like a custom id) and the environment is built from these keys alone.
   */
  items?: string[]
}

export interface LeaguesResult {
  leagues: League[]
  fetchedAt: string
  stale: boolean
  error?: string
}

export interface OpenEnvironmentsResult {
  path: string
  error?: string
}

export interface EnvironmentsResult {
  environments: Environment[]
  /** Problems found while reading environments.json (invalid entries, duplicate ids, bad JSON). */
  warnings: string[]
}

// ---- Link panel (desktop only: Wiki / PoE2DB shown next to the table) ----

export type LinkSite = 'wiki' | 'poe2db'

export interface LinkPanelRequest {
  site: LinkSite
  name: string
}

/** The panel body as measured by the renderer, in CSS px relative to the window's content area. */
export interface LinkPanelRect {
  x: number
  y: number
  width: number
  height: number
}

export interface LinkPanelState {
  open: boolean
  site?: LinkSite
  url?: string
  title?: string
  loading?: boolean
  canGoBack?: boolean
}
