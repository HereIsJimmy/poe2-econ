<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref } from 'vue'
import type { CustomEnvironment, Environment } from '@shared/types'
import { useAppStore } from '../stores/app'
import { iconSrc } from '../utils/iconSrc'
import EnvironmentForm from './EnvironmentForm.vue'
import EnvironmentsEditor from './EnvironmentsEditor.vue'

const store = useAppStore()
const editing = ref(false)
// The environment form: `null` = closed, `'new'` = creating, else the custom environment being edited.
const formFor = ref<CustomEnvironment | 'new' | null>(null)
// Icons that failed to load (by env id and URL): the image is hidden and an empty placeholder keeps the names aligned.
const failedIcons = ref(new Set<string>())
const REORDER_HINT = 'Drag (or Alt+Arrow keys) to reorder'

const iconKey = (env: Environment): string => `${env.id}|${env.icon}`
function hasIcon(env: Environment): boolean {
  return !!env.icon && !failedIcons.value.has(iconKey(env))
}
// First two letters, shown in compact mode as the icon of a category without a usable one.
function initials(name: string): string {
  return Array.from(name.trim()).slice(0, 2).join('').toUpperCase()
}
function envTitle(env: Environment): string {
  return env.description ? `${env.name} - ${env.description}` : env.name
}
function entryTitle(env: Environment): string {
  return store.compact ? `${envTitle(env)}\n${REORDER_HINT}` : REORDER_HINT
}

function editEnvironment(env: Environment): void {
  const c = store.settings.customEnvironments.find((e) => e.id === env.id)
  if (c) formFor.value = c
}

// ---- reordering: pointer drag, or Alt+Arrow keys on a focused category ----
//
// Pointer Events instead of HTML5 drag and drop: that does not start from a <button> in Firefox and cannot be driven by
// scripted input. A press only becomes a drag once the pointer has moved more than DRAG_THRESHOLD px, so a plain click
// still selects the category; the click that ends a drag is swallowed.

const DRAG_THRESHOLD = 5 // px
const SCROLL_EDGE = 32 // px: the list scrolls while the pointer is this close to its top or bottom edge

const listEl = ref<HTMLElement | null>(null)
const dragId = ref<string | null>(null) // set once the press has become a drag
const overId = ref<string | null>(null) // the entry the gold drop line is drawn next to...
const overAfter = ref(false) // ...after it (true) or before it
const announcement = ref('')

interface Press {
  id: string
  el: HTMLElement
  pointerId: number
  x0: number
  y0: number
  canceled: boolean // Escape pressed: nothing is dropped, but the pointer is still down
}
let press: Press | null = null
let lastX = 0
let lastY = 0
let slot: number | null = null // the insertion slot (0..n, among all entries) under the pointer; null = no valid drop
let scrollTimer: ReturnType<typeof setInterval> | undefined
let suppressClick = false

function onPointerDown(e: PointerEvent, env: Environment): void {
  if (press || !e.isPrimary || e.button !== 0) return
  press = { id: env.id, el: e.currentTarget as HTMLElement, pointerId: e.pointerId, x0: e.clientX, y0: e.clientY, canceled: false }
  lastX = e.clientX
  lastY = e.clientY
  document.addEventListener('pointermove', onPointerMove)
  document.addEventListener('pointerup', onPointerUp)
  document.addEventListener('pointercancel', onPointerCancel)
  document.addEventListener('keydown', onDragKey, true)
  window.addEventListener('blur', onWindowBlur)
}

function clearDragVisuals(): void {
  dragId.value = null
  overId.value = null
  slot = null
  clearInterval(scrollTimer)
  scrollTimer = undefined
}

/** Ends the press: listeners off, pointer released, nothing highlighted. */
function endPress(): void {
  document.removeEventListener('pointermove', onPointerMove)
  document.removeEventListener('pointerup', onPointerUp)
  document.removeEventListener('pointercancel', onPointerCancel)
  document.removeEventListener('keydown', onDragKey, true)
  window.removeEventListener('blur', onWindowBlur)
  if (press) {
    try {
      press.el.releasePointerCapture(press.pointerId)
    } catch {
      /* not captured, or already released */
    }
  }
  press = null
  clearDragVisuals()
}

