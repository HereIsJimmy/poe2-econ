import { describe, expect, it } from 'vitest'
import { itemLinkName, poe2DbUrl, poe2WikiSearchUrl } from '@shared/links'

describe('itemLinkName', () => {
  it('drops the poe.ninja level suffix', () => {
    expect(itemLinkName('Uncut Skill Gem (Level 12)')).toBe('Uncut Skill Gem')
    expect(itemLinkName('Thaumaturgic Flux (Level 13)')).toBe('Thaumaturgic Flux')
  })
  it('leaves a name without a suffix unchanged', () => {
    expect(itemLinkName('Preserved Jawbone')).toBe('Preserved Jawbone')
  })
})

describe('poe2WikiSearchUrl', () => {
  it('builds the wiki search URL', () => {
    expect(poe2WikiSearchUrl('Preserved Jawbone')).toBe(
      'https://www.poe2wiki.net/index.php?search=Preserved%20Jawbone'
    )
    expect(poe2WikiSearchUrl("Astrid's Creativity")).toBe(
      "https://www.poe2wiki.net/index.php?search=Astrid's%20Creativity"
    )
    expect(poe2WikiSearchUrl('Zarokh\'s Reliquary Key: Against the Darkness')).toBe(
      "https://www.poe2wiki.net/index.php?search=Zarokh's%20Reliquary%20Key%3A%20Against%20the%20Darkness"
    )
  })
  it('strips the level suffix', () => {
    expect(poe2WikiSearchUrl('Uncut Skill Gem (Level 12)')).toBe(poe2WikiSearchUrl('Uncut Skill Gem'))
  })
  it('encodes reserved characters', () => {
    expect(poe2WikiSearchUrl('A & B?')).toBe(
      'https://www.poe2wiki.net/index.php?search=A%20%26%20B%3F'
    )
  })
})

describe('poe2DbUrl', () => {
  it('builds the English item page with underscores', () => {
    expect(poe2DbUrl('Preserved Jawbone')).toBe('https://poe2db.tw/us/Preserved_Jawbone')
    expect(poe2DbUrl("Astrid's Creativity")).toBe("https://poe2db.tw/us/Astrid's_Creativity")
    expect(poe2DbUrl("Zarokh's Reliquary Key: Against the Darkness")).toBe(
      "https://poe2db.tw/us/Zarokh's_Reliquary_Key%3A_Against_the_Darkness"
    )
  })
  it('strips the level suffix', () => {
    expect(poe2DbUrl('Uncut Skill Gem (Level 12)')).toBe('https://poe2db.tw/us/Uncut_Skill_Gem')
    expect(poe2DbUrl('Thaumaturgic Flux (Level 13)')).toBe('https://poe2db.tw/us/Thaumaturgic_Flux')
  })
  it('encodes reserved characters', () => {
    expect(poe2DbUrl('A & B?')).toBe('https://poe2db.tw/us/A_%26_B%3F')
  })
})
