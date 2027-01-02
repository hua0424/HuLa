import { onBeforeUnmount, ref, type WatchSource, watch } from 'vue'

export interface TimedFeedbackPayload {
  message: string
  kind?: 'info' | 'error'
}

export interface UseTimedFeedbackOptions {
  /** info 类型自动消失时长（毫秒），默认 5000ms；error 类型持久手动关闭 */
  durationMs?: number
  /** 切房或上下文变更时自动清理提示与定时器 */
  resetOn?: WatchSource<unknown> | WatchSource<unknown>[]
}

export function useTimedFeedback(options: UseTimedFeedbackOptions = {}) {
  const durationMs = options.durationMs ?? 5000
  const feedback = ref<string | null>(null)
  const feedbackKind = ref<'info' | 'error'>('info')
  let timer: ReturnType<typeof setTimeout> | null = null

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const clearFeedback = () => {
    clearTimer()
    feedback.value = null
    feedbackKind.value = 'info'
  }

  const showFeedback = (payload: TimedFeedbackPayload | null) => {
    clearTimer()
    if (!payload || !payload.message) {
      feedback.value = null
      feedbackKind.value = 'info'
      return
    }
    const kind = payload.kind ?? 'info'
    feedbackKind.value = kind
    feedback.value = payload.message
    if (kind === 'info') {
      timer = setTimeout(() => {
        timer = null
        feedback.value = null
      }, durationMs)
    }
  }

  if (options.resetOn !== undefined) {
    watch(options.resetOn, () => {
      clearFeedback()
    })
  }

  onBeforeUnmount(() => {
    clearTimer()
  })

  return {
    feedback,
    feedbackKind,
    showFeedback,
    clearFeedback
  }
}
