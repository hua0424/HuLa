<template>
  <div class="v2-mermaid-block" data-testid="v2-mermaid-block">
    <div class="v2-mermaid-header">
      <div class="v2-mermaid-left">
        <div class="v2-mermaid-tabs" role="tablist" aria-label="Mermaid 图表与源码切换">
          <button
            type="button"
            role="tab"
            class="v2-mermaid-tab-btn"
            :class="{ 'is-active': activeTab === 'diagram' }"
            :aria-selected="activeTab === 'diagram'"
            :disabled="Boolean(errorMessage)"
            data-testid="v2-mermaid-tab-diagram"
            @click="activeTab = 'diagram'">
            图表
          </button>
          <button
            type="button"
            role="tab"
            class="v2-mermaid-tab-btn"
            :class="{ 'is-active': activeTab === 'source' }"
            :aria-selected="activeTab === 'source'"
            data-testid="v2-mermaid-tab-source"
            @click="activeTab = 'source'">
            源码
          </button>
        </div>
        <span class="v2-mermaid-label">Mermaid</span>
      </div>

      <div class="v2-mermaid-actions">
        <button
          v-if="svgMarkup && activeTab === 'diagram'"
          type="button"
          class="v2-mermaid-action-btn"
          data-testid="v2-mermaid-zoom"
          aria-label="放大查看 Mermaid 图表"
          @click="handleOpenLightbox">
          <Maximize2 :size="13" />
          <span>放大</span>
        </button>
        <button
          type="button"
          class="v2-mermaid-action-btn"
          data-testid="v2-mermaid-copy"
          aria-label="复制 Mermaid 源码"
          @click="handleCopy">
          <Check v-if="copied" :size="13" class="v2-mermaid-copied-icon" />
          <Copy v-else :size="13" />
          <span>{{ copied ? '已复制' : '复制' }}</span>
        </button>
      </div>
    </div>

    <div v-if="errorMessage" class="v2-mermaid-error" data-testid="v2-mermaid-error">
      <span>图表渲染失败，已回退源码：{{ errorMessage }}</span>
    </div>

    <div
      v-if="activeTab === 'diagram' && !errorMessage"
      class="v2-mermaid-stage"
      data-testid="v2-mermaid-diagram"
      role="button"
      tabindex="0"
      aria-label="点击放大查看 Mermaid 图表"
      @click="handleOpenLightbox"
      @keydown.enter.prevent="handleOpenLightbox">
      <div v-if="loading" class="v2-mermaid-loading">正在渲染图表...</div>
      <div v-else-if="svgDataUri" class="v2-mermaid-svg-wrap">
        <img
          :src="svgDataUri"
          :alt="title || 'Mermaid 图表'"
          class="v2-mermaid-img"
          draggable="false"
          data-testid="v2-mermaid-img" />
      </div>
    </div>

    <pre v-else class="v2-md-pre v2-mermaid-source" data-testid="v2-mermaid-source"><code>{{ code }}</code></pre>
  </div>
</template>

<script setup lang="ts">
import { Check, Copy, Maximize2 } from 'lucide-vue-next'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { renderMermaidSvg, toSvgDataUri } from '@/components/chat-render/engines/mermaidEngine'
import type { LightboxItem } from '@/components/chat-render/lightboxTypes'
import { copyTextToClipboard } from '@/core/clipboard'

const props = defineProps<{
  code: string
  title?: string
}>()

const emit = defineEmits<(e: 'open-lightbox', item: LightboxItem) => void>()

const activeTab = ref<'diagram' | 'source'>('diagram')
const loading = ref(false)
const svgMarkup = ref<string | null>(null)
const errorMessage = ref<string | null>(null)
const copied = ref(false)
let copiedTimer: ReturnType<typeof setTimeout> | null = null
let renderSeq = 0

const svgDataUri = computed(() => (svgMarkup.value ? toSvgDataUri(svgMarkup.value) : ''))

