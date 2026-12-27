import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import V2ChatPane from '@/components/V2ChatPane.vue'
import { resetV2CoreContextForTest } from '@/core/context'
import { useV2BotStore, type V2BotTaskEntry } from '@/core/stores/bot'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2SessionStore } from '@/core/stores/session'
import type {
  BotTasksStatusResponseDto,
  RoomMessagesPageDto,
  RoomSummaryDto,
  ServerMessageDto,
  V2RoomView,
  V2TimelineItem
} from '@/core/types'
import { createMockPlatform } from '@/platform/mock/mockPlatform'

function makeRoomSummary(overrides: Partial<RoomSummaryDto> = {}): RoomSummaryDto {
  return {
    roomId: 'rm_group_629',
    roomType: 'GROUP',
    peerUserId: null,
    name: 'Bot Relay Group',
    avatarUrl: null,
    ownerId: 'usr_alice_01',
    updatedAt: '2026-12-27T10:00:00.000Z',
    memberEpoch: '1',
    membershipVersion: '1',
    joinAfterSeq: '0',
    roomLastSeq: '20',
    readSeq: '20',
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
    roomId: 'rm_group_629',
    roomType: 'GROUP',
    name: 'Bot Relay Group',
    avatarUrl: null,
    peerUserId: null,
    ownerId: 'usr_alice_01',
    memberEpoch: '1',
    membershipVersion: '1',
    joinAfterSeq: '0',
    pinned: false,
    muted: false,
    roomLastSeq: '20',
    serverUnreadCount: 0,
    previewJson: null,
    updatedAt: '2026-12-27T10:00:00.000Z',
    readSeq: '20',
    remark: null,
    peerUser: null,
    displayName: 'Bot Relay Group',
    displayAvatarUrl: null,
    previewText: '',
    unreadCount: 0,
    ...overrides
  }
}

function makeServerMessage(
  roomId: string,
  seq: number,
  senderId: string,
  text: string,
  overrides: Partial<ServerMessageDto> = {}
): ServerMessageDto {
  return {
    messageId: `msg_${roomId}_${seq}`,
    seq: String(seq),
    senderId,
    senderType: senderId.startsWith('bot_') ? 'BOT' : 'HUMAN',
    kind: 'TEXT',
    body: { text },
    mentions: [],
    inReplyTo: null,
    committedAt: '2026-12-27T10:00:00.000Z',
    ...overrides
  }
}

function makeTimelineItem(
  overrides: Partial<V2TimelineItem> & Pick<V2TimelineItem, 'messageId' | 'senderId' | 'senderType'>
): V2TimelineItem {
  return {
    key: `msg:${overrides.messageId}`,
    roomId: 'rm_group_629',
    clientMessageId: null,
    seq: '10',
    kind: 'TEXT',
    body: { text: overrides.text ?? 'Hello' },
    text: overrides.text ?? 'Hello',
    mentions: [],
    inReplyTo: null,
    committedAt: '2026-12-27T10:00:00.000Z',
    createdAtMs: Date.parse('2026-12-27T10:00:00.000Z'),
    isSelf: false,
    status: 'SENT',
    errorCode: null,
    ...overrides
  }
}

function makeTaskEntry(overrides: Partial<V2BotTaskEntry> = {}): V2BotTaskEntry {
  return {
    deliveryId: 'dlv_629_1',
    messageId: 'msg_bot_a_relay',
    targetBotId: 'bot_b',
    state: 'RUNNING',
    version: '2',
    runId: 'run_629_1',
    lastHeartbeatAt: null,
    awaitingConfirmation: false,
    replyMessageId: null,
    failureCode: null,
    failureSummary: null,
    handoverDeadline: null,
    roomId: 'rm_group_629',
    memberEpoch: '1',
    firstSeenAtMs: 1_700_000_000_000,
    updatedAtMs: 1_700_000_000_000,
    localUpdateSeq: 1,
    refreshing: false,
    refreshNotice: null,
    refreshBlocked: false,
    temporarilyPaused: false,
    statusUnconfirmed: false,
    ...overrides
  }
}

const BASE_USERS = {
  usr_alice_01: {
    id: 'usr_alice_01',
    username: 'alice',
    displayName: 'Alice',
    avatarUrl: null,
    accountType: 'HUMAN' as const
  },
  bot_a: {
    id: 'bot_a',
    username: 'bot_a',
    displayName: 'Bot A',
    avatarUrl: null,
    accountType: 'BOT' as const
  },
  bot_b: {
    id: 'bot_b',
    username: 'bot_b',
    displayName: 'Bot B',
    avatarUrl: null,
    accountType: 'BOT' as const
  }
}

