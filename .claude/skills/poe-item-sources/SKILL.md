---
name: poe-item-sources
description: Look up where a Path of Exile 2 item comes from (the poe.ninja tooltip "Source:" line, for example Rune of Renown -> Expedition > Verisium Remnants), filter items by source or crafting input (for example Expedition, Core Drop Pool, Masterwork Rune), and check that the built-in Expedition environment in src/shared/environments.ts is still in sync with poe.ninja's item sources. Use when the user asks "where does item X come from", "what is the source of X", to refresh or check the Expedition (or another) environment's item lists against poe.ninja, or accepts the optional post-push item-source check (the prompt for it comes from a local hook, never automatically; ask the user first).
---

# poe-item-sources

Dev tooling for occasional manual runs. It reads poe.ninja's **internal** static item data (assets.poe.ninja `d/<hash>.json`:
`core` plus `bases-0..7`), never at app runtime. The live item lists come from the documented economy API.

```
node .claude/skills/poe-item-sources/scripts/item-sources.mjs [mode] [options]     (--help lists everything)
```

Modes: `--item "<name>"` (repeatable), `--category <Type>` / `--all-exchange` with `--source <top-level path>` and/or
`--via <text>`, `--check-expedition` (the default), `--json`, `--league <id>`, `--max-age-days <n>`. Needs Node 24+.
Exit codes: 0 in sync, 1 drift, 2 error (including an unexpected data layout), 3 stale or missing cache.

## Workflow

**a. Run the check** (or the lookup the user asked for) with the command above.

**b. Exit code 3, "stale cache"**: the hash map in `.cache/item-info.json` can no longer be trusted. The script says
stale when (1) there is no discovery, (2) the discovery is older than 7 days (`--max-age-days <n>`, 0 disables), (3) more than 5%
of the live Runes (and, for the Expedition check, of the items the environment shows) have no source data, which means
new game data was published after the cached hashes, or (4) a data file now answers 403/404. Old hash files normally
stay online, so the cache never notices a patch by itself: the age and coverage checks are what catch it. Refresh it in the user's built-in browser, because poe.ninja HTML pages are NOT fetchable from
Node (Cloudflare bot challenge). Never fetch poe.ninja HTML from a script, and never retry or vary headers to get past a challenge.
1. `mcp__Claude_Browser__preview_start` with `url` = any economy page, e.g. `https://poe.ninja/poe2/economy/<league-slug>/runes`
   (slug example: `conquerorsofwraeclast`). Do not click the cookie banner; it is not needed.
2. Run `scripts/discover-item-info.js` with `mcp__Claude_Browser__javascript_tool` (`action: javascript_exec`, `text` = the
   file's contents). It returns a JSON string (or an `ERROR: ...` string: let the page finish loading and retry).
3. Save it: write the returned JSON to a scratch file and run
   `node .claude/skills/poe-item-sources/scripts/item-sources.mjs --save-discovery <file>` (or pipe it with `--save-discovery -`).
4. Re-run the check.

**c. Present the drift report and ASK before editing `src/shared/environments.ts`.** The check does two things:
(1) the Runes `exclude.names` list must equal the live runes that have source data but none from an allowed source
(`config.json` next to `SKILL.md`: `expedition.runes.allowedSources`, today Expedition and Core Drop Pool, matched
case-insensitively on the top-level path element of the source; edit that file to change the rule), and (2) every
exchange item with an Expedition source must be included by the Expedition environment (run through the project's real
`resolveEnvironment`). Items only listed for information (environment items without an Expedition source; runes with no source data, which are never
auto-excluded) are not drift.
Whether a reported item belongs in the environment is the user's call.

**d. When editing:** update the tests, fixtures and expected counts that mention the changed lists, run `npm run typecheck`
and `npm test`, check `/api/resolve` or the app if a preview server is running, then offer to commit on a branch.

**e. Policy:** internal poe.ninja data, used offline by hand only and never at runtime; tiny request volume (9 static files,
cached by hash, plus at most 16 economy API calls per run, 2 at a time, no retries); descriptive User-Agent
`poe2-econ/<version> (dev tooling)`; the documented economy API is the supported surface and the only thing the app uses.

Notes: the script loads the project's TypeScript with Node's type stripping plus `scripts/ts-resolve.mjs` (no dependencies).
`--shared <dir>` points it at another copy of `src/shared`, which is how to simulate drift without editing the real file.
