import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import V2BotManagementPanel from '@/components/V2BotManagementPanel.vue'
import V2ChatPane from '@/components/V2ChatPane.vue'
import { resetV2CoreContextForTest } from '@/core/context'
import { BOT_MAX_INLINE_TEXT_BYTES, renderMarkdownToSafeHtml } from '@/components/chat-render/markdownPipeline'
import { describeBotTaskState, HANDOVER_UNCONFIRMED_MS, useV2BotStore, type V2BotTaskEntry } from '@/core/stores/bot'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2ContactsStore } from '@/core/stores/contacts'
import { useV2SessionStore } from '@/core/stores/session'
import {
  type BotDetail,
  type BotTaskViewDto,
  buildCreateBotPayload,
  buildCreateHostPayload,
  buildPatchBotPayload,
  buildPatchHostPayload,
  type HostSummary,
  type RoomMemberDto,
  type RoomSummaryDto,
  type ServerMessageDto,
  type V2RoomView,
  type V2TimelineItem
} from '@/core/types'
import { createPlatformContainer } from '@/platform'
import { V2HttpError } from '@/platform/contracts/http'
import V2ShellView from '@/views/V2ShellView.vue'

function makeHost(overrides: Partial<HostSummary> = {}): HostSummary {
  return {
    hostId: 'h_alpha',
    displayName: '开发机 Host',
    enabled: true,
    online: true,
    osPlatform: 'win32',
    osArch: 'x64',
    frameworks: [],
    catalogVersion: '1',
    botCount: 0,
    ...overrides
  }
}

function makeRoomSummary(overrides: Partial<RoomSummaryDto> = {}): RoomSummaryDto {
  return {
    roomId: 'grp_bot',
    roomType: 'GROUP',
    peerUserId: null,
    name: 'Bot 群聊',
    avatarUrl: null,
    ownerId: 'usr_alice_01',
    updatedAt: '2026-12-13T08:00:00.000Z',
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
    roomId: 'grp_bot',
    roomType: 'GROUP',
    name: 'Bot 群聊',
    avatarUrl: null,
    peerUserId: null,
    ownerId: 'usr_alice_01',
    memberEpoch: '1',
    membershipVersion: '1',
    pinned: false,
    muted: false,
    roomLastSeq: '10',
    serverUnreadCount: 0,
    previewJson: null,
    updatedAt: '2026-12-13T08:00:00.000Z',
    readSeq: '10',
    remark: null,
    peerUser: null,
    displayName: 'Bot 群聊',
    displayAvatarUrl: null,
    previewText: '',
    unreadCount: 0,
    ...overrides
  }
}

function makeTaskEntry(overrides: Partial<V2BotTaskEntry> = {}): V2BotTaskEntry {
  return {
    deliveryId: 'd_1',
    messageId: 'm_1',
    targetBotId: 'bot_1',
    state: 'RUNNING',
    version: '2',
    runId: 'run_1',
    lastHeartbeatAt: '2026-12-13T08:00:00.000Z',
    awaitingConfirmation: false,
    replyMessageId: null,
    failureCode: null,
    failureSummary: null,
    handoverDeadline: null,
    roomId: 'grp_bot',
    memberEpoch: '1',
    firstSeenAtMs: Date.parse('2026-12-13T08:00:00.000Z'),
    updatedAtMs: Date.parse('2026-12-13T08:00:00.000Z'),
    localUpdateSeq: 1,
    refreshing: false,
    refreshNotice: null,
    refreshBlocked: false,
    temporarilyPaused: false,
    statusUnconfirmed: false,
    ...overrides
  }
}

function makeTimelineItem(overrides: Partial<V2TimelineItem> = {}): V2TimelineItem {
  return {
    key: 'msg:m_1',
    roomId: 'grp_bot',
    messageId: 'm_1',
    clientMessageId: '11111111-2222-4333-8444-555555555555',
    seq: '1',
    senderId: 'usr_alice_01',
    senderType: 'HUMAN',
    kind: 'TEXT',
    body: { text: '你好' },
    text: '你好',
    mentions: ['bot_1'],
    inReplyTo: null,
    committedAt: '2026-12-13T08:00:00.000Z',
    createdAtMs: Date.parse('2026-12-13T08:00:00.000Z'),
    isSelf: true,
    status: 'SENT',
    errorCode: null,
    ...overrides
  }
}

