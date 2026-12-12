<template>
  <section class="flex flex-col h-full min-h-0 bg-#f8fafc" data-testid="v2-chat-pane">
    <header
      class="flex items-center justify-between gap-8px px-12px py-10px bg-#ffffff border-b border-solid border-#e5e7eb shrink-0">
      <div class="flex items-center gap-8px min-w-0">
        <button
          v-if="showBack"
          type="button"
          class="px-8px py-4px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-12px text-#374151 cursor-pointer shrink-0"
          data-testid="v2-chat-back"
          aria-label="返回会话列表"
          @click="$emit('back')">
          返回
        </button>
        <div class="min-w-0">
          <h2 class="text-14px font-600 m-0 text-#111827 truncate" data-testid="v2-chat-title">
            {{ room ? room.displayName : '请选择一个会话' }}
          </h2>
          <p v-if="room" class="text-11px text-#6b7280 m-0 mt-2px">
            已读 seq={{ room.readSeq }} / 最新 seq={{ room.roomLastSeq }}
          </p>
        </div>
      </div>

      <button
        v-if="room"
        type="button"
        class="px-10px py-4px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-12px text-#374151 cursor-pointer shrink-0"
        data-testid="v2-chat-mark-read"
        aria-label="标记当前会话已读"
        @click="$emit('mark-read')">
        标记已读
      </button>
    </header>

    <div v-if="!room" class="flex-1 flex items-center justify-center text-13px text-#6b7280 p-16px">
      选择左侧私聊会话开始对话
    </div>

    <template v-else>
      <div
        ref="scrollContainerRef"
        class="flex-1 min-h-0 overflow-y-auto px-12px py-10px flex flex-col gap-10px"
        data-testid="v2-chat-timeline">
        <div class="flex justify-center">
          <button
            v-if="hasMore"
            type="button"
            class="px-12px py-4px rounded-full border border-solid border-#d1d5db bg-#ffffff text-12px text-#2563eb cursor-pointer"
            data-testid="v2-chat-load-earlier"
            aria-label="加载更早消息"
            :disabled="loadingHistory"
            @click="$emit('load-earlier')">
            {{ loadingHistory ? '加载中...' : '加载更早消息' }}
          </button>
          <span v-else class="text-11px text-#9ca3af">已加载全部可见历史</span>
        </div>

        <div
          v-for="item in timeline"
          :key="item.key"
          class="flex flex-col"
          :class="item.isSelf ? 'items-end' : 'items-start'"
          :data-testid="`v2-msg-bubble-${item.messageId ?? item.clientMessageId}`">
          <div
            class="max-w-78% rounded-12px px-12px py-8px text-13px leading-1.5 whitespace-pre-wrap break-words"
            :class="
              item.isSelf ? 'bg-#2563eb text-#ffffff' : 'bg-#ffffff text-#111827 border border-solid border-#e5e7eb'
            ">
            {{ item.text }}
          </div>
          <div class="flex items-center gap-6px mt-3px text-11px text-#6b7280">
            <span v-if="item.seq">seq {{ item.seq }}</span>
            <span v-if="item.status === 'SENDING'" data-testid="v2-msg-status-sending">发送中...</span>
            <template v-else-if="item.status === 'FAILED'">
              <span class="text-#dc2626" data-testid="v2-msg-status-failed">
                {{
                  item.errorCode === 'SEND_KEY_CONFLICT'
                    ? '发送键冲突 (409 SEND_KEY_CONFLICT)'
                    : `发送失败 (${item.errorCode || 'NETWORK_ERROR'})`
                }}
              </span>
              <button
                v-if="item.clientMessageId && item.errorCode !== 'SEND_KEY_CONFLICT'"
                type="button"
                class="px-6px py-1px rounded-4px border border-solid border-#dc2626 bg-#ffffff text-#dc2626 text-11px cursor-pointer"
                :data-testid="`v2-msg-retry-${item.clientMessageId}`"
                aria-label="重试发送消息"
                @click="$emit('retry', item.clientMessageId)">
                重试
              </button>
              <button
                v-if="item.clientMessageId"
                type="button"
                class="px-6px py-1px rounded-4px border border-solid border-#d1d5db bg-#ffffff text-#4b5563 text-11px cursor-pointer"
                :data-testid="`v2-msg-discard-${item.clientMessageId}`"
                aria-label="移除失败消息"
                @click="$emit('discard', item.clientMessageId)">
                移除
              </button>
            </template>
          </div>
        </div>
      </div>

      <footer
        class="bg-#ffffff border-t border-solid border-#e5e7eb p-10px shrink-0"
        style="padding-bottom: max(10px, env(safe-area-inset-bottom))"
        data-testid="v2-chat-composer">
        <div v-if="sendError" class="text-12px text-#dc2626 mb-6px" data-testid="v2-chat-send-error">
          {{ sendError }}
        </div>
        <div class="flex items-end gap-8px">
          <textarea
            v-model="draft"
            rows="2"
            class="flex-1 resize-none rounded-8px border border-solid border-#d1d5db p-8px text-13px text-#111827 bg-#ffffff box-border outline-none"
            placeholder="输入消息（Enter 发送，Shift+Enter 换行）"
            data-testid="v2-composer-input"
            aria-label="消息输入框"
            @compositionstart="imeGuard.onCompositionStart()"
            @compositionend="imeGuard.onCompositionEnd()"
            @keydown="handleKeydown" />
          <button
            type="button"
            class="px-14px py-8px rounded-8px bg-#2563eb text-#ffffff border-0 text-13px font-600 cursor-pointer shrink-0 disabled:opacity-50"
            data-testid="v2-composer-send"
            aria-label="发送消息"
            :disabled="!draft.trim()"
            @click="submitDraft">
            发送
          </button>
        </div>
      </footer>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { createImeComposerGuard } from '@/v2/core/ime'
