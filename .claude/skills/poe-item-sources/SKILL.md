---
name: poe-item-sources
description: Look up where a Path of Exile 2 item comes from (the poe.ninja tooltip "Source:" line, for example Rune of Renown -> Expedition > Verisium Remnants), filter items by source or crafting input (for example Expedition, Core Drop Pool, Masterwork Rune), and check that the built-in environments in src/shared/environments.ts (the Expedition runes, the Abyssal and Ritual Omens omen lists, ...) are still in sync with poe.ninja's item sources. Use when the user asks "where does item X come from", "what is the source of X", to refresh or check an environment's item lists against poe.ninja, or accepts the optional post-push item-source check (the prompt for it comes from a local hook, never automatically; ask the user first).
---

# poe-item-sources

Dev tooling for occasional manual runs. It reads poe.ninja's **internal** static item data (assets.poe.ninja `d/<hash>.json`:
`core` plus `bases-0..7`), never at app runtime. The live item lists come from the documented economy API.

```
node .claude/skills/poe-item-sources/scripts/item-sources.mjs [mode] [options]     (--help lists everything)
```

Modes: `--item "<name>"` (repeatable), `--category <Type>` / `--all-exchange` with `--source <top-level path>` and/or
`--via <text>`, `--check` (the default; `--check-expedition` is an alias), `--json`, `--league <id>`, `--max-age-days <n>`,
`--config <file>` (rules for `--check`). Needs Node 24+. Only `--check` reads `config.json`; lookups never depend on it.
Exit codes: 0 in sync, 1 drift, 2 error (an unexpected data layout, an invalid config, an environment that does not match a
rule, a check that would need more than 16 economy API calls), 3 stale or missing cache.

## Workflow

**a. Run the check** (or the lookup the user asked for) with the command above.

**b. Exit code 3, "stale cache"**: the hash map in `.cache/item-info.json` can no longer be trusted. The script says
stale when (1) there is no discovery, (2) the discovery is older than 7 days (`--max-age-days <n>`, 0 disables), (3) more
than 5% of the canary items have no source data, which means new game data was published after the cached hashes, or
(4) a data file now answers 403/404. The canary is, in check mode, the priced items of every rule category (Runes and
Ritual today) plus the rows of every coverage environment, and, for `--category` / `--all-exchange`, the Runes category.
It runs before the layout guard, so a stale cache is exit 3 and not a layout error. Old hash files normally stay online,
so the cache never notices a patch by itself: the age and canary checks are what catch it. Refresh it in the user's built-in browser, because poe.ninja HTML pages are NOT fetchable from
Node (Cloudflare bot challenge). Never fetch poe.ninja HTML from a script, and never retry or vary headers to get past a challenge.
1. `mcp__Claude_Browser__preview_start` with `url` = any economy page, e.g. `https://poe.ninja/poe2/economy/<league-slug>/runes`
   (slug example: `conquerorsofwraeclast`). Do not click the cookie banner; it is not needed.
2. Run `scripts/discover-item-info.js` with `mcp__Claude_Browser__javascript_tool` (`action: javascript_exec`, `text` = the
   file's contents). It returns a JSON string (or an `ERROR: ...` string: let the page finish loading and retry).
3. Save it: write the returned JSON to a scratch file and run
   `node .claude/skills/poe-item-sources/scripts/item-sources.mjs --save-discovery <file>` (or pipe it with `--save-discovery -`).
4. Re-run the check.

**c. Present the drift report and ASK before editing `src/shared/environments.ts`.** The check is driven by `config.json` (next to `SKILL.md`) and reported per environment:

- **`rules`**: `{ environment, category, mode, allowedSources }`. The environment's source for that category must carry
  the names the allowed sources imply, compared case-insensitively on the top-level path element of an item's source.
  `exclude`: `exclude.names` must equal the live items (the overview's `items`) that have source data but no allowed
  source. `include`: `include.names` must equal the live items that have an allowed source. Today: Expedition Runes
  (exclude; Expedition, Core Drop Pool), Abyssal Ritual omens (include; Abyss), Ritual Omens Ritual omens (exclude; Ritual).
  The mode follows the shape: a few items picked out of a mostly-foreign category use `include`; "most of the category"
  uses `exclude`, so a brand-new item shows up until the check flags it. Items without source data are only reported as
  info (never auto-included or excluded), names no longer listed by poe.ninja too. A rule whose environment, source or
  names list is missing exits 2, and so does a source whose matcher uses criteria the check cannot compare (for example an
  `include` with `imageRegex` next to `names`, or both include and exclude): those are structural errors, not drift.
- **Orphans and overlaps**: for a category used by more than one rule (Ritual: Abyssal include and Ritual Omens exclude),
  the check resolves every built-in environment that has that category over the live overview. A listed item with source
  data that no built-in environment shows is **orphan drift** (exit 1), and an exclude-rule ADD that no other environment
  would show is flagged "excluded here and not shown by any other environment" (a new omen from another mechanic would
  otherwise vanish from every environment). Items shown by several environments are info only: overlap can be legitimate.
- **`coverage`**: `{ environment, sources }`. Every exchange item with one of these top-level sources must be included by
  that environment (run through the project's real `resolveEnvironment`). Only Expedition is enabled. An Abyss entry
  would currently flag 4 Abyss lineage gems (Amanamu's Tithe, Kulemak's Dominion, Kurgal's Leash, Tecrod's Revenge), which
  are not in the Abyssal environment: add `{ "environment": "abyssal", "sources": ["Abyss"] }` if they should be.

Information-only lines are not drift. Whether a reported item belongs in the environment is the user's call. Omen sources
(checked 2026-12-17): 8 Abyss, 4 Expedition Sagas, the other 22 Ritual.

**d. When editing:** update the tests, fixtures and expected counts that mention the changed lists, run `npm run typecheck`
and `npm test`, check `/api/resolve` or the app if a preview server is running, then offer to commit on a branch.

**e. Policy:** internal poe.ninja data, used offline by hand only and never at runtime; tiny request volume (9 static files,
cached by hash, plus at most 16 economy API calls for the default check (the check refuses with exit 2 when the config
and built-in environments would need more; the hard ceiling for any run is 25), 2 at a time, no retries); descriptive User-Agent
`poe2-econ/<version> (dev tooling)`; the documented economy API is the supported surface and the only thing the app uses.

Notes: the script loads the project's TypeScript with Node's type stripping plus `scripts/ts-resolve.mjs` (no dependencies).
`--shared <dir>` points it at another copy of `src/shared`, which is how to simulate drift without editing the real file.
