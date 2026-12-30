#!/usr/bin/env node
// Turns the icon manifest written by fetch-icons.mjs into the file list `wrangler r2 bulk put` expects
// ([{ "key": ..., "file": ... }]) and prints the upload command.
//
//   node scripts/icons-bulk-list.mjs [--out r2-icons]
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { isIconKey } from '../src/shared/icons.ts'

const args = process.argv.slice(2)
const i = args.indexOf('--out')
const OUT = i >= 0 && args[i + 1] ? args[i + 1] : 'r2-icons'

const manifestFile = `${OUT}/manifest.json`
if (!existsSync(manifestFile)) {
  console.error(`${manifestFile} not found: run node scripts/fetch-icons.mjs first`)
  process.exit(1)
}
const { files } = JSON.parse(readFileSync(manifestFile, 'utf8'))

// The object key is the icon's path on assets.poe.ninja; `file` is relative to where wrangler runs (the repo root).
const entries = []
const missing = []
const rejected = []
for (const f of files) {
  // the Worker only serves keys isIconKey accepts, so uploading anything else would be dead weight
  if (!isIconKey(f.path)) {
    rejected.push(f.path)
    continue
  }
  const file = `${OUT}/${f.path}`
  if (existsSync(file)) entries.push({ key: f.path, file })
  else missing.push(f.path)
}

const bulkFile = `${OUT}/bulk.json`
writeFileSync(bulkFile, JSON.stringify(entries, null, 2) + '\n')
console.log(`Wrote ${entries.length} entries to ${bulkFile}`)
if (missing.length) console.warn(`${missing.length} files in the manifest are missing on disk, skipped (first: ${missing[0]})`)
console.log('\nUpload them (needs `npx wrangler login` and an R2 bucket named poe2-econ-icons):\n')
console.log(
  `npx wrangler r2 bulk put poe2-econ-icons --filename ${bulkFile} --remote --content-type image/webp --cache-control "public, max-age=2592000" --concurrency 4`
)
