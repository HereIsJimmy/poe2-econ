// External links for an item row. poe.ninja appends " (Level N)" to some names (gems, Thaumaturgic Flux...);
// neither the wiki nor PoE2DB knows that suffix, so it is dropped before building a URL.
export function itemLinkName(name: string): string {
  return name.replace(/\s*\(Level \d+\)$/, '').trim()
}

/** PoE2 wiki search for the item name: the wiki opens the item page when one has that exact title, else the results. */
export function poe2WikiSearchUrl(name: string): string {
  const q = encodeURIComponent(itemLinkName(name))
  return `https://www.poe2wiki.net/index.php?search=${q}`
}

/**
 * PoE2DB item page (English). PoE2DB's own search needs a per-visit token, so it cannot be prefilled;
 * an exact item name resolves to this page anyway.
 */
export function poe2DbUrl(name: string): string {
  return `https://poe2db.tw/us/${encodeURIComponent(itemLinkName(name).replace(/ /g, '_'))}`
}
