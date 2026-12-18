// Keyboard shortcuts. Pure helpers so they can be unit-tested with plain objects (the tests run in node, no DOM).

/** The parts of an event target that decide whether it is a text-entry field (an Element in the browser). */
export interface ShortcutTarget {
  tagName?: string
  isContentEditable?: boolean
  closest?: (selector: string) => unknown
}

export interface ShortcutEvent {
  key: string
  ctrlKey: boolean
  metaKey: boolean
  altKey: boolean
  repeat?: boolean
  isComposing?: boolean
  defaultPrevented?: boolean
  target: ShortcutTarget | EventTarget | null
}

const EDITABLE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT'])

/** True when typing into the target would produce text (or change a choice), so a bare-letter shortcut must not fire. */
export function isEditableTarget(target: ShortcutTarget | EventTarget | null): boolean {
  if (!target) return false
  const t = target as ShortcutTarget
  if (t.tagName && EDITABLE_TAGS.has(t.tagName.toUpperCase())) return true
  if (t.isContentEditable) return true
  return typeof t.closest === 'function' && Boolean(t.closest('[contenteditable]:not([contenteditable="false"])'))
}

/**
 * The plain `R` key (either case) refreshes. Ctrl/Cmd/Alt combinations (Ctrl+R is the browser/Electron reload),
 * auto-repeat, IME composition, events another handler already took, and typing into a text field are all ignored.
 */
export function isRefreshShortcut(e: ShortcutEvent): boolean {
  if (e.key !== 'r' && e.key !== 'R') return false
  if (e.ctrlKey || e.metaKey || e.altKey) return false
  if (e.repeat || e.isComposing || e.defaultPrevented) return false
  return !isEditableTarget(e.target)
}
