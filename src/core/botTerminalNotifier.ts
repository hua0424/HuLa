const BASE_TITLE = 'HuLa'
const MAX_BODY_CHARS = 60

export interface BotTerminalNotifyInput {
  roomId: string
  title: string
  body: string
}

type SelectRoomHandler = (roomId: string) => void

let offScreenCount = 0
let permissionRequestedInSession = false
let selectRoomHandler: SelectRoomHandler | null = null
let listenersBound = false

function truncateNotificationBody(raw: string): string {
  const normalized = raw.replace(/\s+/g, ' ').trim()
  const chars = Array.from(normalized)
  if (chars.length <= MAX_BODY_CHARS) {
    return normalized
  }
  return `${chars.slice(0, MAX_BODY_CHARS - 1).join('')}…`
}

function isOffScreen(): boolean {
  if (typeof document === 'undefined') return false
  const hidden = Boolean(document.hidden)
  const focused = typeof document.hasFocus === 'function' ? Boolean(document.hasFocus()) : true
  return hidden || !focused
}

function clearOffScreenTitle(): void {
  if (offScreenCount === 0) return
  offScreenCount = 0
  if (typeof document !== 'undefined') {
    document.title = BASE_TITLE
  }
}

function handleVisibilityChange(): void {
  if (typeof document !== 'undefined' && !document.hidden) {
    clearOffScreenTitle()
  }
}

function handleWindowFocus(): void {
  clearOffScreenTitle()
}

function ensureFocusListenersBound(): void {
  if (listenersBound) return
  listenersBound = true
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', handleVisibilityChange)
  }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('focus', handleWindowFocus)
  }
}

function canUseDesktopNotification(): boolean {
  return typeof window !== 'undefined' && Boolean(window.isSecureContext) && typeof Notification !== 'undefined'
}

export function setBotTerminalSelectRoomHandler(handler: SelectRoomHandler | null): void {
  selectRoomHandler = handler
}

export function resetBotTerminalNotifier(): void {
  offScreenCount = 0
  permissionRequestedInSession = false
  if (typeof document !== 'undefined') {
    document.title = BASE_TITLE
  }
}

/**
 * 仅在用户触发 Bot 的发送手势内同步调用；每会话至多请求一次桌面通知权限。
 */
export function ensurePermissionOnGesture(): void {
  if (permissionRequestedInSession) return
  if (!canUseDesktopNotification()) return
  if (Notification.permission !== 'default') return
  permissionRequestedInSession = true
  try {
    if (typeof Notification.requestPermission === 'function') {
      const maybePromise = Notification.requestPermission()
      if (maybePromise && typeof (maybePromise as Promise<unknown>).catch === 'function') {
        void (maybePromise as Promise<unknown>).catch(() => {})
      }
    }
  } catch {
    // 静默降级
  }
}

/**
 * 仅在离屏（document.hidden || !document.hasFocus()）时发出 Bot 终态提示：
 * - Tab 标题累加 `(N) HuLa`（HTTP/HTTPS 均生效，切回即清零）
 * - 仅安全上下文且已授权时发送原生浏览器 Notification（tag 按房间合并，点击聚焦并选中房间）
 */
export function notifyBotTerminal(input: BotTerminalNotifyInput): void {
  if (!isOffScreen()) return
  ensureFocusListenersBound()

  offScreenCount += 1
  if (typeof document !== 'undefined') {
    document.title = `(${offScreenCount}) ${BASE_TITLE}`
  }

  if (!canUseDesktopNotification() || Notification.permission !== 'granted') {
    return
  }

  const body = truncateNotificationBody(input.body)
  try {
    const notification = new Notification(input.title, {
      body,
      tag: `aichat-bot-${input.roomId}`
    })
    notification.onclick = () => {
      try {
        if (typeof window !== 'undefined' && typeof window.focus === 'function') {
          window.focus()
        }
      } catch {
        // ignore
      }
      try {
        selectRoomHandler?.(input.roomId)
      } catch {
        // ignore
      }
      try {
        notification.close()
      } catch {
        // ignore
      }
    }
  } catch {
    // 浏览器不支持直接构造 Notification 或环境受限时静默降级
  }
}
