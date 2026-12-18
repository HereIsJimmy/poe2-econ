<script setup lang="ts">
import { ref } from 'vue'
import type { Environment } from '@shared/types'
import { useAppStore } from '../stores/app'
import EnvironmentsEditor from './EnvironmentsEditor.vue'

const store = useAppStore()
const editing = ref(false)
// Ids whose icon failed to load: the image is hidden and an empty placeholder keeps the names aligned.
const failedIcons = ref(new Set<string>())

function hasIcon(env: Environment): boolean {
  return !!env.icon && !failedIcons.value.has(env.id)
}
// First two letters, shown in compact mode as the icon of a category without a usable one.
function initials(name: string): string {
  return Array.from(name.trim()).slice(0, 2).join('').toUpperCase()
}
function envTitle(env: Environment): string {
  return env.description ? `${env.name} - ${env.description}` : env.name
}
</script>

<template>
  <aside class="side" :class="{ compact: store.compact }">
    <h2 :class="{ 'sr-only': store.compact }">Categories</h2>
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
    <ul>
      <li v-for="env in store.environments" :key="env.id">
        <button
          class="env"
          :class="{ active: env.id === store.selectedEnvId }"
          :title="store.compact ? envTitle(env) : undefined"
          :aria-label="store.compact ? env.name : undefined"
          @click="store.selectEnvironment(env.id)"
        >
          <img
            v-if="hasIcon(env)"
            class="env-icon"
            :src="env.icon"
            alt=""
            width="32"
            height="32"
            loading="lazy"
            @error="failedIcons.add(env.id)"
          />
          <span v-else-if="store.compact" class="env-icon initials" aria-hidden="true">{{ initials(env.name) }}</span>
          <span v-else class="env-icon"></span>
          <span v-if="!store.compact" class="text">
            <span class="name">{{ env.name }}</span>
            <span v-if="env.description" class="desc">{{ env.description }}</span>
          </span>
        </button>
      </li>
    </ul>
    <!-- Custom environments (the editor and environments.json) are desktop-only. -->
    <div v-if="store.platform === 'electron' && !store.compact" class="foot">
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
.side.compact ul {
  padding: 0 4px;
  scrollbar-gutter: stable;
}
.side.compact .env {
  justify-content: center;
  padding: 4px;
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
  gap: 6px;
  padding: 10px;
  border-top: 1px solid var(--border);
}
.foot button:first-child {
  flex: 1;
}
</style>
