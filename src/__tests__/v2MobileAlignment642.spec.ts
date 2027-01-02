import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import {
  makeBotDetail,
  makeHostSummary,
  makeRoomMember,
  makeRoomSummary,
  makeRoomView,
  makeServerMessage
} from '@/__tests__/helpers/v2Fixtures'
import {
  type MobileBackHistoryAdapter,
  provideMobileBackStack,
  useMobileBackEntry
} from '@/components/useMobileBackStack'
import V2QuickSearchModal from '@/components/V2QuickSearchModal.vue'
import V2RoomList from '@/components/V2RoomList.vue'
import { resetV2CoreContextForTest } from '@/core/context'
import { useV2BotStore } from '@/core/stores/bot'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2SessionStore } from '@/core/stores/session'
import type { ContactItemDto, NotificationItemDto, RoomMemberDto } from '@/core/types'
import { createPlatformContainer } from '@/platform'
import type { PublicUser } from '@/platform/contracts/auth'
import V2MobileShellView from '@/views/V2MobileShellView.vue'

interface FakeHistoryEntry {
  state: unknown
  url: string
}

function createFakeHistoryAdapter(options?: { initialState?: unknown; initialUrl?: string; asyncGo?: boolean }) {
  const entries: FakeHistoryEntry[] = [
    {
      state: options?.initialState ?? {
        back: '/v2/m/login',
        current: '/v2/m/chat',
        forward: null,
        position: 7,
        replaced: false,
        scroll: null
      },
      url: options?.initialUrl ?? 'http://localhost/#/v2/mobile/chat'
    }
  ]
  let index = 0
  let listeners: Array<(event?: { state?: unknown }) => void> = []
  const pendingPopStates: Array<() => void> = []

  const pushCalls: Array<{ state: unknown; url: string }> = []
  const goCalls: number[] = []

  const firePopState = (targetIndex: number) => {
    index = Math.max(0, Math.min(entries.length - 1, targetIndex))
    const currentState = entries[index]?.state ?? null
    for (const fn of [...listeners]) {
      fn({ state: currentState })
    }
  }

  const adapter: MobileBackHistoryAdapter = {
    getState: () => entries[index]?.state ?? null,
    getHref: () => entries[index]?.url ?? '',
    pushState: (state, url) => {
      pushCalls.push({ state, url })
      entries.splice(index + 1)
      entries.push({ state, url })
      index = entries.length - 1
    },
    go: (delta) => {
      goCalls.push(delta)
      const targetIndex = index + delta
      if (options?.asyncGo) {
        pendingPopStates.push(() => firePopState(targetIndex))
      } else {
        firePopState(targetIndex)
      }
    },
    onPopState: (listener) => {
      listeners.push(listener)
      return () => {
        listeners = listeners.filter((fn) => fn !== listener)
      }
    }
  }

  return {
    adapter,
    entries,
    pushCalls,
    goCalls,
    getIndex: () => index,
    getListenerCount: () => listeners.length,
    userBack: (steps = 1) => {
      firePopState(index - steps)
    },
    userForward: (steps = 1) => {
      firePopState(index + steps)
    },
    flushPendingGo: () => {
      while (pendingPopStates.length > 0) {
        const next = pendingPopStates.shift()
        next?.()
      }
    }
  }
}

function dispatchTouchPointerEvent(
  target: Element,
  type: 'pointerdown' | 'pointerup',
  init: { clientX?: number; clientY?: number; pointerId?: number } = {}
) {
  const event = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent
  Object.defineProperty(event, 'pointerType', { value: 'touch', configurable: true })
  Object.defineProperty(event, 'clientX', { value: init.clientX ?? 40, configurable: true })
  Object.defineProperty(event, 'clientY', { value: init.clientY ?? 40, configurable: true })
  Object.defineProperty(event, 'pointerId', { value: init.pointerId ?? 1, configurable: true })
  target.dispatchEvent(event)
  return event
}

