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

    <!-- 桌面双轴布局（Windows Desktop） -->
    <div
      v-else-if="layoutMode === 'desktop'"
      class="w-full h-full flex bg-#ffffff overflow-hidden"
      data-testid="v2-desktop-shell">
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
          :class="activeTab === 'aiclaw' ? 'bg-#2563eb text-#ffffff' : 'bg-transparent text-#cbd5e1'"
          data-testid="v2-nav-aiclaw"
          aria-label="Aiclaw 实例管理"
          @click="activeTab = 'aiclaw'">
          Aiclaw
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
          v-if="activeTab === 'chat'"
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
        <V2AiclawPanel v-else-if="activeTab === 'aiclaw'" />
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
            :users-by-id="contactsStore.usersById"
            :current-user-id="sessionStore.currentAccount?.id"
            :blocked-user-ids="activeRoomBlockedUserIds"
            :in-flight-uploads="allInFlightUploads"
            :tasks-by-message-id="activeRoomTasksByMessage"
            :busy-runs="activeRoomBusyRuns"
            :aiclaw-mode="chatStore.aiclawMode"
            :aiclaw-instance-ids="ownedAiclawIds"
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
          :aiclaw-mode="chatStore.aiclawMode"
          @close="settingsOpen = false"
          @left-room="settingsOpen = false" />
      </main>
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
          :aiclaw-mode="chatStore.aiclawMode"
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
          :aiclaw-mode="chatStore.aiclawMode"
          :aiclaw-instance-ids="ownedAiclawIds"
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
        <V2AiclawPanel v-else-if="activeTab === 'aiclaw'" />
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
          :class="activeTab === 'aiclaw' ? 'text-#2563eb font-600' : 'text-#6b7280'"
          data-testid="v2-tab-aiclaw"
          aria-label="Aiclaw 管理标签"
          @click="activeTab = 'aiclaw'">
          Aiclaw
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
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import V2AiclawPanel from '@/v2/components/V2AiclawPanel.vue'
import V2ChatPane from '@/v2/components/V2ChatPane.vue'
import V2ContactsPane from '@/v2/components/V2ContactsPane.vue'
import V2NotificationsPane from '@/v2/components/V2NotificationsPane.vue'
import V2ProfilePane from '@/v2/components/V2ProfilePane.vue'
import V2RoomList from '@/v2/components/V2RoomList.vue'
import V2RoomSettingsPanel from '@/v2/components/V2RoomSettingsPanel.vue'
import { getV2CoreContext } from '@/v2/core/context'
import { useV2AiclawStore } from '@/v2/core/stores/aiclaw'
import { useV2ChatStore } from '@/v2/core/stores/chat'
import { useV2ContactsStore } from '@/v2/core/stores/contacts'
import { useV2SessionStore } from '@/v2/core/stores/session'
import { formatAiclawPolicyDeniedError } from '@/v2/core/types'
import type { PickedFile } from '@/v2/platform/contracts/file'
import { V2HttpError } from '@/v2/platform/contracts/http'
import type { WebStoragePort } from '@/v2/platform/web/webStoragePort'

const router = useRouter()
const sessionStore = useV2SessionStore()
const chatStore = useV2ChatStore()
const contactsStore = useV2ContactsStore()
const aiclawStore = useV2AiclawStore()

const platform = getV2CoreContext().platform
const layoutMode = platform.runtime.layoutMode
const runtimePlatform = platform.runtime.runtimePlatform

const activeTab = ref<'chat' | 'contacts' | 'notifications' | 'aiclaw' | 'profile'>('chat')
const initializing = ref(!sessionStore.isAuthenticated)
const sendError = ref<string | null>(null)
const creatingGroup = ref(false)
const createGroupError = ref<string | null>(null)
const settingsOpen = ref(false)
const quotaWarning = ref<string | null>(null)
const incomingToast = ref<string | null>(null)
let incomingToastTimer: ReturnType<typeof setTimeout> | null = null
let unsubQuotaWarning: (() => void) | null = null

