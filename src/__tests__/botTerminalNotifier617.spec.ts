import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import V2ChatPane from '@/components/V2ChatPane.vue'
import {
  ensurePermissionOnGesture,
  notifyBotTerminal,
  resetBotTerminalNotifier,
  setBotTerminalSelectRoomHandler
} from '@/core/botTerminalNotifier'
import { resetV2CoreContextForTest } from '@/core/context'
import { describeBotTaskState, describeRunPhase, useV2BotStore, type V2BotTaskEntry } from '@/core/stores/bot'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2ContactsStore } from '@/core/stores/contacts'
import { useV2SessionStore } from '@/core/stores/session'
import {
  BOT_RUN_PHASES,
  type BotDetail,
  type BotRunPhase,
  type CancelBotTaskResponseDto,
  parseChatRunProgressPayload,
  type RoomMessagesPageDto,
  type RoomSummaryDto,
  type ServerMessageDto,
  type V2RoomView,
  type V2TimelineItem
} from '@/core/types'
import { V2HttpError } from '@/platform/contracts/http'
import { createMockPlatform } from '@/platform/mock/mockPlatform'

interface MockNotificationInstance {
  title: string
  options?: NotificationOptions
  onclick: (() => void) | null
  close: ReturnType<typeof vi.fn>
}

function makeRoomSummary(overrides: Partial<RoomSummaryDto> = {}): RoomSummaryDto {
  return {
    roomId: 'rm_group_01',
    roomType: 'GROUP',
    peerUserId: null,
    name: 'Dev Group',
    avatarUrl: null,
    ownerId: 'usr_owner_99',
    updatedAt: '2026-12-25T10:00:00.000Z',
    memberEpoch: '1',
    membershipVersion: '1',
    joinAfterSeq: '0',
    roomLastSeq: '10',
    readSeq: '10',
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
    roomId: 'rm_group_01',
    roomType: 'GROUP',
    name: 'Dev Group',
    avatarUrl: null,
    peerUserId: null,
    ownerId: 'usr_owner_99',
    memberEpoch: '1',
    membershipVersion: '1',
    joinAfterSeq: '0',
    pinned: false,
    muted: false,
    roomLastSeq: '10',
    serverUnreadCount: 0,
    previewJson: null,
    updatedAt: '2026-12-25T10:00:00.000Z',
    readSeq: '10',
    remark: null,
    peerUser: null,
    displayName: 'Dev Group',
    displayAvatarUrl: null,
    previewText: '',
    unreadCount: 0,
    ...overrides
  }
}

function makeServerMessage(
  roomId: string,
  seq: string,
  senderId: string,
  text: string,
  overrides: Partial<ServerMessageDto> = {}
): ServerMessageDto {
  return {
    messageId: `m_${roomId}_${seq}`,
    seq,
    senderId,
    senderType: senderId.startsWith('bot_') ? 'BOT' : 'HUMAN',
    kind: 'TEXT',
    body: { text },
    mentions: [],
    inReplyTo: null,
    committedAt: '2026-12-25T10:01:00.000Z',
    ...overrides
  }
}

function makeTaskEntry(overrides: Partial<V2BotTaskEntry> = {}): V2BotTaskEntry {
  return {
    deliveryId: 'dlv_1',
    messageId: 'msg_trigger_1',
    targetBotId: 'bot_alpha',
    state: 'RUNNING',
    version: '2',
    runId: 'run_1',
    lastHeartbeatAt: null,
    awaitingConfirmation: false,
    replyMessageId: null,
    failureCode: null,
    failureSummary: null,
    handoverDeadline: null,
    roomId: 'rm_group_01',
    memberEpoch: '1',
    firstSeenAtMs: 1_700_000_000_000,
    updatedAtMs: 1_700_000_000_000,
    localUpdateSeq: 1,
    refreshing: false,
    refreshNotice: null,
    refreshBlocked: false,
    temporarilyPaused: false,
    statusUnconfirmed: false,
    ...overrides
  }
}

