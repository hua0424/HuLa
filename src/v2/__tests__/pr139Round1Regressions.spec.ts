import fs from 'node:fs'
import path from 'node:path'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import V2ChatPane from '@/v2/components/V2ChatPane.vue'
import { resolveAvatarDisplayUrl } from '@/v2/core/api'
import { resetV2CoreContextForTest } from '@/v2/core/context'
import { computeRoomUnreadCount, mergeNotificationsByVersion } from '@/v2/core/seq'
import { useV2ChatStore } from '@/v2/core/stores/chat'
import { useV2ContactsStore } from '@/v2/core/stores/contacts'
import { useV2SessionStore } from '@/v2/core/stores/session'
import {
  buildProfilePatchPayload,
  type NotificationItemDto,
  type RoomSummaryDto,
  type ServerMessageDto,
  type V2RoomView,
  type V2TimelineItem
} from '@/v2/core/types'
import { createPlatformContainer } from '@/v2/platform'
import { type HttpPort, SessionEpochStaleError } from '@/v2/platform/contracts/http'
import type { LocalMessageRecord } from '@/v2/platform/contracts/storage'
import type { WindowNotice, WindowPort } from '@/v2/platform/contracts/window'
import { createTauriAuthPort } from '@/v2/platform/native/tauriAuthPort'
import type { NativeBridge } from '@/v2/platform/native/tauriInvoke'
import { createTauriWsPort } from '@/v2/platform/native/tauriWsPort'
import { createPlatformContext } from '@/v2/platform/runtime'
import { SessionEpochController } from '@/v2/platform/sessionEpoch'
import { createObjectUrlRegistry } from '@/v2/platform/web/objectUrlRegistry'
import { createWebFilePort } from '@/v2/platform/web/webFilePort'
import { createWebWsPort, type WebSocketLike } from '@/v2/platform/web/webWsPort'
import V2AuthView from '@/v2/views/V2AuthView.vue'
import V2ShellView from '@/v2/views/V2ShellView.vue'

function makeDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeServerMessage(roomId: string, seq: number, senderId: string, text: string): ServerMessageDto {
  return {
    messageId: `msg_${roomId}_${seq}`,
    seq: String(seq),
    senderId,
    senderType: 'HUMAN',
    kind: 'TEXT',
    body: { text },
    mentions: [],
    inReplyTo: null,
    committedAt: `2026-12-11T10:00:${String(seq % 60).padStart(2, '0')}.000Z`,
    clientMessageId: undefined
  }
}

function makeRoomSummary(overrides: Partial<RoomSummaryDto> = {}): RoomSummaryDto {
  return {
    roomId: 'room_a',
    roomType: 'DIRECT',
    name: 'Bob',
    avatarUrl: null,
    peerUserId: 'usr_bob_02',
    ownerId: null,
    memberEpoch: '1',
    membershipVersion: '1',
    pinned: false,
    muted: false,
    roomLastSeq: '5',
    readSeq: '0',
    visibleUnreadCount: 5,
    previewMessage: makeServerMessage('room_a', 5, 'usr_bob_02', 'msg 5'),
    updatedAt: '2026-12-11T10:00:05.000Z',
    remark: null,
    ...overrides
  }
}

function makeLocalMessage(roomId: string, seq: number, senderId: string): LocalMessageRecord {
  return {
    messageId: `msg_${roomId}_${seq}`,
    roomId,
    seq: String(seq),
    senderId,
    senderType: 'HUMAN',
    kind: 'TEXT',
    bodyJson: JSON.stringify({ text: `m${seq}` }),
    mentionsJson: null,
    inReplyTo: null,
    committedAt: `2026-12-11T10:00:${String(seq % 60).padStart(2, '0')}.000Z`,
    clientMessageId: null
  }
}

function makeTimelineItem(seq: number, roomId = 'room_a'): V2TimelineItem {
  return {
    key: `msg:msg_${roomId}_${seq}`,
    roomId,
    messageId: `msg_${roomId}_${seq}`,
    clientMessageId: null,
    seq: String(seq),
    senderId: 'usr_bob_02',
    senderType: 'HUMAN',
    kind: 'TEXT',
    body: { text: `m${seq}` },
    text: `m${seq}`,
    mentions: [],
    inReplyTo: null,
    committedAt: `2026-12-11T10:00:${String(seq % 60).padStart(2, '0')}.000Z`,
    createdAtMs: 1765447200000 + seq * 1000,
    isSelf: false,
    status: 'SENT',
    errorCode: null
  }
}

function makeRoomView(roomId = 'room_a'): V2RoomView {
  return {
    roomId,
    roomType: 'DIRECT',
    name: 'Bob',
    avatarUrl: null,
    peerUserId: 'usr_bob_02',
    ownerId: null,
    memberEpoch: '1',
    membershipVersion: '1',
    pinned: false,
    muted: false,
    roomLastSeq: '10',
    serverUnreadCount: 0,
    previewJson: null,
    updatedAt: '2026-12-11T10:00:10.000Z',
    readSeq: '10',
    remark: null,
    peerUser: null,
    displayName: 'Bob',
    displayAvatarUrl: null,
    previewText: 'm10',
    unreadCount: 0
  }
}