const activeRoomHasMore = computed(() =>
  chatStore.activeRoomId ? Boolean(chatStore.hasMoreByRoom[chatStore.activeRoomId]) : false
)
const activeRoomLoadingHistory = computed(() =>
  chatStore.activeRoomId ? Boolean(chatStore.loadingMessagesByRoom[chatStore.activeRoomId]) : false
)
const activeRoomMembers = computed(() =>
  chatStore.activeRoomId ? (chatStore.membersByRoom[chatStore.activeRoomId] ?? []) : []
)
const allInFlightUploads = computed(() => Object.values(chatStore.inFlightUploads))
const activeRoomBlockedUserIds = computed(() => chatStore.getEffectiveBlockedUserIds(chatStore.activeRoomId))
const activeRoomTasksByMessage = computed(() => aiclawStore.getTasksByMessageForRoom(chatStore.activeRoomId))
const activeRoomBusyRuns = computed(() => aiclawStore.getBusyRunsForRoom(chatStore.activeRoomId))
const ownedAiclawIds = computed(() => aiclawStore.instances.map((item) => item.aiclawId))

// 401 失效 / SESSION_REVOKED 自动回退到登录页（Windows 桌面端由 tauriAuthPort 统一单飞切窗，不在 home 窗内路由跳转）
watch(
  () => sessionStore.status,
  (nextStatus) => {
    if (nextStatus === 'unauthenticated' && !platform.runtime.isWindows) {
      void router.replace('/v2/login')
    }
  }
)

watch(
  () => sessionStore.sessionEpoch,
  () => {
    sendError.value = null
    creatingGroup.value = false
    createGroupError.value = null
    settingsOpen.value = false
    quotaWarning.value = null
    incomingToast.value = null
    activeTab.value = 'chat'
  }
)

watch(
  () => chatStore.activeRoomId,
  (nextId) => {
    if (!nextId) {
      settingsOpen.value = false
    }
    aiclawStore.startRoomTaskPolling(nextId)
  },
  { immediate: true }
)

const handleForegroundCalibrate = () => {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
  if (sessionStore.isAuthenticated && chatStore.activeRoomId) {
    void aiclawStore.calibrateActiveRoomTasks()
  }
}

watch(
  () => chatStore.lastIncomingAlert,
  (alert) => {
    if (!alert) return
    if (incomingToastTimer !== null) {
      clearTimeout(incomingToastTimer)
    }
    incomingToast.value = alert.previewText
    incomingToastTimer = setTimeout(() => {
      incomingToast.value = null
      incomingToastTimer = null
    }, 4000)
  }
)

onMounted(async () => {
  sessionStore.bindPlatform()
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleForegroundCalibrate)
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('focus', handleForegroundCalibrate)
  }
  const webStorage = platform.storage as Partial<WebStoragePort>
  if (typeof webStorage.onQuotaWarning === 'function') {
    unsubQuotaWarning = webStorage.onQuotaWarning((msg) => {
      quotaWarning.value = msg
    })
  }
  if (!sessionStore.isAuthenticated) {
    initializing.value = true
    try {
      const restored = await sessionStore.restoreSession()
      if (!restored) {
        if (platform.runtime.isWindows) {
          await platform.window.openLoginAndCloseHome(sessionStore.notice ?? undefined)
        } else {
          await router.replace('/v2/login')
        }
      }
    } finally {
      initializing.value = false
    }
  } else {
    initializing.value = false
  }
})

onBeforeUnmount(() => {
  aiclawStore.stopRoomTaskPolling()
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', handleForegroundCalibrate)
  }
  if (typeof window !== 'undefined') {
    window.removeEventListener('focus', handleForegroundCalibrate)
  }
  unsubQuotaWarning?.()
  unsubQuotaWarning = null
  if (incomingToastTimer !== null) {
    clearTimeout(incomingToastTimer)
    incomingToastTimer = null
  }
})

const handleSelectRoom = async (roomId: string) => {
  const epoch = platform.sessionEpoch.current
  sendError.value = null
  settingsOpen.value = false
  await chatStore.selectRoom(roomId)
  if (!platform.sessionEpoch.isCurrent(epoch) || chatStore.activeRoomId !== roomId) {
    return
  }
  await chatStore.markRoomRead(roomId).catch(() => {})
}

