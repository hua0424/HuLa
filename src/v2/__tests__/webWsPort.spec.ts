import { describe, expect, it, vi } from 'vitest'
import { V2HttpError } from '@/v2/platform/contracts/http'
import { SessionEpochController } from '@/v2/platform/sessionEpoch'
import { createWebWsPort, resolveCurrentBrowserWsUrl, type WebSocketLike } from '@/v2/platform/web/webWsPort'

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

describe('v2/platform/web/webWsPort (PR #549)', () => {
  it('resolves root-relative /ws/chat independent of subpath and hash', () => {
    expect(resolveCurrentBrowserWsUrl({ protocol: 'http:', host: '192.168.8.83:8088' })).toBe(
      'ws://192.168.8.83:8088/ws/chat'
    )
    expect(resolveCurrentBrowserWsUrl({ protocol: 'https:', host: 'chat.example.com' })).toBe(
      'wss://chat.example.com/ws/chat'
    )
  })

  it('handles SERVER_DRAINING, CONNECTION_REPLACED, SESSION_REVOKED and 2-retry WS_AUTH_FAILED', async () => {
    vi.useFakeTimers()
    try {
      const sessionEpoch = new SessionEpochController()
      const epoch1 = sessionEpoch.bump('login')
      const sockets: FakeWebSocket[] = []
      let ticketCount = 0
      let failTicketWith401 = false

      const http = {
        request: vi.fn(async () => {
          if (failTicketWith401) {
            throw new V2HttpError(401, 'AUTH_EXPIRED', 'expired', 'req-ticket-401')
          }
          ticketCount += 1
          return {
            data: { ticket: `ticket_${ticketCount}`, expiresAt: '2026-12-10T03:00:00.000Z' },
            requestId: `req_${ticketCount}`,
            status: 200
          }
        }),
        onUnauthorized: vi.fn(() => () => {})
      } as unknown as import('@/v2/platform/contracts/http').HttpPort

      const onSessionRevoked = vi.fn()
      const ws = createWebWsPort({
        http,
        sessionEpoch,
        resolveWsUrl: () => 'ws://192.168.8.83:8088/ws/chat',
        wsFactory: (url) => {
          const sock = new FakeWebSocket(url)
          sockets.push(sock)
          return sock
        },
        onSessionRevoked,
        authTimeoutMs: 5_000,
        authRetryBackoffMs: () => 20
      })

      // 1) WS_AUTH_FAILED 最多连续重取票 2 次，第 3 次失败后停止自动尝试
      await ws.connect(epoch1)
      expect(sockets).toHaveLength(1)
      expect(sockets[0].url).toBe('ws://192.168.8.83:8088/ws/chat')
      sockets[0].triggerOpen()
      expect(JSON.parse(sockets[0].sent[0])).toEqual({
        v: 2,
        type: 'ws.auth',
        payload: { ticket: 'ticket_1' }
      })

      sockets[0].triggerMessage({
        v: 2,
        type: 'ws.error',
        payload: { code: 'WS_AUTH_FAILED', message: 'bad', fatal: true }
      })
      sockets[0].triggerClose(1008, 'WS_AUTH_FAILED')
      await vi.advanceTimersByTimeAsync(25)
      expect(ticketCount).toBe(2)
      expect(sockets).toHaveLength(2)

      sockets[1].triggerOpen()
      sockets[1].triggerMessage({
        v: 2,
        type: 'ws.error',
        payload: { code: 'WS_AUTH_FAILED', message: 'bad', fatal: true }
      })
      sockets[1].triggerClose(1008, 'WS_AUTH_FAILED')
      await vi.advanceTimersByTimeAsync(25)
      expect(ticketCount).toBe(3)
      expect(sockets).toHaveLength(3)

      // 2 次重试已用尽，再次失败不再重取票
      sockets[2].triggerOpen()
      sockets[2].triggerMessage({
        v: 2,
        type: 'ws.error',
        payload: { code: 'WS_AUTH_FAILED', message: 'bad', fatal: true }
      })
      sockets[2].triggerClose(1008, 'WS_AUTH_FAILED')
      await vi.advanceTimersByTimeAsync(100)
      expect(ticketCount).toBe(3)
      expect(ws.getState()).toBe('DISCONNECTED')

      // 2) ws.ready 清零失败计数；SERVER_DRAINING 按 retryAfterMs 重取票迁移
      await ws.connect(epoch1)
      expect(ticketCount).toBe(4)
      const sock4 = sockets[3]
      sock4.triggerOpen()
      sock4.triggerMessage({
        v: 2,
        type: 'ws.ready',
        payload: {
          actorId: 'usr_alice',
          actorType: 'HUMAN',
          connectionEpoch: '1',
          serverTime: '2026-12-10T02:00:00.000Z',
          heartbeatIntervalMs: 25_000
        }
      })
      expect(ws.getState()).toBe('READY')

      sock4.triggerMessage({ v: 2, type: 'ws.reconnect', payload: { reason: 'SERVER_DRAINING', retryAfterMs: 30 } })
      expect(ws.getState()).toBe('RECONNECTING')
      await vi.advanceTimersByTimeAsync(35)
      expect(ticketCount).toBe(5)
      expect(sockets).toHaveLength(5)

      // 3) CONNECTION_REPLACED 停止自动重连，不触发 session revoked
      const sock5 = sockets[4]
      sock5.triggerOpen()
      sock5.triggerMessage({ v: 2, type: 'ws.reconnect', payload: { reason: 'CONNECTION_REPLACED' } })
      expect(ws.getState()).toBe('DISCONNECTED')
      expect(onSessionRevoked).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(100)
      expect(ticketCount).toBe(5)

      // 4) SESSION_REVOKED 停止自动重连并触发会话清理回调
      await ws.connect(epoch1)
      const sock6 = sockets[5]
      sock6.triggerOpen()
      sock6.triggerMessage({ v: 2, type: 'ws.reconnect', payload: { reason: 'SESSION_REVOKED' } })
      expect(ws.getState()).toBe('DISCONNECTED')
      expect(onSessionRevoked).toHaveBeenCalledWith('SESSION_REVOKED', epoch1)

      // 5) HTTP 取票遇 401 转会话失效，不再建立 WS 连接
      failTicketWith401 = true
      await expect(ws.connect(epoch1)).rejects.toMatchObject({ status: 401, code: 'AUTH_EXPIRED' })
      expect(ws.getState()).toBe('DISCONNECTED')
    } finally {
      vi.useRealTimers()
    }
  })

  it('clamps untrusted reconnect delay and heartbeat interval from server frames', async () => {
    vi.useFakeTimers()
    try {
      const sessionEpoch = new SessionEpochController()
      const epoch1 = sessionEpoch.bump('login')
      const sockets: FakeWebSocket[] = []
      let ticketCount = 0

      const http = {
        request: vi.fn(async () => {
          ticketCount += 1
          return {
            data: { ticket: `t_${ticketCount}`, expiresAt: '2026-12-10T03:00:00.000Z' },
            requestId: 'r',
            status: 200
          }
        }),
        onUnauthorized: vi.fn(() => () => {})
      } as unknown as import('@/v2/platform/contracts/http').HttpPort

      const ws = createWebWsPort({
        http,
        sessionEpoch,
        resolveWsUrl: () => 'ws://127.0.0.1:8088/ws/chat',
        wsFactory: (url) => {
          const sock = new FakeWebSocket(url)
          sockets.push(sock)
          return sock
        }
      })

      await ws.connect(epoch1)
      sockets[0].triggerOpen()
      sockets[0].triggerMessage({
        v: 2,
        type: 'ws.ready',
        payload: { heartbeatIntervalMs: 999_999_999 }
      })
      // 超上限心跳应回退默认 25_000ms
      await vi.advanceTimersByTimeAsync(25_100)
      expect(sockets[0].sent.some((raw) => JSON.parse(raw).type === 'ws.ping')).toBe(true)

      // 超上限 retryAfterMs 应钳位至 60_000ms
      sockets[0].triggerMessage({
        v: 2,
        type: 'ws.reconnect',
        payload: { reason: 'SERVER_DRAINING', retryAfterMs: 999_999_999 }
      })
      await vi.advanceTimersByTimeAsync(60_100)
      expect(ticketCount).toBe(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('ignores late events from superseded sockets and clears all timers on disconnect or epoch switch', async () => {
    vi.useFakeTimers()
    try {
      const sessionEpoch = new SessionEpochController()
      const epoch1 = sessionEpoch.bump('login_a')
      const sockets: FakeWebSocket[] = []
      let ticketCount = 0

      const http = {
        request: vi.fn(async () => {
          ticketCount += 1
          return {
            data: { ticket: `t_${ticketCount}`, expiresAt: '2026-12-10T03:00:00.000Z' },
            requestId: 'r',
            status: 200
          }
        }),
        onUnauthorized: vi.fn(() => () => {})
      } as unknown as import('@/v2/platform/contracts/http').HttpPort

      const receivedFrames: string[] = []
      const ws = createWebWsPort({
        http,
        sessionEpoch,
        resolveWsUrl: () => 'ws://127.0.0.1:8088/ws/chat',
        wsFactory: (url) => {
          const sock = new FakeWebSocket(url)
          sockets.push(sock)
          return sock
        },
        authTimeoutMs: 2_000
      })
      ws.onFrame((frame) => receivedFrames.push(frame.type))

      // 1) 建立连接并开启心跳，随后 disconnect -> 清净 authTimer / heartbeatTimer，且旧 socket 迟到事件 100% 忽略
      await ws.connect(epoch1)
      const oldSock = sockets[0]
      oldSock.triggerOpen()
      oldSock.triggerMessage({ v: 2, type: 'ws.ready', payload: { heartbeatIntervalMs: 5_000 } })
      expect(ws.getState()).toBe('READY')

      await ws.disconnect('manual')
      expect(ws.getState()).toBe('DISCONNECTED')
      const sentBefore = oldSock.sent.length
      oldSock.triggerMessage({ v: 2, type: 'chat.message', payload: { id: 'late' } })
      oldSock.triggerClose(1008, 'late_close')
      await vi.advanceTimersByTimeAsync(30_000)
      expect(oldSock.sent.length).toBe(sentBefore)
      expect(receivedFrames).toEqual(['ws.ready'])
      expect(ticketCount).toBe(1)

      // 2) 重连定时器挂起期间发生切号 -> 立即清空 reconnectTimer，不再拉取新票
      await ws.connect(epoch1)
      const drainingSock = sockets[1]
      drainingSock.triggerOpen()
      drainingSock.triggerMessage({
        v: 2,
        type: 'ws.reconnect',
        payload: { reason: 'SERVER_DRAINING', retryAfterMs: 500 }
      })
      expect(ws.getState()).toBe('RECONNECTING')

      sessionEpoch.bump('switch_b')
      expect(ws.getState()).toBe('DISCONNECTED')
      await vi.advanceTimersByTimeAsync(2_000)
      expect(ticketCount).toBe(2)
    } finally {
      vi.useRealTimers()
    }
  })
})
