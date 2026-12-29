<template>
  <aside
    class="v2-scroll box-border max-w-full h-full overflow-y-auto bg-v2-canvas flex flex-col shrink-0"
    :class="desktopLayout ? 'w-320px border-l border-solid border-v2-border' : 'w-full border-l-0'"
    data-testid="v2-room-settings-panel">
    <!-- 顶部标题栏（56px，与主画布顶栏对齐） -->
    <header
      class="h-56px shrink-0 border-b border-solid border-v2-border flex items-center justify-between bg-v2-canvas sticky top-0 z-10"
      :class="desktopLayout ? 'px-16px' : 'px-12px'">
      <div v-if="!desktopLayout" class="flex items-center gap-10px min-w-0">
        <button
          type="button"
          class="inline-flex items-center gap-4px px-8px py-4px rounded-8px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-muted hover:text-v2-ink cursor-pointer shrink-0"
          data-testid="v2-settings-close"
          aria-label="关闭会话设置"
          @click="$emit('close')">
          <ArrowLeft :size="15" />
          <span>返回</span>
        </button>
        <h3 class="text-15px font-600 m-0 text-v2-ink truncate">
          {{ room.roomType === 'GROUP' ? '群聊设置' : '私聊设置' }}
        </h3>
      </div>
      <template v-else>
        <h3 class="text-15px font-600 m-0 text-v2-ink">
          {{ room.roomType === 'GROUP' ? '群聊设置' : '私聊设置' }}
        </h3>
        <button
          type="button"
          class="w-30px h-30px rounded-8px border-0 bg-transparent text-v2-muted hover:bg-v2-sidebar hover:text-v2-ink flex items-center justify-center cursor-pointer transition-colors"
          data-testid="v2-settings-close"
          aria-label="关闭会话设置"
          title="关闭"
          @click="$emit('close')">
          <X :size="16" />
        </button>
      </template>
    </header>

    <div
      class="p-16px flex flex-col gap-16px flex-1"
      :style="!desktopLayout ? { paddingBottom: 'max(16px, env(safe-area-inset-bottom))' } : undefined">
      <div
        v-if="feedback"
        class="px-10px py-8px rounded-8px text-12px border border-solid"
        :class="
          feedbackKind === 'error'
            ? 'bg-#fef2f2 text-v2-danger border-#fecaca'
            : 'bg-v2-ai-bg text-v2-ai-ink border-v2-ai-border'
        "
        data-testid="v2-settings-feedback">
        {{ feedback }}
      </div>

      <V2GroupRoomSettings
        v-if="room.roomType === 'GROUP'"
        :room="room"
        :bot-mode="botMode"
        :desktop-layout="desktopLayout"
        @feedback="handleFeedback"
        @left-room="$emit('left-room')">
        <template #preferences>
          <div class="flex items-center justify-between text-13px text-v2-ink">
            <span class="flex items-center gap-6px">
              <Pin :size="14" class="text-v2-muted" />
              <span>置顶会话</span>
            </span>
            <button
              type="button"
              class="px-10px py-4px rounded-full border border-solid text-11px font-500 cursor-pointer transition-colors"
              :class="
                room.pinned
                  ? 'border-v2-accent bg-v2-accent text-white'
                  : 'border-v2-border bg-v2-sidebar text-v2-muted hover:text-v2-ink'
              "
              data-testid="v2-settings-pin-toggle"
              aria-label="切换置顶会话"
              @click="togglePin">
              {{ room.pinned ? '已置顶' : '未置顶' }}
            </button>
          </div>

          <div class="flex items-center justify-between text-13px text-v2-ink">
            <span class="flex items-center gap-6px">
              <BellOff :size="14" class="text-v2-muted" />
              <span>消息免打扰</span>
            </span>
            <button
              type="button"
              class="px-10px py-4px rounded-full border border-solid text-11px font-500 cursor-pointer transition-colors"
              :class="
                room.muted
                  ? 'border-v2-accent bg-v2-accent text-white'
                  : 'border-v2-border bg-v2-sidebar text-v2-muted hover:text-v2-ink'
              "
              data-testid="v2-settings-mute-toggle"
              aria-label="切换消息免打扰"
              @click="toggleMute">
              {{ room.muted ? '已免打扰' : '正常提醒' }}
            </button>
          </div>

          <p class="text-11px text-v2-muted m-0 leading-normal">免打扰仅抑制提醒提示，未读数与消息收发不受影响。</p>
        </template>
      </V2GroupRoomSettings>

      <template v-else>
        <V2DirectRoomSettings
          v-if="room.roomType === 'DIRECT' && room.peerUserId"
          :room="room"
          @feedback="handleFeedback" />

        <div class="mt-auto pt-14px border-t border-solid border-v2-border flex flex-col gap-10px">
          <div class="flex items-center justify-between text-13px text-v2-ink">
            <span class="flex items-center gap-6px">
              <Pin :size="14" class="text-v2-muted" />
              <span>置顶会话</span>
            </span>
            <button
              type="button"
              class="px-10px py-4px rounded-full border border-solid text-11px font-500 cursor-pointer transition-colors"
              :class="
                room.pinned
                  ? 'border-v2-accent bg-v2-accent text-white'
                  : 'border-v2-border bg-v2-sidebar text-v2-muted hover:text-v2-ink'
              "
              data-testid="v2-settings-pin-toggle"
              aria-label="切换置顶会话"
              @click="togglePin">
              {{ room.pinned ? '已置顶' : '未置顶' }}
            </button>
          </div>

          <div class="flex items-center justify-between text-13px text-v2-ink">
            <span class="flex items-center gap-6px">
              <BellOff :size="14" class="text-v2-muted" />
              <span>消息免打扰</span>
            </span>
            <button
              type="button"
              class="px-10px py-4px rounded-full border border-solid text-11px font-500 cursor-pointer transition-colors"
              :class="
                room.muted
                  ? 'border-v2-accent bg-v2-accent text-white'
                  : 'border-v2-border bg-v2-sidebar text-v2-muted hover:text-v2-ink'
              "
              data-testid="v2-settings-mute-toggle"
              aria-label="切换消息免打扰"
              @click="toggleMute">
              {{ room.muted ? '已免打扰' : '正常提醒' }}
            </button>
          </div>

          <p class="text-11px text-v2-muted m-0 leading-normal">免打扰仅抑制提醒提示，未读数与消息收发不受影响。</p>
        </div>
      </template>
    </div>
  </aside>
