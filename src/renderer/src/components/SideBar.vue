<script setup lang="ts">
import { ref } from 'vue'
import { useAppStore } from '../stores/app'
import EnvironmentsEditor from './EnvironmentsEditor.vue'

const store = useAppStore()
const editing = ref(false)
// Ids whose icon failed to load: the image is hidden and an empty placeholder keeps the names aligned.
const failedIcons = ref(new Set<string>())
</script>

<template>
  <aside class="side">
    <h2>Categories</h2>
    <div v-if="store.environmentWarnings.length" class="warnings" role="alert">
      <strong>custom categories problems</strong>
      <div v-for="(w, i) in store.environmentWarnings" :key="i">{{ w }}</div>
    </div>
    <ul>
      <li v-for="env in store.environments" :key="env.id">
        <button
          class="env"
          :class="{ active: env.id === store.selectedEnvId }"
          @click="store.selectEnvironment(env.id)"
        >
          <img
            v-if="env.icon && !failedIcons.has(env.id)"
            class="env-icon"
            :src="env.icon"
            alt=""
            width="32"
            height="32"
            loading="lazy"
            @error="failedIcons.add(env.id)"
          />
          <span v-else class="env-icon"></span>
          <span class="text">
            <span class="name">{{ env.name }}</span>
            <span v-if="env.description" class="desc">{{ env.description }}</span>
          </span>
        </button>
      </li>
    </ul>
    <!-- Custom environments (the editor and environments.json) are desktop-only. -->
    <div v-if="store.platform === 'electron'" class="foot">
      <button @click="editing = true">Edit categories</button>
      <button title="Re-read environments.json" @click="store.reloadEnvironments()">Reload</button>
    </div>
    <EnvironmentsEditor v-if="editing && store.platform === 'electron'" @close="editing = false" />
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
.foot {
  display: flex;
  gap: 6px;
  padding: 10px;
  border-top: 1px solid var(--border);
}
.foot button:first-child {
  flex: 1;
}
</style>
