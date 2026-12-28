import { V2HttpError } from '@/platform/contracts/http'

export function parseV2ErrorBody(status: number, bodyText: string, fallbackRequestId: string): V2HttpError {
  try {
    const parsed = JSON.parse(bodyText) as {
      requestId?: string
      error?: { code?: string; message?: string }
    }
    if (parsed && typeof parsed === 'object' && parsed.error) {
      return new V2HttpError(
        status,
        parsed.error.code || `HTTP_${status}`,
        parsed.error.message || `HTTP ${status}`,
        parsed.requestId || fallbackRequestId
      )
    }
  } catch {
    // 非 JSON 错误体直接回退为通用错误码
  }
  return new V2HttpError(status, `HTTP_${status}`, bodyText || `HTTP ${status}`, fallbackRequestId)
}

export function generateRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `req_${Date.now()}_${Math.random().toString(16).slice(2, 10)}`
}
