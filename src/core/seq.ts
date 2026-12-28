import {
  formatMessagePreviewText,
  type NotificationItemDto,
  type OutgoingMessageBody,
  type ServerMessageBody,
  type ServerMessageDto,
  type V2RoomView,
  type V2TimelineItem
} from '@/core/types'
import type { LocalMessageRecord, LocalOutboxRecord } from '@/platform/contracts/storage'

export const MASKED_QUOTED_MESSAGE_PLACEHOLDER = '引用消息不可见或已裁剪'

function toStringSet(input?: ReadonlySet<string> | readonly string[] | null): ReadonlySet<string> {
  if (!input) return new Set()
  return input instanceof Set ? input : new Set(input)
}

const NUMERIC_SEQ_RE = /^\d+$/

export function parseSeqBigInt(seq: string): bigint {
  const trimmed = seq.trim()
  if (!NUMERIC_SEQ_RE.test(trimmed)) {
    throw new Error(`Invalid numeric sequence: ${seq}`)
  }
  return BigInt(trimmed)
}

export function normalizeJoinAfterSeq(raw?: string | null): string {
  if (typeof raw !== 'string') return '0'
  const trimmed = raw.trim()
  if (!trimmed || !NUMERIC_SEQ_RE.test(trimmed)) return '0'
  return BigInt(trimmed).toString()
}

export function isSeqAfterJoinBoundary(seq: string | null | undefined, joinAfterSeq?: string | null): boolean {
  const boundary = parseSeqBigInt(normalizeJoinAfterSeq(joinAfterSeq))
  if (boundary <= 0n) return true
  if (typeof seq !== 'string' || !NUMERIC_SEQ_RE.test(seq.trim())) return true
  return parseSeqBigInt(seq) > boundary
}

export function filterMessagesAfterJoinBoundary(
  messages: LocalMessageRecord[],
  joinAfterSeq?: string | null
): LocalMessageRecord[] {
  const boundary = parseSeqBigInt(normalizeJoinAfterSeq(joinAfterSeq))
  if (boundary <= 0n) return messages
  return messages.filter((msg) => parseSeqBigInt(msg.seq) > boundary)
}

export function compareSeq(a: string, b: string): -1 | 0 | 1 {
  const left = parseSeqBigInt(a)
  const right = parseSeqBigInt(b)
  if (left < right) return -1
  if (left > right) return 1
  return 0
}

export function maxSeq(a: string, b: string): string {
  return compareSeq(a, b) >= 0 ? parseSeqBigInt(a).toString() : parseSeqBigInt(b).toString()
}

export function minSeq(messages: LocalMessageRecord[]): string | null {
  if (messages.length === 0) return null
  let minVal = parseSeqBigInt(messages[0].seq)
  for (let i = 1; i < messages.length; i += 1) {
    const val = parseSeqBigInt(messages[i].seq)
    if (val < minVal) {
      minVal = val
    }
  }
  return minVal.toString()
}

/**
 * P1-6 单调已读游标计算（严格 BigInt 整数语义）：
 * - 钳位到 [joinAfterSeq, roomLastSeq]（当上/下界已知时）
 * - 同 memberEpoch 内单调不降：结果恒 >= currentReadSeq
 */
export function clampMonotonicReadSeq(params: {
  currentReadSeq?: string | null
  candidateReadSeq: string
  joinAfterSeq?: string | null
  roomLastSeq?: string | null
}): string {
  let target = parseSeqBigInt(params.candidateReadSeq)

  if (params.roomLastSeq !== undefined && params.roomLastSeq !== null && params.roomLastSeq.trim() !== '') {
    const upper = parseSeqBigInt(params.roomLastSeq)
    if (target > upper) {
      target = upper
    }
  }

  if (params.joinAfterSeq !== undefined && params.joinAfterSeq !== null && params.joinAfterSeq.trim() !== '') {
    const lower = parseSeqBigInt(params.joinAfterSeq)
    if (target < lower) {
      target = lower
    }
  }

  if (params.currentReadSeq !== undefined && params.currentReadSeq !== null && params.currentReadSeq.trim() !== '') {
    const current = parseSeqBigInt(params.currentReadSeq)
    if (target < current) {
      target = current
    }
  }

  return target.toString()
}

/**
 * 标准 UUID v4（禁止从客户端时钟时间戳推导，满足 #537 UUID.fromString 强校验）
 */
