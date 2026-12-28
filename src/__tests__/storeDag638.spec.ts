import { readdirSync, readFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { createPinia, setActivePinia, storeToRefs } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { formatBotTerminalTitle, resolveAccountLabel } from '@/core/accountLabel'
import { resetBotTerminalNotifier } from '@/core/botTerminalNotifier'
import * as coreContext from '@/core/context'
import { resetV2CoreContextForTest, runV2EpochResetHandlersSync } from '@/core/context'
import { useV2BotStore } from '@/core/stores/bot'
import { useV2BotAdminStore } from '@/core/stores/botAdmin'
import { useV2BotRuntimeStore } from '@/core/stores/botRuntime'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2ContactsStore } from '@/core/stores/contacts'
import { useV2SessionStore } from '@/core/stores/session'
import type { BotDetail, HostSummary } from '@/core/types'
import { createPlatformContainer } from '@/platform'
import type { LocalRoomRecord } from '@/platform/contracts/storage'

const STORES_DIR = resolve(process.cwd(), 'src/core/stores')
const ACCOUNT_LABEL_FILE = resolve(process.cwd(), 'src/core/accountLabel.ts')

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

function makeHost(hostId: string, displayName = 'Host A'): HostSummary {
  return {
    hostId,
    displayName,
    enabled: true,
    online: true,
    secretVersion: 1,
    osPlatform: 'linux',
    osArch: 'x64',
    frameworks: [],
    catalogVersion: '1',
    botCount: 1,
    createdAt: '2026-12-28T00:00:00.000Z',
    updatedAt: '2026-12-28T00:00:00.000Z'
  }
}

function makeBot(botId: string, hostId: string, enabled = true, displayName = 'Helper Bot'): BotDetail {
  return {
    botId,
    hostId,
    displayName,
    avatarUrl: null,
    description: 'desc',
    persona: null,
    sharePolicy: 'PRIVATE',
    frameworkId: 'codex',
    modelId: 'gpt-5',
    reasoningEffort: 'medium',
    contextGeneration: '1',
    enabled,
    online: true,
    configVersion: '1',
    createdAt: '2026-12-28T00:00:00.000Z',
    updatedAt: '2026-12-28T00:00:00.000Z'
  }
}

function makeLocalRoom(roomId: string, overrides: Partial<LocalRoomRecord> = {}): LocalRoomRecord {
  return {
    roomId,
    roomType: 'GROUP',
    name: 'DAG Test Group',
    avatarUrl: null,
    peerUserId: null,
    ownerId: 'u_alice',
    memberEpoch: '1',
    membershipVersion: '1',
    joinAfterSeq: '0',
    pinned: false,
    muted: false,
    roomLastSeq: '10',
    serverUnreadCount: 0,
    previewJson: null,
    updatedAt: '2026-12-28T00:00:00.000Z',
    ...overrides
  }
}

