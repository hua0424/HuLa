import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import {
  makeBotDetail as baseMakeBotDetail,
  makeDeferred,
  makeHostSummary as baseMakeHostSummary,
  makePublicUser as baseMakePublicUser
} from '@/__tests__/helpers/v2Fixtures'
import { useBotRuntimeCascade } from '@/components/useBotRuntimeCascade'
import { provideMobileBackStack } from '@/components/useMobileBackStack'
import { useTimedFeedback } from '@/components/useTimedFeedback'
import V2ContactsPane from '@/components/V2ContactsPane.vue'
import V2ContextMenu, { type V2ContextMenuSection } from '@/components/V2ContextMenu.vue'
import V2DirectRoomSettings from '@/components/V2DirectRoomSettings.vue'
import V2GroupBotConfigModal from '@/components/V2GroupBotConfigModal.vue'
import V2GroupInviteModal from '@/components/V2GroupInviteModal.vue'
import V2GroupMemberList from '@/components/V2GroupMemberList.vue'
import V2GroupRoomSettings from '@/components/V2GroupRoomSettings.vue'
import V2InlineFieldRow from '@/components/V2InlineFieldRow.vue'
import V2RoomAnnouncementCard from '@/components/V2RoomAnnouncementCard.vue'
import V2RoomRightRail from '@/components/V2RoomRightRail.vue'
import { resetV2CoreContextForTest } from '@/core/context'
import { useV2BotStore } from '@/core/stores/bot'
import { makeHostFrameworkKey, useV2BotAdminStore } from '@/core/stores/botAdmin'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2ContactsStore } from '@/core/stores/contacts'
import { useV2SessionStore } from '@/core/stores/session'
import type {
  BotDetail,
  BotRuntimeMetaDto,
  HostSummary,
  NotificationItemDto,
  RoomBotConfigItemDto,
  RoomInviteResponseDto,
  RoomMemberDto,
  TopicSummaryDto,
  UpdateRoomBotConfigResponseDto,
  V2RoomView
} from '@/core/types'
import { createPlatformContainer } from '@/platform'
import type { PublicUser } from '@/platform/contracts/auth'
import { useV2Shell } from '@/views/useV2Shell'
import V2DesktopShellView from '@/views/V2DesktopShellView.vue'

const makeUser = (id: string, displayName: string, overrides: Partial<PublicUser> = {}): PublicUser =>
  baseMakePublicUser({
    id,
    username: id.startsWith('bot_') ? id : id.replace('usr_', ''),
    displayName,
    avatarUrl: null,
    accountType: id.startsWith('bot_') ? 'BOT' : 'HUMAN',
    description: null,
    ...overrides
  })

const seedAuthenticatedSession = (sessionStore: ReturnType<typeof useV2SessionStore>, user: PublicUser) => {
  sessionStore.status = 'authenticated'
  sessionStore.session = {
    deploymentKey: 'mock://local',
    sessionId: `sess_${user.id}`,
    expiresAt: '2027-01-02T12:00:00.000Z',
    sessionEpoch: sessionStore.sessionEpoch,
    clientType: 'WINDOWS',
    account: {
      id: user.id,
      username: user.username,
      displayName: user.displayName,
      avatarUrl: user.avatarUrl,
      accountType: user.accountType,
      description: user.description ?? null
    }
  }
}

const makeRoomView = (overrides: Partial<V2RoomView> = {}): V2RoomView => ({
  roomId: 'grp_ux_651',
  roomType: 'GROUP',
  name: '产品交互评审群',
  avatarUrl: null,
  announcement: null,
  allMuted: false,
  peerUserId: null,
  ownerId: 'usr_owner_01',
  memberEpoch: '1',
  membershipVersion: '1',
  pinned: false,
  muted: false,
  roomLastSeq: '10',
  serverUnreadCount: 0,
  previewJson: null,
  updatedAt: '2027-01-02T10:00:00.000Z',
  readSeq: '10',
  remark: null,
  peerUser: null,
  displayName: '产品交互评审群',
  displayAvatarUrl: null,
  previewText: '',
  unreadCount: 0,
  ...overrides
})

const makeHost = (overrides: Partial<HostSummary> = {}): HostSummary =>
  baseMakeHostSummary({
    hostId: 'h_dev_01',
    displayName: 'Mac Studio',
    ownerId: 'usr_owner_01',
    online: true,
    frameworks: [
      {
        id: 'codex',
        displayName: 'Codex CLI',
        installed: true,
        authStatus: 'logged_in',
        version: '0.40.0',
        supportsEffort: true
      },
      {
        id: 'claude-code',
        displayName: 'Claude Code',
        installed: true,
        authStatus: 'logged_out',
        version: '1.2.0',
        supportsEffort: false
      },
      {
        id: 'aider',
        displayName: 'Aider',
        installed: false,
        authStatus: 'unknown',
        supportsEffort: false
      }
    ],
    ...overrides
  })

const makeBot = (overrides: Partial<BotDetail> = {}): BotDetail =>
  baseMakeBotDetail({
    botId: 'bot_alpha_01',
    hostId: 'h_dev_01',
    ownerId: 'usr_owner_01',
    displayName: 'Alpha 助手',
    avatarUrl: null,
    description: '负责前端交互评审',
    persona: 'STRICT_INTERNAL_PERSONA_SECRET',
    frameworkId: 'codex',
    modelId: 'gpt-5.4',
    reasoningEffort: 'medium',
    enabled: true,
    ...overrides
  })

const makeTopic = (overrides: Partial<TopicSummaryDto> = {}): TopicSummaryDto => ({
  topicId: 'top_ux_01',
  parentRoomId: 'grp_ux_651',
  parentRoomType: 'GROUP',
  name: '界面信息密度讨论',
  announcement: null,
  creatorId: 'usr_owner_01',
  joined: true,
  roomLastSeq: '5',
  readSeq: '5',
  hasUnreadMention: false,
  updatedAt: '2027-01-02T10:00:00.000Z',
  createdAt: '2027-01-02T09:00:00.000Z',
  ...overrides
})

const makeNotification = (overrides: Partial<NotificationItemDto> = {}): NotificationItemDto => ({
  notificationId: 'ntf_1',
  kind: 'CONTACT_REQUEST',
  subjectId: 'req_1',
  actorId: 'usr_stranger_01',
  roomId: null,
  status: 'PENDING',
  version: '1',
  createdAt: '2027-01-02T10:00:00.000Z',
  seenAt: null,
  payload: null,
  ...overrides
})

const clearTeleportedBody = () => {
  document.body.innerHTML = ''
}

