// poe.ninja blocks cross-site requests to assets.poe.ninja, so its item icons are served from our own R2 bucket
// (the shared `static` bucket, behind a custom domain; the Worker's /icons route is the fallback). Stored data keeps the
// original URLs; they are remapped only when rendering.

export const NINJA_ICON_ORIGIN = 'https://assets.poe.ninja'

// The deployed web app (its Worker serves /icons/* from R2, the fallback for the CDN); the desktop app uses it as that
// fallback (also in the CSP `img-src` of src/renderer/index.html).
export const PRODUCTION_ORIGIN = 'https://poe2-econ.itsgmee.com'

/** The custom domain of the shared R2 bucket `static` (edge-cached, no Worker involved; also in the CSP `img-src`). */
export const ICON_CDN_ORIGIN = 'https://static.itsgmee.com'

/** The key prefix of this project's icons inside the shared `static` bucket (the Worker route adds it too). */
export const ICON_BUCKET_PREFIX = 'poe2-econ/icons/'

/** Where this project's icons live in the shared `static` bucket: the key prefix `poe2-econ/icons/` plus the icon key. */
export const ICON_CDN_BASE = `${ICON_CDN_ORIGIN}/${ICON_BUCKET_PREFIX}`

/** The keys the icon route (and the R2 bucket) accept: `poe2/items/<folder>/<name>.webp`. */
export const ICON_KEY_PATTERN = /^poe2\/items\/[a-z0-9_-]{1,60}\/[a-z0-9_.-]{1,100}\.webp$/

export function isIconKey(key: string): boolean {
  return ICON_KEY_PATTERN.test(key) && !key.includes('..')
}

/** The R2 key (the path without its leading slash) of an icon URL on assets.poe.ninja; null for anything else. */
export function ninjaIconKey(url: string | undefined): string | null {
  if (!url) return null
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.origin !== NINJA_ICON_ORIGIN || parsed.search || parsed.hash) return null
  const key = parsed.pathname.slice(1)
  return isIconKey(key) ? key : null
}

/** The URL to show for an icon: our mirror (`base` + key) for poe.ninja icons, the same URL for everything else. */
export function iconSrc(url: string | undefined, base: string): string | undefined {
  const key = ninjaIconKey(url)
  return key ? base + key : url
}

/** Every URL to try for an icon, in order: one per base for poe.ninja icons (the CDN, then the Worker), `[url]` otherwise. */
export function iconSources(url: string | undefined, bases: readonly string[]): string[] {
  if (!url) return []
  const key = ninjaIconKey(url)
  return key ? bases.map((base) => base + key) : [url]
}
