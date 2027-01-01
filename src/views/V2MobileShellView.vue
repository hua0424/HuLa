<template>
  <div
    class="w-full bg-v2-canvas text-v2-ink flex box-border overflow-hidden"
    style="height: var(--v2-viewport-height, 100dvh); padding-top: env(safe-area-inset-top)"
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
    <div v-else class="w-full h-full flex flex-col bg-v2-canvas overflow-hidden" data-testid="v2-mobile-shell">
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

      <div class="relative flex-1 min-h-0 flex flex-col overflow-hidden">
        <template v-if="activeTab === 'chat' && chatStore.activeRoomId">
          <V2ChatPane
            v-bind="chatPaneProps"
            :desktop-layout="false"
            :show-back="true"
            v-on="chatPaneListeners"
            @back="handleMobileBack" />
          <V2RoomRightRail
            v-if="settingsOpen && chatStore.activeParentRoom"
            class="absolute inset-0 z-30"
            :parent-room="chatStore.activeParentRoom"
            :active-topic="chatStore.activeTopic"
            :bot-mode="chatStore.botMode"
            :desktop-layout="false"
            @close="settingsOpen = false"
            @left-room="handleMobileLeftRoom"
            @select-main="handleMobileSelectMain"
            @select-topic="handleMobileSelectTopic" />
        </template>
        <V2RoomList
          v-else-if="activeTab === 'chat'"
          :desktop-layout="false"
          :rooms="chatStore.sortedRooms"
          :active-room-id="chatStore.effectiveActiveParentRoomId"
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
          @start-bot-direct="handleStartDirect"
          @open-quick-search="quickSearchOpen = true" />
        <V2ContactsPane v-else-if="activeTab === 'contacts'" @start-direct="handleStartDirect" />
        <V2NotificationsPane v-else-if="activeTab === 'notifications'" />
        <div
          v-else-if="activeTab === 'bot'"
          class="flex-1 min-h-0 h-full flex flex-col overflow-hidden"
          data-testid="v2-mobile-bot-panel">
          <V2BotManagementPanel :desktop-layout="false" @start-direct="handleStartDirect" />
        </div>
        <V2ProfilePane
          v-else
          @logout="handleLogout"
          @password-changed="handlePasswordChanged"
          @open-bot-hub="activeTab = 'bot'" />
      </div>

      <nav
        v-if="!(activeTab === 'chat' && chatStore.activeRoomId)"
        class="flex border-t border-solid border-v2-border bg-v2-canvas shrink-0 select-none"
        :style="tabbarStyle"
        aria-label="底部导航"
        data-testid="v2-mobile-tabbar">
        <button
          type="button"
          class="flex-1 pt-10px pb-8px border-0 bg-transparent text-12px cursor-pointer flex flex-col items-center gap-4px"
          :class="activeTab === 'chat' ? 'text-v2-accent font-600' : 'text-v2-muted'"
          data-testid="v2-tab-chat"
          aria-label="消息标签"
          @click="activeTab = 'chat'">
          <MessageSquare :size="24" />
          <span>消息</span>
        </button>
        <button
          type="button"
          class="flex-1 pt-10px pb-8px border-0 bg-transparent text-12px cursor-pointer flex flex-col items-center gap-4px"
          :class="activeTab === 'contacts' ? 'text-v2-accent font-600' : 'text-v2-muted'"
          data-testid="v2-tab-contacts"
          aria-label="联系人标签"
          @click="activeTab = 'contacts'">
          <Users :size="24" />
          <span>联系人</span>
        </button>
        <button
          type="button"
          class="flex-1 pt-10px pb-8px border-0 bg-transparent text-12px cursor-pointer flex flex-col items-center gap-4px relative"
          :class="activeTab === 'notifications' ? 'text-v2-accent font-600' : 'text-v2-muted'"
          data-testid="v2-tab-notifications"
          aria-label="系统通知标签"
          @click="activeTab = 'notifications'">
          <Bell :size="24" />
          <span>
            通知
            <template v-if="contactsStore.unreadNotificationCount > 0">
              ({{ contactsStore.unreadNotificationCount }})
            </template>
          </span>
        </button>
        <button
          type="button"
          class="flex-1 pt-10px pb-8px border-0 bg-transparent text-12px cursor-pointer flex flex-col items-center gap-4px"
          :class="activeTab === 'bot' ? 'text-v2-accent font-600' : 'text-v2-muted'"
          data-testid="v2-tab-bot"
          aria-label="Bot 管理标签"
          @click="activeTab = 'bot'">
          <Bot :size="24" />
          <span>Bot</span>
        </button>
        <button
          type="button"
          class="flex-1 pt-10px pb-8px border-0 bg-transparent text-12px cursor-pointer flex flex-col items-center gap-4px"
          :class="activeTab === 'profile' ? 'text-v2-accent font-600' : 'text-v2-muted'"
          data-testid="v2-tab-profile"
          aria-label="账号设置标签"
          @click="activeTab = 'profile'">
          <Settings :size="24" />
          <span>我</span>
        </button>
      </nav>

      <V2QuickSearchModal
        v-if="quickSearchOpen"
        :desktop-layout="false"
        :rooms="chatStore.sortedRooms"
        :active-room-id="chatStore.effectiveActiveParentRoomId"
        :bot-ids="ownedBotIds"
        @close="quickSearchOpen = false"
        @select-room="handleQuickSelectRoom"
        @start-direct="handleStartDirect" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { Bell, Bot, MessageSquare, Settings, Users } from 'lucide-vue-next'
