import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { setBotTerminalSelectRoomHandler } from '@/core/botTerminalNotifier'
import { getV2CoreContext } from '@/core/context'
import {
  formatCancelBotTaskError,
  formatChatSendError,
  formatRoomSettingsError,
  formatTopicError
} from '@/core/errorMessages'
import { useV2BotStore } from '@/core/stores/bot'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2ContactsStore } from '@/core/stores/contacts'
import { useV2SessionStore } from '@/core/stores/session'
import type { PublicUser } from '@/platform/contracts/auth'
import type { PickedFile } from '@/platform/contracts/file'
import { SessionEpochStaleError, V2HttpError } from '@/platform/contracts/http'
import { resolveEffectiveLayoutMode, resolveRouteFamily } from '@/router/webLayout'

export type V2ShellTab = 'chat' | 'groups' | 'contacts' | 'notifications' | 'bot' | 'profile'

export interface UseV2ShellOptions {
  /** 当外层模态遮罩（如桌面端账号设置弹窗）阻挡聊天界面时返回 true，抑制自动已读推进 */
  isBlockedByOverlay?: () => boolean
}

export function useV2Shell(options: UseV2ShellOptions = {}) {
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
  const joiningTopic = ref(false)
  const joinTopicError = ref<string | null>(null)
  const settingsOpen = ref(false)
  const quickSearchOpen = ref(false)
  const quotaWarning = ref<string | null>(null)
  const incomingToast = ref<string | null>(null)
  const actionErrorToast = ref<string | null>(null)
  let incomingToastTimer: ReturnType<typeof setTimeout> | null = null
  let actionErrorToastTimer: ReturnType<typeof setTimeout> | null = null
  let topicNoticeTimer: ReturnType<typeof setTimeout> | null = null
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
      joiningTopic.value = false
      joinTopicError.value = null
      settingsOpen.value = false
      quickSearchOpen.value = false
      quotaWarning.value = null
      incomingToast.value = null
      actionErrorToast.value = null
      activeTab.value = 'chat'
    }
  )

  watch(
    () => [chatStore.activeRoomId, chatStore.isActiveTopicUnjoined] as const,
    ([nextId, isUnjoined], prev) => {
      joinTopicError.value = null
      if (!nextId && !chatStore.activeParentRoomId) {
        settingsOpen.value = false
      }
      botStore.startRoomTaskPolling(isUnjoined ? null : nextId)
      const prevId = prev?.[0] ?? null
      const wasUnjoined = prev?.[1] ?? false
      if (nextId && !isUnjoined && wasUnjoined && prevId === nextId && sessionStore.isAuthenticated) {
        void botStore.calibrateActiveRoomTasks()
      }
    },
    { immediate: true }
  )

  watch(
    () => chatStore.topicNotice,
    (nextNotice) => {
      if (topicNoticeTimer !== null) {
        clearTimeout(topicNoticeTimer)
        topicNoticeTimer = null
      }
      if (!nextNotice) return
      topicNoticeTimer = setTimeout(() => {
        if (chatStore.topicNotice === nextNotice) {
          chatStore.setTopicNotice(null)
        }
        topicNoticeTimer = null
      }, 4500)
    }
  )

  const isDocumentVisible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden'

  const canAutoMarkActiveRoomRead = computed(() => {
    if (!sessionStore.isAuthenticated) return false
    if (activeTab.value !== 'chat') return false
    if (options.isBlockedByOverlay?.()) return false
    if (!chatStore.activeRoomId || chatStore.isActiveTopicUnjoined) return false
    return true
  })

  const canMarkActiveRoomReadNow = () => canAutoMarkActiveRoomRead.value && isDocumentVisible()

  const autoMarkReadPredicate = () => canAutoMarkActiveRoomRead.value
  chatStore.setAutoMarkReadPredicate(autoMarkReadPredicate)

  watch(
    [canAutoMarkActiveRoomRead, () => chatStore.activeRoomId],
    ([canMark, nextRoomId], [prevCanMark, prevRoomId]) => {
      // 仅在既有活跃房由不可见/遮挡恢复为可见可标已读时立即补标，避免新切房加载未完成前抢先误标旧房已读
      if (canMark && prevCanMark === false && nextRoomId && nextRoomId === prevRoomId && isDocumentVisible()) {
        void chatStore.markRoomRead(nextRoomId).catch(() => {})
      }
    }
  )

  const handleForegroundCalibrate = () => {
    if (!isDocumentVisible()) return
    if (sessionStore.isAuthenticated && chatStore.activeRoomId && !chatStore.isActiveTopicUnjoined) {
      void botStore.calibrateActiveRoomTasks()
      if (canAutoMarkActiveRoomRead.value) {
        void chatStore.markRoomRead(chatStore.activeRoomId).catch(() => {})
      }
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
    chatStore.setAutoMarkReadPredicate(null, autoMarkReadPredicate)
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
    if (actionErrorToastTimer !== null) {
      clearTimeout(actionErrorToastTimer)
      actionErrorToastTimer = null
    }
    if (topicNoticeTimer !== null) {
      clearTimeout(topicNoticeTimer)
      topicNoticeTimer = null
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
    joinTopicError.value = null
    settingsOpen.value = false
    await chatStore.selectRoom(roomId)
    if (!platform.sessionEpoch.isCurrent(epoch) || chatStore.activeRoomId !== roomId) {
      return
    }
    if (!chatStore.isActiveTopicUnjoined) {
      await chatStore.markRoomRead(roomId).catch(() => {})
    }
  }

  const handleSelectTopic = async (topicId: string) => {
    const parentId = chatStore.effectiveActiveParentRoomId
    if (!parentId) return
    const epoch = platform.sessionEpoch.current
    sendError.value = null
    cancelError.value = null
    joinTopicError.value = null
    await chatStore.selectTopic(parentId, topicId)
    if (!platform.sessionEpoch.isCurrent(epoch) || chatStore.activeRoomId !== topicId) {
      return
    }
    if (!chatStore.isActiveTopicUnjoined) {
      await chatStore.markRoomRead(topicId).catch(() => {})
    }
  }

  const handleReturnToParent = async () => {
    const parentId = chatStore.effectiveActiveParentRoomId
    if (!parentId) return
    const epoch = platform.sessionEpoch.current
    sendError.value = null
    cancelError.value = null
    joinTopicError.value = null
    await chatStore.returnToParentRoom()
    if (!platform.sessionEpoch.isCurrent(epoch) || chatStore.activeRoomId !== parentId) {
      return
    }
    await chatStore.markRoomRead(parentId).catch(() => {})
  }

  const handleJoinTopic = async (topicId: string) => {
    if (joiningTopic.value) return
    joiningTopic.value = true
    joinTopicError.value = null
    try {
      await chatStore.joinTopic(topicId)
    } catch (error) {
      joinTopicError.value = formatTopicError(error)
    } finally {
      joiningTopic.value = false
    }
  }

  const handleQuickSelectRoom = async (roomId: string) => {
    activeTab.value = 'chat'
    await handleSelectRoom(roomId)
  }

  const handleMobileBack = () => {
    settingsOpen.value = false
    if (chatStore.activeTopic) {
      void handleReturnToParent()
      return
    }
    chatStore.clearActiveSelection()
  }

  const showActionErrorToast = (message: string) => {
    if (actionErrorToastTimer !== null) {
      clearTimeout(actionErrorToastTimer)
    }
    actionErrorToast.value = message
    actionErrorToastTimer = setTimeout(() => {
      actionErrorToast.value = null
      actionErrorToastTimer = null
    }, 5000)
  }

  const handleStartDirect = async (peerUserId: string) => {
    sendError.value = null
    try {
      await chatStore.openDirectChat(peerUserId)
      settingsOpen.value = false
      activeTab.value = 'chat'
    } catch (error) {
      if (error instanceof SessionEpochStaleError) return
      showActionErrorToast(formatRoomSettingsError(error))
    }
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
      sendError.value = formatChatSendError(error)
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
      cancelError.value = formatCancelBotTaskError(error)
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
      const msg = formatChatSendError(error)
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
      sendError.value = formatChatSendError(error)
    }
  }

  const handleRetry = async (clientMessageId: string) => {
    if (!chatStore.activeRoomId) return
    sendError.value = null
    try {
      await chatStore.retryOutboxMessage(chatStore.activeRoomId, clientMessageId)
    } catch (error) {
      sendError.value = formatChatSendError(error)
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
    if (!chatStore.activeRoomId || !canMarkActiveRoomReadNow()) return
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
    parentRoom: chatStore.activeParentRoom,
    activeTopic: chatStore.activeTopic,
    joiningTopic: joiningTopic.value,
    joinTopicError: joinTopicError.value,
    topicNotice: chatStore.topicNotice,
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
    'return-to-parent': handleReturnToParent,
    'join-topic': handleJoinTopic,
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
    joiningTopic,
    joinTopicError,
    settingsOpen,
    quickSearchOpen,
    quotaWarning,
    incomingToast,
    actionErrorToast,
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
    handleSelectTopic,
    handleReturnToParent,
    handleJoinTopic,
    handleQuickSelectRoom,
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
