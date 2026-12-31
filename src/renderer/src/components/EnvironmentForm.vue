<script lang="ts">
// Module scope: the icons fetched for one item type key and league stay for the whole app session, whichever form asks.
import { api } from '../api'
import { createItemIconLoader, iconsOfRows } from '../utils/itemIcons'

const iconLoader = createItemIconLoader(async (league, key) =>
  iconsOfRows((await api.resolveEnvironment({ envId: 'env-icons', league, force: false, items: [key] })).rows)
)
</script>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import {
  isKnownItemKey,
  MAX_CUSTOM_ENV_DESCRIPTION,
  MAX_CUSTOM_ENV_ITEMS,
  MAX_CUSTOM_ENV_NAME
} from '@shared/customEnvironments'
import { BUILTIN_ENVIRONMENTS, BUILTIN_ITEM_TYPES, isIconUrl, type ItemType } from '@shared/environments'
import type { CustomEnvironment } from '@shared/types'
import { useAppStore } from '../stores/app'
import { useIconSources } from '../utils/iconSrc'
import type { IconChoice } from '../utils/itemIcons'

const props = defineProps<{ env?: CustomEnvironment }>()
const emit = defineEmits<{ close: [] }>()
const store = useAppStore()

const editing = computed(() => props.env !== undefined)

const name = ref(props.env?.name ?? '')
const description = ref(props.env?.description ?? '')
// Every key of the environment, including keys that no longer exist in this build: those are kept on save unless removed.
const selected = ref(new Set(props.env?.items ?? []))
const filter = ref('')
// The icon the user clicked; null = none yet, so the icon of the first selected item type's category applies.
const pickedIcon = ref<string | null>(props.env?.icon ?? null)

const saving = ref(false)
const confirmDelete = ref(false)
const error = ref<string | null>(null)
const nameInput = ref<HTMLInputElement | null>(null)
const dialog = ref<HTMLElement | null>(null)
const iconGroup = ref<HTMLElement | null>(null)
const deleteBtn = ref<HTMLButtonElement | null>(null)
const keepBtn = ref<HTMLButtonElement | null>(null)

// Where the focus was when the dialog opened (the button that opened it): it goes back there when the dialog closes.
const opener = document.activeElement as HTMLElement | null

// The link panel (a native view) must not draw over this dialog. Escape and the Tab trap listen on the document, not on
// the dialog, so they still work when the focused element disappears (focus then falls to the body).
onMounted(() => {
  store.setOverlay('envForm', true)
  document.addEventListener('keydown', onKeydown)
  void nextTick(() => nameInput.value?.focus())
  loadIcons(0)
})
onBeforeUnmount(() => {
  store.setOverlay('envForm', false)
  document.removeEventListener('keydown', onKeydown)
  clearTimeout(iconTimer)
  if (opener && opener.isConnected) opener.focus()
})

// Delete -> Keep swaps the focused button out of the DOM: put the focus on one of the new buttons.
watch(confirmDelete, async (on) => {
  await nextTick()
  // "Keep" (not the destructive button) gets the focus, so a stray Enter cannot delete.
  ;(on ? keepBtn.value : deleteBtn.value)?.focus()
})

// ---- item types ----

/** The selected keys that exist in this build, in the built-in order (the order they are saved in). */
const items = computed(() => BUILTIN_ITEM_TYPES.filter((t) => selected.value.has(t.key)).map((t) => t.key))
/** Selected keys this build does not know (a renamed or removed item type), in their saved order. */
const unavailable = computed(() => [...selected.value].filter((k) => !isKnownItemKey(k)))

const groups = computed(() => {
  const q = filter.value.trim().toLowerCase()
  const out: { id: string; name: string; icon?: string; types: ItemType[] }[] = []
  for (const t of BUILTIN_ITEM_TYPES) {
    if (q && !t.label.toLowerCase().includes(q) && !t.categoryName.toLowerCase().includes(q)) continue
    let g = out[out.length - 1]
    if (!g || g.id !== t.categoryId) {
      g = { id: t.categoryId, name: t.categoryName, icon: t.categoryIcon, types: [] }
      out.push(g)
    }
    g.types.push(t)
  }
  return out
})

