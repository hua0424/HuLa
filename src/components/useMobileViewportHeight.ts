import { onBeforeUnmount, onMounted } from 'vue'

export const V2_VIEWPORT_HEIGHT_VAR = '--v2-viewport-height'

/**
 * 同步 iOS WKWebView 软键盘弹起/收起时的可视视口高度到 `:root` `--v2-viewport-height`。
 * 仅在 App.vue 且 `platform.runtime.isIos` 为真时单点挂载一次，卸载时清理监听与变量。
 */
export function useMobileViewportHeight(enabled = true): void {
  if (!enabled || typeof window === 'undefined' || typeof document === 'undefined') {
    return
  }

  let active = false

  const syncViewportHeight = () => {
    const viewport = window.visualViewport
    if (!viewport) return
    const height = Math.round(viewport.height)
    if (height > 0) {
      document.documentElement.style.setProperty(V2_VIEWPORT_HEIGHT_VAR, `${height}px`)
    }
    if (viewport.offsetTop > 0) {
      window.scrollTo(0, 0)
    }
  }

  const cleanup = () => {
    if (!active) return
    active = false
    window.visualViewport?.removeEventListener('resize', syncViewportHeight)
    window.visualViewport?.removeEventListener('scroll', syncViewportHeight)
    document.documentElement.style.removeProperty(V2_VIEWPORT_HEIGHT_VAR)
  }

  onMounted(() => {
    const viewport = window.visualViewport
    if (!viewport) return
    active = true
    syncViewportHeight()
    viewport.addEventListener('resize', syncViewportHeight)
    viewport.addEventListener('scroll', syncViewportHeight)
  })

  onBeforeUnmount(cleanup)
}
