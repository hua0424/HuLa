import { describe, expect, it, vi } from 'vitest'
import { SessionEpochStaleError } from '@/v2/platform/contracts/http'
import { SessionEpochController } from '@/v2/platform/sessionEpoch'

describe('v2/platform/sessionEpoch', () => {
  it('increments monotonically and synchronously aborts previous epoch signal on bump', () => {
    const controller = new SessionEpochController()
    expect(controller.current).toBe(0)

    const epoch0Signal = controller.signal
    let observedCurrentInsideAbort = -1
    const onAbort = vi.fn(() => {
      observedCurrentInsideAbort = controller.current
    })
    epoch0Signal.addEventListener('abort', onAbort)

    const onChange = vi.fn()
    const unsubscribe = controller.onChange(onChange)

    const nextEpoch = controller.bump('switch_account')
    expect(nextEpoch).toBe(1)
    expect(controller.current).toBe(1)
    expect(epoch0Signal.aborted).toBe(true)
    expect(epoch0Signal.reason).toBeInstanceOf(SessionEpochStaleError)
    expect(onAbort).toHaveBeenCalledTimes(1)
    expect(observedCurrentInsideAbort).toBe(1)
    expect(controller.signal.aborted).toBe(false)
    expect(onChange).toHaveBeenCalledWith(1, 'switch_account')

    expect(controller.isCurrent(0)).toBe(false)
    expect(controller.isCurrent(1)).toBe(true)
    expect(() => controller.assertCurrent(0, 'stale_write')).toThrow(SessionEpochStaleError)
    expect(() => controller.assertCurrent(1)).not.toThrow()

    unsubscribe()
    controller.bump('logout')
    expect(onChange).toHaveBeenCalledTimes(1)
  })

  it('aborts scoped signals on epoch bump, external abort, or stale capture', () => {
    const controller = new SessionEpochController()
    const epoch1 = controller.bump('login')

    const external = new AbortController()
    const scopedA = controller.createScopedSignal(epoch1, external.signal)
    expect(scopedA.aborted).toBe(false)

    external.abort('user_cancelled')
    expect(scopedA.aborted).toBe(true)
    expect(scopedA.reason).toBe('user_cancelled')

    const scopedB = controller.createScopedSignal(epoch1)
    controller.bump('switch')
    expect(scopedB.aborted).toBe(true)
    expect(scopedB.reason).toBeInstanceOf(SessionEpochStaleError)

    const alreadyStale = controller.createScopedSignal(epoch1)
    expect(alreadyStale.aborted).toBe(true)
    expect(alreadyStale.reason).toBeInstanceOf(SessionEpochStaleError)
  })

  it('syncAuthoritative jumps atomically without rolling back', () => {
    const controller = new SessionEpochController()
    const onChange = vi.fn()
    controller.onChange(onChange)

    const sig0 = controller.signal
    expect(controller.syncAuthoritative(5, 'rust_activate')).toBe(5)
    expect(controller.current).toBe(5)
    expect(sig0.aborted).toBe(true)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith(5, 'rust_activate')

    // 传入小于等于当前代次的值永不回退也不触发多余通知
    expect(controller.syncAuthoritative(3, 'stale_sync')).toBe(5)
    expect(controller.syncAuthoritative(5, 'same_sync')).toBe(5)
    expect(controller.current).toBe(5)
    expect(onChange).toHaveBeenCalledTimes(1)
  })
})
