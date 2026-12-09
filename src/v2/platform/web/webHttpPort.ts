import { DEFAULT_V2_API_PATH, resolveV2ApiUrl } from '@/v2/config/deployment'
import {
  canRetryAfterCsrfRefresh,
  type HttpPort,
  type HttpRequestOptions,
  type HttpResponse,
  SessionEpochStaleError,
  V2HttpError
} from '@/v2/platform/contracts/http'
import { generateRequestId, parseV2ErrorBody } from '@/v2/platform/native/tauriInvoke'
import type { SessionEpochController } from '@/v2/platform/sessionEpoch'

export interface CsrfSessionSnapshot {
  accountId: string
  sessionId: string
  csrfToken: string | null
}

export interface CreateWebHttpPortOptions {
  /** H5 固定默认根相对 `/api/v2`，不受子路径或 hash 影响 */
  apiBaseUrl?: string
  sessionEpoch: SessionEpochController
  getSessionSnapshot: () => CsrfSessionSnapshot | null
  refreshCsrfSession: (capturedEpoch: number) => Promise<CsrfSessionSnapshot | null>
  onCsrfRecoveryMismatch?: (reason: 'mismatch' | 'expired', epoch: number) => void | Promise<void>
  fetchImpl?: typeof fetch
}

function buildUrlWithQuery(
  base: string,
  path: string,
  query?: Record<string, string | number | boolean | undefined>
): string {
  const joined = resolveV2ApiUrl(base, path)
  if (!query) return joined
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) {
      params.append(key, String(value))
    }
  }
  const qs = params.toString()
  if (!qs) return joined
  return joined.includes('?') ? `${joined}&${qs}` : `${joined}?${qs}`
}

/**
 * H5 Web HttpPort：
 * - 固定走同源根相对 `/api/v2`，`credentials: 'include'`，不落任何 localStorage token
 * - 写请求自动携带 `X-CSRF-Token`
 * - 严格按 PR #549 实现 `403 CSRF_INVALID` 单次恢复：
 *   1) 仅当错误码精确为 `CSRF_INVALID` 时才调 GET /api/v2/auth/session 校准（Origin 拒绝绝不触发）；
 *   2) 仅当返回 account.id、sessionId 与原请求完全一致且 sessionEpoch 未变时才单次重试；
 *   3) 否则按切号/会话失效处理，严禁重放旧写请求。
 */
