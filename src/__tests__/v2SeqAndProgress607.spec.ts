import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import V2ChatPane from '@/components/V2ChatPane.vue'
import { resetV2CoreContextForTest } from '@/core/context'
import { computeRoomUnreadCount, mergeRoomMessages } from '@/core/seq'
import { useV2BotStore, type V2RunProgressEntry } from '@/core/stores/bot'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2ContactsStore } from '@/core/stores/contacts'
import { useV2SessionStore } from '@/core/stores/session'
import type { RoomMessagesPageDto, RoomSummaryDto, ServerMessageDto, V2RoomView, V2TimelineItem } from '@/core/types'
import { V2HttpError } from '@/platform/contracts/http'
import type { LocalMessageRecord } from '@/platform/contracts/storage'
import { createMockPlatform } from '@/platform/mock/mockPlatform'

function makeLocalMessage(
  roomId: string,
  seq: string | number,
  senderId: string,
  text: string,
  overrides: Partial<LocalMessageRecord> = {}
): LocalMessageRecord {
  const seqStr = String(seq)
  return {
    roomId,
    messageId: `m_${roomId}_${seqStr}`,
    seq: seqStr,
    senderId,
    senderType: senderId.startsWith('bot_') ? 'BOT' : 'HUMAN',
    kind: 'TEXT',
    bodyJson: JSON.stringify({ text }),
    mentionsJson: null,
    inReplyTo: null,
    clientMessageId: null,
    committedAt: '2026-12-24T10:00:00.000Z',
    ...overrides
  }
}

function makeServerMessage(
  roomId: string,
  seq: string | number,
  senderId: string,
  text: string,
  overrides: Partial<ServerMessageDto> = {}
): ServerMessageDto {
  const seqStr = String(seq)
  return {
    messageId: `m_${roomId}_${seqStr}`,
    seq: seqStr,
    senderId,
    senderType: senderId.startsWith('bot_') ? 'BOT' : 'HUMAN',
    kind: 'TEXT',
    body: { text },
    mentions: [],
    inReplyTo: null,
    committedAt: '2026-12-24T10:00:00.000Z',
    ...overrides
  }
}

function makeRoomSummary(overrides: Partial<RoomSummaryDto> = {}): RoomSummaryDto {
  return {
    roomId: 'rm_group_01',
    roomType: 'GROUP',
    peerUserId: null,
    name: 'Arch Group',
    avatarUrl: null,
    ownerId: 'usr_alice_01',
    updatedAt: '2026-12-24T10:00:00.000Z',
    memberEpoch: '1',
    membershipVersion: '1',
    joinAfterSeq: '0',
    roomLastSeq: '10',
    readSeq: '10',
    pinned: false,
    muted: false,
    remark: null,
    previewMessage: null,
    visibleUnreadCount: 0,
    ...overrides
  }
}

function makeRoomView(overrides: Partial<V2RoomView> = {}): V2RoomView {
  return {
    roomId: 'rm_group_01',
    roomType: 'GROUP',
    name: 'Arch Group',
    avatarUrl: null,
    peerUserId: null,
    ownerId: 'usr_alice_01',
    memberEpoch: '1',
    membershipVersion: '1',
    joinAfterSeq: '0',
    pinned: false,
    muted: false,
    roomLastSeq: '10',
    serverUnreadCount: 0,
    previewJson: null,
    updatedAt: '2026-12-24T10:00:00.000Z',
    readSeq: '10',
    remark: null,
    peerUser: null,
    displayName: 'Arch Group',
    displayAvatarUrl: null,
    previewText: '',
    unreadCount: 0,
    ...overrides
  }
}

