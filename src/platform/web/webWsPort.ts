import { DEFAULT_V2_WS_PATH } from '@/config/deployment'
import { type HttpPort, SessionEpochStaleError, V2HttpError } from '@/platform/contracts/http'
import {
  classifyWsReconnectAction,
  computeWsDrainDelayMs,
  computeWsReconnectBackoffMs,
  shouldRetryWsAuthFailure,
  type V2WsFrame,
  type V2WsFrameType,
  WS_AUTH_TIMEOUT_MS,
  WS_DEFAULT_HEARTBEAT_INTERVAL_MS,
  WS_MAX_RECONNECT_DELAY_MS,
  WS_POLICY_VIOLATION_CLOSE_CODE,
  type WsErrorPayload,
  type WsPort,
  type WsReadyPayload,
  type WsReconnectPayload,
  type WsState
} from '@/platform/contracts/ws'
import type { SessionEpochController } from '@/platform/sessionEpoch'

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

const DEFAULT_AUTH_BACKOFF = (attempt: number) => Math.min(1_000 * attempt, 3_000)
const DEFAULT_RECONNECT_DELAY_MS = 1_000
const MIN_HEARTBEAT_INTERVAL_MS = 5_000
const MAX_HEARTBEAT_INTERVAL_MS = 120_000

function clampReconnectDelayMs(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return DEFAULT_RECONNECT_DELAY_MS
  }
  const intMs = Math.trunc(raw)
  if (intMs < 0) return 0
  if (intMs > WS_MAX_RECONNECT_DELAY_MS) return WS_MAX_RECONNECT_DELAY_MS
  return intMs
}