describe('v2 #642 mobile alignment P2: back-stack navigation, unified search & regression suite', () => {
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
  // Group 1: useMobileBackStack core unit tests
  // =========================================================================
  describe('Group 1: useMobileBackStack core unit tests', () => {
    it('enforces 9-layer LIFO order, preserves Vue Router history.state/position & href, and no-ops without provider', async () => {
      const fake = createFakeHistoryAdapter()
      const scope = effectScope()
      const layers = Array.from({ length: 9 }, () => ref(false))
      const poppedOrder: number[] = []

      // Standalone no-provider call must be a safe no-op without throwing
      const orphanScope = effectScope()
      orphanScope.run(() => {
        useMobileBackEntry(
          () => true,
          () => {
            poppedOrder.push(-1)
          }
        )
      })
      orphanScope.stop()

      const handle = scope.run(() => {
        const h = provideMobileBackStack(fake.adapter)
        layers.forEach((flag, idx) => {
          useMobileBackEntry(
            () => flag.value,
            () => {
              poppedOrder.push(idx + 1)
              flag.value = false
            }
          )
        })
        return h
      })!

      try {
        for (let i = 0; i < layers.length; i += 1) {
          layers[i].value = true
          await nextTick()
        }

        expect(fake.pushCalls).toHaveLength(9)
        expect(fake.goCalls).toHaveLength(0)
        expect(fake.getIndex()).toBe(9)

        // Every pushed entry keeps Vue Router state & position=7 untouched and never mutates href
        for (let depth = 1; depth <= 9; depth += 1) {
          const call = fake.pushCalls[depth - 1]
          expect(call.url).toBe('http://localhost/#/v2/mobile/chat')
          expect(call.state).toEqual({
            back: '/v2/m/login',
            current: '/v2/m/chat',
            forward: null,
            position: 7,
            replaced: false,
            scroll: null,
            __v2BackSession: handle.sessionId,
            __v2BackDepth: depth
          })
        }

        // 9 consecutive user back actions pop strictly in LIFO order 9 -> 1
        for (let step = 0; step < 9; step += 1) {
          fake.userBack(1)
          await nextTick()
        }

        expect(poppedOrder).toEqual([9, 8, 7, 6, 5, 4, 3, 2, 1])
        expect(layers.every((flag) => flag.value === false)).toBe(true)
        expect(fake.getIndex()).toBe(0)
        expect(fake.goCalls).toHaveLength(0)
      } finally {
        scope.stop()
      }
    })

    it('coalesces same-frame 1 -> 0 -> 1 replacement with zero history calls and shields delayed programmatic popstate via pendingProgrammaticDepth', async () => {
      // 1) Same-frame replacement (e.g. quick search selects room): net delta === 0 -> 0 history calls
      const syncFake = createFakeHistoryAdapter()
      const scope1 = effectScope()
      const searchOpen = ref(false)
      const chatOpen = ref(false)
      const searchBacked = vi.fn(() => {
        searchOpen.value = false
      })
      const chatBacked = vi.fn(() => {
        chatOpen.value = false
      })

      scope1.run(() => {
        provideMobileBackStack(syncFake.adapter)
        useMobileBackEntry(() => searchOpen.value, searchBacked)
        useMobileBackEntry(() => chatOpen.value, chatBacked)
      })

      try {
        searchOpen.value = true
        await nextTick()
        expect(syncFake.pushCalls).toHaveLength(1)
        expect(syncFake.goCalls).toHaveLength(0)

        // Same-frame replacement: open chat and close search before post-flush
        chatOpen.value = true
        searchOpen.value = false
        await nextTick()

        expect(syncFake.pushCalls).toHaveLength(1)
        expect(syncFake.goCalls).toHaveLength(0)
        expect(chatOpen.value).toBe(true)
        expect(chatBacked).not.toHaveBeenCalled()

        // Pressing Back once now pops chat (not search)
        syncFake.userBack(1)
        await nextTick()
        expect(chatBacked).toHaveBeenCalledTimes(1)
        expect(searchBacked).not.toHaveBeenCalled()
        expect(chatOpen.value).toBe(false)
      } finally {
        scope1.stop()
      }

      // 2) Delayed async programmatic go(-1) popstate shielded by pendingProgrammaticDepth
      const asyncFake = createFakeHistoryAdapter({ asyncGo: true })
      const scope2 = effectScope()
      const layerA = ref(false)
      const layerB = ref(false)
      const backedA = vi.fn(() => {
        layerA.value = false
      })
      const backedB = vi.fn(() => {
        layerB.value = false
      })

      scope2.run(() => {
        provideMobileBackStack(asyncFake.adapter)
        useMobileBackEntry(() => layerA.value, backedA)
        useMobileBackEntry(() => layerB.value, backedB)
      })

      try {
        layerA.value = true
        await nextTick()
        expect(asyncFake.pushCalls).toHaveLength(1)

        // Programmatically close A -> triggers go(-1) whose popstate is still pending in browser queue
        layerA.value = false
        await nextTick()
        expect(asyncFake.goCalls).toEqual([-1])

        // Before programmatic popstate(0) fires, B opens (e.g. async openDirectChat resolved)
        layerB.value = true
        await nextTick()

        // Delayed programmatic popstate(0) arrives -> MUST be ignored, MUST NOT close B, and re-syncs depth to 1
        asyncFake.flushPendingGo()
        await nextTick()
        expect(backedA).not.toHaveBeenCalled()
        expect(backedB).not.toHaveBeenCalled()
        expect(layerB.value).toBe(true)
        expect(asyncFake.getIndex()).toBe(1)

        // Real user back press now closes B cleanly
        asyncFake.userBack(1)
        await nextTick()
        expect(backedB).toHaveBeenCalledTimes(1)
        expect(layerB.value).toBe(false)
      } finally {
        scope2.stop()
      }
    })

    it('bounces browser forward onto stale entries, restores depth when onBack returns false (confirmBusy), and never calls history.go on dispose/unmount', async () => {
      const fake = createFakeHistoryAdapter()
      const scope = effectScope()
      const chatOpen = ref(false)
      const settingsOpen = ref(false)
      const confirmOpen = ref(false)
      const confirmBusy = ref(false)
      const chatBacked = vi.fn(() => {
        chatOpen.value = false
      })
      const settingsBacked = vi.fn(() => {
        settingsOpen.value = false
      })
      const confirmBacked = vi.fn(() => {
        if (confirmBusy.value) return false
        confirmOpen.value = false
      })

      const handle = scope.run(() => {
        const h = provideMobileBackStack(fake.adapter)
        useMobileBackEntry(() => chatOpen.value, chatBacked)
        useMobileBackEntry(() => settingsOpen.value, settingsBacked)
        useMobileBackEntry(() => confirmOpen.value, confirmBacked)
        return h
      })!

      try {
        chatOpen.value = true
        await nextTick()
        settingsOpen.value = true
        await nextTick()
        confirmOpen.value = true
        await nextTick()
        expect(fake.getIndex()).toBe(3)

        // 1) confirmBusy === true -> onBack returns false -> modal stays open and depth 3 is immediately restored
        confirmBusy.value = true
        fake.userBack(1)
        await nextTick()
        expect(confirmBacked).toHaveBeenCalledTimes(1)
        expect(confirmOpen.value).toBe(true)
        expect(settingsBacked).not.toHaveBeenCalled()
        expect(fake.getIndex()).toBe(3)
        expect((fake.adapter.getState() as Record<string, unknown>).__v2BackDepth).toBe(3)

        // Unlock confirmBusy -> back closes confirm, then settings, then chat
        confirmBusy.value = false
        fake.userBack(1)
        await nextTick()
        expect(confirmOpen.value).toBe(false)
        expect(fake.getIndex()).toBe(2)

        fake.userBack(1)
        await nextTick()
        expect(settingsOpen.value).toBe(false)
        expect(fake.getIndex()).toBe(1)

        // 2) Browser forward from depth 1 onto stale depth 2 -> auto-bounces back to depth 1 via go(-1)
        const goCountBeforeForward = fake.goCalls.length
        fake.userForward(1)
        await nextTick()
        expect(fake.goCalls.slice(goCountBeforeForward)).toEqual([-1])
        expect(fake.getIndex()).toBe(1)
        expect(chatOpen.value).toBe(true)
        expect(chatBacked).not.toHaveBeenCalled()

        // Also test forward from depth 0 onto stale depth 2 -> auto-bounces via go(-2)
        fake.userBack(1)
        await nextTick()
        expect(chatOpen.value).toBe(false)
        expect(fake.getIndex()).toBe(0)
        const goCountAtZero = fake.goCalls.length
        fake.userForward(2)
        await nextTick()
        expect(fake.goCalls.slice(goCountAtZero)).toEqual([-2])
        expect(fake.getIndex()).toBe(0)

        // 3) Reopen 2 layers then dispose (unmount / logout) -> MUST NOT call history.go(-N) and must unbind popstate
        chatOpen.value = true
        await nextTick()
        settingsOpen.value = true
        await nextTick()
        expect(fake.getIndex()).toBe(2)
        const goCountBeforeDispose = fake.goCalls.length

        handle.dispose()
        chatOpen.value = false
        settingsOpen.value = false
        await nextTick()

        expect(fake.goCalls).toHaveLength(goCountBeforeDispose)
        expect(fake.getListenerCount()).toBe(0)
      } finally {
        scope.stop()
      }
    })
  })

  // =========================================================================
  // Group 2: V2MobileShellView back-stack integration & cross-tab smoke
  // =========================================================================
  describe('Group 2: V2MobileShellView back-stack integration & cross-tab smoke', () => {
    async function mountMobileShellFixture(options?: { holdRemoveRef?: { release: (() => void) | null } }) {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const chatStore = useV2ChatStore()
      sessionStore.bindPlatform(platform)

      const alice: PublicUser = {
        id: 'usr_alice_01',
        username: 'alice',
        displayName: 'Alice',
        avatarUrl: null,
        accountType: 'HUMAN'
      }
      const bob: PublicUser = {
        id: 'usr_bob_02',
        username: 'bob',
        displayName: 'Bob',
        avatarUrl: null,
        accountType: 'HUMAN'
      }
      const groupMembers: RoomMemberDto[] = [
        makeRoomMember({ userId: alice.id, role: 'OWNER', user: alice }),
        makeRoomMember({ userId: bob.id, role: 'MEMBER', user: bob })
      ]
      const host = makeHostSummary({ hostId: 'h_642_1', displayName: '回归测试主机', online: true, botCount: 1 })
      const bot = makeBotDetail({ botId: 'bot_642_1', hostId: 'h_642_1', displayName: '回归助手', enabled: true })
      const contacts: ContactItemDto[] = [{ user: bob, remark: null }]
      const notifications: NotificationItemDto[] = [
        {
          notificationId: 'n_642_1',
          kind: 'CONTACT_REQUEST_RECEIVED',
          subjectId: 'req_642_1',
          actorId: 'usr_charlie_03',
          status: 'PENDING',
          version: '1',
          seenAt: null,
          payload: { greeting: '你好，请求加为好友' },
          createdAt: '2026-12-30T08:00:00.000Z'
        }
      ]

      const groupRoom = makeRoomSummary({
        roomId: 'grp_642',
        roomType: 'GROUP',
        name: '返回栈回归群',
        ownerId: alice.id,
        myRole: 'OWNER',
        roomLastSeq: '2',
        readSeq: '2'
      })
      const dmRoom = makeRoomSummary({
        roomId: 'dm_bob_642',
        roomType: 'DIRECT',
        peerUserId: bob.id,
        name: 'Bob',
        ownerId: null,
        roomLastSeq: '1',
        readSeq: '1'
      })

      const roomsDb = [groupRoom]

      platform.mockControls!.setHttpHandler(async (req) => {
        if (req.method === 'GET' && req.path === '/api/v2/rooms') {
          return { items: [...roomsDb], nextCursor: null, botMode: 'ALL' }
        }
        if (req.method === 'GET' && req.path === '/api/v2/contacts') {
          return { items: contacts, nextCursor: null }
        }
        if (req.method === 'GET' && req.path === '/api/v2/notifications') {
          return { items: notifications, nextCursor: null }
        }
        if (req.method === 'GET' && req.path === '/api/v2/blocks') {
          return { items: [] }
        }
        if (req.method === 'GET' && req.path === '/api/v2/hosts') {
          return { items: [host] }
        }
        if (req.method === 'GET' && req.path === '/api/v2/bots') {
          return { items: [bot] }
        }
        if (req.method === 'GET' && req.path === '/api/v2/bots/bot_642_1/access') {
          return { friends: [], groups: [] }
        }
        if (req.method === 'GET' && req.path === '/api/v2/bots/bot_642_1/history/sessions') {
          return { items: [], nextCursor: null }
        }
        if (req.method === 'POST' && req.path === '/api/v2/rooms/direct') {
          if (!roomsDb.some((r) => r.roomId === dmRoom.roomId)) {
            roomsDb.push(dmRoom)
          }
          return {
            roomId: dmRoom.roomId,
            roomType: 'DIRECT',
            peerUserId: bob.id,
            memberEpoch: '1',
            membershipVersion: '1'
          }
        }
        if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_642/messages') {
          return {
            roomId: 'grp_642',
            memberEpoch: '1',
            membershipVersion: '1',
            roomLastSeq: '2',
            readSeq: '2',
            messages: [
              makeServerMessage({
                messageId: 'm_642_1',
                seq: '1',
                senderId: bob.id,
                kind: 'MIXED',
                body: {
                  text: '附带文档与图片',
                  attachments: [
                    {
                      kind: 'FILE',
                      attachmentId: 'att_file_642',
                      fileName: 'notes.txt',
                      contentType: 'text/plain',
                      byteSize: 32
                    },
                    {
                      kind: 'IMAGE',
                      attachmentId: 'att_img_642',
                      fileName: 'shot.png',
                      contentType: 'image/png',
                      byteSize: 128
                    }
                  ]
                }
              })
            ],
            activeRuns: [],
            hasMore: false
          }
        }
        if (req.method === 'GET' && req.path === '/api/v2/rooms/dm_bob_642/messages') {
          return {
            roomId: 'dm_bob_642',
            memberEpoch: '1',
            membershipVersion: '1',
            roomLastSeq: '1',
            readSeq: '1',
            messages: [],
            activeRuns: [],
            hasMore: false
          }
        }
        if (req.method === 'GET' && req.path.endsWith('/members')) {
          return { roomId: 'grp_642', membershipVersion: '1', items: groupMembers, nextCursor: null }
        }
        if (req.method === 'PUT' && req.path.endsWith('/read-position')) {
          const roomId = req.path.split('/')[4]
          return { roomId, readSeq: '2' }
        }
        if (req.method === 'DELETE' && req.path === '/api/v2/rooms/grp_642/members/usr_bob_02') {
          if (options?.holdRemoveRef) {
            await new Promise<void>((res) => {
              options.holdRemoveRef!.release = res
            })
          }
          return { roomId: 'grp_642', userId: bob.id, membershipVersion: '2' }
        }
        if (req.method === 'GET' && req.path.includes('/attachments/att_file_642/download-url')) {
          return { url: 'https://oss.example/notes.txt', expiresAt: '2099-01-01T00:00:00.000Z' }
        }
        return { items: [], nextCursor: null }
      })

      await sessionStore.login({ username: 'alice', password: 'password123' })
      await chatStore.syncRooms()

      const router = createRouter({
        history: createMemoryHistory(),
        routes: [
          { path: '/v2/mobile/chat', meta: { layoutMode: 'mobile' }, component: V2MobileShellView },
          { path: '/v2/mobile/login', meta: { layoutMode: 'mobile' }, component: { template: '<div />' } }
        ]
      })
      await router.push('/v2/mobile/chat')
      await router.isReady()

      const wrapper = mount(V2MobileShellView, {
        attachTo: document.body,
        global: { plugins: [router] }
      })
      await flushPromises()
      return { wrapper, router, sessionStore, chatStore }
    }

    it('pops Chat -> ActionSheet / FilePreview / Lightbox and Chat -> Settings -> GroupConfirm (respecting confirmBusy lock) cleanly via browser back', async () => {
      vi.useFakeTimers()
      const holdRemoveRef: { release: (() => void) | null } = { release: null }
      const { wrapper, router } = await mountMobileShellFixture({ holdRemoveRef })

      try {
        // 1) Enter group room (depth 1)
        await wrapper.get('[data-testid="v2-room-item-grp_642"]').trigger('click')
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-chat-pane"]').exists()).toBe(true)

        // 2) Long-press human message -> ActionSheet (depth 2) -> back closes ActionSheet only
        const humanRow = wrapper.get('[data-testid="v2-msg-bubble-m_642_1"]').element.firstElementChild as HTMLElement
        dispatchTouchPointerEvent(humanRow, 'pointerdown', { pointerId: 21 })
        vi.advanceTimersByTime(450)
        await flushPromises()
        expect(document.body.querySelector('[data-testid="v2-message-action-sheet"]')).not.toBeNull()

        window.history.go(-1)
        await flushPromises()
        expect(document.body.querySelector('[data-testid="v2-message-action-sheet"]')).toBeNull()
        expect(wrapper.find('[data-testid="v2-chat-pane"]').exists()).toBe(true)

        // 3) Nested Chat -> FilePreview (depth 2) -> Lightbox (depth 3) -> 2 backs return to FilePreview then Chat
        await wrapper.get('[data-testid="v2-attachment-preview-att_file_642"]').trigger('click')
        await flushPromises()
        expect(document.body.querySelector('[data-testid="v2-file-preview-dialog"]')).not.toBeNull()

        const previewDialog = wrapper.findComponent({ name: 'V2FilePreviewDialog' })
        previewDialog.vm.$emit('open-lightbox', {
          svgMarkup: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>',
          title: 'Preview Diagram'
        })
        await flushPromises()
        expect(document.body.querySelector('[data-testid="v2-image-lightbox"]')).not.toBeNull()

        window.history.go(-1)
        await flushPromises()
        expect(document.body.querySelector('[data-testid="v2-image-lightbox"]')).toBeNull()
        expect(document.body.querySelector('[data-testid="v2-file-preview-dialog"]')).not.toBeNull()

        window.history.go(-1)
        await flushPromises()
        expect(document.body.querySelector('[data-testid="v2-file-preview-dialog"]')).toBeNull()
        expect(wrapper.find('[data-testid="v2-chat-pane"]').exists()).toBe(true)

        // Direct image lightbox from chat message also closes cleanly on browser back
        await wrapper.get('[data-testid="v2-attachment-load-att_img_642"]').trigger('click')
        await flushPromises()
        await wrapper.get('[data-testid="v2-attachment-img-att_img_642"]').trigger('click')
        await flushPromises()
        expect(document.body.querySelector('[data-testid="v2-image-lightbox"]')).not.toBeNull()

        window.history.go(-1)
        await flushPromises()
        expect(document.body.querySelector('[data-testid="v2-image-lightbox"]')).toBeNull()
        expect(wrapper.find('[data-testid="v2-chat-pane"]').exists()).toBe(true)

        // 4) Chat (with unsent draft) -> Room Right Rail Drawer (depth 2) -> Group Confirm Modal (depth 3)
        await wrapper.get('[data-testid="v2-composer-input"]').setValue('返回后保留草稿')
        await wrapper.get('[data-testid="v2-chat-settings-toggle"]').trigger('click')
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-room-right-rail"]').exists()).toBe(true)

        await wrapper.get('[data-testid="v2-group-member-menu-usr_bob_02"]').trigger('click')
        await flushPromises()
        const removeSheetItem = document.body.querySelector(
          '[data-testid="v2-group-remove-usr_bob_02"]'
        ) as HTMLButtonElement | null
        expect(removeSheetItem).not.toBeNull()
        removeSheetItem!.click()
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-group-confirm-dialog"]').exists()).toBe(true)

        // While confirmBusy === true, browser back is rejected and modal remains open
        await wrapper.get('[data-testid="v2-group-confirm-ok"]').trigger('click')
        await nextTick()
        window.history.go(-1)
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-group-confirm-dialog"]').exists()).toBe(true)
        expect(wrapper.find('[data-testid="v2-room-right-rail"]').exists()).toBe(true)

        // Release busy request -> confirm closes cleanly; switch to 设置 tab & reopen confirm to verify 3-step back cascade
        holdRemoveRef.release?.()
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-group-confirm-dialog"]').exists()).toBe(false)

        await wrapper.get('[data-testid="v2-rail-tab-settings"]').trigger('click')
        await flushPromises()
        await wrapper.get('[data-testid="v2-group-dissolve"]').trigger('click')
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-group-confirm-dialog"]').exists()).toBe(true)

        // 3 consecutive browser backs: Confirm -> Drawer (draft preserved) -> Room List
        window.history.go(-1)
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-group-confirm-dialog"]').exists()).toBe(false)
        expect(wrapper.find('[data-testid="v2-room-right-rail"]').exists()).toBe(true)

        window.history.go(-1)
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-room-right-rail"]').exists()).toBe(false)
        expect(wrapper.find('[data-testid="v2-chat-pane"]').exists()).toBe(true)
        expect((wrapper.get('[data-testid="v2-composer-input"]').element as HTMLTextAreaElement).value).toBe(
          '返回后保留草稿'
        )

        window.history.go(-1)
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-chat-pane"]').exists()).toBe(false)
        expect(wrapper.find('[data-testid="v2-room-list"]').exists()).toBe(true)
        expect(router.currentRoute.value.path).toBe('/v2/mobile/chat')
      } finally {
        wrapper.unmount()
      }
    })

    it('supports Bot L3 -> L2 -> L1 back cascade, clears ghost entries on tab switch, handles Contacts @start-direct + Notifications badge, and avoids history.go on logout', async () => {
      const { wrapper, router, sessionStore } = await mountMobileShellFixture()

      try {
        // Notifications tab shows unread badge count
        expect(wrapper.get('[data-testid="v2-tab-notifications"]').text()).toContain('(1)')

        // 1) Bot Tab: L1 -> L2 -> L3 (access) -> 2 browser backs return to L2 then L1
        await wrapper.get('[data-testid="v2-tab-bot"]').trigger('click')
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-mobile-host-stage"]').exists()).toBe(true)

        await wrapper.get('[data-testid="v2-host-item-h_642_1"]').trigger('click')
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-mobile-bot-stage"]').exists()).toBe(true)

        await wrapper.get('[data-testid="v2-bot-access-bot_642_1"]').trigger('click')
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-bot-access-panel"]').exists()).toBe(true)

        window.history.go(-1)
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-bot-access-panel"]').exists()).toBe(false)
        expect(wrapper.find('[data-testid="v2-mobile-bot-stage"]').exists()).toBe(true)

        window.history.go(-1)
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-mobile-bot-stage"]').exists()).toBe(false)
        expect(wrapper.find('[data-testid="v2-mobile-host-stage"]').exists()).toBe(true)

        // 2) Re-enter L2 -> L3 (history), then switch bottom tab to Chat -> cleans 2 history levels in a single go(-2) with zero ghost entries
        await wrapper.get('[data-testid="v2-host-item-h_642_1"]').trigger('click')
        await flushPromises()
        await wrapper.get('[data-testid="v2-bot-history-bot_642_1"]').trigger('click')
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-bot-history-panel"]').exists()).toBe(true)

        const goSpy = vi.spyOn(window.history, 'go')
        await wrapper.get('[data-testid="v2-tab-chat"]').trigger('click')
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-room-list"]').exists()).toBe(true)
        expect(goSpy).toHaveBeenCalledWith(-2)
        goSpy.mockRestore()

        // 3) Contacts Tab @start-direct automatically switches to Chat tab and opens DM room; back returns to Room List
        await wrapper.get('[data-testid="v2-tab-contacts"]').trigger('click')
        await flushPromises()
        await wrapper.get('[data-testid="v2-contact-chat-usr_bob_02"]').trigger('click')
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-chat-pane"]').exists()).toBe(true)
        expect(wrapper.get('[data-testid="v2-chat-title"]').text()).toContain('Bob')

        window.history.go(-1)
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-chat-pane"]').exists()).toBe(false)
        expect(wrapper.find('[data-testid="v2-room-list"]').exists()).toBe(true)

        // 4) Logout while 2 layers deep MUST NOT invoke history.go(-N) and routes cleanly to /v2/m/login
        await wrapper.get('[data-testid="v2-room-item-grp_642"]').trigger('click')
        await flushPromises()
        await wrapper.get('[data-testid="v2-chat-settings-toggle"]').trigger('click')
        await flushPromises()

        const logoutGoSpy = vi.spyOn(window.history, 'go')
        await sessionStore.logout('user')
        await flushPromises()
        expect(logoutGoSpy).not.toHaveBeenCalled()
        expect(router.currentRoute.value.path).toBe('/v2/mobile/login')
      } finally {
        wrapper.unmount()
      }
    })
  })

  // =========================================================================
  // Group 3: Mobile unified search & desktop zero-regression
  // =========================================================================
  describe('Group 3: Mobile unified search & desktop zero-regression', () => {
    it('wires mobile V2RoomList trigger -> fullscreen V2QuickSearchModal (100dvh, safe-area, ArrowLeft, scrollable tabs), remote add-friend, and zero-race room/bot navigation', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const chatStore = useV2ChatStore()
      sessionStore.bindPlatform(platform)

      const host = makeHostSummary({ hostId: 'h_qs_642', displayName: '搜索主机', online: true, botCount: 1 })
      const bot = makeBotDetail({
        botId: 'bot_qs_642',
        hostId: 'h_qs_642',
        displayName: '搜索助手',
        description: '移动端统一搜索测试 Bot',
        enabled: true
      })
      const remoteUser: PublicUser = {
        id: 'u_remote_642',
        username: 'remote642',
        displayName: '远程新用户',
        avatarUrl: null,
        accountType: 'HUMAN'
      }
      const groupRoom = makeRoomSummary({
        roomId: 'grp_qs_642',
        roomType: 'GROUP',
        name: '统一搜索目标群',
        roomLastSeq: '1',
        readSeq: '1'
      })
      const friendRequests: string[] = []

      platform.mockControls!.setHttpHandler((req) => {
        if (req.method === 'GET' && req.path === '/api/v2/rooms') {
          return { items: [groupRoom], nextCursor: null, botMode: 'ALL' }
        }
        if (req.method === 'GET' && req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
        if (req.method === 'GET' && req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
        if (req.method === 'GET' && req.path === '/api/v2/blocks') return { items: [] }
        if (req.method === 'GET' && req.path === '/api/v2/hosts') return { items: [host] }
        if (req.method === 'GET' && req.path === '/api/v2/bots') return { items: [bot] }
        if (req.method === 'GET' && req.path === '/api/v2/users/search') {
          return { items: [remoteUser], nextCursor: null }
        }
        if (req.method === 'POST' && req.path === '/api/v2/contact-requests') {
          const body = req.body as { targetUserId: string }
          friendRequests.push(body.targetUserId)
          return {
            autoAccepted: false,
            contactRequest: {
              requestId: 'req_qs_642',
              requesterUserId: sessionStore.currentAccount!.id,
              targetUserId: body.targetUserId,
              greeting: null,
              status: 'PENDING',
              createdAt: '2026-12-30T08:00:00.000Z'
            }
          }
        }
        if (req.method === 'POST' && req.path === '/api/v2/rooms/direct') {
          const body = req.body as { peerUserId: string }
          return {
            roomId: `dm_${body.peerUserId}`,
            roomType: 'DIRECT',
            peerUserId: body.peerUserId,
            memberEpoch: '1',
            membershipVersion: '1'
          }
        }
        if (req.method === 'GET' && req.path.endsWith('/messages')) {
          const roomId = req.path.split('/')[4]
          return {
            roomId,
            memberEpoch: '1',
            membershipVersion: '1',
            roomLastSeq: '1',
            readSeq: '1',
            messages: [],
            activeRuns: [],
            hasMore: false
          }
        }
        if (req.method === 'PUT' && req.path.endsWith('/read-position')) {
          const roomId = req.path.split('/')[4]
          return { roomId, readSeq: '1' }
        }
        return { items: [], nextCursor: null }
      })

      await sessionStore.login({ username: 'alice', password: 'password123' })
      await chatStore.syncRooms()

      const router = createRouter({
        history: createMemoryHistory(),
        routes: [{ path: '/v2/m/chat', meta: { layoutMode: 'mobile' }, component: V2MobileShellView }]
      })
      await router.push('/v2/m/chat')
      await router.isReady()

      const wrapper = mount(V2MobileShellView, {
        attachTo: document.body,
        global: { plugins: [router] }
      })
      await flushPromises()

      try {
        // 1) Mobile V2RoomList exposes single full-width trigger without dual search input, and preserves 4 quick filters
        expect(wrapper.find('[data-testid="v2-rooms-search"]').exists()).toBe(false)
        const trigger = wrapper.get('[data-testid="v2-quick-search-trigger"]')
        expect(trigger.text()).toContain('搜索会话、群聊或账号 ID')
        expect(wrapper.findAll('[data-testid^="v2-room-filter-"]')).toHaveLength(4)

        // 2) Open fullscreen mobile V2QuickSearchModal
        await trigger.trigger('click')
        await flushPromises()

        const backdrop = wrapper.get('[data-testid="v2-quick-search-backdrop"]')
        const modal = wrapper.get('[data-testid="v2-quick-search-modal"]')
        expect(backdrop.classes()).toEqual(
          expect.arrayContaining(['fixed', 'inset-0', 'z-50', 'w-full', 'bg-v2-canvas', 'flex', 'flex-col'])
        )
        expect(modal.classes()).not.toContain('max-w-560px')
        expect(modal.find('kbd').exists()).toBe(false)
        expect(modal.find('footer').exists()).toBe(false)

        // Safe-area source contract (happy-dom strips env() from inline style)
        const quickSearchSrc = readFileSync(resolve(process.cwd(), 'src/components/V2QuickSearchModal.vue'), 'utf8')
        expect(quickSearchSrc).toContain("height: 'var(--v2-viewport-height, 100dvh)'")
        expect(quickSearchSrc).toContain("paddingTop: 'env(safe-area-inset-top)'")
        expect(quickSearchSrc).toContain("paddingBottom: 'env(safe-area-inset-bottom)'")

        // Left <ArrowLeft> back button reuses v2-quick-search-close; 4 scope tabs support horizontal scroll
        const closeBtn = wrapper.get('[data-testid="v2-quick-search-close"]')
        expect(closeBtn.element.parentElement?.firstElementChild).toBe(closeBtn.element)
        const tabBar = wrapper.get('[data-testid="v2-quick-search-tab-all"]').element.parentElement!
        expect(tabBar.classList.contains('overflow-x-auto')).toBe(true)
        expect(tabBar.classList.contains('whitespace-nowrap')).toBe(true)

        // Verify both back button and browser back close mobile search
        await closeBtn.trigger('click')
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-quick-search-modal"]').exists()).toBe(false)

        await trigger.trigger('click')
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-quick-search-modal"]').exists()).toBe(true)
        window.history.go(-1)
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-quick-search-modal"]').exists()).toBe(false)

        // 3) Reopen: verify local rooms, AI assistant, remote accountId search & add friend
        await trigger.trigger('click')
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-quick-search-room-grp_qs_642"]').exists()).toBe(true)
        expect(wrapper.find('[data-testid="v2-quick-search-bot-bot_qs_642"]').exists()).toBe(true)

        await wrapper.get('[data-testid="v2-quick-search-input"]').setValue('u_remote_642')
        await wrapper.get('[data-testid="v2-quick-search-submit"]').trigger('click')
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-quick-search-user-u_remote_642"]').exists()).toBe(true)

        await wrapper.get('[data-testid="v2-quick-search-add-u_remote_642"]').trigger('click')
        await flushPromises()
        expect(friendRequests).toEqual(['u_remote_642'])
        expect(wrapper.get('[data-testid="v2-quick-search-feedback"]').text()).toContain('好友申请已发送')

        // 4) Select local room from search -> same-frame 1 -> 0 -> 1 replacement with ZERO history.go calls
        await wrapper.get('[data-testid="v2-quick-search-input"]').setValue('')
        await nextTick()

        const selectGoSpy = vi.spyOn(window.history, 'go')
        await wrapper.get('[data-testid="v2-quick-search-room-grp_qs_642"]').trigger('click')
        await flushPromises()
        expect(selectGoSpy).not.toHaveBeenCalled()
        selectGoSpy.mockRestore()

        expect(wrapper.find('[data-testid="v2-quick-search-modal"]').exists()).toBe(false)
        expect(wrapper.find('[data-testid="v2-chat-pane"]').exists()).toBe(true)
        expect(wrapper.get('[data-testid="v2-chat-title"]').text()).toContain('统一搜索目标群')

        // Back once returns cleanly to room list
        window.history.go(-1)
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-chat-pane"]').exists()).toBe(false)
        expect(wrapper.find('[data-testid="v2-room-list"]').exists()).toBe(true)

        // 5) Reopen search -> start direct chat with AI Bot -> opens DM without history race; back returns to room list
        await wrapper.get('[data-testid="v2-quick-search-trigger"]').trigger('click')
        await flushPromises()
        await wrapper.get('[data-testid="v2-quick-search-bot-bot_qs_642"]').trigger('click')
        await flushPromises()

        expect(wrapper.find('[data-testid="v2-quick-search-modal"]').exists()).toBe(false)
        expect(wrapper.find('[data-testid="v2-chat-pane"]').exists()).toBe(true)
        expect(chatStore.activeRoomId).toBe('dm_bot_qs_642')

        window.history.go(-1)
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-chat-pane"]').exists()).toBe(false)
        expect(wrapper.find('[data-testid="v2-room-list"]').exists()).toBe(true)
      } finally {
        wrapper.unmount()
      }
    })

    it('preserves desktop V2RoomList inline search + Cmd+K button and desktop centered V2QuickSearchModal without regressions', () => {
      const rooms = [makeRoomView({ roomId: 'r_desk_642', displayName: '桌面群聊' })]

      const listWrapper = mount(V2RoomList, {
        props: {
          rooms,
          activeRoomId: null,
          loading: false,
          showShortcutHint: true
        }
      })
      try {
        expect(listWrapper.find('[data-testid="v2-rooms-search"]').exists()).toBe(true)
        expect(listWrapper.get('[data-testid="v2-quick-search-trigger"]').text().trim()).toBe('⌘K')
      } finally {
        listWrapper.unmount()
      }

      const modalWrapper = mount(V2QuickSearchModal, {
        props: {
          rooms,
          activeRoomId: null
        }
      })
      try {
        const modal = modalWrapper.get('[data-testid="v2-quick-search-modal"]')
        expect(modal.classes()).toContain('max-w-560px')
        expect(modal.find('kbd').text().trim()).toBe('Esc')
        expect(modal.find('footer').exists()).toBe(true)
        const closeBtn = modalWrapper.get('[data-testid="v2-quick-search-close"]')
        expect(closeBtn.element.parentElement?.firstElementChild).not.toBe(closeBtn.element)
      } finally {
        modalWrapper.unmount()
      }
    })
  })
})
