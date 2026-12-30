#!/usr/bin/env node
// Downloads the item icons that poe.ninja's PoE2 economy API points to (assets.poe.ninja) into a local folder,
// mirroring their paths, so they can be uploaded to our own R2 bucket. Re-running only fetches missing files.
// It is deliberately slow (one request at a time, ~1.5–2 s apart, backing off on 429/503) to go easy on poe.ninja.
//
//   node scripts/fetch-icons.mjs [--out r2-icons] [--leagues "Standard,Conquerors of Wraeclast"]
//
// The User-Agent says who is asking: set NINJA_CONTACT (an environment variable, or a `NINJA_CONTACT=...` line in
// .dev.vars) to add `; contact: <it>` to it.
//
// Writes <out>/<path of the icon on assets.poe.ninja> and <out>/manifest.json.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { CATEGORIES } from '../src/shared/categories.ts'

const args = process.argv.slice(2)
const opt = (name, fallback) => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}

const OUT = opt('--out', 'r2-icons')
const ICON_HOST = 'assets.poe.ninja'
const API = 'https://poe.ninja/poe2/api/economy'
const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
/** Printable ASCII only (anything else makes fetch reject the header). */
const clean = (s) => s.replace(/[^ -~]/g, '').trim()
/** NINJA_CONTACT from the environment, else from a `NINJA_CONTACT=...` line of .dev.vars (gitignored); '' when unset. */
function contactInfo() {
  if (process.env.NINJA_CONTACT?.trim()) return clean(process.env.NINJA_CONTACT)
  try {
    const line = readFileSync(new URL('../.dev.vars', import.meta.url), 'utf8')
      .split(/\r?\n/)
      .find((l) => /^\s*NINJA_CONTACT\s*=/.test(l))
    return line ? clean(line.slice(line.indexOf('=') + 1).trim().replace(/^"(.*)"$|^'(.*)'$/, '$1$2')) : ''
  } catch {
    return '' // no .dev.vars
  }
}
const CONTACT = contactInfo()
const UA = `poe2-econ/${version} (icon sync${CONTACT ? `; contact: ${CONTACT}` : ''})`
// Deliberately slow, to stay gentle on poe.ninja: one request at a time, ~1.5–2 s apart.
const API_PAUSE_MS = 2000
const ICON_PAUSE_MS = 1500
const JITTER_MS = 500
const MAX_CONSECUTIVE_FAILURES = 3

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const pause = (base) => sleep(base + Math.floor(Math.random() * JITTER_MS))

/** A fetch that waits and retries once when the server asks us to slow down (429/503 + Retry-After). */
async function politeFetch(url, accept) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { headers: { 'user-agent': UA, accept } })
    if ((res.status === 429 || res.status === 503) && attempt === 0) {
      const wait = Math.min(Number(res.headers.get('retry-after')) || 60, 600)
      console.warn(`  ${res.status} from ${new URL(url).host}: waiting ${wait} s before retrying`)
      await sleep(wait * 1000)
      continue
    }
    return res
  }
}

