import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import { makeRoomSummary, makeRoomView, makeServerMessage, makeTimelineItem } from '@/__tests__/helpers/v2Fixtures'
import V2ChatComposer from '@/components/V2ChatComposer.vue'
import V2ChatPane from '@/components/V2ChatPane.vue'
import V2RoomList from '@/components/V2RoomList.vue'
import { bindV2CoreContext, resetV2CoreContextForTest } from '@/core/context'
import { useV2BotStore } from '@/core/stores/bot'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2SessionStore } from '@/core/stores/session'
import type { V2TimelineItem } from '@/core/types'
import { createPlatformContainer } from '@/platform'
import V2MobileShellView from '@/views/V2MobileShellView.vue'

function dispatchPointerEvent(
  target: Element,
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
  init: { pointerType?: string; clientX?: number; clientY?: number; pointerId?: number } = {}
) {
  const event = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent
  Object.defineProperty(event, 'pointerType', { value: init.pointerType ?? 'touch', configurable: true })
  Object.defineProperty(event, 'clientX', { value: init.clientX ?? 50, configurable: true })
  Object.defineProperty(event, 'clientY', { value: init.clientY ?? 50, configurable: true })
  Object.defineProperty(event, 'pointerId', { value: init.pointerId ?? 1, configurable: true })
  target.dispatchEvent(event)
  return event
}

