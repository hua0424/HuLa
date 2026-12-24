export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

export interface V2ApiErrorPayload {
  requestId: string
  error: {
    code: string
    message: string
  }
}

export class V2HttpError extends Error {
  readonly status: number
  readonly code: string
  readonly requestId: string

  constructor(status: number, code: string, message: string, requestId: string) {
    super(message)
    this.name = 'V2HttpError'
    this.status = status
    this.code = code
    this.requestId = requestId
  }
}

export class SessionEpochStaleError extends Error {
  readonly code = 'SESSION_EPOCH_STALE'
  readonly capturedEpoch: number
  readonly currentEpoch: number

  constructor(capturedEpoch: number, currentEpoch: number, detail?: string) {
    super(
      detail
        ? `Session epoch stale (captured=${capturedEpoch}, current=${currentEpoch}): ${detail}`
        : `Session epoch stale (captured=${capturedEpoch}, current=${currentEpoch})`
    )
    this.name = 'SessionEpochStaleError'
    this.capturedEpoch = capturedEpoch
    this.currentEpoch = currentEpoch
  }
}

export interface HttpRequestOptions {
  method: HttpMethod
  /** 相对路径，如 `/api/v2/rooms` 或 `/rooms` */
  path: string
  query?: Record<string, string | number | boolean | undefined>
  body?: unknown
  headers?: Record<string, string>
  signal?: AbortSignal
  /** 可选显式请求超时（毫秒）；用于 Host 扫描 / 模型拉取等长 RPC 覆盖默认超时 */
  timeoutMs?: number
  /** 默认为 true（绑定当前 sessionEpoch 与鉴权材料）；匿名接口如 login/register 显式传 false */
  requireAuth?: boolean
  /** 可选显式绑定代次；省略时在发起前自动捕获当前 sessionEpoch */
  sessionEpoch?: number
}

export interface HttpResponse<T> {
  data: T
  requestId: string
  status: number
}

export interface CsrfRecoveryCheckInput {
  originalAccountId: string
  originalSessionId: string
  capturedEpoch: number
  currentEpoch: number
  refreshedAccountId: string | null | undefined
  refreshedSessionId: string | null | undefined
  refreshedCsrfToken: string | null | undefined
}

/**
 * PR #549 冻结规则：
 * H5 仅在收到 403 CSRF_INVALID 时调 GET /api/v2/auth/session 校准 token，
 * 且仅当 account.id、sessionId 均与原请求一致且 sessionEpoch 未变时才允许单次重试，
 * 否则按切号或会话失效处理，严禁重放旧写请求。
 */
export function canRetryAfterCsrfRefresh(input: CsrfRecoveryCheckInput): boolean {
  return (
    Boolean(input.refreshedCsrfToken) &&
    input.currentEpoch === input.capturedEpoch &&
    input.refreshedAccountId === input.originalAccountId &&
    input.refreshedSessionId === input.originalSessionId
  )
}

export interface HttpPort {
  request<T>(options: HttpRequestOptions): Promise<HttpResponse<T>>
  onUnauthorized(listener: (err: V2HttpError, epoch: number) => void): () => void
}