import { computed, watch } from 'vue'
import { provideMobileBackStack, useMobileBackEntry } from '@/components/useMobileBackStack'
import V2BotManagementPanel from '@/components/V2BotManagementPanel.vue'
import V2ChatPane from '@/components/V2ChatPane.vue'
import V2ContactsPane from '@/components/V2ContactsPane.vue'
import V2NotificationsPane from '@/components/V2NotificationsPane.vue'
import V2ProfilePane from '@/components/V2ProfilePane.vue'
import V2QuickSearchModal from '@/components/V2QuickSearchModal.vue'
import V2RoomList, { type V2PinnedBotInfo } from '@/components/V2RoomList.vue'
import V2RoomRightRail from '@/components/V2RoomRightRail.vue'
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
  creatingGroup,
  createGroupError,
  settingsOpen,
  quickSearchOpen,
  quotaWarning,
  incomingToast,
  ownedBotIds,
  chatPaneProps,
  chatPaneListeners,
  handleSelectRoom,
  handleSelectTopic,
  handleReturnToParent,
  handleQuickSelectRoom,
  handleMobileBack,
  handleStartDirect,
  handleCreateGroup,
  handleTogglePin,
  handleToggleMute,
  handleLogout,
  handlePasswordChanged
} = useV2Shell()

const botStore = useV2BotStore()
const backStack = provideMobileBackStack()

watch(
  () => sessionStore.sessionEpoch,
  () => {
    backStack.reset()
  },
  { flush: 'sync' }
)

watch(
  () => sessionStore.status,
  (nextStatus) => {
    if (nextStatus === 'unauthenticated') {
      backStack.dispose()
    }
  },
  { flush: 'sync' }
)

const handleMobileSelectMain = async () => {
  settingsOpen.value = false
  await handleReturnToParent()
}

const handleMobileSelectTopic = async (topicId: string) => {
  settingsOpen.value = false
  await handleSelectTopic(topicId)
}

const handleMobileLeftRoom = () => {
  settingsOpen.value = false
  chatStore.clearActiveSelection()
}

useMobileBackEntry(
  () => activeTab.value === 'chat' && Boolean(chatStore.effectiveActiveParentRoomId),
  () => {
    settingsOpen.value = false
    chatStore.clearActiveSelection()
  }
)

useMobileBackEntry(
  () => activeTab.value === 'chat' && Boolean(chatStore.activeTopic),
  () => {
    settingsOpen.value = false
    void handleReturnToParent()
  }
)

useMobileBackEntry(
  () => settingsOpen.value,
  () => {
    settingsOpen.value = false
  }
)

useMobileBackEntry(
  () => quickSearchOpen.value,
  () => {
    quickSearchOpen.value = false
  }
)

watch(
  settingsOpen,
  (open) => {
    if (open && typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
      document.activeElement.blur()
    }
  },
  { flush: 'sync' }
)

watch(
  () => sessionStore.isAuthenticated,
  (authenticated) => {
    if (authenticated && !botStore.botsLoaded && !botStore.loadingBots) {
      void botStore.loadHostsAndBots().catch(() => {})
    }
  },
  { immediate: true }
)

const isAndroidNative = computed(() => {
  try {
    return getV2CoreContext().platform.runtime.isAndroid
  } catch {
    return false
  }
})

// Android 原生端已由 MainActivity.kt 统一兜底 max(systemBars.bottom, 20dp)，避免双倍留白
const tabbarStyle = computed(() => ({
  paddingBottom: isAndroidNative.value ? '0px' : 'max(20px, env(safe-area-inset-bottom))'
}))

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