async function setupLoggedInAlice(rooms: RoomSummaryDto[] = [makeRoomSummary()], bots: BotDetail[] = []) {
  const platform = createMockPlatform({ runtimePlatform: 'web' })
  const sessionStore = useV2SessionStore()
  sessionStore.bindPlatform(platform)

  platform.controls.setHttpHandler(async (req) => {
    if (req.method === 'GET' && req.path === '/api/v2/rooms') {
      return { items: rooms, nextCursor: null }
    }
    if (req.method === 'GET' && req.path === '/api/v2/bots') {
      return { items: bots }
    }
    if (req.method === 'GET' && req.path === '/api/v2/hosts') {
      return { items: [] }
    }
    if (req.method === 'GET' && req.path.endsWith('/messages')) {
      const roomId = req.path.split('/')[4]
      const room = rooms.find((r) => r.roomId === roomId) ?? rooms[0]
      return {
        roomId: room.roomId,
        memberEpoch: room.memberEpoch,
        membershipVersion: room.membershipVersion,
        joinAfterSeq: room.joinAfterSeq ?? '0',
        roomLastSeq: room.roomLastSeq,
        readSeq: room.readSeq,
        messages: [],
        activeRuns: [],
        hasMore: false,
        historyStartSeq: null
      } satisfies RoomMessagesPageDto
    }
    if (req.path.endsWith('/members'))
      return { roomId: rooms[0].roomId, membershipVersion: '1', items: [], nextCursor: null }
    if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
    if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
    if (req.path === '/api/v2/blocks') return { items: [] }
    if (req.path === '/api/v2/users/batch') return { users: {} }
    return {}
  })

  await sessionStore.login({ username: 'alice', password: 'password123' })
  await flushPromises()
  return {
    platform,
    sessionStore,
    chatStore: useV2ChatStore(),
    contactsStore: useV2ContactsStore(),
    botStore: useV2BotStore()
  }
}