</template>

<script setup lang="ts">
import { ArrowLeft, BellOff, Pin, X } from 'lucide-vue-next'
import { ref, watch } from 'vue'
import V2DirectRoomSettings from '@/components/V2DirectRoomSettings.vue'
import V2GroupRoomSettings from '@/components/V2GroupRoomSettings.vue'
import { formatRoomSettingsError } from '@/core/errorMessages'
import { useV2ChatStore } from '@/core/stores/chat'
import type { BotMode, V2RoomView } from '@/core/types'

const props = withDefaults(
  defineProps<{
    room: V2RoomView
    botMode?: BotMode
    desktopLayout?: boolean
  }>(),
  {
    desktopLayout: true
  }
)

defineEmits<{
  (e: 'close'): void
  (e: 'left-room'): void
}>()

const chatStore = useV2ChatStore()

const feedback = ref<string | null>(null)
const feedbackKind = ref<'info' | 'error'>('info')

watch(
  () => props.room.roomId,
  () => {
    feedback.value = null
    feedbackKind.value = 'info'
  }
)

const handleFeedback = (payload: { message: string; kind?: 'info' | 'error' } | null) => {
  if (!payload) {
    feedback.value = null
    return
  }
  feedbackKind.value = payload.kind ?? 'info'
  feedback.value = payload.message
}

const togglePin = async () => {
  feedback.value = null
  try {
    await chatStore.updateRoomPreferences(props.room.roomId, { pinned: !props.room.pinned })
  } catch (error) {
    handleFeedback({ message: formatRoomSettingsError(error), kind: 'error' })
  }
}

const toggleMute = async () => {
  feedback.value = null
  try {
    await chatStore.updateRoomPreferences(props.room.roomId, { muted: !props.room.muted })
  } catch (error) {
    handleFeedback({ message: formatRoomSettingsError(error), kind: 'error' })
  }
}
</script>
