import { defineStore } from 'pinia'
import { computed, customRef, type Ref, ref, type ShallowRef, shallowRef } from 'vue'
import { resolveV2Endpoints } from '@/config/deployment'
import { formatBotTerminalTitle, resolveAccountLabel } from '@/core/accountLabel'
import { resolveAvatarDisplayUrl } from '@/core/api'
import { notifyBotTerminal } from '@/core/botTerminalNotifier'
import { getV2CoreContext, registerV2EpochResetHandler } from '@/core/context'
import { isDirectScopedRoom, isGroupScopedRoom, isTopicRoom } from '@/core/roomScope'
import {
  buildRoomTimeline,
  clampMonotonicReadSeq,
  clearRoomTimelineCache,
  compareSeq,
  computeRoomUnreadCount,
  createRoomTimelineCache,
  generateClientMessageId,
  maxSeq,
  mergeRoomMessages,
  minSeq,
  parseSeqBigInt,
  reconcileOutboxWithMessages,
  resolveVisibleRoomPreviewText,
  sortRooms
} from '@/core/seq'
import { useV2BotAdminStore } from '@/core/stores/botAdmin'
import { useV2ContactsStore } from '@/core/stores/contacts'
import { createGroupAdminActions } from '@/core/stores/groupAdminActions'
import { emitStoreEventAsync, emitStoreEventSync, onStoreEvent } from '@/core/stores/storeEvents'
import { createTopicActions, sortTopics } from '@/core/stores/topicActions'
import {
  assertHumanTextLimit,
  BOT_MUTED_ERROR_MESSAGE,
  BOT_NOT_FRIEND_ERROR_MESSAGE,
  BOT_POLICY_DENIED_FALLBACK,
  BOT_PRIVATE_ERROR_MESSAGE,
  type BotMode,
  type ChatMessageFramePayload,
  type ChatReadUpdatedFramePayload,
  formatMessagePreviewText,
  isBotAccount,
  isSupportedImageMime,
  MAX_ATTACHMENTS_PER_MESSAGE,
  MEMBER_MUTED_ERROR_MESSAGE,
  normalizeBotMode,
  normalizeMentions,
  type OutgoingMessageBody,
  outboxToCommittedRecord,
  ROOM_MUTED_ERROR_MESSAGE,
  type RoomMemberDto,
  type RoomSummaryDto,
  type RoomsChangedFramePayload,
  type ServerMessageDto,
  serverMessageToLocalRecord,
  type V2RoomView,
  type V2TimelineItem,
  type V2TopicSummary
} from '@/core/types'
import { MAX_ATTACHMENT_BYTES, MIN_ATTACHMENT_BYTES, type PickedFile } from '@/platform/contracts/file'
import { SessionEpochStaleError, V2HttpError } from '@/platform/contracts/http'
import type {
  LocalMessageRecord,
  LocalOutboxRecord,
  LocalReadPositionRecord,
  LocalRoomRecord,
  MessageKind
} from '@/platform/contracts/storage'

export interface V2InFlightUpload {
  uploadId: string
  roomId: string
  fileName: string
  kind: 'IMAGE' | 'FILE'
  loaded: number
  total: number
}

export interface V2IncomingAlert {
  roomId: string
  messageId: string
  senderId: string
  previewText: string
  timestamp: number
}

interface StoredPreviewMeta {
  remark?: string | null
  previewMessage?: ServerMessageDto | null
}

function encodeRoomPreview(remark: string | null, previewMessage: ServerMessageDto | null): string | null {
  if (!remark && !previewMessage) return null
  return JSON.stringify({ remark, previewMessage } satisfies StoredPreviewMeta)
}

function decodeRoomPreview(raw: string | null): StoredPreviewMeta {
  if (!raw) return {}
  try {
    return JSON.parse(raw) as StoredPreviewMeta
  } catch {
    return {}
  }
}

function sanitizeRoomPreviewJson(raw: string | null, clearPreviewMessage = false): string | null {
  const meta = decodeRoomPreview(raw)
  const previewMsg = clearPreviewMessage || !meta.previewMessage ? null : meta.previewMessage
  return encodeRoomPreview(meta.remark ?? null, previewMsg)
}

function clampServerUnreadCount(rawUnread: number, readSeq: string, roomLastSeq: string): number {
  const read = parseSeqBigInt(readSeq || '0')
  const last = parseSeqBigInt(roomLastSeq || '0')
  if (last <= read) {
    return 0
  }
  const maxPossible = last - read
  const bounded = Math.max(0, Math.trunc(rawUnread))
  if (BigInt(bounded) > maxPossible) {
    return Number(maxPossible)
  }
  return bounded
}

function isRoomForbiddenError(error: unknown): boolean {
  return error instanceof V2HttpError && error.status === 404 && error.code === 'ROOM_FORBIDDEN'
}

const POSITIVE_SEQ_RE = /^\d+$/

function parsePositiveSeqBigIntOrNull(raw?: string | null): bigint | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!POSITIVE_SEQ_RE.test(trimmed)) return null
  const value = BigInt(trimmed)
  return value > 0n ? value : null
}

interface KeyedShallowStore<V> {
  readonly ref: Ref<Record<string, V>>
  get(key: string): V | undefined
  set(key: string, value: V): void
  delete(key: string): void
  replaceAll(next: Record<string, V>): void
  values(): V[]
  clear(): void
}

function createKeyedShallowStore<V>(): KeyedShallowStore<V> {
  const target: Record<string, V> = {}
  const slots = new Map<string, ShallowRef<V | undefined>>()
  const keysVersion = ref(0)
  const resetVersion = ref(0)

  const getSlot = (key: string): ShallowRef<V | undefined> => {
    void resetVersion.value
    let slot = slots.get(key)
    if (!slot) {
      slot = shallowRef<V | undefined>(Object.hasOwn(target, key) ? target[key] : undefined)
      slots.set(key, slot)
    }
    return slot
  }

  const set = (key: string, value: V) => {
    const existed = Object.hasOwn(target, key)
    if (existed && Object.is(target[key], value)) {
      return
    }
    target[key] = value
    const slot = slots.get(key)
    if (slot) {
      slot.value = value
    }
    if (!existed) {
      keysVersion.value += 1
    }
  }

  const del = (key: string) => {
    if (!Object.hasOwn(target, key)) {
      return
    }
    delete target[key]
    const slot = slots.get(key)
    if (slot) {
      slot.value = undefined
    }
    keysVersion.value += 1
  }

  const replaceAll = (next: Record<string, V>) => {
    const safeNext = next ?? {}
    let keysChanged = false
    for (const key of Object.keys(target)) {
      if (!Object.hasOwn(safeNext, key)) {
        delete target[key]
        const slot = slots.get(key)
        if (slot) {
          slot.value = undefined
        }
        keysChanged = true
      }
    }
    for (const [key, value] of Object.entries(safeNext)) {
      const existed = Object.hasOwn(target, key)
      if (!existed || !Object.is(target[key], value)) {
        target[key] = value
        const slot = slots.get(key)
        if (slot) {
          slot.value = value
        }
        if (!existed) {
          keysChanged = true
        }
      }
    }
    if (keysChanged) {
      keysVersion.value += 1
    }
  }

  const clear = () => {
    const hadKeys = Object.keys(target).length > 0
    const hadSlots = slots.size > 0
    for (const key of Object.keys(target)) {
      delete target[key]
    }
    for (const slot of slots.values()) {
      slot.value = undefined
    }
    slots.clear()
    if (hadKeys) {
      keysVersion.value += 1
    }
    if (hadSlots) {
      resetVersion.value += 1
    }
  }

  const proxy = new Proxy(target, {
    get(t, prop, receiver) {
      if (
        typeof prop === 'string' &&
        prop !== '__v_isRef' &&
        prop !== '__v_isReactive' &&
        prop !== '__v_isReadonly' &&
        prop !== '__v_raw' &&
        !(prop in Object.prototype)
      ) {
        return getSlot(prop).value
      }
      return Reflect.get(t, prop, receiver)
    },
    set(_t, prop, value) {
      if (typeof prop === 'string') {
        set(prop, value as V)
        return true
      }
      return false
    },
    deleteProperty(_t, prop) {
      if (typeof prop === 'string') {
        del(prop)
        return true
      }
      return false
    },
    has(t, prop) {
      if (
        typeof prop === 'string' &&
        prop !== '__v_isRef' &&
        prop !== '__v_isReactive' &&
        prop !== '__v_isReadonly' &&
        prop !== '__v_raw' &&
        !(prop in Object.prototype)
      ) {
        void getSlot(prop).value
      }
      return Reflect.has(t, prop)
    },
    ownKeys(t) {
      void keysVersion.value
      return Reflect.ownKeys(t)
    },
    getOwnPropertyDescriptor(t, prop) {
      if (typeof prop === 'string') {
        void getSlot(prop).value
      }
      return Reflect.getOwnPropertyDescriptor(t, prop)
    }
  })

  const stateRef = customRef<Record<string, V>>(() => ({
    get() {
      return proxy
    },
    set(next) {
      replaceAll(next)
    }
  }))

  return {
    ref: stateRef,
    get(key: string) {
      return getSlot(key).value
    },
    set,
    delete: del,
    replaceAll,
    values() {
      void keysVersion.value
      const out: V[] = []
      for (const key of Object.keys(target)) {
        const val = getSlot(key).value
        if (val !== undefined) {
          out.push(val)
        }
      }
      return out
    },
    clear
  }
}

