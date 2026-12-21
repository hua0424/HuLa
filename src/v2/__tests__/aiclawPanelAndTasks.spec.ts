import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import V2AiclawPanel from '@/v2/components/V2AiclawPanel.vue'
import V2ChatPane from '@/v2/components/V2ChatPane.vue'
import { resetV2CoreContextForTest } from '@/v2/core/context'
import { AICLAW_MAX_INLINE_TEXT_BYTES, renderSafeAiclawMarkdown } from '@/v2/core/markdown'
import {
  describeAiclawTaskState,
  HANDOVER_UNCONFIRMED_MS,
  useV2AiclawStore,
  type V2AiclawTaskEntry
} from '@/v2/core/stores/aiclaw'
import { useV2ChatStore } from '@/v2/core/stores/chat'
import { useV2ContactsStore } from '@/v2/core/stores/contacts'
import { useV2SessionStore } from '@/v2/core/stores/session'
import {
  type AiclawInstanceDto,
  type AiclawTaskViewDto,
  buildCreateAiclawInstancePayload,
  buildPatchAiclawInstancePayload,
  type RoomMemberDto,
  type RoomSummaryDto,
  type ServerMessageDto,
  type V2RoomView,
  type V2TimelineItem
} from '@/v2/core/types'
import { createPlatformContainer } from '@/v2/platform'
import { V2HttpError } from '@/v2/platform/contracts/http'
import V2ShellView from '@/v2/views/V2ShellView.vue'

function makeRoomSummary(overrides: Partial<RoomSummaryDto> = {}): RoomSummaryDto {
  return {
    roomId: 'grp_aiclaw',
    roomType: 'GROUP',
    peerUserId: null,
    name: 'Aiclaw 群聊',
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
    roomId: 'grp_aiclaw',
    roomType: 'GROUP',
    name: 'Aiclaw 群聊',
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
    displayName: 'Aiclaw 群聊',
    displayAvatarUrl: null,
    previewText: '',
    unreadCount: 0,
    ...overrides
  }
}

function makeTaskEntry(overrides: Partial<V2AiclawTaskEntry> = {}): V2AiclawTaskEntry {
  return {
    deliveryId: 'd_1',
    messageId: 'm_1',
    targetAiclawId: 'ac_bot_1',
    state: 'RUNNING',
    version: '2',
    runId: 'run_1',
    lastHeartbeatAt: '2026-12-13T08:00:00.000Z',
    awaitingConfirmation: false,
    replyMessageId: null,
    failureCode: null,
    failureSummary: null,
    handoverDeadline: null,
    roomId: 'grp_aiclaw',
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
    roomId: 'grp_aiclaw',
    messageId: 'm_1',
    clientMessageId: '11111111-2222-4333-8444-555555555555',
    seq: '1',
    senderId: 'usr_alice_01',
    senderType: 'HUMAN',
    kind: 'TEXT',
    body: { text: '你好' },
    text: '你好',
    mentions: ['ac_bot_1'],
    inReplyTo: null,
    committedAt: '2026-12-13T08:00:00.000Z',
    createdAtMs: Date.parse('2026-12-13T08:00:00.000Z'),
    isSelf: true,
    status: 'SENT',
    errorCode: null,
    ...overrides
  }
}