describe('v2/#638 5-layer unidirectional store DAG contract', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetV2CoreContextForTest()
    resetBotTerminalNotifier()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    resetBotTerminalNotifier()
  })

  describe('Group 1: Static 3-color DFS zero-cycle guard & layer directional invariants', () => {
    it('enforces zero circular imports across src/core/stores/*.ts and strict 5-layer boundaries', () => {
      const storeFiles = readdirSync(STORES_DIR)
        .filter((f) => f.endsWith('.ts'))
        .sort()
      const graph = new Map<string, string[]>()

      for (const file of storeFiles) {
        const modName = basename(file, '.ts')
        graph.set(modName, extractStoreImportTargets(resolve(STORES_DIR, file)))
      }

      // 3-color DFS must detect zero cycles
      expect(findCyclesThreeColorDfs(graph)).toEqual([])

      // Layer 0 modules have 0 store imports
      expect(graph.get('storeEvents')).toEqual([])
      expect(graph.get('groupAdminActions')).toEqual([])
      expect(extractStoreImportTargets(ACCOUNT_LABEL_FILE)).toEqual([])

      // Layer 1: contacts.ts has 0 imports of other store modules
      const contactsDeps = graph.get('contacts') ?? []
      for (const forbidden of ['chat', 'botAdmin', 'botRuntime', 'bot', 'session']) {
        expect(contactsDeps).not.toContain(forbidden)
      }

      // Layer 2: botAdmin.ts must not import chat / botRuntime / bot / session
      const botAdminDeps = graph.get('botAdmin') ?? []
      for (const forbidden of ['chat', 'botRuntime', 'bot', 'session']) {
        expect(botAdminDeps).not.toContain(forbidden)
      }

      // Layer 3: chat.ts must not import botRuntime / bot / session
      const chatDeps = graph.get('chat') ?? []
      for (const forbidden of ['botRuntime', 'bot', 'session']) {
        expect(chatDeps).not.toContain(forbidden)
      }
      expect(chatDeps).toContain('botAdmin')
      expect(chatDeps).toContain('groupAdminActions')

      // Layer 4: botRuntime.ts must not import bot facade or session
      const botRuntimeDeps = graph.get('botRuntime') ?? []
      for (const forbidden of ['bot', 'session']) {
        expect(botRuntimeDeps).not.toContain(forbidden)
      }

      // Layer 5: session.ts connects directly to the 4 domain stores without going through bot facade
      const sessionDeps = graph.get('session') ?? []
      expect(sessionDeps).not.toContain('bot')
      expect(sessionDeps).toEqual(expect.arrayContaining(['chat', 'contacts', 'botRuntime', 'botAdmin']))
    })
  })

  describe('Group 2: Pinia 3.0.4 thin facade reactivity, $state purity & single epoch registration', () => {
    it('keeps two-way reactivity for direct assignment, nested writes/deletes, storeToRefs, pure $state, and no duplicate epoch reset', () => {
      const regSpy = vi.spyOn(coreContext, 'registerV2EpochResetHandler')

      const adminStore = useV2BotAdminStore()
      const runtimeStore = useV2BotRuntimeStore()
      const callsAfterSubStores = regSpy.mock.calls.length
      expect(callsAfterSubStores).toBe(2)

      // Facade must not register a duplicate epoch reset handler
      const botStore = useV2BotStore()
      expect(regSpy.mock.calls.length).toBe(callsAfterSubStores)

      // Direct assignment via facade -> propagates to adminStore
      const h1 = makeHost('h_1', 'Host One')
      const b1 = makeBot('bot_1', 'h_1', true, 'Bot One')
      const b2 = makeBot('bot_2', 'h_1', false, 'Bot Two')
      botStore.hosts = [h1]
      botStore.selectedHostId = 'h_1'
      botStore.bots = [b1, b2]

      expect(adminStore.hosts).toEqual([h1])
      expect(adminStore.selectedHostId).toBe('h_1')
      expect(adminStore.bots).toEqual([b1, b2])
      expect(botStore.selectedHost?.hostId).toBe('h_1')
      expect(botStore.botsByHostId.h_1).toHaveLength(2)
      expect(botStore.selectedHostBots).toHaveLength(2)
      expect(botStore.enabledBots.map((b) => b.botId)).toEqual(['bot_1'])
      expect(botStore.ownedBotIds).toEqual(['bot_1'])
      expect(botStore.allOwnedBotIds).toEqual(['bot_1', 'bot_2'])

      // Nested write & delete via facade -> propagates to runtimeStore
      botStore.tasksByRoom.room_1 = {
        'm1::bot_1': {
          deliveryId: 'd1',
          messageId: 'm1',
          targetBotId: 'bot_1',
          state: 'RUNNING',
          version: '1',
          roomId: 'room_1',
          memberEpoch: '1',
          firstSeenAtMs: 1000,
          updatedAtMs: 1000,
          localUpdateSeq: 1,
          refreshing: false,
          refreshNotice: null,
          refreshBlocked: false,
          temporarilyPaused: false,
          statusUnconfirmed: false
        }
      }
      expect(runtimeStore.tasksByRoom.room_1?.['m1::bot_1']?.state).toBe('RUNNING')
      delete botStore.tasksByRoom.room_1
      expect(runtimeStore.tasksByRoom.room_1).toBeUndefined()

      // storeToRefs bidirectional reactivity
      const { bots: botsRef, tasksByRoom: tasksRef, ownedBotIds: ownedRef } = storeToRefs(botStore)
      botsRef.value = [b1]
      expect(adminStore.bots).toEqual([b1])
      expect(ownedRef.value).toEqual(['bot_1'])

      adminStore.bots = [b1, b2]
      expect(botsRef.value).toHaveLength(2)

      tasksRef.value = { room_2: {} }
      expect(runtimeStore.tasksByRoom.room_2).toEqual({})

      // Pinia 3.0.4 $state purity: all 6 read-only derived getters must NOT pollute writable $state
      const stateKeys = Object.keys(botStore.$state)
      for (const getterKey of [
        'selectedHost',
        'botsByHostId',
        'selectedHostBots',
        'enabledBots',
        'ownedBotIds',
        'allOwnedBotIds'
      ]) {
        expect(stateKeys).not.toContain(getterKey)
      }

      // Epoch reset clears both sub-stores cleanly via their own registered handlers
      runV2EpochResetHandlersSync()
      expect(adminStore.bots).toEqual([])
      expect(runtimeStore.tasksByRoom).toEqual({})
      expect(botStore.bots).toEqual([])
      expect(botStore.tasksByRoom).toEqual({})
    })
  })

  describe('Group 3: Event timing closure (same-tick sync vs awaited async)', () => {
    it('evicts botRuntime room state and botAdmin historyTurns synchronously in the same tick on room:evicted', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      sessionStore.bindPlatform(platform)
      const sess = await sessionStore.login({ username: 'alice', password: 'password123' })

      const chatStore = useV2ChatStore()
      const botAdminStore = useV2BotAdminStore()
      const botRuntimeStore = useV2BotRuntimeStore()

      chatStore.roomsById.grp_evict = makeLocalRoom('grp_evict', { memberEpoch: '3' })
      botRuntimeStore.ingestMessageDeliveries(
        'grp_evict',
        '3',
        'm_evict',
        [
          {
            deliveryId: 'd_evict',
            messageId: 'm_evict',
            targetBotId: 'bot_1',
            state: 'RUNNING',
            version: '1'
          }
        ],
        sess.sessionEpoch
      )
      botRuntimeStore.handleRunProgressFrame(
        {
          roomId: 'grp_evict',
          triggerMessageId: 'm_evict',
          botId: 'bot_1',
          chunkSeq: 1,
          text: 'working...'
        },
        sess.sessionEpoch
      )
      botAdminStore.historyBotId = 'bot_1'
      botAdminStore.historySessions = [
        {
          roomKey: 'rk_evict',
          roomId: 'grp_evict',
          roomType: 'GROUP',
          roomName: 'DAG Test Group',
          lastTurnAt: '2026-12-28T00:00:00.000Z',
          turnCount: 1
        }
      ]
      botAdminStore.selectedHistoryRoomKey = 'rk_evict'
      botAdminStore.historyTurns = [
        {
          turnId: 't_1',
          runId: 'run_1',
          state: 'COMPLETED',
          resultText: 'done',
          at: '2026-12-28T00:00:00.000Z'
        }
      ]

      // Trigger eviction WITHOUT awaiting: assertions MUST hold in the exact same tick (0 microtask delay)
      const evictPromise = chatStore.evictRoomLocalState('grp_evict', sess.sessionEpoch)
      expect(botRuntimeStore.tasksByRoom.grp_evict).toBeUndefined()
      expect(botRuntimeStore.getBusyRunsForRoom('grp_evict')).toEqual([])
      expect(botRuntimeStore.getRunProgressForRoom('grp_evict')).toEqual([])
      expect(botAdminStore.selectedHistoryRoomKey).toBeNull()
      expect(botAdminStore.historyTurns).toEqual([])

      await evictPromise
    })

    it('completes contact:block-changed (sync) and contact:room-invite-accepted / contact:remark-updated / room:members-changed (async awaited) closures', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      let roomListSyncedCount = 0
      let roomMessagesLoadedCount = 0
      platform.mockControls!.setHttpHandler((req) => {
        if (req.method === 'GET' && req.path === '/api/v2/rooms') {
          roomListSyncedCount += 1
          return {
            botMode: 'ALL',
            items: [
              {
                roomId: 'dm_bob',
                roomType: 'DIRECT',
                name: 'Bob',
                avatarUrl: null,
                peerUserId: 'u_bob',
                ownerId: null,
                memberEpoch: '1',
                membershipVersion: '1',
                pinned: false,
                muted: false,
                roomLastSeq: '2',
                readSeq: '2',
                visibleUnreadCount: 0,
                remark: null,
                previewMessage: null,
                updatedAt: '2026-12-28T00:00:00.000Z'
              },
              {
                roomId: 'grp_invited',
                roomType: 'GROUP',
                name: 'Invited Group',
                avatarUrl: null,
                peerUserId: null,
                ownerId: 'u_bob',
                memberEpoch: '1',
                membershipVersion: '1',
                pinned: false,
                muted: false,
                roomLastSeq: '1',
                readSeq: '0',
                visibleUnreadCount: 0,
                remark: null,
                previewMessage: null,
                updatedAt: '2026-12-28T00:01:00.000Z'
              }
            ],
            nextCursor: null
          }
        }
        if (req.method === 'GET' && req.path === '/api/v2/contacts') {
          return {
            items: [
              {
                user: {
                  id: 'u_bob',
                  username: 'bob',
                  displayName: 'Bob',
                  avatarUrl: null,
                  accountType: 'HUMAN'
                },
                remark: null
              }
            ],
            nextCursor: null
          }
        }
        if (req.method === 'GET' && req.path === '/api/v2/notifications') {
          return { items: [], nextCursor: null }
        }
        if (req.method === 'GET' && req.path === '/api/v2/blocks') {
          return { items: [] }
        }
        if (req.method === 'POST' && req.path === '/api/v2/users/batch') {
          return { users: {} }
        }
        if (req.method === 'PATCH' && req.path === '/api/v2/contacts/u_bob/remark') {
          return { peerUserId: 'u_bob', remark: '最佳拍档' }
        }
        if (req.method === 'PUT' && req.path === '/api/v2/room-invites/inv_1/decision') {
          return {
            inviteId: 'inv_1',
            roomId: 'grp_invited',
            targetUserId: platform.auth.getSession()?.account.id ?? 'u_alice',
            status: 'ACCEPTED'
          }
        }
        if (req.method === 'PUT' && req.path === '/api/v2/blocks/u_bob') {
          return { userId: 'u_bob', blocked: true }
        }
        if (req.method === 'GET' && req.path.endsWith('/members')) {
          return { items: [], nextCursor: null }
        }
        if (req.method === 'GET' && req.path.endsWith('/messages')) {
          roomMessagesLoadedCount += 1
          return {
            roomId: req.path.split('/')[4],
            memberEpoch: '1',
            membershipVersion: '1',
            roomLastSeq: '2',
            readSeq: '2',
            messages: [],
            activeRuns: [],
            hasMore: false
          }
        }
        return {}
      })

      const sessionStore = useV2SessionStore()
      sessionStore.bindPlatform(platform)
      const sess = await sessionStore.login({ username: 'alice', password: 'password123' })

      const chatStore = useV2ChatStore()
      const contactsStore = useV2ContactsStore()
      const botRuntimeStore = useV2BotRuntimeStore()

      // 1) contact:room-invite-accepted (async awaited): chat.syncRooms completes before decideRoomInvite resolves
      delete chatStore.roomsById.grp_invited
      const syncCountBeforeInvite = roomListSyncedCount
      await contactsStore.decideRoomInvite('inv_1', 'accept')
      expect(roomListSyncedCount).toBeGreaterThan(syncCountBeforeInvite)
      expect(chatStore.roomsById.grp_invited?.name).toBe('Invited Group')

      // 2) contact:remark-updated (async awaited): direct room remark updated before updateRemark resolves
      await contactsStore.updateRemark('u_bob', '最佳拍档')
      const dmView = chatStore.sortedRooms.find((r) => r.roomId === 'dm_bob')
      expect(dmView?.remark).toBe('最佳拍档')
      expect(dmView?.displayName).toBe('最佳拍档')

      // 3) contact:block-changed (sync): clears direct pendingReply & triggers non-group reload
      chatStore.activeRoomId = 'dm_bob'
      chatStore.setPendingReply('dm_bob', {
        key: 'm_bob',
        roomId: 'dm_bob',
        messageId: 'm_bob',
        clientMessageId: null,
        seq: '2',
        senderId: 'u_bob',
        senderType: 'HUMAN',
        kind: 'TEXT',
        body: { text: 'hi' },
        text: 'hi',
        mentions: [],
        inReplyTo: null,
        committedAt: '2026-12-28T00:00:00.000Z',
        createdAtMs: Date.now(),
        status: 'SENT',
        isSelf: false,
        errorCode: null
      })
      const loadCountBeforeBlock = roomMessagesLoadedCount
      await contactsStore.setBlocked('u_bob', true)
      expect(chatStore.pendingReplyByRoom.dm_bob).toBeUndefined()
      await Promise.resolve()
      expect(roomMessagesLoadedCount).toBeGreaterThan(loadCountBeforeBlock)

      // 4) room:members-changed (async awaited): reloads latest room messages when botRuntime has active busy/tasks
      chatStore.activeRoomId = 'grp_invited'
      botRuntimeStore.hydrateRoomActiveRuns(
        'grp_invited',
        '1',
        [{ messageId: 'm_busy', targetBotId: 'bot_1', state: 'BUSY' }],
        sess.sessionEpoch
      )
      const loadCountBeforeMembersChanged = roomMessagesLoadedCount
      await chatStore.handleRoomsChanged(
        { roomId: 'grp_invited', reason: 'MEMBER_REMOVED', membershipVersion: '2' },
        sess.sessionEpoch
      )
      expect(roomMessagesLoadedCount).toBe(loadCountBeforeMembersChanged + 1)
    })
  })

  describe('Group 4: T01 account-switch isolation & unified account label equivalence', () => {
    it('synchronously clears all 4 sub-stores on sessionEpoch switch while preserving storeEvents subscriptions for next login', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      platform.mockControls!.setHttpHandler((req) => {
        if (req.method === 'GET' && req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
        if (req.method === 'GET' && req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
        if (req.method === 'GET' && req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
        if (req.method === 'GET' && req.path === '/api/v2/blocks') return { items: [] }
        if (req.method === 'PATCH' && req.path === '/api/v2/contacts/u_peer/remark') {
          return { peerUserId: 'u_peer', remark: '二次登录备注' }
        }
        return {}
      })

      const sessionStore = useV2SessionStore()
      sessionStore.bindPlatform(platform)
      const sess1 = await sessionStore.login({ username: 'alice', password: 'password123' })

      const chatStore = useV2ChatStore()
      const contactsStore = useV2ContactsStore()
      const botAdminStore = useV2BotAdminStore()
      const botRuntimeStore = useV2BotRuntimeStore()

      // Seed state in all 4 sub-stores
      chatStore.roomsById.r_alice = makeLocalRoom('r_alice')
      contactsStore.contacts = [
        {
          user: { id: 'u_peer', username: 'peer', displayName: 'Peer', avatarUrl: null, accountType: 'HUMAN' },
          remark: 'old'
        }
      ]
      botAdminStore.hosts = [makeHost('h_alice')]
      botAdminStore.bots = [makeBot('bot_alice', 'h_alice')]
      botAdminStore.selectedHistoryRoomKey = 'r_alice'
      botAdminStore.historyTurns = [
        { turnId: 't_old', runId: 'r_old', state: 'COMPLETED', resultText: 'old', at: '2026-12-28T00:00:00.000Z' }
      ]
      botRuntimeStore.ingestMessageDeliveries(
        'r_alice',
        '1',
        'm_1',
        [{ deliveryId: 'd_1', messageId: 'm_1', targetBotId: 'bot_alice', state: 'RUNNING', version: '1' }],
        sess1.sessionEpoch
      )

      // Bump sessionEpoch synchronously -> all 4 sub-stores must clear in the exact same tick
      platform.sessionEpoch.bump('switch')
      expect(Object.keys(chatStore.roomsById)).toEqual([])
      expect(contactsStore.contacts).toEqual([])
      expect(botAdminStore.hosts).toEqual([])
      expect(botAdminStore.bots).toEqual([])
      expect(botAdminStore.historyTurns).toEqual([])
      expect(botRuntimeStore.tasksByRoom).toEqual({})
      expect(botRuntimeStore.busyByRoom).toEqual({})
      expect(botRuntimeStore.runProgressByRoom).toEqual({})

      // Re-login in new epoch: storeEvents wiring must STILL be active (not cleared on account switch)
      const sess2 = await sessionStore.login({ username: 'bob', password: 'password123' })
      chatStore.roomsById.r_bob = makeLocalRoom('r_bob', {
        roomType: 'DIRECT',
        peerUserId: 'u_peer',
        name: 'Peer'
      })
      botAdminStore.selectedHistoryRoomKey = 'r_bob'
      botAdminStore.historyTurns = [
        { turnId: 't_bob', runId: 'r_bob', state: 'COMPLETED', resultText: 'bob', at: '2026-12-28T00:00:00.000Z' }
      ]
      botRuntimeStore.ingestMessageDeliveries(
        'r_bob',
        '1',
        'm_bob',
        [{ deliveryId: 'd_bob', messageId: 'm_bob', targetBotId: 'bot_bob', state: 'RUNNING', version: '1' }],
        sess2.sessionEpoch
      )

      // Post-relogin contact:remark-updated still propagates to chatStore
      await contactsStore.updateRemark('u_peer', '二次登录备注')
      expect(chatStore.sortedRooms.find((r) => r.roomId === 'r_bob')?.remark).toBe('二次登录备注')

      // Post-relogin room:evicted still synchronously clears both botRuntime and botAdmin.historyTurns
      const evict2 = chatStore.evictRoomLocalState('r_bob', sess2.sessionEpoch)
      expect(botRuntimeStore.tasksByRoom.r_bob).toBeUndefined()
      expect(botAdminStore.historyTurns).toEqual([])
      await evict2
    })

    it('matches unified resolveAccountLabel & formatBotTerminalTitle precedence across chat, botRuntime (with direct remark), and V2ChatPane', async () => {
      // 1) Pure precedence rules
      expect(
        resolveAccountLabel('bot_1', {
          member: {
            nicknameInRoom: '群内昵称',
            user: { id: 'bot_1', username: 'bot1', displayName: '展示名', avatarUrl: null, accountType: 'BOT' }
          },
          remark: '好友备注',
          user: { displayName: '用户展示名', username: 'bot1' },
          botDisplayName: 'Bot管理名',
          directRoomName: '房间名'
        })
      ).toBe('群内昵称')

      expect(
        resolveAccountLabel('bot_1', {
          remark: '  好友备注  ',
          user: { displayName: '用户展示名', username: 'bot1' },
          botDisplayName: 'Bot管理名'
        })
      ).toBe('好友备注')

      expect(
        resolveAccountLabel('bot_1', {
          remark: '   ',
          user: { displayName: '', username: 'bot_username' },
          botDisplayName: 'Bot管理名'
        })
      ).toBe('bot_username')

      expect(
        resolveAccountLabel('bot_1', {
          botDisplayName: 'Bot管理名',
          directRoomName: '房间名'
        })
      ).toBe('Bot管理名')

      expect(
        resolveAccountLabel('u_peer', {
          peerUser: { id: 'u_peer', displayName: 'PeerDisplay', username: 'peer' }
        })
      ).toBe('PeerDisplay')

      expect(
        resolveAccountLabel('u_me', {
          currentUserId: 'u_me',
          selfFallback: '我'
        })
      ).toBe('我')

      expect(resolveAccountLabel('u_unknown')).toBe('u_unknown')

      // 2) formatBotTerminalTitle equivalence
      expect(formatBotTerminalTitle({ roomId: 'g1', roomType: 'GROUP', name: '架构群' }, '小助手')).toBe(
        '架构群 · 小助手'
      )
      expect(formatBotTerminalTitle({ roomId: 'g1', roomType: 'GROUP', name: '' }, '小助手')).toBe('g1 · 小助手')
      expect(formatBotTerminalTitle({ roomId: 'd1', roomType: 'DIRECT', name: '小助手' }, '专属备注')).toBe('专属备注')
      expect(formatBotTerminalTitle(null, '小助手')).toBe('小助手')

      // 3) botRuntime FAILED notification aligns direct-room remark priority with chat.ts
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      sessionStore.bindPlatform(platform)
      const sess = await sessionStore.login({ username: 'alice', password: 'password123' })

      const chatStore = useV2ChatStore()
      const contactsStore = useV2ContactsStore()
      const botRuntimeStore = useV2BotRuntimeStore()

      chatStore.roomsById.dm_bot = makeLocalRoom('dm_bot', {
        roomType: 'DIRECT',
        peerUserId: 'bot_dm',
        name: '原Bot名',
        muted: false
      })
      contactsStore.contacts = [
        {
          user: { id: 'bot_dm', username: 'botdm', displayName: '原Bot名', avatarUrl: null, accountType: 'BOT' },
          remark: '我的专属Bot备注'
        }
      ]
      contactsStore.cacheUsers([contactsStore.contacts[0].user])

      const hiddenDesc = Object.getOwnPropertyDescriptor(document, 'hidden')
      const secureDesc = Object.getOwnPropertyDescriptor(window, 'isSecureContext')
      const origNotification = globalThis.Notification
      const capturedTitles: string[] = []

      class FakeNotification {
        static permission: NotificationPermission = 'granted'
        onclick: (() => void) | null = null
        constructor(title: string) {
          capturedTitles.push(title)
        }
        close() {}
      }

      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
      Object.defineProperty(window, 'isSecureContext', { configurable: true, get: () => true })
      ;(globalThis as unknown as { Notification: typeof Notification }).Notification =
        FakeNotification as unknown as typeof Notification

      try {
        botRuntimeStore.handleTaskUpdatedFrame(
          {
            roomId: 'dm_bot',
            memberEpoch: '1',
            messageId: 'm_fail',
            task: {
              deliveryId: 'd_fail',
              messageId: 'm_fail',
              targetBotId: 'bot_dm',
              state: 'FAILED',
              version: '2',
              failureSummary: 'timeout'
            }
          },
          sess.sessionEpoch
        )
        expect(capturedTitles).toEqual(['我的专属Bot备注'])
      } finally {
        if (hiddenDesc) Object.defineProperty(document, 'hidden', hiddenDesc)
        else delete (document as { hidden?: boolean }).hidden
        if (secureDesc) Object.defineProperty(window, 'isSecureContext', secureDesc)
        else delete (window as { isSecureContext?: boolean }).isSecureContext
        ;(globalThis as unknown as { Notification: typeof Notification }).Notification = origNotification
      }
    })
  })
})
