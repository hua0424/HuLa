import { createPinia, setActivePinia } from 'pinia'
import { describe, expect, it, vi } from 'vitest'
import { resetV2CoreContextForTest } from '@/core/context'
import { useV2BotRuntimeStore } from '@/core/stores/botRuntime'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2ContactsStore } from '@/core/stores/contacts'
import { useV2SessionStore } from '@/core/stores/session'
import { createPlatformContainer, type PlatformContainer } from '@/platform'
import { type HttpPort, V2HttpError } from '@/platform/contracts/http'
import { createWebWsPort, type WebSocketLike } from '@/platform/web/webWsPort'

class FakeWebSocket implements WebSocketLike {
  readyState = 0
  onopen: ((event: unknown) => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onerror: ((event: unknown) => void) | null = null
  onclose: ((event: { code?: number; reason?: string }) => void) | null = null
  sent: string[] = []
  closedWith: { code?: number; reason?: string } | null = null

  constructor(readonly url: string) {}

  send(data: string): void {
    this.sent.push(data)
  }

  close(code?: number, reason?: string): void {
    this.readyState = 3
    this.closedWith = { code, reason }
  }

  triggerOpen(): void {
    this.readyState = 1
    this.onopen?.({})
  }

  triggerMessage(frame: unknown): void {
    this.onmessage?.({ data: JSON.stringify(frame) })
  }

  triggerClose(code = 1000, reason = ''): void {
    this.readyState = 3
    this.onclose?.({ code, reason })
  }
}

describe('v2/#612 client WS reconnect state machine', () => {
  it('handles unlimited backoff, non-401 ticket retries, first-connect resync, network/visibility wakeup, and fatal stops', async () => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0)
    setActivePinia(createPinia())
    resetV2CoreContextForTest()

    const mockPlatform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    mockPlatform.mockControls!.setHttpHandler((req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/blocks') return { items: [] }
      return {}
    })

    const sockets: FakeWebSocket[] = []
    let ticketAttempts = 0
    const ticketPlan: Array<'ok' | '503' | 'network' | '401'> = [
      '503', // attempt 1 (initial login): backoff 250ms (attempt=0)
      'network', // attempt 2: backoff 500ms (attempt=1)
      '503', // attempt 3 (proves non-401 never trips 2x WS_AUTH_FAILED cap): backoff 1000ms (attempt=2)
      'ok', // attempt 4: first ws.ready + recovery resync
      '503', // attempt 5 (after 1006, 250ms proves ws.ready reset attempt=0): backoff 500ms -> paused on offline
      '503', // attempt 6 (immediate wakeup on online, resets attempt=0): backoff 250ms -> woken by visibilitychange
      'ok', // attempt 7: ws.ready + post-reconnect resync
      'ok', // attempt 8 (SERVER_DRAINING): receives CONNECTION_REPLACED
      'ok', // attempt 9 (manual connect): receives SESSION_REVOKED
      '401', // attempt 10 (manual connect): fatal 401
      'ok', // attempt 11 (manual connect): WS_AUTH_FAILED #1 -> retry #1
      'ok', // attempt 12: WS_AUTH_FAILED #2 -> retry #2
      'ok' // attempt 13: WS_AUTH_FAILED #3 -> fatal stop
    ]

    const wsHttp: HttpPort = {
      request: vi.fn(async (req) => {
        if (req.path === '/api/v2/realtime/tickets') {
          const outcome = ticketPlan[ticketAttempts] ?? 'ok'
          ticketAttempts += 1
          if (outcome === '503') {
            throw new V2HttpError(503, 'SERVICE_UNAVAILABLE', 'redis down', `req_503_${ticketAttempts}`)
          }
          if (outcome === 'network') {
            throw new TypeError('Failed to fetch')
          }
          if (outcome === '401') {
            throw new V2HttpError(401, 'AUTH_EXPIRED', 'expired', `req_401_${ticketAttempts}`)
          }
          return {
            data: { ticket: `tk_${ticketAttempts}`, expiresAt: '2026-12-24T12:00:00.000Z' },
            requestId: `req_ok_${ticketAttempts}`,
            status: 200
          }
        }
        return await mockPlatform.http.request(req)
      }) as HttpPort['request'],
      onUnauthorized: mockPlatform.http.onUnauthorized
    }

    const onSessionRevoked = vi.fn()
    const webWs = createWebWsPort({
      http: wsHttp,
      sessionEpoch: mockPlatform.sessionEpoch,
      resolveWsUrl: () => 'ws://127.0.0.1:8088/ws/chat',
      wsFactory: (url) => {
        const sock = new FakeWebSocket(url)
        sockets.push(sock)
        return sock
      },
      onSessionRevoked,
      authRetryBackoffMs: () => 20
    })

    const platform: PlatformContainer = {
      ...mockPlatform,
      ws: webWs
    }

    const sessionStore = useV2SessionStore()
    const chatStore = useV2ChatStore()
    const contactsStore = useV2ContactsStore()
    const botStore = useV2BotRuntimeStore()
    sessionStore.bindPlatform(platform)

    const resyncSpy = vi.spyOn(chatStore, 'resyncAfterReconnect').mockResolvedValue(undefined)
    const refreshNotifSpy = vi.spyOn(contactsStore, 'refreshNotifications').mockResolvedValue([])
    const calibrateTasksSpy = vi.spyOn(botStore, 'calibrateActiveRoomTasks').mockResolvedValue(undefined)

    const originalVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState')
    let mockVisibilityState: DocumentVisibilityState = 'visible'
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => mockVisibilityState
    })

