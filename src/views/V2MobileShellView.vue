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
          :sending="sendingComposed"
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
          @send-composed="handleSendComposed"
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
        <div
          v-else-if="activeTab === 'bot'"
          class="flex-1 min-h-0 h-full flex flex-col overflow-hidden"
          data-testid="v2-mobile-bot-panel">
          <V2BotManagementPanel :desktop-layout="false" @start-direct="handleStartDirect" />
        </div>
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
import { Bell, Bot, MessageSquare, Settings, Users } from 'lucide-vue-next'
import { computed, watch } from 'vue'
import V2BotManagementPanel from '@/components/V2BotManagementPanel.vue'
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
  sendingComposed,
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
  handleSendComposed,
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
</script>
