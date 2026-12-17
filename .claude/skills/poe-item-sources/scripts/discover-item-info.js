// Browser snippet: run it on a poe.ninja page (any economy page) through mcp__Claude_Browser__javascript_tool.
// It finds poe.ninja's bundled item-info module, imports it and returns the file-key -> content-hash map as a
// JSON string. Save that string with: node scripts/item-sources.mjs --save-discovery -   (or a file path).
// poe.ninja's HTML is never fetched from Node (Cloudflare challenges it); only this in-page lookup is used.
await (async () => {
  const astro = /^https:\/\/assets\.poe\.ninja\/_astro\/[^?#]+\.mjs/
  const urls = [...new Set(performance.getEntriesByType('resource').map((e) => e.name).filter((n) => astro.test(n)))]
  const marker = /"[^"]*generated\/poe2\/game-data\/([^/"]+)\/item-info\.ts":\(\)=>\w+\(\(\)=>import\(`\.\/(a\.[^`]+\.mjs)`\)/
  for (const url of urls) {
    let text
    try {
      const res = await fetch(url)
      if (!res.ok) continue
      text = await res.text()
    } catch {
      continue
    }
    const m = marker.exec(text)
    if (!m) continue
    const mod = await import(new URL(`./${m[2]}`, url).href)
    return JSON.stringify({
      discoveredAt: new Date().toISOString(),
      page: location.href,
      version: m[1],
      module: m[2],
      foundIn: url.split('/').pop(),
      files: mod.default
    })
  }
  return `ERROR: item-info module not found among ${urls.length} assets.poe.ninja/_astro/*.mjs scripts. Open a poe.ninja economy page, let it finish loading, and run this again.`
})()
