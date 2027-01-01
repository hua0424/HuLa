import type { AuthPort, LoginInput, LogoutReason, RegisterInput, V2Account, V2Session } from '@/platform/contracts/auth'
import { type HttpPort, type HttpResponse, SessionEpochStaleError, V2HttpError } from '@/platform/contracts/http'
import type { StoragePort } from '@/platform/contracts/storage'
import type { WsPort } from '@/platform/contracts/ws'
import type { SessionEpochController } from '@/platform/sessionEpoch'
import type { ManagedObjectUrlRegistry } from '@/platform/web/objectUrlRegistry'
import type { CsrfSessionSnapshot } from '@/platform/web/webHttpPort'

interface WebSessionResponseBody {
  account: V2Account
  sessionId: string
  expiresAt: string
  csrfToken?: string
}

export interface CreateWebAuthPortOptions {
  deploymentKey: string
  sessionEpoch: SessionEpochController
  http: HttpPort
  ws: WsPort
  storage: StoragePort
  objectUrlRegistry: ManagedObjectUrlRegistry
}

export interface WebAuthPortHandle {
  auth: AuthPort
  getCsrfSessionSnapshot: () => CsrfSessionSnapshot | null
  refreshCsrfSession: (capturedEpoch: number, signal?: AbortSignal) => Promise<CsrfSessionSnapshot | null>
  handleSessionInvalidated: (reason: LogoutReason, expectedEpoch?: number) => Promise<void>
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

/**
 * H5 AuthPort：
 * - 严禁向 localStorage / sessionStorage / IndexedDB 写入任何 accessToken
 * - 固定上报 `clientType: 'H5'`，依赖 HttpOnly Cookie (`Path=/api/v2; SameSite=Lax`)
 * - 内存保存同会话稳定的 `csrfToken`，切号/登出/失效立即清空
 */
export function createWebAuthPort(options: CreateWebAuthPortOptions): WebAuthPortHandle {
  let currentSession: V2Session | null = null
  let currentCsrfToken: string | null = null
  const listeners = new Set<(session: V2Session | null, epoch: number) => void>()

  const notify = (session: V2Session | null, epoch: number) => {
    for (const listener of listeners) {
      listener(session, epoch)
    }
  }

  const clearLocalSessionState = async (reason: LogoutReason, expectedEpoch?: number): Promise<void> => {
    if (expectedEpoch !== undefined && !options.sessionEpoch.isCurrent(expectedEpoch)) {
      return
    }
    const nextEpoch = options.sessionEpoch.bump(`web_logout:${reason}`)
    currentSession = null
    currentCsrfToken = null
    options.objectUrlRegistry.revokeAll()
    await options.ws.disconnect(`logout:${reason}`).catch(() => {})
    await options.storage.closeScope(nextEpoch).catch(() => {})
    notify(null, nextEpoch)
  }

  const logout = async (reason: LogoutReason = 'user'): Promise<void> => {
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
    await clearLocalSessionState(reason)
  }

  options.http.onUnauthorized((_err, epoch) => {
    if (options.sessionEpoch.isCurrent(epoch) && currentSession) {
      void clearLocalSessionState('expired', epoch)
    }
  })

  const getCsrfSessionSnapshot = (): CsrfSessionSnapshot | null => {
    if (!currentSession) return null
    return {
      accountId: currentSession.account.id,
      sessionId: currentSession.sessionId,
      csrfToken: currentCsrfToken
    }
  }

  const refreshCsrfSession = async (
    capturedEpoch: number,
    signal?: AbortSignal
  ): Promise<CsrfSessionSnapshot | null> => {
    options.sessionEpoch.assertCurrent(capturedEpoch, 'webAuth.refreshCsrf.before')
    const expectedAccountId = currentSession?.account.id ?? null
    const expectedSessionId = currentSession?.sessionId ?? null

    let resp: HttpResponse<WebSessionResponseBody>
    try {
      // 由外层 webHttpPort / webFilePort 统一按 epoch 区分 401 与瞬时错误，避免内层提前触发 onUnauthorized 破坏 epoch 守卫
      resp = await options.http.request<WebSessionResponseBody>({
        method: 'GET',
        path: '/api/v2/auth/session',
        requireAuth: false,
        signal
      })
    } catch (error) {
      if (!options.sessionEpoch.isCurrent(capturedEpoch)) {
        throw new SessionEpochStaleError(capturedEpoch, options.sessionEpoch.current, 'webAuth.refreshCsrf.aborted')
      }
      throw error
    }

    if (!options.sessionEpoch.isCurrent(capturedEpoch)) {
      throw new SessionEpochStaleError(capturedEpoch, options.sessionEpoch.current, 'webAuth.refreshCsrf.after')
    }

    const data = assertObjectResponseData(resp, '会话校验响应无效')
    const { account, sessionId, csrfToken } = data
    if (!account?.id || !sessionId) {
      return null
    }
    // 仅当未发生切号且 account.id + sessionId 与原会话完全一致时才更新内存 csrfToken
    if (
      options.sessionEpoch.isCurrent(capturedEpoch) &&
      currentSession &&
      expectedAccountId === account.id &&
      expectedSessionId === sessionId &&
      currentSession.account.id === account.id &&
      currentSession.sessionId === sessionId &&
      csrfToken
    ) {
      currentCsrfToken = csrfToken
      currentSession = { ...currentSession, csrfToken }
    }
    return {
      accountId: account.id,
      sessionId,
      csrfToken: csrfToken ?? null
    }
  }

  const auth: AuthPort = {
    getSession(): V2Session | null {
      return currentSession ? { ...currentSession, account: { ...currentSession.account } } : null
    },

    getSessionEpoch(): number {
      return options.sessionEpoch.current
    },

    async restoreSession(): Promise<V2Session | null> {
      const epochBefore = options.sessionEpoch.current
      try {
        const resp = await options.http.request<WebSessionResponseBody>({
          method: 'GET',
          path: '/api/v2/auth/session',
          requireAuth: false
        })
        if (!options.sessionEpoch.isCurrent(epochBefore)) {
          return null
        }
        const data = assertObjectResponseData(resp, '会话恢复响应无效')
        const { account, sessionId, expiresAt, csrfToken } = data
        if (!account?.id || !sessionId) {
          throw new V2HttpError(
            resp.status,
            'INVALID_RESPONSE_BODY',
            `会话恢复响应无效：缺少 account.id 或 sessionId (HTTP ${resp.status}, requestId=${resp.requestId})`,
            resp.requestId
          )
        }
        const nextEpoch = options.sessionEpoch.bump('web_restore')
        options.objectUrlRegistry.revokeAll()
        await options.storage.closeScope(nextEpoch - 1).catch(() => {})
        if (!options.sessionEpoch.isCurrent(nextEpoch)) {
          return null
        }

        await options.storage.openScope({
          deploymentKey: options.deploymentKey,
          accountId: account.id,
          sessionEpoch: nextEpoch
        })
        if (!options.sessionEpoch.isCurrent(nextEpoch)) {
          await options.storage.closeScope(nextEpoch).catch(() => {})
          return null
        }

        currentCsrfToken = csrfToken ?? null
        currentSession = {
          deploymentKey: options.deploymentKey,
          account,
          sessionId,
          expiresAt,
          sessionEpoch: nextEpoch,
          clientType: 'H5',
          csrfToken: currentCsrfToken
        }
        notify(auth.getSession(), nextEpoch)
        return auth.getSession()
      } catch (error) {
        if (error instanceof SessionEpochStaleError) {
          return null
        }
        if (error instanceof V2HttpError && error.status === 401) {
          if (options.sessionEpoch.isCurrent(epochBefore)) {
            currentSession = null
            currentCsrfToken = null
          }
          return null
        }
        throw error
      }
    },

    async login(input: LoginInput): Promise<V2Session> {
      const resp = await options.http.request<WebSessionResponseBody>({
        method: 'POST',
        path: '/api/v2/auth/login',
        requireAuth: false,
        body: {
          username: input.username,
          password: input.password,
          clientType: 'H5',
          ...(input.deviceLabel ? { deviceLabel: input.deviceLabel } : {})
        }
      })

      const data = assertObjectResponseData(resp, '登录响应无效')
      const { account, sessionId, expiresAt, csrfToken } = data
      if (!account?.id || !sessionId) {
        throw new V2HttpError(
          resp.status,
          'INVALID_RESPONSE_BODY',
          `登录响应无效：缺少 account.id 或 sessionId (HTTP ${resp.status}, requestId=${resp.requestId})`,
          resp.requestId
        )
      }

      const nextEpoch = options.sessionEpoch.bump(currentSession ? 'switch' : 'login')
      currentSession = null
      currentCsrfToken = null
      options.objectUrlRegistry.revokeAll()
      await options.ws.disconnect('login_switch').catch(() => {})
      await options.storage.closeScope(nextEpoch - 1).catch(() => {})
      options.sessionEpoch.assertCurrent(nextEpoch, 'webAuth.login.beforeOpenScope')

      await options.storage.openScope({
        deploymentKey: options.deploymentKey,
        accountId: account.id,
        sessionEpoch: nextEpoch
      })
      if (!options.sessionEpoch.isCurrent(nextEpoch)) {
        await options.storage.closeScope(nextEpoch).catch(() => {})
        throw new SessionEpochStaleError(nextEpoch, options.sessionEpoch.current, 'webAuth.login.afterOpenScope')
      }

      currentCsrfToken = csrfToken ?? null
      currentSession = {
        deploymentKey: options.deploymentKey,
        account,
        sessionId,
        expiresAt,
        sessionEpoch: nextEpoch,
        clientType: 'H5',
        csrfToken: currentCsrfToken
      }
      notify(auth.getSession(), nextEpoch)
      return auth.getSession()!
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
      return null
    },

    getCsrfToken(): string | null {
      return currentCsrfToken
    }
  }

  return {
    auth,
    getCsrfSessionSnapshot,
    refreshCsrfSession,
    handleSessionInvalidated: clearLocalSessionState
  }
}
