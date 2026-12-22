export interface WindowNotice {
  code?: string
  message: string
  level?: 'info' | 'warning' | 'error'
}

/**
 * Windows 两窗（login <-> home）严格互斥切换契约；
 * Android 与 H5 单窗环境下实现为安全 no-op。
 */
export interface WindowPort {
  openHomeAndCloseLogin(): Promise<void>
  openLoginAndCloseHome(notice?: WindowNotice): Promise<void>
}
