<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { formatUpdated } from '@shared/format'
import { DISPLAY_CURRENCIES } from '@shared/settings'
import type { DisplayCurrency } from '@shared/types'
import { useAppStore } from '../stores/app'
import { isRefreshShortcut } from '../utils/shortcuts'
import SettingsPanel from './SettingsPanel.vue'

const store = useAppStore()
const now = ref(Date.now())
const showSettings = ref(false)
// The link panel (a native view) must not draw over the settings dialog.
watch(showSettings, (open) => store.setOverlay('settings', open))
let timer: ReturnType<typeof setInterval> | undefined

// R refreshes like the Refresh button, except while typing, while loading or while a modal (the categories editor) is open.
function onKeydown(e: KeyboardEvent): void {
  if (!isRefreshShortcut(e) || store.loading || document.querySelector('[aria-modal="true"]')) return
  e.preventDefault()
  void store.refresh(true)
}
onMounted(() => {
  timer = setInterval(() => (now.value = Date.now()), 15_000)
  document.addEventListener('keydown', onKeydown)
})
onBeforeUnmount(() => {
  clearInterval(timer)
  document.removeEventListener('keydown', onKeydown)
})

const updatedText = computed(() => formatUpdated(store.resolved?.fetchedAt, now.value, false))
const updatedShort = computed(() => formatUpdated(store.resolved?.fetchedAt, now.value, true))

// Row-cap notices (source 'limit') are informational and shown as a banner in the table, not as errors.
const issues = computed(() => (store.resolved?.errors ?? []).filter((e) => e.source !== 'limit'))
const issueTitle = computed(() =>
  issues.value.map((e) => `${e.source}: ${e.message}`).join('\n')
)

// Controls are uncontrolled DOM values: after a rejected update, snap them back to the store.
async function onLeague(e: Event): Promise<void> {
  const el = e.target as HTMLSelectElement
  const err = await store.updateSettings({ league: el.value })
  if (err) store.error = err
  el.value = store.league ?? ''
}
async function onCurrency(e: Event): Promise<void> {
  const el = e.target as HTMLSelectElement
  const err = await store.updateView({ displayCurrency: el.value as DisplayCurrency })
  if (err) store.error = err
  el.value = store.view.displayCurrency
}
async function onThreshold(e: Event): Promise<void> {
  const el = e.target as HTMLInputElement
  const v = Number(el.value)
  if (el.value.trim() !== '' && Number.isFinite(v) && v >= 0) {
    const err = await store.updateView({ lootThreshold: v })
    if (err) store.error = err
  }
  el.value = String(store.view.lootThreshold)
}
async function onLootCurrency(e: Event): Promise<void> {
  const el = e.target as HTMLSelectElement
  const err = await store.updateView({ lootCurrency: el.value as DisplayCurrency })
  if (err) store.error = err
  el.value = store.view.lootCurrency
}
async function toggleMode(): Promise<void> {
  const err = await store.setDisplayMode(store.compact ? 'normal' : 'compact')
  if (err) store.error = err
}
async function onApplyToAll(): Promise<void> {
  const err = await store.applyViewToAllEnvironments()
  if (err) store.error = err
}
</script>

