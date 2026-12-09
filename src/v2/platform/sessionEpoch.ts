import { SessionEpochStaleError } from '@/v2/platform/contracts/http'

export type SessionEpochListener = (epoch: number, reason?: string) => void

/**
 * 单调递增会话代次控制器：
 * 切号、登出或会话失效时同步 bump()，立即 abort 旧 epoch 的所有在途信号并递增代次，
 * 防止慢速 HTTP/WS/Storage 回调串写入新账号上下文。
 */
export class SessionEpochController {
  private _epoch = 0
  private _controller = new AbortController()
  private readonly listeners = new Set<SessionEpochListener>()

  get current(): number {
    return this._epoch
  }

  get signal(): AbortSignal {
    return this._controller.signal
  }

  bump(reason = 'session_changed'): number {
    return this.syncAuthoritative(this._epoch + 1, reason)
  }

  /**
   * 使用权威源（如 Rust V2SessionManager）返回的会话代次做单调递增同步：
   * - 永不回退（若 nextEpoch <= current 则直接返回 current）
   * - 一步原子跳转并只触发一次 abort 与一次监听通知，消除 TS / Rust epoch 漂移。
   */
  syncAuthoritative(nextEpoch: number, reason = 'authoritative_sync'): number {
    if (!Number.isInteger(nextEpoch) || nextEpoch < 0) {
      throw new Error(`Invalid authoritative session epoch: ${String(nextEpoch)}`)
    }
    if (nextEpoch <= this._epoch) {
      return this._epoch
    }
    const previousEpoch = this._epoch
    const previousController = this._controller
    this._epoch = nextEpoch
    this._controller = new AbortController()
    // 先切新代次再同步中止旧信号，确保 abort 回调中读到的 current 已是新代次
    previousController.abort(new SessionEpochStaleError(previousEpoch, this._epoch, reason))

    for (const listener of this.listeners) {
      listener(this._epoch, reason)
    }
    return this._epoch
  }

  isCurrent(capturedEpoch: number): boolean {
    return capturedEpoch === this._epoch
  }

  assertCurrent(capturedEpoch: number, context?: string): void {
    if (!this.isCurrent(capturedEpoch)) {
      throw new SessionEpochStaleError(capturedEpoch, this._epoch, context)
    }
  }

  /**
   * 构造同时绑定指定 epoch 与可选外部 signal 的派生 AbortSignal。
   * 若捕获代次已过时，返回已立即中止的 signal。
   */
  createScopedSignal(capturedEpoch: number, externalSignal?: AbortSignal): AbortSignal {
    const scoped = new AbortController()
    if (!this.isCurrent(capturedEpoch)) {
      scoped.abort(new SessionEpochStaleError(capturedEpoch, this._epoch, 'stale_before_start'))
      return scoped.signal
    }
    if (externalSignal?.aborted) {
      scoped.abort(externalSignal.reason)
      return scoped.signal
    }

    const epochSignal = this._controller.signal
    const onEpochAbort = () => {
      cleanup()
      scoped.abort(epochSignal.reason ?? new SessionEpochStaleError(capturedEpoch, this._epoch))
    }
    const onExternalAbort = () => {
      cleanup()
      scoped.abort(externalSignal?.reason)
    }
    const cleanup = () => {
      epochSignal.removeEventListener('abort', onEpochAbort)
      externalSignal?.removeEventListener('abort', onExternalAbort)
    }

    epochSignal.addEventListener('abort', onEpochAbort, { once: true })
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true })
    return scoped.signal
  }

  onChange(listener: SessionEpochListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
}
