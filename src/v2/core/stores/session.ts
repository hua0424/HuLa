import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { resolveAvatarDisplayUrl } from '@/v2/core/api'
import { bindV2CoreContext, getV2CoreContext } from '@/v2/core/context'
import type { M1EvidenceRecorder } from '@/v2/core/m1Evidence'
import { V2_STORE_OPTIONS } from '@/v2/core/storeOptions'
import type {
  ChatMessageFramePayload,
  ChatReadUpdatedFramePayload,
  NotificationsChangedFramePayload,
  RoomsChangedFramePayload
} from '@/v2/core/types'
import { resolveV2Endpoints } from '@/v2/config/deployment'
import type { PlatformContainer } from '@/v2/platform'
import type { LoginInput, LogoutReason, RegisterInput, V2Account, V2Session } from '@/v2/platform/contracts/auth'
import type { PickedFile } from '@/v2/platform/contracts/file'
import { SessionEpochStaleError, V2HttpError } from '@/v2/platform/contracts/http'
import type { WindowNotice } from '@/v2/platform/contracts/window'
import type { V2WsFrame, WsReadyPayload, WsReconnectPayload, WsState } from '@/v2/platform/contracts/ws'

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

    const isAuthenticated = computed(() => status.value === 'authenticated' && session.value !== null)
    const currentAccount = computed<V2Account | null>(() => session.value?.account ?? null)
    const currentAvatarDisplayUrl = computed<string | null>(() => {
      const ctx = getV2CoreContext()
      const endpoints = resolveV2Endpoints({ runtimePlatform: ctx.platform.runtime.runtimePlatform })
      return resolveAvatarDisplayUrl(session.value?.account.avatarUrl, endpoints.apiBaseUrl)
    })

    const clearAllAccountStores = async () => {
      const { useV2ChatStore } = await import('@/v2/core/stores/chat')
      const { useV2ContactsStore } = await import('@/v2/core/stores/contacts')
      useV2ChatStore().reset()
      useV2ContactsStore().reset()
    }

    const hydrateAndSyncAuthenticatedState = async (capturedEpoch: number) => {
      const ctx = getV2CoreContext()
      if (!ctx.platform.sessionEpoch.isCurrent(capturedEpoch)) return

      const { useV2ChatStore } = await import('@/v2/core/stores/chat')
      const { useV2ContactsStore } = await import('@/v2/core/stores/contacts')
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

      await ctx.platform.ws.connect(capturedEpoch).catch(() => {
        // WS 失败（如 Redis 短时不可用 503）不影响 HTTP 历史读取与发消息
      })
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
        const isReconnectReady = hadReadyInCurrentEpoch
        hadReadyInCurrentEpoch = true
        if (isReconnectReady) {
          void (async () => {
            const { useV2ChatStore } = await import('@/v2/core/stores/chat')
            const { useV2ContactsStore } = await import('@/v2/core/stores/contacts')
            await Promise.allSettled([
              useV2ChatStore().resyncAfterReconnect(epoch),
              useV2ContactsStore().refreshNotifications(epoch)
            ])
          })()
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
          void import('@/v2/core/stores/chat').then(({ useV2ChatStore }) =>
            useV2ChatStore().handleIncomingMessage(payload, epoch)
          )
        }
        return
      }

      if (frame.type === 'chat.read.updated') {
        const payload = frame.payload as ChatReadUpdatedFramePayload
        if (payload?.roomId && payload?.readSeq) {
          void import('@/v2/core/stores/chat').then(({ useV2ChatStore }) =>
            useV2ChatStore().handleReadUpdated(payload, epoch)
          )
        }
        return
      }

      if (frame.type === 'rooms.changed') {
        const payload = frame.payload as RoomsChangedFramePayload
        if (payload?.roomId) {
          void import('@/v2/core/stores/chat').then(({ useV2ChatStore }) =>
            useV2ChatStore().handleRoomsChanged(payload, epoch)
          )
        }
        return
      }

      if (frame.type === 'notifications.changed') {
        const payload = frame.payload as NotificationsChangedFramePayload
        void import('@/v2/core/stores/contacts').then(({ useV2ContactsStore }) =>
          useV2ContactsStore().handleNotificationsChanged(payload, epoch)
        )
      }
    }

    const teardownBindings = () => {
      for (const unsub of unsubscribers) {
        unsub()
      }
      unsubscribers = []
      boundPlatform = null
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

      const unsubEpoch = ctx.platform.sessionEpoch.onChange((nextEpoch, reason) => {
        sessionEpoch.value = nextEpoch
        connectionEpoch.value = null
        hadReadyInCurrentEpoch = false
        ctx.platform.file.revokeAllObjectUrls()
        void clearAllAccountStores()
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
        if (ctx.platform.sessionEpoch.isCurrent(epoch) || nextState === 'DISCONNECTED') {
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

    const restoreSession = async (): Promise<V2Session | null> => {
      const ctx = bindPlatform()
      status.value = 'restoring'
      lastError.value = null
      try {
        const restored = await ctx.platform.auth.restoreSession()
        if (!restored) {
          session.value = null
          status.value = 'unauthenticated'
          return null
        }
        session.value = restored
        sessionEpoch.value = restored.sessionEpoch
        status.value = 'authenticated'
        await hydrateAndSyncAuthenticatedState(restored.sessionEpoch)
        return restored
      } catch (error) {
        if (error instanceof SessionEpochStaleError) {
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
      busy.value = true
      lastError.value = null
      try {
        const loggedIn = await ctx.platform.auth.login(input)
        session.value = loggedIn
        sessionEpoch.value = loggedIn.sessionEpoch
        status.value = 'authenticated'
        notice.value = null
        await hydrateAndSyncAuthenticatedState(loggedIn.sessionEpoch)
        if (options?.openDesktopHomeWindow && ctx.platform.runtime.isWindows) {
          await ctx.platform.window.openHomeAndCloseLogin().catch(() => {})
        }
        return loggedIn
      } catch (error) {
        lastError.value = error instanceof V2HttpError ? `${error.code}: ${error.message}` : String(error)
        throw error
      } finally {
        busy.value = false
      }
    }

    const register = async (input: RegisterInput): Promise<V2Account> => {
      const ctx = bindPlatform()
      if (!ctx.platform.auth.register) {
        throw new Error('当前平台未实现注册接口')
      }
      busy.value = true
      lastError.value = null
      try {
        return await ctx.platform.auth.register(input)
      } catch (error) {
        lastError.value = error instanceof V2HttpError ? `${error.code}: ${error.message}` : String(error)
        throw error
      } finally {
        busy.value = false
      }
    }

    const logout = async (reason: LogoutReason = 'user'): Promise<void> => {
      const ctx = bindPlatform()
      busy.value = true
      lastError.value = null
      try {
        await ctx.platform.auth.logout(reason)
        session.value = null
        sessionEpoch.value = ctx.platform.sessionEpoch.current
        wsState.value = 'DISCONNECTED'
        connectionEpoch.value = null
        status.value = 'unauthenticated'
        await clearAllAccountStores()
      } finally {
        busy.value = false
      }
    }

    const updateProfile = async (patch: { displayName?: string; avatarUrl?: string | null }): Promise<V2Account> => {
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
      // #537 服务端 PUT /api/v2/me/password 会吊销全部会话并清除 H5 Cookie，本地立即退出并提示重新登录
      notice.value = {
        code: 'PASSWORD_CHANGED',
        message: '密码已修改，全部会话已失效，请使用新密码重新登录',
        level: 'info'
      }
      await logout('switch')
    }

    const connectWs = async (): Promise<void> => {
      const ctx = bindPlatform()
      if (!session.value) return
      await ctx.platform.ws.connect(ctx.platform.sessionEpoch.current)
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
