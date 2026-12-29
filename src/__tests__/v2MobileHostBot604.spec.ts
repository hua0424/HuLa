import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import V2BotManagementPanel from '@/components/V2BotManagementPanel.vue'
import { resetV2CoreContextForTest } from '@/core/context'
import { useV2BotStore } from '@/core/stores/bot'
import { useV2BotAdminStore } from '@/core/stores/botAdmin'
import { useV2SessionStore } from '@/core/stores/session'
import type { BotAccessResponseDto, BotDetail, FrameworkModelDto, HostSummary } from '@/core/types'
import { createPlatformContainer } from '@/platform'
import {
  makeBotDetail as baseMakeBotDetail,
  makeHostSummary as baseMakeHostSummary
} from '@/__tests__/helpers/v2Fixtures'
import { V2HttpError } from '@/platform/contracts/http'

const makeHost = (overrides: Partial<HostSummary> = {}) =>
  baseMakeHostSummary({
    hostId: 'h_mob_1',
    displayName: '移动测试主机',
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
        authDetail: '请先执行 codex login',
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
    botCount: 1,
    ...overrides
  })

const makeBot = (overrides: Partial<BotDetail> = {}) =>
  baseMakeBotDetail({
    botId: 'bot_mob_1',
    hostId: 'h_mob_1',
    displayName: '移动端助手',
    description: '初始公开简介',
    persona: '私密人设内容',
    sharePolicy: 'PRIVATE',
    frameworkId: 'claude-code',
    modelId: 'claude-sonnet-4',
    reasoningEffort: 'medium',
    ...overrides
  })