import type { V2RoomView, V2TimelineItem } from '@/v2/core/types'

const props = defineProps<{
  room: V2RoomView | null
  timeline: V2TimelineItem[]
  hasMore: boolean
  loadingHistory: boolean
  showBack?: boolean
  sendError?: string | null
}>()

const emit = defineEmits<{
  (e: 'back'): void
  (e: 'send', text: string): void
  (e: 'retry', clientMessageId: string): void
  (e: 'discard', clientMessageId: string): void
  (e: 'load-earlier'): void
  (e: 'mark-read'): void
}>()

const draft = ref('')
const scrollContainerRef = ref<HTMLElement | null>(null)
const imeGuard = createImeComposerGuard()

const lastTailKey = computed(() => (props.timeline.length > 0 ? props.timeline[props.timeline.length - 1].key : null))

const scrollToBottom = async () => {
  await nextTick()
  const el = scrollContainerRef.value
  if (el) {
    el.scrollTop = el.scrollHeight
  }
}

const preserveScrollAnchor = async (prevScrollHeight: number, prevScrollTop: number) => {
  await nextTick()
  const el = scrollContainerRef.value
  if (el) {
    const delta = el.scrollHeight - prevScrollHeight
    if (delta > 0) {
      el.scrollTop = prevScrollTop + delta
    }
  }
}

watch(
  () => [props.room?.roomId ?? null, lastTailKey.value, props.timeline.length] as const,
  ([nextRoom, nextTailKey, nextLen], [prevRoom, prevTailKey, prevLen]) => {
    if (!nextRoom) {
      draft.value = ''
      return
    }
    const switchedRoom = nextRoom !== prevRoom
    if (switchedRoom) {
      draft.value = ''
      void scrollToBottom()
      // 仅当新切入会话已渲染出可见消息时才触发已读，避免消息尚未加载且用户立刻切走时误标旧房已读
      if (nextLen > 0) {
        emit('mark-read')
      }
      return
    }
    const tailChanged = nextTailKey !== prevTailKey && nextTailKey !== null
    if (tailChanged) {
      void scrollToBottom()
      emit('mark-read')
      return
    }
    // 向上加载更早历史（列表前插，尾部最新消息未变）：保持当前滚动锚点，严禁拽回底部或误触发 mark-read
    if (typeof prevLen === 'number' && nextLen > prevLen) {
      const el = scrollContainerRef.value
      if (el) {
        void preserveScrollAnchor(el.scrollHeight, el.scrollTop)
      }
    }
  }
)

const submitDraft = () => {
  const text = draft.value
  if (!text.trim()) return
  draft.value = ''
  emit('send', text)
}

const handleKeydown = (event: KeyboardEvent) => {
  if (!imeGuard.shouldSubmitOnKeydown(event)) {
    return
  }
  event.preventDefault()
  submitDraft()
}
</script>
