import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import V2BotManagementPanel from '@/components/V2BotManagementPanel.vue'
import V2ChatPane from '@/components/V2ChatPane.vue'
import V2ContactsPane from '@/components/V2ContactsPane.vue'
import V2RoomSettingsPanel from '@/components/V2RoomSettingsPanel.vue'
import { HOST_RPC_TIMEOUT_MS } from '@/core/api'
import { resetV2CoreContextForTest } from '@/core/context'
import { formatHostRpcError, makeHostFrameworkKey, useV2BotStore } from '@/core/stores/bot'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2SessionStore } from '@/core/stores/session'
import type {
  BotDetail,
  ContactItemDto,
  FrameworkModelDto,
  HostSummary,
  RoomSummaryDto,
  V2RoomView
} from '@/core/types'
import { createPlatformContainer } from '@/platform'
import type { PublicUser } from '@/platform/contracts/auth'
import { V2HttpError } from '@/platform/contracts/http'

function makeHost(overrides: Partial<HostSummary> = {}): HostSummary {
  return {
    hostId: 'h_win_1',
    displayName: 'Windows 开发机',
    enabled: true,
    online: true,
    osPlatform: 'win32',
    osArch: 'x64',
    frameworks: [
      {
        id: 'claude-code',
        displayName: 'Claude Code',
        installed: true,
        version: '1.2.3',
        authStatus: 'logged_in',
        supportsEffort: true
      },
      {
        id: 'codex',
        displayName: 'Codex CLI',
        installed: true,
        version: '0.9.0',
        authStatus: 'logged_out',
        authDetail: '请先在宿主机执行 codex login',
        supportsEffort: true
      },
      {
        id: 'gemini-cli',
        displayName: 'Gemini CLI',
        installed: false,
        version: null,
        authStatus: 'unknown',
        supportsEffort: false
      }
    ],
    catalogVersion: '3',
    botCount: 1,
    ...overrides
  }
}

function makeBot(overrides: Partial<BotDetail> = {}): BotDetail {
  return {
    botId: 'bot_code_1',
    hostId: 'h_win_1',
    displayName: '代码助手',
    avatarUrl: null,
    persona: '严谨简洁',
    enabled: true,
    frameworkId: 'claude-code',
    modelId: 'claude-sonnet-4',
    reasoningEffort: 'medium',
    contextGeneration: '1',
    configVersion: '2',
    ...overrides
  }
}

