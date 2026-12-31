# poe2-econ

A desktop app (Electron + Vue 3), also deployable as a web app on Cloudflare (see
[Web version (Cloudflare)](#web-version-cloudflare)), that shows **Path of Exile 2** economy prices from [poe.ninja](https://poe.ninja)
grouped into **environments**: game mechanics such as Expedition. The idea is to know at a glance what is worth
looting while playing a given mechanic. Naming: the app's interface calls the built-in groupings **categories**
(in the code, `environments.json` and the `environmentViews` setting they are *environments*), and calls the groupings
you make yourself in the sidebar form **Environments** (in the code and the settings, `customEnvironments`); both
show up in the same sidebar list. See [Reordering categories](#reordering-categories) and
[Your own environments](#your-own-environments).

Per environment you get a sortable, filterable table with the icon, the price in your display currency
(exalted / divine / chaos), traded volume per hour (Currency Exchange items) or listing count (stash-priced items),
and a 7-day sparkline with its % change. Rows worth at least the **loot threshold** (in the loot currency you pick) are
highlighted in gold; rows with too little volume/listings are dimmed as low confidence. Each row has **Wiki** and
**PoE2DB** buttons: the first searches the PoE2 wiki for the item (an exact title opens its page), the second its PoE2DB page (PoE2DB's search cannot
be prefilled); a " (Level N)" suffix is dropped from the name. On the web both open a new tab; on the desktop see below.
Pressing **R** (outside text fields) refreshes, same as the Refresh button.

### Link panel (desktop)

In the desktop app a plain left click on **Wiki** or **PoE2DB** shows that page in a panel on the right of the window,
next to the table (in the compact layout it takes the free space right of the table). The panel header has **Back**
(also Alt+Left or the mouse back button), **Open in browser** (the page being shown) and **Close** (also **Esc**).
Ctrl/Shift/Alt/Cmd+click or a middle click opens the system browser instead.

- The panel is a separate browser view with its own cookies (`persist:links`, kept between runs): the wiki's bot check
  is passed once and PoE2DB's consent choice is remembered, neither shares anything with the app itself.
- It only navigates within the wiki and PoE2DB. A link to any other site opens in the system browser, and only right
  after a click or key press in the panel. Permissions (camera, location, notifications...) and downloads are denied.
- It is hidden while Settings, the categories editor or the environment form is open, and closes when the app reloads.

## Run it

Requirements: Node 20.19+ (developed on Node 24) and npm.

```sh
npm install
npm run dev        # development with HMR
npm run build      # production build into ./out
npm run start      # run the production build (electron-vite preview)
npm run typecheck  # vue-tsc (renderer) + tsc (main/preload/shared/tests) + tsc (worker)
npm test           # vitest (no network access)
```

The web version has its own scripts (`dev:web`, `build:web`, `deploy:web`), see below.

Packaging/installers are not set up yet.

Test/debug environment variables:

- `POE2ECON_USER_DATA=<dir>`: use a throwaway user-data dir (settings, caches, environments file).
- `POE2ECON_SCREENSHOT=<file.png>`: once the first environment is rendered (or after 25 s), save a screenshot of the
  window to that path and quit.
- `POE2ECON_SMOKE_PANEL="wiki|Preserved Jawbone"` (with `POE2ECON_SCREENSHOT`): first open the link panel on that item
  (`wiki` or `poe2db`, then `|`, then the item name), wait for its page to load, and also save a screenshot of the
  panel to `<file>-panel.png`. The fallback timeout becomes 45 s.

## Layout

```
src/main      Electron main process: window, IPC, settings, environments, disk cache store (all poe.ninja HTTP lives here)
src/preload   contextBridge -> window.api (typed by src/shared/ipc.ts)
src/renderer  Vue 3 + Pinia UI (never calls poe.ninja; it only loads item images). src/renderer/src/api picks
              window.api (Electron) or the HTTP + localStorage adapter (web)
src/worker    Cloudflare Worker (/api/*, /icons/*) and the NinjaProxy Durable Object (web version)
src/shared    types, category catalog, built-in environments, pure resolve logic, the poe.ninja client
              (storage-agnostic), User-Agent and resolve service (used by main, worker and renderer)
tests         Vitest tests and API fixtures captured from the real API
```

## Data source and poe.ninja usage rules

Data comes from the poe.ninja PoE2 economy API, which is officially allowed for third-party use
(docs: <https://poe.ninja/docs/api>). Only these endpoints are used:

- `GET /poe2/api/economy/leagues`
- `GET /poe2/api/economy/exchange/current/overview?league={id}&type={type}` (stackables / Currency Exchange)
- `GET /poe2/api/economy/stash/current/item/overview?league={id}&type={type}` (uniques, tablets)

Rules the app follows (please keep them when changing the code):

- `league` is the league **id** (for example `Conquerors of Wraeclast`), never a slug; a slug silently returns no lines.
- There are no CORS headers, so **all HTTP happens in the main process** (desktop) or in the Durable Object (web);
  the browser never calls poe.ninja.
- Data refreshes about hourly and poe.ninja blocks clients that poll too fast. Responses are cached in memory and on
  disk (`<userData>/ninja-cache`) for 30 minutes (6 h for the league list). ETags are honoured (`If-None-Match`, 304).
  A manual refresh within 5 minutes of the last fetch is served from the cache. Requests are deduplicated per URL, at
  most 2 run concurrently, and a failed URL is not retried for 60 s. If the network fails, the stale cache is shown and
  flagged as stale.
- The User-Agent is `poe2-econ/<version> (personal desktop app)`, plus `; contact: <contact>` if you set a contact in
  Settings. Nothing personal is hardcoded.
- No other poe.ninja endpoint is used (no `/poe2/api/data/*`, no builds API, no price-history endpoint).

Value conversion: a value in currency X is `primaryValue * core.rates[X]`; for the primary currency (divine) the rate
is 1.

## Item icons

poe.ninja blocks cross-site requests to `assets.poe.ninja` (it is not a general-purpose CDN), so the item icons that its
exchange data points to (`https://assets.poe.ninja/poe2/items/<folder>/<name>.webp`, plus two built-in category icons)
cannot be hotlinked. The app mirrors them in R2 and rewrites the URLs only when rendering
(`src/shared/icons.ts`, `src/renderer/src/utils/iconSrc.ts`); settings, environments and the built-ins keep poe.ninja's
original URLs. Icons on `web.poecdn.com` (GGG) are loaded directly, as before.

The icons are served from `https://static.itsgmee.com/poe2-econ/icons/<key>`: the R2 custom domain of the **shared**
bucket `static` (also meant for other projects; ours live under the key prefix `poe2-econ/icons/`). That is edge-cached
and involves no Worker, so it costs no Worker requests. Both the web app and the desktop app load from there. The
Worker's `/icons/<key>` route is only a fallback: if an image from the CDN fails to load, the app tries
`/icons/<key>` once (the web version on its own origin, the desktop app on `PRODUCTION_ORIGIN`), and hides the image
only if that fails too.

```sh
node scripts/fetch-icons.mjs        # downloads the icons into r2-icons/ (gitignored); slow on purpose, resumable;
                                    # NINJA_CONTACT (env var or .dev.vars) adds "; contact: ..." to its User-Agent
node scripts/icons-bulk-list.mjs    # writes r2-icons/bulk.json (keys prefixed with poe2-econ/icons/, see --bucket-prefix)
                                    # and prints the upload command
npx wrangler r2 bulk put static --filename r2-icons/bulk.json --remote --content-type image/webp --cache-control "public, max-age=2592000" --concurrency 4
```

Uploading needs `npx wrangler login` and the R2 bucket `static` (`npx wrangler r2 bucket create static`) connected to
the custom domain `static.itsgmee.com` (dashboard: R2 > static > Settings > Custom Domains). The object key is
`poe2-econ/icons/` plus the icon's path (`poe2-econ/icons/poe2/items/stackablecurrency/currencyupgradetorare.webp`).

`npm run dev:web` uses a local R2 (the Cloudflare Vite plugin keeps it under the Vite root, `src/renderer/.wrangler/state`),
which starts empty. Seed it from the same file list (only the Worker fallback reads it; the dev app itself loads the
icons from the CDN) with:

```sh
npx wrangler r2 bulk put static --filename r2-icons/bulk.json --local --persist-to src/renderer/.wrangler/state --content-type image/webp --cache-control "public, max-age=2592000"
```

- The Worker fallback serves them at `GET`/`HEAD /icons/<key>` (`run_worker_first` includes `/icons/*`; the `ICONS`
  binding is in `wrangler.jsonc`, pointing at the bucket `static`) by reading the object `poe2-econ/icons/<key>`. Only
  keys shaped like `poe2/items/<folder>/<name>.webp` are looked up; everything else is a 404. Icons are cached for 30
  days, missing ones for 1 minute (so a freshly uploaded icon shows up quickly); a conditional request
  (`If-None-Match`) is answered by R2 itself with a 304, without reading the image. If R2 is unavailable the route
  answers 503 (not cached). The Worker also has its own hotlink guard: a request whose `Referer` is neither the app's own
  origin nor `http://localhost:*` / `http://127.0.0.1:*` gets a 403; a request without a `Referer` is served.
- Hotlink guard for the CDN: because the icons are poe.ninja's, other sites must not embed our copy. The custom domain
  has no Worker, so this is a Cloudflare WAF custom rule on the `itsgmee.com` zone (Security > WAF > Custom rules,
  action **Block**) with this expression. A request without a `Referer` is served (the desktop app loads from
  `file://`, which sends none), and so are the app's own origins and the local dev servers:

  ```
  (http.host eq "static.itsgmee.com" and http.referer ne "" and not starts_with(http.referer, "https://poe2-econ.itsgmee.com/") and not starts_with(http.referer, "https://poe2-econ.itsgmee.workers.dev/") and not starts_with(http.referer, "https://itsgmee.com/") and not starts_with(http.referer, "https://www.itsgmee.com/") and not starts_with(http.referer, "http://localhost:") and not starts_with(http.referer, "http://localhost/") and not starts_with(http.referer, "http://127.0.0.1:") and not starts_with(http.referer, "http://127.0.0.1/"))
  ```

  `matches` (regex) needs a paid plan, and a `*.itsgmee.com` wildcard or `contains ".itsgmee.com/"` could be spoofed by
  a path such as `https://evil.example/.itsgmee.com/` (a page can send its full URL as Referer), so every other
  `itsgmee.com` subdomain that should embed the icons gets its own `not starts_with(http.referer, "https://<sub>.itsgmee.com/")`
  line. The trailing `/` and `:` after `localhost` / `127.0.0.1` keep `http://localhost.evil.example/` out. The
  `Referer` is only a browser-side signal: it stops other sites from embedding the icons, not scripted downloads.
- **Deploy order:** upload the icons to `static` and connect the custom domain before the desktop build with this
  change is used (the web app and the desktop app then load from the CDN; until then the desktop falls back to the
  Worker on the deployed web app, which needs the new `ICONS` binding deployed, i.e. a merge to `main`).
- The CSP `img-src` of `src/renderer/index.html` lists `https://static.itsgmee.com`, `PRODUCTION_ORIGIN` and
  `https://web.poecdn.com`.
- New poe.ninja items show no icon (the image hides itself) until `fetch-icons.mjs` and the upload are run again; re-runs
  only download files that are missing.

## Settings

Stored in `<userData>/settings.json` (on Windows `%APPDATA%\poe2-econ`); in the web version, in localStorage
(`poe2-econ:settings`).

| field             | default      | meaning                                                         |
| ----------------- | ------------ | --------------------------------------------------------------- |
| `league`          | `null`       | league id; `null` = first league returned (current challenge)   |
| `displayCurrency` | `"exalted"`  | default for every environment: `exalted`, `divine` or `chaos`   |
| `lootThreshold`   | `10`         | default for every environment, in `lootCurrency`; rows worth at least this are highlighted |
| `lootCurrency`    | `"exalted"`  | default for every environment: `exalted`, `divine` or `chaos`; independent of `displayCurrency` |
| `environmentViews`| `{}`         | per-environment overrides of the three fields above, by environment id (only the values that differ are stored) |
| `minVolume`       | `1`          | primary currency traded per hour; exchange rows below are dimmed |
| `minListings`     | `5`          | stash rows with fewer listings are dimmed                       |
| `displayMode`     | `"normal"`   | `normal` or `compact`; global (not per category)                |
| `categoryOrder`   | `[]`         | ids of the sidebar entries in the order you dragged them to; entries not listed keep the default order after these (at most 300 unique ids of at most 100 characters) |
| `customEnvironments` | `[]`      | your own environments (see [Your own environments](#your-own-environments)); at most 50 |
| `contact`         | `""`         | optional contact appended to the User-Agent (desktop only)      |

The displayed currency and the loot filter (threshold and its currency) are **per environment**: changing them in the
top bar only affects the selected environment, which then shows a small `custom` marker. **Set to All categories**
makes the selected environment's values the default for every environment (including ones added later) and drops all
per-environment overrides. League, `minVolume`, `minListings` and `contact` are global. Settings saved before this
change load unchanged and become the defaults.

The density button (four horizontal lines) next to the Refresh and Settings icon buttons in the top bar toggles between
two display modes (`displayMode`, global: it does not change per category). **Normal** is the full layout. **Compact**
is a denser one: the sidebar shrinks to a column of category icons (the name and description are in the tooltip; a
category without an icon shows its first two letters); the League field, the sidebar footer's
Edit categories / Reload buttons (the footer keeps an icon-only `+` **New environment** button) and the item type label under each name are hidden; **Set to All categories** reads `All`; "updated ..." becomes a
short age followed by a clock icon (`5min.`, `1h 5min.`); and the table drops the Volume/h and Listings column and the
`+X%` next to each 7 days chart, with every column only as wide as its content. Settings stays available in both
modes; click the density button again to go back to Normal and reach Edit categories. Settings saved before this
option existed load as Normal.

## Environments

An environment is a named set of sources; each source is a poe.ninja category, optionally narrowed with matchers.
The built-in ones live in `src/shared/environments.ts` (Expedition, Currency, Fragments, Abyssal, Uncut Gems, Lineage Gems, Essences, Soul Cores & Idols, Ritual
Omens, Liquid Emotions, Catalysts, Forgemarks & Bloodmarks; Expedition runes and the Abyssal / Ritual Omens omen lists are
chosen by exact names from poe.ninja's item sources). Add your own, or override a built-in
one, in `<userData>/environments.json`. The sidebar button **Edit categories** opens an in-app editor (a textarea
with the JSON text, **Save**, and the warnings shown inline) with an **Open in external editor** button, and
**Reload** re-reads the file after an external edit. The file is created with a commented example the first time. It
is a JSON array and may contain `//` and `/* */` comments, a BOM and trailing commas. Entries with the same `id` as a
built-in override it; invalid entries are skipped with a warning. **The `environments.json` file and its editor are
desktop-only**: the web version shows only the built-in categories (your own *Environments*, below, work on both). The built-ins show poe.ninja's
category icons in the sidebar (Abyssal uses the Preserved Jawbone icon); a custom entry may set `"icon"` to an https
image URL on `web.poecdn.com` or to a poe.ninja item icon (`https://assets.poe.ninja/poe2/items/<folder>/<name>.webp`;
shown through the icon mirror, see *Item icons*); other URLs are rejected.

```ts
interface Environment { id: string; name: string; description?: string; icon?: string; sources: EnvironmentSource[] }

interface EnvironmentSource {
  kind: 'exchange' | 'stash'
  type: string            // poe.ninja category type, see below
  include?: ItemMatcher   // omitted = the whole category
  exclude?: ItemMatcher   // applied after include
}

// An item matches a matcher if ANY of its non-empty criteria match. Regexes are case-insensitive.
interface ItemMatcher {
  ids?: string[]          // exchange item id, or stash detailsId
  names?: string[]        // exact item names (case-insensitive)
  nameRegex?: string
  imageRegex?: string     // exchange item image URL, or stash icon URL
}
```

Example:

```json
[
  {
    "id": "my-breach",
    "name": "Breach (mine)",
    "description": "Catalysts plus the Breach fragments",
    "sources": [
      { "kind": "exchange", "type": "Breach" },
      {
        "kind": "exchange",
        "type": "Fragments",
        "include": { "nameRegex": "breach" },
        "exclude": { "names": ["Breachlord Sac"] }
      },
      { "kind": "stash", "type": "UniqueJewels", "include": { "ids": ["some-details-id"] } }
    ]
  }
]
```

Known `type` values (`src/shared/categories.ts`):

- exchange: `Currency`, `Fragments`, `Abyss`, `UncutGems`, `LineageSupportGems`, `Essences`, `SoulCores`, `Idols`,
  `Runes`, `Ritual` (omens), `Expedition`, `Delirium` (liquid emotions), `Breach` (catalysts), `Verisium`,
  `Forgemarks`
- stash: `UniqueWeapons`, `UniqueArmours`, `UniqueAccessories`, `UniqueFlasks`, `UniqueCharms`, `UniqueJewels`,
  `UniqueSanctumRelics`, `UniqueTablets`, `PrecursorTablets`

If one source fails to load, the others still render and the failure is listed in the error indicator.

## Reordering categories

Every entry of the sidebar (built-in categories, `environments.json` ones and your own environments), in Normal and
Compact mode, can be moved: **drag** it to a new place (press, move more than a few pixels, release; a gold line shows where it will land and the list scrolls near its
edges; Escape cancels), or focus it and press
**Alt+ArrowUp** / **Alt+ArrowDown** to move it one place (focus stays on it). The whole new order is saved as the global
`categoryOrder` setting, a list of ids. Entries whose id is not in the list (new ones) keep their default order after
the ordered ones, and ids in the list that no longer exist are ignored. A rejected save leaves the list as it was. The
first entry of the displayed order is the one selected at start.

## Your own environments

The sidebar's **New environment** button (a `+` in Compact mode, on desktop and on the web) opens a form that groups
**item types** of the existing categories into an environment of your own, without writing JSON:

- **Name** (required, at most 60 characters) and **Description** (optional, at most 200).
- **Item types**: every built-in category's sources, grouped by category with its icon, as checkboxes (for example
  *Runes* and *Omens* under Expedition; *Omens* under Abyssal is only the Abyss omens, under Ritual Omens only the Ritual
  ones, exactly as in that category), a filter box and a selected count. Pick at least one. Item types come from the
  existing categories only: you cannot write matchers or pick individual items here (use `environments.json` on desktop
  for that). When two selected item types read the same poe.ninja category, an item is listed once.
- **Icon**: the 12 category icons, then the icons of the items in the selected item types (loaded through the normal
  data path, so it needs the league prices; they load a moment after you pick types). Until you click one, the icon of
  the first selected item type's category is used. Only `https` images on `assets.poe.ninja` and `web.poecdn.com` are
  accepted.
- **Save**, **Cancel** (or Escape) and, when editing, **Delete** (asks "Delete this environment? This cannot be
  undone."). Deleting also removes the environment's per-category view override and its place in `categoryOrder`.

An environment of yours looks like a category in the sidebar and has a small pencil (**Edit environment**) at the
top-right of its entry (on its icon in Compact mode), shown on hover or focus. It is stored in the `customEnvironments`
setting: in `<userData>/settings.json` on desktop and in the browser's localStorage on the web, so on the web it lives in
that browser only. Each entry is `{ id, name, description?, icon?, items }` where `id` is `env-` plus lowercase letters,
digits and hyphens, and `items` are item type keys of the form `<built-in category id>:<poe.ninja type>` (for example
`abyssal:Ritual`; the list is `BUILTIN_ITEM_TYPES` in `src/shared/environments.ts`). Saved entries that are invalid are
dropped one by one when settings load (keys of the wrong shape are dropped, an entry left with none goes; an over-long
name or description is truncated), and an invalid icon is dropped from its entry. Item keys of the right shape are kept
even when this build no longer has that item type (a renamed or removed one), so an update never deletes your
environment: such keys are ignored when loading data, the form lists them as "N item types no longer available" with a
**Remove** link, and an environment with none left shows an error asking you to pick new ones.

On the web the server only ever accepts built-in item type keys: your environment is sent as `items` (see
`POST /api/resolve` below) and the Worker builds it from the built-in sources, so no matcher from the browser can reach it.

## Tooling

`.claude/skills/poe-item-sources/` is a Claude Code project skill (dev tooling, never used by the app at runtime). It
looks up poe.ninja's item "Source:" data (for example Rune of Renown comes from Expedition > Verisium Remnants),
filters items by source or crafting input, and checks that the built-in environments are still in sync (the rules in the
skill's `config.json`: Expedition runes, Abyssal and Ritual Omens omens, plus Expedition coverage):
`node .claude/skills/poe-item-sources/scripts/item-sources.mjs` (needs Node 24+: it loads the project's TypeScript with
Node's built-in type stripping). See its `SKILL.md` for the workflow (including how the
data is discovered through the built-in browser).

## Web version (Cloudflare)

The same Vue renderer also runs as a web app on Cloudflare's free plan. The web version shows the built-in
categories and the environments you make in the form (stored in the browser's localStorage with the other settings);
`environments.json` and its editor are desktop-only.

```
browser ── static assets (dist-web, free) ───────────────┐
   │                                                     │ one Worker
   └── /api/leagues, /api/resolve ──> Worker ──getSources──> NinjaProxy Durable Object ──> poe.ninja
                                      (routing, rate limit, (single global instance: NinjaClient +
                                       matching, rows)       DO storage cache, whole categories only)
```

- **Static assets**: `npm run build:web` builds the renderer into `dist-web/`; the Worker serves it as a SPA and only
  runs first for `/api/*` (static asset requests are free).
- **Worker** (`src/worker/index.ts`, routing in `src/worker/api.ts`): `GET /api/leagues` and
  `POST /api/resolve` with `{ league, envId, force?, items? }` (body at most 2 KB; the 18 built-in item type keys together
  with the longest id and a long league name are well below it). Without `items`, `envId` must be the id of a built-in
  environment (`src/shared/environments.ts`): an unknown id is a 404. With `items` (a user-made environment), `items` is
  1 to 40 unique item type keys of `BUILTIN_ITEM_TYPES` and `envId` is only the label of the result, so it must look
  like a custom id (`env-...`); an unknown or repeated key, a non-array, more than 40 keys or a bad id is a 400. The
  environment is built server-side from the built-in sources of those keys, exactly as a built-in category would
  resolve them. Any other property in the body (such as an environment definition or matchers) is a 400. All of this is
  checked before any Durable Object call. The `league` must be one poe.ninja lists (checked against the Worker's
  league cache). Cross-origin requests are rejected, and answers are JSON with `cache-control: no-store`. A resolve
  makes **exactly one** Durable Object data call (`getSources`); the leagues list is cached in the Worker for 5
  minutes, so most `/api/leagues` calls do not reach the Durable Object at all.
- **Matching runs in the Worker, never in the Durable Object.** The Durable Object only receives `{ kind, type }`
  pairs and returns a slim projection of each whole overview (only the fields resolve reads); the Worker applies the
  environment's `include`/`exclude` matchers and builds the rows, so the single global Durable Object never executes
  environment logic.
- **NinjaProxy Durable Object** (`src/worker/ninjaProxy.ts`, logic in `src/worker/proxyCore.ts`): one global
  instance (`idFromName('global')`) that owns the same `NinjaClient` the desktop app uses (TTL, ETags, back-off,
  in-flight dedupe), backed by the Durable Object's storage. It validates the league against its own cached league
  list. Differences from the desktop app: the force floor is **15 minutes** (a URL fetched in the last 15 minutes is
  never fetched again, whoever sends `force: true`), and it caches only the **slim projection** of each overview (the
  client's `transform` runs before anything reaches memory or storage). Memory is capped at 160 entries (24
  categories x 6 leagues + the league list = 145 URLs); one league's 24 categories are about 612 KB of slim JSON
  (measured), so the whole working set is roughly 4 MB of JSON, on the order of 10 MB as JS objects, far below a
  Durable Object's 128 MB. Storage keys carry a version prefix (`v2:`), so rows written by an older format are never
  read. A 304 revalidation only rewrites a small metadata row (`v2:meta:<url>`), not the body (`v2:body:<url>`); the
  body row repeats the etag so a meta/body pair that does not belong together is treated as missing.
- A web response carries at most 500 rows (the most valuable ones) and 7-day sparklines for the top 250, so an
  environment with every category stays within the Worker's 10 ms CPU budget. Whenever sparklines or rows are dropped
  the response says so (a notice under the table), and it includes the per-category totals counted before the cut so
  the category chips show real numbers. The desktop app is never capped.

Why this shape: the free plan gives 10 ms CPU per Worker request and 100k requests/day; the Cache API is only
documented to work on custom domains, not `*.workers.dev`, so it cannot be relied on; and poe.ninja asks distributed
apps to go through their own backend, so all users must share **one** polite client with one cache. A single
SQLite-backed Durable Object (the only kind on the free plan, `new_sqlite_classes` migration) gives exactly that.

Measured locally in Node for an environment with all 24 categories (about 1450 rows, 612 KB of slim data from the
Durable Object): Worker-side cost (deserialize + resolve + serialize) is about 6.5 ms cold and 3.9 ms warm; a typical
5-source environment such as Expedition costs about 2 ms cold and 0.4 ms warm.

### Rate limiting

Each client (by `CF-Connecting-IP`) may make 30 `/api/resolve` and 60 `/api/leagues` requests per minute; beyond that
the Worker answers `429` with `Retry-After`. IPv6 clients are keyed by their /64 prefix (IPv4 by the full address).
A `league` that poe.ninja does not list (checked against the Worker's 5-minute league cache) is rejected before any
Durable Object data call, so garbage leagues do not use up Durable Object quota. This is a **best-effort per-isolate limiter** (kept in the memory of one
Worker isolate): every isolate and Cloudflare location counts on its own and a recycled isolate forgets its counters.
The Cloudflare Workers Rate Limiting binding (`ratelimits` in the wrangler config) was considered, but its
documentation does not say it is available on the Free plan, and it is per-location and approximate as well. The real
protection of poe.ninja is the Durable Object cache and force floor, not this limiter.

### Local development

```sh
cp .dev.vars.example .dev.vars   # then edit it (gitignored)
npm run dev:web                  # Vite + the Worker and Durable Object in workerd, with HMR, on http://localhost:5180
```

`.dev.vars` needs either `NINJA_CONTACT=<your contact>` or, for local work only, `ALLOW_MISSING_CONTACT=true`.
`npm run build:web` only builds the renderer; wrangler bundles the Worker. After changing `wrangler.jsonc`, run
`npm run cf-typegen` to refresh `worker-configuration.d.ts` (committed; generate it without a `.dev.vars` present so
local variables do not leak into it).

### The poe.ninja contact is a secret

The User-Agent sent to poe.ninja is `poe2-econ/<version> (web app proxy); contact: <NINJA_CONTACT>`. Set
`NINJA_CONTACT` as a **secret** (`npx wrangler secret put NINJA_CONTACT`, or a secret in the dashboard), never in
`wrangler.jsonc`:

- Secrets survive deploys. A plain dashboard variable would be overwritten by the next `wrangler deploy`, because
  Wrangler treats the config file as the source of truth (`keep_vars: true` is set in `wrangler.jsonc` to keep
  dashboard variables, but a secret is still the right place).
- If `NINJA_CONTACT` is empty, the Durable Object **refuses to fetch from poe.ninja** with the error
  "NINJA_CONTACT is not configured" (logged once) instead of silently sending an anonymous User-Agent. Data that is
  already cached is still served. Placeholder contacts count as missing: `you@example.com`, and anything on
  `example.com`/`example.org`/`example.net` or ending in `.example`, `.test` or `.invalid`. Only
  `ALLOW_MISSING_CONTACT=true` (put it in `.dev.vars`, never in production) turns the refusal into a warning, for local
  development. It is only honored when there is no usable contact, and every Durable Object construction logs an
  error saying so, so it cannot go unnoticed in production.
- The contact is server configuration, so the Settings panel does not show it on the web.

### Deploy, option A: from your machine (do this first)

```sh
npx wrangler login
npx wrangler secret put NINJA_CONTACT   # e-mail, Discord or site; appended to the poe.ninja User-Agent
npm run deploy:web                      # build:web + wrangler deploy
```

The very first deploy must be `wrangler deploy` (it creates the Worker, applies the `v1` Durable Object migration
and creates the namespace). Cloudflare's docs say pending Durable Object migrations are applied with
`wrangler deploy`, not by uploading a version, so do not rely on a Git-triggered build or `wrangler versions upload`
for the first one. If `wrangler secret put` complains that the Worker does not exist yet, deploy once and then set the
secret.

### Deploy, option B: Workers Builds (Git integration)

Connect the GitHub repository `HereIsJimmy/poe2-econ` to the Worker `poe2-econ` in the Cloudflare dashboard
(Workers & Pages, Settings, Builds), **after** the first deploy of option A:

- Root directory: `/`
- Build command: `npm run build:web`
- Deploy command: `npx wrangler deploy`
- Build variable: `ELECTRON_SKIP_BINARY_DOWNLOAD=1` (the repo depends on Electron; the build does not need its binary)
- Production branch: `main`. Pushes to `main` deploy to production.
- **Non-production branches: turn off preview builds** (Settings, Build, Branch control, "Enable Preview Builds").
  Cloudflare's docs say version URLs (`wrangler versions upload`) are not generated for Workers that implement a
  Durable Object, and that pending Durable Object migrations are applied by `wrangler deploy`. The newer Worker
  Previews (`npx wrangler preview`, which Workers Builds runs by default for other branches) do work with Durable
  Objects, but each Preview gets its own Durable Object namespace and does not inherit production secrets: it would be
  a second, separate poe.ninja client without `NINJA_CONTACT` (so it would refuse to fetch). If you want previews
  anyway, give each Preview its own `NINJA_CONTACT` secret, and remember that every Preview is another client for
  poe.ninja.
