<template>
  <Teleport to="body">
    <div
      v-if="state && currentItem"
      class="v2-lightbox-backdrop"
      role="dialog"
      aria-modal="true"
      :aria-label="currentItem.title || '图片预览灯箱'"
      data-testid="v2-image-lightbox"
      @click.self="emit('close')">
      <header class="v2-lightbox-toolbar" data-testid="v2-lightbox-toolbar">
        <div class="v2-lightbox-title-group">
          <span class="v2-lightbox-title" data-testid="v2-lightbox-title">{{ currentItem.title }}</span>
          <span v-if="totalCount > 1" class="v2-lightbox-counter" data-testid="v2-lightbox-counter">
            {{ currentIndex + 1 }} / {{ totalCount }}
          </span>
        </div>

        <div class="v2-lightbox-controls">
          <button
            type="button"
            class="v2-lightbox-btn"
            data-testid="v2-lightbox-zoom-out"
            aria-label="缩小"
            title="缩小 (-)"
            @click="zoomOut">
            <ZoomOut :size="16" />
          </button>
          <span class="v2-lightbox-scale" data-testid="v2-lightbox-scale">{{ Math.round(currentScale * 100) }}%</span>
          <button
            type="button"
            class="v2-lightbox-btn"
            data-testid="v2-lightbox-zoom-in"
            aria-label="放大"
            title="放大 (+)"
            @click="zoomIn">
            <ZoomIn :size="16" />
          </button>
          <button
            type="button"
            class="v2-lightbox-btn"
            data-testid="v2-lightbox-reset"
            aria-label="重置缩放"
            title="适应窗口 (0)"
            @click="resetZoom">
            <RotateCcw :size="15" />
            <span class="v2-lightbox-btn-label">Fit</span>
          </button>
          <button
            v-if="currentItem.kind === 'image'"
            type="button"
            class="v2-lightbox-btn"
            data-testid="v2-lightbox-download"
            aria-label="下载或原生打开原图"
            title="下载 / 原生打开"
            @click="emit('download', currentItem.attachmentId)">
            <Download :size="15" />
            <span class="v2-lightbox-btn-label">下载 / 原生打开</span>
          </button>
          <button
            type="button"
            class="v2-lightbox-btn v2-lightbox-close-btn"
            data-testid="v2-lightbox-close"
            aria-label="关闭灯箱"
            title="关闭 (Esc)"
            @click="emit('close')">
            <X :size="16" />
          </button>
        </div>
      </header>

      <div ref="stageRef" class="v2-lightbox-stage" data-testid="v2-lightbox-stage" @click.self="emit('close')">
        <button
          v-if="totalCount > 1"
          type="button"
          class="v2-lightbox-nav v2-lightbox-nav-prev"
          data-testid="v2-lightbox-prev"
          aria-label="上一张"
          :disabled="currentIndex <= 0"
          @click.stop="goPrev">
          <ChevronLeft :size="22" />
        </button>

        <div
          ref="panzoomTargetRef"
          class="v2-lightbox-content"
          data-testid="v2-lightbox-content"
          @dblclick.stop="resetZoom">
          <img
            v-if="currentItem.kind === 'image'"
            :src="currentItem.src"
            :alt="currentItem.title"
            class="v2-lightbox-img"
            draggable="false"
            data-testid="v2-lightbox-img" />
          <div v-else class="v2-lightbox-svg" data-testid="v2-lightbox-svg">
            <img
              v-if="svgDataUri"
              :src="svgDataUri"
              :alt="currentItem.title || 'Mermaid 图表'"
              class="v2-lightbox-svg-img"
              draggable="false"
              data-testid="v2-lightbox-svg-img" />
          </div>
        </div>

        <button
          v-if="totalCount > 1"
          type="button"
          class="v2-lightbox-nav v2-lightbox-nav-next"
          data-testid="v2-lightbox-next"
          aria-label="下一张"
          :disabled="currentIndex >= totalCount - 1"
          @click.stop="goNext">
          <ChevronRight :size="22" />
        </button>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import Panzoom, { type PanzoomObject } from '@panzoom/panzoom'
