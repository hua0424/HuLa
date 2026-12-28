import { invoke as tauriInvoke } from '@tauri-apps/api/core'
import { listen as tauriListen, type UnlistenFn } from '@tauri-apps/api/event'
import { SessionEpochStaleError, V2HttpError } from '@/platform/contracts/http'
export { generateRequestId, parseV2ErrorBody } from '@/platform/shared/httpUtils'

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
