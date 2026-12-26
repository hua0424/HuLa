import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import V2ChatPane from '@/components/V2ChatPane.vue'
import { resetV2CoreContextForTest } from '@/core/context'
import { useV2BotStore } from '@/core/stores/bot'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2SessionStore } from '@/core/stores/session'
import type {
  CancelBotTaskResponseDto,
  RoomMessagesPageDto,
  RoomSummaryDto,
  ServerMessageDto,
  V2RoomView,
  V2TimelineItem
} from '@/core/types'
import { createMockPlatform } from '@/platform/mock/mockPlatform'

function makeRoomView(overrides: Partial<V2RoomView> = {}): V2RoomView {
  return {
    roomId: 'rm_group_628',
    roomType: 'GROUP',
    name: 'Project Alpha',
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
    updatedAt: '2026-12-26T10:00:00.000Z',
    readSeq: '20',
    remark: null,
    peerUser: null,
    displayName: 'Project Alpha',
    displayAvatarUrl: null,
    previewText: '',
    unreadCount: 0,
    ...overrides
  }
}

function makeRoomSummary(overrides: Partial<RoomSummaryDto> = {}): RoomSummaryDto {
  return {
    roomId: 'rm_group_628',
    roomType: 'GROUP',
    peerUserId: null,
    name: 'Project Alpha',
    avatarUrl: null,
    ownerId: 'usr_alice_01',
    updatedAt: '2026-12-26T10:00:00.000Z',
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
    committedAt: '2026-12-26T10:00:00.000Z',
    ...overrides
  }
}

