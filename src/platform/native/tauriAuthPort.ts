import type { AuthPort, LoginInput, LogoutReason, RegisterInput, V2Account, V2Session } from '@/platform/contracts/auth'
import { type HttpPort, type HttpResponse, V2HttpError } from '@/platform/contracts/http'
import type { WindowNotice, WindowPort } from '@/platform/contracts/window'
import type { WsPort } from '@/platform/contracts/ws'
import { defaultNativeBridge, type NativeBridge } from '@/platform/native/tauriInvoke'
import type { PlatformContext } from '@/platform/runtime'
import type { SessionEpochController } from '@/platform/sessionEpoch'

interface LoginResponseBody {
  account: V2Account
  sessionId: string
  expiresAt: string
  accessToken: string
}

interface SessionResponseBody {
  account: V2Account
  sessionId: string
  expiresAt: string
}

interface NativeSessionSnapshot {
  active: boolean
  sessionEpoch: number
  deploymentKey: string | null
  accountId: string | null
  sessionId: string | null
  apiBaseUrl: string | null
}

export interface CreateTauriAuthPortOptions {
  deploymentKey: string
  apiBaseUrl: string
  runtime: PlatformContext
  sessionEpoch: SessionEpochController
  http: HttpPort
  ws: WsPort
  window: WindowPort
  bridge?: NativeBridge
}

function assertObjectResponseData<T extends object>(resp: HttpResponse<T>, label: string): T {
  if (!resp.data || typeof resp.data !== 'object' || Array.isArray(resp.data)) {
    throw new V2HttpError(
      resp.status,
      'INVALID_RESPONSE_BODY',
      `${label}：响应体为空或格式异常 (HTTP ${resp.status}, requestId=${resp.requestId})`,
      resp.requestId
    )
  }
  return resp.data
}

