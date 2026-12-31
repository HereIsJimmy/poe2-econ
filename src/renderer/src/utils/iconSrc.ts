// The URL to render an icon with: poe.ninja's icons are mirrored in our R2 bucket and served from its custom domain
// (ICON_CDN_BASE). If that fails, the web app's Worker route (/icons/) is tried: the web version through its own
// origin, the desktop app through the production web app.
import { reactive } from 'vue'
import { ICON_CDN_BASE, iconSources as sources, PRODUCTION_ORIGIN } from '@shared/icons'
import { api } from '../api'

const WORKER_BASE = api.platform === 'electron' ? `${PRODUCTION_ORIGIN}/icons/` : '/icons/'

/** The URLs to try for an icon, in order: [CDN, Worker] for poe.ninja icons, `[url]` for anything else. */
export function iconSources(url: string | undefined): string[] {
  return sources(url, [ICON_CDN_BASE, WORKER_BASE])
}

/** The first URL for an icon (the CDN one for poe.ninja icons). */
export function iconSrc(url: string | undefined): string | undefined {
  return iconSources(url)[0]
}

/**
 * Per-component fallback state, keyed by the original icon URL (so a recycled row never inherits another icon's state):
 * `src` is the URL to show now, `onError` moves on to the next source, and `failed` is true once all of them failed.
 */
export function useIconSources() {
  const stage = reactive(new Map<string, number>())
  const failed = (url: string | undefined): boolean => !!url && (stage.get(url) ?? 0) >= iconSources(url).length
  return {
    src: (url: string | undefined): string | undefined => {
      const list = iconSources(url)
      return list[Math.min(stage.get(url ?? '') ?? 0, list.length - 1)]
    },
    onError: (url: string | undefined): void => {
      if (url) stage.set(url, (stage.get(url) ?? 0) + 1)
    },
    failed
  }
}