    try {
      // 1) Initial connect hits 503 -> network -> 503 (3 non-401 fails, never hits 2x auth cap), then succeeds
      const sess = await sessionStore.login({ username: 'alice', password: 'password123' })
      expect(ticketAttempts).toBe(1)
      expect(sessionStore.wsState).toBe('RECONNECTING')

      await vi.advanceTimersByTimeAsync(249)
      expect(ticketAttempts).toBe(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(ticketAttempts).toBe(2)

      await vi.advanceTimersByTimeAsync(499)
      expect(ticketAttempts).toBe(2)
      await vi.advanceTimersByTimeAsync(1)
      expect(ticketAttempts).toBe(3)

      await vi.advanceTimersByTimeAsync(999)
      expect(ticketAttempts).toBe(3)
      await vi.advanceTimersByTimeAsync(1)
      expect(ticketAttempts).toBe(4)
      expect(sockets).toHaveLength(1)

      // MF-1: while state === 'CONNECTING' (socket created, onopen not yet fired),
      // visibilitychange / online / manual connect must not close socket or fetch a duplicate ticket
      expect(sessionStore.wsState).toBe('CONNECTING')
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('online'))
      await sessionStore.connectWs()
      expect(ticketAttempts).toBe(4)
      expect(sockets).toHaveLength(1)
      expect(sockets[0].closedWith).toBeNull()

      resyncSpy.mockClear()
      refreshNotifSpy.mockClear()
      calibrateTasksSpy.mockClear()

      sockets[0].triggerOpen()
      sockets[0].triggerMessage({
        v: 2,
        type: 'ws.ready',
        payload: {
          actorId: sess.account.id,
          actorType: 'HUMAN',
          connectionEpoch: 'ce_1',
          serverTime: '2026-12-24T10:00:00.000Z',
          heartbeatIntervalMs: 25_000
        }
      })
      expect(sessionStore.wsState).toBe('READY')
      // First ws.ready after prior initial connect failure must run recovery resync
      expect(resyncSpy).toHaveBeenCalledWith(sess.sessionEpoch)
      expect(refreshNotifSpy).toHaveBeenCalledWith(sess.sessionEpoch)
      expect(calibrateTasksSpy).toHaveBeenCalledWith(sess.sessionEpoch)

      // 2) Post-READY unexpected close (1006) -> backoff starts at 250ms (attempt reset to 0 on ready)
      resyncSpy.mockClear()
      refreshNotifSpy.mockClear()
      calibrateTasksSpy.mockClear()

      sockets[0].triggerClose(1006, 'network_glitch')
      expect(sessionStore.wsState).toBe('RECONNECTING')
      await vi.advanceTimersByTimeAsync(249)
      expect(ticketAttempts).toBe(4)
      await vi.advanceTimersByTimeAsync(1)
      expect(ticketAttempts).toBe(5)
      expect(sessionStore.wsState).toBe('RECONNECTING')

      // 3) Offline pauses scheduled timers and blocks visibilitychange wakeup; online resets attempt=0 & wakes immediately
      window.dispatchEvent(new Event('offline'))
      await vi.advanceTimersByTimeAsync(30_000)
      expect(ticketAttempts).toBe(5)

      mockVisibilityState = 'visible'
      document.dispatchEvent(new Event('visibilitychange'))
      await Promise.resolve()
      expect(ticketAttempts).toBe(5)

      window.dispatchEvent(new Event('online'))
      await Promise.resolve()
      expect(ticketAttempts).toBe(6)
      expect(sessionStore.wsState).toBe('RECONNECTING')

      // 4) Visibilitychange wakes up immediately while online & not READY (before backoff timer fires)
      await vi.advanceTimersByTimeAsync(50)
      expect(ticketAttempts).toBe(6)
      mockVisibilityState = 'visible'
      document.dispatchEvent(new Event('visibilitychange'))
      await Promise.resolve()
      expect(ticketAttempts).toBe(7)
      expect(sockets).toHaveLength(2)

      sockets[1].triggerOpen()
      sockets[1].triggerMessage({
        v: 2,
        type: 'ws.ready',
        payload: {
          actorId: sess.account.id,
          actorType: 'HUMAN',
          connectionEpoch: 'ce_2',
          serverTime: '2026-12-24T10:01:00.000Z',
          heartbeatIntervalMs: 25_000
        }
      })
      expect(sessionStore.wsState).toBe('READY')
      expect(resyncSpy).toHaveBeenCalledWith(sess.sessionEpoch)
      expect(refreshNotifSpy).toHaveBeenCalledWith(sess.sessionEpoch)
      expect(calibrateTasksSpy).toHaveBeenCalledWith(sess.sessionEpoch)

      // 5) SERVER_DRAINING follows server retryAfterMs (with jitter=0 in test)
      sockets[1].triggerMessage({
        v: 2,
        type: 'ws.reconnect',
        payload: { reason: 'SERVER_DRAINING', retryAfterMs: 400 }
      })
      expect(sessionStore.wsState).toBe('RECONNECTING')
      await vi.advanceTimersByTimeAsync(399)
      expect(ticketAttempts).toBe(7)
      await vi.advanceTimersByTimeAsync(1)
      expect(ticketAttempts).toBe(8)
      expect(sockets).toHaveLength(3)

      // 6) Fatal stops: CONNECTION_REPLACED, SESSION_REVOKED, HTTP 401, and 2-retry WS_AUTH_FAILED
      sockets[2].triggerOpen()
      sockets[2].triggerMessage({ v: 2, type: 'ws.reconnect', payload: { reason: 'CONNECTION_REPLACED' } })
      expect(sessionStore.wsState).toBe('DISCONNECTED')
      await vi.advanceTimersByTimeAsync(30_000)
      window.dispatchEvent(new Event('online'))
      document.dispatchEvent(new Event('visibilitychange'))
      await Promise.resolve()
      expect(ticketAttempts).toBe(8)

      await sessionStore.connectWs()
      expect(ticketAttempts).toBe(9)
      sockets[3].triggerOpen()
      sockets[3].triggerMessage({ v: 2, type: 'ws.reconnect', payload: { reason: 'SESSION_REVOKED' } })
      expect(sessionStore.wsState).toBe('DISCONNECTED')
      expect(onSessionRevoked).toHaveBeenCalledWith('SESSION_REVOKED', sess.sessionEpoch)
      await vi.advanceTimersByTimeAsync(30_000)
      window.dispatchEvent(new Event('online'))
      await Promise.resolve()
      expect(ticketAttempts).toBe(9)

      await sessionStore.connectWs()
      expect(ticketAttempts).toBe(10)
      expect(sessionStore.wsState).toBe('DISCONNECTED')
      await vi.advanceTimersByTimeAsync(30_000)
      window.dispatchEvent(new Event('online'))
      await Promise.resolve()
      expect(ticketAttempts).toBe(10)

      await sessionStore.connectWs()
      expect(ticketAttempts).toBe(11)
      sockets[4].triggerOpen()
      sockets[4].triggerMessage({
        v: 2,
        type: 'ws.error',
        payload: { code: 'WS_AUTH_FAILED', message: 'bad', fatal: true }
      })
      sockets[4].triggerClose(1008, 'WS_AUTH_FAILED')
      await vi.advanceTimersByTimeAsync(25)
      expect(ticketAttempts).toBe(12)

      sockets[5].triggerOpen()
      sockets[5].triggerMessage({
        v: 2,
        type: 'ws.error',
        payload: { code: 'WS_AUTH_FAILED', message: 'bad', fatal: true }
      })
      sockets[5].triggerClose(1008, 'WS_AUTH_FAILED')
      await vi.advanceTimersByTimeAsync(25)
      expect(ticketAttempts).toBe(13)

      sockets[6].triggerOpen()
      sockets[6].triggerMessage({
        v: 2,
        type: 'ws.error',
        payload: { code: 'WS_AUTH_FAILED', message: 'bad', fatal: true }
      })
      sockets[6].triggerClose(1008, 'WS_AUTH_FAILED')
      expect(sessionStore.wsState).toBe('DISCONNECTED')
      await vi.advanceTimersByTimeAsync(30_000)
      window.dispatchEvent(new Event('online'))
      document.dispatchEvent(new Event('visibilitychange'))
      await Promise.resolve()
      expect(ticketAttempts).toBe(13)
    } finally {
      await webWs.disconnect()
      if (originalVisibility) {
        Object.defineProperty(document, 'visibilityState', originalVisibility)
      } else {
        delete (document as { visibilityState?: DocumentVisibilityState }).visibilityState
      }
      vi.restoreAllMocks()
      vi.useRealTimers()
    }
  })
})
