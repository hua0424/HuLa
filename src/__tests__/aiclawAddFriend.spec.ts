import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { beforeEach, describe, expect, it } from 'vitest'
import V2BotManagementPanel from '@/components/V2BotManagementPanel.vue'
import V2ContactsPane from '@/components/V2ContactsPane.vue'
import { resetV2CoreContextForTest } from '@/core/context'
import { useV2BotStore } from '@/core/stores/bot'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2ContactsStore } from '@/core/stores/contacts'
import { useV2SessionStore } from '@/core/stores/session'
import type { BotDetail, ContactItemDto, HostSummary, RoomSummaryDto } from '@/core/types'
import { createPlatformContainer } from '@/platform'
import { V2HttpError } from '@/platform/contracts/http'
import V2DesktopShellView from '@/views/V2DesktopShellView.vue'

function makeHost(overrides: Partial<HostSummary> = {}): HostSummary {
  return {
    hostId: 'h_owner_1',
    ownerId: 'usr_alice_01',
    displayName: '我的开发机',
    secretVersion: 1,
    online: true,
    osPlatform: 'win32',
    osArch: 'x64',
    frameworks: [],
    catalogVersion: '1',
    botCount: 0,
    enabled: true,
    lastSeenAt: '2026-12-20T12:00:00.000Z',
    createdAt: '2026-12-20T12:00:00.000Z',
    updatedAt: '2026-12-20T12:00:00.000Z',
    ...overrides
  }
}

function makeBot(overrides: Partial<BotDetail> = {}): BotDetail {
  return {
    botId: 'bot_owner_1',
    hostId: 'h_owner_1',
    ownerId: 'usr_alice_01',
    displayName: '我的代码助手',
    avatarUrl: null,
    persona: '严谨简洁',
    frameworkId: null,
    modelId: null,
    reasoningEffort: null,
    configVersion: '1',
    contextGeneration: '1',
    enabled: true,
    createdAt: '2026-12-20T12:00:00.000Z',
    updatedAt: '2026-12-20T12:00:00.000Z',
    ...overrides
  }
}

