import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import V2ChatPane from '@/components/V2ChatPane.vue'
import V2RoomSettingsPanel from '@/components/V2RoomSettingsPanel.vue'
import { resetV2CoreContextForTest } from '@/core/context'
import { useV2BotStore } from '@/core/stores/bot'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2ContactsStore } from '@/core/stores/contacts'
import { useV2SessionStore } from '@/core/stores/session'
import {
  type BotDetail,
  type BotMode,
  type ContactItemDto,
  normalizeBotMode,
  type RoomMemberDto,
  type RoomSummaryDto,
  type V2RoomView,
  type V2TimelineItem
} from '@/core/types'
import { createPlatformContainer } from '@/platform'
import type { PublicUser } from '@/platform/contracts/auth'
import { V2HttpError } from '@/platform/contracts/http'
import { SessionEpochController } from '@/platform/sessionEpoch'
import { createObjectUrlRegistry } from '@/platform/web/objectUrlRegistry'
import { createWebFilePort } from '@/platform/web/webFilePort'
import { createWebHttpPort } from '@/platform/web/webHttpPort'
import type { WebStoragePort } from '@/platform/web/webStoragePort'
import V2ShellView from '@/views/V2ShellView.vue'

function makeUser(overrides: Partial<PublicUser> = {}): PublicUser {
  return {
    id: 'usr_bob_02',
    username: 'bob',
    displayName: 'Bob',
    avatarUrl: null,
    accountType: 'HUMAN',
    ...overrides
  }
}

function makeRoomSummary(overrides: Partial<RoomSummaryDto> = {}): RoomSummaryDto {
  return {
    roomId: 'room_1',
    roomType: 'GROUP',
    peerUserId: null,
    name: '测试群',
    avatarUrl: null,
    ownerId: 'usr_alice_01',
    updatedAt: '2026-12-21T08:00:00.000Z',
    memberEpoch: '1',
    membershipVersion: '1',
    roomLastSeq: '1',
    readSeq: '1',
    pinned: false,
    muted: false,
    remark: null,
    previewMessage: null,
    visibleUnreadCount: 0,
    ...overrides
  }
}

