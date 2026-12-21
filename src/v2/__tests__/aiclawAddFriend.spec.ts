import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { beforeEach, describe, expect, it } from 'vitest'
import V2AiclawPanel from '@/v2/components/V2AiclawPanel.vue'
import V2ContactsPane from '@/v2/components/V2ContactsPane.vue'
import { resetV2CoreContextForTest } from '@/v2/core/context'
import { useV2AiclawStore } from '@/v2/core/stores/aiclaw'
import { useV2ChatStore } from '@/v2/core/stores/chat'
import { useV2ContactsStore } from '@/v2/core/stores/contacts'
import { useV2SessionStore } from '@/v2/core/stores/session'
import type { AiclawInstanceDto, ContactItemDto, RoomSummaryDto } from '@/v2/core/types'
import { createPlatformContainer } from '@/v2/platform'
import { V2HttpError } from '@/v2/platform/contracts/http'
import V2ShellView from '@/v2/views/V2ShellView.vue'

function makeInstance(overrides: Partial<AiclawInstanceDto> = {}): AiclawInstanceDto {
  return {
    aiclawId: 'ac_owner_1',
    displayName: '我的代码助手',
    avatarUrl: null,
    persona: '严谨简洁',
    configVersion: '1',
    enabled: true,
    ...overrides
  }
}