describe('v2 #602 Host->Bot two-tier desktop management, 3-level cascading config, fast-fail & cross-Host zero-regression', () => {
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

  it('1) Host two-tier management & offline gating: lists Hosts, creates Host with one-time secret, blocks Bot create while offline (allowing offline edit/delete), allows null-framework online create, and scans with >=50s timeout & cache invalidation', async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText }
    })

    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'tauri-windows' })
    const sessionStore = useV2SessionStore()
    const botStore = useV2BotStore()
    sessionStore.bindPlatform(platform)

    const hostsDb: HostSummary[] = [
      makeHost({ hostId: 'h_online', displayName: '在线宿主机', online: true, botCount: 0 }),
      makeHost({
        hostId: 'h_offline',
        displayName: '离线 Mac',
        online: false,
        osPlatform: 'darwin',
        osArch: 'arm64',
        botCount: 1
      })
    ]
    const botsDb: BotDetail[] = [makeBot({ botId: 'bot_offline_1', hostId: 'h_offline', displayName: '离线旧 Bot' })]

    let scanBehavior: 'ok' | '503' | '504' = 'ok'
    const recordedCalls: Array<{ method: string; path: string; body?: unknown; timeoutMs?: number }> = []

    platform.mockControls!.setHttpHandler((req) => {
      recordedCalls.push({ method: req.method, path: req.path, body: req.body, timeoutMs: req.timeoutMs })
      if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/blocks') return { items: [] }
      if (req.method === 'GET' && req.path === '/api/v2/hosts') return { items: [...hostsDb] }
      if (req.method === 'GET' && req.path === '/api/v2/bots') return { items: [...botsDb] }
      if (req.method === 'POST' && req.path === '/api/v2/hosts') {
        const body = req.body as { displayName: string }
        const created = makeHost({
          hostId: 'h_created_1',
          displayName: body.displayName,
          online: false,
          osPlatform: null,
          osArch: null,
          frameworks: [],
          catalogVersion: '0',
          botCount: 0
        })
        hostsDb.push(created)
        return { host: created, hostSecret: 'hsec_once_secret_602' }
      }
      if (req.method === 'POST' && req.path === '/api/v2/bots') {
        const body = req.body as { hostId: string; displayName: string; frameworkId?: string | null }
        const created = makeBot({
          botId: 'bot_null_fw_1',
          hostId: body.hostId,
          displayName: body.displayName,
          frameworkId: body.frameworkId ?? null,
          modelId: null,
          reasoningEffort: null,
          configVersion: '1',
          contextGeneration: '1'
        })
        botsDb.push(created)
        return { bot: created }
      }
      if (req.method === 'PATCH' && req.path === '/api/v2/bots/bot_offline_1') {
        const body = req.body as { displayName?: string }
        const idx = botsDb.findIndex((b) => b.botId === 'bot_offline_1')
        botsDb[idx] = { ...botsDb[idx], displayName: body.displayName ?? botsDb[idx].displayName, configVersion: '3' }
        return { bot: botsDb[idx] }
      }
      if (req.method === 'DELETE' && req.path === '/api/v2/bots/bot_offline_1') {
        const idx = botsDb.findIndex((b) => b.botId === 'bot_offline_1')
        if (idx >= 0) botsDb.splice(idx, 1)
        return undefined
      }
      if (req.method === 'POST' && req.path === '/api/v2/hosts/h_online/scan') {
        if (scanBehavior === '503') throw new V2HttpError(503, 'HOST_OFFLINE', 'host offline', 'req_503')
        if (scanBehavior === '504') throw new V2HttpError(504, 'HOST_SCAN_TIMEOUT', 'scan timeout', 'req_504')
        return {
          hostId: 'h_online',
          osPlatform: 'win32',
          osArch: 'x64',
          frameworks: hostsDb[0].frameworks,
          catalogVersion: '4',
          scannedAt: '2026-12-24T12:00:00.000Z'
        }
      }
      if (req.method === 'GET' && req.path.endsWith('/models')) {
        return { hostId: 'h_online', frameworkId: 'claude-code', models: [], cached: true, fetchedAt: null }
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    const wrapper = mount(V2BotManagementPanel)
    await flushPromises()

    // Verify Host list info: online/offline, OS/arch, installed framework count (only installed=true -> 2), botCount
    expect(wrapper.get('[data-testid="v2-host-online-h_online"]').text()).toBe('在线')
    expect(wrapper.get('[data-testid="v2-host-os-h_online"]').text()).toBe('Windows x64')
    expect(wrapper.get('[data-testid="v2-host-frameworks-h_online"]').text()).toContain('已装框架 (2)')
    expect(wrapper.get('[data-testid="v2-host-frameworks-h_online"]').text()).not.toContain('Gemini CLI')
    expect(wrapper.get('[data-testid="v2-host-online-h_offline"]').text()).toBe('离线')
    expect(wrapper.get('[data-testid="v2-host-os-h_offline"]').text()).toBe('macOS arm64')
    expect(wrapper.get('[data-testid="v2-host-bot-count-h_offline"]').text()).toBe('1 个 Bot')

    // Create Host -> one-time hostSecret copy banner
    await wrapper.get('[data-testid="v2-host-open-create"]').trigger('click')
    await wrapper.get('[data-testid="v2-host-create-name"]').setValue('新 Linux 主机')
    await wrapper.get('[data-testid="v2-host-create-form"]').trigger('submit')
    await flushPromises()
    expect(wrapper.get('[data-testid="v2-host-secret-banner"]').text()).toContain(
      '关闭后无法再次查看明文，如遗失请轮换密钥'
    )
    expect(wrapper.get('[data-testid="v2-host-secret-value"]').text()).toBe('hsec_once_secret_602')
    await wrapper.get('[data-testid="v2-host-secret-copy"]').trigger('click')
    expect(writeText).toHaveBeenCalledWith('hsec_once_secret_602')
    await wrapper.get('[data-testid="v2-host-secret-dismiss"]').trigger('click')
    expect(wrapper.find('[data-testid="v2-host-secret-banner"]').exists()).toBe(false)

    // Switch to offline Host -> 「新建 Bot」 disabled with clear reason; existing Bot still editable & deletable
    await wrapper.get('[data-testid="v2-host-item-h_offline"]').trigger('click')
    await flushPromises()
    expect((wrapper.get('[data-testid="v2-bot-open-create"]').element as HTMLButtonElement).disabled).toBe(true)
    expect(wrapper.get('[data-testid="v2-bot-create-disabled-reason"]').text()).toContain(
      '请先启动并连接 Host 后再创建 Bot'
    )

    // Offline edit succeeds
    await wrapper.get('[data-testid="v2-bot-edit-bot_offline_1"]').trigger('click')
    await wrapper.get('[data-testid="v2-bot-form-name"]').setValue('离线已改名 Bot')
    await wrapper.get('[data-testid="v2-bot-form"]').trigger('submit')
    await flushPromises()
    expect(wrapper.get('[data-testid="v2-bot-name-bot_offline_1"]').text()).toBe('离线已改名 Bot')

    // Offline delete succeeds (via ··· overflow menu)
    await wrapper.get('[data-testid="v2-bot-more-bot_offline_1"]').trigger('click')
    await wrapper.get('[data-testid="v2-bot-delete-bot_offline_1"]').trigger('click')
    await wrapper.get('[data-testid="v2-bot-delete-confirm-bot_offline_1"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="v2-bot-item-bot_offline_1"]').exists()).toBe(false)

    // Switch to online Host -> create Bot with frameworkId=null allowed (no per-bot secret)
    await wrapper.get('[data-testid="v2-host-item-h_online"]').trigger('click')
    await flushPromises()
    expect((wrapper.get('[data-testid="v2-bot-open-create"]').element as HTMLButtonElement).disabled).toBe(false)
    await wrapper.get('[data-testid="v2-bot-open-create"]').trigger('click')
    await wrapper.get('[data-testid="v2-bot-form-name"]').setValue('待配框架 Bot')
    expect(wrapper.get('[data-testid="v2-bot-cwd-note"]').text()).toContain(
      'Bot 工作目录由所属 Host 按聊天作用域自动隔离'
    )
    await wrapper.get('[data-testid="v2-bot-form"]').trigger('submit')
    await flushPromises()
    const botCreateCall = recordedCalls.find((c) => c.method === 'POST' && c.path === '/api/v2/bots')
    expect(botCreateCall?.body).toMatchObject({ hostId: 'h_online', displayName: '待配框架 Bot', frameworkId: null })
    expect(wrapper.find('[data-testid="v2-bot-item-bot_null_fw_1"]').exists()).toBe(true)

    // Seed models cache for h_online, trigger refresh scan -> uses >=50s timeout and invalidates models cache
    botStore.modelsCacheByHostFramework[makeHostFrameworkKey('h_online', 'claude-code')] = {
      hostId: 'h_online',
      frameworkId: 'claude-code',
      models: [{ id: 'old-m', label: 'Old' }],
      cached: true,
      fetchedAt: null
    }
    await wrapper.get('[data-testid="v2-host-scan-h_online"]').trigger('click')
    await flushPromises()
    const scanCall = recordedCalls.find((c) => c.method === 'POST' && c.path === '/api/v2/hosts/h_online/scan')
    expect(scanCall?.timeoutMs).toBeGreaterThanOrEqual(50_000)
    expect(scanCall?.timeoutMs).toBe(HOST_RPC_TIMEOUT_MS)
    expect(botStore.modelsCacheByHostFramework[makeHostFrameworkKey('h_online', 'claude-code')]).toBeUndefined()

    // Clear errors on 503 HOST_OFFLINE & 504 HOST_SCAN_TIMEOUT
    scanBehavior = '503'
    await wrapper.get('[data-testid="v2-host-scan-h_online"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="v2-bot-error"]').text()).toContain('HOST_OFFLINE')

    scanBehavior = '504'
    await wrapper.get('[data-testid="v2-host-scan-h_online"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="v2-bot-error"]').text()).toContain('HOST_SCAN_TIMEOUT')

    wrapper.unmount()
  })

  it('2) 3-level cascading config & unified Save: installed-only frameworks (logged_out warns without locking, missing saved framework shows raw ID + 当前不可用), provider-grouped models with disabledReason & refresh=true, dynamic effortLevels/defaultEffort, and confirmation ONLY when frameworkId changes', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'tauri-windows' })
    const sessionStore = useV2SessionStore()
    sessionStore.bindPlatform(platform)

    const host = makeHost({ hostId: 'h_cfg_1' })
    let botState = makeBot({
      botId: 'bot_cfg_1',
      hostId: 'h_cfg_1',
      frameworkId: 'removed-legacy-fw',
      modelId: null,
      reasoningEffort: null,
      configVersion: '2',
      contextGeneration: '1'
    })

    const claudeModels: FrameworkModelDto[] = [
      {
        id: 'claude-sonnet-4',
        label: 'Claude Sonnet 4',
        provider: 'Anthropic',
        effortLevels: ['low', 'medium', 'high'],
        defaultEffort: 'medium'
      },
      {
        id: 'claude-haiku-no-effort',
        label: 'Claude Haiku',
        provider: 'Anthropic',
        effortLevels: []
      },
      {
        id: 'claude-opus-locked',
        label: 'Claude Opus',
        provider: 'Anthropic',
        disabledReason: '需要 Pro 订阅'
      }
    ]
    const codexModels: FrameworkModelDto[] = [
      {
        id: 'gpt-5-codex',
        label: 'GPT-5 Codex',
        provider: 'OpenAI',
        effortLevels: ['minimal', 'high'],
        defaultEffort: 'high'
      }
    ]

    const modelCalls: Array<{ path: string; refresh: unknown; timeoutMs?: number }> = []
    const patchCalls: Array<Record<string, unknown>> = []

    platform.mockControls!.setHttpHandler((req) => {
      if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/blocks') return { items: [] }
      if (req.method === 'GET' && req.path === '/api/v2/hosts') return { items: [host] }
      if (req.method === 'GET' && req.path === '/api/v2/bots') return { items: [botState] }
      if (req.method === 'GET' && req.path === '/api/v2/hosts/h_cfg_1/frameworks/claude-code/models') {
        modelCalls.push({ path: req.path, refresh: req.query?.refresh, timeoutMs: req.timeoutMs })
        return {
          hostId: 'h_cfg_1',
          frameworkId: 'claude-code',
          models: claudeModels,
          cached: !req.query?.refresh,
          fetchedAt: '2026-12-24T12:00:00.000Z'
        }
      }
      if (req.method === 'GET' && req.path === '/api/v2/hosts/h_cfg_1/frameworks/codex/models') {
        modelCalls.push({ path: req.path, refresh: req.query?.refresh, timeoutMs: req.timeoutMs })
        return {
          hostId: 'h_cfg_1',
          frameworkId: 'codex',
          models: codexModels,
          cached: !req.query?.refresh,
          fetchedAt: '2026-12-24T12:00:00.000Z'
        }
      }
      if (req.method === 'PATCH' && req.path === '/api/v2/bots/bot_cfg_1') {
        const body = req.body as Record<string, unknown>
        patchCalls.push(body)
        botState = {
          ...botState,
          displayName: (body.displayName as string) ?? botState.displayName,
          persona: 'persona' in body ? (body.persona as string | null) : botState.persona,
          frameworkId: 'frameworkId' in body ? (body.frameworkId as string | null) : botState.frameworkId,
          modelId: 'modelId' in body ? (body.modelId as string | null) : botState.modelId,
          reasoningEffort:
            'reasoningEffort' in body ? (body.reasoningEffort as string | null) : botState.reasoningEffort,
          configVersion: String(Number(botState.configVersion) + 1),
          contextGeneration:
            'frameworkId' in body && body.frameworkId !== botState.frameworkId
              ? String(Number(botState.contextGeneration) + 1)
              : botState.contextGeneration
        }
        return { bot: botState }
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    const wrapper = mount(V2BotManagementPanel)
    await flushPromises()

    // Open edit for Bot with missing saved frameworkId -> echoes raw ID + 「当前不可用」 tag; uninstalled gemini-cli excluded
    await wrapper.get('[data-testid="v2-bot-edit-bot_cfg_1"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="v2-bot-framework-unavailable"]').text()).toBe('当前不可用')
    const fwSelect = wrapper.get('[data-testid="v2-bot-form-framework"]')
    const fwOptionValues = fwSelect.findAll('option').map((o) => o.attributes('value'))
    expect(fwOptionValues).toContain('removed-legacy-fw')
    expect(fwOptionValues).toContain('claude-code')
    expect(fwOptionValues).toContain('codex')
    expect(fwOptionValues).not.toContain('gemini-cli')

    // Select logged_out framework (codex) -> warns 「未登录」 WITHOUT hard-locking selection or Save
    await fwSelect.setValue('codex')
    await flushPromises()
    expect(wrapper.get('[data-testid="v2-bot-framework-auth-warning"]').text()).toContain('未登录')
    expect((wrapper.get('[data-testid="v2-bot-form-submit"]').element as HTMLButtonElement).disabled).toBe(false)
    expect(modelCalls[0]).toMatchObject({
      path: '/api/v2/hosts/h_cfg_1/frameworks/codex/models',
      refresh: false,
      timeoutMs: HOST_RPC_TIMEOUT_MS
    })

    // Switch to claude-code -> loads models with provider optgroup, disabledReason disabled, and refresh=true button
    await fwSelect.setValue('claude-code')
    await flushPromises()
    const modelSelect = wrapper.get('[data-testid="v2-bot-form-model"]')
    const optgroup = modelSelect.find('optgroup[label="Anthropic"]')
    expect(optgroup.exists()).toBe(true)
    const disabledOpt = modelSelect.get('option[value="claude-opus-locked"]')
    expect((disabledOpt.element as HTMLOptionElement).disabled).toBe(true)
    expect(disabledOpt.text()).toContain('需要 Pro 订阅')

    // Click 「刷新模型」 -> sends refresh=true
    await wrapper.get('[data-testid="v2-bot-models-refresh"]').trigger('click')
    await flushPromises()
    expect(modelCalls.some((c) => c.path.includes('/claude-code/models') && c.refresh === true)).toBe(true)

    // Pick model with effortLevels -> pre-selects defaultEffort ('medium'); pick empty-effort model -> hides effort selector
    await modelSelect.setValue('claude-sonnet-4')
    await flushPromises()
    const effortSelect = wrapper.get('[data-testid="v2-bot-form-effort"]')
    expect((effortSelect.element as HTMLSelectElement).value).toBe('medium')

    await modelSelect.setValue('claude-haiku-no-effort')
    await flushPromises()
    expect(wrapper.find('[data-testid="v2-bot-form-effort"]').exists()).toBe(false)

    // Switch back to claude-sonnet-4 and pick 'high'
    await modelSelect.setValue('claude-sonnet-4')
    await flushPromises()
    await wrapper.get('[data-testid="v2-bot-form-effort"]').setValue('high')

    // Save when frameworkId CHANGED (removed-legacy-fw -> claude-code) -> MUST prompt confirmation first!
    await wrapper.get('[data-testid="v2-bot-form"]').trigger('submit')
    await flushPromises()
    expect(patchCalls).toHaveLength(0)
    expect(wrapper.get('[data-testid="v2-bot-framework-switch-confirm"]').text()).toContain(
      '切换框架将清空该 Bot 的上下文历史并重新开始（不会删除工作目录文件或聊天记录），是否继续？'
    )

    // Confirm -> submits ONE PATCH /api/v2/bots/bot_cfg_1
    await wrapper.get('[data-testid="v2-bot-framework-switch-confirm-ok"]').trigger('click')
    await flushPromises()
    expect(patchCalls).toHaveLength(1)
    expect(patchCalls[0]).toMatchObject({
      displayName: '代码助手',
      frameworkId: 'claude-code',
      modelId: 'claude-sonnet-4',
      reasoningEffort: 'high'
    })

    // Re-open edit and change ONLY model/effort/persona (frameworkId unchanged) -> saves silently with NO confirmation dialog
    await wrapper.get('[data-testid="v2-bot-edit-bot_cfg_1"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="v2-bot-form-effort"]').setValue('low')
    await wrapper.get('[data-testid="v2-bot-form-persona"]').setValue('更简洁的风格')
    await wrapper.get('[data-testid="v2-bot-form"]').trigger('submit')
    await flushPromises()

    expect(wrapper.find('[data-testid="v2-bot-framework-switch-confirm"]').exists()).toBe(false)
    expect(patchCalls).toHaveLength(2)
    expect(patchCalls[1]).toMatchObject({
      displayName: '代码助手',
      persona: '更简洁的风格',
      reasoningEffort: 'low'
    })
    expect('frameworkId' in patchCalls[1]).toBe(false)

    wrapper.unmount()
  })

  it('3) Chat fast-fail & cross-Host ownedBotIds zero-regression: displays FRAMEWORK_NOT_CONFIGURED failureSummary with zero fake Bot bubble, aggregates enabled Bots across multiple Hosts for group quick-invite (botMode=ALL), and keeps bot_xxx contact search/badge intact', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const chatStore = useV2ChatStore()
    const botStore = useV2BotStore()
    sessionStore.bindPlatform(platform)

    const botHostA: BotDetail = makeBot({ botId: 'bot_host_a', hostId: 'h_a', displayName: '主机A助手', enabled: true })
    const botHostB: BotDetail = makeBot({ botId: 'bot_host_b', hostId: 'h_b', displayName: '主机B助手', enabled: true })
    const botDisabled: BotDetail = makeBot({
      botId: 'bot_host_b_off',
      hostId: 'h_b',
      displayName: '停用助手',
      enabled: false
    })

    const searchBotUser: PublicUser = {
      id: 'bot_host_a',
      username: 'bot_internal_placeholder',
      displayName: '主机A助手',
      avatarUrl: null,
      accountType: 'BOT'
    }

    const dmRoom: RoomSummaryDto = {
      roomId: 'dm_fastfail',
      roomType: 'DIRECT',
      peerUserId: 'bot_host_a',
      name: '',
      avatarUrl: null,
      ownerId: null,
      updatedAt: '2026-12-24T08:00:00.000Z',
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

    platform.mockControls!.setHttpHandler((req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') {
        return { items: [dmRoom], nextCursor: null, botMode: 'ALL' }
      }
      if (req.method === 'GET' && req.path === '/api/v2/contacts') {
        return { items: [] satisfies ContactItemDto[], nextCursor: null }
      }
      if (req.method === 'GET' && req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/blocks') return { items: [] }
      if (req.method === 'POST' && req.path === '/api/v2/users/batch') {
        return { users: { bot_host_a: searchBotUser } }
      }
      if (req.method === 'GET' && req.path === '/api/v2/bots') {
        return { items: [botHostA, botHostB, botDisabled] }
      }
      if (req.method === 'GET' && req.path === '/api/v2/users/search') {
        return { items: [searchBotUser], nextCursor: null }
      }
      if (req.method === 'GET' && req.path === '/api/v2/rooms/dm_fastfail/messages') {
        return {
          roomId: 'dm_fastfail',
          memberEpoch: '1',
          membershipVersion: '1',
          roomLastSeq: '1',
          readSeq: '1',
          messages: [
            {
              messageId: 'm_ff_1',
              seq: '1',
              senderId: 'usr_alice_01',
              senderType: 'HUMAN',
              kind: 'TEXT',
              body: { text: '帮我查一下日志' },
              mentions: [],
              inReplyTo: null,
              committedAt: '2026-12-24T08:00:00.000Z'
            }
          ],
          activeRuns: [],
          hasMore: false
        }
      }
      if (req.method === 'POST' && req.path === '/api/v2/rooms/dm_fastfail/bot-tasks/status') {
        return { items: [] }
      }
      if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_cross_host/members') {
        return { roomId: 'grp_cross_host', membershipVersion: '1', items: [], nextCursor: null }
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    await chatStore.selectRoom('dm_fastfail')
    await flushPromises()

    // 1) Terminal FAILED task (FRAMEWORK_NOT_CONFIGURED) renders failureSummary with ZERO fake Bot reply bubble
    platform.mockControls!.simulateIncomingFrame({
      v: 2,
      type: 'chat.task.updated',
      payload: {
        roomId: 'dm_fastfail',
        memberEpoch: '1',
        messageId: 'm_ff_1',
        task: {
          deliveryId: 'd_ff_1',
          messageId: 'm_ff_1',
          targetBotId: 'bot_host_a',
          state: 'FAILED',
          version: '2',
          runId: 'run_ff_1',
          failureCode: 'FRAMEWORK_NOT_CONFIGURED',
          failureSummary: '该 Bot 尚未配置执行框架，请先在桌面端配置框架后再试'
        }
      }
    })
    await flushPromises()

    expect(chatStore.activeTimeline).toHaveLength(1)
    expect(chatStore.activeTimeline.some((m) => m.senderType === 'BOT')).toBe(false)

    const chatPane = mount(V2ChatPane, {
      props: {
        room: chatStore.activeRoom,
        timeline: chatStore.activeTimeline,
        hasMore: false,
        loadingHistory: false,
        currentUserId: 'usr_alice_01',
        tasksByMessageId: botStore.getTasksByMessageForRoom('dm_fastfail'),
        busyRuns: botStore.getBusyRunsForRoom('dm_fastfail'),
        botMode: chatStore.botMode
      }
    })
    expect(chatPane.get('[data-testid="v2-task-state-m_ff_1-bot_host_a"]').text()).toBe('执行失败')
    expect(chatPane.get('[data-testid="v2-task-detail-m_ff_1-bot_host_a"]').text()).toContain(
      'FRAMEWORK_NOT_CONFIGURED'
    )
    expect(chatPane.get('[data-testid="v2-task-detail-m_ff_1-bot_host_a"]').text()).toContain(
      '该 Bot 尚未配置执行框架，请先在桌面端配置框架后再试'
    )
    expect(chatPane.findAll('[data-testid^="v2-msg-bubble-"]')).toHaveLength(1)
    chatPane.unmount()

    // 2) Cross-Host ownedBotIds aggregates enabled Bots from both h_a and h_b (excluding disabled) for group quick-invite
    const groupRoomView: V2RoomView = {
      roomId: 'grp_cross_host',
      roomType: 'GROUP',
      name: '跨主机协作群',
      avatarUrl: null,
      peerUserId: null,
      ownerId: 'usr_alice_01',
      memberEpoch: '1',
      membershipVersion: '1',
      pinned: false,
      muted: false,
      roomLastSeq: '0',
      serverUnreadCount: 0,
      previewJson: null,
      updatedAt: '2026-12-24T08:00:00.000Z',
      readSeq: '0',
      remark: null,
      peerUser: null,
      displayName: '跨主机协作群',
      displayAvatarUrl: null,
      previewText: '',
      unreadCount: 0
    }
    const settingsWrapper = mount(V2RoomSettingsPanel, {
      props: { room: groupRoomView, botMode: 'ALL' }
    })
    await flushPromises()
    expect(botStore.ownedBotIds).toEqual(['bot_host_a', 'bot_host_b'])
    expect(settingsWrapper.find('[data-testid="v2-group-quick-invite-bot_host_a"]').exists()).toBe(true)
    expect(settingsWrapper.find('[data-testid="v2-group-quick-invite-bot_host_b"]').exists()).toBe(true)
    expect(settingsWrapper.find('[data-testid="v2-group-quick-invite-bot_host_b_off"]').exists()).toBe(false)
    settingsWrapper.unmount()

    // 3) Unified contact search renders bot_xxx + Bot badge without leaking placeholder username
    const contactsWrapper = mount(V2ContactsPane)
    await contactsWrapper.get('[data-testid="v2-user-search-input"]').setValue('bot_host_a')
    await contactsWrapper.get('[data-testid="v2-user-search-submit"]').trigger('click')
    await flushPromises()
    expect(contactsWrapper.get('[data-testid="v2-search-account-id-bot_host_a"]').text()).toBe('bot_host_a')
    expect(contactsWrapper.get('[data-testid="v2-search-bot-badge-bot_host_a"]').text()).toBe('Bot')
    expect(contactsWrapper.get('[data-testid="v2-search-result-bot_host_a"]').text()).not.toContain(
      'bot_internal_placeholder'
    )
    contactsWrapper.unmount()
  })

  it('4) formatHostRpcError prioritizes FRAMEWORK_UNAVAILABLE over generic HTTP 503 HOST_OFFLINE', () => {
    const err = new V2HttpError(503, 'FRAMEWORK_UNAVAILABLE', 'codex binary missing on host', 'req_fw_503')
    const formatted = formatHostRpcError(err)
    expect(formatted).toBe('目标框架当前不可用 (FRAMEWORK_UNAVAILABLE): codex binary missing on host')
    expect(formatted).not.toContain('Host 当前离线')
  })

  it('5) scanHost completing while loadFrameworkModels is in-flight clears loadingModelsByKey and unlocks model select & refresh after stale response resolves', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'tauri-windows' })
    const sessionStore = useV2SessionStore()
    const botStore = useV2BotStore()
    sessionStore.bindPlatform(platform)

    const host = makeHost({ hostId: 'h_race_1' })
    let resolveStaleModels!: (value: unknown) => void
    const staleModelsPromise = new Promise((resolve) => {
      resolveStaleModels = resolve
    })

    platform.mockControls!.setHttpHandler((req) => {
      if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/blocks') return { items: [] }
      if (req.method === 'GET' && req.path === '/api/v2/hosts') return { items: [host] }
      if (req.method === 'GET' && req.path === '/api/v2/bots') return { items: [] }
      if (req.method === 'GET' && req.path === '/api/v2/hosts/h_race_1/frameworks/claude-code/models') {
        return staleModelsPromise
      }
      if (req.method === 'POST' && req.path === '/api/v2/hosts/h_race_1/scan') {
        return {
          hostId: 'h_race_1',
          osPlatform: 'win32',
          osArch: 'x64',
          frameworks: host.frameworks,
          catalogVersion: '4',
          scannedAt: '2026-12-24T12:10:00.000Z'
        }
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    const wrapper = mount(V2BotManagementPanel)
    await flushPromises()

    // Open create form (enabled checkbox hidden in create mode) and trigger in-flight model fetch
    await wrapper.get('[data-testid="v2-bot-open-create"]').trigger('click')
    expect(wrapper.find('[data-testid="v2-bot-form-enabled"]').exists()).toBe(false)

    await wrapper.get('[data-testid="v2-bot-form-framework"]').setValue('claude-code')
    await flushPromises()

    const key = makeHostFrameworkKey('h_race_1', 'claude-code')
    expect(botStore.loadingModelsByKey[key]).toBe(true)
    expect((wrapper.get('[data-testid="v2-bot-form-model"]').element as HTMLSelectElement).disabled).toBe(true)
    expect((wrapper.get('[data-testid="v2-bot-models-refresh"]').element as HTMLButtonElement).disabled).toBe(true)

    // Complete scanHost while model fetch is still in-flight -> clears loading immediately
    await wrapper.get('[data-testid="v2-selected-host-scan"]').trigger('click')
    await flushPromises()
    expect(botStore.loadingModelsByKey[key]).toBeFalsy()
    expect((wrapper.get('[data-testid="v2-bot-form-model"]').element as HTMLSelectElement).disabled).toBe(false)
    expect((wrapper.get('[data-testid="v2-bot-models-refresh"]').element as HTMLButtonElement).disabled).toBe(false)

    // Resolve the stale model fetch afterward -> stays unlocked and does not pollute cache
    resolveStaleModels({
      hostId: 'h_race_1',
      frameworkId: 'claude-code',
      models: [{ id: 'stale-model', label: 'Stale Model' }],
      cached: false,
      fetchedAt: '2026-12-24T12:09:00.000Z'
    })
    await flushPromises()

    expect(botStore.loadingModelsByKey[key]).toBeFalsy()
    expect(botStore.modelsCacheByHostFramework[key]).toBeUndefined()
    expect((wrapper.get('[data-testid="v2-bot-form-model"]').element as HTMLSelectElement).disabled).toBe(false)
    expect((wrapper.get('[data-testid="v2-bot-models-refresh"]').element as HTMLButtonElement).disabled).toBe(false)

    wrapper.unmount()
  })
})
