<template>
  <div
    class="w-full bg-v2-canvas text-v2-ink flex justify-center box-border overflow-hidden relative"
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

    <!-- 桌面双轴布局（Crisp Daylight Slate：56px 浅灰左轨 + 268px 侧栏 + 1fr 白色画布） -->
    <div v-else class="w-full h-full flex bg-v2-canvas overflow-hidden" data-testid="v2-desktop-shell">
      <nav
        class="w-56px box-border bg-v2-rail border-r border-solid border-v2-border flex flex-col items-center py-14px gap-8px shrink-0 select-none"
        aria-label="主导航">
        <!-- 顶部极简几何品牌标识 -->
        <div
          class="w-36px h-36px rounded-10px bg-v2-accent text-white flex items-center justify-center mb-8px shrink-0"
          title="aichat">
          <MessageSquare :size="18" />
        </div>

        <button
          type="button"
          class="w-40px h-40px rounded-10px flex items-center justify-center cursor-pointer transition-colors"
          :class="
            isChatTabActive && !profileModalOpen
              ? 'bg-v2-canvas text-v2-accent border border-solid border-v2-border shadow-[0_1px_2px_rgba(15,23,42,0.05)]'
              : 'bg-transparent text-v2-muted border border-solid border-transparent hover:bg-v2-active hover:text-v2-accent'
          "
          data-testid="v2-nav-chat"
          aria-label="会话消息"
          title="消息"
          @click="selectMainTab('chat')">
          <MessageSquare :size="19" />
        </button>

        <button
          type="button"
          class="w-40px h-40px rounded-10px flex items-center justify-center cursor-pointer transition-colors"
          :class="
            activeTab === 'contacts' && !profileModalOpen
              ? 'bg-v2-canvas text-v2-accent border border-solid border-v2-border shadow-[0_1px_2px_rgba(15,23,42,0.05)]'
              : 'bg-transparent text-v2-muted border border-solid border-transparent hover:bg-v2-active hover:text-v2-accent'
          "
          data-testid="v2-nav-contacts"
          aria-label="联系人与黑名单"
          title="联系人"
          @click="selectMainTab('contacts')">
          <Users :size="19" />
        </button>

        <button
          type="button"
          class="w-40px h-40px rounded-10px flex items-center justify-center cursor-pointer relative transition-colors"
          :class="
            activeTab === 'notifications' && !profileModalOpen
              ? 'bg-v2-canvas text-v2-accent border border-solid border-v2-border shadow-[0_1px_2px_rgba(15,23,42,0.05)]'
              : 'bg-transparent text-v2-muted border border-solid border-transparent hover:bg-v2-active hover:text-v2-accent'
          "
          data-testid="v2-nav-notifications"
          aria-label="系统通知中心"
          title="通知"
          @click="selectMainTab('notifications')">
          <Bell :size="19" />
          <span
            v-if="contactsStore.unreadNotificationCount > 0"
            class="absolute top-6px right-6px w-8px h-8px rounded-full bg-v2-danger ring-2 ring-v2-rail"
            data-testid="v2-nav-notifications-badge" />
        </button>

        <button
          type="button"
          class="w-40px h-40px rounded-10px flex items-center justify-center cursor-pointer transition-colors"
          :class="
            activeTab === 'bot' && !profileModalOpen
              ? 'bg-v2-canvas text-v2-accent border border-solid border-v2-border shadow-[0_1px_2px_rgba(15,23,42,0.05)]'
              : 'bg-transparent text-v2-muted border border-solid border-transparent hover:bg-v2-active hover:text-v2-accent'
          "
          data-testid="v2-nav-bot"
          aria-label="Host 与 Bot 管理"
          title="Bot"
          @click="selectMainTab('bot')">
          <Bot :size="19" />
        </button>

        <button
          type="button"
          class="w-36px h-36px rounded-10px flex items-center justify-center cursor-pointer mt-auto overflow-hidden text-13px font-600 transition-colors"
          :class="
            profileModalOpen
              ? 'bg-v2-active text-v2-ai-ink border border-solid border-v2-accent'
              : 'bg-v2-active text-v2-ai-ink border border-solid border-v2-border hover:border-v2-accent'
          "
          data-testid="v2-nav-profile"
          aria-label="账号设置"
          :title="profileTitle"
          @click="openProfileModal">
          <img
            v-if="currentAvatarUrl"
            :src="currentAvatarUrl"
            :alt="currentUserName"
            class="w-full h-full object-cover" />
          <span v-else>{{ currentUserInitial }}</span>
        </button>
      </nav>

      <!-- 全宽视图区：Bot 管理 / 联系人工作区 / 系统通知中心 -->
      <div
        v-if="activeTab === 'bot' || activeTab === 'contacts' || activeTab === 'notifications'"
        class="flex-1 min-w-0 h-full flex flex-col overflow-hidden bg-v2-canvas">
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
        <V2BotManagementPanel v-if="activeTab === 'bot'" class="flex-1 min-h-0" @start-direct="handleStartDirect" />
        <V2ContactsPane
          v-else-if="activeTab === 'contacts'"
          class="flex-1 min-h-0"
          :desktop-layout="true"
          @start-direct="handleStartDirect" />
        <V2NotificationsPane v-else class="flex-1 min-h-0" :desktop-layout="true" />
      </div>

      <!-- 主聊天工作台（268px 侧栏 + 1fr 消息画布 + 按需 320px 右抽屉） -->
      <template v-else>
        <aside
          class="w-268px box-border bg-v2-sidebar border-r border-solid border-v2-border h-full min-h-0 flex flex-col shrink-0">
          <div
            v-if="sessionStore.notice"
            class="px-12px py-8px bg-v2-warn-bg text-v2-warn text-12px border-b border-solid border-v2-warn-border"
            data-testid="v2-shell-notice">
            {{ sessionStore.notice.message }}
          </div>
          <div
            v-if="quotaWarning"
            class="px-12px py-8px bg-#fef2f2 text-v2-danger text-12px border-b border-solid border-#fecaca"
            data-testid="v2-shell-quota-warning">
            {{ quotaWarning }}
          </div>
          <div
            v-if="incomingToast"
            class="px-12px py-6px bg-v2-active text-v2-ai-ink text-12px border-b border-solid border-v2-ai-border"
            data-testid="v2-shell-incoming-toast">
            新消息提醒：{{ incomingToast }}
          </div>
          <V2RoomList
            :rooms="chatStore.sortedRooms"
            :mode="activeTab === 'groups' ? 'groups' : 'all'"
            :active-room-id="chatStore.activeRoomId"
            :loading="chatStore.loadingRooms"
            :creating-group="creatingGroup"
            :create-group-error="createGroupError"
            :bot-ids="ownedBotIds"
            :pinned-bot="pinnedBotInfo"
            :show-shortcut-hint="true"
            @select="handleSelectRoom"
            @refresh="chatStore.syncRooms()"
            @toggle-pin="handleTogglePin"
            @toggle-mute="handleToggleMute"
            @create-group="handleCreateGroup"
            @start-bot-direct="handleStartDirect"
            @open-quick-search="quickSearchOpen = true" />
        </aside>

        <main class="flex-1 h-full min-w-0 min-h-0 flex bg-v2-canvas">
          <div class="flex-1 min-w-0 h-full flex flex-col">
            <V2ChatPane
              :room="chatStore.activeRoom"
              :timeline="chatStore.activeTimeline"
              :has-more="activeRoomHasMore"
              :loading-history="activeRoomLoadingHistory"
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
          </div>
          <V2RoomSettingsPanel
            v-if="settingsOpen && chatStore.activeRoom"
            :room="chatStore.activeRoom"
            :bot-mode="chatStore.botMode"
            @close="settingsOpen = false"
            @left-room="settingsOpen = false" />
        </main>
      </template>

      <!-- ⌘K 简版全局快捷搜索弹层（屏 03） -->
      <V2QuickSearchModal
        v-if="quickSearchOpen"
        :rooms="chatStore.sortedRooms"
        :active-room-id="chatStore.activeRoomId"
        :bot-ids="ownedBotIds"
        @close="quickSearchOpen = false"
        @select-room="handleQuickSelectRoom"
        @start-direct="handleStartDirect" />

      <!-- 居中两栏个人与偏好设置弹窗（屏 09） -->
      <div
        v-if="profileModalOpen"
        class="fixed inset-0 z-50 bg-[rgba(15,23,42,0.20)] flex items-center justify-center p-20px box-border"
        data-testid="v2-profile-modal-backdrop"
        @click.self="closeProfileModal">
        <V2ProfilePane
          :modal="true"
          @close="closeProfileModal"
          @open-bot-hub="openBotHubFromSettings"
          @logout="handleModalLogout"
          @password-changed="handleModalPasswordChanged" />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { Bell, Bot, MessageSquare, Users } from 'lucide-vue-next'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import V2BotManagementPanel from '@/components/V2BotManagementPanel.vue'
