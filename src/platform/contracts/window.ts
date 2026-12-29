export interface WindowNotice {
  code?: string
  message: string
  level?: 'info' | 'warning' | 'error'
}

export const MAX_EXTERNAL_URL_CHARS = 2048

const ALLOWED_EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])

/**
 * 唯一共享外链白名单校验函数：
 * 仅放行 http: / https: / mailto:，上限 2048 字符，拒绝控制符与空白字符。
 */
export function sanitizeExternalUrl(rawUrl: string): string | null {
  if (typeof rawUrl !== 'string') return null
  for (let i = 0; i < rawUrl.length; i += 1) {
    const code = rawUrl.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) {
      return null
    }
  }
  const trimmed = rawUrl.trim()
  if (!trimmed || trimmed.length > MAX_EXTERNAL_URL_CHARS) return null
  if (/\s/.test(trimmed)) return null
  if (!/^(?:https?:\/\/|mailto:)/i.test(trimmed)) {
    return null
  }
  try {
    const parsed = new URL(trimmed)
    if (!ALLOWED_EXTERNAL_PROTOCOLS.has(parsed.protocol)) {
      return null
    }
    if (parsed.protocol === 'mailto:' && !trimmed.slice(7).trim()) {
      return null
    }
    return parsed.toString()
  } catch {
    return null
  }
}

export type NativeFileDropEvent =
  | { type: 'enter'; paths: string[] }
  | { type: 'over' }
  | { type: 'drop'; paths: string[] }
  | { type: 'leave' }

/**
 * 跨端窗口与外链打开契约：
 * - Windows 两窗（login <-> home）严格互斥切换；Android 与 H5 为安全 no-op；
 * - openExternalUrl 统一收口外链白名单校验与平台打开逻辑（Web / Tauri / Mock）；
 * - onFileDrop 订阅原生窗口文件拖放事件（Tauri 桌面端生效，Web / 移动端为安全 no-op）。
 */
export interface WindowPort {
  openHomeAndCloseLogin(): Promise<void>
  openLoginAndCloseHome(notice?: WindowNotice): Promise<void>
  showCurrentWindow?(): Promise<void>
  openExternalUrl(rawUrl: string): Promise<boolean>
  onFileDrop?(listener: (event: NativeFileDropEvent) => void): () => void
}