<template>
  <header class="bar" :class="{ compact: store.compact }">
    <div class="brand">poe2<span>-econ</span></div>

    <label v-if="!store.compact" class="field">
      League
      <select :value="store.league ?? ''" :disabled="!store.leagues.length" @change="onLeague">
        <option v-for="l in store.leagues" :key="l.id" :value="l.id">{{ l.name }}</option>
      </select>
    </label>

    <label class="field">
      Currency
      <select :value="store.view.displayCurrency" @change="onCurrency">
        <option v-for="c in DISPLAY_CURRENCIES" :key="c" :value="c">{{ c }}</option>
      </select>
    </label>

    <label class="field" title="Rows worth at least this much (in the chosen currency) are highlighted">
      Loot &ge;
      <input
        class="num"
        type="number"
        min="0"
        step="any"
        :value="store.view.lootThreshold"
        @change="onThreshold"
      />
      <select :value="store.view.lootCurrency" aria-label="Loot threshold currency" @change="onLootCurrency">
        <option v-for="c in DISPLAY_CURRENCIES" :key="c" :value="c">{{ c }}</option>
      </select>
    </label>

    <button
      class="apply-all"
      :disabled="!store.canApplyViewToAll"
      title="Use this category's currency and loot filter for all categories (including ones added later) and drop the per-category overrides"
      aria-label="Set to All categories"
      @click="onApplyToAll"
    >
      {{ store.compact ? 'All' : 'Set to All categories' }}
    </button>
    <span
      v-if="store.hasCustomView"
      class="custom"
      title="This category has its own currency and loot filter; the other categories use the defaults"
    >
      custom
    </span>

    <span class="spacer" />

    <span v-if="issues.length" class="badge" :class="store.resolved?.stale ? 'warn' : 'err'" :title="issueTitle">
      {{ store.resolved?.stale ? 'stale data' : 'source errors' }} ({{ issues.length }})
    </span>
    <span v-else-if="store.resolved?.stale" class="badge warn">stale data</span>
    <span v-if="!store.compact" class="updated">{{ updatedText }}</span>
    <span v-else-if="updatedShort" class="updated short" :title="updatedText">
      {{ updatedShort }}
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7v5l3 2" />
      </svg>
    </span>

    <button
      class="mode-toggle"
      type="button"
      aria-label="Compact view"
      :aria-pressed="store.compact"
      :title="store.compact ? 'Compact view is on (click for Normal view)' : 'Switch to Compact view'"
      @click="toggleMode"
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
        <path d="M4 5h16M4 10h16M4 14h16M4 19h16" />
      </svg>
    </button>

    <button
      class="icon-btn"
      type="button"
      aria-label="Refresh"
      aria-keyshortcuts="R"
      :aria-busy="store.loading"
      :disabled="store.loading"
      :title="store.loading ? 'Loading...' : 'Refresh (R) - rate-limited to once per 5 min per source'"
      @click="store.refresh(true)"
    >
      <svg
        :class="{ spinning: store.loading }"
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="M21 4v6h-6" />
        <path d="M18.36 15.36A7.5 7.5 0 1 1 19 8.5L21 10" />
      </svg>
    </button>
    <div class="settings-wrap">
      <button
        class="icon-btn"
        type="button"
        aria-label="Settings"
        :aria-expanded="showSettings"
        title="Settings"
        @click="showSettings = !showSettings"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="3" />
          <path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M5.3 18.7l1.8-1.8M16.9 7.1l1.8-1.8" />
          <circle cx="12" cy="12" r="7" />
        </svg>
      </button>
      <SettingsPanel v-if="showSettings" @close="showSettings = false" />
    </div>
  </header>
</template>

<style scoped>
.bar {
  display: flex;
  flex-wrap: wrap; /* on a narrow window the controls wrap instead of pushing Refresh/Settings off screen */
  align-items: center;
  gap: 8px 14px;
  padding: 8px 14px;
  background: var(--bg-elev);
  border-bottom: 1px solid var(--border);
}
.bar.compact {
  gap: 8px;
  padding: 6px 10px;
}
.brand {
  font-size: 18px;
  font-weight: 700;
  letter-spacing: 0.5px;
  color: var(--gold-bright);
}
.brand span {
  color: var(--text-dim);
  font-weight: 400;
}
.field {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--text-dim);
  font-size: 13px;
}
.num {
  width: 70px;
}
.apply-all {
  white-space: nowrap;
}
.custom {
  font-size: 11px;
  padding: 1px 7px;
  border-radius: 10px;
  border: 1px solid var(--border);
  color: var(--text-dim);
  cursor: help;
}
.spacer {
  flex: 1;
}
.updated {
  color: var(--text-dim);
  font-size: 13px;
}
.mode-toggle,
.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 5px 7px;
}
.spinning {
  animation: spin 0.9s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
@media (prefers-reduced-motion: reduce) {
  .spinning {
    animation: none;
  }
}
.mode-toggle[aria-pressed='true'] {
  border-color: var(--gold);
  color: var(--gold-bright);
  background: var(--gold-bg);
}
.updated.short {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
}
.badge {
  font-size: 12px;
  padding: 2px 8px;
  border-radius: 10px;
  border: 1px solid;
  cursor: help;
}
.badge.warn {
  color: var(--warn);
  border-color: var(--warn);
}
.badge.err {
  color: var(--down);
  border-color: var(--down);
}
.settings-wrap {
  position: relative;
}
</style>