function toggle(key: string, on: boolean): void {
  const next = new Set(selected.value)
  if (on) next.add(key)
  else next.delete(key)
  selected.value = next
  touched.items = true
}

function removeUnavailable(): void {
  selected.value = new Set([...selected.value].filter(isKnownItemKey))
  touched.items = true
}

// ---- validation ----

type Field = 'name' | 'description' | 'items'
// A problem is shown once the user has tried to Save or has been in its field (left it, or changed it).
const attempted = ref(false)
const touched = reactive<Record<Field, boolean>>({ name: false, description: false, items: false })

const fieldProblems = computed(() => {
  const out: { field: Field; text: string }[] = []
  const n = name.value.trim()
  if (!n) out.push({ field: 'name', text: 'Name is required.' })
  else if (n.length > MAX_CUSTOM_ENV_NAME) out.push({ field: 'name', text: `Name must be at most ${MAX_CUSTOM_ENV_NAME} characters.` })
  if (description.value.trim().length > MAX_CUSTOM_ENV_DESCRIPTION)
    out.push({ field: 'description', text: `Description must be at most ${MAX_CUSTOM_ENV_DESCRIPTION} characters.` })
  const count = selected.value.size
  if (!count) out.push({ field: 'items', text: 'Pick at least one item type.' })
  else if (count > MAX_CUSTOM_ENV_ITEMS) out.push({ field: 'items', text: `Pick at most ${MAX_CUSTOM_ENV_ITEMS} item types.` })
  return out
})
const invalid = computed(() => fieldProblems.value.length > 0)
const problems = computed(() => fieldProblems.value.filter((p) => attempted.value || touched[p.field]).map((p) => p.text))
const saveTitle = computed(() => (invalid.value ? fieldProblems.value.map((p) => p.text).join(' ') : undefined))

// ---- icons ----

const categoryIcons: IconChoice[] = BUILTIN_ENVIRONMENTS.filter((e) => isIconUrl(e.icon)).map((e) => ({
  url: e.icon!,
  name: e.name
}))

const defaultIcon = computed(() => BUILTIN_ITEM_TYPES.find((t) => selected.value.has(t.key))?.categoryIcon)
const effectiveIcon = computed(() => pickedIcon.value ?? defaultIcon.value ?? null)

const iconsReady = ref(0) // bumped whenever the loader caches another response
const iconsPending = ref(0) // requests this form is waiting for
const iconsDebouncing = ref(false)
const iconsLoading = computed(() => iconsDebouncing.value || iconsPending.value > 0)
const iconsError = ref<string | null>(null)
let iconTimer: ReturnType<typeof setTimeout> | undefined

/** The item icons of the selected item types: the union of what was fetched for each key (the category icons excluded). */
const itemIcons = computed<IconChoice[]>(() => {
  void iconsReady.value
  const league = store.league
  if (!league) return []
  const taken = new Set(categoryIcons.map((c) => c.url))
  const byUrl = new Map<string, IconChoice>()
  for (const key of items.value)
    for (const c of iconLoader.get(league, key) ?? []) if (!taken.has(c.url) && !byUrl.has(c.url)) byUrl.set(c.url, c)
  return [...byUrl.values()].sort((a, b) => a.name.localeCompare(b.name))
})

/**
 * Fetches the icons of the selected item types that have none yet, one request per key (the loader sends at most one
 * per key and league for the whole session, two at a time). Newly selected keys wait `delayMs` first, so ticking
 * several boxes in a row sends one batch.
 */
function loadIcons(delayMs = 400): void {
  clearTimeout(iconTimer)
  iconsError.value = null
  iconsDebouncing.value = false
  const league = store.league
  if (!items.value.length) return
  if (!league) {
    iconsError.value = 'Item icons are available once the prices have loaded.'
    return
  }
  if (items.value.every((k) => iconLoader.get(league, k))) return
  iconsDebouncing.value = true
  iconTimer = setTimeout(() => {
    iconsDebouncing.value = false
    for (const key of items.value) {
      if (iconLoader.get(league, key)) continue
      iconsPending.value++
      iconLoader
        .load(league, key)
        .then(
          () => void iconsReady.value++,
          (e) => {
            iconsError.value = `Could not load item icons: ${e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']*': (Error: )?/, '') : String(e)}`
          }
        )
        .finally(() => void iconsPending.value--)
    }
  }, delayMs)
}
watch(items, () => loadIcons())
// The prices (and so the league) can arrive after the form opened, or the league can change under it.
watch(() => store.league, () => loadIcons(0))

