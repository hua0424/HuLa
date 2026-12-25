<template>
  <div
    class="w-full bg-v2-rail text-v2-ink flex justify-center box-border overflow-hidden"
    style="height: 100dvh"
    data-testid="v2-shell-page"
    :data-layout-mode="layoutMode"
    :data-runtime-platform="runtimePlatform">
    <div
      v-if="initializing"
      class="flex-1 flex items-center justify-center text-14px text-v2-muted"
      data-testid="v2-shell-loading">
      正在加载会话与本地记录...
    </div>

    <!-- 移动双轴布局（H5 浏览器 / Android，Crisp Daylight Slate 同步换肤，100dvh 适配软键盘） -->
    <div
      v-else
      class="w-full max-w-480px h-full flex flex-col bg-v2-canvas border-x border-solid border-v2-border overflow-hidden"
      data-testid="v2-mobile-shell">
      <div
        v-if="sessionStore.notice"
        class="px-12px py-8px bg-v2-warn-bg text-v2-warn text-12px border-b border-solid border-v2-warn-border shrink-0"
        data-testid="v2-shell-notice">
        {{ sessionStore.notice.message }}
      </div>
      <div
        v-if="quotaWarning"
        class="px-12px py-8px bg-#fef2f2 text-v2-danger text-12px border-b border-solid border-#fecaca shrink-0"
        data-testid="v2-shell-quota-warning">
        {{ quotaWarning }}
      </div>
      <div
        v-if="incomingToast"
        class="px-12px py-6px bg-v2-active text-v2-ai-ink text-12px border-b border-solid border-v2-ai-border shrink-0"
        data-testid="v2-shell-incoming-toast">
        新消息提醒：{{ incomingToast }}
      </div>

      <div class="flex-1 min-h-0 flex flex-col overflow-hidden">
        <V2RoomSettingsPanel
          v-if="activeTab === 'chat' && chatStore.activeRoom && settingsOpen"
          class="w-full border-l-0"
          :room="chatStore.activeRoom"
          :bot-mode="chatStore.botMode"
          @close="settingsOpen = false"
          @left-room="settingsOpen = false" />
        <V2ChatPane
          v-else-if="activeTab === 'chat' && chatStore.activeRoomId"
          :room="chatStore.activeRoom"
          :timeline="chatStore.activeTimeline"
          :has-more="activeRoomHasMore"
          :loading-history="activeRoomLoadingHistory"
          :show-back="true"
          :send-error="sendError"
          :members="activeRoomMembers"
          :users-by-id="usersByIdWithSelf"
          :current-user-id="sessionStore.currentAccount?.id"
          :blocked-user-ids="activeRoomBlockedUserIds"
          :in-flight-uploads="allInFlightUploads"
          :tasks-by-message-id="activeRoomTasksByMessage"
          :busy-runs="activeRoomBusyRuns"
          :run-progress="activeRoomRunProgress"
          :bot-mode="chatStore.botMode"
          :bot-ids="ownedBotIds"
          :all-owned-bot-ids="allOwnedBotIds"
          :cancelling-keys="cancellingKeys"
          :cancel-error="cancelError"
          @back="handleMobileBack"
          @send="handleSend"
          @upload-file="handleUploadFile"
          @cancel-upload="chatStore.cancelUpload"
          @toggle-settings="settingsOpen = !settingsOpen"
          @retry="handleRetry"
          @discard="handleDiscard"
          @load-earlier="handleLoadEarlier"
          @mark-read="handleMarkRead"
          @refresh-task="handleRefreshTask"
          @cancel-task="handleCancelTask" />
        <V2RoomList
          v-else-if="activeTab === 'chat'"
          :rooms="chatStore.sortedRooms"
          :active-room-id="chatStore.activeRoomId"
          :loading="chatStore.loadingRooms"
          :creating-group="creatingGroup"
          :create-group-error="createGroupError"
          :bot-ids="ownedBotIds"
          :pinned-bot="pinnedBotInfo"
          @select="handleSelectRoom"
          @refresh="chatStore.syncRooms()"
          @toggle-pin="handleTogglePin"
          @toggle-mute="handleToggleMute"
          @create-group="handleCreateGroup"
          @start-bot-direct="handleStartDirect" />
        <V2ContactsPane v-else-if="activeTab === 'contacts'" @start-direct="handleStartDirect" />
        <V2NotificationsPane v-else-if="activeTab === 'notifications'" />
        <!-- 移动端 Bot 引导屏（屏 15：桌面端配置引导 + 已启用 Bot 快捷发起私聊） -->
        <section
          v-else-if="activeTab === 'bot'"
          class="v2-scroll flex-1 overflow-y-auto bg-v2-sidebar p-16px flex flex-col gap-16px box-border"
          data-testid="v2-mobile-bot-panel">
          <div
            class="rounded-14px bg-v2-canvas border border-solid border-v2-border p-22px flex flex-col items-center text-center gap-12px">
            <div
              class="w-48px h-48px rounded-12px bg-v2-ai-bg border border-solid border-v2-ai-border text-v2-accent flex items-center justify-center">
              <Monitor :size="22" />
            </div>
            <h2 class="text-16px font-700 m-0 text-v2-ink">Host 与 Bot 详细配置请在桌面端操作</h2>
            <p class="text-12px text-v2-muted m-0 leading-relaxed" data-testid="v2-mobile-bot-placeholder">
              移动端 Host/Bot 两级管理正在适配，请在桌面端操作
            </p>
            <button
              v-if="isWebRuntime"
              type="button"
              class="mt-4px w-full inline-flex items-center justify-center gap-6px px-14px py-10px rounded-10px bg-v2-accent hover:bg-v2-accent-hover text-white border-0 text-13px font-600 cursor-pointer transition-colors"
              data-testid="v2-mobile-bot-switch-desktop"
              @click="switchToDesktopLayout">
              <Monitor :size="15" />
              <span>切换为桌面版布局管理 Bot</span>
            </button>
          </div>

          <div v-if="botStore.enabledBots.length > 0" class="flex flex-col gap-8px">
            <div class="text-12px font-600 text-v2-muted px-4px">
              当前已启用的 Bot ({{ botStore.enabledBots.length }})
            </div>
            <div
              v-for="bot in botStore.enabledBots"
              :key="bot.botId"
              class="flex items-center justify-between gap-10px p-12px rounded-12px bg-v2-canvas border border-solid border-v2-border">
              <div class="flex items-center gap-10px min-w-0">
                <div
                  class="w-36px h-36px rounded-8px bg-v2-ai-bg border border-solid border-v2-ai-border text-v2-accent flex items-center justify-center shrink-0">
                  <Bot :size="18" />
                </div>
                <div class="min-w-0">
                  <div class="flex items-center gap-6px">
                    <span class="text-13px font-600 text-v2-ink truncate">{{ bot.displayName }}</span>
                    <span
                      class="px-5px py-1px rounded-4px bg-v2-active text-v2-ai-ink font-v2-mono text-10px font-600 leading-none">
                      AI
                    </span>
                  </div>
                  <div
                    v-if="bot.frameworkId || bot.modelId"
                    class="font-v2-mono text-11px text-v2-muted truncate mt-2px">
                    {{ [bot.frameworkId, bot.modelId].filter(Boolean).join(' · ') }}
                  </div>
                </div>
              </div>
              <button
                type="button"
                class="px-12px py-6px rounded-8px border border-solid border-v2-border bg-v2-canvas hover:border-v2-accent text-12px font-500 text-v2-ink cursor-pointer shrink-0"
                :data-testid="`v2-mobile-bot-chat-${bot.botId}`"
                @click="handleStartDirect(bot.botId)">
                发消息
              </button>
            </div>
          </div>
        </section>
        <V2ProfilePane v-else @logout="handleLogout" @password-changed="handlePasswordChanged" />
      </div>

      <nav
        v-if="!(activeTab === 'chat' && chatStore.activeRoomId)"
        class="flex border-t border-solid border-v2-border bg-v2-canvas shrink-0 select-none"
        style="padding-bottom: env(safe-area-inset-bottom)"
        aria-label="底部导航"
        data-testid="v2-mobile-tabbar">
        <button
          type="button"
          class="flex-1 py-8px border-0 bg-transparent text-11px cursor-pointer flex flex-col items-center gap-3px"
          :class="activeTab === 'chat' ? 'text-v2-accent font-600' : 'text-v2-muted'"
          data-testid="v2-tab-chat"
          aria-label="消息标签"
          @click="activeTab = 'chat'">
          <MessageSquare :size="18" />
          <span>消息</span>
        </button>
        <button
          type="button"
          class="flex-1 py-8px border-0 bg-transparent text-11px cursor-pointer flex flex-col items-center gap-3px"
          :class="activeTab === 'contacts' ? 'text-v2-accent font-600' : 'text-v2-muted'"
          data-testid="v2-tab-contacts"
          aria-label="联系人标签"
          @click="activeTab = 'contacts'">
          <Users :size="18" />
          <span>联系人</span>
        </button>
        <button
          type="button"
          class="flex-1 py-8px border-0 bg-transparent text-11px cursor-pointer flex flex-col items-center gap-3px relative"
          :class="activeTab === 'notifications' ? 'text-v2-accent font-600' : 'text-v2-muted'"
          data-testid="v2-tab-notifications"
          aria-label="系统通知标签"
          @click="activeTab = 'notifications'">
          <Bell :size="18" />
          <span>
            通知
            <template v-if="contactsStore.unreadNotificationCount > 0">
              ({{ contactsStore.unreadNotificationCount }})
            </template>
          </span>
        </button>
        <button
          type="button"
          class="flex-1 py-8px border-0 bg-transparent text-11px cursor-pointer flex flex-col items-center gap-3px"
          :class="activeTab === 'bot' ? 'text-v2-accent font-600' : 'text-v2-muted'"
          data-testid="v2-tab-bot"
          aria-label="Bot 管理标签"
          @click="activeTab = 'bot'">
          <Bot :size="18" />
          <span>Bot</span>
        </button>
        <button
          type="button"
          class="flex-1 py-8px border-0 bg-transparent text-11px cursor-pointer flex flex-col items-center gap-3px"
          :class="activeTab === 'profile' ? 'text-v2-accent font-600' : 'text-v2-muted'"
          data-testid="v2-tab-profile"
          aria-label="账号设置标签"
          @click="activeTab = 'profile'">
          <Settings :size="18" />
          <span>我</span>
        </button>
      </nav>
    </div>
  </div>
