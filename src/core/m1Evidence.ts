import { isV2DiagnosticsEnabled } from '@/config/diagnostics'

export type M1EvidenceKind = 'http' | 'ws.ready' | 'ws.chat.message' | 'ws.reconnect'

export interface M1EvidenceEntry {
  kind: M1EvidenceKind
  ts: string
  method?: string
  path?: string
  status?: number
  requestId?: string
  clientMessageId?: string
  connectionEpoch?: string
  roomId?: string
  messageId?: string
  seq?: string
  reason?: string
  retryAfterMs?: number
}

const SENSITIVE_KEY_RE = /(password|token|secret|cookie|authorization|ticket|csrf|credential)/i
const MAX_EVIDENCE_ENTRIES = 500

export function sanitizeEvidenceValue(value: unknown): unknown {
  if (value === null || value === undefined) return undefined
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeEvidenceValue(item))
  }
  if (typeof value === 'object') {
    const clean: Record<string, unknown> = {}
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RE.test(key)) {
        continue
      }
      const next = sanitizeEvidenceValue(val)
      if (next !== undefined) {
        clean[key] = next
      }
    }
    return clean
  }
  return undefined
}

export function sanitizeEvidenceEntry(entry: M1EvidenceEntry & Record<string, unknown>): M1EvidenceEntry {
  const base = sanitizeEvidenceValue(entry) as Record<string, unknown>
  const out: M1EvidenceEntry = {
    kind: entry.kind,
    ts: typeof base.ts === 'string' ? base.ts : new Date().toISOString()
  }
  if (typeof base.method === 'string') out.method = base.method
  if (typeof base.path === 'string') out.path = base.path
  if (typeof base.status === 'number') out.status = base.status
  if (typeof base.requestId === 'string') out.requestId = base.requestId
  if (typeof base.clientMessageId === 'string') out.clientMessageId = base.clientMessageId
  if (typeof base.connectionEpoch === 'string') out.connectionEpoch = base.connectionEpoch
  if (typeof base.roomId === 'string') out.roomId = base.roomId
  if (typeof base.messageId === 'string') out.messageId = base.messageId
  if (typeof base.seq === 'string') out.seq = base.seq
  if (typeof base.reason === 'string') out.reason = base.reason
  if (typeof base.retryAfterMs === 'number') out.retryAfterMs = base.retryAfterMs
  return out
}

export interface CreateM1EvidenceRecorderOptions {
  maxEntries?: number
  enabled?: boolean
}

export interface M1EvidenceRecorder {
  isEnabled(): boolean
  setEnabled(enabled: boolean): void
  recordHttp(params: {
    method: string
    path: string
    status: number
    requestId: string
    clientMessageId?: string
  }): void
  recordWsReady(params: { connectionEpoch: string }): void
  recordWsChatMessage(params: { roomId: string; messageId: string; seq: string; clientMessageId?: string }): void
  recordWsReconnect(params: { reason: string; retryAfterMs?: number }): void
  list(): M1EvidenceEntry[]
  exportJson(): string
  clear(): void
}

export function createM1EvidenceRecorder(
  options: number | CreateM1EvidenceRecorderOptions = MAX_EVIDENCE_ENTRIES
): M1EvidenceRecorder {
  const maxEntries = typeof options === 'number' ? options : (options.maxEntries ?? MAX_EVIDENCE_ENTRIES)
  let enabled = typeof options === 'number' ? true : (options.enabled ?? true)
  const entries: M1EvidenceEntry[] = []

  const push = (entry: M1EvidenceEntry) => {
    if (!enabled) return
    entries.push(sanitizeEvidenceEntry(entry as M1EvidenceEntry & Record<string, unknown>))
    if (entries.length > maxEntries) {
      entries.splice(0, entries.length - maxEntries)
    }
  }

  return {
    isEnabled() {
      return enabled
    },

    setEnabled(next: boolean) {
      enabled = next
    },

    recordHttp(params) {
      if (!enabled) return
      push({
        kind: 'http',
        ts: new Date().toISOString(),
        method: params.method,
        path: params.path,
        status: params.status,
        requestId: params.requestId,
        ...(params.clientMessageId ? { clientMessageId: params.clientMessageId } : {})
      })
    },

    recordWsReady(params) {
      if (!enabled) return
      push({
        kind: 'ws.ready',
        ts: new Date().toISOString(),
        connectionEpoch: params.connectionEpoch
      })
    },

    recordWsChatMessage(params) {
      if (!enabled) return
      push({
        kind: 'ws.chat.message',
        ts: new Date().toISOString(),
        roomId: params.roomId,
        messageId: params.messageId,
        seq: params.seq,
        ...(params.clientMessageId ? { clientMessageId: params.clientMessageId } : {})
      })
    },

    recordWsReconnect(params) {
      if (!enabled) return
      push({
        kind: 'ws.reconnect',
        ts: new Date().toISOString(),
        reason: params.reason,
        ...(typeof params.retryAfterMs === 'number' ? { retryAfterMs: params.retryAfterMs } : {})
      })
    },

    list() {
      return entries.map((item) => ({ ...item }))
    },

    exportJson() {
      return JSON.stringify(entries, null, 2)
    },

    clear() {
      entries.length = 0
    }
  }
}

export const sharedM1EvidenceRecorder = createM1EvidenceRecorder({
  enabled: isV2DiagnosticsEnabled()
})