/** The saved icon when it is in neither list (for example while the item icons are still loading). */
const currentExtra = computed<IconChoice | null>(() => {
  const url = effectiveIcon.value
  if (!url || !isIconUrl(url)) return null
  if (categoryIcons.some((c) => c.url === url) || itemIcons.value.some((c) => c.url === url)) return null
  return { url, name: 'Current icon' }
})

// Icons whose image failed to load from every source (for example an item missing from the icon mirror) are left out of
// the grid, except the current one: that stays, as an empty placeholder tile, so the selection is still visible and can
// be kept.
const { src: iconSrc, failed: iconFailed, onError: onIconError } = useIconSources()
const offeredIcons = computed(() => [
  ...(currentExtra.value ? [currentExtra.value] : []),
  ...categoryIcons,
  ...itemIcons.value
])
const gridIcons = computed(() =>
  offeredIcons.value.filter((c) => !iconFailed(c.url) || c.url === effectiveIcon.value)
)
/** More than half of the offered icons failed to load (for example when offline). */
const manyIconsFailed = computed(() => {
  const offered = offeredIcons.value
  return offered.length > 0 && offered.filter((c) => iconFailed(c.url)).length * 2 > offered.length
})

// The roving tab stop: the selected icon, or the first one when the selected icon is not in the grid.
const tabbableIcon = computed(() => {
  const url = effectiveIcon.value
  return url && gridIcons.value.some((c) => c.url === url) ? url : (gridIcons.value[0]?.url ?? null)
})

/** Radio-group keys: the arrows move the selection (and focus) to the neighbouring icon. */
function onIconKey(e: KeyboardEvent): void {
  const keys: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }
  const radios = [...(iconGroup.value?.querySelectorAll<HTMLElement>('[role="radio"]') ?? [])]
  const at = radios.indexOf(e.target as HTMLElement)
  if (at < 0) return
  let to = at
  if (e.key in keys) to = at + keys[e.key]
  else if (e.key === 'Home') to = 0
  else if (e.key === 'End') to = radios.length - 1
  else return
  e.preventDefault()
  const next = radios[Math.max(0, Math.min(radios.length - 1, to))]
  next.focus()
  next.click()
}

// ---- actions ----

async function save(): Promise<void> {
  if (saving.value) return
  if (invalid.value) {
    // The button only looks disabled (so it can be pressed): show what is wrong and go to the first problem.
    attempted.value = true
    const first = fieldProblems.value[0].field
    if (first === 'name') nameInput.value?.focus()
    else if (first === 'description') dialog.value?.querySelector<HTMLElement>('input[data-field="description"]')?.focus()
    else dialog.value?.querySelector<HTMLElement>('input.filter')?.focus()
    return
  }
  saving.value = true
  error.value = null
  const icon = effectiveIcon.value
  const c: CustomEnvironment = {
    id: props.env?.id ?? store.newEnvironmentId(name.value.trim()),
    name: name.value.trim(),
    ...(description.value.trim() ? { description: description.value.trim() } : {}),
    ...(isIconUrl(icon) ? { icon } : {}),
    // Keys this build no longer knows stay unless the user removed them: saving must not silently lose them.
    items: [...items.value, ...unavailable.value]
  }
  const err = await store.saveCustomEnvironment(c)
  saving.value = false
  if (err) error.value = err
  else emit('close')
}

async function remove(): Promise<void> {
  if (!props.env || saving.value) return
  saving.value = true
  error.value = null
  const err = await store.deleteCustomEnvironment(props.env.id)
  saving.value = false
  if (err) {
    error.value = err
    confirmDelete.value = false
  } else emit('close')
}

/** Escape cancels; Tab stays inside the dialog. */
function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    emit('close')
    return
  }
  if (e.key !== 'Tab' || !dialog.value) return
  const focusable = [
    ...dialog.value.querySelectorAll<HTMLElement>('button, input, [tabindex]:not([tabindex="-1"])')
  ].filter((el) => !(el as HTMLButtonElement).disabled && el.tabIndex >= 0)
  if (!focusable.length) return
  const first = focusable[0]
  const last = focusable[focusable.length - 1]
  const active = document.activeElement
  if (e.shiftKey && (active === first || !dialog.value.contains(active))) {
    e.preventDefault()
    last.focus()
  } else if (!e.shiftKey && (active === last || !dialog.value.contains(active))) {
    e.preventDefault()
    first.focus()
  }
}
</script>

