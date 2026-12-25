import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { resolveV2Endpoints } from '@/config/deployment'
import { resolveAvatarDisplayUrl } from '@/core/api'
import { resetBotTerminalNotifier } from '@/core/botTerminalNotifier'
import { bindV2CoreContext, getV2CoreContext, runV2EpochResetHandlersSync } from '@/core/context'
import type { M1EvidenceRecorder } from '@/core/m1Evidence'
import { V2_STORE_OPTIONS } from '@/core/storeOptions'
import { useV2BotStore } from '@/core/stores/bot'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2ContactsStore } from '@/core/stores/contacts'
import type {
  ChatMessageFramePayload,
  ChatReadUpdatedFramePayload,
  ChatRunStatusFramePayload,
  ChatTaskUpdatedFramePayload,
  NotificationsChangedFramePayload,
  RoomsChangedFramePayload
} from '@/core/types'
import type { PlatformContainer } from '@/platform'
import type { LoginInput, LogoutReason, RegisterInput, V2Account, V2Session } from '@/platform/contracts/auth'
import type { PickedFile } from '@/platform/contracts/file'
import { SessionEpochStaleError, V2HttpError } from '@/platform/contracts/http'
import type { WindowNotice } from '@/platform/contracts/window'
import type { V2WsFrame, WsReadyPayload, WsReconnectPayload, WsState } from '@/platform/contracts/ws'

export type V2AuthStatus = 'idle' | 'restoring' | 'authenticated' | 'unauthenticated'