describe('v2 #604 Mobile Host -> Bot two-tier management adaptation', () => {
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

  it('1) L1 <-> L2 drill-down & invariants: starts at L1 without auto-drill, shows one-time hostSecret at shared top and clears on unmount, gates offline Host Bot create while allowing edit, and falls back L2 -> L1 on active Host deletion or sessionEpoch switch', async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText }
    })

    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const botStore = useV2BotStore()
    sessionStore.bindPlatform(platform)

    const hostsDb: HostSummary[] = [
      makeHost({ hostId: 'h_online', displayName: '在线主机', online: true, botCount: 1 }),
      makeHost({
        hostId: 'h_offline',
        displayName: '离线主机',
        online: false,
        osPlatform: 'darwin',
        osArch: 'arm64',
        botCount: 1
      })
    ]
    const botsDb: BotDetail[] = [
      makeBot({ botId: 'bot_on_1', hostId: 'h_online', displayName: '在线 Bot' }),
      makeBot({ botId: 'bot_off_1', hostId: 'h_offline', displayName: '离线 Bot' })
    ]

    platform.mockControls!.setHttpHandler((req) => {
      if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/blocks') return { items: [] }
      if (req.method === 'GET' && req.path === '/api/v2/hosts') return { items: [...hostsDb] }
      if (req.method === 'GET' && req.path === '/api/v2/bots') return { items: botsDb.map((b) => ({ ...b })) }
      if (req.method === 'POST' && req.path === '/api/v2/hosts') {
        const body = req.body as { displayName: string }
        const created = makeHost({
          hostId: 'h_new_mob',
          displayName: body.displayName,
          online: false,
          frameworks: [],
          botCount: 0
        })
        hostsDb.push(created)
        return { host: created, hostSecret: 'hsec_mobile_once_604' }
      }
      if (req.method === 'DELETE' && req.path.startsWith('/api/v2/hosts/')) {
        const hostId = req.path.slice('/api/v2/hosts/'.length)
        const idx = hostsDb.findIndex((h) => h.hostId === hostId)
        if (idx >= 0) hostsDb.splice(idx, 1)
        return undefined
      }
      if (req.method === 'PATCH' && req.path === '/api/v2/bots/bot_off_1') {
        const body = req.body as { displayName?: string }
        const idx = botsDb.findIndex((b) => b.botId === 'bot_off_1')
        botsDb[idx] = { ...botsDb[idx], displayName: body.displayName ?? botsDb[idx].displayName, configVersion: '2' }
        return { bot: botsDb[idx] }
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    const wrapper = mount(V2BotManagementPanel, { props: { desktopLayout: false } })
    await flushPromises()

    // Starts at L1 Host list even when hosts exist (NO auto-drill into L2)
    expect(wrapper.find('[data-testid="v2-mobile-host-stage"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="v2-mobile-bot-stage"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="v2-host-item-h_online"]').exists()).toBe(true)

    // Create Host -> one-time hostSecret banner renders at shared top and stays in L1
    await wrapper.get('[data-testid="v2-host-open-create"]').trigger('click')
    await wrapper.get('[data-testid="v2-host-create-name"]').setValue('新移动主机')
    await wrapper.get('[data-testid="v2-host-create-form"]').trigger('submit')
    await flushPromises()
    expect(wrapper.find('[data-testid="v2-mobile-host-stage"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="v2-mobile-bot-stage"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="v2-host-secret-value"]').text()).toBe('hsec_mobile_once_604')
    expect(wrapper.get('[data-testid="v2-host-secret-value"]').classes()).toContain('break-all')
    await wrapper.get('[data-testid="v2-host-secret-copy"]').trigger('click')
    expect(writeText).toHaveBeenCalledWith('hsec_mobile_once_604')

    // Click offline Host -> drills into L2 Bot list; banner remains visible at shared top; create Bot disabled but edit allowed
    await wrapper.get('[data-testid="v2-host-item-h_offline"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="v2-mobile-host-stage"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="v2-mobile-bot-stage"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="v2-host-secret-banner"]').exists()).toBe(true)
    expect((wrapper.get('[data-testid="v2-bot-open-create"]').element as HTMLButtonElement).disabled).toBe(true)
    expect(wrapper.get('[data-testid="v2-bot-create-disabled-reason"]').text()).toContain(
      '请先启动并连接 Host 后再创建 Bot'
    )

    // Offline edit succeeds in L2 -> L3 -> L2
    await wrapper.get('[data-testid="v2-bot-edit-bot_off_1"]').trigger('click')
    await wrapper.get('[data-testid="v2-bot-form-name"]').setValue('离线已更新 Bot')
    await wrapper.get('[data-testid="v2-bot-form"]').trigger('submit')
    await flushPromises()
    expect(wrapper.get('[data-testid="v2-bot-name-bot_off_1"]').text()).toBe('离线已更新 Bot')

    // Back button returns cleanly from L2 to L1
    await wrapper.get('[data-testid="v2-mobile-back-to-hosts"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="v2-mobile-host-stage"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="v2-mobile-bot-stage"]').exists()).toBe(false)

    // Drill into online Host, then delete that active Host -> auto-falls back from L2 to L1 even when other Hosts remain
    await wrapper.get('[data-testid="v2-host-item-h_online"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="v2-mobile-bot-stage"]').exists()).toBe(true)
    await wrapper.get('[data-testid="v2-host-more-h_online"]').trigger('click')
    await wrapper.get('[data-testid="v2-host-delete-h_online"]').trigger('click')
    await wrapper.get('[data-testid="v2-host-delete-confirm-h_online"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="v2-mobile-host-stage"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="v2-mobile-bot-stage"]').exists()).toBe(false)

    // Drill into remaining Host, then bump sessionEpoch -> auto-falls back from L2 to L1
    await wrapper.get('[data-testid="v2-host-item-h_offline"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="v2-mobile-bot-stage"]').exists()).toBe(true)
    sessionStore.sessionEpoch += 1
    await flushPromises()
    expect(wrapper.find('[data-testid="v2-mobile-host-stage"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="v2-mobile-bot-stage"]').exists()).toBe(false)

    // Unmount clears one-time hostSecret
    expect(botStore.lastIssuedHostSecret).not.toBeNull()
    wrapper.unmount()
    expect(botStore.lastIssuedHostSecret).toBeNull()
  })

  it('2) L2 -> L3 Bot config form & L2 sharePolicy quick-switch: container-scoped overlay without fixed/w-500px, 3-level cascading, silent minimal PATCH on description-only edit, confirmation on frameworkId change, and single PATCH on card sharePolicy switch', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    sessionStore.bindPlatform(platform)

    const host = makeHost({ hostId: 'h_cfg_mob', online: true })
    let botState = makeBot({
      botId: 'bot_cfg_mob',
      hostId: 'h_cfg_mob',
      displayName: '配置助手',
      description: '旧简介',
      sharePolicy: 'PRIVATE',
      frameworkId: 'claude-code',
      modelId: 'claude-sonnet-4',
      reasoningEffort: 'medium',
      configVersion: '2'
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

    const patchCalls: Array<Record<string, unknown>> = []
    let failNextBotPatch = false

    platform.mockControls!.setHttpHandler((req) => {
      if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/blocks') return { items: [] }
      if (req.method === 'GET' && req.path === '/api/v2/hosts') return { items: [host] }
      if (req.method === 'GET' && req.path === '/api/v2/bots') return { items: [{ ...botState }] }
      if (req.method === 'GET' && req.path === '/api/v2/hosts/h_cfg_mob/frameworks/claude-code/models') {
        return { hostId: 'h_cfg_mob', frameworkId: 'claude-code', models: claudeModels, cached: true, fetchedAt: null }
      }
      if (req.method === 'GET' && req.path === '/api/v2/hosts/h_cfg_mob/frameworks/codex/models') {
        return { hostId: 'h_cfg_mob', frameworkId: 'codex', models: codexModels, cached: true, fetchedAt: null }
      }
      if (req.method === 'PATCH' && req.path === '/api/v2/bots/bot_cfg_mob') {
        if (failNextBotPatch) {
          failNextBotPatch = false
          throw new V2HttpError(500, 'SAVE_FAILED', '保存配置失败', 'req_mob_save_500')
        }
        const body = req.body as Record<string, unknown>
        patchCalls.push(body)
        botState = {
          ...botState,
          ...(body as Partial<BotDetail>)
        }
        return { bot: { ...botState } }
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    const wrapper = mount(V2BotManagementPanel, { props: { desktopLayout: false } })
    await flushPromises()

    // Enter L2
    await wrapper.get('[data-testid="v2-host-item-h_cfg_mob"]').trigger('click')
    await flushPromises()

    // Mobile Bot card action bar keeps left button group flex-1 + flex-wrap and anchors ··· wrapper right (shrink-0 self-start)
    const actionsGroup = wrapper.get('[data-testid="v2-bot-edit-bot_cfg_mob"]').element.parentElement
    const moreWrapper = wrapper.get('[data-testid="v2-bot-more-bot_cfg_mob"]').element.parentElement
    expect(actionsGroup?.classList.contains('flex-1')).toBe(true)
    expect(actionsGroup?.classList.contains('flex-wrap')).toBe(true)
    expect(moreWrapper?.classList.contains('shrink-0')).toBe(true)
    expect(moreWrapper?.classList.contains('self-start')).toBe(true)

    // L2 card sharePolicy 3-tier quick-switch sends single PATCH { sharePolicy } without confirmation modal
    await wrapper.get('[data-testid="v2-bot-share-policy-bot_cfg_mob-PUBLIC"]').trigger('click')
    await flushPromises()
    expect(patchCalls).toHaveLength(1)
    expect(patchCalls[0]).toEqual({ sharePolicy: 'PUBLIC' })
    expect(wrapper.get('[data-testid="v2-bot-share-policy-bot_cfg_mob-PUBLIC"]').attributes('aria-pressed')).toBe(
      'true'
    )

    // Open L3 edit form -> verify in-container absolute inset-0 layer with NO fixed / w-500px classes
    await wrapper.get('[data-testid="v2-bot-edit-bot_cfg_mob"]').trigger('click')
    await flushPromises()
    const backdrop = wrapper.get('[data-testid="v2-bot-config-drawer-backdrop"]')
    const form = wrapper.get('[data-testid="v2-bot-form"]')
    expect(backdrop.classes()).toContain('absolute')
    expect(backdrop.classes()).toContain('inset-0')
    expect(backdrop.classes()).not.toContain('fixed')
    expect(backdrop.classes()).not.toContain('w-500px')
    expect(form.classes()).not.toContain('fixed')
    expect(form.classes()).not.toContain('w-500px')

    // 3-level cascading: installed frameworks only, provider-grouped models & disabledReason, dynamic effortLevels
    const fwSelect = wrapper.get('[data-testid="v2-bot-form-framework"]')
    const fwOptionValues = fwSelect.findAll('option').map((o) => o.attributes('value'))
    expect(fwOptionValues).toContain('claude-code')
    expect(fwOptionValues).toContain('codex')
    expect(fwOptionValues).not.toContain('gemini-cli')

    const modelSelect = wrapper.get('[data-testid="v2-bot-form-model"]')
    expect(modelSelect.find('optgroup[label="Anthropic"]').exists()).toBe(true)
    expect((modelSelect.get('option[value="claude-opus-locked"]').element as HTMLOptionElement).disabled).toBe(true)
    expect((wrapper.get('[data-testid="v2-bot-form-effort"]').element as HTMLSelectElement).value).toBe('medium')

    // Edit description alone -> saves silently via minimal PATCH without confirmation modal
    await wrapper.get('[data-testid="v2-bot-form-description"]').setValue('仅更新公开简介')
    await wrapper.get('[data-testid="v2-bot-form"]').trigger('submit')
    await flushPromises()
    expect(wrapper.find('[data-testid="v2-bot-framework-switch-confirm"]').exists()).toBe(false)
    expect(patchCalls).toHaveLength(2)
    expect(patchCalls[1]).toMatchObject({ description: '仅更新公开简介' })
    expect('frameworkId' in patchCalls[1]).toBe(false)
    expect('modelId' in patchCalls[1]).toBe(false)
    expect('reasoningEffort' in patchCalls[1]).toBe(false)
    expect('persona' in patchCalls[1]).toBe(false)

    // Re-open edit and switch framework to logged_out 'codex' -> warns without locking, selects defaultEffort 'high', prompts confirmation on save
    await wrapper.get('[data-testid="v2-bot-edit-bot_cfg_mob"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="v2-bot-form-framework"]').setValue('codex')
    await flushPromises()
    expect(wrapper.get('[data-testid="v2-bot-framework-auth-warning"]').text()).toContain('未登录')
    expect((wrapper.get('[data-testid="v2-bot-form-submit"]').element as HTMLButtonElement).disabled).toBe(false)

    await wrapper.get('[data-testid="v2-bot-form-model"]').setValue('gpt-5-codex')
    await flushPromises()
    expect((wrapper.get('[data-testid="v2-bot-form-effort"]').element as HTMLSelectElement).value).toBe('high')

    await wrapper.get('[data-testid="v2-bot-form"]').trigger('submit')
    await flushPromises()
    expect(patchCalls).toHaveLength(2)
    expect(wrapper.find('[data-testid="v2-bot-framework-switch-confirm"]').exists()).toBe(true)

    await wrapper.get('[data-testid="v2-bot-framework-switch-confirm-ok"]').trigger('click')
    await flushPromises()
    expect(patchCalls).toHaveLength(3)
    expect(patchCalls[2]).toMatchObject({
      frameworkId: 'codex',
      modelId: 'gpt-5-codex',
      reasoningEffort: 'high'
    })

    // Save failure in L3 renders inline error banner inside the mobile form
    failNextBotPatch = true
    await wrapper.get('[data-testid="v2-bot-edit-bot_cfg_mob"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="v2-bot-form-description"]').setValue('触发保存失败')
    await wrapper.get('[data-testid="v2-bot-form"]').trigger('submit')
    await flushPromises()
    expect(wrapper.get('[data-testid="v2-bot-form"] [data-testid="v2-bot-form-error"]').text()).toContain(
      '保存配置失败'
    )

    wrapper.unmount()
  })

  it('3) L2 -> L3 /access (including disabled Bot) & read-only history + Bot deletion auto-fallback to L2', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const botStore = useV2BotStore()
    sessionStore.bindPlatform(platform)

    const host = makeHost({ hostId: 'h_l3_mob', online: true, botCount: 2 })
    const botsDb: BotDetail[] = [
      makeBot({
        botId: 'bot_disabled_mob',
        hostId: 'h_l3_mob',
        displayName: '停用移动助手',
        enabled: false
      }),
      makeBot({
        botId: 'bot_hist_mob',
        hostId: 'h_l3_mob',
        displayName: '历史移动助手',
        enabled: true
      })
    ]

    const accessResp: BotAccessResponseDto = {
      friends: [
        {
          user: {
            id: 'u_ext_mob',
            username: 'extmob',
            displayName: '外部好友',
            avatarUrl: 'javascript:alert(1)',
            accountType: 'HUMAN',
            description: '协作方'
          },
          createdAt: '2026-12-24T10:00:00.000Z'
        }
      ],
      groups: [
        {
          roomId: 'grp_ext_mob',
          name: '外部协作群',
          avatarUrl: '/api/v2/assets/avatars/grp.png',
          joinedAt: '2026-12-24T11:00:00.000Z'
        }
      ]
    }

    let removedFriend = false
    let removedGroup = false

    platform.mockControls!.setHttpHandler((req) => {
      if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/blocks') return { items: [] }
      if (req.method === 'GET' && req.path === '/api/v2/hosts') return { items: [host] }
      if (req.method === 'GET' && req.path === '/api/v2/bots') return { items: botsDb.map((b) => ({ ...b })) }
      if (req.method === 'GET' && req.path === '/api/v2/bots/bot_disabled_mob/access') {
        return accessResp
      }
      if (req.method === 'DELETE' && req.path === '/api/v2/bots/bot_disabled_mob/friends/u_ext_mob') {
        removedFriend = true
        return undefined
      }
      if (req.method === 'DELETE' && req.path === '/api/v2/bots/bot_disabled_mob/groups/grp_ext_mob') {
        removedGroup = true
        return undefined
      }
      if (req.method === 'GET' && req.path === '/api/v2/bots/bot_hist_mob/history/sessions') {
        return {
          items: [{ roomKey: 'rk_mob_1', roomId: 'room_1', title: '移动历史会话' }],
          nextCursor: null
        }
      }
      if (req.method === 'GET' && req.path === '/api/v2/bots/bot_hist_mob/history/turns') {
        return {
          items: [{ turnId: 't_1', role: 'ASSISTANT', text: '历史只读输出', createdAt: '2026-12-24T12:00:00.000Z' }],
          nextCursor: null
        }
      }
      if (req.method === 'DELETE' && req.path.startsWith('/api/v2/bots/')) {
        const botId = req.path.slice('/api/v2/bots/'.length)
        const idx = botsDb.findIndex((b) => b.botId === botId)
        if (idx >= 0) botsDb.splice(idx, 1)
        return undefined
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    const wrapper = mount(V2BotManagementPanel, { props: { desktopLayout: false } })
    await flushPromises()

    // Enter L2
    await wrapper.get('[data-testid="v2-host-item-h_l3_mob"]').trigger('click')
    await flushPromises()

    // Open /access on disabled Bot -> renders in-container absolute inset-0 layer, sanitizes avatar, revokes without modal
    await wrapper.get('[data-testid="v2-bot-access-bot_disabled_mob"]').trigger('click')
    await flushPromises()
    const accessBackdrop = wrapper.get('[data-testid="v2-bot-access-backdrop"]')
    const accessPanel = wrapper.get('[data-testid="v2-bot-access-panel"]')
    expect(accessBackdrop.classes()).toContain('absolute')
    expect(accessBackdrop.classes()).toContain('inset-0')
    expect(accessBackdrop.classes()).not.toContain('fixed')
    expect(accessPanel.classes()).not.toContain('w-500px')
    expect(wrapper.find('[data-testid="v2-bot-access-friend-avatar-u_ext_mob"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="v2-bot-access-group-avatar-grp_ext_mob"]').exists()).toBe(true)

    await wrapper.get('[data-testid="v2-bot-access-remove-friend-u_ext_mob"]').trigger('click')
    await flushPromises()
    expect(removedFriend).toBe(true)
    expect(wrapper.find('[data-testid="v2-bot-access-friend-u_ext_mob"]').exists()).toBe(false)

    await wrapper.get('[data-testid="v2-bot-access-remove-group-grp_ext_mob"]').trigger('click')
    await flushPromises()
    expect(removedGroup).toBe(true)
    expect(wrapper.find('[data-testid="v2-bot-access-group-grp_ext_mob"]').exists()).toBe(false)

    // Return cleanly to L2
    await wrapper.get('[data-testid="v2-bot-access-close"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="v2-bot-access-panel"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="v2-mobile-bot-stage"]').exists()).toBe(true)

    // Open read-only history -> renders in-container layer, loads sessions & turns, returns cleanly to L2
    await wrapper.get('[data-testid="v2-bot-history-bot_hist_mob"]').trigger('click')
    await flushPromises()
    const historyBackdrop = wrapper.get('[data-testid="v2-bot-history-backdrop"]')
    const historyPanel = wrapper.get('[data-testid="v2-bot-history-panel"]')
    expect(historyBackdrop.classes()).toContain('absolute')
    expect(historyBackdrop.classes()).toContain('inset-0')
    expect(historyBackdrop.classes()).not.toContain('fixed')
    expect(historyPanel.classes()).not.toContain('w-500px')

    await wrapper.get('[data-testid="v2-bot-history-session-rk_mob_1"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="v2-bot-history-turn-0"]').text()).toContain('历史只读输出')

    await wrapper.get('[data-testid="v2-bot-history-close"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="v2-bot-history-panel"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="v2-mobile-bot-stage"]').exists()).toBe(true)

    // Deleting the active Bot while inside L3 (edit form) auto-closes L3 and returns to L2
    await wrapper.get('[data-testid="v2-bot-edit-bot_hist_mob"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="v2-bot-form"]').exists()).toBe(true)

    await botStore.deleteBot('bot_hist_mob')
    await flushPromises()
    expect(wrapper.find('[data-testid="v2-bot-form"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="v2-mobile-bot-stage"]').exists()).toBe(true)

    wrapper.unmount()
  })

  it('4) #640: unmounting mobile Bot tab clears accessBotId & historyBotId and remounting lands cleanly at L1 without stale L3 drawers', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const botAdminStore = useV2BotAdminStore()
    sessionStore.bindPlatform(platform)

    const host = makeHost({ hostId: 'h_tab_unmount', online: true, botCount: 1 })
    const bot = makeBot({ botId: 'bot_tab_unmount', hostId: 'h_tab_unmount', displayName: '切页恢复助手' })

    platform.mockControls!.setHttpHandler((req) => {
      if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/blocks') return { items: [] }
      if (req.method === 'GET' && req.path === '/api/v2/hosts') return { items: [host] }
      if (req.method === 'GET' && req.path === '/api/v2/bots') return { items: [bot] }
      if (req.method === 'GET' && req.path === '/api/v2/bots/bot_tab_unmount/access') {
        return { friends: [], groups: [] }
      }
      if (req.method === 'GET' && req.path === '/api/v2/bots/bot_tab_unmount/history/sessions') {
        return { items: [], nextCursor: null }
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })

    // 1) 打开共享管理 L3 后切走 Tab（卸载）-> accessBotId 清空，重新挂载停在 L1 且无 L3 残留
    const wrapper1 = mount(V2BotManagementPanel, { props: { desktopLayout: false } })
    await flushPromises()
    await wrapper1.get('[data-testid="v2-host-item-h_tab_unmount"]').trigger('click')
    await flushPromises()
    await wrapper1.get('[data-testid="v2-bot-access-bot_tab_unmount"]').trigger('click')
    await flushPromises()
    expect(botAdminStore.accessBotId).toBe('bot_tab_unmount')
    expect(wrapper1.find('[data-testid="v2-bot-access-panel"]').exists()).toBe(true)

    wrapper1.unmount()
    expect(botAdminStore.accessBotId).toBeNull()

    // 2) 重新挂载干净落在 L1；打开执行历史 L3 后切走 Tab（卸载）-> historyBotId 清空，再挂载仍干净落在 L1
    const wrapper2 = mount(V2BotManagementPanel, { props: { desktopLayout: false } })
    await flushPromises()
    expect(wrapper2.find('[data-testid="v2-mobile-host-stage"]').exists()).toBe(true)
    expect(wrapper2.find('[data-testid="v2-bot-access-panel"]').exists()).toBe(false)

    await wrapper2.get('[data-testid="v2-host-item-h_tab_unmount"]').trigger('click')
    await flushPromises()
    await wrapper2.get('[data-testid="v2-bot-history-bot_tab_unmount"]').trigger('click')
    await flushPromises()
    expect(botAdminStore.historyBotId).toBe('bot_tab_unmount')
    expect(wrapper2.find('[data-testid="v2-bot-history-panel"]').exists()).toBe(true)

    wrapper2.unmount()
    expect(botAdminStore.historyBotId).toBeNull()

    const wrapper3 = mount(V2BotManagementPanel, { props: { desktopLayout: false } })
    await flushPromises()
    expect(wrapper3.find('[data-testid="v2-mobile-host-stage"]').exists()).toBe(true)
    expect(wrapper3.find('[data-testid="v2-bot-history-panel"]').exists()).toBe(false)
    wrapper3.unmount()
  })
})
