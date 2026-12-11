import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { resolveAvatarDisplayUrl } from '@/v2/core/api'
import { getV2CoreContext } from '@/v2/core/context'
import {
  buildRoomTimeline,
  clampMonotonicReadSeq,
  compareSeq,
  computeRoomUnreadCount,
  generateClientMessageId,
  maxSeq,
  mergeRoomMessages,
  minSeq,
  parseSeqBigInt,
  reconcileOutboxWithMessages,
  sortRooms
} from '@/v2/core/seq'
import { V2_STORE_OPTIONS } from '@/v2/core/storeOptions'
import {
  type ChatMessageFramePayload,
  type ChatReadUpdatedFramePayload,
  formatMessagePreviewText,
  outboxToCommittedRecord,
  type RoomSummaryDto,
  type RoomsChangedFramePayload,
  type ServerMessageDto,
  serverMessageToLocalRecord,
  type V2RoomView,
  type V2TimelineItem
} from '@/v2/core/types'
import { resolveV2Endpoints } from '@/v2/config/deployment'
import { SessionEpochStaleError, V2HttpError } from '@/v2/platform/contracts/http'
import type {
  LocalMessageRecord,
  LocalOutboxRecord,
  LocalReadPositionRecord,
  LocalRoomRecord
} from '@/v2/platform/contracts/storage'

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

