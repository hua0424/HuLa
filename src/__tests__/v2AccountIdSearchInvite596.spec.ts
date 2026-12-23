import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import V2AiclawPanel from '@/components/V2AiclawPanel.vue'
import V2ContactsPane from '@/components/V2ContactsPane.vue'
import V2ProfilePane from '@/components/V2ProfilePane.vue'
import V2RoomSettingsPanel from '@/components/V2RoomSettingsPanel.vue'
import { resetV2CoreContextForTest } from '@/core/context'
import { useV2AiclawStore } from '@/core/stores/aiclaw'
import { useV2ContactsStore } from '@/core/stores/contacts'
import { useV2SessionStore } from '@/core/stores/session'
import type { AiclawInstanceDto, ContactItemDto, RoomMemberDto, V2RoomView } from '@/core/types'
import { createPlatformContainer } from '@/platform'
import type { PublicUser } from '@/platform/contracts/auth'

function makeGroupRoom(overrides: Partial<V2RoomView> = {}): V2RoomView {
  return {
    roomId: 'grp_596',
    roomType: 'GROUP',
    name: '协作群',
    avatarUrl: null,
    peerUserId: null,
    ownerId: 'u_self_596',
    memberEpoch: '1',
    membershipVersion: '1',
    pinned: false,
    muted: false,
    roomLastSeq: '1',
    serverUnreadCount: 0,
    previewJson: null,
    updatedAt: '2026-12-23T08:00:00.000Z',
    readSeq: '1',
    remark: null,
    peerUser: null,
    displayName: '协作群',
    displayAvatarUrl: null,
    previewText: '',
    unreadCount: 0,
    ...overrides
  }
}

