import { readdirSync, readFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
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
        if (req.method === 'GET' && req.path === '/api/v2/topics/top_dm_my_bot/bot-workspaces') {
          return { topicId: 'top_dm_my_bot', items: [workspaceState] }
        }
        if (req.method === 'PUT' && req.path === `/api/v2/topics/top_dm_my_bot/bot-workspaces/${myBot.botId}`) {
          const body = req.body as { customCwd: string | null }
          workspacePutCalls.push(body.customCwd)
          if (body.customCwd === 'bad-invalid') {
            throw new V2HttpError(400, 'WORKSPACE_PATH_INVALID', 'invalid workspace path', 'req-ws-400')
          }
          workspaceState = {
            ...workspaceState,
            customCwd: body.customCwd,
            workspaceGeneration: '3'
          }
          return {
            topicId: 'top_dm_my_bot',
            botId: myBot.botId,
            customCwd: body.customCwd,
            workspaceGeneration: '3',
            updatedAt: '2026-12-30T11:00:00.000Z'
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

        // 2) 点击未加入群话题 -> 展示引导卡，隐藏正文与输入区，右侧只读成员预览
        await wrapper.get('[data-testid="v2-topic-item-top_unjoined"] button').trigger('click')
        await flushPromises()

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

        // 3) 切换私聊（本人 Bot）-> 单栏无双 Tab，进入话题后展示「本话题 Bot 工作目录」配置卡
        await wrapper.get('[data-testid="v2-room-item-dm_my_bot"]').trigger('click')
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-rail-group-tabs"]').exists()).toBe(false)
        expect(wrapper.find('[data-testid="v2-topic-bot-workspace-card"]').exists()).toBe(false)

        await wrapper.get('[data-testid="v2-topic-item-top_dm_my_bot"] button').trigger('click')
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-topic-bot-workspace-card"]').exists()).toBe(true)

        // 桌面右键私聊话题行 -> 仅含「重命名 / 删除话题」，无「退出话题」
        await wrapper.get('[data-testid="v2-topic-item-top_dm_my_bot"]').trigger('contextmenu')
        await nextTick()
        expect(wrapper.find('[data-testid="v2-topic-context-menu"]').exists()).toBe(true)
        expect(wrapper.find('[data-testid="v2-topic-action-rename"]').exists()).toBe(true)
        expect(wrapper.find('[data-testid="v2-topic-action-delete"]').exists()).toBe(true)
        expect(wrapper.find('[data-testid="v2-topic-action-leave"]').exists()).toBe(false)

        // 已有对话记录修改路径 -> 弹出确认重置上下文弹窗，确认后提交 PUT
        await wrapper.get('[data-testid="v2-topic-bot-cwd-input"]').setValue('D:\\projects\\topic-646')
        await wrapper.get('[data-testid="v2-topic-bot-cwd-save"]').trigger('click')
        await nextTick()
        expect(wrapper.find('[data-testid="v2-topic-cwd-confirm-dialog"]').exists()).toBe(true)
        expect(workspacePutCalls).toEqual([])

        await wrapper.get('[data-testid="v2-topic-cwd-confirm-ok"]').trigger('click')
        await flushPromises()
        expect(workspacePutCalls).toEqual(['D:\\projects\\topic-646'])
        expect(wrapper.find('[data-testid="v2-topic-cwd-confirm-dialog"]').exists()).toBe(false)

        // 4) 他人 Bot 私聊话题 -> 严禁展示工作目录配置卡
        await wrapper.get('[data-testid="v2-room-item-dm_other_bot"]').trigger('click')
        await flushPromises()
        await wrapper.get('[data-testid="v2-topic-item-top_dm_other_bot"] button').trigger('click')
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-topic-bot-workspace-card"]').exists()).toBe(false)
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
})