import { ChevronLeft, ChevronRight, Download, RotateCcw, X, ZoomIn, ZoomOut } from 'lucide-vue-next'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { sanitizeMermaidSvg, toSvgDataUri } from '@/components/chat-render/engines/mermaidEngine'
import type { LightboxItem, LightboxState } from '@/components/chat-render/lightboxTypes'
import { getV2CoreContext } from '@/core/context'

const MIN_SCALE = 0.25
const MAX_SCALE = 8

const props = defineProps<{
  state: LightboxState | null
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'download', attachmentId: string): void
}>()

const currentIndex = ref(0)
const currentScale = ref(1)
const stageRef = ref<HTMLElement | null>(null)
const panzoomTargetRef = ref<HTMLElement | null>(null)

let panzoomInstance: PanzoomObject | null = null
let boundTargetEl: HTMLElement | null = null
let boundStageEl: HTMLElement | null = null
let unsubEpochChange: (() => void) | null = null
const retainedImageUrls = new Set<string>()

const retainObjectUrlSafely = (url: string) => {
  try {
    getV2CoreContext().platform.file.retainObjectUrl?.(url)
  } catch {
    // 隔离单测无核心上下文时忽略
  }
}

const releaseObjectUrlSafely = (url: string) => {
  try {
    getV2CoreContext().platform.file.releaseObjectUrl?.(url)
  } catch {
    // 隔离单测无核心上下文时忽略
  }
}

const syncLightboxObjectUrlLeases = (nextState: LightboxState | null) => {
  const nextUrls = new Set<string>()
  if (nextState) {
    for (const item of nextState.items) {
      if (item.kind === 'image' && item.src) {
        nextUrls.add(item.src)
      }
    }
  }
  // 先对新图片加租约，再释放旧图片租约，避免换图瞬间出现 refCount===0 窗口
  for (const url of nextUrls) {
    if (!retainedImageUrls.has(url)) {
      retainObjectUrlSafely(url)
      retainedImageUrls.add(url)
    }
  }
  for (const url of Array.from(retainedImageUrls)) {
    if (!nextUrls.has(url)) {
      retainedImageUrls.delete(url)
      releaseObjectUrlSafely(url)
    }
  }
}

const releaseAllLightboxLeases = () => {
  for (const url of Array.from(retainedImageUrls)) {
    retainedImageUrls.delete(url)
    releaseObjectUrlSafely(url)
  }
}

const totalCount = computed(() => props.state?.items.length ?? 0)

const currentItem = computed<LightboxItem | null>(() => {
  if (!props.state || props.state.items.length === 0) return null
  const idx = Math.max(0, Math.min(currentIndex.value, props.state.items.length - 1))
  return props.state.items[idx] ?? null
})

const svgDataUri = computed(() => {
  if (!currentItem.value || currentItem.value.kind !== 'svg') return ''
  return toSvgDataUri(sanitizeMermaidSvg(currentItem.value.svgMarkup))
})

const handleWheel = (event: WheelEvent) => {
  if (!panzoomInstance) return
  event.preventDefault()
  panzoomInstance.zoomWithWheel(event)
  currentScale.value = panzoomInstance.getScale()
}

const handlePanzoomChange = (event: Event) => {
  const detail = (event as CustomEvent<{ scale?: number }>).detail
  if (typeof detail?.scale === 'number') {
    currentScale.value = detail.scale
  }
}

const destroyPanzoom = () => {
  if (boundStageEl) {
    boundStageEl.removeEventListener('wheel', handleWheel)
    boundStageEl = null
  }
  if (boundTargetEl) {
    boundTargetEl.removeEventListener('panzoomchange', handlePanzoomChange)
    boundTargetEl = null
  }
  if (panzoomInstance) {
    panzoomInstance.destroy()
    panzoomInstance = null
  }
}

