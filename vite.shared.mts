import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import type { Plugin } from 'vite'

export const root = fileURLToPath(new URL('.', import.meta.url))
export const alias = { '@shared': resolve(root, 'src/shared') }
export const rendererAlias = { ...alias, '@renderer': resolve(root, 'src/renderer/src') }

// The dev server needs a websocket for HMR; production builds do not (the renderer only talks to its own origin).
export function devCsp(): Plugin {
  return {
    name: 'poe2-econ:dev-csp',
    transformIndexHtml(html, ctx) {
      if (!ctx.server) return html
      return html.replace(
        "script-src 'self'",
        "script-src 'self'; connect-src 'self' ws://localhost:* http://localhost:*"
      )
    }
  }
}