const handleMobileBack = () => {
  settingsOpen.value = false
  chatStore.activeRoomId = null
}

const handleStartDirect = async (peerUserId: string) => {
  sendError.value = null
  settingsOpen.value = false
  activeTab.value = 'chat'
  await chatStore.openDirectChat(peerUserId)
}

const handleCreateGroup = async (input: { name: string; avatarFile?: PickedFile | null; onSuccess?: () => void }) => {
  if (creatingGroup.value) return
  creatingGroup.value = true
  createGroupError.value = null
  try {
    await chatStore.createGroup({ name: input.name, avatarFile: input.avatarFile })
    input.onSuccess?.()
  } catch (error) {
    createGroupError.value = error instanceof Error ? error.message : String(error)
  } finally {
    creatingGroup.value = false
  }
}

const formatSendError = (error: unknown): string => {
  if (error instanceof V2HttpError && error.status === 403 && error.code === 'AICLAW_POLICY_DENIED') {
    return formatAiclawPolicyDeniedError(error.message)
  }
  if (error instanceof V2HttpError && error.status === 404 && error.code === 'USER_NOT_FOUND') {
    return '该 Aiclaw 实例已停用或已删除，无法发送消息 (404 USER_NOT_FOUND)'
  }
  return error instanceof Error ? error.message : String(error)
}

const handleSend = async (text: string, meta?: { inReplyTo?: string | null; mentions?: string[] }) => {
  if (!chatStore.activeRoomId) return
  sendError.value = null
  try {
    await chatStore.sendTextMessage(chatStore.activeRoomId, text, meta)
  } catch (error) {
    sendError.value = formatSendError(error)
  }
}

const handleRefreshTask = async (payload: {
  roomId: string
  runId: string
  messageId: string
  targetAiclawId: string
}) => {
  await aiclawStore
    .refreshTaskRun(payload.roomId, payload.runId, {
      messageId: payload.messageId,
      targetAiclawId: payload.targetAiclawId
    })
    .catch(() => {})
}

const handleUploadFile = async (payload: {
  file: PickedFile
  kind?: 'IMAGE' | 'FILE'
  inReplyTo?: string | null
  mentions?: string[]
}) => {
  if (!chatStore.activeRoomId) return
  sendError.value = null
  try {
    await chatStore.sendAttachmentMessage(chatStore.activeRoomId, payload.file, {
      kind: payload.kind,
      inReplyTo: payload.inReplyTo,
      mentions: payload.mentions
    })
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') return
    sendError.value = formatSendError(error)
  }
}

const handleRetry = async (clientMessageId: string) => {
  if (!chatStore.activeRoomId) return
  sendError.value = null
  try {
    await chatStore.retryOutboxMessage(chatStore.activeRoomId, clientMessageId)
  } catch (error) {
    sendError.value = formatSendError(error)
  }
}

const handleDiscard = async (clientMessageId: string) => {
  if (!chatStore.activeRoomId) return
  await chatStore.discardFailedOutboxMessage(chatStore.activeRoomId, clientMessageId)
}

const handleLoadEarlier = async () => {
  if (!chatStore.activeRoomId) return
  await chatStore.loadEarlierMessages(chatStore.activeRoomId)
}

const handleMarkRead = async () => {
  if (!chatStore.activeRoomId) return
  await chatStore.markRoomRead(chatStore.activeRoomId).catch(() => {})
}

const handleTogglePin = async (roomId: string, pinned: boolean) => {
  await chatStore.updateRoomPreferences(roomId, { pinned })
}

const handleToggleMute = async (roomId: string, muted: boolean) => {
  await chatStore.updateRoomPreferences(roomId, { muted })
}

const handleLogout = async () => {
  await sessionStore.logout('user')
  if (!platform.runtime.isWindows) {
    await router.replace('/v2/login')
  }
}

const handlePasswordChanged = async () => {
  if (!platform.runtime.isWindows) {
    await router.replace('/v2/login')
  }
}
</script>
