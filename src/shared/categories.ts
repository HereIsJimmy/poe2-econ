import type { SourceKind } from './types'

export interface Category {
  kind: SourceKind
  /** poe.ninja `type` query parameter. */
  type: string
  label: string
}

export const CATEGORIES: Category[] = [
  // Exchange (stackables, Currency Exchange data)
  { kind: 'exchange', type: 'Currency', label: 'Currency' },
  { kind: 'exchange', type: 'Fragments', label: 'Fragments' },
  { kind: 'exchange', type: 'Abyss', label: 'Abyssal Bones' },
  { kind: 'exchange', type: 'UncutGems', label: 'Uncut Gems' },
  { kind: 'exchange', type: 'LineageSupportGems', label: 'Lineage Gems' },
  { kind: 'exchange', type: 'Essences', label: 'Essences' },
  { kind: 'exchange', type: 'SoulCores', label: 'Soul Cores' },
  { kind: 'exchange', type: 'Idols', label: 'Idols' },
  { kind: 'exchange', type: 'Runes', label: 'Runes' },
  { kind: 'exchange', type: 'Ritual', label: 'Omens' },
  { kind: 'exchange', type: 'Expedition', label: 'Expedition' },
  { kind: 'exchange', type: 'Delirium', label: 'Liquid Emotions' },
  { kind: 'exchange', type: 'Breach', label: 'Catalysts' },
  { kind: 'exchange', type: 'Verisium', label: 'Verisium' },
  { kind: 'exchange', type: 'Forgemarks', label: 'Forgemarks & Bloodmarks' },
  // Stash (uniques/tablets priced from stash listings)
  { kind: 'stash', type: 'UniqueWeapons', label: 'Unique Weapons' },
  { kind: 'stash', type: 'UniqueArmours', label: 'Unique Armours' },
  { kind: 'stash', type: 'UniqueAccessories', label: 'Unique Accessories' },
  { kind: 'stash', type: 'UniqueFlasks', label: 'Unique Flasks' },
  { kind: 'stash', type: 'UniqueCharms', label: 'Unique Charms' },
  { kind: 'stash', type: 'UniqueJewels', label: 'Unique Jewels' },
  { kind: 'stash', type: 'UniqueSanctumRelics', label: 'Unique Relics' },
  { kind: 'stash', type: 'UniqueTablets', label: 'Unique Tablets' },
  { kind: 'stash', type: 'PrecursorTablets', label: 'Precursor Tablets' }
]

export function findCategory(kind: SourceKind, type: string): Category | undefined {
  return CATEGORIES.find((c) => c.kind === kind && c.type === type)
}

export function categoryLabel(kind: SourceKind, type: string): string {
  return findCategory(kind, type)?.label ?? type
}
