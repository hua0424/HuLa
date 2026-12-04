import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'

/**
 * REQ-017 #198：WS 假在线修复 —— web 侧收到 4001（token 失效专属关闭码，server #206 契约）
 * 必须停止无限裸重连并发出 WS_AUTH_FAILED（跳登录重鉴）；普通断线（1006 等）维持原有退避重连。
 */

const { fingerprintMock, mittEmitMock, userStore } = vi.hoisted(() => ({
  fingerprintMock: vi.fn<() => Promise<string>>(),
  mittEmitMock: vi.fn(),
  userStore: { userInfo: { token: 'tok-test' } as { token: string; refreshToken?: string } | undefined }
}))
vi.mock('@/hooks/useMitt', () => ({
  useMitt: { emit: mittEmitMock, on: vi.fn(), off: vi.fn() }
}))
vi.mock('@/services/fingerprint', () => ({ getEnhancedFingerprint: fingerprintMock }))
vi.mock('@/stores/user', () => ({ useUserStore: () => userStore }))
vi.mock('@/stores/contacts', () => ({
  useContactStore: () => ({ deleteContact: vi.fn() })
}))

class MockWebSocket {
  static readonly OPEN = 1
  static instances: MockWebSocket[] = []

  readonly url: string
  readyState = 0
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onerror: ((err: unknown) => void) | null = null
  onclose: ((event: { code: number }) => void) | null = null

  constructor(url: string) {
    this.url = url
    MockWebSocket.instances.push(this)
  }

  send(_data: string) {}

  close() {
    this.readyState = 3
    this.onclose?.({ code: 1005 })
  }

  /** 测试辅助：模拟已握手成功 */
  simulateOpen() {
    this.readyState = MockWebSocket.OPEN
    this.onopen?.()
  }

  /** 测试辅助：模拟服务端关闭帧 */
  simulateClose(code: number) {
    this.readyState = 3
    this.onclose?.({ code })
  }
}

import webSocketWebClient, { WebConnectionState } from '@/services/webSocketWeb'
import { WsResponseMessageType } from '@/services/wsType'

describe('webSocketWeb #198 鉴权失败降级（4001 契约）', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    MockWebSocket.instances = []
    mittEmitMock.mockClear()
    fingerprintMock.mockReset().mockResolvedValue('fp-test')
    userStore.userInfo = { token: 'tok-test' }
    vi.stubGlobal('WebSocket', MockWebSocket)
    import.meta.env.VITE_WEB_WS_URL = 'ws://test.local/ws'
    webSocketWebClient.disconnect()
  })

  afterEach(() => {
    webSocketWebClient.disconnect()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('收到 4001：停止重连（不再新建 WebSocket），发出 WS_AUTH_FAILED，状态收敛 ERROR', async () => {
    await webSocketWebClient.initConnect()
    expect(MockWebSocket.instances).toHaveLength(1)

    const ws = MockWebSocket.instances[0]
    ws.simulateOpen()
    ws.simulateClose(4001)

    expect(mittEmitMock).toHaveBeenCalledWith(
      WsResponseMessageType.WS_AUTH_FAILED,
      expect.objectContaining({ reason: expect.any(String) })
    )
    expect(await webSocketWebClient.getState()).toBe(WebConnectionState.ERROR)

    // 推进足够长的时间（远超最大退避 30s），不得有任何重连
    await vi.advanceTimersByTimeAsync(120000)
    expect(MockWebSocket.instances).toHaveLength(1)
  })

  it('4001 后心跳不再发送', async () => {
    await webSocketWebClient.initConnect()
    const ws = MockWebSocket.instances[0]
    ws.simulateOpen()
    const sendSpy = vi.spyOn(ws, 'send')
    ws.simulateClose(4001)

    await vi.advanceTimersByTimeAsync(60000)
    expect(sendSpy).not.toHaveBeenCalled()
  })

  it('普通断线（1006）后用原 token 退避重连，仅当前 socket 打开时通知恢复', async () => {
    await webSocketWebClient.initConnect()
    const ws = MockWebSocket.instances[0]
    ws.simulateOpen()
    expect(mittEmitMock).toHaveBeenCalledExactlyOnceWith(WsResponseMessageType.COMMAND_TRANSPORT_RECONNECTED)
    mittEmitMock.mockClear()
    ws.simulateClose(1006)

    await vi.advanceTimersByTimeAsync(1000)
    expect(MockWebSocket.instances).toHaveLength(2)
    expect(MockWebSocket.instances[1].url).toBe(ws.url)
    ws.simulateOpen()
    ws.onmessage?.({ data: '{"type":"loginSuccess"}' })
    expect(mittEmitMock).not.toHaveBeenCalled()

    MockWebSocket.instances[1].simulateOpen()
    expect(mittEmitMock).toHaveBeenCalledExactlyOnceWith(WsResponseMessageType.COMMAND_TRANSPORT_RECONNECTED)
  })

  it('token 已更换时，旧 socket 的打开及 4001 均不发事件', async () => {
    await webSocketWebClient.initConnect()
    userStore.userInfo = { token: 'tok-new' }

    const ws = MockWebSocket.instances[0]
    ws.simulateOpen()
    ws.simulateClose(4001)

    await vi.advanceTimersByTimeAsync(60000)
    expect(mittEmitMock).not.toHaveBeenCalled()
    expect(MockWebSocket.instances).toHaveLength(1)
  })

  it('退避期间 token 已更换时，旧连接不得使用新 token 重连', async () => {
    await webSocketWebClient.initConnect()
    MockWebSocket.instances[0].simulateClose(1006)
    userStore.userInfo = { token: 'tok-new' }

    await vi.advanceTimersByTimeAsync(60000)

    expect(MockWebSocket.instances).toHaveLength(1)
  })

  it('logout 取消已经开始异步取指纹的重连，即使 token 还未清理', async () => {
    await webSocketWebClient.initConnect()
    let resolveFingerprint!: (value: string) => void
    fingerprintMock.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveFingerprint = resolve
      })
    )
    MockWebSocket.instances[0].simulateClose(1006)
    await vi.advanceTimersByTimeAsync(1000)
    expect(fingerprintMock).toHaveBeenCalledTimes(2)

    webSocketWebClient.disconnect()
    resolveFingerprint('fp-test')
    await vi.advanceTimersByTimeAsync(60000)

    expect(MockWebSocket.instances).toHaveLength(1)
    expect(await webSocketWebClient.getState()).toBe(WebConnectionState.DISCONNECTED)
  })

  it('新连接启用后，旧 socket 的迟到 4001 不影响新连接', async () => {
    await webSocketWebClient.initConnect()
    const oldSocket = MockWebSocket.instances[0]
    await webSocketWebClient.forceReconnect()
    MockWebSocket.instances[1].simulateOpen()

    oldSocket.simulateClose(4001)

    expect(mittEmitMock).not.toHaveBeenCalledWith(WsResponseMessageType.WS_AUTH_FAILED, expect.anything())
    expect(await webSocketWebClient.getState()).toBe(WebConnectionState.CONNECTED)
  })

  it('主动 disconnect 后收到 4001 也不再重连、不发事件', async () => {
    await webSocketWebClient.initConnect()
    const ws = MockWebSocket.instances[0]
    ws.simulateOpen()
    webSocketWebClient.disconnect()
    mittEmitMock.mockClear()

    ws.simulateClose(4001)

    await vi.advanceTimersByTimeAsync(60000)
    expect(MockWebSocket.instances).toHaveLength(1)
    expect(mittEmitMock).not.toHaveBeenCalledWith(WsResponseMessageType.WS_AUTH_FAILED, expect.anything())
  })
})

