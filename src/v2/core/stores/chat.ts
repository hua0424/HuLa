import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { resolveV2Endpoints } from '@/v2/config/deployment'
import { resolveAvatarDisplayUrl } from '@/v2/core/api'
import { getV2CoreContext, registerV2EpochResetHandler } from '@/v2/core/context'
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
import { useV2ContactsStore } from '@/v2/core/stores/contacts'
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

export const useV2ChatStore = defineStore(
  'v2-chat',
  () => {
    const roomsById = ref<Record<string, LocalRoomRecord>>({})
    const activeRoomId = ref<string | null>(null)
    const messagesByRoom = ref<Record<string, LocalMessageRecord[]>>({})
    const outboxByRoom = ref<Record<string, LocalOutboxRecord[]>>({})
    const readPositionsByRoom = ref<Record<string, LocalReadPositionRecord>>({})
    const hasMoreByRoom = ref<Record<string, boolean>>({})
    const reachedHistoryStartByRoom = ref<Record<string, boolean>>({})
    const loadingRooms = ref(false)
    const loadingMessagesByRoom = ref<Record<string, boolean>>({})

    let selectRoomGen = 0
    let syncRoomsGen = 0
    const roomLoadGenByRoom = new Map<string, number>()
    const inFlightHistoryByKey = new Map<string, Promise<{ messages: LocalMessageRecord[]; hasMore: boolean }>>()

    const getCurrentUserId = (): string => {
      return getV2CoreContext().platform.auth.getSession()?.account.id ?? ''
    }

    const sortedRooms = computed<V2RoomView[]>(() => {
      const ctx = getV2CoreContext()
      const endpoints = resolveV2Endpoints({ runtimePlatform: ctx.platform.runtime.runtimePlatform })
      const currentUserId = getCurrentUserId()

      const contactsStore = useV2ContactsStore()
      const usersById = contactsStore.usersById
      const contactsById = contactsStore.contactByUserId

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
          hasMoreHistory: reachedHistoryStartByRoom.value[room.roomId] ? false : hasMoreByRoom.value[room.roomId]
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
            if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return []
          }
        }
      }

      if (incoming.length > 0) {
        await ctx.platform.storage.upsertMessages(incoming, epoch).catch(() => {})
      }
      return merged
    }

    const hydrateFromStorage = async (expectedEpoch?: number): Promise<void> => {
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
        if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return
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

      return {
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
        roomLastSeq: effectiveLastSeq,
        serverUnreadCount: effectiveServerUnread,
        previewJson: encodeRoomPreview(dto.remark ?? null, dto.previewMessage ?? null),
        updatedAt: effectiveUpdatedAt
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
        if (gen !== syncRoomsGen || !ctx.platform.sessionEpoch.isCurrent(epoch)) {
          return sortedRooms.value
        }

        const fetchedIds = new Set(fetched.map((item) => item.roomId))
        const prevIds = Object.keys(roomsById.value)
        const nextRoomsMap: Record<string, LocalRoomRecord> = {}
        const toPersist: LocalRoomRecord[] = []
        const peerIds: string[] = []

        for (const dto of fetched) {
          const existingRoom = roomsById.value[dto.roomId]
          const effectiveLastSeq = maxSeq(existingRoom?.roomLastSeq || '0', dto.roomLastSeq || '0')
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
          const localRec = toLocalRoomRecord(dto, existingRoom, effectiveReadSeq)
          nextRoomsMap[dto.roomId] = localRec
          toPersist.push(localRec)
          if (dto.peerUserId) {
            peerIds.push(dto.peerUserId)
          }
        }

        if (gen !== syncRoomsGen || !ctx.platform.sessionEpoch.isCurrent(epoch)) {
          return []
        }
        roomsById.value = nextRoomsMap
        await ctx.platform.storage.upsertRooms(toPersist, epoch).catch(() => {})
        if (gen !== syncRoomsGen || !ctx.platform.sessionEpoch.isCurrent(epoch)) {
          return []
        }

        for (const oldId of prevIds) {
          if (!fetchedIds.has(oldId)) {
            await ctx.platform.storage.deleteRoom(oldId, epoch).catch(() => {})
            if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return []
            const nextMessages = { ...messagesByRoom.value }
            delete nextMessages[oldId]
            messagesByRoom.value = nextMessages

            const nextOutbox = { ...outboxByRoom.value }
            delete nextOutbox[oldId]
            outboxByRoom.value = nextOutbox

            const nextReadPos = { ...readPositionsByRoom.value }
            delete nextReadPos[oldId]
            readPositionsByRoom.value = nextReadPos

            const nextHasMore = { ...hasMoreByRoom.value }
            delete nextHasMore[oldId]
            hasMoreByRoom.value = nextHasMore

            const nextReached = { ...reachedHistoryStartByRoom.value }
            delete nextReached[oldId]
            reachedHistoryStartByRoom.value = nextReached

            if (activeRoomId.value === oldId) {
              activeRoomId.value = null
            }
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

      const cursorKey = `${epoch}:${roomId}:${options.beforeSeq ?? 'latest'}`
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
          if (!ctx.platform.sessionEpoch.isCurrent(epoch)) {
            return { messages: [], hasMore: false }
          }
          if (localRows.length > 0) {
            await mergeAndPersistRoomMessages(roomId, localRows, epoch)
          }
          if (!ctx.platform.sessionEpoch.isCurrent(epoch)) {
            return { messages: [], hasMore: false }
          }

          const resp = await ctx.api.listRoomMessages(
            roomId,
            { beforeSeq: options.beforeSeq, limit: options.limit ?? 50 },
            epoch
          )
          ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.loadRoomMessagesPage')

          const incoming = resp.data.messages.map((msg) => serverMessageToLocalRecord(roomId, msg))
          const merged = await mergeAndPersistRoomMessages(roomId, incoming, epoch)
          if (!ctx.platform.sessionEpoch.isCurrent(epoch)) {
            return { messages: [], hasMore: false }
          }

          const effectiveReadSeq = await applyReadPositionMonotonic(
            roomId,
            resp.data.readSeq,
            resp.data.memberEpoch,
            epoch,
            resp.data.roomLastSeq
          )
          if (!ctx.platform.sessionEpoch.isCurrent(epoch)) {
            return { messages: [], hasMore: false }
          }

          const existingRoom = roomsById.value[roomId]
          if (existingRoom) {
            const nextLastSeq = maxSeq(existingRoom.roomLastSeq || '0', resp.data.roomLastSeq || '0')
            const updatedRoom: LocalRoomRecord = {
              ...existingRoom,
              memberEpoch: resp.data.memberEpoch,
              membershipVersion: resp.data.membershipVersion,
              roomLastSeq: nextLastSeq,
              serverUnreadCount: clampServerUnreadCount(existingRoom.serverUnreadCount, effectiveReadSeq, nextLastSeq)
            }
            roomsById.value = {
              ...roomsById.value,
              [roomId]: updatedRoom
            }
            await ctx.platform.storage.upsertRooms([updatedRoom], epoch).catch(() => {})
          }
          if (!ctx.platform.sessionEpoch.isCurrent(epoch)) {
            return { messages: [], hasMore: false }
          }

          // Must-fix 3：已翻到房间历史起点（beforeSeq 翻页返回 hasMore:false，或首屏本身即无更多）后，
          // 后续拉取最新页（beforeSeq 为空）不得把 hasMoreByRoom 覆盖回 true。
          const pageHasMore = Boolean(resp.data.hasMore)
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

    const selectRoom = async (roomId: string): Promise<void> => {
      const ctx = getV2CoreContext()
      const epoch = ctx.platform.sessionEpoch.current
      const mySelectGen = ++selectRoomGen
      activeRoomId.value = roomId

      const [localMessages, localOutbox, localReadPos] = await Promise.all([
        ctx.platform.storage.listRoomMessages({ roomId, limit: 100 }, epoch).catch(() => []),
        ctx.platform.storage.listOutboxItems(roomId, epoch).catch(() => []),
        ctx.platform.storage.getReadPosition(roomId, epoch).catch(() => null)
      ])
      if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return

      if (localOutbox.length > 0) {
        const mergedOutbox = mergeRoomOutboxRecords(outboxByRoom.value[roomId] ?? [], localOutbox)
        const existingMsgs = messagesByRoom.value[roomId] ?? []
        const { remaining } = reconcileOutboxWithMessages(mergedOutbox, existingMsgs)
        outboxByRoom.value = {
          ...outboxByRoom.value,
          [roomId]: remaining
        }
      }
      if (localMessages.length > 0) {
        await mergeAndPersistRoomMessages(roomId, localMessages, epoch)
      }
      if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return
      if (localReadPos) {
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

        const committed: LocalMessageRecord = resp.data.message
          ? serverMessageToLocalRecord(outboxItem.roomId, resp.data.message)
          : outboxToCommittedRecord(outboxItem, resp.data.receipt, currentUserId)

        await mergeAndPersistRoomMessages(outboxItem.roomId, [committed], epoch)
        ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.executeOutboxSend.afterMerge')

        const nextRead = await applyReadPositionMonotonic(
          outboxItem.roomId,
          committed.seq,
          outboxItem.memberEpoch,
          epoch,
          committed.seq
        )
        ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.executeOutboxSend.afterRead')

        const room = roomsById.value[outboxItem.roomId]
        if (room) {
          const previewMeta = decodeRoomPreview(room.previewJson)
          const nextLastSeq = maxSeq(room.roomLastSeq || '0', committed.seq)
          const updatedRoom: LocalRoomRecord = {
            ...room,
            roomLastSeq: nextLastSeq,
            updatedAt: committed.committedAt > room.updatedAt ? committed.committedAt : room.updatedAt,
            serverUnreadCount: clampServerUnreadCount(room.serverUnreadCount, nextRead, nextLastSeq),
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

        return committed
      } catch (error) {
        if (error instanceof SessionEpochStaleError || !ctx.platform.sessionEpoch.isCurrent(epoch)) {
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
      const existingBefore = messagesByRoom.value[payload.roomId] ?? []
      const alreadyKnown = existingBefore.some((item) => item.messageId === localMsg.messageId)
      const existingRoomBefore = roomsById.value[payload.roomId]
      const prevRoomLastSeq = existingRoomBefore?.roomLastSeq || '0'
      const currentReadSeq = readPositionsByRoom.value[payload.roomId]?.readSeq ?? '0'

      await mergeAndPersistRoomMessages(payload.roomId, [localMsg], epoch)
      if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return

      const existingRoom = roomsById.value[payload.roomId]
      if (!existingRoom) {
        await syncRooms(epoch)
        return
      }

      const previewMeta = decodeRoomPreview(existingRoom.previewJson)
      const isSelf = payload.message.senderId === getCurrentUserId()
      const nextLastSeq = maxSeq(existingRoom.roomLastSeq || '0', localMsg.seq)

      // Must-fix 4：仅当该 WS 消息是真正新增的非本人未读消息（未重投、seq > prevRoomLastSeq 且 seq > readSeq）时才递增未读
      const isFreshUnread =
        !isSelf &&
        !alreadyKnown &&
        compareSeq(localMsg.seq, prevRoomLastSeq) > 0 &&
        compareSeq(localMsg.seq, currentReadSeq) > 0
      const nextServerUnread = clampServerUnreadCount(
        existingRoom.serverUnreadCount + (isFreshUnread ? 1 : 0),
        currentReadSeq,
        nextLastSeq
      )

      const isNewerPreview = !alreadyKnown && compareSeq(localMsg.seq, prevRoomLastSeq) >= 0
      const updatedRoom: LocalRoomRecord = {
        ...existingRoom,
        memberEpoch: payload.memberEpoch || existingRoom.memberEpoch,
        roomLastSeq: nextLastSeq,
        updatedAt: localMsg.committedAt > existingRoom.updatedAt ? localMsg.committedAt : existingRoom.updatedAt,
        serverUnreadCount: nextServerUnread,
        previewJson: isNewerPreview
          ? encodeRoomPreview(previewMeta.remark ?? null, payload.message)
          : existingRoom.previewJson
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
      const upperSeq = maxSeq(room.roomLastSeq || '0', latestLoadedSeq)
      const candidate = throughSeq ?? upperSeq
      const currentRead = readPositionsByRoom.value[roomId]?.readSeq ?? '0'
      const clamped = clampMonotonicReadSeq({
        currentReadSeq: currentRead,
        candidateReadSeq: candidate,
        roomLastSeq: upperSeq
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
        upperSeq
      )
      if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return null

      const latestRoom = roomsById.value[roomId]
      if (latestRoom) {
        const nextLast = maxSeq(latestRoom.roomLastSeq || '0', upperSeq)
        roomsById.value = {
          ...roomsById.value,
          [roomId]: {
            ...latestRoom,
            serverUnreadCount: clampServerUnreadCount(latestRoom.serverUnreadCount, authoritativeRead, nextLast)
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
      if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return
      const latestRoom = roomsById.value[payload.roomId]
      if (latestRoom) {
        roomsById.value = {
          ...roomsById.value,
          [payload.roomId]: {
            ...latestRoom,
            serverUnreadCount: clampServerUnreadCount(
              latestRoom.serverUnreadCount,
              nextRead,
              latestRoom.roomLastSeq || '0'
            )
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
      const latestRoom = roomsById.value[roomId]
      if (!latestRoom) return
      const updated: LocalRoomRecord = {
        ...latestRoom,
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
      const ctx = getV2CoreContext()
      if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return
      if (activeRoomId.value && roomsById.value[activeRoomId.value]) {
        await loadRoomMessagesPage(activeRoomId.value, { limit: 50, expectedEpoch: epoch })
      }
    }

    const reset = () => {
      selectRoomGen += 1
      syncRoomsGen += 1
      roomLoadGenByRoom.clear()
      inFlightHistoryByKey.clear()
      roomsById.value = {}
      activeRoomId.value = null
      messagesByRoom.value = {}
      outboxByRoom.value = {}
      readPositionsByRoom.value = {}
      hasMoreByRoom.value = {}
      reachedHistoryStartByRoom.value = {}
      loadingRooms.value = false
      loadingMessagesByRoom.value = {}
    }

    registerV2EpochResetHandler(reset)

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