function isNavigatorOffline(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean' && navigator.onLine === false
}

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
  const backoffMs = options.authRetryBackoffMs ?? DEFAULT_AUTH_BACKOFF

  let state: WsState = 'DISCONNECTED'
  let activeEpoch: number | null = null
  let socket: WebSocketLike | null = null
  let authTimer: ReturnType<typeof setTimeout> | null = null
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let consecutiveAuthFailures = 0
  let reconnectAttempt = 0
  let stopReconnectForEpoch = false
  let networkOffline = isNavigatorOffline()
  let browserListenersAttached = false
  let connectSeq = 0
  let inFlightConnect: { epoch: number; seq: number; promise: Promise<void> } | null = null

  const frameListeners = new Set<(frame: V2WsFrame, epoch: number) => void>()
  const stateListeners = new Set<(next: WsState, epoch: number) => void>()

  const isOffline = () => networkOffline || isNavigatorOffline()

  const clearTimers = () => {
    if (authTimer !== null) {
      clearTimeout(authTimer)
      authTimer = null
    }
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer)
      heartbeatTimer = null
    }
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
  }

  const closeCurrentSocket = (code = 1000, reason = 'client_close') => {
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

  const setState = (next: WsState, epoch: number) => {
    if (state === next) return
    state = next
    for (const listener of stateListeners) {
      listener(next, epoch)
    }
  }

  const scheduleReconnect = (epoch: number, delayMs: number) => {
    clearTimers()
    if (!options.sessionEpoch.isCurrent(epoch) || stopReconnectForEpoch) {
      return
    }
    const safeDelayMs = clampReconnectDelayMs(delayMs)
    if (safeDelayMs < 0 || safeDelayMs > WS_MAX_RECONNECT_DELAY_MS) {
      return
    }
    setState('RECONNECTING', epoch)
    if (isOffline()) {
      return
    }
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      if (!options.sessionEpoch.isCurrent(epoch) || stopReconnectForEpoch || isOffline()) {
        return
      }
      void startSingleFlightConnect(epoch).catch(() => {
        // 401 已在 connectInternal 中停止重连并交由 HttpPort.onUnauthorized 处理；其他错误已排入下一轮指数退避
      })
    }, safeDelayMs)
  }

  const scheduleBackoffReconnect = (epoch: number) => {
    if (!options.sessionEpoch.isCurrent(epoch) || stopReconnectForEpoch) {
      return
    }
    if (isOffline()) {
      clearTimers()
      setState('RECONNECTING', epoch)
      return
    }
    const delayMs = computeWsReconnectBackoffMs(reconnectAttempt)
    reconnectAttempt += 1
    scheduleReconnect(epoch, delayMs)
  }

  const triggerImmediateReconnect = (resetBackoff: boolean) => {
    const epoch = activeEpoch
    if (epoch === null || stopReconnectForEpoch || !options.sessionEpoch.isCurrent(epoch)) {
      return
    }
    if (isOffline() || state === 'READY') {
      return
    }
    if (resetBackoff) {
      reconnectAttempt = 0
    }
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
    if (
      (inFlightConnect && inFlightConnect.epoch === epoch) ||
      (socket && (state === 'CONNECTING' || state === 'AUTHENTICATING'))
    ) {
      return
    }
    void startSingleFlightConnect(epoch).catch(() => {
      // 401 已停止重连；其他错误已由 connectInternal 排入退避重试
    })
  }

  const handleOnline = () => {
    networkOffline = false
    triggerImmediateReconnect(true)
  }

  const handleOffline = () => {
    networkOffline = true
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
  }

  const handleVisibilityChange = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      triggerImmediateReconnect(false)
    }
  }

  const attachBrowserListeners = () => {
    if (browserListenersAttached) return
    browserListenersAttached = true
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('online', handleOnline)
      window.addEventListener('offline', handleOffline)
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', handleVisibilityChange)
    }
  }

  const detachBrowserListeners = () => {
    if (!browserListenersAttached) return
    browserListenersAttached = false
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('online', handleOnline)
      window.removeEventListener('offline', handleOffline)
    }
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }

  const stopReconnectPermanently = (epoch: number) => {
    stopReconnectForEpoch = true
    detachBrowserListeners()
    clearTimers()
    setState('DISCONNECTED', epoch)
  }

  const startSingleFlightConnect = async (epoch: number): Promise<void> => {
    options.sessionEpoch.assertCurrent(epoch, 'webWs.connect')
    if (inFlightConnect && inFlightConnect.epoch === epoch) {
      return await inFlightConnect.promise
    }
    const pending = connectInternal(epoch)
    const tracker = { epoch, seq: connectSeq, promise: pending }
    inFlightConnect = tracker
    try {
      await pending
    } finally {
      if (inFlightConnect === tracker) {
        inFlightConnect = null
      }
    }
  }

  const connectInternal = async (epoch: number): Promise<void> => {
    options.sessionEpoch.assertCurrent(epoch, 'webWs.connect')
    const attemptSeq = ++connectSeq
    clearTimers()
    closeCurrentSocket()

    activeEpoch = epoch
    setState('CONNECTING', epoch)

    let ticket: string
    try {
      const resp = await options.http.request<{ ticket: string; expiresAt: string }>({
        method: 'POST',
        path: '/api/v2/realtime/tickets',
        body: { channel: 'chat' },
        sessionEpoch: epoch
      })
      ticket = resp.data.ticket
    } catch (error) {
      if (attemptSeq !== connectSeq) {
        return
      }
      clearTimers()
      if (error instanceof SessionEpochStaleError || !options.sessionEpoch.isCurrent(epoch)) {
        return
      }
      if (error instanceof V2HttpError && error.status === 401) {
        stopReconnectPermanently(epoch)
        throw error
      }
      if (!stopReconnectForEpoch) {
        scheduleBackoffReconnect(epoch)
      } else {
        setState('DISCONNECTED', epoch)
      }
      throw error
    }

    options.sessionEpoch.assertCurrent(epoch, 'webWs.connect.afterTicket')
    if (attemptSeq !== connectSeq || stopReconnectForEpoch) {
      return
    }
    let ws: WebSocketLike
    try {
      ws = wsFactory(resolveUrl())
    } catch (error) {
      if (attemptSeq !== connectSeq) {
        return
      }
      clearTimers()
      if (options.sessionEpoch.isCurrent(epoch) && !stopReconnectForEpoch) {
        scheduleBackoffReconnect(epoch)
      } else if (options.sessionEpoch.isCurrent(epoch)) {
        setState('DISCONNECTED', epoch)
      }
      throw error
    }
    socket = ws

    let readyOnThisConn = false
    let authFailedOnThisConn = false

    const isSocketActive = () =>
      attemptSeq === connectSeq && socket === ws && activeEpoch === epoch && options.sessionEpoch.isCurrent(epoch)

    ws.onopen = () => {
      if (!isSocketActive()) {
        ws.close(1000, 'stale_epoch')
        return
      }
      setState('AUTHENTICATING', epoch)
      ws.send(JSON.stringify({ v: 2, type: 'ws.auth', payload: { ticket } }))
      authTimer = setTimeout(() => {
        if (!isSocketActive() || readyOnThisConn) return
        authFailedOnThisConn = true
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
        consecutiveAuthFailures = 0
        reconnectAttempt = 0
        if (authTimer !== null) {
          clearTimeout(authTimer)
          authTimer = null
        }
        setState('READY', epoch)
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
      } else if (frame.type === 'ws.error') {
        const errPayload = frame.payload as WsErrorPayload
        if (errPayload?.code === 'WS_AUTH_FAILED') {
          authFailedOnThisConn = true
        }
      } else if (frame.type === 'ws.reconnect') {
        const payload = (frame.payload ?? {}) as WsReconnectPayload
        const action = classifyWsReconnectAction(payload.reason ?? '')
        if (action === 'RECONNECT') {
          closeCurrentSocket(1000, 'server_draining')
          scheduleReconnect(epoch, computeWsDrainDelayMs(payload.retryAfterMs))
        } else {
          closeCurrentSocket(1000, payload.reason || 'reconnect_stopped')
          stopReconnectPermanently(epoch)
          if (action === 'STOP_AND_CLEAR_SESSION') {
            void options.onSessionRevoked?.(payload.reason, epoch)
          }
        }
      }

      for (const listener of frameListeners) {
        listener(frame, epoch)
      }
    }

    ws.onerror = () => {
      // 错误后浏览器必然触发 onclose，统一在 onclose 决策重连或终止
    }

    ws.onclose = (event) => {
      if (!isSocketActive()) return
      socket = null
      if (authTimer !== null) {
        clearTimeout(authTimer)
        authTimer = null
      }
      if (heartbeatTimer !== null) {
        clearInterval(heartbeatTimer)
        heartbeatTimer = null
      }
      if (stopReconnectForEpoch || reconnectTimer !== null) {
        return
      }

      const isAuthFailure = authFailedOnThisConn || (!readyOnThisConn && event?.code === WS_POLICY_VIOLATION_CLOSE_CODE)
      if (isAuthFailure) {
        if (shouldRetryWsAuthFailure(consecutiveAuthFailures)) {
          consecutiveAuthFailures += 1
          scheduleReconnect(epoch, backoffMs(consecutiveAuthFailures))
          return
        }
        stopReconnectPermanently(epoch)
        return
      }

      scheduleBackoffReconnect(epoch)
    }
  }

  options.sessionEpoch.onChange((newEpoch) => {
    connectSeq += 1
    inFlightConnect = null
    clearTimers()
    stopReconnectForEpoch = true
    detachBrowserListeners()
    activeEpoch = null
    consecutiveAuthFailures = 0
    reconnectAttempt = 0
    closeCurrentSocket(1000, 'session_epoch_changed')
    setState('DISCONNECTED', newEpoch)
  })

  return {
    getState(): WsState {
      return state
    },

    async connect(sessionEpoch: number): Promise<void> {
      options.sessionEpoch.assertCurrent(sessionEpoch, 'webWs.connect')
      if (inFlightConnect && inFlightConnect.epoch === sessionEpoch) {
        return await inFlightConnect.promise
      }
      if (
        activeEpoch === sessionEpoch &&
        socket &&
        (state === 'READY' || state === 'CONNECTING' || state === 'AUTHENTICATING')
      ) {
        return
      }
      clearTimers()
      stopReconnectForEpoch = false
      networkOffline = isNavigatorOffline()
      consecutiveAuthFailures = 0
      reconnectAttempt = 0
      attachBrowserListeners()
      await startSingleFlightConnect(sessionEpoch)
    },

    async disconnect(reason = 'manual_disconnect'): Promise<void> {
      connectSeq += 1
      inFlightConnect = null
      clearTimers()
      stopReconnectForEpoch = true
      detachBrowserListeners()
      const epoch = activeEpoch ?? options.sessionEpoch.current
      activeEpoch = null
      consecutiveAuthFailures = 0
      reconnectAttempt = 0
      closeCurrentSocket(1000, reason)
      setState('DISCONNECTED', epoch)
    },

    async send(type: V2WsFrameType, payload: unknown, requestId?: string): Promise<void> {
      const epoch = activeEpoch ?? options.sessionEpoch.current
      options.sessionEpoch.assertCurrent(epoch, 'webWs.send')
      if (!socket || state !== 'READY') {
        throw new Error(`WebSocket 未就绪，当前状态: ${state}`)
      }
      const frame: V2WsFrame = {
        v: 2,
        type,
        ...(requestId ? { requestId } : {}),
        payload
      }
      socket.send(JSON.stringify(frame))
    },

    onFrame(listener): () => void {
      frameListeners.add(listener)
      return () => {
        frameListeners.delete(listener)
      }
    },

    onStateChange(listener): () => void {
      stateListeners.add(listener)
      return () => {
        stateListeners.delete(listener)
      }
    }
  }
}
