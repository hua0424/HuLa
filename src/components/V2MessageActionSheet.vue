<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="fixed inset-0 z-40 bg-[rgba(15,23,42,0.35)] flex items-end justify-center"
      role="dialog"
      aria-modal="true"
      :aria-label="title || '消息操作'"
      data-testid="v2-message-action-sheet"
      @click.self="$emit('close')">
      <div
        class="w-full max-w-560px bg-v2-canvas rounded-t-16px border-t border-solid border-v2-border px-12px pt-12px flex flex-col gap-6px shadow-[0_-8px_28px_rgba(15,23,42,0.14)] box-border"
        style="padding-bottom: max(12px, env(safe-area-inset-bottom))">
        <div v-if="title" class="px-8px pb-4px text-12px text-v2-muted text-center truncate">
          {{ title }}
        </div>

        <button
          v-for="item in actions"
          :key="item.id"
          type="button"
          class="w-full min-h-44px px-14px py-10px rounded-10px border border-solid border-v2-border bg-v2-canvas text-14px font-500 text-center cursor-pointer transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
          :class="item.danger ? 'text-v2-danger hover:bg-#fef2f2' : 'text-v2-ink hover:bg-v2-sidebar'"
          :data-testid="item.testId"
          :disabled="item.disabled"
          @click="$emit('select', item.id)">
          {{ item.label }}
        </button>

        <button
          type="button"
          class="w-full min-h-44px mt-2px px-14px py-10px rounded-10px border border-solid border-v2-border bg-v2-sidebar text-14px font-500 text-v2-muted hover:text-v2-ink text-center cursor-pointer transition-colors"
          data-testid="v2-message-action-sheet-cancel"
          aria-label="取消"
          @click="$emit('close')">
          取消
        </button>
      </div>
    </div>
  </Teleport>
</template>

<script lang="ts">
import { onBeforeUnmount } from 'vue'

export interface V2MessageActionItem {
  id: string
  label: string
  testId: string
  danger?: boolean
  disabled?: boolean
}

export interface UseLongPressTriggerOptions<T> {
  delayMs?: number
  moveTolerancePx?: number
  onTrigger: (payload: T) => void
}

const INTERACTIVE_TARGET_SELECTOR = 'button, a, input, textarea, [role="button"]'
const DEFAULT_LONG_PRESS_DELAY_MS = 450
const DEFAULT_MOVE_TOLERANCE_PX = 10
const CLICK_SWALLOW_FALLBACK_MS = 1200
const CLICK_SWALLOW_POST_UP_MS = 400

export function useLongPressTrigger<T>(options: UseLongPressTriggerOptions<T>) {
  const delayMs = options.delayMs ?? DEFAULT_LONG_PRESS_DELAY_MS
  const moveTolerancePx = options.moveTolerancePx ?? DEFAULT_MOVE_TOLERANCE_PX

  let pressTimer: ReturnType<typeof setTimeout> | null = null
  let swallowTimer: ReturnType<typeof setTimeout> | null = null
  let startX = 0
  let startY = 0
  let activePointerId: number | null = null
  let suppressNextClick = false

  const clearPressTimer = () => {
    if (pressTimer !== null) {
      clearTimeout(pressTimer)
      pressTimer = null
    }
    activePointerId = null
  }

  const clearClickSwallow = () => {
    if (swallowTimer !== null) {
      clearTimeout(swallowTimer)
      swallowTimer = null
    }
    suppressNextClick = false
  }

  const armClickSwallow = () => {
    clearClickSwallow()
    suppressNextClick = true
    swallowTimer = setTimeout(clearClickSwallow, CLICK_SWALLOW_FALLBACK_MS)
  }

  const onClickCapture = (event: MouseEvent) => {
    if (!suppressNextClick) return
    clearClickSwallow()
    event.preventDefault()
    event.stopPropagation()
  }

  const cancel = () => {
    clearPressTimer()
  }

  const onPointerDown = (event: PointerEvent, payload: T) => {
    clearClickSwallow()
    if (event.pointerType === 'mouse') return
    if (event.target instanceof Element && event.target.closest(INTERACTIVE_TARGET_SELECTOR)) {
      return
    }
    clearPressTimer()
    startX = event.clientX
    startY = event.clientY
    activePointerId = event.pointerId
    pressTimer = setTimeout(() => {
      clearPressTimer()
      armClickSwallow()
      options.onTrigger(payload)
    }, delayMs)
  }

  const onPointerMove = (event: PointerEvent) => {
    if (pressTimer === null) return
    if (activePointerId !== null && event.pointerId !== activePointerId) return
    if (Math.hypot(event.clientX - startX, event.clientY - startY) > moveTolerancePx) {
      clearPressTimer()
    }
  }

  const onPointerUp = (event: PointerEvent) => {
    if (activePointerId === null || event.pointerId === activePointerId) {
      clearPressTimer()
    }
    if (suppressNextClick) {
      if (swallowTimer !== null) clearTimeout(swallowTimer)
      swallowTimer = setTimeout(clearClickSwallow, CLICK_SWALLOW_POST_UP_MS)
    }
  }

  const onPointerCancel = (event: PointerEvent) => {
    if (activePointerId === null || event.pointerId === activePointerId) {
      clearPressTimer()
    }
  }

  onBeforeUnmount(() => {
    clearPressTimer()
    clearClickSwallow()
  })

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
    onClickCapture,
    clearClickSwallow,
    cancel
  }
}
</script>

<script setup lang="ts">
import { onMounted } from 'vue'

const props = defineProps<{
  open: boolean
  title?: string
  actions: V2MessageActionItem[]
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'select', actionId: string): void
}>()

const handleWindowKeydown = (event: KeyboardEvent) => {
  if (!props.open) return
  if (event.key === 'Escape') {
    event.preventDefault()
    emit('close')
  }
}

onMounted(() => {
  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', handleWindowKeydown)
  }
})

onBeforeUnmount(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', handleWindowKeydown)
  }
})
</script>