export function generateClientMessageId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID().toLowerCase()
  }
  const bytes = new Uint8Array(16)
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < 16; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256)
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function isSameLocalMessageRecord(a: LocalMessageRecord, b: LocalMessageRecord): boolean {
  return (
    a === b ||
    (a.roomId === b.roomId &&
      a.messageId === b.messageId &&
      a.seq === b.seq &&
      a.senderId === b.senderId &&
      a.senderType === b.senderType &&
      a.kind === b.kind &&
      a.bodyJson === b.bodyJson &&
      a.mentionsJson === b.mentionsJson &&
      a.inReplyTo === b.inReplyTo &&
      a.clientMessageId === b.clientMessageId &&
      a.committedAt === b.committedAt)
  )
}

function isSameLocalOutboxRecord(a: LocalOutboxRecord, b: LocalOutboxRecord): boolean {
  return (
    a === b ||
    (a.roomId === b.roomId &&
      a.clientMessageId === b.clientMessageId &&
      a.kind === b.kind &&
      a.bodyJson === b.bodyJson &&
      a.mentionsJson === b.mentionsJson &&
      a.inReplyTo === b.inReplyTo &&
      a.createdAt === b.createdAt &&
      a.status === b.status &&
      a.errorCode === b.errorCode)
  )
}

/**
 * 统一消息归并与去重核心：
 * - 严格以 `(roomId, messageId)` 去重
 * - 绝不删除本地已保存的更早历史（即使服务端软裁剪到 10 条）
 * - 严格按 `BigInt(seq)` 升序排序（同 seq 按 messageId 稳定排序）
 */
export function mergeRoomMessages(
  existing: LocalMessageRecord[],
  incoming: LocalMessageRecord[]
): LocalMessageRecord[] {
  const byKey = new Map<string, LocalMessageRecord>()
  for (const item of existing) {
    byKey.set(`${item.roomId}::${item.messageId}`, item)
  }
  for (const item of incoming) {
    const key = `${item.roomId}::${item.messageId}`
    const prev = byKey.get(key)
    if (prev) {
      const merged: LocalMessageRecord = {
        ...prev,
        ...item,
        // 若此前已记录原发送人的 clientMessageId，后续缺少该字段的同步不擦除
        clientMessageId: item.clientMessageId ?? prev.clientMessageId
      }
      if (!isSameLocalMessageRecord(prev, merged)) {
        byKey.set(key, merged)
      }
    } else {
      byKey.set(key, item)
    }
  }

  return Array.from(byKey.values()).sort((a, b) => {
    const cmp = compareSeq(a.seq, b.seq)
    if (cmp !== 0) return cmp
    return a.messageId.localeCompare(b.messageId)
  })
}

/**
 * 原位认领清理：无论 POST 响应还是 WS chat.message 先到达，
 * 只要已落库的正式消息中出现相同 clientMessageId（忽略大小写），即移除对应乐观待发项。
 */
export function reconcileOutboxWithMessages(
  outbox: LocalOutboxRecord[],
  messages: LocalMessageRecord[]
): { remaining: LocalOutboxRecord[]; claimedIds: string[] } {
  const committedClientIds = new Set<string>()
  for (const msg of messages) {
    if (msg.clientMessageId) {
      committedClientIds.add(msg.clientMessageId.toLowerCase())
    }
  }

  const remaining: LocalOutboxRecord[] = []
  const claimedIds: string[] = []
  for (const item of outbox) {
    const normalized = item.clientMessageId.toLowerCase()
    if (committedClientIds.has(normalized)) {
      claimedIds.push(item.clientMessageId)
    } else {
      remaining.push(item)
    }
  }

  remaining.sort((a, b) => a.createdAt - b.createdAt)
  return { remaining, claimedIds }
}

function safeParseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

interface CachedCommittedTimelineEntry {
  record: LocalMessageRecord
  currentUserId: string
  item: V2TimelineItem
}

interface CachedOutboxTimelineEntry {
  record: LocalOutboxRecord
  currentUserId: string
  item: V2TimelineItem
}

export interface RoomTimelineRoomCache {
  committedById: Map<string, CachedCommittedTimelineEntry>
  outboxByKey: Map<string, CachedOutboxTimelineEntry>
}

export type RoomTimelineCache = Map<string, RoomTimelineRoomCache>

export function createRoomTimelineCache(): RoomTimelineCache {
  return new Map()
}

export function clearRoomTimelineCache(cache: RoomTimelineCache, roomId?: string): void {
  if (roomId) {
    cache.delete(roomId)
    return
  }
  cache.clear()
}

