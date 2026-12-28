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
import type { SessionEpochController } from '@/platform/sessionEpoch'

export interface ManagedWsTransportCallbacks {
  isAttemptActive(attemptSeq: number, epoch: number): boolean
  onState(next: WsState, epoch: number): void
  onFrame(frame: V2WsFrame, epoch: number): void
  onAuthTimeout(epoch: number): void
  onClosed(event: { code?: number | null; reason?: string | null }, epoch: number): void
}

export interface ManagedWsTransport {
  prepare?(callbacks: ManagedWsTransportCallbacks): Promise<void>
  open(params: {
    ticket: string
    epoch: number
    attemptSeq: number
    callbacks: ManagedWsTransportCallbacks
  }): Promise<void>
  close(params: { epoch: number; code?: number; reason?: string }): void | Promise<void>
  send(frameJson: string, epoch: number, currentState: WsState): Promise<void>
  isConnectionActive?(state: WsState): boolean
  normalizeOpenError?(error: unknown, epoch: number): Error
  normalizeSendError?(error: unknown, epoch: number): Error
}

export interface CreateManagedWsPortOptions {
  contextName: string
  http: HttpPort
  sessionEpoch: SessionEpochController
  transport: ManagedWsTransport
  onSessionRevoked?: (reason: string, epoch: number) => void | Promise<void>
  authRetryBackoffMs?: (attempt: number) => number
}

const DEFAULT_AUTH_BACKOFF = (attempt: number) => Math.min(1_000 * attempt, 3_000)
const DEFAULT_RECONNECT_DELAY_MS = 1_000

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

/**
 * 双端（Web / Tauri Native）共享 WS 连接、鉴权退避、优雅排水与断网/前后台恢复状态机。
 */
