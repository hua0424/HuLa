import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import V2ChatPane from '@/components/V2ChatPane.vue'
import { resetV2CoreContextForTest } from '@/core/context'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2ContactsStore } from '@/core/stores/contacts'
import { useV2SessionStore } from '@/core/stores/session'
import type { RoomMessagesPageDto, RoomSummaryDto, ServerMessageDto } from '@/core/types'
import { V2HttpError } from '@/platform/contracts/http'
import type { LocalMessageRecord } from '@/platform/contracts/storage'
import { createMockPlatform } from '@/platform/mock/mockPlatform'

function makeServerMessage(
  roomId: string,
  seq: string | number,
  senderId: string,
  text: string,
  overrides: Partial<ServerMessageDto> = {}
): ServerMessageDto {
  const seqStr = String(seq)
  const suffix = Number(BigInt(seqStr) % 60n)
  return {
    messageId: `m_${roomId}_${seqStr}`,
    seq: seqStr,
    senderId,
    senderType: 'HUMAN',
    kind: 'TEXT',
    body: { text },
    mentions: [],
    inReplyTo: null,
    committedAt: `2026-12-20T10:00:${String(suffix).padStart(2, '0')}.000Z`,
    ...overrides
  }
}

function makeLocalMessage(
  roomId: string,
  seq: string | number,
  senderId: string,
  text: string,
  overrides: Partial<LocalMessageRecord> = {}
): LocalMessageRecord {
  const seqStr = String(seq)
  const suffix = Number(BigInt(seqStr) % 60n)
  return {
    roomId,
    messageId: `m_${roomId}_${seqStr}`,
    seq: seqStr,
    senderId,
    senderType: 'HUMAN',
    kind: 'TEXT',
    bodyJson: JSON.stringify({ text }),
    mentionsJson: null,
    inReplyTo: null,
    clientMessageId: null,
    committedAt: `2026-12-20T10:00:${String(suffix).padStart(2, '0')}.000Z`,
    ...overrides
  }
}

function makeRoomSummary(overrides: Partial<RoomSummaryDto> = {}): RoomSummaryDto {
  return {
    roomId: 'r_579',
    roomType: 'GROUP',
    peerUserId: null,
    name: 'Redis Window Room',
    avatarUrl: null,
    ownerId: 'usr_alice_01',
    updatedAt: '2026-12-20T10:01:00.000Z',
    memberEpoch: '1',
    membershipVersion: '1',
    joinAfterSeq: '0',
    roomLastSeq: '18',
    readSeq: '18',
    pinned: false,
    muted: false,
    remark: null,
    previewMessage: null,
    visibleUnreadCount: 0,
    ...overrides
  }
}