export function buildRoomTimeline(
  messages: LocalMessageRecord[],
  outbox: LocalOutboxRecord[],
  currentUserId: string,
  options?: {
    blockedUserIds?: ReadonlySet<string> | readonly string[]
    hiddenMessageIds?: ReadonlySet<string> | readonly string[]
    joinAfterSeq?: string | null
    roomId?: string
    cache?: RoomTimelineCache
  }
): V2TimelineItem[] {
  const visibleBoundaryMessages = filterMessagesAfterJoinBoundary(messages, options?.joinAfterSeq)
  const { remaining } = reconcileOutboxWithMessages(outbox, visibleBoundaryMessages)
  const blockedSet = toStringSet(options?.blockedUserIds)
  const hiddenSet = toStringSet(options?.hiddenMessageIds)
  const items: V2TimelineItem[] = []

  const cacheKey = options?.roomId ?? visibleBoundaryMessages[0]?.roomId ?? remaining[0]?.roomId
  const prevRoomCache = options?.cache && cacheKey ? options.cache.get(cacheKey) : undefined
  const nextCommittedById = options?.cache && cacheKey ? new Map<string, CachedCommittedTimelineEntry>() : undefined
  const nextOutboxByKey = options?.cache && cacheKey ? new Map<string, CachedOutboxTimelineEntry>() : undefined

  for (const msg of visibleBoundaryMessages) {
    if (blockedSet.has(msg.senderId) || hiddenSet.has(msg.messageId)) {
      continue
    }
    const cached = prevRoomCache?.committedById.get(msg.messageId)
    if (cached && cached.currentUserId === currentUserId && isSameLocalMessageRecord(cached.record, msg)) {
      items.push(cached.item)
      nextCommittedById?.set(msg.messageId, cached)
      continue
    }

    const body = safeParseJson<ServerMessageBody>(msg.bodyJson, { text: '' })
    const mentions = safeParseJson<string[]>(msg.mentionsJson, [])
    const committedMs = Date.parse(msg.committedAt)
    const builtItem: V2TimelineItem = {
      key: msg.clientMessageId ? `client:${msg.clientMessageId.toLowerCase()}` : `msg:${msg.messageId}`,
      roomId: msg.roomId,
      messageId: msg.messageId,
      clientMessageId: msg.clientMessageId,
      seq: msg.seq,
      senderId: msg.senderId,
      senderType: msg.senderType,
      kind: msg.kind,
      body,
      text: formatMessagePreviewText(msg.kind, body),
      mentions,
      inReplyTo: msg.inReplyTo,
      committedAt: msg.committedAt,
      createdAtMs: Number.isFinite(committedMs) ? committedMs : 0,
      isSelf: msg.senderId === currentUserId,
      status: 'SENT',
      errorCode: null
    }
    items.push(builtItem)
    nextCommittedById?.set(msg.messageId, {
      record: msg,
      currentUserId,
      item: builtItem
    })
  }

  for (const pending of remaining) {
    const outboxKey = pending.clientMessageId.toLowerCase()
    const cached = prevRoomCache?.outboxByKey.get(outboxKey)
    if (cached && cached.currentUserId === currentUserId && isSameLocalOutboxRecord(cached.record, pending)) {
      items.push(cached.item)
      nextOutboxByKey?.set(outboxKey, cached)
      continue
    }

    const body = safeParseJson<OutgoingMessageBody>(pending.bodyJson, { text: '' })
    const mentions = safeParseJson<string[]>(pending.mentionsJson, [])
    const builtItem: V2TimelineItem = {
      key: `client:${outboxKey}`,
      roomId: pending.roomId,
      messageId: null,
      clientMessageId: pending.clientMessageId,
      seq: null,
      senderId: currentUserId,
      senderType: 'HUMAN',
      kind: pending.kind,
      body,
      text: formatMessagePreviewText(pending.kind, body),
      mentions,
      inReplyTo: pending.inReplyTo,
      committedAt: null,
      createdAtMs: pending.createdAt,
      isSelf: true,
      status: pending.status,
      errorCode: pending.errorCode
    }
    items.push(builtItem)
    nextOutboxByKey?.set(outboxKey, {
      record: pending,
      currentUserId,
      item: builtItem
    })
  }

  if (options?.cache && cacheKey && nextCommittedById && nextOutboxByKey) {
    options.cache.set(cacheKey, {
      committedById: nextCommittedById,
      outboxByKey: nextOutboxByKey
    })
  }

  return items
}

/**
 * 解析第三人消息的 inReplyTo 引用预览：
 * - 若目标消息缺失、已被屏蔽或发送者在屏蔽集合内，统一返回中性占位文案，绝不泄露正文、发送者或附件文件名。
 */