import V2ChatPane from '@/components/V2ChatPane.vue'
import V2ContactsPane from '@/components/V2ContactsPane.vue'
import V2NotificationsPane from '@/components/V2NotificationsPane.vue'
import V2ProfilePane from '@/components/V2ProfilePane.vue'
import V2QuickSearchModal from '@/components/V2QuickSearchModal.vue'
import V2RoomList, { type V2PinnedBotInfo } from '@/components/V2RoomList.vue'
import V2RoomSettingsPanel from '@/components/V2RoomSettingsPanel.vue'
import { DEFAULT_V2_API_PATH, resolveV2Endpoints } from '@/config/deployment'
import { resolveAvatarDisplayUrl } from '@/core/api'
import { getV2CoreContext } from '@/core/context'
import { useV2BotStore } from '@/core/stores/bot'
import { useV2Shell, type V2ShellTab } from '@/views/useV2Shell'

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
const quickSearchOpen = ref(false)
const profileModalOpen = ref(false)

watch(
  () => sessionStore.isAuthenticated,
  (authenticated) => {
    if (authenticated && !botStore.botsLoaded && !botStore.loadingBots) {
      void botStore.loadHostsAndBots().catch(() => {})
    }
  },
  { immediate: true }
)

watch(
  () => sessionStore.sessionEpoch,
  () => {
    quickSearchOpen.value = false
    profileModalOpen.value = false
  }
)