describe('v2 #579 Redis history window (historyStartSeq) adaptation & local history preservation', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetV2CoreContextForTest()
  })

  async function loginAlice() {
    const platform = createMockPlatform({ runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    sessionStore.bindPlatform(platform)
    platform.controls.setHttpHandler(async (req) => {
      if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/blocks') return { items: [] }
      if (req.path === '/api/v2/users/batch') return { users: {} }
      return {}
    })
    await sessionStore.login({ username: 'alice', password: 'password123' })
    await flushPromises()
    return {
      platform,
      sessionStore,
      chatStore: useV2ChatStore(),
      contactsStore: useV2ContactsStore()
    }
  }

  it('Scenario 1: empty Redis cache (historyStartSeq: null, messages: []) preserves local 1..18 and keeps >50 local messages scrollable until exhausted', async () => {
    const { platform, chatStore } = await loginAlice()
    const epoch = platform.sessionEpoch.current
    const room18 = 'r_empty_18'
    const room65 = 'r_empty_65'

    const local18 = Array.from({ length: 18 }, (_, i) =>
      makeLocalMessage(room18, i + 1, i % 2 === 0 ? 'usr_bob_02' : 'usr_alice_01', `msg-${i + 1}`)
    )
    const local65 = Array.from({ length: 65 }, (_, i) =>
      makeLocalMessage(room65, i + 1, i % 2 === 0 ? 'usr_bob_02' : 'usr_alice_01', `big-${i + 1}`)
    )
    await platform.storage.upsertMessages([...local18, ...local65], epoch)

    platform.controls.setHttpHandler(async (req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') {
        return {
          items: [
            makeRoomSummary({ roomId: room18, roomLastSeq: '18', readSeq: '18' }),
            makeRoomSummary({ roomId: room65, roomLastSeq: '65', readSeq: '65' })
          ],
          nextCursor: null
        }
      }
      if (req.method === 'GET' && req.path === `/api/v2/rooms/${room18}/messages`) {
        return {
          roomId: room18,
          memberEpoch: '1',
          membershipVersion: '1',
          joinAfterSeq: '0',
          roomLastSeq: '18',
          readSeq: '18',
          messages: [],
          activeRuns: [],
          hasMore: false,
          historyStartSeq: null
        } satisfies RoomMessagesPageDto
      }
      if (req.method === 'GET' && req.path === `/api/v2/rooms/${room65}/messages`) {
        return {
          roomId: room65,
          memberEpoch: '1',
          membershipVersion: '1',
          joinAfterSeq: '0',
          roomLastSeq: '65',
          readSeq: '65',
          messages: [],
          activeRuns: [],
          hasMore: false,
          historyStartSeq: null
        } satisfies RoomMessagesPageDto
      }
      if (req.path.endsWith('/members')) return { roomId: room18, membershipVersion: '1', items: [], nextCursor: null }
      if (req.path === '/api/v2/blocks') return { items: [] }
      if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      return {}
    })

    await chatStore.syncRooms()

    // 1) 18 条本地消息在空 Redis (historyStartSeq: null) 下全部保留可见，零隐藏、零误判拉黑
    await chatStore.selectRoom(room18)
    expect(chatStore.activeTimeline).toHaveLength(18)
    expect(chatStore.activeTimeline[0].seq).toBe('1')
    expect(chatStore.activeTimeline[17].seq).toBe('18')
    expect(chatStore.getEffectiveBlockedUserIds(room18)).toEqual([])
    expect(await platform.storage.listRoomMessages({ roomId: room18, limit: 50 }, epoch)).toHaveLength(18)

    // 2) >50 条本地消息（65 条）：首屏加载 16..65，因 localHasOlder 为真保持 hasMore=true，未过早锁死 reachedHistoryStart
    const firstPage = await chatStore.loadRoomMessagesPage(room65, { limit: 50 })
    expect(firstPage.messages).toHaveLength(50)
    expect(firstPage.messages[0].seq).toBe('16')
    expect(firstPage.messages[49].seq).toBe('65')
    expect(firstPage.hasMore).toBe(true)
    expect(chatStore.hasMoreByRoom[room65]).toBe(true)
    expect(chatStore.getEffectiveBlockedUserIds(room65)).toEqual([])

    const earlier = await chatStore.loadEarlierMessages(room65, 50)
    expect(earlier.fetched).toBe(15)
    expect(earlier.hasMore).toBe(false)
    expect(chatStore.hasMoreByRoom[room65]).toBe(false)
    expect(chatStore.messagesByRoom[room65]).toHaveLength(65)
    expect(chatStore.messagesByRoom[room65][0].seq).toBe('1')
    expect(chatStore.messagesByRoom[room65][64].seq).toBe('65')
    chatStore.activeRoomId = room65
    expect(chatStore.activeTimeline).toHaveLength(65)
  })

  it('Scenario 2: partial Redis window (roomLastSeq: 18, historyStartSeq: 16, messages: [16, 18]) hides only 17 in DIRECT rooms while skipping GROUP rooms (#616)', async () => {
    const { platform, chatStore } = await loginAlice()
    const epoch = platform.sessionEpoch.current
    const roomId = 'r_partial_16_18'
    const groupRoomId = 'r_group_partial_16_18'

    const make18 = (rid: string) =>
      Array.from({ length: 18 }, (_, i) => {
        const seq = i + 1
        const senderId = seq === 17 ? 'usr_bob_02' : seq % 2 === 0 ? 'usr_charlie_03' : 'usr_alice_01'
        return makeLocalMessage(rid, seq, senderId, `msg-${seq}`)
      })
    await platform.storage.upsertMessages([...make18(roomId), ...make18(groupRoomId)], epoch)

    platform.controls.setHttpHandler(async (req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') {
        return {
          items: [
            makeRoomSummary({
              roomId,
              roomType: 'DIRECT',
              peerUserId: 'usr_bob_02',
              roomLastSeq: '18',
              readSeq: '18'
            }),
            makeRoomSummary({ roomId: groupRoomId, roomType: 'GROUP', roomLastSeq: '18', readSeq: '18' })
          ],
          nextCursor: null
        }
      }
      if (req.method === 'GET' && req.path === `/api/v2/rooms/${roomId}/messages`) {
        return {
          roomId,
          memberEpoch: '1',
          membershipVersion: '1',
          joinAfterSeq: '0',
          roomLastSeq: '18',
          readSeq: '18',
          messages: [
            makeServerMessage(roomId, 16, 'usr_charlie_03', 'msg-16'),
            makeServerMessage(roomId, 18, 'usr_charlie_03', 'msg-18')
          ],
          activeRuns: [],
          hasMore: false,
          historyStartSeq: '16'
        } satisfies RoomMessagesPageDto
      }
      if (req.method === 'GET' && req.path === `/api/v2/rooms/${groupRoomId}/messages`) {
        return {
          roomId: groupRoomId,
          memberEpoch: '1',
          membershipVersion: '1',
          joinAfterSeq: '0',
          roomLastSeq: '18',
          readSeq: '18',
          messages: [
            makeServerMessage(groupRoomId, 16, 'usr_charlie_03', 'msg-16'),
            makeServerMessage(groupRoomId, 18, 'usr_charlie_03', 'msg-18')
          ],
          activeRuns: [],
          hasMore: false,
          historyStartSeq: '16'
        } satisfies RoomMessagesPageDto
      }
      if (req.path.endsWith('/members'))
        return { roomId: groupRoomId, membershipVersion: '1', items: [], nextCursor: null }
      return {}
    })

    await chatStore.syncRooms()
    await chatStore.selectRoom(roomId)

    const visibleSeqs = chatStore.activeTimeline.map((m) => m.seq)
    expect(visibleSeqs).not.toContain('17')
    expect(visibleSeqs).toEqual([
      '1',
      '2',
      '3',
      '4',
      '5',
      '6',
      '7',
      '8',
      '9',
      '10',
      '11',
      '12',
      '13',
      '14',
      '15',
      '16',
      '18'
    ])
    expect(chatStore.getEffectiveBlockedUserIds(roomId)).toEqual(['usr_bob_02'])
    expect(await platform.storage.listRoomMessages({ roomId, limit: 50 }, epoch)).toHaveLength(18)

    // #616: reconcileServerVisibilityWindow skips GROUP rooms so seq 17 stays visible and no hidden sender is recorded
    await chatStore.selectRoom(groupRoomId)
    expect(chatStore.activeTimeline.map((m) => m.seq)).toEqual(Array.from({ length: 18 }, (_, i) => String(i + 1)))
    expect(chatStore.getEffectiveBlockedUserIds(groupRoomId)).toEqual([])
  })

  it('Scenario 3: all-filtered contiguous window (roomLastSeq: 18, historyStartSeq: 16, messages: []) hides 16..18, preserves non-blocked 1..15, and recovers on USER_UNBLOCKED / re-return', async () => {
    const { platform, chatStore } = await loginAlice()
    const epoch = platform.sessionEpoch.current
    const roomId = 'r_all_filtered'

    const local18 = Array.from({ length: 18 }, (_, i) => {
      const seq = i + 1
      const senderId = seq >= 16 ? 'usr_bob_02' : seq % 2 === 0 ? 'usr_charlie_03' : 'usr_alice_01'
      return makeLocalMessage(roomId, seq, senderId, `msg-${seq}`)
    })
    await platform.storage.upsertMessages(local18, epoch)

    let serverFiltered = true
    platform.controls.setHttpHandler(async (req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') {
        return {
          items: [
            makeRoomSummary({
              roomId,
              roomType: 'DIRECT',
              peerUserId: 'usr_bob_02',
              roomLastSeq: '18',
              readSeq: '18'
            })
          ],
          nextCursor: null
        }
      }
      if (req.method === 'GET' && req.path === `/api/v2/rooms/${roomId}/messages`) {
        return {
          roomId,
          memberEpoch: '1',
          membershipVersion: '1',
          joinAfterSeq: '0',
          roomLastSeq: '18',
          readSeq: '18',
          messages: serverFiltered
            ? []
            : [
                makeServerMessage(roomId, 16, 'usr_bob_02', 'msg-16'),
                makeServerMessage(roomId, 17, 'usr_bob_02', 'msg-17'),
                makeServerMessage(roomId, 18, 'usr_bob_02', 'msg-18')
              ],
          activeRuns: [],
          hasMore: false,
          historyStartSeq: '16'
        } satisfies RoomMessagesPageDto
      }
      if (req.path.endsWith('/members')) return { roomId, membershipVersion: '1', items: [], nextCursor: null }
      if (req.path === '/api/v2/blocks') return { items: [] }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      return {}
    })

    await chatStore.syncRooms()
    await chatStore.selectRoom(roomId)

    // 16..18 全部被隐藏，1..15 非屏蔽发送者完好保留，底层存储 18 条完好
    expect(chatStore.activeTimeline).toHaveLength(15)
    expect(chatStore.activeTimeline.map((m) => m.seq)).toEqual(Array.from({ length: 15 }, (_, i) => String(i + 1)))
    expect(chatStore.getEffectiveBlockedUserIds(roomId)).toEqual(['usr_bob_02'])
    expect(await platform.storage.listRoomMessages({ roomId, limit: 50 }, epoch)).toHaveLength(18)

    // 1) 通过服务端重新返回消息恢复（不经过 WS）
    serverFiltered = false
    await chatStore.loadRoomMessagesPage(roomId, { limit: 50 })
    expect(chatStore.activeTimeline).toHaveLength(18)
    expect(chatStore.getEffectiveBlockedUserIds(roomId)).toEqual([])

    // 2) 再次全过滤后，通过 WS USER_UNBLOCKED 恢复（即使此时 Redis 变空返回 historyStartSeq: null）
    serverFiltered = true
    await chatStore.loadRoomMessagesPage(roomId, { limit: 50 })
    expect(chatStore.activeTimeline).toHaveLength(15)

    platform.controls.setHttpHandler(async (req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') {
        return {
          items: [
            makeRoomSummary({
              roomId,
              roomType: 'DIRECT',
              peerUserId: 'usr_bob_02',
              roomLastSeq: '18',
              readSeq: '18'
            })
          ],
          nextCursor: null
        }
      }
      if (req.method === 'GET' && req.path === `/api/v2/rooms/${roomId}/messages`) {
        return {
          roomId,
          memberEpoch: '1',
          membershipVersion: '1',
          joinAfterSeq: '0',
          roomLastSeq: '18',
          readSeq: '18',
          messages: [],
          activeRuns: [],
          hasMore: false,
          historyStartSeq: null
        } satisfies RoomMessagesPageDto
      }
      if (req.path === '/api/v2/blocks') return { items: [] }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      return {}
    })

    await chatStore.handleRoomsChanged({ roomId, reason: 'USER_UNBLOCKED' }, epoch)
    expect(chatStore.activeTimeline).toHaveLength(18)
    expect(chatStore.getEffectiveBlockedUserIds(roomId)).toEqual([])
  })

  it('Scenario 4: internal cache gap (17 missing, messages: [15, 16, 18]) with historyStartSeq: "18" or null merges new messages below gap while never hiding 17 or marking its sender blocked', async () => {
    const { platform, chatStore } = await loginAlice()
    const epoch = platform.sessionEpoch.current
    const roomAboveGap = 'r_gap_18'
    const roomNullGap = 'r_gap_null'

    for (const rid of [roomAboveGap, roomNullGap]) {
      // 仅本地已有 17（缓存缺口）与 18；15、16 属于缺口之下服务端新下发的消息
      await platform.storage.upsertMessages(
        [makeLocalMessage(rid, 17, 'usr_bob_02', 'm17-gap'), makeLocalMessage(rid, 18, 'usr_charlie_03', 'm18')],
        epoch
      )
    }

    platform.controls.setHttpHandler(async (req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') {
        return {
          items: [
            makeRoomSummary({
              roomId: roomAboveGap,
              roomType: 'DIRECT',
              peerUserId: 'usr_bob_02',
              roomLastSeq: '18',
              readSeq: '18'
            }),
            makeRoomSummary({
              roomId: roomNullGap,
              roomType: 'DIRECT',
              peerUserId: 'usr_bob_02',
              roomLastSeq: '18',
              readSeq: '18'
            })
          ],
          nextCursor: null
        }
      }
      if (req.method === 'GET' && req.path === `/api/v2/rooms/${roomAboveGap}/messages`) {
        return {
          roomId: roomAboveGap,
          memberEpoch: '1',
          membershipVersion: '1',
          joinAfterSeq: '0',
          roomLastSeq: '18',
          readSeq: '18',
          messages: [
            makeServerMessage(roomAboveGap, 15, 'usr_alice_01', 'm15-new'),
            makeServerMessage(roomAboveGap, 16, 'usr_alice_01', 'm16-new'),
            makeServerMessage(roomAboveGap, 18, 'usr_charlie_03', 'm18')
          ],
          activeRuns: [],
          hasMore: false,
          historyStartSeq: '18'
        } satisfies RoomMessagesPageDto
      }
      if (req.method === 'GET' && req.path === `/api/v2/rooms/${roomNullGap}/messages`) {
        return {
          roomId: roomNullGap,
          memberEpoch: '1',
          membershipVersion: '1',
          joinAfterSeq: '0',
          roomLastSeq: '18',
          readSeq: '18',
          messages: [
            makeServerMessage(roomNullGap, 15, 'usr_alice_01', 'm15-new'),
            makeServerMessage(roomNullGap, 16, 'usr_alice_01', 'm16-new'),
            makeServerMessage(roomNullGap, 18, 'usr_charlie_03', 'm18')
          ],
          activeRuns: [],
          hasMore: false,
          historyStartSeq: null
        } satisfies RoomMessagesPageDto
      }
      if (req.path.endsWith('/members'))
        return { roomId: roomAboveGap, membershipVersion: '1', items: [], nextCursor: null }
      return {}
    })

    await chatStore.syncRooms()

    await chatStore.selectRoom(roomAboveGap)
    expect(chatStore.activeTimeline.map((m) => m.seq)).toEqual(['15', '16', '17', '18'])
    expect(chatStore.getEffectiveBlockedUserIds(roomAboveGap)).toEqual([])
    expect(
      (await platform.storage.listRoomMessages({ roomId: roomAboveGap, limit: 50 }, epoch)).map((m) => m.seq)
    ).toEqual(['15', '16', '17', '18'])

    await chatStore.selectRoom(roomNullGap)
    expect(chatStore.activeTimeline.map((m) => m.seq)).toEqual(['15', '16', '17', '18'])
    expect(chatStore.getEffectiveBlockedUserIds(roomNullGap)).toEqual([])
    expect(
      (await platform.storage.listRoomMessages({ roomId: roomNullGap, limit: 50 }, epoch)).map((m) => m.seq)
    ).toEqual(['15', '16', '17', '18'])
  })

  it('Scenario 5: upward pagination upper bound uses min(roomLastSeq, beforeSeq - 1) accurately across all sub-cases', async () => {
    const { platform, chatStore } = await loginAlice()
    const epoch = platform.sessionEpoch.current

    // Case 5A: beforeSeq: 18, limit: 1, messages: [17], historyStartSeq: 17, hasMore: true -> covers only [17, 17]
    const room5a = 'r_page_5a'
    await platform.storage.upsertMessages(
      [
        makeLocalMessage(room5a, 16, 'usr_bob_02', 'm16'),
        makeLocalMessage(room5a, 17, 'usr_charlie_03', 'm17'),
        makeLocalMessage(room5a, 18, 'usr_dave_04', 'm18')
      ],
      epoch
    )

    // Case 5B: beforeSeq: 18, messages: [], historyStartSeq: 16 -> covers [16, 17], leaves 18 and 1..15 untouched
    const room5b = 'r_page_5b'
    await platform.storage.upsertMessages(
      [
        makeLocalMessage(room5b, 15, 'usr_alice_01', 'm15'),
        makeLocalMessage(room5b, 16, 'usr_bob_02', 'm16'),
        makeLocalMessage(room5b, 17, 'usr_bob_02', 'm17'),
        makeLocalMessage(room5b, 18, 'usr_dave_04', 'm18')
      ],
      epoch
    )

    // Case 5C: beforeSeq (18) < roomLastSeq (20) -> upper = min(20, 17) = 17, leaves 18..20 untouched
    const room5c = 'r_page_5c'
    await platform.storage.upsertMessages(
      [
        makeLocalMessage(room5c, 16, 'usr_bob_02', 'm16'),
        makeLocalMessage(room5c, 17, 'usr_bob_02', 'm17'),
        makeLocalMessage(room5c, 18, 'usr_dave_04', 'm18'),
        makeLocalMessage(room5c, 19, 'usr_dave_04', 'm19'),
        makeLocalMessage(room5c, 20, 'usr_dave_04', 'm20')
      ],
      epoch
    )

    // Case 5D: roomLastSeq (18) < beforeSeq - 1 (24) -> upper clamped to roomLastSeq (18), leaves >18 & <17 untouched
    const room5d = 'r_page_5d'
    await platform.storage.upsertMessages(
      [
        makeLocalMessage(room5d, 16, 'usr_charlie_03', 'm16'),
        makeLocalMessage(room5d, 17, 'usr_bob_02', 'm17'),
        makeLocalMessage(room5d, 18, 'usr_bob_02', 'm18'),
        makeLocalMessage(room5d, 20, 'usr_dave_04', 'm20')
      ],
      epoch
    )

    platform.controls.setHttpHandler(async (req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') {
        return {
          items: [
            makeRoomSummary({
              roomId: room5a,
              roomType: 'DIRECT',
              peerUserId: 'usr_bob_02',
              roomLastSeq: '18',
              readSeq: '18'
            }),
            makeRoomSummary({
              roomId: room5b,
              roomType: 'DIRECT',
              peerUserId: 'usr_bob_02',
              roomLastSeq: '18',
              readSeq: '18'
            }),
            makeRoomSummary({
              roomId: room5c,
              roomType: 'DIRECT',
              peerUserId: 'usr_bob_02',
              roomLastSeq: '20',
              readSeq: '20'
            }),
            makeRoomSummary({
              roomId: room5d,
              roomType: 'DIRECT',
              peerUserId: 'usr_bob_02',
              roomLastSeq: '18',
              readSeq: '18'
            })
          ],
          nextCursor: null
        }
      }
      if (req.method === 'GET' && req.path === `/api/v2/rooms/${room5a}/messages`) {
        return {
          roomId: room5a,
          memberEpoch: '1',
          membershipVersion: '1',
          roomLastSeq: '18',
          readSeq: '18',
          messages: [makeServerMessage(room5a, 17, 'usr_charlie_03', 'm17')],
          activeRuns: [],
          hasMore: true,
          historyStartSeq: '17'
        } satisfies RoomMessagesPageDto
      }
      if (req.method === 'GET' && req.path === `/api/v2/rooms/${room5b}/messages`) {
        return {
          roomId: room5b,
          memberEpoch: '1',
          membershipVersion: '1',
          roomLastSeq: '18',
          readSeq: '18',
          messages: [],
          activeRuns: [],
          hasMore: false,
          historyStartSeq: '16'
        } satisfies RoomMessagesPageDto
      }
      if (req.method === 'GET' && req.path === `/api/v2/rooms/${room5c}/messages`) {
        return {
          roomId: room5c,
          memberEpoch: '1',
          membershipVersion: '1',
          roomLastSeq: '20',
          readSeq: '20',
          messages: [],
          activeRuns: [],
          hasMore: false,
          historyStartSeq: '16'
        } satisfies RoomMessagesPageDto
      }
      if (req.method === 'GET' && req.path === `/api/v2/rooms/${room5d}/messages`) {
        return {
          roomId: room5d,
          memberEpoch: '1',
          membershipVersion: '1',
          roomLastSeq: '18',
          readSeq: '18',
          messages: [],
          activeRuns: [],
          hasMore: false,
          historyStartSeq: '17'
        } satisfies RoomMessagesPageDto
      }
      return {}
    })

    await chatStore.syncRooms()

    // 预加载本地全量消息进入内存，模拟已有缓存时向上翻页
    for (const rid of [room5a, room5b, room5c, room5d]) {
      chatStore.messagesByRoom[rid] = await platform.storage.listRoomMessages({ roomId: rid, limit: 50 }, epoch)
    }

    // 5A
    await chatStore.loadRoomMessagesPage(room5a, { beforeSeq: '18', limit: 1 })
    chatStore.activeRoomId = room5a
    expect(chatStore.activeTimeline.map((m) => m.seq)).toEqual(['16', '17', '18'])
    expect(chatStore.getEffectiveBlockedUserIds(room5a)).toEqual([])

    // 5B
    await chatStore.loadRoomMessagesPage(room5b, { beforeSeq: '18', limit: 10 })
    chatStore.activeRoomId = room5b
    expect(chatStore.activeTimeline.map((m) => m.seq)).toEqual(['15', '18'])
    expect(chatStore.getEffectiveBlockedUserIds(room5b)).toEqual(['usr_bob_02'])

    // 5C
    await chatStore.loadRoomMessagesPage(room5c, { beforeSeq: '18', limit: 10 })
    chatStore.activeRoomId = room5c
    expect(chatStore.activeTimeline.map((m) => m.seq)).toEqual(['18', '19', '20'])
    expect(chatStore.getEffectiveBlockedUserIds(room5c)).toEqual(['usr_bob_02'])

    // 5D
    await chatStore.loadRoomMessagesPage(room5d, { beforeSeq: '25', limit: 10 })
    chatStore.activeRoomId = room5d
    expect(chatStore.activeTimeline.map((m) => m.seq)).toEqual(['16', '20'])
    expect(chatStore.getEffectiveBlockedUserIds(room5d)).toEqual(['usr_bob_02'])
  })

  it('Scenario 6: explicit historyStartSeq: null vs omitted field (legacy server) side-by-side comparison', async () => {
    const { platform, chatStore } = await loginAlice()
    const epoch = platform.sessionEpoch.current
    const roomNew = 'r_new_null'
    const roomLegacy = 'r_legacy_omitted'

    for (const rid of [roomNew, roomLegacy]) {
      await platform.storage.upsertMessages(
        Array.from({ length: 5 }, (_, i) => makeLocalMessage(rid, i + 1, 'usr_bob_02', `m-${i + 1}`)),
        epoch
      )
    }

    platform.controls.setHttpHandler(async (req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') {
        return {
          items: [
            makeRoomSummary({
              roomId: roomNew,
              roomType: 'DIRECT',
              peerUserId: 'usr_bob_02',
              roomLastSeq: '5',
              readSeq: '5'
            }),
            makeRoomSummary({
              roomId: roomLegacy,
              roomType: 'DIRECT',
              peerUserId: 'usr_bob_02',
              roomLastSeq: '5',
              readSeq: '5'
            })
          ],
          nextCursor: null
        }
      }
      if (req.method === 'GET' && req.path === `/api/v2/rooms/${roomNew}/messages`) {
        return {
          roomId: roomNew,
          memberEpoch: '1',
          membershipVersion: '1',
          roomLastSeq: '5',
          readSeq: '5',
          messages: [],
          activeRuns: [],
          hasMore: false,
          historyStartSeq: null
        } satisfies RoomMessagesPageDto
      }
      if (req.method === 'GET' && req.path === `/api/v2/rooms/${roomLegacy}/messages`) {
        // 旧版服务端：完全省略 historyStartSeq 属性
        return {
          roomId: roomLegacy,
          memberEpoch: '1',
          membershipVersion: '1',
          roomLastSeq: '5',
          readSeq: '5',
          messages: [],
          activeRuns: [],
          hasMore: false
        } satisfies RoomMessagesPageDto
      }
      if (req.path.endsWith('/members')) return { roomId: roomNew, membershipVersion: '1', items: [], nextCursor: null }
      return {}
    })

    await chatStore.syncRooms()

    // 新版服务端显式 null：全部保留可见，不推断屏蔽
    await chatStore.selectRoom(roomNew)
    expect(chatStore.activeTimeline.map((m) => m.seq)).toEqual(['1', '2', '3', '4', '5'])
    expect(chatStore.getEffectiveBlockedUserIds(roomNew)).toEqual([])

    // 旧版服务端省略字段：保持既有反向屏蔽兼容分支，视图隐藏但底层存储完好
    await chatStore.selectRoom(roomLegacy)
    expect(chatStore.activeTimeline).toEqual([])
    expect(chatStore.getEffectiveBlockedUserIds(roomLegacy)).toEqual(['usr_bob_02'])
    expect(await platform.storage.listRoomMessages({ roomId: roomLegacy, limit: 50 }, epoch)).toHaveLength(5)
  })

  it('Scenario 7: BigInt seqs > Number.MAX_SAFE_INTEGER across historyStartSeq, roomLastSeq, beforeSeq, and joinAfterSeq', async () => {
    const { platform, chatStore } = await loginAlice()
    const epoch = platform.sessionEpoch.current
    const roomId = 'r_bigint_seq'

    // Number.MAX_SAFE_INTEGER === 9007199254740991；9007199254740992 与 9007199254740993 在 IEEE-754 Number 下会精度塌缩相等
    const s91 = '9007199254740991'
    const s92 = '9007199254740992'
    const s93 = '9007199254740993'
    const s94 = '9007199254740994'
    const s95 = '9007199254740995'

    await platform.storage.upsertMessages(
      [
        makeLocalMessage(roomId, s91, 'usr_alice_01', 'pre-join-91'),
        makeLocalMessage(roomId, s92, 'usr_alice_01', 'keep-92'),
        makeLocalMessage(roomId, s93, 'usr_charlie_03', 'page-hidden-93'),
        makeLocalMessage(roomId, s94, 'usr_bob_02', 'latest-hidden-94'),
        makeLocalMessage(roomId, s95, 'usr_alice_01', 'visible-95')
      ],
      epoch
    )

    let phase: 'latest' | 'before94' = 'latest'
    platform.controls.setHttpHandler(async (req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') {
        return {
          items: [
            makeRoomSummary({
              roomId,
              roomType: 'DIRECT',
              peerUserId: 'usr_bob_02',
              joinAfterSeq: s91,
              roomLastSeq: s95,
              readSeq: s95
            })
          ],
          nextCursor: null
        }
      }
      if (req.method === 'GET' && req.path === `/api/v2/rooms/${roomId}/messages`) {
        if (phase === 'latest') {
          return {
            roomId,
            memberEpoch: '1',
            membershipVersion: '1',
            joinAfterSeq: s91,
            roomLastSeq: s95,
            readSeq: s95,
            messages: [makeServerMessage(roomId, s95, 'usr_alice_01', 'visible-95')],
            activeRuns: [],
            hasMore: true,
            historyStartSeq: s94
          } satisfies RoomMessagesPageDto
        }
        return {
          roomId,
          memberEpoch: '1',
          membershipVersion: '1',
          joinAfterSeq: s91,
          roomLastSeq: s95,
          readSeq: s95,
          messages: [],
          activeRuns: [],
          hasMore: false,
          historyStartSeq: s93
        } satisfies RoomMessagesPageDto
      }
      if (req.path.endsWith('/members')) return { roomId, membershipVersion: '1', items: [], nextCursor: null }
      return {}
    })

    await chatStore.syncRooms()
    await chatStore.selectRoom(roomId)

    // joinAfterSeq=9007199254740991 剔除 s91；[s94, s95] 区间仅隐藏 s94 (usr_bob_02)，s92/s93/s95 保持可见
    expect(chatStore.activeTimeline.map((m) => m.seq)).toEqual([s92, s93, s95])
    expect(chatStore.getEffectiveBlockedUserIds(roomId)).toEqual(['usr_bob_02'])

    // 向上翻页 beforeSeq=s94, historyStartSeq=s93 -> 精确覆盖 [s93, s93]，绝不因 Number 精度丢失误伤 s92
    phase = 'before94'
    await chatStore.loadRoomMessagesPage(roomId, { beforeSeq: s94, limit: 10 })
    expect(chatStore.activeTimeline.map((m) => m.seq)).toEqual([s92, s95])
    expect(chatStore.getEffectiveBlockedUserIds(roomId).sort()).toEqual(['usr_bob_02', 'usr_charlie_03'])
  })

  it('Scenario 8 (Ruling 3): unopened room with previewMessage: null clears derived preview without deleting local messages, inferring blocking, or backfilling stale preview; opening room shows filtered local records', async () => {
    const { platform, chatStore, contactsStore } = await loginAlice()
    const epoch = platform.sessionEpoch.current
    const roomId = 'r_ruling3_unopened'

    // 模拟冷重启前已落盘的旧会话记录（带旧 previewMessage）与本地消息 1..4
    const oldPreviewMsg = makeServerMessage(roomId, 4, 'usr_bob_02', 'STALE-OLD-PREVIEW-TEXT')
    await platform.storage.upsertRooms(
      [
        {
          roomId,
          roomType: 'GROUP',
          name: 'Unopened Group',
          avatarUrl: null,
          peerUserId: null,
          ownerId: 'usr_alice_01',
          memberEpoch: '1',
          membershipVersion: '1',
          joinAfterSeq: '1',
          pinned: false,
          muted: false,
          roomLastSeq: '4',
          serverUnreadCount: 0,
          previewJson: JSON.stringify({ remark: null, previewMessage: oldPreviewMsg }),
          updatedAt: '2026-12-20T10:00:04.000Z'
        }
      ],
      epoch
    )
    await platform.storage.upsertMessages(
      [
        makeLocalMessage(roomId, 1, 'usr_alice_01', 'before-join-1'),
        makeLocalMessage(roomId, 2, 'usr_alice_01', 'alice-visible-2'),
        makeLocalMessage(roomId, 3, 'usr_charlie_03', 'charlie-blocked-3'),
        makeLocalMessage(roomId, 4, 'usr_bob_02', 'STALE-OLD-PREVIEW-TEXT')
      ],
      epoch
    )

    platform.controls.setHttpHandler(async (req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') {
        return {
          items: [
            makeRoomSummary({
              roomId,
              joinAfterSeq: '1',
              roomLastSeq: '4',
              readSeq: '4',
              previewMessage: null
            })
          ],
          nextCursor: null
        }
      }
      if (req.method === 'GET' && req.path === `/api/v2/rooms/${roomId}/messages`) {
        return {
          roomId,
          memberEpoch: '1',
          membershipVersion: '1',
          joinAfterSeq: '1',
          roomLastSeq: '4',
          readSeq: '4',
          messages: [],
          activeRuns: [],
          hasMore: false,
          historyStartSeq: null
        } satisfies RoomMessagesPageDto
      }
      if (req.path.endsWith('/members')) return { roomId, membershipVersion: '1', items: [], nextCursor: null }
      if (req.path === '/api/v2/blocks') {
        return { items: [{ userId: 'usr_charlie_03', blocked: true }] }
      }
      return {}
    })

    // 模拟冷重启：hydrate 后房间未打开（messagesByRoom[roomId] 尚未加载）
    chatStore.reset()
    await chatStore.hydrateFromStorage(epoch)
    expect(chatStore.messagesByRoom[roomId]).toBeUndefined()

    // GET /api/v2/rooms 返回 previewMessage: null
    await contactsStore.syncBlocks(epoch)
    await chatStore.syncRooms(epoch)

    // 1) 未打开房间清除派生摘要（previewText === ''），不回填旧预览
    expect(chatStore.sortedRooms).toHaveLength(1)
    expect(chatStore.sortedRooms[0].previewText).toBe('')
    const persistedRoom = (await platform.storage.listRooms(epoch))[0]
    expect(persistedRoom.previewJson ?? '').not.toContain('STALE-OLD-PREVIEW-TEXT')

    // 2) 绝不删除本地已保存消息（joinAfterSeq=1 之后的 2..4 完好保留），绝不误推断 usr_bob_02 被屏蔽；群聊不受 user_block 过滤 (#616)
    const storedBeforeOpen = await platform.storage.listRoomMessages({ roomId, limit: 50 }, epoch)
    expect(storedBeforeOpen.map((m) => m.seq)).toEqual(['2', '3', '4'])
    expect(contactsStore.blockedUserIds).toEqual(['usr_charlie_03'])
    expect(chatStore.getEffectiveBlockedUserIds(roomId)).toEqual([])

    // 3) 打开群聊后，仅按 joinAfterSeq=1 过滤展示本地记录（被拉黑的 usr_charlie_03 群消息保持可见）
    await chatStore.selectRoom(roomId)
    expect(chatStore.activeTimeline.map((m) => m.seq)).toEqual(['2', '3', '4'])
    expect(chatStore.activeTimeline.map((m) => m.text)).toEqual([
      'alice-visible-2',
      'charlie-blocked-3',
      'STALE-OLD-PREVIEW-TEXT'
    ])
  })

  it('Scenario 9: 24h send retry HTTP 200 { receipt, message: null, deliveries: [] } followed by empty Redis GET /messages keeps local committed message visible', async () => {
    const { platform, chatStore } = await loginAlice()
    const epoch = platform.sessionEpoch.current
    const roomId = 'r_retry_null_empty'
    let postAttempts = 0

    platform.controls.setHttpHandler(async (req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') {
        return {
          items: [
            makeRoomSummary({
              roomId,
              roomType: 'DIRECT',
              peerUserId: 'usr_bob_02',
              roomLastSeq: '10',
              readSeq: '10',
              previewMessage: null
            })
          ],
          nextCursor: null
        }
      }
      if (req.method === 'POST' && req.path === `/api/v2/rooms/${roomId}/messages`) {
        postAttempts += 1
        const body = req.body as { clientMessageId: string }
        if (postAttempts === 1) {
          throw new Error('network timeout')
        }
        return {
          receipt: {
            messageId: 'm_retry_11',
            seq: '11',
            clientMessageId: body.clientMessageId,
            committedAt: '2026-12-20T10:15:00.000Z'
          },
          message: null,
          deliveries: []
        }
      }
      if (req.method === 'GET' && req.path === `/api/v2/rooms/${roomId}/messages`) {
        return {
          roomId,
          memberEpoch: '1',
          membershipVersion: '1',
          joinAfterSeq: '0',
          roomLastSeq: postAttempts >= 2 ? '11' : '10',
          readSeq: postAttempts >= 2 ? '11' : '10',
          messages: [],
          activeRuns: [],
          hasMore: false,
          historyStartSeq: null
        } satisfies RoomMessagesPageDto
      }
      if (req.path === '/api/v2/users/batch') return { users: {} }
      return {}
    })

    await chatStore.syncRooms()
    await chatStore.selectRoom(roomId)

    // 首次发送超时 -> outbox FAILED
    await expect(chatStore.sendTextMessage(roomId, '24h retry message')).rejects.toThrow('network timeout')
    const failed = chatStore.outboxByRoom[roomId]
    expect(failed).toHaveLength(1)
    const cid = failed[0].clientMessageId

    // 24h 重试成功返回 message: null -> outboxToCommittedRecord 落盘并可见
    const committed = await chatStore.retryOutboxMessage(roomId, cid)
    expect(committed.messageId).toBe('m_retry_11')
    expect(committed.seq).toBe('11')
    expect(chatStore.outboxByRoom[roomId]).toEqual([])
    expect(chatStore.activeTimeline.map((m) => m.messageId)).toEqual(['m_retry_11'])
    expect(chatStore.activeTimeline[0].text).toBe('24h retry message')

    // 随后刷新 GET /messages 返回空 Redis (messages: [], historyStartSeq: null) -> 本机已提交消息保持可见
    await chatStore.loadRoomMessagesPage(roomId, { limit: 50 })
    expect(chatStore.activeTimeline.map((m) => m.messageId)).toEqual(['m_retry_11'])
    expect(chatStore.activeTimeline[0].text).toBe('24h retry message')
    expect(chatStore.getEffectiveBlockedUserIds(roomId)).toEqual([])
    expect((await platform.storage.listRoomMessages({ roomId, limit: 50 }, epoch)).map((m) => m.messageId)).toEqual([
      'm_retry_11'
    ])
  })

  it('Scenario 10: preserves real self-block, direct USER_BLOCKED/USER_UNBLOCKED under historyStartSeq: null, 404 ROOM_FORBIDDEN eviction, memberEpoch+joinAfterSeq purge, 503 MESSAGE_CACHE_UNAVAILABLE resilience, and account switch isolation', async () => {
    const { platform, sessionStore, chatStore, contactsStore } = await loginAlice()
    const aliceEpoch = platform.sessionEpoch.current
    const directRoom = 'r_direct_bob'
    const groupRoom = 'r_group_lifecycle'

    let selfBlockedBob = false
    let groupEpoch = '1'
    let groupJoinAfter = '0'
    let directMode: 'empty-null' | '503' | '404' = 'empty-null'

    await platform.storage.upsertMessages(
      [
        makeLocalMessage(directRoom, 1, 'usr_alice_01', 'alice-hi'),
        makeLocalMessage(directRoom, 2, 'usr_bob_02', 'bob-reply'),
        makeLocalMessage(groupRoom, 1, 'usr_bob_02', 'old-epoch-msg-1'),
        makeLocalMessage(groupRoom, 2, 'usr_alice_01', 'old-epoch-msg-2')
      ],
      aliceEpoch
    )

    platform.controls.setHttpHandler(async (req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') {
        return {
          items: [
            makeRoomSummary({
              roomId: directRoom,
              roomType: 'DIRECT',
              peerUserId: 'usr_bob_02',
              roomLastSeq: '2',
              readSeq: '2'
            }),
            makeRoomSummary({
              roomId: groupRoom,
              roomType: 'GROUP',
              memberEpoch: groupEpoch,
              membershipVersion: groupEpoch,
              joinAfterSeq: groupJoinAfter,
              roomLastSeq: groupEpoch === '1' ? '2' : '5',
              readSeq: groupEpoch === '1' ? '2' : '5'
            })
          ],
          nextCursor: null
        }
      }
      if (req.method === 'GET' && req.path === `/api/v2/rooms/${directRoom}/messages`) {
        if (directMode === '503') {
          throw new V2HttpError(503, 'MESSAGE_CACHE_UNAVAILABLE', 'redis unavailable', 'req-503')
        }
        if (directMode === '404') {
          throw new V2HttpError(404, 'ROOM_FORBIDDEN', 'forbidden', 'req-404')
        }
        return {
          roomId: directRoom,
          memberEpoch: '1',
          membershipVersion: '1',
          joinAfterSeq: '0',
          roomLastSeq: '2',
          readSeq: '2',
          messages: [],
          activeRuns: [],
          hasMore: false,
          historyStartSeq: null
        } satisfies RoomMessagesPageDto
      }
      if (req.method === 'GET' && req.path === `/api/v2/rooms/${groupRoom}/messages`) {
        return {
          roomId: groupRoom,
          memberEpoch: groupEpoch,
          membershipVersion: groupEpoch,
          joinAfterSeq: groupJoinAfter,
          roomLastSeq: groupEpoch === '1' ? '2' : '5',
          readSeq: groupEpoch === '1' ? '2' : '5',
          messages: groupEpoch === '1' ? [] : [makeServerMessage(groupRoom, 5, 'usr_bob_02', 'new-epoch-msg-5')],
          activeRuns: [],
          hasMore: false,
          historyStartSeq: groupEpoch === '1' ? null : '5'
        } satisfies RoomMessagesPageDto
      }
      if (req.method === 'PUT' && req.path === '/api/v2/blocks/usr_bob_02') {
        selfBlockedBob = Boolean((req.body as { blocked: boolean }).blocked)
        return { userId: 'usr_bob_02', blocked: selfBlockedBob }
      }
      if (req.method === 'GET' && req.path === '/api/v2/blocks') {
        return { items: selfBlockedBob ? [{ userId: 'usr_bob_02', blocked: true }] : [] }
      }
      if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/users/batch') return { users: {} }
      if (req.path.endsWith('/members'))
        return { roomId: groupRoom, membershipVersion: groupEpoch, items: [], nextCursor: null }
      return {}
    })

    await chatStore.syncRooms()
    await chatStore.selectRoom(directRoom)
    expect(chatStore.activeTimeline.map((m) => m.seq)).toEqual(['1', '2'])

    // 1) 真实主动拉黑/解拉黑（historyStartSeq: null 下仍立即隐藏/恢复，且不删库）
    await contactsStore.setBlocked('usr_bob_02', true)
    expect(chatStore.activeTimeline.map((m) => m.seq)).toEqual(['1'])
    expect(await platform.storage.listRoomMessages({ roomId: directRoom, limit: 50 }, aliceEpoch)).toHaveLength(2)

    await contactsStore.setBlocked('usr_bob_02', false)
    expect(chatStore.activeTimeline.map((m) => m.seq)).toEqual(['1', '2'])

    // 2) 私聊对端 USER_BLOCKED / USER_UNBLOCKED（即使 GET /messages 返回空 Redis + historyStartSeq: null）
    await chatStore.handleRoomsChanged({ roomId: directRoom, reason: 'USER_BLOCKED' }, aliceEpoch)
    expect(chatStore.activeTimeline.map((m) => m.seq)).toEqual(['1'])
    expect(chatStore.getEffectiveBlockedUserIds(directRoom)).toEqual(['usr_bob_02'])
    expect(await platform.storage.listRoomMessages({ roomId: directRoom, limit: 50 }, aliceEpoch)).toHaveLength(2)

    await chatStore.handleRoomsChanged({ roomId: directRoom, reason: 'USER_UNBLOCKED' }, aliceEpoch)
    expect(chatStore.activeTimeline.map((m) => m.seq)).toEqual(['1', '2'])
    expect(chatStore.getEffectiveBlockedUserIds(directRoom)).toEqual([])

    // 3) 503 MESSAGE_CACHE_UNAVAILABLE：不驱逐房间、不删本地历史、不添加隐藏屏蔽
    directMode = '503'
    await expect(chatStore.loadRoomMessagesPage(directRoom, { limit: 50 })).rejects.toMatchObject({
      status: 503,
      code: 'MESSAGE_CACHE_UNAVAILABLE'
    })
    expect(chatStore.roomsById[directRoom]).toBeDefined()
    expect(chatStore.activeTimeline.map((m) => m.seq)).toEqual(['1', '2'])
    expect(chatStore.getEffectiveBlockedUserIds(directRoom)).toEqual([])
    expect(await platform.storage.listRoomMessages({ roomId: directRoom, limit: 50 }, aliceEpoch)).toHaveLength(2)

    // 4) 404 ROOM_FORBIDDEN：原子驱逐房间与本地数据
    directMode = '404'
    await expect(chatStore.loadRoomMessagesPage(directRoom, { limit: 50 })).rejects.toMatchObject({
      status: 404,
      code: 'ROOM_FORBIDDEN'
    })
    expect(chatStore.roomsById[directRoom]).toBeUndefined()
    expect(chatStore.activeRoomId).toBeNull()
    expect(await platform.storage.listRoomMessages({ roomId: directRoom, limit: 50 }, aliceEpoch)).toEqual([])

    // 5) memberEpoch 推进 + joinAfterSeq 清理旧代次消息
    await chatStore.selectRoom(groupRoom)
    expect(chatStore.activeTimeline.map((m) => m.seq)).toEqual(['1', '2'])
    groupEpoch = '2'
    groupJoinAfter = '4'
    await chatStore.syncRooms()
    await chatStore.loadRoomMessagesPage(groupRoom, { limit: 50 })
    expect(chatStore.activeTimeline.map((m) => m.seq)).toEqual(['5'])
    expect(
      (await platform.storage.listRoomMessages({ roomId: groupRoom, limit: 50 }, aliceEpoch)).map((m) => m.seq)
    ).toEqual(['5'])

    // 6) 切换账号隔离：切到 Bob 后，Alice 的内存消息、房间与隐藏状态全部清零，本地存储分区隔离
    await sessionStore.login({ username: 'bob', password: 'password123' })
    await flushPromises()
    const bobEpoch = platform.sessionEpoch.current
    expect(bobEpoch).toBeGreaterThan(aliceEpoch)
    expect(chatStore.activeRoomId).toBeNull()
    expect(chatStore.messagesByRoom[groupRoom]).toBeUndefined()
    expect(chatStore.getEffectiveBlockedUserIds(groupRoom)).toEqual([])
    expect(await platform.storage.listRoomMessages({ roomId: groupRoom, limit: 50 }, bobEpoch)).toEqual([])
  })

  it('Scenario 11 (PR #580 74f6283e): rejects invalid/out-of-bounds historyStartSeq and upperBound <= joinAfterSeq identically to explicit null without clamping or crashing', async () => {
    const { platform, chatStore } = await loginAlice()
    const epoch = platform.sessionEpoch.current
    const roomInvalid = 'r_invalid_bounds'
    const roomJoinBound = 'r_upper_le_join'

    await platform.storage.upsertMessages(
      [
        makeLocalMessage(roomInvalid, 11, 'usr_bob_02', 'm11'),
        makeLocalMessage(roomInvalid, 12, 'usr_charlie_03', 'm12'),
        makeLocalMessage(roomInvalid, 13, 'usr_bob_02', 'm13')
      ],
      epoch
    )
    await platform.storage.upsertMessages([makeLocalMessage(roomJoinBound, 19, 'usr_bob_02', 'm19')], epoch)

    let invalidHistoryStartSeq: unknown = '0'
    let joinBoundHistoryStartSeq: string | null = null

    platform.controls.setHttpHandler(async (req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') {
        return {
          items: [
            makeRoomSummary({
              roomId: roomInvalid,
              roomType: 'DIRECT',
              peerUserId: 'usr_bob_02',
              joinAfterSeq: '10',
              roomLastSeq: '13',
              readSeq: '13'
            }),
            makeRoomSummary({
              roomId: roomJoinBound,
              roomType: 'DIRECT',
              peerUserId: 'usr_bob_02',
              joinAfterSeq: '18',
              roomLastSeq: '18',
              readSeq: '18'
            })
          ],
          nextCursor: null
        }
      }
      if (req.method === 'GET' && req.path === `/api/v2/rooms/${roomInvalid}/messages`) {
        return {
          roomId: roomInvalid,
          memberEpoch: '1',
          membershipVersion: '1',
          joinAfterSeq: '10',
          roomLastSeq: '13',
          readSeq: '13',
          messages: [],
          activeRuns: [],
          hasMore: false,
          historyStartSeq: invalidHistoryStartSeq as string | null
        }
      }
      if (req.method === 'GET' && req.path === `/api/v2/rooms/${roomJoinBound}/messages`) {
        return {
          roomId: roomJoinBound,
          memberEpoch: '1',
          membershipVersion: '1',
          joinAfterSeq: '18',
          roomLastSeq: '18',
          readSeq: '18',
          messages: [],
          activeRuns: [],
          hasMore: false,
          historyStartSeq: joinBoundHistoryStartSeq
        } satisfies RoomMessagesPageDto
      }
      return {}
    })

    await chatStore.syncRooms()
    chatStore.activeRoomId = roomInvalid

    // 测试所有非法 / 越界 historyStartSeq 值：0、负数、非数字、非字符串(number 12)、<= joinAfterSeq (10 / 9)、> upperBound (14)
    // 均须等同显式 null：严禁钳位到 joinAfterSeq + 1、严禁崩溃、零隐藏消息/发送者
    const badValues: unknown[] = ['0', '-1', 'abc', 12, '10', '9', '14']
    for (const bad of badValues) {
      invalidHistoryStartSeq = bad
      await chatStore.loadRoomMessagesPage(roomInvalid, { limit: 50 })
      expect(chatStore.activeTimeline.map((m) => m.seq)).toEqual(['11', '12', '13'])
      expect(chatStore.getEffectiveBlockedUserIds(roomInvalid)).toEqual([])
    }

    // upperBound <= joinAfterSeq（joinAfterSeq=18, roomLastSeq=18, beforeSeq=19 => min(18, 18)=18 <= 18）
    // 无论服务端返回 null 还是错误字符串 historyStartSeq，均不得隐藏任何本地消息或发送者
    chatStore.activeRoomId = roomJoinBound
    chatStore.messagesByRoom[roomJoinBound] = [makeLocalMessage(roomJoinBound, 19, 'usr_bob_02', 'm19')]
    for (const val of [null, '18', '19']) {
      joinBoundHistoryStartSeq = val
      await chatStore.loadRoomMessagesPage(roomJoinBound, { beforeSeq: '19', limit: 50 })
      expect(chatStore.activeTimeline.map((m) => m.seq)).toEqual(['19'])
      expect(chatStore.getEffectiveBlockedUserIds(roomJoinBound)).toEqual([])
    }
  })

  it('Scenario 12 (PR #580 74f6283e): GET /api/v2/rooms 503 MESSAGE_CACHE_UNAVAILABLE on page 0 and page 2 leaves roomsById, messagesByRoom, readPositionsByRoom, preview/unread, and storage intact', async () => {
    const { platform, chatStore } = await loginAlice()
    const epoch = platform.sessionEpoch.current
    const roomId = 'r_rooms_503'
    const previewMsg = makeServerMessage(roomId, 5, 'usr_bob_02', 'latest-bob-preview')

    await platform.storage.upsertMessages(
      [
        makeLocalMessage(roomId, 4, 'usr_alice_01', 'alice-4'),
        makeLocalMessage(roomId, 5, 'usr_bob_02', 'latest-bob-preview')
      ],
      epoch
    )

    let roomsMode: 'ok' | 'page0-503' | 'page2-503' = 'ok'
    platform.controls.setHttpHandler(async (req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') {
        if (roomsMode === 'page0-503') {
          throw new V2HttpError(503, 'MESSAGE_CACHE_UNAVAILABLE', 'redis cache unavailable', 'req-p0-503')
        }
        if (roomsMode === 'page2-503') {
          if (!req.query?.cursor) {
            return {
              items: [
                makeRoomSummary({
                  roomId: 'r_temp_other',
                  roomLastSeq: '1',
                  readSeq: '1',
                  previewMessage: null
                })
              ],
              nextCursor: 'cursor_page_2'
            }
          }
          throw new V2HttpError(503, 'MESSAGE_CACHE_UNAVAILABLE', 'redis cache unavailable page 2', 'req-p2-503')
        }
        return {
          items: [
            makeRoomSummary({
              roomId,
              roomLastSeq: '5',
              readSeq: '4',
              visibleUnreadCount: 1,
              previewMessage: previewMsg
            })
          ],
          nextCursor: null
        }
      }
      if (req.method === 'GET' && req.path === `/api/v2/rooms/${roomId}/messages`) {
        return {
          roomId,
          memberEpoch: '1',
          membershipVersion: '1',
          joinAfterSeq: '0',
          roomLastSeq: '5',
          readSeq: '4',
          messages: [previewMsg],
          activeRuns: [],
          hasMore: false,
          historyStartSeq: '5'
        } satisfies RoomMessagesPageDto
      }
      if (req.path.endsWith('/members')) return { roomId, membershipVersion: '1', items: [], nextCursor: null }
      return {}
    })

    await chatStore.syncRooms()
    await chatStore.selectRoom(roomId)
    expect(chatStore.roomsById[roomId]).toBeDefined()
    expect(chatStore.messagesByRoom[roomId]?.map((m) => m.seq)).toEqual(['4', '5'])
    expect(chatStore.readPositionsByRoom[roomId]?.readSeq).toBe('4')
    expect(chatStore.sortedRooms[0].previewText).toBe('latest-bob-preview')
    expect(chatStore.sortedRooms[0].unreadCount).toBe(1)

    // 1) Page 0 返回 503 MESSAGE_CACHE_UNAVAILABLE -> 全部本地状态与存储完好
    roomsMode = 'page0-503'
    await expect(chatStore.syncRooms()).rejects.toMatchObject({
      status: 503,
      code: 'MESSAGE_CACHE_UNAVAILABLE'
    })
    expect(chatStore.loadingRooms).toBe(false)
    expect(Object.keys(chatStore.roomsById)).toEqual([roomId])
    expect(chatStore.messagesByRoom[roomId]?.map((m) => m.seq)).toEqual(['4', '5'])
    expect(chatStore.readPositionsByRoom[roomId]?.readSeq).toBe('4')
    expect(chatStore.sortedRooms[0].previewText).toBe('latest-bob-preview')
    expect(chatStore.sortedRooms[0].unreadCount).toBe(1)
    expect((await platform.storage.listRooms(epoch)).map((r) => r.roomId)).toEqual([roomId])
    expect((await platform.storage.listRoomMessages({ roomId, limit: 50 }, epoch)).map((m) => m.seq)).toEqual([
      '4',
      '5'
    ])

    // 2) 分页中途（Page 2）返回 503 MESSAGE_CACHE_UNAVAILABLE -> 绝不应用半页结果，全部本地状态与存储完好
    roomsMode = 'page2-503'
    await expect(chatStore.syncRooms()).rejects.toMatchObject({
      status: 503,
      code: 'MESSAGE_CACHE_UNAVAILABLE'
    })
    expect(chatStore.loadingRooms).toBe(false)
    expect(Object.keys(chatStore.roomsById)).toEqual([roomId])
    expect(chatStore.roomsById.r_temp_other).toBeUndefined()
    expect(chatStore.messagesByRoom[roomId]?.map((m) => m.seq)).toEqual(['4', '5'])
    expect(chatStore.readPositionsByRoom[roomId]?.readSeq).toBe('4')
    expect(chatStore.sortedRooms[0].previewText).toBe('latest-bob-preview')
    expect(chatStore.sortedRooms[0].unreadCount).toBe(1)
    expect((await platform.storage.listRooms(epoch)).map((r) => r.roomId)).toEqual([roomId])
  })

  it('Scenario 13 (PR #580 74f6283e): 503 SEND_IN_PROGRESS keeps original clientMessageId, renders retry button in V2ChatPane (unlike 409 SEND_KEY_CONFLICT), and succeeds on retry with message: null', async () => {
    const { platform, chatStore } = await loginAlice()
    const epoch = platform.sessionEpoch.current
    const roomId = 'r_send_in_progress'
    const sentClientIds: string[] = []
    let postStep: 'in-progress' | 'retry-null' | 'conflict' = 'in-progress'

    platform.controls.setHttpHandler(async (req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') {
        return {
          items: [
            makeRoomSummary({
              roomId,
              roomType: 'DIRECT',
              peerUserId: 'usr_bob_02',
              roomLastSeq: '10',
              readSeq: '10',
              previewMessage: null
            })
          ],
          nextCursor: null
        }
      }
      if (req.method === 'GET' && req.path === `/api/v2/rooms/${roomId}/messages`) {
        return {
          roomId,
          memberEpoch: '1',
          membershipVersion: '1',
          joinAfterSeq: '0',
          roomLastSeq: '10',
          readSeq: '10',
          messages: [],
          activeRuns: [],
          hasMore: false,
          historyStartSeq: null
        } satisfies RoomMessagesPageDto
      }
      if (req.method === 'POST' && req.path === `/api/v2/rooms/${roomId}/messages`) {
        const body = req.body as { clientMessageId: string }
        sentClientIds.push(body.clientMessageId)
        if (postStep === 'in-progress') {
          throw new V2HttpError(503, 'SEND_IN_PROGRESS', 'send already in progress', 'req-503-sip')
        }
        if (postStep === 'retry-null') {
          return {
            receipt: {
              messageId: 'm_sip_11',
              seq: '11',
              clientMessageId: body.clientMessageId,
              committedAt: '2026-12-20T10:20:00.000Z'
            },
            message: null,
            deliveries: []
          }
        }
        throw new V2HttpError(409, 'SEND_KEY_CONFLICT', 'duplicate clientMessageId with different body', 'req-409')
      }
      if (req.path === '/api/v2/users/batch') return { users: {} }
      return {}
    })

    await chatStore.syncRooms()
    await chatStore.selectRoom(roomId)

    // 1) 首次发送收到 503 SEND_IN_PROGRESS -> 保留原始 clientMessageId 且标记可重试失败态
    await expect(chatStore.sendTextMessage(roomId, 'in-progress text')).rejects.toMatchObject({
      status: 503,
      code: 'SEND_IN_PROGRESS'
    })
    const sipOutbox = chatStore.outboxByRoom[roomId]
    expect(sipOutbox).toHaveLength(1)
    expect(sipOutbox[0].status).toBe('FAILED')
    expect(sipOutbox[0].errorCode).toBe('SEND_IN_PROGRESS')
    const sipClientId = sipOutbox[0].clientMessageId

    // 2) 同时制造一条 409 SEND_KEY_CONFLICT 失败项用于对比 UI 渲染
    postStep = 'conflict'
    await expect(chatStore.sendTextMessage(roomId, 'conflict text')).rejects.toMatchObject({
      status: 409,
      code: 'SEND_KEY_CONFLICT'
    })
    const conflictItem = chatStore.outboxByRoom[roomId].find((o) => o.errorCode === 'SEND_KEY_CONFLICT')!
    expect(conflictItem).toBeDefined()

    // 3) 挂载 V2ChatPane：验证 SEND_IN_PROGRESS 展示友好文案且渲染重试按钮，而 SEND_KEY_CONFLICT 隐藏重试按钮
    const wrapper = mount(V2ChatPane, {
      props: {
        room: chatStore.activeRoom,
        timeline: chatStore.activeTimeline,
        hasMore: false,
        loadingHistory: false,
        currentUserId: 'usr_alice_01'
      }
    })
    expect(wrapper.find(`[data-testid="v2-msg-retry-${sipClientId}"]`).exists()).toBe(true)
    expect(wrapper.find(`[data-testid="v2-msg-retry-${conflictItem.clientMessageId}"]`).exists()).toBe(false)
    expect(wrapper.get(`[data-testid="v2-msg-bubble-${sipClientId}"]`).text()).toContain('503 SEND_IN_PROGRESS')
    expect(wrapper.get(`[data-testid="v2-msg-bubble-${conflictItem.clientMessageId}"]`).text()).toContain(
      '409 SEND_KEY_CONFLICT'
    )
    wrapper.unmount()

    // 4) 使用原 clientMessageId 调用 retryOutboxMessage，服务端返回 200 { receipt, message: null, deliveries: [] } -> 成功认领且可见
    postStep = 'retry-null'
    const retried = await chatStore.retryOutboxMessage(roomId, sipClientId)
    expect(retried.clientMessageId).toBe(sipClientId)
    expect(retried.messageId).toBe('m_sip_11')
    expect(retried.seq).toBe('11')
    expect(sentClientIds.filter((id) => id === sipClientId)).toHaveLength(2)
    expect(chatStore.outboxByRoom[roomId].some((o) => o.clientMessageId === sipClientId)).toBe(false)
    expect(chatStore.activeTimeline.some((t) => t.messageId === 'm_sip_11' && t.text === 'in-progress text')).toBe(true)
    expect((await platform.storage.listRoomMessages({ roomId, limit: 50 }, epoch)).map((m) => m.messageId)).toEqual([
      'm_sip_11'
    ])
  })
})
