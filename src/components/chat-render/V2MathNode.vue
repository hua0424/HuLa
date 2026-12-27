<template>
  <div
    v-if="displayMode"
    class="v2-md-math-display"
    data-testid="v2-math-display"
    :data-katex-ready="renderedHtml ? 'true' : 'false'">
    <div v-if="renderedHtml" v-html="renderedHtml" />
    <code v-else class="v2-md-inline-code">{{ tex }}</code>
  </div>
  <span
    v-else
    class="v2-md-math-inline"
    data-testid="v2-math-inline"
    :data-katex-ready="renderedHtml ? 'true' : 'false'">
    <span v-if="renderedHtml" v-html="renderedHtml" />
    <code v-else class="v2-md-inline-code">{{ tex }}</code>
  </span>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue'
import { renderKatexToHtml } from '@/components/chat-render/engines/katexEngine'

const props = defineProps<{
  tex: string
  displayMode: boolean
}>()

const renderedHtml = ref<string | null>(null)
let renderSeq = 0

const runRender = async () => {
  const seq = (renderSeq += 1)
  if (!props.tex.trim()) {
    renderedHtml.value = null
    return
  }
  try {
    const html = await renderKatexToHtml(props.tex, props.displayMode)
    if (seq === renderSeq) {
      renderedHtml.value = html
    }
  } catch {
    if (seq === renderSeq) {
      renderedHtml.value = null
    }
  }
}

watch(
  () => [props.tex, props.displayMode] as const,
  () => {
    void runRender()
  },
  { immediate: true }
)
</script>

<style scoped>
.v2-md-math-display {
  display: block;
  margin: 10px 0;
  padding: 6px 8px;
  overflow-x: auto;
  text-align: center;
}

.v2-md-math-inline {
  display: inline;
}
</style>