const isChatTabActive = computed(() => activeTab.value === 'chat' || activeTab.value === 'groups')

const selectMainTab = (tab: V2ShellTab) => {
  profileModalOpen.value = false
  activeTab.value = tab
}

const openProfileModal = () => {
  quickSearchOpen.value = false
  profileModalOpen.value = true
}

const closeProfileModal = () => {
  profileModalOpen.value = false
  if (activeTab.value === 'profile') {
    activeTab.value = 'chat'
  }
}

const openBotHubFromSettings = () => {
  profileModalOpen.value = false
  activeTab.value = 'bot'
}

const handleModalLogout = async () => {
  profileModalOpen.value = false
  await handleLogout()
}

const handleModalPasswordChanged = async () => {
  profileModalOpen.value = false
  await handlePasswordChanged()
}

const handleQuickSelectRoom = async (roomId: string) => {
  activeTab.value = 'chat'
  await handleSelectRoom(roomId)
}

const handleGlobalShortcut = (event: KeyboardEvent) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    profileModalOpen.value = false
    quickSearchOpen.value = !quickSearchOpen.value
    return
  }
  if (event.key === 'Escape' && profileModalOpen.value) {
    event.preventDefault()
    closeProfileModal()
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleGlobalShortcut)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleGlobalShortcut)
})

const currentUserName = computed(
  () => sessionStore.currentAccount?.displayName || sessionStore.currentAccount?.username || '我'
)
const currentUserInitial = computed(() => currentUserName.value.slice(0, 1).toUpperCase())
const currentAvatarUrl = computed(() => {
  try {
    return sessionStore.currentAvatarDisplayUrl
  } catch {
    return null
  }
})
const profileTitle = computed(() => `账号与设置 — ${currentUserName.value}`)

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
