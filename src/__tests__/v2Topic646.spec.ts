import { readdirSync, readFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, watch } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import {
  makeBotDetail,
  makeHostSummary,
  makeLocalMessage,
  makePublicUser,
  makeRoomMember,
  makeRoomSummary,
  makeRoomView,
  makeServerMessage,
  makeTaskEntry,
  makeTimelineItem
} from '@/__tests__/helpers/v2Fixtures'
import V2ChatPane from '@/components/V2ChatPane.vue'
import V2RoomList from '@/components/V2RoomList.vue'
import V2RoomRightRail from '@/components/V2RoomRightRail.vue'
import V2TopicCreateModal from '@/components/V2TopicCreateModal.vue'
import { resetV2CoreContextForTest } from '@/core/context'
import { useV2BotStore } from '@/core/stores/bot'
import { useV2BotAdminStore } from '@/core/stores/botAdmin'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2SessionStore } from '@/core/stores/session'
import type { RoomMemberDto, TopicBotWorkspaceItemDto, V2TopicSummary } from '@/core/types'
import { createPlatformContainer } from '@/platform'
import { V2HttpError } from '@/platform/contracts/http'
import V2DesktopShellView from '@/views/V2DesktopShellView.vue'
import V2MobileShellView from '@/views/V2MobileShellView.vue'

