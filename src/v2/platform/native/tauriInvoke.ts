import { invoke as tauriInvoke } from '@tauri-apps/api/core'
import { listen as tauriListen, type UnlistenFn } from '@tauri-apps/api/event'
import { SessionEpochStaleError, V2HttpError } from '@/v2/platform/contracts/http'

export interface NativeBridge {
  invoke<T>(command: string, args?: Record<string, unknown>): Promise<T>
  listen<T>(event: string, handler: (event: { payload: T }) => void): Promise<UnlistenFn>
}

export const defaultNativeBridge: NativeBridge = {
  invoke: <T>(command: string, args?: Record<string, unknown>) => tauriInvoke<T>(command, args),
  listen: <T>(event: string, handler: (event: { payload: T }) => void) => tauriListen<T>(event, handler)
}

export function normalizeNativeError(error: unknown, capturedEpoch: number, currentEpoch: number): Error {
  if (error instanceof SessionEpochStaleError || error instanceof V2HttpError) {
    return error
  }
  const message = error instanceof Error ? error.message : String(error)
  if (message.includes('SESSION_EPOCH_STALE')) {
    return new SessionEpochStaleError(capturedEpoch, currentEpoch, message)
  }
  return error instanceof Error ? error : new Error(message)
}

export function parseV2ErrorBody(status: number, bodyText: string, fallbackRequestId: string): V2HttpError {
  try {
    const parsed = JSON.parse(bodyText) as {
      requestId?: string
      error?: { code?: string; message?: string }
    }
    if (parsed && typeof parsed === 'object' && parsed.error) {
      return new V2HttpError(
        status,
        parsed.error.code || `HTTP_${status}`,
        parsed.error.message || `HTTP ${status}`,
        parsed.requestId || fallbackRequestId
      )
    }
  } catch {
    // 非 JSON 错误体直接回退为通用错误码
  }
  return new V2HttpError(status, `HTTP_${status}`, bodyText || `HTTP ${status}`, fallbackRequestId)
}

export function generateRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `req_${Date.now()}_${Math.random().toString(16).slice(2, 10)}`
}
