/**
 * Windows / WebView2 / 浏览器 CJK IME 输入法防误发守卫：
 * - 拦截 `event.isComposing === true`、`keyCode === 229`、`which === 229`
 * - 兼容部分 WebView2 / Safari 在 `compositionend` 后同帧派发确认键 Enter 的情况
 */
export interface ImeKeyEventLike {
  key: string
  shiftKey?: boolean
  ctrlKey?: boolean
  altKey?: boolean
  metaKey?: boolean
  isComposing?: boolean
  keyCode?: number
  which?: number
}

export interface ImeComposerGuard {
  onCompositionStart(): void
  onCompositionEnd(): void
  isComposing(): boolean
  shouldSubmitOnKeydown(event: ImeKeyEventLike): boolean
}

const POST_COMPOSITION_GUARD_MS = 50

export function isImeComposingKeyEvent(event: ImeKeyEventLike): boolean {
  return Boolean(event.isComposing) || event.keyCode === 229 || event.which === 229
}

export function createImeComposerGuard(now: () => number = () => Date.now()): ImeComposerGuard {
  let composing = false
  let lastCompositionEndAt = -Infinity

  return {
    onCompositionStart() {
      composing = true
    },

    onCompositionEnd() {
      composing = false
      lastCompositionEndAt = now()
    },

    isComposing() {
      return composing
    },

    shouldSubmitOnKeydown(event: ImeKeyEventLike): boolean {
      if (event.key !== 'Enter') {
        return false
      }
      if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) {
        return false
      }
      if (composing || isImeComposingKeyEvent(event)) {
        return false
      }
      if (now() - lastCompositionEndAt < POST_COMPOSITION_GUARD_MS) {
        return false
      }
      return true
    }
  }
}
