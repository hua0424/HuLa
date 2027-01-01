import { emit as tauriEmit } from '@tauri-apps/api/event'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { getCurrentWebviewWindow, WebviewWindow } from '@tauri-apps/api/webviewWindow'
import {
  type NativeFileDropEvent,
  sanitizeExternalUrl,
  type WindowNotice,
  type WindowPort
} from '@/platform/contracts/window'
import { getPlatformContext, type PlatformContext } from '@/platform/runtime'

export interface ManagedWindowHandle {
  show(): Promise<void>
  unminimize(): Promise<void>
  setFocus(): Promise<void>
  close(): Promise<void>
  destroy?(): Promise<void>
  once?(event: string, handler: () => void | Promise<void>): Promise<unknown>
}

export interface CreateWindowOptions {
  title: string
  url: string
  width: number
  height: number
  minWidth?: number
  minHeight?: number
  resizable: boolean
  center: boolean
  decorations: boolean
  transparent: boolean
  visible: boolean
}

export interface TauriWindowAdapter {
  getByLabel(label: string): Promise<ManagedWindowHandle | null>
  create(label: string, options: CreateWindowOptions): Promise<ManagedWindowHandle>
  showCurrentWindow?: () => Promise<void>
  emitLogout?: () => Promise<void>
  openExternalUrl?: (safeUrl: string) => Promise<void>
  onFileDrop?: (handler: (event: NativeFileDropEvent) => void) => Promise<() => void>
}

export const TAURI_WINDOW_CREATE_TIMEOUT_MS = 15_000

export interface WindowCreationEventSource {
  once(event: string, handler: (event: { payload?: unknown }) => void): Promise<() => void>
}

export function waitForWindowCreation(
  win: WindowCreationEventSource,
  label: string,
  timeoutMs = TAURI_WINDOW_CREATE_TIMEOUT_MS
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false
    const unlisteners: Array<() => void> = []

    const cleanup = () => {
      clearTimeout(timer)
      while (unlisteners.length > 0) {
        const unlisten = unlisteners.pop()
        try {
          unlisten?.()
        } catch {
          // 忽略事件解绑异常，确保不影响结果返回
        }
      }
    }

    const settle = (fn: () => void) => {
      if (settled) return
      settled = true
      cleanup()
      fn()
    }

    const timer = setTimeout(() => {
      settle(() => reject(new Error(`Timed out creating window "${label}" after ${timeoutMs}ms`)))
    }, timeoutMs)

    const register = (eventName: string, handler: (event: { payload?: unknown }) => void) => {
      void Promise.resolve(win.once(eventName, handler)).then(
        (unlisten) => {
          if (typeof unlisten !== 'function') return
          if (settled) {
            try {
              unlisten()
            } catch {
              // 忽略已结束后的迟到解绑异常
            }
          } else {
            unlisteners.push(unlisten)
          }
        },
        (error) => {
          settle(() =>
            reject(
              error instanceof Error
                ? error
                : new Error(`Failed to listen "${eventName}" for window "${label}": ${String(error)}`)
            )
          )
        }
      )
    }

    register('tauri://created', () => {
      settle(() => resolve())
    })
    register('tauri://error', (event) => {
      settle(() => reject(new Error(`Failed to create window "${label}": ${String(event.payload ?? 'unknown error')}`)))
    })
  })
}

function createDefaultTauriWindowAdapter(): TauriWindowAdapter {
  return {
    async getByLabel(label: string) {
      return (await WebviewWindow.getByLabel(label)) as ManagedWindowHandle | null
    },
    async create(label: string, options: CreateWindowOptions) {
      const win = new WebviewWindow(label, {
        title: options.title,
        url: options.url,
        fullscreen: false,
        resizable: options.resizable,
        center: options.center,
        width: options.width,
        height: options.height,
        minWidth: options.minWidth,
        minHeight: options.minHeight,
        skipTaskbar: false,
        decorations: options.decorations,
        transparent: options.transparent,
        visible: options.visible,
        dragDropEnabled: true
      })

      await waitForWindowCreation(win as unknown as WindowCreationEventSource, label)
      return win as unknown as ManagedWindowHandle
    },
    async showCurrentWindow() {
      await getCurrentWebviewWindow().show()
    },
    async emitLogout() {
      await tauriEmit('logout')
    },
    async openExternalUrl(safeUrl: string) {
      const { openUrl } = await import('@tauri-apps/plugin-opener')
      await openUrl(safeUrl)
    },
    async onFileDrop(handler: (event: NativeFileDropEvent) => void) {
      return await getCurrentWebview().onDragDropEvent(({ payload }) => {
        if (payload.type === 'enter') {
          handler({ type: 'enter', paths: payload.paths })
        } else if (payload.type === 'over') {
          handler({ type: 'over' })
        } else if (payload.type === 'drop') {
          handler({ type: 'drop', paths: payload.paths })
        } else {
          handler({ type: 'leave' })
        }
      })
    }
  }
}

export interface TauriWindowRoutes {
  homeUrl?: string
  loginUrl?: string
}

export function buildLoginWindowUrl(notice?: WindowNotice, loginPath = '/v2/login'): string {
  const basePath = loginPath.startsWith('/') ? loginPath : `/${loginPath}`
  if (!notice) {
    return basePath
  }
  const params = new URLSearchParams()
  params.set('noticeMessage', notice.message)
  if (notice.code) {
    params.set('noticeCode', notice.code)
  }
  if (notice.level) {
    params.set('noticeLevel', notice.level)
  }
  return `${basePath}?${params.toString()}`
}