export const useV2ChatStore = defineStore(
  'v2-chat',
  () => {
    const roomsById = ref<Record<string, LocalRoomRecord>>({})
    const activeRoomId = ref<string | null>(null)
    const messagesByRoom = ref<Record<string, LocalMessageRecord[]>>({})
    const outboxByRoom = ref<Record<string, LocalOutboxRecord[]>>({})
    const readPositionsByRoom = ref<Record<string, LocalReadPositionRecord>>({})
    const hasMoreByRoom = ref<Record<string, boolean>>({})
    const loadingRooms = ref(false)
    const loadingMessagesByRoom = ref<Record<string, boolean>>({})

    const getCurrentUserId = (): string => {
      return getV2CoreContext().platform.auth.getSession()?.account.id ?? ''
    }

    const sortedRooms = computed<V2RoomView[]>(() => {
      const ctx = getV2CoreContext()
      const endpoints = resolveV2Endpoints({ runtimePlatform: ctx.platform.runtime.runtimePlatform })
      const currentUserId = getCurrentUserId()

      // 读取联系人与用户缓存以渲染私聊对端昵称/备注/头像
      let usersById: Record<
        string,
        { id: string; username: string; displayName: string; avatarUrl: string | null; accountType: 'HUMAN' | 'AICLAW' }
      > = {}
      let contactsById: Record<string, { remark: string | null }> = {}
      try {
        // 动态同步读取已注册 store，不建立模块顶层循环依赖
        const piniaState = getActivePiniaState()
        usersById = piniaState.usersById
        contactsById = piniaState.contactsById
      } catch {
        // ignore
      }

      const views: V2RoomView[] = Object.values(roomsById.value).map((room) => {
        const previewMeta = decodeRoomPreview(room.previewJson)
        const peerUser = room.peerUserId ? (usersById[room.peerUserId] ?? null) : null
        const contactRemark = room.peerUserId ? (contactsById[room.peerUserId]?.remark ?? null) : null
        const remark = contactRemark ?? previewMeta.remark ?? null

        const messages = messagesByRoom.value[room.roomId] ?? []
        const readPos = readPositionsByRoom.value[room.roomId]
        const readSeq = readPos?.readSeq ?? '0'
        const unreadCount = computeRoomUnreadCount({
          messages,
          readSeq,
          roomLastSeq: room.roomLastSeq,
          currentUserId,
          serverUnreadCount: room.serverUnreadCount,
          hasMoreHistory: hasMoreByRoom.value[room.roomId]
        })

        let previewText = ''
        if (messages.length > 0) {
          const latest = messages[messages.length - 1]
          try {
            previewText = formatMessagePreviewText(latest.kind, JSON.parse(latest.bodyJson))
          } catch {
            previewText = ''
          }
        } else if (previewMeta.previewMessage) {
          previewText = formatMessagePreviewText(previewMeta.previewMessage.kind, previewMeta.previewMessage.body)
        }

        const displayName =
          room.roomType === 'DIRECT'
            ? remark || peerUser?.displayName || peerUser?.username || room.name || room.peerUserId || room.roomId
            : room.name || room.roomId
        const rawAvatar = room.roomType === 'DIRECT' ? (peerUser?.avatarUrl ?? room.avatarUrl) : room.avatarUrl

        return {
          ...room,
          readSeq,
          remark,
          peerUser,
          displayName,
          displayAvatarUrl: resolveAvatarDisplayUrl(rawAvatar, endpoints.apiBaseUrl),
          previewText,
          unreadCount
        }
      })

      return sortRooms(views)
    })

    const activeRoom = computed<V2RoomView | null>(() => {
      if (!activeRoomId.value) return null
      return sortedRooms.value.find((room) => room.roomId === activeRoomId.value) ?? null
    })

    const activeTimeline = computed<V2TimelineItem[]>(() => {
      if (!activeRoomId.value) return []
      const roomId = activeRoomId.value
      return buildRoomTimeline(messagesByRoom.value[roomId] ?? [], outboxByRoom.value[roomId] ?? [], getCurrentUserId())
    })

    // 供 sortedRooms 计算属性响应式读取联系人/用户缓存，避免顶层循环导入
    let contactsStoreResolver:
      | (() => {
          usersById: Record<
            string,
            {
              id: string
              username: string
              displayName: string
              avatarUrl: string | null
              accountType: 'HUMAN' | 'AICLAW'
            }
          >
          contactByUserId: Record<string, { remark: string | null }>
        })
      | null = null

    const ensureContactsResolver = async () => {
      if (!contactsStoreResolver) {
        const { useV2ContactsStore } = await import('@/v2/core/stores/contacts')
        contactsStoreResolver = () => {
          const store = useV2ContactsStore()
          return {
            usersById: store.usersById,
            contactByUserId: store.contactByUserId
          }
        }
      }
      return contactsStoreResolver
    }

    const getActivePiniaState = () => {
      if (!contactsStoreResolver) {
        return { usersById: {}, contactsById: {} }
      }
      const data = contactsStoreResolver()
      return {
        usersById: data.usersById,
        contactsById: data.contactByUserId
      }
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
        return readPositionsByRoom.value[roomId]?.readSeq ?? '0'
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

      await ctx.platform.storage
        .upsertReadPosition(roomId, effectiveReadSeq, nextEpochNum.toString(), epoch)
        .catch(() => {})
      return effectiveReadSeq
    }

    const mergeAndPersistRoomMessages = async (
      roomId: string,
      incoming: LocalMessageRecord[],
      epoch: number
    ): Promise<LocalMessageRecord[]> => {
      const ctx = getV2CoreContext()
      if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return []
      const existing = messagesByRoom.value[roomId] ?? []
      const merged = mergeRoomMessages(existing, incoming)
      messagesByRoom.value = {
        ...messagesByRoom.value,
        [roomId]: merged
      }

      // 原位认领：移除已被正式消息（POST 或 WS 任一先到）认领的待发项
      const currentOutbox = outboxByRoom.value[roomId] ?? []
      if (currentOutbox.length > 0) {
        const { remaining, claimedIds } = reconcileOutboxWithMessages(currentOutbox, merged)
        if (claimedIds.length > 0) {
          outboxByRoom.value = {
            ...outboxByRoom.value,
            [roomId]: remaining
          }
          for (const cid of claimedIds) {
            await ctx.platform.storage.removeOutboxItem(cid, epoch).catch(() => {})
          }
        }
      }

      if (incoming.length > 0) {
        await ctx.platform.storage.upsertMessages(incoming, epoch).catch(() => {})
      }
      return merged
    }

    const hydrateFromStorage = async (expectedEpoch?: number): Promise<void> => {
      await ensureContactsResolver()
      const ctx = getV2CoreContext()
      const epoch = expectedEpoch ?? ctx.platform.sessionEpoch.current
      if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return

      try {
        const [storedRooms, storedOutbox] = await Promise.all([
          ctx.platform.storage.listRooms(epoch),
          ctx.platform.storage.listOutboxItems(undefined, epoch)
        ])
        if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return

        const nextRooms: Record<string, LocalRoomRecord> = {}
        const nextReadPos: Record<string, LocalReadPositionRecord> = { ...readPositionsByRoom.value }
        for (const room of storedRooms) {
          nextRooms[room.roomId] = room
          const rp = await ctx.platform.storage.getReadPosition(room.roomId, epoch).catch(() => null)
          if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return
          if (rp) {
            nextReadPos[room.roomId] = rp
          }
        }
        roomsById.value = nextRooms
        readPositionsByRoom.value = nextReadPos

        const nextOutbox: Record<string, LocalOutboxRecord[]> = {}
        for (const item of storedOutbox) {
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

    const toLocalRoomRecord = (dto: RoomSummaryDto): LocalRoomRecord => ({
      roomId: dto.roomId,
      roomType: dto.roomType,
      name: dto.name ?? '',
      avatarUrl: dto.avatarUrl ?? null,
      peerUserId: dto.peerUserId ?? null,
      ownerId: dto.ownerId ?? null,
      memberEpoch: dto.memberEpoch,
      membershipVersion: dto.membershipVersion,
      pinned: Boolean(dto.pinned),
      muted: Boolean(dto.muted),
      roomLastSeq: dto.roomLastSeq,
      serverUnreadCount: dto.visibleUnreadCount ?? 0,
      previewJson: encodeRoomPreview(dto.remark ?? null, dto.previewMessage ?? null),
      updatedAt: dto.updatedAt
    })

    const syncRooms = async (expectedEpoch?: number): Promise<V2RoomView[]> => {
      await ensureContactsResolver()
      const ctx = getV2CoreContext()
      const epoch = expectedEpoch ?? ctx.platform.sessionEpoch.current
      if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return []

      loadingRooms.value = true
      try {
        const fetched: RoomSummaryDto[] = []
        let cursor: string | undefined
        for (let page = 0; page < 20; page += 1) {
          const resp = await ctx.api.listRooms({ cursor, limit: 50 }, epoch)
          ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.syncRooms')
          fetched.push(...resp.data.items)
          if (!resp.data.nextCursor) {
            break
          }
          cursor = resp.data.nextCursor
        }

        const fetchedIds = new Set(fetched.map((item) => item.roomId))
        const prevIds = Object.keys(roomsById.value)
        const nextRoomsMap: Record<string, LocalRoomRecord> = {}
        const toPersist: LocalRoomRecord[] = []
        const peerIds: string[] = []

        for (const dto of fetched) {
          const localRec = toLocalRoomRecord(dto)
          nextRoomsMap[dto.roomId] = localRec
          toPersist.push(localRec)
          if (dto.peerUserId) {
            peerIds.push(dto.peerUserId)
          }
          await applyReadPositionMonotonic(dto.roomId, dto.readSeq, dto.memberEpoch, epoch, dto.roomLastSeq)
        }

        roomsById.value = nextRoomsMap
        await ctx.platform.storage.upsertRooms(toPersist, epoch).catch(() => {})

        // 移除已不在服务端列表中的房间（例如被拉黑/退群）
        for (const oldId of prevIds) {
          if (!fetchedIds.has(oldId)) {
            await ctx.platform.storage.deleteRoom(oldId, epoch).catch(() => {})
            if (activeRoomId.value === oldId) {
              activeRoomId.value = null
            }
          }
        }

        if (peerIds.length > 0) {
          const { useV2ContactsStore } = await import('@/v2/core/stores/contacts')
          await useV2ContactsStore()
            .resolveUsers(peerIds, epoch)
            .catch(() => {})
        }

        return sortedRooms.value
      } catch (error) {
        if (error instanceof SessionEpochStaleError) return []
        throw error
      } finally {
        loadingRooms.value = false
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

      loadingMessagesByRoom.value = {
        ...loadingMessagesByRoom.value,
        [roomId]: true
      }

      try {
        // 先加载对应本地持久化历史（绝不删除更早的本地消息）
        const localRows = await ctx.platform.storage
          .listRoomMessages({ roomId, beforeSeq: options.beforeSeq, limit: options.limit ?? 50 }, epoch)
          .catch(() => [])
        if (!ctx.platform.sessionEpoch.isCurrent(epoch)) {
          return { messages: [], hasMore: false }
        }
        if (localRows.length > 0) {
          await mergeAndPersistRoomMessages(roomId, localRows, epoch)
        }

        const resp = await ctx.api.listRoomMessages(
          roomId,
          { beforeSeq: options.beforeSeq, limit: options.limit ?? 50 },
          epoch
        )
        ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.loadRoomMessagesPage')

        const incoming = resp.data.messages.map((msg) => serverMessageToLocalRecord(roomId, msg))
        const merged = await mergeAndPersistRoomMessages(roomId, incoming, epoch)

        const existingRoom = roomsById.value[roomId]
        if (existingRoom) {
          const updatedRoom: LocalRoomRecord = {
            ...existingRoom,
            memberEpoch: resp.data.memberEpoch,
            membershipVersion: resp.data.membershipVersion,
            roomLastSeq: maxSeq(existingRoom.roomLastSeq || '0', resp.data.roomLastSeq || '0')
          }
          roomsById.value = {
            ...roomsById.value,
            [roomId]: updatedRoom
          }
          await ctx.platform.storage.upsertRooms([updatedRoom], epoch).catch(() => {})
        }

        await applyReadPositionMonotonic(roomId, resp.data.readSeq, resp.data.memberEpoch, epoch, resp.data.roomLastSeq)

        hasMoreByRoom.value = {
          ...hasMoreByRoom.value,
          [roomId]: Boolean(resp.data.hasMore)
        }

        return { messages: merged, hasMore: Boolean(resp.data.hasMore) }
      } catch (error) {
        if (error instanceof SessionEpochStaleError) {
          return { messages: [], hasMore: false }
        }
        throw error
      } finally {
        loadingMessagesByRoom.value = {
          ...loadingMessagesByRoom.value,
          [roomId]: false
        }
      }
    }

    const selectRoom = async (roomId: string): Promise<void> => {
      const ctx = getV2CoreContext()
      const epoch = ctx.platform.sessionEpoch.current
      activeRoomId.value = roomId

      // 优先恢复本地待发项和最新历史，立即可见
      const [localMessages, localOutbox, localReadPos] = await Promise.all([
        ctx.platform.storage.listRoomMessages({ roomId, limit: 100 }, epoch).catch(() => []),
        ctx.platform.storage.listOutboxItems(roomId, epoch).catch(() => []),
        ctx.platform.storage.getReadPosition(roomId, epoch).catch(() => null)
      ])
      if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return

      if (localOutbox.length > 0) {
        outboxByRoom.value = {
          ...outboxByRoom.value,
          [roomId]: localOutbox
        }
      }
      if (localMessages.length > 0) {
        await mergeAndPersistRoomMessages(roomId, localMessages, epoch)
      }
      if (localReadPos) {
        readPositionsByRoom.value = {
          ...readPositionsByRoom.value,
          [roomId]: localReadPos
        }
      }

      await loadRoomMessagesPage(roomId, { limit: 50, expectedEpoch: epoch })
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
      return messagesByRoom.value[roomId] ?? []
    }

    const openDirectChat = async (peerUserId: string): Promise<string> => {
      const ctx = getV2CoreContext()
      const epoch = ctx.platform.sessionEpoch.current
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
      }

      await syncRooms(epoch)
      await selectRoom(roomId)
      return roomId
    }

    const executeOutboxSend = async (outboxItem: LocalOutboxRecord, epoch: number): Promise<LocalMessageRecord> => {
      const ctx = getV2CoreContext()
      const currentUserId = getCurrentUserId()

      // 标记为 SENDING 并持久化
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

      try {
        const body = JSON.parse(outboxItem.bodyJson) as { text: string } | { attachmentId: string }
        const mentions = outboxItem.mentionsJson ? (JSON.parse(outboxItem.mentionsJson) as string[]) : undefined
        const resp = await ctx.api.sendMessage(
          outboxItem.roomId,
          {
            clientMessageId: outboxItem.clientMessageId,
            memberEpoch: outboxItem.memberEpoch,
            kind: outboxItem.kind,
            body,
            mentions,
            inReplyTo: outboxItem.inReplyTo ?? undefined
          },
          epoch
        )
        ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.executeOutboxSend')

        // 兼容 24h 重试且服务端已裁剪原消息（message === null）的场景：用 receipt + 本地 outbox 补齐记录
        const committed: LocalMessageRecord = resp.data.message
          ? serverMessageToLocalRecord(outboxItem.roomId, resp.data.message)
          : outboxToCommittedRecord(outboxItem, resp.data.receipt, currentUserId)

        await mergeAndPersistRoomMessages(outboxItem.roomId, [committed], epoch)

        const room = roomsById.value[outboxItem.roomId]
        if (room) {
          const previewMeta = decodeRoomPreview(room.previewJson)
          const updatedRoom: LocalRoomRecord = {
            ...room,
            roomLastSeq: maxSeq(room.roomLastSeq || '0', committed.seq),
            updatedAt: committed.committedAt > room.updatedAt ? committed.committedAt : room.updatedAt,
            previewJson: encodeRoomPreview(
              previewMeta.remark ?? null,
              resp.data.message ?? previewMeta.previewMessage ?? null
            )
          }
          roomsById.value = {
            ...roomsById.value,
            [outboxItem.roomId]: updatedRoom
          }
          await ctx.platform.storage.upsertRooms([updatedRoom], epoch).catch(() => {})
        }

        // 本人发出的消息推进本地已读游标
        await applyReadPositionMonotonic(outboxItem.roomId, committed.seq, outboxItem.memberEpoch, epoch, committed.seq)
        return committed
      } catch (error) {
        if (error instanceof SessionEpochStaleError || !ctx.platform.sessionEpoch.isCurrent(epoch)) {
          throw error
        }

        const errorCode = error instanceof V2HttpError ? error.code : 'NETWORK_ERROR'
        // 若 WS chat.message 已在超时/错误前抢先认领了该 clientMessageId，不再覆盖回 FAILED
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
        throw error
      }
    }

    const sendTextMessage = async (
      roomId: string,
      text: string,
      options?: { inReplyTo?: string | null; clientMessageId?: string }
    ): Promise<LocalMessageRecord> => {
      const ctx = getV2CoreContext()
      const epoch = ctx.platform.sessionEpoch.current
      const room = roomsById.value[roomId]
      const memberEpoch = room?.memberEpoch ?? '1'
      const clientMessageId = (options?.clientMessageId ?? generateClientMessageId()).toLowerCase()

      const outboxItem: LocalOutboxRecord = {
        clientMessageId,
        roomId,
        memberEpoch,
        kind: 'TEXT',
        bodyJson: JSON.stringify({ text }),
        mentionsJson: null,
        inReplyTo: options?.inReplyTo?.trim() || null,
        status: 'SENDING',
        errorCode: null,
        createdAt: Date.now()
      }

      return await executeOutboxSend(outboxItem, epoch)
    }

    const retryOutboxMessage = async (roomId: string, clientMessageId: string): Promise<LocalMessageRecord> => {
      const ctx = getV2CoreContext()
      const epoch = ctx.platform.sessionEpoch.current
      const list = outboxByRoom.value[roomId] ?? []
      const existing = list.find((item) => item.clientMessageId.toLowerCase() === clientMessageId.toLowerCase())
      if (!existing) {
        throw new Error(`找不到待重试消息: ${clientMessageId}`)
      }
      // 保留完全相同的 clientMessageId 走 24h 幂等重试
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
      await mergeAndPersistRoomMessages(payload.roomId, [localMsg], epoch)

      const existingRoom = roomsById.value[payload.roomId]
      if (!existingRoom) {
        await syncRooms(epoch)
        return
      }

      const previewMeta = decodeRoomPreview(existingRoom.previewJson)
      const isSelf = payload.message.senderId === getCurrentUserId()
      const updatedRoom: LocalRoomRecord = {
        ...existingRoom,
        memberEpoch: payload.memberEpoch || existingRoom.memberEpoch,
        roomLastSeq: maxSeq(existingRoom.roomLastSeq || '0', localMsg.seq),
        updatedAt: localMsg.committedAt > existingRoom.updatedAt ? localMsg.committedAt : existingRoom.updatedAt,
        serverUnreadCount: isSelf ? existingRoom.serverUnreadCount : existingRoom.serverUnreadCount + 1,
        previewJson: encodeRoomPreview(previewMeta.remark ?? null, payload.message)
      }
      roomsById.value = {
        ...roomsById.value,
        [payload.roomId]: updatedRoom
      }
      await ctx.platform.storage.upsertRooms([updatedRoom], epoch).catch(() => {})
    }

    const markRoomRead = async (roomId: string, throughSeq?: string): Promise<string | null> => {
      const ctx = getV2CoreContext()
      const epoch = ctx.platform.sessionEpoch.current
      const room = roomsById.value[roomId]
      if (!room) return null

      const messages = messagesByRoom.value[roomId] ?? []
      const latestLoadedSeq = messages.length > 0 ? messages[messages.length - 1].seq : '0'
      const candidate = throughSeq ?? maxSeq(room.roomLastSeq || '0', latestLoadedSeq)
      const currentRead = readPositionsByRoom.value[roomId]?.readSeq ?? '0'
      const clamped = clampMonotonicReadSeq({
        currentReadSeq: currentRead,
        candidateReadSeq: candidate,
        roomLastSeq: maxSeq(room.roomLastSeq || '0', latestLoadedSeq)
      })

      if (compareSeq(clamped, currentRead) <= 0 || parseSeqBigInt(clamped) === 0n) {
        return currentRead
      }

      const resp = await ctx.api.updateReadPosition(
        roomId,
        {
          throughSeq: clamped,
          memberEpoch: room.memberEpoch
        },
        epoch
      )
      ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.markRoomRead')

      const authoritativeRead = await applyReadPositionMonotonic(
        roomId,
        resp.data.readSeq,
        room.memberEpoch,
        epoch,
        room.roomLastSeq
      )
      if (compareSeq(authoritativeRead, room.roomLastSeq || '0') >= 0) {
        roomsById.value = {
          ...roomsById.value,
          [roomId]: {
            ...room,
            serverUnreadCount: 0
          }
        }
      }
      return authoritativeRead
    }

    const handleReadUpdated = async (payload: ChatReadUpdatedFramePayload, epoch: number): Promise<void> => {
      const ctx = getV2CoreContext()
      if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return
      const room = roomsById.value[payload.roomId]
      const nextRead = await applyReadPositionMonotonic(
        payload.roomId,
        payload.readSeq,
        payload.memberEpoch,
        epoch,
        room?.roomLastSeq
      )
      if (room && compareSeq(nextRead, room.roomLastSeq || '0') >= 0) {
        roomsById.value = {
          ...roomsById.value,
          [payload.roomId]: {
            ...room,
            serverUnreadCount: 0
          }
        }
      }
    }

    const handleRoomsChanged = async (_payload: RoomsChangedFramePayload, epoch: number): Promise<void> => {
      await syncRooms(epoch)
    }

    const updateRoomPreferences = async (
      roomId: string,
      patch: { pinned?: boolean; muted?: boolean }
    ): Promise<void> => {
      const ctx = getV2CoreContext()
      const epoch = ctx.platform.sessionEpoch.current
      const room = roomsById.value[roomId]
      if (!room) return
      const resp = await ctx.api.updateRoomPreferences(
        roomId,
        {
          memberEpoch: room.memberEpoch,
          ...patch
        },
        epoch
      )
      ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.updateRoomPreferences')
      const updated: LocalRoomRecord = {
        ...room,
        memberEpoch: resp.data.memberEpoch,
        pinned: resp.data.pinned,
        muted: resp.data.muted
      }
      roomsById.value = {
        ...roomsById.value,
        [roomId]: updated
      }
      await ctx.platform.storage.upsertRooms([updated], epoch).catch(() => {})
    }

    const resyncAfterReconnect = async (epoch: number): Promise<void> => {
      await syncRooms(epoch)
      if (activeRoomId.value && roomsById.value[activeRoomId.value]) {
        await loadRoomMessagesPage(activeRoomId.value, { limit: 50, expectedEpoch: epoch })
      }
    }

    const reset = () => {
      roomsById.value = {}
      activeRoomId.value = null
      messagesByRoom.value = {}
      outboxByRoom.value = {}
      readPositionsByRoom.value = {}
      hasMoreByRoom.value = {}
      loadingRooms.value = false
      loadingMessagesByRoom.value = {}
    }

    return {
      roomsById,
      activeRoomId,
      messagesByRoom,
      outboxByRoom,
      readPositionsByRoom,
      hasMoreByRoom,
      loadingRooms,
      loadingMessagesByRoom,
      sortedRooms,
      activeRoom,
      activeTimeline,
      hydrateFromStorage,
      syncRooms,
      loadRoomMessagesPage,
      selectRoom,
      loadEarlierMessages,
      fetchAllStackedMessages,
      openDirectChat,
      sendTextMessage,
      retryOutboxMessage,
      discardFailedOutboxMessage,
      handleIncomingMessage,
      markRoomRead,
      handleReadUpdated,
      handleRoomsChanged,
      updateRoomPreferences,
      resyncAfterReconnect,
      reset
    }
  },
  V2_STORE_OPTIONS
)