export function resolveQuotedMessagePreview(params: {
  replyToMessageId: string
  visibleTimelineById: Record<string, V2TimelineItem>
  blockedUserIds?: ReadonlySet<string> | readonly string[]
  joinAfterSeq?: string | null
  resolveSenderLabel: (userId: string) => string
}): string {
  const blockedSet = toStringSet(params.blockedUserIds)
  const target = params.visibleTimelineById[params.replyToMessageId]
  if (!target || blockedSet.has(target.senderId) || !isSeqAfterJoinBoundary(target.seq, params.joinAfterSeq)) {
    return MASKED_QUOTED_MESSAGE_PLACEHOLDER
  }
  const sender = params.resolveSenderLabel(target.senderId)
  const snippet = target.text.length > 80 ? `${target.text.slice(0, 80)}...` : target.text
  return `回复 ${sender}: ${snippet}`
}

/**
 * 计算会话列表的可见摘要 previewText（视图投影层屏蔽过滤，绝不删除本地缓存）：
 * - 跳过所有已屏蔽发送者或被服务端隐藏的消息（含本地缓存与 RoomSummary.previewMessage）
 * - 自动回退到同会话最新一条可见消息；若均不可见则返回空串（UI 展示“暂无消息”）
 */
export function resolveVisibleRoomPreviewText(params: {
  messages: LocalMessageRecord[]
  previewMessage?: ServerMessageDto | null
  blockedUserIds?: ReadonlySet<string> | readonly string[]
  hiddenMessageIds?: ReadonlySet<string> | readonly string[]
  joinAfterSeq?: string | null
}): string {
  const blockedSet = toStringSet(params.blockedUserIds)
  const hiddenSet = toStringSet(params.hiddenMessageIds)

  let latestLocal: LocalMessageRecord | null = null
  for (let i = params.messages.length - 1; i >= 0; i -= 1) {
    const candidate = params.messages[i]
    if (
      isSeqAfterJoinBoundary(candidate.seq, params.joinAfterSeq) &&
      !blockedSet.has(candidate.senderId) &&
      !hiddenSet.has(candidate.messageId)
    ) {
      latestLocal = candidate
      break
    }
  }

  const serverPreview =
    params.previewMessage &&
    isSeqAfterJoinBoundary(params.previewMessage.seq, params.joinAfterSeq) &&
    !blockedSet.has(params.previewMessage.senderId) &&
    !hiddenSet.has(params.previewMessage.messageId)
      ? params.previewMessage
      : null

  if (latestLocal && serverPreview) {
    if (compareSeq(serverPreview.seq, latestLocal.seq) > 0) {
      return formatMessagePreviewText(serverPreview.kind, serverPreview.body)
    }
    return formatMessagePreviewText(latestLocal.kind, safeParseJson(latestLocal.bodyJson, {}))
  }
  if (latestLocal) {
    return formatMessagePreviewText(latestLocal.kind, safeParseJson(latestLocal.bodyJson, {}))
  }
  if (serverPreview) {
    return formatMessagePreviewText(serverPreview.kind, serverPreview.body)
  }
  return ''
}

/**
 * 本地优先未读数计算（01-architecture §4.5 + #607 跳号兼容）：
 * - 若 readSeq >= roomLastSeq，未读数恒为 0
 * - 仅在无离线空洞可被证伪时，才允许以本机去重后的非本人且未屏蔽/隐藏可见消息数覆盖更高的 serverUnreadCount：
 *   1) 本地 (readSeq, roomLastSeq] 区间严格连续覆盖 readSeq+1..roomLastSeq；或
 *   2) 已通过 GET /messages 最新页记录权威连续覆盖区间 authoritativeCoverage，
 *      且 authoritativeCoverage.tailSeq >= roomLastSeq 且 authoritativeCoverage.startSeq <= readSeq
 * - 其余场景保守回退 max(localUnreadNonSelf, serverUnreadCount)，绝不低估或归零真实未读
 */