describe('v2 #545 AiclawPanel, Task Status, Group Busy, Manual Refresh & Safe Markdown', () => {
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

  it('validates Aiclaw instance create/patch payload builders strictly', () => {
    expect(
      buildCreateAiclawInstancePayload({ displayName: '  代码助手  ', persona: '严谨简洁', enabled: true })
    ).toEqual({
      displayName: '代码助手',
      persona: '严谨简洁',
      enabled: true
    })
    expect(() => buildCreateAiclawInstancePayload({ displayName: '   ' })).toThrow()
    expect(() => buildCreateAiclawInstancePayload({ displayName: '助手', avatarUrl: '' })).toThrow()
    expect(() =>
      buildCreateAiclawInstancePayload({ displayName: '助手', avatarUrl: 'https://evil.example/a.png' })
    ).toThrow()
    expect(
      buildCreateAiclawInstancePayload({ displayName: '助手', avatarUrl: '/api/v2/assets/avatars/ac1.png' })
    ).toEqual({
      displayName: '助手',
      avatarUrl: '/api/v2/assets/avatars/ac1.png'
    })

    expect(buildPatchAiclawInstancePayload({ avatarUrl: null })).toEqual({ avatarUrl: null })
    expect(buildPatchAiclawInstancePayload({ displayName: '新名字', persona: '新人设' })).toEqual({
      displayName: '新名字',
      persona: '新人设'
    })
    expect(() => buildPatchAiclawInstancePayload({ avatarUrl: '' })).toThrow()
    expect(() => buildPatchAiclawInstancePayload({})).toThrow()
  })

  it('supports AiclawPanel CRUD, avatar upload/clear, persona configVersion sync, toggle, rotate-secret & delete confirmation', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'tauri-windows' })
    const sessionStore = useV2SessionStore()
    const aiclawStore = useV2AiclawStore()
    sessionStore.bindPlatform(platform)

    const instancesDb = new Map<string, AiclawInstanceDto>()
    const recorded: Array<{ method: string; path: string; body: unknown }> = []

    platform.mockControls!.setHttpHandler((req) => {
      recorded.push({ method: req.method, path: req.path, body: req.body })
      if (req.method === 'GET' && req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/blocks') return { items: [] }

      if (req.method === 'GET' && req.path === '/api/v2/aiclaw/instances') {
        return { items: Array.from(instancesDb.values()) }
      }
      if (req.method === 'POST' && req.path === '/api/v2/aiclaw/instances') {
        const body = req.body as { displayName: string; avatarUrl?: string | null; persona?: string; enabled?: boolean }
        const created: AiclawInstanceDto = {
          aiclawId: 'ac_alpha',
          displayName: body.displayName,
          avatarUrl: body.avatarUrl ?? null,
          persona: body.persona ?? null,
          configVersion: '1',
          enabled: body.enabled ?? true
        }
        instancesDb.set(created.aiclawId, created)
        return { ...created, instanceSecret: 'sec_initial_once_123' }
      }
      if (req.method === 'PATCH' && req.path === '/api/v2/aiclaw/instances/ac_alpha') {
        const prev = instancesDb.get('ac_alpha')!
        const body = req.body as {
          displayName?: string
          avatarUrl?: string | null
          persona?: string
          enabled?: boolean
        }
        const profileChanged =
          (body.displayName !== undefined && body.displayName !== prev.displayName) ||
          (body.avatarUrl !== undefined && body.avatarUrl !== prev.avatarUrl) ||
          (body.persona !== undefined && body.persona !== prev.persona)
        const next: AiclawInstanceDto = {
          ...prev,
          displayName: body.displayName ?? prev.displayName,
          avatarUrl: body.avatarUrl === undefined ? prev.avatarUrl : body.avatarUrl,
          persona: body.persona === undefined ? prev.persona : body.persona,
          enabled: body.enabled === undefined ? prev.enabled : body.enabled,
          configVersion: profileChanged ? String(Number(prev.configVersion) + 1) : prev.configVersion
        }
        instancesDb.set(next.aiclawId, next)
        return next
      }
      if (req.method === 'POST' && req.path === '/api/v2/aiclaw/instances/ac_alpha/rotate-secret') {
        return { aiclawId: 'ac_alpha', instanceSecret: 'sec_rotated_once_999' }
      }
      if (req.method === 'DELETE' && req.path === '/api/v2/aiclaw/instances/ac_alpha') {
        instancesDb.delete('ac_alpha')
        return undefined
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })

    const wrapper = mount(V2AiclawPanel)
    await flushPromises()
    expect(wrapper.find('[data-testid="v2-aiclaw-empty"]').exists()).toBe(true)

    // 1) 新建实例（含持久头像上传与人设）-> 展示一次性密钥
    platform.mockControls!.queuePickedFiles([
      { id: 'pick_1', name: 'bot.png', mimeType: 'image/png', byteSize: 512, nativePath: 'C:/tmp/bot.png' }
    ])
    await wrapper.get('[data-testid="v2-aiclaw-open-create"]').trigger('click')
    await wrapper.get('[data-testid="v2-aiclaw-form-name"]').setValue('研发助手')
    await wrapper.get('[data-testid="v2-aiclaw-form-persona"]').setValue('只给简洁结论')
    await wrapper.get('[data-testid="v2-aiclaw-form-avatar-upload"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="v2-aiclaw-form"]').trigger('submit')
    await flushPromises()

    expect(wrapper.get('[data-testid="v2-aiclaw-name-ac_alpha"]').text()).toBe('研发助手')
    expect(wrapper.get('[data-testid="v2-aiclaw-version-ac_alpha"]').text()).toBe('v1')
    expect(wrapper.get('[data-testid="v2-aiclaw-secret-value"]').text()).toBe('sec_initial_once_123')
    await wrapper.get('[data-testid="v2-aiclaw-secret-dismiss"]').trigger('click')
    expect(wrapper.find('[data-testid="v2-aiclaw-secret-banner"]').exists()).toBe(false)

    // 2) 编辑改名、清头像、改人设 -> configVersion 递增到 v2
    await wrapper.get('[data-testid="v2-aiclaw-edit-ac_alpha"]').trigger('click')
    expect(wrapper.get('[data-testid="v2-aiclaw-form-config-version"]').text()).toContain('v1')
    await wrapper.get('[data-testid="v2-aiclaw-form-name"]').setValue('研发助手Pro')
    await wrapper.get('[data-testid="v2-aiclaw-form-persona"]').setValue('附带单元测试建议')
    await wrapper.get('[data-testid="v2-aiclaw-form-avatar-clear"]').trigger('click')
    await wrapper.get('[data-testid="v2-aiclaw-form"]').trigger('submit')
    await flushPromises()

    expect(wrapper.get('[data-testid="v2-aiclaw-name-ac_alpha"]').text()).toBe('研发助手Pro')
    expect(wrapper.get('[data-testid="v2-aiclaw-version-ac_alpha"]').text()).toBe('v2')
    const patchReq = recorded.find((r) => r.method === 'PATCH' && r.path === '/api/v2/aiclaw/instances/ac_alpha')
    expect(patchReq?.body).toMatchObject({ displayName: '研发助手Pro', persona: '附带单元测试建议', avatarUrl: null })

    // 3) 停用与重新启用（不递增 configVersion）
    await wrapper.get('[data-testid="v2-aiclaw-toggle-ac_alpha"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="v2-aiclaw-status-ac_alpha"]').text()).toBe('已停用')
    expect(wrapper.get('[data-testid="v2-aiclaw-version-ac_alpha"]').text()).toBe('v2')
    await wrapper.get('[data-testid="v2-aiclaw-toggle-ac_alpha"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="v2-aiclaw-status-ac_alpha"]').text()).toBe('已启用')

    // 4) rotate-secret 一次性明文展示，卸载即清不再回显
    await wrapper.get('[data-testid="v2-aiclaw-rotate-ac_alpha"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="v2-aiclaw-secret-value"]').text()).toBe('sec_rotated_once_999')

    // 5) 删除二次确认
    await wrapper.get('[data-testid="v2-aiclaw-delete-ac_alpha"]').trigger('click')
    expect(wrapper.find('[data-testid="v2-aiclaw-delete-box-ac_alpha"]').exists()).toBe(true)
    await wrapper.get('[data-testid="v2-aiclaw-delete-confirm-ac_alpha"]').trigger('click')
    await flushPromises()
    expect(aiclawStore.instances).toHaveLength(0)
    expect(wrapper.find('[data-testid="v2-aiclaw-empty"]').exists()).toBe(true)

    wrapper.unmount()
    expect(aiclawStore.lastIssuedSecret).toBeNull()
  })

  it('supports owner online read-only framework history pagination, 503/504/403 states, zero disk persistence & instant clear on switch', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const aiclawStore = useV2AiclawStore()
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
      if (req.method === 'GET' && req.path === '/api/v2/aiclaw/instances') {
        return {
          items: [
            {
              aiclawId: 'ac_owner_1',
              displayName: '主人助手',
              avatarUrl: null,
              persona: null,
              configVersion: '1',
              enabled: true
            }
          ]
        }
      }
      if (req.method === 'GET' && req.path === '/api/v2/aiclaw/ac_owner_1/history/sessions') {
        if (historyMode === '503') throw new V2HttpError(503, 'AICLAW_OFFLINE', '插件离线', 'req_503')
        if (historyMode === '504') throw new V2HttpError(504, 'HISTORY_QUERY_TIMEOUT', '查询超时', 'req_504')
        if (historyMode === '403') throw new V2HttpError(403, 'FORBIDDEN', '非主人无权', 'req_403')
        if (!req.query?.cursor) {
          return { items: [{ sessionRef: 'sess_ref_1', roomId: 'grp_1' }], nextCursor: 'cur_s_2' }
        }
        return { items: [{ sessionRef: 'sess_ref_2', roomId: 'grp_2' }], nextCursor: null }
      }
      if (req.method === 'GET' && req.path === '/api/v2/aiclaw/ac_owner_1/history/sessions/sess_ref_1/records') {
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

    const wrapper = mount(V2AiclawPanel)
    await flushPromises()

    // 正常分页读取会话列表与记录
    await wrapper.get('[data-testid="v2-aiclaw-history-ac_owner_1"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="v2-aiclaw-history-session-sess_ref_1"]').exists()).toBe(true)
    await wrapper.get('[data-testid="v2-aiclaw-history-sessions-more"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="v2-aiclaw-history-session-sess_ref_2"]').exists()).toBe(true)

    await wrapper.get('[data-testid="v2-aiclaw-history-session-sess_ref_1"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="v2-aiclaw-history-record-0"]').text()).toContain('run_h1')
    expect(wrapper.get('[data-testid="v2-aiclaw-history-record-0"]').text()).toContain('已超出聊天室窗口')
    await wrapper.get('[data-testid="v2-aiclaw-history-records-more"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="v2-aiclaw-history-record-1"]').text()).toContain('run_h2')

    // 精确核对契约路径
    expect(requestedPaths.some((r) => r.path === '/api/v2/aiclaw/ac_owner_1/history/sessions/sess_ref_1/records')).toBe(
      true
    )

    // 严格零落盘断言：未写入 SQLite/IDB storage 或 localStorage/sessionStorage
    expect(storageSetMetaSpy).not.toHaveBeenCalled()
    expect(storageUpsertMsgsSpy).not.toHaveBeenCalled()
    expect(localStorageSetSpy).not.toHaveBeenCalled()
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)

    // 503 离线提示
    historyMode = '503'
    await wrapper.get('[data-testid="v2-aiclaw-history-sessions-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="v2-aiclaw-history-sessions-error"]').text()).toContain('503')

    // 504 超时提示
    historyMode = '504'
    await wrapper.get('[data-testid="v2-aiclaw-history-sessions-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="v2-aiclaw-history-sessions-error"]').text()).toContain('504')

    // 403 非主人无权提示
    historyMode = '403'
    await wrapper.get('[data-testid="v2-aiclaw-history-sessions-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="v2-aiclaw-history-sessions-error"]').text()).toContain('仅实例主人')

    // T01 切号瞬清：切换到 bob 后内存历史与实例列表立即归零
    historyMode = 'ok'
    await aiclawStore.loadHistorySessions('ac_owner_1', { reset: true })
    expect(aiclawStore.historySessions).toHaveLength(1)

    await sessionStore.login({ username: 'bob', password: 'password123' })
    await flushPromises()
    expect(aiclawStore.historyAiclawId).toBeNull()
    expect(aiclawStore.historySessions).toEqual([])
    expect(aiclawStore.historyRecords).toEqual([])
    expect(aiclawStore.instances).toEqual([])

    wrapper.unmount()
  })

  it('covers all task states, monotonic convergence across status/refresh/WS, trimmed reply hint & zero bubbles for FAILED/CANCELLED/NO_REPLY', async () => {
    const baseMs = Date.parse('2026-12-13T08:00:00.000Z')
    expect(describeAiclawTaskState(makeTaskEntry({ state: 'OFFLINE' }), baseMs).label).toContain('离线')
    expect(describeAiclawTaskState(makeTaskEntry({ state: 'ROUTE_UNCERTAIN' }), baseMs).label).toContain('路由不确定')
    expect(
      describeAiclawTaskState(makeTaskEntry({ state: 'PENDING_HANDOVER', firstSeenAtMs: baseMs }), baseMs + 1000).label
    ).toContain('交接中')
    expect(
      describeAiclawTaskState(
        makeTaskEntry({ state: 'PENDING_HANDOVER', firstSeenAtMs: baseMs }),
        baseMs + HANDOVER_UNCONFIRMED_MS + 100
      ).label
    ).toContain('5s 未确认')
    expect(describeAiclawTaskState(makeTaskEntry({ state: 'DELIVERY_EXPIRED' }), baseMs).label).toContain(
      '60s 交接超时'
    )
    expect(describeAiclawTaskState(makeTaskEntry({ state: 'QUEUED' }), baseMs).label).toBe('排队中')
    expect(describeAiclawTaskState(makeTaskEntry({ state: 'RUNNING' }), baseMs).label).toBe('运行中')
    expect(
      describeAiclawTaskState(makeTaskEntry({ state: 'RUNNING', awaitingConfirmation: true }), baseMs).label
    ).toContain('180s')
    expect(describeAiclawTaskState(makeTaskEntry({ state: 'UNKNOWN_AFTER_RESTART' }), baseMs).label).toContain(
      '重启待确认'
    )
    expect(describeAiclawTaskState(makeTaskEntry({ state: 'COMPLETED' }), baseMs).label).toBe('已完成')
    expect(describeAiclawTaskState(makeTaskEntry({ state: 'NO_REPLY' }), baseMs).label).toBe('无回复')
    expect(
      describeAiclawTaskState(
        makeTaskEntry({ state: 'FAILED', failureCode: 'TOOL_ERR', failureSummary: 'timeout' }),
        baseMs
      )
    ).toMatchObject({ label: '执行失败', detail: 'TOOL_ERR: timeout' })
    expect(describeAiclawTaskState(makeTaskEntry({ state: 'CANCELLED' }), baseMs).label).toBe('已取消')
    expect(describeAiclawTaskState(makeTaskEntry({ state: 'REJECTED_PERMISSION' }), baseMs).label).toBe('权限已变更')

    // 并发收敛测试：status + refresh + WS chat.task.updated 乱序不回退终态，FAILED/CANCELLED/NO_REPLY 零气泡
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const chatStore = useV2ChatStore()
    const aiclawStore = useV2AiclawStore()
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
      mentions: ['ac_1', 'ac_2', 'ac_3', 'ac_4'],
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
          activeRuns: [{ messageId: 'm_trig', targetAiclawId: 'ac_1', state: 'BUSY' }],
          hasMore: false
        }
      }
      if (req.method === 'POST' && req.path === '/api/v2/rooms/grp_conv/aiclaw-tasks/status') {
        return {
          items: [
            {
              deliveryId: 'd_1',
              messageId: 'm_trig',
              targetAiclawId: 'ac_1',
              state: 'RUNNING',
              version: '2',
              runId: 'run_1'
            },
            {
              deliveryId: 'd_2',
              messageId: 'm_trig',
              targetAiclawId: 'ac_2',
              state: 'RUNNING',
              version: '2',
              runId: 'run_2'
            },
            {
              deliveryId: 'd_3',
              messageId: 'm_trig',
              targetAiclawId: 'ac_3',
              state: 'RUNNING',
              version: '2',
              runId: 'run_3'
            },
            {
              deliveryId: 'd_4',
              messageId: 'm_trig',
              targetAiclawId: 'ac_4',
              state: 'RUNNING',
              version: '2',
              runId: 'run_4'
            }
          ] satisfies AiclawTaskViewDto[]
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

    // 发起慢 refresh(run_1)，在途期间 WS 先把 ac_1 推到 COMPLETED 终态
    const refresh1 = aiclawStore.refreshTaskRun('grp_conv', 'run_1', { messageId: 'm_trig', targetAiclawId: 'ac_1' })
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
          targetAiclawId: 'ac_1',
          state: 'COMPLETED',
          version: '5',
          runId: 'run_1',
          replyMessageId: 'm_reply_1'
        }
      }
    })
    // 迟到的旧状态 refresh 返回 RUNNING：绝不能把 COMPLETED 回退为 RUNNING！
    resolveSlowRefresh({
      runId: 'run_1',
      state: 'RUNNING',
      roomId: 'grp_conv',
      inReplyTo: 'm_trig',
      terminal: false
    })
    await refresh1
    expect(aiclawStore.tasksByRoom.grp_conv['m_trig::ac_1'].state).toBe('COMPLETED')

    // 乱序低版本 WS 帧也不回退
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
          targetAiclawId: 'ac_1',
          state: 'QUEUED',
          version: '1',
          runId: 'run_1'
        }
      }
    })
    expect(aiclawStore.tasksByRoom.grp_conv['m_trig::ac_1'].state).toBe('COMPLETED')

    // FAILED / CANCELLED / NO_REPLY 终态绝不产生任何聊天室气泡
    const msgsBefore = (chatStore.messagesByRoom.grp_conv ?? []).length
    await aiclawStore.refreshTaskRun('grp_conv', 'run_2', { messageId: 'm_trig', targetAiclawId: 'ac_2' })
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
          targetAiclawId: 'ac_4',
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
          targetAiclawId: 'ac_5',
          state: 'NO_REPLY',
          version: '2',
          runId: 'run_5'
        }
      }
    })
    expect(aiclawStore.tasksByRoom.grp_conv['m_trig::ac_2'].state).toBe('FAILED')
    expect(aiclawStore.tasksByRoom.grp_conv['m_trig::ac_4'].state).toBe('CANCELLED')
    expect(aiclawStore.tasksByRoom.grp_conv['m_trig::ac_5'].state).toBe('NO_REPLY')
    expect((chatStore.messagesByRoom.grp_conv ?? []).length).toBe(msgsBefore)

    // 渲染 V2ChatPane：触发人（isSelf=true）可见任务状态条与手动刷新按钮，点击触发 refresh-task 事件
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
              targetAiclawId: 'ac_1',
              state: 'UNKNOWN_AFTER_RESTART',
              runId: 'run_1'
            }),
            makeTaskEntry({
              roomId: 'grp_conv',
              messageId: 'm_trig',
              targetAiclawId: 'ac_2',
              state: 'FAILED',
              runId: 'run_2',
              failureCode: 'RUNTIME_ERR',
              failureSummary: 'boom'
            })
          ]
        }
      }
    })
    expect(triggerWrapper.get('[data-testid="v2-task-state-m_trig-ac_1"]').text()).toContain('重启待确认')
    expect(triggerWrapper.get('[data-testid="v2-task-state-m_trig-ac_2"]').text()).toBe('执行失败')
    // 终态 FAILED 不显示手动刷新按钮，非终态 UNKNOWN_AFTER_RESTART 显示并触发事件
    expect(triggerWrapper.find('[data-testid="v2-task-refresh-m_trig-ac_2"]').exists()).toBe(false)
    await triggerWrapper.get('[data-testid="v2-task-refresh-m_trig-ac_1"]').trigger('click')
    expect(triggerWrapper.emitted('refresh-task')?.[0]?.[0]).toEqual({
      roomId: 'grp_conv',
      runId: 'run_1',
      messageId: 'm_trig',
      targetAiclawId: 'ac_1'
    })
    triggerWrapper.unmount()

    // V1 刷新边界：已 COMPLETED 但原回复被裁剪出窗时，给出清晰查看提示
    await aiclawStore.refreshTaskRun('grp_conv', 'run_3', { messageId: 'm_trig', targetAiclawId: 'ac_3' })
    expect(aiclawStore.tasksByRoom.grp_conv['m_trig::ac_3'].state).toBe('COMPLETED')
    expect(aiclawStore.tasksByRoom.grp_conv['m_trig::ac_3'].refreshNotice).toContain('该回复已发布')
  })

  it('hydrates group busy indicator from activeRuns + chat.run.status BUSY/DONE with zero runId/deliveryId leak', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const chatStore = useV2ChatStore()
    const aiclawStore = useV2AiclawStore()
    sessionStore.bindPlatform(platform)

    const room = makeRoomSummary({ roomId: 'grp_busy', memberEpoch: '1' })
    const members: RoomMemberDto[] = [
      {
        userId: 'ac_bot_1',
        role: 'MEMBER',
        memberEpoch: '1',
        nicknameInRoom: null,
        user: { id: 'ac_bot_1', username: 'ac_bot_1', displayName: '小爪助手', avatarUrl: null, accountType: 'AICLAW' }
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
              mentions: ['ac_bot_1'],
              inReplyTo: null,
              committedAt: '2026-12-13T08:00:00.000Z'
            }
          ],
          activeRuns: [{ messageId: 'm_other', targetAiclawId: 'ac_bot_1', state: 'BUSY' }],
          hasMore: false
        }
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    await chatStore.selectRoom('grp_busy')
    await flushPromises()

    const busyEntries = aiclawStore.getBusyRunsForRoom('grp_busy')
    expect(busyEntries).toHaveLength(1)
    expect('runId' in busyEntries[0]).toBe(false)
    expect('deliveryId' in busyEntries[0]).toBe(false)

    // 渲染 V2ChatPane：非触发人看群忙碌横幅，绝不暴露 runId / deliveryId，且不显示触发人刷新按钮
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
    // 非触发人（isSelf=false）绝不渲染手动刷新按钮
    expect(wrapper.find('[data-testid="v2-task-refresh-m_other-ac_bot_1"]').exists()).toBe(false)

    // WS chat.run.status DONE 清除忙碌态；低版本迟到 BUSY 不能复活
    platform.mockControls!.simulateIncomingFrame({
      v: 2,
      type: 'chat.run.status',
      payload: {
        roomId: 'grp_busy',
        memberEpoch: '1',
        messageId: 'm_other',
        targetAiclawId: 'ac_bot_1',
        state: 'DONE',
        version: '3'
      }
    })
    expect(aiclawStore.getBusyRunsForRoom('grp_busy')).toHaveLength(0)

    platform.mockControls!.simulateIncomingFrame({
      v: 2,
      type: 'chat.run.status',
      payload: {
        roomId: 'grp_busy',
        memberEpoch: '1',
        messageId: 'm_other',
        targetAiclawId: 'ac_bot_1',
        state: 'BUSY',
        version: '2'
      }
    })
    expect(aiclawStore.getBusyRunsForRoom('grp_busy')).toHaveLength(0)

    wrapper.unmount()
  })

  it('safely renders AICLAW inline Markdown via DOMPurify, blocks XSS vectors & handles ~256 KiB text while keeping human text plain', () => {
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

    const html = renderSafeAiclawMarkdown(malicious)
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

    // 近 256 KiB 文本边界与超限安全截断
    const nearMax = `${'A'.repeat(250_000)}\n**结尾**`
    const renderedNearMax = renderSafeAiclawMarkdown(nearMax)
    expect(renderedNearMax).toContain('<strong>结尾</strong>')

    const overMax = '中'.repeat(100_000) // 300,000 bytes > 262,144
    const renderedOverMax = renderSafeAiclawMarkdown(overMax)
    expect(new TextEncoder().encode(renderedOverMax).byteLength).toBeLessThanOrEqual(AICLAW_MAX_INLINE_TEXT_BYTES + 64)

    // V2ChatPane 对比：AICLAW 渲染 Markdown HTML，真人保持纯文本转义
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
            key: 'msg:m_ai',
            messageId: 'm_ai',
            senderId: 'ac_bot_1',
            senderType: 'AICLAW',
            isSelf: false,
            text: '**ai-bold** <img src=x onerror=alert(1)>',
            body: { text: '**ai-bold** <img src=x onerror=alert(1)>' }
          })
        ],
        hasMore: false,
        loadingHistory: false
      }
    })

    const humanBubble = wrapper.get('[data-testid="v2-msg-bubble-m_human"]')
    expect(humanBubble.find('[data-testid="v2-msg-aiclaw-markdown-m_human"]').exists()).toBe(false)
    expect(humanBubble.text()).toContain('**not-bold**')
    expect(humanBubble.find('strong').exists()).toBe(false)

    const aiMd = wrapper.get('[data-testid="v2-msg-aiclaw-markdown-m_ai"]')
    expect(aiMd.find('strong').text()).toBe('ai-bold')
    expect(aiMd.find('img').exists()).toBe(false)
    expect(aiMd.find('script').exists()).toBe(false)
    wrapper.unmount()
  })

  it('supports direct-chat trigger without @, group explicit @ trigger & clean 404 USER_NOT_FOUND rejection without ghost bubble', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const chatStore = useV2ChatStore()
    const contactsStore = useV2ContactsStore()
    const aiclawStore = useV2AiclawStore()
    sessionStore.bindPlatform(platform)

    const directRoom = makeRoomSummary({
      roomId: 'dm_ac_1',
      roomType: 'DIRECT',
      peerUserId: 'ac_dm_1',
      name: '',
      ownerId: null
    })
    const groupRoom = makeRoomSummary({ roomId: 'grp_trig' })
    const sentPayloads: Array<{ path: string; body: unknown }> = []
    let aiclawDisabled = false

    platform.mockControls!.setHttpHandler((req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') {
        return { items: [directRoom, groupRoom], nextCursor: null, aiclawMode: 'ALL' }
      }
      if (req.method === 'POST' && req.path === '/api/v2/users/batch') {
        return {
          users: {
            ac_dm_1: {
              id: 'ac_dm_1',
              username: 'ac_dm_1',
              displayName: '私聊小爪',
              avatarUrl: null,
              accountType: 'AICLAW'
            }
          }
        }
      }
      if (req.method === 'GET' && req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/blocks') return { items: [] }
      if (req.method === 'POST' && req.path.endsWith('/messages')) {
        sentPayloads.push({ path: req.path, body: req.body })
        if (aiclawDisabled) {
          throw new V2HttpError(404, 'USER_NOT_FOUND', 'aiclaw 已停用或软删', 'req_404_u')
        }
        const body = req.body as { clientMessageId: string; body: { text: string }; mentions?: string[] }
        const target = req.path.includes('dm_ac_1') ? 'ac_dm_1' : (body.mentions?.[0] ?? 'ac_grp_1')
        return {
          receipt: {
            messageId: req.path.includes('dm_ac_1') ? 'm_dm_1' : 'm_grp_1',
            seq: '2',
            clientMessageId: body.clientMessageId,
            committedAt: '2026-12-13T08:01:00.000Z'
          },
          message: {
            messageId: req.path.includes('dm_ac_1') ? 'm_dm_1' : 'm_grp_1',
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
              messageId: req.path.includes('dm_ac_1') ? 'm_dm_1' : 'm_grp_1',
              targetAiclawId: target,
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
    expect(contactsStore.usersById.ac_dm_1?.accountType).toBe('AICLAW')

    // 1) 私聊免 @ 直发即触发
    await chatStore.sendTextMessage('dm_ac_1', '直接帮我总结一下')
    const dmReq = sentPayloads.find((p) => p.path === '/api/v2/rooms/dm_ac_1/messages')!
    expect('mentions' in (dmReq.body as Record<string, unknown>)).toBe(false)
    expect(aiclawStore.tasksByRoom.dm_ac_1['m_dm_1::ac_dm_1']?.state).toBe('PENDING_HANDOVER')

    // 2) 群聊显式 @aiclaw 触发
    await chatStore.sendTextMessage('grp_trig', '请分析日志', { mentions: ['ac_grp_1'] })
    const grpReq = sentPayloads.find((p) => p.path === '/api/v2/rooms/grp_trig/messages')!
    expect((grpReq.body as { mentions?: string[] }).mentions).toEqual(['ac_grp_1'])
    expect(aiclawStore.tasksByRoom.grp_trig['m_grp_1::ac_grp_1']?.state).toBe('PENDING_HANDOVER')

    // 3) aiclaw 停用/软删返回 404 USER_NOT_FOUND：抛出明确错误，绝不留幽灵 outbox 气泡或错乱任务条
    aiclawDisabled = true
    const taskCountBefore = Object.keys(aiclawStore.tasksByRoom.dm_ac_1).length
    await expect(chatStore.sendTextMessage('dm_ac_1', '停用后发送')).rejects.toMatchObject({
      status: 404,
      code: 'USER_NOT_FOUND'
    })
    expect(chatStore.outboxByRoom.dm_ac_1 ?? []).toHaveLength(0)
    expect(await platform.storage.listOutboxItems('dm_ac_1', sessionStore.sessionEpoch)).toHaveLength(0)
    expect(Object.keys(aiclawStore.tasksByRoom.dm_ac_1)).toHaveLength(taskCountBefore)
  })

  it('enforces T10 runtime revocation, kick eviction & higher-memberEpoch rejoin isolation for tasks, refresh, busy & history', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const chatStore = useV2ChatStore()
    const aiclawStore = useV2AiclawStore()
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
          activeRuns: currentEpoch === '1' ? [{ messageId: 'm_old', targetAiclawId: 'ac_1', state: 'BUSY' }] : [],
          hasMore: false
        }
      }
      if (req.method === 'POST' && req.path === '/api/v2/rooms/grp_t10/aiclaw-tasks/status') {
        return inFlightStatusPromise
      }
      if (req.method === 'POST' && req.path === '/api/v2/rooms/grp_t10/runs/run_revoked/refresh') {
        throw new V2HttpError(404, 'RUN_NOT_FOUND', '成员代次已失效', 'req_run_404')
      }
      if (req.method === 'GET' && req.path === '/api/v2/aiclaw/ac_1/history/sessions') {
        return { items: [{ sessionRef: 'sess_t10', roomId: 'grp_t10' }], nextCursor: null }
      }
      if (req.method === 'GET' && req.path === '/api/v2/aiclaw/ac_1/history/sessions/sess_t10/records') {
        return { items: [{ runId: 'run_old', state: 'COMPLETED', text: '[REDACTED]' }], nextCursor: null }
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    await chatStore.selectRoom('grp_t10')
    await flushPromises()

    // 挂起一个旧代次任务状态查询 + 打开该房间关联历史 + 写入旧代次任务
    aiclawStore.handleTaskUpdatedFrame(
      {
        roomId: 'grp_t10',
        memberEpoch: '1',
        messageId: 'm_old',
        task: {
          deliveryId: 'd_old',
          messageId: 'm_old',
          targetAiclawId: 'ac_1',
          state: 'RUNNING',
          version: '2',
          runId: 'run_old'
        }
      },
      sessionStore.sessionEpoch
    )
    await aiclawStore.loadHistorySessions('ac_1', { reset: true })
    await aiclawStore.loadHistoryRecords('ac_1', 'sess_t10', { reset: true })
    expect(aiclawStore.historyRecords).toHaveLength(1)
    expect(aiclawStore.getBusyRunsForRoom('grp_t10')).toHaveLength(1)

    const oldStatusReq = aiclawStore.syncRoomTaskStatuses('grp_t10', ['m_old'])

    // 群主踢人：rooms.changed(MEMBER_REMOVED) + 服务端房间列表不再含 grp_t10
    roomsOnServer = []
    platform.mockControls!.simulateIncomingFrame({
      v: 2,
      type: 'rooms.changed',
      payload: { roomId: 'grp_t10', reason: 'MEMBER_REMOVED', membershipVersion: '2' }
    })
    await flushPromises()

    // 旧房间任务状态、忙碌提示与关联历史记录瞬间清空
    expect(aiclawStore.tasksByRoom.grp_t10).toBeUndefined()
    expect(aiclawStore.getBusyRunsForRoom('grp_t10')).toEqual([])
    expect(aiclawStore.selectedHistorySessionRef).toBeNull()
    expect(aiclawStore.historyRecords).toEqual([])

    // 在途旧状态查询返回必须被丢弃
    resolveInFlightStatus({
      items: [
        {
          deliveryId: 'd_old',
          messageId: 'm_old',
          targetAiclawId: 'ac_1',
          state: 'RUNNING',
          version: '3',
          runId: 'run_old'
        }
      ]
    })
    await oldStatusReq
    expect(aiclawStore.tasksByRoom.grp_t10).toBeUndefined()

    // 迟到的旧 memberEpoch="1" WS 帧必须被阻断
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
          targetAiclawId: 'ac_1',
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
        targetAiclawId: 'ac_1',
        state: 'BUSY',
        version: '9'
      }
    })
    expect(aiclawStore.tasksByRoom.grp_t10).toBeUndefined()
    expect(aiclawStore.getBusyRunsForRoom('grp_t10')).toEqual([])

    // 高代次 memberEpoch="2" 重邀回房：仅接受新代次状态；404 RUN_NOT_FOUND 后定向 status 缺项收敛清除私有非终态与条目忙碌标
    roomsOnServer = [makeRoomSummary({ roomId: 'grp_t10', memberEpoch: '2', membershipVersion: '3' })]
    await chatStore.syncRooms()
    platform.mockControls!.setHttpHandler((req) => {
      if (req.method === 'POST' && req.path === '/api/v2/rooms/grp_t10/runs/run_revoked/refresh') {
        throw new V2HttpError(404, 'RUN_NOT_FOUND', '成员代次已失效', 'req_run_404')
      }
      if (req.method === 'POST' && req.path === '/api/v2/rooms/grp_t10/aiclaw-tasks/status') {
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
          targetAiclawId: 'ac_1',
          state: 'RUNNING',
          version: '1',
          runId: 'run_revoked'
        }
      }
    })
    expect(aiclawStore.tasksByRoom.grp_t10['m_new::ac_1']?.state).toBe('RUNNING')

    await expect(
      aiclawStore.refreshTaskRun('grp_t10', 'run_revoked', { messageId: 'm_new', targetAiclawId: 'ac_1' })
    ).rejects.toMatchObject({ status: 404, code: 'RUN_NOT_FOUND' })
    expect(aiclawStore.tasksByRoom.grp_t10).toBeUndefined()
    expect(aiclawStore.getBusyRunsForRoom('grp_t10')).toEqual([])
    expect(chatStore.roomsById.grp_t10).toBeDefined()

    // 404 ROOM_FORBIDDEN 触发立即本地撤房与任务瞬清
    platform.mockControls!.setHttpHandler((req) => {
      if (req.method === 'POST' && req.path === '/api/v2/rooms/grp_t10/aiclaw-tasks/status') {
        throw new V2HttpError(404, 'ROOM_FORBIDDEN', '无权访问房间', 'req_404_rf')
      }
      return {}
    })
    await aiclawStore.syncRoomTaskStatuses('grp_t10', ['m_new'])
    expect(chatStore.roomsById.grp_t10).toBeUndefined()
    expect(aiclawStore.tasksByRoom.grp_t10).toBeUndefined()
  })

  it('discards in-flight Aiclaw history & instance callbacks from stale sessionEpoch on T01 account switch', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const aiclawStore = useV2AiclawStore()
    sessionStore.bindPlatform(platform)

    let resolveAliceInstances!: (v: unknown) => void
    const aliceInstancesPromise = new Promise((r) => {
      resolveAliceInstances = r
    })
    let callCount = 0

    platform.mockControls!.setHttpHandler((req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/blocks') return { items: [] }
      if (req.method === 'GET' && req.path === '/api/v2/aiclaw/instances') {
        callCount += 1
        if (callCount === 1) return aliceInstancesPromise
        return {
          items: [
            {
              aiclawId: 'ac_bob_only',
              displayName: 'Bob Bot',
              avatarUrl: null,
              persona: null,
              configVersion: '1',
              enabled: true
            }
          ]
        }
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    const pendingAlice = aiclawStore.loadInstances()

    // 切号到 bob，随后让 alice 的在途请求迟到返回
    await sessionStore.login({ username: 'bob', password: 'password123' })
    resolveAliceInstances({
      items: [
        {
          aiclawId: 'ac_alice_stale',
          displayName: 'Alice Stale',
          avatarUrl: null,
          persona: null,
          configVersion: '1',
          enabled: true
        }
      ]
    })
    await pendingAlice
    expect(aiclawStore.instances).toEqual([])

    await aiclawStore.loadInstances()
    expect(aiclawStore.instances.map((i) => i.aiclawId)).toEqual(['ac_bob_only'])
  })

  it('mounts AiclawPanel inside single main V2ShellView window on both desktop and mobile without opening any extra Tauri window', async () => {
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
        if (req.path === '/api/v2/aiclaw/instances') return { items: [] }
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

      const triggerSelector =
        runtimePlatform === 'tauri-windows' ? '[data-testid="v2-nav-aiclaw"]' : '[data-testid="v2-tab-aiclaw"]'
      await wrapper.get(triggerSelector).trigger('click')
      await flushPromises()

      expect(wrapper.find('[data-testid="v2-aiclaw-panel"]').exists()).toBe(true)
      expect(platform.mockControls!.getWindowEvents()).toEqual([])
      wrapper.unmount()
    }
  })
})
