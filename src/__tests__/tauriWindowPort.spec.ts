import { describe, expect, it, vi } from 'vitest'
import {
  buildLoginWindowUrl,
  createTauriWindowPort,
  type CreateWindowOptions,
  type ManagedWindowHandle,
  TAURI_WINDOW_CREATE_TIMEOUT_MS,
  type TauriWindowAdapter,
  waitForWindowCreation
} from '@/platform/native/tauriWindowPort'
import { createPlatformContext } from '@/platform/runtime'

function createFakeAdapter(initialLabels: string[] = []) {
  const handles = new Map<string, ManagedWindowHandle & { closed: boolean; destroyed: boolean; focused: boolean }>()
  const created: Array<{ label: string; options: CreateWindowOptions }> = []

  const makeHandle = (label: string) => {
    const handle = {
      closed: false,
      destroyed: false,
      focused: false,
      show: vi.fn(async () => {}),
      unminimize: vi.fn(async () => {}),
      setFocus: vi.fn(async () => {
        handle.focused = true
      }),
      close: vi.fn(async () => {
        handle.closed = true
        handles.delete(label)
      }),
      destroy: vi.fn(async () => {
        handle.destroyed = true
        handles.delete(label)
      })
    }
    return handle
  }

  for (const label of initialLabels) {
    handles.set(label, makeHandle(label))
  }

  const emitLogout = vi.fn(async () => {})
  const adapter: TauriWindowAdapter = {
    getByLabel: vi.fn(async (label: string) => handles.get(label) ?? null),
    create: vi.fn(async (label: string, options: CreateWindowOptions) => {
      created.push({ label, options })
      const handle = makeHandle(label)
      handles.set(label, handle)
      return handle
    }),
    emitLogout
  }

  return { adapter, handles, created, emitLogout }
}

