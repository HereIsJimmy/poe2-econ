<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { convertValue, formatNumber, formatPercent } from '@shared/format'
import { itemLinkName, poe2DbUrl, poe2WikiSearchUrl } from '@shared/links'
import type { LinkSite, ResolvedEnvironment, Row } from '@shared/types'
import { api } from '../api'
import { useAppStore } from '../stores/app'
import { iconSrc } from '../utils/iconSrc'
import Sparkline from './Sparkline.vue'

const props = defineProps<{ resolved: ResolvedEnvironment }>()
const store = useAppStore()

type SortKey = 'name' | 'value' | 'volume' | 'change'
const sortKey = ref<SortKey>('value')
const sortDir = ref<'asc' | 'desc'>('desc')
const filter = ref('')
const activeCats = ref<Set<string>>(new Set())

// Notices about the web response being capped are informational, not failures.
const bannerClass = computed(() =>
  (props.resolved.stale && props.resolved.rows.length) || props.resolved.errors.every((e) => e.source === 'limit')
    ? 'warn'
    : 'err'
)

const core = computed(() => props.resolved.core)
const settings = computed(() => store.settings)

const categories = computed(() => {
  const counts = new Map<string, number>()
  for (const r of props.resolved.rows) counts.set(r.categoryLabel, (counts.get(r.categoryLabel) ?? 0) + 1)
  // A capped web response carries the real totals; otherwise the chips count the rows that are here.
  const totals = props.resolved.categoryTotals
  const labels = totals ? Object.keys(totals) : [...counts.keys()]
  return labels.map((label) => ({ label, count: totals?.[label] ?? counts.get(label) ?? 0, shown: counts.get(label) ?? 0 }))
})

// A chip can outlive its category (environment or league switch): drop it so it cannot hide every row.
watch(categories, (cats) => {
  const present = new Set(cats.map((c) => c.label))
  const kept = [...activeCats.value].filter((c) => present.has(c))
  if (kept.length !== activeCats.value.size) activeCats.value = new Set(kept)
})

// Icons that failed to load (new poe.ninja items are missing from the mirror until it is refreshed): the image is
// hidden, but keeps its size so the layout does not shift.
const failedIcons = ref(new Set<string>())
const iconFailed = (url: string | undefined): boolean => failedIcons.value.has(iconSrc(url) ?? '')
function onIconError(url: string | undefined): void {
  const src = iconSrc(url)
  if (src) failedIcons.value.add(src)
}

function currencyIcon(id: string): string | undefined {
  return core.value?.items.find((i) => i.id === id)?.image
}
const displayIcon = computed(() => currencyIcon(store.view.displayCurrency))
const primaryIcon = computed(() => (core.value ? currencyIcon(core.value.primary) : undefined))

function displayValue(r: Row): number | null {
  return core.value ? convertValue(r.valuePrimary, core.value, store.view.displayCurrency) : null
}
function isLoot(r: Row): boolean {
  const v = core.value ? convertValue(r.valuePrimary, core.value, store.view.lootCurrency) : null
  return v !== null && v >= store.view.lootThreshold
}
function lowConfidence(r: Row): string | null {
  if (r.kind === 'exchange' && r.volumePrimary !== undefined && r.volumePrimary < settings.value.minVolume)
    return `Low confidence: only ${formatNumber(r.volumePrimary)} ${core.value?.primary ?? ''} traded per hour (minimum ${formatNumber(settings.value.minVolume)})`
  if (r.kind === 'stash' && r.listingCount !== undefined && r.listingCount < settings.value.minListings)
    return `Low confidence: only ${r.listingCount} listings (minimum ${settings.value.minListings})`
  return null
}
function valueTitle(r: Row): string {
  if (!core.value) return ''
  const parts = (['divine', 'exalted', 'chaos'] as const).map((c) => {
    const v = convertValue(r.valuePrimary, core.value!, c)
    return v === null ? null : `${formatNumber(v)} ${c}`
  })
  return parts.filter(Boolean).join(' = ')
}
function volumeSortValue(r: Row): number {
  return r.kind === 'exchange' ? (r.volumePrimary ?? -1) : (r.listingCount ?? -1)
}

