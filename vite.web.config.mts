import { resolve } from 'node:path'
import { cloudflare } from '@cloudflare/vite-plugin'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'
import { devCsp, rendererAlias, root } from './vite.shared.mts'

// `vite build` only builds the renderer into dist-web/ (wrangler bundles and deploys the Worker from
// wrangler.jsonc). `vite` (dev) also runs the Worker and the Durable Object in workerd next to the dev server.
export default defineConfig(({ command }) => ({
  root: resolve(root, 'src/renderer'),
  resolve: { alias: rendererAlias },
  plugins: [
    vue(),
    devCsp(),
    ...(command === 'serve' ? [cloudflare({ configPath: resolve(root, 'wrangler.jsonc') })] : [])
  ],
  server: { port: 5180 },
  build: { outDir: resolve(root, 'dist-web'), emptyOutDir: true }
}))
