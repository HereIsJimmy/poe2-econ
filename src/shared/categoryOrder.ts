// The user's drag-and-drop order of the sidebar entries. Pure.

/**
 * `list` with the items whose id is in `order` first, in that order; every other item follows in its original relative
 * order. Ids in `order` that match no item are ignored. Never changes `list`.
 */
export function orderCategories<T extends { id: string }>(list: readonly T[], order: readonly string[]): T[] {
  const byId = new Map<string, T>()
  for (const item of list) if (!byId.has(item.id)) byId.set(item.id, item)
  const placed = new Set<T>()
  const first: T[] = []
  for (const id of order) {
    const item = byId.get(id)
    if (item && !placed.has(item)) {
      placed.add(item)
      first.push(item)
    }
  }
  return [...first, ...list.filter((item) => !placed.has(item))]
}

/** `ids` with `id` moved to index `to` (clamped to the ends); a new array, unchanged when `id` is not in it. */
export function moveToIndex(ids: readonly string[], id: string, to: number): string[] {
  const next = [...ids]
  const from = next.indexOf(id)
  if (from < 0) return next
  next.splice(from, 1)
  next.splice(Math.max(0, Math.min(next.length, to)), 0, id)
  return next
}

/** `ids` with `id` moved `delta` places (clamped to the ends); a new array, unchanged when `id` is not in it. */
export function moveId(ids: readonly string[], id: string, delta: number): string[] {
  return moveToIndex(ids, id, ids.indexOf(id) + delta)
}