describe('v2 #545/#602 BotManagementPanel, Task Status, Group Busy, Manual Refresh & Safe Markdown', () => {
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

  it('validates Host & Bot create/patch payload builders strictly (sending null instead of empty string for optional fields)', () => {
    expect(buildCreateHostPayload({ displayName: '  工作站  ' })).toEqual({ displayName: '工作站' })
    expect(() => buildCreateHostPayload({ displayName: '   ' })).toThrow()
    expect(buildPatchHostPayload({ enabled: false })).toEqual({ enabled: false })
    expect(() => buildPatchHostPayload({})).toThrow()

    expect(
      buildCreateBotPayload({ hostId: 'h_1', displayName: '  代码助手  ', persona: '严谨简洁', enabled: true })
    ).toEqual({
      hostId: 'h_1',
      displayName: '代码助手',
      persona: '严谨简洁',
      enabled: true
    })
    expect(buildCreateBotPayload({ hostId: 'h_1', displayName: '助手', frameworkId: null, persona: '   ' })).toEqual({
      hostId: 'h_1',
      displayName: '助手',
      frameworkId: null
    })
    expect(() => buildCreateBotPayload({ hostId: '', displayName: '助手' })).toThrow()
    expect(() => buildCreateBotPayload({ hostId: 'h_1', displayName: '   ' })).toThrow()
    expect(() => buildCreateBotPayload({ hostId: 'h_1', displayName: '助手', avatarUrl: '' })).toThrow()
    expect(() =>
      buildCreateBotPayload({ hostId: 'h_1', displayName: '助手', avatarUrl: 'https://evil.example/a.png' })
    ).toThrow()
    expect(
      buildCreateBotPayload({ hostId: 'h_1', displayName: '助手', avatarUrl: '/api/v2/assets/avatars/b1.png' })
    ).toEqual({
      hostId: 'h_1',
      displayName: '助手',
      avatarUrl: '/api/v2/assets/avatars/b1.png'
    })

    expect(buildPatchBotPayload({ avatarUrl: null })).toEqual({ avatarUrl: null })
    expect(buildPatchBotPayload({ persona: '' })).toEqual({ persona: null })
    expect(buildPatchBotPayload({ displayName: '新名字', persona: '新人设', frameworkId: 'codex' })).toEqual({
      displayName: '新名字',
      persona: '新人设',
      frameworkId: 'codex'
    })
    expect(() => buildPatchBotPayload({ avatarUrl: '' })).toThrow()
    expect(() => buildPatchBotPayload({})).toThrow()
  })

  it('supports Host & Bot CRUD, avatar upload/clear, persona configVersion sync, toggle, rotate host secret & delete confirmation', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'tauri-windows' })
    const sessionStore = useV2SessionStore()
    const botStore = useV2BotStore()
    sessionStore.bindPlatform(platform)

    const hostsDb = new Map<string, HostSummary>([['h_alpha', makeHost()]])
    const botsDb = new Map<string, BotDetail>()
    const recorded: Array<{ method: string; path: string; body: unknown }> = []

    platform.mockControls!.setHttpHandler((req) => {
      recorded.push({ method: req.method, path: req.path, body: req.body })
      if (req.method === 'GET' && req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/blocks') return { items: [] }

      if (req.method === 'GET' && req.path === '/api/v2/hosts') {
        return { items: Array.from(hostsDb.values()) }
      }
      if (req.method === 'POST' && req.path === '/api/v2/hosts/h_alpha/secret/rotate') {
        return { hostId: 'h_alpha', secretVersion: 2, hostSecret: 'sec_rotated_once_999' }
      }
      if (req.method === 'GET' && req.path === '/api/v2/bots') {
        return { items: Array.from(botsDb.values()) }
      }
      if (req.method === 'POST' && req.path === '/api/v2/bots') {
        const body = req.body as {
          hostId: string
          displayName: string
          avatarUrl?: string | null
          persona?: string | null
          enabled?: boolean
        }
        const created: BotDetail = {
          botId: 'bot_alpha',
          hostId: body.hostId,
          displayName: body.displayName,
          avatarUrl: body.avatarUrl ?? null,
          persona: body.persona ?? null,
          frameworkId: null,
          modelId: null,
          reasoningEffort: null,
          configVersion: '1',
          contextGeneration: '1',
          enabled: body.enabled ?? true
        }
        botsDb.set(created.botId, created)
        return { bot: created }
      }
      if (req.method === 'PATCH' && req.path === '/api/v2/bots/bot_alpha') {
        const prev = botsDb.get('bot_alpha')!
        const body = req.body as {
          displayName?: string
          avatarUrl?: string | null
          persona?: string | null
          enabled?: boolean
        }
        const profileChanged =
          (body.displayName !== undefined && body.displayName !== prev.displayName) ||
          (body.avatarUrl !== undefined && body.avatarUrl !== prev.avatarUrl) ||
          (body.persona !== undefined && body.persona !== prev.persona)
        const next: BotDetail = {
          ...prev,
          displayName: body.displayName ?? prev.displayName,
          avatarUrl: body.avatarUrl === undefined ? prev.avatarUrl : body.avatarUrl,
          persona: body.persona === undefined ? prev.persona : body.persona,
          enabled: body.enabled === undefined ? prev.enabled : body.enabled,
          configVersion: profileChanged ? String(Number(prev.configVersion) + 1) : prev.configVersion
        }
        botsDb.set(next.botId, next)
        return { bot: next }
      }
      if (req.method === 'DELETE' && req.path === '/api/v2/bots/bot_alpha') {
        botsDb.delete('bot_alpha')
        return undefined
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })

    const wrapper = mount(V2BotManagementPanel)
    await flushPromises()
    expect(wrapper.find('[data-testid="v2-bot-empty"]').exists()).toBe(true)

    // 1) 新建 Bot（含持久头像上传与人设，无 per-bot secret）
    platform.mockControls!.queuePickedFiles([
      { id: 'pick_1', name: 'bot.png', mimeType: 'image/png', byteSize: 512, nativePath: 'C:/tmp/bot.png' }
    ])
    await wrapper.get('[data-testid="v2-bot-open-create"]').trigger('click')
    await wrapper.get('[data-testid="v2-bot-form-name"]').setValue('研发助手')
    await wrapper.get('[data-testid="v2-bot-form-persona"]').setValue('只给简洁结论')
    await wrapper.get('[data-testid="v2-bot-form-avatar-upload"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="v2-bot-form"]').trigger('submit')
    await flushPromises()

    expect(wrapper.get('[data-testid="v2-bot-name-bot_alpha"]').text()).toBe('研发助手')
    expect(wrapper.get('[data-testid="v2-bot-version-bot_alpha"]').text()).toBe('v1')
    expect(wrapper.find('[data-testid="v2-host-secret-banner"]').exists()).toBe(false)

    // 2) 编辑改名、清头像、改人设 -> configVersion 递增到 v2
    await wrapper.get('[data-testid="v2-bot-edit-bot_alpha"]').trigger('click')
    expect(wrapper.get('[data-testid="v2-bot-form-config-version"]').text()).toContain('v1')
    await wrapper.get('[data-testid="v2-bot-form-name"]').setValue('研发助手Pro')
    await wrapper.get('[data-testid="v2-bot-form-persona"]').setValue('附带单元测试建议')
    await wrapper.get('[data-testid="v2-bot-form-avatar-clear"]').trigger('click')
    await wrapper.get('[data-testid="v2-bot-form"]').trigger('submit')
    await flushPromises()

    expect(wrapper.get('[data-testid="v2-bot-name-bot_alpha"]').text()).toBe('研发助手Pro')
    expect(wrapper.get('[data-testid="v2-bot-version-bot_alpha"]').text()).toBe('v2')
    const patchReq = recorded.find((r) => r.method === 'PATCH' && r.path === '/api/v2/bots/bot_alpha')
    expect(patchReq?.body).toMatchObject({ displayName: '研发助手Pro', persona: '附带单元测试建议', avatarUrl: null })

    // 3) 停用与重新启用（不递增 configVersion，位于 Bot ··· 溢出菜单内）
    await wrapper.get('[data-testid="v2-bot-more-bot_alpha"]').trigger('click')
    await wrapper.get('[data-testid="v2-bot-toggle-bot_alpha"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="v2-bot-status-bot_alpha"]').text()).toBe('已停用')
    expect(wrapper.get('[data-testid="v2-bot-version-bot_alpha"]').text()).toBe('v2')
    await wrapper.get('[data-testid="v2-bot-more-bot_alpha"]').trigger('click')
    await wrapper.get('[data-testid="v2-bot-toggle-bot_alpha"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="v2-bot-status-bot_alpha"]').text()).toBe('已启用')

    // 4) Host secret/rotate 一次性明文展示（位于 Host ··· 溢出菜单内），卸载即清不再回显
    await wrapper.get('[data-testid="v2-host-more-h_alpha"]').trigger('click')
    await wrapper.get('[data-testid="v2-host-rotate-h_alpha"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="v2-host-secret-value"]').text()).toBe('sec_rotated_once_999')

    // 5) 删除 Bot 二次确认（位于 Bot ··· 溢出菜单内）
    await wrapper.get('[data-testid="v2-bot-more-bot_alpha"]').trigger('click')
    await wrapper.get('[data-testid="v2-bot-delete-bot_alpha"]').trigger('click')
    expect(wrapper.find('[data-testid="v2-bot-delete-box-bot_alpha"]').exists()).toBe(true)
    await wrapper.get('[data-testid="v2-bot-delete-confirm-bot_alpha"]').trigger('click')
    await flushPromises()
    expect(botStore.bots).toHaveLength(0)
    expect(wrapper.find('[data-testid="v2-bot-empty"]').exists()).toBe(true)

    wrapper.unmount()
    expect(botStore.lastIssuedHostSecret).toBeNull()
  })

  it('supports owner online read-only execution history pagination (/sessions & /turns), 503 HOST_OFFLINE/504/403 states, zero disk persistence & instant clear on switch', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const botStore = useV2BotStore()
    sessionStore.bindPlatform(platform)

    let historyMode: 'ok' | '503' | '504' | '403' = 'ok'
    const requestedPaths: Array<{ path: string; query?: Record<string, string | number | boolean | undefined> }> = []

    const storageSetMetaSpy = vi.spyOn(platform.storage, 'setMeta')
    const storageUpsertMsgsSpy = vi.spyOn(platform.storage, 'upsertMessages')
    const localStorageSetSpy = vi.spyOn(Storage.prototype, 'setItem')

    platform.mockControls!.setHttpHandler((req) => {
      requestedPaths.push({ path: req.path, query: req.query })
      if (req.method === 'GET' && req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/blocks') return { items: [] }
      if (req.method === 'GET' && req.path === '/api/v2/hosts') return { items: [makeHost()] }
      if (req.method === 'GET' && req.path === '/api/v2/bots') {
        return {
          items: [
            {
              botId: 'bot_owner_1',
              hostId: 'h_alpha',
              displayName: '主人助手',
              avatarUrl: null,
              persona: null,
              frameworkId: 'codex',
              modelId: 'gpt-5',
              reasoningEffort: null,
              configVersion: '1',
              contextGeneration: '1',
              enabled: true
            }
          ]
        }
      }
      if (req.method === 'GET' && req.path === '/api/v2/bots/bot_owner_1/history/sessions') {
        if (historyMode === '503') throw new V2HttpError(503, 'HOST_OFFLINE', 'Host 离线', 'req_503')
        if (historyMode === '504') throw new V2HttpError(504, 'HISTORY_QUERY_TIMEOUT', '查询超时', 'req_504')
        if (historyMode === '403') throw new V2HttpError(403, 'FORBIDDEN', '非主人无权', 'req_403')
        if (!req.query?.cursor) {
          return { items: [{ roomKey: 'rk_1', roomId: 'grp_1' }], nextCursor: 'cur_s_2' }
        }
        return { items: [{ roomKey: 'rk_2', roomId: 'grp_2' }], nextCursor: null }
      }
      if (req.method === 'GET' && req.path === '/api/v2/bots/bot_owner_1/history/turns') {
        if (!req.query?.cursor) {
          return {
            items: [
              {
                runId: 'run_h1',
                state: 'COMPLETED',
                at: '2026-12-13T07:00:00.000Z',
                inChatWindow: false,
                text: '[REDACTED]'
              }
            ],
            nextCursor: 'cur_r_2'
          }
        }
        return {
          items: [{ runId: 'run_h2', state: 'NO_REPLY', at: '2026-12-13T07:05:00.000Z', inChatWindow: true }],
          nextCursor: null
        }
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    storageSetMetaSpy.mockClear()
    storageUpsertMsgsSpy.mockClear()
    localStorageSetSpy.mockClear()

    const wrapper = mount(V2BotManagementPanel)
    await flushPromises()

    await wrapper.get('[data-testid="v2-bot-history-bot_owner_1"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="v2-bot-history-session-rk_1"]').exists()).toBe(true)
    await wrapper.get('[data-testid="v2-bot-history-sessions-more"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="v2-bot-history-session-rk_2"]').exists()).toBe(true)

    await wrapper.get('[data-testid="v2-bot-history-session-rk_1"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="v2-bot-history-turn-0"]').text()).toContain('run_h1')
    expect(wrapper.get('[data-testid="v2-bot-history-turn-0"]').text()).toContain('已超出聊天室窗口')
    await wrapper.get('[data-testid="v2-bot-history-turns-more"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="v2-bot-history-turn-1"]').text()).toContain('run_h2')

    expect(
      requestedPaths.some(
        (r) =>
          r.path === '/api/v2/bots/bot_owner_1/history/turns' && r.query?.roomKey === 'rk_1' && r.query?.limit === 30
      )
    ).toBe(true)

    expect(storageSetMetaSpy).not.toHaveBeenCalled()
    expect(storageUpsertMsgsSpy).not.toHaveBeenCalled()
    expect(localStorageSetSpy).not.toHaveBeenCalled()
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)

    historyMode = '503'
    await wrapper.get('[data-testid="v2-bot-history-sessions-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="v2-bot-history-sessions-error"]').text()).toContain('503')

    historyMode = '504'
    await wrapper.get('[data-testid="v2-bot-history-sessions-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="v2-bot-history-sessions-error"]').text()).toContain('504')

    historyMode = '403'
    await wrapper.get('[data-testid="v2-bot-history-sessions-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="v2-bot-history-sessions-error"]').text()).toContain('仅 Bot 主人')

    historyMode = 'ok'
    await botStore.loadHistorySessions('bot_owner_1', { reset: true })
    expect(botStore.historySessions).toHaveLength(1)

    await sessionStore.login({ username: 'bob', password: 'password123' })
    await flushPromises()
    expect(botStore.historyBotId).toBeNull()
    expect(botStore.historySessions).toEqual([])
    expect(botStore.historyTurns).toEqual([])
    expect(botStore.hosts).toEqual([])
    expect(botStore.bots).toEqual([])

    wrapper.unmount()
  })

  it('covers all task states, monotonic convergence across status/refresh/WS, trimmed reply hint & zero bubbles for FAILED/CANCELLED/NO_REPLY', async () => {
    const baseMs = Date.parse('2026-12-13T08:00:00.000Z')
    expect(describeBotTaskState(makeTaskEntry({ state: 'OFFLINE' }), baseMs).label).toContain('离线')
    expect(describeBotTaskState(makeTaskEntry({ state: 'ROUTE_UNCERTAIN' }), baseMs).label).toContain('路由不确定')
    expect(
      describeBotTaskState(makeTaskEntry({ state: 'PENDING_HANDOVER', firstSeenAtMs: baseMs }), baseMs + 1000).label
    ).toContain('交接中')
    expect(
      describeBotTaskState(
        makeTaskEntry({ state: 'PENDING_HANDOVER', firstSeenAtMs: baseMs }),
        baseMs + HANDOVER_UNCONFIRMED_MS + 100
      ).label
    ).toContain('5s 未确认')
    expect(describeBotTaskState(makeTaskEntry({ state: 'DELIVERY_EXPIRED' }), baseMs).label).toContain('60s 交接超时')
    expect(describeBotTaskState(makeTaskEntry({ state: 'QUEUED' }), baseMs).label).toBe('排队中')
    expect(describeBotTaskState(makeTaskEntry({ state: 'RUNNING' }), baseMs).label).toBe('运行中')
    expect(
      describeBotTaskState(makeTaskEntry({ state: 'RUNNING', awaitingConfirmation: true }), baseMs).label
    ).toContain('180s')
    expect(describeBotTaskState(makeTaskEntry({ state: 'UNKNOWN_AFTER_RESTART' }), baseMs).label).toContain(
      '重启待确认'
    )
    expect(describeBotTaskState(makeTaskEntry({ state: 'COMPLETED' }), baseMs).label).toBe('已完成')
    expect(describeBotTaskState(makeTaskEntry({ state: 'NO_REPLY' }), baseMs).label).toBe('无回复')
    expect(
      describeBotTaskState(
        makeTaskEntry({ state: 'FAILED', failureCode: 'TOOL_ERR', failureSummary: 'timeout' }),
        baseMs
      )
    ).toMatchObject({ label: '执行失败', detail: 'TOOL_ERR: timeout' })
    expect(describeBotTaskState(makeTaskEntry({ state: 'CANCELLED' }), baseMs).label).toBe('已取消')
    expect(describeBotTaskState(makeTaskEntry({ state: 'REJECTED_PERMISSION' }), baseMs).label).toBe('权限已变更')

    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const chatStore = useV2ChatStore()
    const botStore = useV2BotStore()
    sessionStore.bindPlatform(platform)

    let resolveSlowRefresh!: (val: unknown) => void
    const slowRefreshPromise = new Promise((resolve) => {
      resolveSlowRefresh = resolve
    })

    const room = makeRoomSummary({ roomId: 'grp_conv', memberEpoch: '1' })
    const triggerMsg: ServerMessageDto = {
      messageId: 'm_trig',
      seq: '1',
      senderId: 'usr_alice_01',
      senderType: 'HUMAN',
      kind: 'TEXT',
      body: { text: '@bots run' },
      mentions: ['bot_1', 'bot_2', 'bot_3', 'bot_4'],
      inReplyTo: null,
      committedAt: '2026-12-13T08:00:00.000Z'
    }

    platform.mockControls!.setHttpHandler((req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') return { items: [room], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/blocks') return { items: [] }
      if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_conv/members') {
        return { roomId: 'grp_conv', membershipVersion: '1', items: [], nextCursor: null }
      }
      if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_conv/messages') {
        return {
          roomId: 'grp_conv',
          memberEpoch: '1',
          membershipVersion: '1',
          roomLastSeq: '1',
          readSeq: '1',
          messages: [triggerMsg],
          activeRuns: [{ messageId: 'm_trig', targetBotId: 'bot_1', state: 'BUSY' }],
          hasMore: false
        }
      }
      if (req.method === 'POST' && req.path === '/api/v2/rooms/grp_conv/bot-tasks/status') {
        return {
          items: [
            {
              deliveryId: 'd_1',
              messageId: 'm_trig',
              targetBotId: 'bot_1',
              state: 'RUNNING',
              version: '2',
              runId: 'run_1'
            },
            {
              deliveryId: 'd_2',
              messageId: 'm_trig',
              targetBotId: 'bot_2',
              state: 'RUNNING',
              version: '2',
              runId: 'run_2'
            },
            {
              deliveryId: 'd_3',
              messageId: 'm_trig',
              targetBotId: 'bot_3',
              state: 'RUNNING',
              version: '2',
              runId: 'run_3'
            },
            {
              deliveryId: 'd_4',
              messageId: 'm_trig',
              targetBotId: 'bot_4',
              state: 'RUNNING',
              version: '2',
              runId: 'run_4'
            }
          ] satisfies BotTaskViewDto[]
        }
      }
      if (req.method === 'POST' && req.path === '/api/v2/rooms/grp_conv/runs/run_1/refresh') {
        return slowRefreshPromise
      }
      if (req.method === 'POST' && req.path === '/api/v2/rooms/grp_conv/runs/run_2/refresh') {
        return {
          runId: 'run_2',
          state: 'FAILED',
          roomId: 'grp_conv',
          inReplyTo: 'm_trig',
          terminal: true,
          failureCode: 'RUNTIME_ERR',
          failureSummary: 'boom'
        }
      }
      if (req.method === 'POST' && req.path === '/api/v2/rooms/grp_conv/runs/run_3/refresh') {
        return {
          runId: 'run_3',
          state: 'COMPLETED',
          roomId: 'grp_conv',
          inReplyTo: 'm_trig',
          terminal: true,
          replyMessageId: 'm_trimmed_out',
          replySeq: '2'
        }
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    await chatStore.selectRoom('grp_conv')
    await flushPromises()

    const refresh1 = botStore.refreshTaskRun('grp_conv', 'run_1', { messageId: 'm_trig', targetBotId: 'bot_1' })
    platform.mockControls!.simulateIncomingFrame({
      v: 2,
      type: 'chat.task.updated',
      payload: {
        roomId: 'grp_conv',
        memberEpoch: '1',
        messageId: 'm_trig',
        task: {
          deliveryId: 'd_1',
          messageId: 'm_trig',
          targetBotId: 'bot_1',
          state: 'COMPLETED',
          version: '5',
          runId: 'run_1',
          replyMessageId: 'm_reply_1'
        }
      }
    })
    resolveSlowRefresh({
      runId: 'run_1',
      state: 'RUNNING',
      roomId: 'grp_conv',
      inReplyTo: 'm_trig',
      terminal: false
    })
    await refresh1
    expect(botStore.tasksByRoom.grp_conv['m_trig::bot_1'].state).toBe('COMPLETED')

    platform.mockControls!.simulateIncomingFrame({
      v: 2,
      type: 'chat.task.updated',
      payload: {
        roomId: 'grp_conv',
        memberEpoch: '1',
        messageId: 'm_trig',
        task: {
          deliveryId: 'd_1',
          messageId: 'm_trig',
          targetBotId: 'bot_1',
          state: 'QUEUED',
          version: '1',
          runId: 'run_1'
        }
      }
    })
    expect(botStore.tasksByRoom.grp_conv['m_trig::bot_1'].state).toBe('COMPLETED')

    const msgsBefore = (chatStore.messagesByRoom.grp_conv ?? []).length
    await botStore.refreshTaskRun('grp_conv', 'run_2', { messageId: 'm_trig', targetBotId: 'bot_2' })
    platform.mockControls!.simulateIncomingFrame({
      v: 2,
      type: 'chat.task.updated',
      payload: {
        roomId: 'grp_conv',
        memberEpoch: '1',
        messageId: 'm_trig',
        task: {
          deliveryId: 'd_4',
          messageId: 'm_trig',
          targetBotId: 'bot_4',
          state: 'CANCELLED',
          version: '4',
          runId: 'run_4'
        }
      }
    })
    platform.mockControls!.simulateIncomingFrame({
      v: 2,
      type: 'chat.task.updated',
      payload: {
        roomId: 'grp_conv',
        memberEpoch: '1',
        messageId: 'm_trig',
        task: {
          deliveryId: 'd_5',
          messageId: 'm_trig',
          targetBotId: 'bot_5',
          state: 'NO_REPLY',
          version: '2',
          runId: 'run_5'
        }
      }
    })
    expect(botStore.tasksByRoom.grp_conv['m_trig::bot_2'].state).toBe('FAILED')
    expect(botStore.tasksByRoom.grp_conv['m_trig::bot_4'].state).toBe('CANCELLED')
    expect(botStore.tasksByRoom.grp_conv['m_trig::bot_5'].state).toBe('NO_REPLY')
    expect((chatStore.messagesByRoom.grp_conv ?? []).length).toBe(msgsBefore)

    const triggerWrapper = mount(V2ChatPane, {
      props: {
        room: makeRoomView({ roomId: 'grp_conv' }),
        timeline: [makeTimelineItem({ messageId: 'm_trig', isSelf: true })],
        hasMore: false,
        loadingHistory: false,
        currentUserId: 'usr_alice_01',
        tasksByMessageId: {
          m_trig: [
            makeTaskEntry({
              roomId: 'grp_conv',
              messageId: 'm_trig',
              targetBotId: 'bot_1',
              state: 'UNKNOWN_AFTER_RESTART',
              runId: 'run_1'
            }),
            makeTaskEntry({
              roomId: 'grp_conv',
              messageId: 'm_trig',
              targetBotId: 'bot_2',
              state: 'FAILED',
              runId: 'run_2',
              failureCode: 'RUNTIME_ERR',
              failureSummary: 'boom'
            })
          ]
        }
      }
    })
    expect(triggerWrapper.get('[data-testid="v2-task-state-m_trig-bot_1"]').text()).toContain('重启待确认')
    expect(triggerWrapper.get('[data-testid="v2-task-state-m_trig-bot_2"]').text()).toBe('执行失败')
    expect(triggerWrapper.find('[data-testid="v2-task-refresh-m_trig-bot_2"]').exists()).toBe(false)
    await triggerWrapper.get('[data-testid="v2-task-refresh-m_trig-bot_1"]').trigger('click')
    expect(triggerWrapper.emitted('refresh-task')?.[0]?.[0]).toEqual({
      roomId: 'grp_conv',
      runId: 'run_1',
      messageId: 'm_trig',
      targetBotId: 'bot_1'
    })
    triggerWrapper.unmount()

    await botStore.refreshTaskRun('grp_conv', 'run_3', { messageId: 'm_trig', targetBotId: 'bot_3' })
    expect(botStore.tasksByRoom.grp_conv['m_trig::bot_3'].state).toBe('COMPLETED')
    expect(botStore.tasksByRoom.grp_conv['m_trig::bot_3'].refreshNotice).toContain('该回复已发布')
  })

  it('hydrates group busy indicator from activeRuns + chat.run.status BUSY/DONE with zero runId/deliveryId leak', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const chatStore = useV2ChatStore()
    const botStore = useV2BotStore()
    sessionStore.bindPlatform(platform)

    const room = makeRoomSummary({ roomId: 'grp_busy', memberEpoch: '1' })
    const members: RoomMemberDto[] = [
      {
        userId: 'bot_1',
        role: 'BOT',
        memberEpoch: '1',
        nicknameInRoom: null,
        user: { id: 'bot_1', username: 'bot_1', displayName: '小爪助手', avatarUrl: null, accountType: 'BOT' }
      }
    ]

    platform.mockControls!.setHttpHandler((req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') return { items: [room], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/blocks') return { items: [] }
      if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_busy/members') {
        return { roomId: 'grp_busy', membershipVersion: '1', items: members, nextCursor: null }
      }
      if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_busy/messages') {
        return {
          roomId: 'grp_busy',
          memberEpoch: '1',
          membershipVersion: '1',
          roomLastSeq: '1',
          readSeq: '1',
          messages: [
            {
              messageId: 'm_other',
              seq: '1',
              senderId: 'usr_bob_02',
              senderType: 'HUMAN',
              kind: 'TEXT',
              body: { text: '@bot help' },
              mentions: ['bot_1'],
              inReplyTo: null,
              committedAt: '2026-12-13T08:00:00.000Z'
            }
          ],
          activeRuns: [{ messageId: 'm_other', targetBotId: 'bot_1', state: 'BUSY' }],
          hasMore: false
        }
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    await chatStore.selectRoom('grp_busy')
    await flushPromises()

    const busyEntries = botStore.getBusyRunsForRoom('grp_busy')
    expect(busyEntries).toHaveLength(1)
    expect('runId' in busyEntries[0]).toBe(false)
    expect('deliveryId' in busyEntries[0]).toBe(false)

    const wrapper = mount(V2ChatPane, {
      props: {
        room: makeRoomView({ roomId: 'grp_busy' }),
        timeline: [makeTimelineItem({ messageId: 'm_other', senderId: 'usr_bob_02', isSelf: false })],
        hasMore: false,
        loadingHistory: false,
        members,
        currentUserId: 'usr_alice_01',
        busyRuns: busyEntries,
        tasksByMessageId: {
          m_other: [
            makeTaskEntry({
              roomId: 'grp_busy',
              messageId: 'm_other',
              runId: 'run_secret_999',
              deliveryId: 'd_secret_888'
            })
          ]
        }
      }
    })

    const banner = wrapper.get('[data-testid="v2-room-busy-banner"]')
    expect(banner.text()).toContain('小爪助手 处理中…')
    expect(banner.html()).not.toContain('run_secret_999')
    expect(banner.html()).not.toContain('d_secret_888')
    expect(wrapper.find('[data-testid="v2-task-refresh-m_other-bot_1"]').exists()).toBe(false)

    platform.mockControls!.simulateIncomingFrame({
      v: 2,
      type: 'chat.run.status',
      payload: {
        roomId: 'grp_busy',
        memberEpoch: '1',
        messageId: 'm_other',
        targetBotId: 'bot_1',
        state: 'DONE',
        version: '3'
      }
    })
    expect(botStore.getBusyRunsForRoom('grp_busy')).toHaveLength(0)

    platform.mockControls!.simulateIncomingFrame({
      v: 2,
      type: 'chat.run.status',
      payload: {
        roomId: 'grp_busy',
        memberEpoch: '1',
        messageId: 'm_other',
        targetBotId: 'bot_1',
        state: 'BUSY',
        version: '2'
      }
    })
    expect(botStore.getBusyRunsForRoom('grp_busy')).toHaveLength(0)

    wrapper.unmount()
  })

  it('safely renders BOT inline Markdown via DOMPurify, blocks XSS vectors & handles ~256 KiB text while keeping human text plain', () => {
    const malicious = [
      '# 标题 **加粗** *斜体* `code`',
      '',
      '<script>window.__xss=1</script>',
      '<img src="x" onerror="window.__xss=2" />',
      '<iframe src="https://evil.example"></iframe>',
      '<svg onload="alert(1)"></svg>',
      '[bad-js](javascript:alert(1))',
      '[bad-data](data:text/html,<script>alert(1)</script>)',
      '[good-link](https://example.com/docs)',
      '',
      '```ts',
      'const x = "<script>safe</script>"',
      '```'
    ].join('\n')

    const html = renderMarkdownToSafeHtml(malicious)
    expect(html).toContain('<h1>')
    expect(html).toContain('<strong>加粗</strong>')
    expect(html).toContain('<em>斜体</em>')
    expect(html).toContain('<code class="v2-md-inline-code">code</code>')
    expect(html).toContain('href="https://example.com/docs"')
    expect(html).toContain('rel="noopener noreferrer"')
    expect(html).not.toContain('<script')
    expect(html).not.toContain('<img')
    expect(html).not.toContain('<iframe')
    expect(html).not.toContain('<svg')
    expect(html).not.toContain('javascript:')
    expect(html).not.toContain('data:text/html')

    const parsed = document.createElement('div')
    parsed.innerHTML = html
    expect(parsed.querySelectorAll('script, img, iframe, svg, object, embed, style')).toHaveLength(0)
    for (const el of Array.from(parsed.querySelectorAll('*'))) {
      for (const attr of Array.from(el.attributes)) {
        expect(attr.name.toLowerCase().startsWith('on')).toBe(false)
      }
    }
    const anchors = Array.from(parsed.querySelectorAll('a'))
    expect(anchors).toHaveLength(1)
    expect(anchors[0].getAttribute('href')).toBe('https://example.com/docs')

    const nearMax = `${'A'.repeat(250_000)}\n**结尾**`
    const renderedNearMax = renderMarkdownToSafeHtml(nearMax)
    expect(renderedNearMax).toContain('<strong>结尾</strong>')

    const overMax = '中'.repeat(100_000)
    const renderedOverMax = renderMarkdownToSafeHtml(overMax)
    expect(new TextEncoder().encode(renderedOverMax).byteLength).toBeLessThanOrEqual(BOT_MAX_INLINE_TEXT_BYTES + 64)

    const wrapper = mount(V2ChatPane, {
      props: {
        room: makeRoomView(),
        timeline: [
          makeTimelineItem({
            key: 'msg:m_human',
            messageId: 'm_human',
            senderType: 'HUMAN',
            text: '**not-bold** <script>alert(1)</script>',
            body: { text: '**not-bold** <script>alert(1)</script>' }
          }),
          makeTimelineItem({
            key: 'msg:m_bot',
            messageId: 'm_bot',
            senderId: 'bot_1',
            senderType: 'BOT',
            isSelf: false,
            text: '**bot-bold** <img src=x onerror=alert(1)>',
            body: { text: '**bot-bold** <img src=x onerror=alert(1)>' }
          })
        ],
        hasMore: false,
        loadingHistory: false
      }
    })

    const humanBubble = wrapper.get('[data-testid="v2-msg-bubble-m_human"]')
    expect(humanBubble.find('[data-testid="v2-msg-bot-markdown-m_human"]').exists()).toBe(false)
    expect(humanBubble.text()).toContain('**not-bold**')
    expect(humanBubble.find('strong').exists()).toBe(false)

    const botMd = wrapper.get('[data-testid="v2-msg-bot-markdown-m_bot"]')
    expect(botMd.find('strong').text()).toBe('bot-bold')
    expect(botMd.find('img').exists()).toBe(false)
    expect(botMd.find('script').exists()).toBe(false)
    wrapper.unmount()
  })

  it('supports direct-chat trigger without @, group explicit @ trigger & clean 404 USER_NOT_FOUND rejection without ghost bubble', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const chatStore = useV2ChatStore()
    const contactsStore = useV2ContactsStore()
    const botStore = useV2BotStore()
    sessionStore.bindPlatform(platform)

    const directRoom = makeRoomSummary({
      roomId: 'dm_bot_1',
      roomType: 'DIRECT',
      peerUserId: 'bot_dm_1',
      name: '',
      ownerId: null
    })
    const groupRoom = makeRoomSummary({ roomId: 'grp_trig' })
    const sentPayloads: Array<{ path: string; body: unknown }> = []
    let botDisabled = false

    platform.mockControls!.setHttpHandler((req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') {
        return { items: [directRoom, groupRoom], nextCursor: null, botMode: 'ALL' }
      }
      if (req.method === 'POST' && req.path === '/api/v2/users/batch') {
        return {
          users: {
            bot_dm_1: {
              id: 'bot_dm_1',
              username: 'bot_dm_1',
              displayName: '私聊小爪',
              avatarUrl: null,
              accountType: 'BOT'
            }
          }
        }
      }
      if (req.method === 'GET' && req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/blocks') return { items: [] }
      if (req.method === 'POST' && req.path.endsWith('/messages')) {
        sentPayloads.push({ path: req.path, body: req.body })
        if (botDisabled) {
          throw new V2HttpError(404, 'USER_NOT_FOUND', 'bot 已停用或软删', 'req_404_u')
        }
        const body = req.body as { clientMessageId: string; body: { text: string }; mentions?: string[] }
        const target = req.path.includes('dm_bot_1') ? 'bot_dm_1' : (body.mentions?.[0] ?? 'bot_grp_1')
        return {
          receipt: {
            messageId: req.path.includes('dm_bot_1') ? 'm_dm_1' : 'm_grp_1',
            seq: '2',
            clientMessageId: body.clientMessageId,
            committedAt: '2026-12-13T08:01:00.000Z'
          },
          message: {
            messageId: req.path.includes('dm_bot_1') ? 'm_dm_1' : 'm_grp_1',
            seq: '2',
            senderId: 'usr_alice_01',
            senderType: 'HUMAN',
            kind: 'TEXT',
            body: body.body,
            mentions: body.mentions ?? [],
            inReplyTo: null,
            committedAt: '2026-12-13T08:01:00.000Z',
            clientMessageId: body.clientMessageId
          },
          deliveries: [
            {
              deliveryId: 'd_send_1',
              messageId: req.path.includes('dm_bot_1') ? 'm_dm_1' : 'm_grp_1',
              targetBotId: target,
              state: 'PENDING_HANDOVER',
              version: '1'
            }
          ]
        }
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    await flushPromises()
    expect(contactsStore.usersById.bot_dm_1?.accountType).toBe('BOT')

    await chatStore.sendTextMessage('dm_bot_1', '直接帮我总结一下')
    const dmReq = sentPayloads.find((p) => p.path === '/api/v2/rooms/dm_bot_1/messages')!
    expect('mentions' in (dmReq.body as Record<string, unknown>)).toBe(false)
    expect(botStore.tasksByRoom.dm_bot_1['m_dm_1::bot_dm_1']?.state).toBe('PENDING_HANDOVER')

    await chatStore.sendTextMessage('grp_trig', '请分析日志', { mentions: ['bot_grp_1'] })
    const grpReq = sentPayloads.find((p) => p.path === '/api/v2/rooms/grp_trig/messages')!
    expect((grpReq.body as { mentions?: string[] }).mentions).toEqual(['bot_grp_1'])
    expect(botStore.tasksByRoom.grp_trig['m_grp_1::bot_grp_1']?.state).toBe('PENDING_HANDOVER')

    botDisabled = true
    const taskCountBefore = Object.keys(botStore.tasksByRoom.dm_bot_1).length
    await expect(chatStore.sendTextMessage('dm_bot_1', '停用后发送')).rejects.toMatchObject({
      status: 404,
      code: 'USER_NOT_FOUND'
    })
    expect(chatStore.outboxByRoom.dm_bot_1 ?? []).toHaveLength(0)
    expect(await platform.storage.listOutboxItems('dm_bot_1', sessionStore.sessionEpoch)).toHaveLength(0)
    expect(Object.keys(botStore.tasksByRoom.dm_bot_1)).toHaveLength(taskCountBefore)
  })

  it('enforces T10 runtime revocation, kick eviction & higher-memberEpoch rejoin isolation for tasks, refresh, busy & history', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const chatStore = useV2ChatStore()
    const botStore = useV2BotStore()
    sessionStore.bindPlatform(platform)

    let roomsOnServer: RoomSummaryDto[] = [makeRoomSummary({ roomId: 'grp_t10', memberEpoch: '1' })]
    let resolveInFlightStatus!: (v: unknown) => void
    const inFlightStatusPromise = new Promise((r) => {
      resolveInFlightStatus = r
    })

    platform.mockControls!.setHttpHandler((req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') return { items: roomsOnServer, nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/blocks') return { items: [] }
      if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_t10/members') {
        return { roomId: 'grp_t10', membershipVersion: '1', items: [], nextCursor: null }
      }
      if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_t10/messages') {
        const currentEpoch = roomsOnServer[0]?.memberEpoch ?? '1'
        return {
          roomId: 'grp_t10',
          memberEpoch: currentEpoch,
          membershipVersion: '1',
          roomLastSeq: '5',
          readSeq: '5',
          messages: [],
          activeRuns: currentEpoch === '1' ? [{ messageId: 'm_old', targetBotId: 'bot_1', state: 'BUSY' }] : [],
          hasMore: false
        }
      }
      if (req.method === 'POST' && req.path === '/api/v2/rooms/grp_t10/bot-tasks/status') {
        return inFlightStatusPromise
      }
      if (req.method === 'POST' && req.path === '/api/v2/rooms/grp_t10/runs/run_revoked/refresh') {
        throw new V2HttpError(404, 'RUN_NOT_FOUND', '成员代次已失效', 'req_run_404')
      }
      if (req.method === 'GET' && req.path === '/api/v2/bots/bot_1/history/sessions') {
        return { items: [{ roomKey: 'rk_t10', roomId: 'grp_t10' }], nextCursor: null }
      }
      if (req.method === 'GET' && req.path === '/api/v2/bots/bot_1/history/turns') {
        return { items: [{ runId: 'run_old', state: 'COMPLETED', text: '[REDACTED]' }], nextCursor: null }
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    await chatStore.selectRoom('grp_t10')
    await flushPromises()

    botStore.handleTaskUpdatedFrame(
      {
        roomId: 'grp_t10',
        memberEpoch: '1',
        messageId: 'm_old',
        task: {
          deliveryId: 'd_old',
          messageId: 'm_old',
          targetBotId: 'bot_1',
          state: 'RUNNING',
          version: '2',
          runId: 'run_old'
        }
      },
      sessionStore.sessionEpoch
    )
    await botStore.loadHistorySessions('bot_1', { reset: true })
    await botStore.loadHistoryTurns('bot_1', 'rk_t10', { reset: true })
    expect(botStore.historyTurns).toHaveLength(1)
    expect(botStore.getBusyRunsForRoom('grp_t10')).toHaveLength(1)

    const oldStatusReq = botStore.syncRoomTaskStatuses('grp_t10', ['m_old'])

    roomsOnServer = []
    platform.mockControls!.simulateIncomingFrame({
      v: 2,
      type: 'rooms.changed',
      payload: { roomId: 'grp_t10', reason: 'MEMBER_REMOVED', membershipVersion: '2' }
    })
    await flushPromises()

    expect(botStore.tasksByRoom.grp_t10).toBeUndefined()
    expect(botStore.getBusyRunsForRoom('grp_t10')).toEqual([])
    expect(botStore.selectedHistoryRoomKey).toBeNull()
    expect(botStore.historyTurns).toEqual([])

    resolveInFlightStatus({
      items: [
        {
          deliveryId: 'd_old',
          messageId: 'm_old',
          targetBotId: 'bot_1',
          state: 'RUNNING',
          version: '3',
          runId: 'run_old'
        }
      ]
    })
    await oldStatusReq
    expect(botStore.tasksByRoom.grp_t10).toBeUndefined()

    platform.mockControls!.simulateIncomingFrame({
      v: 2,
      type: 'chat.task.updated',
      payload: {
        roomId: 'grp_t10',
        memberEpoch: '1',
        messageId: 'm_old',
        task: {
          deliveryId: 'd_old',
          messageId: 'm_old',
          targetBotId: 'bot_1',
          state: 'COMPLETED',
          version: '9',
          runId: 'run_old'
        }
      }
    })
    platform.mockControls!.simulateIncomingFrame({
      v: 2,
      type: 'chat.run.status',
      payload: {
        roomId: 'grp_t10',
        memberEpoch: '1',
        messageId: 'm_old',
        targetBotId: 'bot_1',
        state: 'BUSY',
        version: '9'
      }
    })
    expect(botStore.tasksByRoom.grp_t10).toBeUndefined()
    expect(botStore.getBusyRunsForRoom('grp_t10')).toEqual([])

    roomsOnServer = [makeRoomSummary({ roomId: 'grp_t10', memberEpoch: '2', membershipVersion: '3' })]
    await chatStore.syncRooms()
    platform.mockControls!.setHttpHandler((req) => {
      if (req.method === 'POST' && req.path === '/api/v2/rooms/grp_t10/runs/run_revoked/refresh') {
        throw new V2HttpError(404, 'RUN_NOT_FOUND', '成员代次已失效', 'req_run_404')
      }
      if (req.method === 'POST' && req.path === '/api/v2/rooms/grp_t10/bot-tasks/status') {
        return { items: [] }
      }
      return {}
    })
    platform.mockControls!.simulateIncomingFrame({
      v: 2,
      type: 'chat.task.updated',
      payload: {
        roomId: 'grp_t10',
        memberEpoch: '2',
        messageId: 'm_new',
        task: {
          deliveryId: 'd_new',
          messageId: 'm_new',
          targetBotId: 'bot_1',
          state: 'RUNNING',
          version: '1',
          runId: 'run_revoked'
        }
      }
    })
    expect(botStore.tasksByRoom.grp_t10['m_new::bot_1']?.state).toBe('RUNNING')

    await expect(
      botStore.refreshTaskRun('grp_t10', 'run_revoked', { messageId: 'm_new', targetBotId: 'bot_1' })
    ).rejects.toMatchObject({ status: 404, code: 'RUN_NOT_FOUND' })
    expect(botStore.tasksByRoom.grp_t10).toBeUndefined()
    expect(botStore.getBusyRunsForRoom('grp_t10')).toEqual([])
    expect(chatStore.roomsById.grp_t10).toBeDefined()

    platform.mockControls!.setHttpHandler((req) => {
      if (req.method === 'POST' && req.path === '/api/v2/rooms/grp_t10/bot-tasks/status') {
        throw new V2HttpError(404, 'ROOM_FORBIDDEN', '无权访问房间', 'req_404_rf')
      }
      return {}
    })
    await botStore.syncRoomTaskStatuses('grp_t10', ['m_new'])
    expect(chatStore.roomsById.grp_t10).toBeUndefined()
    expect(botStore.tasksByRoom.grp_t10).toBeUndefined()
  })

  it('discards in-flight Bot history & list callbacks from stale sessionEpoch on T01 account switch', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const botStore = useV2BotStore()
    sessionStore.bindPlatform(platform)

    let resolveAliceBots!: (v: unknown) => void
    const aliceBotsPromise = new Promise((r) => {
      resolveAliceBots = r
    })
    let callCount = 0

    platform.mockControls!.setHttpHandler((req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/blocks') return { items: [] }
      if (req.method === 'GET' && req.path === '/api/v2/bots') {
        callCount += 1
        if (callCount === 1) return aliceBotsPromise
        return {
          items: [
            {
              botId: 'bot_bob_only',
              hostId: 'h_bob',
              displayName: 'Bob Bot',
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
        }
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    const pendingAlice = botStore.loadBots()

    await sessionStore.login({ username: 'bob', password: 'password123' })
    resolveAliceBots({
      items: [
        {
          botId: 'bot_alice_stale',
          hostId: 'h_alice',
          displayName: 'Alice Stale',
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
    })
    await pendingAlice
    expect(botStore.bots).toEqual([])

    await botStore.loadBots()
    expect(botStore.bots.map((b) => b.botId)).toEqual(['bot_bob_only'])
  })

  it('mounts BotManagementPanel on desktop and mobile two-tier Host/Bot management inside single main V2ShellView window without opening any extra Tauri window', async () => {
    for (const runtimePlatform of ['tauri-windows', 'web'] as const) {
      setActivePinia(createPinia())
      resetV2CoreContextForTest()

      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform })
      const sessionStore = useV2SessionStore()
      sessionStore.bindPlatform(platform)
      platform.mockControls!.setHttpHandler((req) => {
        if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/blocks') return { items: [] }
        if (req.path === '/api/v2/hosts') return { items: [] }
        if (req.path === '/api/v2/bots') return { items: [] }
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

      if (runtimePlatform === 'tauri-windows') {
        await wrapper.get('[data-testid="v2-nav-bot"]').trigger('click')
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-bot-panel"]').exists()).toBe(true)
        expect(wrapper.get('[data-testid="v2-bot-panel"]').attributes('data-layout-mode')).toBe('desktop')
      } else {
        await wrapper.get('[data-testid="v2-tab-bot"]').trigger('click')
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-mobile-bot-placeholder"]').exists()).toBe(false)
        expect(wrapper.find('[data-testid="v2-bot-panel"]').exists()).toBe(true)
        expect(wrapper.get('[data-testid="v2-bot-panel"]').attributes('data-layout-mode')).toBe('mobile')
        expect(wrapper.find('[data-testid="v2-mobile-host-stage"]').exists()).toBe(true)
        expect(wrapper.find('[data-testid="v2-mobile-bot-stage"]').exists()).toBe(false)
      }
      expect(platform.mockControls!.getWindowEvents()).toEqual([])
      wrapper.unmount()
    }
  })
})
