import type { HttpPort } from '@/platform/contracts/http'
import type { V2WsFrame, WsPort, WsState } from '@/platform/contracts/ws'
import { defaultNativeBridge, type NativeBridge, normalizeNativeError } from '@/platform/native/tauriInvoke'
import type { SessionEpochController } from '@/platform/sessionEpoch'
import { createManagedWsPort, type ManagedWsTransportCallbacks } from '@/platform/shared/createManagedWsPort'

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

/**
 * 原生端（Windows / Android）WsPort：
 * - 复用共享 createManagedWsPort 状态机（含退避重连、认证重试、优雅排水、online/visibilitychange 唤醒）；
 * - 通过 HttpPort 申请 30s 一次性 ticket，交由 Rust `v2_ws`（tokio-tungstenite）建连与保活。
 */
export function createTauriWsPort(options: CreateTauriWsPortOptions): WsPort {
  const bridge = options.bridge ?? defaultNativeBridge
  const resolveWsUrl = () => (typeof options.wsUrl === 'function' ? options.wsUrl() : options.wsUrl)

  let listenersReadyPromise: Promise<void> | null = null

  const ensureEventListeners = async (callbacks: ManagedWsTransportCallbacks): Promise<void> => {
    if (listenersReadyPromise) {
      return await listenersReadyPromise
    }
    const init = (async () => {
      await bridge.listen<NativeStateEvent>('v2-ws-state', ({ payload }) => {
        callbacks.onState(payload.state, payload.epoch)
      })
      await bridge.listen<NativeFrameEvent>('v2-ws-frame', ({ payload }) => {
        callbacks.onFrame(payload.frame, payload.epoch)
      })
      await bridge.listen<NativeClosedEvent>('v2-ws-closed', ({ payload }) => {
        callbacks.onClosed({ code: payload.code, reason: payload.reason }, payload.epoch)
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

  return createManagedWsPort({
    contextName: 'tauriWs',
    http: options.http,
    sessionEpoch: options.sessionEpoch,
    onSessionRevoked: options.onSessionRevoked,
    authRetryBackoffMs: options.authRetryBackoffMs,
    transport: {
      prepare(callbacks) {
        return ensureEventListeners(callbacks)
      },

      async open({ ticket, epoch }) {
        await bridge.invoke<void>('v2_ws_connect', {
          input: {
            wsUrl: resolveWsUrl(),
            ticket,
            sessionEpoch: epoch
          }
        })
      },

      async close({ epoch }) {
        await bridge.invoke('v2_ws_disconnect', { sessionEpoch: epoch })
      },

      async send(frameJson: string, epoch: number): Promise<void> {
        await bridge.invoke('v2_ws_send', {
          frameJson,
          sessionEpoch: epoch
        })
      },

      isConnectionActive(currentState: WsState): boolean {
        return currentState === 'READY' || currentState === 'AUTHENTICATING'
      },

      normalizeOpenError(error: unknown, epoch: number): Error {
        return normalizeNativeError(error, epoch, options.sessionEpoch.current)
      },

      normalizeSendError(error: unknown, epoch: number): Error {
        return normalizeNativeError(error, epoch, options.sessionEpoch.current)
      }
    }
  })
}
