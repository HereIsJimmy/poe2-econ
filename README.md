# poe2-econ

A desktop app (Electron + Vue 3) that shows **Path of Exile 2** economy prices from [poe.ninja](https://poe.ninja)
grouped into **environments**: game mechanics such as Expedition. The idea is to know at a glance what is worth
looting while playing a given mechanic.

Per environment you get a sortable, filterable table with the icon, the price in your display currency
(exalted / divine / chaos), traded volume per hour (Currency Exchange items) or listing count (stash-priced items),
and a 7-day sparkline with its % change. Rows worth at least the **loot threshold** (in exalted) are highlighted as
`LOOT`; rows with too little volume/listings are dimmed as low confidence.

## Run it

Requirements: Node 20.19+ (developed on Node 24) and npm.

```sh
npm install
npm run dev        # development with HMR
npm run build      # production build into ./out
npm run start      # run the production build (electron-vite preview)
npm run typecheck  # vue-tsc (renderer) + tsc (main/preload/shared/tests)
npm test           # vitest (no network access)
```

Packaging/installers are not set up yet.

Test/debug environment variables:

- `POE2ECON_USER_DATA=<dir>`: use a throwaway user-data dir (settings, caches, environments file).
- `POE2ECON_SCREENSHOT=<file.png>`: once the first environment is rendered (or after 25 s), save a screenshot of the
  window to that path and quit.

## Layout

```
src/main      Electron main process: window, IPC, poe.ninja client (all HTTP lives here), settings, environments
src/preload   contextBridge -> window.api (typed by src/shared/ipc.ts)
src/renderer  Vue 3 + Pinia UI (never calls poe.ninja; it only loads item images)
src/shared    types, category catalog, built-in environments, pure resolve logic (used by main and renderer)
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
- There are no CORS headers, so **all HTTP happens in the main process**.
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

## Settings

Stored in `<userData>/settings.json` (on Windows `%APPDATA%\poe2-econ`).

| field             | default      | meaning                                                         |
| ----------------- | ------------ | --------------------------------------------------------------- |
| `league`          | `null`       | league id; `null` = first league returned (current challenge)   |
| `displayCurrency` | `"exalted"`  | `exalted`, `divine` or `chaos`                                  |
| `lootThreshold`   | `10`         | in `lootCurrency`; rows worth at least this are marked `LOOT`   |
| `lootCurrency`    | `"exalted"`  | `exalted`, `divine` or `chaos`; independent of `displayCurrency` |
| `minVolume`       | `1`          | primary currency traded per hour; exchange rows below are dimmed |
| `minListings`     | `5`          | stash rows with fewer listings are dimmed                       |
| `contact`         | `""`         | optional contact appended to the User-Agent                     |

## Environments

An environment is a named set of sources; each source is a poe.ninja category, optionally narrowed with matchers.
The built-in ones live in `src/shared/environments.ts` (currently Expedition). Add your own, or override a built-in
one, in `<userData>/environments.json`. The sidebar button **Edit environments.json** creates the file with a
commented example if it does not exist and opens it; **Reload** re-reads it. The file is a JSON array and may contain
`//` and `/* */` comments. Entries with the same `id` as a built-in override it; invalid entries are skipped with a
warning in the console.

```ts
interface Environment { id: string; name: string; description?: string; sources: EnvironmentSource[] }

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
