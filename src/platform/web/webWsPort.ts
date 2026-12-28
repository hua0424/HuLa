import { DEFAULT_V2_WS_PATH } from '@/config/deployment'
import type { HttpPort } from '@/platform/contracts/http'
import {
  type V2WsFrame,
  WS_AUTH_TIMEOUT_MS,
  WS_DEFAULT_HEARTBEAT_INTERVAL_MS,
  WS_POLICY_VIOLATION_CLOSE_CODE,
  type WsPort,
  type WsReadyPayload,
  type WsState
} from '@/platform/contracts/ws'
import type { SessionEpochController } from '@/platform/sessionEpoch'
import { createManagedWsPort, type ManagedWsTransportCallbacks } from '@/platform/shared/createManagedWsPort'

export interface WebSocketLike {
  readonly readyState: number
  onopen: ((event: unknown) => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  onerror: ((event: unknown) => void) | null
  onclose: ((event: { code?: number; reason?: string }) => void) | null
  send(data: string): void
  close(code?: number, reason?: string): void
}

export type WebSocketFactory = (url: string) => WebSocketLike

export interface CreateWebWsPortOptions {
  http: HttpPort
  sessionEpoch: SessionEpochController
  /** 允许测试覆写；默认运行时严格按 location.protocol + location.host + /ws/chat 解析 */
  resolveWsUrl?: () => string
  wsFactory?: WebSocketFactory
  onSessionRevoked?: (reason: string, epoch: number) => void | Promise<void>
  authTimeoutMs?: number
  authRetryBackoffMs?: (attempt: number) => number
}

const MIN_HEARTBEAT_INTERVAL_MS = 5_000
const MAX_HEARTBEAT_INTERVAL_MS = 120_000

function clampHeartbeatIntervalMs(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return WS_DEFAULT_HEARTBEAT_INTERVAL_MS
  }
  const intMs = Math.trunc(raw)
  if (intMs < MIN_HEARTBEAT_INTERVAL_MS || intMs > MAX_HEARTBEAT_INTERVAL_MS) {
    return WS_DEFAULT_HEARTBEAT_INTERVAL_MS
  }
  return intMs
}

/**
 * 运行时根相对 WS 地址：受页面子路径（如 /demo/h5/）和 hash 影响为零。
 */
export function resolveCurrentBrowserWsUrl(loc?: { protocol: string; host: string }): string {
  const target =
    loc ??
    (typeof window !== 'undefined' && window.location?.host
      ? { protocol: window.location.protocol, host: window.location.host }
      : { protocol: 'http:', host: 'localhost' })
  const wsProtocol = target.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${wsProtocol}//${target.host}${DEFAULT_V2_WS_PATH}`
}

export function createWebWsPort(options: CreateWebWsPortOptions): WsPort {
  const resolveUrl = options.resolveWsUrl ?? (() => resolveCurrentBrowserWsUrl())
  const wsFactory: WebSocketFactory = options.wsFactory ?? ((url) => new WebSocket(url) as unknown as WebSocketLike)
  const authTimeoutMs = options.authTimeoutMs ?? WS_AUTH_TIMEOUT_MS

  let socket: WebSocketLike | null = null
  let authTimer: ReturnType<typeof setTimeout> | null = null
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null

  const clearSocketTimers = () => {
    if (authTimer !== null) {
      clearTimeout(authTimer)
      authTimer = null
    }
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer)
      heartbeatTimer = null
    }
  }

  const closeCurrentSocket = (code = 1000, reason = 'client_close') => {
    clearSocketTimers()
    const prev = socket
    socket = null
    if (!prev) return
    prev.onopen = null
    prev.onmessage = null
    prev.onerror = null
    prev.onclose = null
    try {
      prev.close(code, reason)
    } catch {
      // ignore
    }
  }

  return createManagedWsPort({
    contextName: 'webWs',
    http: options.http,
    sessionEpoch: options.sessionEpoch,
    onSessionRevoked: options.onSessionRevoked,
    authRetryBackoffMs: options.authRetryBackoffMs,
    transport: {
      async open({
        ticket,
        epoch,
        attemptSeq,
        callbacks
      }: {
        ticket: string
        epoch: number
        attemptSeq: number
        callbacks: ManagedWsTransportCallbacks
      }): Promise<void> {
        closeCurrentSocket()
        const ws = wsFactory(resolveUrl())
        socket = ws
        let readyOnThisConn = false

        const isSocketActive = () => socket === ws && callbacks.isAttemptActive(attemptSeq, epoch)

        ws.onopen = () => {
          if (!isSocketActive()) {
            ws.close(1000, 'stale_epoch')
            return
          }
          callbacks.onState('AUTHENTICATING', epoch)
          ws.send(JSON.stringify({ v: 2, type: 'ws.auth', payload: { ticket } }))
          authTimer = setTimeout(() => {
            if (!isSocketActive() || readyOnThisConn) return
            callbacks.onAuthTimeout(epoch)
            ws.close(WS_POLICY_VIOLATION_CLOSE_CODE, 'WS_AUTH_TIMEOUT')
          }, authTimeoutMs)
        }

        ws.onmessage = (event) => {
          if (!isSocketActive()) return
          let frame: V2WsFrame
          try {
            frame = JSON.parse(String(event.data)) as V2WsFrame
          } catch {
            return
          }
          if (!frame || frame.v !== 2 || typeof frame.type !== 'string') {
            return
          }

          if (frame.type === 'ws.ready') {
            readyOnThisConn = true
            if (authTimer !== null) {
              clearTimeout(authTimer)
              authTimer = null
            }
            const payload = (frame.payload ?? {}) as Partial<WsReadyPayload>
            const intervalMs = clampHeartbeatIntervalMs(payload.heartbeatIntervalMs)
            if (heartbeatTimer !== null) {
              clearInterval(heartbeatTimer)
              heartbeatTimer = null
            }
            if (intervalMs >= MIN_HEARTBEAT_INTERVAL_MS && intervalMs <= MAX_HEARTBEAT_INTERVAL_MS) {
              heartbeatTimer = setInterval(() => {
                if (!isSocketActive()) return
                ws.send(JSON.stringify({ v: 2, type: 'ws.ping', payload: { ts: Date.now() } }))
              }, intervalMs)
            }
          }

          callbacks.onFrame(frame, epoch)
        }

        ws.onerror = () => {
          // 错误后浏览器必然触发 onclose，统一在 onclose 决策重连或终止
        }

        ws.onclose = (event) => {
          if (!isSocketActive()) return
          socket = null
          clearSocketTimers()
          callbacks.onClosed({ code: event?.code, reason: event?.reason }, epoch)
        }
      },

      close({ code = 1000, reason = 'client_close' }) {
        closeCurrentSocket(code, reason)
      },

      async send(frameJson: string, _epoch: number, currentState: WsState): Promise<void> {
        if (!socket || currentState !== 'READY') {
          throw new Error(`WebSocket 未就绪，当前状态: ${currentState}`)
        }
        socket.send(frameJson)
      },

      isConnectionActive(currentState: WsState): boolean {
        return (
          Boolean(socket) &&
          (currentState === 'READY' || currentState === 'CONNECTING' || currentState === 'AUTHENTICATING')
        )
      }
    }
  })
}
