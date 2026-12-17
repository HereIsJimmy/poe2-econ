<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { DISPLAY_CURRENCIES } from '@shared/settings'
import type { DisplayCurrency } from '@shared/types'
import { useAppStore } from '../stores/app'
import SettingsPanel from './SettingsPanel.vue'

const store = useAppStore()
const now = ref(Date.now())
const showSettings = ref(false)
let timer: ReturnType<typeof setInterval> | undefined
onMounted(() => (timer = setInterval(() => (now.value = Date.now()), 15_000)))
onBeforeUnmount(() => clearInterval(timer))

const updatedText = computed(() => {
  const r = store.resolved
  if (!r || !r.fetchedAt) return ''
  const mins = Math.max(0, Math.floor((now.value - Date.parse(r.fetchedAt)) / 60_000))
  if (mins < 1) return 'updated just now'
  if (mins < 60) return `updated ${mins} min ago`
  const h = Math.floor(mins / 60)
  return `updated ${h} h ${mins % 60} min ago`
})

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
async function onApplyToAll(): Promise<void> {
  const err = await store.applyViewToAllEnvironments()
  if (err) store.error = err
}
</script>

<template>
  <header class="bar">
    <div class="brand">poe2<span>-econ</span></div>

    <label class="field">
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

    <label class="field" title="Rows worth at least this much (in the chosen currency) are marked LOOT">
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
      title="Use this environment's currency and loot filter for all environments (including ones added later) and drop the per-environment overrides"
      @click="onApplyToAll"
    >
      Set to All environments
    </button>
    <span
      v-if="store.hasCustomView"
      class="custom"
      title="This environment has its own currency and loot filter; the other environments use the defaults"
    >
      custom
    </span>

    <span class="spacer" />

    <span v-if="issues.length" class="badge" :class="store.resolved?.stale ? 'warn' : 'err'" :title="issueTitle">
      {{ store.resolved?.stale ? 'stale data' : 'source errors' }} ({{ issues.length }})
    </span>
    <span v-else-if="store.resolved?.stale" class="badge warn">stale data</span>
    <span class="updated">{{ updatedText }}</span>

    <button :disabled="store.loading" title="Force refresh (rate-limited to once per 5 min per source)" @click="store.refresh(true)">
      {{ store.loading ? 'Loading...' : 'Refresh' }}
    </button>
    <div class="settings-wrap">
      <button title="Settings" @click="showSettings = !showSettings">Settings</button>
      <SettingsPanel v-if="showSettings" @close="showSettings = false" />
    </div>
  </header>
</template>

<style scoped>
.bar {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 8px 14px;
  background: var(--bg-elev);
  border-bottom: 1px solid var(--border);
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