export const useV2SessionStore = defineStore(
  'v2-session',
  () => {
    const status = ref<V2AuthStatus>('idle')
    const session = ref<V2Session | null>(null)
    const sessionEpoch = ref<number>(0)
    const wsState = ref<WsState>('DISCONNECTED')
    const connectionEpoch = ref<string | null>(null)
    const notice = ref<WindowNotice | null>(null)
    const busy = ref(false)
    const lastError = ref<string | null>(null)

    let unsubscribers: Array<() => void> = []
    let boundPlatform: PlatformContainer | null = null
    let hadReadyInCurrentEpoch = false
    let needsResyncOnNextReady = false
    let authOpSeq = 0
    let inFlightWsConnect: { epoch: number; promise: Promise<void> } | null = null

    const isAuthenticated = computed(() => status.value === 'authenticated' && session.value !== null)
    const currentAccount = computed<V2Account | null>(() => session.value?.account ?? null)
    const currentAvatarDisplayUrl = computed<string | null>(() => {
      const ctx = getV2CoreContext()
      const endpoints = resolveV2Endpoints({ runtimePlatform: ctx.platform.runtime.runtimePlatform })
      return resolveAvatarDisplayUrl(session.value?.account.avatarUrl, endpoints.apiBaseUrl)
    })

    const clearAllAccountStateSync = () => {
      const ctx = getV2CoreContext()
      ctx.evidence.clear()
      resetBotTerminalNotifier()
      useV2ChatStore().reset()
      useV2ContactsStore().reset()
      useV2BotStore().reset()
      runV2EpochResetHandlersSync()
    }

    const connectWsForEpoch = async (capturedEpoch: number): Promise<void> => {
      const ctx = getV2CoreContext()
      if (!ctx.platform.sessionEpoch.isCurrent(capturedEpoch)) return
      if (inFlightWsConnect && inFlightWsConnect.epoch === capturedEpoch) {
        return await inFlightWsConnect.promise
      }
      const promise = ctx.platform.ws.connect(capturedEpoch).catch((error) => {
        if (error instanceof SessionEpochStaleError || !ctx.platform.sessionEpoch.isCurrent(capturedEpoch)) {
          return
        }
        // 非 401 建连/取票失败已由 WsPort 排入退避重连，此处标记首连恢复后需补拉，不阻断 HTTP 历史读取
        needsResyncOnNextReady = true
      })
      const entry = { epoch: capturedEpoch, promise }
      inFlightWsConnect = entry
      try {
        await promise
      } finally {
        if (inFlightWsConnect === entry) {
          inFlightWsConnect = null
        }
      }
    }

    const hydrateAndSyncAuthenticatedState = async (capturedEpoch: number) => {
      const ctx = getV2CoreContext()
      if (!ctx.platform.sessionEpoch.isCurrent(capturedEpoch)) return

      const chatStore = useV2ChatStore()
      const contactsStore = useV2ContactsStore()

      await Promise.allSettled([
        chatStore.hydrateFromStorage(capturedEpoch),
        contactsStore.hydrateFromStorage(capturedEpoch)
      ])
      if (!ctx.platform.sessionEpoch.isCurrent(capturedEpoch)) return

      void Promise.allSettled([
        chatStore.syncRooms(capturedEpoch),
        contactsStore.syncContacts(capturedEpoch),
        contactsStore.refreshNotifications(capturedEpoch),
        contactsStore.syncBlocks(capturedEpoch)
      ])

      await connectWsForEpoch(capturedEpoch)
    }

    const handleWsFrame = (frame: V2WsFrame, epoch: number) => {
      const ctx = getV2CoreContext()
      if (!ctx.platform.sessionEpoch.isCurrent(epoch)) {
        return
      }

      if (frame.type === 'ws.ready') {
        const payload = (frame.payload ?? {}) as Partial<WsReadyPayload>
        if (payload.connectionEpoch) {
          connectionEpoch.value = payload.connectionEpoch
          ctx.evidence.recordWsReady({ connectionEpoch: payload.connectionEpoch })
        }
        const shouldResync = hadReadyInCurrentEpoch || needsResyncOnNextReady
        hadReadyInCurrentEpoch = true
        needsResyncOnNextReady = false
        if (shouldResync) {
          useV2BotStore().clearAllRunProgress()
          void Promise.allSettled([
            useV2ChatStore().resyncAfterReconnect(epoch),
            useV2ContactsStore().refreshNotifications(epoch),
            useV2BotStore().calibrateActiveRoomTasks(epoch)
          ])
        }
        return
      }

      if (frame.type === 'ws.reconnect') {
        const payload = (frame.payload ?? {}) as WsReconnectPayload
        ctx.evidence.recordWsReconnect({
          reason: payload.reason ?? 'UNKNOWN',
          ...(typeof payload.retryAfterMs === 'number' ? { retryAfterMs: payload.retryAfterMs } : {})
        })
        if (payload.reason === 'CONNECTION_REPLACED') {
          notice.value = {
            code: 'CONNECTION_REPLACED',
            message: '当前连接已被新会话接管，已停止自动重连，可手动重新连接',
            level: 'warning'
          }
        } else if (payload.reason === 'SESSION_REVOKED') {
          notice.value = {
            code: 'SESSION_REVOKED',
            message: '当前会话已被注销或吊销，请重新登录',
            level: 'warning'
          }
        }
        return
      }

      if (frame.type === 'chat.message') {
        const payload = frame.payload as ChatMessageFramePayload
        if (payload?.roomId && payload?.message?.messageId) {
          ctx.evidence.recordWsChatMessage({
            roomId: payload.roomId,
            messageId: payload.message.messageId,
            seq: payload.message.seq,
            ...(payload.message.clientMessageId ? { clientMessageId: payload.message.clientMessageId } : {})
          })
          void useV2ChatStore().handleIncomingMessage(payload, epoch)
        }
        return
      }

      if (frame.type === 'chat.task.updated') {
        const payload = frame.payload as ChatTaskUpdatedFramePayload
        if (payload?.roomId && payload?.task?.targetBotId) {
          useV2BotStore().handleTaskUpdatedFrame(payload, epoch)
        }
        return
      }

      if (frame.type === 'chat.run.status') {
        const payload = frame.payload as ChatRunStatusFramePayload
        if (payload?.roomId && payload?.messageId && payload?.targetBotId) {
          useV2BotStore().handleRunStatusFrame(payload, epoch)
        }
        return
      }

      if (frame.type === 'chat.run.progress') {
        useV2BotStore().handleRunProgressFrame(frame.payload, epoch)
        return
      }

      if (frame.type === 'chat.read.updated') {
        const payload = frame.payload as ChatReadUpdatedFramePayload
        if (payload?.roomId && payload?.readSeq) {
          void useV2ChatStore().handleReadUpdated(payload, epoch)
        }
        return
      }

      if (frame.type === 'rooms.changed') {
        const payload = frame.payload as RoomsChangedFramePayload
        if (payload?.roomId || payload?.reason === 'USER_BLOCKED' || payload?.reason === 'USER_UNBLOCKED') {
          void useV2ChatStore().handleRoomsChanged(payload, epoch)
        }
        return
      }

      if (frame.type === 'notifications.changed') {
        const payload = frame.payload as NotificationsChangedFramePayload
        void useV2ContactsStore().handleNotificationsChanged(payload, epoch)
      }
    }

    const teardownBindings = () => {
      for (const unsub of unsubscribers) {
        unsub()
      }
      unsubscribers = []
      boundPlatform = null
      hadReadyInCurrentEpoch = false
      needsResyncOnNextReady = false
      inFlightWsConnect = null
    }

    const bindPlatform = (platform?: PlatformContainer, evidence?: M1EvidenceRecorder) => {
      const ctx = platform ? bindV2CoreContext(platform, evidence) : getV2CoreContext()
      if (boundPlatform === ctx.platform) {
        return ctx
      }
      teardownBindings()
      boundPlatform = ctx.platform
      session.value = ctx.platform.auth.getSession()
      sessionEpoch.value = ctx.platform.sessionEpoch.current
      wsState.value = ctx.platform.ws.getState()

      // P0-1：切号/登出/401/被踢时在同步回调内立即清空所有内存 store、证据缓冲并撤 ObjectURL，
      // 绝不走异步 import() 导致与新账号水合竞态。
      const unsubEpoch = ctx.platform.sessionEpoch.onChange((nextEpoch, reason) => {
        sessionEpoch.value = nextEpoch
        connectionEpoch.value = null
        hadReadyInCurrentEpoch = false
        needsResyncOnNextReady = false
        inFlightWsConnect = null
        ctx.platform.file.revokeAllObjectUrls()
        clearAllAccountStateSync()
        if (reason?.includes('expired')) {
          notice.value = {
            code: 'AUTH_EXPIRED',
            message: '登录状态已过期，请重新登录',
            level: 'warning'
          }
        } else if (reason?.includes('kicked')) {
          notice.value = {
            code: 'SESSION_REVOKED',
            message: '当前会话已在其他设备注销或失效，请重新登录',
            level: 'warning'
          }
        }
      })

      const unsubAuth = ctx.platform.auth.onSessionChanged((nextSession, epoch) => {
        if (!ctx.platform.sessionEpoch.isCurrent(epoch)) {
          return
        }
        session.value = nextSession
        sessionEpoch.value = epoch
        status.value = nextSession ? 'authenticated' : 'unauthenticated'
      })

      const unsubWsState = ctx.platform.ws.onStateChange((nextState, epoch) => {
        const isCurrentEpoch = ctx.platform.sessionEpoch.isCurrent(epoch)
        if (isCurrentEpoch) {
          const prevState = wsState.value
          if (nextState === 'RECONNECTING' || (nextState === 'DISCONNECTED' && prevState !== 'DISCONNECTED')) {
            needsResyncOnNextReady = true
            useV2BotStore().clearAllRunProgress()
            useV2ChatStore().clearAuthoritativeHistoryCoverage()
          }
        }
        if (isCurrentEpoch || nextState === 'DISCONNECTED') {
          wsState.value = nextState
        }
      })

      const unsubWsFrame = ctx.platform.ws.onFrame(handleWsFrame)

      const unsubUnauthorized = ctx.platform.http.onUnauthorized((err, epoch) => {
        if (!ctx.platform.sessionEpoch.isCurrent(epoch)) {
          return
        }
        notice.value = {
          code: err.code || 'AUTH_EXPIRED',
          message: '登录状态已过期（401），请重新登录',
          level: 'warning'
        }
      })

      unsubscribers = [unsubEpoch, unsubAuth, unsubWsState, unsubWsFrame, unsubUnauthorized]
      return ctx
    }

    const restoreSession = async (options?: { openDesktopHomeWindow?: boolean }): Promise<V2Session | null> => {
      const ctx = bindPlatform()
      const opSeq = ++authOpSeq
      status.value = 'restoring'
      lastError.value = null
      try {
        const restored = await ctx.platform.auth.restoreSession()
        if (opSeq !== authOpSeq) {
          return null
        }
        if (!restored || !ctx.platform.sessionEpoch.isCurrent(restored.sessionEpoch)) {
          if (opSeq === authOpSeq && !ctx.platform.auth.getSession()) {
            session.value = null
            status.value = 'unauthenticated'
          }
          return null
        }
        session.value = restored
        sessionEpoch.value = restored.sessionEpoch
        status.value = 'authenticated'
        await hydrateAndSyncAuthenticatedState(restored.sessionEpoch)
        if (!ctx.platform.sessionEpoch.isCurrent(restored.sessionEpoch) || opSeq !== authOpSeq) {
          return null
        }
        if (options?.openDesktopHomeWindow && ctx.platform.runtime.isWindows) {
          await ctx.platform.window.openHomeAndCloseLogin().catch(() => {})
        }
        return restored
      } catch (error) {
        if (error instanceof SessionEpochStaleError || opSeq !== authOpSeq) {
          return null
        }
        session.value = null
        status.value = 'unauthenticated'
        lastError.value = error instanceof Error ? error.message : String(error)
        return null
      }
    }

    const login = async (input: LoginInput, options?: { openDesktopHomeWindow?: boolean }): Promise<V2Session> => {
      const ctx = bindPlatform()
      const opSeq = ++authOpSeq
      busy.value = true
      lastError.value = null
      try {
        const loggedIn = await ctx.platform.auth.login(input)
        ctx.platform.sessionEpoch.assertCurrent(loggedIn.sessionEpoch, 'v2Session.login.afterAuth')
        if (opSeq !== authOpSeq) {
          throw new SessionEpochStaleError(loggedIn.sessionEpoch, ctx.platform.sessionEpoch.current, 'v2Session.login')
        }
        session.value = loggedIn
        sessionEpoch.value = loggedIn.sessionEpoch
        status.value = 'authenticated'
        notice.value = null
        await hydrateAndSyncAuthenticatedState(loggedIn.sessionEpoch)
        ctx.platform.sessionEpoch.assertCurrent(loggedIn.sessionEpoch, 'v2Session.login.afterHydrate')
        if (options?.openDesktopHomeWindow && ctx.platform.runtime.isWindows) {
          await ctx.platform.window.openHomeAndCloseLogin().catch(() => {})
        }
        return loggedIn
      } catch (error) {
        if (opSeq === authOpSeq) {
          lastError.value = error instanceof V2HttpError ? `${error.code}: ${error.message}` : String(error)
        }
        throw error
      } finally {
        if (opSeq === authOpSeq) {
          busy.value = false
        }
      }
    }

    const register = async (input: RegisterInput): Promise<V2Account> => {
      const ctx = bindPlatform()
      if (!ctx.platform.auth.register) {
        throw new Error('当前平台未实现注册接口')
      }
      const opSeq = ++authOpSeq
      busy.value = true
      lastError.value = null
      try {
        return await ctx.platform.auth.register(input)
      } catch (error) {
        if (opSeq === authOpSeq) {
          lastError.value = error instanceof V2HttpError ? `${error.code}: ${error.message}` : String(error)
        }
        throw error
      } finally {
        if (opSeq === authOpSeq) {
          busy.value = false
        }
      }
    }

    const logout = async (reason: LogoutReason = 'user', logoutNotice?: WindowNotice): Promise<void> => {
      const ctx = bindPlatform()
      const opSeq = ++authOpSeq
      busy.value = true
      lastError.value = null
      try {
        await ctx.platform.auth.logout(reason, logoutNotice)
        if (opSeq === authOpSeq) {
          session.value = null
          sessionEpoch.value = ctx.platform.sessionEpoch.current
          wsState.value = 'DISCONNECTED'
          connectionEpoch.value = null
          status.value = 'unauthenticated'
          clearAllAccountStateSync()
        }
      } finally {
        if (opSeq === authOpSeq) {
          busy.value = false
        }
      }
    }

    const updateProfile = async (patch: {
      displayName?: string
      avatarUrl?: string | null
      description?: string | null
    }): Promise<V2Account> => {
      const ctx = bindPlatform()
      const epoch = ctx.platform.sessionEpoch.current
      const resp = await ctx.api.updateProfile(patch, epoch)
      ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Session.updateProfile')
      if (session.value) {
        session.value = {
          ...session.value,
          account: { ...resp.data.account }
        }
      }
      return resp.data.account
    }

    const uploadAndSetAvatar = async (file: PickedFile, signal?: AbortSignal): Promise<V2Account> => {
      const ctx = bindPlatform()
      const epoch = ctx.platform.sessionEpoch.current
      const uploaded = await ctx.platform.file.uploadAvatar({
        file,
        sessionEpoch: epoch,
        signal
      })
      ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Session.uploadAndSetAvatar')
      return await updateProfile({ avatarUrl: uploaded.avatarUrl })
    }

    const clearAvatar = async (): Promise<V2Account> => {
      return await updateProfile({ avatarUrl: null })
    }

    const changePassword = async (oldPassword: string, newPassword: string): Promise<void> => {
      const ctx = bindPlatform()
      const epoch = ctx.platform.sessionEpoch.current
      await ctx.api.changePassword({ oldPassword, newPassword }, epoch)
      ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Session.changePassword')
      // #537 服务端 PUT /api/v2/me/password 会吊销全部会话并清除 H5 Cookie，本地立即退出并提示重新登录
      const passwordNotice: WindowNotice = {
        code: 'PASSWORD_CHANGED',
        message: '密码已修改，全部会话已失效，请使用新密码重新登录',
        level: 'info'
      }
      notice.value = passwordNotice
      await logout('switch', passwordNotice)
    }

    const connectWs = async (): Promise<void> => {
      const ctx = bindPlatform()
      if (!session.value) return
      await connectWsForEpoch(ctx.platform.sessionEpoch.current)
    }

    const setNotice = (next: WindowNotice | null) => {
      notice.value = next
    }

    const resetForTest = () => {
      teardownBindings()
      status.value = 'idle'
      session.value = null
      sessionEpoch.value = 0
      wsState.value = 'DISCONNECTED'
      connectionEpoch.value = null
      notice.value = null
      busy.value = false
      lastError.value = null
      hadReadyInCurrentEpoch = false
      needsResyncOnNextReady = false
      authOpSeq = 0
      inFlightWsConnect = null
    }

    return {
      status,
      session,
      sessionEpoch,
      wsState,
      connectionEpoch,
      notice,
      busy,
      lastError,
      isAuthenticated,
      currentAccount,
      currentAvatarDisplayUrl,
      bindPlatform,
      restoreSession,
      login,
      register,
      logout,
      updateProfile,
      uploadAndSetAvatar,
      clearAvatar,
      changePassword,
      connectWs,
      setNotice,
      resetForTest
    }
  },
  V2_STORE_OPTIONS
)