function makeTimelineItem(
  overrides: Partial<V2TimelineItem> & Pick<V2TimelineItem, 'messageId' | 'senderId' | 'senderType'>
): V2TimelineItem {
  return {
    key: `msg:${overrides.messageId}`,
    roomId: 'rm_group_628',
    clientMessageId: null,
    seq: '10',
    kind: 'TEXT',
    body: { text: overrides.text ?? 'Hello' },
    text: overrides.text ?? 'Hello',
    mentions: [],
    inReplyTo: null,
    committedAt: '2026-12-26T10:00:00.000Z',
    createdAtMs: Date.parse('2026-12-26T10:00:00.000Z'),
    isSelf: false,
    status: 'SENT',
    errorCode: null,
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

describe('v2 #628 Bot & Human card mentions with @me highlight and run.progress terminal convergence', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetV2CoreContextForTest()
  })

  describe('Group 1: V2ChatPane Bot & Human card mentions and @me highlight', () => {
    it('renders Bot card mentions between inReplyTo quote and V2MessageBody, and highlights @me consistently on both Bot and Human cards', () => {
      const timeline: V2TimelineItem[] = [
        makeTimelineItem({
          messageId: 'msg_trigger_1',
          seq: '10',
          senderId: 'usr_alice_01',
          senderType: 'HUMAN',
          isSelf: true,
          text: 'Please summarize and notify the team'
        }),
        makeTimelineItem({
          messageId: 'msg_bot_1',
          seq: '11',
          senderId: 'bot_alpha',
          senderType: 'BOT',
          inReplyTo: 'msg_trigger_1',
          mentions: ['usr_alice_01', 'usr_bob_02', 'bot_beta', 'usr_alice_01'],
          text: 'Report uploaded for review'
        }),
        makeTimelineItem({
          messageId: 'msg_human_1',
          seq: '12',
          senderId: 'usr_bob_02',
          senderType: 'HUMAN',
          inReplyTo: 'msg_bot_1',
          mentions: ['usr_alice_01', 'bot_alpha'],
          text: 'Confirmed, thanks!'
        })
      ]

      const wrapper = mount(V2ChatPane, {
        props: {
          room: makeRoomView(),
          timeline,
          hasMore: false,
          loadingHistory: false,
          currentUserId: 'usr_alice_01',
          usersById: {
            usr_alice_01: {
              id: 'usr_alice_01',
              username: 'alice',
              displayName: 'Alice',
              avatarUrl: null,
              accountType: 'HUMAN'
            },
            usr_bob_02: {
              id: 'usr_bob_02',
              username: 'bob',
              displayName: 'Bob',
              avatarUrl: null,
              accountType: 'HUMAN'
            },
            bot_alpha: {
              id: 'bot_alpha',
              username: 'bot_alpha',
              displayName: 'Alpha Bot',
              avatarUrl: null,
              accountType: 'BOT'
            },
            bot_beta: {
              id: 'bot_beta',
              username: 'bot_beta',
              displayName: 'Beta Bot',
              avatarUrl: null,
              accountType: 'BOT'
            }
          }
        }
      })

      // Bot card: mentions block sits strictly between inReplyTo quote block and V2MessageBody
      const botCard = wrapper.get('[data-testid="v2-ai-card-msg_bot_1"]')
      const botQuote = botCard.get('[data-testid="v2-msg-quote-msg_bot_1"]')
      const botMentions = botCard.get('[data-testid="v2-msg-mentions-msg_bot_1"]')
      const botBody = botCard.get('[data-testid="v2-msg-bot-markdown-msg_bot_1"]')

      expect(
        Boolean(botQuote.element.compareDocumentPosition(botMentions.element) & Node.DOCUMENT_POSITION_FOLLOWING)
      ).toBe(true)
      expect(
        Boolean(botMentions.element.compareDocumentPosition(botBody.element) & Node.DOCUMENT_POSITION_FOLLOWING)
      ).toBe(true)

      // Bot card dedupes mentions and highlights only @me (usr_alice_01)
      const botMentionPills = botMentions.findAll('span')
      expect(botMentionPills).toHaveLength(3)

      const botMePill = botCard.get('[data-testid="v2-msg-mention-msg_bot_1-usr_alice_01"]')
      expect(botMePill.text()).toBe('@Alice')
      expect(botMePill.attributes('data-mention-self')).toBe('true')
      expect(botMePill.classes()).toContain('bg-v2-warn-bg')
      expect(botMePill.classes()).toContain('text-v2-warn')
      expect(botMePill.classes()).toContain('border-v2-warn-border')

      const botOtherHumanPill = botCard.get('[data-testid="v2-msg-mention-msg_bot_1-usr_bob_02"]')
      expect(botOtherHumanPill.text()).toBe('@Bob')
      expect(botOtherHumanPill.attributes('data-mention-self')).toBeUndefined()
      expect(botOtherHumanPill.classes()).toContain('bg-v2-active')
      expect(botOtherHumanPill.classes()).toContain('text-v2-ai-ink')

      const botOtherBotPill = botCard.get('[data-testid="v2-msg-mention-msg_bot_1-bot_beta"]')
      expect(botOtherBotPill.text()).toBe('@Beta Bot')
      expect(botOtherBotPill.attributes('data-mention-self')).toBeUndefined()
      expect(botOtherBotPill.classes()).toContain('bg-v2-active')

      // Human card uses the exact same helper & @me highlight styling
      const humanBubble = wrapper.get('[data-testid="v2-msg-bubble-msg_human_1"]')
      const humanMentions = humanBubble.get('[data-testid="v2-msg-mentions-msg_human_1"]')
      expect(humanMentions.findAll('span')).toHaveLength(2)

      const humanMePill = humanBubble.get('[data-testid="v2-msg-mention-msg_human_1-usr_alice_01"]')
      expect(humanMePill.text()).toBe('@Alice')
      expect(humanMePill.attributes('data-mention-self')).toBe('true')
      expect(humanMePill.classes()).toContain('bg-v2-warn-bg')
      expect(humanMePill.classes()).toContain('text-v2-warn')
      expect(humanMePill.classes()).toContain('border-v2-warn-border')

      const humanBotPill = humanBubble.get('[data-testid="v2-msg-mention-msg_human_1-bot_alpha"]')
      expect(humanBotPill.text()).toBe('@Alpha Bot')
      expect(humanBotPill.attributes('data-mention-self')).toBeUndefined()
      expect(humanBotPill.classes()).toContain('bg-v2-active')
      expect(humanBotPill.classes()).toContain('text-v2-ai-ink')

      wrapper.unmount()
    })

    it('falls back to @我 when currentUserId has no profile entry and omits mentions container when empty', () => {
      const timeline: V2TimelineItem[] = [
        makeTimelineItem({
          messageId: 'msg_bot_fallback',
          seq: '13',
          senderId: 'bot_alpha',
          senderType: 'BOT',
          mentions: ['usr_alice_01'],
          text: 'Ping self without profile'
        }),
        makeTimelineItem({
          messageId: 'msg_bot_no_mentions',
          seq: '14',
          senderId: 'bot_alpha',
          senderType: 'BOT',
          mentions: [],
          text: 'No mentions'
        })
      ]

      const wrapper = mount(V2ChatPane, {
        props: {
          room: makeRoomView(),
          timeline,
          hasMore: false,
          loadingHistory: false,
          currentUserId: 'usr_alice_01'
        }
      })

      const selfPill = wrapper.get('[data-testid="v2-msg-mention-msg_bot_fallback-usr_alice_01"]')
      expect(selfPill.text()).toBe('@我')
      expect(selfPill.attributes('data-mention-self')).toBe('true')
      expect(wrapper.find('[data-testid="v2-msg-mentions-msg_bot_no_mentions"]').exists()).toBe(false)

      wrapper.unmount()
    })
  })

  describe('Group 2: bot.ts & chat.ts run.progress lifecycle convergence onto terminal events & doneVersionByRoom', () => {
    it('does not clear or block run.progress when proactive Bot chat.message arrives (inReplyTo null or triggerMessageId)', async () => {
      const { platform, chatStore, botStore } = await setupLoggedInAlice()

      // Active run emits initial progress
      platform.controls.simulateIncomingFrame({
        v: 2,
        type: 'chat.run.progress',
        payload: {
          roomId: 'rm_group_628',
          triggerMessageId: 'msg_trigger_628',
          botId: 'bot_alpha',
          chunkSeq: 1,
          text: 'Step 1: preparing report'
        }
      })
      expect(botStore.getRunProgressForRoom('rm_group_628')).toHaveLength(1)

      // 1) Proactive Bot message with inReplyTo: null via WS does NOT clear or block progress
      platform.controls.simulateIncomingFrame({
        v: 2,
        type: 'chat.message',
        payload: {
          roomId: 'rm_group_628',
          memberEpoch: '1',
          message: makeServerMessage('rm_group_628', 11, 'bot_alpha', 'Proactive file share', {
            messageId: 'msg_proactive_null',
            inReplyTo: null
          })
        }
      })
      await flushPromises()
      expect(botStore.getRunProgressForRoom('rm_group_628')).toHaveLength(1)

      platform.controls.simulateIncomingFrame({
        v: 2,
        type: 'chat.run.progress',
        payload: {
          roomId: 'rm_group_628',
          triggerMessageId: 'msg_trigger_628',
          botId: 'bot_alpha',
          chunkSeq: 2,
          text: 'Step 2: still working after inReplyTo:null message'
        }
      })
      expect(botStore.getRunProgressForRoom('rm_group_628')[0]).toMatchObject({
        chunkSeq: 2,
        text: 'Step 2: still working after inReplyTo:null message'
      })

      // 2) Proactive Bot message with inReplyTo: triggerMessageId via WS does NOT clear or block progress
      platform.controls.simulateIncomingFrame({
        v: 2,
        type: 'chat.message',
        payload: {
          roomId: 'rm_group_628',
          memberEpoch: '1',
          message: makeServerMessage('rm_group_628', 12, 'bot_alpha', 'Proactive reply bound to trigger', {
            messageId: 'msg_proactive_bound',
            inReplyTo: 'msg_trigger_628'
          })
        }
      })
      await flushPromises()
      expect(botStore.getRunProgressForRoom('rm_group_628')).toHaveLength(1)

      platform.controls.simulateIncomingFrame({
        v: 2,
        type: 'chat.run.progress',
        payload: {
          roomId: 'rm_group_628',
          triggerMessageId: 'msg_trigger_628',
          botId: 'bot_alpha',
          chunkSeq: 3,
          text: 'Step 3: still working after inReplyTo:triggerMessageId message'
        }
      })
      expect(botStore.getRunProgressForRoom('rm_group_628')[0]).toMatchObject({
        chunkSeq: 3,
        text: 'Step 3: still working after inReplyTo:triggerMessageId message'
      })

      // 3) History page reload containing those Bot messages also does NOT clear or block progress
      platform.controls.setHttpHandler(async (req) => {
        if (req.method === 'GET' && req.path === '/api/v2/rooms/rm_group_628/messages') {
          return {
            roomId: 'rm_group_628',
            memberEpoch: '1',
            membershipVersion: '1',
            roomLastSeq: '12',
            readSeq: '10',
            messages: [
              makeServerMessage('rm_group_628', 11, 'bot_alpha', 'Proactive file share', {
                messageId: 'msg_proactive_null',
                inReplyTo: null
              }),
              makeServerMessage('rm_group_628', 12, 'bot_alpha', 'Proactive reply bound to trigger', {
                messageId: 'msg_proactive_bound',
                inReplyTo: 'msg_trigger_628'
              })
            ],
            activeRuns: [],
            hasMore: false,
            historyStartSeq: null
          } satisfies RoomMessagesPageDto
        }
        return {}
      })
      await chatStore.loadRoomMessagesPage('rm_group_628', { limit: 50 })
      expect(botStore.getRunProgressForRoom('rm_group_628')).toHaveLength(1)

      platform.controls.simulateIncomingFrame({
        v: 2,
        type: 'chat.run.progress',
        payload: {
          roomId: 'rm_group_628',
          triggerMessageId: 'msg_trigger_628',
          botId: 'bot_alpha',
          chunkSeq: 4,
          text: 'Step 4: still active after history reload'
        }
      })
      expect(botStore.getRunProgressForRoom('rm_group_628')[0]).toMatchObject({
        chunkSeq: 4,
        text: 'Step 4: still active after history reload'
      })
    })

    it('clears run.progress and blocks late out-of-order frames via doneVersionByRoom on triggerer chat.task.updated(NO_REPLY)', async () => {
      const { platform, botStore } = await setupLoggedInAlice()

      platform.controls.simulateIncomingFrame({
        v: 2,
        type: 'chat.run.progress',
        payload: {
          roomId: 'rm_group_628',
          triggerMessageId: 'msg_no_reply_1',
          botId: 'bot_alpha',
          chunkSeq: 1,
          text: 'Sent attachment via tool, finishing silently...'
        }
      })
      expect(botStore.getRunProgressForRoom('rm_group_628')).toHaveLength(1)

      // Trigger user receives chat.task.updated(NO_REPLY) WITHOUT chat.run.status(DONE)
      platform.controls.simulateIncomingFrame({
        v: 2,
        type: 'chat.task.updated',
        payload: {
          roomId: 'rm_group_628',
          memberEpoch: '1',
          messageId: 'msg_no_reply_1',
          task: {
            deliveryId: 'dlv_nr_1',
            messageId: 'msg_no_reply_1',
            targetBotId: 'bot_alpha',
            state: 'NO_REPLY',
            version: '3'
          }
        }
      })
      expect(botStore.getRunProgressForRoom('rm_group_628')).toHaveLength(0)

      // Late out-of-order progress MUST NOT resurrect bubble
      platform.controls.simulateIncomingFrame({
        v: 2,
        type: 'chat.run.progress',
        payload: {
          roomId: 'rm_group_628',
          triggerMessageId: 'msg_no_reply_1',
          botId: 'bot_alpha',
          chunkSeq: 2,
          text: 'Late chunk after NO_REPLY'
        }
      })
      expect(botStore.getRunProgressForRoom('rm_group_628')).toHaveLength(0)

      // Edge case: NO_REPLY arriving with empty version still records into doneVersionByRoom and blocks late frames
      platform.controls.simulateIncomingFrame({
        v: 2,
        type: 'chat.run.progress',
        payload: {
          roomId: 'rm_group_628',
          triggerMessageId: 'msg_no_reply_empty_ver',
          botId: 'bot_alpha',
          chunkSeq: 1,
          text: 'Working...'
        }
      })
      platform.controls.simulateIncomingFrame({
        v: 2,
        type: 'chat.task.updated',
        payload: {
          roomId: 'rm_group_628',
          memberEpoch: '1',
          messageId: 'msg_no_reply_empty_ver',
          task: {
            deliveryId: 'dlv_nr_2',
            messageId: 'msg_no_reply_empty_ver',
            targetBotId: 'bot_alpha',
            state: 'NO_REPLY',
            version: ''
          }
        }
      })
      expect(botStore.getRunProgressForRoom('rm_group_628')).toHaveLength(0)
      // Even if task entry is absent, doneVersionByRoom blocks resurrection
      delete botStore.tasksByRoom.rm_group_628['msg_no_reply_empty_ver::bot_alpha']
      platform.controls.simulateIncomingFrame({
        v: 2,
        type: 'chat.run.progress',
        payload: {
          roomId: 'rm_group_628',
          triggerMessageId: 'msg_no_reply_empty_ver',
          botId: 'bot_alpha',
          chunkSeq: 2,
          text: 'Late chunk blocked solely by doneVersionByRoom'
        }
      })
      expect(botStore.getRunProgressForRoom('rm_group_628')).toHaveLength(0)
    })

    it('clears run.progress and blocks late frames via doneVersionByRoom on bystander chat.run.status(DONE)', async () => {
      const { platform, botStore } = await setupLoggedInAlice()

      // Bystander has no private tasksByRoom entry
      expect(botStore.tasksByRoom.rm_group_628).toBeUndefined()

      platform.controls.simulateIncomingFrame({
        v: 2,
        type: 'chat.run.progress',
        payload: {
          roomId: 'rm_group_628',
          triggerMessageId: 'msg_bystander_1',
          botId: 'bot_beta',
          chunkSeq: 1,
          text: 'Bystander visible progress'
        }
      })
      expect(botStore.getRunProgressForRoom('rm_group_628')).toHaveLength(1)

      platform.controls.simulateIncomingFrame({
        v: 2,
        type: 'chat.run.status',
        payload: {
          roomId: 'rm_group_628',
          memberEpoch: '1',
          messageId: 'msg_bystander_1',
          targetBotId: 'bot_beta',
          state: 'DONE',
          version: '4'
        }
      })
      expect(botStore.getRunProgressForRoom('rm_group_628')).toHaveLength(0)

      platform.controls.simulateIncomingFrame({
        v: 2,
        type: 'chat.run.progress',
        payload: {
          roomId: 'rm_group_628',
          triggerMessageId: 'msg_bystander_1',
          botId: 'bot_beta',
          chunkSeq: 2,
          text: 'Late chunk after DONE'
        }
      })
      expect(botStore.getRunProgressForRoom('rm_group_628')).toHaveLength(0)
    })

    it('clears run.progress and blocks late frames via doneVersionByRoom on cancelBotTask', async () => {
      const { platform, botStore } = await setupLoggedInAlice()

      platform.controls.simulateIncomingFrame({
        v: 2,
        type: 'chat.run.progress',
        payload: {
          roomId: 'rm_group_628',
          triggerMessageId: 'msg_cancel_1',
          botId: 'bot_alpha',
          chunkSeq: 1,
          text: 'Running before cancel'
        }
      })
      expect(botStore.getRunProgressForRoom('rm_group_628')).toHaveLength(1)

      platform.controls.setHttpHandler(async (req) => {
        if (
          req.method === 'POST' &&
          req.path === '/api/v2/rooms/rm_group_628/messages/msg_cancel_1/bot-tasks/bot_alpha/cancel'
        ) {
          return {
            roomId: 'rm_group_628',
            messageId: 'msg_cancel_1',
            targetBotId: 'bot_alpha',
            state: 'CANCELLED',
            stateVersion: 5,
            cancelled: true
          } satisfies CancelBotTaskResponseDto
        }
        return {}
      })

      // Non-triggerer Bot owner has no tasksByRoom entry -> relies solely on doneVersionByRoom
      await botStore.cancelBotTask('rm_group_628', 'msg_cancel_1', 'bot_alpha')
      expect(botStore.getRunProgressForRoom('rm_group_628')).toHaveLength(0)
      expect(botStore.tasksByRoom.rm_group_628).toBeUndefined()

      platform.controls.simulateIncomingFrame({
        v: 2,
        type: 'chat.run.progress',
        payload: {
          roomId: 'rm_group_628',
          triggerMessageId: 'msg_cancel_1',
          botId: 'bot_alpha',
          chunkSeq: 2,
          text: 'Late chunk after cancelBotTask'
        }
      })
      expect(botStore.getRunProgressForRoom('rm_group_628')).toHaveLength(0)
    })
  })
})