describe('v2 #617 bot terminal notifier, phase hints & mid-flight cancellation', () => {
  const originalHiddenDescriptor = Object.getOwnPropertyDescriptor(document, 'hidden')
  const originalHasFocus = document.hasFocus
  const originalSecureContextDescriptor = Object.getOwnPropertyDescriptor(window, 'isSecureContext')
  const originalWindowFocus = window.focus
  const originalNotification = globalThis.Notification

  const setOffScreenState = (hidden: boolean, focused: boolean) => {
    Object.defineProperty(document, 'hidden', { value: hidden, configurable: true })
    document.hasFocus = vi.fn(() => focused)
  }

  const installMockNotification = (opts: {
    permission: NotificationPermission
    secureContext: boolean
    onRequestPermission?: () => Promise<NotificationPermission>
  }) => {
    const instances: MockNotificationInstance[] = []
    const requestPermission = vi.fn(opts.onRequestPermission ?? (async () => opts.permission))

    class FakeNotification {
      static permission: NotificationPermission = opts.permission
      static requestPermission = requestPermission
      title: string
      options?: NotificationOptions
      onclick: (() => void) | null = null
      close = vi.fn()

      constructor(title: string, options?: NotificationOptions) {
        this.title = title
        this.options = options
        instances.push(this)
      }
    }

    Object.defineProperty(window, 'isSecureContext', { value: opts.secureContext, configurable: true })
    Object.defineProperty(globalThis, 'Notification', { value: FakeNotification, configurable: true, writable: true })
    return { instances, requestPermission, FakeNotification }
  }

  beforeEach(() => {
    setActivePinia(createPinia())
    resetV2CoreContextForTest()
    resetBotTerminalNotifier()
    setBotTerminalSelectRoomHandler(null)
    setOffScreenState(false, true)
  })

  afterEach(() => {
    resetBotTerminalNotifier()
    setBotTerminalSelectRoomHandler(null)
    if (originalHiddenDescriptor) {
      Object.defineProperty(document, 'hidden', originalHiddenDescriptor)
    } else {
      Object.defineProperty(document, 'hidden', { value: false, configurable: true })
    }
    document.hasFocus = originalHasFocus
    if (originalSecureContextDescriptor) {
      Object.defineProperty(window, 'isSecureContext', originalSecureContextDescriptor)
    }
    window.focus = originalWindowFocus
    Object.defineProperty(globalThis, 'Notification', {
      value: originalNotification,
      configurable: true,
      writable: true
    })
  })

  it('1) updates off-screen tab title (N) HuLa decoupled from room unread, skips when visible & focused, and resets on visibilitychange / window.focus', () => {
    installMockNotification({ permission: 'denied', secureContext: false })

    // Visible & focused -> does NOT notify or touch title
    setOffScreenState(false, true)
    notifyBotTerminal({ roomId: 'rm_1', title: 'Alpha Bot', body: 'Hello' })
    expect(document.title).toBe('HuLa')

    // Hidden -> accumulates (1) HuLa, then (2) HuLa
    setOffScreenState(true, true)
    notifyBotTerminal({ roomId: 'rm_1', title: 'Alpha Bot', body: 'Reply 1' })
    expect(document.title).toBe('(1) HuLa')
    notifyBotTerminal({ roomId: 'rm_2', title: 'Dev Group · Beta Bot', body: 'Reply 2' })
    expect(document.title).toBe('(2) HuLa')

    // Returning visible via visibilitychange immediately resets to HuLa
    setOffScreenState(false, true)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(document.title).toBe('HuLa')

    // Unfocused while visible -> notifies and resets on window.focus
    setOffScreenState(false, false)
    notifyBotTerminal({ roomId: 'rm_1', title: 'Alpha Bot', body: 'Reply 3' })
    expect(document.title).toBe('(1) HuLa')
    setOffScreenState(false, true)
    window.dispatchEvent(new Event('focus'))
    expect(document.title).toBe('HuLa')
  })

  it('2) gates store hooks on !muted, Bot sender (including group replies triggered by others), and first FAILED transition only', async () => {
    const { instances } = installMockNotification({ permission: 'granted', secureContext: true })
    setOffScreenState(true, false)

    const { platform, contactsStore, botStore } = await setupLoggedInAlice([
      makeRoomSummary({ roomId: 'rm_group_01', roomType: 'GROUP', name: 'Dev Group', muted: false }),
      makeRoomSummary({
        roomId: 'rm_dm_bot',
        roomType: 'DIRECT',
        peerUserId: 'bot_alpha',
        name: 'Alpha Bot',
        muted: false
      }),
      makeRoomSummary({ roomId: 'rm_muted', roomType: 'GROUP', name: 'Muted Group', muted: true })
    ])
    contactsStore.cacheUsers([
      { id: 'bot_alpha', username: 'bot_alpha', displayName: 'Alpha Bot', avatarUrl: null, accountType: 'BOT' }
    ])

    // 2a) Fresh Bot reply in GROUP (triggered by someone else) -> notifies with Group title
    platform.controls.simulateIncomingFrame({
      v: 2,
      type: 'chat.message',
      payload: {
        roomId: 'rm_group_01',
        memberEpoch: '1',
        message: makeServerMessage('rm_group_01', '11', 'bot_alpha', '已完成代码排查，请查收结果', {
          inReplyTo: 'msg_other_user_99'
        })
      }
    })
    await flushPromises()
    expect(instances).toHaveLength(1)
    expect(instances[0].title).toBe('Dev Group · Alpha Bot')
    expect(instances[0].options?.tag).toBe('aichat-bot-rm_group_01')
    expect(document.title).toBe('(1) HuLa')

    // 2b) Human message -> ignored (does not increment tab count or desktop notification)
    platform.controls.simulateIncomingFrame({
      v: 2,
      type: 'chat.message',
      payload: {
        roomId: 'rm_group_01',
        memberEpoch: '1',
        message: makeServerMessage('rm_group_01', '12', 'usr_bob_02', 'Human message')
      }
    })
    await flushPromises()
    expect(instances).toHaveLength(1)
    expect(document.title).toBe('(1) HuLa')

    // 2c) Muted room Bot reply & FAILED -> suppressed
    platform.controls.simulateIncomingFrame({
      v: 2,
      type: 'chat.message',
      payload: {
        roomId: 'rm_muted',
        memberEpoch: '1',
        message: makeServerMessage('rm_muted', '11', 'bot_alpha', 'Muted bot reply')
      }
    })
    platform.controls.simulateIncomingFrame({
      v: 2,
      type: 'chat.task.updated',
      payload: {
        roomId: 'rm_muted',
        memberEpoch: '1',
        messageId: 'msg_m1',
        task: {
          deliveryId: 'dlv_m1',
          messageId: 'msg_m1',
          targetBotId: 'bot_alpha',
          state: 'FAILED',
          version: '2',
          failureSummary: 'timeout'
        }
      }
    })
    await flushPromises()
    expect(instances).toHaveLength(1)

    // 2d) First FAILED transition fires once; duplicate FAILED and CANCELLED never fire
    platform.controls.simulateIncomingFrame({
      v: 2,
      type: 'chat.task.updated',
      payload: {
        roomId: 'rm_dm_bot',
        memberEpoch: '1',
        messageId: 'msg_fail_1',
        task: {
          deliveryId: 'dlv_f1',
          messageId: 'msg_fail_1',
          targetBotId: 'bot_alpha',
          state: 'FAILED',
          version: '2',
          failureSummary: 'upstream 502'
        }
      }
    })
    platform.controls.simulateIncomingFrame({
      v: 2,
      type: 'chat.task.updated',
      payload: {
        roomId: 'rm_dm_bot',
        memberEpoch: '1',
        messageId: 'msg_fail_1',
        task: {
          deliveryId: 'dlv_f1',
          messageId: 'msg_fail_1',
          targetBotId: 'bot_alpha',
          state: 'FAILED',
          version: '3',
          failureSummary: 'upstream 502'
        }
      }
    })
    platform.controls.simulateIncomingFrame({
      v: 2,
      type: 'chat.task.updated',
      payload: {
        roomId: 'rm_dm_bot',
        memberEpoch: '1',
        messageId: 'msg_cancel_1',
        task: {
          deliveryId: 'dlv_c1',
          messageId: 'msg_cancel_1',
          targetBotId: 'bot_alpha',
          state: 'CANCELLED',
          version: '2'
        }
      }
    })
    await flushPromises()
    expect(instances).toHaveLength(2)
    expect(instances[1].title).toBe('Alpha Bot')
    expect(instances[1].options?.body).toContain('任务执行失败')
    expect(instances[1].options?.body).toContain('upstream 502')
    expect(instances[1].options?.tag).toBe('aichat-bot-rm_dm_bot')
    expect(botStore.tasksByRoom.rm_dm_bot['msg_cancel_1::bot_alpha'].state).toBe('CANCELLED')
  })

  it('3) handles desktop Notification onclick, body truncation, once-per-session permission request, and plain HTTP silent degradation', () => {
    const focusSpy = vi.fn()
    const selectRoomSpy = vi.fn()
    window.focus = focusSpy
    setBotTerminalSelectRoomHandler(selectRoomSpy)

    // Plain HTTP (isSecureContext = false): permission request is silent no-op, tab title still updates, no desktop Notification
    const httpMock = installMockNotification({ permission: 'default', secureContext: false })
    setOffScreenState(true, false)
    ensurePermissionOnGesture()
    expect(httpMock.requestPermission).not.toHaveBeenCalled()
    notifyBotTerminal({ roomId: 'rm_http', title: 'Alpha Bot', body: 'Plain HTTP reply' })
    expect(document.title).toBe('(1) HuLa')
    expect(httpMock.instances).toHaveLength(0)

    // Secure context with permission 'default': requestPermission called at most ONCE per session
    resetBotTerminalNotifier()
    const secureDefault = installMockNotification({ permission: 'default', secureContext: true })
    ensurePermissionOnGesture()
    ensurePermissionOnGesture()
    expect(secureDefault.requestPermission).toHaveBeenCalledTimes(1)

    // Secure context with permission 'granted': Notification constructed with tag, truncated body <= 60 chars, onclick works
    resetBotTerminalNotifier()
    const secureGranted = installMockNotification({ permission: 'granted', secureContext: true })
    const longBody =
      '这是一段超过六十个字符的超长机器人回复内容用于验证桌面通知正文的截断逻辑是否严格控制在六十字符以内并且附带省略号'
    notifyBotTerminal({ roomId: 'rm_focus_target', title: 'Dev Group · Alpha Bot', body: longBody })
    expect(secureGranted.instances).toHaveLength(1)
    const notif = secureGranted.instances[0]
    expect(notif.options?.tag).toBe('aichat-bot-rm_focus_target')
    expect(Array.from(notif.options?.body ?? '').length).toBeLessThanOrEqual(60)
    notif.onclick?.()
    expect(focusSpy).toHaveBeenCalledTimes(1)
    expect(selectRoomSpy).toHaveBeenCalledWith('rm_focus_target')
    expect(notif.close).toHaveBeenCalledTimes(1)
  })

  it('4) maps all 14 BotRunPhase values, parses empty text + valid phase, preserves text on tool-phase frames, and enforces cancelBotTask & 2-entry UI rules', async () => {
    const expectedLabels: Record<BotRunPhase, string> = {
      waiting_model: '等待响应中…',
      thinking: '思考中…',
      responding: '生成中…',
      compacting: '整理上下文中…',
      run_command: '执行命令中…',
      read_file: '读取文件中…',
      edit_file: '编辑文件中…',
      search: '检索代码中…',
      web: '联网搜索中…',
      fetch: '获取网页中…',
      subagent: '调用子任务中…',
      mcp: '调用扩展工具中…',
      wait: '等待中…',
      other: '调用工具中…'
    }
    expect(BOT_RUN_PHASES).toHaveLength(14)
    for (const phase of BOT_RUN_PHASES) {
      expect(describeRunPhase(phase)).toBe(expectedLabels[phase])
    }
    expect(describeRunPhase(undefined)).toBe('生成中…')
    expect(describeRunPhase('unknown_phase')).toBe('生成中…')

    // parseChatRunProgressPayload accepts empty text when phase is valid, rejects empty text with missing/invalid phase
    expect(
      parseChatRunProgressPayload({
        roomId: 'rm_group_01',
        triggerMessageId: 'msg_1',
        botId: 'bot_alpha',
        chunkSeq: 1,
        text: '',
        phase: 'thinking'
      })
    ).toEqual({
      roomId: 'rm_group_01',
      triggerMessageId: 'msg_1',
      botId: 'bot_alpha',
      chunkSeq: 1,
      text: '',
      phase: 'thinking'
    })
    expect(
      parseChatRunProgressPayload({
        roomId: 'rm_group_01',
        triggerMessageId: 'msg_1',
        botId: 'bot_alpha',
        chunkSeq: 1,
        text: ''
      })
    ).toBeNull()
    expect(
      parseChatRunProgressPayload({
        roomId: 'rm_group_01',
        triggerMessageId: 'msg_1',
        botId: 'bot_alpha',
        chunkSeq: 1,
        text: '',
        phase: 'invalid_phase'
      })
    ).toBeNull()

    // Store: allOwnedBotIds includes disabled Bots (unlike ownedBotIds), tool-phase preserves text, cancelBotTask updates state cleanly
    const disabledBot: BotDetail = {
      botId: 'bot_disabled_owned',
      hostId: 'host_1',
      displayName: 'Disabled Bot',
      avatarUrl: null,
      persona: null,
      enabled: false,
      frameworkId: null,
      modelId: null,
      reasoningEffort: null,
      contextGeneration: '1',
      configVersion: '1'
    }
    const enabledBot: BotDetail = {
      ...disabledBot,
      botId: 'bot_enabled_owned',
      displayName: 'Enabled Bot',
      enabled: true
    }
    const { platform, botStore } = await setupLoggedInAlice([makeRoomSummary()], [enabledBot, disabledBot])
    await botStore.loadBots()
    expect(botStore.ownedBotIds).toEqual(['bot_enabled_owned'])
    expect(botStore.allOwnedBotIds).toEqual(['bot_enabled_owned', 'bot_disabled_owned'])

    // Progress frame with text followed by empty-text tool-phase frame preserves text and updates phase
    platform.controls.simulateIncomingFrame({
      v: 2,
      type: 'chat.run.progress',
      payload: {
        roomId: 'rm_group_01',
        triggerMessageId: 'msg_p1',
        botId: 'bot_enabled_owned',
        chunkSeq: 1,
        text: '已经读取目录',
        phase: 'responding'
      }
    })
    platform.controls.simulateIncomingFrame({
      v: 2,
      type: 'chat.run.progress',
      payload: {
        roomId: 'rm_group_01',
        triggerMessageId: 'msg_p1',
        botId: 'bot_enabled_owned',
        chunkSeq: 2,
        text: '',
        phase: 'run_command'
      }
    })
    expect(botStore.getRunProgressForRoom('rm_group_01')[0]).toMatchObject({
      chunkSeq: 2,
      text: '已经读取目录',
      phase: 'run_command'
    })

    // Seed triggerer task & busy entry, then cancelBotTask -> 200 clears bubble/busy and transitions task to CANCELLED
    botStore.ingestMessageDeliveries('rm_group_01', '1', 'msg_p1', [
      {
        deliveryId: 'dlv_p1',
        messageId: 'msg_p1',
        targetBotId: 'bot_enabled_owned',
        state: 'RUNNING',
        version: '2',
        runId: 'run_p1'
      }
    ])
    let cancelStatus = 200
    platform.controls.setHttpHandler(async (req) => {
      if (
        req.method === 'POST' &&
        req.path === '/api/v2/rooms/rm_group_01/messages/msg_p1/bot-tasks/bot_enabled_owned/cancel'
      ) {
        if (cancelStatus === 403) {
          throw new V2HttpError(403, 'FORBIDDEN', 'Not allowed', 'req-403')
        }
        return {
          roomId: 'rm_group_01',
          messageId: 'msg_p1',
          targetBotId: 'bot_enabled_owned',
          state: 'CANCELLED',
          stateVersion: 5,
          cancelled: true
        } satisfies CancelBotTaskResponseDto
      }
      return {}
    })

    const cancelResp = await botStore.cancelBotTask('rm_group_01', 'msg_p1', 'bot_enabled_owned')
    expect(cancelResp.cancelled).toBe(true)
    expect(botStore.getRunProgressForRoom('rm_group_01')).toHaveLength(0)
    expect(botStore.getBusyRunsForRoom('rm_group_01')).toHaveLength(0)
    const updatedTask = botStore.tasksByRoom.rm_group_01['msg_p1::bot_enabled_owned']
    expect(updatedTask.state).toBe('CANCELLED')
    expect(updatedTask.version).toBe('5')
    expect(describeBotTaskState(updatedTask).label).toBe('已取消')

    // Non-triggerer Bot owner cancel does NOT fabricate private tasksByRoom entry
    platform.controls.setHttpHandler(async (req) => {
      if (
        req.method === 'POST' &&
        req.path === '/api/v2/rooms/rm_group_01/messages/msg_other/bot-tasks/bot_disabled_owned/cancel'
      ) {
        return {
          roomId: 'rm_group_01',
          messageId: 'msg_other',
          targetBotId: 'bot_disabled_owned',
          state: 'CANCELLED',
          stateVersion: '3',
          cancelled: true
        } satisfies CancelBotTaskResponseDto
      }
      return {}
    })
    await botStore.cancelBotTask('rm_group_01', 'msg_other', 'bot_disabled_owned')
    expect(botStore.tasksByRoom.rm_group_01['msg_other::bot_disabled_owned']).toBeUndefined()

    // 403 rethrows for UI error handling
    cancelStatus = 403
    platform.controls.setHttpHandler(async () => {
      throw new V2HttpError(403, 'FORBIDDEN', 'Not allowed', 'req-403')
    })
    await expect(botStore.cancelBotTask('rm_group_01', 'msg_p1', 'bot_enabled_owned')).rejects.toMatchObject({
      status: 403
    })

    // V2ChatPane UI: phase badge, empty-text hidden body, ONLY 2 stop entries, NO stop button in bottom busy banner
    const selfTriggerItem: V2TimelineItem = {
      key: 'msg:msg_trigger_1',
      roomId: 'rm_group_01',
      messageId: 'msg_trigger_1',
      clientMessageId: null,
      seq: '10',
      senderId: 'usr_alice_01',
      senderType: 'HUMAN',
      kind: 'TEXT',
      body: { text: '@bot check' },
      text: '@bot check',
      mentions: ['bot_alpha'],
      inReplyTo: null,
      committedAt: '2026-12-25T10:00:00.000Z',
      createdAtMs: Date.parse('2026-12-25T10:00:00.000Z'),
      isSelf: true,
      status: 'SENT',
      errorCode: null
    }
    const cancelEvents: Array<{ roomId: string; messageId: string; botId: string }> = []
    const pane = mount(V2ChatPane, {
      props: {
        room: makeRoomView({ ownerId: 'usr_alice_01' }),
        timeline: [selfTriggerItem],
        hasMore: false,
        loadingHistory: false,
        currentUserId: 'usr_alice_01',
        allOwnedBotIds: ['bot_disabled_owned'],
        tasksByMessageId: {
          msg_trigger_1: [makeTaskEntry({ messageId: 'msg_trigger_1', targetBotId: 'bot_alpha', state: 'RUNNING' })]
        },
        busyRuns: [
          {
            roomId: 'rm_group_01',
            messageId: 'msg_trigger_1',
            targetBotId: 'bot_alpha',
            state: 'BUSY',
            version: '1',
            memberEpoch: '1'
          }
        ],
        runProgress: [
          {
            key: 'rm_group_01::msg_trigger_1::bot_alpha',
            roomId: 'rm_group_01',
            triggerMessageId: 'msg_trigger_1',
            botId: 'bot_alpha',
            chunkSeq: 1,
            text: '',
            phase: 'thinking',
            firstSeenOrder: 1
          },
          {
            key: 'rm_group_01::msg_other_2::bot_disabled_owned',
            roomId: 'rm_group_01',
            triggerMessageId: 'msg_other_2',
            botId: 'bot_disabled_owned',
            chunkSeq: 1,
            text: 'Owner can stop disabled bot',
            phase: 'read_file',
            firstSeenOrder: 2
          },
          {
            key: 'rm_group_01::msg_other_3::bot_stranger',
            roomId: 'rm_group_01',
            triggerMessageId: 'msg_other_3',
            botId: 'bot_stranger',
            chunkSeq: 1,
            text: 'Group owner cannot stop others bot',
            phase: 'search',
            firstSeenOrder: 3
          }
        ]
      },
      attrs: {
        onCancelTask: (payload: { roomId: string; messageId: string; botId: string }) => cancelEvents.push(payload)
      }
    })

    // Empty text hides progress text body container; phase badge shows mapped label
    expect(pane.get('[data-testid="v2-run-progress-badge-msg_trigger_1-bot_alpha"]').text()).toContain('思考中…')
    expect(pane.find('[data-testid="v2-run-progress-text-msg_trigger_1-bot_alpha"]').exists()).toBe(false)

    // Entry 1 (task card): visible for triggerer on RUNNING
    const taskCancelBtn = pane.get('[data-testid="v2-task-cancel-msg_trigger_1-bot_alpha"]')
    await taskCancelBtn.trigger('click')
    expect(cancelEvents[0]).toEqual({ roomId: 'rm_group_01', messageId: 'msg_trigger_1', botId: 'bot_alpha' })

    // Entry 2 (progress bubble): visible for triggerer AND disabled Bot owner, HIDDEN for group owner who is neither
    expect(pane.find('[data-testid="v2-run-progress-cancel-msg_trigger_1-bot_alpha"]').exists()).toBe(true)
    expect(pane.find('[data-testid="v2-run-progress-cancel-msg_other_2-bot_disabled_owned"]').exists()).toBe(true)
    expect(pane.find('[data-testid="v2-run-progress-cancel-msg_other_3-bot_stranger"]').exists()).toBe(false)

    // Bottom busyByRoom merged banner MUST NOT contain any stop button
    const busyBanner = pane.get('[data-testid="v2-room-busy-banner"]')
    expect(busyBanner.find('button').exists()).toBe(false)

    pane.unmount()
  })
})
