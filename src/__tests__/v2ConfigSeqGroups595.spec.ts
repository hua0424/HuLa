import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import V2ChatPane from '@/components/V2ChatPane.vue'
import V2QuickSearchModal from '@/components/V2QuickSearchModal.vue'
import { loadRuntimeConfig, showMessageSeq } from '@/config/runtimeConfig'
import { resetV2CoreContextForTest } from '@/core/context'
import { useV2ContactsStore } from '@/core/stores/contacts'
import { useV2SessionStore } from '@/core/stores/session'
import type { RoomSummaryDto, V2RoomView, V2TimelineItem } from '@/core/types'
import { createPlatformContainer } from '@/platform'
import V2DesktopShellView from '@/views/V2DesktopShellView.vue'

function makeRoomView(overrides: Partial<V2RoomView> = {}): V2RoomView {
  return {
    roomId: 'grp_alpha',
    roomType: 'GROUP',
    name: '测试群',
    avatarUrl: null,
    peerUserId: null,
    ownerId: 'u_self',
    memberEpoch: '1',
    membershipVersion: '1',
    pinned: false,
    muted: false,
    roomLastSeq: '5',
    serverUnreadCount: 0,
    previewJson: null,
    updatedAt: '2026-12-23T08:00:00.000Z',
    readSeq: '2',
    remark: null,
    peerUser: null,
    displayName: '测试群',
    displayAvatarUrl: null,
    previewText: '',
    unreadCount: 0,
    ...overrides
  }
}

function makeTimelineItem(overrides: Partial<V2TimelineItem> = {}): V2TimelineItem {
  return {
    key: 'msg:m_1',
    roomId: 'grp_alpha',
    messageId: 'm_1',
    clientMessageId: null,
    seq: '1',
    senderId: 'u_self',
    senderType: 'HUMAN',
    kind: 'TEXT',
    body: { text: 'hello' },
    text: 'hello',
    mentions: [],
    inReplyTo: null,
    committedAt: '2026-12-23T08:00:00.000Z',
    createdAtMs: 1798012800000,
    isSelf: true,
    status: 'SENT',
    errorCode: null,
    ...overrides
  }
}

async function mountDesktopShellWithRooms(rooms: RoomSummaryDto[]) {
  const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
  const sessionStore = useV2SessionStore()
  sessionStore.bindPlatform(platform)

  const currentRooms = [...rooms]
  platform.mockControls!.setHttpHandler((req) => {
    if (req.method === 'GET' && req.path === '/api/v2/rooms') {
      return { items: currentRooms, nextCursor: null }
    }
    if (req.method === 'GET' && req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
    if (req.method === 'GET' && req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
    if (req.method === 'GET' && req.path === '/api/v2/blocks') return { items: [] }
    if (req.method === 'GET' && req.path === '/api/v2/hosts') return { items: [] }
    if (req.method === 'GET' && req.path === '/api/v2/bots') return { items: [] }
    if (req.method === 'POST' && req.path === '/api/v2/rooms/groups') {
      const body = req.body as { name: string }
      const created: RoomSummaryDto = {
        roomId: 'grp_new',
        roomType: 'GROUP',
        peerUserId: null,
        name: body.name,
        avatarUrl: null,
        ownerId: sessionStore.currentAccount?.id ?? 'u_self',
        updatedAt: '2026-12-23T12:00:00.000Z',
        memberEpoch: '1',
        membershipVersion: '1',
        roomLastSeq: '0',
        readSeq: '0',
        pinned: false,
        muted: false,
        remark: null,
        previewMessage: null,
        visibleUnreadCount: 0
      }
      currentRooms.unshift(created)
      return { roomId: created.roomId, roomType: 'GROUP', name: created.name, avatarUrl: null }
    }
    if (req.method === 'GET' && req.path.endsWith('/messages')) {
      const roomId = req.path.split('/')[4]
      return {
        roomId,
        memberEpoch: '1',
        membershipVersion: '1',
        roomLastSeq: '2',
        readSeq: '2',
        messages: [],
        activeRuns: [],
        hasMore: false
      }
    }
    if (req.method === 'GET' && req.path.endsWith('/members')) {
      const roomId = req.path.split('/')[4]
      return { roomId, membershipVersion: '1', items: [], nextCursor: null }
    }
    if (req.method === 'PUT' && req.path.endsWith('/read-position')) {
      const roomId = req.path.split('/')[4]
      return { roomId, readSeq: '2' }
    }
    return {}
  })

  await sessionStore.login({ username: 'alice', password: 'password123' })

  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/v2/desktop/chat', meta: { layoutMode: 'desktop' }, component: V2DesktopShellView }]
  })
  await router.push('/v2/desktop/chat')
  await router.isReady()

  const wrapper = mount(V2DesktopShellView, { global: { plugins: [router] } })
  await flushPromises()
  return wrapper
}

