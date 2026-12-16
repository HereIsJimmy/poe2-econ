<script setup lang="ts">
import { ref } from 'vue'
import { useAppStore } from '../stores/app'

const emit = defineEmits<{ close: [] }>()
const store = useAppStore()

const minVolume = ref(store.settings.minVolume)
const minListings = ref(store.settings.minListings)
const contact = ref(store.settings.contact)
const error = ref<string | null>(null)

async function save(): Promise<void> {
  error.value = await store.updateSettings({
    minVolume: Number(minVolume.value) || 0,
    minListings: Number(minListings.value) || 0,
    // On the web the contact is server configuration, so it is not part of the patch.
    ...(store.platform === 'electron' ? { contact: contact.value } : {})
  })
  if (!error.value) emit('close')
}
</script>

<template>
  <div class="panel">
    <label>
      Min volume (per hour, in {{ store.resolved?.core?.primary ?? 'primary currency' }})
      <input v-model.number="minVolume" type="number" min="0" step="any" />
    </label>
    <label>
      Min listings (stash items)
      <input v-model.number="minListings" type="number" min="0" step="1" />
    </label>
    <label v-if="store.platform === 'electron'">
      Contact for the poe.ninja User-Agent (optional)
      <input v-model="contact" type="text" maxlength="200" placeholder="e-mail, Discord or site" />
    </label>
    <p v-if="error" class="error">{{ error }}</p>
    <p class="hint">Rows below the minimums are dimmed as low confidence.</p>
    <div class="actions">
      <button @click="emit('close')">Cancel</button>
      <button class="primary" @click="save">Save</button>
    </div>
  </div>
</template>

<style scoped>
.panel {
  position: absolute;
  right: 0;
  top: calc(100% + 8px);
  width: 330px;
  z-index: 10;
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  background: var(--bg-panel);
  border: 1px solid var(--gold);
  border-radius: var(--radius);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.6);
}
label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: var(--text-dim);
}
input {
  background: var(--bg);
}
.hint {
  margin: 0;
  font-size: 12px;
  color: var(--text-dim);
}
.error {
  margin: 0;
  font-size: 12px;
  color: var(--down);
}
.actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
.primary {
  border-color: var(--gold);
  color: var(--gold-bright);
}
</style>