function makeNotification(overrides: Partial<NotificationItemDto> = {}): NotificationItemDto {
  return {
    notificationId: 'notif_1',
    kind: 'CONTACT_REQUEST',
    subjectId: 'req_1',
    actorId: 'usr_bob_02',
    status: 'PENDING',
    version: '1',
    createdAt: '2026-12-11T10:00:00.000Z',
    seenAt: null,
    ...overrides
  }
}

function createTestRouter(initialPath: string) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/v2/login', component: { template: '<div />' } },
      { path: '/v2/chat', component: { template: '<div />' } }
    ]
  })
  void router.push(initialPath)
  return router
}

describe('PR #139 Round-1 review regressions (3 P0 + 5 P1 + P2)', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetV2CoreContextForTest()
  })

  // =========================================================================
  // P0-1: Account-switch sessionEpoch isolation & synchronous store clearing
  // =========================================================================
  describe('P0-1: Account-switch sessionEpoch isolation', () => {
    it('synchronously clears chat, contacts and evidence stores on epoch bump without async race', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const chatStore = useV2ChatStore()
      const contactsStore = useV2ContactsStore()
      const ctx = sessionStore.bindPlatform(platform)

      platform.mockControls!.setHttpHandler((req) => {
        if (req.path === '/api/v2/rooms') return { items: [makeRoomSummary()], nextCursor: null }
        if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/notifications') return { items: [makeNotification()], nextCursor: null }
        if (req.path === '/api/v2/blocks') return { items: [] }
        if (req.path === '/api/v2/users/batch') return { users: {} }
        return {}
      })

      await sessionStore.login({ username: 'alice', password: 'password123' })
      await chatStore.syncRooms()
      await contactsStore.refreshNotifications()
      expect(Object.keys(chatStore.roomsById)).toEqual(['room_a'])
      expect(contactsStore.notifications).toHaveLength(1)
      expect(ctx.evidence.list().length).toBeGreaterThan(0)

      // 同步推进 epoch（模拟切号）：无需 await 任何微任务，旧号内存状态已立刻清零
      platform.sessionEpoch.bump('switch_to_bob')
      expect(Object.keys(chatStore.roomsById)).toHaveLength(0)
      expect(contactsStore.notifications).toHaveLength(0)
      expect(ctx.evidence.list()).toHaveLength(0)

      // 立刻写入新号数据，随后等待所有微任务，确保不会有延迟异步 reset 误清 B 状态
      chatStore.roomsById = {
        room_b: {
          roomId: 'room_b',
          roomType: 'DIRECT',
          name: 'Charlie',
          avatarUrl: null,
          peerUserId: 'usr_charlie',
          ownerId: null,
          memberEpoch: '1',
          membershipVersion: '1',
          pinned: false,
          muted: false,
          roomLastSeq: '1',
          serverUnreadCount: 0,
          previewJson: null,
          updatedAt: '2026-12-11T10:01:00.000Z'
        }
      }
      await flushPromises()
      expect(Object.keys(chatStore.roomsById)).toEqual(['room_b'])
    })

    it('guards changePassword across await so switching A -> B never logs out B', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      sessionStore.bindPlatform(platform)

      const pwdDeferred = makeDeferred<void>()
      platform.mockControls!.setHttpHandler(async (req) => {
        if (req.path === '/api/v2/me/password') {
          await pwdDeferred.promise
          return {}
        }
        if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/blocks') return { items: [] }
        return {}
      })

      await sessionStore.login({ username: 'alice', password: 'password123' })
      const pwdPromise = sessionStore.changePassword('password123', 'newpass123')

      // 改密在途切号至 bob
      await sessionStore.login({ username: 'bob', password: 'password123' })
      const bobEpoch = sessionStore.sessionEpoch
      expect(sessionStore.currentAccount?.username).toBe('bob')

      // 旧号 A 的改密请求迟到返回：必须抛 SessionEpochStaleError，绝不能登出 B
      pwdDeferred.resolve()
      await expect(pwdPromise).rejects.toBeInstanceOf(SessionEpochStaleError)
      expect(sessionStore.isAuthenticated).toBe(true)
      expect(sessionStore.currentAccount?.username).toBe('bob')
      expect(sessionStore.sessionEpoch).toBe(bobEpoch)
    })
  })

  // =========================================================================
  // P0-2: Windows /v2/login entry & two-window transitions
  // =========================================================================
  describe('P0-2: Windows /v2/login entry and two-window convergence', () => {
    it('configures Windows cold-start login window to /v2/login with native decorations', () => {
      const confPath = path.resolve(process.cwd(), 'src-tauri/tauri.windows.conf.json')
      const conf = JSON.parse(fs.readFileSync(confPath, 'utf8'))
      const loginWin = conf.app.windows.find((w: { label: string }) => w.label === 'login')
      expect(loginWin).toBeDefined()
      expect(loginWin.url).toBe('/v2/login')
      expect(loginWin.decorations).toBe(true)
      expect(loginWin.visible).toBe(true)
    })

    it('V2AuthView on Windows opens home window instead of routing inside login window', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'tauri-windows' })
      platform.mockControls!.setHttpHandler((req) => {
        if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/blocks') return { items: [] }
        return {}
      })

      const sessionStore = useV2SessionStore()
      sessionStore.bindPlatform(platform)

      const router = createTestRouter('/v2/login')
      await router.isReady()
      const replaceSpy = vi.spyOn(router, 'replace')

      const wrapper = mount(V2AuthView, {
        global: { plugins: [router] }
      })
      await flushPromises()

      await wrapper.get('[data-testid="v2-auth-username"]').setValue('alice')
      await wrapper.get('[data-testid="v2-auth-password"]').setValue('password123')
      await wrapper.get('form').trigger('submit')
      await flushPromises()

      expect(platform.mockControls!.getWindowEvents().some((e) => e.action === 'openHomeAndCloseLogin')).toBe(true)
      expect(replaceSpy).not.toHaveBeenCalledWith('/v2/chat')
      wrapper.unmount()
    })

    it('V2ShellView on Windows opens login window when unauthenticated and changePassword triggers window switch', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'tauri-windows' })
      const sessionStore = useV2SessionStore()
      sessionStore.bindPlatform(platform)

      const router = createTestRouter('/v2/chat')
      await router.isReady()
      const replaceSpy = vi.spyOn(router, 'replace')

      const wrapper = mount(V2ShellView, {
        global: { plugins: [router] }
      })
      // P2: 首帧未登录时应直接处于 initializing 加载态而非闪现桌面壳
      expect(wrapper.find('[data-testid="v2-shell-loading"]').exists()).toBe(true)
      await flushPromises()

      expect(platform.mockControls!.getWindowEvents().some((e) => e.action === 'openLoginAndCloseHome')).toBe(true)
      expect(replaceSpy).not.toHaveBeenCalledWith('/v2/login')
      wrapper.unmount()

      // 验证 tauriAuthPort 在 reason === 'switch'（改密）时同样切回 login 窗并携带 PASSWORD_CHANGED 提示
      const notices: Array<WindowNotice | undefined> = []
      const windowPort: WindowPort = {
        openHomeAndCloseLogin: vi.fn(async () => {}),
        openLoginAndCloseHome: vi.fn(async (n?: WindowNotice) => {
          notices.push(n)
        })
      }
      const epoch = new SessionEpochController()
      epoch.syncAuthoritative(2, 'init')
      const bridge: NativeBridge = {
        invoke: vi.fn(async (cmd: string) => {
          if (cmd === 'v2_session_invalidate') return 3
          return null
        }) as NativeBridge['invoke'],
        listen: vi.fn(async () => () => {})
      }
      const stubHttp = {
        request: vi.fn(async () => ({ data: {}, requestId: 'r1', status: 204 })),
        onUnauthorized: vi.fn(() => () => {})
      } as unknown as HttpPort
      const auth = createTauriAuthPort({
        deploymentKey: 'https://chat.example',
        apiBaseUrl: 'https://chat.example',
        runtime: createPlatformContext('tauri-windows'),
        sessionEpoch: epoch,
        http: stubHttp,
        ws: {
          getState: () => 'DISCONNECTED',
          connect: vi.fn(async () => {}),
          disconnect: vi.fn(async () => {}),
          send: vi.fn(async () => {}),
          onFrame: () => () => {},
          onStateChange: () => () => {}
        },
        window: windowPort,
        bridge
      })

      await auth.logout('switch', { code: 'PASSWORD_CHANGED', message: '密码已修改', level: 'info' })
      expect(windowPort.openLoginAndCloseHome).toHaveBeenCalledTimes(1)
      expect(notices[0]?.code).toBe('PASSWORD_CHANGED')
    })
  })

  // =========================================================================
  // P0-3: Avatar URL strict allowlist
  // =========================================================================
  describe('P0-3: Avatar URL strict allowlist', () => {
    it('rejects javascript:, data:, file:, protocol-relative //evil and traversal while allowing safe whitelist', () => {
      const dangerous = [
        'javascript:alert(1)',
        'JAVASCRIPT:alert(1)',
        'data:image/svg+xml,<svg onload=alert(1)>',
        'file:///C:/Windows/win.ini',
        'vbscript:msgbox(1)',
        '//evil.example/avatar.png',
        'blob:javascript:alert(1)',
        '/api/v2/assets/avatars/../../etc/passwd',
        '/api/v2/assets/avatars/%2e%2e/secret',
        'relative/no-leading-slash.png',
        'ftp://cdn.example/a.png',
        'https://user:pass@cdn.example/a.png'
      ]
      for (const bad of dangerous) {
        expect(resolveAvatarDisplayUrl(bad, 'https://api.example')).toBeNull()
        expect(resolveAvatarDisplayUrl(bad, '')).toBeNull()
      }

      expect(resolveAvatarDisplayUrl('/api/v2/assets/avatars/av_1.png', '')).toBe('/api/v2/assets/avatars/av_1.png')
      expect(resolveAvatarDisplayUrl('/api/v2/assets/avatars/av_1.png', 'https://api.example')).toBe(
        'https://api.example/api/v2/assets/avatars/av_1.png'
      )
      expect(resolveAvatarDisplayUrl('https://cdn.example/avatar.webp', '')).toBe('https://cdn.example/avatar.webp')
      expect(resolveAvatarDisplayUrl('http://127.0.0.1:8080/a.png', '')).toBe('http://127.0.0.1:8080/a.png')
      expect(resolveAvatarDisplayUrl('blob:https://app.example/1234-5678', '')).toBe(
        'blob:https://app.example/1234-5678'
      )
      expect(resolveAvatarDisplayUrl('asset://localhost/avatar.png', '')).toBe('asset://localhost/avatar.png')
    })

    it('restricts PATCH /api/v2/me/profile avatarUrl writes to /api/v2/assets/avatars/... or explicit null', () => {
      expect(buildProfilePatchPayload({ avatarUrl: '/api/v2/assets/avatars/av_1.png' })).toEqual({
        avatarUrl: '/api/v2/assets/avatars/av_1.png'
      })
      expect(buildProfilePatchPayload({ avatarUrl: null })).toEqual({ avatarUrl: null })
      expect(() => buildProfilePatchPayload({ avatarUrl: '' })).toThrow()
      expect(() => buildProfilePatchPayload({ avatarUrl: 'https://evil.example/a.png' })).toThrow()
      expect(() => buildProfilePatchPayload({ avatarUrl: 'javascript:alert(1)' })).toThrow()
      expect(() => buildProfilePatchPayload({ avatarUrl: '/api/v2/assets/avatars/../x.png' })).toThrow()
    })
  })

  // =========================================================================
  // P1-1 (#538 P1-4): webFilePort.pickFiles cancel & focus fallback
  // =========================================================================
  describe('P1-1: webFilePort pickFiles cancel and focus fallback', () => {
    const createPort = (pickerCancelFallbackMs = 30) => {
      const epoch = new SessionEpochController()
      epoch.bump('init')
      const registry = createObjectUrlRegistry({ sessionEpoch: epoch })
      const storage = {
        getAttachment: vi.fn(async () => null),
        upsertAttachment: vi.fn(async () => {})
      } as unknown as Parameters<typeof createWebFilePort>[0]['storage']
      return createWebFilePort({
        apiBaseUrl: '',
        sessionEpoch: epoch,
        storage,
        objectUrlRegistry: registry,
        getCsrfToken: () => 'csrf_test',
        pickerCancelFallbackMs
      })
    }

    it('resolves [] and removes input element when native cancel event fires', async () => {
      const port = createPort()
      const beforeInputs = document.body.querySelectorAll('input[type="file"]').length

      const pickPromise = port.pickFiles({ accept: 'image', multiple: false, maxBytes: 2 * 1024 * 1024 })
      const input = document.body.querySelector('input[type="file"]') as HTMLInputElement
      expect(input).not.toBeNull()

      input.dispatchEvent(new Event('cancel'))
      await expect(pickPromise).resolves.toEqual([])
      expect(document.body.querySelectorAll('input[type="file"]').length).toBe(beforeInputs)
    })

    it('resolves [] and removes input element via window focus fallback when cancel event is absent', async () => {
      vi.useFakeTimers()
      try {
        const port = createPort(40)
        const pickPromise = port.pickFiles({ accept: 'image', multiple: false, maxBytes: 2 * 1024 * 1024 })
        expect(document.body.querySelector('input[type="file"]')).not.toBeNull()

        window.dispatchEvent(new Event('focus'))
        vi.advanceTimersByTime(50)

        await expect(pickPromise).resolves.toEqual([])
        expect(document.body.querySelector('input[type="file"]')).toBeNull()
      } finally {
        vi.useRealTimers()
      }
    })
  })

  // =========================================================================
  // P1-2 (#538 P1-5): WS concurrent connect guard & single-flight listeners
  // =========================================================================
  describe('P1-2: WS concurrent connect guard and tauriWsPort single-flight listeners', () => {
    it('webWsPort coalesces concurrent connect() and aborts zombie socket on disconnect() mid-ticket', async () => {
      const epoch = new SessionEpochController()
      epoch.bump('init')
      const ticketDeferred = makeDeferred<{
        data: { ticket: string; expiresAt: string }
        requestId: string
        status: number
      }>()
      const requestMock = vi.fn(() => ticketDeferred.promise)
      const createdSockets: WebSocketLike[] = []
      const wsFactory = vi.fn(() => {
        const sock: WebSocketLike = {
          readyState: 1,
          onopen: null,
          onmessage: null,
          onerror: null,
          onclose: null,
          send: vi.fn(),
          close: vi.fn()
        }
        createdSockets.push(sock)
        return sock
      })

      const wsPort = createWebWsPort({
        http: { request: requestMock, onUnauthorized: () => () => {} } as unknown as HttpPort,
        sessionEpoch: epoch,
        resolveWsUrl: () => 'wss://chat.example/ws/chat',
        wsFactory
      })

      const p1 = wsPort.connect(1)
      const p2 = wsPort.connect(1)
      expect(requestMock).toHaveBeenCalledTimes(1)

      // 取票在途主动 disconnect：票返回后绝不创建僵尸 WebSocket
      await wsPort.disconnect('manual_cancel')
      ticketDeferred.resolve({
        data: { ticket: 'tk_stale', expiresAt: '2026-12-11T10:05:00.000Z' },
        requestId: 'req_tk',
        status: 201
      })
      await Promise.all([p1, p2])
      expect(wsFactory).not.toHaveBeenCalled()
    })

    it('tauriWsPort registers native listeners single-flight, retries after failure, and blocks zombie connect', async () => {
      const epoch = new SessionEpochController()
      epoch.bump('init')
      let failOnce = true
      const listenGate = makeDeferred<void>()
      const listenMock = vi.fn(async () => {
        await listenGate.promise
        if (failOnce) {
          failOnce = false
          throw new Error('listen transient error')
        }
        return () => {}
      })
      const invokeMock = vi.fn(async (_cmd: string, _args?: Record<string, unknown>) => undefined)
      const ticketDeferred = makeDeferred<{
        data: { ticket: string; expiresAt: string }
        requestId: string
        status: number
      }>()
      const httpRequest = vi.fn(() => ticketDeferred.promise)

      const wsPort = createTauriWsPort({
        wsUrl: 'wss://chat.example/ws/chat',
        http: { request: httpRequest, onUnauthorized: () => () => {} } as unknown as HttpPort,
        sessionEpoch: epoch,
        bridge: {
          invoke: invokeMock as NativeBridge['invoke'],
          listen: listenMock as NativeBridge['listen']
        }
      })

      // 首次监听注册失败后允许重入，不会卡死 listenersReady=true
      const firstAttempt = wsPort.connect(1)
      listenGate.resolve()
      await expect(firstAttempt).rejects.toThrow('listen transient error')
      expect(listenMock).toHaveBeenCalledTimes(1)

      // 并发两次 connect 共享单飞 listener 注册（仅注册 3 个事件一次）与单飞取票
      const c1 = wsPort.connect(1)
      const c2 = wsPort.connect(1)
      await flushPromises()
      expect(listenMock).toHaveBeenCalledTimes(1 + 3)
      expect(httpRequest).toHaveBeenCalledTimes(1)

      // 取票期间 disconnect：票返回后不调用 v2_ws_connect
      await wsPort.disconnect()
      ticketDeferred.resolve({
        data: { ticket: 'tk_native', expiresAt: '2026-12-11T10:05:00.000Z' },
        requestId: 'req_tk2',
        status: 201
      })
      await Promise.all([c1, c2])
      expect(invokeMock.mock.calls.filter((c) => c[0] === 'v2_ws_connect')).toHaveLength(0)
    })
  })

  // =========================================================================
  // P1-3: Pagination concurrency, room-switch mark-read & upward scroll anchor
  // =========================================================================
  describe('P1-3: Pagination concurrency, room-switch mark-read and upward scroll preservation', () => {
    it('V2ChatPane does not emit mark-read or jump to bottom when prepending earlier history', async () => {
      const wrapper = mount(V2ChatPane, {
        props: {
          room: makeRoomView('room_a'),
          timeline: [makeTimelineItem(4), makeTimelineItem(5)],
          hasMore: true,
          loadingHistory: false
        }
      })

      const scroller = wrapper.get('[data-testid="v2-chat-timeline"]').element as HTMLElement
      Object.defineProperty(scroller, 'scrollHeight', { value: 400, configurable: true })
      scroller.scrollTop = 20

      // 向上加载更早历史（前插 seq 1..3，尾部仍是 seq 5）：不得触发 mark-read，也不得拉到底部 400
      await wrapper.setProps({
        timeline: [
          makeTimelineItem(1),
          makeTimelineItem(2),
          makeTimelineItem(3),
          makeTimelineItem(4),
          makeTimelineItem(5)
        ]
      })
      await flushPromises()

      expect(wrapper.emitted('mark-read')).toBeUndefined()
      expect(scroller.scrollTop).toBe(20)

      // 尾部到达新消息 seq 6：应滚底并触发 mark-read
      Object.defineProperty(scroller, 'scrollHeight', { value: 520, configurable: true })
      await wrapper.setProps({
        timeline: [
          makeTimelineItem(1),
          makeTimelineItem(2),
          makeTimelineItem(3),
          makeTimelineItem(4),
          makeTimelineItem(5),
          makeTimelineItem(6)
        ]
      })
      await flushPromises()
      expect(wrapper.emitted('mark-read')).toHaveLength(1)
      expect(scroller.scrollTop).toBe(520)
      wrapper.unmount()
    })

    it('deduplicates concurrent loadRoomMessagesPage, keeps hasMore=false after history start, and preserves SENDING outbox', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const chatStore = useV2ChatStore()
      sessionStore.bindPlatform(platform)

      let msgFetchCount = 0
      const pageGate = makeDeferred<void>()
      platform.mockControls!.setHttpHandler(async (req) => {
        if (req.path === '/api/v2/rooms') return { items: [makeRoomSummary()], nextCursor: null }
        if (req.path === '/api/v2/rooms/room_a/messages') {
          msgFetchCount += 1
          if (req.query?.beforeSeq === '3') {
            await pageGate.promise
            return {
              roomId: 'room_a',
              memberEpoch: '1',
              membershipVersion: '1',
              roomLastSeq: '5',
              readSeq: '0',
              hasMore: false,
              messages: [
                makeServerMessage('room_a', 1, 'usr_bob_02', 'm1'),
                makeServerMessage('room_a', 2, 'usr_bob_02', 'm2')
              ]
            }
          }
          return {
            roomId: 'room_a',
            memberEpoch: '1',
            membershipVersion: '1',
            roomLastSeq: '5',
            readSeq: '0',
            hasMore: true,
            messages: [
              makeServerMessage('room_a', 3, 'usr_bob_02', 'm3'),
              makeServerMessage('room_a', 4, 'usr_bob_02', 'm4')
            ]
          }
        }
        if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/blocks') return { items: [] }
        if (req.path === '/api/v2/users/batch') return { users: {} }
        return {}
      })

      await sessionStore.login({ username: 'alice', password: 'password123' })
      await chatStore.syncRooms()
      await chatStore.loadRoomMessagesPage('room_a')
      expect(chatStore.hasMoreByRoom.room_a).toBe(true)

      // 并发触发两次相同 beforeSeq='3' 翻页：应共享单次网络请求
      const beforeCalls = msgFetchCount
      const p1 = chatStore.loadRoomMessagesPage('room_a', { beforeSeq: '3' })
      const p2 = chatStore.loadRoomMessagesPage('room_a', { beforeSeq: '3' })
      pageGate.resolve()
      await Promise.all([p1, p2])
      expect(msgFetchCount - beforeCalls).toBe(1)
      expect(chatStore.hasMoreByRoom.room_a).toBe(false)

      // 到达历史起点后再次刷新最新页（服务端 latest 返回 hasMore:true）：不得把 hasMoreByRoom 翻回 true
      await chatStore.loadRoomMessagesPage('room_a')
      expect(chatStore.hasMoreByRoom.room_a).toBe(false)

      // selectRoom 不得用旧存储覆盖内存 SENDING outbox
      const cid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
      await platform.storage.putOutboxItem(
        {
          clientMessageId: cid,
          roomId: 'room_a',
          memberEpoch: '1',
          kind: 'TEXT',
          bodyJson: JSON.stringify({ text: 'old failed' }),
          mentionsJson: null,
          inReplyTo: null,
          status: 'FAILED',
          errorCode: 'NETWORK_ERROR',
          createdAt: 100
        },
        sessionStore.sessionEpoch
      )
      chatStore.outboxByRoom = {
        room_a: [
          {
            clientMessageId: cid,
            roomId: 'room_a',
            memberEpoch: '1',
            kind: 'TEXT',
            bodyJson: JSON.stringify({ text: 'old failed' }),
            mentionsJson: null,
            inReplyTo: null,
            status: 'SENDING',
            errorCode: null,
            createdAt: 100
          }
        ]
      }
      await chatStore.selectRoom('room_a')
      expect(chatStore.outboxByRoom.room_a[0].status).toBe('SENDING')
    })

    it('rapid room switch A -> B in V2ShellView does not mark old room A read after activeRoomId changes to B', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'tauri-windows' })
      const sessionStore = useV2SessionStore()
      const chatStore = useV2ChatStore()
      sessionStore.bindPlatform(platform)

      const roomAGate = makeDeferred<void>()
      const markedReadRooms: string[] = []
      platform.mockControls!.setHttpHandler(async (req) => {
        if (req.path === '/api/v2/rooms') {
          return {
            items: [
              makeRoomSummary({ roomId: 'room_a', roomLastSeq: '5', readSeq: '0' }),
              makeRoomSummary({ roomId: 'room_b', roomLastSeq: '3', readSeq: '0', peerUserId: 'usr_c' })
            ],
            nextCursor: null
          }
        }
        if (req.path === '/api/v2/rooms/room_a/messages') {
          await roomAGate.promise
          return {
            roomId: 'room_a',
            memberEpoch: '1',
            membershipVersion: '1',
            roomLastSeq: '5',
            readSeq: '0',
            hasMore: false,
            messages: [makeServerMessage('room_a', 5, 'usr_bob_02', 'a5')]
          }
        }
        if (req.path === '/api/v2/rooms/room_b/messages') {
          return {
            roomId: 'room_b',
            memberEpoch: '1',
            membershipVersion: '1',
            roomLastSeq: '3',
            readSeq: '0',
            hasMore: false,
            messages: [makeServerMessage('room_b', 3, 'usr_c', 'b3')]
          }
        }
        if (req.path.endsWith('/read-position')) {
          const id = req.path.split('/')[4]
          markedReadRooms.push(id)
          return { roomId: id, readSeq: (req.body as { throughSeq: string }).throughSeq }
        }
        if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/blocks') return { items: [] }
        if (req.path === '/api/v2/users/batch') return { users: {} }
        return {}
      })

      await sessionStore.login({ username: 'alice', password: 'password123' })
      await chatStore.syncRooms()

      const router = createTestRouter('/v2/chat')
      await router.isReady()
      const wrapper = mount(V2ShellView, { global: { plugins: [router] } })
      await flushPromises()

      // 点击 room_a（挂起）后立即切到 room_b
      await wrapper.get('[data-testid="v2-room-item-room_a"]').trigger('click')
      await wrapper.get('[data-testid="v2-room-item-room_b"]').trigger('click')
      await flushPromises()
      roomAGate.resolve()
      await flushPromises()

      expect(chatStore.activeRoomId).toBe('room_b')
      expect(markedReadRooms).not.toContain('room_a')
      expect(markedReadRooms).toContain('room_b')
      wrapper.unmount()
    })
  })

  // =========================================================================
  // P1-4: Duplicate WS unread inflation, post-await snapshot overwrite & offline gap
  // =========================================================================
  describe('P1-4: Unread count accuracy and post-await room snapshot safety', () => {
    it('does not underestimate unread count when local cache has an offline gap ([1..10, 51])', () => {
      const gapMessages: LocalMessageRecord[] = [
        ...Array.from({ length: 10 }, (_, i) => makeLocalMessage('room_a', i + 1, 'usr_bob_02')),
        makeLocalMessage('room_a', 51, 'usr_bob_02')
      ]
      const unread = computeRoomUnreadCount({
        messages: gapMessages,
        readSeq: '0',
        roomLastSeq: '51',
        currentUserId: 'usr_alice_01',
        serverUnreadCount: 40,
        hasMoreHistory: false
      })
      expect(unread).toBe(40)

      // 连续无空洞（51..55，含 2 条自己 + 3 条对方）：使用本地精确未读 3
      const contiguous: LocalMessageRecord[] = [
        makeLocalMessage('room_a', 51, 'usr_bob_02'),
        makeLocalMessage('room_a', 52, 'usr_alice_01'),
        makeLocalMessage('room_a', 53, 'usr_bob_02'),
        makeLocalMessage('room_a', 54, 'usr_alice_01'),
        makeLocalMessage('room_a', 55, 'usr_bob_02')
      ]
      expect(
        computeRoomUnreadCount({
          messages: contiguous,
          readSeq: '50',
          roomLastSeq: '55',
          currentUserId: 'usr_alice_01',
          serverUnreadCount: 5
        })
      ).toBe(3)
    })

    it('ignores duplicate WS chat.message unread inflation and preserves new messages across markRoomRead/preferences await', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const chatStore = useV2ChatStore()
      sessionStore.bindPlatform(platform)

      const prefGate = makeDeferred<void>()
      platform.mockControls!.setHttpHandler(async (req) => {
        if (req.path === '/api/v2/rooms') {
          return {
            items: [makeRoomSummary({ roomLastSeq: '5', readSeq: '4', visibleUnreadCount: 1 })],
            nextCursor: null
          }
        }
        if (req.path === '/api/v2/rooms/room_a/preferences') {
          await prefGate.promise
          return { roomId: 'room_a', memberEpoch: '1', pinned: true, muted: false }
        }
        if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/blocks') return { items: [] }
        if (req.path === '/api/v2/users/batch') return { users: {} }
        return {}
      })

      await sessionStore.login({ username: 'alice', password: 'password123' })
      await chatStore.syncRooms()
      const epoch = sessionStore.sessionEpoch

      const msg6 = makeServerMessage('room_a', 6, 'usr_bob_02', 'msg 6')
      await chatStore.handleIncomingMessage({ roomId: 'room_a', memberEpoch: '1', message: msg6 }, epoch)
      expect(chatStore.roomsById.room_a.serverUnreadCount).toBe(2)

      // 重复投递同一条 msg6：绝不虚增 serverUnreadCount
      await chatStore.handleIncomingMessage({ roomId: 'room_a', memberEpoch: '1', message: msg6 }, epoch)
      expect(chatStore.roomsById.room_a.serverUnreadCount).toBe(2)

      // updateRoomPreferences 在途期间收到新消息 msg7：偏好返回后不得用旧快照覆盖 roomLastSeq=7
      const prefPromise = chatStore.updateRoomPreferences('room_a', { pinned: true })
      const msg7 = makeServerMessage('room_a', 7, 'usr_bob_02', 'msg 7')
      await chatStore.handleIncomingMessage({ roomId: 'room_a', memberEpoch: '1', message: msg7 }, epoch)
      prefGate.resolve()
      await prefPromise

      expect(chatStore.roomsById.room_a.pinned).toBe(true)
      expect(chatStore.roomsById.room_a.roomLastSeq).toBe('7')
    })
  })

  // =========================================================================
  // P1-5 & P2: Notifications concurrent refresh preservation & binary tie-breaker
  // =========================================================================
  describe('P1-5 & P2: Notifications concurrency, binary tie-breaker and deleted room cleanup', () => {
    it('preserves concurrent markNotificationSeen during refreshNotifications and drops stale loadMore cursor', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const contactsStore = useV2ContactsStore()
      sessionStore.bindPlatform(platform)

      const refreshGate = makeDeferred<void>()
      const loadMoreGate = makeDeferred<void>()
      let listCall = 0
      platform.mockControls!.setHttpHandler(async (req) => {
        if (req.path === '/api/v2/notifications') {
          listCall += 1
          if (req.query?.cursor === 'n2.old_cursor') {
            await loadMoreGate.promise
            return {
              items: [makeNotification({ notificationId: 'notif_old', version: '1' })],
              nextCursor: 'n2.stale_next'
            }
          }
          if (listCall === 1) {
            return {
              items: [makeNotification({ notificationId: 'notif_1', version: '1', seenAt: null })],
              nextCursor: 'n2.old_cursor'
            }
          }
          await refreshGate.promise
          return {
            items: [makeNotification({ notificationId: 'notif_1', version: '1', seenAt: null })],
            nextCursor: 'n2.fresh_next'
          }
        }
        if (req.path === '/api/v2/notifications/notif_1/seen') {
          return { notificationId: 'notif_1', seenAt: '2026-12-11T10:05:00.000Z', version: '2' }
        }
        if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/blocks') return { items: [] }
        if (req.path === '/api/v2/users/batch') return { users: {} }
        return {}
      })

      await sessionStore.login({ username: 'alice', password: 'password123' })
      await flushPromises()
      expect(contactsStore.notifications).toHaveLength(1)
      expect(contactsStore.notificationsNextCursor).toBe('n2.old_cursor')

      // 启动旧翻页，同时触发 refreshNotifications，且在 refresh 挂起期间把 notif_1 标为已读（version 2）
      const loadMorePromise = contactsStore.loadMoreNotifications()
      const refreshPromise = contactsStore.refreshNotifications()
      await contactsStore.markNotificationSeen('notif_1')
      expect(contactsStore.notifications[0].seenAt).toBe('2026-12-11T10:05:00.000Z')

      refreshGate.resolve()
      await refreshPromise
      // 旧版 version=1 的刷新页绝不抹除并发写入的 seenAt 与 version=2
      expect(contactsStore.notifications.find((n) => n.notificationId === 'notif_1')?.seenAt).toBe(
        '2026-12-11T10:05:00.000Z'
      )
      expect(contactsStore.notificationsNextCursor).toBe('n2.fresh_next')

      // 迟到的旧 loadMore 返回：不得覆盖 fresh cursor
      loadMoreGate.resolve()
      await loadMorePromise
      expect(contactsStore.notificationsNextCursor).toBe('n2.fresh_next')
    })

    it('orders same-millisecond notifications by binary code-unit descending and cleans deleted room memory on syncRooms', async () => {
      const merged = mergeNotificationsByVersion(
        [],
        [
          makeNotification({ notificationId: 'notif_B', createdAt: '2026-12-11T10:00:00.000Z' }),
          makeNotification({ notificationId: 'notif_a', createdAt: '2026-12-11T10:00:00.000Z' })
        ]
      )
      // ASCII/UTF-16 码点：'a' (97) > 'B' (66)，降序应为 notif_a 在前
      expect(merged.map((m) => m.notificationId)).toEqual(['notif_a', 'notif_B'])

      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const chatStore = useV2ChatStore()
      sessionStore.bindPlatform(platform)

      let roomsPayload = [makeRoomSummary({ roomId: 'room_temp' })]
      platform.mockControls!.setHttpHandler((req) => {
        if (req.path === '/api/v2/rooms') return { items: roomsPayload, nextCursor: null }
        if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/blocks') return { items: [] }
        if (req.path === '/api/v2/users/batch') return { users: {} }
        return {}
      })

      await sessionStore.login({ username: 'alice', password: 'password123' })
      await chatStore.syncRooms()
      chatStore.messagesByRoom = { room_temp: [makeLocalMessage('room_temp', 1, 'usr_bob_02')] }

      roomsPayload = []
      await chatStore.syncRooms()
      expect(chatStore.roomsById.room_temp).toBeUndefined()
      expect(chatStore.messagesByRoom.room_temp).toBeUndefined()
      expect(chatStore.readPositionsByRoom.room_temp).toBeUndefined()
    })
  })
})
