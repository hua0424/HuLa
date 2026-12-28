import { SessionEpochStaleError, V2HttpError } from '@/platform/contracts/http'
export { generateRequestId, parseV2ErrorBody } from '@/platform/shared/httpUtils'

export interface NativeBridge {
  invoke<T>(command: string, args?: Record<string, unknown>): Promise<T>
  listen<T>(event: string, handler: (event: { payload: T }) => void): Promise<() => void>
}

export const defaultNativeBridge: NativeBridge = {
  async invoke<T>(): Promise<T> {
    throw new Error('Native Tauri invoke is excluded from web builds')
  },
  async listen(): Promise<() => void> {
    throw new Error('Native Tauri event listener is excluded from web builds')
  }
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
