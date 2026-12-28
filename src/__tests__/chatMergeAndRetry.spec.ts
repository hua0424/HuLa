import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { resetV2CoreContextForTest } from '@/core/context'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2SessionStore } from '@/core/stores/session'
import type { RoomSummaryDto, ServerMessageDto } from '@/core/types'
import { createPlatformContainer } from '@/platform'
import { makeServerMessage as baseMakeServerMessage } from '@/__tests__/helpers/v2Fixtures'
import { V2HttpError } from '@/platform/contracts/http'

const makeServerMessage = (seq: number, senderId: string, text: string, clientMessageId?: string) =>
  baseMakeServerMessage({
    messageId: `m_${seq}`,
    seq: String(seq),
    senderId,
    senderType: 'HUMAN',
    body: { text },
    committedAt: `2026-12-11T10:00:${String(seq % 60).padStart(2, '0')}.000Z`,
    ...(clientMessageId ? { clientMessageId } : {})
  })

describe('v2/core chat merge, T03 55-msg pagination, optimistic claim, retry/409 & P1-6 readSeq', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetV2CoreContextForTest()
  })

  it('paginates 55 stacked messages with BigInt seq order and NEVER deletes older local history after server trims to 10', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    sessionStore.bindPlatform(platform)

    const all55: ServerMessageDto[] = Array.from({ length: 55 }, (_, i) =>
      makeServerMessage(i + 1, i % 2 === 0 ? 'usr_bob_02' : 'usr_alice_01', `msg-${i + 1}`)
    )
    let serverWindow = [...all55]

    const roomDto: RoomSummaryDto = {
      roomId: 'r_direct_1',
      roomType: 'DIRECT',
      peerUserId: 'usr_bob_02',
      updatedAt: '2026-12-11T10:05:00.000Z',
      memberEpoch: '1',
      membershipVersion: '1',
      roomLastSeq: '55',
      readSeq: '50',
      pinned: false,
      muted: false,
      remark: 'Bob Remark',
      previewMessage: all55[54],
      visibleUnreadCount: 3
    }

    platform.mockControls!.setHttpHandler((req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') {
        return { items: [roomDto], nextCursor: null }
      }
      if (req.method === 'POST' && req.path === '/api/v2/users/batch') {
        return {
          users: {
            usr_bob_02: {
              id: 'usr_bob_02',
              username: 'bob',
              displayName: 'Bob',
              avatarUrl: null,
              accountType: 'HUMAN'
            }
          }
        }
      }
      if (req.method === 'GET' && req.path === '/api/v2/contacts') {
        return { items: [], nextCursor: null }
      }
      if (req.method === 'GET' && req.path === '/api/v2/notifications') {
        return { items: [], nextCursor: null }
      }
      if (req.method === 'GET' && req.path === '/api/v2/blocks') {
        return { items: [] }
      }
      if (req.method === 'GET' && req.path === '/api/v2/rooms/r_direct_1/messages') {
        const before = req.query?.beforeSeq ? BigInt(String(req.query.beforeSeq)) : null
        const limit = Number(req.query?.limit ?? 50)
        const eligible = serverWindow.filter((m) => (before === null ? true : BigInt(m.seq) < before))
        const slice = eligible.slice(-limit)
        return {
          roomId: 'r_direct_1',
          memberEpoch: '1',
          membershipVersion: '1',
          roomLastSeq: '55',
          readSeq: '50',
          messages: slice,
          activeRuns: [],
          hasMore: eligible.length > limit
        }
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    const chatStore = useV2ChatStore()
    await chatStore.syncRooms()

    const stacked = await chatStore.fetchAllStackedMessages('r_direct_1')
    expect(stacked).toHaveLength(55)
    expect(stacked[0].seq).toBe('1')
    expect(stacked[54].seq).toBe('55')

    // 本地未读数按 BigInt(seq) > 50 且非本人（51=bob, 52=alice, 53=bob, 54=alice, 55=bob => 3 条）
    expect(chatStore.sortedRooms[0].unreadCount).toBe(3)
    expect(chatStore.sortedRooms[0].displayName).toBe('Bob Remark')

    // 模拟服务端软裁剪仅保留最近 10 条（46..55），再次拉取绝不删除本地已存的 1..45
    serverWindow = all55.slice(-10)
    await chatStore.loadRoomMessagesPage('r_direct_1', { limit: 50 })
    const afterTrim = chatStore.messagesByRoom.r_direct_1
    expect(afterTrim).toHaveLength(55)
    expect(afterTrim[0].seq).toBe('1')
    expect(afterTrim[54].seq).toBe('55')

    // 重复注入相同 WS chat.message 严格按 (roomId, messageId) 去重
    platform.mockControls!.simulateIncomingFrame({
      v: 2,
      type: 'chat.message',
      payload: {
        roomId: 'r_direct_1',
        memberEpoch: '1',
        message: all55[54]
      }
    })
    await Promise.resolve()
    expect(chatStore.messagesByRoom.r_direct_1).toHaveLength(55)
  })

  it('claims optimistic bubble in-place whether WS or POST arrives first, supports 24h retry (including message:null) and 409 conflict', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'tauri-windows' })
    const sessionStore = useV2SessionStore()
    sessionStore.bindPlatform(platform)

    let nextSeq = 10
    let sendMode: 'ws-first' | 'fail-then-retry-null' | 'conflict' = 'ws-first'
    const sentClientIds: string[] = []
    const releasePostRef: { resolve: (() => void) | null } = { resolve: null }

    platform.mockControls!.setHttpHandler(async (req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') {
        return {
          items: [
            {
              roomId: 'r1',
              roomType: 'DIRECT',
              peerUserId: 'usr_bob_02',
              updatedAt: '2026-12-11T10:00:00.000Z',
              memberEpoch: '1',
              membershipVersion: '1',
              roomLastSeq: '10',
              readSeq: '10',
              pinned: false,
              muted: false,
              remark: null,
              previewMessage: null,
              visibleUnreadCount: 0
            }
          ],
          nextCursor: null
        }
      }
      if (req.method === 'POST' && req.path === '/api/v2/users/batch') return { users: {} }
      if (req.method === 'GET' && req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/blocks') return { items: [] }
      if (req.method === 'GET' && req.path === '/api/v2/rooms/r1/messages') {
        return {
          roomId: 'r1',
          memberEpoch: '1',
          membershipVersion: '1',
          roomLastSeq: String(nextSeq),
          readSeq: '10',
          messages: [],
          activeRuns: [],
          hasMore: false
        }
      }
      if (req.method === 'POST' && req.path === '/api/v2/rooms/r1/messages') {
        const body = req.body as { clientMessageId: string; body: { text: string } }
        sentClientIds.push(body.clientMessageId)

        if (sendMode === 'ws-first') {
          nextSeq += 1
          const committed = makeServerMessage(nextSeq, 'usr_alice_01', body.body.text, body.clientMessageId)
          // WS 先于 POST 响应到达
          platform.mockControls!.simulateIncomingFrame({
            v: 2,
            type: 'chat.message',
            payload: { roomId: 'r1', memberEpoch: '1', message: committed }
          })
          await new Promise<void>((resolve) => {
            releasePostRef.resolve = resolve
          })
          return {
            receipt: {
              messageId: committed.messageId,
              seq: committed.seq,
              clientMessageId: body.clientMessageId,
              committedAt: committed.committedAt
            },
            message: committed,
            deliveries: []
          }
        }

        if (sendMode === 'fail-then-retry-null') {
          if (sentClientIds.filter((id) => id === body.clientMessageId).length === 1) {
            throw new Error('network timeout')
          }
          nextSeq += 1
          // 模拟 24h 重试且服务端已裁剪原消息（返回 200 且 message: null）
          return {
            receipt: {
              messageId: `m_${nextSeq}`,
              seq: String(nextSeq),
              clientMessageId: body.clientMessageId,
              committedAt: '2026-12-11T10:12:00.000Z'
            },
            message: null,
            deliveries: []
          }
        }

        throw new V2HttpError(409, 'SEND_KEY_CONFLICT', 'duplicate clientMessageId with different body', 'req-409')
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    const chatStore = useV2ChatStore()
    await chatStore.syncRooms()
    await chatStore.selectRoom('r1')

    // 1) WS 先到再 POST 返回 -> 原位认领且零重复气泡
    const sendPromise = chatStore.sendTextMessage('r1', 'ws first text')
    await vi.waitFor(() => {
      expect(chatStore.activeTimeline).toHaveLength(1)
      expect(chatStore.activeTimeline[0].status).toBe('SENT')
    })
    releasePostRef.resolve?.()
    await sendPromise
    expect(chatStore.activeTimeline).toHaveLength(1)
    expect(chatStore.activeTimeline[0].text).toBe('ws first text')
    expect(chatStore.outboxByRoom.r1 ?? []).toHaveLength(0)

    // 2) 网络超时失败后使用完全相同的 clientMessageId 重试，且兼容服务端 message: null 回执
    sendMode = 'fail-then-retry-null'
    await expect(chatStore.sendTextMessage('r1', 'retry me')).rejects.toThrow('network timeout')
    const failedOutbox = chatStore.outboxByRoom.r1
    expect(failedOutbox).toHaveLength(1)
    expect(failedOutbox[0].status).toBe('FAILED')
    const retryCid = failedOutbox[0].clientMessageId

    const retried = await chatStore.retryOutboxMessage('r1', retryCid)
    expect(retried.clientMessageId).toBe(retryCid)
    expect(sentClientIds.filter((id) => id === retryCid)).toHaveLength(2)
    expect(chatStore.outboxByRoom.r1).toHaveLength(0)
    expect(chatStore.activeTimeline).toHaveLength(2)
    expect(chatStore.activeTimeline[1].text).toBe('retry me')

    // 3) 409 SEND_KEY_CONFLICT 不破坏已有时间线，并明确标记错误码
    sendMode = 'conflict'
    await expect(chatStore.sendTextMessage('r1', 'conflicting')).rejects.toBeInstanceOf(V2HttpError)
    expect(chatStore.outboxByRoom.r1).toHaveLength(1)
    expect(chatStore.outboxByRoom.r1[0].errorCode).toBe('SEND_KEY_CONFLICT')
    expect(chatStore.messagesByRoom.r1).toHaveLength(2)
  })

  it('sorts rooms pinned DESC, updatedAt DESC, roomId ASC and enforces monotonic read position sync', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    sessionStore.bindPlatform(platform)

    const putReadCalls: Array<{ throughSeq: string; memberEpoch: string }> = []
    platform.mockControls!.setHttpHandler((req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') {
        return {
          items: [
            {
              roomId: 'r_b',
              roomType: 'DIRECT',
              peerUserId: 'u_b',
              updatedAt: '2026-12-11T10:00:00.000Z',
              memberEpoch: '1',
              membershipVersion: '1',
              roomLastSeq: '10',
              readSeq: '5',
              pinned: false,
              muted: false,
              remark: null,
              previewMessage: null,
              visibleUnreadCount: 5
            },
            {
              roomId: 'r_a',
              roomType: 'DIRECT',
              peerUserId: 'u_a',
              updatedAt: '2026-12-11T10:00:00.000Z',
              memberEpoch: '1',
              membershipVersion: '1',
              roomLastSeq: '10',
              readSeq: '5',
              pinned: false,
              muted: false,
              remark: null,
              previewMessage: null,
              visibleUnreadCount: 5
            },
            {
              roomId: 'r_pin',
              roomType: 'DIRECT',
              peerUserId: 'u_p',
              updatedAt: '2026-12-11T08:00:00.000Z',
              memberEpoch: '1',
              membershipVersion: '1',
              roomLastSeq: '2',
              readSeq: '2',
              pinned: true,
              muted: false,
              remark: null,
              previewMessage: null,
              visibleUnreadCount: 0
            }
          ],
          nextCursor: null
        }
      }
      if (req.method === 'PUT' && req.path === '/api/v2/rooms/r_a/read-position') {
        const body = req.body as { throughSeq: string; memberEpoch: string }
        putReadCalls.push(body)
        return { roomId: 'r_a', readSeq: body.throughSeq }
      }
      if (req.method === 'POST' && req.path === '/api/v2/users/batch') return { users: {} }
      if (req.method === 'GET' && req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/blocks') return { items: [] }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    const chatStore = useV2ChatStore()
    await chatStore.syncRooms()

    expect(chatStore.sortedRooms.map((r) => r.roomId)).toEqual(['r_pin', 'r_a', 'r_b'])

    // 尝试回退 readSeq="3"（小于当前 5）必须被本地拦截，不发 HTTP
    await chatStore.markRoomRead('r_a', '3')
    expect(putReadCalls).toHaveLength(0)

    // 推进到 10 正常上报；WS 收到旧的 readSeq="7" 必须忽略不回退
    await chatStore.markRoomRead('r_a', '10')
    expect(putReadCalls).toEqual([{ throughSeq: '10', memberEpoch: '1' }])
    platform.mockControls!.simulateIncomingFrame({
      v: 2,
      type: 'chat.read.updated',
      payload: { roomId: 'r_a', memberEpoch: '1', readSeq: '7' }
    })
    await Promise.resolve()
    expect(chatStore.readPositionsByRoom.r_a.readSeq).toBe('10')
  })
})
