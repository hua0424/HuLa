import { type HttpPort, SessionEpochStaleError, V2HttpError } from '@/platform/contracts/http'
import {
  classifyWsReconnectAction,
  computeWsDrainDelayMs,
  computeWsReconnectBackoffMs,
  shouldRetryWsAuthFailure,
  type V2WsFrame,
  type V2WsFrameType,
  WS_MAX_RECONNECT_DELAY_MS,
  WS_POLICY_VIOLATION_CLOSE_CODE,
  type WsErrorPayload,
  type WsPort,
  type WsReconnectPayload,
  type WsState
} from '@/platform/contracts/ws'
import { defaultNativeBridge, type NativeBridge, normalizeNativeError } from '@/platform/native/tauriInvoke'
import type { SessionEpochController } from '@/platform/sessionEpoch'

export interface CreateTauriWsPortOptions {
  wsUrl: string | (() => string)
  http: HttpPort
  sessionEpoch: SessionEpochController
  bridge?: NativeBridge
  onSessionRevoked?: (reason: string, epoch: number) => void | Promise<void>
  authRetryBackoffMs?: (attempt: number) => number
}

interface NativeFrameEvent {
  epoch: number
  frame: V2WsFrame
}

interface NativeStateEvent {
  epoch: number
  state: WsState
}

interface NativeClosedEvent {
  epoch: number
  code?: number | null
  reason?: string | null
}

const DEFAULT_AUTH_BACKOFF = (attempt: number) => Math.min(1_000 * attempt, 3_000)

function clampReconnectDelayMs(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return 1_000
  }
  const intMs = Math.trunc(raw)
  if (intMs < 0) return 0
  if (intMs > WS_MAX_RECONNECT_DELAY_MS) return WS_MAX_RECONNECT_DELAY_MS
  return intMs
}

/**
 * 原生端（Windows / Android）WsPort：
 * - 通过 HttpPort 申请 30s 一次性 ticket，交由 Rust `v2_ws`（tokio-tungstenite）建连与保活
 * - 严格固化 PR #549：
 *   1) ws.reconnect.reason 仅 SERVER_DRAINING 自动按 retryAfterMs 重取票迁移；
 *      CONNECTION_REPLACED 停重连；SESSION_REVOKED 停重连并触发会话清理；
 *   2) WS_AUTH_FAILED 独立认证恢复流：最多连续退避重取票 2 次（ws.ready 清零），
 *      HTTP 取票遇 401 转会话失效，2 次耗尽停止自动尝试。
 */