describe('v2 #595 runtime config seq gate & groups nav tab', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetV2CoreContextForTest()
    if (typeof localStorage !== 'undefined') localStorage.clear()
    if (typeof sessionStorage !== 'undefined') sessionStorage.clear()
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: false
    } as Response)
    await loadRuntimeConfig()
    vi.restoreAllMocks()
    resetV2CoreContextForTest()
  })

  it('hides header and message seq when showMessageSeq=false/failed and displays both when true', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    fetchSpy.mockRejectedValueOnce(new Error('config unavailable'))

    expect(await loadRuntimeConfig()).toBe(false)
    expect(showMessageSeq.value).toBe(false)

    const wrapper = mount(V2ChatPane, {
      props: {
        room: makeRoomView({ muted: true }),
        timeline: [makeTimelineItem()],
        hasMore: false,
        loadingHistory: false
      }
    })

    expect(wrapper.find('[data-testid="v2-chat-header-seq"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="v2-msg-seq-m_1"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('已读 seq=')
    expect(wrapper.text()).not.toContain('seq 1')
    // When muted & seq hidden, muted indicator has no stray leading separator
    expect(wrapper.get('header').text()).toContain('已免打扰')
    expect(wrapper.get('header').text()).not.toContain('· 已免打扰')

    fetchSpy.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ debug: { showMessageSeq: true } })
    } as Response)

    expect(await loadRuntimeConfig()).toBe(true)
    expect(fetchSpy).toHaveBeenLastCalledWith(`${import.meta.env.BASE_URL}config.json`, { cache: 'no-store' })
    await nextTick()

    expect(wrapper.get('[data-testid="v2-chat-header-seq"]').text()).toContain('已读 seq=2 / 最新 seq=5')
    expect(wrapper.get('header').text()).toContain('· 已免打扰')
    expect(wrapper.get('[data-testid="v2-msg-seq-m_1"]').text()).toContain('seq 1')
    wrapper.unmount()
  })

  it('renders 5 daylight left navigation items in exact order without adding unread red dots to chat', async () => {
    const wrapper = await mountDesktopShellWithRooms([
      {
        roomId: 'dir_1',
        roomType: 'DIRECT',
        peerUserId: 'u_bob',
        name: 'Bob',
        avatarUrl: null,
        ownerId: null,
        updatedAt: '2026-12-23T09:00:00.000Z',
        memberEpoch: '1',
        membershipVersion: '1',
        roomLastSeq: '3',
        readSeq: '0',
        pinned: false,
        muted: false,
        remark: null,
        previewMessage: null,
        visibleUnreadCount: 3
      },
      {
        roomId: 'grp_1',
        roomType: 'GROUP',
        peerUserId: null,
        name: '研发群',
        avatarUrl: null,
        ownerId: 'u_self',
        updatedAt: '2026-12-23T10:00:00.000Z',
        memberEpoch: '1',
        membershipVersion: '1',
        roomLastSeq: '2',
        readSeq: '0',
        pinned: false,
        muted: false,
        remark: null,
        previewMessage: null,
        visibleUnreadCount: 2
      }
    ])

    const navButtons = wrapper.findAll('nav[aria-label="主导航"] > button')
    expect(navButtons).toHaveLength(5)
    expect(navButtons.map((btn) => btn.attributes('data-testid'))).toEqual([
      'v2-nav-chat',
      'v2-nav-contacts',
      'v2-nav-notifications',
      'v2-nav-bot',
      'v2-nav-profile'
    ])
    // 消息 icon never adds any total unread red dot/badge
    expect(wrapper.get('[data-testid="v2-nav-chat"]').find('span').exists()).toBe(false)
    // 4-item quick filter pills exist in sidebar
    expect(wrapper.findAll('[data-testid^="v2-room-filter-"]').map((el) => el.text().trim())).toEqual([
      '全部',
      '群聊',
      'Bot',
      '私聊'
    ])
    // 0 enabled bots -> pinned AIClaw card stays hidden
    expect(wrapper.find('[data-testid="v2-pinned-bot-card"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('filters sidebar via 4-item quick pills (全部/群聊/Bot/私聊), supports local search, and keeps 群聊 filter active when selecting or creating a group', async () => {
    const wrapper = await mountDesktopShellWithRooms([
      {
        roomId: 'dir_1',
        roomType: 'DIRECT',
        peerUserId: 'u_bob',
        name: '私聊好友',
        avatarUrl: null,
        ownerId: null,
        updatedAt: '2026-12-23T11:00:00.000Z',
        memberEpoch: '1',
        membershipVersion: '1',
        roomLastSeq: '4',
        readSeq: '4',
        pinned: false,
        muted: false,
        remark: null,
        previewMessage: null,
        visibleUnreadCount: 0
      },
      {
        roomId: 'grp_2',
        roomType: 'GROUP',
        peerUserId: null,
        name: '产品讨论群',
        avatarUrl: null,
        ownerId: 'u_self',
        updatedAt: '2026-12-23T10:00:00.000Z',
        memberEpoch: '1',
        membershipVersion: '1',
        roomLastSeq: '5',
        readSeq: '3',
        pinned: false,
        muted: false,
        remark: null,
        previewMessage: null,
        visibleUnreadCount: 2
      },
      {
        roomId: 'grp_1',
        roomType: 'GROUP',
        peerUserId: null,
        name: '研发核心群',
        avatarUrl: null,
        ownerId: 'u_self',
        updatedAt: '2026-12-23T08:00:00.000Z',
        memberEpoch: '1',
        membershipVersion: '1',
        roomLastSeq: '1',
        readSeq: '1',
        pinned: true,
        muted: false,
        remark: null,
        previewMessage: null,
        visibleUnreadCount: 0
      }
    ])

    // 全部 filter shows all rooms + search box + + create group button
    expect(wrapper.find('[data-testid="v2-room-item-dir_1"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="v2-room-item-grp_1"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="v2-room-item-grp_2"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="v2-create-group-open"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="v2-rooms-search"]').exists()).toBe(true)

    // Switch to 群聊 quick filter: only GROUP rooms, pinned first, unread badge preserved
    await wrapper.get('[data-testid="v2-room-filter-groups"]').trigger('click')
    expect(wrapper.find('[data-testid="v2-room-item-dir_1"]').exists()).toBe(false)
    expect(wrapper.findAll('[data-testid^="v2-room-item-"]').map((el) => el.attributes('data-testid'))).toEqual([
      'v2-room-item-grp_1',
      'v2-room-item-grp_2'
    ])
    expect(wrapper.get('[data-testid="v2-room-unread-grp_2"]').text().trim()).toBe('2')

    // Local search filters groups
    await wrapper.get('[data-testid="v2-rooms-search"]').setValue('产品')
    expect(wrapper.find('[data-testid="v2-room-item-grp_1"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="v2-room-item-grp_2"]').exists()).toBe(true)

    // Clicking group opens right chat pane and keeps 群聊 filter active
    await wrapper.get('[data-testid="v2-room-item-grp_2"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="v2-chat-title"]').text()).toContain('产品讨论群')
    expect(wrapper.get('[data-testid="v2-room-filter-groups"]').attributes('aria-selected')).toBe('true')
    expect(wrapper.get('[data-testid="v2-room-filter-all"]').attributes('aria-selected')).toBe('false')

    // Creating a group from 群聊 filter selects it, opens right chat pane, and keeps 群聊 filter active
    await wrapper.get('[data-testid="v2-create-group-open"]').trigger('click')
    await wrapper.get('[data-testid="v2-create-group-name"]').setValue('新建测试群')
    await wrapper.get('[data-testid="v2-create-group-submit"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="v2-chat-title"]').text()).toContain('新建测试群')
    expect(wrapper.get('[data-testid="v2-room-filter-groups"]').attributes('aria-selected')).toBe('true')
    expect(wrapper.find('[data-testid="v2-room-item-grp_new"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('renders unified AI card with framed code block copy & continue-followup prefill in V2ChatPane', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true
    })

    const wrapper = mount(V2ChatPane, {
      props: {
        room: makeRoomView({ roomType: 'GROUP' }),
        timeline: [
          makeTimelineItem({
            key: 'msg:m_bot_1',
            messageId: 'm_bot_1',
            senderId: 'bot_aiclaw',
            senderType: 'BOT',
            isSelf: false,
            text: '建议如下：\n```typescript\nexport const railWidth = 56\n```'
          })
        ],
        hasMore: false,
        loadingHistory: false,
        botMode: 'ALL',
        members: [
          {
            userId: 'bot_aiclaw',
            role: 'BOT',
            memberEpoch: '1',
            nicknameInRoom: null,
            user: {
              id: 'bot_aiclaw',
              username: 'bot_aiclaw',
              displayName: 'AIClaw',
              avatarUrl: null,
              accountType: 'BOT'
            }
          }
        ]
      }
    })

    expect(wrapper.find('[data-testid="v2-ai-card-m_bot_1"]').exists()).toBe(true)
    await wrapper.get('[data-testid="v2-ai-card-m_bot_1"] [data-testid="v2-code-block-copy"]').trigger('click')
    await flushPromises()
    expect(writeText).toHaveBeenCalledWith('export const railWidth = 56')

    await wrapper.get('[data-testid="v2-ai-followup-m_bot_1"]').trigger('click')
    expect(wrapper.find('[data-testid="v2-composer-reply-bar"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="v2-mention-chip-bot_aiclaw"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('opens and closes Cmd+K quick search modal and centered settings modal in V2DesktopShellView', async () => {
    const wrapper = await mountDesktopShellWithRooms([
      {
        roomId: 'grp_design',
        roomType: 'GROUP',
        peerUserId: null,
        name: '产品设计讨论',
        avatarUrl: null,
        ownerId: 'u_self',
        updatedAt: '2026-12-23T10:00:00.000Z',
        memberEpoch: '1',
        membershipVersion: '1',
        roomLastSeq: '1',
        readSeq: '1',
        pinned: true,
        muted: false,
        remark: null,
        previewMessage: null,
        visibleUnreadCount: 0
      }
    ])

    // Open ⌘K quick search modal via trigger button, select room, and verify modal closes
    await wrapper.get('[data-testid="v2-quick-search-trigger"]').trigger('click')
    expect(wrapper.find('[data-testid="v2-quick-search-modal"]').exists()).toBe(true)
    await wrapper.get('[data-testid="v2-quick-search-room-grp_design"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="v2-quick-search-modal"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="v2-chat-title"]').text()).toContain('产品设计讨论')

    // Open centered settings modal from bottom profile button and close via close button
    await wrapper.get('[data-testid="v2-nav-profile"]').trigger('click')
    expect(wrapper.find('[data-testid="v2-profile-modal-backdrop"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="v2-profile-pane"]').exists()).toBe(true)
    await wrapper.get('[data-testid="v2-profile-modal-close"]').trigger('click')
    expect(wrapper.find('[data-testid="v2-profile-modal-backdrop"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('blocks unsafe avatar protocols and resolves relative avatar URLs via resolveAvatarDisplayUrl in V2ChatPane and V2DesktopShellView', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'tauri-windows' })
    const sessionStore = useV2SessionStore()
    sessionStore.bindPlatform(platform)

    platform.mockControls!.setHttpHandler((req) => {
      if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/blocks') return { items: [] }
      if (req.path === '/api/v2/hosts') {
        return {
          items: [
            {
              hostId: 'h_av_1',
              displayName: 'Host',
              enabled: true,
              online: true,
              osPlatform: 'win32',
              osArch: 'x64',
              frameworks: [],
              catalogVersion: '1',
              botCount: 1
            }
          ]
        }
      }
      if (req.path === '/api/v2/bots') {
        return {
          items: [
            {
              botId: 'bot_av_1',
              hostId: 'h_av_1',
              displayName: 'Safe Bot',
              avatarUrl: '/api/v2/assets/avatars/bot-safe.png',
              persona: null,
              enabled: true,
              frameworkId: null,
              modelId: null,
              reasoningEffort: null,
              configVersion: '1',
              contextGeneration: '1'
            }
          ]
        }
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })

    const chatWrapper = mount(V2ChatPane, {
      props: {
        room: makeRoomView({ roomType: 'GROUP' }),
        timeline: [
          makeTimelineItem({ key: 'msg:m_js', messageId: 'm_js', senderId: 'u_js', isSelf: false }),
          makeTimelineItem({ key: 'msg:m_data', messageId: 'm_data', senderId: 'u_data', isSelf: false }),
          makeTimelineItem({ key: 'msg:m_proto', messageId: 'm_proto', senderId: 'u_proto', isSelf: false }),
          makeTimelineItem({
            key: 'msg:m_ok',
            messageId: 'm_ok',
            senderId: 'bot_av_1',
            senderType: 'BOT',
            isSelf: false
          })
        ],
        hasMore: false,
        loadingHistory: false,
        usersById: {
          u_js: {
            id: 'u_js',
            username: 'u_js',
            displayName: 'JS',
            avatarUrl: 'javascript:alert(1)',
            accountType: 'HUMAN'
          },
          u_data: {
            id: 'u_data',
            username: 'u_data',
            displayName: 'SVG',
            avatarUrl: 'data:image/svg+xml,<svg/>',
            accountType: 'HUMAN'
          },
          u_proto: {
            id: 'u_proto',
            username: 'u_proto',
            displayName: 'Proto',
            avatarUrl: '//evil.example/a.png',
            accountType: 'HUMAN'
          },
          bot_av_1: {
            id: 'bot_av_1',
            username: 'bot_av_1',
            displayName: 'Safe Bot',
            avatarUrl: '/api/v2/assets/avatars/bot-safe.png',
            accountType: 'BOT'
          }
        }
      }
    })

    expect(chatWrapper.get('[data-testid="v2-msg-bubble-m_js"]').find('img').exists()).toBe(false)
    expect(chatWrapper.get('[data-testid="v2-msg-bubble-m_data"]').find('img').exists()).toBe(false)
    expect(chatWrapper.get('[data-testid="v2-msg-bubble-m_proto"]').find('img').exists()).toBe(false)
    expect(chatWrapper.get('[data-testid="v2-msg-bubble-m_ok"] img').attributes('src')).toBe(
      'http://localhost:8088/api/v2/assets/avatars/bot-safe.png'
    )
    chatWrapper.unmount()

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/v2/desktop/chat', meta: { layoutMode: 'desktop' }, component: V2DesktopShellView }]
    })
    await router.push('/v2/desktop/chat')
    await router.isReady()
    const shellWrapper = mount(V2DesktopShellView, { global: { plugins: [router] } })
    await flushPromises()
    expect(shellWrapper.get('[data-testid="v2-pinned-bot-card"] img').attributes('src')).toBe(
      'http://localhost:8088/api/v2/assets/avatars/bot-safe.png'
    )
    shellWrapper.unmount()
  })

  it('prevents global contactsStore.searchResults leakage and ignores IME composing Enter in V2QuickSearchModal', async () => {
    const contactsStore = useV2ContactsStore()
    contactsStore.searchResults = [
      {
        id: 'u_leaked_global',
        username: 'leaked',
        displayName: 'Leaked User',
        avatarUrl: null,
        accountType: 'HUMAN'
      }
    ]
    const searchSpy = vi.spyOn(contactsStore, 'searchUsers').mockResolvedValue([
      {
        id: 'u_fresh_hit',
        username: 'fresh',
        displayName: 'Fresh Hit',
        avatarUrl: null,
        accountType: 'HUMAN'
      }
    ])

    const wrapper = mount(V2QuickSearchModal, {
      props: { rooms: [], activeRoomId: null }
    })

    // Freshly opened modal must NOT leak pre-populated global searchResults
    expect(wrapper.find('[data-testid="v2-quick-search-user-u_leaked_global"]').exists()).toBe(false)

    // Enter during IME composition must NOT trigger remote search
    const input = wrapper.get('[data-testid="v2-quick-search-input"]')
    await input.setValue('zhongwen')
    await input.trigger('keydown', { key: 'Enter', isComposing: true })
    expect(searchSpy).not.toHaveBeenCalled()

    // Clean Enter triggers remote search and populates modal-local results
    await input.trigger('keydown', { key: 'Enter', isComposing: false })
    await flushPromises()
    expect(searchSpy).toHaveBeenCalledWith('zhongwen')
    expect(wrapper.find('[data-testid="v2-quick-search-user-u_fresh_hit"]').exists()).toBe(true)

    // Clearing input clears modal-local results without leaking global state
    await input.setValue('')
    await nextTick()
    expect(wrapper.find('[data-testid="v2-quick-search-user-u_fresh_hit"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="v2-quick-search-user-u_leaked_global"]').exists()).toBe(false)
    wrapper.unmount()
  })
})
