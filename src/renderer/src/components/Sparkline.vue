<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{ data?: (number | null)[]; change?: number }>()

const W = 84
const H = 26
const PAD = 3

const path = computed(() => {
  const d = props.data
  if (!d || d.length < 2) return ''
  const vals = d.filter((v): v is number => typeof v === 'number')
  if (vals.length < 2) return ''
  const min = Math.min(...vals)
  const max = Math.max(...vals)
  const span = max - min || 1
  const step = (W - PAD * 2) / (d.length - 1)
  let out = ''
  let pen = false // a null breaks the line
  d.forEach((v, i) => {
    if (typeof v !== 'number') {
      pen = false
      return
    }
    const x = PAD + i * step
    const y = max === min ? H / 2 : PAD + (1 - (v - min) / span) * (H - PAD * 2)
    out += `${pen ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)} `
    pen = true
  })
  return out.trim()
})

const color = computed(() =>
  props.change === undefined || props.change === 0 ? 'var(--text-dim)' : props.change > 0 ? 'var(--up)' : 'var(--down)'
)
</script>

<template>
  <svg v-if="path" class="spark" :viewBox="`0 0 ${W} ${H}`" :width="W" :height="H" aria-hidden="true">
    <path :d="path" fill="none" :stroke="color" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
  </svg>
  <span v-else class="none">n/a</span>
</template>

<style scoped>
.spark {
  display: block;
}
.none {
  color: var(--text-dim);
  font-size: 12px;
}
</style>
