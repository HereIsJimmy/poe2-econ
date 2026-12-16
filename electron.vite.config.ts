import { defineConfig } from 'electron-vite'
import vue from '@vitejs/plugin-vue'
import { alias, devCsp, rendererAlias } from './vite.shared.mts'

export default defineConfig({
  main: { resolve: { alias } },
  preload: { resolve: { alias } },
  renderer: {
    resolve: { alias: rendererAlias },
    plugins: [vue(), devCsp()]
  }
})