describe('v2 #629 Bot-to-Bot read-only task status sync and Stop button authorization boundaries', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetV2CoreContextForTest()
  })

  it('includes BOT messages with mentions (excluding passive BOT replies) in bot-tasks/status sync on room load/switch and renders synced downstream cards', async () => {
    const platform = createMockPlatform({ runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    sessionStore.bindPlatform(platform)

    const room = makeRoomSummary()
    const capturedStatusRequests: string[][] = []

    const pageMessages: ServerMessageDto[] = [
      makeServerMessage(room.roomId, 11, 'usr_alice_01', '@Bot A please hand off to Bot B', {
        messageId: 'msg_alice_root',
        mentions: ['bot_a']
      }),
      makeServerMessage(room.roomId, 12, 'bot_a', '@Bot B please run downstream analysis', {
        messageId: 'msg_bot_a_mention',
        mentions: ['bot_b'],
        inReplyTo: 'msg_alice_root'
      }),
      makeServerMessage(room.roomId, 13, 'bot_b', 'Passive final reply with empty mentions', {
        messageId: 'msg_bot_b_empty_mentions',
        mentions: [],
        inReplyTo: 'msg_bot_a_mention'
      }),
      makeServerMessage(room.roomId, 14, 'bot_a', 'Passive final reply with omitted mentions', {
        messageId: 'msg_bot_a_omitted_mentions',
        mentions: undefined as unknown as string[]
      }),
      makeServerMessage(room.roomId, 15, 'usr_bob_02', '@Bot A unrelated human trigger', {
        messageId: 'msg_bob_other_human',
        mentions: ['bot_a']
      })
    ]

    platform.controls.setHttpHandler(async (req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') {
        return { items: [room], nextCursor: null }
      }
      if (req.method === 'GET' && req.path === `/api/v2/rooms/${room.roomId}/messages`) {
        return {
          roomId: room.roomId,
          memberEpoch: room.memberEpoch,
          membershipVersion: room.membershipVersion,
          joinAfterSeq: '0',
          roomLastSeq: '15',
          readSeq: '15',
          messages: pageMessages,
          activeRuns: [],
          hasMore: false,
          historyStartSeq: null
        } satisfies RoomMessagesPageDto
      }
      if (req.method === 'POST' && req.path === `/api/v2/rooms/${room.roomId}/bot-tasks/status`) {
        const body = req.body as { messageIds: string[] }
        capturedStatusRequests.push(body.messageIds)
        return {
          items: [
            {
              deliveryId: 'dlv_root_a',
              messageId: 'msg_alice_root',
              targetBotId: 'bot_a',
              state: 'COMPLETED',
              version: '3',
              replyMessageId: 'msg_bot_a_mention'
            },
            {
              deliveryId: 'dlv_relay_b',
              messageId: 'msg_bot_a_mention',
              targetBotId: 'bot_b',
              state: 'FAILED',
              version: '4',
              failureCode: 'UPSTREAM_TIMEOUT',
              failureSummary: 'Bot B timed out after 30s'
            }
          ]
        } satisfies BotTasksStatusResponseDto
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

    const chatStore = useV2ChatStore()
    const botStore = useV2BotStore()

    await chatStore.selectRoom(room.roomId)
    await flushPromises()

    expect(capturedStatusRequests).toHaveLength(1)
    expect(capturedStatusRequests[0]).toEqual(['msg_alice_root', 'msg_bot_a_mention'])
    expect(capturedStatusRequests[0]).not.toContain('msg_bot_b_empty_mentions')
    expect(capturedStatusRequests[0]).not.toContain('msg_bot_a_omitted_mentions')
    expect(capturedStatusRequests[0]).not.toContain('msg_bob_other_human')

    const tasksByMessage = botStore.getTasksByMessageForRoom(room.roomId)
    expect(tasksByMessage.msg_bot_a_mention).toHaveLength(1)
    expect(tasksByMessage.msg_bot_a_mention[0]).toMatchObject({
      messageId: 'msg_bot_a_mention',
      targetBotId: 'bot_b',
      state: 'FAILED',
      failureCode: 'UPSTREAM_TIMEOUT',
      failureSummary: 'Bot B timed out after 30s'
    })

    // Mounting V2ChatPane with the synced store data shows the read-only failure card under Bot A's bubble
    const pane = mount(V2ChatPane, {
      props: {
        room: chatStore.activeRoom,
        timeline: chatStore.activeTimeline,
        hasMore: false,
        loadingHistory: false,
        currentUserId: 'usr_alice_01',
        usersById: BASE_USERS,
        tasksByMessageId: tasksByMessage,
        allOwnedBotIds: []
      }
    })

    expect(pane.get('[data-testid="v2-task-state-msg_bot_a_mention-bot_b"]').text()).toBe('执行失败')
    expect(pane.get('[data-testid="v2-task-detail-msg_bot_a_mention-bot_b"]').text()).toContain(
      'UPSTREAM_TIMEOUT: Bot B timed out after 30s'
    )
    expect(pane.find('[data-testid="v2-task-cancel-msg_bot_a_mention-bot_b"]').exists()).toBe(false)
    expect(pane.find('[data-testid="v2-task-refresh-msg_bot_a_mention-bot_b"]').exists()).toBe(false)

    pane.unmount()
  })

  it('enforces read-only Bot-to-Bot card and Stop button boundaries across root-trigger non-owner, target Bot owner, direct human trigger, and missing trigger fallback', async () => {
    const timeline: V2TimelineItem[] = [
      makeTimelineItem({
        messageId: 'msg_human_direct',
        seq: '10',
        senderId: 'usr_alice_01',
        senderType: 'HUMAN',
        isSelf: true,
        mentions: ['bot_a'],
        text: '@Bot A start'
      }),
      makeTimelineItem({
        messageId: 'msg_bot_a_running',
        seq: '11',
        senderId: 'bot_a',
        senderType: 'BOT',
        isSelf: false,
        mentions: ['bot_b'],
        text: '@Bot B run job'
      }),
      makeTimelineItem({
        messageId: 'msg_bot_a_failed',
        seq: '12',
        senderId: 'bot_a',
        senderType: 'BOT',
        isSelf: false,
        mentions: ['bot_b'],
        text: '@Bot B retry job'
      })
    ]

    const tasksByMessageId: Record<string, V2BotTaskEntry[]> = {
      msg_human_direct: [
        makeTaskEntry({
          deliveryId: 'dlv_direct',
          messageId: 'msg_human_direct',
          targetBotId: 'bot_a',
          state: 'RUNNING'
        })
      ],
      msg_bot_a_running: [
        makeTaskEntry({
          deliveryId: 'dlv_relay_run',
          messageId: 'msg_bot_a_running',
          targetBotId: 'bot_b',
          state: 'RUNNING'
        })
      ],
      msg_bot_a_failed: [
        makeTaskEntry({
          deliveryId: 'dlv_relay_fail',
          messageId: 'msg_bot_a_failed',
          targetBotId: 'bot_b',
          state: 'FAILED',
          failureCode: 'HOST_DISCONNECTED',
          failureSummary: 'Bot B host dropped connection'
        })
      ],
      // Scrolled-out / missing triggerMsg entry for Priority 3 fallback check
      msg_scrolled_out_with_task: [
        makeTaskEntry({
          deliveryId: 'dlv_scrolled',
          messageId: 'msg_scrolled_out_with_task',
          targetBotId: 'bot_b',
          state: 'RUNNING'
        })
      ]
    }

    const runProgress = [
      {
        key: 'rm_group_629::msg_human_direct::bot_a',
        roomId: 'rm_group_629',
        triggerMessageId: 'msg_human_direct',
        botId: 'bot_a',
        chunkSeq: 1,
        text: 'Bot A working on direct trigger',
        phase: 'responding' as const,
        firstSeenOrder: 1
      },
      {
        key: 'rm_group_629::msg_bot_a_running::bot_b',
        roomId: 'rm_group_629',
        triggerMessageId: 'msg_bot_a_running',
        botId: 'bot_b',
        chunkSeq: 1,
        text: 'Bot B working on Bot A relay',
        phase: 'run_command' as const,
        firstSeenOrder: 2
      },
      {
        key: 'rm_group_629::msg_scrolled_out_with_task::bot_b',
        roomId: 'rm_group_629',
        triggerMessageId: 'msg_scrolled_out_with_task',
        botId: 'bot_b',
        chunkSeq: 1,
        text: 'Scrolled-out trigger with tracked task',
        phase: 'thinking' as const,
        firstSeenOrder: 3
      },
      {
        key: 'rm_group_629::msg_scrolled_out_no_task::bot_b',
        roomId: 'rm_group_629',
        triggerMessageId: 'msg_scrolled_out_no_task',
        botId: 'bot_b',
        chunkSeq: 1,
        text: 'Scrolled-out trigger without tracked task',
        phase: 'thinking' as const,
        firstSeenOrder: 4
      }
    ]

    // Case A: Root-trigger human (NOT owner of target Bot B)
    const nonOwnerCancels: Array<{ roomId: string; messageId: string; botId: string }> = []
    const nonOwnerPane = mount(V2ChatPane, {
      props: {
        room: makeRoomView(),
        timeline,
        hasMore: false,
        loadingHistory: false,
        currentUserId: 'usr_alice_01',
        usersById: BASE_USERS,
        tasksByMessageId,
        runProgress,
        allOwnedBotIds: []
      },
      attrs: {
        onCancelTask: (payload: { roomId: string; messageId: string; botId: string }) => nonOwnerCancels.push(payload)
      }
    })

    // 1) Root-trigger non-owner sees read-only RUNNING & FAILED task cards and progress bubble on Bot A's message
    expect(nonOwnerPane.get('[data-testid="v2-task-state-msg_bot_a_running-bot_b"]').text()).toBe('运行中')
    expect(nonOwnerPane.get('[data-testid="v2-task-state-msg_bot_a_failed-bot_b"]').text()).toBe('执行失败')
    expect(nonOwnerPane.get('[data-testid="v2-task-detail-msg_bot_a_failed-bot_b"]').text()).toContain(
      'HOST_DISCONNECTED: Bot B host dropped connection'
    )
    expect(nonOwnerPane.find('[data-testid="v2-run-progress-bubble-msg_bot_a_running-bot_b"]').exists()).toBe(true)

    // 2) Root-trigger non-owner sees NO Stop button on Bot A's task card AND NO Stop button on Bot B's progress bubble
    expect(nonOwnerPane.find('[data-testid="v2-task-cancel-msg_bot_a_running-bot_b"]').exists()).toBe(false)
    expect(nonOwnerPane.find('[data-testid="v2-task-cancel-msg_bot_a_failed-bot_b"]').exists()).toBe(false)
    expect(nonOwnerPane.find('[data-testid="v2-run-progress-cancel-msg_bot_a_running-bot_b"]').exists()).toBe(false)

    // 3) Direct human trigger (isSelf === true) still shows Stop buttons on BOTH task card and progress bubble
    const directTaskCancel = nonOwnerPane.get('[data-testid="v2-task-cancel-msg_human_direct-bot_a"]')
    const directProgressCancel = nonOwnerPane.get('[data-testid="v2-run-progress-cancel-msg_human_direct-bot_a"]')
    await directTaskCancel.trigger('click')
    await directProgressCancel.trigger('click')
    expect(nonOwnerCancels).toEqual([
      { roomId: 'rm_group_629', messageId: 'msg_human_direct', botId: 'bot_a' },
      { roomId: 'rm_group_629', messageId: 'msg_human_direct', botId: 'bot_a' }
    ])

    // 4) Missing triggerMsg fallback: falls back to tasksByMessageId ONLY when triggerMsg is absent from local timeline
    expect(nonOwnerPane.find('[data-testid="v2-run-progress-cancel-msg_scrolled_out_with_task-bot_b"]').exists()).toBe(
      true
    )
    expect(nonOwnerPane.find('[data-testid="v2-run-progress-cancel-msg_scrolled_out_no_task-bot_b"]').exists()).toBe(
      false
    )

    nonOwnerPane.unmount()

    // Case B: Target Bot B owner (allOwnedBotIds contains bot_b)
    const ownerCancels: Array<{ roomId: string; messageId: string; botId: string }> = []
    const ownerPane = mount(V2ChatPane, {
      props: {
        room: makeRoomView(),
        timeline,
        hasMore: false,
        loadingHistory: false,
        currentUserId: 'usr_alice_01',
        usersById: BASE_USERS,
        tasksByMessageId,
        runProgress,
        allOwnedBotIds: ['bot_b']
      },
      attrs: {
        onCancelTask: (payload: { roomId: string; messageId: string; botId: string }) => ownerCancels.push(payload)
      }
    })

    // Bot B owner sees Stop buttons on BOTH Bot A's RUNNING task card AND Bot B's progress bubble (never on terminal FAILED card)
    const ownerTaskCancel = ownerPane.get('[data-testid="v2-task-cancel-msg_bot_a_running-bot_b"]')
    const ownerProgressCancel = ownerPane.get('[data-testid="v2-run-progress-cancel-msg_bot_a_running-bot_b"]')
    expect(ownerPane.find('[data-testid="v2-task-cancel-msg_bot_a_failed-bot_b"]').exists()).toBe(false)

    await ownerTaskCancel.trigger('click')
    await ownerProgressCancel.trigger('click')
    expect(ownerCancels).toEqual([
      { roomId: 'rm_group_629', messageId: 'msg_bot_a_running', botId: 'bot_b' },
      { roomId: 'rm_group_629', messageId: 'msg_bot_a_running', botId: 'bot_b' }
    ])

    ownerPane.unmount()
  })
})