export function createManagedWsPort(options: CreateManagedWsPortOptions): WsPort {
  const backoffMs = options.authRetryBackoffMs ?? DEFAULT_AUTH_BACKOFF
  const ctxPrefix = options.contextName

  let state: WsState = 'DISCONNECTED'
  let activeEpoch: number | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let consecutiveAuthFailures = 0
  let reconnectAttempt = 0
  let readyOnCurrentConn = false
  let authFailedOnCurrentConn = false
  let stopReconnectForEpoch = false
  let networkOffline = isNavigatorOffline()
  let browserListenersAttached = false
  let connectSeq = 0
  let inFlightConnect: { epoch: number; seq: number; transportOpened: boolean; promise: Promise<void> } | null = null

  const frameListeners = new Set<(frame: V2WsFrame, epoch: number) => void>()
  const stateListeners = new Set<(next: WsState, epoch: number) => void>()

  const isOffline = () => networkOffline || isNavigatorOffline()

  const clearReconnectTimer = () => {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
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
    clearReconnectTimer()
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
      clearReconnectTimer()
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
    clearReconnectTimer()
    if (
      (inFlightConnect && inFlightConnect.epoch === epoch) ||
      (options.transport.isConnectionActive
        ? options.transport.isConnectionActive(state)
        : state === 'CONNECTING' || state === 'AUTHENTICATING')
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
    clearReconnectTimer()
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
    clearReconnectTimer()
    setState('DISCONNECTED', epoch)
  }

  const callbacks: ManagedWsTransportCallbacks = {
    isAttemptActive(attemptSeq: number, epoch: number): boolean {
      return attemptSeq === connectSeq && activeEpoch === epoch && options.sessionEpoch.isCurrent(epoch)
    },

    onState(next: WsState, epoch: number): void {
      if (epoch !== activeEpoch || !options.sessionEpoch.isCurrent(epoch)) {
        return
      }
      if (next === 'READY') {
        readyOnCurrentConn = true
        consecutiveAuthFailures = 0
        reconnectAttempt = 0
        clearReconnectTimer()
      }
      const isPreOpenInFlight =
        inFlightConnect !== null && inFlightConnect.epoch === epoch && !inFlightConnect.transportOpened
      if (next === 'DISCONNECTED' && (reconnectTimer !== null || isPreOpenInFlight)) {
        return
      }
      setState(next, epoch)
    },

    onFrame(frame: V2WsFrame, epoch: number): void {
      if (epoch !== activeEpoch || !options.sessionEpoch.isCurrent(epoch)) {
        return
      }
      if (frame.type === 'ws.ready') {
        readyOnCurrentConn = true
        consecutiveAuthFailures = 0
        reconnectAttempt = 0
        clearReconnectTimer()
        setState('READY', epoch)
      } else if (frame.type === 'ws.error') {
        const errPayload = frame.payload as WsErrorPayload
        if (errPayload?.code === 'WS_AUTH_FAILED') {
          authFailedOnCurrentConn = true
        }
      } else if (frame.type === 'ws.reconnect') {
        const payload = (frame.payload ?? {}) as WsReconnectPayload
        const action = classifyWsReconnectAction(payload.reason ?? '')
        if (action === 'RECONNECT') {
          scheduleReconnect(epoch, computeWsDrainDelayMs(payload.retryAfterMs))
          void Promise.resolve(options.transport.close({ epoch, code: 1000, reason: 'server_draining' })).catch(
            () => {}
          )
        } else {
          stopReconnectPermanently(epoch)
          void Promise.resolve(
            options.transport.close({ epoch, code: 1000, reason: payload.reason || 'reconnect_stopped' })
          ).catch(() => {})
          if (action === 'STOP_AND_CLEAR_SESSION') {
            void options.onSessionRevoked?.(payload.reason, epoch)
          }
        }
      }

      for (const listener of frameListeners) {
        listener(frame, epoch)
      }
    },

    onAuthTimeout(epoch: number): void {
      if (epoch !== activeEpoch || !options.sessionEpoch.isCurrent(epoch)) {
        return
      }
      authFailedOnCurrentConn = true
    },

    onClosed(event: { code?: number | null; reason?: string | null }, epoch: number): void {
      if (epoch !== activeEpoch || !options.sessionEpoch.isCurrent(epoch)) {
        return
      }
      const isPreOpenInFlight =
        inFlightConnect !== null && inFlightConnect.epoch === epoch && !inFlightConnect.transportOpened
      if (stopReconnectForEpoch || reconnectTimer !== null || isPreOpenInFlight) {
        return
      }

      const isAuthFailure =
        authFailedOnCurrentConn || (!readyOnCurrentConn && event?.code === WS_POLICY_VIOLATION_CLOSE_CODE)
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

  const startSingleFlightConnect = async (epoch: number): Promise<void> => {
    options.sessionEpoch.assertCurrent(epoch, `${ctxPrefix}.connect`)
    if (inFlightConnect && inFlightConnect.epoch === epoch) {
      return await inFlightConnect.promise
    }
    const tracker: { epoch: number; seq: number; transportOpened: boolean; promise: Promise<void> } = {
      epoch,
      seq: connectSeq + 1,
      transportOpened: false,
      promise: Promise.resolve()
    }
    inFlightConnect = tracker
    const pending = connectInternal(epoch, tracker)
    tracker.promise = pending
    try {
      await pending
    } finally {
      if (inFlightConnect === tracker) {
        inFlightConnect = null
      }
    }
  }

  const connectInternal = async (
    epoch: number,
    tracker: { epoch: number; seq: number; transportOpened: boolean; promise: Promise<void> }
  ): Promise<void> => {
    options.sessionEpoch.assertCurrent(epoch, `${ctxPrefix}.connect`)
    const attemptSeq = ++connectSeq
    tracker.seq = attemptSeq
    clearReconnectTimer()
    if (options.transport.prepare) {
      await options.transport.prepare(callbacks)
      if (attemptSeq !== connectSeq || stopReconnectForEpoch || !options.sessionEpoch.isCurrent(epoch)) {
        return
      }
    }

    activeEpoch = epoch
    readyOnCurrentConn = false
    authFailedOnCurrentConn = false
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
      clearReconnectTimer()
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

    options.sessionEpoch.assertCurrent(epoch, `${ctxPrefix}.connect.afterTicket`)
    if (attemptSeq !== connectSeq || stopReconnectForEpoch) {
      return
    }
    clearReconnectTimer()

    try {
      tracker.transportOpened = true
      await options.transport.open({ ticket, epoch, attemptSeq, callbacks })
      if (attemptSeq !== connectSeq || stopReconnectForEpoch) {
        void Promise.resolve(options.transport.close({ epoch, code: 1000, reason: 'stale_connect' })).catch(() => {})
      }
    } catch (error) {
      if (attemptSeq !== connectSeq) {
        return
      }
      clearReconnectTimer()
      const normalized = options.transport.normalizeOpenError
        ? options.transport.normalizeOpenError(error, epoch)
        : error
      if (normalized instanceof SessionEpochStaleError || !options.sessionEpoch.isCurrent(epoch)) {
        throw normalized
      }
      authFailedOnCurrentConn = false
      readyOnCurrentConn = false
      if (!stopReconnectForEpoch) {
        scheduleBackoffReconnect(epoch)
      } else {
        setState('DISCONNECTED', epoch)
      }
      throw normalized
    }
  }

  options.sessionEpoch.onChange((newEpoch) => {
    const prevEpoch = activeEpoch
    connectSeq += 1
    inFlightConnect = null
    clearReconnectTimer()
    stopReconnectForEpoch = true
    detachBrowserListeners()
    activeEpoch = null
    consecutiveAuthFailures = 0
    reconnectAttempt = 0
    authFailedOnCurrentConn = false
    readyOnCurrentConn = false
    setState('DISCONNECTED', newEpoch)
    if (prevEpoch !== null) {
      void Promise.resolve(
        options.transport.close({ epoch: prevEpoch, code: 1000, reason: 'session_epoch_changed' })
      ).catch(() => {})
    }
  })

  return {
    getState(): WsState {
      return state
    },

    async connect(sessionEpoch: number): Promise<void> {
      options.sessionEpoch.assertCurrent(sessionEpoch, `${ctxPrefix}.connect`)
      if (inFlightConnect && inFlightConnect.epoch === sessionEpoch) {
        return await inFlightConnect.promise
      }
      const alreadyActive = options.transport.isConnectionActive
        ? options.transport.isConnectionActive(state)
        : state === 'READY' || state === 'AUTHENTICATING'
      if (activeEpoch === sessionEpoch && alreadyActive) {
        return
      }
      clearReconnectTimer()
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
      clearReconnectTimer()
      stopReconnectForEpoch = true
      detachBrowserListeners()
      const epoch = activeEpoch ?? options.sessionEpoch.current
      activeEpoch = null
      consecutiveAuthFailures = 0
      reconnectAttempt = 0
      authFailedOnCurrentConn = false
      readyOnCurrentConn = false
      setState('DISCONNECTED', epoch)
      await Promise.resolve(options.transport.close({ epoch, code: 1000, reason })).catch(() => {})
    },

    async send(type: V2WsFrameType, payload: unknown, requestId?: string): Promise<void> {
      const epoch = activeEpoch ?? options.sessionEpoch.current
      options.sessionEpoch.assertCurrent(epoch, `${ctxPrefix}.send`)
      const frame: V2WsFrame = {
        v: 2,
        type,
        ...(requestId ? { requestId } : {}),
        payload
      }
      try {
        await options.transport.send(JSON.stringify(frame), epoch, state)
      } catch (error) {
        throw options.transport.normalizeSendError ? options.transport.normalizeSendError(error, epoch) : error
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
