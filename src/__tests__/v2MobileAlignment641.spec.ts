import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import {
  makeBotDetail,
  makeHostSummary,
  makeRoomMember,
  makeRoomSummary,
  makeRoomView,
  makeTaskEntry,
  makeTimelineItem
} from '@/__tests__/helpers/v2Fixtures'
import App from '@/App.vue'
import V2BotManagementPanel from '@/components/V2BotManagementPanel.vue'
import V2ChatPane from '@/components/V2ChatPane.vue'
import V2ProfilePane from '@/components/V2ProfilePane.vue'
import V2RoomRightRail from '@/components/V2RoomRightRail.vue'
import { loadRuntimeConfig, showMessageSeq } from '@/config/runtimeConfig'
import { resetV2CoreContextForTest } from '@/core/context'
import { useV2BotStore, type V2RunProgressEntry } from '@/core/stores/bot'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2SessionStore } from '@/core/stores/session'
import type { RoomMemberDto, V2RoomView, V2TimelineItem } from '@/core/types'
import { createPlatformContainer } from '@/platform'
import { V2HttpError } from '@/platform/contracts/http'
import V2AuthView from '@/views/V2AuthView.vue'
import V2MobileShellView from '@/views/V2MobileShellView.vue'

describe('v2 #641 mobile alignment P1: viewport safe-area, room settings shell & group modal polish', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetV2CoreContextForTest()
    if (typeof localStorage !== 'undefined') localStorage.clear()
    if (typeof sessionStorage !== 'undefined') sessionStorage.clear()
  })

  afterEach(async () => {
    useV2BotStore().stopRoomTaskPolling()
    useV2SessionStore().resetForTest()
    vi.restoreAllMocks()
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({ ok: false } as Response)
    await loadRuntimeConfig()
    vi.restoreAllMocks()
    resetV2CoreContextForTest()
  })

  // =========================================================================
  // Group 1: V2RoomRightRail + V2GroupRoomSettings + V2GroupMemberList (desktopLayout: false)
  // =========================================================================
  describe('Group 1: Mobile room settings header, centered group confirm modal & member action sheet', () => {
    it('renders mobile left back button reusing v2-settings-close, handles all 4 destructive actions in centered fixed modal with Escape/backdrop/error, and uses ··· action sheet on mobile', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const chatStore = useV2ChatStore()
      sessionStore.bindPlatform(platform)

      const requests: Array<{ method: string; path: string; body?: unknown }> = []
      let failNextRemove = false
      let holdNextRemove = false
      const heldRemoveRef: { release: (() => void) | null } = { release: null }

      const futureUntil = '2099-01-01T12:00:00.000Z'
      const members: RoomMemberDto[] = [
        makeRoomMember({
          userId: 'usr_alice_01',
          role: 'OWNER',
          user: { id: 'usr_alice_01', username: 'alice', displayName: 'Alice', avatarUrl: null, accountType: 'HUMAN' }
        }),
        makeRoomMember({
          userId: 'usr_bob_02',
          role: 'MEMBER',
          speakMutedUntil: futureUntil,
          user: { id: 'usr_bob_02', username: 'bob', displayName: 'Bob', avatarUrl: null, accountType: 'HUMAN' }
        }),
        makeRoomMember({
          userId: 'usr_charlie_03',
          role: 'MEMBER',
          user: {
            id: 'usr_charlie_03',
            username: 'charlie',
            displayName: 'Charlie',
            avatarUrl: null,
            accountType: 'HUMAN'
          }
        })
      ]

      platform.mockControls!.setHttpHandler(async (req) => {
        requests.push({ method: req.method, path: req.path, body: req.body })
        if (req.method === 'GET' && req.path === '/api/v2/rooms') {
          return {
            items: [makeRoomSummary({ roomId: 'grp_641', ownerId: 'usr_alice_01', myRole: 'OWNER' })],
            nextCursor: null
          }
        }
        if (req.method === 'GET' && req.path.endsWith('/members')) {
          return { roomId: 'grp_641', membershipVersion: '1', items: members, nextCursor: null }
        }
        if (req.method === 'DELETE' && req.path === '/api/v2/rooms/grp_641/members/usr_bob_02') {
          if (failNextRemove) {
            failNextRemove = false
            throw new V2HttpError(403, 'FORBIDDEN', '无权移出该成员', 'req_rm_403')
          }
          if (holdNextRemove) {
            holdNextRemove = false
            await new Promise<void>((resolve) => {
              heldRemoveRef.release = resolve
            })
          }
          return { roomId: 'grp_641', userId: 'usr_bob_02', membershipVersion: '2' }
        }
        if (req.method === 'PUT' && req.path === '/api/v2/rooms/grp_641/owner') {
          return { roomId: 'grp_641', ownerId: 'usr_charlie_03', membershipVersion: '3' }
        }
        if (req.method === 'DELETE' && req.path === '/api/v2/rooms/grp_641') {
          return { roomId: 'grp_641', dissolved: true, membershipVersion: '4' }
        }
        if (req.method === 'POST' && req.path === '/api/v2/rooms/grp_641/leave') {
          return { roomId: 'grp_641', active: false, memberEpoch: '1', membershipVersion: '5' }
        }
        return { items: [], nextCursor: null }
      })

      await sessionStore.login({ username: 'alice', password: 'password123' })
      await chatStore.syncRooms()
      chatStore.membersByRoom = { grp_641: members }

      const room: V2RoomView = makeRoomView({
        roomId: 'grp_641',
        name: '移动群管群',
        displayName: '移动群管群',
        ownerId: 'usr_alice_01',
        myRole: 'OWNER'
      })

      const wrapper = mount(V2RoomRightRail, {
        attachTo: document.body,
        props: { parentRoom: room, desktopLayout: false }
      })
      await flushPromises()

      try {
        // 1) 移动端顶栏：px-12px + 左侧返回按钮（复用 v2-settings-close）+ 底部安全区留白
        const header = wrapper.get('header')
        expect(header.classes()).toContain('px-12px')
        const closeBtn = wrapper.get('[data-testid="v2-settings-close"]')
        expect(closeBtn.text()).toContain('返回')
        expect(closeBtn.attributes('aria-label')).toBe('关闭话题与设置抽屉')
        await closeBtn.trigger('click')
        expect(wrapper.emitted('close')).toHaveLength(1)

        const railSrc = readFileSync(resolve(process.cwd(), 'src/components/V2RoomRightRail.vue'), 'utf8')
        expect(railSrc).toContain("paddingBottom: 'max(16px, env(safe-area-inset-bottom))'")

        // 2) 移动端成员行使用 ··· 按钮唤起 V2MessageActionSheet（含二级禁言动作表）
        await wrapper.get('[data-testid="v2-group-member-menu-usr_bob_02"]').trigger('click')
        await nextTick()
        const sheet = document.body.querySelector('[data-testid="v2-message-action-sheet"]')
        expect(sheet).not.toBeNull()
        const muteTrigger = document.body.querySelector<HTMLButtonElement>(
          '[data-testid="v2-group-mute-trigger-usr_bob_02"]'
        )
        expect(muteTrigger).not.toBeNull()
        muteTrigger!.click()
        await nextTick()
        expect(document.body.querySelector('[data-testid="v2-group-mute-opt-usr_bob_02-10m"]')).not.toBeNull()
        document.body.querySelector<HTMLButtonElement>('[data-testid="v2-message-action-sheet-cancel"]')?.click()
        await nextTick()

        // 3) 移出成员走居中弹窗（fixed inset-0 z-50，直渲不 Teleport），先测取消/遮罩/Escape，再测报错留窗与确认成功
        const openRemoveConfirm = async () => {
          await wrapper.get('[data-testid="v2-group-member-menu-usr_bob_02"]').trigger('click')
          await nextTick()
          document.body.querySelector<HTMLButtonElement>('[data-testid="v2-group-remove-usr_bob_02"]')?.click()
          await nextTick()
        }

        await openRemoveConfirm()
        const dialog = wrapper.get('[data-testid="v2-group-confirm-dialog"]')
        expect(dialog.classes()).toEqual(expect.arrayContaining(['fixed', 'inset-0', 'z-50']))
        expect(dialog.text()).toContain('确认移出群成员')
        expect(dialog.text()).toContain('Bob')
        expect(wrapper.get('[data-testid="v2-group-confirm-cancel"]').classes()).toEqual(
          expect.arrayContaining(['min-h-40px', 'px-14px', 'text-13px'])
        )
        expect(wrapper.get('[data-testid="v2-group-confirm-ok"]').classes()).toEqual(
          expect.arrayContaining(['min-h-40px', 'px-14px', 'text-13px'])
        )
        expect(requests.some((r) => r.method === 'DELETE' && r.path.includes('/members/'))).toBe(false)

        // 取消关闭
        await wrapper.get('[data-testid="v2-group-confirm-cancel"]').trigger('click')
        expect(wrapper.find('[data-testid="v2-group-confirm-dialog"]').exists()).toBe(false)

        // Escape 关闭
        await openRemoveConfirm()
        expect(wrapper.find('[data-testid="v2-group-confirm-dialog"]').exists()).toBe(true)
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
        await nextTick()
        expect(wrapper.find('[data-testid="v2-group-confirm-dialog"]').exists()).toBe(false)

        // 遮罩点击 @click.self 关闭
        await openRemoveConfirm()
        await wrapper.get('[data-testid="v2-group-confirm-dialog"]').trigger('click')
        expect(wrapper.find('[data-testid="v2-group-confirm-dialog"]').exists()).toBe(false)

        // 报错时弹窗内可见局部 confirmError，同时保留顶部 feedback 契约
        failNextRemove = true
        await openRemoveConfirm()
        await wrapper.get('[data-testid="v2-group-confirm-ok"]').trigger('click')
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-group-confirm-dialog"]').exists()).toBe(true)
        expect(wrapper.get('[data-testid="v2-group-confirm-error"]').text()).toContain('无权移出该成员')
        expect(wrapper.get('[data-testid="v2-settings-feedback"]').text()).toContain('无权移出该成员')

        // 确认忙态防重入与 Escape/遮罩锁定 -> 请求完成后关闭弹窗
        holdNextRemove = true
        await wrapper.get('[data-testid="v2-group-confirm-ok"]').trigger('click')
        await nextTick()
        expect((wrapper.get('[data-testid="v2-group-confirm-ok"]').element as HTMLButtonElement).disabled).toBe(true)
        expect((wrapper.get('[data-testid="v2-group-confirm-cancel"]').element as HTMLButtonElement).disabled).toBe(
          true
        )
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
        await wrapper.get('[data-testid="v2-group-confirm-dialog"]').trigger('click')
        expect(wrapper.find('[data-testid="v2-group-confirm-dialog"]').exists()).toBe(true)
        heldRemoveRef.release?.()
        await flushPromises()
        expect(
          requests.filter((r) => r.method === 'DELETE' && r.path === '/api/v2/rooms/grp_641/members/usr_bob_02')
        ).toHaveLength(2)
        expect(wrapper.find('[data-testid="v2-group-confirm-dialog"]').exists()).toBe(false)

        // 4) 转让群主居中弹窗 -> 确认成功
        await wrapper.get('[data-testid="v2-group-member-menu-usr_charlie_03"]').trigger('click')
        await nextTick()
        document.body
          .querySelector<HTMLButtonElement>('[data-testid="v2-group-transfer-owner-usr_charlie_03"]')
          ?.click()
        await nextTick()
        expect(wrapper.get('[data-testid="v2-group-confirm-dialog"]').text()).toContain('确认转让群主')
        await wrapper.get('[data-testid="v2-group-confirm-ok"]').trigger('click')
        await flushPromises()
        expect(requests.some((r) => r.method === 'PUT' && r.path === '/api/v2/rooms/grp_641/owner')).toBe(true)

        // 5) 切设置 Tab：解散群聊居中弹窗 -> 确认成功并 emit left-room
        await wrapper.get('[data-testid="v2-rail-tab-settings"]').trigger('click')
        await wrapper.get('[data-testid="v2-group-dissolve"]').trigger('click')
        expect(wrapper.get('[data-testid="v2-group-confirm-dialog"]').text()).toContain('确认解散群聊')
        await wrapper.get('[data-testid="v2-group-confirm-ok"]').trigger('click')
        await flushPromises()
        expect(requests.some((r) => r.method === 'DELETE' && r.path === '/api/v2/rooms/grp_641')).toBe(true)
        expect(wrapper.emitted('left-room')).toHaveLength(1)
      } finally {
        wrapper.unmount()
      }

      // 6) 普通成员退群居中弹窗 -> 确认成功；桌面端常驻右侧栏无返回顶栏
      const memberWrapper = mount(V2RoomRightRail, {
        props: {
          parentRoom: makeRoomView({ roomId: 'grp_641', ownerId: 'usr_charlie_03', myRole: 'MEMBER' }),
          desktopLayout: false
        }
      })
      try {
        await memberWrapper.get('[data-testid="v2-rail-tab-settings"]').trigger('click')
        await memberWrapper.get('[data-testid="v2-group-leave"]').trigger('click')
        expect(memberWrapper.get('[data-testid="v2-group-confirm-dialog"]').text()).toContain('确认退出群聊')
        await memberWrapper.get('[data-testid="v2-group-confirm-ok"]').trigger('click')
        await flushPromises()
        expect(requests.some((r) => r.method === 'POST' && r.path === '/api/v2/rooms/grp_641/leave')).toBe(true)
        expect(memberWrapper.emitted('left-room')).toHaveLength(1)
      } finally {
        memberWrapper.unmount()
      }

      chatStore.membersByRoom = { grp_641: members }
      const desktopWrapper = mount(V2RoomRightRail, {
        props: { parentRoom: room, desktopLayout: true }
      })
      await flushPromises()
      try {
        expect(desktopWrapper.find('[data-testid="v2-settings-close"]').exists()).toBe(false)
      } finally {
        desktopWrapper.unmount()
      }
    })
  })

  // =========================================================================
  // Group 2: V2ChatPane + V2TaskStatusItem (mobile header meta & touch targets)
  // =========================================================================
  describe('Group 2: Mobile chat header meta row & task/progress/outbox touch targets', () => {
    it('renders mobile second-line v2-chat-header-meta with member count/Bot summary, muted & seq, preserves desktop row-1 badge, and applies mobile touch target classes', async () => {
      const members: RoomMemberDto[] = [
        makeRoomMember({
          userId: 'usr_alice_01',
          role: 'OWNER',
          user: { id: 'usr_alice_01', username: 'alice', displayName: 'Alice', avatarUrl: null, accountType: 'HUMAN' }
        }),
        makeRoomMember({
          userId: 'bot_helper',
          role: 'BOT',
          user: {
            id: 'bot_helper',
            username: 'bot_helper',
            displayName: 'HelperBot',
            avatarUrl: null,
            accountType: 'BOT'
          }
        })
      ]

      const groupRoom = makeRoomView({
        roomId: 'grp_meta_641',
        roomType: 'GROUP',
        name: '移动顶栏群',
        displayName: '移动顶栏群',
        muted: true,
        readSeq: '3',
        roomLastSeq: '5'
      })

      const timeline: V2TimelineItem[] = [
        makeTimelineItem({
          key: 'msg:m_user_1',
          roomId: 'grp_meta_641',
          messageId: 'm_user_1',
          seq: '1',
          senderId: 'usr_alice_01',
          isSelf: true,
          text: '@HelperBot 查一下'
        }),
        makeTimelineItem({
          key: 'msg:m_bot_2',
          roomId: 'grp_meta_641',
          messageId: 'm_bot_2',
          seq: '2',
          senderId: 'bot_helper',
          senderType: 'BOT',
          isSelf: false,
          text: '这是 AI 回复正文'
        }),
        makeTimelineItem({
          key: 'outbox:c_fail_1',
          roomId: 'grp_meta_641',
          messageId: null,
          clientMessageId: 'c_fail_1',
          seq: null,
          senderId: 'usr_alice_01',
          isSelf: true,
          status: 'FAILED',
          errorCode: 'NETWORK_ERROR',
          text: '发送失败的消息'
        })
      ]

      const task = makeTaskEntry({
        roomId: 'grp_meta_641',
        messageId: 'm_user_1',
        targetBotId: 'bot_helper',
        runId: 'run_641',
        state: 'RUNNING'
      })

      const runProgress: V2RunProgressEntry[] = [
        {
          key: 'grp_meta_641::m_user_1::bot_helper',
          roomId: 'grp_meta_641',
          triggerMessageId: 'm_user_1',
          botId: 'bot_helper',
          chunkSeq: 1,
          phase: 'thinking',
          text: '正在思考...',
          firstSeenOrder: 1
        }
      ]

      // 1) 移动态：第 2 行渲染 v2-chat-header-meta（群人数/Bot 摘要 + 已免打扰），调试态拼接 v2-chat-header-seq
      const mobileWrapper = mount(V2ChatPane, {
        props: {
          room: groupRoom,
          timeline,
          hasMore: true,
          loadingHistory: false,
          desktopLayout: false,
          members,
          currentUserId: 'usr_alice_01',
          tasksByMessageId: { m_user_1: [task] },
          runProgress
        }
      })

      try {
        expect(showMessageSeq.value).toBe(false)
        const metaRow = mobileWrapper.get('[data-testid="v2-chat-header-meta"]')
        expect(metaRow.classes()).toEqual(expect.arrayContaining(['text-11px', 'text-v2-muted', 'mt-1px', 'truncate']))
        expect(metaRow.text()).toContain('2 位成员 · 已拉入 HelperBot')
        expect(metaRow.text()).toContain('· 已免打扰')
        expect(mobileWrapper.find('[data-testid="v2-chat-header-seq"]').exists()).toBe(false)

        // 开启调试 seq -> 仍在 v2-chat-header-meta 同排并保留 v2-chat-header-seq
        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
          ok: true,
          json: async () => ({ debug: { showMessageSeq: true } })
        } as Response)
        expect(await loadRuntimeConfig()).toBe(true)
        await nextTick()

        const seqSpan = mobileWrapper.get('[data-testid="v2-chat-header-seq"]')
        expect(metaRow.element.contains(seqSpan.element)).toBe(true)
        expect(seqSpan.text()).toContain('已读 seq=3 / 最新 seq=5')

        // 移动端触控热区 class 校验
        expect(mobileWrapper.get('[data-testid="v2-run-progress-cancel-m_user_1-bot_helper"]').classes()).toEqual(
          expect.arrayContaining(['min-h-34px', 'px-10px', 'py-6px', 'text-12px'])
        )
        expect(mobileWrapper.get('[data-testid="v2-msg-retry-c_fail_1"]').classes()).toEqual(
          expect.arrayContaining(['min-h-34px', 'px-10px', 'py-6px', 'text-12px'])
        )
        expect(mobileWrapper.get('[data-testid="v2-msg-discard-c_fail_1"]').classes()).toEqual(
          expect.arrayContaining(['min-h-34px', 'px-10px', 'py-6px', 'text-12px'])
        )
        expect(mobileWrapper.get('[data-testid="v2-task-refresh-m_user_1-bot_helper"]').classes()).toEqual(
          expect.arrayContaining(['min-h-34px', 'px-10px', 'py-6px', 'text-12px'])
        )
        expect(mobileWrapper.get('[data-testid="v2-task-cancel-m_user_1-bot_helper"]').classes()).toEqual(
          expect.arrayContaining(['min-h-34px', 'px-10px', 'py-6px', 'text-12px'])
        )
        expect(mobileWrapper.get('[data-testid="v2-chat-load-earlier"]').classes()).toContain('min-h-32px')
        expect(mobileWrapper.get('[data-testid="v2-ai-copy-m_bot_2"]').classes()).toContain('min-h-32px')
        expect(mobileWrapper.get('[data-testid="v2-msg-reply-m_bot_2"]').classes()).toContain('min-h-32px')
        expect(mobileWrapper.get('[data-testid="v2-ai-followup-m_bot_2"]').classes()).toContain('min-h-32px')
      } finally {
        mobileWrapper.unmount()
      }

      // 2) 桌面态：维持第 1 行 inline 徽章与原按钮尺寸（不渲染 v2-chat-header-meta）
      const desktopWrapper = mount(V2ChatPane, {
        props: {
          room: groupRoom,
          timeline,
          hasMore: true,
          loadingHistory: false,
          desktopLayout: true,
          members,
          currentUserId: 'usr_alice_01',
          tasksByMessageId: { m_user_1: [task] },
          runProgress
        }
      })

      try {
        expect(desktopWrapper.find('[data-testid="v2-chat-header-meta"]').exists()).toBe(false)
        expect(desktopWrapper.get('header').text()).toContain('2 位成员 · 已拉入 HelperBot')
        expect(
          desktopWrapper.get('[data-testid="v2-run-progress-cancel-m_user_1-bot_helper"]').classes()
        ).not.toContain('min-h-34px')
        expect(desktopWrapper.get('[data-testid="v2-task-refresh-m_user_1-bot_helper"]').classes()).not.toContain(
          'min-h-34px'
        )
        expect(desktopWrapper.get('[data-testid="v2-chat-load-earlier"]').classes()).not.toContain('min-h-32px')
      } finally {
        desktopWrapper.unmount()
      }
    })
  })

  // =========================================================================
  // Group 3: V2ProfilePane + V2MobileShellView + App + V2AuthView + V2BotHostColumn + V2BotManagementPanel
  // =========================================================================
  describe('Group 3: Profile Bot-hub jump, viewport safe-area single point & Host/Bot menu padding', () => {
    it('updates profile empty-Bot copy without stale Desktop/AIClaw wording and jumps from mobile Profile tab to Bot tab via v2-profile-open-bot-hub', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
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
          { path: '/v2/m/chat', meta: { layoutMode: 'mobile' }, component: V2MobileShellView },
          { path: '/v2/m/login', meta: { layoutMode: 'mobile' }, component: V2AuthView }
        ]
      })
      await router.push('/v2/m/chat')
      await router.isReady()

      // 独立检查非 modal 模式 V2ProfilePane 文案与按钮可见性
      const profileWrapper = mount(V2ProfilePane, { global: { plugins: [router] } })
      try {
        expect(profileWrapper.text()).toContain('尚未启用 Bot，可在 Bot 管理中心配置')
        expect(profileWrapper.text()).not.toContain('桌面端')
        expect(profileWrapper.text()).not.toContain('AIClaw')
        expect(profileWrapper.find('[data-testid="v2-profile-open-bot-hub"]').exists()).toBe(true)
      } finally {
        profileWrapper.unmount()
      }

      // 移动端 Shell 集成：进入「我」Tab -> 点击「管理配置」直达 Bot 管理 Tab
      const shellWrapper = mount(V2MobileShellView, { global: { plugins: [router] } })
      await flushPromises()

      try {
        // 单点顶部安全区：仅落在 V2MobileShellView 根容器（happy-dom 会剥离 style 中的 env()，同步校验模板源码契约）
        const mobileShellSrc = readFileSync(resolve(process.cwd(), 'src/views/V2MobileShellView.vue'), 'utf8')
        expect(mobileShellSrc).toContain(
          'height: var(--v2-viewport-height, 100dvh); padding-top: env(safe-area-inset-top)'
        )
        expect(shellWrapper.find('[data-testid="v2-shell-page"]').exists()).toBe(true)

        await shellWrapper.get('[data-testid="v2-tab-profile"]').trigger('click')
        await flushPromises()
        expect(shellWrapper.find('[data-testid="v2-profile-pane"]').exists()).toBe(true)
        expect(shellWrapper.find('[data-testid="v2-profile-open-bot-hub"]').exists()).toBe(true)

        await shellWrapper.get('[data-testid="v2-profile-open-bot-hub"]').trigger('click')
        await flushPromises()
        expect(shellWrapper.find('[data-testid="v2-mobile-bot-panel"]').exists()).toBe(true)
        expect(shellWrapper.find('[data-testid="v2-profile-pane"]').exists()).toBe(false)
      } finally {
        shellWrapper.unmount()
      }
    })

    it('enforces App.vue min-h-100dvh w-full, global border-box, single-point safe-area-inset-top, V2AuthView safe-area insets, and Host/Bot pure-CSS bottom padding', async () => {
      const root = process.cwd()

      // 1) App.vue 根节点使用 min-h-100dvh w-full（严禁 h-100dvh / overflow-hidden）
      const router = createRouter({
        history: createMemoryHistory(),
        routes: [{ path: '/', component: { template: '<div data-testid="dummy-view" />' } }]
      })
      await router.push('/')
      await router.isReady()
      const appWrapper = mount(App, { global: { plugins: [router] } })
      try {
        const rootDiv = appWrapper.element as HTMLElement
        expect(rootDiv.classList.contains('min-h-100dvh')).toBe(true)
        expect(rootDiv.classList.contains('w-full')).toBe(true)
        expect(rootDiv.classList.contains('h-100dvh')).toBe(false)
        expect(rootDiv.classList.contains('overflow-hidden')).toBe(false)
      } finally {
        appWrapper.unmount()
      }

      // 2) 全局 box-sizing: border-box 与单点顶部安全区（Shell 子组件禁止重复 env(safe-area-inset-top)）
      const tokensCss = readFileSync(resolve(root, 'src/styles/v2-daylight-tokens.css'), 'utf8')
      expect(tokensCss).toMatch(/\*,\s*\*::before,\s*\*::after\s*\{\s*box-sizing:\s*border-box;\s*\}/)

      const shellChildFiles = [
        'src/components/V2ChatPane.vue',
        'src/components/V2RoomList.vue',
        'src/components/V2RoomRightRail.vue',
        'src/components/V2ContactsPane.vue',
        'src/components/V2NotificationsPane.vue',
        'src/components/V2ProfilePane.vue',
        'src/components/V2BotManagementPanel.vue',
        'src/components/V2BotHostColumn.vue'
      ]
      for (const relPath of shellChildFiles) {
        const src = readFileSync(resolve(root, relPath), 'utf8')
        expect(src, `${relPath} must not duplicate env(safe-area-inset-top)`).not.toContain('env(safe-area-inset-top)')
      }

      // 3) 独立页 V2AuthView 自补顶/底安全区
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      sessionStore.bindPlatform(platform)
      const authRouter = createRouter({
        history: createMemoryHistory(),
        routes: [
          { path: '/v2/m/login', meta: { layoutMode: 'mobile' }, component: V2AuthView },
          { path: '/v2/m/chat', meta: { layoutMode: 'mobile' }, component: { template: '<div />' } }
        ]
      })
      await authRouter.push('/v2/m/login')
      await authRouter.isReady()
      const authWrapper = mount(V2AuthView, { global: { plugins: [authRouter] } })
      await flushPromises()
      try {
        expect(authWrapper.find('[data-testid="v2-auth-page"] > header').exists()).toBe(true)
        expect(authWrapper.find('[data-testid="v2-auth-page"] > footer').exists()).toBe(true)
        const authViewSrc = readFileSync(resolve(root, 'src/views/V2AuthView.vue'), 'utf8')
        expect(authViewSrc).toContain('padding-top: max(24px, env(safe-area-inset-top))')
        expect(authViewSrc).toContain('padding-bottom: max(18px, env(safe-area-inset-bottom))')
      } finally {
        authWrapper.unmount()
      }

      // 4) Host / Bot 列表底部纯 CSS 留白（pb-164px / pb-96px），禁用 getBoundingClientRect 翻转
      const host = makeHostSummary({ hostId: 'h_pad_641', displayName: '留白校验主机', online: true, botCount: 1 })
      const bot = makeBotDetail({ botId: 'bot_pad_641', hostId: 'h_pad_641', displayName: '留白校验 Bot' })
      platform.mockControls!.setHttpHandler((req) => {
        if (req.path === '/api/v2/hosts') return { items: [host] }
        if (req.path === '/api/v2/bots') return { items: [bot] }
        if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/blocks') return { items: [] }
        return {}
      })
      await sessionStore.login({ username: 'alice', password: 'password123' })

      const botPanelWrapper = mount(V2BotManagementPanel, { props: { desktopLayout: false } })
      await flushPromises()
      try {
        expect(botPanelWrapper.get('[data-testid="v2-host-list-column"]').classes()).toContain('pb-164px')
        await botPanelWrapper.get('[data-testid="v2-host-item-h_pad_641"]').trigger('click')
        await flushPromises()
        expect(botPanelWrapper.get('[data-testid="v2-bot-column"]').classes()).toContain('pb-96px')
      } finally {
        botPanelWrapper.unmount()
      }

      const hostColSrc = readFileSync(resolve(root, 'src/components/V2BotHostColumn.vue'), 'utf8')
      const botPanelSrc = readFileSync(resolve(root, 'src/components/V2BotManagementPanel.vue'), 'utf8')
      expect(hostColSrc).not.toContain('getBoundingClientRect')
      expect(botPanelSrc).not.toContain('getBoundingClientRect')
    })
  })
})
