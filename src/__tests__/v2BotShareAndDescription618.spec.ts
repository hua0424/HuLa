import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import V2BotManagementPanel from '@/components/V2BotManagementPanel.vue'
import V2ChatPane from '@/components/V2ChatPane.vue'
import V2ContactsPane from '@/components/V2ContactsPane.vue'
import V2NotificationsPane from '@/components/V2NotificationsPane.vue'
import V2ProfilePane from '@/components/V2ProfilePane.vue'
import V2QuickSearchModal from '@/components/V2QuickSearchModal.vue'
import V2GroupInviteModal from '@/components/V2GroupInviteModal.vue'
import V2RoomRightRail from '@/components/V2RoomRightRail.vue'
import { resetV2CoreContextForTest } from '@/core/context'
import { formatNotificationActionError, formatNotificationCard } from '@/core/notificationFormat'
import { useV2BotStore } from '@/core/stores/bot'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2ContactsStore } from '@/core/stores/contacts'
import { useV2SessionStore } from '@/core/stores/session'
import {
  type BotAccessResponseDto,
  type BotDetail,
  buildCreateBotPayload,
  buildPatchBotPayload,
  buildProfilePatchPayload,
  type HostSummary,
  type NotificationItemDto,
  type RoomMemberDto,
  type RoomSummaryDto,
  type V2RoomView,
  type V2TimelineItem
} from '@/core/types'
import { createPlatformContainer } from '@/platform'
import type { PublicUser } from '@/platform/contracts/auth'
import { V2HttpError } from '@/platform/contracts/http'
import {
  makeBotDetail as baseMakeBotDetail,
  makeHostSummary as baseMakeHostSummary,
  makeRoomView as baseMakeRoomView
} from '@/__tests__/helpers/v2Fixtures'
import V2ShellView from '@/views/V2ShellView.vue'

const makeHost = (overrides: Partial<HostSummary> = {}) =>
  baseMakeHostSummary({
    hostId: 'h_share_1',
    displayName: '我的宿主机',
    frameworks: [
      {
        id: 'claude-code',
        displayName: 'Claude Code',
        installed: true,
        version: '1.2.3',
        authStatus: 'logged_in',
        supportsEffort: true
      }
    ],
    botCount: 1,
    ...overrides
  })

const makeBot = (overrides: Partial<BotDetail> = {}) =>
  baseMakeBotDetail({
    botId: 'bot_share_1',
    hostId: 'h_share_1',
    displayName: '共享助手',
    description: null,
    persona: '私密人设：严禁对外展示的内部指令',
    sharePolicy: 'PRIVATE',
    frameworkId: 'claude-code',
    modelId: 'claude-sonnet-4',
    reasoningEffort: 'medium',
    ...overrides
  })

const makeRoomView = (overrides: Partial<V2RoomView> = {}) =>
  baseMakeRoomView({
    roomId: 'room_dm_bot',
    roomType: 'DIRECT',
    name: '',
    displayName: '共享助手',
    peerUserId: 'bot_share_1',
    ownerId: null,
    roomLastSeq: '2',
    readSeq: '2',
    updatedAt: '2026-12-25T06:00:00.000Z',
    peerUser: {
      id: 'bot_share_1',
      username: 'bot_share_1',
      displayName: '共享助手',
      avatarUrl: null,
      accountType: 'BOT',
      description: null
    },
    ...overrides
  })

