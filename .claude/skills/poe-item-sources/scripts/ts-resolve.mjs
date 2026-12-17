// Node module-customization hook (registered by item-sources.mjs). The project's TypeScript sources import each
// other without extensions ("./categories"); Node's type stripping needs the real file name, so this maps an
// extensionless relative specifier imported from a .ts file to the matching .ts file.
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export async function resolve(specifier, context, nextResolve) {
  const relative = specifier.startsWith('./') || specifier.startsWith('../')
  if (relative && context.parentURL?.endsWith('.ts') && !/\.[cm]?[jt]s$/.test(specifier)) {
    const url = new URL(`${specifier}.ts`, context.parentURL)
    if (existsSync(fileURLToPath(url))) return nextResolve(url.href, context)
  }
  return nextResolve(specifier, context)
}

// The project's package.json has no "type": declare the .ts files as ES modules explicitly, so Node does not warn
// about module syntax detection.
export async function load(url, context, nextLoad) {
  if (url.startsWith('file:') && url.endsWith('.ts')) return nextLoad(url, { ...context, format: 'module-typescript' })
  return nextLoad(url, context)
}