const STORES_DIR = resolve(process.cwd(), 'src/core/stores')
const ROOM_SCOPE_FILE = resolve(process.cwd(), 'src/core/roomScope.ts')

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function extractStoreImportTargets(filePath: string): string[] {
  const raw = stripComments(readFileSync(filePath, 'utf8'))
  const targets = new Set<string>()
  const re = /\b(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g
  for (const match of raw.matchAll(re)) {
    const spec = match[1]
    if (!spec) continue
    if (spec.startsWith('@/core/stores/')) {
      targets.add(spec.slice('@/core/stores/'.length).replace(/\.ts$/, ''))
    } else if (filePath.startsWith(STORES_DIR) && spec.startsWith('./')) {
      targets.add(spec.slice('./'.length).replace(/\.ts$/, ''))
    }
  }
  return Array.from(targets).sort()
}

function findCyclesThreeColorDfs(graph: Map<string, string[]>): string[][] {
  const color = new Map<string, 0 | 1 | 2>()
  const stack: string[] = []
  const cycles: string[][] = []

  const visit = (node: string) => {
    color.set(node, 1)
    stack.push(node)
    for (const next of graph.get(node) ?? []) {
      if (!graph.has(next)) continue
      const state = color.get(next) ?? 0
      if (state === 1) {
        const idx = stack.indexOf(next)
        cycles.push([...stack.slice(idx), next])
      } else if (state === 0) {
        visit(next)
      }
    }
    stack.pop()
    color.set(node, 2)
  }

  for (const node of Array.from(graph.keys()).sort()) {
    if ((color.get(node) ?? 0) === 0) {
      visit(node)
    }
  }
  return cycles
}

function makeTopicSummary(overrides: Partial<V2TopicSummary> = {}): V2TopicSummary {
  return {
    topicId: 'top_1',
    parentRoomId: 'grp_1',
    parentRoomType: 'GROUP',
    name: '架构联调·接口方案',
    creatorId: 'usr_alice_01',
    joined: true,
    roomLastSeq: '5',
    readSeq: '5',
    lastMentionSeq: '0',
    hasUnreadMention: false,
    updatedAt: '2026-12-30T10:30:00.000Z',
    createdAt: '2026-12-30T10:00:00.000Z',
    ...overrides
  }
}

function dispatchTouchPointerEvent(
  target: Element,
  type: 'pointerdown' | 'pointerup',
  init: { clientX?: number; clientY?: number; pointerId?: number } = {}
) {
  const event = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent
  Object.defineProperty(event, 'pointerType', { value: 'touch', configurable: true })
  Object.defineProperty(event, 'clientX', { value: init.clientX ?? 40, configurable: true })
  Object.defineProperty(event, 'clientY', { value: init.clientY ?? 40, configurable: true })
  Object.defineProperty(event, 'pointerId', { value: init.pointerId ?? 1, configurable: true })
  target.dispatchEvent(event)
  return event
}

describe('v2/#646 Topic frontend & unified 7-day history adaptation', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetV2CoreContextForTest()
    if (typeof localStorage !== 'undefined') localStorage.clear()
    if (typeof sessionStorage !== 'undefined') sessionStorage.clear()
  })

  afterEach(() => {
    vi.useRealTimers()
    useV2BotStore().stopRoomTaskPolling()
    useV2SessionStore().resetForTest()
    resetV2CoreContextForTest()
    vi.restoreAllMocks()
  })

  // =========================================================================
  // Group 1: 5-layer Store DAG zero-cycle guard + chat.ts dual-perspective,
  //          topic CRUD, auto-return on delete/leave & parent dissolve cascade
  // =========================================================================
  describe('Group 1: Store DAG guard, dual-perspective switching, topic CRUD & parent dissolve cascade', () => {
    it('enforces 0 store imports in topicActions & roomScope and 0 cycles across src/core/stores/*.ts', () => {
      const storeFiles = readdirSync(STORES_DIR)
        .filter((f) => f.endsWith('.ts'))
        .sort()
      const graph = new Map<string, string[]>()
      for (const file of storeFiles) {
        graph.set(basename(file, '.ts'), extractStoreImportTargets(resolve(STORES_DIR, file)))
      }

      expect(findCyclesThreeColorDfs(graph)).toEqual([])
      expect(graph.get('topicActions')).toEqual([])
      expect(extractStoreImportTargets(ROOM_SCOPE_FILE)).toEqual([])
      expect(graph.get('chat')).toContain('topicActions')
      for (const forbidden of ['botRuntime', 'bot', 'session']) {
        expect(graph.get('chat')).not.toContain(forbidden)
      }
    })

    it('maintains activeParentRoomId vs activeRoomId dual perspective, executes topic CRUD, auto-returns on delete/leave, and cascades eviction on parent dissolve', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const chatStore = useV2ChatStore()
      sessionStore.bindPlatform(platform)

      const grp = makeRoomSummary({
        roomId: 'grp_646',
        roomType: 'GROUP',
        name: '研发协作群',
        ownerId: 'usr_alice_01',
        myRole: 'OWNER',
        roomLastSeq: '10',
        readSeq: '10'
      })
      const topicsDb: V2TopicSummary[] = [
        makeTopicSummary({
          topicId: 'top_alpha',
          parentRoomId: 'grp_646',
          name: '接口方案',
          updatedAt: '2026-12-30T10:30:00.000Z'
        }),
        makeTopicSummary({
          topicId: 'top_beta',
          parentRoomId: 'grp_646',
          name: '发布清单',
          updatedAt: '2026-12-30T10:20:00.000Z'
        })
      ]

      platform.mockControls!.setHttpHandler((req) => {
        if (req.method === 'GET' && req.path === '/api/v2/rooms') {
          return { items: [grp], nextCursor: null, botMode: 'ALL' }
        }
        if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_646/topics') {
          return { parentRoomId: 'grp_646', items: [...topicsDb] }
        }
        if (req.method === 'POST' && req.path === '/api/v2/rooms/grp_646/topics') {
          const body = req.body as { name: string }
          const created = makeTopicSummary({
            topicId: 'top_created',
            parentRoomId: 'grp_646',
            name: body.name,
            roomLastSeq: '0',
            readSeq: '0',
            updatedAt: '2026-12-30T11:00:00.000Z'
          })
          topicsDb.unshift(created)
          return { topic: created }
        }
        if (req.method === 'PATCH' && req.path === '/api/v2/topics/top_created') {
          const body = req.body as { name: string }
          const target = topicsDb.find((t) => t.topicId === 'top_created')!
          target.name = body.name
          target.updatedAt = '2026-12-30T11:05:00.000Z'
          return { topicId: 'top_created', parentRoomId: 'grp_646', name: body.name, updatedAt: target.updatedAt }
        }
        if (req.method === 'DELETE' && req.path === '/api/v2/topics/top_created/members/me') {
          const target = topicsDb.find((t) => t.topicId === 'top_created')!
          target.joined = false
          return { topicId: 'top_created', parentRoomId: 'grp_646', active: false }
        }
        if (req.method === 'DELETE' && req.path === '/api/v2/topics/top_alpha') {
          const idx = topicsDb.findIndex((t) => t.topicId === 'top_alpha')
          if (idx >= 0) topicsDb.splice(idx, 1)
          return { topicId: 'top_alpha', parentRoomId: 'grp_646', dissolved: true }
        }
        if (req.method === 'GET' && req.path.endsWith('/messages')) {
          const rid = req.path.split('/')[4]
          return {
            roomId: rid,
            memberEpoch: '1',
            membershipVersion: '1',
            roomLastSeq: '1',
            readSeq: '1',
            messages: [
              makeServerMessage({
                messageId: `m_${rid}_1`,
                seq: '1',
                senderId: 'usr_bob_02',
                body: { text: `msg-${rid}` }
              })
            ],
            activeRuns: [],
            hasMore: false
          }
        }
        if (req.method === 'GET' && req.path.endsWith('/members')) {
          return { roomId: req.path.split('/')[4], membershipVersion: '1', items: [], nextCursor: null }
        }
        return { items: [], nextCursor: null, users: {} }
      })

      const sess = await sessionStore.login({ username: 'alice', password: 'password123' })
      await chatStore.syncRooms()
      await chatStore.selectRoom('grp_646')
      await flushPromises()

      // Main room selected: dual perspective points to parent room, topics loaded & sorted
      expect(chatStore.activeParentRoomId).toBe('grp_646')
      expect(chatStore.activeRoomId).toBe('grp_646')
      expect(chatStore.topicsByParentRoom.grp_646?.map((t) => t.topicId)).toEqual(['top_alpha', 'top_beta'])

      // Create topic -> enters topic while keeping activeParentRoomId on grp_646; sortedRooms never lists TOPIC
      await chatStore.createTopic('grp_646', { name: '新专题讨论' })
      expect(chatStore.activeParentRoomId).toBe('grp_646')
      expect(chatStore.activeRoomId).toBe('top_created')
      expect(chatStore.activeTopic?.name).toBe('新专题讨论')
      expect(chatStore.sortedRooms.map((r) => r.roomId)).toEqual(['grp_646'])

      // Rename active topic -> reflects in both topicsByParentRoom and roomsById
      await chatStore.renameTopic('top_created', '新专题讨论-定稿')
      expect(chatStore.activeTopic?.name).toBe('新专题讨论-定稿')
      expect(chatStore.roomsById.top_created?.name).toBe('新专题讨论-定稿')

      // Leave active topic -> evicts topic local state & returns to parent room with notice
      await chatStore.leaveTopic('top_created')
      expect(chatStore.roomsById.top_created).toBeUndefined()
      expect(chatStore.activeParentRoomId).toBe('grp_646')
      expect(chatStore.activeRoomId).toBe('grp_646')
      expect(chatStore.topicNotice).toContain('主对话')

      // Switch to top_alpha and delete it -> evicts top_alpha & returns to parent room
      await chatStore.selectTopic('grp_646', 'top_alpha')
      expect(chatStore.activeRoomId).toBe('top_alpha')
      await chatStore.deleteTopic('top_alpha')
      expect(chatStore.roomsById.top_alpha).toBeUndefined()
      expect(chatStore.activeRoomId).toBe('grp_646')
      expect(chatStore.topicsByParentRoom.grp_646?.some((t) => t.topicId === 'top_alpha')).toBe(false)

      // Open top_beta so it is cached locally, then dissolve parent group via WS ROOM_DISSOLVED -> cascades cleanup
      await chatStore.selectTopic('grp_646', 'top_beta')
      expect(chatStore.roomsById.top_beta).toBeDefined()
      expect(
        (await platform.storage.listRoomMessages({ roomId: 'top_beta', limit: 10 }, sess.sessionEpoch)).length
      ).toBe(1)

      await chatStore.handleRoomsChanged({ roomId: 'grp_646', reason: 'ROOM_DISSOLVED' }, sess.sessionEpoch)
      expect(chatStore.roomsById.grp_646).toBeUndefined()
      expect(chatStore.roomsById.top_beta).toBeUndefined()
      expect(chatStore.topicsByParentRoom.grp_646).toBeUndefined()
      expect(chatStore.activeParentRoomId).toBeNull()
      expect(chatStore.activeRoomId).toBeNull()
      expect(await platform.storage.listRoomMessages({ roomId: 'top_beta', limit: 10 }, sess.sessionEpoch)).toEqual([])
    })
  })

  // =========================================================================
  // Group 2: Topic @me live mention + parent room hint + read-position clear
  //          + zero red dot for ordinary messages + unified 7d history & local 7d+ cache protection
  // =========================================================================
  describe('Group 2: Topic @me notifications, zero normal red dot & unified 7-day local history protection', () => {
    it('lights up topic & parent @ hint on WS mention, clears on read-position/chat.read.updated, keeps 0 unread for ordinary topic messages, and protects local >7d history from joinAfterSeq', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const chatStore = useV2ChatStore()
      sessionStore.bindPlatform(platform)

      const grp = makeRoomSummary({
        roomId: 'grp_mention',
        roomType: 'GROUP',
        name: '产品设计群',
        roomLastSeq: '20',
        readSeq: '20',
        joinAfterSeq: '10',
        hasTopicUnreadMention: false
      })
      const topic = makeTopicSummary({
        topicId: 'top_mention',
        parentRoomId: 'grp_mention',
        name: '设计评审',
        roomLastSeq: '5',
        readSeq: '5',
        lastMentionSeq: '0',
        hasUnreadMention: false
      })

      platform.mockControls!.setHttpHandler((req) => {
        if (req.method === 'GET' && req.path === '/api/v2/rooms') {
          return { items: [grp], nextCursor: null, botMode: 'ALL' }
        }
        if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_mention/topics') {
          return { parentRoomId: 'grp_mention', items: [topic] }
        }
        if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_mention/messages') {
          // 服务端 7 天冷读边界返回 hasMore: false, historyStartSeq: null, 仅返回近 7 天内的 seq 15..20
          return {
            roomId: 'grp_mention',
            memberEpoch: '1',
            membershipVersion: '1',
            joinAfterSeq: '10',
            roomLastSeq: '20',
            readSeq: '20',
            messages: req.query?.beforeSeq
              ? []
              : [
                  makeServerMessage({
                    messageId: 'm_grp_20',
                    seq: '20',
                    senderId: 'usr_bob_02',
                    body: { text: 'recent-20' }
                  })
                ],
            activeRuns: [],
            hasMore: false,
            historyStartSeq: null
          }
        }
        if (req.method === 'GET' && req.path === '/api/v2/rooms/top_mention/messages') {
          return {
            roomId: 'top_mention',
            memberEpoch: '1',
            membershipVersion: '1',
            roomLastSeq: '7',
            readSeq: '5',
            messages: [
              makeServerMessage({
                messageId: 'm_top_6',
                seq: '6',
                senderId: 'usr_bob_02',
                body: { text: '普通话题消息' }
              }),
              makeServerMessage({
                messageId: 'm_top_7',
                seq: '7',
                senderId: 'usr_bob_02',
                body: { text: '@Alice 请确认弹窗间距' },
                mentions: ['usr_alice_01']
              })
            ],
            activeRuns: [],
            hasMore: false,
            historyStartSeq: null
          }
        }
        if (req.method === 'PUT' && req.path === '/api/v2/rooms/top_mention/read-position') {
          const body = req.body as { throughSeq: string }
          return { roomId: 'top_mention', readSeq: body.throughSeq }
        }
        if (req.method === 'GET' && req.path.endsWith('/members')) {
          return { roomId: req.path.split('/')[4], membershipVersion: '1', items: [], nextCursor: null }
        }
        return { items: [], nextCursor: null, users: {} }
      })

      const sess = await sessionStore.login({ username: 'alice', password: 'password123' })
      const epoch = sess.sessionEpoch

      // 预置老设备本地缓存的 7 天前历史（seq 1..5，小于旧 joinAfterSeq=10）
      await platform.storage.upsertMessages(
        [
          makeLocalMessage({
            roomId: 'grp_mention',
            messageId: 'm_old_1',
            seq: '1',
            senderId: 'usr_bob_02',
            bodyJson: JSON.stringify({ text: 'old-cached-1' })
          }),
          makeLocalMessage({
            roomId: 'grp_mention',
            messageId: 'm_old_5',
            seq: '5',
            senderId: 'usr_bob_02',
            bodyJson: JSON.stringify({ text: 'old-cached-5' })
          })
        ],
        epoch
      )

      await chatStore.syncRooms()
      await chatStore.loadTopics('grp_mention')

      // 1) 收到话题普通消息 -> 零未读红点、零父房 @ 轻提示
      await chatStore.handleIncomingMessage(
        {
          roomId: 'top_mention',
          parentRoomId: 'grp_mention',
          memberEpoch: '1',
          message: makeServerMessage({
            messageId: 'm_top_6',
            seq: '6',
            senderId: 'usr_bob_02',
            body: { text: '普通话题消息' },
            mentions: []
          })
        },
        epoch
      )
      expect(chatStore.topicsByParentRoom.grp_mention?.[0].hasUnreadMention).toBe(false)
      expect(chatStore.sortedRooms.find((r) => r.roomId === 'grp_mention')?.hasTopicUnreadMention).toBe(false)
      expect(chatStore.sortedRooms.find((r) => r.roomId === 'grp_mention')?.unreadCount).toBe(0)

      // 2) 收到带 @我 的话题消息 -> 实时点亮话题 hasUnreadMention 与父房轻提示
      await chatStore.handleIncomingMessage(
        {
          roomId: 'top_mention',
          parentRoomId: 'grp_mention',
          memberEpoch: '1',
          message: makeServerMessage({
            messageId: 'm_top_7',
            seq: '7',
            senderId: 'usr_bob_02',
            body: { text: '@Alice 请确认弹窗间距' },
            mentions: ['usr_alice_01']
          })
        },
        epoch
      )
      expect(chatStore.topicsByParentRoom.grp_mention?.[0].hasUnreadMention).toBe(true)
      expect(chatStore.sortedRooms.find((r) => r.roomId === 'grp_mention')?.hasTopicUnreadMention).toBe(true)

      // V2RoomList 渲染父房 @ 轻提示且无普通未读红点
      const listWrapper = mount(V2RoomList, {
        props: {
          rooms: chatStore.sortedRooms,
          activeRoomId: null,
          loading: false
        }
      })
      expect(listWrapper.find('[data-testid="v2-room-topic-mention-grp_mention"]').exists()).toBe(true)
      expect(listWrapper.find('[data-testid="v2-room-unread-grp_mention"]').exists()).toBe(false)
      listWrapper.unmount()

      // 3) 点进话题并推进 read-position -> 消红点与父房轻提示
      await chatStore.selectTopic('grp_mention', 'top_mention')
      await chatStore.markRoomRead('top_mention')
      expect(chatStore.topicsByParentRoom.grp_mention?.[0].hasUnreadMention).toBe(false)
      expect(chatStore.sortedRooms.find((r) => r.roomId === 'grp_mention')?.hasTopicUnreadMention).toBe(false)

      // 再次收到 @我，再通过多端 chat.read.updated 自动清零
      await chatStore.handleIncomingMessage(
        {
          roomId: 'top_mention',
          parentRoomId: 'grp_mention',
          memberEpoch: '1',
          message: makeServerMessage({
            messageId: 'm_top_8',
            seq: '8',
            senderId: 'usr_bob_02',
            body: { text: '@Alice 再看一眼' },
            mentions: ['usr_alice_01']
          })
        },
        epoch
      )
      expect(chatStore.topicsByParentRoom.grp_mention?.[0].hasUnreadMention).toBe(true)
      await chatStore.handleReadUpdated({ roomId: 'top_mention', memberEpoch: '1', readSeq: '8' }, epoch)
      expect(chatStore.topicsByParentRoom.grp_mention?.[0].hasUnreadMention).toBe(false)
      expect(chatStore.sortedRooms.find((r) => r.roomId === 'grp_mention')?.hasTopicUnreadMention).toBe(false)

      // 4) 统一 7 天历史与老设备本地 7 天前缓存保护：旧 joinAfterSeq=10 不得删除或过滤本地 seq 1/5
      await chatStore.selectRoom('grp_mention')
      expect(chatStore.activeTimeline.map((m) => m.seq)).toEqual(['1', '5', '20'])
      const storedMsgs = await platform.storage.listRoomMessages({ roomId: 'grp_mention', limit: 50 }, epoch)
      expect(storedMsgs.map((m) => m.seq)).toEqual(['1', '5', '20'])

      // V2ChatPane 也不再按 joinAfterSeq 过滤本地历史消息
      const paneWrapper = mount(V2ChatPane, {
        props: {
          room: chatStore.activeRoom,
          timeline: chatStore.activeTimeline,
          hasMore: false,
          loadingHistory: false,
          currentUserId: 'usr_alice_01'
        }
      })
      expect(paneWrapper.find('[data-testid="v2-msg-bubble-m_old_1"]').exists()).toBe(true)
      expect(paneWrapper.find('[data-testid="v2-msg-bubble-m_old_5"]').exists()).toBe(true)
      paneWrapper.unmount()
    })
  })

  // =========================================================================
  // Group 3: Desktop fixed 4-column shell, group dual-tab vs direct single-column,
  //          unjoined guidance card, owned Bot workspace confirmation & WORKSPACE_UNAVAILABLE
  // =========================================================================
  describe('Group 3: Desktop fixed 4-column shell, unjoined topic guide & owned Bot workspace config', () => {
    it('renders fixed 4-col min-w-[1040px] without collapse toggle, group tabs & unjoined guide, direct Bot workspace confirmation + WORKSPACE_UNAVAILABLE error, and hover copy/reply only', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const chatStore = useV2ChatStore()
      const botAdminStore = useV2BotAdminStore()
      sessionStore.bindPlatform(platform)

      const alice = makePublicUser({ id: 'usr_alice_01', username: 'alice', displayName: 'Alice' })
      const bob = makePublicUser({ id: 'usr_bob_02', username: 'bob', displayName: 'Bob' })
      const myBot = makeBotDetail({ botId: 'bot_my_646', hostId: 'h_646', displayName: '代码助手', enabled: true })
      const otherBotUser = makePublicUser({
        id: 'bot_other_646',
        username: 'other_bot',
        displayName: '他人助手',
        accountType: 'BOT'
      })
      const myBotUser = makePublicUser({
        id: 'bot_my_646',
        username: 'my_bot',
        displayName: '代码助手',
        accountType: 'BOT'
      })

      const groupRoom = makeRoomSummary({
        roomId: 'grp_desk',
        roomType: 'GROUP',
        name: '研发协作群',
        ownerId: alice.id,
        myRole: 'OWNER',
        roomLastSeq: '2',
        readSeq: '2'
      })
      const dmMyBot = makeRoomSummary({
        roomId: 'dm_my_bot',
        roomType: 'DIRECT',
        peerUserId: myBot.botId,
        name: '代码助手',
        ownerId: null,
        roomLastSeq: '2',
        readSeq: '2'
      })
      const dmOtherBot = makeRoomSummary({
        roomId: 'dm_other_bot',
        roomType: 'DIRECT',
        peerUserId: otherBotUser.id,
        name: '他人助手',
        ownerId: null,
        roomLastSeq: '1',
        readSeq: '1'
      })

      const groupTopics: V2TopicSummary[] = [
        makeTopicSummary({
          topicId: 'top_joined',
          parentRoomId: 'grp_desk',
          parentRoomType: 'GROUP',
          name: '架构联调·接口方案',
          joined: true
        }),
        makeTopicSummary({
          topicId: 'top_unjoined',
          parentRoomId: 'grp_desk',
          parentRoomType: 'GROUP',
          name: '移动端适配讨论',
          creatorId: bob.id,
          joined: false
        })
      ]
      const dmMyBotTopics: V2TopicSummary[] = [
        makeTopicSummary({
          topicId: 'top_dm_my_bot',
          parentRoomId: 'dm_my_bot',
          parentRoomType: 'DIRECT',
          name: 'PR #644 需求评审',
          joined: true
        })
      ]
      const dmOtherBotTopics: V2TopicSummary[] = [
        makeTopicSummary({
          topicId: 'top_dm_other_bot',
          parentRoomId: 'dm_other_bot',
          parentRoomType: 'DIRECT',
          name: '他人 Bot 话题',
          joined: true
        })
      ]

      let workspaceState: TopicBotWorkspaceItemDto = {
        botId: myBot.botId,
        customCwd: 'D:\\projects\\old',
        workspaceGeneration: '2',
        hasConversation: true,
        updatedAt: '2026-12-30T10:00:00.000Z'
      }
      const workspacePutCalls: Array<string | null> = []

      platform.mockControls!.setHttpHandler((req) => {
        if (req.method === 'GET' && req.path === '/api/v2/rooms') {
          return { items: [groupRoom, dmMyBot, dmOtherBot], nextCursor: null, botMode: 'ALL' }
        }
        if (req.method === 'GET' && req.path === '/api/v2/hosts') {
          return { items: [makeHostSummary({ hostId: 'h_646' })] }
        }
        if (req.method === 'GET' && req.path === '/api/v2/bots') {
          return { items: [myBot] }
        }
        if (req.method === 'POST' && req.path === '/api/v2/users/batch') {
          return { users: { [myBotUser.id]: myBotUser, [otherBotUser.id]: otherBotUser, [bob.id]: bob } }
        }
        if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_desk/topics') {
          return { parentRoomId: 'grp_desk', items: [...groupTopics] }
        }
        if (req.method === 'GET' && req.path === '/api/v2/rooms/dm_my_bot/topics') {
          return { parentRoomId: 'dm_my_bot', items: [...dmMyBotTopics] }
        }
        if (req.method === 'GET' && req.path === '/api/v2/rooms/dm_other_bot/topics') {
          return { parentRoomId: 'dm_other_bot', items: [...dmOtherBotTopics] }
        }
        if (req.method === 'POST' && req.path === '/api/v2/topics/top_unjoined/join') {
          groupTopics[1] = { ...groupTopics[1], joined: true, readSeq: '3' }
          return { topicId: 'top_unjoined', parentRoomId: 'grp_desk', joined: true, memberEpoch: '1', readSeq: '3' }
        }
        if (req.method === 'GET' && req.path === '/api/v2/rooms/top_dm_my_bot/bot-configs') {
          return {
            roomId: 'top_dm_my_bot',
            items: [
              {
                botId: myBot.botId,
                customCwd: workspaceState.customCwd,
                frameworkId: null,
                modelId: null,
                reasoningEffort: null,
                configGeneration: '1',
                workspaceGeneration: workspaceState.workspaceGeneration,
                hasConversation: workspaceState.hasConversation,
                updatedAt: workspaceState.updatedAt
              }
            ]
          }
        }
        if (req.method === 'PUT' && req.path === `/api/v2/rooms/top_dm_my_bot/bot-configs/${myBot.botId}`) {
          const body = req.body as {
            customCwd?: string | null
            frameworkId?: string | null
            modelId?: string | null
            reasoningEffort?: string | null
          }
          workspacePutCalls.push(body.customCwd ?? null)
          if (body.customCwd === 'bad-invalid') {
            throw new V2HttpError(400, 'WORKSPACE_PATH_INVALID', 'invalid workspace path', 'req-ws-400')
          }
          workspaceState = {
            ...workspaceState,
            customCwd: body.customCwd ?? null,
            workspaceGeneration: '3'
          }
          return {
            roomId: 'top_dm_my_bot',
            botId: myBot.botId,
            customCwd: body.customCwd ?? null,
            frameworkId: body.frameworkId ?? null,
            modelId: body.modelId ?? null,
            reasoningEffort: body.reasoningEffort ?? null,
            configGeneration: '1',
            workspaceGeneration: '3',
            updatedAt: '2026-12-30T11:00:00.000Z'
          }
        }
        if (req.method === 'GET' && req.path === `/api/v2/bots/${otherBotUser.id}/runtime`) {
          return {
            botId: otherBotUser.id,
            roomId: req.query?.roomId,
            frameworkId: 'claude-code',
            modelId: 'claude-sonnet-4',
            reasoningEffort: 'medium'
          }
        }
        if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_desk/members') {
          const members: RoomMemberDto[] = [
            makeRoomMember({ userId: alice.id, role: 'OWNER', user: alice }),
            makeRoomMember({ userId: bob.id, role: 'MEMBER', user: bob }),
            makeRoomMember({ userId: myBotUser.id, role: 'BOT', user: myBotUser })
          ]
          return { roomId: 'grp_desk', membershipVersion: '1', items: members, nextCursor: null }
        }
        if (req.method === 'GET' && req.path.endsWith('/members')) {
          return { roomId: req.path.split('/')[4], membershipVersion: '1', items: [], nextCursor: null }
        }
        if (req.method === 'GET' && req.path.endsWith('/messages')) {
          const rid = req.path.split('/')[4]
          return {
            roomId: rid,
            memberEpoch: '1',
            membershipVersion: '1',
            roomLastSeq: '2',
            readSeq: '2',
            messages: [
              makeServerMessage({
                messageId: `m_${rid}_1`,
                seq: '1',
                senderId: bob.id,
                body: { text: `正文内容-${rid}` }
              })
            ],
            activeRuns: [],
            hasMore: false
          }
        }
        if (req.method === 'PUT' && req.path.endsWith('/read-position')) {
          return { roomId: req.path.split('/')[4], readSeq: '2' }
        }
        return { items: [], nextCursor: null, users: {} }
      })

      await sessionStore.login({ username: 'alice', password: 'password123' })
      await botAdminStore.loadHostsAndBots()
      await chatStore.syncRooms()

      const router = createRouter({
        history: createMemoryHistory(),
        routes: [
          { path: '/v2/desktop/chat', meta: { layoutMode: 'desktop' }, component: V2DesktopShellView },
          { path: '/v2/desktop/login', meta: { layoutMode: 'desktop' }, component: { template: '<div />' } }
        ]
      })
      await router.push('/v2/desktop/chat')
      await router.isReady()

      const wrapper = mount(V2DesktopShellView, {
        attachTo: document.body,
        global: { plugins: [router] }
      })
      await flushPromises()

      try {
        // 1) 桌面固定 4 栏最小宽与横向滚动防挤压
        expect(wrapper.get('[data-testid="v2-shell-page"]').classes()).toContain('overflow-x-auto')
        expect(wrapper.get('[data-testid="v2-desktop-shell"]').classes()).toContain('min-w-[1040px]')

        // 选中群聊 -> 第 4 栏常驻渲染，无收起按钮，默认「话题与成员」Tab
        await wrapper.get('[data-testid="v2-room-item-grp_desk"]').trigger('click')
        await flushPromises()

        expect(wrapper.find('[data-testid="v2-room-right-rail"]').exists()).toBe(true)
        expect(wrapper.find('[data-testid="v2-chat-settings-toggle"]').exists()).toBe(false)
        expect(wrapper.find('[data-testid="v2-settings-close"]').exists()).toBe(false)
        expect(wrapper.find('[data-testid="v2-rail-tab-topics"]').exists()).toBe(true)
        expect(wrapper.find('[data-testid="v2-rail-tab-settings"]').exists()).toBe(true)

        // 桌面消息悬浮栏仅保留复制 / 引用（无「从此消息新建话题」）
        expect(wrapper.find('[data-testid="v2-msg-copy-m_grp_desk_1"]').exists()).toBe(true)
        expect(wrapper.find('[data-testid="v2-msg-reply-m_grp_desk_1"]').exists()).toBe(true)
        expect(wrapper.text()).not.toContain('从此消息新建话题')

        // 主群聊标题去 # 号（仅子话题保 # 号）
        expect(wrapper.find('[data-testid="v2-chat-title"] svg').exists()).toBe(false)

        // 2) 点击未加入群话题 -> 展示引导卡，隐藏正文与输入区，右侧只读成员预览
        await wrapper.get('[data-testid="v2-topic-item-top_unjoined"] button').trigger('click')
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-chat-title"] svg').exists()).toBe(true)

        expect(wrapper.find('[data-testid="v2-topic-unjoined-guide"]').exists()).toBe(true)
        expect(wrapper.get('[data-testid="v2-topic-unjoined-guide"]').text()).toContain(
          '加入后可查看话题内容并参与讨论'
        )
        expect(wrapper.find('[data-testid="v2-chat-timeline"]').exists()).toBe(false)
        expect(wrapper.find('[data-testid="v2-chat-composer"]').exists()).toBe(false)
        expect(wrapper.find('[data-testid="v2-topic-members-readonly"]').exists()).toBe(true)
        expect(wrapper.find('[data-testid="v2-topic-add-member-open"]').exists()).toBe(false)

        // 点击「加入话题」-> 恢复正文与输入区
        await wrapper.get('[data-testid="v2-topic-join-btn"]').trigger('click')
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-topic-unjoined-guide"]').exists()).toBe(false)
        expect(wrapper.find('[data-testid="v2-chat-timeline"]').exists()).toBe(true)
        expect(wrapper.find('[data-testid="v2-chat-composer"]').exists()).toBe(true)

        // 3) 切换私聊（本人 Bot）-> 单栏无双 Tab，进入话题后通过 Bot 运行配置卡「配置」打开 4 项覆写弹窗
        await wrapper.get('[data-testid="v2-room-item-dm_my_bot"]').trigger('click')
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-rail-group-tabs"]').exists()).toBe(false)
        expect(wrapper.find('[data-testid="v2-bot-direct-info-card"]').exists()).toBe(true)

        await wrapper.get('[data-testid="v2-topic-item-top_dm_my_bot"] button').trigger('click')
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-bot-direct-config-edit"]').exists()).toBe(true)

        // 桌面右键私聊话题行 -> 仅含「重命名 / 删除话题」，无「退出话题」
        await wrapper.get('[data-testid="v2-topic-item-top_dm_my_bot"]').trigger('contextmenu')
        await nextTick()
        expect(wrapper.find('[data-testid="v2-topic-context-menu"]').exists()).toBe(true)
        expect(wrapper.find('[data-testid="v2-topic-action-rename"]').exists()).toBe(true)
        expect(wrapper.find('[data-testid="v2-topic-action-delete"]').exists()).toBe(true)
        expect(wrapper.find('[data-testid="v2-topic-action-leave"]').exists()).toBe(false)

        // 已有对话记录修改路径 -> 弹出确认重置上下文确认条，确认后提交 PUT /rooms/{topicId}/bot-configs/{botId}
        await wrapper.get('[data-testid="v2-bot-direct-config-edit"]').trigger('click')
        await flushPromises()
        await wrapper.get('[data-testid="v2-bot-config-cwd-input"]').setValue('D:\\projects\\topic-646')
        await wrapper.get('[data-testid="v2-bot-config-save"]').trigger('click')
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-bot-config-reset-confirm"]').exists()).toBe(true)
        expect(workspacePutCalls).toEqual([])

        await wrapper.get('[data-testid="v2-bot-config-reset-ok"]').trigger('click')
        await flushPromises()
        expect(workspacePutCalls).toEqual(['D:\\projects\\topic-646'])
        expect(wrapper.find('[data-testid="v2-group-bot-config-modal"]').exists()).toBe(false)

        // 4) 他人 Bot 私聊话题 -> 严禁展示编辑按钮，工作目录脱敏展示
        await wrapper.get('[data-testid="v2-room-item-dm_other_bot"]').trigger('click')
        await flushPromises()
        await wrapper.get('[data-testid="v2-topic-item-top_dm_other_bot"] button').trigger('click')
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-bot-direct-config-edit"]').exists()).toBe(false)
        expect(wrapper.get('[data-testid="v2-bot-direct-cwd-masked"]').text()).toContain('由主人宿主机隔离')
      } finally {
        wrapper.unmount()
      }

      // 5) WORKSPACE_UNAVAILABLE 失败终态在 V2ChatPane / V2TaskStatusItem 明确展示
      const failedPane = mount(V2ChatPane, {
        props: {
          room: makeRoomView({
            roomId: 'top_dm_my_bot',
            roomType: 'TOPIC',
            parentRoomId: 'dm_my_bot',
            parentRoomType: 'DIRECT',
            name: 'PR #644 需求评审',
            displayName: 'PR #644 需求评审'
          }),
          timeline: [
            makeTimelineItem({
              messageId: 'm_ws_err',
              seq: '1',
              senderId: 'usr_alice_01',
              isSelf: true,
              text: '读取本目录代码'
            })
          ],
          tasksByMessageId: {
            m_ws_err: [
              makeTaskEntry({
                roomId: 'top_dm_my_bot',
                messageId: 'm_ws_err',
                targetBotId: myBot.botId,
                state: 'FAILED',
                failureCode: 'WORKSPACE_UNAVAILABLE',
                failureSummary: '目录不存在或无读写权限'
              })
            ]
          },
          hasMore: false,
          loadingHistory: false,
          currentUserId: 'usr_alice_01'
        }
      })
      try {
        expect(failedPane.get(`[data-testid="v2-task-state-m_ws_err-${myBot.botId}"]`).text()).toContain(
          '工作目录不可用'
        )
        expect(failedPane.get(`[data-testid="v2-task-detail-m_ws_err-${myBot.botId}"]`).text()).toContain(
          'WORKSPACE_UNAVAILABLE'
        )
      } finally {
        failedPane.unmount()
      }
    })
  })

  // =========================================================================
  // Group 4: Mobile V2RoomRightRail drawer reuse + useMobileBackStack cascade
  //          + topic row action menu + message long-press sheet regression
  // =========================================================================
  describe('Group 4: Mobile V2RoomRightRail drawer, back-stack cascade, topic row menu & message long-press regression', () => {
    it('reuses V2RoomRightRail as fullscreen mobile drawer, supports LIFO back stack across topic/drawer/rename, runs topic row menu, and keeps message long-press limited to copy/reply', async () => {
      vi.useFakeTimers()

      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const chatStore = useV2ChatStore()
      sessionStore.bindPlatform(platform)

      const alice = makePublicUser({ id: 'usr_alice_01', username: 'alice', displayName: 'Alice' })
      const bob = makePublicUser({ id: 'usr_bob_02', username: 'bob', displayName: 'Bob' })
      const grp = makeRoomSummary({
        roomId: 'grp_mob',
        roomType: 'GROUP',
        name: '研发协作群',
        ownerId: alice.id,
        myRole: 'OWNER',
        roomLastSeq: '2',
        readSeq: '2'
      })
      const topicsDb: V2TopicSummary[] = [
        makeTopicSummary({
          topicId: 'top_mob_1',
          parentRoomId: 'grp_mob',
          parentRoomType: 'GROUP',
          name: '架构联调·接口方案',
          creatorId: alice.id,
          joined: true
        })
      ]

      platform.mockControls!.setHttpHandler((req) => {
        if (req.method === 'GET' && req.path === '/api/v2/rooms') {
          return { items: [grp], nextCursor: null, botMode: 'ALL' }
        }
        if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_mob/topics') {
          return { parentRoomId: 'grp_mob', items: [...topicsDb] }
        }
        if (req.method === 'PATCH' && req.path === '/api/v2/topics/top_mob_1') {
          const body = req.body as { name: string }
          topicsDb[0] = { ...topicsDb[0], name: body.name }
          return {
            topicId: 'top_mob_1',
            parentRoomId: 'grp_mob',
            name: body.name,
            updatedAt: '2026-12-30T11:10:00.000Z'
          }
        }
        if (req.method === 'GET' && req.path.endsWith('/messages')) {
          const rid = req.path.split('/')[4]
          return {
            roomId: rid,
            memberEpoch: '1',
            membershipVersion: '1',
            roomLastSeq: '1',
            readSeq: '1',
            messages: [
              makeServerMessage({
                messageId: `m_${rid}_1`,
                seq: '1',
                senderId: bob.id,
                body: { text: `移动端消息-${rid}` }
              })
            ],
            activeRuns: [],
            hasMore: false
          }
        }
        if (req.method === 'GET' && req.path.endsWith('/members')) {
          return {
            roomId: req.path.split('/')[4],
            membershipVersion: '1',
            items: [
              makeRoomMember({ userId: alice.id, role: 'OWNER', user: alice }),
              makeRoomMember({ userId: bob.id, role: 'MEMBER', user: bob })
            ],
            nextCursor: null
          }
        }
        if (req.method === 'PUT' && req.path.endsWith('/read-position')) {
          return { roomId: req.path.split('/')[4], readSeq: '1' }
        }
        return { items: [], nextCursor: null, users: {} }
      })

      await sessionStore.login({ username: 'alice', password: 'password123' })
      await chatStore.syncRooms()

      const router = createRouter({
        history: createMemoryHistory(),
        routes: [
          { path: '/v2/mobile/chat', meta: { layoutMode: 'mobile' }, component: V2MobileShellView },
          { path: '/v2/mobile/login', meta: { layoutMode: 'mobile' }, component: { template: '<div />' } }
        ]
      })
      await router.push('/v2/mobile/chat')
      await router.isReady()

      const wrapper = mount(V2MobileShellView, {
        attachTo: document.body,
        global: { plugins: [router] }
      })
      await flushPromises()

      try {
        // 1) 进入父群聊 -> 打开右上角抽屉 -> 复用 V2RoomRightRail (absolute inset-0 z-30)
        await wrapper.get('[data-testid="v2-room-item-grp_mob"]').trigger('click')
        await flushPromises()
        await wrapper.get('[data-testid="v2-chat-settings-toggle"]').trigger('click')
        await flushPromises()

        const drawer = wrapper.get('[data-testid="v2-room-right-rail"]')
        expect(drawer.classes()).toEqual(expect.arrayContaining(['absolute', 'inset-0', 'z-30', 'w-full']))
        expect(wrapper.find('[data-testid="v2-rail-tab-topics"]').exists()).toBe(true)

        // 2) 在移动端抽屉的话题行点击 ··· 操作菜单 -> 弹出重命名/退出话题/删除话题并完成重命名
        await wrapper.get('[data-testid="v2-topic-row-menu-top_mob_1"]').trigger('click')
        await flushPromises()
        const sheet = document.body.querySelector('[data-testid="v2-message-action-sheet"]')!
        expect(sheet).not.toBeNull()
        expect(sheet.querySelector('[data-testid="v2-topic-action-rename"]')).not.toBeNull()
        expect(sheet.querySelector('[data-testid="v2-topic-action-leave"]')).not.toBeNull()
        expect(sheet.querySelector('[data-testid="v2-topic-action-delete"]')).not.toBeNull()

        ;(sheet.querySelector('[data-testid="v2-topic-action-rename"]') as HTMLButtonElement).click()
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-topic-rename-dialog"]').exists()).toBe(true)
        await wrapper.get('[data-testid="v2-topic-rename-input"]').setValue('接口方案-移动定稿')
        await wrapper.get('[data-testid="v2-topic-rename-ok"]').trigger('click')
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-topic-rename-dialog"]').exists()).toBe(false)
        expect(wrapper.get('[data-testid="v2-topic-item-top_mob_1"]').text()).toContain('接口方案-移动定稿')

        // 3) 点击话题进入话题聊天页 -> 抽屉关闭，顶栏显示话题名与父群/返回主对话
        await wrapper.get('[data-testid="v2-topic-item-top_mob_1"] button').trigger('click')
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-room-right-rail"]').exists()).toBe(false)
        expect(wrapper.get('[data-testid="v2-chat-title"]').text()).toContain('接口方案-移动定稿')
        expect(wrapper.find('[data-testid="v2-topic-return-main"]').exists()).toBe(true)

        // 4) 回归验证：长按话题内真人消息弹出的动作表仅含「复制消息 / 引用回复」（严禁出现「从此消息新建话题」）
        const humanRow = wrapper.get('[data-testid="v2-msg-bubble-m_top_mob_1_1"]').element
          .firstElementChild as HTMLElement
        dispatchTouchPointerEvent(humanRow, 'pointerdown', { pointerId: 31 })
        vi.advanceTimersByTime(450)
        await flushPromises()

        const msgSheet = document.body.querySelector('[data-testid="v2-message-action-sheet"]')!
        expect(msgSheet).not.toBeNull()
        const actionLabels = Array.from(msgSheet.querySelectorAll('button'))
          .map((btn) => btn.textContent?.trim())
          .filter((txt) => txt && txt !== '取消')
        expect(actionLabels).toEqual(['复制消息', '引用回复'])
        expect(msgSheet.textContent).not.toContain('从此消息新建话题')

        // 5) 系统返回键栈逐层退回：ActionSheet -> Topic Chat -> Parent Group Chat -> Room List
        window.history.go(-1)
        await flushPromises()
        expect(document.body.querySelector('[data-testid="v2-message-action-sheet"]')).toBeNull()
        expect(chatStore.activeRoomId).toBe('top_mob_1')

        window.history.go(-1)
        await flushPromises()
        expect(chatStore.activeRoomId).toBe('grp_mob')
        expect(chatStore.activeTopic).toBeNull()

        window.history.go(-1)
        await flushPromises()
        expect(chatStore.activeRoomId).toBeNull()
        expect(wrapper.find('[data-testid="v2-room-list"]').exists()).toBe(true)
      } finally {
        wrapper.unmount()
      }
    })
  })

  describe('Group 5: R1 Must-Fix Regressions (MF-1 ~ MF-9)', () => {
    it('MF-2 / MF-3 / MF-4 / MF-5 / MF-6: guards TOPIC_MEMBER_CHANGED, syncRooms mention & epoch rejoin, readSeq upper bound & lazy topic load, direct eviction fallback, and loadTopics prune', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const chatStore = useV2ChatStore()
      sessionStore.bindPlatform(platform)

      let grp1Epoch = '1'
      let grp2ServerMention = true
      let grp1Topics: V2TopicSummary[] = [
        makeTopicSummary({
          topicId: 'top_joined',
          parentRoomId: 'grp_1',
          parentRoomType: 'GROUP',
          name: '已加入话题',
          joined: true,
          roomLastSeq: '10',
          readSeq: '5',
          lastMentionSeq: '8',
          hasUnreadMention: true,
          updatedAt: '2026-12-30T10:00:00.000Z'
        }),
        makeTopicSummary({
          topicId: 'top_unjoined',
          parentRoomId: 'grp_1',
          parentRoomType: 'GROUP',
          name: '未加入话题',
          joined: false,
          roomLastSeq: '3',
          readSeq: '0',
          hasUnreadMention: false,
          updatedAt: '2026-12-30T09:00:00.000Z'
        }),
        makeTopicSummary({
          topicId: 'top_stale',
          parentRoomId: 'grp_1',
          parentRoomType: 'GROUP',
          name: '将被清理话题',
          joined: true,
          roomLastSeq: '2',
          readSeq: '2',
          hasUnreadMention: false,
          updatedAt: '2026-12-30T08:00:00.000Z'
        })
      ]
      let grp2Topics: V2TopicSummary[] = [
        makeTopicSummary({
          topicId: 'top_g2',
          parentRoomId: 'grp_2',
          parentRoomType: 'GROUP',
          name: '群2话题',
          joined: true,
          roomLastSeq: '10',
          readSeq: '4',
          lastMentionSeq: '9',
          hasUnreadMention: true,
          updatedAt: '2026-12-30T10:00:00.000Z'
        })
      ]
      const topicLoadCalls: string[] = []
      let holdNextGrp1TopicsLoad: (() => void) | null = null

      platform.mockControls!.setHttpHandler(async (req) => {
        if (req.method === 'GET' && req.path === '/api/v2/rooms') {
          return {
            items: [
              makeRoomSummary({
                roomId: 'grp_1',
                roomType: 'GROUP',
                name: '主群一',
                memberEpoch: grp1Epoch,
                hasTopicUnreadMention: grp1Topics.some((t) => t.hasUnreadMention)
              }),
              makeRoomSummary({
                roomId: 'grp_2',
                roomType: 'GROUP',
                name: '主群二',
                memberEpoch: '1',
                hasTopicUnreadMention: grp2ServerMention
              })
            ],
            nextCursor: null,
            botMode: 'ALL'
          }
        }
        if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_1/topics') {
          topicLoadCalls.push('grp_1')
          if (holdNextGrp1TopicsLoad) {
            const waitPromise = new Promise<void>((resolveWait) => {
              holdNextGrp1TopicsLoad = resolveWait
            })
            await waitPromise
          }
          return { parentRoomId: 'grp_1', items: grp1Topics }
        }
        if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_2/topics') {
          topicLoadCalls.push('grp_2')
          return { parentRoomId: 'grp_2', items: grp2Topics }
        }
        if (req.method === 'GET' && req.path.endsWith('/messages')) {
          const rid = req.path.split('/')[4]
          return {
            roomId: rid,
            memberEpoch: rid === 'grp_1' ? grp1Epoch : '1',
            membershipVersion: '1',
            roomLastSeq: '10',
            readSeq: '4',
            messages: [
              makeServerMessage({
                messageId: `m_${rid}_1`,
                seq: '1',
                senderId: 'usr_bob_02',
                body: { text: `msg-${rid}` }
              })
            ],
            activeRuns: [],
            hasMore: false
          }
        }
        if (req.method === 'GET' && req.path.endsWith('/members')) {
          const rid = req.path.split('/')[4]
          return { roomId: rid, membershipVersion: '1', items: [], nextCursor: null }
        }
        if (req.method === 'PUT' && req.path.endsWith('/read-position')) {
          return { roomId: req.path.split('/')[4], readSeq: '10' }
        }
        return { items: [], nextCursor: null, users: {} }
      })

      await sessionStore.login({ username: 'alice', password: 'password123' })
      await chatStore.syncRooms()
      const epoch = sessionStore.sessionEpoch

      // 预加载 grp_1 与 grp_2 的话题并进入本地房间缓存
      await chatStore.loadTopics('grp_1')
      await chatStore.selectTopic('grp_1', 'top_joined')
      await chatStore.selectTopic('grp_1', 'top_stale')
      await chatStore.loadTopics('grp_2')
      await chatStore.selectTopic('grp_2', 'top_g2')
      expect(chatStore.roomsById.top_joined).toBeDefined()
      expect(chatStore.roomsById.top_stale).toBeDefined()
      expect(chatStore.roomsById.top_g2).toBeDefined()

      // MF-2a: 浏览未加入话题时，他人进出话题触发 TOPIC_MEMBER_CHANGED 绝不驱逐或踢回父房
      await chatStore.selectTopic('grp_1', 'top_unjoined')
      expect(chatStore.activeRoomId).toBe('top_unjoined')
      expect(chatStore.isActiveTopicUnjoined).toBe(true)
      chatStore.setTopicNotice(null)
      await chatStore.handleRoomsChanged(
        { roomId: 'top_unjoined', parentRoomId: 'grp_1', topicId: 'top_unjoined', reason: 'TOPIC_MEMBER_CHANGED' },
        epoch
      )
      expect(chatStore.activeRoomId).toBe('top_unjoined')
      expect(chatStore.topicNotice).toBeNull()

      // MF-2b: 原先已加入的话题被移出，但用户在 await 刷新期间已切去其他房间，仅静默驱逐本地缓存，不弹窗不强拉回父房
      await chatStore.selectTopic('grp_1', 'top_joined')
      expect(chatStore.activeRoomId).toBe('top_joined')
      chatStore.setTopicNotice(null)
      let releaseHold: (() => void) | null = null
      holdNextGrp1TopicsLoad = () => {}
      const memberChangedPromise = (async () => {
        grp1Topics = grp1Topics.map((t) => (t.topicId === 'top_joined' ? { ...t, joined: false } : t))
        await chatStore.handleRoomsChanged(
          { roomId: 'top_joined', parentRoomId: 'grp_1', topicId: 'top_joined', reason: 'TOPIC_MEMBER_CHANGED' },
          epoch
        )
      })()
      await flushPromises()
      releaseHold = holdNextGrp1TopicsLoad
      holdNextGrp1TopicsLoad = null
      // 在刷新返回前切往 grp_2
      await chatStore.selectRoom('grp_2')
      expect(chatStore.activeRoomId).toBe('grp_2')
      releaseHold?.()
      await memberChangedPromise
      expect(chatStore.roomsById.top_joined).toBeUndefined()
      expect(chatStore.activeRoomId).toBe('grp_2')
      expect(chatStore.topicNotice).toBeNull()

      // MF-5: 直接驱逐当前正在浏览的话题且父房仍可用 -> activeRoomId 与 activeParentRoomId 同步回退到父房并给轻提示
      await chatStore.selectTopic('grp_2', 'top_g2')
      expect(chatStore.activeRoomId).toBe('top_g2')
      expect(chatStore.activeParentRoomId).toBe('grp_2')
      chatStore.setTopicNotice(null)
      await chatStore.evictRoomLocalState('top_g2', epoch)
      expect(chatStore.activeRoomId).toBe('grp_2')
      expect(chatStore.activeParentRoomId).toBe('grp_2')
      expect(chatStore.topicNotice).toContain('已返回主对话')

      // 重新让 top_g2 落盘，验证 MF-3 + MF-4
      await chatStore.selectTopic('grp_2', 'top_g2')
      await chatStore.selectRoom('grp_1')
      expect(chatStore.effectiveActiveParentRoomId).toBe('grp_1')

      // MF-3: syncRooms 直接采信服务端 hasTopicUnreadMention（grp_2 改为 false），清理非当前父房 grp_2 的旧 topicsByParentRoom，并刷新当前父房 grp_1
      grp2ServerMention = false
      topicLoadCalls.length = 0
      await chatStore.syncRooms(epoch)
      expect(chatStore.topicsByParentRoom.grp_2).toBeUndefined()
      expect(chatStore.sortedRooms.find((r) => r.roomId === 'grp_2')?.hasTopicUnreadMention).toBe(false)
      expect(topicLoadCalls).toContain('grp_1')

      // MF-4: chat.read.updated 保持服务端 readSeq 不被较小的本地 roomLastSeq 截断回退，并在父房话题未加载且服务端存在聚合提醒时轻量拉取父房话题列表
      grp2ServerMention = true
      await chatStore.syncRooms(epoch)
      expect(chatStore.topicsByParentRoom.grp_2).toBeUndefined()
      expect(chatStore.sortedRooms.find((r) => r.roomId === 'grp_2')?.hasTopicUnreadMention).toBe(true)
      grp2Topics = grp2Topics.map((t) => ({ ...t, readSeq: '12', hasUnreadMention: false }))
      topicLoadCalls.length = 0
      await chatStore.handleReadUpdated({ roomId: 'top_g2', memberEpoch: '1', readSeq: '12' }, epoch)
      expect(chatStore.readPositionsByRoom.top_g2?.readSeq).toBe('12')
      expect(topicLoadCalls).toContain('grp_2')
      expect(chatStore.sortedRooms.find((r) => r.roomId === 'grp_2')?.hasTopicUnreadMention).toBe(false)

      // MF-6a: loadTopics 按服务端权威话题列表清理已消失或未加入的本地话题（移除 top_stale）
      expect(chatStore.roomsById.top_stale).toBeDefined()
      grp1Topics = grp1Topics.filter((t) => t.topicId !== 'top_stale')
      await chatStore.loadTopics('grp_1', { expectedEpoch: epoch })
      expect(chatStore.roomsById.top_stale).toBeUndefined()

      // MF-6b: syncRooms 父房 memberEpoch 递增重入时清理旧子话题，绝不将旧子话题状态拷回
      grp1Topics = [
        makeTopicSummary({
          topicId: 'top_rejoin_old',
          parentRoomId: 'grp_1',
          parentRoomType: 'GROUP',
          name: '旧代次话题',
          joined: true,
          roomLastSeq: '3',
          readSeq: '3'
        })
      ]
      await chatStore.loadTopics('grp_1', { expectedEpoch: epoch })
      await chatStore.selectTopic('grp_1', 'top_rejoin_old')
      expect(chatStore.roomsById.top_rejoin_old).toBeDefined()
      expect((await platform.storage.listRoomMessages({ roomId: 'top_rejoin_old', limit: 10 }, epoch)).length).toBe(1)

      grp1Epoch = '2'
      grp1Topics = []
      await chatStore.syncRooms(epoch)
      expect(chatStore.roomsById.top_rejoin_old).toBeUndefined()
      expect((await platform.storage.listRoomMessages({ roomId: 'top_rejoin_old', limit: 10 }, epoch)).length).toBe(0)
      expect(chatStore.activeRoomId).toBe('grp_1')
      expect(chatStore.activeParentRoomId).toBe('grp_1')
    })

    it('MF-1 / MF-7 / MF-8: enforces authoritative hasConversation + local state check, workspace request-seq/topic/parent/epoch guards, and dialog/form reset on parent or account switch', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const chatStore = useV2ChatStore()
      const botAdminStore = useV2BotAdminStore()
      sessionStore.bindPlatform(platform)

      const alice = makePublicUser({ id: 'usr_alice_01', username: 'alice', displayName: 'Alice' })
      const myBot = makePublicUser({ id: 'bot_mine_01', username: 'mybot', displayName: 'MyBot', accountType: 'BOT' })
      const dmRoom1 = makeRoomView({
        roomId: 'dm_bot_1',
        roomType: 'DIRECT',
        peerUserId: myBot.id,
        name: 'MyBot',
        displayName: 'MyBot'
      })
      const dmRoom2 = makeRoomView({
        roomId: 'dm_bot_2',
        roomType: 'DIRECT',
        peerUserId: myBot.id,
        name: 'MyBot-2',
        displayName: 'MyBot-2'
      })
      const topicA = makeTopicSummary({
        topicId: 'top_a',
        parentRoomId: 'dm_bot_1',
        parentRoomType: 'DIRECT',
        name: '话题A',
        joined: true
      })
      const topicB = makeTopicSummary({
        topicId: 'top_b',
        parentRoomId: 'dm_bot_1',
        parentRoomType: 'DIRECT',
        name: '话题B',
        joined: true
      })

      let serverHasConversationA = false
      let currentCwdA: string | null = 'D:/work/init'
      let wsGetCountA = 0
      const putCalls: Array<{ topicId: string; customCwd: string | null }> = []
      let holdNextLoadA = false
      let resolveDelayedLoadA: ((items: TopicBotWorkspaceItemDto[]) => void) | null = null
      let resolveDelayedPutA:
        | ((res: {
            topicId: string
            botId: string
            customCwd: string | null
            workspaceGeneration: string
            updatedAt: string
          }) => void)
        | null = null

      platform.mockControls!.setHttpHandler(async (req) => {
        if (req.method === 'GET' && req.path === '/api/v2/rooms') {
          return {
            items: [
              makeRoomSummary({ roomId: 'dm_bot_1', roomType: 'DIRECT', peerUserId: myBot.id, name: 'MyBot' }),
              makeRoomSummary({ roomId: 'dm_bot_2', roomType: 'DIRECT', peerUserId: myBot.id, name: 'MyBot-2' })
            ],
            nextCursor: null,
            botMode: 'ALL'
          }
        }
        if (req.method === 'GET' && req.path === '/api/v2/hosts') {
          return { items: [makeHostSummary({ hostId: 'host_1', online: true })] }
        }
        if (req.method === 'GET' && req.path === '/api/v2/bots') {
          return {
            items: [makeBotDetail({ botId: myBot.id, hostId: 'host_1', displayName: 'MyBot', enabled: true })]
          }
        }
        if (req.method === 'GET' && req.path === '/api/v2/rooms/dm_bot_1/topics') {
          return { parentRoomId: 'dm_bot_1', items: [topicA, topicB] }
        }
        if (req.method === 'GET' && req.path === '/api/v2/rooms/dm_bot_2/topics') {
          return { parentRoomId: 'dm_bot_2', items: [] }
        }
        if (req.method === 'GET' && req.path === '/api/v2/rooms/top_a/bot-configs') {
          wsGetCountA += 1
          if (holdNextLoadA) {
            holdNextLoadA = false
            const items = await new Promise<TopicBotWorkspaceItemDto[]>((res) => {
              resolveDelayedLoadA = res
            })
            return {
              roomId: 'top_a',
              items: items.map((it) => ({
                ...it,
                frameworkId: null,
                modelId: null,
                reasoningEffort: null,
                configGeneration: '1'
              }))
            }
          }
          return {
            roomId: 'top_a',
            items: [
              {
                botId: myBot.id,
                customCwd: currentCwdA,
                frameworkId: null,
                modelId: null,
                reasoningEffort: null,
                configGeneration: '1',
                workspaceGeneration: '1',
                hasConversation: serverHasConversationA,
                updatedAt: '2026-12-30T10:00:00.000Z'
              }
            ]
          }
        }
        if (req.method === 'GET' && req.path === '/api/v2/rooms/top_b/bot-configs') {
          return {
            roomId: 'top_b',
            items: [
              {
                botId: myBot.id,
                customCwd: 'D:/work/topic-b',
                frameworkId: null,
                modelId: null,
                reasoningEffort: null,
                configGeneration: '1',
                workspaceGeneration: '1',
                hasConversation: false,
                updatedAt: '2026-12-30T10:00:00.000Z'
              }
            ]
          }
        }
        if (req.method === 'PUT' && req.path.includes('/bot-configs/')) {
          const tid = req.path.split('/')[4]
          const body = req.body as { customCwd?: string | null }
          const nextCwd = body.customCwd ?? null
          putCalls.push({ topicId: tid, customCwd: nextCwd })
          if (tid === 'top_a' && nextCwd === 'D:/work/slow-put') {
            const slowRes = await new Promise<{
              topicId: string
              botId: string
              customCwd: string | null
              workspaceGeneration: string
              updatedAt: string
            }>((res) => {
              resolveDelayedPutA = res
            })
            return {
              roomId: slowRes.topicId,
              botId: slowRes.botId,
              customCwd: slowRes.customCwd,
              frameworkId: null,
              modelId: null,
              reasoningEffort: null,
              configGeneration: '1',
              workspaceGeneration: slowRes.workspaceGeneration,
              updatedAt: slowRes.updatedAt
            }
          }
          if (tid === 'top_a') currentCwdA = nextCwd
          return {
            roomId: tid,
            botId: myBot.id,
            customCwd: nextCwd,
            frameworkId: null,
            modelId: null,
            reasoningEffort: null,
            configGeneration: '1',
            workspaceGeneration: '2',
            updatedAt: '2026-12-30T10:15:00.000Z'
          }
        }
        return { items: [], nextCursor: null, users: {} }
      })

      await sessionStore.login({ username: 'alice', password: 'password123' })
      await botAdminStore.loadHostsAndBots()
      await chatStore.syncRooms()

      const rail = mount(V2RoomRightRail, {
        attachTo: document.body,
        props: {
          parentRoom: dmRoom1,
          activeTopic: topicA,
          desktopLayout: true
        }
      })
      await flushPromises()
      expect(rail.get('[data-testid="v2-bot-direct-cwd-value"]').text()).toBe('D:/work/init')
      const getsAfterMount = wsGetCountA

      // MF-1a: 打开弹窗统一拉取权威配置；新旧路径无有效差异时，点击保存不再重拉 hasConversation、不弹重置确认条，直接保存
      await rail.get('[data-testid="v2-bot-direct-config-edit"]').trigger('click')
      await flushPromises()
      const getsAfterOpenA = wsGetCountA
      expect(getsAfterOpenA).toBe(getsAfterMount + 1)
      expect((rail.get('[data-testid="v2-bot-config-cwd-input"]').element as HTMLInputElement).value).toBe(
        'D:/work/init'
      )
      await rail.get('[data-testid="v2-bot-config-save"]').trigger('click')
      await flushPromises()
      expect(wsGetCountA).toBe(getsAfterOpenA)
      expect(rail.find('[data-testid="v2-bot-config-reset-confirm"]').exists()).toBe(false)
      expect(putCalls.length).toBe(1)

      // MF-1b: 新旧路径有差异时，保存前再重拉服务端权威 hasConversation（服务端从 false -> true），弹出重置确认条
      serverHasConversationA = true
      await rail.get('[data-testid="v2-bot-direct-config-edit"]').trigger('click')
      await flushPromises()
      const getsAfterOpenB = wsGetCountA
      await rail.get('[data-testid="v2-bot-config-cwd-input"]').setValue('D:/work/changed-1')
      await rail.get('[data-testid="v2-bot-config-save"]').trigger('click')
      await flushPromises()
      expect(wsGetCountA).toBe(getsAfterOpenB + 1)
      expect(rail.find('[data-testid="v2-bot-config-reset-confirm"]').exists()).toBe(true)
      expect(putCalls.length).toBe(1)
      await rail.get('[data-testid="v2-bot-config-reset-cancel"]').trigger('click')
      await rail.get('[data-testid="v2-bot-config-cancel"]').trigger('click')
      await flushPromises()

      // MF-1c: 即使服务端 hasConversation=false，但当前话题本地已有与该 Bot 的消息，仍须弹出重置确认条
      serverHasConversationA = false
      chatStore.messagesByRoom.top_a = [
        makeLocalMessage({
          roomId: 'top_a',
          messageId: 'm_local_bot_1',
          seq: '1',
          senderId: myBot.id,
          bodyJson: JSON.stringify({ text: 'bot local reply' })
        })
      ]
      await rail.get('[data-testid="v2-bot-direct-config-edit"]').trigger('click')
      await flushPromises()
      await rail.get('[data-testid="v2-bot-config-cwd-input"]').setValue('D:/work/changed-2')
      await rail.get('[data-testid="v2-bot-config-save"]').trigger('click')
      await flushPromises()
      expect(rail.find('[data-testid="v2-bot-config-reset-confirm"]').exists()).toBe(true)
      await rail.get('[data-testid="v2-bot-config-reset-cancel"]').trigger('click')
      await rail.get('[data-testid="v2-bot-config-cancel"]').trigger('click')
      await flushPromises()

      // MF-7a: 切换话题同步关闭弹窗并清空配置，且旧话题迟到的加载/预检回包被丢弃不污染新话题
      chatStore.messagesByRoom.top_a = []
      serverHasConversationA = false
      await rail.get('[data-testid="v2-bot-direct-config-edit"]').trigger('click')
      await flushPromises()
      holdNextLoadA = true
      await rail.get('[data-testid="v2-bot-config-cwd-input"]').setValue('D:/work/pending-check')
      await rail.get('[data-testid="v2-bot-config-save"]').trigger('click')
      await flushPromises()
      expect(resolveDelayedLoadA).not.toBeNull()

      // 切至 topicB：弹窗关闭、加载 topicB
      await rail.setProps({ activeTopic: topicB })
      await flushPromises()
      expect(rail.find('[data-testid="v2-group-bot-config-modal"]').exists()).toBe(false)
      expect(rail.get('[data-testid="v2-bot-direct-cwd-value"]').text()).toBe('D:/work/topic-b')
      // 迟到的 topicA 回包返回，绝不能污染 topicB
      resolveDelayedLoadA!([
        {
          botId: myBot.id,
          customCwd: 'D:/work/stale-a',
          workspaceGeneration: '9',
          hasConversation: true,
          updatedAt: '2026-12-30T11:00:00.000Z'
        }
      ])
      resolveDelayedLoadA = null
      await flushPromises()
      expect(rail.get('[data-testid="v2-bot-direct-cwd-value"]').text()).toBe('D:/work/topic-b')

      // MF-7b: 切回 topicA 发起慢保存 PUT，在回包前切往 topicB，迟到的 PUT 回包必须丢弃不污染 topicB
      await rail.setProps({ activeTopic: topicA })
      await flushPromises()
      await rail.get('[data-testid="v2-bot-direct-config-edit"]').trigger('click')
      await flushPromises()
      await rail.get('[data-testid="v2-bot-config-cwd-input"]').setValue('D:/work/slow-put')
      await rail.get('[data-testid="v2-bot-config-save"]').trigger('click')
      await flushPromises()
      expect(resolveDelayedPutA).not.toBeNull()

      await rail.setProps({ activeTopic: topicB })
      await flushPromises()
      expect(rail.get('[data-testid="v2-bot-direct-cwd-value"]').text()).toBe('D:/work/topic-b')
      resolveDelayedPutA!({
        topicId: 'top_a',
        botId: myBot.id,
        customCwd: 'D:/work/slow-put',
        workspaceGeneration: '99',
        updatedAt: '2026-12-30T11:05:00.000Z'
      })
      resolveDelayedPutA = null
      await flushPromises()
      expect(rail.get('[data-testid="v2-bot-direct-cwd-value"]').text()).toBe('D:/work/topic-b')

      // MF-8a: 切换父房与切换账号时，同步关闭新建、重命名、删除/退出、目录重置确认弹窗
      await rail.get('[data-testid="v2-topic-create-open"]').trigger('click')
      await flushPromises()
      expect(rail.find('[data-testid="v2-topic-create-modal"]').exists()).toBe(true)
      await rail.setProps({ parentRoom: dmRoom2, activeTopic: null })
      await flushPromises()
      expect(rail.find('[data-testid="v2-topic-create-modal"]').exists()).toBe(false)

      // 切回 dmRoom1，打开重命名弹窗后模拟切换账号（sessionEpoch 递增）
      await rail.setProps({ parentRoom: dmRoom1, activeTopic: topicA })
      await flushPromises()
      await rail.get('[data-testid="v2-topic-item-top_a"]').trigger('contextmenu', { clientX: 200, clientY: 200 })
      await flushPromises()
      await rail.get('[data-testid="v2-topic-action-rename"]').trigger('click')
      await flushPromises()
      expect(rail.find('[data-testid="v2-topic-rename-dialog"]').exists()).toBe(true)
      sessionStore.sessionEpoch += 1
      await flushPromises()
      expect(rail.find('[data-testid="v2-topic-rename-dialog"]').exists()).toBe(false)

      rail.unmount()

      // MF-8b: V2TopicCreateModal 监听父房和账号变更并重置表单状态
      const createModal = mount(V2TopicCreateModal, {
        props: {
          open: true,
          parentRoom: dmRoom1,
          parentMembers: [],
          currentUserId: alice.id,
          ownedEnabledBotIds: [myBot.id],
          desktopLayout: true
        }
      })
      await flushPromises()
      await createModal.get('[data-testid="v2-topic-create-name"]').setValue('未提交草稿')
      await createModal.get(`[data-testid="v2-topic-create-bot-cwd-${myBot.id}"]`).setValue('D:/work/draft')
      expect((createModal.get('[data-testid="v2-topic-create-name"]').element as HTMLInputElement).value).toBe(
        '未提交草稿'
      )

      await createModal.setProps({ parentRoom: dmRoom2 })
      await flushPromises()
      expect((createModal.get('[data-testid="v2-topic-create-name"]').element as HTMLInputElement).value).toBe('')
      expect(
        (createModal.get(`[data-testid="v2-topic-create-bot-cwd-${myBot.id}"]`).element as HTMLInputElement).value
      ).toBe('')

      await createModal.get('[data-testid="v2-topic-create-name"]').setValue('另一草稿')
      await createModal.setProps({ currentUserId: 'usr_other_99' })
      await flushPromises()
      expect((createModal.get('[data-testid="v2-topic-create-name"]').element as HTMLInputElement).value).toBe('')
      createModal.unmount()
    })

    it('MF-9: skips foreground calibration while viewing unjoined topic and resumes task polling + calibration immediately after in-place join', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const chatStore = useV2ChatStore()
      const botStore = useV2BotStore()
      sessionStore.bindPlatform(platform)

      const groupRoom = makeRoomSummary({ roomId: 'grp_mf9', roomType: 'GROUP', name: '轮询群' })
      const unjoinedTopic = makeTopicSummary({
        topicId: 'top_mf9_unjoined',
        parentRoomId: 'grp_mf9',
        parentRoomType: 'GROUP',
        name: '待加入话题',
        joined: false
      })

      platform.mockControls!.setHttpHandler((req) => {
        if (req.method === 'GET' && req.path === '/api/v2/rooms') {
          return { items: [groupRoom], nextCursor: null, botMode: 'ALL' }
        }
        if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_mf9/topics') {
          return { parentRoomId: 'grp_mf9', items: [unjoinedTopic] }
        }
        if (req.method === 'POST' && req.path === '/api/v2/topics/top_mf9_unjoined/join') {
          return {
            topicId: 'top_mf9_unjoined',
            parentRoomId: 'grp_mf9',
            joined: true,
            memberEpoch: '1',
            readSeq: '1'
          }
        }
        if (req.method === 'GET' && req.path.endsWith('/messages')) {
          const rid = req.path.split('/')[4]
          return {
            roomId: rid,
            memberEpoch: '1',
            membershipVersion: '1',
            roomLastSeq: '1',
            readSeq: '1',
            messages: [],
            activeRuns: [],
            hasMore: false
          }
        }
        if (req.method === 'GET' && req.path.endsWith('/members')) {
          return { roomId: req.path.split('/')[4], membershipVersion: '1', items: [], nextCursor: null }
        }
        if (req.method === 'PUT' && req.path.endsWith('/read-position')) {
          return { roomId: req.path.split('/')[4], readSeq: '1' }
        }
        return { items: [], nextCursor: null, users: {} }
      })

      await sessionStore.login({ username: 'alice', password: 'password123' })
      await chatStore.syncRooms()

      const startPollingSpy = vi.spyOn(botStore, 'startRoomTaskPolling')
      const calibrateSpy = vi.spyOn(botStore, 'calibrateActiveRoomTasks').mockResolvedValue(undefined)

      const router = createRouter({
        history: createMemoryHistory(),
        routes: [
          { path: '/v2/chat', meta: { layoutMode: 'desktop' }, component: V2DesktopShellView },
          { path: '/v2/login', meta: { layoutMode: 'desktop' }, component: { template: '<div />' } }
        ]
      })
      await router.push('/v2/chat')
      await router.isReady()

      const wrapper = mount(V2DesktopShellView, {
        attachTo: document.body,
        global: { plugins: [router] }
      })
      await flushPromises()

      try {
        await wrapper.get('[data-testid="v2-room-item-grp_mf9"]').trigger('click')
        await flushPromises()
        await wrapper.get('[data-testid="v2-topic-item-top_mf9_unjoined"] button').trigger('click')
        await flushPromises()

        expect(chatStore.activeRoomId).toBe('top_mf9_unjoined')
        expect(chatStore.isActiveTopicUnjoined).toBe(true)
        expect(startPollingSpy).toHaveBeenLastCalledWith(null)

        // 未加入态下触发前台 focus 校准事件 -> 必须跳过 calibrateActiveRoomTasks
        calibrateSpy.mockClear()
        window.dispatchEvent(new Event('focus'))
        await flushPromises()
        expect(calibrateSpy).not.toHaveBeenCalled()

        // 原地点击「加入话题」：activeRoomId 不变，isActiveTopicUnjoined true -> false，立即恢复轮询并触发前台校准
        startPollingSpy.mockClear()
        await wrapper.get('[data-testid="v2-topic-join-btn"]').trigger('click')
        await flushPromises()

        expect(chatStore.activeRoomId).toBe('top_mf9_unjoined')
        expect(chatStore.isActiveTopicUnjoined).toBe(false)
        expect(startPollingSpy).toHaveBeenCalledWith('top_mf9_unjoined')
        expect(calibrateSpy).toHaveBeenCalledTimes(1)

        // 加入后再次 focus 前台校准恢复正常执行
        window.dispatchEvent(new Event('focus'))
        await flushPromises()
        expect(calibrateSpy).toHaveBeenCalledTimes(2)
      } finally {
        wrapper.unmount()
      }
    })
  })

  describe('Group 6: R2 Boundary Must-Fix Regressions (MF-1 / MF-4 / MF-5)', () => {
    it('MF-1 R2: aborts without PUT on pre-check GET failure and runs GET pre-check on unknown current workspace even for reset-to-default', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const chatStore = useV2ChatStore()
      const botAdminStore = useV2BotAdminStore()
      sessionStore.bindPlatform(platform)

      const myBot = makePublicUser({ id: 'bot_r2_01', username: 'mybot', displayName: 'MyBot', accountType: 'BOT' })
      const dmRoom = makeRoomView({
        roomId: 'dm_r2_bot',
        roomType: 'DIRECT',
        peerUserId: myBot.id,
        name: 'MyBot',
        displayName: 'MyBot'
      })
      const topicR2 = makeTopicSummary({
        topicId: 'top_r2_bot',
        parentRoomId: 'dm_r2_bot',
        parentRoomType: 'DIRECT',
        name: '目录预检边界话题',
        joined: true
      })

      let getMode: 'fail' | 'non_default_with_conv' = 'fail'
      let getCount = 0
      let putCount = 0

      platform.mockControls!.setHttpHandler((req) => {
        if (req.method === 'GET' && req.path === '/api/v2/rooms') {
          return {
            items: [makeRoomSummary({ roomId: 'dm_r2_bot', roomType: 'DIRECT', peerUserId: myBot.id, name: 'MyBot' })],
            nextCursor: null,
            botMode: 'ALL'
          }
        }
        if (req.method === 'GET' && req.path === '/api/v2/hosts') {
          return { items: [makeHostSummary({ hostId: 'host_r2', online: true })] }
        }
        if (req.method === 'GET' && req.path === '/api/v2/bots') {
          return {
            items: [makeBotDetail({ botId: myBot.id, hostId: 'host_r2', displayName: 'MyBot', enabled: true })]
          }
        }
        if (req.method === 'GET' && req.path === '/api/v2/rooms/dm_r2_bot/topics') {
          return { parentRoomId: 'dm_r2_bot', items: [topicR2] }
        }
        if (req.method === 'GET' && req.path === '/api/v2/rooms/top_r2_bot/bot-configs') {
          getCount += 1
          if (getMode === 'fail') {
            throw new V2HttpError(503, 'WORKSPACE_UNAVAILABLE', '宿主机离线，无法查询工作目录', 'req_ws_get_fail')
          }
          return {
            roomId: 'top_r2_bot',
            items: [
              {
                botId: myBot.id,
                customCwd: 'D:/work/existing-project',
                frameworkId: null,
                modelId: null,
                reasoningEffort: null,
                configGeneration: '1',
                workspaceGeneration: '3',
                hasConversation: true,
                updatedAt: '2026-12-30T12:00:00.000Z'
              }
            ]
          }
        }
        if (req.method === 'PUT' && req.path.includes('/bot-configs/')) {
          putCount += 1
          const body = req.body as { customCwd?: string | null }
          return {
            roomId: 'top_r2_bot',
            botId: myBot.id,
            customCwd: body.customCwd ?? null,
            frameworkId: null,
            modelId: null,
            reasoningEffort: null,
            configGeneration: '1',
            workspaceGeneration: '4',
            updatedAt: '2026-12-30T12:05:00.000Z'
          }
        }
        return { items: [], nextCursor: null, users: {} }
      })

      await sessionStore.login({ username: 'alice', password: 'password123' })
      await botAdminStore.loadHostsAndBots()
      await chatStore.syncRooms()

      // 初始 GET 失败 -> 当前工作目录状态未知
      const rail = mount(V2RoomRightRail, {
        attachTo: document.body,
        props: {
          parentRoom: dmRoom,
          activeTopic: topicR2,
          desktopLayout: true
        }
      })
      await flushPromises()
      const getsAfterMount = getCount
      expect(getsAfterMount).toBeGreaterThanOrEqual(1)

      try {
        await rail.get('[data-testid="v2-bot-direct-config-edit"]').trigger('click')
        await flushPromises()

        // 1) 打开弹窗权威 GET 失败 -> 显示加载错误与重试按钮、禁用保存按钮、绝不发起 PUT
        expect(getCount).toBe(getsAfterMount + 1)
        expect(putCount).toBe(0)
        expect(rail.find('[data-testid="v2-bot-config-load-error"]').exists()).toBe(true)
        expect(rail.get('[data-testid="v2-bot-config-load-error"]').text()).toContain('WORKSPACE_UNAVAILABLE')
        expect((rail.get('[data-testid="v2-bot-config-save"]').element as HTMLButtonElement).disabled).toBe(true)
        expect(rail.find('[data-testid="v2-bot-config-reset-confirm"]').exists()).toBe(false)

        // 2) 点击「重试」拉取到服务端非默认目录且 hasConversation=true 后，点击「恢复默认」并保存 -> 必须弹出确认条而非静默 PUT
        getMode = 'non_default_with_conv'
        await rail.get('[data-testid="v2-bot-config-retry"]').trigger('click')
        await flushPromises()
        expect((rail.get('[data-testid="v2-bot-config-save"]').element as HTMLButtonElement).disabled).toBe(false)

        await rail.get('[data-testid="v2-bot-config-cwd-reset"]').trigger('click')
        await rail.get('[data-testid="v2-bot-config-save"]').trigger('click')
        await flushPromises()

        expect(getCount).toBeGreaterThanOrEqual(getsAfterMount + 2)
        expect(putCount).toBe(0)
        expect(rail.find('[data-testid="v2-bot-config-reset-confirm"]').exists()).toBe(true)
      } finally {
        rail.unmount()
      }
    })

    it('MF-4 R2: writes effectiveLastSeq back to roomLastSeq, triggers epoch-guarded syncRooms on unknown-parent cold-start read, resolves parent via WS mapping, and keeps parent mention lit when second topic stays unread', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const chatStore = useV2ChatStore()
      sessionStore.bindPlatform(platform)

      let roomsSyncCalls = 0
      let grp1ServerMention = true
      const grp2ServerMention = false
      let grp1Topics: V2TopicSummary[] = []
      let grp2Topics: V2TopicSummary[] = []
      const topicListCalls: string[] = []

      platform.mockControls!.setHttpHandler((req) => {
        if (req.method === 'GET' && req.path === '/api/v2/rooms') {
          roomsSyncCalls += 1
          return {
            items: [
              makeRoomSummary({
                roomId: 'grp_mf4_1',
                roomType: 'GROUP',
                name: '提醒群一',
                roomLastSeq: '10',
                readSeq: '10',
                hasTopicUnreadMention: grp1ServerMention
              }),
              makeRoomSummary({
                roomId: 'grp_mf4_2',
                roomType: 'GROUP',
                name: '提醒群二',
                roomLastSeq: '5',
                readSeq: '5',
                hasTopicUnreadMention: grp2ServerMention
              })
            ],
            nextCursor: null,
            botMode: 'ALL'
          }
        }
        if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_mf4_1/topics') {
          topicListCalls.push('grp_mf4_1')
          return { parentRoomId: 'grp_mf4_1', items: grp1Topics }
        }
        if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_mf4_2/topics') {
          topicListCalls.push('grp_mf4_2')
          return { parentRoomId: 'grp_mf4_2', items: grp2Topics }
        }
        return { items: [], nextCursor: null, users: {} }
      })

      await sessionStore.login({ username: 'alice', password: 'password123' })
      await chatStore.syncRooms()
      const epoch = sessionStore.sessionEpoch
      expect(chatStore.sortedRooms.find((r) => r.roomId === 'grp_mf4_1')?.hasTopicUnreadMention).toBe(true)

      // 1) 冷启动未知父房收到未加载话题 chat.read.updated（且存在父房聚合提醒）：以 sessionEpoch 守卫触发一次权威 syncRooms
      roomsSyncCalls = 0
      // 过期 epoch 不得触发 syncRooms
      await chatStore.handleReadUpdated({ roomId: 'top_cold_unknown', memberEpoch: '1', readSeq: '6' }, epoch - 1)
      expect(roomsSyncCalls).toBe(0)

      grp1ServerMention = false
      await chatStore.handleReadUpdated({ roomId: 'top_cold_unknown', memberEpoch: '1', readSeq: '6' }, epoch)
      expect(roomsSyncCalls).toBe(1)
      expect(chatStore.sortedRooms.find((r) => r.roomId === 'grp_mf4_1')?.hasTopicUnreadMention).toBe(false)

      // 2) 仅收到 WS 话题 @我 chat.message 且从未打开该话题/未加载话题列表 -> 通过映射定位父房并在 chat.read.updated 后轻刷列表消提醒
      expect(chatStore.topicsByParentRoom.grp_mf4_2).toBeUndefined()
      expect(chatStore.roomsById.top_ws_only).toBeUndefined()
      await chatStore.handleIncomingMessage(
        {
          roomId: 'top_ws_only',
          parentRoomId: 'grp_mf4_2',
          memberEpoch: '1',
          message: makeServerMessage({
            messageId: 'm_ws_only_1',
            seq: '7',
            senderId: 'usr_bob_02',
            mentions: ['usr_alice_01'],
            body: { text: '@Alice 请看这条' }
          })
        },
        epoch
      )
      expect(chatStore.sortedRooms.find((r) => r.roomId === 'grp_mf4_2')?.hasTopicUnreadMention).toBe(true)
      expect(chatStore.topicsByParentRoom.grp_mf4_2).toBeUndefined()

      grp2Topics = [
        makeTopicSummary({
          topicId: 'top_ws_only',
          parentRoomId: 'grp_mf4_2',
          parentRoomType: 'GROUP',
          name: 'WS仅提醒话题',
          joined: true,
          roomLastSeq: '7',
          readSeq: '7',
          lastMentionSeq: '7',
          hasUnreadMention: false
        })
      ]
      topicListCalls.length = 0
      roomsSyncCalls = 0
      await chatStore.handleReadUpdated({ roomId: 'top_ws_only', memberEpoch: '1', readSeq: '7' }, epoch)
      expect(topicListCalls).toEqual(['grp_mf4_2'])
      expect(roomsSyncCalls).toBe(0)
      expect(chatStore.sortedRooms.find((r) => r.roomId === 'grp_mf4_2')?.hasTopicUnreadMention).toBe(false)

      // 3) 同一父房下双话题均有 @我 提醒时，仅已读其中一条后父房聚合提醒仍保持点亮
      grp1Topics = [
        makeTopicSummary({
          topicId: 'top_dual_1',
          parentRoomId: 'grp_mf4_1',
          parentRoomType: 'GROUP',
          name: '双提醒话题一',
          joined: true,
          roomLastSeq: '8',
          readSeq: '2',
          lastMentionSeq: '8',
          hasUnreadMention: true
        }),
        makeTopicSummary({
          topicId: 'top_dual_2',
          parentRoomId: 'grp_mf4_1',
          parentRoomType: 'GROUP',
          name: '双提醒话题二',
          joined: true,
          roomLastSeq: '9',
          readSeq: '3',
          lastMentionSeq: '9',
          hasUnreadMention: true
        })
      ]
      await chatStore.loadTopics('grp_mf4_1', { expectedEpoch: epoch })
      expect(chatStore.sortedRooms.find((r) => r.roomId === 'grp_mf4_1')?.hasTopicUnreadMention).toBe(true)

      await chatStore.handleReadUpdated({ roomId: 'top_dual_1', memberEpoch: '1', readSeq: '8' }, epoch)
      expect(chatStore.topicsByParentRoom.grp_mf4_1?.find((t) => t.topicId === 'top_dual_1')?.hasUnreadMention).toBe(
        false
      )
      expect(chatStore.topicsByParentRoom.grp_mf4_1?.find((t) => t.topicId === 'top_dual_2')?.hasUnreadMention).toBe(
        true
      )
      expect(chatStore.sortedRooms.find((r) => r.roomId === 'grp_mf4_1')?.hasTopicUnreadMention).toBe(true)

      // 4) handleReadUpdated 将单调上界 effectiveLastSeq 写回房间 roomLastSeq（含内存与存储）
      expect(chatStore.roomsById.grp_mf4_1?.roomLastSeq).toBe('10')
      await chatStore.handleReadUpdated({ roomId: 'grp_mf4_1', memberEpoch: '1', readSeq: '15' }, epoch)
      expect(chatStore.roomsById.grp_mf4_1?.roomLastSeq).toBe('15')
      expect(chatStore.readPositionsByRoom.grp_mf4_1?.readSeq).toBe('15')
      const persistedRooms = await platform.storage.listRooms(epoch)
      expect(persistedRooms.find((r) => r.roomId === 'grp_mf4_1')?.roomLastSeq).toBe('15')
    })

    it('MF-5 R2: 404 eviction downgrades topic & reloads parent once, missing parent clears dual focus, and delete/leave/WS paths never duplicate fallback or notice', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const chatStore = useV2ChatStore()
      sessionStore.bindPlatform(platform)

      let grpTopics: V2TopicSummary[] = [
        makeTopicSummary({
          topicId: 'top_404',
          parentRoomId: 'grp_mf5',
          parentRoomType: 'GROUP',
          name: '404话题',
          joined: true,
          roomLastSeq: '5',
          readSeq: '1',
          lastMentionSeq: '5',
          hasUnreadMention: true
        }),
        makeTopicSummary({
          topicId: 'top_del',
          parentRoomId: 'grp_mf5',
          parentRoomType: 'GROUP',
          name: '主动删除话题',
          joined: true
        }),
        makeTopicSummary({
          topicId: 'top_leave',
          parentRoomId: 'grp_mf5',
          parentRoomType: 'GROUP',
          name: '主动退出话题',
          joined: true
        }),
        makeTopicSummary({
          topicId: 'top_ws_del',
          parentRoomId: 'grp_mf5',
          parentRoomType: 'GROUP',
          name: 'WS删除话题',
          joined: true
        }),
        makeTopicSummary({
          topicId: 'top_ws_kick',
          parentRoomId: 'grp_mf5',
          parentRoomType: 'GROUP',
          name: 'WS移出话题',
          joined: true
        }),
        makeTopicSummary({
          topicId: 'top_orphan',
          parentRoomId: 'grp_orphan',
          parentRoomType: 'GROUP',
          name: '孤儿话题',
          joined: true
        })
      ]
      let failTop404Messages = false
      let parentMsgLoadCount = 0
      let parentTopicLoadCount = 0

      platform.mockControls!.setHttpHandler((req) => {
        if (req.method === 'GET' && req.path === '/api/v2/rooms') {
          return {
            items: [
              makeRoomSummary({ roomId: 'grp_mf5', roomType: 'GROUP', name: 'MF5主群' }),
              makeRoomSummary({ roomId: 'grp_orphan', roomType: 'GROUP', name: '待失联群' })
            ],
            nextCursor: null,
            botMode: 'ALL'
          }
        }
        if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_mf5/topics') {
          parentTopicLoadCount += 1
          return { parentRoomId: 'grp_mf5', items: grpTopics.filter((t) => t.parentRoomId === 'grp_mf5') }
        }
        if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_orphan/topics') {
          return { parentRoomId: 'grp_orphan', items: grpTopics.filter((t) => t.parentRoomId === 'grp_orphan') }
        }
        if (req.method === 'GET' && req.path.endsWith('/messages')) {
          const rid = req.path.split('/')[4]
          if (rid === 'top_404' && failTop404Messages) {
            throw new V2HttpError(404, 'ROOM_FORBIDDEN', '话题不可访问', 'req_top_404')
          }
          if (rid === 'grp_mf5') {
            parentMsgLoadCount += 1
          }
          return {
            roomId: rid,
            memberEpoch: '1',
            membershipVersion: '1',
            roomLastSeq: '2',
            readSeq: '2',
            messages: [
              makeServerMessage({
                messageId: `m_${rid}_1`,
                seq: '1',
                senderId: 'usr_bob_02',
                body: { text: `parent-or-topic-${rid}` }
              })
            ],
            activeRuns: [],
            hasMore: false
          }
        }
        if (req.method === 'GET' && req.path.endsWith('/members')) {
          return { roomId: req.path.split('/')[4], membershipVersion: '1', items: [], nextCursor: null }
        }
        if (req.method === 'DELETE' && req.path === '/api/v2/topics/top_del') {
          grpTopics = grpTopics.filter((t) => t.topicId !== 'top_del')
          return { topicId: 'top_del', parentRoomId: 'grp_mf5', deleted: true }
        }
        if (req.method === 'POST' && req.path === '/api/v2/topics/top_leave/leave') {
          grpTopics = grpTopics.map((t) => (t.topicId === 'top_leave' ? { ...t, joined: false } : t))
          return { topicId: 'top_leave', parentRoomId: 'grp_mf5', left: true }
        }
        return { items: [], nextCursor: null, users: {} }
      })

      await sessionStore.login({ username: 'alice', password: 'password123' })
      await chatStore.syncRooms()
      const epoch = sessionStore.sessionEpoch
      await chatStore.loadTopics('grp_mf5', { expectedEpoch: epoch })

      const noticeLog: string[] = []
      const stopNoticeWatch = watch(
        () => chatStore.topicNotice,
        (next) => {
          if (next) noticeLog.push(next)
        },
        { flush: 'sync' }
      )

      try {
        // 1) 404 驱逐路径：降级右栏话题条目（joined: false, hasUnreadMention: false）+ 重算父房聚合提醒 + 通过 selectRoom 加载父房并刷新话题列表（仅 1 次回退、1 次提示）
        await chatStore.selectTopic('grp_mf5', 'top_404')
        await flushPromises()
        expect(chatStore.sortedRooms.find((r) => r.roomId === 'grp_mf5')?.hasTopicUnreadMention).toBe(true)

        // 让服务端话题列表同步反映 top_404 已被降级，验证 404 后立即降级 + selectRoom 加载父房消息 & 刷新话题
        grpTopics = grpTopics.map((t) =>
          t.topicId === 'top_404' ? { ...t, joined: false, hasUnreadMention: false } : t
        )
        failTop404Messages = true
        parentMsgLoadCount = 0
        parentTopicLoadCount = 0
        noticeLog.length = 0
        chatStore.setTopicNotice(null)

        await expect(chatStore.loadRoomMessagesPage('top_404', { limit: 50, expectedEpoch: epoch })).rejects.toThrow()
        await flushPromises()

        expect(chatStore.activeRoomId).toBe('grp_mf5')
        expect(chatStore.activeParentRoomId).toBe('grp_mf5')
        expect(chatStore.topicsByParentRoom.grp_mf5?.find((t) => t.topicId === 'top_404')?.joined).toBe(false)
        expect(chatStore.topicsByParentRoom.grp_mf5?.find((t) => t.topicId === 'top_404')?.hasUnreadMention).toBe(false)
        expect(chatStore.sortedRooms.find((r) => r.roomId === 'grp_mf5')?.hasTopicUnreadMention).toBe(false)
        expect(parentMsgLoadCount).toBe(1)
        expect(parentTopicLoadCount).toBe(1)
        expect(noticeLog).toEqual(['当前话题已不可访问，已返回主对话'])

        // 2) 父房缺失时驱逐当前话题 -> 双焦点（activeRoomId 与 activeParentRoomId）同步清空
        await chatStore.loadTopics('grp_orphan', { expectedEpoch: epoch })
        await chatStore.selectTopic('grp_orphan', 'top_orphan')
        await flushPromises()
        expect(chatStore.activeRoomId).toBe('top_orphan')
        expect(chatStore.activeParentRoomId).toBe('grp_orphan')
        const withoutOrphanParent = { ...chatStore.roomsById }
        delete withoutOrphanParent.grp_orphan
        chatStore.roomsById = withoutOrphanParent

        await chatStore.evictRoomLocalState('top_orphan', epoch)
        expect(chatStore.activeRoomId).toBeNull()
        expect(chatStore.activeParentRoomId).toBeNull()

        // 3a) 主动删除话题：严格 1 次回退（selectRoom）、1 次提示
        await chatStore.selectTopic('grp_mf5', 'top_del')
        await flushPromises()
        parentMsgLoadCount = 0
        noticeLog.length = 0
        chatStore.setTopicNotice(null)
        await chatStore.deleteTopic('top_del')
        await flushPromises()
        expect(chatStore.activeRoomId).toBe('grp_mf5')
        expect(parentMsgLoadCount).toBe(1)
        expect(noticeLog).toEqual(['话题已删除，已返回主对话'])

        // 3b) 主动退出话题：严格 1 次回退、1 次提示
        await chatStore.selectTopic('grp_mf5', 'top_leave')
        await flushPromises()
        parentMsgLoadCount = 0
        noticeLog.length = 0
        chatStore.setTopicNotice(null)
        await chatStore.leaveTopic('top_leave')
        await flushPromises()
        expect(chatStore.activeRoomId).toBe('grp_mf5')
        expect(parentMsgLoadCount).toBe(1)
        expect(noticeLog).toEqual(['已退出话题，已返回主对话'])

        // 3c) WS TOPIC_DELETED：严格 1 次回退、1 次提示
        await chatStore.selectTopic('grp_mf5', 'top_ws_del')
        await flushPromises()
        parentMsgLoadCount = 0
        noticeLog.length = 0
        chatStore.setTopicNotice(null)
        grpTopics = grpTopics.filter((t) => t.topicId !== 'top_ws_del')
        await chatStore.handleRoomsChanged(
          { roomId: 'top_ws_del', parentRoomId: 'grp_mf5', topicId: 'top_ws_del', reason: 'TOPIC_DELETED' },
          epoch
        )
        await flushPromises()
        expect(chatStore.activeRoomId).toBe('grp_mf5')
        expect(parentMsgLoadCount).toBe(1)
        expect(noticeLog).toEqual(['当前话题已被删除，已返回主对话'])

        // 3d) WS TOPIC_MEMBER_CHANGED 被移出：严格 1 次回退、1 次提示
        await chatStore.selectTopic('grp_mf5', 'top_ws_kick')
        await flushPromises()
        parentMsgLoadCount = 0
        noticeLog.length = 0
        chatStore.setTopicNotice(null)
        grpTopics = grpTopics.map((t) => (t.topicId === 'top_ws_kick' ? { ...t, joined: false } : t))
        await chatStore.handleRoomsChanged(
          { roomId: 'top_ws_kick', parentRoomId: 'grp_mf5', topicId: 'top_ws_kick', reason: 'TOPIC_MEMBER_CHANGED' },
          epoch
        )
        await flushPromises()
        expect(chatStore.activeRoomId).toBe('grp_mf5')
        expect(parentMsgLoadCount).toBe(1)
        expect(noticeLog).toEqual(['你已离开该话题，已返回主对话'])
      } finally {
        stopNoticeWatch()
      }
    })
  })
})
