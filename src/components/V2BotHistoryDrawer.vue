<template>
  <!-- 主人在线只读执行历史（纯内存，不落盘） -->
  <div
    v-if="botAdminStore.historyBotId"
    :class="
      desktopLayout
        ? 'absolute inset-0 z-30 bg-[rgba(15,23,42,0.20)] flex justify-end'
        : 'absolute inset-0 z-30 flex flex-col bg-v2-canvas'
    "
    data-testid="v2-bot-history-backdrop"
    @click.self="desktopLayout && botAdminStore.clearHistory()">
    <aside
      :class="
        desktopLayout
          ? 'w-500px max-w-full h-full bg-v2-canvas border-l border-solid border-v2-border shadow-[0_12px_32px_rgba(15,23,42,0.08)] flex flex-col box-border'
          : 'w-full flex-1 min-h-0 flex flex-col bg-v2-canvas box-border'
      "
      data-testid="v2-bot-history-panel">
      <header
        class="border-b border-solid border-v2-border flex items-start justify-between gap-10px shrink-0"
        :class="desktopLayout ? 'px-20px py-16px' : 'px-14px py-12px'">
        <div class="flex items-start gap-8px min-w-0 flex-1">
          <button
            v-if="!desktopLayout"
            type="button"
            class="inline-flex items-center gap-4px px-8px py-5px rounded-8px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-ink cursor-pointer shrink-0"
            data-testid="v2-bot-history-close"
            aria-label="关闭执行历史浏览"
            @click="botAdminStore.clearHistory()">
            <ArrowLeft :size="14" />
            <span>返回</span>
          </button>
          <div class="min-w-0 flex-1">
            <h3 class="text-16px font-700 m-0 text-v2-ink truncate">执行历史（{{ historyBotLabel }}）</h3>
            <div class="text-11px text-v2-muted mt-3px">
              仅当前主人内存态只读浏览，切换账号或退出即刻清空，不落本地磁盘。
            </div>
          </div>
        </div>
        <div class="flex items-center gap-6px shrink-0">
          <button
            type="button"
            class="inline-flex items-center gap-4px px-9px py-5px rounded-8px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-muted hover:text-v2-ink cursor-pointer disabled:opacity-50"
            data-testid="v2-bot-history-sessions-refresh"
            aria-label="刷新执行历史会话列表"
            :disabled="botAdminStore.loadingHistorySessions"
            @click="reloadHistorySessions">
            <RefreshCw :size="12" />
            <span>刷新</span>
          </button>
          <button
            v-if="desktopLayout"
            type="button"
            class="w-30px h-30px rounded-8px border-0 bg-transparent text-v2-muted hover:bg-v2-sidebar hover:text-v2-ink flex items-center justify-center cursor-pointer"
            data-testid="v2-bot-history-close"
            aria-label="关闭执行历史浏览"
            @click="botAdminStore.clearHistory()">
            <X :size="16" />
          </button>
        </div>
      </header>

      <div
        class="v2-scroll flex-1 min-h-0 overflow-y-auto flex flex-col gap-16px"
        :class="desktopLayout ? 'px-20px py-16px' : 'px-14px py-14px'">
        <!-- 会话列表区 -->
        <div class="flex flex-col gap-8px">
          <div class="text-12px font-600 text-v2-muted">会话列表</div>
          <div
            v-if="botAdminStore.historySessionsError"
            class="px-10px py-8px rounded-8px bg-#fef2f2 border border-solid border-#fecaca text-v2-danger text-12px"
            data-testid="v2-bot-history-sessions-error">
            {{ botAdminStore.historySessionsError.message }}
          </div>
          <div
            v-else-if="botAdminStore.loadingHistorySessions && botAdminStore.historySessions.length === 0"
            class="text-12px text-v2-muted"
            data-testid="v2-bot-history-sessions-loading">
            正在拉取在线执行历史会话...
          </div>
          <div
            v-else-if="botAdminStore.historySessions.length === 0"
            class="text-12px text-v2-muted"
            data-testid="v2-bot-history-sessions-empty">
            暂无执行历史会话
          </div>
          <div v-else class="flex flex-col gap-6px">
            <button
              v-for="sess in botAdminStore.historySessions"
              :key="resolveHistorySessionRoomKey(sess)"
              type="button"
              class="text-left px-12px py-9px rounded-10px border border-solid text-12px cursor-pointer break-all transition-colors"
              :class="
                botAdminStore.selectedHistoryRoomKey === resolveHistorySessionRoomKey(sess)
                  ? 'border-v2-accent bg-v2-active text-v2-ai-ink font-600'
                  : 'border-v2-border bg-v2-sidebar text-v2-ink hover:border-v2-ai-bar'
              "
              :data-testid="`v2-bot-history-session-${resolveHistorySessionRoomKey(sess)}`"
              @click="selectHistorySession(resolveHistorySessionRoomKey(sess))">
              <div>{{ sess.title || resolveHistorySessionRoomKey(sess) }}</div>
              <div v-if="sess.roomId" class="font-v2-mono text-11px text-v2-muted mt-2px">房间：{{ sess.roomId }}</div>
            </button>
            <button
              v-if="botAdminStore.historySessionsNextCursor"
              type="button"
              class="self-start px-10px py-5px rounded-8px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-accent cursor-pointer"
              data-testid="v2-bot-history-sessions-more"
              aria-label="加载更多执行历史会话"
              :disabled="botAdminStore.loadingHistorySessions"
              @click="loadMoreHistorySessions">
              {{ botAdminStore.loadingHistorySessions ? '加载中...' : '加载更多会话' }}
            </button>
          </div>
        </div>

        <!-- 轮次记录详情区 -->
        <div
          v-if="botAdminStore.selectedHistoryRoomKey"
          class="border-t border-solid border-v2-border pt-14px flex flex-col gap-8px"
          data-testid="v2-bot-history-turns-section">
          <div class="text-12px font-600 text-v2-muted break-all">
            轮次记录：{{ botAdminStore.selectedHistoryRoomKey }}
          </div>
          <div
            v-if="botAdminStore.historyTurnsError"
            class="px-10px py-8px rounded-8px bg-#fef2f2 border border-solid border-#fecaca text-v2-danger text-12px"
            data-testid="v2-bot-history-turns-error">
            {{ botAdminStore.historyTurnsError.message }}
          </div>
          <div
            v-else-if="botAdminStore.loadingHistoryTurns && botAdminStore.historyTurns.length === 0"
            class="text-12px text-v2-muted"
            data-testid="v2-bot-history-turns-loading">
            正在加载执行轮次...
          </div>
          <div
            v-else-if="botAdminStore.historyTurns.length === 0"
            class="text-12px text-v2-muted"
            data-testid="v2-bot-history-turns-empty">
            该会话暂无轮次记录
          </div>
          <div v-else class="flex flex-col gap-8px">
            <div
              v-for="(turn, idx) in botAdminStore.historyTurns"
              :key="`${turn.turnId ?? turn.runId ?? 'turn'}-${turn.at ?? turn.createdAt ?? idx}-${idx}`"
              class="p-10px rounded-10px bg-v2-sidebar border border-solid border-v2-border text-12px flex flex-col gap-4px"
              :data-testid="`v2-bot-history-turn-${idx}`">
              <div class="flex items-center justify-between gap-6px font-v2-mono text-11px text-v2-muted flex-wrap">
                <span class="font-600 text-v2-ink">{{ turn.state || turn.role || 'TURN' }}</span>
                <span v-if="turn.runId" class="truncate">run: {{ turn.runId }}</span>
                <span v-if="turn.at || turn.createdAt">{{ turn.at || turn.createdAt }}</span>
              </div>
              <div
                v-if="turn.resultText || turn.text"
                class="text-13px text-v2-ink leading-normal whitespace-pre-wrap break-words">
                {{ turn.resultText || turn.text }}
              </div>
              <div v-if="turn.inChatWindow === false" class="text-11px text-v2-warn">
                已超出聊天室窗口，仅执行历史侧只读可见
              </div>
            </div>
            <button
              v-if="botAdminStore.historyTurnsNextCursor"
              type="button"
              class="self-start px-10px py-5px rounded-8px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-accent cursor-pointer"
              data-testid="v2-bot-history-turns-more"
              aria-label="加载更多轮次记录"
              :disabled="botAdminStore.loadingHistoryTurns"
              @click="loadMoreHistoryTurns">
              {{ botAdminStore.loadingHistoryTurns ? '加载中...' : '加载更多轮次' }}
            </button>
          </div>
        </div>
      </div>
    </aside>
  </div>
