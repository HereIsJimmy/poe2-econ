import { describe, expect, it } from 'vitest'
import { isRefreshShortcut, type ShortcutEvent } from '../src/renderer/src/utils/shortcuts'

function ev(over: Partial<ShortcutEvent> = {}): ShortcutEvent {
  return { key: 'r', ctrlKey: false, metaKey: false, altKey: false, target: { tagName: 'BODY' }, ...over }
}

describe('isRefreshShortcut', () => {
  it('fires on r and R outside editable fields', () => {
    expect(isRefreshShortcut(ev())).toBe(true)
    expect(isRefreshShortcut(ev({ key: 'R' }))).toBe(true)
    expect(isRefreshShortcut(ev({ target: { tagName: 'BUTTON' } }))).toBe(true)
    expect(isRefreshShortcut(ev({ target: null }))).toBe(true)
    expect(isRefreshShortcut(ev({ target: { tagName: 'DIV', isContentEditable: false, closest: () => null } }))).toBe(true)
  })

  it('ignores other keys', () => {
    expect(isRefreshShortcut(ev({ key: 'e' }))).toBe(false)
    expect(isRefreshShortcut(ev({ key: 'F5' }))).toBe(false)
    expect(isRefreshShortcut(ev({ key: 'Enter' }))).toBe(false)
  })

  it('ignores modifier combinations (Ctrl+R stays the reload)', () => {
    expect(isRefreshShortcut(ev({ ctrlKey: true }))).toBe(false)
    expect(isRefreshShortcut(ev({ metaKey: true }))).toBe(false)
    expect(isRefreshShortcut(ev({ altKey: true }))).toBe(false)
  })

  it('ignores auto-repeat, IME composition and handled events', () => {
    expect(isRefreshShortcut(ev({ repeat: true }))).toBe(false)
    expect(isRefreshShortcut(ev({ isComposing: true }))).toBe(false)
    expect(isRefreshShortcut(ev({ defaultPrevented: true }))).toBe(false)
  })

  it('ignores text fields (the "Filter by name" search box), textareas and selects', () => {
    expect(isRefreshShortcut(ev({ target: { tagName: 'INPUT' } }))).toBe(false)
    expect(isRefreshShortcut(ev({ target: { tagName: 'input' } }))).toBe(false)
    expect(isRefreshShortcut(ev({ target: { tagName: 'TEXTAREA' } }))).toBe(false)
    expect(isRefreshShortcut(ev({ target: { tagName: 'SELECT' } }))).toBe(false)
  })

  it('ignores contenteditable elements and their descendants', () => {
    expect(isRefreshShortcut(ev({ target: { tagName: 'DIV', isContentEditable: true } }))).toBe(false)
    expect(isRefreshShortcut(ev({ target: { tagName: 'SPAN', closest: () => ({ tagName: 'DIV' }) } }))).toBe(false)
  })
})
