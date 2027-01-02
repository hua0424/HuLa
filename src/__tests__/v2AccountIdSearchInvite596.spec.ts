import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import V2BotManagementPanel from '@/components/V2BotManagementPanel.vue'
import V2ContactsPane from '@/components/V2ContactsPane.vue'
import V2GroupInviteModal from '@/components/V2GroupInviteModal.vue'
import V2ProfilePane from '@/components/V2ProfilePane.vue'
import V2RoomRightRail from '@/components/V2RoomRightRail.vue'
import { resetV2CoreContextForTest } from '@/core/context'
import { useV2BotStore } from '@/core/stores/bot'
import { useV2ContactsStore } from '@/core/stores/contacts'
import { useV2SessionStore } from '@/core/stores/session'
import type { BotDetail, ContactItemDto, HostSummary, RoomMemberDto, V2RoomView } from '@/core/types'
import { createPlatformContainer } from '@/platform'
import { makeRoomView as baseMakeRoomView } from '@/__tests__/helpers/v2Fixtures'
import type { PublicUser } from '@/platform/contracts/auth'

const makeGroupRoom = (overrides: Partial<V2RoomView> = {}) =>
  baseMakeRoomView({
    roomId: 'grp_596',
    name: '协作群',
    displayName: '协作群',
    ownerId: 'u_self_596',
    roomLastSeq: '1',
    readSeq: '1',
    updatedAt: '2026-12-23T08:00:00.000Z',
    ...overrides
  })

