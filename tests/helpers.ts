import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ExchangeOverview, Overview, StashOverview } from '@shared/types'

export function fixture<T = unknown>(name: string): T {
  return JSON.parse(readFileSync(join(__dirname, 'fixtures', `${name}.json`), 'utf8')) as T
}

export const exchangeFixture = (type: string) => fixture<ExchangeOverview>(`exchange-${type}`)
export const stashFixture = (type: string) => fixture<StashOverview>(`stash-${type}`)

export function allExpeditionOverviews(): Record<string, Overview> {
  return {
    'exchange:Expedition': exchangeFixture('Expedition'),
    'exchange:Verisium': exchangeFixture('Verisium'),
    'exchange:Runes': exchangeFixture('Runes'),
    'exchange:Ritual': exchangeFixture('Ritual'),
    'exchange:Fragments': exchangeFixture('Fragments')
  }
}
