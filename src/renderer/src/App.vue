<script setup lang="ts">
import { onMounted } from 'vue'
import { useAppStore } from './stores/app'
import TopBar from './components/TopBar.vue'
import SideBar from './components/SideBar.vue'
import ItemTable from './components/ItemTable.vue'
import LinkPanel from './components/LinkPanel.vue'

const store = useAppStore()
onMounted(() => store.init())
</script>

<template>
  <div class="shell" :class="{ compact: store.compact }">
    <TopBar class="topbar" />
    <SideBar class="sidebar" />
    <main class="main">
      <div class="content" :class="{ 'panel-open': store.linkPanel !== null }">
        <div v-if="store.error && !store.resolved" class="state error">
          <h2>Could not load data</h2>
          <p>{{ store.error }}</p>
          <button @click="store.refresh(false)">Retry</button>
        </div>
        <div v-else-if="!store.resolved" class="state">
          <div class="spinner" />
          <p>{{ store.initialized ? 'Loading prices...' : 'Starting...' }}</p>
        </div>
        <ItemTable v-else :resolved="store.resolved" />
      </div>
      <LinkPanel v-if="store.linkPanel" />
    </main>
  </div>
</template>

<style scoped>
.shell {
  display: grid;
  grid-template-columns: 260px 1fr;
  grid-template-rows: auto 1fr;
  grid-template-areas:
    'top top'
    'side main';
  height: 100%;
}
.shell.compact {
  grid-template-columns: 64px 1fr;
}
.topbar {
  grid-area: top;
}
.sidebar {
  grid-area: side;
}
.main {
  grid-area: main;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: row;
}
.content {
  flex: 1 1 0;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
/* Compact + link panel: the table column keeps its natural width (it can still shrink, then the table scrolls)
   and the panel takes the free space to its right. Normal mode keeps the column flexible and the panel a fixed share. */
.shell.compact .content.panel-open {
  flex: 0 1 auto;
}
.state {
  margin: auto;
  text-align: center;
  color: var(--text-dim);
  max-width: 520px;
}
.state.error h2 {
  color: var(--down);
  margin: 0 0 8px;
}
.spinner {
  width: 28px;
  height: 28px;
  margin: 0 auto 12px;
  border: 3px solid var(--border);
  border-top-color: var(--gold);
  border-radius: 50%;
  animation: spin 0.9s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