const initPanzoom = () => {
  destroyPanzoom()
  currentScale.value = 1
  if (!props.state || !currentItem.value) return
  const target = panzoomTargetRef.value
  const stage = stageRef.value
  if (!target) return
  const createPanzoom =
    typeof Panzoom === 'function'
      ? Panzoom
      : ((Panzoom as unknown as { default?: typeof Panzoom } | undefined)?.default ??
        (globalThis as unknown as { Panzoom?: typeof Panzoom }).Panzoom)
  if (typeof createPanzoom !== 'function') return
  panzoomInstance = createPanzoom(target, {
    minScale: MIN_SCALE,
    maxScale: MAX_SCALE,
    step: 0.3,
    canvas: true
  })
  target.addEventListener('panzoomchange', handlePanzoomChange)
  boundTargetEl = target
  if (stage) {
    stage.addEventListener('wheel', handleWheel, { passive: false })
    boundStageEl = stage
  }
}

const zoomIn = () => {
  if (!panzoomInstance) return
  panzoomInstance.zoomIn({ animate: false })
  currentScale.value = panzoomInstance.getScale()
}

const zoomOut = () => {
  if (!panzoomInstance) return
  panzoomInstance.zoomOut({ animate: false })
  currentScale.value = panzoomInstance.getScale()
}

const resetZoom = () => {
  if (!panzoomInstance) return
  panzoomInstance.reset({ animate: false })
  currentScale.value = panzoomInstance.getScale()
}

const goPrev = () => {
  if (currentIndex.value > 0) {
    currentIndex.value -= 1
  }
}

const goNext = () => {
  if (currentIndex.value < totalCount.value - 1) {
    currentIndex.value += 1
  }
}

const handleWindowKeydown = (event: KeyboardEvent) => {
  if (!props.state) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    emit('close')
    return
  }
  if (event.key === 'ArrowLeft') {
    if (totalCount.value > 1) {
      event.preventDefault()
      goPrev()
    }
    return
  }
  if (event.key === 'ArrowRight') {
    if (totalCount.value > 1) {
      event.preventDefault()
      goNext()
    }
    return
  }
  if (event.key === '+' || event.key === '=') {
    event.preventDefault()
    zoomIn()
    return
  }
  if (event.key === '-') {
    event.preventDefault()
    zoomOut()
    return
  }
  if (event.key === '0') {
    event.preventDefault()
    resetZoom()
  }
}

watch(
  () => props.state,
  (nextState) => {
    syncLightboxObjectUrlLeases(nextState)
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', handleWindowKeydown)
    }
    if (nextState && nextState.items.length > 0) {
      currentIndex.value = Math.max(0, Math.min(nextState.initialIndex, nextState.items.length - 1))
      if (typeof window !== 'undefined') {
        window.addEventListener('keydown', handleWindowKeydown)
      }
    } else {
      currentIndex.value = 0
    }
  },
  { immediate: true }
)

// 单一 flush: 'post' 侦听器统一接管 Panzoom 生命周期，同时跟踪模板引用避免首挂 Teleport ref 尚未就绪或切图时双次初始化竞态
watch(
  () =>
    [
      Boolean(props.state && props.state.items.length > 0),
      props.state?.items,
      currentIndex.value,
      panzoomTargetRef.value,
      stageRef.value
    ] as const,
  ([isOpen, , , target]) => {
    if (!isOpen || !target) {
      destroyPanzoom()
      currentScale.value = 1
      return
    }
    initPanzoom()
  },
  { immediate: true, flush: 'post' }
)

onMounted(() => {
  try {
    const ctx = getV2CoreContext()
    unsubEpochChange = ctx.platform.sessionEpoch.onChange(() => {
      retainedImageUrls.clear()
      destroyPanzoom()
      if (props.state) {
        emit('close')
      }
    })
  } catch {
    // 隔离单测无核心上下文时忽略
  }
})