async function getJson(url) {
  const res = await politeFetch(url, 'application/json')
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`)
  return res.json()
}

/** Icon URLs on assets.poe.ninja found in every exchange overview of the given leagues (items and core currencies). */
async function collectIconUrls(leagues) {
  const urls = new Set()
  const add = (u) => {
    if (typeof u !== 'string') return
    try {
      if (new URL(u).host === ICON_HOST) urls.add(u)
    } catch {
      /* not a URL */
    }
  }
  const types = CATEGORIES.filter((c) => c.kind === 'exchange').map((c) => c.type)
  for (const league of leagues) {
    for (const type of types) {
      const url = `${API}/exchange/current/overview?league=${encodeURIComponent(league)}&type=${encodeURIComponent(type)}`
      try {
        const ov = await getJson(url)
        for (const i of ov.items ?? []) add(i.image)
        for (const i of ov.core?.items ?? []) add(i.image)
      } catch (e) {
        console.warn(`  skip ${league} / ${type}: ${e.message}`)
      }
      await pause(API_PAUSE_MS)
    }
  }
  return [...urls].sort()
}

const TYPES_BY_EXT = { '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif' }

function entry(path, url, contentType, body) {
  return { path, source: url, contentType, bytes: body.length, sha256: createHash('sha256').update(body).digest('hex') }
}

/** 'kept' when the file is already on disk (no request is made), 'fetched' after downloading it. */
async function download(url, manifest) {
  const path = decodeURIComponent(new URL(url).pathname).replace(/^\/+/, '')
  if (path.includes('..')) throw new Error(`unsafe path ${path}`)
  const file = join(OUT, path)
  if (existsSync(file)) {
    if (!manifest.has(path)) {
      // downloaded by an interrupted run: record it from disk instead of fetching it again
      const ext = path.slice(path.lastIndexOf('.')).toLowerCase()
      manifest.set(path, entry(path, url, TYPES_BY_EXT[ext] ?? 'application/octet-stream', readFileSync(file)))
    }
    return 'kept'
  }
  const res = await politeFetch(url, 'image/*')
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const contentType = res.headers.get('content-type') ?? ''
  if (!contentType.startsWith('image/')) throw new Error(`not an image (${contentType})`)
  const body = Buffer.from(await res.arrayBuffer())
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, body)
  manifest.set(path, entry(path, url, contentType, body))
  return 'fetched'
}

async function main() {
  mkdirSync(OUT, { recursive: true })
  const manifestFile = join(OUT, 'manifest.json')
  const manifest = new Map(
    existsSync(manifestFile) ? JSON.parse(readFileSync(manifestFile, 'utf8')).files.map((f) => [f.path, f]) : []
  )

  const leagueList = opt('--leagues', '')
  const leagues = leagueList
    ? leagueList.split(',').map((s) => s.trim()).filter(Boolean)
    : // the current challenge league (first in poe.ninja's list) plus Standard, which keeps older items
      [...new Set([(await getJson(`${API}/leagues`))[0]?.id, 'Standard'].filter(Boolean))]
  console.log(`Leagues: ${leagues.join(', ')}`)

  const urls = await collectIconUrls(leagues)
  console.log(`Found ${urls.length} icon URLs on ${ICON_HOST}`)

  const saveManifest = () => {
    const files = [...manifest.values()].sort((a, b) => a.path.localeCompare(b.path))
    writeFileSync(
      manifestFile,
      JSON.stringify({ generatedAt: new Date().toISOString(), sourceHost: ICON_HOST, leagues, files }, null, 2) + '\n'
    )
    return files
  }
  process.on('SIGINT', () => {
    saveManifest()
    process.exit(130)
  })

  const counts = { fetched: 0, kept: 0, failed: 0 }
  const failures = []
  let consecutiveFailures = 0
  // One download at a time; files already on disk cost no request and no pause.
  for (const [i, url] of urls.entries()) {
    let result
    try {
      result = await download(url, manifest)
      consecutiveFailures = 0
    } catch (e) {
      result = 'failed'
      failures.push(`${url}: ${e.message}`)
      if (++consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
        console.warn(`  ${MAX_CONSECUTIVE_FAILURES} failures in a row: stopping. Re-run later to resume.`)
        counts.failed++
        break
      }
    }
    counts[result]++
    if (result !== 'kept') {
      if ((i + 1) % 25 === 0 || i === urls.length - 1) {
        saveManifest()
        console.log(`  ${i + 1}/${urls.length} (${counts.fetched} fetched, ${counts.kept} kept, ${counts.failed} failed)`)
      }
      await pause(ICON_PAUSE_MS)
    }
  }

  const files = saveManifest()
  const totalBytes = files.reduce((n, f) => n + f.bytes, 0)
  console.log(
    `Done: ${counts.fetched} fetched, ${counts.kept} already present, ${counts.failed} failed. ` +
      `${files.length} files, ${(totalBytes / 1024).toFixed(0)} KiB in ${OUT}/`
  )
  for (const f of failures) console.warn(`  failed ${f}`)
  if (counts.failed) process.exitCode = 1
}

main().catch((e) => {
  console.error(e)
  process.exitCode = 2
})