describe('Web cold startup', () => {
  let client: typeof webSocketWebClient
  const chatPath = '/mobile/chatRoom/chatMain'
  const loginPath = '/mobile/login'
  const newRouter = () =>
    createRouter({
      history: createMemoryHistory(),
      routes: [chatPath, loginPath].map((path) => ({ path, component: {} }))
    })

  beforeEach(async () => {
    vi.resetModules()
    client = (await import('@/services/webSocketWeb')).default
    MockWebSocket.instances = []
    mittEmitMock.mockClear()
    fingerprintMock.mockReset().mockResolvedValue('fp-test')
    userStore.userInfo = { token: 'tok-cached', refreshToken: 'refresh-cached' }
    vi.stubGlobal('WebSocket', MockWebSocket)
    vi.stubEnv('VITE_WEB_WS_URL', 'ws://test.local/ws')
  })

  afterEach(() => {
    client.disconnect()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it('restores the socket once on an authenticated direct route, after initial routing', async () => {
    const router = newRouter()
    const startup = client.initCachedConnect(router)
    const duplicate = client.initCachedConnect(router)
    expect(MockWebSocket.instances).toHaveLength(0)

    await router.push(chatPath)
    await Promise.all([startup, duplicate])
    await client.initCachedConnect(router)

    expect(fingerprintMock).toHaveBeenCalledTimes(1)
    expect(MockWebSocket.instances).toHaveLength(1)
    expect(new URL(MockWebSocket.instances[0].url).searchParams.get('token')).toBe('tok-cached')
    expect(mittEmitMock).not.toHaveBeenCalled()
    MockWebSocket.instances[0].simulateOpen()
    expect(mittEmitMock).toHaveBeenCalledExactlyOnceWith(WsResponseMessageType.COMMAND_TRANSPORT_RECONNECTED)
  })

  it('does not restore a cached socket on the login page', async () => {
    const router = newRouter()
    router.beforeEach((to) => (to.path === chatPath ? loginPath : undefined))
    const startup = client.initCachedConnect(router)
    await router.push(chatPath)
    expect(router.currentRoute.value.path).toBe(loginPath)
    await startup
    expect(fingerprintMock).not.toHaveBeenCalled()
  })

  it.each([{ token: 'incomplete' }, undefined])('requires a complete cached bearer session (%o)', async (userInfo) => {
    userStore.userInfo = userInfo
    const router = newRouter()
    await router.push(chatPath)
    await client.initCachedConnect(router)
    expect(fingerprintMock).not.toHaveBeenCalled()
  })

  it('does not reopen during cold startup if logout superseded it while routing', async () => {
    const router = newRouter()
    const startup = client.initCachedConnect(router)
    client.disconnect()
    await router.push(chatPath)
    await startup
    expect(fingerprintMock).not.toHaveBeenCalled()
    expect(MockWebSocket.instances).toHaveLength(0)
  })
})