/** Works out the insertion slot under the pointer and moves the drop line there. */
function updateTarget(): void {
  const ul = listEl.value
  if (!ul || dragId.value === null) return
  const box = ul.getBoundingClientRect()
  const entries = [...ul.querySelectorAll<HTMLElement>('li[data-env-li]')]
  const from = entries.findIndex((li) => li.dataset.envLi === dragId.value)
  slot = null
  overId.value = null
  // Pointing outside the list sideways means "not here"; above or below it clamps to the first or last slot.
  if (from < 0 || !entries.length || lastX < box.left || lastX > box.right) return
  let p = 0
  for (const li of entries) {
    const r = li.getBoundingClientRect()
    if (lastY > r.top + r.height / 2) p++
    else break
  }
  if (p === from || p === from + 1) return // dropping where it already is
  slot = p
  const anchor = entries[Math.min(p, entries.length - 1)]
  overId.value = anchor.dataset.envLi ?? null
  overAfter.value = p >= entries.length
}

/** Scrolls the list while the pointer waits near its top or bottom edge. */
function autoScroll(): void {
  const ul = listEl.value
  if (!ul || dragId.value === null) return
  const box = ul.getBoundingClientRect()
  let dy = 0
  if (lastY < box.top + SCROLL_EDGE) dy = -(Math.min(SCROLL_EDGE, box.top + SCROLL_EDGE - lastY) / SCROLL_EDGE) * 14 - 2
  else if (lastY > box.bottom - SCROLL_EDGE) dy = (Math.min(SCROLL_EDGE, lastY - (box.bottom - SCROLL_EDGE)) / SCROLL_EDGE) * 14 + 2
  if (!dy) return
  const before = ul.scrollTop
  ul.scrollTop += dy
  if (ul.scrollTop !== before) updateTarget()
}

function onPointerMove(e: PointerEvent): void {
  if (!press || e.pointerId !== press.pointerId) return
  lastX = e.clientX
  lastY = e.clientY
  if (press.canceled) return
  if (dragId.value === null) {
    if (Math.hypot(e.clientX - press.x0, e.clientY - press.y0) <= DRAG_THRESHOLD) return
    dragId.value = press.id
    try {
      press.el.setPointerCapture(press.pointerId)
    } catch {
      /* the move events still reach the document while the pointer is over the page */
    }
    scrollTimer = setInterval(autoScroll, 16)
  }
  e.preventDefault()
  updateTarget()
}

async function onPointerUp(e: PointerEvent): Promise<void> {
  if (!press || e.pointerId !== press.pointerId) return
  const wasDragging = dragId.value !== null || press.canceled
  const id = press.id
  if (dragId.value !== null) {
    lastX = e.clientX
    lastY = e.clientY
    updateTarget()
  }
  const drop = slot
  const entries = store.environments.map((x) => x.id)
  const from = entries.indexOf(id)
  const canceled = press.canceled
  endPress()
  if (!wasDragging) return
  suppressClick = true // the click that follows must not select the entry
  setTimeout(() => (suppressClick = false), 0)
  if (canceled || drop === null || from < 0) return
  await moveTo(id, drop > from ? drop - 1 : drop, false)
}

function onPointerCancel(e: PointerEvent): void {
  if (press && e.pointerId === press.pointerId) endPress() // no click follows a cancel
}

function onWindowBlur(): void {
  if (press) endPress()
}

/** Escape during a drag cancels it: the drop line goes, and releasing the button drops nothing. */
function onDragKey(e: KeyboardEvent): void {
  if (e.key !== 'Escape' || !press || dragId.value === null) return
  e.preventDefault()
  e.stopPropagation()
  press.canceled = true
  clearDragVisuals()
}

function onEntryClick(env: Environment): void {
  if (suppressClick) {
    suppressClick = false
    return
  }
  void store.selectEnvironment(env.id)
}

