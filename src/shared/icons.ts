// poe.ninja blocks cross-site requests to assets.poe.ninja, so its item icons are served from our own R2 bucket
// (see the Worker's /icons route). Stored data keeps the original URLs; they are remapped only when rendering.

export const NINJA_ICON_ORIGIN = 'https://assets.poe.ninja'

// The deployed web app (it serves /icons/* from R2); the desktop app loads item icons from here (also in the CSP `img-src` of src/renderer/index.html).
export const PRODUCTION_ORIGIN = 'https://poe2-econ.itsgmee.workers.dev'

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