<template>
  <div class="backdrop">
    <div ref="dialog" class="modal" role="dialog" aria-modal="true" aria-labelledby="env-form-title">
      <h3 id="env-form-title">{{ editing ? 'Edit environment' : 'New environment' }}</h3>

      <div class="body">
        <label class="field">
          Name
          <input
            ref="nameInput"
            v-model="name"
            type="text"
            :maxlength="MAX_CUSTOM_ENV_NAME"
            autocomplete="off"
            spellcheck="false"
            aria-required="true"
            @blur="touched.name = true"
          />
        </label>
        <label class="field">
          Description (optional)
          <input
            v-model="description"
            data-field="description"
            type="text"
            :maxlength="MAX_CUSTOM_ENV_DESCRIPTION"
            autocomplete="off"
            @blur="touched.description = true"
          />
        </label>

        <fieldset class="types">
          <legend>
            Item types
            <span class="count" aria-live="polite">{{ items.length }} selected</span>
          </legend>
          <p v-if="unavailable.length" class="note gone">
            {{ unavailable.length }} item {{ unavailable.length === 1 ? 'type' : 'types' }} no longer available
            <button type="button" class="link" @click="removeUnavailable">Remove</button>
          </p>
          <input
            v-model="filter"
            class="filter"
            type="search"
            placeholder="Filter item types..."
            aria-label="Filter item types"
            autocomplete="off"
          />
          <div class="type-list">
            <div v-for="g in groups" :key="g.id" class="group" role="group" :aria-label="g.name">
              <div class="group-head">
                <img referrerpolicy="no-referrer" v-if="g.icon" :src="iconSrc(g.icon)" alt="" width="20" height="20" @error="onIconError(g.icon)" />
                <span>{{ g.name }}</span>
              </div>
              <label v-for="t in g.types" :key="t.key" class="check" :title="`${t.label} (${t.categoryName})`">
                <input
                  type="checkbox"
                  :checked="selected.has(t.key)"
                  @change="toggle(t.key, ($event.target as HTMLInputElement).checked)"
                />
                {{ t.label }}
              </label>
            </div>
            <p v-if="!groups.length" class="empty">No item type matches the filter.</p>
          </div>
        </fieldset>

        <div class="icons">
          <div class="label" id="env-form-icon-label">Icon</div>
          <div ref="iconGroup" class="icon-grid" role="radiogroup" aria-labelledby="env-form-icon-label" @keydown="onIconKey">
            <button
              v-for="c in gridIcons"
              :key="c.url"
              type="button"
              class="icon-btn"
              :class="{ on: effectiveIcon === c.url }"
              role="radio"
              :aria-checked="effectiveIcon === c.url"
              :aria-label="iconFailed(c.url) ? `${c.name} (image unavailable)` : c.name"
              :title="c.name"
              :tabindex="tabbableIcon === c.url ? 0 : -1"
              @click="pickedIcon = c.url"
            >
              <span v-if="iconFailed(c.url)" class="icon-missing" aria-hidden="true"></span>
              <img referrerpolicy="no-referrer" v-else :src="iconSrc(c.url)" alt="" width="32" height="32" loading="lazy" @error="onIconError(c.url)" />
            </button>
          </div>
          <p v-if="manyIconsFailed" class="note">Some icons could not be loaded.</p>
          <p v-if="iconsLoading" class="note" role="status">Loading icons...</p>
          <p v-else-if="iconsError" class="note err" role="alert">{{ iconsError }}</p>
        </div>

        <ul v-if="problems.length" class="problems" role="status">
          <li v-for="p in problems" :key="p">{{ p }}</li>
        </ul>
        <p v-if="error" class="error" role="alert">{{ error }}</p>
      </div>

      <div class="actions">
        <template v-if="confirmDelete">
          <span class="confirm" role="alert">Delete this environment? This cannot be undone.</span>
          <button class="danger" :disabled="saving" @click="remove">Delete</button>
          <button ref="keepBtn" :disabled="saving" @click="confirmDelete = false">Keep</button>
        </template>
        <template v-else>
          <button v-if="editing" ref="deleteBtn" class="left danger" :disabled="saving" @click="confirmDelete = true">
            Delete
          </button>
          <button :disabled="saving" @click="emit('close')">Cancel</button>
          <button
            class="primary"
            :class="{ blocked: invalid }"
            :disabled="saving"
            :aria-disabled="invalid"
            :title="saveTitle"
            @click="save"
          >
            {{ saving ? 'Saving...' : 'Save' }}
          </button>
        </template>
      </div>
    </div>
  </div>