/** Saves a move through the store (which serializes them) and says where the entry ended up. */
async function moveTo(id: string, to: number, relative: boolean): Promise<void> {
  const r = await store.moveCategory(id, to, relative)
  if (r.error) {
    store.error = r.error
    return
  }
  if (!r.moved) return
  const name = store.environments.find((x) => x.id === id)?.name ?? id
  announcement.value = `${name} moved to position ${r.index + 1} of ${r.total}`
  // Moving the entry re-inserts it in the DOM, which drops its focus.
  await nextTick()
  if (document.activeElement === document.body || document.activeElement === null)
    document.querySelector<HTMLElement>(`[data-env-id="${CSS.escape(id)}"]`)?.focus()
}

function onMoveKey(e: KeyboardEvent, env: Environment, delta: number): void {
  e.preventDefault()
  void moveTo(env.id, delta, true)
}

onBeforeUnmount(endPress)
</script>

<template>
  <aside class="side" :class="{ compact: store.compact, reordering: dragId !== null }">
    <h2 :class="{ 'sr-only': store.compact }">Categories</h2>
    <span id="reorder-hint" class="sr-only">{{ REORDER_HINT }}</span>
    <span class="sr-only" role="status" aria-live="polite">{{ announcement }}</span>
    <template v-if="store.environmentWarnings.length">
      <div v-if="!store.compact" class="warnings" role="alert">
        <strong>custom categories problems</strong>
        <div v-for="(w, i) in store.environmentWarnings" :key="i">{{ w }}</div>
      </div>
      <div v-else class="warn-mini" tabindex="0" :title="store.environmentWarnings.join('\n')">
        <span aria-hidden="true">&#9888;</span>
        <span class="sr-only">Custom categories problems: {{ store.environmentWarnings.join('; ') }}</span>
      </div>
    </template>
    <ul ref="listEl">
      <li
        v-for="env in store.environments"
        :key="env.id"
        :data-env-li="env.id"
        :title="entryTitle(env)"
        :class="{
          dragging: dragId === env.id,
          'drop-before': dragId !== null && overId === env.id && !overAfter,
          'drop-after': dragId !== null && overId === env.id && overAfter
        }"
      >
        <button
          class="env"
          :class="{ active: env.id === store.selectedEnvId }"
          :data-env-id="env.id"
          :aria-label="store.compact ? env.name : undefined"
          aria-describedby="reorder-hint"
          @pointerdown="onPointerDown($event, env)"
          @click="onEntryClick(env)"
          @keydown.alt.up="onMoveKey($event, env, -1)"
          @keydown.alt.down="onMoveKey($event, env, 1)"
        >
          <img
            v-if="hasIcon(env)"
            class="env-icon"
            :src="iconSrc(env.icon)"
            alt=""
            width="32"
            height="32"
            loading="lazy"
            @error="failedIcons.add(iconKey(env))"
          />
          <span v-else-if="store.compact" class="env-icon initials" aria-hidden="true">{{ initials(env.name) }}</span>
          <span v-else class="env-icon"></span>
          <span v-if="!store.compact" class="text">
            <span class="name">{{ env.name }}</span>
            <span v-if="env.description" class="desc">{{ env.description }}</span>
          </span>
        </button>
        <button
          v-if="env.custom"
          class="edit"
          type="button"
          :aria-label="`Edit environment ${env.name}`"
          title="Edit environment"
          @click="editEnvironment(env)"
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M12 20h9" />
            <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
          </svg>
        </button>
      </li>
    </ul>
    <div class="foot" :class="{ compact: store.compact }">
      <button
        class="new-env"
        type="button"
        aria-label="New environment"
        :title="store.compact ? 'New environment' : undefined"
        @click="formFor = 'new'"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true">
          <path d="M12 5v14M5 12h14" />
        </svg>
        <span v-if="!store.compact">New environment</span>
      </button>
      <!-- The environments.json editor is desktop-only. -->
      <div v-if="store.platform === 'electron' && !store.compact" class="foot-row">
        <button @click="editing = true">Edit categories</button>
        <button title="Re-read environments.json" @click="store.reloadEnvironments()">Reload</button>
      </div>
    </div>
    <EnvironmentsEditor v-if="editing && store.platform === 'electron'" @close="editing = false" />
    <EnvironmentForm
      v-if="formFor !== null"
      :env="formFor === 'new' ? undefined : formFor"
      @close="formFor = null"
    />
  </aside>
</template>