</template>

<script setup lang="ts">
import { ArrowLeft, RefreshCw, X } from 'lucide-vue-next'
import { computed } from 'vue'
import { resolveHistorySessionRoomKey, useV2BotAdminStore } from '@/core/stores/botAdmin'

withDefaults(
  defineProps<{
    desktopLayout?: boolean
  }>(),
  {
    desktopLayout: true
  }
)

const botAdminStore = useV2BotAdminStore()

const historyBotLabel = computed(() => {
  const id = botAdminStore.historyBotId
  if (!id) return ''
  return botAdminStore.bots.find((b) => b.botId === id)?.displayName || id
})

const reloadHistorySessions = async () => {
  if (!botAdminStore.historyBotId) return
  await botAdminStore.loadHistorySessions(botAdminStore.historyBotId, { reset: true }).catch(() => {})
}

const loadMoreHistorySessions = async () => {
  if (!botAdminStore.historyBotId || !botAdminStore.historySessionsNextCursor) return
  await botAdminStore
    .loadHistorySessions(botAdminStore.historyBotId, { cursor: botAdminStore.historySessionsNextCursor })
    .catch(() => {})
}

const selectHistorySession = async (roomKey: string) => {
  if (!botAdminStore.historyBotId || !roomKey) return
  await botAdminStore.loadHistoryTurns(botAdminStore.historyBotId, roomKey, { reset: true }).catch(() => {})
}

const loadMoreHistoryTurns = async () => {
  if (!botAdminStore.historyBotId || !botAdminStore.selectedHistoryRoomKey || !botAdminStore.historyTurnsNextCursor) {
    return
  }
  await botAdminStore
    .loadHistoryTurns(botAdminStore.historyBotId, botAdminStore.selectedHistoryRoomKey, {
      cursor: botAdminStore.historyTurnsNextCursor
    })
    .catch(() => {})
}
</script>
