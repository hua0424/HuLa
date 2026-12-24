import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import V2ChatPane from '@/components/V2ChatPane.vue'
import { loadRuntimeConfig, showMessageSeq } from '@/config/runtimeConfig'
import { resetV2CoreContextForTest } from '@/core/context'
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

  it('renders 6 left navigation items in exact order without adding total unread red dots', async () => {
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
    expect(navButtons).toHaveLength(6)
    expect(navButtons.map((btn) => btn.text().trim())).toEqual(['消息', '群', '联系人', '通知', 'Bot', '我'])
    expect(navButtons.map((btn) => btn.attributes('data-testid'))).toEqual([
      'v2-nav-chat',
      'v2-nav-groups',
      'v2-nav-contacts',
      'v2-nav-notifications',
      'v2-nav-bot',
      'v2-nav-profile'
    ])
    // Neither 消息 nor 群 adds any total unread red dot/badge
    expect(wrapper.get('[data-testid="v2-nav-chat"]').find('span').exists()).toBe(false)
    expect(wrapper.get('[data-testid="v2-nav-groups"]').find('span').exists()).toBe(false)
    wrapper.unmount()
  })

  it('filters groups tab to group rooms only, supports local group search, and keeps groups tab active when selecting or creating a group', async () => {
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

    // 消息 tab shows all rooms + 建群 button, no group search box
    expect(wrapper.find('[data-testid="v2-room-item-dir_1"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="v2-room-item-grp_1"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="v2-room-item-grp_2"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="v2-create-group-open"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="v2-groups-search"]').exists()).toBe(false)

    // Switch to 群 tab: only GROUP rooms, pinned first, unread badge preserved
    await wrapper.get('[data-testid="v2-nav-groups"]').trigger('click')
    expect(wrapper.find('[data-testid="v2-room-item-dir_1"]').exists()).toBe(false)
    expect(wrapper.findAll('[data-testid^="v2-room-item-"]').map((el) => el.attributes('data-testid'))).toEqual([
      'v2-room-item-grp_1',
      'v2-room-item-grp_2'
    ])
    expect(wrapper.get('[data-testid="v2-room-unread-grp_2"]').text().trim()).toBe('2')

    // Local group-name search filters groups
    await wrapper.get('[data-testid="v2-groups-search"]').setValue('产品')
    expect(wrapper.find('[data-testid="v2-room-item-grp_1"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="v2-room-item-grp_2"]').exists()).toBe(true)

    // Clicking group opens right chat pane and stays on 群 tab
    await wrapper.get('[data-testid="v2-room-item-grp_2"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="v2-chat-title"]').text()).toContain('产品讨论群')
    expect(wrapper.get('[data-testid="v2-nav-groups"]').classes()).toContain('bg-#2563eb')
    expect(wrapper.get('[data-testid="v2-nav-chat"]').classes()).toContain('bg-transparent')
    expect(wrapper.find('[data-testid="v2-groups-search"]').exists()).toBe(true)

    // Creating a group from 群 tab selects it, opens right chat pane, and stays on 群 tab
    await wrapper.get('[data-testid="v2-create-group-open"]').trigger('click')
    await wrapper.get('[data-testid="v2-create-group-name"]').setValue('新建测试群')
    await wrapper.get('[data-testid="v2-create-group-submit"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="v2-chat-title"]').text()).toContain('新建测试群')
    expect(wrapper.get('[data-testid="v2-nav-groups"]').classes()).toContain('bg-#2563eb')
    expect(wrapper.find('[data-testid="v2-room-item-grp_new"]').exists()).toBe(true)
    wrapper.unmount()
  })
})
