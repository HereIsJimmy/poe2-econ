import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import vue from '@vitejs/plugin-vue'
import type { Plugin } from 'vite'

const alias = { '@shared': resolve(__dirname, 'src/shared') }

// The dev server needs a websocket for HMR; production builds do not (the renderer never does network I/O).
function devCsp(): Plugin {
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

export default defineConfig({
  main: { resolve: { alias } },
  preload: { resolve: { alias } },
  renderer: {
    resolve: { alias: { ...alias, '@renderer': resolve(__dirname, 'src/renderer/src') } },
    plugins: [vue(), devCsp()]
  }
})