describe('v2/platform/native/tauriWindowPort', () => {
  it('is a safe no-op on Android and Web (H5)', async () => {
    const fake = createFakeAdapter(['login', 'home'])

    for (const runtimePlatform of ['tauri-android', 'web'] as const) {
      const port = createTauriWindowPort(createPlatformContext(runtimePlatform), fake.adapter)
      await port.openHomeAndCloseLogin()
      await port.openLoginAndCloseHome({ code: 'AUTH_EXPIRED', message: '登录已过期', level: 'warning' })
    }

    expect(fake.adapter.getByLabel).not.toHaveBeenCalled()
    expect(fake.adapter.create).not.toHaveBeenCalled()
    expect(fake.emitLogout).not.toHaveBeenCalled()
    expect(Array.from(fake.handles.keys()).sort()).toEqual(['home', 'login'])
  })

  it('opens home and closes login strictly mutually-exclusively on Windows', async () => {
    const fake = createFakeAdapter(['login'])
    const port = createTauriWindowPort(createPlatformContext('tauri-windows'), fake.adapter)

    await port.openHomeAndCloseLogin()

    expect(fake.created).toHaveLength(1)
    expect(fake.created[0].label).toBe('home')
    expect(fake.created[0].options.url).toBe('/v2/chat')
    expect(fake.handles.has('home')).toBe(true)
    expect(fake.handles.has('login')).toBe(false)
  })

  it('opens login with notice query and destroys home on Windows logout', async () => {
    const fake = createFakeAdapter(['home'])
    const port = createTauriWindowPort(createPlatformContext('tauri-windows'), fake.adapter)

    await port.openLoginAndCloseHome({
      code: 'SESSION_REVOKED',
      message: '账号已在其他设备退出',
      level: 'warning'
    })

    expect(fake.created).toHaveLength(1)
    expect(fake.created[0].label).toBe('login')
    expect(fake.created[0].options.url).toBe(
      buildLoginWindowUrl({
        code: 'SESSION_REVOKED',
        message: '账号已在其他设备退出',
        level: 'warning'
      })
    )
    expect(fake.handles.has('login')).toBe(true)
    expect(fake.handles.has('home')).toBe(false)
    expect(fake.emitLogout).toHaveBeenCalledTimes(1)
  })

  it('reuses existing home/login window instead of duplicating it', async () => {
    const fake = createFakeAdapter(['login', 'home'])
    const port = createTauriWindowPort(createPlatformContext('tauri-windows'), fake.adapter)

    await port.openHomeAndCloseLogin()
    expect(fake.adapter.create).not.toHaveBeenCalled()
    expect(fake.handles.has('home')).toBe(true)
    expect(fake.handles.has('login')).toBe(false)
  })

  it('serializes concurrent logouts so login is always created and focused before home is destroyed', async () => {
    const order: string[] = []
    const handles = new Map<string, ManagedWindowHandle>()
    const homeHandle: ManagedWindowHandle = {
      show: vi.fn(async () => {}),
      unminimize: vi.fn(async () => {}),
      setFocus: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
      destroy: vi.fn(async () => {
        order.push('destroy:home')
        handles.delete('home')
      })
    }
    handles.set('home', homeHandle)

    let loginCreateCount = 0
    const adapter: TauriWindowAdapter = {
      getByLabel: vi.fn(async (label: string) => handles.get(label) ?? null),
      create: vi.fn(async (label: string) => {
        loginCreateCount += 1
        await new Promise((r) => setTimeout(r, 10))
        order.push(`create:${label}`)
        const win: ManagedWindowHandle = {
          show: vi.fn(async () => {
            order.push(`show:${label}`)
          }),
          unminimize: vi.fn(async () => {}),
          setFocus: vi.fn(async () => {
            order.push(`focus:${label}`)
          }),
          close: vi.fn(async () => {
            handles.delete(label)
          })
        }
        handles.set(label, win)
        return win
      }),
      emitLogout: vi.fn(async () => {
        order.push('emit:logout')
      })
    }

    const port = createTauriWindowPort(createPlatformContext('tauri-windows'), adapter)
    await Promise.all([
      port.openLoginAndCloseHome({ code: 'AUTH_EXPIRED', message: 'expired 1', level: 'warning' }),
      port.openLoginAndCloseHome({ code: 'AUTH_EXPIRED', message: 'expired 2', level: 'warning' })
    ])

    expect(loginCreateCount).toBe(1)
    expect(handles.has('login')).toBe(true)
    expect(handles.has('home')).toBe(false)
    expect(order.indexOf('focus:login')).toBeLessThan(order.indexOf('emit:logout'))
    expect(order.indexOf('emit:logout')).toBeLessThan(order.indexOf('destroy:home'))
  })

  it('rejects waitForWindowCreation after 15s timeout and cleans up both listeners (including late unlisten)', async () => {
    vi.useFakeTimers()
    try {
      expect(TAURI_WINDOW_CREATE_TIMEOUT_MS).toBe(15_000)

      const unlistenCreated = vi.fn()
      const unlistenError = vi.fn()
      let resolveLateErrorUnlisten!: (fn: () => void) => void

      const win = {
        once: vi.fn((event: string) => {
          if (event === 'tauri://created') {
            return Promise.resolve(unlistenCreated)
          }
          return new Promise<() => void>((resolve) => {
            resolveLateErrorUnlisten = resolve
          })
        })
      }

      const pending = waitForWindowCreation(win, 'home')
      const assertion = expect(pending).rejects.toThrow('Timed out creating window "home" after 15000ms')
      await vi.advanceTimersByTimeAsync(15_000)
      await assertion

      expect(unlistenCreated).toHaveBeenCalledTimes(1)
      expect(unlistenError).not.toHaveBeenCalled()

      resolveLateErrorUnlisten(unlistenError)
      await Promise.resolve()
      expect(unlistenError).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('cleans up listeners on tauri://created and tauri://error', async () => {
    const handlers = new Map<string, (event: { payload?: unknown }) => void>()
    const unlistenCreated = vi.fn()
    const unlistenError = vi.fn()
    const win = {
      once: vi.fn(async (event: string, handler: (event: { payload?: unknown }) => void) => {
        handlers.set(event, handler)
        return event === 'tauri://created' ? unlistenCreated : unlistenError
      })
    }

    const okPromise = waitForWindowCreation(win, 'home', 5_000)
    await Promise.resolve()
    handlers.get('tauri://created')?.({})
    await expect(okPromise).resolves.toBeUndefined()
    expect(unlistenCreated).toHaveBeenCalledTimes(1)
    expect(unlistenError).toHaveBeenCalledTimes(1)

    unlistenCreated.mockClear()
    unlistenError.mockClear()
    const errPromise = waitForWindowCreation(win, 'home', 5_000)
    await Promise.resolve()
    handlers.get('tauri://error')?.({ payload: 'webview2 init failed' })
    await expect(errPromise).rejects.toThrow('Failed to create window "home": webview2 init failed')
    expect(unlistenCreated).toHaveBeenCalledTimes(1)
    expect(unlistenError).toHaveBeenCalledTimes(1)
  })

  it('propagates create error without deadlocking transitionChain, and focuses existing home before closing login', async () => {
    const order: string[] = []
    const handles = new Map<string, ManagedWindowHandle>()
    const loginHandle: ManagedWindowHandle = {
      show: vi.fn(async () => {}),
      unminimize: vi.fn(async () => {}),
      setFocus: vi.fn(async () => {}),
      close: vi.fn(async () => {
        order.push('close:login')
        handles.delete('login')
      })
    }
    const existingHomeHandle: ManagedWindowHandle = {
      show: vi.fn(async () => {
        order.push('show:home')
      }),
      unminimize: vi.fn(async () => {
        order.push('unminimize:home')
      }),
      setFocus: vi.fn(async () => {
        order.push('focus:home')
      }),
      close: vi.fn(async () => {
        handles.delete('home')
      })
    }
    handles.set('login', loginHandle)

    let failFirstCreate = true
    const adapter: TauriWindowAdapter = {
      getByLabel: vi.fn(async (label: string) => handles.get(label) ?? null),
      create: vi.fn(async () => {
        if (failFirstCreate) {
          failFirstCreate = false
          throw new Error('Timed out creating window "home" after 15000ms')
        }
        handles.set('home', existingHomeHandle)
        return existingHomeHandle
      })
    }

    const port = createTauriWindowPort(createPlatformContext('tauri-windows'), adapter)

    await expect(port.openHomeAndCloseLogin()).rejects.toThrow('Timed out creating window "home" after 15000ms')
    expect(handles.has('login')).toBe(true)

    // 模拟重试时 home 窗口已存在：必须先 show -> unminimize -> setFocus，再 close login，且链未死锁
    handles.set('home', existingHomeHandle)
    await expect(port.openHomeAndCloseLogin()).resolves.toBeUndefined()
    expect(order).toEqual(['show:home', 'unminimize:home', 'focus:home', 'close:login'])
    expect(handles.has('login')).toBe(false)
  })
})
