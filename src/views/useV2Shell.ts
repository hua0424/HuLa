import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { setBotTerminalSelectRoomHandler } from '@/core/botTerminalNotifier'
import { getV2CoreContext } from '@/core/context'
import { useV2BotStore } from '@/core/stores/bot'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2ContactsStore } from '@/core/stores/contacts'
import { useV2SessionStore } from '@/core/stores/session'
import { formatBotShareAuthError, formatGroupMuteOrPermissionError } from '@/core/types'
import type { PublicUser } from '@/platform/contracts/auth'
import type { PickedFile } from '@/platform/contracts/file'
import { SessionEpochStaleError, V2HttpError } from '@/platform/contracts/http'
import { resolveEffectiveLayoutMode, resolveRouteFamily } from '@/router/webLayout'

export type V2ShellTab = 'chat' | 'groups' | 'contacts' | 'notifications' | 'bot' | 'profile'

export function useV2Shell() {
  const route = useRoute()
  const router = useRouter()
  const sessionStore = useV2SessionStore()
  const chatStore = useV2ChatStore()
  const contactsStore = useV2ContactsStore()
  const botStore = useV2BotStore()

  const platform = getV2CoreContext().platform
  const layoutMode = computed(() => resolveEffectiveLayoutMode(route, platform.runtime))
  const runtimePlatform = platform.runtime.runtimePlatform
  const routeFamily = computed(() => resolveRouteFamily(route))

  const activeTab = ref<V2ShellTab>('chat')
  const initializing = ref(!sessionStore.isAuthenticated)
  const sendError = ref<string | null>(null)
  const sendingComposedByRoom = ref<Record<string, boolean>>({})
  const sendingComposed = computed(() =>
    Boolean(chatStore.activeRoomId && sendingComposedByRoom.value[chatStore.activeRoomId])
  )
  const cancelError = ref<string | null>(null)
  const cancellingKeys = ref<Record<string, boolean>>({})
  const creatingGroup = ref(false)
  const createGroupError = ref<string | null>(null)
  const settingsOpen = ref(false)
  const quotaWarning = ref<string | null>(null)
  const incomingToast = ref<string | null>(null)
  let incomingToastTimer: ReturnType<typeof setTimeout> | null = null
  let cancelErrorTimer: ReturnType<typeof setTimeout> | null = null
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
  const activeRoomTasksByMessage = computed(() => botStore.getTasksByMessageForRoom(chatStore.activeRoomId))
  const activeRoomBusyRuns = computed(() => botStore.getBusyRunsForRoom(chatStore.activeRoomId))
  const activeRoomRunProgress = computed(() => botStore.getRunProgressForRoom(chatStore.activeRoomId))
  const ownedBotIds = computed(() => botStore.ownedBotIds)
  const allOwnedBotIds = computed(() => botStore.allOwnedBotIds)
  const usersByIdWithSelf = computed<Record<string, PublicUser>>(() => {
    const merged: Record<string, PublicUser> = { ...contactsStore.usersById }
    for (const bot of botStore.bots) {
      const existing = merged[bot.botId]
      if (!existing) {
        merged[bot.botId] = {
          id: bot.botId,
          username: bot.botId,
          displayName: bot.displayName,
          avatarUrl: bot.avatarUrl,
          accountType: 'BOT',
          ...(bot.description !== undefined ? { description: bot.description } : {})
        }
      } else if (bot.description !== undefined) {
        merged[bot.botId] = {
          ...existing,
          displayName: bot.displayName || existing.displayName,
          avatarUrl: bot.avatarUrl ?? existing.avatarUrl,
          description: bot.description
        }
      }
    }
    const account = sessionStore.currentAccount
    if (account) {
      merged[account.id] = {
        id: account.id,
        username: account.username,
        displayName: account.displayName,
        avatarUrl: account.avatarUrl,
        accountType: account.accountType ?? 'HUMAN',
        ...(account.description !== undefined ? { description: account.description } : {})
      }
    }
    return merged
  })

  // 401 失效 / SESSION_REVOKED 自动回退到登录页（Windows 桌面端由 tauriAuthPort 统一单飞切窗，不在 home 窗内路由跳转）
  watch(
    () => sessionStore.status,
    (nextStatus) => {
      if (nextStatus === 'unauthenticated' && !platform.runtime.isWindows) {
        const loginPath = routeFamily.value.loginPath
        if (route.path !== loginPath) {
          void router.replace(loginPath)
        }
      }
    }
  )

  watch(
    () => sessionStore.sessionEpoch,
    () => {
      sendError.value = null
      sendingComposedByRoom.value = {}
      cancelError.value = null
      cancellingKeys.value = {}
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
      botStore.startRoomTaskPolling(nextId)
    },
    { immediate: true }
  )

  const handleForegroundCalibrate = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
    if (sessionStore.isAuthenticated && chatStore.activeRoomId) {
      void botStore.calibrateActiveRoomTasks()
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
    setBotTerminalSelectRoomHandler((roomId) => {
      activeTab.value = 'chat'
      void handleSelectRoom(roomId)
    })
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleForegroundCalibrate)
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', handleForegroundCalibrate)
    }
    if (typeof platform.storage.onQuotaWarning === 'function') {
      unsubQuotaWarning = platform.storage.onQuotaWarning((msg) => {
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
            const loginPath = routeFamily.value.loginPath
            if (route.path !== loginPath) {
              await router.replace(loginPath)
            }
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
    botStore.stopRoomTaskPolling()
    setBotTerminalSelectRoomHandler(null)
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
    if (cancelErrorTimer !== null) {
      clearTimeout(cancelErrorTimer)
      cancelErrorTimer = null
    }
  })

  const handleSelectRoom = async (roomId: string) => {
    const epoch = platform.sessionEpoch.current
    sendError.value = null
    cancelError.value = null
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
    if (error instanceof V2HttpError && error.status === 403) {
      const groupMuteError = formatGroupMuteOrPermissionError(error.code)
      if (groupMuteError) return groupMuteError
      const authError = formatBotShareAuthError(error.code, error.message)
      if (authError) return authError
    }
    if (error instanceof V2HttpError && error.status === 404 && error.code === 'USER_NOT_FOUND') {
      return '该 Bot 已停用或已删除，无法发送消息 (404 USER_NOT_FOUND)'
    }
    if (error instanceof V2HttpError && error.status === 503) {
      return `消息发送暂不可用，请点击重试 (503 ${error.code || 'SERVICE_UNAVAILABLE'})`
    }
    return error instanceof Error ? error.message : String(error)
  }

  const syncRoomsIfUserMutedError = (error: unknown) => {
    if (
      error instanceof V2HttpError &&
      error.status === 403 &&
      (error.code === 'ROOM_MUTED' || error.code === 'MEMBER_MUTED')
    ) {
      void chatStore.syncRooms().catch(() => {})
    }
  }

  const handleSend = async (text: string, meta?: { inReplyTo?: string | null; mentions?: string[] }) => {
    if (!chatStore.activeRoomId) return
    sendError.value = null
    try {
      await chatStore.sendTextMessage(chatStore.activeRoomId, text, meta)
    } catch (error) {
      syncRoomsIfUserMutedError(error)
      sendError.value = formatSendError(error)
    }
  }

  const handleRefreshTask = async (payload: {
    roomId: string
    runId: string
    messageId: string
    targetBotId: string
  }) => {
    await botStore
      .refreshTaskRun(payload.roomId, payload.runId, {
        messageId: payload.messageId,
        targetBotId: payload.targetBotId
      })
      .catch(() => {})
  }

  const formatCancelTaskError = (error: unknown): string => {
    if (error instanceof V2HttpError) {
      if (error.status === 403) {
        return '无权停止该 Bot 任务 (403)'
      }
      return `停止 Bot 任务失败 (${error.status} ${error.code || 'HTTP_ERROR'}): ${error.message}`
    }
    return `停止 Bot 任务失败：${error instanceof Error ? error.message : String(error)}`
  }

  const handleCancelTask = async (payload: { roomId: string; messageId: string; botId: string }) => {
    const key = `${payload.roomId}::${payload.messageId}::${payload.botId}`
    if (cancellingKeys.value[key]) return
    cancellingKeys.value = { ...cancellingKeys.value, [key]: true }
    cancelError.value = null
    if (cancelErrorTimer !== null) {
      clearTimeout(cancelErrorTimer)
      cancelErrorTimer = null
    }
    try {
      await botStore.cancelBotTask(payload.roomId, payload.messageId, payload.botId)
    } catch (error) {
      if (error instanceof SessionEpochStaleError) return
      cancelError.value = formatCancelTaskError(error)
      cancelErrorTimer = setTimeout(() => {
        cancelError.value = null
        cancelErrorTimer = null
      }, 5000)
    } finally {
      const next = { ...cancellingKeys.value }
      delete next[key]
      cancellingKeys.value = next
    }
  }

  const handleSendComposed = async (payload: {
    text: string
    files: PickedFile[]
    inReplyTo?: string | null
    mentions?: string[]
    onUploadsReady?: () => void
    onSuccess?: () => void
    onError?: (message: string) => void
  }) => {
    const targetRoomId = chatStore.activeRoomId
    if (!targetRoomId || sendingComposedByRoom.value[targetRoomId]) return
    sendingComposedByRoom.value = { ...sendingComposedByRoom.value, [targetRoomId]: true }
    sendError.value = null
    try {
      await chatStore.sendComposedMessage(targetRoomId, {
        text: payload.text,
        files: payload.files,
        inReplyTo: payload.inReplyTo,
        mentions: payload.mentions,
        onUploadsReady: payload.onUploadsReady
      })
      payload.onSuccess?.()
    } catch (error) {
      if (error instanceof SessionEpochStaleError) return
      if (error instanceof Error && error.name === 'AbortError') {
        payload.onError?.('')
        return
      }
      syncRoomsIfUserMutedError(error)
      const msg = formatSendError(error)
      if (chatStore.activeRoomId === targetRoomId) {
        sendError.value = msg
      }
      payload.onError?.(msg)
    } finally {
      if (sendingComposedByRoom.value[targetRoomId]) {
        const next = { ...sendingComposedByRoom.value }
        delete next[targetRoomId]
        sendingComposedByRoom.value = next
      }
    }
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
      syncRoomsIfUserMutedError(error)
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
      await router.replace(routeFamily.value.loginPath)
    }
  }

  const handlePasswordChanged = async () => {
    if (!platform.runtime.isWindows) {
      await router.replace(routeFamily.value.loginPath)
    }
  }

  const chatPaneProps = computed(() => ({
    room: chatStore.activeRoom,
    timeline: chatStore.activeTimeline,
    hasMore: activeRoomHasMore.value,
    loadingHistory: activeRoomLoadingHistory.value,
    sendError: sendError.value,
    sending: sendingComposed.value,
    members: activeRoomMembers.value,
    usersById: usersByIdWithSelf.value,
    currentUserId: sessionStore.currentAccount?.id,
    blockedUserIds: activeRoomBlockedUserIds.value,
    inFlightUploads: allInFlightUploads.value,
    tasksByMessageId: activeRoomTasksByMessage.value,
    busyRuns: activeRoomBusyRuns.value,
    runProgress: activeRoomRunProgress.value,
    botMode: chatStore.botMode,
    botIds: ownedBotIds.value,
    allOwnedBotIds: allOwnedBotIds.value,
    cancellingKeys: cancellingKeys.value,
    cancelError: cancelError.value
  }))

  const chatPaneListeners = {
    send: handleSend,
    'send-composed': handleSendComposed,
    'upload-file': handleUploadFile,
    'cancel-upload': chatStore.cancelUpload,
    'toggle-settings': () => {
      settingsOpen.value = !settingsOpen.value
    },
    retry: handleRetry,
    discard: handleDiscard,
    'load-earlier': handleLoadEarlier,
    'mark-read': handleMarkRead,
    'refresh-task': handleRefreshTask,
    'cancel-task': handleCancelTask
  }

  return {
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
    chatPaneProps,
    chatPaneListeners,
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
  }
}