function makeBotContact(bot: BotDetail): ContactItemDto {
  return {
    user: {
      id: bot.botId,
      username: `bot_${bot.botId}`,
      displayName: bot.displayName,
      avatarUrl: bot.avatarUrl,
      accountType: 'BOT'
    },
    remark: null
  }
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('v2 #575/#602 owner enabled Bot row add-friend flow', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetV2CoreContextForTest()
    if (typeof localStorage !== 'undefined') {
      localStorage.clear()
    }
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.clear()
    }
  })

  it('completes full Desktop V2DesktopShellView flow: create enabled Bot -> add friend -> badge -> Contacts chat -> empty DIRECT room', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const chatStore = useV2ChatStore()
    sessionStore.bindPlatform(platform)

    const host = makeHost()
    const botsDb = new Map<string, BotDetail>()
    const contactsDb = new Map<string, ContactItemDto>()
    const roomsDb = new Map<string, RoomSummaryDto>()
    const recorded: Array<{ method: string; path: string; body: unknown; query: unknown }> = []

    platform.mockControls!.setHttpHandler((req) => {
      recorded.push({ method: req.method, path: req.path, body: req.body, query: req.query })

      if (req.method === 'GET' && req.path === '/api/v2/rooms') {
        return { items: Array.from(roomsDb.values()), nextCursor: null }
      }
      if (req.method === 'GET' && req.path === '/api/v2/contacts') {
        return { items: Array.from(contactsDb.values()), nextCursor: null }
      }
      if (req.method === 'GET' && req.path === '/api/v2/notifications') {
        return { items: [], nextCursor: null }
      }
      if (req.method === 'GET' && req.path === '/api/v2/blocks') {
        return { items: [] }
      }
      if (req.method === 'GET' && req.path === '/api/v2/hosts') {
        return { items: [host] }
      }
      if (req.method === 'GET' && req.path === '/api/v2/bots') {
        return { items: Array.from(botsDb.values()) }
      }
      if (req.method === 'POST' && req.path === '/api/v2/bots') {
        const body = req.body as { hostId: string; displayName: string; persona?: string; enabled?: boolean }
        const created = makeBot({
          botId: 'bot_owner_1',
          hostId: body.hostId,
          displayName: body.displayName,
          persona: body.persona ?? null,
          enabled: body.enabled ?? true
        })
        botsDb.set(created.botId, created)
        return { bot: created }
      }
      if (req.method === 'POST' && req.path === '/api/v2/contact-requests') {
        const body = req.body as { targetUserId: string }
        const bot = botsDb.get(body.targetUserId)!
        const contact = makeBotContact(bot)
        contactsDb.set(contact.user.id, contact)
        return { autoAccepted: true, contact }
      }
      if (req.method === 'POST' && req.path === '/api/v2/rooms/direct') {
        const body = req.body as { peerUserId: string }
        const roomId = `dir_${body.peerUserId}`
        if (!roomsDb.has(roomId)) {
          roomsDb.set(roomId, {
            roomId,
            roomType: 'DIRECT',
            peerUserId: body.peerUserId,
            name: '',
            avatarUrl: null,
            ownerId: null,
            updatedAt: '2026-12-20T12:00:00.000Z',
            memberEpoch: '1',
            membershipVersion: '1',
            roomLastSeq: '0',
            readSeq: '0',
            pinned: false,
            muted: false,
            remark: null,
            previewMessage: null,
            visibleUnreadCount: 0
          })
        }
        return {
          roomId,
          roomType: 'DIRECT',
          memberEpoch: '1',
          membershipVersion: '1'
        }
      }
      if (req.method === 'GET' && req.path === '/api/v2/rooms/dir_bot_owner_1/messages') {
        return {
          roomId: 'dir_bot_owner_1',
          memberEpoch: '1',
          membershipVersion: '1',
          roomLastSeq: '0',
          readSeq: '0',
          messages: [],
          activeRuns: [],
          hasMore: false
        }
      }
      if (req.method === 'GET' && req.path === '/api/v2/rooms/dir_bot_owner_1/members') {
        return {
          roomId: 'dir_bot_owner_1',
          membershipVersion: '1',
          items: [],
          nextCursor: null
        }
      }
      if (req.method === 'PUT' && req.path === '/api/v2/rooms/dir_bot_owner_1/read-position') {
        return { roomId: 'dir_bot_owner_1', readSeq: '0' }
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/v2/desktop/login', component: { template: '<div />' } },
        { path: '/v2/desktop/chat', meta: { layoutMode: 'desktop' }, component: V2DesktopShellView }
      ]
    })
    await router.push('/v2/desktop/chat')
    await router.isReady()

    const wrapper = mount(V2DesktopShellView, { global: { plugins: [router] } })
    await flushPromises()

    // 1) Switch to Bot tab and create an enabled Bot under the online Host (no per-bot secret!)
    await wrapper.get('[data-testid="v2-nav-bot"]').trigger('click')
    await flushPromises()

    await wrapper.get('[data-testid="v2-bot-open-create"]').trigger('click')
    await wrapper.get('[data-testid="v2-bot-form-name"]').setValue('我的代码助手')
    await wrapper.get('[data-testid="v2-bot-form"]').trigger('submit')
    await flushPromises()

    expect(wrapper.find('[data-testid="v2-host-secret-banner"]').exists()).toBe(false)

    // 2) Verify add-friend button exists
    const addBtn = wrapper.get('[data-testid="v2-bot-add-friend-bot_owner_1"]')
    expect(addBtn.text()).toBe('加好友')
    expect(addBtn.attributes('aria-label')).toBe('添加为好友')
    expect(wrapper.find('[data-testid="v2-bot-friend-badge-bot_owner_1"]').exists()).toBe(false)

    // 3) Click add-friend -> POST /api/v2/contact-requests { targetUserId: 'bot_owner_1' } -> autoAccepted syncs contacts
    await addBtn.trigger('click')
    await flushPromises()

    const contactReqs = recorded.filter((r) => r.method === 'POST' && r.path === '/api/v2/contact-requests')
    expect(contactReqs).toHaveLength(1)
    expect(contactReqs[0].body).toEqual({ targetUserId: 'bot_owner_1' })

    expect(wrapper.get('[data-testid="v2-bot-feedback"]').text()).toBe(
      '已将「我的代码助手」添加为好友，可在好友列表或此处发起私聊'
    )
    expect(wrapper.find('[data-testid="v2-bot-add-friend-bot_owner_1"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="v2-bot-friend-badge-bot_owner_1"]').text()).toBe('已是好友')

    // 4) Switch to Contacts tab -> click v2-contact-chat-bot_owner_1 -> enter unique DIRECT room with 0 messages sent
    await wrapper.get('[data-testid="v2-nav-contacts"]').trigger('click')
    await flushPromises()

    const chatBtn = wrapper.get('[data-testid="v2-contact-chat-bot_owner_1"]')
    await chatBtn.trigger('click')
    await flushPromises()

    expect(chatStore.activeRoomId).toBe('dir_bot_owner_1')
    expect(chatStore.activeRoom?.roomType).toBe('DIRECT')
    expect(chatStore.activeRoom?.peerUserId).toBe('bot_owner_1')
    const directRoomsForBot = Object.values(chatStore.roomsById).filter(
      (r) => r.roomType === 'DIRECT' && r.peerUserId === 'bot_owner_1'
    )
    expect(directRoomsForBot).toHaveLength(1)
    expect(chatStore.activeTimeline).toHaveLength(0)
    expect(recorded.filter((r) => r.method === 'POST' && r.path.endsWith('/messages'))).toHaveLength(0)

    wrapper.unmount()
  })

  it('hides the add-friend button when a Bot is disabled and not a friend', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    sessionStore.bindPlatform(platform)

    const disabledBot = makeBot({ botId: 'bot_disabled', displayName: '停用助手', enabled: false })
    platform.mockControls!.setHttpHandler((req) => {
      if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/blocks') return { items: [] }
      if (req.path === '/api/v2/hosts') return { items: [makeHost()] }
      if (req.path === '/api/v2/bots') return { items: [disabledBot] }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    const wrapper = mount(V2BotManagementPanel)
    await flushPromises()

    expect(wrapper.find('[data-testid="v2-bot-item-bot_disabled"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="v2-bot-add-friend-bot_disabled"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="v2-bot-friend-badge-bot_disabled"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('hides the add-friend button and renders the already-friend badge when the Bot is already in contacts', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    sessionStore.bindPlatform(platform)

    const friendBot = makeBot({ botId: 'bot_friend', displayName: '已是好友助手', enabled: true })
    platform.mockControls!.setHttpHandler((req) => {
      if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/contacts') return { items: [makeBotContact(friendBot)], nextCursor: null }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/blocks') return { items: [] }
      if (req.path === '/api/v2/hosts') return { items: [makeHost()] }
      if (req.path === '/api/v2/bots') return { items: [friendBot] }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    const wrapper = mount(V2BotManagementPanel)
    await flushPromises()

    expect(wrapper.find('[data-testid="v2-bot-add-friend-bot_friend"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="v2-bot-friend-badge-bot_friend"]').text()).toBe('已是好友')
    wrapper.unmount()
  })

  it('prevents duplicate POSTs on rapid double click while displaying loading state and disabled button', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    sessionStore.bindPlatform(platform)

    const bot = makeBot({ botId: 'bot_flight', displayName: '防重入助手', enabled: true })
    const contactsDb: ContactItemDto[] = []
    const inFlight = deferred<{ autoAccepted: boolean; contact: ContactItemDto }>()
    let postCount = 0

    platform.mockControls!.setHttpHandler((req) => {
      if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/contacts') return { items: contactsDb, nextCursor: null }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/blocks') return { items: [] }
      if (req.path === '/api/v2/hosts') return { items: [makeHost()] }
      if (req.path === '/api/v2/bots') return { items: [bot] }
      if (req.method === 'POST' && req.path === '/api/v2/contact-requests') {
        postCount += 1
        return inFlight.promise
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    const wrapper = mount(V2BotManagementPanel)
    await flushPromises()

    const btn = wrapper.get('[data-testid="v2-bot-add-friend-bot_flight"]')
    await btn.trigger('click')
    await btn.trigger('click')

    expect(postCount).toBe(1)
    expect(btn.text()).toBe('添加中...')
    expect((btn.element as HTMLButtonElement).disabled).toBe(true)

    const contact = makeBotContact(bot)
    contactsDb.push(contact)
    inFlight.resolve({ autoAccepted: true, contact })
    await flushPromises()

    expect(postCount).toBe(1)
    expect(wrapper.find('[data-testid="v2-bot-add-friend-bot_flight"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="v2-bot-friend-badge-bot_flight"]').text()).toBe('已是好友')
    wrapper.unmount()
  })

  it('renders visible v2-bot-error preserving server restriction message on 403 USER_BLOCKED', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    sessionStore.bindPlatform(platform)

    const bot = makeBot({ botId: 'bot_blocked', displayName: '受限助手', enabled: true })
    platform.mockControls!.setHttpHandler((req) => {
      if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/blocks') return { items: [] }
      if (req.path === '/api/v2/hosts') return { items: [makeHost()] }
      if (req.path === '/api/v2/bots') return { items: [bot] }
      if (req.method === 'POST' && req.path === '/api/v2/contact-requests') {
        throw new V2HttpError(403, 'USER_BLOCKED', '目标用户已存在拉黑限制 (USER_BLOCKED)', 'req_blocked_403')
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    const wrapper = mount(V2BotManagementPanel)
    await flushPromises()

    await wrapper.get('[data-testid="v2-bot-add-friend-bot_blocked"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-testid="v2-bot-error"]').text()).toContain('目标用户已存在拉黑限制 (USER_BLOCKED)')
    expect(wrapper.find('[data-testid="v2-bot-feedback"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="v2-bot-friend-badge-bot_blocked"]').exists()).toBe(false)
    const btn = wrapper.get('[data-testid="v2-bot-add-friend-bot_blocked"]')
    expect(btn.text()).toBe('加好友')
    expect((btn.element as HTMLButtonElement).disabled).toBe(false)
    wrapper.unmount()
  })

  it('discards stale success feedback and stale error without mutating new session state when sessionEpoch switches mid-flight', async () => {
    // 6a) Stale success
    {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const botStore = useV2BotStore()
      sessionStore.bindPlatform(platform)

      const aliceBot = makeBot({ botId: 'bot_alice', displayName: 'Alice 助手', enabled: true })
      const bobBot = makeBot({ botId: 'bot_bob', displayName: 'Bob 助手', enabled: true })
      const staleContactsSync = deferred<{ items: ContactItemDto[]; nextCursor: null }>()
      const bobAddFlight = deferred<{ autoAccepted: boolean; contact: ContactItemDto }>()
      let currentUser: 'alice' | 'bob' = 'alice'
      let contactsCallsAfterPost = 0
      let alicePosted = false

      platform.mockControls!.setHttpHandler((req) => {
        if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/blocks') return { items: [] }
        if (req.path === '/api/v2/hosts') return { items: [makeHost()] }
        if (req.path === '/api/v2/bots') {
          return { items: [currentUser === 'alice' ? aliceBot : bobBot] }
        }
        if (req.path === '/api/v2/contacts') {
          if (currentUser === 'alice' && alicePosted) {
            contactsCallsAfterPost += 1
            if (contactsCallsAfterPost === 1) return staleContactsSync.promise
          }
          return { items: [], nextCursor: null }
        }
        if (req.method === 'POST' && req.path === '/api/v2/contact-requests') {
          const body = req.body as { targetUserId: string }
          if (body.targetUserId === 'bot_alice') {
            alicePosted = true
            return { autoAccepted: true, contact: makeBotContact(aliceBot) }
          }
          return bobAddFlight.promise
        }
        return {}
      })

      await sessionStore.login({ username: 'alice', password: 'password123' })
      const wrapper = mount(V2BotManagementPanel)
      await flushPromises()

      await wrapper.get('[data-testid="v2-bot-add-friend-bot_alice"]').trigger('click')
      await flushPromises()

      currentUser = 'bob'
      await sessionStore.login({ username: 'bob', password: 'password123' })
      await botStore.loadHostsAndBots()
      await flushPromises()

      const bobBtn = wrapper.get('[data-testid="v2-bot-add-friend-bot_bob"]')
      await bobBtn.trigger('click')
      expect(bobBtn.text()).toBe('添加中...')
      expect((bobBtn.element as HTMLButtonElement).disabled).toBe(true)

      staleContactsSync.resolve({ items: [makeBotContact(aliceBot)], nextCursor: null })
      await flushPromises()

      expect(wrapper.find('[data-testid="v2-bot-feedback"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="v2-bot-error"]').exists()).toBe(false)
      expect(bobBtn.text()).toBe('添加中...')
      expect((bobBtn.element as HTMLButtonElement).disabled).toBe(true)

      bobAddFlight.resolve({ autoAccepted: false, contact: makeBotContact(bobBot) })
      await flushPromises()
      expect(wrapper.get('[data-testid="v2-bot-feedback"]').text()).toBe('已向「Bob 助手」发送好友申请')
      wrapper.unmount()
    }

    // 6b) Stale error rejected after sessionEpoch switch must not write into new session's error banner
    {
      setActivePinia(createPinia())
      resetV2CoreContextForTest()

      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const botStore = useV2BotStore()
      sessionStore.bindPlatform(platform)

      const aliceBot = makeBot({ botId: 'bot_alice_err', displayName: 'Alice 异常助手', enabled: true })
      const bobBot = makeBot({ botId: 'bot_bob_ok', displayName: 'Bob 正常助手', enabled: true })
      const staleErrFlight = deferred<never>()
      let currentUser: 'alice' | 'bob' = 'alice'

      platform.mockControls!.setHttpHandler((req) => {
        if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/blocks') return { items: [] }
        if (req.path === '/api/v2/hosts') return { items: [makeHost()] }
        if (req.path === '/api/v2/bots') {
          return { items: [currentUser === 'alice' ? aliceBot : bobBot] }
        }
        if (req.method === 'POST' && req.path === '/api/v2/contact-requests') {
          return staleErrFlight.promise
        }
        return {}
      })

      await sessionStore.login({ username: 'alice', password: 'password123' })
      const wrapper = mount(V2BotManagementPanel)
      await flushPromises()

      await wrapper.get('[data-testid="v2-bot-add-friend-bot_alice_err"]').trigger('click')

      currentUser = 'bob'
      await sessionStore.login({ username: 'bob', password: 'password123' })
      await botStore.loadHostsAndBots()
      await flushPromises()

      staleErrFlight.reject(new V2HttpError(403, 'USER_BLOCKED', '旧会话拉黑报错', 'req_stale_403'))
      await flushPromises()

      expect(wrapper.find('[data-testid="v2-bot-error"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="v2-bot-feedback"]').exists()).toBe(false)
      const bobBtn = wrapper.get('[data-testid="v2-bot-add-friend-bot_bob_ok"]')
      expect(bobBtn.text()).toBe('加好友')
      expect((bobBtn.element as HTMLButtonElement).disabled).toBe(false)
      wrapper.unmount()
    }
  })

  it('keeps GET /api/v2/users/search and V2ContactsPane search visibility unchanged (HUMAN-only server results)', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const contactsStore = useV2ContactsStore()
    sessionStore.bindPlatform(platform)

    const searchCalls: Array<{
      path: string
      query: Record<string, string | number | boolean | undefined> | undefined
    }> = []
    platform.mockControls!.setHttpHandler((req) => {
      if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/blocks') return { items: [] }
      if (req.method === 'GET' && req.path === '/api/v2/users/search') {
        searchCalls.push({ path: req.path, query: req.query })
        return {
          items: [
            {
              id: 'usr_bob_01',
              username: 'bob',
              displayName: 'Bob Human',
              avatarUrl: null,
              accountType: 'HUMAN'
            }
          ],
          nextCursor: null
        }
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    const wrapper = mount(V2ContactsPane)
    await flushPromises()

    await wrapper.get('[data-testid="v2-user-search-input"]').setValue('bob')
    await wrapper.get('[data-testid="v2-user-search-submit"]').trigger('click')
    await flushPromises()

    expect(searchCalls).toHaveLength(1)
    expect(searchCalls[0]).toEqual({
      path: '/api/v2/users/search',
      query: { q: 'bob', limit: 20 }
    })
    expect(contactsStore.searchResults).toHaveLength(1)
    expect(contactsStore.searchResults[0].accountType).toBe('HUMAN')
    expect(wrapper.find('[data-testid="v2-send-request-usr_bob_01"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="v2-search-bot-badge-usr_bob_01"]').exists()).toBe(false)
    wrapper.unmount()
  })
})