</template>

<style scoped>
.backdrop {
  position: fixed;
  inset: 0;
  z-index: 50;
  display: flex;
  /* Anchored near the top, not centered: the dialog's height changes (problems box, icon grid loading) and a centered
     one would move the controls under the pointer. */
  align-items: flex-start;
  justify-content: center;
  padding: 24px;
  background: rgba(0, 0, 0, 0.6);
}
.modal {
  margin-top: 6vh;
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: min(640px, 100%);
  max-height: calc(100% - 6vh);
  padding: 16px;
  background: var(--bg-panel);
  border: 1px solid var(--gold);
  border-radius: var(--radius);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.6);
}
h3 {
  margin: 0;
  color: var(--gold-bright);
}
.body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  overflow-y: auto;
  padding-right: 4px;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: var(--text-dim);
}
.field input,
.filter {
  background: var(--bg);
}
.types {
  margin: 0;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
}
legend,
.label {
  padding: 0 4px;
  font-size: 12px;
  color: var(--text-dim);
}
.count {
  margin-left: 8px;
  color: var(--gold);
}
.type-list {
  max-height: 230px;
  overflow-y: auto;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: 8px 12px;
  align-items: start;
}
.group-head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding-bottom: 2px;
  margin-bottom: 2px;
  font-size: 12px;
  font-weight: 600;
  color: var(--gold-bright);
  border-bottom: 1px solid var(--border);
}
.group-head img {
  object-fit: contain;
}
.check {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 2px 0 2px 4px;
  cursor: pointer;
}
.check:hover {
  background: var(--bg-hover);
}
.check input {
  width: auto;
  padding: 0;
  margin: 0;
  accent-color: var(--gold);
}
.empty {
  margin: 0;
  grid-column: 1 / -1;
  font-size: 12px;
  color: var(--text-dim);
}
.icons {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.icon-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  max-height: 150px;
  overflow-y: auto;
  padding: 4px;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: var(--radius);
}
.icon-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  padding: 0;
  background: transparent;
  border: 1px solid transparent;
}
.icon-btn img {
  width: 32px;
  height: 32px;
  object-fit: contain;
}
.icon-missing {
  box-sizing: border-box;
  width: 32px;
  height: 32px;
  border: 1px dashed var(--text-dim);
  border-radius: var(--radius);
}
.icon-btn.on {
  background: var(--gold-bg);
  border-color: var(--gold);
}
.note {
  margin: 0;
  font-size: 12px;
  color: var(--text-dim);
}
.note.err,
.error {
  color: var(--down);
}
.error {
  margin: 0;
  font-size: 12px;
}
.problems {
  margin: 0;
  padding: 6px 8px 6px 24px;
  font-size: 12px;
  color: var(--warn);
  border: 1px solid var(--warn);
  border-radius: var(--radius);
  background: rgba(217, 164, 65, 0.08);
}
.actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}
.left {
  margin-right: auto;
}
.confirm {
  margin-right: auto;
  font-size: 12px;
  color: var(--warn);
}
.primary {
  border-color: var(--gold);
  color: var(--gold-bright);
}
/* Not pressable in effect, but still focusable and clickable: pressing it shows what is missing. */
.primary.blocked {
  opacity: 0.5;
  cursor: default;
}
.gone {
  margin: 0;
  color: var(--warn);
}
.link {
  padding: 0 4px;
  border: 0;
  background: none;
  color: var(--gold-bright);
  text-decoration: underline;
  cursor: pointer;
}
.danger {
  color: var(--down);
}
</style>