describe('v2 #596 accountId display/copy, unified contact search, and group quick-invite', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetV2CoreContextForTest()
    if (typeof localStorage !== 'undefined') localStorage.clear()
    if (typeof sessionStorage !== 'undefined') sessionStorage.clear()
  })

  afterEach(() => {
    useV2AiclawStore().stopRoomTaskPolling()
    useV2SessionStore().resetForTest()
    resetV2CoreContextForTest()
    vi.restoreAllMocks()
  })

  it('renders accountId and copy controls on profile/Aiclaw panels and shows accountId + AI badge across search, contacts, and group members', async () => {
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
    const aiUser: PublicUser = {
      id: 'ac_dup_ai',
      username: 'aiclaw_internal_placeholder_01',
      displayName: '同名测试',
      avatarUrl: null,
      accountType: 'AICLAW'
    }
    const ownInstance: AiclawInstanceDto = {
      aiclawId: 'ac_own_panel_1',
      displayName: '代码助手',
      avatarUrl: null,
      persona: null,
      configVersion: '1',
      enabled: true
    }
    const groupMembers: RoomMemberDto[] = [
      { userId: humanUser.id, role: 'OWNER', memberEpoch: '1', nicknameInRoom: null, user: humanUser },
      { userId: aiUser.id, role: 'MEMBER', memberEpoch: '1', nicknameInRoom: null, user: aiUser }
    ]

    platform.mockControls!.setHttpHandler((req) => {
      if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null, aiclawMode: 'ALL' }
      if (req.path === '/api/v2/contacts') {
        return {
          items: [
            { user: humanUser, remark: null },
            { user: aiUser, remark: null }
          ] satisfies ContactItemDto[],
          nextCursor: null
        }
      }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/blocks') return { items: [] }
      if (req.path === '/api/v2/aiclaw/instances') return { items: [ownInstance] }
      if (req.path === '/api/v2/users/search') return { items: [humanUser, aiUser], nextCursor: null }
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

    // 2) 「Aiclaw」面板：展示完整 ac_xxx 与一键复制
    const aiclawWrapper = mount(V2AiclawPanel)
    await flushPromises()
    expect(aiclawWrapper.get('[data-testid="v2-aiclaw-account-id-ac_own_panel_1"]').text()).toBe('ac_own_panel_1')
    await aiclawWrapper.get('[data-testid="v2-aiclaw-copy-id-ac_own_panel_1"]').trigger('click')
    await flushPromises()
    expect(writeText).toHaveBeenCalledWith('ac_own_panel_1')
    aiclawWrapper.unmount()

    // 3) 联系人搜索结果与好友列表：展示 accountId、复制按钮与 AI 标识，不暴露 AIClaw 占位 username
    const contactsWrapper = mount(V2ContactsPane)
    await contactsWrapper.get('[data-testid="v2-user-search-input"]').setValue('同名测试')
    await contactsWrapper.get('[data-testid="v2-user-search-submit"]').trigger('click')
    await flushPromises()

    expect(contactsWrapper.get('[data-testid="v2-search-account-id-u_dup_human"]').text()).toBe('u_dup_human')
    expect(contactsWrapper.find('[data-testid="v2-search-ai-badge-u_dup_human"]').exists()).toBe(false)
    expect(contactsWrapper.get('[data-testid="v2-search-account-id-ac_dup_ai"]').text()).toBe('ac_dup_ai')
    expect(contactsWrapper.get('[data-testid="v2-search-ai-badge-ac_dup_ai"]').text()).toBe('AI')
    expect(contactsWrapper.get('[data-testid="v2-search-result-ac_dup_ai"]').text()).not.toContain(
      'aiclaw_internal_placeholder_01'
    )

    expect(contactsWrapper.get('[data-testid="v2-contact-account-id-u_dup_human"]').text()).toBe('u_dup_human')
    expect(contactsWrapper.get('[data-testid="v2-contact-account-id-ac_dup_ai"]').text()).toBe('ac_dup_ai')
    expect(contactsWrapper.get('[data-testid="v2-contact-ai-badge-ac_dup_ai"]').text()).toBe('AI')
    expect(contactsWrapper.get('[data-testid="v2-contact-ac_dup_ai"]').text()).not.toContain(
      'aiclaw_internal_placeholder_01'
    )
    contactsWrapper.unmount()

    // 4) 群成员列表：展示 accountId、复制按钮与 AI 标识，不暴露 AIClaw 占位 username
    const settingsWrapper = mount(V2RoomSettingsPanel, {
      props: { room: makeGroupRoom({ ownerId: humanUser.id }), aiclawMode: 'ALL' }
    })
    await flushPromises()
    expect(settingsWrapper.get('[data-testid="v2-group-member-account-id-u_dup_human"]').text()).toBe('u_dup_human')
    expect(settingsWrapper.find('[data-testid="v2-group-member-ai-badge-u_dup_human"]').exists()).toBe(false)
    expect(settingsWrapper.get('[data-testid="v2-group-member-account-id-ac_dup_ai"]').text()).toBe('ac_dup_ai')
    expect(settingsWrapper.get('[data-testid="v2-group-member-ai-badge-ac_dup_ai"]').text()).toBe('AI')
    expect(settingsWrapper.get('[data-testid="v2-group-member-ac_dup_ai"]').text()).not.toContain(
      'aiclaw_internal_placeholder_01'
    )
    settingsWrapper.unmount()
  })

  it('displays both human and enabled AIClaw accounts in search results and refreshes contacts after AIClaw auto-accepted friend add', async () => {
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
    const aiTarget: PublicUser = {
      id: 'ac_helper_596',
      username: 'aiclaw_placeholder_596',
      displayName: 'Bob 助手',
      avatarUrl: null,
      accountType: 'AICLAW'
    }

    const contactsDb: ContactItemDto[] = []
    const sentRequests: Array<{ targetUserId: string; greeting?: string }> = []

    platform.mockControls!.setHttpHandler((req) => {
      if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/contacts') return { items: [...contactsDb], nextCursor: null }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/blocks') return { items: [] }
      if (req.method === 'GET' && req.path === '/api/v2/users/search') {
        return { items: [humanTarget, aiTarget], nextCursor: null }
      }
      if (req.method === 'POST' && req.path === '/api/v2/contact-requests') {
        const body = req.body as { targetUserId: string; greeting?: string }
        sentRequests.push(body)
        if (body.targetUserId === aiTarget.id) {
          const contact: ContactItemDto = { user: aiTarget, remark: null }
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
    expect(wrapper.find('[data-testid="v2-search-result-ac_helper_596"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="v2-search-ai-badge-ac_helper_596"]').text()).toBe('AI')

    // Trigger add-friend for human
    await wrapper.get('[data-testid="v2-send-request-u_bob_596"]').trigger('click')
    await flushPromises()
    expect(sentRequests[0]).toEqual({ targetUserId: 'u_bob_596' })
    expect(contactsStore.contacts).toHaveLength(0)

    // Trigger add-friend for enabled AIClaw -> auto-accepted & friend list refreshed immediately
    await wrapper.get('[data-testid="v2-send-request-ac_helper_596"]').trigger('click')
    await flushPromises()
    expect(sentRequests[1]).toEqual({ targetUserId: 'ac_helper_596' })
    expect(contactsStore.contacts.map((c) => c.user.id)).toEqual(['ac_helper_596'])
    expect(wrapper.find('[data-testid="v2-contact-ac_helper_596"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="v2-contact-account-id-ac_helper_596"]').text()).toBe('ac_helper_596')
    expect(wrapper.get('[data-testid="v2-contact-ai-badge-ac_helper_596"]').text()).toBe('AI')
    wrapper.unmount()
  })

  it('includes unfriended own enabled AIClaws in ALL-mode group quick invite, deduplicates, excludes existing members, and preserves manual accountId invite', async () => {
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
    const ownFriendedAi: PublicUser = {
      id: 'ac_own_friended',
      username: 'aiclaw_friended',
      displayName: '已加好友助手',
      avatarUrl: null,
      accountType: 'AICLAW'
    }
    const ownInGroupAi: PublicUser = {
      id: 'ac_own_in_group',
      username: 'aiclaw_in_group',
      displayName: '已在群助手',
      avatarUrl: null,
      accountType: 'AICLAW'
    }

    const ownInstances: AiclawInstanceDto[] = [
      {
        aiclawId: 'ac_own_friended',
        displayName: '已加好友助手',
        avatarUrl: null,
        persona: null,
        configVersion: '1',
        enabled: true
      },
      {
        aiclawId: 'ac_own_unfriended',
        displayName: '未加好友已启用助手',
        avatarUrl: null,
        persona: null,
        configVersion: '1',
        enabled: true
      },
      {
        aiclawId: 'ac_own_in_group',
        displayName: '已在群助手',
        avatarUrl: null,
        persona: null,
        configVersion: '1',
        enabled: true
      },
      {
        aiclawId: 'ac_own_disabled',
        displayName: '未启用助手',
        avatarUrl: null,
        persona: null,
        configVersion: '1',
        enabled: false
      }
    ]

    const membersDb: RoomMemberDto[] = [
      { userId: friendIn.id, role: 'MEMBER', memberEpoch: '1', nicknameInRoom: null, user: friendIn },
      { userId: ownInGroupAi.id, role: 'MEMBER', memberEpoch: '1', nicknameInRoom: null, user: ownInGroupAi }
    ]

    const invitedTargetIds: string[] = []
    let instanceFetchCount = 0

    platform.mockControls!.setHttpHandler((req) => {
      if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null, aiclawMode: 'ALL' }
      if (req.path === '/api/v2/contacts') {
        return {
          items: [
            { user: friendOut, remark: null },
            { user: friendIn, remark: null },
            { user: ownFriendedAi, remark: '备注版助手' }
          ] satisfies ContactItemDto[],
          nextCursor: null
        }
      }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/blocks') return { items: [] }
      if (req.method === 'GET' && req.path === '/api/v2/aiclaw/instances') {
        instanceFetchCount += 1
        return { items: ownInstances }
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

    // Open group settings directly without visiting V2AiclawPanel first
    const wrapper = mount(V2RoomSettingsPanel, {
      props: { room: makeGroupRoom(), aiclawMode: 'ALL' }
    })
    await flushPromises()

    expect(instanceFetchCount).toBe(1)

    // Included: non-member friend, deduplicated friended own AIClaw, and unfriended own enabled AIClaw
    expect(wrapper.find('[data-testid="v2-group-quick-invite-u_friend_out"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-testid="v2-group-quick-invite-ac_own_friended"]')).toHaveLength(1)
    expect(wrapper.find('[data-testid="v2-group-quick-invite-ac_own_unfriended"]').exists()).toBe(true)

    // Excluded: existing group members & disabled AIClaw
    expect(wrapper.find('[data-testid="v2-group-quick-invite-u_friend_in"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="v2-group-quick-invite-ac_own_in_group"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="v2-group-quick-invite-ac_own_disabled"]').exists()).toBe(false)

    // Quick-invite unfriended own enabled AIClaw
    await wrapper.get('[data-testid="v2-group-quick-invite-ac_own_unfriended"]').trigger('click')
    await flushPromises()
    expect(invitedTargetIds).toContain('ac_own_unfriended')

    // Manual accountId direct invite still works without prior friendship
    await wrapper.get('[data-testid="v2-group-invite-input"]').setValue('ac_manual_direct_999')
    await wrapper.get('[data-testid="v2-group-invite-submit"]').trigger('click')
    await flushPromises()
    expect(invitedTargetIds).toContain('ac_manual_direct_999')

    wrapper.unmount()
  })
})