export const useV2ChatStore = defineStore('v2-chat', () => {
  const roomsStore = createKeyedShallowStore<LocalRoomRecord>()
  const roomsById = roomsStore.ref
  const botMode = ref<BotMode>('DIRECT_ONLY')
  const activeParentRoomId = ref<string | null>(null)
  const activeRoomId = ref<string | null>(null)
  const topicsByParentRoom = ref<Record<string, V2TopicSummary[]>>({})
  const loadingTopicsByParentRoom = ref<Record<string, boolean>>({})
  const serverTopicUnreadMentionByRoom = ref<Record<string, boolean>>({})
  const topicNotice = ref<string | null>(null)
  const messagesStore = createKeyedShallowStore<LocalMessageRecord[]>()
  const messagesByRoom = messagesStore.ref
  const outboxStore = createKeyedShallowStore<LocalOutboxRecord[]>()
  const outboxByRoom = outboxStore.ref
  const readPositionsStore = createKeyedShallowStore<LocalReadPositionRecord>()
  const readPositionsByRoom = readPositionsStore.ref
  const hasMoreStore = createKeyedShallowStore<boolean>()
  const hasMoreByRoom = hasMoreStore.ref
  const reachedHistoryStartStore = createKeyedShallowStore<boolean>()
  const reachedHistoryStartByRoom = reachedHistoryStartStore.ref
  // 仅通过 GET /messages 最新页（无 beforeSeq）记录的权威覆盖区间 [startSeq, tailSeq]，断连/重连/驱逐/重置时清空
  const authoritativeHistoryCoverageStore = createKeyedShallowStore<{ startSeq: string; tailSeq: string }>()
  const authoritativeHistoryCoverageByRoom = authoritativeHistoryCoverageStore.ref
  const loadingRooms = ref(false)
  const loadingMessagesByRoom = ref<Record<string, boolean>>({})
  const membersByRoom = ref<Record<string, RoomMemberDto[]>>({})
  const membersNextCursorByRoom = ref<Record<string, string | null>>({})
  const loadingMembersByRoom = ref<Record<string, boolean>>({})
  const pendingReplyByRoom = ref<Record<string, V2TimelineItem | null>>({})
  const inFlightUploads = ref<Record<string, V2InFlightUpload>>({})
  const lastIncomingAlert = ref<V2IncomingAlert | null>(null)
  // 视图层隐藏投影（如对端拉黑我导致的对称不可见）：绝不删除本地 T03 持久化历史
  const serverHiddenSendersStore = createKeyedShallowStore<string[]>()
  const serverHiddenSendersByRoom = serverHiddenSendersStore.ref
  const serverHiddenMessageIdsStore = createKeyedShallowStore<string[]>()
  const serverHiddenMessageIdsByRoom = serverHiddenMessageIdsStore.ref
  // 按 roomId 索引的不可变 V2TimelineItem 缓存（复用未变更历史消息对象引用，避免重复 JSON.parse）
  const timelineCache = createRoomTimelineCache()

  let selectRoomGen = 0
  let syncRoomsGen = 0
  const roomLifecycleGenByRoom = new Map<string, number>()
  const roomLoadGenByRoom = new Map<string, number>()
  const membersLoadGenByRoom = new Map<string, number>()
  const topicParentRoomIdByTopic = new Map<string, string>()
  const uploadAbortControllers = new Map<string, AbortController>()
  const inFlightHistoryByKey = new Map<string, Promise<{ messages: LocalMessageRecord[]; hasMore: boolean }>>()

  const getRoomLifecycleGen = (roomId: string): number => roomLifecycleGenByRoom.get(roomId) ?? 0

  const bumpRoomLifecycleGen = (roomId: string): number => {
    const next = (roomLifecycleGenByRoom.get(roomId) ?? 0) + 1
    roomLifecycleGenByRoom.set(roomId, next)
    const roomSegment = `:${roomId}:`
    for (const key of Array.from(inFlightHistoryByKey.keys())) {
      if (key.includes(roomSegment)) {
        inFlightHistoryByKey.delete(key)
      }
    }
    return next
  }

  const getCurrentUserId = (): string => {
    return getV2CoreContext().platform.auth.getSession()?.account.id ?? ''
  }

  const findTopicById = (topicId: string): V2TopicSummary | null => {
    for (const list of Object.values(topicsByParentRoom.value)) {
      const matched = list.find((t) => t.topicId === topicId)
      if (matched) return matched
    }
    return null
  }

  const setTopicsForParent = (parentRoomId: string, topics: V2TopicSummary[]): void => {
    for (const topic of topics) {
      topicParentRoomIdByTopic.set(topic.topicId, parentRoomId)
    }
    topicsByParentRoom.value = {
      ...topicsByParentRoom.value,
      [parentRoomId]: topics
    }
    const anyMention = topics.some((t) => t.hasUnreadMention)
    if (Boolean(serverTopicUnreadMentionByRoom.value[parentRoomId]) !== anyMention) {
      serverTopicUnreadMentionByRoom.value = {
        ...serverTopicUnreadMentionByRoom.value,
        [parentRoomId]: anyMention
      }
    }
  }

  const setLoadingTopicsForParent = (parentRoomId: string, loading: boolean): void => {
    loadingTopicsByParentRoom.value = {
      ...loadingTopicsByParentRoom.value,
      [parentRoomId]: loading
    }
  }

  const setTopicNotice = (message: string | null): void => {
    topicNotice.value = message
  }

  const updateTopicReadMention = (topicId: string, effectiveReadSeq: string): void => {
    const existingRoom = roomsStore.get(topicId)
    const found = findTopicById(topicId)
    const parentId = existingRoom?.parentRoomId ?? found?.parentRoomId ?? null
    if (!parentId) return
    const list = topicsByParentRoom.value[parentId]
    if (!list || list.length === 0) return
    let changed = false
    const updatedList = list.map((topic) => {
      if (topic.topicId !== topicId) return topic
      const lastMention = maxSeq(topic.lastMentionSeq || '0', existingRoom?.lastMentionSeq || '0')
      const nextRead = maxSeq(topic.readSeq || '0', effectiveReadSeq || '0')
      const nextHasUnreadMention = compareSeq(lastMention, nextRead) > 0
      if (topic.readSeq === nextRead && topic.hasUnreadMention === nextHasUnreadMention) {
        return topic
      }
      changed = true
      return {
        ...topic,
        readSeq: nextRead,
        hasUnreadMention: nextHasUnreadMention
      }
    })
    if (changed) {
      setTopicsForParent(parentId, updatedList)
    }
  }

  const ensureJoinedTopicRoom = async (
    topic: V2TopicSummary,
    epoch: number,
    memberEpoch?: string
  ): Promise<LocalRoomRecord> => {
    const ctx = getV2CoreContext()
    const parentRoom = roomsStore.get(topic.parentRoomId)
    const existing = roomsStore.get(topic.topicId)
    const nextLastSeq = maxSeq(existing?.roomLastSeq || '0', topic.roomLastSeq || '0')
    const nextMentionSeq = maxSeq(existing?.lastMentionSeq || '0', topic.lastMentionSeq || '0')
    const record: LocalRoomRecord = {
      roomId: topic.topicId,
      roomType: 'TOPIC',
      parentRoomId: topic.parentRoomId,
      parentRoomType: topic.parentRoomType,
      creatorId: topic.creatorId,
      lastMentionSeq: nextMentionSeq,
      name: topic.name,
      avatarUrl: null,
      ...(topic.announcement !== undefined
        ? { announcement: topic.announcement }
        : existing?.announcement !== undefined
          ? { announcement: existing.announcement }
          : {}),
      peerUserId: topic.parentRoomType === 'DIRECT' ? (parentRoom?.peerUserId ?? existing?.peerUserId ?? null) : null,
      ownerId: topic.parentRoomType === 'GROUP' ? (parentRoom?.ownerId ?? existing?.ownerId ?? null) : null,
      ...(topic.parentRoomType === 'GROUP' && (parentRoom?.myRole ?? existing?.myRole) !== undefined
        ? { myRole: parentRoom?.myRole ?? existing?.myRole }
        : {}),
      ...(topic.parentRoomType === 'GROUP' && (parentRoom?.allMuted ?? existing?.allMuted) !== undefined
        ? { allMuted: parentRoom?.allMuted ?? existing?.allMuted }
        : {}),
      ...(topic.parentRoomType === 'GROUP' &&
      (parentRoom?.mySpeakMutedUntil ?? existing?.mySpeakMutedUntil) !== undefined
        ? { mySpeakMutedUntil: parentRoom?.mySpeakMutedUntil ?? existing?.mySpeakMutedUntil }
        : {}),
      memberEpoch: memberEpoch ?? existing?.memberEpoch ?? '1',
      membershipVersion: existing?.membershipVersion ?? '1',
      joinAfterSeq: '0',
      pinned: false,
      muted: false,
      roomLastSeq: nextLastSeq,
      serverUnreadCount: 0,
      previewJson: existing?.previewJson ?? null,
      updatedAt: existing && existing.updatedAt > topic.updatedAt ? existing.updatedAt : topic.updatedAt
    }
    roomsById.value = {
      ...roomsById.value,
      [topic.topicId]: record
    }
    topicParentRoomIdByTopic.set(topic.topicId, topic.parentRoomId)
    if (ctx.platform.sessionEpoch.isCurrent(epoch)) {
      await ctx.platform.storage.upsertRooms([record], epoch).catch(() => {})
    }
    return record
  }

  const getBlockedSetForRoom = (roomId: string): Set<string> => {
    const room = roomsById.value[roomId]
    if (isGroupScopedRoom(room)) {
      return new Set<string>()
    }
    const contactsStore = useV2ContactsStore()
    const set = new Set<string>(contactsStore.blockedUserIds)
    const roomHidden = serverHiddenSendersByRoom.value[roomId]
    if (roomHidden) {
      for (const uid of roomHidden) {
        set.add(uid)
      }
    }
    return set
  }

  const getEffectiveBlockedUserIds = (roomId: string | null): string[] => {
    if (!roomId) {
      return [...useV2ContactsStore().blockedUserIds]
    }
    if (isGroupScopedRoom(roomsById.value[roomId])) {
      return []
    }
    return Array.from(getBlockedSetForRoom(roomId))
  }

  const clearRoomHiddenFilter = (roomId?: string): void => {
    if (!roomId) {
      serverHiddenSendersByRoom.value = {}
      serverHiddenMessageIdsByRoom.value = {}
      return
    }
    if (serverHiddenSendersByRoom.value[roomId]) {
      const next = { ...serverHiddenSendersByRoom.value }
      delete next[roomId]
      serverHiddenSendersByRoom.value = next
    }
    if (serverHiddenMessageIdsByRoom.value[roomId]) {
      const next = { ...serverHiddenMessageIdsByRoom.value }
      delete next[roomId]
      serverHiddenMessageIdsByRoom.value = next
    }
  }

  const reconcileServerVisibilityWindow = (
    roomId: string,
    merged: LocalMessageRecord[],
    incoming: LocalMessageRecord[],
    options: {
      beforeSeq?: string
      roomLastSeq: string
      hasMore: boolean
      hasHistoryStartSeqField?: boolean
      historyStartSeq?: string | null
    }
  ): void => {
    if (isGroupScopedRoom(roomsById.value[roomId])) {
      return
    }
    const currentUserId = getCurrentUserId()
    const boundedMerged = merged
    const incomingIds = new Set(incoming.map((m) => m.messageId))
    const incomingSenders = new Set(incoming.map((m) => m.senderId))

    const nextHiddenMsgs = new Set(serverHiddenMessageIdsByRoom.value[roomId] ?? [])
    const nextHiddenSenders = new Set(serverHiddenSendersByRoom.value[roomId] ?? [])

    // 任何服务端重新返回的消息/发送者立即可见（如解拉黑恢复）
    for (const id of incomingIds) {
      nextHiddenMsgs.delete(id)
    }
    for (const sid of incomingSenders) {
      nextHiddenSenders.delete(sid)
    }

    if (options.hasHistoryStartSeqField === true) {
      // 新版服务端显式返回 historyStartSeq（十进制串或 null）：仅对被连续扫描覆盖的 [provenLower, pageUpper] 区间推断对称屏蔽
      const provenLower = parsePositiveSeqBigIntOrNull(options.historyStartSeq)
      const roomLast = parsePositiveSeqBigIntOrNull(options.roomLastSeq)
      let pageUpper: bigint | null = null
      if (options.beforeSeq) {
        const beforeVal = parsePositiveSeqBigIntOrNull(options.beforeSeq)
        if (beforeVal !== null && beforeVal > 1n && roomLast !== null) {
          const candidateUpper = beforeVal - 1n
          pageUpper = candidateUpper > roomLast ? roomLast : candidateUpper
        }
      } else {
        pageUpper = roomLast
      }

      if (pageUpper !== null && provenLower !== null && provenLower <= pageUpper) {
        for (const msg of boundedMerged) {
          const seq = parseSeqBigInt(msg.seq)
          if (seq >= provenLower && seq <= pageUpper && !incomingIds.has(msg.messageId)) {
            nextHiddenMsgs.add(msg.messageId)
            if (msg.senderId && msg.senderId !== currentUserId) {
              nextHiddenSenders.add(msg.senderId)
            }
          }
        }
      }
    } else if (incoming.length > 0) {
      const lowerStr = minSeq(incoming)
      const latestIncomingSeq = incoming[incoming.length - 1]?.seq ?? '0'
      const upperStr = options.beforeSeq ? null : maxSeq(options.roomLastSeq || '0', latestIncomingSeq)
      if (lowerStr) {
        const lower = parseSeqBigInt(lowerStr)
        const beforeBound = options.beforeSeq ? parseSeqBigInt(options.beforeSeq) : null
        const upperBound = upperStr ? parseSeqBigInt(upperStr) : null
        for (const msg of boundedMerged) {
          const seq = parseSeqBigInt(msg.seq)
          const inWindow =
            beforeBound !== null
              ? seq >= lower && seq < beforeBound
              : upperBound !== null && seq >= lower && seq <= upperBound
          if (inWindow && !incomingIds.has(msg.messageId)) {
            nextHiddenMsgs.add(msg.messageId)
            if (msg.senderId && msg.senderId !== currentUserId) {
              nextHiddenSenders.add(msg.senderId)
            }
          }
        }
      }
    } else if (!options.beforeSeq && !options.hasMore && parseSeqBigInt(options.roomLastSeq || '0') > 0n) {
      // 仅针对最新页（未传 beforeSeq）且服务端返回空列表：该窗口内缓存消息均被对称屏蔽过滤；
      // 注意：向上翻页（传了 beforeSeq）返回空列表属于 T03 软裁剪边界，严禁隐藏本地历史！
      const upperBound = parseSeqBigInt(options.roomLastSeq)
      for (const msg of boundedMerged) {
        if (parseSeqBigInt(msg.seq) <= upperBound) {
          nextHiddenMsgs.add(msg.messageId)
          if (msg.senderId && msg.senderId !== currentUserId) {
            nextHiddenSenders.add(msg.senderId)
          }
        }
      }
    }

    if (nextHiddenMsgs.size > 0) {
      serverHiddenMessageIdsByRoom.value = {
        ...serverHiddenMessageIdsByRoom.value,
        [roomId]: Array.from(nextHiddenMsgs)
      }
    } else if (serverHiddenMessageIdsByRoom.value[roomId]) {
      const copy = { ...serverHiddenMessageIdsByRoom.value }
      delete copy[roomId]
      serverHiddenMessageIdsByRoom.value = copy
    }

    if (nextHiddenSenders.size > 0) {
      serverHiddenSendersByRoom.value = {
        ...serverHiddenSendersByRoom.value,
        [roomId]: Array.from(nextHiddenSenders)
      }
    } else if (serverHiddenSendersByRoom.value[roomId]) {
      const copy = { ...serverHiddenSendersByRoom.value }
      delete copy[roomId]
      serverHiddenSendersByRoom.value = copy
    }
  }

  const onBlockStateChanged = (userId: string, blocked: boolean): void => {
    if (blocked) {
      // 仅在私聊中清空对已屏蔽用户的待回复条（群聊不受 user_block 影响）
      let replyChanged = false
      const nextPending = { ...pendingReplyByRoom.value }
      for (const [roomId, item] of Object.entries(nextPending)) {
        if (isDirectScopedRoom(roomsById.value[roomId]) && item?.senderId === userId) {
          delete nextPending[roomId]
          replyChanged = true
        }
      }
      if (replyChanged) {
        pendingReplyByRoom.value = nextPending
      }
      return
    }

    // 解除屏蔽：同步清除可能残留的房间级隐藏投影，立即恢复本地缓存 T03 历史
    const nextSenders = { ...serverHiddenSendersByRoom.value }
    let sendersChanged = false
    for (const [roomId, list] of Object.entries(nextSenders)) {
      const filtered = list.filter((id) => id !== userId)
      if (filtered.length !== list.length) {
        sendersChanged = true
        if (filtered.length > 0) {
          nextSenders[roomId] = filtered
        } else {
          delete nextSenders[roomId]
        }
      }
    }
    if (sendersChanged) {
      serverHiddenSendersByRoom.value = nextSenders
    }

    const nextHiddenMsgs = { ...serverHiddenMessageIdsByRoom.value }
    let msgsChanged = false
    for (const [roomId, hiddenIds] of Object.entries(nextHiddenMsgs)) {
      const roomMsgs = messagesByRoom.value[roomId] ?? []
      const byId = new Map(roomMsgs.map((m) => [m.messageId, m]))
      const filtered = hiddenIds.filter((msgId) => byId.get(msgId)?.senderId !== userId)
      if (filtered.length !== hiddenIds.length) {
        msgsChanged = true
        if (filtered.length > 0) {
          nextHiddenMsgs[roomId] = filtered
        } else {
          delete nextHiddenMsgs[roomId]
        }
      }
    }
    if (msgsChanged) {
      serverHiddenMessageIdsByRoom.value = nextHiddenMsgs
    }
  }

  const buildRoomView = (
    room: LocalRoomRecord,
    deps: {
      apiBaseUrl: string
      currentUserId: string
      usersById: ReturnType<typeof useV2ContactsStore>['usersById']
      contactsById: ReturnType<typeof useV2ContactsStore>['contactByUserId']
    }
  ): V2RoomView => {
    const isTopic = isTopicRoom(room)
    const parentRoom = isTopic && room.parentRoomId ? roomsStore.get(room.parentRoomId) : undefined
    const effectivePeerUserId =
      room.peerUserId ?? (isTopic && room.parentRoomType === 'DIRECT' ? (parentRoom?.peerUserId ?? null) : null)
    const previewMeta = decodeRoomPreview(room.previewJson)
    const parentPreviewMeta = parentRoom ? decodeRoomPreview(parentRoom.previewJson) : {}
    const peerUser = effectivePeerUserId ? (deps.usersById[effectivePeerUserId] ?? null) : null
    const contactEntry = effectivePeerUserId ? deps.contactsById[effectivePeerUserId] : undefined
    const remark =
      contactEntry !== undefined
        ? (contactEntry.remark ?? null)
        : (previewMeta.remark ?? parentPreviewMeta.remark ?? null)

    const messages = messagesStore.get(room.roomId) ?? []
    const blockedSet = getBlockedSetForRoom(room.roomId)
    const hiddenMsgIds = serverHiddenMessageIdsStore.get(room.roomId) ?? []
    const readPos = readPositionsStore.get(room.roomId)
    const readSeq = readPos?.readSeq ?? '0'
    const unreadCount = isTopic
      ? 0
      : computeRoomUnreadCount({
          messages,
          readSeq,
          roomLastSeq: room.roomLastSeq,
          currentUserId: deps.currentUserId,
          serverUnreadCount: room.serverUnreadCount,
          hasMoreHistory: reachedHistoryStartStore.get(room.roomId) ? false : hasMoreStore.get(room.roomId),
          authoritativeCoverage: authoritativeHistoryCoverageStore.get(room.roomId) ?? null,
          blockedUserIds: blockedSet,
          hiddenMessageIds: hiddenMsgIds,
          directPeerUserId: room.roomType === 'DIRECT' ? effectivePeerUserId : null
        })

    const previewText = resolveVisibleRoomPreviewText({
      messages,
      previewMessage: previewMeta.previewMessage ?? null,
      blockedUserIds: blockedSet,
      hiddenMessageIds: hiddenMsgIds
    })

    const displayName =
      room.roomType === 'DIRECT'
        ? remark || peerUser?.displayName || peerUser?.username || room.name || effectivePeerUserId || room.roomId
        : room.name || room.roomId
    const rawAvatar = room.roomType === 'DIRECT' ? (peerUser?.avatarUrl ?? room.avatarUrl) : room.avatarUrl

    const loadedTopics = !isTopic ? topicsByParentRoom.value[room.roomId] : undefined
    const hasTopicUnreadMention = !isTopic
      ? loadedTopics !== undefined
        ? loadedTopics.some((t) => t.hasUnreadMention)
        : Boolean(serverTopicUnreadMentionByRoom.value[room.roomId])
      : false

    const effectiveOwnerId =
      isTopic && room.parentRoomType === 'GROUP' ? (parentRoom?.ownerId ?? room.ownerId) : room.ownerId
    const effectiveMyRole =
      isTopic && room.parentRoomType === 'GROUP' ? (parentRoom?.myRole ?? room.myRole) : room.myRole
    const effectiveAllMuted =
      isTopic && room.parentRoomType === 'GROUP' ? (parentRoom?.allMuted ?? room.allMuted) : room.allMuted
    const effectiveMySpeakMutedUntil =
      isTopic && room.parentRoomType === 'GROUP'
        ? (parentRoom?.mySpeakMutedUntil ?? room.mySpeakMutedUntil)
        : room.mySpeakMutedUntil

    return {
      ...room,
      peerUserId: effectivePeerUserId,
      ownerId: effectiveOwnerId,
      ...(effectiveMyRole !== undefined ? { myRole: effectiveMyRole } : {}),
      ...(effectiveAllMuted !== undefined ? { allMuted: effectiveAllMuted } : {}),
      ...(effectiveMySpeakMutedUntil !== undefined ? { mySpeakMutedUntil: effectiveMySpeakMutedUntil } : {}),
      readSeq,
      remark,
      peerUser,
      displayName,
      displayAvatarUrl: resolveAvatarDisplayUrl(rawAvatar, deps.apiBaseUrl),
      previewText,
      unreadCount,
      hasTopicUnreadMention
    }
  }

  const sortedRooms = computed<V2RoomView[]>(() => {
    const ctx = getV2CoreContext()
    const endpoints = resolveV2Endpoints({ runtimePlatform: ctx.platform.runtime.runtimePlatform })
    const currentUserId = getCurrentUserId()

    const contactsStore = useV2ContactsStore()
    const deps = {
      apiBaseUrl: endpoints.apiBaseUrl,
      currentUserId,
      usersById: contactsStore.usersById,
      contactsById: contactsStore.contactByUserId
    }

    const views: V2RoomView[] = roomsStore
      .values()
      .filter((room) => !isTopicRoom(room))
      .map((room) => buildRoomView(room, deps))
    return sortRooms(views)
  })

  const effectiveActiveParentRoomId = computed<string | null>(() => {
    if (activeParentRoomId.value) return activeParentRoomId.value
    const curId = activeRoomId.value
    if (!curId) return null
    const stored = roomsStore.get(curId)
    if (stored) {
      return isTopicRoom(stored) ? (stored.parentRoomId ?? null) : stored.roomId
    }
    const topic = findTopicById(curId)
    return topic ? topic.parentRoomId : curId
  })

  const activeParentRoom = computed<V2RoomView | null>(() => {
    const parentId = effectiveActiveParentRoomId.value
    if (!parentId) return null
    const room = roomsStore.get(parentId)
    if (!room) return null
    const ctx = getV2CoreContext()
    const endpoints = resolveV2Endpoints({ runtimePlatform: ctx.platform.runtime.runtimePlatform })
    const contactsStore = useV2ContactsStore()
    return buildRoomView(room, {
      apiBaseUrl: endpoints.apiBaseUrl,
      currentUserId: getCurrentUserId(),
      usersById: contactsStore.usersById,
      contactsById: contactsStore.contactByUserId
    })
  })

  const activeTopic = computed<V2TopicSummary | null>(() => {
    const curId = activeRoomId.value
    if (!curId) return null
    const parentId = effectiveActiveParentRoomId.value
    if (parentId && curId === parentId) return null
    if (parentId) {
      const fromParent = (topicsByParentRoom.value[parentId] ?? []).find((t) => t.topicId === curId)
      if (fromParent) return fromParent
    }
    return findTopicById(curId)
  })

  const isActiveTopicUnjoined = computed<boolean>(() => Boolean(activeTopic.value && !activeTopic.value.joined))

  const activeRoom = computed<V2RoomView | null>(() => {
    const roomId = activeRoomId.value
    if (!roomId) return null
    const ctx = getV2CoreContext()
    const endpoints = resolveV2Endpoints({ runtimePlatform: ctx.platform.runtime.runtimePlatform })
    const contactsStore = useV2ContactsStore()
    const deps = {
      apiBaseUrl: endpoints.apiBaseUrl,
      currentUserId: getCurrentUserId(),
      usersById: contactsStore.usersById,
      contactsById: contactsStore.contactByUserId
    }
    const room = roomsStore.get(roomId)
    if (room) {
      return buildRoomView(room, deps)
    }
    const topic = activeTopic.value
    if (!topic) return null
    const parent = roomsStore.get(topic.parentRoomId)
    const synthetic: LocalRoomRecord = {
      roomId: topic.topicId,
      roomType: 'TOPIC',
      parentRoomId: topic.parentRoomId,
      parentRoomType: topic.parentRoomType,
      creatorId: topic.creatorId,
      lastMentionSeq: topic.lastMentionSeq ?? '0',
      name: topic.name,
      avatarUrl: null,
      peerUserId: topic.parentRoomType === 'DIRECT' ? (parent?.peerUserId ?? null) : null,
      ownerId: topic.parentRoomType === 'GROUP' ? (parent?.ownerId ?? null) : null,
      ...(topic.parentRoomType === 'GROUP' && parent?.myRole !== undefined ? { myRole: parent.myRole } : {}),
      ...(topic.parentRoomType === 'GROUP' && parent?.allMuted !== undefined ? { allMuted: parent.allMuted } : {}),
      ...(topic.parentRoomType === 'GROUP' && parent?.mySpeakMutedUntil !== undefined
        ? { mySpeakMutedUntil: parent.mySpeakMutedUntil }
        : {}),
      memberEpoch: '1',
      membershipVersion: '1',
      joinAfterSeq: '0',
      pinned: false,
      muted: false,
      roomLastSeq: topic.roomLastSeq ?? '0',
      serverUnreadCount: 0,
      previewJson: null,
      updatedAt: topic.updatedAt
    }
    return buildRoomView(synthetic, deps)
  })

  const activeTimeline = computed<V2TimelineItem[]>(() => {
    const roomId = activeRoomId.value
    if (!roomId || isActiveTopicUnjoined.value) return []
    return buildRoomTimeline(messagesStore.get(roomId) ?? [], outboxStore.get(roomId) ?? [], getCurrentUserId(), {
      blockedUserIds: getBlockedSetForRoom(roomId),
      hiddenMessageIds: serverHiddenMessageIdsStore.get(roomId) ?? [],
      roomId,
      cache: timelineCache
    })
  })

  const mergeRoomOutboxRecords = (
    inMemory: LocalOutboxRecord[],
    fromStorage: LocalOutboxRecord[]
  ): LocalOutboxRecord[] => {
    const byId = new Map<string, LocalOutboxRecord>()
    for (const item of fromStorage) {
      byId.set(item.clientMessageId.toLowerCase(), item)
    }
    // 保留内存中更新的 SENDING / FAILED 状态，避免存储旧快照覆盖在途发消息
    for (const item of inMemory) {
      byId.set(item.clientMessageId.toLowerCase(), item)
    }
    return Array.from(byId.values()).sort((a, b) => a.createdAt - b.createdAt)
  }

  const applyReadPositionMonotonic = async (
    roomId: string,
    candidateReadSeq: string,
    memberEpoch: string,
    epoch: number,
    roomLastSeq?: string | null
  ): Promise<string> => {
    const ctx = getV2CoreContext()
    if (!ctx.platform.sessionEpoch.isCurrent(epoch)) {
      return '0'
    }
    const existing = readPositionsByRoom.value[roomId]
    const nextEpochNum = parseSeqBigInt(memberEpoch)
    let effectiveReadSeq: string
    if (existing) {
      const existingEpochNum = parseSeqBigInt(existing.memberEpoch)
      if (nextEpochNum < existingEpochNum) {
        return existing.readSeq
      }
      if (nextEpochNum === existingEpochNum) {
        effectiveReadSeq = clampMonotonicReadSeq({
          currentReadSeq: existing.readSeq,
          candidateReadSeq,
          roomLastSeq
        })
        if (compareSeq(effectiveReadSeq, existing.readSeq) <= 0) {
          updateTopicReadMention(roomId, existing.readSeq)
          return existing.readSeq
        }
      } else {
        effectiveReadSeq = clampMonotonicReadSeq({
          candidateReadSeq,
          roomLastSeq
        })
      }
    } else {
      effectiveReadSeq = clampMonotonicReadSeq({
        candidateReadSeq,
        roomLastSeq
      })
    }

    readPositionsByRoom.value = {
      ...readPositionsByRoom.value,
      [roomId]: {
        roomId,
        readSeq: effectiveReadSeq,
        memberEpoch: nextEpochNum.toString()
      }
    }
    updateTopicReadMention(roomId, effectiveReadSeq)

    await ctx.platform.storage
      .upsertReadPosition(roomId, effectiveReadSeq, nextEpochNum.toString(), epoch)
      .catch(() => {})
    return effectiveReadSeq
  }

  const mergeRoomMessagesInMemory = async (
    roomId: string,
    incoming: LocalMessageRecord[],
    epoch: number
  ): Promise<{ merged: LocalMessageRecord[]; filteredIncoming: LocalMessageRecord[] }> => {
    const ctx = getV2CoreContext()
    if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return { merged: [], filteredIncoming: [] }
    const existing = messagesStore.get(roomId) ?? []
    const merged = mergeRoomMessages(existing, incoming)
    messagesStore.set(roomId, merged)

    const currentOutbox = outboxStore.get(roomId) ?? []
    if (currentOutbox.length > 0) {
      const { remaining, claimedIds } = reconcileOutboxWithMessages(currentOutbox, merged)
      if (claimedIds.length > 0) {
        outboxStore.set(roomId, remaining)
        for (const cid of claimedIds) {
          await ctx.platform.storage.removeOutboxItem(cid, epoch).catch(() => {})
          if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return { merged: [], filteredIncoming: [] }
        }
      }
    }

    return { merged, filteredIncoming: incoming }
  }

  const mergeAndPersistRoomMessages = async (
    roomId: string,
    incoming: LocalMessageRecord[],
    epoch: number
  ): Promise<LocalMessageRecord[]> => {
    const ctx = getV2CoreContext()
    if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return []
    const { merged, filteredIncoming } = await mergeRoomMessagesInMemory(roomId, incoming, epoch)
    if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return []
    if (filteredIncoming.length > 0) {
      await ctx.platform.storage.upsertMessages(filteredIncoming, epoch).catch(() => {})
    }
    return merged
  }

  const hydrateFromStorage = async (expectedEpoch?: number): Promise<void> => {
    const ctx = getV2CoreContext()
    const epoch = expectedEpoch ?? ctx.platform.sessionEpoch.current
    if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return

    try {
      const hasBatchReadPositions = typeof ctx.platform.storage.listReadPositions === 'function'
      const [storedRooms, storedOutbox, storedReadPositions] = await Promise.all([
        ctx.platform.storage.listRooms(epoch),
        ctx.platform.storage.listOutboxItems(undefined, epoch),
        hasBatchReadPositions ? ctx.platform.storage.listReadPositions!(epoch).catch(() => null) : Promise.resolve(null)
      ])
      if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return

      const readPosByRoomMap =
        storedReadPositions !== null
          ? new Map<string, LocalReadPositionRecord>(storedReadPositions.map((rp) => [rp.roomId, rp]))
          : null

      const nextRooms: Record<string, LocalRoomRecord> = {}
      const nextReadPos: Record<string, LocalReadPositionRecord> = {}
      for (const rawRoom of storedRooms) {
        const room: LocalRoomRecord = {
          ...rawRoom
        }
        nextRooms[room.roomId] = room
        if (isTopicRoom(room) && room.parentRoomId) {
          topicParentRoomIdByTopic.set(room.roomId, room.parentRoomId)
        }
        const rp = readPosByRoomMap
          ? (readPosByRoomMap.get(room.roomId) ?? null)
          : await ctx.platform.storage.getReadPosition(room.roomId, epoch).catch(() => null)
        if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return
        if (rp && parseSeqBigInt(rp.memberEpoch || '0') >= parseSeqBigInt(room.memberEpoch || '0')) {
          nextReadPos[room.roomId] = rp
        }
      }
      if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return
      roomsById.value = nextRooms
      readPositionsByRoom.value = nextReadPos

      const nextOutbox: Record<string, LocalOutboxRecord[]> = {}
      for (const item of storedOutbox) {
        const ownerRoom = nextRooms[item.roomId]
        if (!ownerRoom) continue
        if (parseSeqBigInt(item.memberEpoch || '0') < parseSeqBigInt(ownerRoom.memberEpoch || '0')) continue
        const list = nextOutbox[item.roomId] ?? []
        list.push(item)
        nextOutbox[item.roomId] = list
      }
      outboxByRoom.value = nextOutbox
    } catch (error) {
      if (error instanceof SessionEpochStaleError) return
      throw error
    }
  }

  const toLocalRoomRecord = (
    dto: RoomSummaryDto,
    existingRoom: LocalRoomRecord | undefined,
    effectiveReadSeq: string
  ): LocalRoomRecord => {
    const effectiveLastSeq = maxSeq(existingRoom?.roomLastSeq || '0', dto.roomLastSeq || '0')
    const effectiveUpdatedAt =
      existingRoom && existingRoom.updatedAt > dto.updatedAt ? existingRoom.updatedAt : dto.updatedAt
    // 若本地 readSeq 已推进到 >= effectiveLastSeq，或高于 dto.readSeq，绝不让过期快照复活旧未读数
    const effectiveServerUnread = clampServerUnreadCount(
      dto.visibleUnreadCount ?? 0,
      effectiveReadSeq,
      effectiveLastSeq
    )
    const safePreviewMessage = dto.previewMessage ?? null

    const myRole = dto.myRole !== undefined ? dto.myRole : existingRoom?.myRole
    const allMuted = dto.allMuted !== undefined ? Boolean(dto.allMuted) : existingRoom?.allMuted
    const mySpeakMutedUntil =
      dto.mySpeakMutedUntil !== undefined ? dto.mySpeakMutedUntil : existingRoom?.mySpeakMutedUntil

    return {
      roomId: dto.roomId,
      roomType: dto.roomType,
      ...(dto.parentRoomId !== undefined
        ? { parentRoomId: dto.parentRoomId }
        : existingRoom?.parentRoomId !== undefined
          ? { parentRoomId: existingRoom.parentRoomId }
          : {}),
      ...(dto.parentRoomType !== undefined
        ? { parentRoomType: dto.parentRoomType }
        : existingRoom?.parentRoomType !== undefined
          ? { parentRoomType: existingRoom.parentRoomType }
          : {}),
      ...(dto.creatorId !== undefined
        ? { creatorId: dto.creatorId }
        : existingRoom?.creatorId !== undefined
          ? { creatorId: existingRoom.creatorId }
          : {}),
      ...(dto.lastMentionSeq !== undefined
        ? { lastMentionSeq: dto.lastMentionSeq }
        : existingRoom?.lastMentionSeq !== undefined
          ? { lastMentionSeq: existingRoom.lastMentionSeq }
          : {}),
      name: dto.name ?? '',
      avatarUrl: dto.avatarUrl ?? null,
      ...(dto.announcement !== undefined
        ? { announcement: dto.announcement }
        : existingRoom?.announcement !== undefined
          ? { announcement: existingRoom.announcement }
          : {}),
      peerUserId: dto.peerUserId ?? null,
      ownerId: dto.ownerId ?? null,
      ...(myRole !== undefined ? { myRole } : {}),
      ...(allMuted !== undefined ? { allMuted } : {}),
      ...(mySpeakMutedUntil !== undefined ? { mySpeakMutedUntil } : {}),
      memberEpoch: dto.memberEpoch,
      membershipVersion: dto.membershipVersion,
      joinAfterSeq: dto.joinAfterSeq ?? existingRoom?.joinAfterSeq ?? '0',
      pinned: Boolean(dto.pinned),
      muted: Boolean(dto.muted),
      roomLastSeq: effectiveLastSeq,
      serverUnreadCount: effectiveServerUnread,
      previewJson: encodeRoomPreview(dto.remark ?? null, safePreviewMessage),
      updatedAt: effectiveUpdatedAt
    }
  }

  const cancelUpload = (uploadId: string): void => {
    const ctrl = uploadAbortControllers.get(uploadId)
    if (ctrl) {
      uploadAbortControllers.delete(uploadId)
      ctrl.abort()
    }
    if (inFlightUploads.value[uploadId]) {
      const next = { ...inFlightUploads.value }
      delete next[uploadId]
      inFlightUploads.value = next
    }
  }

  const cancelRoomUploads = (roomId: string): void => {
    for (const [id, item] of Object.entries(inFlightUploads.value)) {
      if (item.roomId === roomId) {
        cancelUpload(id)
      }
    }
  }

  const clearRoomScopedMemoryProjections = (
    roomId: string,
    epochFence?: { revokedMemberEpoch?: string; nextMemberEpoch?: string }
  ): void => {
    bumpRoomLifecycleGen(roomId)
    cancelRoomUploads(roomId)
    roomLoadGenByRoom.delete(roomId)
    membersLoadGenByRoom.delete(roomId)
    clearRoomTimelineCache(timelineCache, roomId)
    emitStoreEventSync('room:evicted', { roomId, epochFence })

    messagesStore.delete(roomId)
    outboxStore.delete(roomId)
    readPositionsStore.delete(roomId)
    hasMoreStore.delete(roomId)
    reachedHistoryStartStore.delete(roomId)
    authoritativeHistoryCoverageStore.delete(roomId)

    const nextLoadingMessages = { ...loadingMessagesByRoom.value }
    delete nextLoadingMessages[roomId]
    loadingMessagesByRoom.value = nextLoadingMessages

    const nextMembers = { ...membersByRoom.value }
    delete nextMembers[roomId]
    membersByRoom.value = nextMembers

    const nextMembersCursor = { ...membersNextCursorByRoom.value }
    delete nextMembersCursor[roomId]
    membersNextCursorByRoom.value = nextMembersCursor

    const nextLoadingMembers = { ...loadingMembersByRoom.value }
    delete nextLoadingMembers[roomId]
    loadingMembersByRoom.value = nextLoadingMembers

    const nextPendingReply = { ...pendingReplyByRoom.value }
    delete nextPendingReply[roomId]
    pendingReplyByRoom.value = nextPendingReply

    clearRoomHiddenFilter(roomId)

    if (lastIncomingAlert.value?.roomId === roomId) {
      lastIncomingAlert.value = null
    }
  }

  const purgeRoomForEpochAdvance = async (roomId: string, epoch: number, nextMemberEpoch?: string): Promise<void> => {
    const ctx = getV2CoreContext()
    const prevEpoch = roomsById.value[roomId]?.memberEpoch
    clearRoomScopedMemoryProjections(
      roomId,
      nextMemberEpoch ? { nextMemberEpoch } : prevEpoch ? { revokedMemberEpoch: prevEpoch } : undefined
    )
    if (ctx.platform.sessionEpoch.isCurrent(epoch)) {
      await ctx.platform.storage.deleteRoom(roomId, epoch).catch(() => {})
    }
  }

  const evictRoomLocalState = async (
    roomId: string,
    epoch: number,
    revokedMemberEpoch?: string,
    options?: { skipActiveFallback?: boolean }
  ): Promise<void> => {
    const ctx = getV2CoreContext()
    const targetRoom = roomsById.value[roomId]
    const cachedTopic = findTopicById(roomId)
    const mappedParentId = topicParentRoomIdByTopic.get(roomId) ?? null
    const isTargetTopic = isTopicRoom(targetRoom) || Boolean(cachedTopic) || Boolean(mappedParentId)
    const targetParentId = targetRoom?.parentRoomId ?? cachedTopic?.parentRoomId ?? mappedParentId
    const prevEpoch = revokedMemberEpoch ?? targetRoom?.memberEpoch

    // 若驱逐的是父房（如解散群/退群/被踢），先收集全部子话题 ID 同步联动清理缓存
    const childTopicIds = new Set<string>()
    if (!isTargetTopic) {
      for (const topic of topicsByParentRoom.value[roomId] ?? []) {
        childTopicIds.add(topic.topicId)
      }
      for (const rec of roomsStore.values()) {
        if (isTopicRoom(rec) && rec.parentRoomId === roomId) {
          childTopicIds.add(rec.roomId)
        }
      }
      for (const [mappedTopicId, mappedPid] of topicParentRoomIdByTopic.entries()) {
        if (mappedPid === roomId) {
          childTopicIds.add(mappedTopicId)
        }
      }
    }

    clearRoomScopedMemoryProjections(roomId, prevEpoch ? { revokedMemberEpoch: prevEpoch } : undefined)
    for (const childId of childTopicIds) {
      const childEpoch = roomsById.value[childId]?.memberEpoch
      clearRoomScopedMemoryProjections(childId, childEpoch ? { revokedMemberEpoch: childEpoch } : undefined)
    }

    const nextRooms = { ...roomsById.value }
    delete nextRooms[roomId]
    for (const childId of childTopicIds) {
      delete nextRooms[childId]
    }
    roomsById.value = nextRooms

    let shouldFallbackToParent = false
    if (!isTargetTopic) {
      for (const childId of childTopicIds) {
        topicParentRoomIdByTopic.delete(childId)
      }
      if (topicsByParentRoom.value[roomId]) {
        const nextTopics = { ...topicsByParentRoom.value }
        delete nextTopics[roomId]
        topicsByParentRoom.value = nextTopics
      }
      if (loadingTopicsByParentRoom.value[roomId] !== undefined) {
        const nextLoading = { ...loadingTopicsByParentRoom.value }
        delete nextLoading[roomId]
        loadingTopicsByParentRoom.value = nextLoading
      }
      if (serverTopicUnreadMentionByRoom.value[roomId] !== undefined) {
        const nextMentions = { ...serverTopicUnreadMentionByRoom.value }
        delete nextMentions[roomId]
        serverTopicUnreadMentionByRoom.value = nextMentions
      }
      if (activeParentRoomId.value === roomId) {
        activeParentRoomId.value = null
      }
      if (activeRoomId.value === roomId || (activeRoomId.value && childTopicIds.has(activeRoomId.value))) {
        activeRoomId.value = null
      }
    } else {
      // 驱逐子话题时同步降级父房右栏对应条目的 joined / hasUnreadMention 并重算父房聚合提醒
      if (targetParentId && topicsByParentRoom.value[targetParentId]) {
        const currentParentTopics = topicsByParentRoom.value[targetParentId]
        if (currentParentTopics.some((t) => t.topicId === roomId && (t.joined || t.hasUnreadMention))) {
          setTopicsForParent(
            targetParentId,
            currentParentTopics.map((t) =>
              t.topicId === roomId ? { ...t, joined: false, hasUnreadMention: false } : t
            )
          )
        }
      }
      topicParentRoomIdByTopic.delete(roomId)

      if (activeRoomId.value === roomId) {
        if (targetParentId && nextRooms[targetParentId]) {
          if (options?.skipActiveFallback) {
            activeRoomId.value = null
          } else {
            shouldFallbackToParent = true
            activeParentRoomId.value = targetParentId
            activeRoomId.value = targetParentId
            setTopicNotice('当前话题已不可访问，已返回主对话')
          }
        } else {
          // 父房已缺失或不可用：同步清空双焦点
          activeRoomId.value = null
          activeParentRoomId.value = null
        }
      }
    }

    if (ctx.platform.sessionEpoch.isCurrent(epoch)) {
      await ctx.platform.storage.deleteRoom(roomId, epoch).catch(() => {})
      for (const childId of childTopicIds) {
        if (!ctx.platform.sessionEpoch.isCurrent(epoch)) break
        await ctx.platform.storage.deleteRoom(childId, epoch).catch(() => {})
      }
    }

    if (
      shouldFallbackToParent &&
      targetParentId &&
      roomsById.value[targetParentId] &&
      ctx.platform.sessionEpoch.isCurrent(epoch) &&
      activeRoomId.value === targetParentId
    ) {
      await selectRoom(targetParentId).catch(() => {})
    }
  }

  const syncRooms = async (expectedEpoch?: number): Promise<V2RoomView[]> => {
    const ctx = getV2CoreContext()
    const epoch = expectedEpoch ?? ctx.platform.sessionEpoch.current
    if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return []

    const gen = ++syncRoomsGen
    loadingRooms.value = true
    try {
      const fetched: RoomSummaryDto[] = []
      const seenCursors = new Set<string>()
      let cursor: string | undefined
      let completedAuthoritatively = false
      for (let page = 0; page < 20; page += 1) {
        const resp = await ctx.api.listRooms({ cursor, limit: 50 }, epoch)
        ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.syncRooms')
        if (page === 0 && !cursor && gen === syncRoomsGen) {
          botMode.value = normalizeBotMode(resp.data.botMode)
        }
        fetched.push(...resp.data.items)
        const nextCursor = resp.data.nextCursor
        const pageHasMore = (resp.data as { hasMore?: boolean }).hasMore
        if (!nextCursor && pageHasMore !== true) {
          completedAuthoritatively = true
          break
        }
        if (!nextCursor || seenCursors.has(nextCursor)) {
          break
        }
        seenCursors.add(nextCursor)
        cursor = nextCursor
      }
      if (gen !== syncRoomsGen || !ctx.platform.sessionEpoch.isCurrent(epoch)) {
        return sortedRooms.value
      }

      const fetchedIds = new Set(fetched.map((item) => item.roomId))
      const prevRoomsSnapshot = { ...roomsById.value }
      const prevIds = Object.keys(prevRoomsSnapshot)
      const nextRoomsMap: Record<string, LocalRoomRecord> = completedAuthoritatively ? {} : { ...roomsById.value }
      const toPersist: LocalRoomRecord[] = []
      const peerIds: string[] = []
      const nextServerTopicMentions = { ...serverTopicUnreadMentionByRoom.value }
      const rejoinedParentIds = new Set<string>()

      for (const dto of fetched) {
        const existingRoom = roomsById.value[dto.roomId]
        const dtoEpochNum = parseSeqBigInt(dto.memberEpoch || '0')
        const existingEpochNum = existingRoom ? parseSeqBigInt(existingRoom.memberEpoch || '0') : 0n
        if (existingRoom && dtoEpochNum < existingEpochNum) {
          // 绝不让过期低代次列表快照倒退已升级的房间 memberEpoch
          nextRoomsMap[dto.roomId] = existingRoom
          continue
        }
        const isRejoin = Boolean(existingRoom) && dtoEpochNum > existingEpochNum
        if (isRejoin) {
          rejoinedParentIds.add(dto.roomId)
          // 重新入群（新 memberEpoch）：原子清理旧代次本地消息/已读/outbox/附件/blobs 与内存投影，及关联旧子话题
          await purgeRoomForEpochAdvance(dto.roomId, epoch, dto.memberEpoch)
          if (gen !== syncRoomsGen || !ctx.platform.sessionEpoch.isCurrent(epoch)) {
            return []
          }
          const staleChildTopicIds = new Set<string>()
          for (const topic of topicsByParentRoom.value[dto.roomId] ?? []) {
            staleChildTopicIds.add(topic.topicId)
          }
          for (const prevRec of Object.values(prevRoomsSnapshot)) {
            if (isTopicRoom(prevRec) && prevRec.parentRoomId === dto.roomId) {
              staleChildTopicIds.add(prevRec.roomId)
            }
          }
          for (const childId of staleChildTopicIds) {
            const childEpoch = prevRoomsSnapshot[childId]?.memberEpoch
            clearRoomScopedMemoryProjections(childId, childEpoch ? { revokedMemberEpoch: childEpoch } : undefined)
            topicParentRoomIdByTopic.delete(childId)
            delete nextRoomsMap[childId]
            if (activeRoomId.value === childId) {
              activeParentRoomId.value = dto.roomId
              activeRoomId.value = dto.roomId
              setTopicNotice('已重新加入群聊，已返回主群聊')
            }
            if (ctx.platform.sessionEpoch.isCurrent(epoch)) {
              await ctx.platform.storage.deleteRoom(childId, epoch).catch(() => {})
            }
            if (gen !== syncRoomsGen || !ctx.platform.sessionEpoch.isCurrent(epoch)) {
              return []
            }
          }
        }
        const effectiveLastSeq = isRejoin
          ? dto.roomLastSeq || '0'
          : maxSeq(existingRoom?.roomLastSeq || '0', dto.roomLastSeq || '0')
        const effectiveReadSeq = await applyReadPositionMonotonic(
          dto.roomId,
          dto.readSeq,
          dto.memberEpoch,
          epoch,
          effectiveLastSeq
        )
        if (gen !== syncRoomsGen || !ctx.platform.sessionEpoch.isCurrent(epoch)) {
          return []
        }
        const localRec = toLocalRoomRecord(dto, isRejoin ? undefined : existingRoom, effectiveReadSeq)
        nextRoomsMap[dto.roomId] = localRec
        toPersist.push(localRec)
        if (dto.hasTopicUnreadMention !== undefined) {
          nextServerTopicMentions[dto.roomId] = Boolean(dto.hasTopicUnreadMention)
        }
        if (dto.peerUserId) {
          peerIds.push(dto.peerUserId)
        }
      }

      // 保留仍归属于有效父房（且未发生 memberEpoch 递增重入）的已加入子话题，并同步父房治理属性
      for (const existing of Object.values(prevRoomsSnapshot)) {
        if (!isTopicRoom(existing)) continue
        const parentId = existing.parentRoomId
        if (!parentId || rejoinedParentIds.has(parentId)) continue
        const parentRec = nextRoomsMap[parentId]
        if (!parentRec) continue
        const syncedTopic: LocalRoomRecord = {
          ...existing,
          ...(existing.parentRoomType === 'DIRECT' ? { peerUserId: parentRec.peerUserId } : {}),
          ...(existing.parentRoomType === 'GROUP'
            ? {
                ownerId: parentRec.ownerId,
                ...(parentRec.myRole !== undefined ? { myRole: parentRec.myRole } : {}),
                ...(parentRec.allMuted !== undefined ? { allMuted: parentRec.allMuted } : {}),
                ...(parentRec.mySpeakMutedUntil !== undefined ? { mySpeakMutedUntil: parentRec.mySpeakMutedUntil } : {})
              }
            : {})
        }
        nextRoomsMap[existing.roomId] = syncedTopic
      }

      if (gen !== syncRoomsGen || !ctx.platform.sessionEpoch.isCurrent(epoch)) {
        return []
      }
      const currentActiveParentId = effectiveActiveParentRoomId.value
      const nextTopicsCache: Record<string, V2TopicSummary[]> = {}
      if (
        currentActiveParentId &&
        !rejoinedParentIds.has(currentActiveParentId) &&
        topicsByParentRoom.value[currentActiveParentId] !== undefined &&
        nextRoomsMap[currentActiveParentId]
      ) {
        nextTopicsCache[currentActiveParentId] = topicsByParentRoom.value[currentActiveParentId]
      }
      topicsByParentRoom.value = nextTopicsCache
      serverTopicUnreadMentionByRoom.value = nextServerTopicMentions
      roomsById.value = nextRoomsMap
      await ctx.platform.storage.upsertRooms(toPersist, epoch).catch(() => {})
      if (gen !== syncRoomsGen || !ctx.platform.sessionEpoch.isCurrent(epoch)) {
        return []
      }

      if (completedAuthoritatively) {
        for (const oldId of prevIds) {
          const oldRec = prevRoomsSnapshot[oldId]
          if (
            isTopicRoom(oldRec) &&
            oldRec.parentRoomId &&
            fetchedIds.has(oldRec.parentRoomId) &&
            !rejoinedParentIds.has(oldRec.parentRoomId)
          ) {
            continue
          }
          if (!fetchedIds.has(oldId)) {
            await evictRoomLocalState(oldId, epoch, oldRec?.memberEpoch)
            if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return []
          }
        }
      }

      const activeParentToRefresh = effectiveActiveParentRoomId.value
      if (
        activeParentToRefresh &&
        roomsById.value[activeParentToRefresh] &&
        gen === syncRoomsGen &&
        ctx.platform.sessionEpoch.isCurrent(epoch)
      ) {
        await topicActions.loadTopics(activeParentToRefresh, { expectedEpoch: epoch }).catch(() => {})
        if (gen !== syncRoomsGen || !ctx.platform.sessionEpoch.isCurrent(epoch)) {
          return []
        }
      }

      if (peerIds.length > 0 && ctx.platform.sessionEpoch.isCurrent(epoch)) {
        await useV2ContactsStore()
          .resolveUsers(peerIds, epoch)
          .catch(() => {})
      }

      return ctx.platform.sessionEpoch.isCurrent(epoch) ? sortedRooms.value : []
    } catch (error) {
      if (error instanceof SessionEpochStaleError) return []
      throw error
    } finally {
      if (gen === syncRoomsGen && ctx.platform.sessionEpoch.isCurrent(epoch)) {
        loadingRooms.value = false
      }
    }
  }

  const loadRoomMessagesPage = async (
    roomId: string,
    options: { beforeSeq?: string; limit?: number; expectedEpoch?: number } = {}
  ): Promise<{ messages: LocalMessageRecord[]; hasMore: boolean }> => {
    const ctx = getV2CoreContext()
    const epoch = options.expectedEpoch ?? ctx.platform.sessionEpoch.current
    if (!ctx.platform.sessionEpoch.isCurrent(epoch)) {
      return { messages: [], hasMore: false }
    }

    let capturedLifecycleGen = getRoomLifecycleGen(roomId)
    const cursorKey = `${epoch}:${roomId}:${capturedLifecycleGen}:${options.beforeSeq ?? 'latest'}`
    const existingInFlight = inFlightHistoryByKey.get(cursorKey)
    if (existingInFlight) {
      return await existingInFlight
    }

    const reqGen = (roomLoadGenByRoom.get(roomId) ?? 0) + 1
    roomLoadGenByRoom.set(roomId, reqGen)

    const run = (async () => {
      loadingMessagesByRoom.value = {
        ...loadingMessagesByRoom.value,
        [roomId]: true
      }

      try {
        const localRows = await ctx.platform.storage
          .listRoomMessages({ roomId, beforeSeq: options.beforeSeq, limit: options.limit ?? 50 }, epoch)
          .catch(() => [])
        if (!ctx.platform.sessionEpoch.isCurrent(epoch) || getRoomLifecycleGen(roomId) !== capturedLifecycleGen) {
          return { messages: [], hasMore: false }
        }
        if (localRows.length > 0) {
          await mergeRoomMessagesInMemory(roomId, localRows, epoch)
        }
        if (!ctx.platform.sessionEpoch.isCurrent(epoch) || getRoomLifecycleGen(roomId) !== capturedLifecycleGen) {
          return { messages: [], hasMore: false }
        }

        let resp: Awaited<ReturnType<typeof ctx.api.listRoomMessages>>
        try {
          resp = await ctx.api.listRoomMessages(
            roomId,
            { beforeSeq: options.beforeSeq, limit: options.limit ?? 50 },
            epoch
          )
        } catch (error) {
          if (
            isRoomForbiddenError(error) &&
            ctx.platform.sessionEpoch.isCurrent(epoch) &&
            getRoomLifecycleGen(roomId) === capturedLifecycleGen
          ) {
            await evictRoomLocalState(roomId, epoch)
          }
          throw error
        }
        ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.loadRoomMessagesPage')
        if (getRoomLifecycleGen(roomId) !== capturedLifecycleGen) {
          return { messages: [], hasMore: false }
        }

        const existingRoom = roomsById.value[roomId]
        let epochAdvanced = false
        if (existingRoom) {
          const respEpochNum = parseSeqBigInt(resp.data.memberEpoch || '0')
          const existingEpochNum = parseSeqBigInt(existingRoom.memberEpoch || '0')
          if (respEpochNum < existingEpochNum) {
            return {
              messages: messagesByRoom.value[roomId] ?? [],
              hasMore: Boolean(hasMoreByRoom.value[roomId])
            }
          }
          if (respEpochNum > existingEpochNum) {
            epochAdvanced = true
            await purgeRoomForEpochAdvance(roomId, epoch, resp.data.memberEpoch)
            if (!ctx.platform.sessionEpoch.isCurrent(epoch)) {
              return { messages: [], hasMore: false }
            }
            capturedLifecycleGen = getRoomLifecycleGen(roomId)
          }
        }

        const effectiveReadSeq = await applyReadPositionMonotonic(
          roomId,
          resp.data.readSeq,
          resp.data.memberEpoch,
          epoch,
          resp.data.roomLastSeq
        )
        if (!ctx.platform.sessionEpoch.isCurrent(epoch) || getRoomLifecycleGen(roomId) !== capturedLifecycleGen) {
          return { messages: [], hasMore: false }
        }

        if (existingRoom) {
          const nextLastSeq = epochAdvanced
            ? resp.data.roomLastSeq || '0'
            : maxSeq(existingRoom.roomLastSeq || '0', resp.data.roomLastSeq || '0')
          const updatedRoom: LocalRoomRecord = {
            ...existingRoom,
            memberEpoch: resp.data.memberEpoch,
            membershipVersion: resp.data.membershipVersion,
            joinAfterSeq: resp.data.joinAfterSeq ?? existingRoom.joinAfterSeq ?? '0',
            roomLastSeq: nextLastSeq,
            serverUnreadCount: isTopicRoom(existingRoom)
              ? 0
              : clampServerUnreadCount(existingRoom.serverUnreadCount, effectiveReadSeq, nextLastSeq),
            previewJson: sanitizeRoomPreviewJson(existingRoom.previewJson, epochAdvanced)
          }
          roomsById.value = {
            ...roomsById.value,
            [roomId]: updatedRoom
          }
          await ctx.platform.storage.upsertRooms([updatedRoom], epoch).catch(() => {})
        }
        if (!ctx.platform.sessionEpoch.isCurrent(epoch) || getRoomLifecycleGen(roomId) !== capturedLifecycleGen) {
          return { messages: [], hasMore: false }
        }

        const incoming = resp.data.messages.map((msg) => serverMessageToLocalRecord(roomId, msg))
        const merged = await mergeAndPersistRoomMessages(roomId, incoming, epoch)
        if (!ctx.platform.sessionEpoch.isCurrent(epoch) || getRoomLifecycleGen(roomId) !== capturedLifecycleGen) {
          return { messages: [], hasMore: false }
        }
        if (!options.beforeSeq) {
          emitStoreEventSync('room:latest-messages-loaded', {
            roomId,
            memberEpoch: resp.data.memberEpoch,
            messages: resp.data.messages,
            activeRuns: resp.data.activeRuns ?? [],
            epoch
          })
        }
        const hasHistoryStartSeqField =
          Object.hasOwn(resp.data, 'historyStartSeq') && resp.data.historyStartSeq !== undefined
        reconcileServerVisibilityWindow(roomId, merged, incoming, {
          beforeSeq: options.beforeSeq,
          roomLastSeq: resp.data.roomLastSeq || '0',
          hasMore: Boolean(resp.data.hasMore),
          hasHistoryStartSeqField,
          historyStartSeq: hasHistoryStartSeqField ? resp.data.historyStartSeq : undefined
        })

        // 统一 7 天窗口 + T03 软裁剪本地历史保护：
        // 若服务端触及 7 天边界返回 hasMore:false, historyStartSeq:null，但本机持久化库仍存有更早历史，
        // 保留 hasMoreByRoom=true 以便老设备用户继续向上翻尽完整本地 7 天前缓存。
        const earliestLoaded = minSeq(merged)
        let localHasOlder = false
        if (!resp.data.hasMore && earliestLoaded && parseSeqBigInt(earliestLoaded) > 1n) {
          const olderProbe = await ctx.platform.storage
            .listRoomMessages({ roomId, beforeSeq: earliestLoaded, limit: 1 }, epoch)
            .catch(() => [])
          if (!ctx.platform.sessionEpoch.isCurrent(epoch) || getRoomLifecycleGen(roomId) !== capturedLifecycleGen) {
            return { messages: [], hasMore: false }
          }
          localHasOlder = olderProbe.length > 0
        }

        const pageHasMore = Boolean(resp.data.hasMore) || localHasOlder
        if (!pageHasMore) {
          reachedHistoryStartByRoom.value = {
            ...reachedHistoryStartByRoom.value,
            [roomId]: true
          }
          hasMoreByRoom.value = {
            ...hasMoreByRoom.value,
            [roomId]: false
          }
        } else if (!reachedHistoryStartByRoom.value[roomId]) {
          hasMoreByRoom.value = {
            ...hasMoreByRoom.value,
            [roomId]: true
          }
        }

        if (!options.beforeSeq) {
          let maxIncomingSeq = '0'
          for (const msg of incoming) {
            maxIncomingSeq = maxSeq(maxIncomingSeq, msg.seq)
          }
          const pageTailSeq = maxSeq(resp.data.roomLastSeq || '0', maxIncomingSeq)
          let pageStartSeq: string | null = null
          if (!resp.data.hasMore) {
            if (parseSeqBigInt(pageTailSeq) > 0n) {
              pageStartSeq = '0'
            }
          } else if (incoming.length > 0) {
            pageStartSeq = minSeq(incoming)
          }

          if (pageStartSeq !== null && parseSeqBigInt(pageTailSeq) > 0n) {
            const prev = authoritativeHistoryCoverageByRoom.value[roomId]
            const mergedCoverage =
              prev && parseSeqBigInt(pageStartSeq) <= parseSeqBigInt(prev.tailSeq)
                ? {
                    startSeq: compareSeq(prev.startSeq, pageStartSeq) <= 0 ? prev.startSeq : pageStartSeq,
                    tailSeq: maxSeq(prev.tailSeq, pageTailSeq)
                  }
                : {
                    startSeq: pageStartSeq,
                    tailSeq: pageTailSeq
                  }
            authoritativeHistoryCoverageByRoom.value = {
              ...authoritativeHistoryCoverageByRoom.value,
              [roomId]: mergedCoverage
            }
          }
        }

        return {
          messages: merged,
          hasMore: Boolean(hasMoreByRoom.value[roomId])
        }
      } catch (error) {
        if (error instanceof SessionEpochStaleError) {
          return { messages: [], hasMore: false }
        }
        throw error
      } finally {
        inFlightHistoryByKey.delete(cursorKey)
        if (roomLoadGenByRoom.get(roomId) === reqGen && ctx.platform.sessionEpoch.isCurrent(epoch)) {
          loadingMessagesByRoom.value = {
            ...loadingMessagesByRoom.value,
            [roomId]: false
          }
        }
      }
    })()

    inFlightHistoryByKey.set(cursorKey, run)
    return await run
  }

  const selectTopic = async (parentRoomId: string, topicId: string): Promise<void> => {
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    const mySelectGen = ++selectRoomGen
    const capturedLifecycleGen = getRoomLifecycleGen(topicId)
    activeParentRoomId.value = parentRoomId
    activeRoomId.value = topicId

    let topic = (topicsByParentRoom.value[parentRoomId] ?? []).find((t) => t.topicId === topicId) ?? null
    if (!topic && !roomsById.value[topicId]) {
      const loaded = await topicActions.loadTopics(parentRoomId, { expectedEpoch: epoch }).catch(() => [])
      if (!ctx.platform.sessionEpoch.isCurrent(epoch) || mySelectGen !== selectRoomGen) return
      topic = loaded.find((t) => t.topicId === topicId) ?? null
    }

    // 未加入群话题：严禁落本地 rooms/messages，严禁拉取正文或推进已读，仅尝试只读成员预览
    if (topic && !topic.joined) {
      if (topic.parentRoomType === 'GROUP' && !membersByRoom.value[topicId]) {
        void loadRoomMembers(topicId, {
          reset: true,
          expectedEpoch: epoch,
          skipEvictOnForbidden: true
        }).catch(() => {})
      }
      return
    }

    if (topic) {
      await ensureJoinedTopicRoom(topic, epoch)
      if (!ctx.platform.sessionEpoch.isCurrent(epoch) || getRoomLifecycleGen(topicId) !== capturedLifecycleGen) return
    }

    const [localMessages, localOutbox, localReadPos] = await Promise.all([
      ctx.platform.storage.listRoomMessages({ roomId: topicId, limit: 100 }, epoch).catch(() => []),
      ctx.platform.storage.listOutboxItems(topicId, epoch).catch(() => []),
      ctx.platform.storage.getReadPosition(topicId, epoch).catch(() => null)
    ])
    if (!ctx.platform.sessionEpoch.isCurrent(epoch) || getRoomLifecycleGen(topicId) !== capturedLifecycleGen) return

    const roomRecord = roomsById.value[topicId]
    const validLocalOutbox = roomRecord
      ? localOutbox.filter(
          (item) => parseSeqBigInt(item.memberEpoch || '0') >= parseSeqBigInt(roomRecord.memberEpoch || '0')
        )
      : localOutbox
    if (validLocalOutbox.length > 0) {
      const mergedOutbox = mergeRoomOutboxRecords(outboxByRoom.value[topicId] ?? [], validLocalOutbox)
      const existingMsgs = messagesByRoom.value[topicId] ?? []
      const { remaining } = reconcileOutboxWithMessages(mergedOutbox, existingMsgs)
      outboxByRoom.value = {
        ...outboxByRoom.value,
        [topicId]: remaining
      }
    }
    if (localMessages.length > 0) {
      await mergeRoomMessagesInMemory(topicId, localMessages, epoch)
    }
    if (!ctx.platform.sessionEpoch.isCurrent(epoch) || getRoomLifecycleGen(topicId) !== capturedLifecycleGen) return
    if (
      localReadPos &&
      (!roomRecord || parseSeqBigInt(localReadPos.memberEpoch || '0') >= parseSeqBigInt(roomRecord.memberEpoch || '0'))
    ) {
      const current = readPositionsByRoom.value[topicId]
      if (
        !current ||
        parseSeqBigInt(localReadPos.memberEpoch) > parseSeqBigInt(current.memberEpoch) ||
        (parseSeqBigInt(localReadPos.memberEpoch) === parseSeqBigInt(current.memberEpoch) &&
          compareSeq(localReadPos.readSeq, current.readSeq) > 0)
      ) {
        readPositionsByRoom.value = {
          ...readPositionsByRoom.value,
          [topicId]: localReadPos
        }
      }
    }

    if (mySelectGen !== selectRoomGen || activeRoomId.value !== topicId) {
      return
    }
    try {
      await loadRoomMessagesPage(topicId, { limit: 50, expectedEpoch: epoch })
    } catch (error) {
      if (isRoomForbiddenError(error)) {
        return
      }
      throw error
    }
    if (
      ctx.platform.sessionEpoch.isCurrent(epoch) &&
      activeRoomId.value === topicId &&
      isGroupScopedRoom(roomsById.value[topicId]) &&
      !membersByRoom.value[topicId]
    ) {
      void loadRoomMembers(topicId, { reset: true, expectedEpoch: epoch }).catch(() => {})
    }
  }

  const selectRoom = async (roomId: string): Promise<void> => {
    const existingRecord = roomsById.value[roomId]
    if (isTopicRoom(existingRecord) && existingRecord.parentRoomId) {
      await selectTopic(existingRecord.parentRoomId, roomId)
      return
    }
    const topicMatch = findTopicById(roomId)
    if (topicMatch) {
      await selectTopic(topicMatch.parentRoomId, roomId)
      return
    }

    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    const mySelectGen = ++selectRoomGen
    const capturedLifecycleGen = getRoomLifecycleGen(roomId)
    activeParentRoomId.value = roomId
    activeRoomId.value = roomId

    const [localMessages, localOutbox, localReadPos] = await Promise.all([
      ctx.platform.storage.listRoomMessages({ roomId, limit: 100 }, epoch).catch(() => []),
      ctx.platform.storage.listOutboxItems(roomId, epoch).catch(() => []),
      ctx.platform.storage.getReadPosition(roomId, epoch).catch(() => null)
    ])
    if (!ctx.platform.sessionEpoch.isCurrent(epoch) || getRoomLifecycleGen(roomId) !== capturedLifecycleGen) return

    const roomRecord = roomsById.value[roomId]
    const validLocalOutbox = roomRecord
      ? localOutbox.filter(
          (item) => parseSeqBigInt(item.memberEpoch || '0') >= parseSeqBigInt(roomRecord.memberEpoch || '0')
        )
      : localOutbox
    if (validLocalOutbox.length > 0) {
      const mergedOutbox = mergeRoomOutboxRecords(outboxByRoom.value[roomId] ?? [], validLocalOutbox)
      const existingMsgs = messagesByRoom.value[roomId] ?? []
      const { remaining } = reconcileOutboxWithMessages(mergedOutbox, existingMsgs)
      outboxByRoom.value = {
        ...outboxByRoom.value,
        [roomId]: remaining
      }
    }
    if (localMessages.length > 0) {
      await mergeRoomMessagesInMemory(roomId, localMessages, epoch)
    }
    if (!ctx.platform.sessionEpoch.isCurrent(epoch) || getRoomLifecycleGen(roomId) !== capturedLifecycleGen) return
    if (
      localReadPos &&
      (!roomRecord || parseSeqBigInt(localReadPos.memberEpoch || '0') >= parseSeqBigInt(roomRecord.memberEpoch || '0'))
    ) {
      const current = readPositionsByRoom.value[roomId]
      if (
        !current ||
        parseSeqBigInt(localReadPos.memberEpoch) > parseSeqBigInt(current.memberEpoch) ||
        (parseSeqBigInt(localReadPos.memberEpoch) === parseSeqBigInt(current.memberEpoch) &&
          compareSeq(localReadPos.readSeq, current.readSeq) > 0)
      ) {
        readPositionsByRoom.value = {
          ...readPositionsByRoom.value,
          [roomId]: localReadPos
        }
      }
    }

    if (mySelectGen !== selectRoomGen || activeRoomId.value !== roomId) {
      return
    }
    void topicActions.loadTopics(roomId, { expectedEpoch: epoch }).catch(() => {})
    try {
      await loadRoomMessagesPage(roomId, { limit: 50, expectedEpoch: epoch })
    } catch (error) {
      if (isRoomForbiddenError(error)) {
        return
      }
      throw error
    }
    if (
      ctx.platform.sessionEpoch.isCurrent(epoch) &&
      activeRoomId.value === roomId &&
      roomsById.value[roomId]?.roomType === 'GROUP' &&
      !membersByRoom.value[roomId]
    ) {
      void loadRoomMembers(roomId, { reset: true, expectedEpoch: epoch }).catch(() => {})
    }
  }

  const returnToParentRoom = async (): Promise<void> => {
    const parentId = effectiveActiveParentRoomId.value
    if (!parentId) return
    await selectRoom(parentId)
  }

  const clearActiveSelection = (): void => {
    activeRoomId.value = null
    activeParentRoomId.value = null
  }

  const loadEarlierMessages = async (roomId: string, limit = 50): Promise<{ fetched: number; hasMore: boolean }> => {
    const current = messagesByRoom.value[roomId] ?? []
    const beforeSeq = minSeq(current) ?? undefined
    const beforeCount = current.length
    const res = await loadRoomMessagesPage(roomId, { beforeSeq, limit })
    return {
      fetched: Math.max(0, res.messages.length - beforeCount),
      hasMore: res.hasMore
    }
  }

  const fetchAllStackedMessages = async (roomId: string, maxPages = 20): Promise<LocalMessageRecord[]> => {
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    let page = await loadRoomMessagesPage(roomId, { limit: 50, expectedEpoch: epoch })
    let pages = 1
    while (page.hasMore && pages < maxPages) {
      if (!ctx.platform.sessionEpoch.isCurrent(epoch)) break
      const earliest = minSeq(page.messages)
      if (!earliest) break
      const prevCount = page.messages.length
      page = await loadRoomMessagesPage(roomId, { beforeSeq: earliest, limit: 50, expectedEpoch: epoch })
      pages += 1
      if (page.messages.length === prevCount && !page.hasMore) break
    }
    return ctx.platform.sessionEpoch.isCurrent(epoch) ? (messagesByRoom.value[roomId] ?? []) : []
  }

  const openDirectChat = async (peerUserId: string): Promise<string> => {
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    const mySelectGen = ++selectRoomGen
    const resp = await ctx.api.openDirectRoom(peerUserId, epoch)
    ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.openDirectChat')

    const roomId = resp.data.roomId
    if (!roomsById.value[roomId]) {
      const placeholder: LocalRoomRecord = {
        roomId,
        roomType: 'DIRECT',
        name: '',
        avatarUrl: null,
        peerUserId,
        ownerId: null,
        memberEpoch: resp.data.memberEpoch,
        membershipVersion: resp.data.membershipVersion,
        pinned: false,
        muted: false,
        roomLastSeq: '0',
        serverUnreadCount: 0,
        previewJson: null,
        updatedAt: new Date().toISOString()
      }
      roomsById.value = {
        ...roomsById.value,
        [roomId]: placeholder
      }
      await ctx.platform.storage.upsertRooms([placeholder], epoch).catch(() => {})
      ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.openDirectChat.afterPlaceholder')
    }

    await syncRooms(epoch)
    ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.openDirectChat.afterSync')
    if (mySelectGen === selectRoomGen) {
      await selectRoom(roomId)
    }
    return roomId
  }

  const executeOutboxSend = async (outboxItem: LocalOutboxRecord, epoch: number): Promise<LocalMessageRecord> => {
    const ctx = getV2CoreContext()
    const currentUserId = getCurrentUserId()
    const capturedLifecycleGen = getRoomLifecycleGen(outboxItem.roomId)

    const sendingItem: LocalOutboxRecord = {
      ...outboxItem,
      status: 'SENDING',
      errorCode: null
    }
    const existingOutbox = outboxByRoom.value[outboxItem.roomId] ?? []
    const nextOutbox = [
      ...existingOutbox.filter((item) => item.clientMessageId !== outboxItem.clientMessageId),
      sendingItem
    ].sort((a, b) => a.createdAt - b.createdAt)
    outboxByRoom.value = {
      ...outboxByRoom.value,
      [outboxItem.roomId]: nextOutbox
    }
    await ctx.platform.storage.putOutboxItem(sendingItem, epoch).catch(() => {})
    ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.executeOutboxSend.beforePost')

    try {
      const body = JSON.parse(outboxItem.bodyJson) as OutgoingMessageBody
      const mentions = outboxItem.mentionsJson ? (JSON.parse(outboxItem.mentionsJson) as string[]) : undefined
      const hasUnifiedAttachments =
        body &&
        typeof body === 'object' &&
        Array.isArray((body as { attachmentIds?: unknown }).attachmentIds) &&
        (body as { attachmentIds: unknown[] }).attachmentIds.length > 0
      const resp = await ctx.api.sendMessage(
        outboxItem.roomId,
        {
          clientMessageId: outboxItem.clientMessageId,
          memberEpoch: outboxItem.memberEpoch,
          // 统一多附件 / 图文混排省略 kind，由服务端 12B 魔数嗅探裁定 IMAGE / FILE / MIXED
          ...(hasUnifiedAttachments ? {} : { kind: outboxItem.kind }),
          body,
          mentions,
          inReplyTo: outboxItem.inReplyTo ?? undefined
        },
        epoch
      )
      ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.executeOutboxSend')

      const committed: LocalMessageRecord = resp.data.message
        ? serverMessageToLocalRecord(outboxItem.roomId, resp.data.message)
        : outboxToCommittedRecord(outboxItem, resp.data.receipt, currentUserId)

      if (getRoomLifecycleGen(outboxItem.roomId) !== capturedLifecycleGen) {
        return committed
      }

      if (Array.isArray(resp.data.deliveries) && resp.data.deliveries.length > 0) {
        emitStoreEventSync('message:deliveries', {
          roomId: outboxItem.roomId,
          memberEpoch: outboxItem.memberEpoch,
          messageId: committed.messageId,
          deliveries: resp.data.deliveries,
          epoch
        })
      }

      await mergeAndPersistRoomMessages(outboxItem.roomId, [committed], epoch)
      ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.executeOutboxSend.afterMerge')
      if (getRoomLifecycleGen(outboxItem.roomId) !== capturedLifecycleGen) {
        return committed
      }

      const nextRead = await applyReadPositionMonotonic(
        outboxItem.roomId,
        committed.seq,
        outboxItem.memberEpoch,
        epoch,
        committed.seq
      )
      ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.executeOutboxSend.afterRead')
      if (getRoomLifecycleGen(outboxItem.roomId) !== capturedLifecycleGen) {
        return committed
      }

      const room = roomsById.value[outboxItem.roomId]
      if (room) {
        const previewMeta = decodeRoomPreview(room.previewJson)
        const nextLastSeq = maxSeq(room.roomLastSeq || '0', committed.seq)
        const nextUpdatedAt = committed.committedAt > room.updatedAt ? committed.committedAt : room.updatedAt
        const updatedRoom: LocalRoomRecord = {
          ...room,
          roomLastSeq: nextLastSeq,
          updatedAt: nextUpdatedAt,
          serverUnreadCount: isTopicRoom(room)
            ? 0
            : clampServerUnreadCount(room.serverUnreadCount, nextRead, nextLastSeq),
          previewJson: encodeRoomPreview(
            previewMeta.remark ?? null,
            resp.data.message ?? previewMeta.previewMessage ?? null
          )
        }
        roomsById.value = {
          ...roomsById.value,
          [outboxItem.roomId]: updatedRoom
        }
        if (isTopicRoom(room) && room.parentRoomId) {
          const parentTopics = topicsByParentRoom.value[room.parentRoomId]
          if (parentTopics) {
            setTopicsForParent(
              room.parentRoomId,
              sortTopics(
                parentTopics.map((t) =>
                  t.topicId === room.roomId
                    ? {
                        ...t,
                        roomLastSeq: nextLastSeq,
                        readSeq: maxSeq(t.readSeq || '0', nextRead),
                        updatedAt: nextUpdatedAt > t.updatedAt ? nextUpdatedAt : t.updatedAt
                      }
                    : t
                )
              )
            )
          }
        }
        await ctx.platform.storage.upsertRooms([updatedRoom], epoch).catch(() => {})
      }

      return committed
    } catch (error) {
      if (error instanceof SessionEpochStaleError || !ctx.platform.sessionEpoch.isCurrent(epoch)) {
        throw error
      }

      if (isRoomForbiddenError(error)) {
        if (getRoomLifecycleGen(outboxItem.roomId) === capturedLifecycleGen) {
          await evictRoomLocalState(outboxItem.roomId, epoch)
        }
        throw error
      }

      if (getRoomLifecycleGen(outboxItem.roomId) !== capturedLifecycleGen) {
        throw error
      }

      // Bot 已停用或软删：服务端返回 404 USER_NOT_FOUND，立即移除待发气泡不留幽灵消息或错乱任务条
      if (error instanceof V2HttpError && error.status === 404 && error.code === 'USER_NOT_FOUND') {
        outboxByRoom.value = {
          ...outboxByRoom.value,
          [outboxItem.roomId]: (outboxByRoom.value[outboxItem.roomId] ?? []).filter(
            (item) => item.clientMessageId !== outboxItem.clientMessageId
          )
        }
        await ctx.platform.storage.removeOutboxItem(outboxItem.clientMessageId, epoch).catch(() => {})
        throw error
      }

      const errorCode = error instanceof V2HttpError ? error.code : 'NETWORK_ERROR'
      const alreadyClaimed = (messagesByRoom.value[outboxItem.roomId] ?? []).some(
        (m) => m.clientMessageId?.toLowerCase() === outboxItem.clientMessageId.toLowerCase()
      )
      if (!alreadyClaimed) {
        const failedItem: LocalOutboxRecord = {
          ...sendingItem,
          status: 'FAILED',
          errorCode
        }
        outboxByRoom.value = {
          ...outboxByRoom.value,
          [outboxItem.roomId]: (outboxByRoom.value[outboxItem.roomId] ?? []).map((item) =>
            item.clientMessageId === outboxItem.clientMessageId ? failedItem : item
          )
        }
        await ctx.platform.storage.putOutboxItem(failedItem, epoch).catch(() => {})
      }
      if (
        error instanceof V2HttpError &&
        error.status === 403 &&
        (error.code === 'ROOM_MUTED' || error.code === 'MEMBER_MUTED')
      ) {
        void syncRooms(epoch).catch(() => {})
      }
      throw error
    }
  }

  const sendTextMessage = async (
    roomId: string,
    text: string,
    options?: { inReplyTo?: string | null; mentions?: string[]; clientMessageId?: string }
  ): Promise<LocalMessageRecord> => {
    assertHumanTextLimit(text)
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    const room = roomsById.value[roomId]
    const memberEpoch = room?.memberEpoch ?? '1'
    const clientMessageId = (options?.clientMessageId ?? generateClientMessageId()).toLowerCase()
    const mentions = normalizeMentions(options?.mentions)

    const outboxItem: LocalOutboxRecord = {
      clientMessageId,
      roomId,
      memberEpoch,
      kind: 'TEXT',
      bodyJson: JSON.stringify({ text }),
      mentionsJson: mentions.length > 0 ? JSON.stringify(mentions) : null,
      inReplyTo: options?.inReplyTo?.trim() || null,
      status: 'SENDING',
      errorCode: null,
      createdAt: Date.now()
    }

    return await executeOutboxSend(outboxItem, epoch)
  }

  /**
   * #624 统一图文 / 多附件发送流程（点发送时才执行 presign -> OSS staging PUT -> POST /messages）：
   * - 绝不把原始 File/Blob 写入 IndexedDB Outbox；
   * - 任一 presign / PUT 失败时停留在输入区，重试直接重走完整 presign -> PUT -> POST /messages，不做局部 attachmentId 缓存复用；
   * - 纯空白正文 + 附件自动剥离空白正文，仅发送 { attachmentIds }；
   * - 仅在全部 attachmentId 拿到后才写轻量 JSON Outbox 并调用 POST /messages。
   */
  const sendComposedMessage = async (
    roomId: string,
    input: {
      text?: string
      files?: PickedFile[]
      inReplyTo?: string | null
      mentions?: string[]
      clientMessageId?: string
      signal?: AbortSignal
      onUploadsReady?: () => void
    }
  ): Promise<LocalMessageRecord> => {
    const files = input.files ?? []
    const rawText = input.text ?? ''
    const hasNonBlankText = rawText.trim().length > 0

    if (files.length === 0) {
      return await sendTextMessage(roomId, rawText, {
        inReplyTo: input.inReplyTo,
        mentions: input.mentions,
        clientMessageId: input.clientMessageId
      })
    }

    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.sendComposedMessage')

    if (files.length > MAX_ATTACHMENTS_PER_MESSAGE) {
      throw new V2HttpError(
        400,
        'INVALID_ARGUMENT',
        `单条消息最多 ${MAX_ATTACHMENTS_PER_MESSAGE} 个附件`,
        'local-too-many-attachments'
      )
    }
    if (hasNonBlankText) {
      assertHumanTextLimit(rawText)
    }

    for (const file of files) {
      if (file.byteSize < MIN_ATTACHMENT_BYTES) {
        throw new V2HttpError(400, 'INVALID_ARGUMENT', '空文件 (0 B) 不允许上传', 'local-empty')
      }
      if (file.byteSize > MAX_ATTACHMENT_BYTES) {
        throw new V2HttpError(413, 'ATTACHMENT_TOO_LARGE', '单附件大小不能超过 50 MiB', 'local-too-large')
      }
    }

    const uploadIds: string[] = []
    const attachmentIds: string[] = []
    const ctrl = new AbortController()
    const onExternalAbort = () => ctrl.abort()
    input.signal?.addEventListener('abort', onExternalAbort, { once: true })
    if (input.signal?.aborted) {
      ctrl.abort()
    }

    try {
      for (const file of files) {
        const uploadId = generateClientMessageId()
        uploadIds.push(uploadId)
        uploadAbortControllers.set(uploadId, ctrl)
        const initialKind: 'IMAGE' | 'FILE' = isSupportedImageMime(file.mimeType) ? 'IMAGE' : 'FILE'
        inFlightUploads.value = {
          ...inFlightUploads.value,
          [uploadId]: {
            uploadId,
            roomId,
            fileName: file.name,
            kind: initialKind,
            loaded: 0,
            total: file.byteSize
          }
        }

        try {
          const presignResp = await ctx.api.presignRoomAttachment(
            roomId,
            {
              fileName: file.name,
              contentType: file.mimeType || 'application/octet-stream',
              byteSize: file.byteSize
            },
            epoch
          )
          ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.sendComposedMessage.afterPresign')
          if (ctrl.signal.aborted) {
            const abortErr = new Error('上传已取消')
            abortErr.name = 'AbortError'
            throw abortErr
          }

          await ctx.platform.file.uploadPresignedAttachment({
            file,
            uploadUrl: presignResp.data.uploadUrl,
            uploadHeaders: presignResp.data.uploadHeaders ?? {},
            sessionEpoch: epoch,
            signal: ctrl.signal,
            onProgress: (loaded, total) => {
              if (!ctx.platform.sessionEpoch.isCurrent(epoch) || !inFlightUploads.value[uploadId]) return
              inFlightUploads.value = {
                ...inFlightUploads.value,
                [uploadId]: {
                  ...inFlightUploads.value[uploadId],
                  loaded,
                  total
                }
              }
            }
          })
          ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.sendComposedMessage.afterPut')
          attachmentIds.push(presignResp.data.attachmentId)
        } catch (error) {
          if (
            ctx.platform.sessionEpoch.isCurrent(epoch) &&
            error instanceof V2HttpError &&
            error.status === 403 &&
            (error.code === 'ROOM_MUTED' || error.code === 'MEMBER_MUTED')
          ) {
            void syncRooms(epoch).catch(() => {})
          }
          throw error
        }
      }

      const room = roomsById.value[roomId]
      const memberEpoch = room?.memberEpoch ?? '1'
      const clientMessageId = (input.clientMessageId ?? generateClientMessageId()).toLowerCase()
      const mentions = normalizeMentions(input.mentions)
      const outgoingBody = hasNonBlankText ? { text: rawText, attachmentIds } : { attachmentIds }
      const optimisticKind: MessageKind =
        hasNonBlankText || files.length > 1 ? 'MIXED' : isSupportedImageMime(files[0].mimeType) ? 'IMAGE' : 'FILE'

      const outboxItem: LocalOutboxRecord = {
        clientMessageId,
        roomId,
        memberEpoch,
        kind: optimisticKind,
        bodyJson: JSON.stringify(outgoingBody),
        mentionsJson: mentions.length > 0 ? JSON.stringify(mentions) : null,
        inReplyTo: input.inReplyTo?.trim() || null,
        status: 'SENDING',
        errorCode: null,
        createdAt: Date.now()
      }

      input.onUploadsReady?.()
      return await executeOutboxSend(outboxItem, epoch)
    } finally {
      input.signal?.removeEventListener('abort', onExternalAbort)
      let uploadsChanged = false
      const nextUploads = { ...inFlightUploads.value }
      for (const uploadId of uploadIds) {
        uploadAbortControllers.delete(uploadId)
        if (nextUploads[uploadId]) {
          delete nextUploads[uploadId]
          uploadsChanged = true
        }
      }
      if (uploadsChanged) {
        inFlightUploads.value = nextUploads
      }
    }
  }

  const sendAttachmentMessage = async (
    roomId: string,
    file: PickedFile,
    options?: {
      kind?: 'IMAGE' | 'FILE'
      inReplyTo?: string | null
      mentions?: string[]
      clientMessageId?: string
      signal?: AbortSignal
      onUploadsReady?: () => void
    }
  ): Promise<LocalMessageRecord> => {
    return await sendComposedMessage(roomId, {
      files: [file],
      inReplyTo: options?.inReplyTo,
      mentions: options?.mentions,
      clientMessageId: options?.clientMessageId,
      signal: options?.signal
    })
  }

  const setPendingReply = (roomId: string, item: V2TimelineItem | null) => {
    if (!item) {
      if (pendingReplyByRoom.value[roomId]) {
        const next = { ...pendingReplyByRoom.value }
        delete next[roomId]
        pendingReplyByRoom.value = next
      }
      return
    }
    pendingReplyByRoom.value = {
      ...pendingReplyByRoom.value,
      [roomId]: item
    }
  }

  const loadRoomMembers = async (
    roomId: string,
    options: { cursor?: string; reset?: boolean; expectedEpoch?: number; skipEvictOnForbidden?: boolean } = {}
  ): Promise<RoomMemberDto[]> => {
    const ctx = getV2CoreContext()
    const epoch = options.expectedEpoch ?? ctx.platform.sessionEpoch.current
    if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return []

    const capturedLifecycleGen = getRoomLifecycleGen(roomId)
    const gen = (membersLoadGenByRoom.get(roomId) ?? 0) + 1
    membersLoadGenByRoom.set(roomId, gen)
    loadingMembersByRoom.value = {
      ...loadingMembersByRoom.value,
      [roomId]: true
    }

    try {
      const cursor = options.reset ? undefined : options.cursor
      const resp = await ctx.api.listRoomMembers(roomId, { cursor, limit: 100 }, epoch)
      ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.loadRoomMembers')
      if (membersLoadGenByRoom.get(roomId) !== gen || getRoomLifecycleGen(roomId) !== capturedLifecycleGen) {
        return membersByRoom.value[roomId] ?? []
      }

      const existing = options.reset || !cursor ? [] : (membersByRoom.value[roomId] ?? [])
      const byUserId = new Map<string, RoomMemberDto>()
      for (const m of existing) {
        byUserId.set(m.userId, m)
      }
      for (const m of resp.data.items) {
        byUserId.set(m.userId, m)
      }
      const merged = Array.from(byUserId.values())
      membersByRoom.value = {
        ...membersByRoom.value,
        [roomId]: merged
      }
      membersNextCursorByRoom.value = {
        ...membersNextCursorByRoom.value,
        [roomId]: resp.data.nextCursor
      }
      useV2ContactsStore().cacheUsers(resp.data.items.map((m) => m.user))
      return merged
    } catch (error) {
      if (error instanceof SessionEpochStaleError) return []
      if (
        !options.skipEvictOnForbidden &&
        isRoomForbiddenError(error) &&
        ctx.platform.sessionEpoch.isCurrent(epoch) &&
        getRoomLifecycleGen(roomId) === capturedLifecycleGen
      ) {
        await evictRoomLocalState(roomId, epoch)
      }
      throw error
    } finally {
      if (membersLoadGenByRoom.get(roomId) === gen && ctx.platform.sessionEpoch.isCurrent(epoch)) {
        loadingMembersByRoom.value = {
          ...loadingMembersByRoom.value,
          [roomId]: false
        }
      }
    }
  }

  const groupAdminActions = createGroupAdminActions({
    getRoomLifecycleGen,
    getRoom: (roomId) => roomsStore.get(roomId),
    patchRoom: (roomId, room) => {
      roomsById.value = {
        ...roomsById.value,
        [roomId]: room
      }
    },
    patchMembers: (roomId, updater) => {
      const current = membersByRoom.value[roomId]
      if (!current) return
      membersByRoom.value = {
        ...membersByRoom.value,
        [roomId]: updater(current)
      }
    },
    evictRoomLocalState,
    syncRooms,
    selectRoom,
    loadRoomMembers
  })

  const topicActions = createTopicActions({
    getRoomLifecycleGen,
    getRoom: (roomId) => roomsStore.get(roomId),
    getLocalTopicIdsForParent: (parentRoomId) =>
      Object.values(roomsById.value)
        .filter((rec) => isTopicRoom(rec) && rec.parentRoomId === parentRoomId)
        .map((rec) => rec.roomId),
    getActiveRoomId: () => activeRoomId.value,
    getTopicsForParent: (parentRoomId) => topicsByParentRoom.value[parentRoomId] ?? [],
    setTopicsForParent,
    setLoadingTopicsForParent,
    findTopicById,
    ensureJoinedTopicRoom,
    patchRoom: (roomId, room) => {
      roomsById.value = {
        ...roomsById.value,
        [roomId]: room
      }
    },
    patchMembers: (roomId, updater) => {
      const current = membersByRoom.value[roomId]
      if (!current) return
      membersByRoom.value = {
        ...membersByRoom.value,
        [roomId]: updater(current)
      }
    },
    applyReadPositionMonotonic,
    evictRoomLocalState,
    selectRoom,
    selectTopic,
    setTopicNotice,
    loadRoomMessagesPage,
    loadRoomMembers
  })

  const findDirectRoomByPeer = (peerUserId: string): V2RoomView | null => {
    return sortedRooms.value.find((r) => r.roomType === 'DIRECT' && r.peerUserId === peerUserId) ?? null
  }

  const syncDirectRoomRemark = async (
    peerUserId: string,
    remark: string | null,
    expectedEpoch?: number
  ): Promise<void> => {
    const ctx = getV2CoreContext()
    const epoch = expectedEpoch ?? ctx.platform.sessionEpoch.current
    if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return
    const directRoom = Object.values(roomsById.value).find(
      (room) => room.roomType === 'DIRECT' && room.peerUserId === peerUserId
    )
    if (!directRoom) return
    const previewMeta = decodeRoomPreview(directRoom.previewJson)
    const nextPreviewJson = encodeRoomPreview(remark, previewMeta.previewMessage ?? null)
    if (nextPreviewJson === directRoom.previewJson) return
    const updatedRoom: LocalRoomRecord = {
      ...directRoom,
      previewJson: nextPreviewJson
    }
    roomsById.value = {
      ...roomsById.value,
      [directRoom.roomId]: updatedRoom
    }
    await ctx.platform.storage.upsertRooms([updatedRoom], epoch).catch(() => {})
  }

  const retryOutboxMessage = async (roomId: string, clientMessageId: string): Promise<LocalMessageRecord> => {
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    const list = outboxByRoom.value[roomId] ?? []
    const existing = list.find((item) => item.clientMessageId.toLowerCase() === clientMessageId.toLowerCase())
    if (!existing) {
      throw new Error(`找不到待重试消息: ${clientMessageId}`)
    }
    if (existing.errorCode === 'BOT_POLICY_DENIED' || existing.errorCode === 'AICLAW_POLICY_DENIED') {
      throw new V2HttpError(403, 'BOT_POLICY_DENIED', BOT_POLICY_DENIED_FALLBACK, 'local-policy-denied')
    }
    if (existing.errorCode === 'BOT_PRIVATE') {
      throw new V2HttpError(403, 'BOT_PRIVATE', BOT_PRIVATE_ERROR_MESSAGE, 'local-bot-private')
    }
    if (existing.errorCode === 'BOT_NOT_FRIEND') {
      throw new V2HttpError(403, 'BOT_NOT_FRIEND', BOT_NOT_FRIEND_ERROR_MESSAGE, 'local-bot-not-friend')
    }
    if (existing.errorCode === 'ROOM_MUTED') {
      throw new V2HttpError(403, 'ROOM_MUTED', ROOM_MUTED_ERROR_MESSAGE, 'local-room-muted')
    }
    if (existing.errorCode === 'MEMBER_MUTED') {
      throw new V2HttpError(403, 'MEMBER_MUTED', MEMBER_MUTED_ERROR_MESSAGE, 'local-member-muted')
    }
    if (existing.errorCode === 'BOT_MUTED') {
      throw new V2HttpError(403, 'BOT_MUTED', BOT_MUTED_ERROR_MESSAGE, 'local-bot-muted')
    }
    if (existing.errorCode === 'INVALID_ARGUMENT') {
      throw new V2HttpError(
        400,
        'INVALID_ARGUMENT',
        '消息参数或附件校验失败，请重新上传发送 (400 INVALID_ARGUMENT)',
        'local-invalid-argument'
      )
    }
    if (existing.errorCode === 'ATTACHMENT_NOT_FOUND') {
      throw new V2HttpError(
        404,
        'ATTACHMENT_NOT_FOUND',
        '附件不存在或无权绑定 (404 ATTACHMENT_NOT_FOUND)',
        'local-attachment-not-found'
      )
    }
    return await executeOutboxSend(existing, epoch)
  }

  const discardFailedOutboxMessage = async (roomId: string, clientMessageId: string): Promise<void> => {
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    outboxByRoom.value = {
      ...outboxByRoom.value,
      [roomId]: (outboxByRoom.value[roomId] ?? []).filter(
        (item) => item.clientMessageId.toLowerCase() !== clientMessageId.toLowerCase()
      )
    }
    await ctx.platform.storage.removeOutboxItem(clientMessageId, epoch).catch(() => {})
  }

  const handleIncomingMessage = async (payload: ChatMessageFramePayload, epoch: number): Promise<void> => {
    const ctx = getV2CoreContext()
    if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return

    const localMsg = serverMessageToLocalRecord(payload.roomId, payload.message)
    let capturedLifecycleGen = getRoomLifecycleGen(payload.roomId)
    const existingRoomBefore = roomsById.value[payload.roomId]
    const matchedTopic = findTopicById(payload.roomId)
    const topicParentRoomId =
      payload.parentRoomId ?? existingRoomBefore?.parentRoomId ?? matchedTopic?.parentRoomId ?? null
    const isTopicMsg = Boolean(topicParentRoomId) || isTopicRoom(existingRoomBefore)

    let epochAdvanced = false
    if (existingRoomBefore && payload.memberEpoch) {
      const incomingEpochNum = parseSeqBigInt(payload.memberEpoch)
      const existingEpochNum = parseSeqBigInt(existingRoomBefore.memberEpoch || '0')
      if (incomingEpochNum < existingEpochNum) {
        return
      }
      if (incomingEpochNum > existingEpochNum) {
        epochAdvanced = true
        await purgeRoomForEpochAdvance(payload.roomId, epoch, payload.memberEpoch)
        if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return
        capturedLifecycleGen = getRoomLifecycleGen(payload.roomId)
      }
    }

    const existingBefore = messagesByRoom.value[payload.roomId] ?? []
    const alreadyKnown = existingBefore.some((item) => item.messageId === localMsg.messageId)
    const prevRoomLastSeq = epochAdvanced ? '0' : existingRoomBefore?.roomLastSeq || '0'
    const currentReadSeq = readPositionsByRoom.value[payload.roomId]?.readSeq ?? matchedTopic?.readSeq ?? '0'
    const currentUserId = getCurrentUserId()
    const isSelf = payload.message.senderId === currentUserId
    const mentionsMe =
      !isSelf &&
      Boolean(currentUserId) &&
      Array.isArray(payload.message.mentions) &&
      payload.message.mentions.includes(currentUserId)

    // 话题实时联动：仅在 @我 时点亮该话题 hasUnreadMention 与父房轻提示；话题普通消息零未读红点
    if (isTopicMsg && topicParentRoomId) {
      topicParentRoomIdByTopic.set(payload.roomId, topicParentRoomId)
      const nextMentionSeq = mentionsMe
        ? maxSeq(maxSeq(existingRoomBefore?.lastMentionSeq || '0', matchedTopic?.lastMentionSeq || '0'), localMsg.seq)
        : maxSeq(existingRoomBefore?.lastMentionSeq || '0', matchedTopic?.lastMentionSeq || '0')
      const nextHasUnreadMention = mentionsMe
        ? compareSeq(nextMentionSeq, currentReadSeq) > 0
        : Boolean(matchedTopic?.hasUnreadMention)

      const parentTopics = topicsByParentRoom.value[topicParentRoomId]
      if (parentTopics) {
        const updatedList = sortTopics(
          parentTopics.map((topic) => {
            if (topic.topicId !== payload.roomId) return topic
            const nextLastSeq = maxSeq(topic.roomLastSeq || '0', localMsg.seq)
            return {
              ...topic,
              roomLastSeq: nextLastSeq,
              lastMentionSeq: nextMentionSeq,
              hasUnreadMention: nextHasUnreadMention,
              updatedAt: localMsg.committedAt > topic.updatedAt ? localMsg.committedAt : topic.updatedAt
            }
          })
        )
        setTopicsForParent(topicParentRoomId, updatedList)
      } else if (mentionsMe && nextHasUnreadMention) {
        serverTopicUnreadMentionByRoom.value = {
          ...serverTopicUnreadMentionByRoom.value,
          [topicParentRoomId]: true
        }
      }

      if (existingRoomBefore || activeRoomId.value === payload.roomId) {
        await mergeAndPersistRoomMessages(payload.roomId, [localMsg], epoch)
        if (!ctx.platform.sessionEpoch.isCurrent(epoch) || getRoomLifecycleGen(payload.roomId) !== capturedLifecycleGen)
          return
      }

      const existingTopicRoom = roomsById.value[payload.roomId]
      if (existingTopicRoom) {
        const nextLastSeq = epochAdvanced ? localMsg.seq : maxSeq(existingTopicRoom.roomLastSeq || '0', localMsg.seq)
        const updatedTopicRoom: LocalRoomRecord = {
          ...existingTopicRoom,
          memberEpoch: payload.memberEpoch || existingTopicRoom.memberEpoch,
          lastMentionSeq: nextMentionSeq,
          roomLastSeq: nextLastSeq,
          updatedAt:
            localMsg.committedAt > existingTopicRoom.updatedAt ? localMsg.committedAt : existingTopicRoom.updatedAt,
          serverUnreadCount: 0
        }
        roomsById.value = {
          ...roomsById.value,
          [payload.roomId]: updatedTopicRoom
        }
        await ctx.platform.storage.upsertRooms([updatedTopicRoom], epoch).catch(() => {})
      }
      return
    }

    await mergeAndPersistRoomMessages(payload.roomId, [localMsg], epoch)
    if (!ctx.platform.sessionEpoch.isCurrent(epoch) || getRoomLifecycleGen(payload.roomId) !== capturedLifecycleGen)
      return

    const existingRoom = roomsById.value[payload.roomId]
    if (!existingRoom) {
      await syncRooms(epoch)
      return
    }

    const previewMeta = decodeRoomPreview(existingRoom.previewJson)
    const isBlockedSender = getBlockedSetForRoom(payload.roomId).has(localMsg.senderId)
    const nextLastSeq = epochAdvanced ? localMsg.seq : maxSeq(existingRoom.roomLastSeq || '0', localMsg.seq)

    // Must-fix 4：仅当该 WS 消息是真正新增的非本人未读且未被屏蔽的消息（未重投、seq > prevRoomLastSeq 且 seq > readSeq）时才递增未读
    const isFreshUnread =
      !isSelf &&
      !isBlockedSender &&
      !alreadyKnown &&
      compareSeq(localMsg.seq, prevRoomLastSeq) > 0 &&
      compareSeq(localMsg.seq, currentReadSeq) > 0
    const nextServerUnread = clampServerUnreadCount(
      (epochAdvanced ? 0 : existingRoom.serverUnreadCount) + (isFreshUnread ? 1 : 0),
      currentReadSeq,
      nextLastSeq
    )

    const isNewerPreview = !isBlockedSender && !alreadyKnown && compareSeq(localMsg.seq, prevRoomLastSeq) >= 0
    const updatedRoom: LocalRoomRecord = {
      ...existingRoom,
      memberEpoch: payload.memberEpoch || existingRoom.memberEpoch,
      joinAfterSeq: epochAdvanced ? '0' : existingRoom.joinAfterSeq,
      roomLastSeq: nextLastSeq,
      updatedAt: localMsg.committedAt > existingRoom.updatedAt ? localMsg.committedAt : existingRoom.updatedAt,
      serverUnreadCount: nextServerUnread,
      previewJson: isNewerPreview
        ? encodeRoomPreview(previewMeta.remark ?? null, payload.message)
        : sanitizeRoomPreviewJson(existingRoom.previewJson, epochAdvanced)
    }
    roomsById.value = {
      ...roomsById.value,
      [payload.roomId]: updatedRoom
    }
    await ctx.platform.storage.upsertRooms([updatedRoom], epoch).catch(() => {})
    if (epochAdvanced && ctx.platform.sessionEpoch.isCurrent(epoch)) {
      void syncRooms(epoch).catch(() => {})
    }

    // 免打扰（muted）仅抑制声音与弹窗提醒，未读数与消息投递完全不受影响
    if (isFreshUnread && !updatedRoom.muted) {
      const previewText = formatMessagePreviewText(payload.message.kind, payload.message.body)
      lastIncomingAlert.value = {
        roomId: payload.roomId,
        messageId: localMsg.messageId,
        senderId: localMsg.senderId,
        previewText,
        timestamp: Date.now()
      }
      if (isBotAccount({ id: localMsg.senderId, accountType: localMsg.senderType })) {
        const contactsStore = useV2ContactsStore()
        const member = isGroupScopedRoom(updatedRoom)
          ? (membersByRoom.value[payload.roomId] ?? []).find((m) => m.userId === localMsg.senderId)
          : null
        const remark = isGroupScopedRoom(updatedRoom)
          ? null
          : contactsStore.contactByUserId[localMsg.senderId]?.remark || previewMeta.remark
        const botName = resolveAccountLabel(localMsg.senderId, {
          member,
          remark,
          user: contactsStore.usersById[localMsg.senderId],
          botDisplayName: useV2BotAdminStore().bots.find((b) => b.botId === localMsg.senderId)?.displayName,
          directRoomName: isDirectScopedRoom(updatedRoom) ? updatedRoom.name : null
        })
        const title = formatBotTerminalTitle(updatedRoom, botName)
        notifyBotTerminal({
          roomId: payload.roomId,
          title,
          body: previewText
        })
      }
    }
  }

  const markRoomRead = async (roomId: string, throughSeq?: string): Promise<string | null> => {
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    const capturedLifecycleGen = getRoomLifecycleGen(roomId)
    const room = roomsById.value[roomId]
    if (!room) return null

    const messages = messagesByRoom.value[roomId] ?? []
    const latestLoadedSeq = messages.length > 0 ? messages[messages.length - 1].seq : '0'
    const matchedTopic = isTopicRoom(room) ? findTopicById(roomId) : null
    const upperSeq = maxSeq(
      maxSeq(room.roomLastSeq || '0', latestLoadedSeq),
      maxSeq(room.lastMentionSeq || '0', matchedTopic?.lastMentionSeq || '0')
    )
    const candidate = throughSeq ?? upperSeq
    const currentRead = readPositionsByRoom.value[roomId]?.readSeq ?? '0'
    const clamped = clampMonotonicReadSeq({
      currentReadSeq: currentRead,
      candidateReadSeq: candidate,
      roomLastSeq: upperSeq
    })

    if (compareSeq(clamped, currentRead) <= 0 || parseSeqBigInt(clamped) === 0n) {
      updateTopicReadMention(roomId, currentRead)
      return currentRead
    }

    let resp: Awaited<ReturnType<typeof ctx.api.updateReadPosition>>
    try {
      resp = await ctx.api.updateReadPosition(
        roomId,
        {
          throughSeq: clamped,
          memberEpoch: room.memberEpoch
        },
        epoch
      )
    } catch (error) {
      if (
        isRoomForbiddenError(error) &&
        ctx.platform.sessionEpoch.isCurrent(epoch) &&
        getRoomLifecycleGen(roomId) === capturedLifecycleGen
      ) {
        await evictRoomLocalState(roomId, epoch)
      }
      throw error
    }
    ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.markRoomRead')
    if (getRoomLifecycleGen(roomId) !== capturedLifecycleGen) {
      return null
    }

    const authoritativeRead = await applyReadPositionMonotonic(
      roomId,
      resp.data.readSeq,
      room.memberEpoch,
      epoch,
      upperSeq
    )
    if (!ctx.platform.sessionEpoch.isCurrent(epoch) || getRoomLifecycleGen(roomId) !== capturedLifecycleGen) return null

    const latestRoom = roomsById.value[roomId]
    if (latestRoom) {
      const nextLast = maxSeq(latestRoom.roomLastSeq || '0', upperSeq)
      roomsById.value = {
        ...roomsById.value,
        [roomId]: {
          ...latestRoom,
          serverUnreadCount: isTopicRoom(latestRoom)
            ? 0
            : clampServerUnreadCount(latestRoom.serverUnreadCount, authoritativeRead, nextLast)
        }
      }
    }
    return authoritativeRead
  }

  const handleReadUpdated = async (payload: ChatReadUpdatedFramePayload, epoch: number): Promise<void> => {
    const ctx = getV2CoreContext()
    if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return
    const capturedLifecycleGen = getRoomLifecycleGen(payload.roomId)
    const room = roomsById.value[payload.roomId]
    if (room && parseSeqBigInt(payload.memberEpoch || '0') < parseSeqBigInt(room.memberEpoch || '0')) {
      return
    }
    const readUpperBound = maxSeq(room?.roomLastSeq || '0', payload.readSeq || '0')
    const nextRead = await applyReadPositionMonotonic(
      payload.roomId,
      payload.readSeq,
      payload.memberEpoch,
      epoch,
      readUpperBound
    )
    if (!ctx.platform.sessionEpoch.isCurrent(epoch) || getRoomLifecycleGen(payload.roomId) !== capturedLifecycleGen) {
      return
    }
    const latestRoom = roomsById.value[payload.roomId]
    if (latestRoom) {
      const effectiveLastSeq = maxSeq(latestRoom.roomLastSeq || '0', nextRead)
      const updatedRoom: LocalRoomRecord = {
        ...latestRoom,
        roomLastSeq: effectiveLastSeq,
        serverUnreadCount: isTopicRoom(latestRoom)
          ? 0
          : clampServerUnreadCount(latestRoom.serverUnreadCount, nextRead, effectiveLastSeq)
      }
      roomsById.value = {
        ...roomsById.value,
        [payload.roomId]: updatedRoom
      }
      if (effectiveLastSeq !== latestRoom.roomLastSeq && ctx.platform.sessionEpoch.isCurrent(epoch)) {
        await ctx.platform.storage.upsertRooms([updatedRoom], epoch).catch(() => {})
        if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return
      }
    }

    if (latestRoom && !isTopicRoom(latestRoom)) {
      return
    }

    const parentId =
      latestRoom?.parentRoomId ??
      findTopicById(payload.roomId)?.parentRoomId ??
      topicParentRoomIdByTopic.get(payload.roomId) ??
      null
    if (parentId) {
      const cachedParentTopics = topicsByParentRoom.value[parentId]
      const topicInParentCache = Boolean(cachedParentTopics?.some((t) => t.topicId === payload.roomId))
      if (
        roomsById.value[parentId] &&
        (!cachedParentTopics || !topicInParentCache) &&
        Boolean(serverTopicUnreadMentionByRoom.value[parentId]) &&
        ctx.platform.sessionEpoch.isCurrent(epoch)
      ) {
        await topicActions.loadTopics(parentId, { expectedEpoch: epoch }).catch(() => {})
      }
      return
    }

    const anyParentHasMention = Object.entries(serverTopicUnreadMentionByRoom.value).some(
      ([pid, flagged]) => Boolean(flagged) && Boolean(roomsById.value[pid])
    )
    if (anyParentHasMention && ctx.platform.sessionEpoch.isCurrent(epoch)) {
      await syncRooms(epoch).catch(() => {})
    }
  }

  const handleRoomsChanged = async (payload: RoomsChangedFramePayload, epoch: number): Promise<void> => {
    const ctx = getV2CoreContext()
    if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return

    const reason = payload.reason

    // 话题级 rooms.changed 局部刷新对应父房话题列表，无需全量重拉主房列表
    if (
      reason === 'TOPIC_CREATED' ||
      reason === 'TOPIC_UPDATED' ||
      reason === 'TOPIC_DELETED' ||
      reason === 'TOPIC_MEMBER_CHANGED'
    ) {
      const parentId = payload.parentRoomId || payload.roomId
      const topicId = payload.topicId || null
      if (!parentId) return

      if (reason === 'TOPIC_DELETED' && topicId) {
        const wasActive = activeRoomId.value === topicId
        const existingTopics = topicsByParentRoom.value[parentId]
        if (existingTopics) {
          setTopicsForParent(
            parentId,
            existingTopics.filter((t) => t.topicId !== topicId)
          )
        }
        await evictRoomLocalState(topicId, epoch, undefined, { skipActiveFallback: true })
        if (wasActive && roomsById.value[parentId] && ctx.platform.sessionEpoch.isCurrent(epoch)) {
          setTopicNotice('当前话题已被删除，已返回主对话')
          await selectRoom(parentId)
        } else if (roomsById.value[parentId] && ctx.platform.sessionEpoch.isCurrent(epoch)) {
          await topicActions.loadTopics(parentId, { expectedEpoch: epoch }).catch(() => {})
        }
        return
      }

      const prevTopicSummary = topicId
        ? (topicsByParentRoom.value[parentId]?.find((t) => t.topicId === topicId) ?? null)
        : null
      const wasJoinedBefore = Boolean(
        topicId && (prevTopicSummary ? prevTopicSummary.joined : Boolean(roomsById.value[topicId]))
      )
      const updatedTopics = await topicActions
        .loadTopics(parentId, {
          expectedEpoch: epoch,
          ...(topicId && reason === 'TOPIC_MEMBER_CHANGED' ? { deferPruneTopicId: topicId } : {})
        })
        .catch(() => null)
      if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return

      if (topicId && reason === 'TOPIC_MEMBER_CHANGED' && updatedTopics) {
        const matched = updatedTopics.find((t) => t.topicId === topicId)
        if (wasJoinedBefore && (!matched || !matched.joined)) {
          const stillActiveTopic = activeRoomId.value === topicId
          await evictRoomLocalState(topicId, epoch, undefined, { skipActiveFallback: true })
          if (stillActiveTopic && roomsById.value[parentId] && ctx.platform.sessionEpoch.isCurrent(epoch)) {
            setTopicNotice('你已离开该话题，已返回主对话')
            await selectRoom(parentId)
          }
          return
        }
      }

      if (topicId && (activeRoomId.value === topicId || Boolean(membersByRoom.value[topicId]))) {
        const matched = updatedTopics?.find((t) => t.topicId === topicId)
        if (!matched || matched.joined) {
          await loadRoomMembers(topicId, { reset: true, expectedEpoch: epoch }).catch(() => {})
        }
      }
      return
    }
    if (reason === 'USER_BLOCKED' || reason === 'USER_UNBLOCKED') {
      const contactsStore = useV2ContactsStore()
      if (reason === 'USER_UNBLOCKED') {
        clearRoomHiddenFilter(payload.roomId || undefined)
      } else if (payload.roomId) {
        const directRoom = roomsById.value[payload.roomId]
        if (directRoom?.roomType === 'DIRECT' && directRoom.peerUserId) {
          const nextHidden = new Set(serverHiddenSendersByRoom.value[payload.roomId] ?? [])
          nextHidden.add(directRoom.peerUserId)
          serverHiddenSendersByRoom.value = {
            ...serverHiddenSendersByRoom.value,
            [payload.roomId]: Array.from(nextHidden)
          }
        }
      }
      await Promise.allSettled([
        contactsStore.syncBlocks(epoch),
        contactsStore.refreshNotifications(epoch),
        syncRooms(epoch)
      ])
      if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return
      if (
        payload.roomId &&
        roomsById.value[payload.roomId] &&
        (activeRoomId.value === payload.roomId || (messagesByRoom.value[payload.roomId]?.length ?? 0) > 0)
      ) {
        await loadRoomMessagesPage(payload.roomId, { limit: 50, expectedEpoch: epoch }).catch(() => {})
      }
      return
    }

    if (reason === 'ROOM_DISSOLVED') {
      if (payload.roomId) {
        await evictRoomLocalState(payload.roomId, epoch)
      }
      return
    }

    await syncRooms(epoch)
    if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return

    const roomStillPresent = Boolean(payload.roomId && roomsById.value[payload.roomId])
    if (reason === 'MEMBER_LEFT' || reason === 'MEMBER_REMOVED') {
      if (!roomStillPresent && payload.roomId) {
        await evictRoomLocalState(payload.roomId, epoch)
        return
      }
    }

    if (
      roomStillPresent &&
      payload.roomId &&
      (reason === 'ROOM_CREATED' ||
        reason === 'ROOM_UPDATED' ||
        reason === 'MEMBER_JOINED' ||
        reason === 'MEMBER_LEFT' ||
        reason === 'MEMBER_REMOVED' ||
        reason === 'MEMBER_PROFILE_CHANGED') &&
      (activeRoomId.value === payload.roomId || Boolean(membersByRoom.value[payload.roomId]))
    ) {
      await loadRoomMembers(payload.roomId, { reset: true, expectedEpoch: epoch }).catch(() => {})
      if ((reason === 'MEMBER_REMOVED' || reason === 'MEMBER_LEFT') && ctx.platform.sessionEpoch.isCurrent(epoch)) {
        await emitStoreEventAsync('room:members-changed', {
          roomId: payload.roomId,
          reason,
          epoch
        })
      }
    }
  }

  const updateRoomPreferences = async (roomId: string, patch: { pinned?: boolean; muted?: boolean }): Promise<void> => {
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    const capturedLifecycleGen = getRoomLifecycleGen(roomId)
    const room = roomsById.value[roomId]
    if (!room) return
    let resp: Awaited<ReturnType<typeof ctx.api.updateRoomPreferences>>
    try {
      resp = await ctx.api.updateRoomPreferences(
        roomId,
        {
          memberEpoch: room.memberEpoch,
          ...patch
        },
        epoch
      )
    } catch (error) {
      if (
        isRoomForbiddenError(error) &&
        ctx.platform.sessionEpoch.isCurrent(epoch) &&
        getRoomLifecycleGen(roomId) === capturedLifecycleGen
      ) {
        await evictRoomLocalState(roomId, epoch)
      }
      throw error
    }
    ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.updateRoomPreferences')
    if (getRoomLifecycleGen(roomId) !== capturedLifecycleGen) return
    const latestRoom = roomsById.value[roomId]
    if (!latestRoom) return
    let prefEpochAdvanced = false
    if (parseSeqBigInt(resp.data.memberEpoch || '0') > parseSeqBigInt(latestRoom.memberEpoch || '0')) {
      prefEpochAdvanced = true
      await purgeRoomForEpochAdvance(roomId, epoch, resp.data.memberEpoch)
      if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return
    }
    const updated: LocalRoomRecord = {
      ...latestRoom,
      memberEpoch: resp.data.memberEpoch,
      pinned: resp.data.pinned,
      muted: resp.data.muted,
      ...(prefEpochAdvanced
        ? {
            joinAfterSeq: '0',
            previewJson: sanitizeRoomPreviewJson(latestRoom.previewJson, true)
          }
        : {})
    }
    roomsById.value = {
      ...roomsById.value,
      [roomId]: updated
    }
    await ctx.platform.storage.upsertRooms([updated], epoch).catch(() => {})
  }

  const clearAuthoritativeHistoryCoverage = (): void => {
    if (Object.keys(authoritativeHistoryCoverageByRoom.value).length > 0) {
      authoritativeHistoryCoverageByRoom.value = {}
    }
  }

  let autoMarkReadPredicate: (() => boolean) | null = null

  const setAutoMarkReadPredicate = (predicate: (() => boolean) | null, expectedPrevious?: (() => boolean) | null) => {
    if (predicate === null && expectedPrevious && autoMarkReadPredicate !== expectedPrevious) {
      return
    }
    autoMarkReadPredicate = predicate
  }

  const resyncAfterReconnect = async (epoch: number): Promise<void> => {
    clearAuthoritativeHistoryCoverage()
    await syncRooms(epoch)
    const ctx = getV2CoreContext()
    if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return
    const parentId = effectiveActiveParentRoomId.value
    if (parentId && roomsById.value[parentId]) {
      void topicActions.loadTopics(parentId, { expectedEpoch: epoch }).catch(() => {})
    }
    if (activeRoomId.value && roomsById.value[activeRoomId.value]) {
      const targetActiveRoomId = activeRoomId.value
      await loadRoomMessagesPage(targetActiveRoomId, { limit: 50, expectedEpoch: epoch }).catch((err) => {
        if (!isRoomForbiddenError(err)) throw err
      })
      const isPageVisible = typeof document === 'undefined' || document.visibilityState !== 'hidden'
      const isAutoReadAllowed = !autoMarkReadPredicate || autoMarkReadPredicate()
      if (
        ctx.platform.sessionEpoch.isCurrent(epoch) &&
        activeRoomId.value === targetActiveRoomId &&
        !isActiveTopicUnjoined.value &&
        isPageVisible &&
        isAutoReadAllowed
      ) {
        void markRoomRead(targetActiveRoomId).catch(() => {})
      }
    }
  }

  const reset = () => {
    selectRoomGen += 1
    syncRoomsGen += 1
    roomLifecycleGenByRoom.clear()
    roomLoadGenByRoom.clear()
    membersLoadGenByRoom.clear()
    topicParentRoomIdByTopic.clear()
    topicActions.resetLoadGens()
    for (const ctrl of uploadAbortControllers.values()) {
      ctrl.abort()
    }
    uploadAbortControllers.clear()
    inFlightHistoryByKey.clear()
    clearRoomTimelineCache(timelineCache)
    roomsStore.clear()
    botMode.value = 'DIRECT_ONLY'
    activeParentRoomId.value = null
    activeRoomId.value = null
    topicsByParentRoom.value = {}
    loadingTopicsByParentRoom.value = {}
    serverTopicUnreadMentionByRoom.value = {}
    topicNotice.value = null
    messagesStore.clear()
    outboxStore.clear()
    readPositionsStore.clear()
    hasMoreStore.clear()
    reachedHistoryStartStore.clear()
    authoritativeHistoryCoverageStore.clear()
    loadingRooms.value = false
    loadingMessagesByRoom.value = {}
    membersByRoom.value = {}
    membersNextCursorByRoom.value = {}
    loadingMembersByRoom.value = {}
    pendingReplyByRoom.value = {}
    inFlightUploads.value = {}
    lastIncomingAlert.value = null
    serverHiddenSendersStore.clear()
    serverHiddenMessageIdsStore.clear()
  }

  onStoreEvent('contact:block-changed', 'chat', ({ userId, blocked, epoch }) => {
    onBlockStateChanged(userId, blocked)
    const activeId = activeRoomId.value
    const activeRoomRecord = activeId ? roomsById.value[activeId] : undefined
    const tasks: Array<Promise<unknown>> = [syncRooms(epoch)]
    if (activeId && activeRoomRecord && !isGroupScopedRoom(activeRoomRecord)) {
      tasks.push(loadRoomMessagesPage(activeId, { limit: 50, expectedEpoch: epoch }))
    }
    void Promise.allSettled(tasks)
  })

  onStoreEvent('contact:room-invite-accepted', 'chat', async ({ epoch }) => {
    await syncRooms(epoch).catch(() => {})
  })

  onStoreEvent('contact:remark-updated', 'chat', async ({ peerUserId, remark, epoch }) => {
    await syncDirectRoomRemark(peerUserId, remark, epoch)
  })

  registerV2EpochResetHandler(reset)

  return {
    roomsById,
    botMode,
    activeParentRoomId,
    activeRoomId,
    topicsByParentRoom,
    loadingTopicsByParentRoom,
    topicNotice,
    messagesByRoom,
    outboxByRoom,
    readPositionsByRoom,
    hasMoreByRoom,
    loadingRooms,
    loadingMessagesByRoom,
    membersByRoom,
    membersNextCursorByRoom,
    loadingMembersByRoom,
    pendingReplyByRoom,
    inFlightUploads,
    lastIncomingAlert,
    sortedRooms,
    effectiveActiveParentRoomId,
    activeParentRoom,
    activeTopic,
    isActiveTopicUnjoined,
    activeRoom,
    activeTimeline,
    hydrateFromStorage,
    syncRooms,
    loadRoomMessagesPage,
    selectRoom,
    selectTopic,
    returnToParentRoom,
    clearActiveSelection,
    setTopicNotice,
    loadEarlierMessages,
    fetchAllStackedMessages,
    openDirectChat,
    loadRoomMembers,
    ...groupAdminActions,
    ...topicActions,
    findDirectRoomByPeer,
    syncDirectRoomRemark,
    sendTextMessage,
    sendComposedMessage,
    sendAttachmentMessage,
    cancelUpload,
    cancelRoomUploads,
    setPendingReply,
    getEffectiveBlockedUserIds,
    onBlockStateChanged,
    evictRoomLocalState,
    retryOutboxMessage,
    discardFailedOutboxMessage,
    handleIncomingMessage,
    markRoomRead,
    setAutoMarkReadPredicate,
    handleReadUpdated,
    handleRoomsChanged,
    updateRoomPreferences,
    clearAuthoritativeHistoryCoverage,
    resyncAfterReconnect,
    reset
  }
})
