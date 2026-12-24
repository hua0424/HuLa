export type WsState = 'DISCONNECTED' | 'CONNECTING' | 'AUTHENTICATING' | 'READY' | 'RECONNECTING'

export const WS_AUTH_TIMEOUT_MS = 5_000
export const WS_AUTH_MAX_RETRIES = 2
export const WS_DEFAULT_HEARTBEAT_INTERVAL_MS = 25_000
export const WS_POLICY_VIOLATION_CLOSE_CODE = 1008
export const WS_RECONNECT_BASE_DELAY_MS = 250
export const WS_RECONNECT_MAX_BACKOFF_MS = 10_000
export const WS_RECONNECT_JITTER_MS = 250
export const WS_MAX_RECONNECT_DELAY_MS = 60_000

export function computeWsReconnectBackoffMs(attempt: number): number {
  const safeAttempt = Math.max(0, Math.min(Math.trunc(attempt), 10))
  const base = Math.min(WS_RECONNECT_MAX_BACKOFF_MS, WS_RECONNECT_BASE_DELAY_MS * 2 ** safeAttempt)
  return base + Math.floor(Math.random() * WS_RECONNECT_JITTER_MS)
}

export function computeWsDrainDelayMs(retryAfterMs: unknown): number {
  const base =
    typeof retryAfterMs === 'number' && Number.isFinite(retryAfterMs)
      ? Math.max(0, Math.min(Math.trunc(retryAfterMs), WS_MAX_RECONNECT_DELAY_MS))
      : 1_000
  return Math.min(WS_MAX_RECONNECT_DELAY_MS, base + Math.floor(Math.random() * WS_RECONNECT_JITTER_MS))
}

export type WsReconnectReason = 'SERVER_DRAINING' | 'CONNECTION_REPLACED' | 'SESSION_REVOKED' | (string & {})

export type WsReconnectAction = 'RECONNECT' | 'STOP' | 'STOP_AND_CLEAR_SESSION'

/**
 * PR #549 冻结规则：
 * - SERVER_DRAINING：按 retryAfterMs 退避重取票自动迁移
 * - CONNECTION_REPLACED：顶号后停止自动重连
 * - SESSION_REVOKED：停止自动重连并刷新/清理会话状态
 * - 其他未知 reason：保守停止自动重连
 */
export function classifyWsReconnectAction(reason: string): WsReconnectAction {
  if (reason === 'SERVER_DRAINING') {
    return 'RECONNECT'
  }
  if (reason === 'SESSION_REVOKED') {
    return 'STOP_AND_CLEAR_SESSION'
  }
  return 'STOP'
}

export function shouldAutoReconnect(reason: string): boolean {
  return classifyWsReconnectAction(reason) === 'RECONNECT'
}

export function shouldRetryWsAuthFailure(consecutiveFailures: number): boolean {
  return consecutiveFailures < WS_AUTH_MAX_RETRIES
}

/**
 * V2 冻结契约中的 13 组 WebSocket 帧类型定义（4 公共控制 + 5 真人下行 + 4 插件双向）。
 */
export type V2WsControlFrameType = 'ws.auth' | 'ws.ready' | 'ws.ping' | 'ws.pong' | 'ws.reconnect' | 'ws.error'

export type V2WsHumanFrameType =
  | 'chat.message'
  | 'chat.task.updated'
  | 'chat.run.status'
  | 'chat.run.progress'
  | 'chat.read.updated'
  | 'rooms.changed'
  | 'notifications.changed'

export type V2WsPluginFrameType =
  | 'host.scan'
  | 'host.models.query'
  | 'bot.trigger'
  | 'bot.received'
  | 'bot.receipt'
  | 'bot.receipt.query'
  | 'bot.config.updated'
  | 'run.heartbeat'
  | 'run.query'
  | 'run.snapshot'
  | 'history.sessions.query'
  | 'history.sessions.result'
  | 'history.turns.query'
  | 'history.turns.result'

export type V2WsFrameType = V2WsControlFrameType | V2WsHumanFrameType | V2WsPluginFrameType

export interface WsAuthPayload {
  ticket: string
}

export interface WsReadyPayload {
  actorId: string
  actorType: 'HUMAN' | 'BOT'
  connectionEpoch: string
  serverTime: string
  heartbeatIntervalMs: number
}

export interface WsReconnectPayload {
  reason: WsReconnectReason
  retryAfterMs?: number
}

export interface WsErrorPayload {
  code: 'WS_AUTH_FAILED' | string
  message: string
  fatal: boolean
}

export interface V2WsFrame<T = unknown, TType extends V2WsFrameType = V2WsFrameType> {
  v: 2
  type: TType
  requestId?: string
  payload: T
}

export interface WsPort {
  getState(): WsState
  connect(sessionEpoch: number): Promise<void>
  disconnect(reason?: string): Promise<void>
  send(type: V2WsFrameType, payload: unknown, requestId?: string): Promise<void>
  onFrame(listener: (frame: V2WsFrame, epoch: number) => void): () => void
  onStateChange(listener: (state: WsState, epoch: number) => void): () => void
}