function makeAiclawContact(inst: AiclawInstanceDto): ContactItemDto {
  return {
    user: {
      id: inst.aiclawId,
      username: `aiclaw_${inst.aiclawId}`,
      displayName: inst.displayName,
      avatarUrl: inst.avatarUrl,
      accountType: 'AICLAW'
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

describe('v2 #575 owner enabled AIClaw row add-friend flow', () => {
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

  it('completes full H5 V2ShellView flow: create enabled AIClaw -> dismiss secret -> add friend -> badge -> Contacts chat -> empty DIRECT room', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const chatStore = useV2ChatStore()
    sessionStore.bindPlatform(platform)

    const instancesDb = new Map<string, AiclawInstanceDto>()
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
      if (req.method === 'GET' && req.path === '/api/v2/aiclaw/instances') {
        return { items: Array.from(instancesDb.values()) }
      }
      if (req.method === 'POST' && req.path === '/api/v2/aiclaw/instances') {
        const body = req.body as { displayName: string; persona?: string; enabled?: boolean }
        const created = makeInstance({
          aiclawId: 'ac_owner_1',
          displayName: body.displayName,
          persona: body.persona ?? null,
          enabled: body.enabled ?? true
        })
        instancesDb.set(created.aiclawId, created)
        return { ...created, instanceSecret: 'mock_once_placeholder_secret' }
      }
      if (req.method === 'POST' && req.path === '/api/v2/contact-requests') {
        const body = req.body as { targetUserId: string }
        const inst = instancesDb.get(body.targetUserId)!
        const contact = makeAiclawContact(inst)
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
      if (req.method === 'GET' && req.path === '/api/v2/rooms/dir_ac_owner_1/messages') {
        return {
          roomId: 'dir_ac_owner_1',
          memberEpoch: '1',
          membershipVersion: '1',
          roomLastSeq: '0',
          readSeq: '0',
          messages: [],
          activeRuns: [],
          hasMore: false
        }
      }
      if (req.method === 'GET' && req.path === '/api/v2/rooms/dir_ac_owner_1/members') {
        return {
          roomId: 'dir_ac_owner_1',
          membershipVersion: '1',
          items: [],
          nextCursor: null
        }
      }
      if (req.method === 'PUT' && req.path === '/api/v2/rooms/dir_ac_owner_1/read-position') {
        return { roomId: 'dir_ac_owner_1', readSeq: '0' }
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/v2/login', component: { template: '<div />' } },
        { path: '/v2/home', component: V2ShellView }
      ]
    })
    await router.push('/v2/home')
    await router.isReady()

    const wrapper = mount(V2ShellView, { global: { plugins: [router] } })
    await flushPromises()

    // 1) Switch to Aiclaw tab and create an enabled instance
    await wrapper.get('[data-testid="v2-tab-aiclaw"]').trigger('click')
    await flushPromises()

    await wrapper.get('[data-testid="v2-aiclaw-open-create"]').trigger('click')
    await wrapper.get('[data-testid="v2-aiclaw-form-name"]').setValue('我的代码助手')
    await wrapper.get('[data-testid="v2-aiclaw-form"]').trigger('submit')
    await flushPromises()

    // 2) Dismiss one-time secret banner
    expect(wrapper.find('[data-testid="v2-aiclaw-secret-banner"]').exists()).toBe(true)
    await wrapper.get('[data-testid="v2-aiclaw-secret-dismiss"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="v2-aiclaw-secret-banner"]').exists()).toBe(false)

    // 3) Verify add-friend button exists (and no direct message button inside V2AiclawPanel)
    const addBtn = wrapper.get('[data-testid="v2-aiclaw-add-friend-ac_owner_1"]')
    expect(addBtn.text()).toBe('加好友')
    expect(addBtn.attributes('aria-label')).toBe('添加为好友')
    expect(wrapper.find('[data-testid="v2-aiclaw-friend-badge-ac_owner_1"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="v2-aiclaw-panel"]').text()).not.toContain('发消息')

    // 4) Click add-friend -> POST /api/v2/contact-requests { targetUserId: 'ac_owner_1' } -> autoAccepted syncs contacts
    await addBtn.trigger('click')
    await flushPromises()

    const contactReqs = recorded.filter((r) => r.method === 'POST' && r.path === '/api/v2/contact-requests')
    expect(contactReqs).toHaveLength(1)
    expect(contactReqs[0].body).toEqual({ targetUserId: 'ac_owner_1' })

    expect(wrapper.get('[data-testid="v2-aiclaw-feedback"]').text()).toBe(
      '已将「我的代码助手」添加为好友，可在好友列表发起私聊'
    )
    expect(wrapper.find('[data-testid="v2-aiclaw-add-friend-ac_owner_1"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="v2-aiclaw-friend-badge-ac_owner_1"]').text()).toBe('已是好友')

    // 5) Switch to Contacts tab -> click v2-contact-chat-ac_owner_1 -> enter unique DIRECT room with 0 messages sent
    await wrapper.get('[data-testid="v2-tab-contacts"]').trigger('click')
    await flushPromises()

    const chatBtn = wrapper.get('[data-testid="v2-contact-chat-ac_owner_1"]')
    await chatBtn.trigger('click')
    await flushPromises()

    expect(chatStore.activeRoomId).toBe('dir_ac_owner_1')
    expect(chatStore.activeRoom?.roomType).toBe('DIRECT')
    expect(chatStore.activeRoom?.peerUserId).toBe('ac_owner_1')
    const directRoomsForBot = Object.values(chatStore.roomsById).filter(
      (r) => r.roomType === 'DIRECT' && r.peerUserId === 'ac_owner_1'
    )
    expect(directRoomsForBot).toHaveLength(1)
    expect(chatStore.activeTimeline).toHaveLength(0)
    expect(recorded.filter((r) => r.method === 'POST' && r.path.endsWith('/messages'))).toHaveLength(0)

    wrapper.unmount()
  })

  it('hides the add-friend button when an instance is disabled and not a friend', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    sessionStore.bindPlatform(platform)

    const disabledInst = makeInstance({ aiclawId: 'ac_disabled', displayName: '停用助手', enabled: false })
    platform.mockControls!.setHttpHandler((req) => {
      if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/blocks') return { items: [] }
      if (req.path === '/api/v2/aiclaw/instances') return { items: [disabledInst] }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    const wrapper = mount(V2AiclawPanel)
    await flushPromises()

    expect(wrapper.find('[data-testid="v2-aiclaw-item-ac_disabled"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="v2-aiclaw-add-friend-ac_disabled"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="v2-aiclaw-friend-badge-ac_disabled"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('hides the add-friend button and renders the already-friend badge when the instance is already in contacts', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    sessionStore.bindPlatform(platform)

    const friendInst = makeInstance({ aiclawId: 'ac_friend', displayName: '已是好友助手', enabled: true })
    platform.mockControls!.setHttpHandler((req) => {
      if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/contacts') return { items: [makeAiclawContact(friendInst)], nextCursor: null }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/blocks') return { items: [] }
      if (req.path === '/api/v2/aiclaw/instances') return { items: [friendInst] }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    const wrapper = mount(V2AiclawPanel)
    await flushPromises()

    expect(wrapper.find('[data-testid="v2-aiclaw-add-friend-ac_friend"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="v2-aiclaw-friend-badge-ac_friend"]').text()).toBe('已是好友')
    wrapper.unmount()
  })

  it('prevents duplicate POSTs on rapid double click while displaying loading state and disabled button', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    sessionStore.bindPlatform(platform)

    const inst = makeInstance({ aiclawId: 'ac_flight', displayName: '防重入助手', enabled: true })
    const contactsDb: ContactItemDto[] = []
    const inFlight = deferred<{ autoAccepted: boolean; contact: ContactItemDto }>()
    let postCount = 0

    platform.mockControls!.setHttpHandler((req) => {
      if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/contacts') return { items: contactsDb, nextCursor: null }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/blocks') return { items: [] }
      if (req.path === '/api/v2/aiclaw/instances') return { items: [inst] }
      if (req.method === 'POST' && req.path === '/api/v2/contact-requests') {
        postCount += 1
        return inFlight.promise
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    const wrapper = mount(V2AiclawPanel)
    await flushPromises()

    const btn = wrapper.get('[data-testid="v2-aiclaw-add-friend-ac_flight"]')
    await btn.trigger('click')
    await btn.trigger('click')

    expect(postCount).toBe(1)
    expect(btn.text()).toBe('添加中...')
    expect((btn.element as HTMLButtonElement).disabled).toBe(true)

    const contact = makeAiclawContact(inst)
    contactsDb.push(contact)
    inFlight.resolve({ autoAccepted: true, contact })
    await flushPromises()

    expect(postCount).toBe(1)
    expect(wrapper.find('[data-testid="v2-aiclaw-add-friend-ac_flight"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="v2-aiclaw-friend-badge-ac_flight"]').text()).toBe('已是好友')
    wrapper.unmount()
  })

  it('renders visible v2-aiclaw-error preserving server restriction message on 403 USER_BLOCKED', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    sessionStore.bindPlatform(platform)

    const inst = makeInstance({ aiclawId: 'ac_blocked', displayName: '受限助手', enabled: true })
    platform.mockControls!.setHttpHandler((req) => {
      if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/blocks') return { items: [] }
      if (req.path === '/api/v2/aiclaw/instances') return { items: [inst] }
      if (req.method === 'POST' && req.path === '/api/v2/contact-requests') {
        throw new V2HttpError(403, 'USER_BLOCKED', '目标用户已存在拉黑限制 (USER_BLOCKED)', 'req_blocked_403')
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    const wrapper = mount(V2AiclawPanel)
    await flushPromises()

    await wrapper.get('[data-testid="v2-aiclaw-add-friend-ac_blocked"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-testid="v2-aiclaw-error"]').text()).toContain('目标用户已存在拉黑限制 (USER_BLOCKED)')
    expect(wrapper.find('[data-testid="v2-aiclaw-feedback"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="v2-aiclaw-friend-badge-ac_blocked"]').exists()).toBe(false)
    const btn = wrapper.get('[data-testid="v2-aiclaw-add-friend-ac_blocked"]')
    expect(btn.text()).toBe('加好友')
    expect((btn.element as HTMLButtonElement).disabled).toBe(false)
    wrapper.unmount()
  })

  it('discards stale success feedback and stale error without mutating new session state when sessionEpoch switches mid-flight', async () => {
    // 6a) Stale success (POST succeeded, subsequent contacts sync stalls across session switch so sendFriendRequest resolves after epoch change)
    {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const aiclawStore = useV2AiclawStore()
      sessionStore.bindPlatform(platform)

      const aliceInst = makeInstance({ aiclawId: 'ac_alice', displayName: 'Alice 助手', enabled: true })
      const bobInst = makeInstance({ aiclawId: 'ac_bob', displayName: 'Bob 助手', enabled: true })
      const staleContactsSync = deferred<{ items: ContactItemDto[]; nextCursor: null }>()
      const bobAddFlight = deferred<{ autoAccepted: boolean; contact: ContactItemDto }>()
      let currentUser: 'alice' | 'bob' = 'alice'
      let contactsCallsAfterPost = 0
      let alicePosted = false

      platform.mockControls!.setHttpHandler((req) => {
        if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/blocks') return { items: [] }
        if (req.path === '/api/v2/aiclaw/instances') {
          return { items: [currentUser === 'alice' ? aliceInst : bobInst] }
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
          if (body.targetUserId === 'ac_alice') {
            alicePosted = true
            return { autoAccepted: true, contact: makeAiclawContact(aliceInst) }
          }
          return bobAddFlight.promise
        }
        return {}
      })

      await sessionStore.login({ username: 'alice', password: 'password123' })
      const wrapper = mount(V2AiclawPanel)
      await flushPromises()

      // Start Alice's add-friend request; POST resolves, syncContacts stalls
      await wrapper.get('[data-testid="v2-aiclaw-add-friend-ac_alice"]').trigger('click')
      await flushPromises()

      // Switch session to Bob -> sessionEpoch increments
      currentUser = 'bob'
      await sessionStore.login({ username: 'bob', password: 'password123' })
      await aiclawStore.loadInstances()
      await flushPromises()

      // Bob starts his own in-flight add-friend request
      const bobBtn = wrapper.get('[data-testid="v2-aiclaw-add-friend-ac_bob"]')
      await bobBtn.trigger('click')
      expect(bobBtn.text()).toBe('添加中...')
      expect((bobBtn.element as HTMLButtonElement).disabled).toBe(true)

      // Now Alice's stale contacts sync resolves -> sendFriendRequest returns stale autoAccepted result
      staleContactsSync.resolve({ items: [makeAiclawContact(aliceInst)], nextCursor: null })
      await flushPromises()

      // Must discard Alice's stale feedback and NOT clobber Bob's in-flight busy state
      expect(wrapper.find('[data-testid="v2-aiclaw-feedback"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="v2-aiclaw-error"]').exists()).toBe(false)
      expect(bobBtn.text()).toBe('添加中...')
      expect((bobBtn.element as HTMLButtonElement).disabled).toBe(true)

      bobAddFlight.resolve({ autoAccepted: false, contact: makeAiclawContact(bobInst) })
      await flushPromises()
      expect(wrapper.get('[data-testid="v2-aiclaw-feedback"]').text()).toBe('已向「Bob 助手」发送好友申请')
      wrapper.unmount()
    }

    // 6b) Stale error rejected after sessionEpoch switch must not write into new session's error banner
    {
      setActivePinia(createPinia())
      resetV2CoreContextForTest()

      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const aiclawStore = useV2AiclawStore()
      sessionStore.bindPlatform(platform)

      const aliceInst = makeInstance({ aiclawId: 'ac_alice_err', displayName: 'Alice 异常助手', enabled: true })
      const bobInst = makeInstance({ aiclawId: 'ac_bob_ok', displayName: 'Bob 正常助手', enabled: true })
      const staleErrFlight = deferred<never>()
      let currentUser: 'alice' | 'bob' = 'alice'

      platform.mockControls!.setHttpHandler((req) => {
        if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/blocks') return { items: [] }
        if (req.path === '/api/v2/aiclaw/instances') {
          return { items: [currentUser === 'alice' ? aliceInst : bobInst] }
        }
        if (req.method === 'POST' && req.path === '/api/v2/contact-requests') {
          return staleErrFlight.promise
        }
        return {}
      })

      await sessionStore.login({ username: 'alice', password: 'password123' })
      const wrapper = mount(V2AiclawPanel)
      await flushPromises()

      await wrapper.get('[data-testid="v2-aiclaw-add-friend-ac_alice_err"]').trigger('click')

      currentUser = 'bob'
      await sessionStore.login({ username: 'bob', password: 'password123' })
      await aiclawStore.loadInstances()
      await flushPromises()

      staleErrFlight.reject(new V2HttpError(403, 'USER_BLOCKED', '旧会话拉黑报错', 'req_stale_403'))
      await flushPromises()

      expect(wrapper.find('[data-testid="v2-aiclaw-error"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="v2-aiclaw-feedback"]').exists()).toBe(false)
      const bobBtn = wrapper.get('[data-testid="v2-aiclaw-add-friend-ac_bob_ok"]')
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
    expect(wrapper.get('[data-testid="v2-user-search-results"]').text()).not.toContain('AI')
    wrapper.unmount()
  })
})