describe('v2 #618 Bot Share Security Baseline & Public Account Description', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetV2CoreContextForTest()
    if (typeof localStorage !== 'undefined') localStorage.clear()
    if (typeof sessionStorage !== 'undefined') sessionStorage.clear()
  })

  afterEach(() => {
    useV2BotStore().stopRoomTaskPolling()
    useV2SessionStore().resetForTest()
    resetV2CoreContextForTest()
    vi.restoreAllMocks()
  })

  it('1) shared pure notification formatter distinguishes human vs Bot approvals and maps 409 CONTACT_REQUEST_EXPIRED in both NotificationsPane and ContactsPane', async () => {
    const usersById: Record<string, PublicUser> = {
      u_bob: {
        id: 'u_bob',
        username: 'bob',
        displayName: 'Bob',
        avatarUrl: null,
        accountType: 'HUMAN'
      },
      u_charlie: {
        id: 'u_charlie',
        username: 'charlie',
        displayName: 'Charlie',
        avatarUrl: null,
        accountType: 'HUMAN'
      }
    }

    const humanFriendNotif: NotificationItemDto = {
      notificationId: 'n_human_cr',
      kind: 'CONTACT_REQUEST',
      subjectId: 'cr_human_1',
      actorId: 'u_bob',
      status: 'PENDING',
      version: '1',
      createdAt: '2026-12-25T06:00:00.000Z',
      seenAt: null
    }
    const humanInviteNotif: NotificationItemDto = {
      notificationId: 'n_human_inv',
      kind: 'ROOM_INVITE',
      subjectId: 'inv_human_1',
      actorId: 'u_charlie',
      roomId: 'grp_1',
      status: 'PENDING',
      version: '1',
      createdAt: '2026-12-25T06:01:00.000Z',
      seenAt: null,
      payload: { roomName: '研发群' }
    }
    const botFriendNotif: NotificationItemDto = {
      notificationId: 'n_bot_cr',
      kind: 'CONTACT_REQUEST',
      subjectId: 'cr_bot_1',
      actorId: 'u_bob',
      status: 'PENDING',
      version: '1',
      createdAt: '2026-12-25T06:02:00.000Z',
      seenAt: null,
      payload: {
        targetBotId: 'bot_code_1',
        targetBotName: '代码评审助手',
        greeting: '希望用来评审 PR'
      }
    }
    const botInviteNotif: NotificationItemDto = {
      notificationId: 'n_bot_inv',
      kind: 'ROOM_INVITE',
      subjectId: 'inv_bot_1',
      actorId: 'u_charlie',
      roomId: 'grp_ext_1',
      status: 'PENDING',
      version: '1',
      createdAt: '2026-12-25T06:03:00.000Z',
      seenAt: null,
      payload: {
        targetBotId: 'bot_code_1',
        targetBotName: '代码评审助手',
        roomName: '外部协作群'
      }
    }

    const formattedHumanFriend = formatNotificationCard(humanFriendNotif, usersById)
    expect(formattedHumanFriend.isBotApproval).toBe(false)
    expect(formattedHumanFriend.kindLabel).toBe('好友申请')
    expect(formattedHumanFriend.title).toContain('Bob (@bob)')

    const formattedHumanInvite = formatNotificationCard(humanInviteNotif, usersById)
    expect(formattedHumanInvite.isBotApproval).toBe(false)
    expect(formattedHumanInvite.kindLabel).toBe('群聊邀请')
    expect(formattedHumanInvite.roomName).toBe('研发群')

    const formattedBotFriend = formatNotificationCard(botFriendNotif, usersById)
    expect(formattedBotFriend.isBotApproval).toBe(true)
    expect(formattedBotFriend.kindLabel).toBe('Bot 好友审批')
    expect(formattedBotFriend.title).toContain('Bob (@bob)')
    expect(formattedBotFriend.title).toContain('代码评审助手')
    expect(formattedBotFriend.greeting).toBe('希望用来评审 PR')

    const formattedBotInvite = formatNotificationCard(botInviteNotif, usersById)
    expect(formattedBotInvite.isBotApproval).toBe(true)
    expect(formattedBotInvite.kindLabel).toBe('Bot 入群审批')
    expect(formattedBotInvite.title).toContain('Charlie (@charlie)')
    expect(formattedBotInvite.title).toContain('代码评审助手')
    expect(formattedBotInvite.title).toContain('外部协作群')

    const expiredMsg = formatNotificationActionError(
      new V2HttpError(409, 'CONTACT_REQUEST_EXPIRED', 'expired', 'req_exp_1')
    )
    expect(expiredMsg).toContain('已失效')
    expect(expiredMsg).toContain('Bot')

    // Verify both V2NotificationsPane and V2ContactsPane render formatted Bot approvals & 409 CONTACT_REQUEST_EXPIRED
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const contactsStore = useV2ContactsStore()
    sessionStore.bindPlatform(platform)

    platform.mockControls!.setHttpHandler((req) => {
      if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/blocks') return { items: [] }
      if (req.path === '/api/v2/users/batch') return { users: usersById }
      if (req.path === '/api/v2/notifications') {
        return { items: [botFriendNotif, botInviteNotif], nextCursor: null }
      }
      if (req.method === 'PUT' && req.path === '/api/v2/contact-requests/cr_bot_1/decision') {
        throw new V2HttpError(409, 'CONTACT_REQUEST_EXPIRED', 'request expired', 'req_409_cr')
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    await contactsStore.refreshNotifications()
    contactsStore.cacheUsers(Object.values(usersById))

    const notifPane = mount(V2NotificationsPane)
    await flushPromises()
    expect(notifPane.get('[data-testid="v2-notif-bot-badge-n_bot_cr"]').text()).toBe('Bot 好友审批')
    expect(notifPane.get('[data-testid="v2-notif-title-n_bot_cr"]').text()).toContain('代码评审助手')
    expect(notifPane.get('[data-testid="v2-notif-greeting-n_bot_cr"]').text()).toContain('希望用来评审 PR')
    expect(notifPane.get('[data-testid="v2-notif-title-n_bot_inv"]').text()).toContain('外部协作群')

    await notifPane.get('[data-testid="v2-notif-contact-accept-cr_bot_1"]').trigger('click')
    await flushPromises()
    expect(notifPane.get('[data-testid="v2-notifications-feedback"]').text()).toContain('已失效')
    notifPane.unmount()

    const contactsPane = mount(V2ContactsPane)
    await flushPromises()
    expect(contactsPane.get('[data-testid="v2-notification-kind-n_bot_cr"]').text()).toBe('Bot 好友审批')
    expect(contactsPane.get('[data-testid="v2-notification-title-n_bot_cr"]').text()).toContain('代码评审助手')
    expect(contactsPane.get('[data-testid="v2-notification-greeting-n_bot_cr"]').text()).toContain('希望用来评审 PR')

    await contactsPane.get('[data-testid="v2-request-accept-cr_bot_1"]').trigger('click')
    await flushPromises()
    expect(contactsPane.get('[data-testid="v2-contacts-feedback"]').text()).toContain('已失效')
    contactsPane.unmount()
  })

  it('2) contactsStore owner approval isolates Bot friend/group side effects without polluting owner contacts/rooms while human approvals still sync normally', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const contactsStore = useV2ContactsStore()
    const chatStore = useV2ChatStore()
    sessionStore.bindPlatform(platform)

    let contactsFetchCount = 0
    let roomsFetchCount = 0
    let notifs: NotificationItemDto[] = [
      {
        notificationId: 'n_bot_friend',
        kind: 'CONTACT_REQUEST',
        subjectId: 'cr_bot_99',
        actorId: 'u_ext_bob',
        status: 'PENDING',
        version: '1',
        createdAt: '2026-12-25T06:00:00.000Z',
        seenAt: null,
        payload: { targetBotId: 'bot_mine_1', targetBotName: '我的助手' }
      },
      {
        notificationId: 'n_bot_group',
        kind: 'ROOM_INVITE',
        subjectId: 'inv_bot_99',
        actorId: 'u_ext_bob',
        roomId: 'grp_ext_99',
        status: 'PENDING',
        version: '1',
        createdAt: '2026-12-25T06:01:00.000Z',
        seenAt: null,
        payload: { targetBotId: 'bot_mine_1', targetBotName: '我的助手', roomName: '外部群' }
      },
      {
        notificationId: 'n_human_friend',
        kind: 'CONTACT_REQUEST',
        subjectId: 'cr_human_99',
        actorId: 'u_real_friend',
        status: 'PENDING',
        version: '1',
        createdAt: '2026-12-25T06:02:00.000Z',
        seenAt: null
      },
      {
        notificationId: 'n_human_group',
        kind: 'ROOM_INVITE',
        subjectId: 'inv_human_99',
        actorId: 'u_real_friend',
        roomId: 'grp_mine_99',
        status: 'PENDING',
        version: '1',
        createdAt: '2026-12-25T06:03:00.000Z',
        seenAt: null
      }
    ]

    let ownerContactsCount = 0
    let ownerHasJoinedGroup = false

    platform.mockControls!.setHttpHandler((req) => {
      if (req.method === 'GET' && req.path === '/api/v2/contacts') {
        contactsFetchCount += 1
        return {
          items:
            ownerContactsCount > 0
              ? [
                  {
                    user: {
                      id: 'u_real_friend',
                      username: 'realfriend',
                      displayName: '真人好友',
                      avatarUrl: null,
                      accountType: 'HUMAN'
                    },
                    remark: null
                  }
                ]
              : [],
          nextCursor: null
        }
      }
      if (req.method === 'GET' && req.path === '/api/v2/rooms') {
        roomsFetchCount += 1
        const items: RoomSummaryDto[] = ownerHasJoinedGroup
          ? [
              {
                roomId: 'grp_mine_99',
                roomType: 'GROUP',
                peerUserId: null,
                name: '我的新群',
                avatarUrl: null,
                ownerId: 'u_real_friend',
                updatedAt: '2026-12-25T06:04:00.000Z',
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
            ]
          : []
        return { items, nextCursor: null }
      }
      if (req.path === '/api/v2/blocks') return { items: [] }
      if (req.path === '/api/v2/users/batch') return { users: {} }
      if (req.path === '/api/v2/notifications') return { items: notifs, nextCursor: null }
      if (req.method === 'PUT' && req.path === '/api/v2/contact-requests/cr_bot_99/decision') {
        notifs = notifs.map((n) =>
          n.notificationId === 'n_bot_friend' ? { ...n, status: 'ACCEPTED', version: '2' } : n
        )
        return {
          contactRequest: {
            requestId: 'cr_bot_99',
            requesterUserId: 'u_ext_bob',
            targetUserId: 'bot_mine_1',
            greeting: null,
            status: 'ACCEPTED',
            createdAt: '2026-12-25T06:00:00.000Z'
          }
        }
      }
      if (req.method === 'PUT' && req.path === '/api/v2/room-invites/inv_bot_99/decision') {
        notifs = notifs.map((n) =>
          n.notificationId === 'n_bot_group' ? { ...n, status: 'ACCEPTED', version: '2' } : n
        )
        return {
          inviteId: 'inv_bot_99',
          roomId: 'grp_ext_99',
          targetUserId: 'bot_mine_1',
          status: 'ACCEPTED'
        }
      }
      if (req.method === 'PUT' && req.path === '/api/v2/contact-requests/cr_human_99/decision') {
        ownerContactsCount = 1
        notifs = notifs.map((n) =>
          n.notificationId === 'n_human_friend' ? { ...n, status: 'ACCEPTED', version: '2' } : n
        )
        return {
          contactRequest: {
            requestId: 'cr_human_99',
            requesterUserId: 'u_real_friend',
            targetUserId: sessionStore.currentAccount!.id,
            greeting: null,
            status: 'ACCEPTED',
            createdAt: '2026-12-25T06:02:00.000Z'
          }
        }
      }
      if (req.method === 'PUT' && req.path === '/api/v2/room-invites/inv_human_99/decision') {
        ownerHasJoinedGroup = true
        notifs = notifs.map((n) =>
          n.notificationId === 'n_human_group' ? { ...n, status: 'ACCEPTED', version: '2' } : n
        )
        return {
          inviteId: 'inv_human_99',
          roomId: 'grp_mine_99',
          targetUserId: sessionStore.currentAccount!.id,
          status: 'ACCEPTED'
        }
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    await flushPromises()
    const contactsBefore = contactsFetchCount
    const roomsBefore = roomsFetchCount

    // Accept Bot friend request -> notification updates, NO owner syncContacts call & contacts stay empty
    await contactsStore.decideFriendRequest('cr_bot_99', 'accept')
    expect(contactsFetchCount).toBe(contactsBefore)
    expect(contactsStore.contacts).toHaveLength(0)
    expect(contactsStore.notifications.find((n) => n.notificationId === 'n_bot_friend')?.status).toBe('ACCEPTED')

    // Accept Bot group invite -> notification updates, NO owner syncRooms call & owner rooms stay empty
    await contactsStore.decideRoomInvite('inv_bot_99', 'accept')
    expect(roomsFetchCount).toBe(roomsBefore)
    expect(Object.keys(chatStore.roomsById)).toHaveLength(0)
    expect(contactsStore.notifications.find((n) => n.notificationId === 'n_bot_group')?.status).toBe('ACCEPTED')

    // WS notifications.changed ACCEPTED for Bot approval also skips owner syncContacts / syncRooms
    await contactsStore.handleNotificationsChanged(
      { notificationId: 'n_bot_friend', kind: 'CONTACT_REQUEST', status: 'ACCEPTED', version: '2' },
      sessionStore.sessionEpoch
    )
    expect(contactsFetchCount).toBe(contactsBefore)
    expect(roomsFetchCount).toBe(roomsBefore)

    // Accept owner's own human friend request -> syncs owner contacts normally
    await contactsStore.decideFriendRequest('cr_human_99', 'accept')
    expect(contactsFetchCount).toBe(contactsBefore + 1)
    expect(contactsStore.contacts.map((c) => c.user.id)).toEqual(['u_real_friend'])

    // Accept owner's own human group invite -> syncs owner rooms normally
    await contactsStore.decideRoomInvite('inv_human_99', 'accept')
    expect(roomsFetchCount).toBe(roomsBefore + 1)
    expect(chatStore.roomsById.grp_mine_99?.name).toBe('我的新群')
  })

  it('3) public description propagation & persona isolation across profile patch, QuickSearch, ContactsPane, and RoomSettingsPanel', async () => {
    // Payload builder unit checks
    expect(buildProfilePatchPayload({ description: '  全栈工程师  ' })).toEqual({ description: '全栈工程师' })
    expect(buildProfilePatchPayload({ description: '   ' })).toEqual({ description: null })
    expect(buildProfilePatchPayload({ description: null })).toEqual({ description: null })
    expect(() => buildProfilePatchPayload({ description: 'a'.repeat(257) })).toThrow()
    expect(() => buildProfilePatchPayload({})).toThrow()

    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const contactsStore = useV2ContactsStore()
    const chatStore = useV2ChatStore()
    const botStore = useV2BotStore()
    sessionStore.bindPlatform(platform)

    const profilePatches: unknown[] = []
    const searchHits: PublicUser[] = [
      {
        id: 'bot_with_desc',
        username: 'bot_with_desc',
        displayName: '公开文档助手',
        avatarUrl: null,
        accountType: 'BOT',
        description: '擅长 API 文档问答'
      },
      {
        id: 'bot_no_desc',
        username: 'bot_no_desc',
        displayName: '无简介助手',
        avatarUrl: null,
        accountType: 'BOT',
        description: null
      }
    ]

    platform.mockControls!.setHttpHandler((req) => {
      if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/blocks') return { items: [] }
      if (req.method === 'GET' && req.path === '/api/v2/users/search') {
        return { items: searchHits, nextCursor: null }
      }
      if (req.method === 'PATCH' && req.path === '/api/v2/me/profile') {
        profilePatches.push(req.body)
        const body = req.body as { displayName?: string; description?: string | null }
        return {
          account: {
            ...sessionStore.currentAccount!,
            ...(body.displayName !== undefined ? { displayName: body.displayName } : {}),
            ...(body.description !== undefined ? { description: body.description } : {})
          }
        }
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    await flushPromises()

    // V2ProfilePane: save description alone (no displayName), then clear to null
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/', component: { template: '<div />' } }]
    })
    await router.push('/')
    await router.isReady()

    const profilePane = mount(V2ProfilePane, { global: { plugins: [router] } })
    await profilePane.get('[data-testid="v2-profile-description-input"]').setValue('  专注客户端架构  ')
    await profilePane.get('[data-testid="v2-profile-description-save"]').trigger('click')
    await flushPromises()
    expect(profilePatches[0]).toEqual({ description: '专注客户端架构' })
    expect(sessionStore.currentAccount?.description).toBe('专注客户端架构')

    await profilePane.get('[data-testid="v2-profile-description-input"]').setValue('   ')
    await profilePane.get('[data-testid="v2-profile-description-save"]').trigger('click')
    await flushPromises()
    expect(profilePatches[1]).toEqual({ description: null })
    expect(sessionStore.currentAccount?.description).toBeNull()
    profilePane.unmount()

    // Seed owner's own bots (one with description, one without description but with private persona)
    botStore.bots = [
      makeBot({
        botId: 'bot_with_desc',
        displayName: '公开文档助手',
        description: '擅长 API 文档问答',
        persona: 'SECRET_PERSONA_SHOULD_NOT_LEAK_1'
      }),
      makeBot({
        botId: 'bot_no_desc',
        displayName: '无简介助手',
        description: null,
        persona: 'SECRET_PERSONA_OWNER_ONLY_FALLBACK'
      })
    ]

    // V2QuickSearchModal: remote results omit null description & never show "暂无简介" or persona; owner AI section keeps fallback
    const quickSearch = mount(V2QuickSearchModal, {
      props: { rooms: [], activeRoomId: null, botIds: ['bot_with_desc', 'bot_no_desc'] }
    })
    await quickSearch.get('[data-testid="v2-quick-search-input"]').setValue('bot_')
    await quickSearch.get('[data-testid="v2-quick-search-submit"]').trigger('click')
    await flushPromises()

    expect(quickSearch.get('[data-testid="v2-quick-search-user-desc-bot_with_desc"]').text()).toBe('擅长 API 文档问答')
    expect(quickSearch.find('[data-testid="v2-quick-search-user-desc-bot_no_desc"]').exists()).toBe(false)
    expect(quickSearch.get('[data-testid="v2-quick-search-user-bot_no_desc"]').text()).not.toContain('暂无简介')
    expect(quickSearch.get('[data-testid="v2-quick-search-user-bot_no_desc"]').text()).not.toContain('SECRET_PERSONA')

    // Sole exception: owner-only AI assistant list keeps bot.description || bot.persona || defaultHint
    expect(quickSearch.get('[data-testid="v2-quick-search-bot-desc-bot_with_desc"]').text()).toBe('擅长 API 文档问答')
    expect(quickSearch.get('[data-testid="v2-quick-search-bot-desc-bot_no_desc"]').text()).toBe(
      'SECRET_PERSONA_OWNER_ONLY_FALLBACK'
    )
    quickSearch.unmount()

    // V2ContactsPane: search results and contact list cards omit null description (desktop detail card shows 暂无简介 per #651 D2)
    contactsStore.contacts = [
      { user: searchHits[0], remark: null },
      { user: searchHits[1], remark: null }
    ]
    contactsStore.searchResults = [...searchHits]
    const contactsPane = mount(V2ContactsPane, { props: { desktopLayout: false } })
    await flushPromises()
    expect(contactsPane.get('[data-testid="v2-search-result-desc-bot_with_desc"]').text()).toBe('擅长 API 文档问答')
    expect(contactsPane.find('[data-testid="v2-search-result-desc-bot_no_desc"]').exists()).toBe(false)
    expect(contactsPane.get('[data-testid="v2-contact-desc-bot_with_desc"]').text()).toBe('擅长 API 文档问答')
    expect(contactsPane.find('[data-testid="v2-contact-desc-bot_no_desc"]').exists()).toBe(false)
    expect(contactsPane.text()).not.toContain('暂无简介')
    expect(contactsPane.text()).not.toContain('SECRET_PERSONA')
    contactsPane.unmount()

    // Desktop V2ContactsPane detail card: shows 暂无简介 for null description (never falls back to persona)
    const desktopContactsPane = mount(V2ContactsPane, { props: { desktopLayout: true } })
    await flushPromises()
    expect(desktopContactsPane.get('[data-testid="v2-contact-detail-description"]').text()).toContain(
      '擅长 API 文档问答'
    )
    await desktopContactsPane.get('[data-testid="v2-contacts-sidebar-item-bot_no_desc"]').trigger('click')
    expect(desktopContactsPane.get('[data-testid="v2-contact-detail-description"]').text()).toContain('暂无简介')
    expect(desktopContactsPane.text()).not.toContain('SECRET_PERSONA')
    desktopContactsPane.unmount()

    // V2RoomRightRail: group member context menu & direct room settings omit null description
    const groupMembers: RoomMemberDto[] = [
      { userId: 'bot_with_desc', role: 'BOT', memberEpoch: '1', user: searchHits[0] },
      { userId: 'bot_no_desc', role: 'BOT', memberEpoch: '1', user: searchHits[1] }
    ]
    chatStore.membersByRoom = { grp_desc: groupMembers }
    const groupRail = mount(V2RoomRightRail, {
      props: {
        parentRoom: makeRoomView({
          roomId: 'grp_desc',
          roomType: 'GROUP',
          peerUserId: null,
          peerUser: null,
          ownerId: sessionStore.currentAccount!.id,
          name: '测试群',
          displayName: '测试群'
        })
      }
    })
    await flushPromises()
    await groupRail.get('[data-testid="v2-group-member-bot_with_desc"]').trigger('contextmenu')
    expect(groupRail.get('[data-testid="v2-context-menu-header"]').text()).toContain('擅长 API 文档问答')
    await groupRail.get('[data-testid="v2-group-member-bot_no_desc"]').trigger('contextmenu')
    expect(groupRail.get('[data-testid="v2-context-menu-header"]').text()).not.toContain('暂无简介')
    expect(groupRail.text()).not.toContain('SECRET_PERSONA')
    groupRail.unmount()

    const directWithDesc = mount(V2RoomRightRail, {
      props: { parentRoom: makeRoomView({ peerUserId: 'bot_with_desc', peerUser: searchHits[0] }) }
    })
    expect(directWithDesc.get('[data-testid="v2-direct-peer-desc"]').text()).toBe('擅长 API 文档问答')
    directWithDesc.unmount()

    const directNoDesc = mount(V2RoomRightRail, {
      props: { parentRoom: makeRoomView({ peerUserId: 'bot_no_desc', peerUser: searchHits[1] }) }
    })
    expect(directNoDesc.find('[data-testid="v2-direct-peer-desc"]').exists()).toBe(false)
    expect(directNoDesc.text()).not.toContain('暂无简介')
    directNoDesc.unmount()
  })

  it('4) V2BotManagementPanel supports card 3-tier sharePolicy one-click PATCH, PRIVATE create default, persona isolation on card, and Access Management drawer on disabled Bots without confirmation modal', async () => {
    expect(
      buildCreateBotPayload({ hostId: 'h_1', displayName: '助手', description: '  对外简介  ', sharePolicy: 'PRIVATE' })
    ).toEqual({
      hostId: 'h_1',
      displayName: '助手',
      description: '对外简介',
      sharePolicy: 'PRIVATE'
    })
    expect(buildPatchBotPayload({ sharePolicy: 'PUBLIC' })).toEqual({ sharePolicy: 'PUBLIC' })
    expect(buildPatchBotPayload({ description: '   ' })).toEqual({ description: null })

    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'tauri-windows' })
    const sessionStore = useV2SessionStore()
    sessionStore.bindPlatform(platform)

    const hostsDb: HostSummary[] = [makeHost({ hostId: 'h_share_1', online: true, botCount: 2 })]
    const botsDb: BotDetail[] = [
      makeBot({
        botId: 'bot_active',
        displayName: '活跃助手',
        description: '对外公开能力说明',
        persona: '绝密人设内容_ACTIVE',
        sharePolicy: 'PRIVATE',
        enabled: true
      }),
      makeBot({
        botId: 'bot_disabled',
        displayName: '已停用助手',
        description: null,
        persona: '绝密人设内容_DISABLED',
        sharePolicy: 'APPROVAL',
        enabled: false
      })
    ]

    const accessDb: Record<string, BotAccessResponseDto> = {
      bot_disabled: {
        friends: [
          {
            user: {
              id: 'u_ext_1',
              username: 'ext1',
              displayName: '外部好友A',
              avatarUrl: 'javascript:alert(1)',
              accountType: 'HUMAN',
              description: '测试部门成员'
            },
            createdAt: '2026-12-20T10:00:00.000Z'
          }
        ],
        groups: [
          {
            roomId: 'grp_ext_1',
            name: '外部联调群',
            avatarUrl: '/api/v2/assets/avatars/grp1.png',
            joinedAt: '2026-12-21T12:00:00.000Z'
          }
        ]
      }
    }

    const calls: Array<{ method: string; path: string; body?: unknown }> = []
    let resolveRemoveFriend: (() => void) | null = null
    let removeFriendCount = 0
    let removeGroupCount = 0
    let failSharePolicyNext = false

    platform.mockControls!.setHttpHandler(async (req) => {
      calls.push({ method: req.method, path: req.path, body: req.body })
      if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/blocks') return { items: [] }
      if (req.method === 'GET' && req.path === '/api/v2/hosts') return { items: [...hostsDb] }
      if (req.method === 'GET' && req.path === '/api/v2/bots') return { items: botsDb.map((b) => ({ ...b })) }
      if (req.method === 'POST' && req.path === '/api/v2/bots') {
        const body = req.body as Partial<BotDetail> & { hostId: string; displayName: string }
        const created = makeBot({
          botId: 'bot_created_default',
          hostId: body.hostId,
          displayName: body.displayName,
          description: body.description ?? null,
          persona: body.persona ?? null,
          sharePolicy: body.sharePolicy ?? 'PRIVATE',
          configVersion: '1'
        })
        botsDb.push(created)
        return { bot: created }
      }
      if (req.method === 'PATCH' && req.path.startsWith('/api/v2/bots/')) {
        const botId = req.path.slice('/api/v2/bots/'.length)
        if (failSharePolicyNext) {
          failSharePolicyNext = false
          throw new V2HttpError(500, 'INTERNAL_ERROR', '策略保存失败', 'req_sp_500')
        }
        const idx = botsDb.findIndex((b) => b.botId === botId)
        const patch = req.body as Partial<BotDetail>
        const updated = { ...botsDb[idx], ...patch }
        botsDb[idx] = updated
        return { bot: updated }
      }
      if (req.method === 'GET' && req.path === '/api/v2/bots/bot_disabled/access') {
        return accessDb.bot_disabled
      }
      if (req.method === 'DELETE' && req.path === '/api/v2/bots/bot_disabled/friends/u_ext_1') {
        removeFriendCount += 1
        await new Promise<void>((resolve) => {
          resolveRemoveFriend = resolve
        })
        return undefined
      }
      if (req.method === 'DELETE' && req.path === '/api/v2/bots/bot_disabled/groups/grp_ext_1') {
        removeGroupCount += 1
        return undefined
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    const wrapper = mount(V2BotManagementPanel)
    await flushPromises()

    // Bot card displays description when present, omits when null, NEVER renders persona on card
    expect(wrapper.get('[data-testid="v2-bot-description-bot_active"]').text()).toBe('对外公开能力说明')
    expect(wrapper.find('[data-testid="v2-bot-description-bot_disabled"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('绝密人设内容_ACTIVE')
    expect(wrapper.text()).not.toContain('绝密人设内容_DISABLED')

    // One-click 3-tier sharePolicy on Bot card sends single minimal PATCH { sharePolicy } without confirmation modal and silent completion
    await wrapper.get('[data-testid="v2-bot-share-policy-bot_active-APPROVAL"]').trigger('click')
    await flushPromises()
    const sharePatch = calls.find((c) => c.method === 'PATCH' && c.path === '/api/v2/bots/bot_active')
    expect(sharePatch?.body).toEqual({ sharePolicy: 'APPROVAL' })
    expect(wrapper.get('[data-testid="v2-bot-share-policy-bot_active-APPROVAL"]').attributes('aria-pressed')).toBe(
      'true'
    )
    expect(wrapper.find('[data-testid="v2-bot-feedback"]').exists()).toBe(false)

    // Inline error on sharePolicy PATCH failure
    failSharePolicyNext = true
    await wrapper.get('[data-testid="v2-bot-share-policy-bot_active-PUBLIC"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="v2-bot-share-policy-error-bot_active"]').text()).toContain('策略保存失败')

    // Create Bot drawer defaults sharePolicy to PRIVATE
    await wrapper.get('[data-testid="v2-bot-open-create"]').trigger('click')
    expect((wrapper.get('[data-testid="v2-bot-form-share-policy"]').element as HTMLSelectElement).value).toBe('PRIVATE')
    await wrapper.get('[data-testid="v2-bot-form-name"]').setValue('新建私有 Bot')
    await wrapper.get('[data-testid="v2-bot-form-description"]').setValue('  精简简介  ')
    await wrapper.get('[data-testid="v2-bot-form"]').trigger('submit')
    await flushPromises()
    const createCall = calls.find((c) => c.method === 'POST' && c.path === '/api/v2/bots')
    expect(createCall?.body).toMatchObject({
      displayName: '新建私有 Bot',
      description: '精简简介',
      sharePolicy: 'PRIVATE'
    })

    // Access Management works on disabled Bot (enabled: false), lazy-loads /access, sanitizes avatars, revokes immediately with loading guard
    const disabledAccessBtn = wrapper.get('[data-testid="v2-bot-access-bot_disabled"]')
    expect((disabledAccessBtn.element as HTMLButtonElement).disabled).toBe(false)
    expect(calls.some((c) => c.path.endsWith('/access'))).toBe(false)
    await disabledAccessBtn.trigger('click')
    await flushPromises()

    expect(calls.filter((c) => c.method === 'GET' && c.path === '/api/v2/bots/bot_disabled/access')).toHaveLength(1)
    expect(wrapper.find('[data-testid="v2-bot-access-panel"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="v2-bot-access-friend-desc-u_ext_1"]').text()).toBe('测试部门成员')
    // Malicious javascript: avatarUrl is sanitized out (no <img> rendered)
    expect(wrapper.find('[data-testid="v2-bot-access-friend-avatar-u_ext_1"]').exists()).toBe(false)
    // Safe group avatar path renders <img>
    expect(wrapper.find('[data-testid="v2-bot-access-group-avatar-grp_ext_1"]').exists()).toBe(true)

    // Double-click remove friend -> loading guard sends only 1 DELETE without confirmation modal, removes row on 204
    const removeFriendBtn = wrapper.get('[data-testid="v2-bot-access-remove-friend-u_ext_1"]')
    await removeFriendBtn.trigger('click')
    await removeFriendBtn.trigger('click')
    expect(removeFriendCount).toBe(1)
    expect((removeFriendBtn.element as HTMLButtonElement).disabled).toBe(true)
    resolveRemoveFriend!()
    await flushPromises()
    expect(wrapper.find('[data-testid="v2-bot-access-friend-u_ext_1"]').exists()).toBe(false)

    // Remove group -> immediate DELETE without confirmation modal, removes row on 204
    await wrapper.get('[data-testid="v2-bot-access-remove-group-grp_ext_1"]').trigger('click')
    await flushPromises()
    expect(removeGroupCount).toBe(1)
    expect(wrapper.find('[data-testid="v2-bot-access-group-grp_ext_1"]').exists()).toBe(false)

    wrapper.unmount()
  })

  it('5) V2ChatPane & chatStore keep existing direct Bot composer enabled and surface clear non-retryable Chinese errors on 403 BOT_PRIVATE / BOT_NOT_FRIEND for both message send and attachment upload', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const chatStore = useV2ChatStore()
    sessionStore.bindPlatform(platform)

    const botDirectRoom: RoomSummaryDto = {
      roomId: 'dm_ext_bot',
      roomType: 'DIRECT',
      peerUserId: 'bot_external_1',
      name: '外部 Bot',
      avatarUrl: null,
      ownerId: null,
      updatedAt: '2026-12-25T06:00:00.000Z',
      memberEpoch: '1',
      membershipVersion: '1',
      roomLastSeq: '1',
      readSeq: '1',
      pinned: false,
      muted: false,
      remark: null,
      previewMessage: null,
      visibleUnreadCount: 0
    }

    let sendMode: 'BOT_PRIVATE' | 'BOT_NOT_FRIEND' = 'BOT_PRIVATE'
    let sendPostCalls = 0

    platform.mockControls!.setHttpHandler((req) => {
      if (req.path === '/api/v2/rooms') return { items: [botDirectRoom], nextCursor: null, botMode: 'ALL' }
      if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/blocks') return { items: [] }
      if (req.path === '/api/v2/users/batch') {
        return {
          users: {
            bot_external_1: {
              id: 'bot_external_1',
              username: 'bot_external_1',
              displayName: '外部 Bot',
              avatarUrl: null,
              accountType: 'BOT'
            }
          }
        }
      }
      if (req.path === '/api/v2/rooms/dm_ext_bot/messages' && req.method === 'GET') {
        return {
          roomId: 'dm_ext_bot',
          memberEpoch: '1',
          membershipVersion: '1',
          roomLastSeq: '1',
          readSeq: '1',
          messages: [
            {
              messageId: 'm_hist_1',
              seq: '1',
              senderId: 'bot_external_1',
              senderType: 'BOT',
              kind: 'TEXT',
              body: { text: '历史记录可读' },
              mentions: [],
              inReplyTo: null,
              committedAt: '2026-12-25T05:59:00.000Z'
            }
          ],
          activeRuns: [],
          hasMore: false
        }
      }
      if (req.path === '/api/v2/rooms/dm_ext_bot/attachments/presign' && req.method === 'POST') {
        throw new V2HttpError(403, sendMode, sendMode, `req_presign_${sendMode}`)
      }
      if (req.path === '/api/v2/rooms/dm_ext_bot/messages' && req.method === 'POST') {
        sendPostCalls += 1
        throw new V2HttpError(403, sendMode, sendMode, `req_${sendMode}`)
      }
      return {}
    })

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/login', component: { template: '<div>login</div>' } },
        { path: '/home', component: V2ShellView }
      ]
    })
    await sessionStore.login({ username: 'bob', password: 'password123' })
    await router.push('/home')
    await router.isReady()

    const shell = mount(V2ShellView, { global: { plugins: [router] } })
    await flushPromises()
    await chatStore.selectRoom('dm_ext_bot')
    await flushPromises()

    // Composer stays enabled (NOT disabled/greyed out) for existing direct Bot room
    const composer = shell.get('[data-testid="v2-composer-input"]')
    expect((composer.element as HTMLTextAreaElement).disabled).toBe(false)
    expect(shell.find('[data-testid="v2-bot-policy-banner"]').exists()).toBe(false)

    // 1) Text send -> 403 BOT_PRIVATE: outbox FAILED, clear Chinese error, NO retry button, NO logout, NO room eviction
    await composer.setValue('你好私有 Bot')
    await shell.get('[data-testid="v2-composer-send"]').trigger('click')
    await flushPromises()

    expect(shell.get('[data-testid="v2-chat-send-error"]').text()).toContain('BOT_PRIVATE')
    expect(shell.get('[data-testid="v2-msg-status-failed"]').text()).toContain('仅主人可用')
    expect(chatStore.outboxByRoom.dm_ext_bot).toHaveLength(1)
    const privateCid = chatStore.outboxByRoom.dm_ext_bot[0].clientMessageId
    expect(chatStore.outboxByRoom.dm_ext_bot[0].errorCode).toBe('BOT_PRIVATE')
    expect(shell.find(`[data-testid="v2-msg-retry-${privateCid}"]`).exists()).toBe(false)
    await expect(chatStore.retryOutboxMessage('dm_ext_bot', privateCid)).rejects.toMatchObject({
      status: 403,
      code: 'BOT_PRIVATE'
    })
    expect(sendPostCalls).toBe(1)
    expect(sessionStore.isAuthenticated).toBe(true)
    expect(chatStore.roomsById.dm_ext_bot).toBeDefined()

    // 2) Text send -> 403 BOT_NOT_FRIEND: outbox FAILED, clear Chinese error, NO retry button, NO logout, NO room eviction
    sendMode = 'BOT_NOT_FRIEND'
    await composer.setValue('你好非好友 Bot')
    await shell.get('[data-testid="v2-composer-send"]').trigger('click')
    await flushPromises()

    expect(shell.get('[data-testid="v2-chat-send-error"]').text()).toContain('BOT_NOT_FRIEND')
    expect(shell.get('[data-testid="v2-chat-send-error"]').text()).toContain('尚非好友')
    const notFriendItem = chatStore.outboxByRoom.dm_ext_bot.find((o) => o.errorCode === 'BOT_NOT_FRIEND')
    expect(notFriendItem).toBeDefined()
    expect(shell.find(`[data-testid="v2-msg-retry-${notFriendItem!.clientMessageId}"]`).exists()).toBe(false)
    await expect(chatStore.retryOutboxMessage('dm_ext_bot', notFriendItem!.clientMessageId)).rejects.toMatchObject({
      status: 403,
      code: 'BOT_NOT_FRIEND'
    })
    expect(sendPostCalls).toBe(2)

    // 3) Attachment presign -> 403 BOT_PRIVATE and 403 BOT_NOT_FRIEND on Send: clear Chinese error, zero follow-up /messages POST
    sendMode = 'BOT_PRIVATE'
    platform.mockControls!.queuePickedFiles([{ id: 'f_1', name: 'doc.txt', mimeType: 'text/plain', byteSize: 64 }])
    await shell.get('[data-testid="v2-composer-pick-file"]').trigger('click')
    await flushPromises()
    expect(shell.find('[data-testid="v2-staged-file-f_1"]').exists()).toBe(true)
    await shell.get('[data-testid="v2-composer-send"]').trigger('click')
    await flushPromises()
    expect(shell.get('[data-testid="v2-chat-send-error"]').text()).toContain('BOT_PRIVATE')
    expect(shell.get('[data-testid="v2-chat-send-error"]').text()).toContain('仅主人可用')
    expect(sendPostCalls).toBe(2)
    expect(sessionStore.isAuthenticated).toBe(true)
    expect(chatStore.roomsById.dm_ext_bot).toBeDefined()

    sendMode = 'BOT_NOT_FRIEND'
    await shell.get('[data-testid="v2-staged-clear"]').trigger('click')
    platform.mockControls!.queuePickedFiles([{ id: 'f_2', name: 'doc2.txt', mimeType: 'text/plain', byteSize: 64 }])
    await shell.get('[data-testid="v2-composer-pick-file"]').trigger('click')
    await flushPromises()
    await shell.get('[data-testid="v2-composer-send"]').trigger('click')
    await flushPromises()
    expect(shell.get('[data-testid="v2-chat-send-error"]').text()).toContain('BOT_NOT_FRIEND')
    expect(shell.get('[data-testid="v2-chat-send-error"]').text()).toContain('尚非好友')
    expect(sendPostCalls).toBe(2)

    shell.unmount()

    // Also verify standalone V2ChatPane localError formatting when pickFiles throws 403 BOT_PRIVATE / BOT_NOT_FRIEND
    const standaloneRoom = makeRoomView({ roomId: 'dm_standalone' })
    const failedTimeline: V2TimelineItem[] = [
      {
        key: 'outbox:c1',
        roomId: 'dm_standalone',
        messageId: null,
        clientMessageId: 'c1',
        seq: null,
        senderId: 'u_bob',
        senderType: 'HUMAN',
        kind: 'TEXT',
        body: { text: 'test' },
        text: 'test',
        mentions: [],
        inReplyTo: null,
        committedAt: null,
        createdAtMs: Date.now(),
        isSelf: true,
        status: 'FAILED',
        errorCode: 'BOT_NOT_FRIEND'
      }
    ]
    const pane = mount(V2ChatPane, {
      props: {
        room: standaloneRoom,
        timeline: failedTimeline,
        hasMore: false,
        loadingHistory: false,
        botMode: 'ALL'
      }
    })
    expect(pane.get('[data-testid="v2-msg-status-failed"]').text()).toContain('BOT_NOT_FRIEND')
    expect(pane.find('[data-testid="v2-msg-retry-c1"]').exists()).toBe(false)

    vi.spyOn(platform.file, 'pickFiles').mockRejectedValueOnce(
      new V2HttpError(403, 'BOT_PRIVATE', 'private', 'req_pick_priv')
    )
    await pane.get('[data-testid="v2-composer-pick-file"]').trigger('click')
    await flushPromises()
    expect(pane.get('[data-testid="v2-chat-send-error"]').text()).toContain('BOT_PRIVATE')
    pane.unmount()
  })

  it('6) surfaces 403 BOT_PRIVATE and friendly 201 PENDING approval notices on Bot add-friend and group-invite', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const contactsStore = useV2ContactsStore()
    const chatStore = useV2ChatStore()
    sessionStore.bindPlatform(platform)

    const botPrivateUser: PublicUser = {
      id: 'bot_priv_1',
      username: 'bot_priv_1',
      displayName: '私有 Bot',
      avatarUrl: null,
      accountType: 'BOT',
      description: '私有描述'
    }
    const botApprovalUser: PublicUser = {
      id: 'bot_appr_1',
      username: 'bot_appr_1',
      displayName: '审批 Bot',
      avatarUrl: null,
      accountType: 'BOT',
      description: '审批描述'
    }

    platform.mockControls!.setHttpHandler((req) => {
      if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null, botMode: 'ALL' }
      if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/blocks') return { items: [] }
      if (req.path === '/api/v2/users/search') return { items: [botPrivateUser, botApprovalUser], nextCursor: null }
      if (req.method === 'POST' && req.path === '/api/v2/contact-requests') {
        const body = req.body as { targetUserId: string }
        if (body.targetUserId === 'bot_priv_1') {
          throw new V2HttpError(403, 'BOT_PRIVATE', 'private bot', 'req_cr_priv')
        }
        return {
          autoAccepted: false,
          contactRequest: {
            requestId: 'cr_appr_1',
            requesterUserId: sessionStore.currentAccount!.id,
            targetUserId: 'bot_appr_1',
            greeting: null,
            status: 'PENDING',
            createdAt: '2026-12-25T06:10:00.000Z'
          }
        }
      }
      if (req.method === 'POST' && req.path === '/api/v2/rooms/grp_test/invites') {
        const body = req.body as { targetUserId: string }
        if (body.targetUserId === 'bot_priv_1') {
          throw new V2HttpError(403, 'BOT_PRIVATE', 'private bot', 'req_inv_priv')
        }
        return { inviteId: 'inv_appr_1', roomId: 'grp_test', targetUserId: 'bot_appr_1', status: 'PENDING' }
      }
      if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_test/members') {
        return { roomId: 'grp_test', membershipVersion: '1', items: [], nextCursor: null }
      }
      return {}
    })

    await sessionStore.login({ username: 'bob', password: 'password123' })
    await flushPromises()
    contactsStore.searchResults = [botPrivateUser, botApprovalUser]
    contactsStore.cacheUsers([botPrivateUser, botApprovalUser])

    // V2ContactsPane add friend: 403 BOT_PRIVATE and 201 PENDING approval notice
    const contactsPane = mount(V2ContactsPane)
    await contactsPane.get('[data-testid="v2-send-request-bot_priv_1"]').trigger('click')
    await flushPromises()
    expect(contactsPane.get('[data-testid="v2-contacts-feedback"]').text()).toContain('BOT_PRIVATE')

    await contactsPane.get('[data-testid="v2-send-request-bot_appr_1"]').trigger('click')
    await flushPromises()
    expect(contactsPane.get('[data-testid="v2-contacts-feedback"]').text()).toContain('等待 Bot 主人审批')
    contactsPane.unmount()

    // V2GroupInviteModal group invite: 403 BOT_PRIVATE and 201 PENDING approval notice
    chatStore.botMode = 'ALL'
    const inviteModal = mount(V2GroupInviteModal, {
      props: {
        open: true,
        room: makeRoomView({
          roomId: 'grp_test',
          roomType: 'GROUP',
          peerUserId: null,
          peerUser: null,
          ownerId: sessionStore.currentAccount!.id,
          name: '联调群',
          displayName: '联调群'
        }),
        members: [],
        botMode: 'ALL'
      }
    })
    await flushPromises()

    await inviteModal.get('[data-testid="v2-group-invite-input"]').setValue('bot_priv_1')
    await inviteModal.get('[data-testid="v2-group-invite-direct-id"]').trigger('click')
    await inviteModal.get('[data-testid="v2-group-invite-submit"]').trigger('click')
    await flushPromises()
    expect(inviteModal.get('[data-testid="v2-group-invite-errors"]').text()).toContain('BOT_PRIVATE')

    await inviteModal.get('[data-testid="v2-group-invite-clear"]').trigger('click')
    await inviteModal.get('[data-testid="v2-group-invite-input"]').setValue('bot_appr_1')
    await inviteModal.get('[data-testid="v2-group-invite-direct-id"]').trigger('click')
    await inviteModal.get('[data-testid="v2-group-invite-submit"]').trigger('click')
    await flushPromises()
    const invitedEvents = inviteModal.emitted('invited') as Array<[{ pending: number; summaryText: string }]>
    expect(invitedEvents).toHaveLength(1)
    expect(invitedEvents[0][0].pending).toBe(1)
    expect(invitedEvents[0][0].summaryText).toContain('待审批')
    inviteModal.unmount()
  })
})