const runRender = async () => {
  const seq = (renderSeq += 1)
  const src = props.code.trim()
  if (!src) {
    svgMarkup.value = null
    errorMessage.value = 'Mermaid 源码为空'
    activeTab.value = 'source'
    return
  }

  loading.value = true
  errorMessage.value = null
  try {
    const result = await renderMermaidSvg(src)
    if (seq !== renderSeq) return
    svgMarkup.value = result.svg
    activeTab.value = 'diagram'
  } catch (error) {
    if (seq !== renderSeq) return
    svgMarkup.value = null
    errorMessage.value = error instanceof Error ? error.message : String(error)
    activeTab.value = 'source'
  } finally {
    if (seq === renderSeq) {
      loading.value = false
    }
  }
}

watch(
  () => props.code,
  () => {
    void runRender()
  },
  { immediate: true }
)

const handleOpenLightbox = () => {
  if (!svgMarkup.value) return
  emit('open-lightbox', {
    kind: 'svg',
    svgMarkup: svgMarkup.value,
    title: props.title || 'Mermaid 图表'
  })
}

const handleCopy = async () => {
  const ok = await copyTextToClipboard(props.code)
  if (!ok) return
  copied.value = true
  if (copiedTimer !== null) clearTimeout(copiedTimer)
  copiedTimer = setTimeout(() => {
    copied.value = false
    copiedTimer = null
  }, 1800)
}

onBeforeUnmount(() => {
  if (copiedTimer !== null) {
    clearTimeout(copiedTimer)
    copiedTimer = null
  }
})
</script>

<style scoped>
.v2-mermaid-block {
  margin: 10px 0;
  border-radius: 8px;
  border: 1px solid var(--v2-border-subtle, #e4e9f0);
  background: var(--v2-bg-canvas, #ffffff);
  overflow: hidden;
}

.v2-mermaid-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 12px;
  border-bottom: 1px solid var(--v2-border-subtle, #e4e9f0);
  background: var(--v2-bg-rail, #eef2f7);
  flex-wrap: wrap;
}

.v2-mermaid-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex-wrap: wrap;
  max-width: 100%;
}

.v2-mermaid-tabs {
  display: inline-flex;
  align-items: center;
  border: 1px solid var(--v2-border-subtle, #e4e9f0);
  border-radius: 6px;
  background: var(--v2-bg-canvas, #ffffff);
  overflow: hidden;
}

.v2-mermaid-tab-btn {
  padding: 2px 8px;
  border: 0;
  background: transparent;
  color: var(--v2-text-secondary, #64748b);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
}

.v2-mermaid-tab-btn.is-active {
  background: var(--v2-active-fill, #e8f0fe);
  color: var(--v2-ai-ink, #1d4ed8);
  font-weight: 600;
}

.v2-mermaid-tab-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.v2-mermaid-label {
  font-family: var(--v2-font-mono, ui-monospace, SFMono-Regular, Consolas, Menlo, monospace);
  font-size: 12px;
  color: var(--v2-text-secondary, #64748b);
}

.v2-mermaid-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  max-width: 100%;
}

.v2-mermaid-action-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 6px;
  border: 1px solid var(--v2-border-subtle, #e4e9f0);
  background: var(--v2-bg-canvas, #ffffff);
  color: var(--v2-text-secondary, #64748b);
  font-size: 11px;
  cursor: pointer;
}

.v2-mermaid-action-btn:hover {
  color: var(--v2-accent, #2563eb);
  border-color: var(--v2-accent, #2563eb);
}

.v2-mermaid-copied-icon {
  color: var(--v2-status-online, #10b981);
}

.v2-mermaid-error {
  padding: 6px 12px;
  background: var(--v2-status-warn-bg, #fffbeb);
  border-bottom: 1px solid var(--v2-status-warn-border, #fcd34d);
  color: var(--v2-status-warn, #d97706);
  font-size: 12px;
}

.v2-mermaid-stage {
  padding: 14px;
  overflow-x: auto;
  cursor: zoom-in;
  background: var(--v2-bg-canvas, #ffffff);
}

.v2-mermaid-loading {
  font-size: 12px;
  color: var(--v2-text-secondary, #64748b);
  padding: 8px 0;
}

.v2-mermaid-svg-wrap {
  display: flex;
  justify-content: center;
  min-width: 0;
}

.v2-mermaid-img {
  display: block;
  max-width: 100%;
  height: auto;
}

.v2-mermaid-source {
  margin: 0;
}
</style>
