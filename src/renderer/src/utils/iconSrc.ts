// The URL to render an icon with: poe.ninja's icons are mirrored in our R2 bucket and served from its custom domain
// (ICON_CDN_BASE), for the web version, the desktop app and the dev servers alike. Anything else keeps its URL.
import { reactive } from 'vue'
import { ICON_CDN_BASE, iconSrc as mapIconSrc } from '@shared/icons'

/** The URL for an icon: the CDN one for poe.ninja icons, the same URL for anything else. */
export function iconSrc(url: string | undefined): string | undefined {
  return mapIconSrc(url, ICON_CDN_BASE)
}

/**
 * Per-component failed state, keyed by the original icon URL (so a recycled row never inherits another icon's state):
 * `src` is the URL to show, `onError` marks the icon as failed, and `failed` is true once its image failed to load.
 */
export function useIconSources() {
  const failedUrls = reactive(new Set<string>())
  return {
    src: iconSrc,
    onError: (url: string | undefined): void => {
      if (url) failedUrls.add(url)
    },
    failed: (url: string | undefined): boolean => !!url && failedUrls.has(url)
  }
}
