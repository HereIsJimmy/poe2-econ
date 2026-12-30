// The URL to render an icon with: poe.ninja's icons are mirrored by the web app's Worker at /icons/.
// The web version loads them from its own origin, the desktop app from the production web app.
import { iconSrc as remap, PRODUCTION_ORIGIN } from '@shared/icons'
import { api } from '../api'

const ICON_BASE = api.platform === 'electron' ? `${PRODUCTION_ORIGIN}/icons/` : '/icons/'

export function iconSrc(url: string | undefined): string | undefined {
  return remap(url, ICON_BASE)
}