describe('v2 #651 chat & contacts 12 UX refinements', () => {
  beforeEach(() => {
    resetV2CoreContextForTest()
    setActivePinia(createPinia())
    clearTeleportedBody()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    clearTeleportedBody()
  })

  describe('Group 1: Primitives & Group Chat A1-A7', () => {
    it('useTimedFeedback auto-dismisses info after 5s, resets timer on repeat, persists error, and clears on room change/unmount', async () => {
      vi.useFakeTimers()
      const roomId = ref('grp_1')
      let api!: ReturnType<typeof useTimedFeedback>

      const Host = defineComponent({
        setup() {
          api = useTimedFeedback({ resetOn: () => roomId.value })
          return () => h('div', api.feedback.value ?? '')
        }
      })

      const wrapper = mount(Host)

      api.showFeedback({ message: '群名称已更新', kind: 'info' })
      expect(api.feedback.value).toBe('群名称已更新')
      expect(api.feedbackKind.value).toBe('info')

      // Reset timer on consecutive trigger at 3s
      vi.advanceTimersByTime(3000)
      expect(api.feedback.value).toBe('群名称已更新')
      api.showFeedback({ message: '群公告已更新', kind: 'info' })
      vi.advanceTimersByTime(3000)
      expect(api.feedback.value).toBe('群公告已更新')
      vi.advanceTimersByTime(2000)
      expect(api.feedback.value).toBeNull()

      // Error feedback persists until manually cleared
      api.showFeedback({ message: '网络异常，请重试', kind: 'error' })
      vi.advanceTimersByTime(15000)
      expect(api.feedback.value).toBe('网络异常，请重试')
      expect(api.feedbackKind.value).toBe('error')

      // Switching room clears active feedback and timers
      roomId.value = 'grp_2'
      await nextTick()
      expect(api.feedback.value).toBeNull()

      // Unmount cleans pending timer safely
      api.showFeedback({ message: '稍后消失', kind: 'info' })
      wrapper.unmount()
      vi.advanceTimersByTime(6000)
      expect(api.feedback.value).toBe('稍后消失')
    })

    it('V2InlineFieldRow supports Enter save, Escape cancel, and aria-describedby inline errors', async () => {
      const savedValues: string[] = []
      const cancelCount = ref(0)
      const errorMsg = ref<string | null>(null)

      const Host = defineComponent({
        setup() {
          return () =>
            h(V2InlineFieldRow, {
              label: '我的群昵称',
              modelValue: '旧昵称',
              emptyText: '未设置',
              hint: '仅在本群生效',
              error: errorMsg.value,
              editTriggerTestId: 'inline-edit',
              inputTestId: 'inline-input',
              saveTestId: 'inline-save',
              cancelTestId: 'inline-cancel',
              hintTestId: 'inline-hint',
              errorTestId: 'inline-error',
              onSave: (val: string) => savedValues.push(val),
              onCancel: () => {
                cancelCount.value += 1
                errorMsg.value = null
              }
            })
        }
      })

      const wrapper = mount(Host)
      await wrapper.get('[data-testid="inline-edit"]').trigger('click')
      expect(wrapper.find('[data-testid="inline-hint"]').text()).toBe('仅在本群生效')

      // Escape cancels and resets draft
      const input = wrapper.get('[data-testid="inline-input"]')
      await input.setValue('临时修改')
      await input.trigger('keydown.escape')
      expect(cancelCount.value).toBe(1)
      expect(wrapper.find('[data-testid="inline-input"]').exists()).toBe(false)

      // Enter saves value
      await wrapper.get('[data-testid="inline-edit"]').trigger('click')
      const input2 = wrapper.get('[data-testid="inline-input"]')
      await input2.setValue('架构师 Alice')
      await input2.trigger('keydown.enter')
      expect(savedValues).toEqual(['架构师 Alice'])

      // Inline error binds aria-describedby & role="alert"
      errorMsg.value = '昵称长度不能超过 32 字'
      await nextTick()
      const errEl = wrapper.get('[data-testid="inline-error"]')
      expect(errEl.attributes('role')).toBe('alert')
      const errId = errEl.attributes('id')
      expect(errId).toBeTruthy()
      expect(wrapper.get('[data-testid="inline-input"]').attributes('aria-describedby')).toBe(errId)
      expect(wrapper.get('[data-testid="inline-input"]').attributes('aria-invalid')).toBe('true')
    })

    it('V2GroupMemberList + V2ContextMenu enforce permission matrix, dynamic DM/AddFriend, and Bot-only group nickname editing', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'tauri-windows' })
      const sessionStore = useV2SessionStore()
      const contactsStore = useV2ContactsStore()
      const chatStore = useV2ChatStore()
      const botAdminStore = useV2BotAdminStore()
      sessionStore.bindPlatform(platform)
      seedAuthenticatedSession(sessionStore, makeUser('usr_owner_01', 'Owner Alice'))

      // Seed: usr_friend_02 is friend; usr_stranger_03 is non-friend; bot_alpha_01 is owned bot
      contactsStore.contacts = [
        {
          user: makeUser('usr_friend_02', 'Friend Bob'),
          remark: null
        }
      ]
      botAdminStore.bots = [makeBot({ botId: 'bot_alpha_01', displayName: 'Alpha 助手' })]

      const members: RoomMemberDto[] = [
        {
          userId: 'usr_owner_01',
          role: 'OWNER',
          memberEpoch: '1',
          nicknameInRoom: null,
          speakMutedUntil: null,
          user: makeUser('usr_owner_01', 'Owner Alice')
        },
        {
          userId: 'usr_friend_02',
          role: 'MEMBER',
          memberEpoch: '1',
          nicknameInRoom: null,
          speakMutedUntil: null,
          user: makeUser('usr_friend_02', 'Friend Bob')
        },
        {
          userId: 'usr_stranger_03',
          role: 'MEMBER',
          memberEpoch: '1',
          nicknameInRoom: null,
          speakMutedUntil: null,
          user: makeUser('usr_stranger_03', 'Stranger Carol')
        },
        {
          userId: 'bot_alpha_01',
          role: 'MEMBER',
          memberEpoch: '1',
          nicknameInRoom: '旧群昵称',
          speakMutedUntil: null,
          user: makeUser('bot_alpha_01', 'Alpha 助手')
        }
      ]
      chatStore.membersByRoom.grp_ux_651 = members

      const botNickSpy = vi.spyOn(chatStore, 'updateGroupBotNickname').mockResolvedValue({
        roomId: 'grp_ux_651',
        userId: 'bot_alpha_01',
        nicknameInRoom: '评审机器人'
      })

      const wrapper = mount(V2GroupMemberList, {
        props: {
          roomId: 'grp_ux_651',
          currentUserId: 'usr_owner_01',
          myRole: 'OWNER',
          desktopLayout: true
        }
      })

      // 1) Friend -> shows "发起私聊", NO "添加好友", NO Bot nickname edit for human target
      await wrapper.get('[data-testid="v2-group-member-usr_friend_02"]').trigger('contextmenu')
      await nextTick()
      expect(wrapper.find('[data-testid="v2-group-member-start-direct-usr_friend_02"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="v2-group-member-add-friend-usr_friend_02"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="v2-group-member-edit-bot-nickname-usr_friend_02"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="v2-group-set-admin-usr_friend_02"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="v2-group-remove-usr_friend_02"]').exists()).toBe(true)

      await wrapper.get('[data-testid="v2-group-member-start-direct-usr_friend_02"]').trigger('click')
      expect(wrapper.emitted('start-direct')).toEqual([['usr_friend_02']])

      // 2) Stranger -> shows "添加好友", NO "发起私聊"
      await wrapper.get('[data-testid="v2-group-member-usr_stranger_03"]').trigger('contextmenu')
      await nextTick()
      expect(wrapper.find('[data-testid="v2-group-member-add-friend-usr_stranger_03"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="v2-group-member-start-direct-usr_stranger_03"]').exists()).toBe(false)

      // 3) Bot member -> shows "修改群昵称" and submits PATCH via chatStore.updateGroupBotNickname
      await wrapper.get('[data-testid="v2-group-member-bot_alpha_01"]').trigger('contextmenu')
      await nextTick()
      expect(wrapper.find('[data-testid="v2-group-member-edit-bot-nickname-bot_alpha_01"]').exists()).toBe(true)
      await wrapper.get('[data-testid="v2-group-member-edit-bot-nickname-bot_alpha_01"]').trigger('click')
      await nextTick()
      await wrapper.get('[data-testid="v2-bot-nickname-input"]').setValue('评审机器人')
      await wrapper.get('[data-testid="v2-bot-nickname-save"]').trigger('click')
      await flushPromises()
      expect(botNickSpy).toHaveBeenCalledWith('grp_ux_651', 'bot_alpha_01', '评审机器人')

      // 4) Plain member cannot manage others (no kick / set-admin / mute)
      await wrapper.setProps({ myRole: 'MEMBER', currentUserId: 'usr_stranger_03' })
      await wrapper.get('[data-testid="v2-group-member-usr_friend_02"]').trigger('contextmenu')
      await nextTick()
      expect(wrapper.find('[data-testid="v2-group-set-admin-usr_friend_02"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="v2-group-mute-trigger-usr_friend_02"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="v2-group-remove-usr_friend_02"]').exists()).toBe(false)
      wrapper.unmount()
    })

    it('V2RoomAnnouncementCard isolates group & group-topic announcements, enforces 500-char limit, allows clearing, and hides on unjoined/direct', async () => {
      const longText = '这是一段很长的群公告内容。'.repeat(25)
      const card = mount(V2RoomAnnouncementCard, {
        props: {
          title: '群公告',
          announcement: longText,
          canEdit: true
        }
      })

      // Expand / collapse toggle
      expect(card.find('[data-testid="v2-group-announcement-toggle-expand"]').text()).toBe('展开')
      await card.get('[data-testid="v2-group-announcement-toggle-expand"]').trigger('click')
      expect(card.find('[data-testid="v2-group-announcement-toggle-expand"]').text()).toBe('收起')
      expect(card.get('[data-testid="v2-group-announcement-content"]').classes()).toContain('max-h-140px')

      // Edit > 500 chars disables save and surfaces error
      await card.get('[data-testid="v2-group-announcement-edit"]').trigger('click')
      const overLimit = '超'.repeat(501)
      await card.get('[data-testid="v2-group-announcement-input"]').setValue(overLimit)
      expect(card.get('[data-testid="v2-group-announcement-count"]').text()).toBe('501/500')
      expect((card.get('[data-testid="v2-group-announcement-save"]').element as HTMLButtonElement).disabled).toBe(true)

      // Clear announcement emits null
      await card.get('[data-testid="v2-group-announcement-input"]').setValue('   ')
      await card.get('[data-testid="v2-group-announcement-save"]').trigger('click')
      expect(card.emitted('save')).toEqual([[null]])
      card.unmount()

      // Verify V2RoomRightRail: group main vs joined group topic vs unjoined group topic vs direct room
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'tauri-windows' })
      const sessionStore = useV2SessionStore()
      const chatStore = useV2ChatStore()
      sessionStore.bindPlatform(platform)
      seedAuthenticatedSession(sessionStore, makeUser('usr_owner_01', 'Owner Alice'))
      vi.spyOn(chatStore, 'loadRoomMembers').mockResolvedValue([])
      vi.spyOn(chatStore, 'loadTopics').mockResolvedValue([])
      vi.spyOn(chatStore, 'loadRoomBotConfigs').mockResolvedValue([])

      const groupRoom = makeRoomView({ announcement: '主群独立公告' })
      const joinedTopic = makeTopic({ topicId: 'top_joined', announcement: '子话题独立公告', joined: true })
      const unjoinedTopic = makeTopic({ topicId: 'top_unjoined', announcement: '隐藏公告', joined: false })
      chatStore.topicsByParentRoom[groupRoom.roomId] = [joinedTopic, unjoinedTopic]
      chatStore.membersByRoom[groupRoom.roomId] = [
        {
          userId: 'usr_owner_01',
          role: 'OWNER',
          memberEpoch: '1',
          nicknameInRoom: null,
          speakMutedUntil: null,
          user: makeUser('usr_owner_01', 'Owner Alice')
        }
      ]

      const rail = mount(V2RoomRightRail, {
        props: {
          parentRoom: groupRoom,
          activeTopic: null,
          desktopLayout: true
        }
      })
      expect(rail.get('[data-testid="v2-group-announcement-content"]').text()).toBe('主群独立公告')

      await rail.setProps({ activeTopic: joinedTopic })
      expect(rail.get('[data-testid="v2-group-announcement-content"]').text()).toBe('子话题独立公告')

      await rail.setProps({ activeTopic: unjoinedTopic })
      expect(rail.find('[data-testid="v2-group-announcement"]').exists()).toBe(false)

      // Direct room has no announcement card
      await rail.setProps({
        parentRoom: makeRoomView({
          roomId: 'dm_human_01',
          roomType: 'DIRECT',
          peerUserId: 'usr_friend_02',
          peerUser: makeUser('usr_friend_02', 'Friend Bob')
        }),
        activeTopic: null
      })
      expect(rail.find('[data-testid="v2-group-announcement"]').exists()).toBe(false)
      rail.unmount()
    })

    it('V2GroupInviteModal enforces concurrency<=3 Promise.allSettled batching, partial failure retention, and exact account ID fallback', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'tauri-windows' })
      const sessionStore = useV2SessionStore()
      const contactsStore = useV2ContactsStore()
      const chatStore = useV2ChatStore()
      const botAdminStore = useV2BotAdminStore()
      sessionStore.bindPlatform(platform)
      seedAuthenticatedSession(sessionStore, makeUser('usr_owner_01', 'Owner Alice'))

      contactsStore.contacts = [
        { user: makeUser('usr_f1', '好友一'), remark: null },
        { user: makeUser('usr_f2', '好友二'), remark: null },
        { user: makeUser('usr_f3', '好友三'), remark: null },
        { user: makeUser('usr_f4', '好友四'), remark: null },
        { user: makeUser('usr_in_grp', '已在群好友'), remark: null }
      ]
      botAdminStore.bots = [makeBot({ botId: 'bot_alpha_01', displayName: 'Alpha 助手', enabled: true })]
      botAdminStore.botsLoaded = true

      let inFlight = 0
      let maxConcurrent = 0
      vi.spyOn(chatStore, 'inviteMember').mockImplementation(async (_roomId, targetUserId) => {
        inFlight += 1
        maxConcurrent = Math.max(maxConcurrent, inFlight)
        await new Promise((resolve) => setTimeout(resolve, 10))
        inFlight -= 1
        if (targetUserId === 'usr_f3') {
          throw new Error('目标用户已拒绝群邀请')
        }
        if (targetUserId === 'bot_alpha_01') {
          return {
            status: 'JOINED',
            roomId: 'grp_ux_651',
            targetUserId,
            memberEpoch: '1',
            membershipVersion: '2'
          }
        }
        return { status: 'PENDING', roomId: 'grp_ux_651', targetUserId, inviteId: `inv_${targetUserId}` }
      })

      const members: RoomMemberDto[] = [
        {
          userId: 'usr_in_grp',
          role: 'MEMBER',
          memberEpoch: '1',
          nicknameInRoom: null,
          speakMutedUntil: null,
          user: makeUser('usr_in_grp', '已在群好友')
        }
      ]

      const wrapper = mount(V2GroupInviteModal, {
        props: {
          open: true,
          room: makeRoomView(),
          members,
          botMode: 'ALL'
        }
      })
      await flushPromises()

      // Already-in-group member is disabled
      expect(
        (wrapper.get('[data-testid="v2-group-invite-checkbox-usr_in_grp"]').element as HTMLInputElement).disabled
      ).toBe(true)

      // Select 4 friends + 1 bot + 1 exact fallback ID = 6 targets
      await wrapper.get('[data-testid="v2-group-invite-checkbox-usr_f1"]').trigger('change')
      await wrapper.get('[data-testid="v2-group-invite-checkbox-usr_f2"]').trigger('change')
      await wrapper.get('[data-testid="v2-group-invite-checkbox-usr_f3"]').trigger('change')
      await wrapper.get('[data-testid="v2-group-invite-checkbox-usr_f4"]').trigger('change')
      await wrapper.get('[data-testid="v2-group-invite-checkbox-bot_alpha_01"]').trigger('change')

      await wrapper.get('[data-testid="v2-group-invite-input"]').setValue('usr_ext_999')
      await wrapper.get('[data-testid="v2-group-invite-direct-id"]').trigger('click')
      expect(wrapper.find('[data-testid="v2-group-invite-chip-usr_ext_999"]').exists()).toBe(true)

      await wrapper.get('[data-testid="v2-group-invite-submit"]').trigger('click')
      await flushPromises()
      await new Promise((resolve) => setTimeout(resolve, 60))
      await flushPromises()

      expect(maxConcurrent).toBeLessThanOrEqual(3)
      expect(maxConcurrent).toBeGreaterThanOrEqual(2)
      // Partial failure keeps only failed item checked and displays error box
      expect(wrapper.find('[data-testid="v2-group-invite-errors"]').text()).toContain('目标用户已拒绝群邀请')
      expect(wrapper.find('[data-testid="v2-group-invite-chip-usr_f3"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="v2-group-invite-chip-usr_f1"]').exists()).toBe(false)
      wrapper.unmount()
    })

    it('auto-marks active joined room read on reconnect and foreground visibility restore, skipping unjoined topics', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'tauri-windows' })
      const sessionStore = useV2SessionStore()
      const chatStore = useV2ChatStore()
      sessionStore.bindPlatform(platform)
      seedAuthenticatedSession(sessionStore, makeUser('usr_owner_01', 'Owner Alice'))

      const readUpdatePaths: string[] = []
      const markReadSpy = vi.spyOn(chatStore, 'markRoomRead')
      vi.spyOn(platform.http, 'request').mockImplementation(async (req) => {
        if (req.path.endsWith('/read-position') && req.method === 'PUT') {
          readUpdatePaths.push(req.path)
          return {
            status: 200,
            requestId: 'req_read_pos',
            headers: {},
            data: { roomId: 'grp_ux_651', readSeq: '15', unreadCount: 0 }
          }
        }
        if (req.path.startsWith('/api/v2/rooms') && req.method === 'GET') {
          return {
            status: 200,
            requestId: 'req_rooms',
            headers: {},
            data: {
              items: [
                {
                  roomId: 'grp_ux_651',
                  roomType: 'GROUP',
                  name: '测试群',
                  avatarUrl: null,
                  announcement: null,
                  allMuted: false,
                  peerUserId: null,
                  ownerId: 'usr_owner_01',
                  memberEpoch: '1',
                  membershipVersion: '1',
                  pinned: false,
                  muted: false,
                  roomLastSeq: '15',
                  unreadCount: 3,
                  previewMessage: null,
                  updatedAt: '2027-01-02T10:00:00.000Z',
                  readSeq: '12'
                }
              ],
              nextCursor: null
            }
          }
        }
        if (req.path.includes('/messages')) {
          return { status: 200, requestId: 'req_msgs', headers: {}, data: { items: [], hasMore: false } }
        }
        if (req.path.includes('/topics')) {
          return { status: 200, requestId: 'req_topics', headers: {}, data: { items: [] } }
        }
        return { status: 200, requestId: 'req_ok', headers: {}, data: {} }
      })

      chatStore.roomsById.grp_ux_651 = {
        roomId: 'grp_ux_651',
        roomType: 'GROUP',
        name: '测试群',
        avatarUrl: null,
        announcement: null,
        allMuted: false,
        peerUserId: null,
        ownerId: 'usr_owner_01',
        memberEpoch: '1',
        membershipVersion: '1',
        pinned: false,
        muted: false,
        roomLastSeq: '15',
        serverUnreadCount: 3,
        previewJson: null,
        updatedAt: '2027-01-02T10:00:00.000Z'
      }
      chatStore.activeParentRoomId = 'grp_ux_651'
      chatStore.activeRoomId = 'grp_ux_651'

      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })

      // 1) resyncAfterReconnect marks joined active room read
      await chatStore.resyncAfterReconnect(sessionStore.sessionEpoch)
      await flushPromises()
      expect(readUpdatePaths).toEqual(['/api/v2/rooms/grp_ux_651/read-position'])

      // 2) Unjoined topic skips auto markRoomRead on reconnect
      readUpdatePaths.length = 0
      chatStore.topicsByParentRoom.grp_ux_651 = [makeTopic({ topicId: 'top_unjoined', joined: false })]
      chatStore.activeRoomId = 'top_unjoined'
      await chatStore.resyncAfterReconnect(sessionStore.sessionEpoch)
      await flushPromises()
      expect(readUpdatePaths).toEqual([])

      // 3) Foreground visibilitychange triggers markRoomRead via useV2Shell when active topic is joined
      markReadSpy.mockResolvedValue('15')
      chatStore.activeRoomId = 'grp_ux_651'
      let shellMounted = false
      const ShellHost = defineComponent({
        setup() {
          useV2Shell()
          shellMounted = true
          return () => h('div')
        }
      })
      const wrapper = mount(ShellHost)
      expect(shellMounted).toBe(true)
      document.dispatchEvent(new Event('visibilitychange'))
      await flushPromises()
      expect(markReadSpy).toHaveBeenCalledWith('grp_ux_651')
      wrapper.unmount()
    })
  })

  describe('Group 2: Bot 3-Layer Cascade & B1/C1/D1/D2', () => {
    it('useBotRuntimeCascade resolves Host by bot.hostId without selectedHostId, auto-loads hosts, and clears model/effort on framework change', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'tauri-windows' })
      const sessionStore = useV2SessionStore()
      const botAdminStore = useV2BotAdminStore()
      sessionStore.bindPlatform(platform)
      seedAuthenticatedSession(sessionStore, makeUser('usr_owner_01', 'Owner Alice'))

      const targetHost = makeHost({ hostId: 'h_target_99', displayName: 'Target Box' })
      const otherHost = makeHost({ hostId: 'h_other_01', displayName: 'Unrelated Selected Box' })
      botAdminStore.selectedHostId = 'h_other_01'

      const loadHostsSpy = vi.spyOn(botAdminStore, 'loadHostsAndBots').mockImplementation(async () => {
        botAdminStore.hosts = [otherHost, targetHost]
        botAdminStore.hostsLoaded = true
        botAdminStore.botsLoaded = true
      })
      const loadModelsSpy = vi.spyOn(botAdminStore, 'loadFrameworkModels').mockResolvedValue({
        hostId: 'h_target_99',
        frameworkId: 'codex',
        models: [
          {
            id: 'gpt-5.4',
            label: 'GPT-5.4',
            provider: 'OpenAI',
            effortLevels: ['low', 'medium', 'high'],
            defaultEffort: 'medium'
          }
        ],
        fetchedAt: '2027-01-02T10:00:00.000Z',
        cached: false
      })

      const fw = ref('codex')
      const model = ref('gpt-5.4')
      const effort = ref('high')
      let cascade!: ReturnType<typeof useBotRuntimeCascade>

      const Host = defineComponent({
        setup() {
          cascade = useBotRuntimeCascade({
            hostId: () => 'h_target_99',
            frameworkId: fw,
            modelId: model,
            reasoningEffort: effort
          })
          return () => h('div')
        }
      })

      const wrapper = mount(Host)
      await flushPromises()

      expect(loadHostsSpy).toHaveBeenCalledTimes(1)
      expect(cascade.host.value?.hostId).toBe('h_target_99')
      expect(cascade.installedFrameworks.value.map((f) => f.id)).toEqual(['codex', 'claude-code'])
      expect(loadModelsSpy).toHaveBeenCalledWith('h_target_99', 'codex', { refresh: false })

      // Switching framework clears model & effort and warns on logged_out authStatus
      cascade.handleFrameworkChange('claude-code')
      expect(fw.value).toBe('claude-code')
      expect(model.value).toBe('')
      expect(effort.value).toBe('')
      expect(cascade.selectedInstalledFramework.value?.authStatus).toBe('logged_out')
      wrapper.unmount()
    })

    it('V2GroupBotConfigModal handles 4-field overrides across group/topic/direct-topic and runs authoritative hasConversation check before reset confirm', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'tauri-windows' })
      const sessionStore = useV2SessionStore()
      const chatStore = useV2ChatStore()
      const botAdminStore = useV2BotAdminStore()
      sessionStore.bindPlatform(platform)
      seedAuthenticatedSession(sessionStore, makeUser('usr_owner_01', 'Owner Alice'))

      const host = makeHost({ hostId: 'h_dev_01' })
      const bot = makeBot({ botId: 'bot_alpha_01', hostId: 'h_dev_01' })
      botAdminStore.hosts = [host]
      botAdminStore.hostsLoaded = true
      botAdminStore.bots = [bot]
      botAdminStore.botsLoaded = true

      vi.spyOn(botAdminStore, 'loadFrameworkModels').mockImplementation(async (hostId, frameworkId) => {
        const result = {
          hostId,
          frameworkId,
          models: [
            {
              id: 'gpt-5.4',
              label: 'GPT-5.4',
              provider: 'OpenAI',
              default: true,
              effortLevels: ['low', 'medium', 'high'],
              defaultEffort: 'medium'
            }
          ],
          fetchedAt: '2027-01-02T10:00:00.000Z',
          cached: false
        }
        botAdminStore.modelsCacheByHostFramework[makeHostFrameworkKey(hostId, frameworkId)] = result
        return result
      })

      const preflightConfig: RoomBotConfigItemDto = {
        botId: 'bot_alpha_01',
        customCwd: '/old/worktree',
        frameworkId: 'codex',
        modelId: 'gpt-5.4',
        reasoningEffort: 'medium',
        configGeneration: '1',
        workspaceGeneration: '1',
        hasConversation: true,
        updatedAt: '2027-01-02T10:00:00.000Z'
      }
      const loadConfigsSpy = vi.spyOn(chatStore, 'loadRoomBotConfigs').mockResolvedValue([preflightConfig])
      const updateConfigSpy = vi.spyOn(chatStore, 'updateRoomBotConfig').mockResolvedValue({
        roomId: 'top_ux_01',
        botId: 'bot_alpha_01',
        customCwd: '/new/worktree',
        frameworkId: 'codex',
        modelId: 'gpt-5.4',
        reasoningEffort: 'high',
        configGeneration: '1',
        workspaceGeneration: '2',
        updatedAt: '2027-01-02T10:05:00.000Z'
      })

      const wrapper = mount(V2GroupBotConfigModal, {
        props: {
          open: true,
          roomId: 'top_ux_01',
          scopeLabel: '话题 # 界面信息密度讨论',
          bot,
          initialConfig: { ...preflightConfig, hasConversation: false },
          inheritedConfig: {
            customCwd: '/parent/cwd',
            frameworkId: 'codex',
            modelId: 'gpt-5.4',
            reasoningEffort: 'low'
          }
        }
      })
      await flushPromises()

      // Displays inherit placeholder
      expect(
        (wrapper.get('[data-testid="v2-bot-config-cwd-input"]').element as HTMLInputElement).placeholder
      ).toContain('/parent/cwd')

      // Changing customCwd triggers authoritative preflight check -> shows reset confirm dialog
      await wrapper.get('[data-testid="v2-bot-config-cwd-input"]').setValue('/new/worktree')
      await wrapper.get('[data-testid="v2-bot-config-effort"]').setValue('high')
      await wrapper.get('form').trigger('submit')
      await flushPromises()

      expect(loadConfigsSpy).toHaveBeenCalledWith('top_ux_01')
      expect(wrapper.find('[data-testid="v2-bot-config-reset-confirm"]').exists()).toBe(true)
      expect(updateConfigSpy).not.toHaveBeenCalled()

      // Confirm reset -> executes PUT /rooms/{roomId}/bot-configs/{botId}
      await wrapper.get('[data-testid="v2-bot-config-reset-ok"]').trigger('click')
      await flushPromises()
      expect(updateConfigSpy).toHaveBeenCalledWith('top_ux_01', 'bot_alpha_01', {
        customCwd: '/new/worktree',
        frameworkId: 'codex',
        modelId: 'gpt-5.4',
        reasoningEffort: 'high'
      })
      wrapper.unmount()
    })

    it('V2DirectRoomSettings supports owner global edit, non-owner /runtime read-only masked cwd, and single-row remark', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'tauri-windows' })
      const sessionStore = useV2SessionStore()
      const botAdminStore = useV2BotAdminStore()
      const contactsStore = useV2ContactsStore()
      sessionStore.bindPlatform(platform)
      seedAuthenticatedSession(sessionStore, makeUser('usr_guest_02', 'Guest Bob'))

      const runtimeMeta: BotRuntimeMetaDto = {
        botId: 'bot_other_99',
        roomId: 'dm_bot_guest',
        frameworkId: 'claude-code',
        modelId: 'claude-sonnet-4-6',
        reasoningEffort: 'high'
      }
      const loadRuntimeSpy = vi.spyOn(botAdminStore, 'loadBotRuntimeMeta').mockImplementation(async (botId, roomId) => {
        const key = `${botId}::${roomId ?? ''}`
        botAdminStore.botRuntimeMetaByKey[key] = runtimeMeta
        return runtimeMeta
      })
      const remarkSpy = vi.spyOn(contactsStore, 'updateRemark').mockResolvedValue({
        peerUserId: 'bot_other_99',
        remark: '新备注'
      })

      const dmRoom = makeRoomView({
        roomId: 'dm_bot_guest',
        roomType: 'DIRECT',
        peerUserId: 'bot_other_99',
        peerUser: makeUser('bot_other_99', 'External Bot'),
        displayName: 'External Bot',
        remark: '外部评审助手'
      })

      // 1) Non-owner view: read-only runtime badge, masked cwd, NO edit button
      const nonOwnerWrapper = mount(V2DirectRoomSettings, {
        props: { room: dmRoom, activeTopic: null, desktopLayout: true }
      })
      await flushPromises()
      expect(loadRuntimeSpy).toHaveBeenCalledWith('bot_other_99', 'dm_bot_guest')
      expect(nonOwnerWrapper.find('[data-testid="v2-bot-direct-readonly-badge"]').exists()).toBe(true)
      expect(nonOwnerWrapper.find('[data-testid="v2-bot-direct-config-edit"]').exists()).toBe(false)
      expect(nonOwnerWrapper.get('[data-testid="v2-bot-direct-info-card"]').text()).toContain('claude-code')
      expect(nonOwnerWrapper.get('[data-testid="v2-bot-direct-info-card"]').text()).toContain('由主人宿主机隔离')
      expect(nonOwnerWrapper.text()).not.toContain('STRICT_INTERNAL_PERSONA_SECRET')

      // Single-row remark inline edit
      await nonOwnerWrapper.get('[data-testid="v2-direct-remark-edit"]').trigger('click')
      await nonOwnerWrapper.get('[data-testid="v2-direct-remark-input"]').setValue('新备注')
      await nonOwnerWrapper.get('[data-testid="v2-direct-remark-save"]').trigger('click')
      await flushPromises()
      expect(remarkSpy).toHaveBeenCalledWith('bot_other_99', '新备注')
      nonOwnerWrapper.unmount()

      // 2) Owner view on direct main conversation: inline global default editor with scope warning
      seedAuthenticatedSession(sessionStore, makeUser('usr_owner_01', 'Owner Alice'))
      const myBot = makeBot({ botId: 'bot_alpha_01', hostId: 'h_dev_01' })
      botAdminStore.hosts = [makeHost({ hostId: 'h_dev_01' })]
      botAdminStore.hostsLoaded = true
      botAdminStore.bots = [myBot]
      botAdminStore.botsLoaded = true
      vi.spyOn(botAdminStore, 'loadFrameworkModels').mockImplementation(async (hostId, frameworkId) => {
        const result = {
          hostId,
          frameworkId,
          models: [
            {
              id: 'gpt-5.4',
              label: 'GPT-5.4',
              provider: 'OpenAI',
              default: true,
              effortLevels: ['low', 'medium', 'high'],
              defaultEffort: 'medium'
            }
          ],
          fetchedAt: '2027-01-02T10:00:00.000Z',
          cached: false
        }
        botAdminStore.modelsCacheByHostFramework[makeHostFrameworkKey(hostId, frameworkId)] = result
        return result
      })
      const updateBotSpy = vi.spyOn(botAdminStore, 'updateBot').mockResolvedValue({
        ...myBot,
        reasoningEffort: 'high'
      })

      const ownerDm = makeRoomView({
        roomId: 'dm_bot_owner',
        roomType: 'DIRECT',
        peerUserId: 'bot_alpha_01',
        peerUser: makeUser('bot_alpha_01', 'Alpha 助手'),
        displayName: 'Alpha 助手'
      })

      const ownerWrapper = mount(V2DirectRoomSettings, {
        props: { room: ownerDm, activeTopic: null, desktopLayout: true }
      })
      await flushPromises()
      expect(ownerWrapper.get('[data-testid="v2-bot-direct-scope-badge"]').text()).toContain('全局默认配置')
      await ownerWrapper.get('[data-testid="v2-bot-direct-config-edit"]').trigger('click')
      await flushPromises()
      expect(ownerWrapper.find('[data-testid="v2-bot-direct-global-scope-warning"]').exists()).toBe(true)
      await ownerWrapper.get('[data-testid="v2-bot-direct-effort-select"]').setValue('high')
      await ownerWrapper.get('[data-testid="v2-bot-direct-global-form"]').trigger('submit')
      await flushPromises()
      expect(updateBotSpy).toHaveBeenCalledWith(
        'bot_alpha_01',
        expect.objectContaining({
          frameworkId: 'codex',
          modelId: 'gpt-5.4',
          reasoningEffort: 'high'
        })
      )
      ownerWrapper.unmount()
    })

    it('contacts.ts isolates pendingContactRequests from full notifications and V2ContactsPane shows empty description placeholder only in desktop detail card', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'tauri-windows' })
      const sessionStore = useV2SessionStore()
      const contactsStore = useV2ContactsStore()
      sessionStore.bindPlatform(platform)
      seedAuthenticatedSession(sessionStore, makeUser('usr_owner_01', 'Owner Alice'))

      const notificationQueries: Array<{
        path: string
        query?: Record<string, string | number | boolean | undefined>
      }> = []
      const serverPendingContactRequests: NotificationItemDto[] = [
        makeNotification({
          notificationId: 'ntf_pending_human',
          subjectId: 'req_human_1',
          kind: 'CONTACT_REQUEST',
          status: 'PENDING',
          actorId: 'usr_req_1'
        }),
        makeNotification({
          notificationId: 'ntf_pending_bot',
          subjectId: 'req_bot_2',
          kind: 'CONTACT_REQUEST',
          status: 'PENDING',
          actorId: 'usr_req_2',
          payload: { targetBotId: 'bot_alpha_01' }
        })
      ]
      vi.spyOn(platform.http, 'request').mockImplementation(async (req) => {
        if (req.path.includes('/notifications')) {
          notificationQueries.push({ path: req.path, query: req.query })
          if (req.query?.kind === 'CONTACT_REQUEST' && req.query?.status === 'PENDING') {
            return {
              status: 200,
              requestId: 'req_notif_pending',
              headers: {},
              data: {
                items: [...serverPendingContactRequests],
                nextCursor: null
              }
            }
          }
          return {
            status: 200,
            requestId: 'req_notif_all',
            headers: {},
            data: {
              items: [
                makeNotification({
                  notificationId: 'ntf_room_inv',
                  subjectId: 'inv_9',
                  kind: 'ROOM_INVITE',
                  status: 'PENDING',
                  actorId: 'usr_inviter',
                  roomId: 'grp_9'
                }),
                makeNotification({
                  notificationId: 'ntf_old_accepted',
                  subjectId: 'req_old',
                  kind: 'CONTACT_REQUEST',
                  status: 'ACCEPTED',
                  actorId: 'usr_old'
                })
              ],
              nextCursor: null
            }
          }
        }
        if (req.path.includes('/users/batch')) {
          return {
            status: 200,
            requestId: 'req_users',
            headers: {},
            data: {
              users: [
                makeUser('usr_req_1', '申请人一号'),
                makeUser('usr_req_2', '申请人二号'),
                makeUser('bot_alpha_01', 'Alpha 助手')
              ]
            }
          }
        }
        if (req.path.includes('/contact-requests/')) {
          const idx = serverPendingContactRequests.findIndex((item) => req.path.includes(item.subjectId))
          if (idx >= 0) serverPendingContactRequests.splice(idx, 1)
          return {
            status: 200,
            requestId: 'req_decide',
            headers: {},
            data: { contactRequest: { status: 'ACCEPTED', targetUserId: 'usr_owner_01' } }
          }
        }
        if (req.path.includes('/contacts')) {
          return { status: 200, requestId: 'req_contacts', headers: {}, data: { items: [], nextCursor: null } }
        }
        return { status: 200, requestId: 'req_ok', headers: {}, data: {} }
      })

      // 1) Full notifications & pending contact requests remain strictly isolated
      await contactsStore.refreshNotifications()
      expect(contactsStore.notifications.map((n) => n.notificationId)).toEqual(['ntf_room_inv', 'ntf_old_accepted'])

      await contactsStore.refreshPendingContactRequests()
      expect(
        notificationQueries.some(
          (entry) =>
            entry.path === '/api/v2/notifications' &&
            entry.query?.kind === 'CONTACT_REQUEST' &&
            entry.query?.status === 'PENDING' &&
            entry.query?.limit === 100
        )
      ).toBe(true)
      expect(contactsStore.pendingContactRequests.map((n) => n.notificationId)).toEqual([
        'ntf_pending_human',
        'ntf_pending_bot'
      ])
      expect(contactsStore.pendingContactRequestCount).toBe(2)
      // Full notifications array untouched!
      expect(contactsStore.notifications.map((n) => n.notificationId)).toEqual(['ntf_room_inv', 'ntf_old_accepted'])

      // 2) Optimistic removal & resync on decideFriendRequest
      await contactsStore.decideFriendRequest('req_human_1', 'accept')
      expect(contactsStore.pendingContactRequests.map((n) => n.notificationId)).toEqual(['ntf_pending_bot'])
      expect(contactsStore.pendingContactRequestCount).toBe(1)

      // 3) V2ContactsPane desktop detail card shows "暂无简介" on empty description; list rows & mobile omit it
      contactsStore.contacts = [
        {
          user: makeUser('usr_no_desc', '无简介好友', { description: null }),
          remark: null
        },
        {
          user: makeUser('usr_with_desc', '有简介好友', { description: '资深客户端工程师' }),
          remark: null
        }
      ]

      const desktopPane = mount(V2ContactsPane, { props: { desktopLayout: true } })
      await flushPromises()
      expect(desktopPane.get('[data-testid="v2-contacts-pending-badge"]').text()).toBe('1')
      expect(desktopPane.find('[data-testid="v2-notification-ntf_pending_bot"]').exists()).toBe(true)
      expect(desktopPane.find('[data-testid="v2-notification-ntf_room_inv"]').exists()).toBe(false)

      await desktopPane.get('[data-testid="v2-contacts-sidebar-item-usr_no_desc"]').trigger('click')
      expect(desktopPane.get('[data-testid="v2-contact-detail-description"]').text()).toContain('暂无简介')
      expect(desktopPane.get('[data-testid="v2-contacts-sidebar-item-usr_no_desc"]').text()).not.toContain('暂无简介')

      await desktopPane.get('[data-testid="v2-contacts-sidebar-item-usr_with_desc"]').trigger('click')
      expect(desktopPane.get('[data-testid="v2-contact-detail-description"]').text()).toContain('资深客户端工程师')

      // Clearing last pending request reveals empty-state link to full historical notifications
      contactsStore.pendingContactRequests = []
      await nextTick()
      expect(desktopPane.find('[data-testid="v2-contacts-pending-empty"]').exists()).toBe(true)
      await desktopPane.get('[data-testid="v2-contacts-open-all-notifications"]').trigger('click')
      expect(desktopPane.emitted('open-notifications')).toHaveLength(1)
      desktopPane.unmount()

      const mobilePane = mount(V2ContactsPane, { props: { desktopLayout: false } })
      await flushPromises()
      expect(mobilePane.find('[data-testid="v2-contact-detail-card"]').exists()).toBe(false)
      expect(mobilePane.text()).not.toContain('暂无简介')
      mobilePane.unmount()

      // 4) reset() clears pendingContactRequests
      contactsStore.reset()
      expect(contactsStore.pendingContactRequests).toEqual([])
      expect(contactsStore.pendingContactRequestCount).toBe(0)
    })
  })

  describe('Group 3: Mobile Minimal Adaptation & Back-Stack Integration', () => {
    it('mobile member ··· sheet opens mute preset sub-sheet and Bot nickname edit, drawer keeps single-scroll, admin avatar shows mini Camera badge, and Info tooltip toggles on click', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const chatStore = useV2ChatStore()
      const botAdminStore = useV2BotAdminStore()
      sessionStore.bindPlatform(platform)
      seedAuthenticatedSession(sessionStore, makeUser('usr_owner_01', 'Owner Alice'))
      botAdminStore.bots = [makeBot({ botId: 'bot_alpha_01', displayName: 'Alpha 助手' })]

      const room = makeRoomView({
        displayAvatarUrl: 'https://cdn.example.com/group-custom.png',
        avatarUrl: 'https://cdn.example.com/group-custom.png'
      })
      const members: RoomMemberDto[] = [
        {
          userId: 'usr_owner_01',
          role: 'OWNER',
          memberEpoch: '1',
          nicknameInRoom: null,
          speakMutedUntil: null,
          user: makeUser('usr_owner_01', 'Owner Alice')
        },
        {
          userId: 'usr_member_02',
          role: 'MEMBER',
          memberEpoch: '1',
          nicknameInRoom: null,
          speakMutedUntil: null,
          user: makeUser('usr_member_02', 'Member Bob')
        },
        {
          userId: 'bot_alpha_01',
          role: 'MEMBER',
          memberEpoch: '1',
          nicknameInRoom: null,
          speakMutedUntil: null,
          user: makeUser('bot_alpha_01', 'Alpha 助手')
        }
      ]
      chatStore.membersByRoom[room.roomId] = members
      vi.spyOn(chatStore, 'loadRoomMembers').mockResolvedValue(members)
      vi.spyOn(chatStore, 'loadTopics').mockResolvedValue([])
      vi.spyOn(chatStore, 'loadRoomBotConfigs').mockResolvedValue([])
      const muteSpy = vi.spyOn(chatStore, 'muteGroupMember').mockResolvedValue({
        roomId: room.roomId,
        userId: 'usr_member_02',
        speakMutedUntil: '2027-01-02T10:10:00.000Z',
        membershipVersion: '2'
      })

      // 1) Mobile V2RoomRightRail uses single-page scroll (no max-h-[50%] nested scroll)
      const rail = mount(V2RoomRightRail, {
        props: {
          parentRoom: room,
          activeTopic: null,
          desktopLayout: false
        }
      })
      expect(rail.get('[data-testid="v2-room-right-rail"]').classes()).toContain('overflow-y-auto')
      expect(rail.get('[data-testid="v2-topic-list-section"]').classes()).not.toContain('max-h-[50%]')

      // 2) Mobile member ··· opens primary action sheet -> mute sub-sheet (4 presets)
      await rail.get('[data-testid="v2-group-member-menu-usr_member_02"]').trigger('click')
      await flushPromises()
      const muteBtn = document.body.querySelector(
        '[data-testid="v2-group-mute-trigger-usr_member_02"]'
      ) as HTMLButtonElement | null
      expect(muteBtn).not.toBeNull()
      muteBtn!.click()
      await flushPromises()

      const preset10m = document.body.querySelector(
        '[data-testid="v2-group-mute-opt-usr_member_02-10m"]'
      ) as HTMLButtonElement | null
      expect(preset10m).not.toBeNull()
      preset10m!.click()
      await flushPromises()
      expect(muteSpy).toHaveBeenCalledWith(room.roomId, 'usr_member_02', 600)

      // 3) Mobile Bot member ··· sheet includes "修改群昵称"
      await rail.get('[data-testid="v2-group-member-menu-bot_alpha_01"]').trigger('click')
      await flushPromises()
      const botNickBtn = document.body.querySelector(
        '[data-testid="v2-group-member-edit-bot-nickname-bot_alpha_01"]'
      ) as HTMLButtonElement | null
      expect(botNickBtn).not.toBeNull()
      botNickBtn!.click()
      await flushPromises()
      expect(rail.find('[data-testid="v2-bot-nickname-dialog"]').exists()).toBe(true)
      rail.unmount()

      // 4) Mobile V2GroupRoomSettings: always-visible mini Camera badge, low-freq 恢复默认, click-toggled all-muted Info tooltip
      const settings = mount(V2GroupRoomSettings, {
        props: {
          room,
          desktopLayout: false
        }
      })
      expect(settings.find('[data-testid="v2-group-avatar-mobile-badge"]').exists()).toBe(true)
      expect(settings.find('[data-testid="v2-group-avatar-clear"]').exists()).toBe(true)
      expect(settings.find('[data-testid="v2-group-all-muted-tooltip"]').exists()).toBe(false)

      await settings.get('[data-testid="v2-group-all-muted-help"]').trigger('click')
      expect(settings.find('[data-testid="v2-group-all-muted-tooltip"]').exists()).toBe(true)
      await settings.get('[data-testid="v2-group-all-muted-help"]').trigger('click')
      expect(settings.find('[data-testid="v2-group-all-muted-tooltip"]').exists()).toBe(false)
      settings.unmount()
    })

    it('V2GroupInviteModal and V2GroupBotConfigModal integrate with #642 useMobileBackEntry on browser back', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const botAdminStore = useV2BotAdminStore()
      sessionStore.bindPlatform(platform)
      seedAuthenticatedSession(sessionStore, makeUser('usr_owner_01', 'Owner Alice'))

      const bot = makeBot({ botId: 'bot_alpha_01', hostId: 'h_dev_01' })
      botAdminStore.hosts = [makeHost({ hostId: 'h_dev_01' })]
      botAdminStore.hostsLoaded = true
      botAdminStore.bots = [bot]
      botAdminStore.botsLoaded = true
      vi.spyOn(botAdminStore, 'loadFrameworkModels').mockResolvedValue({
        hostId: 'h_dev_01',
        frameworkId: 'codex',
        models: [],
        fetchedAt: '2027-01-02T10:00:00.000Z',
        cached: false
      })

      const inviteOpen = ref(true)
      const configOpen = ref(false)

      const Host = defineComponent({
        setup() {
          provideMobileBackStack()
          return () =>
            h('div', [
              h(V2GroupInviteModal, {
                open: inviteOpen.value,
                room: makeRoomView(),
                members: [],
                botMode: 'ALL',
                onClose: () => {
                  inviteOpen.value = false
                }
              }),
              h(V2GroupBotConfigModal, {
                open: configOpen.value,
                roomId: 'grp_ux_651',
                scopeLabel: '群主对话',
                bot,
                initialConfig: null,
                onClose: () => {
                  configOpen.value = false
                }
              })
            ])
        }
      })

      const wrapper = mount(Host)
      await flushPromises()

      // Browser back closes V2GroupInviteModal
      window.history.go(-1)
      await flushPromises()
      expect(inviteOpen.value).toBe(false)

      // Opening V2GroupBotConfigModal pushes back entry; browser back closes it cleanly
      configOpen.value = true
      await flushPromises()

      window.history.go(-1)
      await flushPromises()
      expect(configOpen.value).toBe(false)
      wrapper.unmount()
    })
  })

  describe('Group 4: PR #180 Targeted Review Regressions (7 Must-Fix Items)', () => {
    it('R1: V2GroupInviteModal pins roomId & inviteOpSeq, resets state/submitting on room switch or close, stops queued invites, and discards stale batch writebacks', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'tauri-windows' })
      const sessionStore = useV2SessionStore()
      const contactsStore = useV2ContactsStore()
      const chatStore = useV2ChatStore()
      const botAdminStore = useV2BotAdminStore()
      sessionStore.bindPlatform(platform)
      seedAuthenticatedSession(sessionStore, makeUser('usr_owner_01', 'Owner Alice'))

      contactsStore.contacts = [
        { user: makeUser('usr_inv_1', '用户一'), remark: null },
        { user: makeUser('usr_inv_2', '用户二'), remark: null },
        { user: makeUser('usr_inv_3', '用户三'), remark: null },
        { user: makeUser('usr_inv_4', '用户四'), remark: null },
        { user: makeUser('usr_inv_5', '用户五'), remark: null }
      ]
      botAdminStore.botsLoaded = true

      const calls: Array<{ roomId: string; userId: string }> = []
      const deferredByUser = new Map<string, ReturnType<typeof makeDeferred<RoomInviteResponseDto>>>()
      vi.spyOn(chatStore, 'inviteMember').mockImplementation(async (roomId, targetUserId) => {
        calls.push({ roomId, userId: targetUserId })
        const d = makeDeferred<RoomInviteResponseDto>()
        deferredByUser.set(targetUserId, d)
        return await d.promise
      })

      const roomA = makeRoomView({ roomId: 'grp_a', name: '群 A', displayName: '群 A' })
      const roomB = makeRoomView({ roomId: 'grp_b', name: '群 B', displayName: '群 B' })

      const wrapper = mount(V2GroupInviteModal, {
        props: { open: true, room: roomA, members: [], botMode: 'ALL' }
      })
      await flushPromises()

      for (const uid of ['usr_inv_1', 'usr_inv_2', 'usr_inv_3', 'usr_inv_4', 'usr_inv_5']) {
        await wrapper.get(`[data-testid="v2-group-invite-checkbox-${uid}"]`).trigger('change')
      }
      await wrapper.get('[data-testid="v2-group-invite-submit"]').trigger('click')
      await nextTick()

      // Concurrency 3: only first 3 are in-flight for grp_a
      expect(calls).toEqual([
        { roomId: 'grp_a', userId: 'usr_inv_1' },
        { roomId: 'grp_a', userId: 'usr_inv_2' },
        { roomId: 'grp_a', userId: 'usr_inv_3' }
      ])
      expect((wrapper.get('[data-testid="v2-group-invite-submit"]').element as HTMLButtonElement).disabled).toBe(true)

      // Switch to grp_b while batch A is still in-flight
      await wrapper.setProps({ room: roomB })
      await nextTick()

      // State & submitting reset cleanly for grp_b
      expect(wrapper.get('[data-testid="v2-group-invite-count"]').text()).toBe('已选 0 人')
      await wrapper.get('[data-testid="v2-group-invite-checkbox-usr_inv_1"]').trigger('change')
      expect((wrapper.get('[data-testid="v2-group-invite-submit"]').element as HTMLButtonElement).disabled).toBe(false)

      // Settle old grp_a requests (mix of reject & fulfill)
      deferredByUser.get('usr_inv_1')!.reject(new Error('旧群 A 失败'))
      deferredByUser.get('usr_inv_2')!.resolve({
        status: 'JOINED',
        roomId: 'grp_a',
        targetUserId: 'usr_inv_2',
        memberEpoch: '1',
        membershipVersion: '2'
      })
      deferredByUser.get('usr_inv_3')!.resolve({
        status: 'PENDING',
        roomId: 'grp_a',
        targetUserId: 'usr_inv_3',
        inviteId: 'inv_3'
      })
      await flushPromises()

      // Queued items 4 & 5 were NEVER sent to grp_a or grp_b
      expect(calls).toHaveLength(3)
      // Old batch never writes failures, never emits invited/close, and preserves grp_b selection
      expect(wrapper.find('[data-testid="v2-group-invite-errors"]').exists()).toBe(false)
      expect(wrapper.emitted('invited')).toBeUndefined()
      expect(wrapper.emitted('close')).toBeUndefined()
      expect(wrapper.get('[data-testid="v2-group-invite-count"]').text()).toBe('已选 1 人')
      wrapper.unmount()
    })

    it('R2: V2GroupBotConfigModal ignores initialConfig reference churn, gates save on authoritative load with retry, and drops stale load/save replies by opSeq + (roomId, botId)', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'tauri-windows' })
      const sessionStore = useV2SessionStore()
      const chatStore = useV2ChatStore()
      const botAdminStore = useV2BotAdminStore()
      sessionStore.bindPlatform(platform)
      seedAuthenticatedSession(sessionStore, makeUser('usr_owner_01', 'Owner Alice'))

      const host = makeHost({ hostId: 'h_dev_01' })
      const botA = makeBot({ botId: 'bot_a', hostId: 'h_dev_01', displayName: 'Bot A' })
      const botB = makeBot({ botId: 'bot_b', hostId: 'h_dev_01', displayName: 'Bot B' })
      botAdminStore.hosts = [host]
      botAdminStore.hostsLoaded = true
      botAdminStore.bots = [botA, botB]
      botAdminStore.botsLoaded = true
      vi.spyOn(botAdminStore, 'loadFrameworkModels').mockResolvedValue({
        hostId: 'h_dev_01',
        frameworkId: 'codex',
        models: [],
        cached: false,
        fetchedAt: null
      })

      const load1 = makeDeferred<RoomBotConfigItemDto[]>()
      const load2 = makeDeferred<RoomBotConfigItemDto[]>()
      const load3 = makeDeferred<RoomBotConfigItemDto[]>()
      const load4 = makeDeferred<RoomBotConfigItemDto[]>()
      const load5 = makeDeferred<RoomBotConfigItemDto[]>()
      let loadIdx = 0
      const loadQueue = [load1, load2, load3, load4, load5]
      vi.spyOn(chatStore, 'loadRoomBotConfigs').mockImplementation(async () => {
        const next = loadQueue[loadIdx]
        loadIdx += 1
        return next ? await next.promise : []
      })

      const slowSaveA = makeDeferred<UpdateRoomBotConfigResponseDto>()
      vi.spyOn(chatStore, 'updateRoomBotConfig').mockImplementationOnce(async () => await slowSaveA.promise)

      const wrapper = mount(V2GroupBotConfigModal, {
        props: {
          open: true,
          roomId: 'room_1',
          scopeLabel: '群 1',
          bot: botA,
          initialConfig: null
        }
      })
      await nextTick()

      // 1) Loading authoritative config disables save
      expect(wrapper.find('[data-testid="v2-bot-config-loading"]').exists()).toBe(true)
      expect((wrapper.get('[data-testid="v2-bot-config-save"]').element as HTMLButtonElement).disabled).toBe(true)

      // 2) Load failure shows error + retry button and keeps save disabled
      load1.reject(new Error('网络超时'))
      await flushPromises()
      expect(wrapper.find('[data-testid="v2-bot-config-load-error"]').text()).toContain('网络超时')
      expect((wrapper.get('[data-testid="v2-bot-config-save"]').element as HTMLButtonElement).disabled).toBe(true)

      // 3) Retry succeeds and populates authoritative config, unlocking save
      await wrapper.get('[data-testid="v2-bot-config-retry"]').trigger('click')
      await nextTick()
      load2.resolve([
        {
          botId: 'bot_a',
          customCwd: '/srv/auth-a',
          frameworkId: 'codex',
          modelId: 'gpt-5.4',
          reasoningEffort: 'medium',
          configGeneration: '1',
          workspaceGeneration: '1',
          hasConversation: false,
          updatedAt: '2027-01-02T10:00:00.000Z'
        }
      ])
      await flushPromises()
      expect((wrapper.get('[data-testid="v2-bot-config-cwd-input"]').element as HTMLInputElement).value).toBe(
        '/srv/auth-a'
      )
      expect((wrapper.get('[data-testid="v2-bot-config-save"]').element as HTMLButtonElement).disabled).toBe(false)

      // 4) User edits draft; parent changing initialConfig reference does NOT reset user's draft
      await wrapper.get('[data-testid="v2-bot-config-cwd-input"]').setValue('/srv/user-draft')
      await wrapper.setProps({
        initialConfig: {
          botId: 'bot_a',
          customCwd: '/srv/stale-prop-ref',
          frameworkId: null,
          modelId: null,
          reasoningEffort: null,
          configGeneration: '1',
          workspaceGeneration: '1',
          hasConversation: false,
          updatedAt: null
        }
      })
      await nextTick()
      expect((wrapper.get('[data-testid="v2-bot-config-cwd-input"]').element as HTMLInputElement).value).toBe(
        '/srv/user-draft'
      )

      // 5) Start save for (room_1, bot_a) -> preflight load3 resolves, slowSaveA stays in flight -> switch to botB -> slowSaveA settles stale & is ignored
      await wrapper.get('form').trigger('submit')
      await nextTick()
      load3.resolve([
        {
          botId: 'bot_a',
          customCwd: '/srv/auth-a',
          frameworkId: 'codex',
          modelId: 'gpt-5.4',
          reasoningEffort: 'medium',
          configGeneration: '1',
          workspaceGeneration: '1',
          hasConversation: false,
          updatedAt: null
        }
      ])
      await flushPromises()

      // Switch to botB while slowSaveA is still pending
      await wrapper.setProps({ bot: botB })
      await nextTick()
      load4.resolve([
        {
          botId: 'bot_b',
          customCwd: '/srv/auth-b',
          frameworkId: null,
          modelId: null,
          reasoningEffort: null,
          configGeneration: '1',
          workspaceGeneration: '1',
          hasConversation: false,
          updatedAt: null
        }
      ])
      await flushPromises()
      expect((wrapper.get('[data-testid="v2-bot-config-cwd-input"]').element as HTMLInputElement).value).toBe(
        '/srv/auth-b'
      )

      slowSaveA.resolve({
        roomId: 'room_1',
        botId: 'bot_a',
        customCwd: '/srv/user-draft',
        frameworkId: 'codex',
        modelId: 'gpt-5.4',
        reasoningEffort: 'medium',
        configGeneration: '2',
        workspaceGeneration: '2',
        updatedAt: null
      })
      await flushPromises()
      expect(wrapper.emitted('saved')).toBeUndefined()
      expect(wrapper.emitted('close')).toBeUndefined()
      expect((wrapper.get('[data-testid="v2-bot-config-cwd-input"]').element as HTMLInputElement).value).toBe(
        '/srv/auth-b'
      )

      // 6) Stale load reply from a previous scope (room_2) resolves AFTER switching back to room_1 -> must NOT clobber current draft
      await wrapper.setProps({ roomId: 'room_2' })
      await nextTick()
      // load5 is now in-flight for (room_2, bot_b); immediately switch back to (room_1, bot_b) where default mock resolves []
      await wrapper.setProps({ roomId: 'room_1' })
      await flushPromises()
      await wrapper.get('[data-testid="v2-bot-config-cwd-input"]').setValue('/srv/keep-my-draft')
      load5.resolve([
        {
          botId: 'bot_b',
          customCwd: '/srv/stale-room2-reply',
          frameworkId: 'claude-code',
          modelId: null,
          reasoningEffort: null,
          configGeneration: '9',
          workspaceGeneration: '9',
          hasConversation: true,
          updatedAt: null
        }
      ])
      await flushPromises()
      expect((wrapper.get('[data-testid="v2-bot-config-cwd-input"]').element as HTMLInputElement).value).toBe(
        '/srv/keep-my-draft'
      )
      wrapper.unmount()
    })

    it('R3: useBotRuntimeCascade isolates fallbackModelId across frameworks and deduplicates concurrent non-refresh model loads per key', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'tauri-windows' })
      const sessionStore = useV2SessionStore()
      const botAdminStore = useV2BotAdminStore()
      sessionStore.bindPlatform(platform)
      seedAuthenticatedSession(sessionStore, makeUser('usr_owner_01', 'Owner Alice'))

      const host = makeHost({ hostId: 'h_iso_01' })
      botAdminStore.hosts = [host]
      botAdminStore.hostsLoaded = true

      const codexDeferred = makeDeferred<{
        hostId: string
        frameworkId: string
        models: Array<{ id: string; label: string; provider?: string; effortLevels?: string[]; defaultEffort?: string }>
        cached: boolean
        fetchedAt: string | null
      }>()
      const loadSpy = vi.spyOn(botAdminStore, 'loadFrameworkModels').mockImplementation(async (hostId, frameworkId) => {
        if (frameworkId === 'codex') {
          const entry = await codexDeferred.promise
          botAdminStore.modelsCacheByHostFramework[makeHostFrameworkKey(hostId, frameworkId)] = entry
          return entry
        }
        const entry = {
          hostId,
          frameworkId,
          models: [
            {
              id: 'claude-sonnet-4-6',
              label: 'Claude Sonnet 4.6',
              provider: 'Anthropic',
              effortLevels: ['minimal', 'max']
            }
          ],
          cached: false,
          fetchedAt: null
        }
        botAdminStore.modelsCacheByHostFramework[makeHostFrameworkKey(hostId, frameworkId)] = entry
        return entry
      })

      const fw = ref('')
      const model = ref('')
      const effort = ref('')
      let cascade!: ReturnType<typeof useBotRuntimeCascade>

      const Host = defineComponent({
        setup() {
          cascade = useBotRuntimeCascade({
            hostId: () => 'h_iso_01',
            frameworkId: fw,
            modelId: model,
            reasoningEffort: effort,
            fallbackFrameworkId: () => 'codex',
            fallbackModelId: () => 'gpt-5.4'
          })
          return () => h('div')
        }
      })

      const wrapper = mount(Host)

      // Concurrent non-refresh calls share exact in-flight Promise (1 call total)
      const p1 = cascade.ensureModelsLoaded(false)
      const p2 = cascade.ensureModelsLoaded(false)
      expect(p1).toBe(p2)
      expect(loadSpy).toHaveBeenCalledTimes(1)

      codexDeferred.resolve({
        hostId: 'h_iso_01',
        frameworkId: 'codex',
        models: [
          {
            id: 'gpt-5.4',
            label: 'GPT-5.4',
            provider: 'OpenAI',
            effortLevels: ['low', 'medium', 'high'],
            defaultEffort: 'medium'
          }
        ],
        cached: false,
        fetchedAt: null
      })
      await flushPromises()

      // Own framework empty -> inherits fallbackModelId ('gpt-5.4') effort levels
      expect(cascade.effectiveModelId.value).toBe('gpt-5.4')
      expect(cascade.availableEffortLevels.value).toEqual(['low', 'medium', 'high'])

      // Override framework to claude-code with empty model -> MUST NOT inherit gpt-5.4 across frameworks
      cascade.handleFrameworkChange('claude-code')
      await flushPromises()
      expect(cascade.effectiveModelId.value).toBe('')
      expect(cascade.availableEffortLevels.value).toEqual([])

      // Explicitly selecting claude model restores claude effort levels
      cascade.handleModelChange('claude-sonnet-4-6')
      expect(cascade.availableEffortLevels.value).toEqual(['minimal', 'max'])
      wrapper.unmount()
    })

    it('R4: contactsStore.decideFriendRequest increments pendingContactRequestsGen so stale in-flight refresh cannot restore removed item or leave loading stuck', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'tauri-windows' })
      const sessionStore = useV2SessionStore()
      const contactsStore = useV2ContactsStore()
      sessionStore.bindPlatform(platform)
      seedAuthenticatedSession(sessionStore, makeUser('usr_owner_01', 'Owner Alice'))

      contactsStore.pendingContactRequests = [
        makeNotification({
          notificationId: 'ntf_race_1',
          subjectId: 'req_race_1',
          kind: 'CONTACT_REQUEST',
          status: 'PENDING',
          actorId: 'usr_req_1'
        }),
        makeNotification({
          notificationId: 'ntf_race_2',
          subjectId: 'req_race_2',
          kind: 'CONTACT_REQUEST',
          status: 'PENDING',
          actorId: 'usr_req_2'
        })
      ]

      const staleRefreshDeferred = makeDeferred<{
        status: number
        requestId: string
        headers: Record<string, string>
        data: { items: NotificationItemDto[]; nextCursor: null }
      }>()
      let pendingQueryCount = 0

      vi.spyOn(platform.http, 'request').mockImplementation(async (req) => {
        if (req.path.includes('/notifications') && req.query?.kind === 'CONTACT_REQUEST') {
          pendingQueryCount += 1
          if (pendingQueryCount === 1) {
            return await staleRefreshDeferred.promise
          }
          // Follow-up refresh returns post-decision list
          return {
            status: 200,
            requestId: 'req_fresh_pending',
            headers: {},
            data: {
              items: [
                makeNotification({
                  notificationId: 'ntf_race_2',
                  subjectId: 'req_race_2',
                  kind: 'CONTACT_REQUEST',
                  status: 'PENDING',
                  actorId: 'usr_req_2'
                })
              ],
              nextCursor: null
            }
          }
        }
        if (req.path.includes('/contact-requests/')) {
          return {
            status: 200,
            requestId: 'req_decide',
            headers: {},
            data: { contactRequest: { status: 'ACCEPTED', targetUserId: 'usr_owner_01' } }
          }
        }
        if (req.path.includes('/contacts')) {
          // Simulate syncContacts failure before final refreshPendingContactRequests to verify loading is never stuck
          throw new Error('contacts sync transient failure')
        }
        return { status: 200, requestId: 'req_ok', headers: {}, data: { items: [], nextCursor: null } }
      })

      // 1) Start gen 1 refresh (in-flight -> loadingPendingContactRequests = true)
      const staleRefreshPromise = contactsStore.refreshPendingContactRequests()
      expect(contactsStore.loadingPendingContactRequests).toBe(true)

      // 2) Decide req_race_1 while gen 1 is in flight (syncContacts fails mid-way)
      await expect(contactsStore.decideFriendRequest('req_race_1', 'accept')).rejects.toThrow(
        'contacts sync transient failure'
      )
      // Optimistic removal applied AND loadingPendingContactRequests cleanly reset to false
      expect(contactsStore.pendingContactRequests.map((n) => n.subjectId)).toEqual(['req_race_2'])
      expect(contactsStore.loadingPendingContactRequests).toBe(false)

      // 3) Stale gen 1 resolves with old list still containing req_race_1 -> MUST be ignored!
      staleRefreshDeferred.resolve({
        status: 200,
        requestId: 'req_stale',
        headers: {},
        data: {
          items: [
            makeNotification({
              notificationId: 'ntf_race_1',
              subjectId: 'req_race_1',
              kind: 'CONTACT_REQUEST',
              status: 'PENDING',
              actorId: 'usr_req_1'
            }),
            makeNotification({
              notificationId: 'ntf_race_2',
              subjectId: 'req_race_2',
              kind: 'CONTACT_REQUEST',
              status: 'PENDING',
              actorId: 'usr_req_2'
            })
          ],
          nextCursor: null
        }
      })
      await staleRefreshPromise
      await flushPromises()

      expect(contactsStore.pendingContactRequests.map((n) => n.subjectId)).toEqual(['req_race_2'])
      expect(contactsStore.loadingPendingContactRequests).toBe(false)
    })

    it('R5: useV2Shell gates auto markRoomRead on activeTab=chat, non-overlay desktop, and active mobile room while keeping calibrateActiveRoomTasks intact', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'tauri-windows' })
      const sessionStore = useV2SessionStore()
      const chatStore = useV2ChatStore()
      const botStore = useV2BotStore()
      sessionStore.bindPlatform(platform)
      seedAuthenticatedSession(sessionStore, makeUser('usr_owner_01', 'Owner Alice'))

      const readPaths: string[] = []
      vi.spyOn(platform.http, 'request').mockImplementation(async (req) => {
        if (req.path.endsWith('/read-position') && req.method === 'PUT') {
          readPaths.push(req.path)
          return { status: 200, requestId: 'req_rp', headers: {}, data: { roomId: 'grp_ux_651', readSeq: '15' } }
        }
        if (req.path.startsWith('/api/v2/rooms') && req.method === 'GET') {
          return {
            status: 200,
            requestId: 'req_rooms',
            headers: {},
            data: {
              items: [
                {
                  roomId: 'grp_ux_651',
                  roomType: 'GROUP',
                  name: '群',
                  avatarUrl: null,
                  announcement: null,
                  allMuted: false,
                  peerUserId: null,
                  ownerId: 'usr_owner_01',
                  memberEpoch: '1',
                  membershipVersion: '1',
                  pinned: false,
                  muted: false,
                  roomLastSeq: '15',
                  unreadCount: 3,
                  previewMessage: null,
                  updatedAt: '2027-01-02T10:00:00.000Z',
                  readSeq: '12'
                }
              ],
              nextCursor: null
            }
          }
        }
        if (req.path.includes('/messages')) {
          return { status: 200, requestId: 'req_msgs', headers: {}, data: { items: [], hasMore: false } }
        }
        if (req.path.includes('/topics')) {
          return { status: 200, requestId: 'req_topics', headers: {}, data: { items: [] } }
        }
        return { status: 200, requestId: 'req_ok', headers: {}, data: {} }
      })

      const markReadSpy = vi.spyOn(chatStore, 'markRoomRead')
      const calibrateSpy = vi.spyOn(botStore, 'calibrateActiveRoomTasks').mockResolvedValue()

      chatStore.roomsById.grp_ux_651 = {
        roomId: 'grp_ux_651',
        roomType: 'GROUP',
        name: '群',
        avatarUrl: null,
        announcement: null,
        allMuted: false,
        peerUserId: null,
        ownerId: 'usr_owner_01',
        memberEpoch: '1',
        membershipVersion: '1',
        pinned: false,
        muted: false,
        roomLastSeq: '15',
        serverUnreadCount: 3,
        previewJson: null,
        updatedAt: '2027-01-02T10:00:00.000Z'
      }
      chatStore.activeParentRoomId = 'grp_ux_651'
      chatStore.activeRoomId = 'grp_ux_651'

      const overlayOpen = ref(false)
      let shell!: ReturnType<typeof useV2Shell>
      const ShellHost = defineComponent({
        setup() {
          shell = useV2Shell({ isBlockedByOverlay: () => overlayOpen.value })
          return () => h('div')
        }
      })
      const wrapper = mount(ShellHost)
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })

      // 1) Desktop on non-chat tab (contacts / notifications / bot / profile) -> skips markRoomRead on BOTH foreground & reconnect, keeps calibrateActiveRoomTasks
      for (const tab of ['contacts', 'notifications', 'bot', 'profile'] as const) {
        markReadSpy.mockClear()
        calibrateSpy.mockClear()
        readPaths.length = 0
        shell.activeTab.value = tab

        document.dispatchEvent(new Event('visibilitychange'))
        await flushPromises()
        expect(calibrateSpy).toHaveBeenCalledTimes(1)
        expect(markReadSpy).not.toHaveBeenCalled()

        await chatStore.resyncAfterReconnect(sessionStore.sessionEpoch)
        await flushPromises()
        expect(readPaths).toEqual([])
      }

      // 2) Desktop settings modal overlay open while activeTab === 'chat' -> skips markRoomRead, keeps calibrateActiveRoomTasks
      shell.activeTab.value = 'chat'
      overlayOpen.value = true
      markReadSpy.mockClear()
      calibrateSpy.mockClear()
      readPaths.length = 0
      document.dispatchEvent(new Event('visibilitychange'))
      await flushPromises()
      expect(calibrateSpy).toHaveBeenCalledTimes(1)
      expect(markReadSpy).not.toHaveBeenCalled()
      await chatStore.resyncAfterReconnect(sessionStore.sessionEpoch)
      await flushPromises()
      expect(readPaths).toEqual([])

      // 3) Mobile room list page (activeTab === 'chat', activeRoomId === null) -> skips markRoomRead
      overlayOpen.value = false
      chatStore.clearActiveSelection()
      markReadSpy.mockClear()
      readPaths.length = 0
      document.dispatchEvent(new Event('visibilitychange'))
      await flushPromises()
      expect(markReadSpy).not.toHaveBeenCalled()
      await chatStore.resyncAfterReconnect(sessionStore.sessionEpoch)
      await flushPromises()
      expect(readPaths).toEqual([])

      // 4) Back in concrete joined room on chat tab -> marks read on BOTH foreground & reconnect
      chatStore.activeParentRoomId = 'grp_ux_651'
      chatStore.activeRoomId = 'grp_ux_651'
      markReadSpy.mockClear()
      readPaths.length = 0
      await chatStore.resyncAfterReconnect(sessionStore.sessionEpoch)
      await flushPromises()
      expect(readPaths).toEqual(['/api/v2/rooms/grp_ux_651/read-position'])

      markReadSpy.mockClear()
      document.dispatchEvent(new Event('visibilitychange'))
      await flushPromises()
      expect(markReadSpy).toHaveBeenCalledWith('grp_ux_651')
      wrapper.unmount()
    })

    it('R6: V2ContextMenu auto-focuses first enabled item, supports full submenu keyboard navigation, and restores focus to trigger even when parent clears returnFocusEl synchronously on close', async () => {
      const open = ref(false)
      const returnEl = ref<HTMLElement | null>(null)
      const selectedEvents: Array<[string, string | undefined]> = []

      const sections: V2ContextMenuSection[] = [
        {
          id: 'main',
          items: [
            { id: 'disabled-first', label: '禁用项', disabled: true, testId: 'cm-disabled' },
            { id: 'copy', label: '复制 ID', testId: 'cm-copy' },
            {
              id: 'mute',
              label: '禁言',
              testId: 'cm-mute',
              submenuTestId: 'cm-mute-sub',
              children: [
                { id: '10m', label: '10 分钟', testId: 'cm-mute-10m' },
                { id: '1h', label: '1 小时', testId: 'cm-mute-1h' }
              ]
            }
          ]
        }
      ]

      const Host = defineComponent({
        setup() {
          const triggerRef = ref<HTMLButtonElement | null>(null)
          return () =>
            h('div', [
              h(
                'button',
                {
                  ref: triggerRef,
                  type: 'button',
                  'data-testid': 'cm-trigger',
                  onClick: () => {
                    returnEl.value = triggerRef.value
                    open.value = true
                  }
                },
                '触发按钮'
              ),
              h(V2ContextMenu, {
                open: open.value,
                x: 80,
                y: 80,
                sections,
                returnFocusEl: returnEl.value,
                onClose: () => {
                  // Parent synchronously nulls returnFocusEl & closes menu (exact real-world pattern)
                  open.value = false
                  returnEl.value = null
                },
                onSelect: (id: string, subId?: string) => {
                  selectedEvents.push([id, subId])
                  open.value = false
                  returnEl.value = null
                }
              })
            ])
        }
      })

      const wrapper = mount(Host, { attachTo: document.body })
      const triggerEl = wrapper.get('[data-testid="cm-trigger"]').element as HTMLButtonElement

      // Open menu -> auto-focuses first enabled item ('copy', skipping disabled first item)
      await wrapper.get('[data-testid="cm-trigger"]').trigger('click')
      await nextTick()
      await nextTick()
      expect(document.activeElement).toBe(wrapper.get('[data-testid="cm-copy"]').element)

      // ArrowDown moves to 'mute', ArrowRight opens submenu & focuses first submenu item ('10m')
      await wrapper.get('[data-testid="v2-context-menu"]').trigger('keydown', { key: 'ArrowDown' })
      expect(document.activeElement).toBe(wrapper.get('[data-testid="cm-mute"]').element)

      await wrapper.get('[data-testid="v2-context-menu"]').trigger('keydown', { key: 'ArrowRight' })
      await nextTick()
      expect(wrapper.find('[data-testid="cm-mute-sub"]').exists()).toBe(true)
      expect(document.activeElement).toBe(wrapper.get('[data-testid="cm-mute-10m"]').element)

      // ArrowDown / ArrowUp navigate inside submenu
      await wrapper.get('[data-testid="v2-context-menu"]').trigger('keydown', { key: 'ArrowDown' })
      expect(document.activeElement).toBe(wrapper.get('[data-testid="cm-mute-1h"]').element)
      await wrapper.get('[data-testid="v2-context-menu"]').trigger('keydown', { key: 'ArrowUp' })
      expect(document.activeElement).toBe(wrapper.get('[data-testid="cm-mute-10m"]').element)

      // ArrowLeft closes submenu & returns focus to parent item ('mute')
      await wrapper.get('[data-testid="v2-context-menu"]').trigger('keydown', { key: 'ArrowLeft' })
      await nextTick()
      expect(wrapper.find('[data-testid="cm-mute-sub"]').exists()).toBe(false)
      expect(document.activeElement).toBe(wrapper.get('[data-testid="cm-mute"]').element)

      // Enter on parent item also opens submenu & focuses first submenu item; Esc closes menu & restores focus to trigger!
      await wrapper.get('[data-testid="v2-context-menu"]').trigger('keydown', { key: 'Enter' })
      await nextTick()
      expect(document.activeElement).toBe(wrapper.get('[data-testid="cm-mute-10m"]').element)

      await wrapper.get('[data-testid="v2-context-menu"]').trigger('keydown', { key: 'Escape' })
      await nextTick()
      await nextTick()
      expect(open.value).toBe(false)
      expect(document.activeElement).toBe(triggerEl)

      // Re-open, navigate to submenu and press Enter to select subitem
      await wrapper.get('[data-testid="cm-trigger"]').trigger('click')
      await nextTick()
      await nextTick()
      await wrapper.get('[data-testid="v2-context-menu"]').trigger('keydown', { key: 'ArrowDown' })
      await wrapper.get('[data-testid="v2-context-menu"]').trigger('keydown', { key: 'ArrowRight' })
      await nextTick()
      await wrapper.get('[data-testid="v2-context-menu"]').trigger('keydown', { key: 'Enter' })
      expect(selectedEvents).toEqual([['mute', '10m']])
      wrapper.unmount()
    })

    it('R7: resets drafts/edit/modals/busy/errors and drops stale opSeq replies on room/topic/peer/sessionEpoch switch across all 5 components', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'tauri-windows' })
      const sessionStore = useV2SessionStore()
      const chatStore = useV2ChatStore()
      const contactsStore = useV2ContactsStore()
      const botAdminStore = useV2BotAdminStore()
      sessionStore.bindPlatform(platform)
      seedAuthenticatedSession(sessionStore, makeUser('usr_owner_01', 'Owner Alice'))

      const botA = makeBot({ botId: 'bot_a', hostId: 'h_dev_01', displayName: 'Bot A' })
      const botB = makeBot({ botId: 'bot_b', hostId: 'h_dev_01', displayName: 'Bot B' })
      botAdminStore.hosts = [makeHost({ hostId: 'h_dev_01' })]
      botAdminStore.hostsLoaded = true
      botAdminStore.bots = [botA, botB]
      botAdminStore.botsLoaded = true

      // (a) V2RoomAnnouncementCard + V2RoomRightRail: announcement save in-flight on grp_a -> switch to grp_b -> scopeKey resets edit & stale reply ignored
      const roomA = makeRoomView({ roomId: 'grp_a', name: '群 A', displayName: '群 A', announcement: '公告 A' })
      const roomB = makeRoomView({ roomId: 'grp_b', name: '群 B', displayName: '群 B', announcement: '公告 B' })
      const ownerMember: RoomMemberDto = {
        userId: 'usr_owner_01',
        role: 'OWNER',
        memberEpoch: '1',
        nicknameInRoom: null,
        speakMutedUntil: null,
        user: makeUser('usr_owner_01', 'Owner Alice')
      }
      const botAMember: RoomMemberDto = {
        userId: 'bot_a',
        role: 'BOT',
        memberEpoch: '1',
        nicknameInRoom: null,
        speakMutedUntil: null,
        user: makeUser('bot_a', 'Bot A')
      }
      chatStore.membersByRoom.grp_a = [ownerMember, botAMember]
      chatStore.membersByRoom.grp_b = [ownerMember]
      vi.spyOn(chatStore, 'loadTopics').mockResolvedValue([])
      vi.spyOn(chatStore, 'loadRoomMembers').mockResolvedValue([])
      vi.spyOn(chatStore, 'loadRoomBotConfigs').mockResolvedValue([])

      const annDeferred = makeDeferred<{
        roomId: string
        name: string
        avatarUrl: string | null
        announcement: string | null
        allMuted: boolean
        membershipVersion: string
      }>()
      vi.spyOn(chatStore, 'updateRoomAnnouncement').mockImplementationOnce(async () => await annDeferred.promise)

      const rail = mount(V2RoomRightRail, {
        props: { parentRoom: roomA, activeTopic: null, desktopLayout: true }
      })
      await rail.get('[data-testid="v2-group-announcement-edit"]').trigger('click')
      await rail.get('[data-testid="v2-group-announcement-input"]').setValue('新公告 A')
      await rail.get('[data-testid="v2-group-announcement-save"]').trigger('click')
      await nextTick()

      // Switch to roomB -> scopeKey immediately closes edit & resets saving/error
      await rail.setProps({ parentRoom: roomB })
      await nextTick()
      expect(rail.find('[data-testid="v2-group-announcement-input"]').exists()).toBe(false)
      expect(rail.get('[data-testid="v2-group-announcement-content"]').text()).toBe('公告 B')

      // Stale roomA announcement rejection must NOT surface error or toast in roomB
      annDeferred.reject(new Error('群 A 公告保存失败'))
      await flushPromises()
      expect(rail.find('[data-testid="v2-group-announcement-error"]').exists()).toBe(false)
      expect(rail.find('[data-testid="v2-settings-feedback"]').exists()).toBe(false)
      rail.unmount()

      // (b) V2GroupRoomSettings: slow group name save on grp_a -> switch to grp_b -> resets edit & ignores stale error
      const groupNameDeferred = makeDeferred<{
        roomId: string
        name: string
        avatarUrl: string | null
        announcement: string | null
        allMuted: boolean
        membershipVersion: string
      }>()
      vi.spyOn(chatStore, 'updateGroupInfo').mockImplementationOnce(async () => await groupNameDeferred.promise)

      const groupSettings = mount(V2GroupRoomSettings, {
        props: { room: roomA, desktopLayout: true }
      })
      await groupSettings.get('[data-testid="v2-group-name-edit-trigger"]').trigger('click')
      await groupSettings.get('[data-testid="v2-group-name-input"]').setValue('改名群 A')
      await groupSettings.get('[data-testid="v2-group-name-save"]').trigger('click')
      await nextTick()

      await groupSettings.setProps({ room: roomB })
      await nextTick()
      expect(groupSettings.find('[data-testid="v2-group-name-input"]').exists()).toBe(false)
      expect(groupSettings.get('[data-testid="v2-group-settings-name"]').text()).toBe('群 B')

      groupNameDeferred.reject(new Error('旧群 A 改名失败'))
      await flushPromises()
      expect(groupSettings.find('[data-testid="v2-group-name-error"]').exists()).toBe(false)
      expect(groupSettings.emitted('feedback')).toBeUndefined()
      groupSettings.unmount()

      // (c) V2GroupMemberList: slow Bot nickname save on grp_a -> sessionEpoch switch resets dialog/busy & drops stale reply
      const botNickDeferred = makeDeferred<{ roomId: string; userId: string; nicknameInRoom: string | null }>()
      vi.spyOn(chatStore, 'updateGroupBotNickname').mockImplementationOnce(async () => await botNickDeferred.promise)

      const memberList = mount(V2GroupMemberList, {
        props: { roomId: 'grp_a', myRole: 'OWNER', currentUserId: 'usr_owner_01', desktopLayout: true }
      })
      await memberList.get('[data-testid="v2-group-member-bot_a"]').trigger('contextmenu')
      await nextTick()
      await memberList.get('[data-testid="v2-group-member-edit-bot-nickname-bot_a"]').trigger('click')
      await nextTick()
      await memberList.get('[data-testid="v2-bot-nickname-input"]').setValue('慢昵称')
      await memberList.get('[data-testid="v2-bot-nickname-save"]').trigger('click')
      await nextTick()

      // Bump sessionEpoch (account switch) -> dialog closes & resets busy
      sessionStore.sessionEpoch += 1
      await nextTick()
      expect(memberList.find('[data-testid="v2-bot-nickname-dialog"]').exists()).toBe(false)

      botNickDeferred.resolve({ roomId: 'grp_a', userId: 'bot_a', nicknameInRoom: '慢昵称' })
      await flushPromises()
      expect(memberList.emitted('feedback')).toBeUndefined()
      memberList.unmount()

      // (d) V2DirectRoomSettings: slow remark & global Bot save on dm_bot_a -> switch to dm_bot_b -> resets & drops stale replies
      const remarkDeferred = makeDeferred<{ peerUserId: string; remark: string }>()
      vi.spyOn(contactsStore, 'updateRemark').mockImplementationOnce(async () => await remarkDeferred.promise)
      const globalBotDeferred = makeDeferred<BotDetail>()
      vi.spyOn(botAdminStore, 'updateBot').mockImplementationOnce(async () => await globalBotDeferred.promise)
      const codexEntry = {
        hostId: 'h_dev_01',
        frameworkId: 'codex',
        models: [{ id: 'gpt-5.4', label: 'GPT-5.4', effortLevels: ['low', 'medium', 'high'] }],
        cached: false,
        fetchedAt: null
      }
      botAdminStore.modelsCacheByHostFramework[makeHostFrameworkKey('h_dev_01', 'codex')] = codexEntry
      vi.spyOn(botAdminStore, 'loadFrameworkModels').mockResolvedValue(codexEntry)

      const dmA = makeRoomView({
        roomId: 'dm_a',
        roomType: 'DIRECT',
        peerUserId: 'bot_a',
        peerUser: makeUser('bot_a', 'Bot A'),
        displayName: 'Bot A',
        remark: '备注 A'
      })
      const dmB = makeRoomView({
        roomId: 'dm_b',
        roomType: 'DIRECT',
        peerUserId: 'bot_b',
        peerUser: makeUser('bot_b', 'Bot B'),
        displayName: 'Bot B',
        remark: '备注 B'
      })

      const directSettings = mount(V2DirectRoomSettings, {
        props: { room: dmA, activeTopic: null, desktopLayout: true }
      })
      await flushPromises()

      // Start slow remark save & slow global Bot save on dmA
      await directSettings.get('[data-testid="v2-direct-remark-edit"]').trigger('click')
      await directSettings.get('[data-testid="v2-direct-remark-input"]').setValue('新备注 A')
      await directSettings.get('[data-testid="v2-direct-remark-save"]').trigger('click')

      await directSettings.get('[data-testid="v2-bot-direct-config-edit"]').trigger('click')
      await flushPromises()
      await directSettings.get('[data-testid="v2-bot-direct-effort-select"]').setValue('high')
      await directSettings.get('[data-testid="v2-bot-direct-global-form"]').trigger('submit')
      await nextTick()

      // Switch to dmB -> closes both edit forms & resets busy/errors
      await directSettings.setProps({ room: dmB })
      await nextTick()
      expect(directSettings.find('[data-testid="v2-direct-remark-input"]').exists()).toBe(false)
      expect(directSettings.find('[data-testid="v2-bot-direct-global-form"]').exists()).toBe(false)

      // Settle old dmA requests -> completely ignored, no feedback or error in dmB
      remarkDeferred.reject(new Error('旧备注保存失败'))
      globalBotDeferred.reject(new Error('旧全局保存失败'))
      await flushPromises()
      expect(directSettings.find('[data-testid="v2-direct-remark-error"]').exists()).toBe(false)
      expect(directSettings.find('[data-testid="v2-bot-direct-global-error"]').exists()).toBe(false)
      expect(directSettings.emitted('feedback')).toBeUndefined()
      directSettings.unmount()
    })

    it('R8 (R2 follow-up): real V2DesktopShellView + V2ChatPane recovers markRoomRead on tab/overlay restore, gates mark-read during profile overlay or hidden document, and preserves manual direct mark-read & task calibration', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'tauri-windows' })
      const sessionStore = useV2SessionStore()
      const chatStore = useV2ChatStore()
      const contactsStore = useV2ContactsStore()
      const botStore = useV2BotStore()
      sessionStore.bindPlatform(platform)

      const alice = makeUser('usr_owner_01', 'Owner Alice')
      const bob = makeUser('usr_peer_01', 'Peer Bob')
      seedAuthenticatedSession(sessionStore, alice)
      contactsStore.usersById[bob.id] = bob
      contactsStore.contacts = [{ user: bob, remark: null }]

      vi.spyOn(platform.http, 'request').mockImplementation(async (req) => {
        if (req.path.endsWith('/read-position') && req.method === 'PUT') {
          return { status: 200, requestId: 'req_rp_r8', headers: {}, data: { roomId: 'dm_r8', readSeq: '20' } }
        }
        return { status: 200, requestId: 'req_ok_r8', headers: {}, data: { items: [], nextCursor: null } }
      })

      chatStore.roomsById.dm_r8 = {
        roomId: 'dm_r8',
        roomType: 'DIRECT',
        name: 'Peer Bob',
        avatarUrl: null,
        announcement: null,
        allMuted: false,
        peerUserId: bob.id,
        ownerId: null,
        memberEpoch: '1',
        membershipVersion: '1',
        pinned: false,
        muted: false,
        roomLastSeq: '10',
        serverUnreadCount: 2,
        previewJson: null,
        updatedAt: '2027-01-02T10:00:00.000Z'
      }
      chatStore.messagesByRoom.dm_r8 = [
        {
          messageId: 'm_r8_10',
          roomId: 'dm_r8',
          seq: '10',
          senderId: bob.id,
          senderType: 'HUMAN',
          kind: 'TEXT',
          bodyJson: JSON.stringify({ text: 'hello' }),
          inReplyTo: null,
          mentionsJson: null,
          clientMessageId: null,
          committedAt: '2027-01-02T10:00:00.000Z'
        }
      ]
      chatStore.activeParentRoomId = 'dm_r8'
      chatStore.activeRoomId = 'dm_r8'

      const router = createRouter({
        history: createMemoryHistory(),
        routes: [{ path: '/v2/chat', meta: { layoutMode: 'desktop' }, component: V2DesktopShellView }]
      })
      await router.push('/v2/chat')
      await router.isReady()

      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })

      const markReadSpy = vi.spyOn(chatStore, 'markRoomRead').mockResolvedValue('20')
      const calibrateSpy = vi.spyOn(botStore, 'calibrateActiveRoomTasks').mockResolvedValue()

      const wrapper = mount(V2DesktopShellView, {
        attachTo: document.body,
        global: { plugins: [router] }
      })
      await flushPromises()
      expect(wrapper.find('[data-testid="v2-chat-pane"]').exists()).toBe(true)

      try {
        // Positive path 1: returning to chat tab from contacts / notifications / bot triggers markRoomRead
        for (const navTestId of ['v2-nav-contacts', 'v2-nav-notifications', 'v2-nav-bot'] as const) {
          await wrapper.get(`[data-testid="${navTestId}"]`).trigger('click')
          await flushPromises()
          markReadSpy.mockClear()

          await wrapper.get('[data-testid="v2-nav-chat"]').trigger('click')
          await flushPromises()
          expect(markReadSpy).toHaveBeenCalledWith('dm_r8')
        }

        // Returning to chat tab while document is hidden must NOT mark read
        await wrapper.get('[data-testid="v2-nav-contacts"]').trigger('click')
        await flushPromises()
        Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
        markReadSpy.mockClear()
        await wrapper.get('[data-testid="v2-nav-chat"]').trigger('click')
        await flushPromises()
        expect(markReadSpy).not.toHaveBeenCalled()
        Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })

        // Negative path 1: profile modal overlay open blocks V2ChatPane mark-read on incoming message while keeping calibrateActiveRoomTasks
        await wrapper.get('[data-testid="v2-nav-profile"]').trigger('click')
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-profile-modal-backdrop"]').exists()).toBe(true)
        markReadSpy.mockClear()
        calibrateSpy.mockClear()

        chatStore.messagesByRoom.dm_r8 = [
          ...chatStore.messagesByRoom.dm_r8,
          {
            messageId: 'm_r8_11',
            roomId: 'dm_r8',
            seq: '11',
            senderId: bob.id,
            senderType: 'HUMAN',
            kind: 'TEXT',
            bodyJson: JSON.stringify({ text: 'msg while profile modal open' }),
            inReplyTo: null,
            mentionsJson: null,
            clientMessageId: null,
            committedAt: '2027-01-02T10:01:00.000Z'
          }
        ]
        await flushPromises()
        expect(markReadSpy).not.toHaveBeenCalled()

        document.dispatchEvent(new Event('visibilitychange'))
        await flushPromises()
        expect(calibrateSpy).toHaveBeenCalledTimes(1)
        expect(markReadSpy).not.toHaveBeenCalled()

        // Positive path 2: closing profile modal overlay (profileModalOpen: true -> false) triggers recovery markRoomRead
        markReadSpy.mockClear()
        await wrapper.get('[data-testid="v2-profile-modal-close"]').trigger('click')
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-profile-modal-backdrop"]').exists()).toBe(false)
        expect(markReadSpy).toHaveBeenCalledWith('dm_r8')

        // Negative path 2: document.visibilityState === 'hidden' blocks V2ChatPane mark-read on incoming message
        Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
        markReadSpy.mockClear()
        chatStore.messagesByRoom.dm_r8 = [
          ...chatStore.messagesByRoom.dm_r8,
          {
            messageId: 'm_r8_12',
            roomId: 'dm_r8',
            seq: '12',
            senderId: bob.id,
            senderType: 'HUMAN',
            kind: 'TEXT',
            bodyJson: JSON.stringify({ text: 'msg while document hidden' }),
            inReplyTo: null,
            mentionsJson: null,
            clientMessageId: null,
            committedAt: '2027-01-02T10:02:00.000Z'
          }
        ]
        await flushPromises()
        expect(markReadSpy).not.toHaveBeenCalled()

        // Visible direct chat manual mark-read button & foreground calibration remain intact
        Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
        markReadSpy.mockClear()
        calibrateSpy.mockClear()
        await wrapper.get('[data-testid="v2-chat-mark-read"]').trigger('click')
        await flushPromises()
        expect(markReadSpy).toHaveBeenCalledWith('dm_r8')

        markReadSpy.mockClear()
        document.dispatchEvent(new Event('visibilitychange'))
        await flushPromises()
        expect(calibrateSpy).toHaveBeenCalledTimes(1)
        expect(markReadSpy).toHaveBeenCalledWith('dm_r8')
      } finally {
        Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
        wrapper.unmount()
      }
    })
  })
})
