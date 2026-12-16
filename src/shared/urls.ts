export const NINJA_BASE = 'https://poe.ninja'

export function leaguesUrl(): string {
  return `${NINJA_BASE}/poe2/api/economy/leagues`
}

/** `league` must be the league id (e.g. "Conquerors of Wraeclast"), never a slug. */
export function exchangeOverviewUrl(league: string, type: string): string {
  return `${NINJA_BASE}/poe2/api/economy/exchange/current/overview?league=${encodeURIComponent(league)}&type=${encodeURIComponent(type)}`
}

export function stashOverviewUrl(league: string, type: string): string {
  return `${NINJA_BASE}/poe2/api/economy/stash/current/item/overview?league=${encodeURIComponent(league)}&type=${encodeURIComponent(type)}`
}

export function overviewUrl(kind: 'exchange' | 'stash', league: string, type: string): string {
  return kind === 'exchange' ? exchangeOverviewUrl(league, type) : stashOverviewUrl(league, type)
}