async function focusWindow(win: ManagedWindowHandle): Promise<void> {
  await win.show()
  await win.unminimize()
  await win.setFocus()
}

/**
 * Windows 严格两窗互斥控制器（仅保留 `login` 与 `home`）：
 * - 在 Android 与 H5 环境下为安全 no-op
 * - openHomeAndCloseLogin(): 激活或创建 `home`，就绪后立即关闭 `login`
 * - openLoginAndCloseHome(notice?): 激活或创建 `login`（可选携带退出提示 query），随后销毁 `home`
 */
export function createTauriWindowPort(
  runtime: PlatformContext = getPlatformContext(),
  adapter: TauriWindowAdapter = createDefaultTauriWindowAdapter(),
  routes: TauriWindowRoutes = {}
): WindowPort {
  const openExternalUrl = async (rawUrl: string): Promise<boolean> => {
    const safeUrl = sanitizeExternalUrl(rawUrl)
    if (!safeUrl) return false
    if (adapter.openExternalUrl) {
      await adapter.openExternalUrl(safeUrl)
    } else {
      const { openUrl } = await import('@tauri-apps/plugin-opener')
      await openUrl(safeUrl)
    }
    return true
  }

  if (!runtime.isWindows) {
    return {
      async openHomeAndCloseLogin(): Promise<void> {},
      async openLoginAndCloseHome(): Promise<void> {},
      async showCurrentWindow(): Promise<void> {},
      openExternalUrl,
      onFileDrop(): () => void {
        return () => {}
      }
    }
  }

  const homeUrl = routes.homeUrl ?? '/v2/chat'
  const loginUrl = routes.loginUrl ?? '/v2/login'

  // 串行化窗口切换，防止并发登出/切窗导致 0 窗退出或残留旧 home 窗
  let transitionChain: Promise<void> = Promise.resolve()
  const runSerialized = (task: () => Promise<void>): Promise<void> => {
    const next = transitionChain.then(task, task)
    transitionChain = next.catch(() => {})
    return next
  }

  return {
    openHomeAndCloseLogin(): Promise<void> {
      return runSerialized(async () => {
        const existingHome = await adapter.getByLabel('home')
        if (existingHome) {
          await focusWindow(existingHome)
        } else {
          const home = await adapter.create('home', {
            title: 'HuLa',
            url: homeUrl,
            width: 960,
            height: 720,
            minWidth: 640,
            minHeight: 520,
            resizable: true,
            center: true,
            decorations: true,
            transparent: false,
            visible: false
          })
          await focusWindow(home)
        }

        const loginWindow = await adapter.getByLabel('login')
        if (loginWindow) {
          await loginWindow.close()
        }
      })
    },

    openLoginAndCloseHome(notice?: WindowNotice): Promise<void> {
      return runSerialized(async () => {
        // 先确保 login 窗口已就绪可见，再销毁 home 窗口，杜绝 0 窗空窗期
        let loginReady = await adapter.getByLabel('login')
        if (loginReady) {
          await focusWindow(loginReady)
        } else {
          loginReady = await adapter.create('login', {
            title: '登录',
            url: buildLoginWindowUrl(notice, loginUrl),
            width: 420,
            height: 580,
            minWidth: 360,
            minHeight: 500,
            resizable: false,
            center: true,
            decorations: true,
            transparent: false,
            visible: false
          })
          await focusWindow(loginReady)
        }

        await adapter.emitLogout?.()
        const homeWindow = await adapter.getByLabel('home')
        if (homeWindow) {
          if (homeWindow.destroy) {
            await homeWindow.destroy()
          } else {
            await homeWindow.close()
          }
        }
      })
    },

    async showCurrentWindow(): Promise<void> {
      try {
        if (adapter.showCurrentWindow) {
          await adapter.showCurrentWindow()
        } else {
          await getCurrentWebviewWindow().show()
        }
      } catch {
        // 非 Tauri 运行时忽略
      }
    },

    openExternalUrl,

    onFileDrop(listener: (event: NativeFileDropEvent) => void): () => void {
      let disposed = false
      let unlisten: (() => void) | null = null
      const subscribe =
        adapter.onFileDrop ??
        ((handler: (event: NativeFileDropEvent) => void) =>
          getCurrentWebview().onDragDropEvent(({ payload }) => {
            if (payload.type === 'enter') {
              handler({ type: 'enter', paths: payload.paths })
            } else if (payload.type === 'over') {
              handler({ type: 'over' })
            } else if (payload.type === 'drop') {
              handler({ type: 'drop', paths: payload.paths })
            } else {
              handler({ type: 'leave' })
            }
          }))

      void Promise.resolve(
        subscribe((event) => {
          if (!disposed) {
            listener(event)
          }
        })
      )
        .then((fn) => {
          if (disposed) {
            fn()
          } else {
            unlisten = fn
          }
        })
        .catch(() => {
          // 非 Tauri 运行时或底层注册失败时静默忽略
        })

      return () => {
        disposed = true
        if (unlisten) {
          const fn = unlisten
          unlisten = null
          fn()
        }
      }
    }
  }
}
