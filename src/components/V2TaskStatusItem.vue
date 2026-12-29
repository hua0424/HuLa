<template>
  <div
    class="flex flex-col gap-4px px-12px py-8px rounded-8px border border-solid text-12px"
    :class="toneClass"
    :data-testid="`v2-task-item-${task.messageId}-${task.targetBotId}`">
    <div class="flex items-center gap-8px flex-wrap">
      <Bot :size="14" class="shrink-0" />
      <span class="font-600">{{ senderLabel }}</span>
      <span :data-testid="`v2-task-state-${task.messageId}-${task.targetBotId}`">
        {{ display.label }}
      </span>
      <span
        v-if="display.detail"
        class="opacity-90 break-all font-v2-mono text-11px"
        :data-testid="`v2-task-detail-${task.messageId}-${task.targetBotId}`">
        ({{ display.detail }})
      </span>
      <button
        v-if="canRefresh && isBotRefreshableTask(task)"
        type="button"
        class="inline-flex items-center gap-4px rounded-6px border border-solid border-current bg-v2-canvas/90 cursor-pointer disabled:opacity-50"
        :class="desktopLayout ? 'px-8px py-2px text-11px' : 'min-h-34px px-10px py-6px text-12px'"
        :data-testid="`v2-task-refresh-${task.messageId}-${task.targetBotId}`"
        aria-label="手动刷新任务状态"
        :disabled="task.refreshing"
        @click="$emit('refresh', task)">
        <RefreshCw :size="11" />
        <span>{{ task.refreshing ? '刷新中...' : '手动刷新' }}</span>
      </button>
      <button
        v-if="canCancel && isCancellable"
        type="button"
        class="inline-flex items-center gap-4px rounded-6px border border-solid border-v2-danger/40 bg-v2-canvas/90 text-v2-danger hover:border-v2-danger cursor-pointer disabled:opacity-50"
        :class="desktopLayout ? 'px-8px py-2px text-11px' : 'min-h-34px px-10px py-6px text-12px'"
        :data-testid="`v2-task-cancel-${task.messageId}-${task.targetBotId}`"
        aria-label="停止该 Bot 任务"
        :disabled="cancelling"
        @click="$emit('cancel', task.messageId, task.targetBotId)">
        <Square :size="10" />
        <span>{{ cancelling ? '停止中…' : '停止' }}</span>
      </button>
    </div>
    <div
      v-if="task.refreshNotice"
      class="text-11px opacity-90 break-words"
      :data-testid="`v2-task-notice-${task.messageId}-${task.targetBotId}`">
      {{ task.refreshNotice }}
    </div>
  </div>
</template>

<script setup lang="ts">
import { Bot, RefreshCw, Square } from 'lucide-vue-next'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { describeBotTaskState, type V2BotTaskEntry } from '@/core/stores/bot'
import { isBotRefreshableTask } from '@/core/types'

const CANCELLABLE_BOT_TASK_STATES = new Set<string>(['PENDING_HANDOVER', 'QUEUED', 'RUNNING', 'UNKNOWN_AFTER_RESTART'])

const props = withDefaults(
  defineProps<{
    task: V2BotTaskEntry
    senderLabel: string
    canRefresh: boolean
    canCancel: boolean
    cancelling: boolean
    nowMs?: number
    desktopLayout?: boolean
  }>(),
  {
    desktopLayout: true
  }
)

defineEmits<{
  (e: 'refresh', task: V2BotTaskEntry): void
  (e: 'cancel', messageId: string, botId: string): void
}>()

const liveNowMs = ref(Date.now())
let taskClockTimer: ReturnType<typeof setInterval> | null = null

const stopTaskClock = () => {
  if (taskClockTimer !== null) {
    clearInterval(taskClockTimer)
    taskClockTimer = null
  }
}

watch(
  () => props.task.state === 'PENDING_HANDOVER' && props.nowMs === undefined,
  (shouldTick) => {
    if (shouldTick) {
      liveNowMs.value = Date.now()
      if (taskClockTimer === null) {
        taskClockTimer = setInterval(() => {
          liveNowMs.value = Date.now()
        }, 1000)
      }
    } else {
      stopTaskClock()
    }
  },
  { immediate: true }
)

onBeforeUnmount(() => {
  stopTaskClock()
})

const effectiveNowMs = computed(() => props.nowMs ?? liveNowMs.value)
const display = computed(() => describeBotTaskState(props.task, effectiveNowMs.value))
const isCancellable = computed(() => CANCELLABLE_BOT_TASK_STATES.has(props.task.state))

const toneClass = computed(() => {
  const tone = display.value.tone
  if (tone === 'success') return 'bg-#f0fdf4 border-#bbf7d0 text-#166534'
  if (tone === 'warning') return 'bg-v2-warn-bg border-v2-warn-border text-v2-warn'
  if (tone === 'danger') return 'bg-#fef2f2 border-#fecaca text-v2-danger'
  if (tone === 'info') return 'bg-v2-ai-bg border-v2-ai-border border-l-3px border-l-v2-ai-bar text-v2-ai-ink'
  return 'bg-v2-sidebar border-v2-border text-v2-muted'
})
</script>