onBeforeUnmount(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', handleWindowKeydown)
  }
  unsubEpochChange?.()
  unsubEpochChange = null
  releaseAllLightboxLeases()
  destroyPanzoom()
})
</script>

<style scoped>
.v2-lightbox-backdrop {
  position: fixed;
  inset: 0;
  z-index: 60;
  background: rgba(15, 23, 42, 0.82);
  display: flex;
  flex-direction: column;
  user-select: none;
}

.v2-lightbox-toolbar {
  min-height: calc(52px + env(safe-area-inset-top, 0px));
  flex-shrink: 0;
  padding: env(safe-area-inset-top, 0px) 16px 0;
  background: rgba(15, 23, 42, 0.92);
  border-bottom: 1px solid rgba(255, 255, 255, 0.12);
  color: #f8fafc;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.v2-lightbox-title-group {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.v2-lightbox-title {
  font-size: 13px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.v2-lightbox-counter {
  font-family: var(--v2-font-mono, ui-monospace, SFMono-Regular, Consolas, Menlo, monospace);
  font-size: 12px;
  padding: 2px 8px;
  border-radius: 9999px;
  background: rgba(255, 255, 255, 0.12);
  color: #e2e8f0;
  flex-shrink: 0;
}

.v2-lightbox-controls {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.v2-lightbox-scale {
  font-family: var(--v2-font-mono, ui-monospace, SFMono-Regular, Consolas, Menlo, monospace);
  font-size: 12px;
  min-width: 46px;
  text-align: center;
  color: #e2e8f0;
}

.v2-lightbox-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 5px 9px;
  border-radius: 6px;
  border: 1px solid rgba(255, 255, 255, 0.18);
  background: rgba(255, 255, 255, 0.08);
  color: #f8fafc;
  font-size: 12px;
  cursor: pointer;
}

.v2-lightbox-btn:hover {
  background: rgba(255, 255, 255, 0.18);
}

.v2-lightbox-close-btn {
  padding: 5px 7px;
}

@media (max-width: 640px) {
  .v2-lightbox-toolbar {
    padding: env(safe-area-inset-top, 0px) 10px 0;
    gap: 6px;
  }

  .v2-lightbox-title-group {
    gap: 6px;
  }

  .v2-lightbox-controls {
    gap: 4px;
  }

  .v2-lightbox-scale {
    min-width: 38px;
    font-size: 11px;
  }

  .v2-lightbox-btn {
    padding: 5px 7px;
  }

  .v2-lightbox-btn-label {
    display: none;
  }
}

.v2-lightbox-stage {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  padding: 24px;
}

.v2-lightbox-content {
  display: flex;
  align-items: center;
  justify-content: center;
  max-width: 92vw;
  max-height: 82vh;
  cursor: grab;
}

.v2-lightbox-content:active {
  cursor: grabbing;
}

.v2-lightbox-img {
  display: block;
  max-width: 90vw;
  max-height: 80vh;
  object-fit: contain;
  border-radius: 6px;
  background: var(--v2-bg-canvas, #ffffff);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.35);
}

.v2-lightbox-svg {
  padding: 20px;
  border-radius: 10px;
  background: var(--v2-bg-canvas, #ffffff);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.35);
  max-width: 88vw;
  max-height: 78vh;
  overflow: visible;
}

.v2-lightbox-svg-img {
  display: block;
  max-width: 82vw;
  max-height: 72vh;
  width: auto;
  height: auto;
}

.v2-lightbox-nav {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  z-index: 2;
  width: 40px;
  height: 40px;
  border-radius: 9999px;
  border: 1px solid rgba(255, 255, 255, 0.2);
  background: rgba(15, 23, 42, 0.72);
  color: #f8fafc;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}

.v2-lightbox-nav:hover:not(:disabled) {
  background: rgba(37, 99, 235, 0.85);
}

.v2-lightbox-nav:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}

.v2-lightbox-nav-prev {
  left: 16px;
}

.v2-lightbox-nav-next {
  right: 16px;
}
</style>
