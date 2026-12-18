<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { useAppStore } from '../stores/app'

const emit = defineEmits<{ close: [] }>()
const store = useAppStore()

const text = ref('')
const loaded = ref(false)
const saving = ref(false)
const error = ref<string | null>(null)
const warnings = ref<string[]>([])
const saved = ref(false)
const area = ref<HTMLTextAreaElement | null>(null)

// The link panel (a native view) must not draw over this dialog.
onMounted(() => store.setOverlay('editor', true))
onUnmounted(() => store.setOverlay('editor', false))

onMounted(async () => {
  try {
    text.value = await store.readEnvironmentsText()
    loaded.value = true
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  }
  area.value?.focus()
})

async function save(): Promise<void> {
  saving.value = true
  error.value = null
  saved.value = false
  try {
    warnings.value = await store.saveEnvironmentsText(text.value)
    saved.value = true
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    saving.value = false
  }
}

async function openExternal(): Promise<void> {
  await store.openEnvironmentsFile()
}
</script>

<template>
  <div class="backdrop" @mousedown.self="emit('close')" @keydown.esc="emit('close')">
    <div class="modal" role="dialog" aria-modal="true" aria-labelledby="env-editor-title">
      <h3 id="env-editor-title">Edit categories</h3>
      <p class="hint">
        A JSON array of categories (<code>//</code> and <code>/* */</code> comments and trailing commas are fine).
        An entry with the id of a built-in category overrides it.
      </p>
      <textarea
        ref="area"
        v-model="text"
        class="editor"
        spellcheck="false"
        aria-label="Categories JSON"
        :disabled="!loaded"
        @input="saved = false"
      />
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <div v-if="warnings.length" class="warnings" role="alert">
        <strong>Problems found (those entries are skipped)</strong>
        <div v-for="(w, i) in warnings" :key="i">{{ w }}</div>
      </div>
      <p v-else-if="saved" class="ok" role="status">Saved.</p>
      <div class="actions">
        <button v-if="store.platform === 'electron'" class="left" @click="openExternal">Open in external editor</button>
        <button @click="emit('close')">Close</button>
        <button class="primary" :disabled="!loaded || saving" @click="save">{{ saving ? 'Saving...' : 'Save' }}</button>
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
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(0, 0, 0, 0.6);
}
.modal {
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: min(760px, 100%);
  max-height: 100%;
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
.hint {
  margin: 0;
  font-size: 12px;
  color: var(--text-dim);
}
.editor {
  flex: 1;
  min-height: 260px;
  resize: vertical;
  padding: 8px;
  font-family: Consolas, 'Courier New', monospace;
  font-size: 13px;
  line-height: 1.4;
  tab-size: 2;
  white-space: pre;
  color: var(--text);
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: var(--radius);
}
.editor:focus {
  outline: 1px solid var(--gold);
}
.error {
  margin: 0;
  font-size: 12px;
  color: var(--down);
}
.ok {
  margin: 0;
  font-size: 12px;
  color: var(--up);
}
.warnings {
  padding: 6px 8px;
  font-size: 12px;
  line-height: 1.35;
  color: var(--warn);
  border: 1px solid var(--warn);
  border-radius: var(--radius);
  background: rgba(217, 164, 65, 0.08);
  max-height: 140px;
  overflow-y: auto;
  overflow-wrap: anywhere;
}
.actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
.left {
  margin-right: auto;
}
.primary {
  border-color: var(--gold);
  color: var(--gold-bright);
}
</style>
