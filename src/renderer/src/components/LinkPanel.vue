<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { itemLinkName } from '@shared/links'
import type { LinkPanelRect } from '@shared/types'
import { api } from '../api'
import { useAppStore } from '../stores/app'
import { isEditableTarget } from '../utils/shortcuts'

// Desktop only. The page itself is a native view the main process lays over `.body`; this component draws the header
// and reports where the body is.
const store = useAppStore()

const siteLabel = computed(() => (store.linkPanel?.site === 'poe2db' ? 'PoE2DB' : 'Wiki'))
const itemName = computed(() => itemLinkName(store.linkPanel?.name ?? ''))
// The page title; a bare URL (pages without a <title>) says nothing, so the item name stands in.
const title = computed(() => {
  const t = store.linkState?.title?.trim()
  return t && !/^https?:/i.test(t) ? t : itemName.value
})
const loading = computed(() => store.linkState?.loading ?? true)
const canGoBack = computed(() => store.linkState?.canGoBack === true)
const ariaLabel = computed(() => `${store.linkPanel?.site === 'poe2db' ? 'PoE2DB' : 'PoE2 Wiki'}: ${itemName.value}`)

// ---- reporting the body rect to the main process (batched per frame, identical rects are not resent) ----

const body = ref<HTMLElement | null>(null)
let lastSent: LinkPanelRect | null | undefined
let frame = 0

function report(): void {
  frame = 0
  const el = body.value
  let rect: LinkPanelRect | null = null
  if (el && !store.overlayOpen) {
    const r = el.getBoundingClientRect()
    rect = { x: r.x, y: r.y, width: r.width, height: r.height }
  }
  const same =
    lastSent !== undefined &&
    (rect === null
      ? lastSent === null
      : lastSent !== null &&
        lastSent.x === rect.x &&
        lastSent.y === rect.y &&
        lastSent.width === rect.width &&
        lastSent.height === rect.height)
  if (same) return
  lastSent = rect
  api.setLinkPanelBounds(rect)
}

function schedule(): void {
  if (!frame) frame = requestAnimationFrame(report)
}

let observer: ResizeObserver | undefined

// ---- Escape closes the panel (when focus is in the app; while focus is in the page, the main process handles it) ----

function onKeydown(e: KeyboardEvent): void {
  if (e.key !== 'Escape' || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.repeat || e.isComposing) return
  if (e.defaultPrevented || isEditableTarget(e.target) || store.overlayOpen) return
  store.closeLink()
}

onMounted(() => {
  if (body.value) {
    observer = new ResizeObserver(schedule)
    observer.observe(body.value)
  }
  window.addEventListener('resize', schedule)
  document.addEventListener('keydown', onKeydown)
  schedule()
})
onBeforeUnmount(() => {
  observer?.disconnect()
  window.removeEventListener('resize', schedule)
  document.removeEventListener('keydown', onKeydown)
  if (frame) cancelAnimationFrame(frame)
  frame = 0
  api.setLinkPanelBounds(null)
})
watch(() => store.overlayOpen, schedule)
</script>

<template>
  <aside class="panel" :class="{ compact: store.compact }" :aria-label="ariaLabel">
    <header class="head">
      <span class="badge">{{ siteLabel }}</span>
      <span class="title" :title="title">{{ title }}</span>
      <span v-if="loading" class="loading-text" role="status">Loading...</span>
      <button class="icon-btn" type="button" aria-label="Back" title="Back" :disabled="!canGoBack" @click="api.linkPanelBack()">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M19 12H5M12 19l-7-7 7-7" />
        </svg>
      </button>
      <button class="icon-btn" type="button" aria-label="Open in browser" title="Open in browser" @click="api.linkPanelOpenExternal()">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
          <path d="M15 3h6v6" />
          <path d="M10 14 21 3" />
        </svg>
      </button>
      <button class="icon-btn" type="button" aria-label="Close" title="Close (Esc)" @click="store.closeLink()">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M6 6l12 12M18 6 6 18" />
        </svg>
      </button>
      <div v-if="loading" class="bar" aria-hidden="true" />
    </header>
    <div ref="body" class="body">
      <p v-if="store.overlayOpen" class="hidden-note">Hidden while a dialog is open</p>
    </div>
  </aside>
</template>

<style scoped>
/* Normal mode: a fixed share of the main area. Compact: the free space right of the table. */
.panel {
  flex: 0 0 clamp(380px, 40%, 720px);
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  border-left: 1px solid var(--border);
  background: var(--bg-elev);
}
/* A class from the store, not `:global(.shell.compact) .panel`: Vue compiles that to a bare `.shell.compact` rule. */
.panel.compact {
  flex: 1 1 auto;
  min-width: 360px;
}
.head {
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
  height: 34px;
  flex: 0 0 auto;
  padding: 0 8px 0 12px;
  border-bottom: 1px solid var(--border);
}
.badge {
  flex: 0 0 auto;
  padding: 0 6px;
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.4px;
  border: 1px solid var(--border);
  border-radius: 8px;
  color: var(--text-dim);
}
.title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
  color: var(--gold);
}
.loading-text {
  flex: 0 0 auto;
  font-size: 12px;
  color: var(--text-dim);
}
.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 4px 6px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: transparent;
  color: var(--text-dim);
  cursor: pointer;
}
.icon-btn:hover:not(:disabled) {
  color: var(--gold);
  border-color: var(--gold);
  background: var(--bg-hover);
}
.icon-btn:disabled {
  opacity: 0.4;
  cursor: default;
}
.icon-btn:focus-visible {
  outline: 2px solid var(--gold);
  outline-offset: 1px;
}
.bar {
  position: absolute;
  left: 0;
  right: 0;
  bottom: -1px;
  height: 2px;
  overflow: hidden;
  background: transparent;
}
.bar::before {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  width: 30%;
  background: var(--gold);
  animation: slide 1.1s ease-in-out infinite;
}
@keyframes slide {
  from {
    left: -30%;
  }
  to {
    left: 100%;
  }
}
.body {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--bg);
}
.hidden-note {
  margin: 0;
  color: var(--text-dim);
  font-size: 13px;
}
</style>