export function createTauriAuthPort(options: CreateTauriAuthPortOptions): AuthPort {
  const bridge = options.bridge ?? defaultNativeBridge
  let currentSession: V2Session | null = null
  const listeners = new Set<(session: V2Session | null, epoch: number) => void>()

  const notify = (session: V2Session | null, epoch: number) => {
    for (const listener of listeners) {
      listener(session, epoch)
    }
  }

  const alignLocalEpoch = (targetEpoch: number, reason: string) => {
    options.sessionEpoch.syncAuthoritative(targetEpoch, reason)
  }

  let logoutInFlight: Promise<void> | null = null

  const logout = async (reason: LogoutReason = 'user', notice?: WindowNotice): Promise<void> => {
    if (logoutInFlight) {
      return await logoutInFlight
    }
    const run = (async () => {
      const prevSession = currentSession
      const prevEpoch = options.sessionEpoch.current

      if (reason === 'user' && prevSession) {
        await options.http
          .request({
            method: 'POST',
            path: '/api/v2/auth/logout',
            sessionEpoch: prevEpoch
          })
          .catch(() => {})
      }

      // 收敛为单次顺序登出流：① 停 WS（带原 epoch）→ ② 仅失效当前有效会话并同步 Rust 唯一权威 epoch → ③ Windows 切回 login 并销毁 home
      await options.ws.disconnect(`logout:${reason}`).catch(() => {})
      const rustEpoch = await bridge.invoke<number>('v2_session_invalidate', {
        expectedEpoch: prevEpoch
      })
      alignLocalEpoch(rustEpoch, `logout:${reason}`)
      currentSession = null
      notify(null, options.sessionEpoch.current)

      if (reason === 'expired' || reason === 'kicked') {
        await options.window
          .openLoginAndCloseHome(
            notice ?? {
              code: reason === 'kicked' ? 'SESSION_REVOKED' : 'AUTH_EXPIRED',
              message: reason === 'kicked' ? '会话已在其他设备注销或失效' : '登录状态已过期，请重新登录',
              level: 'warning'
            }
          )
          .catch(() => {})
      } else if (reason === 'user' || reason === 'switch') {
        await options.window.openLoginAndCloseHome(notice).catch(() => {})
      }
    })()

    logoutInFlight = run
    try {
      await run
    } finally {
      if (logoutInFlight === run) {
        logoutInFlight = null
      }
    }
  }

  // 401 统一单飞收口至登出失效流程
  options.http.onUnauthorized((_err, epoch) => {
    if (options.sessionEpoch.isCurrent(epoch) && currentSession) {
      void logout('expired')
    }
  })

  return {
    getSession(): V2Session | null {
      return currentSession ? { ...currentSession, account: { ...currentSession.account } } : null
    },

    getSessionEpoch(): number {
      return options.sessionEpoch.current
    },

    async restoreSession(): Promise<V2Session | null> {
      const snap = await bridge.invoke<NativeSessionSnapshot>('v2_session_get_state')
      if (!snap.active || !snap.accountId) {
        currentSession = null
        return null
      }
      alignLocalEpoch(snap.sessionEpoch, 'restore')
      const restoredEpoch = snap.sessionEpoch

      try {
        const resp = await options.http.request<SessionResponseBody>({
          method: 'GET',
          path: '/api/v2/auth/session',
          sessionEpoch: restoredEpoch
        })
        if (!options.sessionEpoch.isCurrent(restoredEpoch)) {
          return null
        }
        const data = assertObjectResponseData(resp, '会话恢复响应无效')
        if (!data.account?.id || !data.sessionId) {
          throw new V2HttpError(
            resp.status,
            'INVALID_RESPONSE_BODY',
            `会话恢复响应无效：缺少 account.id 或 sessionId (HTTP ${resp.status}, requestId=${resp.requestId})`,
            resp.requestId
          )
        }
        currentSession = {
          deploymentKey: snap.deploymentKey ?? options.deploymentKey,
          account: data.account,
          sessionId: data.sessionId,
          expiresAt: data.expiresAt,
          sessionEpoch: restoredEpoch,
          clientType: options.runtime.clientType,
          csrfToken: null
        }
        notify(this.getSession(), restoredEpoch)
        return this.getSession()
      } catch (error) {
        if (!options.sessionEpoch.isCurrent(restoredEpoch)) {
          return null
        }
        if (error instanceof V2HttpError && error.status === 401) {
          await logout('expired')
          return null
        }
        throw error
      }
    },

    async login(input: LoginInput): Promise<V2Session> {
      const resp = await options.http.request<LoginResponseBody>({
        method: 'POST',
        path: '/api/v2/auth/login',
        requireAuth: false,
        body: {
          username: input.username,
          password: input.password,
          clientType: options.runtime.clientType,
          ...(input.deviceLabel ? { deviceLabel: input.deviceLabel } : {})
        }
      })

      const data = assertObjectResponseData(resp, '登录响应无效')
      const { account, sessionId, expiresAt, accessToken } = data
      if (!account?.id || !sessionId || !accessToken) {
        throw new V2HttpError(
          resp.status,
          'INVALID_RESPONSE_BODY',
          `登录响应无效：缺少 account.id、sessionId 或 accessToken (HTTP ${resp.status}, requestId=${resp.requestId})`,
          resp.requestId
        )
      }

      await options.ws.disconnect('login_switch').catch(() => {})
      const snapshot = await bridge.invoke<NativeSessionSnapshot>('v2_session_activate', {
        input: {
          deploymentKey: options.deploymentKey,
          accountId: account.id,
          sessionId,
          accessToken,
          apiBaseUrl: options.apiBaseUrl
        }
      })

      // 严格同步 Rust 返回的唯一权威 sessionEpoch，不在 TS 侧自行虚构递增
      alignLocalEpoch(snapshot.sessionEpoch, 'login')
      options.sessionEpoch.assertCurrent(snapshot.sessionEpoch, 'tauriAuth.login.afterActivate')

      currentSession = {
        deploymentKey: snapshot.deploymentKey ?? options.deploymentKey,
        account,
        sessionId,
        expiresAt,
        sessionEpoch: snapshot.sessionEpoch,
        clientType: options.runtime.clientType,
        csrfToken: null
      }
      notify(this.getSession(), snapshot.sessionEpoch)
      return this.getSession()!
    },

    async register(input: RegisterInput): Promise<V2Account> {
      const resp = await options.http.request<{ account: V2Account }>({
        method: 'POST',
        path: '/api/v2/auth/register',
        requireAuth: false,
        body: input
      })
      const data = assertObjectResponseData(resp, '注册响应无效')
      if (!data.account?.id) {
        throw new V2HttpError(
          resp.status,
          'INVALID_RESPONSE_BODY',
          `注册响应无效：缺少 account.id (HTTP ${resp.status}, requestId=${resp.requestId})`,
          resp.requestId
        )
      }
      return data.account
    },

    logout,

    onSessionChanged(listener): () => void {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    async getAccessToken(): Promise<string | null> {
      if (!currentSession) return null
      try {
        return await bridge.invoke<string | null>('v2_session_get_access_token', {
          sessionEpoch: options.sessionEpoch.current
        })
      } catch {
        return null
      }
    },

    getCsrfToken(): string | null {
      return null
    }
  }
}