</template>

<script setup lang="ts">
import { Bell, Bot, MessageSquare, Monitor, Settings, Users } from 'lucide-vue-next'
import { computed, watch } from 'vue'
import V2ChatPane from '@/components/V2ChatPane.vue'
import V2ContactsPane from '@/components/V2ContactsPane.vue'
import V2NotificationsPane from '@/components/V2NotificationsPane.vue'
import V2ProfilePane from '@/components/V2ProfilePane.vue'
import V2RoomList, { type V2PinnedBotInfo } from '@/components/V2RoomList.vue'
import V2RoomSettingsPanel from '@/components/V2RoomSettingsPanel.vue'
import { DEFAULT_V2_API_PATH, resolveV2Endpoints } from '@/config/deployment'
import { resolveAvatarDisplayUrl } from '@/core/api'
import { getV2CoreContext } from '@/core/context'
import { useV2BotStore } from '@/core/stores/bot'
import { switchWebLayoutMode } from '@/router/webLayout'
import { useV2Shell } from '@/views/useV2Shell'

const {
  sessionStore,
  chatStore,
  contactsStore,
  layoutMode,
  runtimePlatform,
  activeTab,
  initializing,
  sendError,
  cancelError,
  cancellingKeys,
  creatingGroup,
  createGroupError,
  settingsOpen,
  quotaWarning,
  incomingToast,
  activeRoomHasMore,
  activeRoomLoadingHistory,
  activeRoomMembers,
  allInFlightUploads,
  activeRoomBlockedUserIds,
  activeRoomTasksByMessage,
  activeRoomBusyRuns,
  activeRoomRunProgress,
  ownedBotIds,
  allOwnedBotIds,
  usersByIdWithSelf,
  handleSelectRoom,
  handleMobileBack,
  handleStartDirect,
  handleCreateGroup,
  handleSend,
  handleRefreshTask,
  handleCancelTask,
  handleUploadFile,
  handleRetry,
  handleDiscard,
  handleLoadEarlier,
  handleMarkRead,
  handleTogglePin,
  handleToggleMute,
  handleLogout,
  handlePasswordChanged
} = useV2Shell()