export function computeRoomUnreadCount(params: {
  messages: LocalMessageRecord[]
  readSeq: string
  roomLastSeq: string
  currentUserId: string
  serverUnreadCount: number
  hasMoreHistory?: boolean
  authoritativeCoverage?: { startSeq: string; tailSeq: string } | null
  blockedUserIds?: ReadonlySet<string> | readonly string[]
  hiddenMessageIds?: ReadonlySet<string> | readonly string[]
  directPeerUserId?: string | null
  joinAfterSeq?: string | null
}): number {
  const blockedSet = toStringSet(params.blockedUserIds)
  const hiddenSet = toStringSet(params.hiddenMessageIds)
  if (params.directPeerUserId && blockedSet.has(params.directPeerUserId)) {
    return 0
  }

  const joinBoundary = parseSeqBigInt(normalizeJoinAfterSeq(params.joinAfterSeq))
  const rawRead = parseSeqBigInt(params.readSeq || '0')
  const read = rawRead > joinBoundary ? rawRead : joinBoundary
  const last = parseSeqBigInt(params.roomLastSeq || '0')
  if (last === 0n || read >= last) {
    return 0
  }

  const safeServerUnread = Math.max(0, Math.trunc(params.serverUnreadCount))
  const boundedMessages = filterMessagesAfterJoinBoundary(params.messages, params.joinAfterSeq)
  if (boundedMessages.length === 0) {
    return safeServerUnread
  }

  const seenMessageIds = new Set<string>()
  const windowSeqSet = new Set<bigint>()
  let localUnreadNonSelf = 0
  for (const msg of boundedMessages) {
    if (seenMessageIds.has(msg.messageId)) {
      continue
    }
    seenMessageIds.add(msg.messageId)
    const seq = parseSeqBigInt(msg.seq)
    if (seq > read) {
      if (seq <= last) {
        windowSeqSet.add(seq)
      }
      if (msg.senderId !== params.currentUserId && !blockedSet.has(msg.senderId) && !hiddenSet.has(msg.messageId)) {
        localUnreadNonSelf += 1
      }
    }
  }

  const isStrictlyContiguous = BigInt(windowSeqSet.size) === last - read
  const authoritativeStart =
    typeof params.authoritativeCoverage?.startSeq === 'string' &&
    NUMERIC_SEQ_RE.test(params.authoritativeCoverage.startSeq.trim())
      ? BigInt(params.authoritativeCoverage.startSeq.trim())
      : null
  const authoritativeTail =
    typeof params.authoritativeCoverage?.tailSeq === 'string' &&
    NUMERIC_SEQ_RE.test(params.authoritativeCoverage.tailSeq.trim())
      ? BigInt(params.authoritativeCoverage.tailSeq.trim())
      : null
  const hasAuthoritativeCoverage =
    authoritativeStart !== null && authoritativeTail !== null && authoritativeTail >= last && authoritativeStart <= read

  if (isStrictlyContiguous || hasAuthoritativeCoverage) {
    return localUnreadNonSelf
  }

  return Math.max(localUnreadNonSelf, safeServerUnread)
}

/**
 * 会话列表排序：pinned DESC, updatedAt DESC, roomId ASC
 */
export function sortRooms<T extends Pick<V2RoomView, 'pinned' | 'updatedAt' | 'roomId'>>(rooms: T[]): T[] {
  return [...rooms].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
    if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt ? -1 : 1
    if (a.roomId === b.roomId) return 0
    return a.roomId < b.roomId ? -1 : 1
  })
}

/**
 * 通知按 (notificationId, version) 归并（notification-cursor-addendum-20261211.md）：
 * - 按 BigInt(version) 保留更高版本，绝不让旧版本覆盖 seen/decision 状态
 * - 同版本时合并非空 seenAt，不丢状态
 * - 按 createdAt DESC, notificationId DESC 稳定排序（seen/decision 永不改排位）
 */
export function mergeNotificationsByVersion(
  existing: NotificationItemDto[],
  incoming: NotificationItemDto[]
): NotificationItemDto[] {
  const byId = new Map<string, NotificationItemDto>()
  for (const item of existing) {
    byId.set(item.notificationId, item)
  }

  for (const next of incoming) {
    const prev = byId.get(next.notificationId)
    if (!prev) {
      byId.set(next.notificationId, next)
      continue
    }
    const prevVer = parseSeqBigInt(prev.version || '0')
    const nextVer = parseSeqBigInt(next.version || '0')
    if (nextVer > prevVer) {
      byId.set(next.notificationId, {
        ...next,
        seenAt: next.seenAt ?? prev.seenAt
      })
    } else if (nextVer === prevVer) {
      byId.set(next.notificationId, {
        ...prev,
        ...next,
        seenAt: next.seenAt ?? prev.seenAt
      })
    }
  }

  return Array.from(byId.values()).sort((a, b) => {
    if (a.createdAt !== b.createdAt) return a.createdAt > b.createdAt ? -1 : 1
    if (a.notificationId === b.notificationId) return 0
    return a.notificationId < b.notificationId ? 1 : -1
  })
}
