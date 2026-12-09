import { describe, expect, it, vi } from 'vitest'
import {
  buildLoginWindowUrl,
  createTauriWindowPort,
  type CreateWindowOptions,
  type ManagedWindowHandle,
  type TauriWindowAdapter
} from '@/v2/platform/native/tauriWindowPort'
import { createPlatformContext } from '@/v2/platform/runtime'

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
    expect(fake.created[0].options.url).toBe('/home')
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
})
