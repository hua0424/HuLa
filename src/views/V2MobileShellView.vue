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

    <!-- 移动双轴布局（H5 浏览器 / Android，宽屏浏览器自动居中容器，100dvh 适配软键盘） -->
    <div
      v-else
      class="w-full max-w-480px h-full flex flex-col bg-#ffffff shadow-sm overflow-hidden"
      data-testid="v2-mobile-shell">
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
          :users-by-id="contactsStore.usersById"
          :current-user-id="sessionStore.currentAccount?.id"
          :blocked-user-ids="activeRoomBlockedUserIds"
          :in-flight-uploads="allInFlightUploads"
          :tasks-by-message-id="activeRoomTasksByMessage"
          :busy-runs="activeRoomBusyRuns"
          :bot-mode="chatStore.botMode"
          :bot-ids="ownedBotIds"
          @back="handleMobileBack"
          @send="handleSend"
          @upload-file="handleUploadFile"
          @cancel-upload="chatStore.cancelUpload"
          @toggle-settings="settingsOpen = !settingsOpen"
          @retry="handleRetry"
          @discard="handleDiscard"
          @load-earlier="handleLoadEarlier"
          @mark-read="handleMarkRead"
          @refresh-task="handleRefreshTask" />
        <V2RoomList
          v-else-if="activeTab === 'chat'"
          :rooms="chatStore.sortedRooms"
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
        <section
          v-else-if="activeTab === 'bot'"
          class="flex-1 flex items-center justify-center p-20px text-center text-13px text-#475569"
          data-testid="v2-mobile-bot-placeholder">
          移动端 Host/Bot 两级管理正在适配，请在桌面端操作
        </section>
        <V2ProfilePane v-else @logout="handleLogout" @password-changed="handlePasswordChanged" />
      </div>

      <nav
        v-if="!(activeTab === 'chat' && chatStore.activeRoomId)"
        class="flex border-t border-solid border-#e5e7eb bg-#ffffff shrink-0"
        style="padding-bottom: env(safe-area-inset-bottom)"
        aria-label="底部导航"
        data-testid="v2-mobile-tabbar">
        <button
          type="button"
          class="flex-1 py-10px border-0 bg-transparent text-13px cursor-pointer"
          :class="activeTab === 'chat' ? 'text-#2563eb font-600' : 'text-#6b7280'"
          data-testid="v2-tab-chat"
          aria-label="消息标签"
          @click="activeTab = 'chat'">
          消息
        </button>
        <button
          type="button"
          class="flex-1 py-10px border-0 bg-transparent text-13px cursor-pointer"
          :class="activeTab === 'contacts' ? 'text-#2563eb font-600' : 'text-#6b7280'"
          data-testid="v2-tab-contacts"
          aria-label="联系人标签"
          @click="activeTab = 'contacts'">
          联系人
        </button>
        <button
          type="button"
          class="flex-1 py-10px border-0 bg-transparent text-13px cursor-pointer"
          :class="activeTab === 'notifications' ? 'text-#2563eb font-600' : 'text-#6b7280'"
          data-testid="v2-tab-notifications"
          aria-label="系统通知标签"
          @click="activeTab = 'notifications'">
          通知
          <span v-if="contactsStore.unreadNotificationCount > 0">({{ contactsStore.unreadNotificationCount }})</span>
        </button>
        <button
          type="button"
          class="flex-1 py-10px border-0 bg-transparent text-13px cursor-pointer"
          :class="activeTab === 'bot' ? 'text-#2563eb font-600' : 'text-#6b7280'"
          data-testid="v2-tab-bot"
          aria-label="Bot 管理标签"
          @click="activeTab = 'bot'">
          Bot
        </button>
        <button
          type="button"
          class="flex-1 py-10px border-0 bg-transparent text-13px cursor-pointer"
          :class="activeTab === 'profile' ? 'text-#2563eb font-600' : 'text-#6b7280'"
          data-testid="v2-tab-profile"
          aria-label="账号设置标签"
          @click="activeTab = 'profile'">
          我
        </button>
      </nav>
    </div>
  </div>
</template>

<script setup lang="ts">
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
  handleSelectRoom,
  handleMobileBack,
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