const rows = computed(() => {
  const q = filter.value.trim().toLowerCase()
  const present = new Set(categories.value.map((c) => c.label))
  const cats = new Set([...activeCats.value].filter((c) => present.has(c)))
  let list = props.resolved.rows.filter((r) => {
    if (cats.size && !cats.has(r.categoryLabel)) return false
    if (!q) return true
    return [r.name, r.baseType, r.variant, r.categoryLabel].some((s) => s?.toLowerCase().includes(q))
  })
  const dir = sortDir.value === 'asc' ? 1 : -1
  const key = sortKey.value
  list = [...list].sort((a, b) => {
    if (key === 'name') return a.name.localeCompare(b.name) * dir
    const av = key === 'value' ? a.valuePrimary : key === 'volume' ? volumeSortValue(a) : (a.change7d ?? -Infinity)
    const bv = key === 'value' ? b.valuePrimary : key === 'volume' ? volumeSortValue(b) : (b.change7d ?? -Infinity)
    return av === bv ? a.name.localeCompare(b.name) : (av - bv) * dir
  })
  return list
})

// Compact keeps only the base type / variant under the name (the item type label is dropped).
function subText(r: Row): string {
  return [r.baseType, r.variant].filter(Boolean).join(' - ')
}

// The volume column is hidden in compact: do not leave the table sorted by it.
watch(
  () => store.compact,
  (c) => {
    if (c && sortKey.value === 'volume') {
      sortKey.value = 'value'
      sortDir.value = 'desc'
    }
  }
)

// Desktop: a plain left click shows the page in the panel; Ctrl/Shift/Meta or another button keeps the link's
// default (the system browser). The web version keeps the default (a new tab). Alt+click would download the link in
// Chromium, so it opens the page explicitly (desktop: the system browser, web: a new tab).
function onLinkClick(e: MouseEvent, site: LinkSite, name: string): void {
  if (e.button !== 0) return
  if (e.altKey) {
    e.preventDefault()
    const href = (e.currentTarget as HTMLAnchorElement | null)?.href
    if (href) window.open(href, '_blank', 'noopener,noreferrer')
    return
  }
  if (!api.hasLinkPanel || e.ctrlKey || e.metaKey || e.shiftKey) return
  e.preventDefault()
  store.openLink(site, name)
}
function isActiveLink(site: LinkSite, name: string): boolean {
  return store.linkPanel?.site === site && store.linkPanel.name === name
}
function linkTitle(site: LinkSite, name: string): string {
  const n = itemLinkName(name)
  if (site === 'wiki')
    return api.hasLinkPanel ? `Show ${n} from the PoE2 Wiki here (Ctrl+click: browser)` : `Search ${n} on the PoE2 Wiki`
  return api.hasLinkPanel ? `Show ${n} from PoE2DB here (Ctrl+click: browser)` : `${n} on PoE2DB`
}

const lootCount = computed(() => props.resolved.rows.filter(isLoot).length)

function sortBy(k: SortKey): void {
  if (sortKey.value === k) sortDir.value = sortDir.value === 'asc' ? 'desc' : 'asc'
  else {
    sortKey.value = k
    sortDir.value = k === 'name' ? 'asc' : 'desc'
  }
}
function arrow(k: SortKey): string {
  return sortKey.value === k ? (sortDir.value === 'asc' ? '▲' : '▼') : ''
}
function toggleCat(label: string): void {
  const s = new Set(activeCats.value)
  if (s.has(label)) s.delete(label)
  else s.add(label)
  activeCats.value = s
}
</script>