describe('v2 #596 accountId display/copy, unified contact search, and group quick-invite', () => {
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

  it('renders accountId and copy controls on profile/Bot panels and shows accountId + Bot badge across search, contacts, and group members', async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText }
    })

    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    sessionStore.bindPlatform(platform)

    const humanUser: PublicUser = {
      id: 'u_dup_human',
      username: 'alice_human',
      displayName: '同名测试',
      avatarUrl: null,
      accountType: 'HUMAN'
    }
    const botUser: PublicUser = {
      id: 'bot_dup_1',
      username: 'bot_internal_placeholder_01',
      displayName: '同名测试',
      avatarUrl: null,
      accountType: 'BOT'
    }
    const ownHost: HostSummary = {
      hostId: 'h_own_panel_1',
      ownerId: 'usr_alice_01',
      displayName: '开发机',
      secretVersion: 1,
      online: true,
      osPlatform: 'win32',
      osArch: 'x64',
      frameworks: [],
      catalogVersion: '1',
      botCount: 1,
      enabled: true,
      lastSeenAt: '2026-12-23T08:00:00.000Z',
      createdAt: '2026-12-23T08:00:00.000Z',
      updatedAt: '2026-12-23T08:00:00.000Z'
    }
    const ownBot: BotDetail = {
      botId: 'bot_own_panel_1',
      hostId: 'h_own_panel_1',
      ownerId: 'usr_alice_01',
      displayName: '代码助手',
      avatarUrl: null,
      persona: null,
      frameworkId: null,
      modelId: null,
      reasoningEffort: null,
      configVersion: '1',
      contextGeneration: '1',
      enabled: true,
      createdAt: '2026-12-23T08:00:00.000Z',
      updatedAt: '2026-12-23T08:00:00.000Z'
    }
    const groupMembers: RoomMemberDto[] = [
      { userId: humanUser.id, role: 'OWNER', memberEpoch: '1', nicknameInRoom: null, user: humanUser },
      { userId: botUser.id, role: 'BOT', memberEpoch: '1', nicknameInRoom: null, user: botUser }
    ]

    platform.mockControls!.setHttpHandler((req) => {
      if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null, botMode: 'ALL' }
      if (req.path === '/api/v2/contacts') {
        return {
          items: [
            { user: humanUser, remark: null },
            { user: botUser, remark: null }
          ] satisfies ContactItemDto[],
          nextCursor: null
        }
      }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/blocks') return { items: [] }
      if (req.path === '/api/v2/hosts') return { items: [ownHost] }
      if (req.path === '/api/v2/bots') return { items: [ownBot] }
      if (req.path === '/api/v2/users/search') return { items: [humanUser, botUser], nextCursor: null }
      if (req.path === '/api/v2/rooms/grp_596/members') {
        return { roomId: 'grp_596', membershipVersion: '1', items: groupMembers, nextCursor: null }
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    const selfId = sessionStore.currentAccount!.id

    // 1) 「我」页：展示完整 accountId 与一键复制
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/v2/desktop/chat', component: { template: '<div />' } }]
    })
    await router.push('/v2/desktop/chat')
    await router.isReady()
    const profileWrapper = mount(V2ProfilePane, { global: { plugins: [router] } })
    expect(profileWrapper.get('[data-testid="v2-profile-account-id"]').text()).toBe(selfId)
    await profileWrapper.get('[data-testid="v2-profile-copy-account-id"]').trigger('click')
    await flushPromises()
    expect(writeText).toHaveBeenCalledWith(selfId)
    profileWrapper.unmount()

    // 2) 「Bot」面板：展示完整 bot_xxx 与一键复制
    const botWrapper = mount(V2BotManagementPanel)
    await flushPromises()
    expect(botWrapper.get('[data-testid="v2-bot-account-id-bot_own_panel_1"]').text()).toBe('bot_own_panel_1')
    await botWrapper.get('[data-testid="v2-bot-copy-id-bot_own_panel_1"]').trigger('click')
    await flushPromises()
    expect(writeText).toHaveBeenCalledWith('bot_own_panel_1')
    botWrapper.unmount()

    // 3) 联系人搜索结果与好友列表：展示 accountId、复制按钮与 Bot 标识，不暴露 Bot 占位 username
    const contactsWrapper = mount(V2ContactsPane)
    await contactsWrapper.get('[data-testid="v2-user-search-input"]').setValue('同名测试')
    await contactsWrapper.get('[data-testid="v2-user-search-submit"]').trigger('click')
    await flushPromises()

    expect(contactsWrapper.get('[data-testid="v2-search-account-id-u_dup_human"]').text()).toBe('u_dup_human')
    expect(contactsWrapper.find('[data-testid="v2-search-bot-badge-u_dup_human"]').exists()).toBe(false)
    expect(contactsWrapper.get('[data-testid="v2-search-account-id-bot_dup_1"]').text()).toBe('bot_dup_1')
    expect(contactsWrapper.get('[data-testid="v2-search-bot-badge-bot_dup_1"]').text()).toBe('Bot')
    expect(contactsWrapper.get('[data-testid="v2-search-result-bot_dup_1"]').text()).not.toContain(
      'bot_internal_placeholder_01'
    )

    expect(contactsWrapper.get('[data-testid="v2-contact-account-id-u_dup_human"]').text()).toBe('u_dup_human')
    expect(contactsWrapper.get('[data-testid="v2-contact-account-id-bot_dup_1"]').text()).toBe('bot_dup_1')
    expect(contactsWrapper.get('[data-testid="v2-contact-bot-badge-bot_dup_1"]').text()).toBe('Bot')
    expect(contactsWrapper.get('[data-testid="v2-contact-bot_dup_1"]').text()).not.toContain(
      'bot_internal_placeholder_01'
    )
    contactsWrapper.unmount()

    // 4) 群成员列表（A2 极简行 + 右键菜单摘要）：保留 Bot 标识、右键摘要展示 accountId 且不暴露 Bot 占位 username
    const railWrapper = mount(V2RoomRightRail, {
      props: { parentRoom: makeGroupRoom({ ownerId: humanUser.id }), botMode: 'ALL' }
    })
    await flushPromises()
    expect(railWrapper.find('[data-testid="v2-group-member-bot-badge-u_dup_human"]').exists()).toBe(false)
    expect(railWrapper.get('[data-testid="v2-group-member-bot-badge-bot_dup_1"]').text()).toBe('Bot')
    expect(railWrapper.get('[data-testid="v2-group-member-bot_dup_1"]').text()).not.toContain(
      'bot_internal_placeholder_01'
    )
    await railWrapper.get('[data-testid="v2-group-member-u_dup_human"]').trigger('contextmenu')
    expect(railWrapper.get('[data-testid="v2-context-menu-header"]').text()).toContain('u_dup_human')
    await railWrapper.get('[data-testid="v2-group-member-bot_dup_1"]').trigger('contextmenu')
    expect(railWrapper.get('[data-testid="v2-context-menu-header"]').text()).toContain('bot_dup_1')
    expect(railWrapper.get('[data-testid="v2-context-menu-header"]').text()).not.toContain(
      'bot_internal_placeholder_01'
    )
    railWrapper.unmount()
  })

  it('displays both human and enabled Bot accounts in search results and refreshes contacts after Bot auto-accepted friend add', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const contactsStore = useV2ContactsStore()
    sessionStore.bindPlatform(platform)

    const humanTarget: PublicUser = {
      id: 'u_bob_596',
      username: 'bob596',
      displayName: 'Bob',
      avatarUrl: null,
      accountType: 'HUMAN'
    }
    const botTarget: PublicUser = {
      id: 'bot_helper_596',
      username: 'bot_placeholder_596',
      displayName: 'Bob 助手',
      avatarUrl: null,
      accountType: 'BOT'
    }

    const contactsDb: ContactItemDto[] = []
    const sentRequests: Array<{ targetUserId: string; greeting?: string }> = []

    platform.mockControls!.setHttpHandler((req) => {
      if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/contacts') return { items: [...contactsDb], nextCursor: null }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/blocks') return { items: [] }
      if (req.method === 'GET' && req.path === '/api/v2/users/search') {
        return { items: [humanTarget, botTarget], nextCursor: null }
      }
      if (req.method === 'POST' && req.path === '/api/v2/contact-requests') {
        const body = req.body as { targetUserId: string; greeting?: string }
        sentRequests.push(body)
        if (body.targetUserId === botTarget.id) {
          const contact: ContactItemDto = { user: botTarget, remark: null }
          contactsDb.push(contact)
          return { autoAccepted: true, contact }
        }
        return {
          autoAccepted: false,
          contactRequest: {
            requestId: 'req_human_1',
            requesterUserId: sessionStore.currentAccount!.id,
            targetUserId: body.targetUserId,
            greeting: body.greeting ?? null,
            status: 'PENDING',
            createdAt: '2026-12-23T08:00:00.000Z'
          }
        }
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    const wrapper = mount(V2ContactsPane)
    await flushPromises()

    await wrapper.get('[data-testid="v2-user-search-input"]').setValue('Bob')
    await wrapper.get('[data-testid="v2-user-search-submit"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="v2-search-result-u_bob_596"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="v2-search-result-bot_helper_596"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="v2-search-bot-badge-bot_helper_596"]').text()).toBe('Bot')

    // Trigger add-friend for human
    await wrapper.get('[data-testid="v2-send-request-u_bob_596"]').trigger('click')
    await flushPromises()
    expect(sentRequests[0]).toEqual({ targetUserId: 'u_bob_596' })
    expect(contactsStore.contacts).toHaveLength(0)

    // Trigger add-friend for enabled Bot -> auto-accepted & friend list refreshed immediately
    await wrapper.get('[data-testid="v2-send-request-bot_helper_596"]').trigger('click')
    await flushPromises()
    expect(sentRequests[1]).toEqual({ targetUserId: 'bot_helper_596' })
    expect(contactsStore.contacts.map((c) => c.user.id)).toEqual(['bot_helper_596'])
    expect(wrapper.find('[data-testid="v2-contact-bot_helper_596"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="v2-contact-account-id-bot_helper_596"]').text()).toBe('bot_helper_596')
    expect(wrapper.get('[data-testid="v2-contact-bot-badge-bot_helper_596"]').text()).toBe('Bot')
    wrapper.unmount()
  })

  it('includes unfriended own enabled Bots in ALL-mode group quick invite, deduplicates, excludes existing members, and preserves manual accountId invite', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    sessionStore.bindPlatform(platform)

    const friendOut: PublicUser = {
      id: 'u_friend_out',
      username: 'friend_out',
      displayName: '未入群好友',
      avatarUrl: null,
      accountType: 'HUMAN'
    }
    const friendIn: PublicUser = {
      id: 'u_friend_in',
      username: 'friend_in',
      displayName: '已在群好友',
      avatarUrl: null,
      accountType: 'HUMAN'
    }
    const ownFriendedBot: PublicUser = {
      id: 'bot_own_friended',
      username: 'bot_friended',
      displayName: '已加好友助手',
      avatarUrl: null,
      accountType: 'BOT'
    }
    const ownInGroupBot: PublicUser = {
      id: 'bot_own_in_group',
      username: 'bot_in_group',
      displayName: '已在群助手',
      avatarUrl: null,
      accountType: 'BOT'
    }

    const ownBots: BotDetail[] = [
      {
        botId: 'bot_own_friended',
        hostId: 'h_1',
        ownerId: 'usr_alice_01',
        displayName: '已加好友助手',
        avatarUrl: null,
        persona: null,
        frameworkId: null,
        modelId: null,
        reasoningEffort: null,
        configVersion: '1',
        contextGeneration: '1',
        enabled: true,
        createdAt: '2026-12-23T08:00:00.000Z',
        updatedAt: '2026-12-23T08:00:00.000Z'
      },
      {
        botId: 'bot_own_unfriended',
        hostId: 'h_2',
        ownerId: 'usr_alice_01',
        displayName: '未加好友已启用助手',
        avatarUrl: null,
        persona: null,
        frameworkId: null,
        modelId: null,
        reasoningEffort: null,
        configVersion: '1',
        contextGeneration: '1',
        enabled: true,
        createdAt: '2026-12-23T08:00:00.000Z',
        updatedAt: '2026-12-23T08:00:00.000Z'
      },
      {
        botId: 'bot_own_in_group',
        hostId: 'h_1',
        ownerId: 'usr_alice_01',
        displayName: '已在群助手',
        avatarUrl: null,
        persona: null,
        frameworkId: null,
        modelId: null,
        reasoningEffort: null,
        configVersion: '1',
        contextGeneration: '1',
        enabled: true,
        createdAt: '2026-12-23T08:00:00.000Z',
        updatedAt: '2026-12-23T08:00:00.000Z'
      },
      {
        botId: 'bot_own_disabled',
        hostId: 'h_2',
        ownerId: 'usr_alice_01',
        displayName: '未启用助手',
        avatarUrl: null,
        persona: null,
        frameworkId: null,
        modelId: null,
        reasoningEffort: null,
        configVersion: '1',
        contextGeneration: '1',
        enabled: false,
        createdAt: '2026-12-23T08:00:00.000Z',
        updatedAt: '2026-12-23T08:00:00.000Z'
      }
    ]

    const membersDb: RoomMemberDto[] = [
      { userId: friendIn.id, role: 'MEMBER', memberEpoch: '1', nicknameInRoom: null, user: friendIn },
      { userId: ownInGroupBot.id, role: 'BOT', memberEpoch: '1', nicknameInRoom: null, user: ownInGroupBot }
    ]

    const invitedTargetIds: string[] = []
    let botFetchCount = 0

    platform.mockControls!.setHttpHandler((req) => {
      if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null, botMode: 'ALL' }
      if (req.path === '/api/v2/contacts') {
        return {
          items: [
            { user: friendOut, remark: null },
            { user: friendIn, remark: null },
            { user: ownFriendedBot, remark: '备注版助手' }
          ] satisfies ContactItemDto[],
          nextCursor: null
        }
      }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/blocks') return { items: [] }
      if (req.method === 'GET' && req.path === '/api/v2/bots') {
        botFetchCount += 1
        return { items: ownBots }
      }
      if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_596/members') {
        return { roomId: 'grp_596', membershipVersion: '1', items: [...membersDb], nextCursor: null }
      }
      if (req.method === 'POST' && req.path === '/api/v2/rooms/grp_596/invites') {
        const body = req.body as { targetUserId: string }
        invitedTargetIds.push(body.targetUserId)
        return {
          roomId: 'grp_596',
          targetUserId: body.targetUserId,
          status: 'JOINED',
          memberEpoch: '2',
          membershipVersion: '2'
        }
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })

    // Open V2GroupInviteModal directly without visiting V2BotManagementPanel first
    const wrapper = mount(V2GroupInviteModal, {
      props: { open: false, room: makeGroupRoom(), members: membersDb, botMode: 'ALL' }
    })
    await wrapper.setProps({ open: true })
    await flushPromises()

    expect(botFetchCount).toBe(1)

    // Included: non-member friend, deduplicated friended own Bot, and unfriended own enabled Bot across Hosts
    expect(wrapper.find('[data-testid="v2-group-invite-option-u_friend_out"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-testid="v2-group-invite-option-bot_own_friended"]')).toHaveLength(1)
    expect(wrapper.find('[data-testid="v2-group-invite-option-bot_own_unfriended"]').exists()).toBe(true)

    // Existing group members are marked as in-group & disabled; disabled Bot is excluded
    expect(
      (wrapper.get('[data-testid="v2-group-invite-checkbox-u_friend_in"]').element as HTMLInputElement).disabled
    ).toBe(true)
    expect(
      (wrapper.get('[data-testid="v2-group-invite-checkbox-bot_own_in_group"]').element as HTMLInputElement).disabled
    ).toBe(true)
    expect(wrapper.find('[data-testid="v2-group-invite-option-bot_own_disabled"]').exists()).toBe(false)

    // Invite unfriended own enabled Bot + manual accountId direct invite together
    await wrapper.get('[data-testid="v2-group-invite-checkbox-bot_own_unfriended"]').trigger('change')
    await wrapper.get('[data-testid="v2-group-invite-input"]').setValue('bot_manual_direct_999')
    await wrapper.get('[data-testid="v2-group-invite-direct-id"]').trigger('click')
    await wrapper.get('[data-testid="v2-group-invite-submit"]').trigger('click')
    await flushPromises()
    expect(invitedTargetIds).toContain('bot_own_unfriended')
    expect(invitedTargetIds).toContain('bot_manual_direct_999')

    wrapper.unmount()
  })
})