<style scoped>
.side {
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--bg-elev);
  border-right: 1px solid var(--border);
}
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}
h2 {
  margin: 0;
  padding: 12px 14px 8px;
  font-size: 12px;
  text-transform: uppercase;
  letter-spacing: 1.2px;
  color: var(--gold);
}
ul {
  list-style: none;
  margin: 0;
  padding: 0 8px;
  flex: 1;
  overflow-y: auto;
}
li {
  position: relative;
  cursor: grab;
}
/* While dragging: no text selection, a grabbing cursor everywhere, the dragged entry lifted. */
.side.reordering {
  user-select: none;
  cursor: grabbing;
}
.side.reordering li,
.side.reordering .env,
.side.reordering .edit {
  cursor: grabbing;
}
li.dragging {
  opacity: 0.6;
  outline: 1px solid var(--gold);
  outline-offset: -1px;
  background: var(--bg-panel);
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.55);
  z-index: 2;
}
/* The drop indicator: a gold line before or after the entry the pointer is over. */
li.drop-before::before,
li.drop-after::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  height: 2px;
  background: var(--gold-bright);
  border-radius: 1px;
  pointer-events: none;
  z-index: 1;
}
li.drop-before::before {
  top: -3px;
}
li.drop-after::after {
  bottom: -3px;
}
.env {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  text-align: left;
  padding: 8px 10px;
  margin-bottom: 4px;
  background: transparent;
  border: 1px solid transparent;
  border-left: 3px solid transparent;
  cursor: inherit;
}
.env:hover:not(:disabled) {
  background: var(--bg-hover);
  border-color: transparent;
  border-left-color: var(--border);
  color: var(--text);
}
.env.active {
  background: var(--gold-bg);
  border-left-color: var(--gold);
}
.env-icon {
  width: 32px;
  height: 32px;
  flex-shrink: 0;
  object-fit: contain;
  /* the press always lands on the button: a native image drag would cancel the pointer events */
  pointer-events: none;
  -webkit-user-drag: none;
}
.text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.name {
  font-weight: 600;
  color: var(--gold-bright);
}
.desc {
  font-size: 12px;
  color: var(--text-dim);
  line-height: 1.3;
}
/* The pencil of a custom environment: top-right of its entry, only while it is hovered or holds focus. */
.edit {
  position: absolute;
  top: 4px;
  right: 6px;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  opacity: 0;
  color: var(--text-dim);
  background: var(--bg-panel);
  cursor: pointer;
}
li:hover .edit,
li:focus-within .edit,
.edit:focus-visible {
  opacity: 1;
}
@media (hover: none) {
  .edit {
    opacity: 1;
  }
}
.warnings {
  margin: 0 8px 8px;
  padding: 6px 8px;
  font-size: 11px;
  line-height: 1.35;
  color: var(--warn);
  border: 1px solid var(--warn);
  border-radius: var(--radius);
  background: rgba(217, 164, 65, 0.08);
  max-height: 160px;
  overflow-y: auto;
  overflow-wrap: anywhere;
}
.side.compact ul {
  padding: 0 4px;
  scrollbar-gutter: stable;
}
.side.compact .env {
  justify-content: center;
  padding: 4px;
}
/* Compact: the pencil is a small badge on the corner of the icon. */
.side.compact .edit {
  top: 0;
  right: 2px;
  width: 18px;
  height: 18px;
  border-radius: 9px;
}
.initials {
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  font-size: 12px;
  font-weight: 700;
  color: var(--gold-bright);
}
.warn-mini {
  margin: 4px 4px 8px;
  padding: 4px 0;
  text-align: center;
  font-size: 16px;
  line-height: 1;
  color: var(--warn);
  border: 1px solid var(--warn);
  border-radius: var(--radius);
  background: rgba(217, 164, 65, 0.08);
  cursor: help;
}
.warn-mini:focus-visible {
  outline: 2px solid var(--gold);
}
.foot {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px;
  border-top: 1px solid var(--border);
}
.foot.compact {
  padding: 6px 4px;
}
.foot-row {
  display: flex;
  gap: 6px;
}
.foot-row button:first-child {
  flex: 1;
}
.new-env {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  border-color: var(--gold);
  color: var(--gold-bright);
}
.foot.compact .new-env {
  padding: 6px 0;
}
</style>