async function setupLoggedInAlice(roomOverrides: Partial<RoomSummaryDto> = {}) {
  const platform = createMockPlatform({ runtimePlatform: 'web' })
  const sessionStore = useV2SessionStore()
  sessionStore.bindPlatform(platform)
  const room = makeRoomSummary(roomOverrides)

  platform.controls.setHttpHandler(async (req) => {
    if (req.method === 'GET' && req.path === '/api/v2/rooms') {
      return { items: [room], nextCursor: null }
    }
    if (req.method === 'GET' && req.path === `/api/v2/rooms/${room.roomId}/messages`) {
      return {
        roomId: room.roomId,
        memberEpoch: room.memberEpoch,
        membershipVersion: room.membershipVersion,
        joinAfterSeq: room.joinAfterSeq ?? '0',
        roomLastSeq: room.roomLastSeq,
        readSeq: room.readSeq,
        messages: [],
        activeRuns: [],
        hasMore: false,
        historyStartSeq: null
      } satisfies RoomMessagesPageDto
    }
    if (req.path.endsWith('/members')) {
      return { roomId: room.roomId, membershipVersion: '1', items: [], nextCursor: null }
    }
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
    botStore: useV2BotStore()
  }
}

describe('v2 #607 seq gap compatibility, chat.run.progress temporary bubble & HTTP 503 send failure', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetV2CoreContextForTest()
  })

  it('1) enforces chat.run.progress chunkSeq out-of-order protection, validates minimal 5 fields, and obeys Four-No rules', async () => {
    const { platform, chatStore, botStore } = await setupLoggedInAlice()
    const epoch = platform.sessionEpoch.current
    const upsertMsgSpy = vi.spyOn(platform.storage, 'upsertMessages')
    const upsertRoomSpy = vi.spyOn(platform.storage, 'upsertRooms')

    // Valid minimal 5-field frame (no runId/deliveryId/memberEpoch required)
    platform.controls.simulateIncomingFrame({
      v: 2,
      type: 'chat.run.progress',
      payload: {
        roomId: 'rm_group_01',
        triggerMessageId: 'msg_01J_trigger',
        botId: 'bot_01J_alpha',
        chunkSeq: 2,
        text: '已完成日志检索，共定位 2 处异常：\n1. 连接池等待超时...'
      }
    })

    const initial = botStore.getRunProgressForRoom('rm_group_01')
    expect(initial).toHaveLength(1)
    expect(initial[0]).toMatchObject({
      roomId: 'rm_group_01',
      triggerMessageId: 'msg_01J_trigger',
      botId: 'bot_01J_alpha',
      chunkSeq: 2,
      text: '已完成日志检索，共定位 2 处异常：\n1. 连接池等待超时...'
    })

    // Out-of-order / duplicate chunkSeq (<= 2) MUST be ignored
    for (const staleSeq of [1, 2]) {
      platform.controls.simulateIncomingFrame({
        v: 2,
        type: 'chat.run.progress',
        payload: {
          roomId: 'rm_group_01',
          triggerMessageId: 'msg_01J_trigger',
          botId: 'bot_01J_alpha',
          chunkSeq: staleSeq,
          text: `stale-${staleSeq}`
        }
      })
    }
    expect(botStore.getRunProgressForRoom('rm_group_01')[0].chunkSeq).toBe(2)
    expect(botStore.getRunProgressForRoom('rm_group_01')[0].text).toContain('连接池等待超时')

    // Strictly larger chunkSeq updates text in-place
    platform.controls.simulateIncomingFrame({
      v: 2,
      type: 'chat.run.progress',
      payload: {
        roomId: 'rm_group_01',
        triggerMessageId: 'msg_01J_trigger',
        botId: 'bot_01J_alpha',
        chunkSeq: 3,
        text: '已完成日志检索，共定位 2 处异常：\n1. 连接池等待超时\n2. 慢查询未走索引'
      }
    })
    expect(botStore.getRunProgressForRoom('rm_group_01')[0].chunkSeq).toBe(3)
    expect(botStore.getRunProgressForRoom('rm_group_01')[0].text).toContain('慢查询未走索引')

    // Invalid payloads (non-positive / non-integer chunkSeq, missing required fields) ignored safely
    for (const badPayload of [
      { roomId: '', triggerMessageId: 'msg_bad', botId: 'bot_x', chunkSeq: 1, text: 'x' },
      { roomId: 'rm_group_01', triggerMessageId: '  ', botId: 'bot_x', chunkSeq: 1, text: 'x' },
      { roomId: 'rm_group_01', triggerMessageId: 'msg_bad', botId: '', chunkSeq: 1, text: 'x' },
      { roomId: 'rm_group_01', triggerMessageId: 'msg_bad', botId: 'bot_x', chunkSeq: 0, text: 'x' },
      { roomId: 'rm_group_01', triggerMessageId: 'msg_bad', botId: 'bot_x', chunkSeq: -2, text: 'x' },
      { roomId: 'rm_group_01', triggerMessageId: 'msg_bad', botId: 'bot_x', chunkSeq: 1.5, text: 'x' },
      { roomId: 'rm_group_01', triggerMessageId: 'msg_bad', botId: 'bot_x', chunkSeq: 1, text: 123 }
    ]) {
      platform.controls.simulateIncomingFrame({
        v: 2,
        type: 'chat.run.progress',
        payload: badPayload
      })
    }
    expect(botStore.getRunProgressForRoom('rm_group_01')).toHaveLength(1)

    // Four-No rules: no roomLastSeq mutation, no storage write, no history array write, no WS ACK sent
    expect(chatStore.roomsById.rm_group_01.roomLastSeq).toBe('10')
    expect(chatStore.messagesByRoom.rm_group_01 ?? []).toHaveLength(0)
    expect(await platform.storage.listRoomMessages({ roomId: 'rm_group_01', limit: 50 }, epoch)).toHaveLength(0)
    expect(upsertMsgSpy).not.toHaveBeenCalled()
    expect(upsertRoomSpy).not.toHaveBeenCalled()
    expect(platform.controls.getSentWsFrames()).toHaveLength(0)
  })

  it('2) isolates concurrent multi-Bot progress by (roomId, triggerMessageId, botId) and preserves siblings when one finishes', async () => {
    const { platform, botStore } = await setupLoggedInAlice()

    platform.controls.simulateIncomingFrame({
      v: 2,
      type: 'chat.run.progress',
      payload: {
        roomId: 'rm_group_01',
        triggerMessageId: 'msg_trigger_1',
        botId: 'bot_alpha',
        chunkSeq: 1,
        text: 'Alpha step 1'
      }
    })
    platform.controls.simulateIncomingFrame({
      v: 2,
      type: 'chat.run.progress',
      payload: {
        roomId: 'rm_group_01',
        triggerMessageId: 'msg_trigger_1',
        botId: 'bot_beta',
        chunkSeq: 1,
        text: 'Beta step 1'
      }
    })
    platform.controls.simulateIncomingFrame({
      v: 2,
      type: 'chat.run.progress',
      payload: {
        roomId: 'rm_group_02',
        triggerMessageId: 'msg_trigger_1',
        botId: 'bot_alpha',
        chunkSeq: 1,
        text: 'Room 2 Alpha'
      }
    })

    // Updating Beta preserves Alpha's first-seen order and state
    platform.controls.simulateIncomingFrame({
      v: 2,
      type: 'chat.run.progress',
      payload: {
        roomId: 'rm_group_01',
        triggerMessageId: 'msg_trigger_1',
        botId: 'bot_beta',
        chunkSeq: 2,
        text: 'Beta step 2'
      }
    })

    const room1List = botStore.getRunProgressForRoom('rm_group_01')
    expect(room1List.map((e) => `${e.botId}:${e.chunkSeq}:${e.text}`)).toEqual([
      'bot_alpha:1:Alpha step 1',
      'bot_beta:2:Beta step 2'
    ])
    expect(botStore.getRunProgressForRoom('rm_group_02')).toHaveLength(1)

    // #628: Proactive/formal Bot chat.message does NOT clear run.progress; terminal chat.run.status(DONE) destroys only bot_alpha
    platform.controls.simulateIncomingFrame({
      v: 2,
      type: 'chat.message',
      payload: {
        roomId: 'rm_group_01',
        memberEpoch: '1',
        message: makeServerMessage('rm_group_01', 11, 'bot_alpha', 'Alpha final answer', {
          messageId: 'm_alpha_final',
          inReplyTo: 'msg_trigger_1'
        })
      }
    })
    await flushPromises()

    expect(botStore.getRunProgressForRoom('rm_group_01').map((e) => e.botId)).toEqual(['bot_alpha', 'bot_beta'])

    platform.controls.simulateIncomingFrame({
      v: 2,
      type: 'chat.run.status',
      payload: {
        roomId: 'rm_group_01',
        memberEpoch: '1',
        messageId: 'msg_trigger_1',
        targetBotId: 'bot_alpha',
        state: 'DONE',
        version: '2'
      }
    })

    expect(botStore.getRunProgressForRoom('rm_group_01').map((e) => e.botId)).toEqual(['bot_beta'])
    expect(botStore.getRunProgressForRoom('rm_group_02').map((e) => e.botId)).toEqual(['bot_alpha'])
  })

  it('3) preserves temporary progress across chat.message / history page and destroys on terminal task/run events, disconnect/reconnect, logout, and account switch', async () => {
    const { platform, sessionStore, chatStore, botStore } = await setupLoggedInAlice()

    // 3a) Terminal chat.task.updated (FAILED / NO_REPLY / CANCELLED / TIMED_OUT) destroys bubble and blocks late progress
    platform.controls.simulateIncomingFrame({
      v: 2,
      type: 'chat.run.progress',
      payload: {
        roomId: 'rm_group_01',
        triggerMessageId: 'msg_t_failed',
        botId: 'bot_alpha',
        chunkSeq: 1,
        text: 'Working before failure...'
      }
    })
    expect(botStore.getRunProgressForRoom('rm_group_01')).toHaveLength(1)

    platform.controls.simulateIncomingFrame({
      v: 2,
      type: 'chat.task.updated',
      payload: {
        roomId: 'rm_group_01',
        memberEpoch: '1',
        messageId: 'msg_t_failed',
        task: {
          deliveryId: 'dlv_1',
          messageId: 'msg_t_failed',
          targetBotId: 'bot_alpha',
          state: 'FAILED',
          version: '2',
          failureCode: 'RUN_FAILED'
        }
      }
    })
    expect(botStore.getRunProgressForRoom('rm_group_01')).toHaveLength(0)

    // Late out-of-order progress after terminal state MUST NOT resurrect bubble
    platform.controls.simulateIncomingFrame({
      v: 2,
      type: 'chat.run.progress',
      payload: {
        roomId: 'rm_group_01',
        triggerMessageId: 'msg_t_failed',
        botId: 'bot_alpha',
        chunkSeq: 2,
        text: 'Late chunk after terminal'
      }
    })
    expect(botStore.getRunProgressForRoom('rm_group_01')).toHaveLength(0)

    // 3b) chat.run.status DONE destroys bubble for non-triggerer group members (no tasksByRoom / no prior BUSY)
    // and blocks any late out-of-order chat.run.progress from resurrecting the bubble
    expect(botStore.tasksByRoom.rm_group_01?.['msg_t_group::bot_beta']).toBeUndefined()
    expect(botStore.busyByRoom.rm_group_01?.['msg_t_group::bot_beta']).toBeUndefined()
    platform.controls.simulateIncomingFrame({
      v: 2,
      type: 'chat.run.progress',
      payload: {
        roomId: 'rm_group_01',
        triggerMessageId: 'msg_t_group',
        botId: 'bot_beta',
        chunkSeq: 1,
        text: 'Group member visible preview'
      }
    })
    expect(botStore.getRunProgressForRoom('rm_group_01')).toHaveLength(1)

    platform.controls.simulateIncomingFrame({
      v: 2,
      type: 'chat.run.status',
      payload: {
        roomId: 'rm_group_01',
        memberEpoch: '1',
        messageId: 'msg_t_group',
        targetBotId: 'bot_beta',
        state: 'DONE',
        version: '3'
      }
    })
    expect(botStore.getRunProgressForRoom('rm_group_01')).toHaveLength(0)

    platform.controls.simulateIncomingFrame({
      v: 2,
      type: 'chat.run.progress',
      payload: {
        roomId: 'rm_group_01',
        triggerMessageId: 'msg_t_group',
        botId: 'bot_beta',
        chunkSeq: 2,
        text: 'Late out-of-order chunk after DONE'
      }
    })
    expect(botStore.getRunProgressForRoom('rm_group_01')).toHaveLength(0)

    // 3c) #628: Proactive/formal Bot chat.message (via history page or WS) does NOT clear/block run.progress;
    // terminal chat.task.updated / chat.run.status(DONE) clears run.progress and blocks late frames via doneVersionByRoom
    platform.controls.simulateIncomingFrame({
      v: 2,
      type: 'chat.run.progress',
      payload: {
        roomId: 'rm_group_01',
        triggerMessageId: 'msg_t_hist',
        botId: 'bot_gamma',
        chunkSeq: 1,
        text: 'Before proactive history backfill'
      }
    })
    platform.controls.setHttpHandler(async (req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms/rm_group_01/messages') {
        return {
          roomId: 'rm_group_01',
          memberEpoch: '1',
          membershipVersion: '1',
          roomLastSeq: '12',
          readSeq: '10',
          messages: [
            makeServerMessage('rm_group_01', 12, 'bot_gamma', 'Backfilled proactive/formal reply', {
              messageId: 'm_gamma_12',
              inReplyTo: 'msg_t_hist'
            })
          ],
          activeRuns: [],
          hasMore: false,
          historyStartSeq: null
        } satisfies RoomMessagesPageDto
      }
      if (req.path === '/api/v2/rooms') return { items: [makeRoomSummary({ roomLastSeq: '12' })], nextCursor: null }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/blocks') return { items: [] }
      return {}
    })
    await chatStore.loadRoomMessagesPage('rm_group_01', { limit: 50 })
    expect(botStore.getRunProgressForRoom('rm_group_01')).toHaveLength(1)

    // Subsequent chat.run.progress is NOT blocked by the loaded Bot message
    platform.controls.simulateIncomingFrame({
      v: 2,
      type: 'chat.run.progress',
      payload: {
        roomId: 'rm_group_01',
        triggerMessageId: 'msg_t_hist',
        botId: 'bot_gamma',
        chunkSeq: 2,
        text: 'Continued after proactive message'
      }
    })
    expect(botStore.getRunProgressForRoom('rm_group_01')[0]).toMatchObject({
      chunkSeq: 2,
      text: 'Continued after proactive message'
    })

    // Terminal chat.task.updated clears run.progress and records doneVersionByRoom to block late out-of-order frames
    platform.controls.simulateIncomingFrame({
      v: 2,
      type: 'chat.task.updated',
      payload: {
        roomId: 'rm_group_01',
        memberEpoch: '1',
        messageId: 'msg_t_hist',
        task: {
          deliveryId: 'dlv_hist',
          messageId: 'msg_t_hist',
          targetBotId: 'bot_gamma',
          state: 'COMPLETED',
          version: '2',
          replyMessageId: 'm_gamma_12'
        }
      }
    })
    expect(botStore.getRunProgressForRoom('rm_group_01')).toHaveLength(0)

    platform.controls.simulateIncomingFrame({
      v: 2,
      type: 'chat.run.progress',
      payload: {
        roomId: 'rm_group_01',
        triggerMessageId: 'msg_t_hist',
        botId: 'bot_gamma',
        chunkSeq: 3,
        text: 'Late chunk after COMPLETED'
      }
    })
    expect(botStore.getRunProgressForRoom('rm_group_01')).toHaveLength(0)

    // 3d) WS disconnect / reconnect (ws.ready resync) clears stale entries; next 2.5s tick repopulates
    platform.controls.simulateIncomingFrame({
      v: 2,
      type: 'chat.run.progress',
      payload: {
        roomId: 'rm_group_01',
        triggerMessageId: 'msg_t_reconnect',
        botId: 'bot_alpha',
        chunkSeq: 4,
        text: 'Before disconnect'
      }
    })
    expect(botStore.getRunProgressForRoom('rm_group_01')).toHaveLength(1)

    await platform.ws.disconnect('network_drop')
    expect(botStore.getRunProgressForRoom('rm_group_01')).toHaveLength(0)

    await sessionStore.connectWs()
    await flushPromises()
    platform.controls.simulateIncomingFrame({
      v: 2,
      type: 'chat.run.progress',
      payload: {
        roomId: 'rm_group_01',
        triggerMessageId: 'msg_t_reconnect',
        botId: 'bot_alpha',
        chunkSeq: 5,
        text: 'Repopulated on next 2.5s tick'
      }
    })
    expect(botStore.getRunProgressForRoom('rm_group_01')).toHaveLength(1)

    // Reconnect ws.ready without prior disconnect also clears stale progress
    platform.controls.simulateIncomingFrame({
      v: 2,
      type: 'ws.ready',
      payload: {
        actorId: 'usr_alice_01',
        actorType: 'HUMAN',
        connectionEpoch: '99',
        serverTime: '2026-12-24T10:05:00.000Z',
        heartbeatIntervalMs: 25_000
      }
    })
    expect(botStore.getRunProgressForRoom('rm_group_01')).toHaveLength(0)

    // 3e) Account switch (sessionEpoch change) & logout clear progress
    platform.controls.simulateIncomingFrame({
      v: 2,
      type: 'chat.run.progress',
      payload: {
        roomId: 'rm_group_01',
        triggerMessageId: 'msg_t_switch',
        botId: 'bot_alpha',
        chunkSeq: 1,
        text: 'Alice progress'
      }
    })
    expect(botStore.getRunProgressForRoom('rm_group_01')).toHaveLength(1)

    await sessionStore.login({ username: 'bob', password: 'password123' })
    await flushPromises()
    expect(botStore.getRunProgressForRoom('rm_group_01')).toHaveLength(0)

    platform.controls.simulateIncomingFrame({
      v: 2,
      type: 'chat.run.progress',
      payload: {
        roomId: 'rm_group_01',
        triggerMessageId: 'msg_t_logout',
        botId: 'bot_alpha',
        chunkSeq: 1,
        text: 'Bob progress'
      }
    })
    expect(botStore.getRunProgressForRoom('rm_group_01')).toHaveLength(1)

    await sessionStore.logout('user')
    expect(botStore.getRunProgressForRoom('rm_group_01')).toHaveLength(0)
  })

  it('4) computes accurate unread count across +1000 cold-init seq jump & single-slot rollback gaps, and preserves local history on historyStartSeq: null', async () => {
    // 4a) Redis +1000 cold-init jump: readSeq=10, messages=[10, 1011(bob), 1012(alice), 1013(bob)], roomLastSeq=1013
    // When authoritative GET /messages covers roomLastSeq and minLocalSeq <= read, exact localUnreadNonSelf is returned
    const jumpedMessages = mergeRoomMessages(
      [makeLocalMessage('rm_gap', 10, 'usr_bob_02', 'before-jump')],
      [
        makeLocalMessage('rm_gap', 1013, 'usr_bob_02', 'jump-3'),
        makeLocalMessage('rm_gap', 1011, 'usr_bob_02', 'jump-1'),
        makeLocalMessage('rm_gap', 1012, 'usr_alice_01', 'jump-self-2')
      ]
    )
    expect(jumpedMessages.map((m) => m.seq)).toEqual(['10', '1011', '1012', '1013'])

    expect(
      computeRoomUnreadCount({
        messages: jumpedMessages,
        readSeq: '10',
        roomLastSeq: '1013',
        currentUserId: 'usr_alice_01',
        serverUnreadCount: 3,
        hasMoreHistory: true,
        authoritativeCoverage: { startSeq: '10', tailSeq: '1013' }
      })
    ).toBe(2)

    // 4b) Single-slot MQ 503 rollback hole: seq 53 missing between 52 and 54
    const rollbackHoleMessages = [
      makeLocalMessage('rm_gap', 51, 'usr_bob_02', 'm51'),
      makeLocalMessage('rm_gap', 52, 'usr_alice_01', 'm52-self'),
      makeLocalMessage('rm_gap', 54, 'usr_alice_01', 'm54-self'),
      makeLocalMessage('rm_gap', 55, 'usr_bob_02', 'm55')
    ]
    expect(
      computeRoomUnreadCount({
        messages: rollbackHoleMessages,
        readSeq: '50',
        roomLastSeq: '55',
        currentUserId: 'usr_alice_01',
        serverUnreadCount: 4,
        hasMoreHistory: false,
        authoritativeCoverage: { startSeq: '0', tailSeq: '55' }
      })
    ).toBe(2)

    // Unopened room / coverage starting after readSeq MUST NOT treat read boundary as covered
    expect(
      computeRoomUnreadCount({
        messages: rollbackHoleMessages,
        readSeq: '50',
        roomLastSeq: '55',
        currentUserId: 'usr_alice_01',
        serverUnreadCount: 4,
        hasMoreHistory: undefined,
        authoritativeCoverage: { startSeq: '51', tailSeq: '55' }
      })
    ).toBe(4)

    // 4c) Combined +1000 jump + single-slot rollback hole + blocked sender (authoritative coverage spans read..last)
    const combinedMessages = [
      makeLocalMessage('rm_gap', 10, 'usr_alice_01', 'm10'),
      makeLocalMessage('rm_gap', 1011, 'usr_bob_02', 'm1011'),
      makeLocalMessage('rm_gap', 1013, 'usr_charlie_03', 'm1013-blocked'),
      makeLocalMessage('rm_gap', 1014, 'usr_alice_01', 'm1014-self')
    ]
    expect(
      computeRoomUnreadCount({
        messages: combinedMessages,
        readSeq: '10',
        roomLastSeq: '1014',
        currentUserId: 'usr_alice_01',
        serverUnreadCount: 3,
        blockedUserIds: ['usr_charlie_03'],
        authoritativeCoverage: { startSeq: '10', tailSeq: '1014' }
      })
    ).toBe(1)

    // 4d) Background offline gap + self/blocked messages MUST NOT underestimate or zero out serverUnreadCount
    const backgroundGapWithSelfAndBlocked = [
      makeLocalMessage('rm_gap', 10, 'usr_alice_01', 'm10'),
      makeLocalMessage('rm_gap', 51, 'usr_alice_01', 'self-other-device-51'),
      makeLocalMessage('rm_gap', 52, 'usr_charlie_03', 'blocked-52'),
      makeLocalMessage('rm_gap', 55, 'usr_alice_01', 'self-other-device-55')
    ]
    expect(
      computeRoomUnreadCount({
        messages: backgroundGapWithSelfAndBlocked,
        readSeq: '10',
        roomLastSeq: '55',
        currentUserId: 'usr_alice_01',
        serverUnreadCount: 3,
        hasMoreHistory: undefined,
        blockedUserIds: ['usr_charlie_03']
      })
    ).toBe(3)

    // Offline gap (local missing real messages that server counts) still never underestimates
    const offlineGapMessages = [
      makeLocalMessage('rm_gap', 1, 'usr_bob_02', 'm1'),
      makeLocalMessage('rm_gap', 51, 'usr_bob_02', 'm51')
    ]
    expect(
      computeRoomUnreadCount({
        messages: offlineGapMessages,
        readSeq: '0',
        roomLastSeq: '51',
        currentUserId: 'usr_alice_01',
        serverUnreadCount: 40,
        hasMoreHistory: false
      })
    ).toBe(40)

    // 4e) reconcileServerVisibilityWindow with historyStartSeq: null across cross-layer MySQL fallback & +1000 seq gap
    const { platform, chatStore } = await setupLoggedInAlice({
      roomId: 'rm_fallback',
      roomLastSeq: '1013',
      readSeq: '10'
    })
    const epoch = platform.sessionEpoch.current
    await platform.storage.upsertMessages(
      [
        makeLocalMessage('rm_fallback', 9, 'usr_bob_02', 'old-9'),
        makeLocalMessage('rm_fallback', 10, 'usr_bob_02', 'old-10'),
        makeLocalMessage('rm_fallback', 1011, 'usr_bob_02', 'new-1011'),
        makeLocalMessage('rm_fallback', 1012, 'usr_charlie_03', 'local-only-1012'),
        makeLocalMessage('rm_fallback', 1013, 'usr_bob_02', 'new-1013')
      ],
      epoch
    )

    platform.controls.setHttpHandler(async (req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') {
        return {
          items: [
            makeRoomSummary({
              roomId: 'rm_fallback',
              roomLastSeq: '1013',
              readSeq: '10',
              visibleUnreadCount: 3
            })
          ],
          nextCursor: null
        }
      }
      if (req.method === 'GET' && req.path === '/api/v2/rooms/rm_fallback/messages') {
        return {
          roomId: 'rm_fallback',
          memberEpoch: '1',
          membershipVersion: '1',
          joinAfterSeq: '0',
          roomLastSeq: '1013',
          readSeq: '10',
          messages: [
            makeServerMessage('rm_fallback', 10, 'usr_bob_02', 'old-10'),
            makeServerMessage('rm_fallback', 1011, 'usr_bob_02', 'new-1011'),
            makeServerMessage('rm_fallback', 1013, 'usr_bob_02', 'new-1013')
          ],
          activeRuns: [],
          hasMore: false,
          historyStartSeq: null
        } satisfies RoomMessagesPageDto
      }
      if (req.path.endsWith('/members'))
        return { roomId: 'rm_fallback', membershipVersion: '1', items: [], nextCursor: null }
      if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/blocks') return { items: [] }
      return {}
    })

    await useV2ContactsStore().syncBlocks()
    await chatStore.syncRooms()
    await chatStore.selectRoom('rm_fallback')

    // All legitimate local history (including 9 and 1012) MUST be preserved, never hidden/blocked
    expect(chatStore.activeTimeline.map((m) => m.seq)).toEqual(['9', '10', '1011', '1012', '1013'])
    expect(chatStore.getEffectiveBlockedUserIds('rm_fallback')).toEqual([])
    expect(await platform.storage.listRoomMessages({ roomId: 'rm_fallback', limit: 50 }, epoch)).toHaveLength(5)
    // Authoritative GET /messages covered roomLastSeq=1013 with read boundary covered -> exact unread (1011, 1012, 1013 = 3)
    expect(chatStore.sortedRooms.find((r) => r.roomId === 'rm_fallback')?.unreadCount).toBe(3)
    // Disconnect clears authoritative coverage so unopened/stale rooms fall back conservatively
    await platform.ws.disconnect('network_drop')
    chatStore.roomsById.rm_fallback = {
      ...chatStore.roomsById.rm_fallback,
      serverUnreadCount: 5
    }
    expect(chatStore.sortedRooms.find((r) => r.roomId === 'rm_fallback')?.unreadCount).toBe(5)
  })

  it('4f) does not underestimate or zero out unread count when >1 page accumulates offline in a previously visited room', async () => {
    // Unit level: visited room has [1..10] (readSeq=10), latest page returned [21..70] (hasMore=true -> startSeq=21, tailSeq=70)
    const visitedLocal = Array.from({ length: 10 }, (_, idx) =>
      makeLocalMessage('rm_multi_page', idx + 1, 'usr_bob_02', `old-${idx + 1}`)
    )
    const latestPageAllUnread = Array.from({ length: 50 }, (_, idx) =>
      makeLocalMessage('rm_multi_page', idx + 21, 'usr_bob_02', `new-${idx + 21}`)
    )
    expect(
      computeRoomUnreadCount({
        messages: [...visitedLocal, ...latestPageAllUnread],
        readSeq: '10',
        roomLastSeq: '70',
        currentUserId: 'usr_alice_01',
        serverUnreadCount: 60,
        hasMoreHistory: false,
        authoritativeCoverage: { startSeq: '21', tailSeq: '70' }
      })
    ).toBe(60)

    const latestPageSelfOrBlocked = Array.from({ length: 50 }, (_, idx) =>
      makeLocalMessage(
        'rm_multi_page',
        idx + 21,
        idx % 2 === 0 ? 'usr_alice_01' : 'usr_charlie_03',
        `self-or-blocked-${idx + 21}`
      )
    )
    expect(
      computeRoomUnreadCount({
        messages: [...visitedLocal, ...latestPageSelfOrBlocked],
        readSeq: '10',
        roomLastSeq: '70',
        currentUserId: 'usr_alice_01',
        serverUnreadCount: 10,
        hasMoreHistory: false,
        authoritativeCoverage: { startSeq: '21', tailSeq: '70' },
        blockedUserIds: ['usr_charlie_03']
      })
    ).toBe(10)

    // Store level via chatStore.loadRoomMessagesPage (without markRoomRead):
    // Step 1: initial visit loads [1..10] with hasMore: false (sets reachedHistoryStartByRoom=true, coverage=[0, 10])
    const roomA = 'rm_visited_60'
    const roomB = 'rm_visited_10'
    const { platform, chatStore } = await setupLoggedInAlice({ roomId: roomA, roomLastSeq: '10', readSeq: '10' })
    let phase: 'initial' | 'offline_accumulated' = 'initial'

    const initial10 = (rid: string) =>
      Array.from({ length: 10 }, (_, idx) => makeServerMessage(rid, idx + 1, 'usr_bob_02', `m-${idx + 1}`))

    platform.controls.setHttpHandler(async (req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') {
        if (phase === 'initial') {
          return {
            items: [
              makeRoomSummary({ roomId: roomA, roomLastSeq: '10', readSeq: '10', visibleUnreadCount: 0 }),
              makeRoomSummary({ roomId: roomB, roomLastSeq: '10', readSeq: '10', visibleUnreadCount: 0 })
            ],
            nextCursor: null
          }
        }
        return {
          items: [
            makeRoomSummary({ roomId: roomA, roomLastSeq: '70', readSeq: '10', visibleUnreadCount: 60 }),
            makeRoomSummary({ roomId: roomB, roomLastSeq: '70', readSeq: '10', visibleUnreadCount: 10 })
          ],
          nextCursor: null
        }
      }
      if (req.method === 'GET' && req.path === `/api/v2/rooms/${roomA}/messages`) {
        if (phase === 'initial') {
          return {
            roomId: roomA,
            memberEpoch: '1',
            membershipVersion: '1',
            joinAfterSeq: '0',
            roomLastSeq: '10',
            readSeq: '10',
            messages: initial10(roomA),
            activeRuns: [],
            hasMore: false,
            historyStartSeq: '1'
          } satisfies RoomMessagesPageDto
        }
        return {
          roomId: roomA,
          memberEpoch: '1',
          membershipVersion: '1',
          joinAfterSeq: '0',
          roomLastSeq: '70',
          readSeq: '10',
          messages: Array.from({ length: 50 }, (_, idx) =>
            makeServerMessage(roomA, idx + 21, 'usr_bob_02', `new-${idx + 21}`)
          ),
          activeRuns: [],
          hasMore: true,
          historyStartSeq: null
        } satisfies RoomMessagesPageDto
      }
      if (req.method === 'GET' && req.path === `/api/v2/rooms/${roomB}/messages`) {
        if (phase === 'initial') {
          return {
            roomId: roomB,
            memberEpoch: '1',
            membershipVersion: '1',
            joinAfterSeq: '0',
            roomLastSeq: '10',
            readSeq: '10',
            messages: initial10(roomB),
            activeRuns: [],
            hasMore: false,
            historyStartSeq: '1'
          } satisfies RoomMessagesPageDto
        }
        return {
          roomId: roomB,
          memberEpoch: '1',
          membershipVersion: '1',
          joinAfterSeq: '0',
          roomLastSeq: '70',
          readSeq: '10',
          messages: Array.from({ length: 50 }, (_, idx) =>
            makeServerMessage(roomB, idx + 21, 'usr_alice_01', `self-${idx + 21}`)
          ),
          activeRuns: [],
          hasMore: true,
          historyStartSeq: null
        } satisfies RoomMessagesPageDto
      }
      if (req.path === '/api/v2/blocks') return { items: [{ userId: 'usr_charlie_03', blocked: true }] }
      if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      return {}
    })

    await useV2ContactsStore().syncBlocks()
    await chatStore.syncRooms()
    await chatStore.loadRoomMessagesPage(roomA, { limit: 50 })
    await chatStore.loadRoomMessagesPage(roomB, { limit: 50 })
    expect(chatStore.messagesByRoom[roomA]).toHaveLength(10)
    expect(chatStore.messagesByRoom[roomB]).toHaveLength(10)

    // Step 2: 11..70 accumulate offline; latest-page GET /messages (without markRoomRead) returns [21..70] with hasMore: true
    phase = 'offline_accumulated'
    await useV2ContactsStore().syncBlocks()
    await chatStore.syncRooms()
    await chatStore.loadRoomMessagesPage(roomA, { limit: 50 })
    await chatStore.loadRoomMessagesPage(roomB, { limit: 50 })

    // Local now holds [1..10, 21..70] (missing 11..20), coverage replaced with [21, 70] -> MUST NOT underestimate
    expect(chatStore.messagesByRoom[roomA]).toHaveLength(60)
    expect(chatStore.sortedRooms.find((r) => r.roomId === roomA)?.unreadCount).toBe(60)

    expect(chatStore.messagesByRoom[roomB]).toHaveLength(60)
    expect(chatStore.sortedRooms.find((r) => r.roomId === roomB)?.unreadCount).toBe(10)

    // #616: In a GROUP room, messages from a blocked user (usr_charlie_03) still count toward unread
    const blockedGroupRoom = 'rm_group_blocked_unread'
    chatStore.roomsById = {
      ...chatStore.roomsById,
      [blockedGroupRoom]: {
        roomId: blockedGroupRoom,
        roomType: 'GROUP',
        name: 'Blocked Unread Group',
        avatarUrl: null,
        peerUserId: null,
        ownerId: 'usr_alice_01',
        memberEpoch: '1',
        membershipVersion: '1',
        joinAfterSeq: '0',
        pinned: false,
        muted: false,
        roomLastSeq: '12',
        serverUnreadCount: 0,
        previewJson: null,
        updatedAt: '2026-12-24T10:00:00.000Z'
      }
    }
    chatStore.readPositionsByRoom = {
      ...chatStore.readPositionsByRoom,
      [blockedGroupRoom]: { roomId: blockedGroupRoom, readSeq: '10', memberEpoch: '1' }
    }
    chatStore.messagesByRoom = {
      ...chatStore.messagesByRoom,
      [blockedGroupRoom]: [
        makeLocalMessage(blockedGroupRoom, 11, 'usr_charlie_03', 'blocked-in-group-11'),
        makeLocalMessage(blockedGroupRoom, 12, 'usr_charlie_03', 'blocked-in-group-12')
      ]
    }
    expect(useV2ContactsStore().blockedUserIds).toContain('usr_charlie_03')
    expect(chatStore.getEffectiveBlockedUserIds(blockedGroupRoom)).toEqual([])
    expect(chatStore.sortedRooms.find((r) => r.roomId === blockedGroupRoom)?.unreadCount).toBe(2)
  })

  it('5) surfaces retryable failure prompt when ordinary POST /messages returns HTTP 503 (never swallowed or stuck pending)', async () => {
    const { platform, chatStore } = await setupLoggedInAlice()
    let fail503 = true
    const sentClientIds: string[] = []

    platform.controls.setHttpHandler(async (req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') {
        return { items: [makeRoomSummary()], nextCursor: null }
      }
      if (req.method === 'GET' && req.path === '/api/v2/rooms/rm_group_01/messages') {
        return {
          roomId: 'rm_group_01',
          memberEpoch: '1',
          membershipVersion: '1',
          roomLastSeq: '10',
          readSeq: '10',
          messages: [],
          activeRuns: [],
          hasMore: false,
          historyStartSeq: null
        } satisfies RoomMessagesPageDto
      }
      if (req.method === 'POST' && req.path === '/api/v2/rooms/rm_group_01/messages') {
        const body = req.body as { clientMessageId: string; body: { text: string } }
        sentClientIds.push(body.clientMessageId)
        if (fail503) {
          throw new V2HttpError(
            503,
            'MESSAGE_DELIVERY_UNAVAILABLE',
            'MQ SEND_OK timeout; slot rolled back',
            'req-mq-503'
          )
        }
        const committed = makeServerMessage('rm_group_01', 12, 'usr_alice_01', body.body.text, {
          messageId: 'm_retry_ok_12',
          clientMessageId: body.clientMessageId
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
      if (req.path.endsWith('/members'))
        return { roomId: 'rm_group_01', membershipVersion: '1', items: [], nextCursor: null }
      return {}
    })

    await chatStore.selectRoom('rm_group_01')

    await expect(chatStore.sendTextMessage('rm_group_01', 'Hello MQ 503')).rejects.toMatchObject({
      status: 503,
      code: 'MESSAGE_DELIVERY_UNAVAILABLE'
    })

    // Outbox transitions cleanly to FAILED (never stuck SENDING) with retryable code
    const outbox = chatStore.outboxByRoom.rm_group_01
    expect(outbox).toHaveLength(1)
    expect(outbox[0].status).toBe('FAILED')
    expect(outbox[0].errorCode).toBe('MESSAGE_DELIVERY_UNAVAILABLE')

    // V2ChatPane renders clear red failure prompt + Retry button
    const retryEvents: string[] = []
    const wrapper = mount(V2ChatPane, {
      props: {
        room: chatStore.activeRoom,
        timeline: chatStore.activeTimeline,
        hasMore: false,
        loadingHistory: false,
        currentUserId: 'usr_alice_01',
        sendError: '消息发送暂不可用，请点击重试 (503 MESSAGE_DELIVERY_UNAVAILABLE)'
      },
      attrs: {
        onRetry: (cid: string) => retryEvents.push(cid)
      }
    })

    expect(wrapper.find('[data-testid="v2-msg-status-sending"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="v2-msg-status-failed"]').text()).toContain('503 MESSAGE_DELIVERY_UNAVAILABLE')
    expect(wrapper.get('[data-testid="v2-chat-send-error"]').text()).toContain('503 MESSAGE_DELIVERY_UNAVAILABLE')
    const retryBtn = wrapper.get(`[data-testid="v2-msg-retry-${outbox[0].clientMessageId}"]`)
    await retryBtn.trigger('click')
    expect(retryEvents).toEqual([outbox[0].clientMessageId])

    // Retrying with same clientMessageId succeeds cleanly
    fail503 = false
    await chatStore.retryOutboxMessage('rm_group_01', outbox[0].clientMessageId)
    expect(sentClientIds).toHaveLength(2)
    expect(sentClientIds[0]).toBe(sentClientIds[1])
    expect(chatStore.outboxByRoom.rm_group_01).toHaveLength(0)
    expect(chatStore.activeTimeline).toHaveLength(1)
    expect(chatStore.activeTimeline[0].status).toBe('SENT')
    expect(chatStore.activeTimeline[0].seq).toBe('12')

    wrapper.unmount()
  })

  it('6) renders temporary progress bubbles safely as plain text with whitespace-pre-wrap, sanitizes avatar URLs, transitions to Markdown on formal arrival, and respects smart scroll', async () => {
    const room = makeRoomView()
    const rawDangerousText =
      '第一行\n<img src=x onerror=alert(1)><script>window.__xss=1</script>\n**bold** and ```ts\nconst x = 1\n```'
    const progressEntries: V2RunProgressEntry[] = [
      {
        key: 'rm_group_01::msg_t1::bot_alpha',
        roomId: 'rm_group_01',
        triggerMessageId: 'msg_t1',
        botId: 'bot_alpha',
        chunkSeq: 1,
        text: rawDangerousText,
        firstSeenOrder: 1
      },
      {
        key: 'rm_group_01::msg_t1::bot_beta',
        roomId: 'rm_group_01',
        triggerMessageId: 'msg_t1',
        botId: 'bot_beta',
        chunkSeq: 1,
        text: 'Beta concurrent progress',
        firstSeenOrder: 2
      }
    ]

    const wrapper = mount(V2ChatPane, {
      props: {
        room,
        timeline: [],
        hasMore: false,
        loadingHistory: false,
        currentUserId: 'usr_alice_01',
        usersById: {
          bot_alpha: {
            id: 'bot_alpha',
            username: 'bot_alpha',
            displayName: 'Alpha Bot',
            avatarUrl: '/api/v2/assets/avatars/bot_alpha.png',
            accountType: 'BOT'
          },
          bot_beta: {
            id: 'bot_beta',
            username: 'bot_beta',
            displayName: 'Beta Bot',
            avatarUrl: 'javascript:alert(1)',
            accountType: 'BOT'
          }
        },
        runProgress: progressEntries
      }
    })

    // Both concurrent bots render independently at end of timeline
    const alphaBubble = wrapper.get('[data-testid="v2-run-progress-bubble-msg_t1-bot_alpha"]')
    const betaBubble = wrapper.get('[data-testid="v2-run-progress-bubble-msg_t1-bot_beta"]')
    expect(wrapper.get('[data-testid="v2-run-progress-sender-msg_t1-bot_alpha"]').text()).toBe('Alpha Bot')
    expect(wrapper.get('[data-testid="v2-run-progress-badge-msg_t1-bot_alpha"]').text()).toContain('生成中…')
    expect(wrapper.get('[data-testid="v2-run-progress-sender-msg_t1-bot_beta"]').text()).toBe('Beta Bot')
    expect(wrapper.get('[data-testid="v2-run-progress-badge-msg_t1-bot_beta"]').text()).toContain('生成中…')

    // Avatar URL sanitization: valid relative path renders <img>, javascript: URL is blocked (falls back to icon)
    const alphaImg = alphaBubble.find('img')
    expect(alphaImg.exists()).toBe(true)
    expect(alphaImg.attributes('src')).toContain('/api/v2/assets/avatars/bot_alpha.png')
    expect(betaBubble.find('img').exists()).toBe(false)

    // Plain-text safety: whitespace-pre-wrap class, literal raw HTML/Markdown text, zero parsed HTML/Markdown tags
    const alphaTextEl = wrapper.get('[data-testid="v2-run-progress-text-msg_t1-bot_alpha"]')
    expect(alphaTextEl.classes()).toContain('whitespace-pre-wrap')
    expect(alphaTextEl.text()).toBe(rawDangerousText)
    expect(alphaTextEl.find('img').exists()).toBe(false)
    expect(alphaTextEl.find('script').exists()).toBe(false)
    expect(alphaTextEl.find('strong').exists()).toBe(false)
    expect(alphaTextEl.find('pre').exists()).toBe(false)

    // Smart scroll: when user scrolled up (>80px from bottom), progress update does NOT hijack scrollTop
    const timelineEl = wrapper.get('[data-testid="v2-chat-timeline"]').element as HTMLElement
    let mockScrollTop = 100
    const mockScrollHeight = 1200
    Object.defineProperty(timelineEl, 'scrollTop', {
      get: () => mockScrollTop,
      set: (v: number) => {
        mockScrollTop = v
      },
      configurable: true
    })
    Object.defineProperty(timelineEl, 'scrollHeight', {
      get: () => mockScrollHeight,
      configurable: true
    })
    Object.defineProperty(timelineEl, 'clientHeight', {
      get: () => 400,
      configurable: true
    })

    await wrapper.setProps({
      runProgress: [{ ...progressEntries[0], chunkSeq: 2, text: 'Scrolled up update' }, progressEntries[1]]
    })
    await flushPromises()
    expect(mockScrollTop).toBe(100)

    // When user is near bottom (distance <= 80px), progress update auto-follows to bottom
    mockScrollTop = 760 // 1200 - 760 - 400 = 40 <= 80
    await wrapper.setProps({
      runProgress: [{ ...progressEntries[0], chunkSeq: 3, text: 'Near bottom update' }, progressEntries[1]]
    })
    await flushPromises()
    expect(mockScrollTop).toBe(1200)

    // Formal chat.message arrives: temporary bubble disappears and formal message renders via safe Markdown
    const formalBotMsg: V2TimelineItem = {
      key: 'msg:m_alpha_final',
      roomId: 'rm_group_01',
      messageId: 'm_alpha_final',
      clientMessageId: null,
      seq: '11',
      senderId: 'bot_alpha',
      senderType: 'BOT',
      kind: 'TEXT',
      body: { text: '**正式回复** 已完成' },
      text: '**正式回复** 已完成',
      mentions: [],
      inReplyTo: 'msg_t1',
      committedAt: '2026-12-24T10:01:00.000Z',
      createdAtMs: Date.parse('2026-12-24T10:01:00.000Z'),
      isSelf: false,
      status: 'SENT',
      errorCode: null
    }

    await wrapper.setProps({
      timeline: [formalBotMsg],
      runProgress: [progressEntries[1]]
    })
    await flushPromises()

    expect(wrapper.find('[data-testid="v2-run-progress-bubble-msg_t1-bot_alpha"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="v2-run-progress-bubble-msg_t1-bot_beta"]').exists()).toBe(true)
    const formalMd = wrapper.get('[data-testid="v2-msg-bot-markdown-m_alpha_final"]')
    expect(formalMd.find('strong').text()).toBe('正式回复')

    wrapper.unmount()

    // #616: Blocking a Bot does NOT hide its BUSY banner or run.progress in a GROUP room, while DIRECT room still hides them
    const { chatStore } = await setupLoggedInAlice({ roomId: 'rm_group_01', roomType: 'GROUP' })
    const contactsStore = useV2ContactsStore()
    contactsStore.blockedUserIds = ['bot_alpha']
    chatStore.roomsById = {
      ...chatStore.roomsById,
      rm_direct_bot: {
        roomId: 'rm_direct_bot',
        roomType: 'DIRECT',
        name: 'Alpha Bot',
        avatarUrl: null,
        peerUserId: 'bot_alpha',
        ownerId: null,
        memberEpoch: '1',
        membershipVersion: '1',
        joinAfterSeq: '0',
        pinned: false,
        muted: false,
        roomLastSeq: '10',
        serverUnreadCount: 0,
        previewJson: null,
        updatedAt: '2026-12-24T10:00:00.000Z'
      }
    }
    expect(chatStore.getEffectiveBlockedUserIds('rm_group_01')).toEqual([])
    expect(chatStore.getEffectiveBlockedUserIds('rm_direct_bot')).toEqual(['bot_alpha'])

    const groupPane = mount(V2ChatPane, {
      props: {
        room,
        timeline: [],
        hasMore: false,
        loadingHistory: false,
        currentUserId: 'usr_alice_01',
        blockedUserIds: chatStore.getEffectiveBlockedUserIds('rm_group_01'),
        busyRuns: [
          {
            roomId: 'rm_group_01',
            messageId: 'msg_t1',
            targetBotId: 'bot_alpha',
            state: 'BUSY',
            version: '1',
            memberEpoch: '1'
          }
        ],
        runProgress: [progressEntries[0]]
      }
    })
    expect(groupPane.find('[data-testid="v2-room-busy-banner"]').exists()).toBe(true)
    expect(groupPane.find('[data-testid="v2-run-progress-bubble-msg_t1-bot_alpha"]').exists()).toBe(true)
    groupPane.unmount()

    const directPane = mount(V2ChatPane, {
      props: {
        room: makeRoomView({ roomId: 'rm_direct_bot', roomType: 'DIRECT', peerUserId: 'bot_alpha' }),
        timeline: [],
        hasMore: false,
        loadingHistory: false,
        currentUserId: 'usr_alice_01',
        blockedUserIds: chatStore.getEffectiveBlockedUserIds('rm_direct_bot'),
        busyRuns: [
          {
            roomId: 'rm_direct_bot',
            messageId: 'msg_t1',
            targetBotId: 'bot_alpha',
            state: 'BUSY',
            version: '1',
            memberEpoch: '1'
          }
        ],
        runProgress: [{ ...progressEntries[0], key: 'rm_direct_bot::msg_t1::bot_alpha', roomId: 'rm_direct_bot' }]
      }
    })
    expect(directPane.find('[data-testid="v2-room-busy-banner"]').exists()).toBe(false)
    expect(directPane.find('[data-testid="v2-run-progress-bubble-msg_t1-bot_alpha"]').exists()).toBe(false)
    directPane.unmount()
  })
})