describe('v2 #640 mobile alignment P0', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetV2CoreContextForTest()
    if (typeof localStorage !== 'undefined') localStorage.clear()
    if (typeof sessionStorage !== 'undefined') sessionStorage.clear()
  })

  afterEach(() => {
    vi.useRealTimers()
    useV2BotStore().stopRoomTaskPolling()
    useV2SessionStore().resetForTest()
    resetV2CoreContextForTest()
    vi.restoreAllMocks()
  })

  // =========================================================================
  // Group 1: V2MessageActionSheet + V2ChatPane (mobile long press, click swallow, sync mount scroll, desktop hover)
  // =========================================================================
  describe('Group 1: V2MessageActionSheet & V2ChatPane mobile touch interactions', () => {
    it('opens action sheet on 450ms touch long-press for copy/reply, cancels on 10px move / scroll / interactive child / mouse, swallows follow-up image click, and preserves desktop hover', async () => {
      vi.useFakeTimers()

      const writeText = vi.fn(async () => {})
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText }
      })

      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      bindV2CoreContext(platform)

      const imgMsg: V2TimelineItem = makeTimelineItem({
        key: 'msg:m_img_1',
        messageId: 'm_img_1',
        seq: '2',
        senderId: 'usr_bob_02',
        senderType: 'HUMAN',
        kind: 'MIXED',
        isSelf: false,
        body: {
          text: '带图真人消息',
          attachments: [
            {
              kind: 'IMAGE',
              attachmentId: 'img_lp_1',
              fileName: 'photo.png',
              contentType: 'image/png',
              byteSize: 2048
            }
          ]
        },
        text: '带图真人消息'
      })

      const unloadedImgMsg: V2TimelineItem = makeTimelineItem({
        key: 'msg:m_img_2',
        messageId: 'm_img_2',
        seq: '3',
        senderId: 'usr_bob_02',
        senderType: 'HUMAN',
        kind: 'MIXED',
        isSelf: false,
        body: {
          text: '',
          attachments: [
            {
              kind: 'IMAGE',
              attachmentId: 'img_lp_2',
              fileName: 'unloaded.png',
              contentType: 'image/png',
              byteSize: 1024
            }
          ]
        },
        text: ''
      })

      const wrapper = mount(V2ChatPane, {
        props: {
          room: makeRoomView({ roomId: 'rm_640_1', displayName: '移动测试群' }),
          timeline: [imgMsg, unloadedImgMsg],
          hasMore: false,
          loadingHistory: false,
          desktopLayout: false,
          currentUserId: 'usr_alice_01'
        }
      })

      try {
        // 移动端紧凑边距与真人行 -mx-6px 防溢出（移除 -mx-12px）
        const timelineEl = wrapper.get('[data-testid="v2-chat-timeline"]')
        expect(timelineEl.classes()).toContain('px-10px')
        expect(timelineEl.classes()).toContain('py-12px')
        expect(timelineEl.classes()).toContain('gap-12px')

        const bubbleEl = wrapper.get('[data-testid="v2-msg-bubble-m_img_1"]')
        const humanRow = bubbleEl.element.firstElementChild as HTMLElement
        expect(humanRow.classList.contains('-mx-6px')).toBe(true)
        expect(humanRow.classList.contains('px-6px')).toBe(true)
        expect(humanRow.classList.contains('py-6px')).toBe(true)
        expect(humanRow.classList.contains('-mx-12px')).toBe(false)
        expect(humanRow.classList.contains('select-none')).toBe(true)
        // 移动端不渲染桌面悬浮条
        expect(wrapper.find('[data-testid="v2-msg-copy-m_img_1"]').exists()).toBe(false)

        // 1) mouse 指针忽略
        dispatchPointerEvent(humanRow, 'pointerdown', { pointerType: 'mouse', clientX: 40, clientY: 40 })
        vi.advanceTimersByTime(500)
        await flushPromises()
        expect(document.body.querySelector('[data-testid="v2-message-action-sheet"]')).toBeNull()

        // 2) 10px 拖动位移取消
        dispatchPointerEvent(humanRow, 'pointerdown', { pointerType: 'touch', clientX: 40, clientY: 40, pointerId: 2 })
        dispatchPointerEvent(humanRow, 'pointermove', { pointerType: 'touch', clientX: 55, clientY: 40, pointerId: 2 })
        vi.advanceTimersByTime(500)
        await flushPromises()
        expect(document.body.querySelector('[data-testid="v2-message-action-sheet"]')).toBeNull()

        // 3) 滚动容器 scroll 取消
        dispatchPointerEvent(humanRow, 'pointerdown', { pointerType: 'touch', clientX: 40, clientY: 40, pointerId: 3 })
        timelineEl.element.dispatchEvent(new Event('scroll'))
        vi.advanceTimersByTime(500)
        await flushPromises()
        expect(document.body.querySelector('[data-testid="v2-message-action-sheet"]')).toBeNull()

        // 4) 交互子节点（<button>）不触发长按
        const loadBtn = wrapper.get('[data-testid="v2-attachment-load-img_lp_2"]').element
        dispatchPointerEvent(loadBtn, 'pointerdown', { pointerType: 'touch', clientX: 40, clientY: 40, pointerId: 4 })
        vi.advanceTimersByTime(500)
        await flushPromises()
        expect(document.body.querySelector('[data-testid="v2-message-action-sheet"]')).toBeNull()

        // 5) 450ms 触控长按弹出动作表 -> 复制与引用
        dispatchPointerEvent(humanRow, 'pointerdown', { pointerType: 'touch', clientX: 40, clientY: 40, pointerId: 5 })
        vi.advanceTimersByTime(449)
        await flushPromises()
        expect(document.body.querySelector('[data-testid="v2-message-action-sheet"]')).toBeNull()

        vi.advanceTimersByTime(1)
        await flushPromises()
        expect(document.body.querySelector('[data-testid="v2-message-action-sheet"]')).not.toBeNull()

        const copyBtn = document.body.querySelector('[data-testid="v2-msg-copy-m_img_1"]') as HTMLButtonElement
        expect(copyBtn).not.toBeNull()
        expect(copyBtn.className).toContain('min-h-44px')
        copyBtn.click()
        await flushPromises()
        expect(writeText).toHaveBeenCalledWith('带图真人消息')
        expect(document.body.querySelector('[data-testid="v2-message-action-sheet"]')).toBeNull()

        // 再次长按 -> 点击引用回复
        dispatchPointerEvent(humanRow, 'pointerdown', { pointerType: 'touch', clientX: 40, clientY: 40, pointerId: 6 })
        vi.advanceTimersByTime(450)
        await flushPromises()
        const replyBtn = document.body.querySelector('[data-testid="v2-msg-reply-m_img_1"]') as HTMLButtonElement
        replyBtn.click()
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-composer-reply-bar"]').exists()).toBe(true)
        expect(document.body.querySelector('[data-testid="v2-message-action-sheet"]')).toBeNull()

        // 6) 长按已加载图片后抬手紧随的 click 被一次性吞掉，不误开灯箱；后续正常轻点仍可打开灯箱
        await wrapper.get('[data-testid="v2-attachment-load-img_lp_1"]').trigger('click')
        await flushPromises()
        const imgEl = wrapper.get('[data-testid="v2-attachment-img-img_lp_1"]').element
        dispatchPointerEvent(imgEl, 'pointerdown', { pointerType: 'touch', clientX: 60, clientY: 60, pointerId: 7 })
        vi.advanceTimersByTime(450)
        await flushPromises()
        expect(document.body.querySelector('[data-testid="v2-message-action-sheet"]')).not.toBeNull()

        dispatchPointerEvent(imgEl, 'pointerup', { pointerType: 'touch', clientX: 60, clientY: 60, pointerId: 7 })
        imgEl.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        await flushPromises()
        expect(document.body.querySelector('[data-testid="v2-image-lightbox"]')).toBeNull()

        // Escape 关闭动作表后，正常轻点图片仍可打开灯箱
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
        await flushPromises()
        expect(document.body.querySelector('[data-testid="v2-message-action-sheet"]')).toBeNull()

        await wrapper.get('[data-testid="v2-attachment-img-img_lp_1"]').trigger('click')
        await flushPromises()
        expect(document.body.querySelector('[data-testid="v2-image-lightbox"]')).not.toBeNull()
      } finally {
        wrapper.unmount()
      }

      // 7) 桌面态（默认 desktopLayout: true）保留原有 hover 操作条与原始边距 class
      const desktopWrapper = mount(V2ChatPane, {
        props: {
          room: makeRoomView({ roomId: 'rm_640_desk' }),
          timeline: [imgMsg],
          hasMore: false,
          loadingHistory: false,
          currentUserId: 'usr_alice_01'
        }
      })
      try {
        expect(desktopWrapper.get('[data-testid="v2-chat-timeline"]').classes()).toContain('px-24px')
        const deskRow = desktopWrapper.get('[data-testid="v2-msg-bubble-m_img_1"]').element
          .firstElementChild as HTMLElement
        expect(deskRow.classList.contains('-mx-12px')).toBe(true)
        expect(desktopWrapper.find('[data-testid="v2-msg-copy-m_img_1"]').exists()).toBe(true)
        expect(desktopWrapper.find('[data-testid="v2-msg-reply-m_img_1"]').exists()).toBe(true)
      } finally {
        desktopWrapper.unmount()
      }
    })

    it('synchronously scrolls to bottom inside onMounted when room & timeline are already populated', () => {
      const origDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight')
      Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
        configurable: true,
        get(this: HTMLElement) {
          if (this.getAttribute?.('data-testid') === 'v2-chat-timeline') {
            return 640
          }
          return origDesc?.get ? origDesc.get.call(this) : 0
        }
      })

      const wrapper = mount(V2ChatPane, {
        props: {
          room: makeRoomView({ roomId: 'rm_sync_scroll' }),
          timeline: [makeTimelineItem({ messageId: 'm_s1', seq: '1', text: 'first' })],
          hasMore: false,
          loadingHistory: false,
          desktopLayout: false
        }
      })

      try {
        const scroller = wrapper.get('[data-testid="v2-chat-timeline"]').element as HTMLElement
        // 同步断言（未 await nextTick），确保不覆盖后续单测同步 scrollTop
        expect(scroller.scrollTop).toBe(640)
      } finally {
        wrapper.unmount()
        if (origDesc) {
          Object.defineProperty(HTMLElement.prototype, 'scrollHeight', origDesc)
        }
      }
    })
  })

  // =========================================================================
  // Group 2: V2RoomList ··· menu (grouped & filtered) + V2ChatComposer mobile Enter newline
  // =========================================================================
  describe('Group 2: V2RoomList mobile overflow menu & V2ChatComposer Enter behavior', () => {
    it('supports ··· menu in both grouped and filtered modes without bubbling select, toggles pin/mute, and closes on outside click / scroll / filter switch / room select', async () => {
      const rooms = [
        makeRoomView({
          roomId: 'r_grp_1',
          roomType: 'GROUP',
          name: '设计群',
          displayName: '设计群',
          pinned: false,
          muted: false
        }),
        makeRoomView({
          roomId: 'r_dir_1',
          roomType: 'DIRECT',
          name: 'Bob',
          displayName: 'Bob',
          peerUserId: 'usr_bob_02',
          pinned: true,
          muted: true
        })
      ]

      const wrapper = mount(V2RoomList, {
        props: {
          rooms,
          activeRoomId: null,
          loading: false,
          desktopLayout: false
        }
      })

      try {
        // 移动端滚动区底部带 pb-84px 防末行菜单裁切
        const scroller = wrapper.get('.v2-scroll')
        expect(scroller.classes()).toContain('pb-84px')

        // 1) 分组态：点击 ··· 不冒泡 select，弹出互斥菜单并可置顶/免打扰
        await wrapper.get('[data-testid="v2-room-menu-r_grp_1"]').trigger('click')
        expect(wrapper.emitted('select')).toBeUndefined()
        expect(wrapper.find('[data-testid="v2-room-menu-popover-r_grp_1"]').exists()).toBe(true)

        // 切开另一行菜单时前一个自动互斥关闭
        await wrapper.get('[data-testid="v2-room-menu-r_dir_1"]').trigger('click')
        expect(wrapper.find('[data-testid="v2-room-menu-popover-r_grp_1"]').exists()).toBe(false)
        expect(wrapper.find('[data-testid="v2-room-menu-popover-r_dir_1"]').exists()).toBe(true)

        // 点击取消置顶并自动关闭菜单
        await wrapper.get('[data-testid="v2-room-pin-r_dir_1"]').trigger('click')
        expect(wrapper.emitted('toggle-pin')).toEqual([['r_dir_1', false]])
        expect(wrapper.find('[data-testid="v2-room-menu-popover-r_dir_1"]').exists()).toBe(false)

        // 点击免打扰
        await wrapper.get('[data-testid="v2-room-menu-r_grp_1"]').trigger('click')
        await wrapper.get('[data-testid="v2-room-mute-r_grp_1"]').trigger('click')
        expect(wrapper.emitted('toggle-mute')).toEqual([['r_grp_1', true]])
        expect(wrapper.find('[data-testid="v2-room-menu-popover-r_grp_1"]').exists()).toBe(false)

        // 点击根容器关闭
        await wrapper.get('[data-testid="v2-room-menu-r_grp_1"]').trigger('click')
        await wrapper.get('[data-testid="v2-room-list"]').trigger('click')
        expect(wrapper.find('[data-testid="v2-room-menu-popover-r_grp_1"]').exists()).toBe(false)

        // 列表滚动关闭
        await wrapper.get('[data-testid="v2-room-menu-r_grp_1"]').trigger('click')
        scroller.element.dispatchEvent(new Event('scroll'))
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-room-menu-popover-r_grp_1"]').exists()).toBe(false)

        // 2) 筛选态：切换到「群聊」标签同时关闭旧菜单，且筛选态下 ··· 菜单完全可用
        await wrapper.get('[data-testid="v2-room-menu-r_grp_1"]').trigger('click')
        await wrapper.get('[data-testid="v2-room-filter-groups"]').trigger('click')
        expect(wrapper.find('[data-testid="v2-room-menu-popover-r_grp_1"]').exists()).toBe(false)

        await wrapper.get('[data-testid="v2-room-menu-r_grp_1"]').trigger('click')
        expect(wrapper.emitted('select')).toBeUndefined()
        expect(wrapper.find('[data-testid="v2-room-menu-popover-r_grp_1"]').exists()).toBe(true)

        // 点击会话行选房时自动关闭菜单并触发 select
        await wrapper.get('[data-testid="v2-room-item-r_grp_1"]').trigger('click')
        expect(wrapper.find('[data-testid="v2-room-menu-popover-r_grp_1"]').exists()).toBe(false)
        expect(wrapper.emitted('select')).toEqual([['r_grp_1']])
      } finally {
        wrapper.unmount()
      }
    })

    it('keeps Enter as newline with enterkeyhint="enter" on mobile and keeps Enter-to-send with enterkeyhint="send" on desktop', async () => {
      const baseProps = {
        room: makeRoomView({ roomId: 'r_comp_1' }),
        visibleBusyRuns: [],
        busySummaryText: '',
        roomUploads: [],
        activeReplyTarget: null,
        mentionableMembers: [],
        blockedSet: new Set<string>(),
        isDirectBotRoom: false,
        isBotDirectOff: false,
        muteBlocked: false,
        muteBannerText: '',
        canShowAttachmentButtons: true,
        canUploadAttachment: true,
        composerPlaceholder: '输入消息',
        resolveSenderLabel: (id: string) => id,
        isPositiveBotUser: () => false
      }

      // 移动端：enterkeyhint="enter"，按 Enter 不拦截不发送，点发送按钮发送
      const mobileWrapper = mount(V2ChatComposer, {
        props: { ...baseProps, desktopLayout: false }
      })
      try {
        const footer = mobileWrapper.get('[data-testid="v2-chat-composer"]')
        expect(footer.classes()).toContain('px-10px')
        expect(footer.classes()).toContain('pt-6px')

        const textarea = mobileWrapper.get('[data-testid="v2-composer-input"]')
        expect(textarea.attributes('enterkeyhint')).toBe('enter')
        await textarea.setValue('第一行')
        const enterEvent = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
        textarea.element.dispatchEvent(enterEvent)
        await flushPromises()
        expect(enterEvent.defaultPrevented).toBe(false)
        expect(mobileWrapper.emitted('send')).toBeUndefined()

        await mobileWrapper.get('[data-testid="v2-composer-send"]').trigger('click')
        expect(mobileWrapper.emitted('send')).toEqual([['第一行']])
      } finally {
        mobileWrapper.unmount()
      }

      // 桌面端（默认 desktopLayout: true）：enterkeyhint="send"，按 Enter 直接发送
      const desktopWrapper = mount(V2ChatComposer, {
        props: baseProps
      })
      try {
        const textarea = desktopWrapper.get('[data-testid="v2-composer-input"]')
        expect(textarea.attributes('enterkeyhint')).toBe('send')
        await textarea.setValue('桌面直发')
        const enterEvent = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
        textarea.element.dispatchEvent(enterEvent)
        await flushPromises()
        expect(enterEvent.defaultPrevented).toBe(true)
        expect(desktopWrapper.emitted('send')).toEqual([['桌面直发']])
      } finally {
        desktopWrapper.unmount()
      }
    })
  })

  // =========================================================================
  // Group 3: V2MobileShellView integration (fluid w-full, settings overlay preserves chat pane + blurs focus, cached room re-entry scrolls to bottom)
  // =========================================================================
  describe('Group 3: V2MobileShellView fluid width, settings overlay state retention, blur & cached room scroll', () => {
    it('uses fluid w-full without max-w-480px, preserves draft/reply across settings overlay with blur(), and scrolls to bottom on cached room re-entry', async () => {
      vi.useFakeTimers()

      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const chatStore = useV2ChatStore()
      sessionStore.bindPlatform(platform)

      const room = makeRoomSummary({ roomId: 'mob_640_r1', name: '移动状态群', roomLastSeq: '2', readSeq: '2' })

      platform.mockControls!.setHttpHandler((req) => {
        if (req.method === 'GET' && req.path === '/api/v2/rooms') {
          return { items: [room], nextCursor: null }
        }
        if (req.method === 'GET' && req.path === '/api/v2/rooms/mob_640_r1/messages') {
          return {
            roomId: 'mob_640_r1',
            memberEpoch: '1',
            membershipVersion: '1',
            roomLastSeq: '2',
            readSeq: '2',
            messages: [
              makeServerMessage({
                messageId: 'm_640_1',
                seq: '1',
                senderId: 'usr_bob_02',
                body: { text: '老消息 1' }
              }),
              makeServerMessage({
                messageId: 'm_640_2',
                seq: '2',
                senderId: 'usr_bob_02',
                body: { text: '老消息 2' }
              })
            ],
            activeRuns: [],
            hasMore: false
          }
        }
        if (req.method === 'PUT' && req.path === '/api/v2/rooms/mob_640_r1/read-position') {
          return { roomId: 'mob_640_r1', readSeq: '2' }
        }
        return { items: [], nextCursor: null, users: {} }
      })

      await sessionStore.login({ username: 'alice', password: 'password123' })
      await chatStore.syncRooms()

      const router = createRouter({
        history: createMemoryHistory(),
        routes: [
          { path: '/v2/m/chat', component: V2MobileShellView },
          { path: '/v2/m/login', component: { template: '<div />' } }
        ]
      })
      await router.push('/v2/m/chat')
      await router.isReady()

      const origScrollHeightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight')
      Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
        configurable: true,
        get(this: HTMLElement) {
          if (this.getAttribute?.('data-testid') === 'v2-chat-timeline') {
            return 880
          }
          return origScrollHeightDesc?.get ? origScrollHeightDesc.get.call(this) : 0
        }
      })

      const wrapper = mount(V2MobileShellView, {
        attachTo: document.body,
        global: { plugins: [router] }
      })

      try {
        await flushPromises()

        // 1) 流式 w-full 无 max-w-480px 与 border-x
        const mobileShell = wrapper.get('[data-testid="v2-mobile-shell"]')
        expect(mobileShell.classes()).toContain('w-full')
        expect(mobileShell.classes()).not.toContain('max-w-480px')
        expect(mobileShell.classes()).not.toContain('border-x')

        // 进入会话
        await wrapper.get('[data-testid="v2-room-item-mob_640_r1"]').trigger('click')
        await flushPromises()

        const chatPaneElBefore = wrapper.get('[data-testid="v2-chat-pane"]').element

        // 输入未发草稿，并通过长按动作表选中引用回复
        const textarea = wrapper.get('[data-testid="v2-composer-input"]')
        await textarea.setValue('未发送草稿内容')

        const humanRow = wrapper.get('[data-testid="v2-msg-bubble-m_640_2"]').element.firstElementChild as HTMLElement
        dispatchPointerEvent(humanRow, 'pointerdown', { pointerType: 'touch', clientX: 50, clientY: 50, pointerId: 11 })
        vi.advanceTimersByTime(450)
        await flushPromises()
        const replyBtn = document.body.querySelector('[data-testid="v2-msg-reply-m_640_2"]') as HTMLButtonElement
        replyBtn.click()
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-composer-reply-bar"]').exists()).toBe(true)

        // 聚焦输入框并打开房间设置 -> 触发 blur()，聊天窗不卸载，设置面板作为容器内覆盖层（w-full 无 w-320px）
        const textareaEl = textarea.element as HTMLTextAreaElement
        textareaEl.focus()
        const blurSpy = vi.spyOn(textareaEl, 'blur')

        await wrapper.get('[data-testid="v2-chat-settings-toggle"]').trigger('click')
        await flushPromises()

        expect(blurSpy).toHaveBeenCalledTimes(1)
        const settingsPanel = wrapper.get('[data-testid="v2-room-settings-panel"]')
        expect(settingsPanel.classes()).toContain('absolute')
        expect(settingsPanel.classes()).toContain('inset-0')
        expect(settingsPanel.classes()).toContain('z-30')
        expect(settingsPanel.classes()).toContain('w-full')
        expect(settingsPanel.classes()).toContain('border-l-0')
        expect(settingsPanel.classes()).not.toContain('w-320px')
        expect(wrapper.get('[data-testid="v2-chat-pane"]').element).toBe(chatPaneElBefore)

        // 关闭房间设置 -> 草稿与引用完整保留
        await wrapper.get('[data-testid="v2-settings-close"]').trigger('click')
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-room-settings-panel"]').exists()).toBe(false)
        expect((wrapper.get('[data-testid="v2-composer-input"]').element as HTMLTextAreaElement).value).toBe(
          '未发送草稿内容'
        )
        expect(wrapper.find('[data-testid="v2-composer-reply-bar"]').exists()).toBe(true)

        // 2) 返回会话列表后再次进入已缓存房间 -> onMounted 同步滚底至 880
        await wrapper.get('[data-testid="v2-chat-back"]').trigger('click')
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-chat-pane"]').exists()).toBe(false)

        await wrapper.get('[data-testid="v2-room-item-mob_640_r1"]').trigger('click')
        await flushPromises()
        const reopenedScroller = wrapper.get('[data-testid="v2-chat-timeline"]').element as HTMLElement
        expect(reopenedScroller.scrollTop).toBe(880)
      } finally {
        wrapper.unmount()
        if (origScrollHeightDesc) {
          Object.defineProperty(HTMLElement.prototype, 'scrollHeight', origScrollHeightDesc)
        }
      }
    })
  })
})
