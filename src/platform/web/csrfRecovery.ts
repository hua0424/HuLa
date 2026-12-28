import { canRetryAfterCsrfRefresh, SessionEpochStaleError, V2HttpError } from '@/platform/contracts/http'
import type { SessionEpochController } from '@/platform/sessionEpoch'

export interface CsrfSessionSnapshot {
  accountId: string
  sessionId: string
  csrfToken: string | null
}

export interface RecoverCsrfAndRetryParams<T> {
  error: V2HttpError
  capturedEpoch: number
  sessionEpoch: SessionEpochController
  originalSnapshot: CsrfSessionSnapshot | null
  signal?: AbortSignal
  refreshCsrfSession: (capturedEpoch: number, signal?: AbortSignal) => Promise<CsrfSessionSnapshot | null>
  onCsrfRecoveryMismatch?: (reason: 'mismatch' | 'expired', epoch: number) => void | Promise<void>
  onUnauthorized?: (err: V2HttpError, epoch: number) => void
  retryWithToken: (csrfToken: string) => Promise<T>
  contextPrefix: string
  createAbortError?: () => Error
}

/**
 * PR #549 共享 403 CSRF_INVALID 单次恢复守卫（webHttpPort & webFilePort 共用）：
 * 1) 仅当错误码精确为 `CSRF_INVALID` 时调用 refreshCsrfSession 校准；
 * 2) 仅当返回的 accountId、sessionId 与原请求完全一致且 sessionEpoch 未变时单次重试；
 * 3) 5xx/网络瞬断绝不误登出；401 或身份失配按会话失效/切号处理，严禁重放旧写请求。
 */
export async function recoverCsrfAndRetry<T>(params: RecoverCsrfAndRetryParams<T>): Promise<T> {
  const {
    error,
    capturedEpoch,
    sessionEpoch,
    originalSnapshot,
    signal,
    refreshCsrfSession,
    onCsrfRecoveryMismatch,
    onUnauthorized,
    retryWithToken,
    contextPrefix,
    createAbortError
  } = params

  if (!sessionEpoch.isCurrent(capturedEpoch)) {
    throw new SessionEpochStaleError(capturedEpoch, sessionEpoch.current, `${contextPrefix}.csrfStaleBefore`)
  }
  if (!originalSnapshot) {
    await onCsrfRecoveryMismatch?.('expired', capturedEpoch)
    throw error
  }

  const refreshSignal = sessionEpoch.createScopedSignal(capturedEpoch, signal)
  let refreshed: CsrfSessionSnapshot | null = null
  try {
    refreshed = await refreshCsrfSession(capturedEpoch, refreshSignal)
  } catch (refreshErr) {
    if (!sessionEpoch.isCurrent(capturedEpoch) || refreshErr instanceof SessionEpochStaleError) {
      throw new SessionEpochStaleError(capturedEpoch, sessionEpoch.current, `${contextPrefix}.csrfRefreshStale`)
    }
    if (signal?.aborted && createAbortError) {
      throw createAbortError()
    }
    if (refreshErr instanceof V2HttpError && refreshErr.status === 401) {
      onUnauthorized?.(refreshErr, capturedEpoch)
      await onCsrfRecoveryMismatch?.('expired', capturedEpoch)
      throw refreshErr
    }
    throw refreshErr
  }

  if (!sessionEpoch.isCurrent(capturedEpoch)) {
    throw new SessionEpochStaleError(capturedEpoch, sessionEpoch.current, `${contextPrefix}.csrfAfterRefresh`)
  }
  if (signal?.aborted && createAbortError) {
    throw createAbortError()
  }

  const allowed = canRetryAfterCsrfRefresh({
    originalAccountId: originalSnapshot.accountId,
    originalSessionId: originalSnapshot.sessionId,
    capturedEpoch,
    currentEpoch: sessionEpoch.current,
    refreshedAccountId: refreshed?.accountId,
    refreshedSessionId: refreshed?.sessionId,
    refreshedCsrfToken: refreshed?.csrfToken
  })

  if (!allowed || !refreshed?.csrfToken) {
    await onCsrfRecoveryMismatch?.(refreshed ? 'mismatch' : 'expired', capturedEpoch)
    throw error
  }

  try {
    return await retryWithToken(refreshed.csrfToken)
  } catch (retryErr) {
    if (retryErr instanceof V2HttpError && retryErr.status === 401 && sessionEpoch.isCurrent(capturedEpoch)) {
      onUnauthorized?.(retryErr, capturedEpoch)
    }
    throw retryErr
  }
}
