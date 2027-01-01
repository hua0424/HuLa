import { resolveV2ApiUrl } from '@/config/deployment'
import {
  type HttpPort,
  type HttpRequestOptions,
  type HttpResponse,
  SessionEpochStaleError,
  V2HttpError
} from '@/platform/contracts/http'
import { defaultNativeBridge, type NativeBridge, normalizeNativeError } from '@/platform/native/tauriInvoke'
import type { SessionEpochController } from '@/platform/sessionEpoch'
import { generateRequestId, parseV2ErrorBody } from '@/platform/shared/httpUtils'

interface NativeHttpResponse {
  status: number
  requestId: string
  bodyText: string
}

export interface CreateTauriHttpPortOptions {
  apiBaseUrl: string | (() => string)
  sessionEpoch: SessionEpochController
  bridge?: NativeBridge
}

export function createTauriHttpPort(options: CreateTauriHttpPortOptions): HttpPort {
  const bridge = options.bridge ?? defaultNativeBridge
  const resolveBase = () => (typeof options.apiBaseUrl === 'function' ? options.apiBaseUrl() : options.apiBaseUrl)
  const unauthorizedListeners = new Set<(err: V2HttpError, epoch: number) => void>()
  // 同一 epoch 内 401 单飞去重，避免并发请求重复触发登出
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

  return {
    async request<T>(reqOptions: HttpRequestOptions): Promise<HttpResponse<T>> {
      const requireAuth = reqOptions.requireAuth !== false
      const capturedEpoch = reqOptions.sessionEpoch ?? options.sessionEpoch.current
      if (requireAuth) {
        options.sessionEpoch.assertCurrent(capturedEpoch, 'tauriHttp.before')
      }

      const requestId = reqOptions.headers?.['X-Request-Id'] ?? generateRequestId()
      const query: Record<string, string> = {}
      if (reqOptions.query) {
        for (const [k, v] of Object.entries(reqOptions.query)) {
          if (v !== undefined) {
            query[k] = String(v)
          }
        }
      }

      const headers: Record<string, string> = {
        ...(reqOptions.headers ?? {}),
        'X-Request-Id': requestId
      }

      let rawResp: NativeHttpResponse
      try {
        rawResp = await bridge.invoke<NativeHttpResponse>('v2_http_request', {
          input: {
            method: reqOptions.method,
            url: resolveV2ApiUrl(resolveBase(), reqOptions.path),
            query: Object.keys(query).length > 0 ? query : undefined,
            headers,
            body: reqOptions.body ?? undefined,
            requireAuth,
            sessionEpoch: capturedEpoch,
            ...(typeof reqOptions.timeoutMs === 'number' && reqOptions.timeoutMs > 0
              ? { timeoutMs: Math.trunc(reqOptions.timeoutMs) }
              : {})
          }
        })
      } catch (error) {
        throw normalizeNativeError(error, capturedEpoch, options.sessionEpoch.current)
      }

      if (requireAuth && !options.sessionEpoch.isCurrent(capturedEpoch)) {
        throw new SessionEpochStaleError(capturedEpoch, options.sessionEpoch.current, 'tauriHttp.after')
      }

      const resolvedRequestId =
        typeof rawResp?.requestId === 'string' && rawResp.requestId ? rawResp.requestId : requestId
      const bodyText = typeof rawResp?.bodyText === 'string' ? rawResp.bodyText : ''
      const status = rawResp?.status

      if (typeof status !== 'number' || !Number.isFinite(status) || status < 200 || status >= 300) {
        if (typeof status !== 'number' || !Number.isFinite(status)) {
          throw new V2HttpError(
            0,
            'INVALID_HTTP_STATUS',
            `原生 HTTP 返回了无效状态码 (requestId=${resolvedRequestId})`,
            resolvedRequestId
          )
        }
        const httpErr = parseV2ErrorBody(status, bodyText, resolvedRequestId)
        if (requireAuth && status === 401) {
          notifyUnauthorizedOnce(httpErr, capturedEpoch)
        }
        throw httpErr
      }

      let data: T
      const trimmedBody = bodyText.trim()
      if (!trimmedBody) {
        data = undefined as T
      } else {
        try {
          data = JSON.parse(trimmedBody) as T
        } catch {
          throw new V2HttpError(
            status,
            'INVALID_JSON_RESPONSE',
            `服务器返回了无法解析的响应内容 (HTTP ${status}, requestId=${resolvedRequestId})`,
            resolvedRequestId
          )
        }
      }
      return {
        data,
        requestId: resolvedRequestId,
        status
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