function makeRoomView(overrides: Partial<V2RoomView> = {}): V2RoomView {
  return {
    roomId: 'room_1',
    roomType: 'GROUP',
    name: '测试群',
    avatarUrl: null,
    peerUserId: null,
    ownerId: 'usr_alice_01',
    memberEpoch: '1',
    membershipVersion: '1',
    pinned: false,
    muted: false,
    roomLastSeq: '2',
    serverUnreadCount: 0,
    previewJson: null,
    updatedAt: '2026-12-21T08:00:00.000Z',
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

function makeTimelineAttachmentItems(roomId: string): V2TimelineItem[] {
  return [
    {
      key: 'msg:m_img_1',
      roomId,
      messageId: 'm_img_1',
      clientMessageId: null,
      seq: '1',
      senderId: 'usr_alice_01',
      senderType: 'HUMAN',
      kind: 'IMAGE',
      body: {
        attachmentId: 'att_img_1',
        fileName: 'photo.png',
        contentType: 'image/png',
        byteSize: 128,
        sha256: 'a'.repeat(64),
        expiresAt: '2026-12-25T00:00:00.000Z'
      },
      text: '[图片] photo.png',
      mentions: [],
      inReplyTo: null,
      committedAt: '2026-12-21T08:00:00.000Z',
      createdAtMs: 1_766_304_000_000,
      isSelf: true,
      status: 'SENT',
      errorCode: null
    },
    {
      key: 'msg:m_file_1',
      roomId,
      messageId: 'm_file_1',
      clientMessageId: null,
      seq: '2',
      senderId: 'usr_alice_01',
      senderType: 'HUMAN',
      kind: 'FILE',
      body: {
        attachmentId: 'att_file_1',
        fileName: 'report.txt',
        contentType: 'text/plain',
        byteSize: 256,
        sha256: 'b'.repeat(64),
        expiresAt: '2026-12-25T00:00:00.000Z'
      },
      text: '[文件] report.txt',
      mentions: [],
      inReplyTo: null,
      committedAt: '2026-12-21T08:01:00.000Z',
      createdAtMs: 1_766_304_060_000,
      isSelf: true,
      status: 'SENT',
      errorCode: null
    }
  ]
}

function makeFakeWebStorage(): WebStoragePort {
  return {
    getBlob: vi.fn(async () => null),
    putBlob: vi.fn(async () => ({ cached: false, evictedIds: [] })),
    upsertAttachmentMeta: vi.fn(async () => {}),
    getAttachmentMeta: vi.fn(async () => null)
  } as unknown as WebStoragePort
}

function makeFakeXhrFactory(status: number, bodyText: string) {
  let sendCount = 0
  const factory = () => {
    const headers: Record<string, string> = {}
    const xhr = {
      status: 0,
      responseText: '',
      withCredentials: false,
      timeout: 0,
      upload: { onprogress: null as ((e: ProgressEvent) => void) | null },
      onload: null as (() => void) | null,
      onerror: null as (() => void) | null,
      ontimeout: null as (() => void) | null,
      onabort: null as (() => void) | null,
      open: vi.fn(),
      setRequestHeader: vi.fn((k: string, v: string) => {
        headers[k.toLowerCase()] = v
      }),
      getResponseHeader: vi.fn(() => 'req_xhr_403'),
      abort: vi.fn(),
      send: vi.fn(() => {
        sendCount += 1
        xhr.status = status
        xhr.responseText = bodyText
        queueMicrotask(() => xhr.onload?.())
      })
    }
    return xhr as unknown as XMLHttpRequest
  }
  return { factory, getSendCount: () => sendCount }
}

describe('v2 #553/#602 Contract botMode policy gates & 403 denial handling', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetV2CoreContextForTest()
  })

  afterEach(() => {
    useV2BotStore().stopRoomTaskPolling()
    useV2SessionStore().resetForTest()
    resetV2CoreContextForTest()
    vi.restoreAllMocks()
  })

  it('normalizes page-0 botMode, ignores pagination cursors, preserves on failure, and resets on logout', async () => {
    expect(normalizeBotMode('DIRECT_ONLY')).toBe('DIRECT_ONLY')
    expect(normalizeBotMode('OFF')).toBe('OFF')
    expect(normalizeBotMode('ALL')).toBe('ALL')
    expect(normalizeBotMode(undefined)).toBe('DIRECT_ONLY')
    expect(normalizeBotMode(null)).toBe('DIRECT_ONLY')
    expect(normalizeBotMode('UNKNOWN_VALUE')).toBe('DIRECT_ONLY')

    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const chatStore = useV2ChatStore()
    sessionStore.bindPlatform(platform)

    const requestedPaths: string[] = []
    let modeScenario: 'paginated_off' | 'fail_page0' | 'all' | 'missing' | 'unknown' = 'paginated_off'

    platform.mockControls!.setHttpHandler((req) => {
      requestedPaths.push(req.path)
      if (req.method === 'GET' && req.path === '/api/v2/rooms') {
        const cursor = req.query?.cursor
        if (modeScenario === 'paginated_off') {
          if (!cursor) {
            return {
              items: [makeRoomSummary({ roomId: 'r_p0' })],
              nextCursor: 'cur_page_1',
              botMode: 'OFF'
            }
          }
          // Cursor page attempts to send a different mode (or omit); must NOT overwrite page-0 value
          return {
            items: [makeRoomSummary({ roomId: 'r_p1' })],
            nextCursor: null,
            botMode: 'ALL'
          }
        }
        if (modeScenario === 'fail_page0') {
          throw new V2HttpError(503, 'SERVICE_UNAVAILABLE', 'rooms unavailable', 'req_503')
        }
        if (modeScenario === 'all') {
          return { items: [makeRoomSummary({ roomId: 'r_p0' })], nextCursor: null, botMode: 'ALL' }
        }
        if (modeScenario === 'missing') {
          return { items: [makeRoomSummary({ roomId: 'r_p0' })], nextCursor: null }
        }
        return { items: [makeRoomSummary({ roomId: 'r_p0' })], nextCursor: null, botMode: 'FUTURE_MODE' }
      }
      if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/blocks') return { items: [] }
      return {}
    })

    // Default initial value before sync
    expect(chatStore.botMode).toBe('DIRECT_ONLY')

    await sessionStore.login({ username: 'alice', password: 'password123' })
    await flushPromises()
    expect(chatStore.botMode).toBe('OFF')
    expect(Object.keys(chatStore.roomsById)).toEqual(['r_p0', 'r_p1'])
    // Zero extra policy/config HTTP requests
    expect(requestedPaths.every((p) => !p.includes('policy') && !p.includes('config'))).toBe(true)

    // Fetch failure preserves current known session value ('OFF')
    modeScenario = 'fail_page0'
    await expect(chatStore.syncRooms()).rejects.toMatchObject({ status: 503 })
    expect(chatStore.botMode).toBe('OFF')

    // Page-0 ALL updates to ALL
    modeScenario = 'all'
    await chatStore.syncRooms()
    expect(chatStore.botMode).toBe('ALL')

    // Missing botMode in successful page-0 normalizes to DIRECT_ONLY
    modeScenario = 'missing'
    await chatStore.syncRooms()
    expect(chatStore.botMode).toBe('DIRECT_ONLY')

    // Set to ALL then verify unknown value normalizes to DIRECT_ONLY
    modeScenario = 'all'
    await chatStore.syncRooms()
    expect(chatStore.botMode).toBe('ALL')
    modeScenario = 'unknown'
    await chatStore.syncRooms()
    expect(chatStore.botMode).toBe('DIRECT_ONLY')

    // Set to OFF then verify logout / epoch reset restores DIRECT_ONLY
    modeScenario = 'paginated_off'
    await chatStore.syncRooms()
    expect(chatStore.botMode).toBe('OFF')
    await sessionStore.logout('user')
    expect(chatStore.botMode).toBe('DIRECT_ONLY')
  })

  it('enforces DIRECT_ONLY, OFF, and ALL UI gates for Bot DIRECT rooms and GROUP rooms while keeping existing attachment reads and human flows intact', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const contactsStore = useV2ContactsStore()
    const botStore = useV2BotStore()
    sessionStore.bindPlatform(platform)

    const resolvePreviewSpy = vi.spyOn(platform.file, 'resolveAttachmentPreviewUrl').mockResolvedValue({
      url: 'blob:http://localhost/existing-att',
      localCached: true
    })
    const openOrSaveSpy = vi.spyOn(platform.file, 'openOrSaveAttachment').mockResolvedValue(undefined)

    const botUser = makeUser({ id: 'bot_1', username: 'bot_1', displayName: '小爪1', accountType: 'BOT' })
    const botOwnerOnlyUser = makeUser({
      id: 'owner_bot_only',
      username: 'owner_bot_only',
      displayName: '主人实例',
      // Deliberately omit BOT accountType and bot_ prefix to verify fallback via ownedBotIds
      accountType: 'HUMAN'
    })
    const bobUser = makeUser({ id: 'usr_bob_02', username: 'bob', displayName: 'Bob', accountType: 'HUMAN' })

    const ownedBots: BotDetail[] = [
      {
        botId: 'owner_bot_only',
        hostId: 'h_1',
        displayName: '主人实例',
        avatarUrl: null,
        persona: null,
        frameworkId: null,
        modelId: null,
        reasoningEffort: null,
        configVersion: '1',
        contextGeneration: '1',
        enabled: true
      }
    ]
    const contactsList: ContactItemDto[] = [
      { user: bobUser, remark: null },
      { user: botUser, remark: null },
      { user: botOwnerOnlyUser, remark: null }
    ]

    platform.mockControls!.setHttpHandler((req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') {
        return { items: [makeRoomSummary({ roomId: 'grp_1' })], nextCursor: null, botMode: 'DIRECT_ONLY' }
      }
      if (req.method === 'GET' && req.path === '/api/v2/contacts') return { items: contactsList, nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/blocks') return { items: [] }
      if (req.method === 'GET' && req.path === '/api/v2/bots') return { items: ownedBots }
      if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_1/members') {
        return { roomId: 'grp_1', membershipVersion: '1', items: [], nextCursor: null }
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    await botStore.loadBots()
    await flushPromises()
    expect(contactsStore.contacts).toHaveLength(3)

    // 1) Bot DIRECT room in DIRECT_ONLY
    const botDirectRoom = makeRoomView({
      roomId: 'dm_bot_1',
      roomType: 'DIRECT',
      peerUserId: 'bot_1',
      peerUser: botUser,
      displayName: '小爪1'
    })
    const dmTimeline = makeTimelineAttachmentItems('dm_bot_1')

    const dmDirectOnly = mount(V2ChatPane, {
      props: {
        room: botDirectRoom,
        timeline: dmTimeline,
        hasMore: false,
        loadingHistory: false,
        currentUserId: 'usr_alice_01',
        botMode: 'DIRECT_ONLY',
        botIds: ['owner_bot_only']
      }
    })

    expect(dmDirectOnly.find('[data-testid="v2-composer-input"]').exists()).toBe(true)
    expect(dmDirectOnly.find('[data-testid="v2-composer-send"]').exists()).toBe(true)
    expect(dmDirectOnly.find('[data-testid="v2-composer-pick-image"]').exists()).toBe(false)
    expect(dmDirectOnly.find('[data-testid="v2-composer-pick-file"]').exists()).toBe(false)
    expect(dmDirectOnly.find('[data-testid="v2-bot-policy-banner"]').exists()).toBe(false)

    // Text send still works
    await dmDirectOnly.get('[data-testid="v2-composer-input"]').setValue('你好小爪')
    await dmDirectOnly.get('[data-testid="v2-composer-send"]').trigger('click')
    expect(dmDirectOnly.emitted('send')).toEqual([['你好小爪']])

    // Dragover overlay disabled; drop & paste blocked with clear error
    await dmDirectOnly.get('[data-testid="v2-chat-pane"]').trigger('dragover')
    expect(dmDirectOnly.find('[data-testid="v2-chat-drop-overlay"]').exists()).toBe(false)

    const sampleFile = new File(['hello'], 'doc.txt', { type: 'text/plain' })
    await dmDirectOnly.get('[data-testid="v2-chat-pane"]').trigger('drop', {
      dataTransfer: { files: [sampleFile] }
    })
    expect(dmDirectOnly.emitted('upload-file')).toBeUndefined()
    expect(dmDirectOnly.get('[data-testid="v2-chat-send-error"]').text()).toContain('BOT_POLICY_DENIED')

    await dmDirectOnly.get('[data-testid="v2-composer-input"]').trigger('paste', {
      clipboardData: { files: [sampleFile] }
    })
    expect(dmDirectOnly.emitted('upload-file')).toBeUndefined()
    expect(dmDirectOnly.get('[data-testid="v2-chat-send-error"]').text()).toContain('BOT_POLICY_DENIED')

    // Existing IMAGE / FILE read/download controls stay 100% enabled
    await dmDirectOnly.get('[data-testid="v2-attachment-load-att_img_1"]').trigger('click')
    await flushPromises()
    expect(resolvePreviewSpy).toHaveBeenCalledWith(expect.objectContaining({ attachmentId: 'att_img_1' }))
    await dmDirectOnly.get('[data-testid="v2-attachment-open-att_file_1"]').trigger('click')
    await flushPromises()
    expect(openOrSaveSpy).toHaveBeenCalledWith('att_file_1', expect.any(Number), expect.anything())
    dmDirectOnly.unmount()

    // 2) Bot DIRECT room in OFF mode (read-only banner, composer hidden, existing reads enabled)
    const dmOff = mount(V2ChatPane, {
      props: {
        room: botDirectRoom,
        timeline: dmTimeline,
        hasMore: false,
        loadingHistory: false,
        currentUserId: 'usr_alice_01',
        botMode: 'OFF',
        botIds: ['owner_bot_only']
      }
    })
    expect(dmOff.find('[data-testid="v2-bot-policy-banner"]').exists()).toBe(true)
    expect(dmOff.find('[data-testid="v2-composer-input"]').exists()).toBe(false)
    expect(dmOff.find('[data-testid="v2-composer-send"]').exists()).toBe(false)
    expect(dmOff.find('[data-testid="v2-composer-pick-image"]').exists()).toBe(false)
    expect(dmOff.find('[data-testid="v2-composer-pick-file"]').exists()).toBe(false)
    await dmOff.get('[data-testid="v2-chat-pane"]').trigger('drop', {
      dataTransfer: { files: [sampleFile] }
    })
    expect(dmOff.emitted('upload-file')).toBeUndefined()
    expect(dmOff.get('[data-testid="v2-chat-send-error"]').text()).toContain('BOT_POLICY_DENIED')
    expect(dmOff.find('[data-testid="v2-attachment-load-att_img_1"]').exists()).toBe(true)
    expect(dmOff.find('[data-testid="v2-attachment-open-att_file_1"]').exists()).toBe(true)
    dmOff.unmount()

    // 3) Bot DIRECT room in ALL mode restores image/file pickers & drop/paste upload
    const dmAll = mount(V2ChatPane, {
      props: {
        room: botDirectRoom,
        timeline: dmTimeline,
        hasMore: false,
        loadingHistory: false,
        currentUserId: 'usr_alice_01',
        botMode: 'ALL'
      }
    })
    expect(dmAll.find('[data-testid="v2-bot-policy-banner"]').exists()).toBe(false)
    expect(dmAll.find('[data-testid="v2-composer-pick-image"]').exists()).toBe(true)
    expect(dmAll.find('[data-testid="v2-composer-pick-file"]').exists()).toBe(true)
    await dmAll.get('[data-testid="v2-chat-pane"]').trigger('drop', {
      dataTransfer: { files: [sampleFile] }
    })
    expect(dmAll.find('[data-testid="v2-composer-staged-files"]').exists()).toBe(true)
    expect(dmAll.emitted('send-composed')).toBeUndefined()
    await dmAll.get('[data-testid="v2-composer-send"]').trigger('click')
    expect(dmAll.emitted('send-composed')).toHaveLength(1)
    dmAll.unmount()

    // 4) GROUP room across DIRECT_ONLY, OFF, ALL in V2RoomSettingsPanel & V2ChatPane
    const groupRoomView = makeRoomView({ roomId: 'grp_1', roomType: 'GROUP', displayName: '协作群' })
    const groupMembers: RoomMemberDto[] = [
      {
        userId: 'usr_alice_01',
        role: 'OWNER',
        memberEpoch: '1',
        nicknameInRoom: null,
        user: makeUser({ id: 'usr_alice_01', username: 'alice', displayName: 'Alice' })
      },
      { userId: 'usr_bob_02', role: 'MEMBER', memberEpoch: '1', nicknameInRoom: null, user: bobUser },
      { userId: 'bot_1', role: 'BOT', memberEpoch: '1', nicknameInRoom: null, user: botUser },
      { userId: 'owner_bot_only', role: 'MEMBER', memberEpoch: '1', nicknameInRoom: null, user: botOwnerOnlyUser }
    ]

    for (const restrictedMode of ['DIRECT_ONLY', 'OFF'] as BotMode[]) {
      const settings = mount(V2RoomSettingsPanel, {
        props: { room: groupRoomView, botMode: restrictedMode }
      })
      expect(settings.get('[data-testid="v2-group-invite-input"]').attributes('placeholder')).toBe(
        '输入目标真人账号 ID'
      )
      expect(settings.find('[data-testid="v2-group-quick-invite-usr_bob_02"]').exists()).toBe(true)
      expect(settings.find('[data-testid="v2-group-quick-invite-bot_1"]').exists()).toBe(false)
      expect(settings.find('[data-testid="v2-group-quick-invite-owner_bot_only"]').exists()).toBe(false)
      expect(settings.find('[data-testid="v2-group-invite-submit"]').exists()).toBe(true)
      settings.unmount()

      const groupPane = mount(V2ChatPane, {
        props: {
          room: groupRoomView,
          timeline: makeTimelineAttachmentItems('grp_1'),
          hasMore: false,
          loadingHistory: false,
          members: groupMembers,
          currentUserId: 'usr_alice_01',
          botMode: restrictedMode,
          botIds: ['owner_bot_only']
        }
      })
      // GROUP text & IMAGE/FILE upload stay enabled
      expect(groupPane.find('[data-testid="v2-composer-input"]').exists()).toBe(true)
      expect(groupPane.find('[data-testid="v2-composer-pick-image"]').exists()).toBe(true)
      expect(groupPane.find('[data-testid="v2-composer-pick-file"]').exists()).toBe(true)
      await groupPane.get('[data-testid="v2-mention-toggle"]').trigger('click')
      expect(groupPane.find('[data-testid="v2-mention-option-usr_bob_02"]').exists()).toBe(true)
      expect(groupPane.find('[data-testid="v2-mention-option-bot_1"]').exists()).toBe(false)
      expect(groupPane.find('[data-testid="v2-mention-option-owner_bot_only"]').exists()).toBe(false)
      await groupPane.get('[data-testid="v2-mention-option-usr_bob_02"]').trigger('click')
      await groupPane.get('[data-testid="v2-composer-input"]').setValue('群里正常聊')
      await groupPane.get('[data-testid="v2-composer-send"]').trigger('click')
      expect(groupPane.emitted('send')).toEqual([['群里正常聊', { mentions: ['usr_bob_02'] }]])
      // Human group drop stages file and submits on Send
      await groupPane.get('[data-testid="v2-chat-pane"]').trigger('drop', {
        dataTransfer: { files: [sampleFile] }
      })
      expect(groupPane.find('[data-testid="v2-composer-staged-files"]').exists()).toBe(true)
      await groupPane.get('[data-testid="v2-composer-send"]').trigger('click')
      expect(groupPane.emitted('send-composed')).toHaveLength(1)
      groupPane.unmount()
    }

    // ALL mode restores Bot quick-invite and @Bot picker option
    const settingsAll = mount(V2RoomSettingsPanel, {
      props: { room: groupRoomView, botMode: 'ALL' }
    })
    expect(settingsAll.get('[data-testid="v2-group-invite-input"]').attributes('placeholder')).toBe(
      '输入目标账号 ID（真人或 Bot）'
    )
    expect(settingsAll.find('[data-testid="v2-group-quick-invite-bot_1"]').exists()).toBe(true)
    expect(settingsAll.find('[data-testid="v2-group-quick-invite-owner_bot_only"]').exists()).toBe(true)
    settingsAll.unmount()

    const groupPaneAll = mount(V2ChatPane, {
      props: {
        room: groupRoomView,
        timeline: [],
        hasMore: false,
        loadingHistory: false,
        members: groupMembers,
        currentUserId: 'usr_alice_01',
        botMode: 'ALL',
        botIds: ['owner_bot_only']
      }
    })
    await groupPaneAll.get('[data-testid="v2-mention-toggle"]').trigger('click')
    expect(groupPaneAll.find('[data-testid="v2-mention-option-bot_1"]').exists()).toBe(true)
    expect(groupPaneAll.find('[data-testid="v2-mention-option-owner_bot_only"]').exists()).toBe(true)
    groupPaneAll.unmount()
  })

  it('does not restrict unknown peer identity client-side and handles 403 BOT_POLICY_DENIED cleanly across invite, text send, upload stage, and message-bind stage without retry, logout, or room removal', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const chatStore = useV2ChatStore()
    sessionStore.bindPlatform(platform)

    const unknownDm = makeRoomSummary({
      roomId: 'dm_unknown',
      roomType: 'DIRECT',
      peerUserId: 'usr_mystery_99',
      name: '',
      ownerId: null
    })
    const groupRoom = makeRoomSummary({ roomId: 'grp_policy', roomType: 'GROUP', name: '策略群' })

    let inviteCalls = 0
    let textSendCalls = 0
    let bindSendCalls = 0
    let presignStageCalls = 0
    let presignDeny = true
    let inviteServerMessage = '当前策略禁止邀请 Bot 入群'
    let messageDenyStage: 'text' | 'bind' = 'text'

    platform.mockControls!.setHttpHandler((req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') {
        return { items: [unknownDm, groupRoom], nextCursor: null, botMode: 'OFF' }
      }
      if (req.method === 'GET' && req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/blocks') return { items: [] }
      if (req.method === 'POST' && req.path === '/api/v2/users/batch') return { users: {} }
      if (req.method === 'GET' && req.path === '/api/v2/rooms/dm_unknown/messages') {
        return {
          roomId: 'dm_unknown',
          memberEpoch: '1',
          membershipVersion: '1',
          roomLastSeq: '1',
          readSeq: '1',
          messages: [],
          activeRuns: [],
          hasMore: false
        }
      }
      if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_policy/messages') {
        return {
          roomId: 'grp_policy',
          memberEpoch: '1',
          membershipVersion: '1',
          roomLastSeq: '1',
          readSeq: '1',
          messages: [],
          activeRuns: [],
          hasMore: false
        }
      }
      if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_policy/members') {
        return { roomId: 'grp_policy', membershipVersion: '1', items: [], nextCursor: null }
      }
      if (req.method === 'POST' && req.path === '/api/v2/rooms/grp_policy/invites') {
        inviteCalls += 1
        throw new V2HttpError(403, 'BOT_POLICY_DENIED', inviteServerMessage, 'req_inv_403')
      }
      if (req.method === 'POST' && req.path === '/api/v2/rooms/dm_unknown/attachments/presign') {
        presignStageCalls += 1
        if (presignDeny) {
          throw new V2HttpError(403, 'BOT_POLICY_DENIED', '当前策略禁止向 Bot 上传附件', 'req_up_403')
        }
        return {
          attachmentId: 'att_bound_deny_1',
          uploadUrl: 'https://oss.example.test/staging/att_bound_deny_1',
          uploadHeaders: { 'Content-Type': 'text/plain' },
          uploadBy: '2026-12-25T01:00:00.000Z'
        }
      }
      if (req.method === 'POST' && req.path === '/api/v2/rooms/dm_unknown/messages') {
        if (messageDenyStage === 'text') {
          textSendCalls += 1
          throw new V2HttpError(403, 'BOT_POLICY_DENIED', '当前策略已暂停向 Bot 发送消息', 'req_txt_403')
        }
        bindSendCalls += 1
        throw new V2HttpError(403, 'BOT_POLICY_DENIED', '当前策略禁止向 Bot 发送附件消息', 'req_bind_403')
      }
      return {}
    })

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/v2/login', component: { template: '<div>login</div>' } },
        { path: '/v2/home', component: V2ShellView }
      ]
    })
    await router.push('/v2/home')
    await router.isReady()

    await sessionStore.login({ username: 'alice', password: 'password123' })
    await flushPromises()
    const epochBefore = sessionStore.sessionEpoch
    expect(chatStore.botMode).toBe('OFF')

    const shell = mount(V2ShellView, { global: { plugins: [router] } })
    await flushPromises()

    // 1) Unknown peer identity in DIRECT room under OFF mode: NOT restricted client-side
    await chatStore.selectRoom('dm_unknown')
    await flushPromises()
    expect(shell.find('[data-testid="v2-bot-policy-banner"]').exists()).toBe(false)
    expect(shell.find('[data-testid="v2-composer-input"]').exists()).toBe(true)
    expect(shell.find('[data-testid="v2-composer-pick-image"]').exists()).toBe(true)
    expect(shell.find('[data-testid="v2-composer-pick-file"]').exists()).toBe(true)

    // 2) Text send rejected by server with 403 BOT_POLICY_DENIED
    messageDenyStage = 'text'
    await shell.get('[data-testid="v2-composer-input"]').setValue('探测未知身份')
    await shell.get('[data-testid="v2-composer-send"]').trigger('click')
    await flushPromises()
    expect(textSendCalls).toBe(1)
    expect(shell.get('[data-testid="v2-chat-send-error"]').text()).toContain('当前策略已暂停向 Bot 发送消息')
    expect(shell.get('[data-testid="v2-chat-send-error"]').text()).toContain('BOT_POLICY_DENIED')
    expect(chatStore.outboxByRoom.dm_unknown).toHaveLength(1)
    expect(chatStore.outboxByRoom.dm_unknown[0].status).toBe('FAILED')
    expect(chatStore.outboxByRoom.dm_unknown[0].errorCode).toBe('BOT_POLICY_DENIED')
    const failedTextId = chatStore.outboxByRoom.dm_unknown[0].clientMessageId
    // Non-retryable in UI & store
    expect(shell.find(`[data-testid="v2-msg-retry-${failedTextId}"]`).exists()).toBe(false)
    await expect(chatStore.retryOutboxMessage('dm_unknown', failedTextId)).rejects.toMatchObject({
      status: 403,
      code: 'BOT_POLICY_DENIED'
    })
    expect(textSendCalls).toBe(1)
    // Reconnect ws.ready MUST NOT auto-retry failed outbox item
    platform.mockControls!.simulateIncomingFrame({ v: 2, type: 'ws.ready', payload: { connectionEpoch: 'conn_1' } })
    platform.mockControls!.simulateIncomingFrame({ v: 2, type: 'ws.ready', payload: { connectionEpoch: 'conn_2' } })
    await flushPromises()
    expect(textSendCalls).toBe(1)
    expect(sessionStore.sessionEpoch).toBe(epochBefore)
    expect(sessionStore.status).toBe('authenticated')
    expect(chatStore.roomsById.dm_unknown).toBeDefined()

    // 3) Presign stage 403 BOT_POLICY_DENIED (POST /api/v2/rooms/:roomId/attachments/presign) -> zero follow-up /messages call
    const putSpy = vi.spyOn(platform.file, 'uploadPresignedAttachment').mockResolvedValue(undefined)
    const testFile = new File(['abc'], 'spec.txt', { type: 'text/plain' })
    const outboxBeforeUpload = (chatStore.outboxByRoom.dm_unknown ?? []).length
    const textCallsBeforeUpload = textSendCalls
    const bindCallsBeforeUpload = bindSendCalls
    await shell.get('[data-testid="v2-chat-pane"]').trigger('drop', {
      dataTransfer: { files: [testFile] }
    })
    await flushPromises()
    // Dropping only stages; zero presign/PUT before Send
    expect(presignStageCalls).toBe(0)
    await shell.get('[data-testid="v2-composer-send"]').trigger('click')
    await flushPromises()
    expect(presignStageCalls).toBe(1)
    expect(putSpy).not.toHaveBeenCalled()
    expect(textSendCalls).toBe(textCallsBeforeUpload)
    expect(bindSendCalls).toBe(bindCallsBeforeUpload)
    expect(chatStore.outboxByRoom.dm_unknown ?? []).toHaveLength(outboxBeforeUpload)
    expect(Object.keys(chatStore.inFlightUploads)).toHaveLength(0)
    expect(shell.get('[data-testid="v2-chat-send-error"]').text()).toContain('当前策略禁止向 Bot 上传附件')
    expect(shell.get('[data-testid="v2-chat-send-error"]').text()).toContain('BOT_POLICY_DENIED')
    expect(sessionStore.sessionEpoch).toBe(epochBefore)
    expect(chatStore.roomsById.dm_unknown).toBeDefined()

    // 4) Message send/bind stage 403 BOT_POLICY_DENIED (presign 201 + PUT ok, POST /messages 403)
    presignDeny = false
    messageDenyStage = 'bind'
    await shell.get('[data-testid="v2-staged-retry"]').trigger('click')
    await flushPromises()
    expect(presignStageCalls).toBe(2)
    expect(putSpy).toHaveBeenCalledTimes(1)
    expect(bindSendCalls).toBe(1)
    expect(shell.get('[data-testid="v2-chat-send-error"]').text()).toContain('当前策略禁止向 Bot 发送附件消息')
    expect(shell.get('[data-testid="v2-chat-send-error"]').text()).toContain('BOT_POLICY_DENIED')
    const bindFailedOutbox = chatStore.outboxByRoom.dm_unknown.find((i) => i.kind === 'FILE')!
    expect(bindFailedOutbox.status).toBe('FAILED')
    expect(bindFailedOutbox.errorCode).toBe('BOT_POLICY_DENIED')
    expect(shell.find(`[data-testid="v2-msg-retry-${bindFailedOutbox.clientMessageId}"]`).exists()).toBe(false)
    // WS reconnect does NOT resend failed attachment bind
    platform.mockControls!.simulateIncomingFrame({ v: 2, type: 'ws.ready', payload: { connectionEpoch: 'conn_3' } })
    await flushPromises()
    expect(bindSendCalls).toBe(1)
    expect(sessionStore.sessionEpoch).toBe(epochBefore)
    expect(sessionStore.status).toBe('authenticated')
    expect(chatStore.roomsById.dm_unknown).toBeDefined()

    // 5) Manual group invite 403 BOT_POLICY_DENIED (both non-empty server message and empty fallback)
    await chatStore.selectRoom('grp_policy')
    await flushPromises()
    await shell.get('[data-testid="v2-chat-settings-toggle"]').trigger('click')
    await flushPromises()
    await shell.get('[data-testid="v2-group-invite-input"]').setValue('bot_unknown_id')
    await shell.get('[data-testid="v2-group-invite-submit"]').trigger('click')
    await flushPromises()
    expect(inviteCalls).toBe(1)
    expect(shell.get('[data-testid="v2-settings-feedback"]').text()).toContain('当前策略禁止邀请 Bot 入群')
    expect(shell.get('[data-testid="v2-settings-feedback"]').text()).toContain('BOT_POLICY_DENIED')

    inviteServerMessage = ''
    await shell.get('[data-testid="v2-group-invite-input"]').setValue('bot_unknown_id_2')
    await shell.get('[data-testid="v2-group-invite-submit"]').trigger('click')
    await flushPromises()
    expect(inviteCalls).toBe(2)
    expect(shell.get('[data-testid="v2-settings-feedback"]').text()).toContain(
      '当前策略已限制该 Bot 操作（BOT_POLICY_DENIED）'
    )
    expect(sessionStore.sessionEpoch).toBe(epochBefore)
    expect(sessionStore.status).toBe('authenticated')
    expect(chatStore.roomsById.grp_policy).toBeDefined()

    shell.unmount()
  })

  it('guarantees webHttpPort and webFilePort never retry or trigger CSRF/logout on 403 BOT_POLICY_DENIED', async () => {
    const epochCtrl = new SessionEpochController()
    epochCtrl.bump('login')
    const refreshCsrfSpy = vi.fn(async () => ({ accountId: 'u1', sessionId: 's1', csrfToken: 'csrf_new' }))
    const onMismatchSpy = vi.fn()
    const onUnauthorizedSpy = vi.fn()

    // 1) webHttpPort
    let fetchCalls = 0
    const fetchMock: typeof fetch = vi.fn(async () => {
      fetchCalls += 1
      return new Response(
        JSON.stringify({
          requestId: 'req_http_403',
          error: { code: 'BOT_POLICY_DENIED', message: 'policy denied' }
        }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      )
    })

    const httpPort = createWebHttpPort({
      apiBaseUrl: '/api/v2',
      sessionEpoch: epochCtrl,
      getSessionSnapshot: () => ({ accountId: 'u1', sessionId: 's1', csrfToken: 'csrf_1' }),
      refreshCsrfSession: refreshCsrfSpy,
      onCsrfRecoveryMismatch: onMismatchSpy,
      fetchImpl: fetchMock
    })
    httpPort.onUnauthorized(onUnauthorizedSpy)

    await expect(
      httpPort.request({ method: 'POST', path: '/api/v2/rooms/r1/messages', body: { text: 'hi' } })
    ).rejects.toMatchObject({ status: 403, code: 'BOT_POLICY_DENIED', message: 'policy denied' })

    expect(fetchCalls).toBe(1)
    expect(refreshCsrfSpy).not.toHaveBeenCalled()
    expect(onMismatchSpy).not.toHaveBeenCalled()
    expect(onUnauthorizedSpy).not.toHaveBeenCalled()
    expect(epochCtrl.current).toBe(1)

    // 2) webFilePort uploadPresignedAttachment & uploadAvatar never trigger CSRF recovery or logout on 403
    const { factory, getSendCount } = makeFakeXhrFactory(
      403,
      JSON.stringify({
        requestId: 'req_upload_403',
        error: { code: 'BOT_POLICY_DENIED', message: 'upload denied by policy' }
      })
    )
    const filePort = createWebFilePort({
      apiBaseUrl: '/api/v2',
      sessionEpoch: epochCtrl,
      storage: makeFakeWebStorage(),
      objectUrlRegistry: createObjectUrlRegistry({ sessionEpoch: epochCtrl, attachBeforeUnload: false }),
      getCsrfToken: () => 'csrf_1',
      getSessionSnapshot: () => ({ accountId: 'u1', sessionId: 's1', csrfToken: 'csrf_1' }),
      refreshCsrfSession: refreshCsrfSpy,
      onCsrfRecoveryMismatch: onMismatchSpy,
      onUnauthorized: onUnauthorizedSpy,
      createXhr: factory
    })

    const webFile = new File(['data'], 'test.txt', { type: 'text/plain' })
    await expect(
      filePort.uploadPresignedAttachment({
        file: { id: 'f1', name: 'test.txt', mimeType: 'text/plain', byteSize: 4, webFile },
        uploadUrl: 'https://oss.example.test/staging/att_1',
        uploadHeaders: { 'Content-Type': 'text/plain' },
        sessionEpoch: epochCtrl.current
      })
    ).rejects.toMatchObject({ status: 403, code: 'BOT_POLICY_DENIED', message: 'upload denied by policy' })

    expect(getSendCount()).toBe(1)
    expect(refreshCsrfSpy).not.toHaveBeenCalled()
    expect(onMismatchSpy).not.toHaveBeenCalled()
    expect(onUnauthorizedSpy).not.toHaveBeenCalled()
    expect(epochCtrl.current).toBe(1)
  })

  it('preserves stale @Bot and mixed [human, bot] selectedMentions across mode switches and submits unmodified mentions for server 403 rejection', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const chatStore = useV2ChatStore()
    sessionStore.bindPlatform(platform)

    let currentMode: BotMode = 'ALL'
    const groupRoom = makeRoomSummary({ roomId: 'grp_stale', roomType: 'GROUP', name: '混合提及群' })
    const bobUser = makeUser({ id: 'usr_bob_02', username: 'bob', displayName: 'Bob', accountType: 'HUMAN' })
    const botUser = makeUser({ id: 'bot_1', username: 'bot_1', displayName: '小爪1', accountType: 'BOT' })
    const members: RoomMemberDto[] = [
      {
        userId: 'usr_alice_01',
        role: 'OWNER',
        memberEpoch: '1',
        nicknameInRoom: null,
        user: makeUser({ id: 'usr_alice_01', username: 'alice', displayName: 'Alice' })
      },
      { userId: 'usr_bob_02', role: 'MEMBER', memberEpoch: '1', nicknameInRoom: null, user: bobUser },
      { userId: 'bot_1', role: 'BOT', memberEpoch: '1', nicknameInRoom: null, user: botUser }
    ]

    const postedMentions: Array<string[] | undefined> = []

    platform.mockControls!.setHttpHandler((req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') {
        return { items: [groupRoom], nextCursor: null, botMode: currentMode }
      }
      if (req.method === 'GET' && req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/blocks') return { items: [] }
      if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_stale/members') {
        return { roomId: 'grp_stale', membershipVersion: '1', items: members, nextCursor: null }
      }
      if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_stale/messages') {
        return {
          roomId: 'grp_stale',
          memberEpoch: '1',
          membershipVersion: '1',
          roomLastSeq: '1',
          readSeq: '1',
          messages: [],
          activeRuns: [],
          hasMore: false
        }
      }
      if (req.method === 'POST' && req.path === '/api/v2/rooms/grp_stale/messages') {
        const body = req.body as { mentions?: string[] }
        postedMentions.push(body.mentions)
        throw new V2HttpError(403, 'BOT_POLICY_DENIED', '群聊不允许提及 Bot', 'req_stale_403')
      }
      return {}
    })

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/v2/login', component: { template: '<div>login</div>' } },
        { path: '/v2/home', component: V2ShellView }
      ]
    })
    await router.push('/v2/home')
    await router.isReady()

    await sessionStore.login({ username: 'alice', password: 'password123' })
    await flushPromises()
    const epochBefore = sessionStore.sessionEpoch

    const shell = mount(V2ShellView, { global: { plugins: [router] } })
    await flushPromises()
    await chatStore.selectRoom('grp_stale')
    await flushPromises()

    // Select both HUMAN and BOT in ALL mode
    await shell.get('[data-testid="v2-mention-toggle"]').trigger('click')
    await shell.get('[data-testid="v2-mention-option-usr_bob_02"]').trigger('click')
    await shell.get('[data-testid="v2-mention-toggle"]').trigger('click')
    await shell.get('[data-testid="v2-mention-option-bot_1"]').trigger('click')
    expect(shell.find('[data-testid="v2-mention-chip-usr_bob_02"]').exists()).toBe(true)
    expect(shell.find('[data-testid="v2-mention-chip-bot_1"]').exists()).toBe(true)

    // Switch mode to DIRECT_ONLY: stale selectedMentions MUST NOT be silently stripped
    currentMode = 'DIRECT_ONLY'
    await chatStore.syncRooms()
    await flushPromises()
    expect(chatStore.botMode).toBe('DIRECT_ONLY')
    expect(shell.find('[data-testid="v2-mention-chip-usr_bob_02"]').exists()).toBe(true)
    expect(shell.find('[data-testid="v2-mention-chip-bot_1"]').exists()).toBe(true)

    // Picker hides Bot for new selections, while existing selection stays intact
    await shell.get('[data-testid="v2-mention-toggle"]').trigger('click')
    expect(shell.find('[data-testid="v2-mention-option-usr_bob_02"]').exists()).toBe(true)
    expect(shell.find('[data-testid="v2-mention-option-bot_1"]').exists()).toBe(false)

    // Submit sends exact original mixed mentions unmodified; server rejects with 403 BOT_POLICY_DENIED
    await shell.get('[data-testid="v2-composer-input"]').setValue('请两位一起看下')
    await shell.get('[data-testid="v2-composer-send"]').trigger('click')
    await flushPromises()

    expect(postedMentions).toEqual([['usr_bob_02', 'bot_1']])
    expect(shell.get('[data-testid="v2-chat-send-error"]').text()).toContain('群聊不允许提及 Bot')
    expect(shell.get('[data-testid="v2-chat-send-error"]').text()).toContain('BOT_POLICY_DENIED')
    expect(chatStore.outboxByRoom.grp_stale).toHaveLength(1)
    expect(chatStore.outboxByRoom.grp_stale[0].errorCode).toBe('BOT_POLICY_DENIED')
    expect(
      shell.find(`[data-testid="v2-msg-retry-${chatStore.outboxByRoom.grp_stale[0].clientMessageId}"]`).exists()
    ).toBe(false)

    // Reconnect does NOT auto-retry; session and room intact
    platform.mockControls!.simulateIncomingFrame({
      v: 2,
      type: 'ws.ready',
      payload: { connectionEpoch: 'conn_stale_1' }
    })
    platform.mockControls!.simulateIncomingFrame({
      v: 2,
      type: 'ws.ready',
      payload: { connectionEpoch: 'conn_stale_2' }
    })
    await flushPromises()
    expect(postedMentions).toHaveLength(1)
    expect(sessionStore.sessionEpoch).toBe(epochBefore)
    expect(sessionStore.status).toBe('authenticated')
    expect(chatStore.roomsById.grp_stale).toBeDefined()

    shell.unmount()
  })

  it('verifies existing FAILED task rendering of failureCode/failureSummary (including mocked oversized output) and busyByRoom clearing with no new oversized UI', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const chatStore = useV2ChatStore()
    const botStore = useV2BotStore()
    sessionStore.bindPlatform(platform)

    const botUser = makeUser({ id: 'bot_dm_1', username: 'bot_dm_1', displayName: '私聊小爪', accountType: 'BOT' })
    const dmRoom = makeRoomSummary({
      roomId: 'dm_fail_1',
      roomType: 'DIRECT',
      peerUserId: 'bot_dm_1',
      name: '',
      ownerId: null
    })

    platform.mockControls!.setHttpHandler((req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') {
        return { items: [dmRoom], nextCursor: null, botMode: 'DIRECT_ONLY' }
      }
      if (req.method === 'POST' && req.path === '/api/v2/users/batch') return { users: { bot_dm_1: botUser } }
      if (req.method === 'GET' && req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/blocks') return { items: [] }
      if (req.method === 'GET' && req.path === '/api/v2/rooms/dm_fail_1/messages') {
        return {
          roomId: 'dm_fail_1',
          memberEpoch: '1',
          membershipVersion: '1',
          roomLastSeq: '1',
          readSeq: '1',
          messages: [
            {
              messageId: 'm_oversize_1',
              seq: '1',
              senderId: 'usr_alice_01',
              senderType: 'HUMAN',
              kind: 'TEXT',
              body: { text: '生成一份很长的报告' },
              mentions: [],
              inReplyTo: null,
              committedAt: '2026-12-21T08:00:00.000Z'
            }
          ],
          activeRuns: [{ messageId: 'm_oversize_1', targetBotId: 'bot_dm_1', state: 'BUSY' }],
          hasMore: false
        }
      }
      if (req.method === 'POST' && req.path === '/api/v2/rooms/dm_fail_1/bot-tasks/status') {
        return {
          items: [
            {
              deliveryId: 'd_ov_1',
              messageId: 'm_oversize_1',
              targetBotId: 'bot_dm_1',
              state: 'RUNNING',
              version: '2',
              runId: 'run_ov_1'
            }
          ]
        }
      }
      return {}
    })

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/v2/login', component: { template: '<div>login</div>' } },
        { path: '/v2/home', component: V2ShellView }
      ]
    })
    await router.push('/v2/home')
    await router.isReady()

    await sessionStore.login({ username: 'alice', password: 'password123' })
    await flushPromises()

    const shell = mount(V2ShellView, { global: { plugins: [router] } })
    await flushPromises()
    await chatStore.selectRoom('dm_fail_1')
    await flushPromises()

    // Running state shows busy banner
    expect(botStore.getBusyRunsForRoom('dm_fail_1')).toHaveLength(1)
    expect(shell.find('[data-testid="v2-room-busy-banner"]').exists()).toBe(true)

    // Deliver FAILED with mocked oversized-output failureCode & failureSummary via WS
    platform.mockControls!.simulateIncomingFrame({
      v: 2,
      type: 'chat.task.updated',
      payload: {
        roomId: 'dm_fail_1',
        memberEpoch: '1',
        messageId: 'm_oversize_1',
        task: {
          deliveryId: 'd_ov_1',
          messageId: 'm_oversize_1',
          targetBotId: 'bot_dm_1',
          state: 'FAILED',
          version: '3',
          runId: 'run_ov_1',
          failureCode: 'REPLY_TOO_LARGE',
          failureSummary: '回复内容超过 256 KiB 限制，已终止投递'
        }
      }
    })
    await flushPromises()

    // Busy banner cleared and failureCode + failureSummary rendered by existing task UI
    expect(botStore.getBusyRunsForRoom('dm_fail_1')).toHaveLength(0)
    expect(botStore.busyByRoom.dm_fail_1).toBeUndefined()
    expect(shell.find('[data-testid="v2-room-busy-banner"]').exists()).toBe(false)
    expect(shell.get('[data-testid="v2-task-state-m_oversize_1-bot_dm_1"]').text()).toBe('执行失败')
    const detailText = shell.get('[data-testid="v2-task-detail-m_oversize_1-bot_dm_1"]').text()
    expect(detailText).toContain('REPLY_TOO_LARGE')
    expect(detailText).toContain('回复内容超过 256 KiB 限制，已终止投递')
    expect(shell.find('[data-testid="v2-task-refresh-m_oversize_1-bot_dm_1"]').exists()).toBe(false)

    shell.unmount()
  })
})