<template>
  <section class="wrap" :class="{ compact: store.compact, 'panel-open': store.linkPanel !== null }">
    <div v-if="store.error" class="banner err">{{ store.error }}</div>
    <div v-if="resolved.errors.length" class="banner" :class="bannerClass">
      <div v-for="(e, i) in resolved.errors" :key="i">{{ e.source }}: {{ e.message }}</div>
    </div>

    <div class="tools">
      <input v-model="filter" class="search" type="search" placeholder="Filter by name..." />
      <div class="chips">
        <button
          v-for="c in categories"
          :key="c.label"
          class="chip"
          :class="{ on: activeCats.has(c.label) }"
          :title="c.shown !== c.count ? `${c.shown} of ${c.count} shown` : undefined"
          @click="toggleCat(c.label)"
        >
          {{ c.label }} <span class="n">{{ c.count }}</span>
        </button>
      </div>
      <span class="summary">{{ rows.length }} items &middot; {{ lootCount }} worth looting</span>
    </div>

    <div v-if="!resolved.rows.length" class="empty">No items found for this category in {{ resolved.league }}.</div>
    <div v-else-if="!rows.length" class="empty">No items match the current filter.</div>
    <div v-else class="scroll">
      <table :class="{ compact: store.compact }">
        <thead>
          <tr>
            <th class="icon-col" />
            <th class="sortable" @click="sortBy('name')">Item {{ arrow('name') }}</th>
            <th class="sortable num" @click="sortBy('value')">
              Value ({{ store.view.displayCurrency }}) {{ arrow('value') }}
            </th>
            <th v-if="!store.compact" class="sortable num" @click="sortBy('volume')">Volume/h &middot; Listings {{ arrow('volume') }}</th>
            <th class="sortable" @click="sortBy('change')">7 days {{ arrow('change') }}</th>
            <th class="links-col" />
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="r in rows"
            :key="r.key"
            :class="{ loot: isLoot(r), dim: lowConfidence(r) !== null }"
            :title="lowConfidence(r) ?? undefined"
          >
            <td class="icon-col">
              <img
                :src="iconSrc(r.icon)"
                :class="{ broken: iconFailed(r.icon) }"
                alt=""
                width="32"
                height="32"
                loading="lazy"
                @error="onIconError(r.icon)"
              />
            </td>
            <td>
              <div class="name" :title="store.compact ? r.name : undefined">
                {{ r.name }}
                <span v-if="r.corrupted" class="corrupted">corrupted</span>
              </div>
              <div v-if="!store.compact || subText(r)" class="sub">
                <span v-if="!store.compact" class="cat">{{ r.categoryLabel }}</span>
                <span v-if="r.baseType || r.variant" class="base">{{ subText(r) }}</span>
              </div>
            </td>
            <td class="num" :title="valueTitle(r)">
              <span class="val">
                {{ displayValue(r) === null ? '-' : formatNumber(displayValue(r)!) }}
                <img
                  v-if="displayIcon"
                  :src="iconSrc(displayIcon)"
                  alt=""
                  class="cur"
                  :class="{ broken: iconFailed(displayIcon) }"
                  width="18"
                  height="18"
                  @error="onIconError(displayIcon)"
                />
              </span>
            </td>
            <td v-if="!store.compact" class="num">
              <template v-if="r.kind === 'exchange'">
                <span v-if="r.volumePrimary !== undefined">
                  {{ formatNumber(r.volumePrimary) }}
                  <img
                    v-if="primaryIcon"
                    :src="iconSrc(primaryIcon)"
                    alt=""
                    class="cur"
                    :class="{ broken: iconFailed(primaryIcon) }"
                    width="14"
                    height="14"
                    @error="onIconError(primaryIcon)"
                  />
                </span>
                <span v-else class="dimtext">-</span>
              </template>
              <template v-else>
                <span v-if="r.listingCount !== undefined">{{ r.listingCount }} listed</span>
                <span v-else class="dimtext">-</span>
              </template>
            </td>
            <td>
              <div class="trend">
                <Sparkline :data="r.sparkline" :change="r.change7d" />
                <span
                  v-if="r.change7d !== undefined && !store.compact"
                  class="pct"
                  :class="r.change7d > 0 ? 'up' : r.change7d < 0 ? 'down' : ''"
                >
                  {{ formatPercent(r.change7d) }}
                </span>
              </div>
            </td>
            <td class="links-col">
              <a
                class="link-btn"
                :class="{ on: isActiveLink('wiki', r.name) }"
                :aria-current="isActiveLink('wiki', r.name) ? 'true' : undefined"
                :href="poe2WikiSearchUrl(r.name)"
                target="_blank"
                rel="noopener noreferrer"
                :title="linkTitle('wiki', r.name)"
                @click="onLinkClick($event, 'wiki', r.name)"
                >Wiki</a
              >
              <a
                class="link-btn"
                :class="{ on: isActiveLink('poe2db', r.name) }"
                :aria-current="isActiveLink('poe2db', r.name) ? 'true' : undefined"
                :href="poe2DbUrl(r.name)"
                target="_blank"
                rel="noopener noreferrer"
                :title="linkTitle('poe2db', r.name)"
                @click="onLinkClick($event, 'poe2db', r.name)"
                >PoE2DB</a
              >
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>