const botStore = useV2BotStore()
const isWebRuntime = computed(() => {
  try {
    return getV2CoreContext().platform.runtime.isWeb
  } catch {
    return false
  }
})

watch(
  () => sessionStore.isAuthenticated,
  (authenticated) => {
    if (authenticated && !botStore.botsLoaded && !botStore.loadingBots) {
      void botStore.loadHostsAndBots().catch(() => {})
    }
  },
  { immediate: true }
)

const apiBaseUrl = computed(() => {
  try {
    const ctx = getV2CoreContext()
    return resolveV2Endpoints({ runtimePlatform: ctx.platform.runtime.runtimePlatform }).apiBaseUrl
  } catch {
    return DEFAULT_V2_API_PATH
  }
})

const pinnedBotInfo = computed<V2PinnedBotInfo | null>(() => {
  const firstBot = botStore.enabledBots[0]
  if (!firstBot) return null
  const host = botStore.hosts.find((item) => item.hostId === firstBot.hostId)
  return {
    botId: firstBot.botId,
    displayName: firstBot.displayName,
    avatarUrl: resolveAvatarDisplayUrl(firstBot.avatarUrl, apiBaseUrl.value),
    hostOnline: Boolean(host?.online)
  }
})

const switchToDesktopLayout = () => {
  switchWebLayoutMode('desktop')
}
</script>
