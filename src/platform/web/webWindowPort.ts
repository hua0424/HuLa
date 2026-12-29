import { sanitizeExternalUrl, type WindowPort } from '@/platform/contracts/window'

export interface CreateWebWindowPortOptions {
  openFn?: (url: string, target: string, features: string) => unknown
}

/**
 * Web / H5 窗口端口：
 * - 两窗切换为安全 no-op；
 * - openExternalUrl 经唯一共享 sanitizeExternalUrl 校验后走 window.open(..., '_blank', 'noopener,noreferrer')。
 */
export function createWebWindowPort(options: CreateWebWindowPortOptions = {}): WindowPort {
  return {
    async openHomeAndCloseLogin(): Promise<void> {},
    async openLoginAndCloseHome(): Promise<void> {},
    async showCurrentWindow(): Promise<void> {},
    async openExternalUrl(rawUrl: string): Promise<boolean> {
      const safeUrl = sanitizeExternalUrl(rawUrl)
      if (!safeUrl) return false
      const opener =
        options.openFn ??
        (typeof window !== 'undefined' && typeof window.open === 'function' ? window.open.bind(window) : null)
      if (!opener) return false
      opener(safeUrl, '_blank', 'noopener,noreferrer')
      return true
    },
    onFileDrop(): () => void {
      return () => {}
    }
  }
}