export function createWebHttpPort(options: CreateWebHttpPortOptions): HttpPort {
  const apiBaseUrl = options.apiBaseUrl ?? DEFAULT_V2_API_PATH
  const fetchFn: typeof fetch = options.fetchImpl ?? ((...args) => globalThis.fetch(...args))
  const unauthorizedListeners = new Set<(err: V2HttpError, epoch: number) => void>()
  let unauthorizedNotifiedEpoch: number | null = null

  const notifyUnauthorizedOnce = (err: V2HttpError, epoch: number) => {
    if (!options.sessionEpoch.isCurrent(epoch) || unauthorizedNotifiedEpoch === epoch) {
      return
    }
    unauthorizedNotifiedEpoch = epoch
    for (const listener of unauthorizedListeners) {
      listener(err, epoch)
    }
  }

  const executeFetch = async <T>(
    reqOptions: HttpRequestOptions,
    capturedEpoch: number,
    overrideCsrfToken?: string
  ): Promise<HttpResponse<T>> => {
    const requireAuth = reqOptions.requireAuth !== false
    const requestId = reqOptions.headers?.['X-Request-Id'] ?? generateRequestId()
    const isWrite = reqOptions.method !== 'GET'

    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...(reqOptions.headers ?? {}),
      'X-Request-Id': requestId
    }

    const isFormData = typeof FormData !== 'undefined' && reqOptions.body instanceof FormData
    if (reqOptions.body !== undefined && !isFormData && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json'
    }

    if (requireAuth && isWrite) {
      const csrf = overrideCsrfToken ?? headers['X-CSRF-Token'] ?? options.getSessionSnapshot()?.csrfToken
      if (csrf) {
        headers['X-CSRF-Token'] = csrf
      }
    }

    const signal = requireAuth
      ? options.sessionEpoch.createScopedSignal(capturedEpoch, reqOptions.signal)
      : reqOptions.signal

    const url = buildUrlWithQuery(apiBaseUrl, reqOptions.path, reqOptions.query)
    let response: Response
    try {
      response = await fetchFn(url, {
        method: reqOptions.method,
        credentials: 'include',
        headers,
        body:
          reqOptions.body === undefined
            ? undefined
            : isFormData
              ? (reqOptions.body as FormData)
              : JSON.stringify(reqOptions.body),
        signal
      })
    } catch (error) {
      if (requireAuth && !options.sessionEpoch.isCurrent(capturedEpoch)) {
        throw new SessionEpochStaleError(capturedEpoch, options.sessionEpoch.current, 'webHttp.aborted')
      }
      throw error
    }

    if (requireAuth && !options.sessionEpoch.isCurrent(capturedEpoch)) {
      throw new SessionEpochStaleError(capturedEpoch, options.sessionEpoch.current, 'webHttp.after')
    }

    const respRequestId = response.headers.get('x-request-id') || requestId
    const bodyText = await response.text()

    if (requireAuth && !options.sessionEpoch.isCurrent(capturedEpoch)) {
      throw new SessionEpochStaleError(capturedEpoch, options.sessionEpoch.current, 'webHttp.afterBody')
    }

    if (response.status >= 400) {
      throw parseV2ErrorBody(response.status, bodyText, respRequestId)
    }

    const data = bodyText.trim() ? (JSON.parse(bodyText) as T) : (undefined as T)
    return {
      data,
      requestId: respRequestId,
      status: response.status
    }
  }

  return {
    async request<T>(reqOptions: HttpRequestOptions): Promise<HttpResponse<T>> {
      const requireAuth = reqOptions.requireAuth !== false
      const capturedEpoch = reqOptions.sessionEpoch ?? options.sessionEpoch.current
      if (requireAuth) {
        options.sessionEpoch.assertCurrent(capturedEpoch, 'webHttp.before')
      }

      const originalSnapshot = requireAuth ? options.getSessionSnapshot() : null
      const isWrite = reqOptions.method !== 'GET'

      try {
        return await executeFetch<T>(reqOptions, capturedEpoch)
      } catch (error) {
        if (error instanceof SessionEpochStaleError) {
          throw error
        }

        if (requireAuth && !options.sessionEpoch.isCurrent(capturedEpoch)) {
          throw new SessionEpochStaleError(capturedEpoch, options.sessionEpoch.current, 'webHttp.errorDiscarded')
        }

        if (error instanceof V2HttpError && requireAuth) {
          if (error.status === 401) {
            notifyUnauthorizedOnce(error, capturedEpoch)
            throw error
          }

          // PR #549：仅 403 CSRF_INVALID 触发单次 GET /api/v2/auth/session 校准与条件重试
          if (isWrite && error.status === 403 && error.code === 'CSRF_INVALID') {
            if (!originalSnapshot) {
              await options.onCsrfRecoveryMismatch?.('expired', capturedEpoch)
              throw error
            }

            let refreshed: CsrfSessionSnapshot | null = null
            try {
              refreshed = await options.refreshCsrfSession(capturedEpoch)
            } catch (refreshErr) {
              if (refreshErr instanceof V2HttpError && refreshErr.status === 401) {
                notifyUnauthorizedOnce(refreshErr, capturedEpoch)
              }
              await options.onCsrfRecoveryMismatch?.('expired', capturedEpoch)
              throw error
            }

            const allowed = canRetryAfterCsrfRefresh({
              originalAccountId: originalSnapshot.accountId,
              originalSessionId: originalSnapshot.sessionId,
              capturedEpoch,
              currentEpoch: options.sessionEpoch.current,
              refreshedAccountId: refreshed?.accountId,
              refreshedSessionId: refreshed?.sessionId,
              refreshedCsrfToken: refreshed?.csrfToken
            })

            if (!allowed || !refreshed?.csrfToken) {
              await options.onCsrfRecoveryMismatch?.(refreshed ? 'mismatch' : 'expired', capturedEpoch)
              throw error
            }

            // 仅允许单次重试，不再递归套娃
            return await executeFetch<T>(reqOptions, capturedEpoch, refreshed.csrfToken)
          }
        }

        throw error
      }
    },

    onUnauthorized(listener): () => void {
      unauthorizedListeners.add(listener)
      return () => {
        unauthorizedListeners.delete(listener)
      }
    }
  }
}