export function createTauriWsPort(options: CreateTauriWsPortOptions): WsPort {
  const bridge = options.bridge ?? defaultNativeBridge
  const resolveWsUrl = () => (typeof options.wsUrl === 'function' ? options.wsUrl() : options.wsUrl)
  const backoffMs = options.authRetryBackoffMs ?? DEFAULT_AUTH_BACKOFF

  let state: WsState = 'DISCONNECTED'
  let activeEpoch: number | null = null
  let listenersReadyPromise: Promise<void> | null = null
  let consecutiveAuthFailures = 0
  let reconnectAttempt = 0
  let authFailedOnCurrentConn = false
  let stopReconnectForEpoch = false
  let readyReceivedOnCurrentConn = false
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let connectSeq = 0
  let inFlightConnect: { epoch: number; seq: number; promise: Promise<void> } | null = null

  const frameListeners = new Set<(frame: V2WsFrame, epoch: number) => void>()
  const stateListeners = new Set<(next: WsState, epoch: number) => void>()

  const clearTimer = () => {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
  }

  const updateState = (next: WsState, epoch: number) => {
    if (state === next) return
    state = next
    for (const listener of stateListeners) {
      listener(next, epoch)
    }
  }

  const scheduleReconnect = (epoch: number, delayMs: number) => {
    clearTimer()
    if (!options.sessionEpoch.isCurrent(epoch) || stopReconnectForEpoch) {
      return
    }
    const safeDelayMs = clampReconnectDelayMs(delayMs)
    if (safeDelayMs < 0 || safeDelayMs > WS_MAX_RECONNECT_DELAY_MS) {
      return
    }
    updateState('RECONNECTING', epoch)
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      if (!options.sessionEpoch.isCurrent(epoch) || stopReconnectForEpoch) {
        return
      }
      void startSingleFlightConnect(epoch).catch(() => {
        // 401 已由 HttpPort.onUnauthorized 处理；其他错误已在 connectInternal 中排入下一轮指数退避
      })
    }, safeDelayMs)
  }

  const scheduleBackoffReconnect = (epoch: number) => {
    if (!options.sessionEpoch.isCurrent(epoch) || stopReconnectForEpoch) {
      return
    }
    const delayMs = computeWsReconnectBackoffMs(reconnectAttempt)
    reconnectAttempt += 1
    scheduleReconnect(epoch, delayMs)
  }

  const startSingleFlightConnect = async (epoch: number): Promise<void> => {
    options.sessionEpoch.assertCurrent(epoch, 'tauriWs.connect')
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

  const ensureEventListeners = async (): Promise<void> => {
    if (listenersReadyPromise) {
      return await listenersReadyPromise
    }
    const init = (async () => {
      await bridge.listen<NativeStateEvent>('v2-ws-state', ({ payload }) => {
        if (payload.epoch !== activeEpoch || !options.sessionEpoch.isCurrent(payload.epoch)) {
          return
        }
        if (payload.state === 'READY') {
          readyReceivedOnCurrentConn = true
          consecutiveAuthFailures = 0
          reconnectAttempt = 0
          clearTimer()
        }
        if (
          payload.state === 'DISCONNECTED' &&
          (reconnectTimer !== null || (inFlightConnect && inFlightConnect.epoch === payload.epoch))
        ) {
          return
        }
        updateState(payload.state, payload.epoch)
      })

      await bridge.listen<NativeFrameEvent>('v2-ws-frame', ({ payload }) => {
        if (payload.epoch !== activeEpoch || !options.sessionEpoch.isCurrent(payload.epoch)) {
          return
        }
        const frame = payload.frame
        if (frame.type === 'ws.ready') {
          readyReceivedOnCurrentConn = true
          consecutiveAuthFailures = 0
          reconnectAttempt = 0
          clearTimer()
        } else if (frame.type === 'ws.error') {
          const errPayload = frame.payload as WsErrorPayload
          if (errPayload?.code === 'WS_AUTH_FAILED') {
            authFailedOnCurrentConn = true
          }
        } else if (frame.type === 'ws.reconnect') {
          const reconnectPayload = frame.payload as WsReconnectPayload
          const action = classifyWsReconnectAction(reconnectPayload?.reason ?? '')
          if (action === 'RECONNECT') {
            scheduleReconnect(payload.epoch, computeWsDrainDelayMs(reconnectPayload.retryAfterMs))
            void bridge.invoke('v2_ws_disconnect', { sessionEpoch: payload.epoch }).catch(() => {})
          } else {
            stopReconnectForEpoch = true
            clearTimer()
            updateState('DISCONNECTED', payload.epoch)
            void bridge.invoke('v2_ws_disconnect', { sessionEpoch: payload.epoch }).catch(() => {})
            if (action === 'STOP_AND_CLEAR_SESSION') {
              void options.onSessionRevoked?.(reconnectPayload.reason, payload.epoch)
            }
          }
        }

        for (const listener of frameListeners) {
          listener(frame, payload.epoch)
        }
      })

      await bridge.listen<NativeClosedEvent>('v2-ws-closed', ({ payload }) => {
        if (payload.epoch !== activeEpoch || !options.sessionEpoch.isCurrent(payload.epoch)) {
          return
        }
        if (
          stopReconnectForEpoch ||
          reconnectTimer !== null ||
          (inFlightConnect && inFlightConnect.epoch === payload.epoch)
        ) {
          return
        }
        const isAuthFailure =
          authFailedOnCurrentConn || (!readyReceivedOnCurrentConn && payload.code === WS_POLICY_VIOLATION_CLOSE_CODE)
        if (isAuthFailure) {
          if (shouldRetryWsAuthFailure(consecutiveAuthFailures)) {
            consecutiveAuthFailures += 1
            scheduleReconnect(payload.epoch, backoffMs(consecutiveAuthFailures))
          } else {
            stopReconnectForEpoch = true
            clearTimer()
            updateState('DISCONNECTED', payload.epoch)
          }
        } else {
          scheduleBackoffReconnect(payload.epoch)
        }
      })
    })()

    listenersReadyPromise = init
    try {
      await init
    } catch (error) {
      if (listenersReadyPromise === init) {
        listenersReadyPromise = null
      }
      throw error
    }
  }

  const connectInternal = async (epoch: number): Promise<void> => {
    options.sessionEpoch.assertCurrent(epoch, 'tauriWs.connect')
    const attemptSeq = ++connectSeq
    clearTimer()
    await ensureEventListeners()
    if (attemptSeq !== connectSeq || stopReconnectForEpoch || !options.sessionEpoch.isCurrent(epoch)) {
      return
    }

    activeEpoch = epoch
    authFailedOnCurrentConn = false
    readyReceivedOnCurrentConn = false
    updateState('CONNECTING', epoch)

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
      clearTimer()
      if (error instanceof SessionEpochStaleError || !options.sessionEpoch.isCurrent(epoch)) {
        return
      }
      if (error instanceof V2HttpError && error.status === 401) {
        stopReconnectForEpoch = true
        updateState('DISCONNECTED', epoch)
        throw error
      }
      if (!stopReconnectForEpoch) {
        scheduleBackoffReconnect(epoch)
      } else {
        updateState('DISCONNECTED', epoch)
      }
      throw error
    }

    options.sessionEpoch.assertCurrent(epoch, 'tauriWs.connect.afterTicket')
    if (attemptSeq !== connectSeq || stopReconnectForEpoch) {
      return
    }
    clearTimer()
    try {
      await bridge.invoke<void>('v2_ws_connect', {
        input: {
          wsUrl: resolveWsUrl(),
          ticket,
          sessionEpoch: epoch
        }
      })
      if (attemptSeq !== connectSeq || stopReconnectForEpoch) {
        void bridge.invoke('v2_ws_disconnect', { sessionEpoch: epoch }).catch(() => {})
      }
    } catch (error) {
      if (attemptSeq !== connectSeq) {
        return
      }
      clearTimer()
      const normalized = normalizeNativeError(error, epoch, options.sessionEpoch.current)
      if (normalized instanceof SessionEpochStaleError || !options.sessionEpoch.isCurrent(epoch)) {
        throw normalized
      }
      authFailedOnCurrentConn = false
      readyReceivedOnCurrentConn = false
      if (!stopReconnectForEpoch) {
        scheduleBackoffReconnect(epoch)
      } else {
        updateState('DISCONNECTED', epoch)
      }
      throw normalized
    }
  }

  // 切号或登出时同步中止所有定时器与原生连接（携带旧 epoch，避免误断新 epoch 连接）
  options.sessionEpoch.onChange((newEpoch) => {
    const prevEpoch = activeEpoch
    connectSeq += 1
    inFlightConnect = null
    clearTimer()
    stopReconnectForEpoch = true
    activeEpoch = null
    consecutiveAuthFailures = 0
    reconnectAttempt = 0
    authFailedOnCurrentConn = false
    readyReceivedOnCurrentConn = false
    updateState('DISCONNECTED', newEpoch)
    if (prevEpoch !== null) {
      void bridge.invoke('v2_ws_disconnect', { sessionEpoch: prevEpoch }).catch(() => {})
    }
  })

  return {
    getState(): WsState {
      return state
    },

    async connect(sessionEpoch: number): Promise<void> {
      options.sessionEpoch.assertCurrent(sessionEpoch, 'tauriWs.connect')
      if (inFlightConnect && inFlightConnect.epoch === sessionEpoch) {
        return await inFlightConnect.promise
      }
      if (activeEpoch === sessionEpoch && (state === 'READY' || state === 'AUTHENTICATING')) {
        return
      }
      clearTimer()
      stopReconnectForEpoch = false
      consecutiveAuthFailures = 0
      reconnectAttempt = 0
      await startSingleFlightConnect(sessionEpoch)
    },

    async disconnect(): Promise<void> {
      connectSeq += 1
      inFlightConnect = null
      clearTimer()
      stopReconnectForEpoch = true
      const epoch = activeEpoch ?? options.sessionEpoch.current
      activeEpoch = null
      consecutiveAuthFailures = 0
      reconnectAttempt = 0
      authFailedOnCurrentConn = false
      readyReceivedOnCurrentConn = false
      updateState('DISCONNECTED', epoch)
      await bridge.invoke('v2_ws_disconnect', { sessionEpoch: epoch }).catch(() => {})
    },

    async send(type: V2WsFrameType, payload: unknown, requestId?: string): Promise<void> {
      const epoch = activeEpoch ?? options.sessionEpoch.current
      options.sessionEpoch.assertCurrent(epoch, 'tauriWs.send')
      const frame: V2WsFrame = {
        v: 2,
        type,
        ...(requestId ? { requestId } : {}),
        payload
      }
      try {
        await bridge.invoke('v2_ws_send', {
          frameJson: JSON.stringify(frame),
          sessionEpoch: epoch
        })
      } catch (error) {
        throw normalizeNativeError(error, epoch, options.sessionEpoch.current)
      }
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