<style scoped>
.wrap {
  display: flex;
  flex-direction: column;
  min-height: 0;
  flex: 1;
}
.banner {
  padding: 6px 14px;
  font-size: 12px;
  border-bottom: 1px solid var(--border);
}
.banner.err {
  background: rgba(217, 98, 90, 0.12);
  color: var(--down);
}
.banner.warn {
  background: rgba(217, 164, 65, 0.1);
  color: var(--warn);
}
.tools {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border);
}
.search {
  width: 220px;
}
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  flex: 1;
}
.chip {
  border-radius: 12px;
  padding: 2px 10px;
  font-size: 12px;
  color: var(--text-dim);
}
.chip .n {
  opacity: 0.7;
}
.chip.on {
  border-color: var(--gold);
  background: var(--gold-bg);
  color: var(--gold-bright);
}
.summary {
  color: var(--text-dim);
  font-size: 12px;
}
.empty {
  margin: 48px auto;
  color: var(--text-dim);
}
.scroll {
  flex: 1;
  overflow: auto;
  min-height: 0;
}
table {
  width: 100%;
  border-collapse: collapse;
}
th {
  position: sticky;
  top: 0;
  z-index: 1;
  text-align: left;
  padding: 8px 12px;
  font-size: 12px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.6px;
  color: var(--gold);
  background: var(--bg-elev);
  border-bottom: 1px solid var(--border);
  white-space: nowrap;
  user-select: none;
}
th.sortable {
  cursor: pointer;
}
th.sortable:hover {
  color: var(--gold-bright);
}
td {
  padding: 5px 12px;
  border-bottom: 1px solid #251f1a;
  vertical-align: middle;
}
.num {
  text-align: right;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
th.num {
  text-align: right;
}
.icon-col {
  width: 52px;
  padding-right: 0;
}
.icon-col img {
  display: block;
  object-fit: contain;
}
.links-col {
  white-space: nowrap;
  width: 1%;
  text-align: right;
}
.link-btn {
  display: inline-block;
  padding: 2px 8px;
  font-size: 11px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  color: var(--text-dim);
  text-decoration: none;
  margin-left: 4px;
}
.link-btn:hover,
.link-btn.on {
  color: var(--gold);
  border-color: var(--gold);
  background: var(--bg-hover);
}
.link-btn:focus-visible {
  outline: 2px solid var(--gold);
  outline-offset: 1px;
}
tbody tr:hover {
  background: var(--bg-hover);
}
tr.loot {
  background: var(--gold-bg);
  box-shadow: inset 3px 0 0 var(--gold);
}
tr.loot:hover {
  background: rgba(200, 163, 90, 0.2);
}
tr.dim td {
  opacity: 0.5;
}
.name {
  font-weight: 600;
}
.corrupted {
  margin-left: 6px;
  font-size: 11px;
  color: var(--down);
}
.sub {
  display: flex;
  gap: 8px;
  align-items: center;
  margin-top: 1px;
}
.cat {
  font-size: 10px;
  padding: 0 6px;
  border: 1px solid var(--border);
  border-radius: 8px;
  color: var(--text-dim);
}
.base {
  font-size: 12px;
  color: var(--text-dim);
}
.val {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-weight: 600;
  color: var(--gold-bright);
}
.cur {
  vertical-align: middle;
  object-fit: contain;
}
.broken {
  visibility: hidden;
}
.dimtext {
  color: var(--text-dim);
}
.trend {
  display: flex;
  align-items: center;
  gap: 8px;
}
.pct {
  min-width: 52px;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--text-dim);
}
.pct.up {
  color: var(--up);
}
.pct.down {
  color: var(--down);
}
.wrap.compact .tools {
  padding: 6px 10px;
  gap: 8px;
}
/* With the link panel open in compact the column is only as wide as the table: the banners and the tools row
   add nothing to its natural width (width 0) and then fill it (min-width 100%), wrapping onto more lines. */
.wrap.compact.panel-open .banner,
.wrap.compact.panel-open .tools {
  width: 0;
  min-width: 100%;
  box-sizing: border-box;
}
table.compact {
  width: auto;
}
table.compact th,
table.compact td {
  white-space: nowrap;
  padding: 3px 8px;
}
table.compact .icon-col {
  width: auto;
  padding-right: 0;
}
/* A percentage width would make an auto-width table stretch to fill its container. */
table.compact .links-col {
  width: auto;
}
table.compact .name,
table.compact .base {
  display: block;
  max-width: 320px;
  overflow: hidden;
  text-overflow: ellipsis;
}
table.compact .icon-col img {
  width: 24px;
  height: 24px;
}
</style>
