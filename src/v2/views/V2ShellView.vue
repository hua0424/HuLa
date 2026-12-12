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
          aria-label="私聊消息"
          @click="activeTab = 'chat'">
          消息
        </button>
        <button
          type="button"
          class="w-48px h-40px rounded-8px border-0 text-12px cursor-pointer relative"
          :class="activeTab === 'contacts' ? 'bg-#2563eb text-#ffffff' : 'bg-transparent text-#cbd5e1'"
          data-testid="v2-nav-contacts"
          aria-label="联系人与通知"
          @click="activeTab = 'contacts'">
          联系人
          <span
            v-if="contactsStore.unreadNotificationCount > 0"
            class="absolute top-2px right-2px w-8px h-8px rounded-full bg-#ef4444" />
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
        <V2RoomList
          v-if="activeTab === 'chat'"
          :rooms="chatStore.sortedRooms"
          :active-room-id="chatStore.activeRoomId"
          :loading="chatStore.loadingRooms"
          @select="handleSelectRoom"
          @refresh="chatStore.syncRooms()"
          @toggle-pin="handleTogglePin"
          @toggle-mute="handleToggleMute" />
        <V2ContactsPane v-else-if="activeTab === 'contacts'" @start-direct="handleStartDirect" />
        <V2ProfilePane v-else @logout="handleLogout" @password-changed="handlePasswordChanged" />
      </aside>

      <main class="flex-1 h-full min-w-0 min-h-0 flex flex-col">
        <V2ChatPane
          :room="chatStore.activeRoom"
          :timeline="chatStore.activeTimeline"
          :has-more="activeRoomHasMore"
          :loading-history="activeRoomLoadingHistory"
          :send-error="sendError"
          @send="handleSend"
          @retry="handleRetry"
          @discard="handleDiscard"
          @load-earlier="handleLoadEarlier"
          @mark-read="handleMarkRead" />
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

      <div class="flex-1 min-h-0 flex flex-col overflow-hidden">
        <V2ChatPane
          v-if="activeTab === 'chat' && chatStore.activeRoomId"
          :room="chatStore.activeRoom"
          :timeline="chatStore.activeTimeline"
          :has-more="activeRoomHasMore"
          :loading-history="activeRoomLoadingHistory"
          :show-back="true"
          :send-error="sendError"
          @back="chatStore.activeRoomId = null"
          @send="handleSend"
          @retry="handleRetry"
          @discard="handleDiscard"
          @load-earlier="handleLoadEarlier"
          @mark-read="handleMarkRead" />
        <V2RoomList
          v-else-if="activeTab === 'chat'"
          :rooms="chatStore.sortedRooms"
          :active-room-id="chatStore.activeRoomId"
          :loading="chatStore.loadingRooms"
          @select="handleSelectRoom"
          @refresh="chatStore.syncRooms()"
          @toggle-pin="handleTogglePin"
          @toggle-mute="handleToggleMute" />
        <V2ContactsPane v-else-if="activeTab === 'contacts'" @start-direct="handleStartDirect" />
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
          <span v-if="contactsStore.unreadNotificationCount > 0">({{ contactsStore.unreadNotificationCount }})</span>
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
import { computed, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import V2ChatPane from '@/v2/components/V2ChatPane.vue'
import V2ContactsPane from '@/v2/components/V2ContactsPane.vue'
import V2ProfilePane from '@/v2/components/V2ProfilePane.vue'
import V2RoomList from '@/v2/components/V2RoomList.vue'
import { getV2CoreContext } from '@/v2/core/context'
import { useV2ChatStore } from '@/v2/core/stores/chat'
import { useV2ContactsStore } from '@/v2/core/stores/contacts'
import { useV2SessionStore } from '@/v2/core/stores/session'

const router = useRouter()
const sessionStore = useV2SessionStore()
const chatStore = useV2ChatStore()
const contactsStore = useV2ContactsStore()

const platform = getV2CoreContext().platform
const layoutMode = platform.runtime.layoutMode
const runtimePlatform = platform.runtime.runtimePlatform

const activeTab = ref<'chat' | 'contacts' | 'profile'>('chat')
const initializing = ref(!sessionStore.isAuthenticated)
const sendError = ref<string | null>(null)

const activeRoomHasMore = computed(() =>
  chatStore.activeRoomId ? Boolean(chatStore.hasMoreByRoom[chatStore.activeRoomId]) : false
)
const activeRoomLoadingHistory = computed(() =>
  chatStore.activeRoomId ? Boolean(chatStore.loadingMessagesByRoom[chatStore.activeRoomId]) : false
)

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
    activeTab.value = 'chat'
  }
)

onMounted(async () => {
  sessionStore.bindPlatform()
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

const handleSelectRoom = async (roomId: string) => {
  const epoch = platform.sessionEpoch.current
  sendError.value = null
  await chatStore.selectRoom(roomId)
  if (!platform.sessionEpoch.isCurrent(epoch) || chatStore.activeRoomId !== roomId) {
    return
  }
  await chatStore.markRoomRead(roomId).catch(() => {})
}

const handleStartDirect = async (peerUserId: string) => {
  sendError.value = null
  activeTab.value = 'chat'
  await chatStore.openDirectChat(peerUserId)
}

const handleSend = async (text: string) => {
  if (!chatStore.activeRoomId) return
  sendError.value = null
  try {
    await chatStore.sendTextMessage(chatStore.activeRoomId, text)
  } catch (error) {
    sendError.value = error instanceof Error ? error.message : String(error)
  }
}

const handleRetry = async (clientMessageId: string) => {
  if (!chatStore.activeRoomId) return
  sendError.value = null
  try {
    await chatStore.retryOutboxMessage(chatStore.activeRoomId, clientMessageId)
  } catch (error) {
    sendError.value = error instanceof Error ? error.message : String(error)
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
