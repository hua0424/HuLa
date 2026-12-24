<template>
  <div
    class="w-full bg-#e2e8f0 text-#111827 flex justify-center box-border overflow-hidden"
    style="height: 100dvh"
    data-testid="v2-shell-page"
    :data-layout-mode="layoutMode"
    :data-runtime-platform="runtimePlatform">
    <div
      v-if="initializing"
      class="flex-1 flex items-center justify-center text-14px text-#475569"
      data-testid="v2-shell-loading">
      正在加载会话与本地记录...
    </div>

    <!-- 桌面双轴布局（Windows Desktop / Web Desktop） -->
    <div v-else class="w-full h-full flex bg-#ffffff overflow-hidden" data-testid="v2-desktop-shell">
      <nav
        class="w-72px bg-#0f172a text-#e2e8f0 flex flex-col items-center py-14px gap-12px shrink-0"
        aria-label="主导航">
        <button
          type="button"
          class="w-48px h-40px rounded-8px border-0 text-12px cursor-pointer"
          :class="activeTab === 'chat' ? 'bg-#2563eb text-#ffffff' : 'bg-transparent text-#cbd5e1'"
          data-testid="v2-nav-chat"
          aria-label="会话消息"
          @click="activeTab = 'chat'">
          消息
        </button>
        <button
          type="button"
          class="w-48px h-40px rounded-8px border-0 text-12px cursor-pointer"
          :class="activeTab === 'groups' ? 'bg-#2563eb text-#ffffff' : 'bg-transparent text-#cbd5e1'"
          data-testid="v2-nav-groups"
          aria-label="群聊"
          @click="activeTab = 'groups'">
          群
        </button>
        <button
          type="button"
          class="w-48px h-40px rounded-8px border-0 text-12px cursor-pointer"
          :class="activeTab === 'contacts' ? 'bg-#2563eb text-#ffffff' : 'bg-transparent text-#cbd5e1'"
          data-testid="v2-nav-contacts"
          aria-label="联系人与黑名单"
          @click="activeTab = 'contacts'">
          联系人
        </button>
        <button
          type="button"
          class="w-48px h-40px rounded-8px border-0 text-12px cursor-pointer relative"
          :class="activeTab === 'notifications' ? 'bg-#2563eb text-#ffffff' : 'bg-transparent text-#cbd5e1'"
          data-testid="v2-nav-notifications"
          aria-label="系统通知中心"
          @click="activeTab = 'notifications'">
          通知
          <span
            v-if="contactsStore.unreadNotificationCount > 0"
            class="absolute top-2px right-2px w-8px h-8px rounded-full bg-#ef4444"
            data-testid="v2-nav-notifications-badge" />
        </button>
        <button
          type="button"
          class="w-48px h-40px rounded-8px border-0 text-12px cursor-pointer"
          :class="activeTab === 'bot' ? 'bg-#2563eb text-#ffffff' : 'bg-transparent text-#cbd5e1'"
          data-testid="v2-nav-bot"
          aria-label="Host 与 Bot 管理"
          @click="activeTab = 'bot'">
          Bot
        </button>
        <button
          type="button"
          class="w-48px h-40px rounded-8px border-0 text-12px cursor-pointer mt-auto"
          :class="activeTab === 'profile' ? 'bg-#2563eb text-#ffffff' : 'bg-transparent text-#cbd5e1'"
          data-testid="v2-nav-profile"
          aria-label="账号设置"
          @click="activeTab = 'profile'">
          我
        </button>
      </nav>

      <div v-if="activeTab === 'bot'" class="flex-1 min-w-0 h-full flex flex-col overflow-hidden">
        <div
          v-if="sessionStore.notice"
          class="px-10px py-8px bg-#fef3c7 text-#92400e text-12px border-b border-solid border-#fcd34d shrink-0"
          data-testid="v2-shell-notice">
          {{ sessionStore.notice.message }}
        </div>
        <div
          v-if="quotaWarning"
          class="px-10px py-8px bg-#fee2e2 text-#991b1b text-12px border-b border-solid border-#fca5a5 shrink-0"
          data-testid="v2-shell-quota-warning">
          {{ quotaWarning }}
        </div>
        <div
          v-if="incomingToast"
          class="px-10px py-6px bg-#dbeafe text-#1e40af text-12px border-b border-solid border-#93c5fd shrink-0"
          data-testid="v2-shell-incoming-toast">
          新消息提醒：{{ incomingToast }}
        </div>
        <V2BotManagementPanel class="flex-1 min-h-0" @start-direct="handleStartDirect" />
      </div>

      <template v-else>
        <aside class="w-300px border-r border-solid border-#e5e7eb h-full min-h-0 flex flex-col shrink-0">
          <div
            v-if="sessionStore.notice"
            class="px-10px py-8px bg-#fef3c7 text-#92400e text-12px border-b border-solid border-#fcd34d"
            data-testid="v2-shell-notice">
            {{ sessionStore.notice.message }}
          </div>
          <div
            v-if="quotaWarning"
            class="px-10px py-8px bg-#fee2e2 text-#991b1b text-12px border-b border-solid border-#fca5a5"
            data-testid="v2-shell-quota-warning">
            {{ quotaWarning }}
          </div>
          <div
            v-if="incomingToast"
            class="px-10px py-6px bg-#dbeafe text-#1e40af text-12px border-b border-solid border-#93c5fd"
            data-testid="v2-shell-incoming-toast">
            新消息提醒：{{ incomingToast }}
          </div>
          <V2RoomList
            v-if="activeTab === 'chat' || activeTab === 'groups'"
            :rooms="chatStore.sortedRooms"
            :mode="activeTab === 'groups' ? 'groups' : 'all'"
            :active-room-id="chatStore.activeRoomId"
            :loading="chatStore.loadingRooms"
            :creating-group="creatingGroup"
            :create-group-error="createGroupError"
            @select="handleSelectRoom"
            @refresh="chatStore.syncRooms()"
            @toggle-pin="handleTogglePin"
            @toggle-mute="handleToggleMute"
            @create-group="handleCreateGroup" />
          <V2ContactsPane v-else-if="activeTab === 'contacts'" @start-direct="handleStartDirect" />
          <V2NotificationsPane v-else-if="activeTab === 'notifications'" />
          <V2ProfilePane v-else @logout="handleLogout" @password-changed="handlePasswordChanged" />
        </aside>

        <main class="flex-1 h-full min-w-0 min-h-0 flex">
          <div class="flex-1 min-w-0 h-full flex flex-col">
            <V2ChatPane
              :room="chatStore.activeRoom"
              :timeline="chatStore.activeTimeline"
              :has-more="activeRoomHasMore"
              :loading-history="activeRoomLoadingHistory"
              :send-error="sendError"
              :members="activeRoomMembers"
              :users-by-id="usersByIdWithSelf"
              :current-user-id="sessionStore.currentAccount?.id"
              :blocked-user-ids="activeRoomBlockedUserIds"
              :in-flight-uploads="allInFlightUploads"
              :tasks-by-message-id="activeRoomTasksByMessage"
              :busy-runs="activeRoomBusyRuns"
              :bot-mode="chatStore.botMode"
              :bot-ids="ownedBotIds"
              @send="handleSend"
              @upload-file="handleUploadFile"
              @cancel-upload="chatStore.cancelUpload"
              @toggle-settings="settingsOpen = !settingsOpen"
              @retry="handleRetry"
              @discard="handleDiscard"
              @load-earlier="handleLoadEarlier"
              @mark-read="handleMarkRead"
              @refresh-task="handleRefreshTask" />
          </div>
          <V2RoomSettingsPanel
            v-if="settingsOpen && chatStore.activeRoom"
            :room="chatStore.activeRoom"
            :bot-mode="chatStore.botMode"
            @close="settingsOpen = false"
            @left-room="settingsOpen = false" />
        </main>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import V2BotManagementPanel from '@/components/V2BotManagementPanel.vue'
import V2ChatPane from '@/components/V2ChatPane.vue'
import V2ContactsPane from '@/components/V2ContactsPane.vue'
import V2NotificationsPane from '@/components/V2NotificationsPane.vue'
import V2ProfilePane from '@/components/V2ProfilePane.vue'
import V2RoomList from '@/components/V2RoomList.vue'
import V2RoomSettingsPanel from '@/components/V2RoomSettingsPanel.vue'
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
  ownedBotIds,
  usersByIdWithSelf,
  handleSelectRoom,
  handleStartDirect,
  handleCreateGroup,
  handleSend,
  handleRefreshTask,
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
</script>
