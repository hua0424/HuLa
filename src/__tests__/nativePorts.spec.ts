import { describe, expect, it, vi } from 'vitest'

const { pluginOpenPathSpy, convertFileSrcSpy } = vi.hoisted(() => ({
  pluginOpenPathSpy: vi.fn(),
  convertFileSrcSpy: vi.fn((filePath: string) => `asset://localhost/${encodeURIComponent(filePath)}`)
}))

vi.mock('@tauri-apps/api/core', () => ({
  convertFileSrc: convertFileSrcSpy
}))

vi.mock('@tauri-apps/plugin-opener', () => ({
  openPath: pluginOpenPathSpy
}))

import { SessionEpochStaleError, V2HttpError } from '@/platform/contracts/http'
import { createTauriAuthPort } from '@/platform/native/tauriAuthPort'
import { createTauriFilePort } from '@/platform/native/tauriFilePort'
import { createTauriHttpPort } from '@/platform/native/tauriHttpPort'
import type { NativeBridge } from '@/platform/native/tauriInvoke'
import { createTauriStoragePort } from '@/platform/native/tauriStoragePort'
import { createTauriWsPort } from '@/platform/native/tauriWsPort'
import { createPlatformContext } from '@/platform/runtime'
import { SessionEpochController } from '@/platform/sessionEpoch'

function createFakeBridge() {
  const listeners = new Map<string, Array<(event: { payload: any }) => void>>()
  const invoke = vi.fn()
  const bridge: NativeBridge = {
    invoke: invoke as NativeBridge['invoke'],
    listen: vi.fn(async (event: string, handler: (event: { payload: any }) => void) => {
      const list = listeners.get(event) ?? []
      list.push(handler)
      listeners.set(event, list)
      return () => {
        const cur = listeners.get(event)
        if (!cur) return
        const idx = cur.indexOf(handler)
        if (idx >= 0) cur.splice(idx, 1)
      }
    })
  }
  const emit = (event: string, payload: unknown) => {
    for (const fn of listeners.get(event) ?? []) {
      fn({ payload })
    }
  }
  return { bridge, invoke, emit }
}

describe('v2/platform/native ports bridge', () => {
  it('tauriHttpPort injects X-Request-Id, dedupes 401 per epoch, and rejects stale epochs', async () => {
    const { bridge, invoke } = createFakeBridge()
    const sessionEpoch = new SessionEpochController()
    const epoch1 = sessionEpoch.bump('login')

    const http = createTauriHttpPort({
      apiBaseUrl: 'http://192.168.8.83:8088/api/v2',
      sessionEpoch,
      bridge
    })

    const onUnauthorized = vi.fn()
    http.onUnauthorized(onUnauthorized)

    invoke.mockResolvedValueOnce({
      status: 200,
      requestId: 'req-srv-1',
      bodyText: JSON.stringify({ items: ['r1'] })
    })
    const ok = await http.request<{ items: string[] }>({
      method: 'GET',
      path: '/api/v2/rooms'
    })
    expect(ok.data.items).toEqual(['r1'])
    expect(ok.requestId).toBe('req-srv-1')

    // 同一 epoch 连续两次 401 仅单飞通知一次
    invoke.mockResolvedValue({
      status: 401,
      requestId: 'req-401',
      bodyText: JSON.stringify({ requestId: 'req-401', error: { code: 'AUTH_EXPIRED', message: 'expired' } })
    })
    await expect(http.request({ method: 'GET', path: '/api/v2/rooms' })).rejects.toBeInstanceOf(V2HttpError)
    await expect(http.request({ method: 'GET', path: '/api/v2/contacts' })).rejects.toBeInstanceOf(V2HttpError)
    expect(onUnauthorized).toHaveBeenCalledTimes(1)

    // 过期 epoch 请求直接抛出 SessionEpochStaleError
    sessionEpoch.bump('switch')
    await expect(http.request({ method: 'GET', path: '/api/v2/rooms', sessionEpoch: epoch1 })).rejects.toBeInstanceOf(
      SessionEpochStaleError
    )
  })

  it('tauriStoragePort translates Rust SESSION_EPOCH_STALE into SessionEpochStaleError', async () => {
    const { bridge, invoke } = createFakeBridge()
    const sessionEpoch = new SessionEpochController()
    const epoch1 = sessionEpoch.bump('login')
    const storage = createTauriStoragePort({ sessionEpoch, bridge })

    invoke.mockResolvedValueOnce('v1')
    expect(await storage.getMeta('cursor', epoch1)).toBe('v1')

    invoke.mockRejectedValueOnce(new Error('SESSION_EPOCH_STALE: expected=1, current=2'))
    await expect(storage.setMeta('cursor', 'v2', epoch1)).rejects.toBeInstanceOf(SessionEpochStaleError)

    invoke.mockResolvedValueOnce(undefined)
    await storage.deleteContact('u_bob', epoch1)
    expect(invoke).toHaveBeenLastCalledWith('v2_storage_delete_contact', { userId: 'u_bob', sessionEpoch: epoch1 })

    invoke.mockResolvedValueOnce(undefined)
    await storage.replaceContacts([], epoch1)
    expect(invoke).toHaveBeenLastCalledWith('v2_storage_replace_contacts', { contacts: [], sessionEpoch: epoch1 })

    invoke.mockResolvedValueOnce(undefined)
    await storage.deleteRoomMessagesUpToSeq('r1', '3', epoch1)
    expect(invoke).toHaveBeenLastCalledWith('v2_storage_delete_room_messages_up_to_seq', {
      roomId: 'r1',
      maxSeqInclusive: '3',
      sessionEpoch: epoch1
    })
  })

  it('tauriStoragePort.openScope validates read-only against Rust session and never implicitly re-activates or clears tokens (R2-B1)', async () => {
    const { bridge, invoke } = createFakeBridge()
    const sessionEpoch = new SessionEpochController()
    const epoch1 = sessionEpoch.syncAuthoritative(1, 'rust_activate')
    const storage = createTauriStoragePort({ sessionEpoch, bridge })
    const dep = 'http://192.168.8.83:8088/api/v2'

    // 1) 未登录/未激活 -> 拒绝 SessionEpochStaleError，严禁隐式调 v2_session_activate
    invoke.mockResolvedValueOnce({
      active: false,
      sessionEpoch: 1,
      deploymentKey: null,
      accountId: null
    })
    await expect(
      storage.openScope({ deploymentKey: dep, accountId: 'usr_a', sessionEpoch: epoch1 })
    ).rejects.toBeInstanceOf(SessionEpochStaleError)

    // 2) Rust epoch 失配 -> 拒绝 SessionEpochStaleError
    invoke.mockResolvedValueOnce({
      active: true,
      sessionEpoch: 2,
      deploymentKey: dep,
      accountId: 'usr_a'
    })
    await expect(
      storage.openScope({ deploymentKey: dep, accountId: 'usr_a', sessionEpoch: epoch1 })
    ).rejects.toBeInstanceOf(SessionEpochStaleError)

    // 3) 账号不匹配 -> 拒绝 STORAGE_SCOPE_MISMATCH
    invoke.mockResolvedValueOnce({
      active: true,
      sessionEpoch: 1,
      deploymentKey: dep,
      accountId: 'usr_real_active'
    })
    await expect(
      storage.openScope({ deploymentKey: dep, accountId: 'usr_other', sessionEpoch: epoch1 })
    ).rejects.toThrow('STORAGE_SCOPE_MISMATCH')

    // 4) 部署不匹配 -> 拒绝 STORAGE_SCOPE_MISMATCH
    invoke.mockResolvedValueOnce({
      active: true,
      sessionEpoch: 1,
      deploymentKey: 'http://other.example.com/api/v2',
      accountId: 'usr_a'
    })
    await expect(storage.openScope({ deploymentKey: dep, accountId: 'usr_a', sessionEpoch: epoch1 })).rejects.toThrow(
      'STORAGE_SCOPE_MISMATCH'
    )

    // 5) 完全匹配 -> 成功返回，全程零调用 v2_session_activate
    invoke.mockResolvedValueOnce({
      active: true,
      sessionEpoch: 1,
      deploymentKey: 'HTTP://192.168.8.83:8088/api/v2/',
      accountId: 'usr_a'
    })
    await expect(
      storage.openScope({ deploymentKey: dep, accountId: 'usr_a', sessionEpoch: epoch1 })
    ).resolves.toBeUndefined()

    const calledCommands = invoke.mock.calls.map(([cmd]) => cmd)
    expect(calledCommands).not.toContain('v2_session_activate')
    expect(calledCommands.every((cmd) => cmd === 'v2_session_get_state')).toBe(true)
  })

  it('tauriWsPort enforces PR #549 SERVER_DRAINING, CONNECTION_REPLACED, SESSION_REVOKED and 2-retry WS_AUTH_FAILED', async () => {
    vi.useFakeTimers()
    try {
      const { bridge, invoke, emit } = createFakeBridge()
      const sessionEpoch = new SessionEpochController()
      const epoch1 = sessionEpoch.bump('login')
      let ticketSeq = 0

      const http = {
        request: vi.fn(async () => {
          ticketSeq += 1
          return {
            data: { ticket: `t_${ticketSeq}`, expiresAt: '2026-12-10T02:00:00.000Z' },
            requestId: 'r',
            status: 200
          }
        }),
        onUnauthorized: vi.fn(() => () => {})
      } as unknown as import('@/platform/contracts/http').HttpPort
      invoke.mockResolvedValue(undefined)
      const onSessionRevoked = vi.fn()

      const ws = createTauriWsPort({
        wsUrl: 'ws://192.168.8.83:8088/ws/chat',
        http,
        sessionEpoch,
        bridge,
        onSessionRevoked,
        authRetryBackoffMs: () => 10
      })

      await ws.connect(epoch1)
      expect(ticketSeq).toBe(1)

      // 连续 2 次 WS_AUTH_FAILED 重取票；第 3 次耗尽停止自动尝试
      emit('v2-ws-frame', {
        epoch: epoch1,
        frame: { v: 2, type: 'ws.error', payload: { code: 'WS_AUTH_FAILED', message: 'bad', fatal: true } }
      })
      emit('v2-ws-closed', { epoch: epoch1, code: 1008, reason: 'auth failed' })
      await vi.advanceTimersByTimeAsync(15)
      expect(ticketSeq).toBe(2)

      emit('v2-ws-frame', {
        epoch: epoch1,
        frame: { v: 2, type: 'ws.error', payload: { code: 'WS_AUTH_FAILED', message: 'bad', fatal: true } }
      })
      emit('v2-ws-closed', { epoch: epoch1, code: 1008, reason: 'auth failed' })
      await vi.advanceTimersByTimeAsync(15)
      expect(ticketSeq).toBe(3)

      // 2 次重试已耗尽，再次失败不再重取票
      emit('v2-ws-frame', {
        epoch: epoch1,
        frame: { v: 2, type: 'ws.error', payload: { code: 'WS_AUTH_FAILED', message: 'bad', fatal: true } }
      })
      emit('v2-ws-closed', { epoch: epoch1, code: 1008, reason: 'auth failed' })
      await vi.advanceTimersByTimeAsync(50)
      expect(ticketSeq).toBe(3)
      expect(ws.getState()).toBe('DISCONNECTED')

      // 重新连接并收到 ws.ready 后清零计数，再测 SERVER_DRAINING 与 SESSION_REVOKED
      await ws.connect(epoch1)
      expect(ticketSeq).toBe(4)
      emit('v2-ws-frame', { epoch: epoch1, frame: { v: 2, type: 'ws.ready', payload: { heartbeatIntervalMs: 25000 } } })
      emit('v2-ws-state', { epoch: epoch1, state: 'READY' })
      expect(ws.getState()).toBe('READY')

      invoke.mockClear()
      emit('v2-ws-frame', {
        epoch: epoch1,
        frame: { v: 2, type: 'ws.reconnect', payload: { reason: 'SERVER_DRAINING', retryAfterMs: 20 } }
      })
      expect(ws.getState()).toBe('RECONNECTING')
      // #612: SERVER_DRAINING 须主动关闭旧连接，避免排空窗口残留旧 socket
      expect(invoke).toHaveBeenCalledWith('v2_ws_disconnect', { sessionEpoch: epoch1 })
      await vi.advanceTimersByTimeAsync(300)
      expect(ticketSeq).toBe(5)

      // #612: v2_ws_connect 抛错时重置状态并进入退避重连，避免卡死在 CONNECTING
      invoke.mockRejectedValueOnce(new Error('native connect failed'))
      emit('v2-ws-closed', { epoch: epoch1, code: 1006, reason: 'network drop' })
      expect(ws.getState()).toBe('RECONNECTING')
      await vi.advanceTimersByTimeAsync(600)
      expect(ticketSeq).toBe(6)
      expect(ws.getState()).toBe('RECONNECTING')
      await vi.advanceTimersByTimeAsync(800)
      expect(ticketSeq).toBe(7)

      // MF-2: late same-epoch v2-ws-closed/DISCONNECTED during in-flight ticket fetch
      // must not plant an orphan reconnect timer or trigger a duplicate connect after READY
      let resolveTicket!: (value: {
        data: { ticket: string; expiresAt: string }
        requestId: string
        status: number
      }) => void
      vi.mocked(http.request).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            ticketSeq += 1
            resolveTicket = resolve as typeof resolveTicket
          })
      )
      const inFlightPromise = ws.connect(epoch1)
      await Promise.resolve()
      await Promise.resolve()
      expect(ticketSeq).toBe(8)
      expect(ws.getState()).toBe('CONNECTING')
      emit('v2-ws-state', { epoch: epoch1, state: 'DISCONNECTED' })
      emit('v2-ws-closed', { epoch: epoch1, code: 1006, reason: 'late old socket close' })
      expect(ws.getState()).toBe('CONNECTING')
      resolveTicket({
        data: { ticket: `t_${ticketSeq}`, expiresAt: '2026-12-10T02:00:00.000Z' },
        requestId: 'r',
        status: 200
      })
      await inFlightPromise
      emit('v2-ws-frame', { epoch: epoch1, frame: { v: 2, type: 'ws.ready', payload: { heartbeatIntervalMs: 25000 } } })
      emit('v2-ws-state', { epoch: epoch1, state: 'READY' })
      expect(ws.getState()).toBe('READY')
      await vi.advanceTimersByTimeAsync(2_000)
      expect(ticketSeq).toBe(8)
      expect(ws.getState()).toBe('READY')

      emit('v2-ws-frame', {
        epoch: epoch1,
        frame: { v: 2, type: 'ws.reconnect', payload: { reason: 'SESSION_REVOKED' } }
      })
      expect(ws.getState()).toBe('DISCONNECTED')
      expect(onSessionRevoked).toHaveBeenCalledWith('SESSION_REVOKED', epoch1)
      await vi.advanceTimersByTimeAsync(50)
      expect(ticketSeq).toBe(8)

      // 显式 disconnect 与 epoch 切号均携带对应 sessionEpoch 参数传给 Rust v2_ws_disconnect
      invoke.mockClear()
      await ws.connect(epoch1)
      await ws.disconnect()
      expect(invoke).toHaveBeenCalledWith('v2_ws_disconnect', { sessionEpoch: epoch1 })

      invoke.mockClear()
      await ws.connect(epoch1)
      sessionEpoch.bump('switch_account')
      expect(invoke).toHaveBeenCalledWith('v2_ws_disconnect', { sessionEpoch: epoch1 })
    } finally {
      vi.useRealTimers()
    }
  })

  it('tauriAuthPort syncs Rust authoritative epoch atomically and invalidates before switching Windows login', async () => {
    const { bridge, invoke } = createFakeBridge()
    const sessionEpoch = new SessionEpochController()
    const runtime = createPlatformContext('tauri-windows')
    const events: string[] = []
    const epochChanges: number[] = []
    sessionEpoch.onChange((epoch) => epochChanges.push(epoch))

    let rustActive = false
    let rustEpoch = 0
    invoke.mockImplementation(async (cmd: string, args?: any) => {
      if (cmd === 'v2_http_request') {
        return {
          status: 200,
          requestId: 'req-login',
          bodyText: JSON.stringify({
            account: { id: 'usr_win_1', username: 'winuser', displayName: 'Win', avatarUrl: null },
            sessionId: 'sess_w1',
            expiresAt: '2026-12-11T00:00:00.000Z',
            accessToken: 'tok_win_1'
          })
        }
      }
      if (cmd === 'v2_session_activate') {
        rustActive = true
        rustEpoch = 5
        return {
          active: true,
          sessionEpoch: rustEpoch,
          deploymentKey: 'http://192.168.8.83:8088/api/v2',
          accountId: 'usr_win_1',
          sessionId: 'sess_w1',
          apiBaseUrl: 'http://192.168.8.83:8088/api/v2'
        }
      }
      if (cmd === 'v2_session_invalidate') {
        events.push(`rust_invalidate:${String(args?.expectedEpoch)}`)
        if (rustActive && (args?.expectedEpoch === undefined || args?.expectedEpoch === rustEpoch)) {
          rustActive = false
          rustEpoch += 1
        }
        return rustEpoch
      }
      return null
    })

    const http = createTauriHttpPort({
      apiBaseUrl: 'http://192.168.8.83:8088/api/v2',
      sessionEpoch,
      bridge
    })
    const ws = {
      getState: () => 'DISCONNECTED' as const,
      connect: vi.fn(async () => {}),
      disconnect: vi.fn(async () => {
        events.push('ws_disconnect')
      }),
      send: vi.fn(async () => {}),
      onFrame: vi.fn(() => () => {}),
      onStateChange: vi.fn(() => () => {})
    }
    const windowPort = {
      openHomeAndCloseLogin: vi.fn(async () => {}),
      openLoginAndCloseHome: vi.fn(async () => {
        events.push('window_open_login')
      }),
      openExternalUrl: vi.fn(async () => true)
    }

    const auth = createTauriAuthPort({
      deploymentKey: 'http://192.168.8.83:8088/api/v2',
      apiBaseUrl: 'http://192.168.8.83:8088/api/v2',
      runtime,
      sessionEpoch,
      http,
      ws,
      window: windowPort,
      bridge
    })

    await auth.login({ username: 'winuser', password: 'secret' })
    // Rust 权威返回 epoch=5 时一步原子同步，不产生 1,2,3,4 中间漂移事件
    expect(sessionEpoch.current).toBe(5)
    expect(epochChanges).toEqual([5])

    events.length = 0
    await auth.logout('kicked')
    expect(sessionEpoch.current).toBe(6)
    expect(events).toEqual(['ws_disconnect', 'rust_invalidate:5', 'window_open_login'])

    // 重复登出幂等：Rust 返回相同权威 epoch=6，TS 绝不虚构递增为 7
    await auth.logout('expired')
    expect(sessionEpoch.current).toBe(6)
    expect(epochChanges).toEqual([5, 6])
  })

  it('tauriAuthPort sends uppercase WINDOWS/ANDROID clientType and activates/invalidates Rust V2SessionManager', async () => {
    const { bridge, invoke } = createFakeBridge()
    const sessionEpoch = new SessionEpochController()
    const runtime = createPlatformContext('tauri-android')

    invoke.mockImplementation(async (cmd: string, args: any) => {
      if (cmd === 'v2_http_request') {
        expect(args.input.body.clientType).toBe('ANDROID')
        return {
          status: 200,
          requestId: 'req-login',
          bodyText: JSON.stringify({
            account: { id: 'usr_non_num_9', username: 'alice', displayName: 'Alice', avatarUrl: null },
            sessionId: 'sess_9',
            expiresAt: '2026-12-11T00:00:00.000Z',
            accessToken: 'tok_android_9'
          })
        }
      }
      if (cmd === 'v2_session_activate') {
        return {
          active: true,
          sessionEpoch: 1,
          deploymentKey: 'http://192.168.8.83:8088/api/v2',
          accountId: 'usr_non_num_9',
          sessionId: 'sess_9',
          apiBaseUrl: 'http://192.168.8.83:8088/api/v2'
        }
      }
      if (cmd === 'v2_session_get_access_token') {
        return 'tok_android_9'
      }
      if (cmd === 'v2_session_invalidate') {
        return 2
      }
      return null
    })

    const http = createTauriHttpPort({
      apiBaseUrl: 'http://192.168.8.83:8088/api/v2',
      sessionEpoch,
      bridge
    })
    const ws = {
      getState: () => 'DISCONNECTED' as const,
      connect: vi.fn(async () => {}),
      disconnect: vi.fn(async () => {}),
      send: vi.fn(async () => {}),
      onFrame: vi.fn(() => () => {}),
      onStateChange: vi.fn(() => () => {})
    }
    const windowPort = {
      openHomeAndCloseLogin: vi.fn(async () => {}),
      openLoginAndCloseHome: vi.fn(async () => {}),
      openExternalUrl: vi.fn(async () => true)
    }

    const auth = createTauriAuthPort({
      deploymentKey: 'http://192.168.8.83:8088/api/v2',
      apiBaseUrl: 'http://192.168.8.83:8088/api/v2',
      runtime,
      sessionEpoch,
      http,
      ws,
      window: windowPort,
      bridge
    })

    const session = await auth.login({ username: 'alice', password: 'secret' })
    expect(session.account.id).toBe('usr_non_num_9')
    expect(session.clientType).toBe('ANDROID')
    expect(await auth.getAccessToken()).toBe('tok_android_9')
    expect(auth.getCsrfToken()).toBeNull()

    await auth.logout('user')
    expect(auth.getSession()).toBeNull()
    expect(sessionEpoch.current).toBe(2)
  })

  it('tauriFilePort enforces 1..50MiB bounds, uses v2_upload_presigned_put, omits expectedSha256, cancels on AbortSignal, and maps 410/404/503', async () => {
    const { bridge, invoke } = createFakeBridge()
    const sessionEpoch = new SessionEpochController()
    const epoch1 = sessionEpoch.bump('login')
    const storage = createTauriStoragePort({ sessionEpoch, bridge })

    const filePort = createTauriFilePort({
      apiBaseUrl: 'http://192.168.8.83:8088/api/v2',
      runtime: createPlatformContext('tauri-windows'),
      sessionEpoch,
      storage,
      bridge
    })

    // 0 B / > 50 MiB 直接在前端拦截
    await expect(
      filePort.uploadPresignedAttachment({
        file: {
          id: 'f0',
          name: 'empty.bin',
          mimeType: 'application/octet-stream',
          byteSize: 0,
          nativePath: 'C:/a.bin'
        },
        uploadUrl: 'https://oss.example.test/staging/att_0',
        uploadHeaders: { 'Content-Type': 'application/octet-stream' },
        sessionEpoch: epoch1
      })
    ).rejects.toMatchObject({ status: 400, code: 'INVALID_ARGUMENT' })

    await expect(
      filePort.uploadPresignedAttachment({
        file: {
          id: 'fbig',
          name: 'big.bin',
          mimeType: 'application/octet-stream',
          byteSize: 52_428_801,
          nativePath: 'C:/big.bin'
        },
        uploadUrl: 'https://oss.example.test/staging/att_big',
        uploadHeaders: { 'Content-Type': 'application/octet-stream' },
        sessionEpoch: epoch1
      })
    ).rejects.toMatchObject({ status: 413, code: 'ATTACHMENT_TOO_LARGE' })

    // 下载 410 / 404 / 503 映射并透传 transferId（不再透传 expectedSha256）
    invoke.mockResolvedValueOnce({
      status: 410,
      requestId: 'req-410',
      localPath: null,
      relPath: null,
      byteSize: 0,
      errorBody: JSON.stringify({ requestId: 'req-410', error: { code: 'ATTACHMENT_EXPIRED', message: 'expired' } })
    })
    await expect(
      filePort.resolveAttachmentPreviewUrl({
        attachmentId: 'att_exp',
        roomId: 'r1',
        fileName: 'pic.png',
        contentType: 'image/png',
        sessionEpoch: epoch1
      })
    ).rejects.toMatchObject({ status: 410, code: 'ATTACHMENT_EXPIRED' })

    const dlCall = invoke.mock.calls.find(([cmd]) => cmd === 'v2_download_attachment')
    expect('expectedSha256' in (dlCall?.[1]?.input ?? {})).toBe(false)
    expect(typeof dlCall?.[1]?.input?.transferId).toBe('string')

    // AbortSignal 中断上传触发 v2_cancel_transfer（调用 v2_upload_presigned_put）
    const ctrl = new AbortController()
    let rejectUpload!: (err: Error) => void
    invoke.mockImplementation((cmd: string) => {
      if (cmd === 'v2_upload_presigned_put') {
        return new Promise((_res, rej) => {
          rejectUpload = rej
        })
      }
      if (cmd === 'v2_cancel_transfer') {
        rejectUpload?.(new Error('TRANSFER_CANCELLED'))
        return Promise.resolve(true)
      }
      return Promise.resolve(null)
    })

    const uploadPromise = filePort.uploadPresignedAttachment({
      file: { id: 'f1', name: 'doc.pdf', mimeType: 'application/pdf', byteSize: 1024, nativePath: 'C:/doc.pdf' },
      uploadUrl: 'https://oss.example.test/staging/att_1',
      uploadHeaders: { 'Content-Type': 'application/pdf' },
      sessionEpoch: epoch1,
      signal: ctrl.signal
    })
    ctrl.abort()
    await expect(uploadPromise).rejects.toMatchObject({ name: 'AbortError' })
    expect(invoke.mock.calls.some(([cmd]) => cmd === 'v2_cancel_transfer')).toBe(true)
  })

  it('P1-3 TS: aborting during await bridge.listen prevents v2_upload_presigned_put invoke and cleanly throws AbortError', async () => {
    const invoke = vi.fn(async (_cmd: string, _args?: Record<string, unknown>) => null)
    let resolveListen!: (unlisten: () => void) => void
    const unlistenSpy = vi.fn()
    const bridge: NativeBridge = {
      invoke: invoke as NativeBridge['invoke'],
      listen: vi.fn(
        () =>
          new Promise<() => void>((resolve) => {
            resolveListen = resolve
          })
      ) as NativeBridge['listen']
    }

    const sessionEpoch = new SessionEpochController()
    const epoch1 = sessionEpoch.bump('login')
    const storage = createTauriStoragePort({ sessionEpoch, bridge })
    const filePort = createTauriFilePort({
      apiBaseUrl: 'http://192.168.8.83:8088/api/v2',
      runtime: createPlatformContext('tauri-windows'),
      sessionEpoch,
      storage,
      bridge
    })

    const ctrl = new AbortController()
    const uploadPromise = filePort.uploadPresignedAttachment({
      file: {
        id: 'f_race',
        name: 'race.bin',
        mimeType: 'application/octet-stream',
        byteSize: 2048,
        nativePath: 'C:/race.bin'
      },
      uploadUrl: 'https://oss.example.test/staging/att_race',
      uploadHeaders: { 'Content-Type': 'application/octet-stream' },
      sessionEpoch: epoch1,
      signal: ctrl.signal,
      onProgress: () => {}
    })

    // 等待 stageAndroidContentUriIfNeeded 微任务进入 await bridge.listen 后触发 abort
    await Promise.resolve()
    ctrl.abort()
    resolveListen(unlistenSpy)

    await expect(uploadPromise).rejects.toMatchObject({ name: 'AbortError' })
    expect(invoke.mock.calls.some(([cmd]) => cmd === 'v2_upload_presigned_put')).toBe(false)
    expect(invoke.mock.calls.some(([cmd]) => cmd === 'v2_cancel_transfer')).toBe(true)
    expect(unlistenSpy).toHaveBeenCalledTimes(1)

    // 预取消信号触发 resolveAttachmentPreviewUrl 同样不发出 v2_download_attachment
    const preAborted = new AbortController()
    preAborted.abort()
    await expect(
      filePort.resolveAttachmentPreviewUrl({
        attachmentId: 'att_pre',
        roomId: 'r1',
        fileName: 'a.bin',
        contentType: 'application/octet-stream',
        sessionEpoch: epoch1,
        signal: preAborted.signal
      })
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(invoke.mock.calls.some(([cmd]) => cmd === 'v2_download_attachment')).toBe(false)
  })

  it('T08 P1: tauriFilePort.openOrSaveAttachment invokes controlled v2_open_local_attachment and never calls plugin-opener openPath', async () => {
    pluginOpenPathSpy.mockClear()
    const { bridge, invoke } = createFakeBridge()
    const sessionEpoch = new SessionEpochController()
    const epoch1 = sessionEpoch.bump('login')
    const storage = createTauriStoragePort({ sessionEpoch, bridge })

    const filePort = createTauriFilePort({
      apiBaseUrl: 'http://192.168.8.83:15400/api/v2',
      runtime: createPlatformContext('tauri-windows'),
      sessionEpoch,
      storage,
      bridge
    })

    // 1) 正常离线打开直接调用受控 Rust 命令 v2_open_local_attachment，绝不调用 plugin-opener openPath 或 v2_resolve_local_attachment_path
    invoke.mockResolvedValueOnce(undefined)
    await filePort.openOrSaveAttachment('att_cached_1', epoch1)
    expect(invoke).toHaveBeenCalledWith('v2_open_local_attachment', {
      attachmentId: 'att_cached_1',
      sessionEpoch: epoch1
    })
    expect(invoke.mock.calls.some(([cmd]) => cmd === 'v2_resolve_local_attachment_path')).toBe(false)
    expect(pluginOpenPathSpy).not.toHaveBeenCalled()

    // 2) 预取消 AbortSignal 不发出原生调用
    invoke.mockClear()
    const preAborted = new AbortController()
    preAborted.abort()
    await expect(filePort.openOrSaveAttachment('att_cached_1', epoch1, preAborted.signal)).rejects.toMatchObject({
      name: 'AbortError'
    })
    expect(invoke).not.toHaveBeenCalled()

    // 3) Rust 返回 SESSION_EPOCH_STALE 时映射为 SessionEpochStaleError
    invoke.mockRejectedValueOnce(new Error('SESSION_EPOCH_STALE: expected=1, current=2'))
    await expect(filePort.openOrSaveAttachment('att_cached_1', epoch1)).rejects.toBeInstanceOf(SessionEpochStaleError)
    expect(pluginOpenPathSpy).not.toHaveBeenCalled()

    // 4) 内联图片预览仍走 v2_download_attachment + convertFileSrc（pixel.png 零回归）
    invoke.mockResolvedValueOnce({
      status: 200,
      requestId: 'local-cache',
      localPath: 'C:\\Users\\alice\\AppData\\Roaming\\HuLa\\aichat_v2\\accounts\\dep_u\\attachments\\pixel.png',
      relPath: 'attachments/pixel.png',
      byteSize: 68,
      sha256: 'a'.repeat(64),
      errorBody: null
    })
    const preview = await filePort.resolveAttachmentPreviewUrl({
      attachmentId: 'att_pixel',
      roomId: 'r1',
      fileName: 'pixel.png',
      contentType: 'image/png',
      sessionEpoch: epoch1
    })
    expect(preview.localCached).toBe(true)
    expect(preview.url).toContain('pixel.png')
    expect(pluginOpenPathSpy).not.toHaveBeenCalled()
  })

  it('tauriHttpPort rejects non-2xx, non-number status, invalid JSON, and safely handles empty/non-string bodyText', async () => {
    const { bridge, invoke } = createFakeBridge()
    const sessionEpoch = new SessionEpochController()
    sessionEpoch.bump('login')

    const http = createTauriHttpPort({
      apiBaseUrl: 'http://huahome.top:18760/api/v2',
      sessionEpoch,
      bridge
    })

    // 1) 302 非 2xx 状态必须拒绝并携带真实 status 与 requestId
    invoke.mockResolvedValueOnce({
      status: 302,
      requestId: 'req-302',
      bodyText: ''
    })
    await expect(
      http.request({ method: 'POST', path: '/api/v2/auth/login', requireAuth: false })
    ).rejects.toMatchObject({
      name: 'V2HttpError',
      status: 302,
      code: 'HTTP_302',
      requestId: 'req-302'
    })

    // 2) 100 非 2xx 状态同样拒绝
    invoke.mockResolvedValueOnce({
      status: 100,
      requestId: 'req-100',
      bodyText: ''
    })
    await expect(http.request({ method: 'GET', path: '/api/v2/rooms', requireAuth: false })).rejects.toMatchObject({
      name: 'V2HttpError',
      status: 100,
      requestId: 'req-100'
    })

    // 3) 非数字状态（undefined / string / NaN）必须抛出 V2HttpError 并携带 requestId
    for (const badStatus of [undefined, '200', Number.NaN]) {
      invoke.mockResolvedValueOnce({
        status: badStatus,
        requestId: 'req-bad-status',
        bodyText: '{"ok":true}'
      })
      await expect(
        http.request({ method: 'POST', path: '/api/v2/auth/login', requireAuth: false })
      ).rejects.toMatchObject({
        name: 'V2HttpError',
        status: 0,
        code: 'INVALID_HTTP_STATUS',
        requestId: 'req-bad-status'
      })
    }

    // 4) 200 返回非法 JSON（如代理 HTML 页）必须抛出可读 V2HttpError，携带 status 与 requestId
    invoke.mockResolvedValueOnce({
      status: 200,
      requestId: 'req-bad-json',
      bodyText: '<html><body>Captive Portal</body></html>'
    })
    await expect(
      http.request({ method: 'POST', path: '/api/v2/auth/login', requireAuth: false })
    ).rejects.toMatchObject({
      name: 'V2HttpError',
      status: 200,
      code: 'INVALID_JSON_RESPONSE',
      requestId: 'req-bad-json'
    })

    // 5) 200 / 204 空 body 或非字符串 bodyText 不抛 TypeError，返回 data: undefined
    invoke.mockResolvedValueOnce({
      status: 200,
      requestId: 'req-empty',
      bodyText: '   '
    })
    const emptyRes = await http.request({ method: 'PUT', path: '/api/v2/me/password', requireAuth: false })
    expect(emptyRes).toEqual({ data: undefined, requestId: 'req-empty', status: 200 })

    invoke.mockResolvedValueOnce({
      status: 204,
      requestId: 'req-null-body',
      bodyText: null
    })
    const nullBodyRes = await http.request({ method: 'DELETE', path: '/api/v2/blocks/u1', requireAuth: false })
    expect(nullBodyRes).toEqual({ data: undefined, requestId: 'req-null-body', status: 204 })
  })

  it('tauriAuthPort rejects non-object resp.data with explicit HTTP status and requestId instead of TypeError', async () => {
    const { bridge, invoke } = createFakeBridge()
    const sessionEpoch = new SessionEpochController()
    const runtime = createPlatformContext('tauri-android')

    const http = createTauriHttpPort({
      apiBaseUrl: 'http://huahome.top:18760/api/v2',
      sessionEpoch,
      bridge
    })
    const ws = {
      getState: () => 'DISCONNECTED' as const,
      connect: vi.fn(async () => {}),
      disconnect: vi.fn(async () => {}),
      send: vi.fn(async () => {}),
      onFrame: vi.fn(() => () => {}),
      onStateChange: vi.fn(() => () => {})
    }
    const windowPort = {
      openHomeAndCloseLogin: vi.fn(async () => {}),
      openLoginAndCloseHome: vi.fn(async () => {}),
      openExternalUrl: vi.fn(async () => true)
    }
    const auth = createTauriAuthPort({
      deploymentKey: 'http://huahome.top:18760/api/v2',
      apiBaseUrl: 'http://huahome.top:18760/api/v2',
      runtime,
      sessionEpoch,
      http,
      ws,
      window: windowPort,
      bridge
    })

    // 1) login 收到 200 空体 -> 不报 TypeError，抛含 status 与 requestId 的 V2HttpError
    invoke.mockResolvedValueOnce({ status: 200, requestId: 'req-login-empty', bodyText: '' })
    await expect(auth.login({ username: 'alice', password: 'pw' })).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(V2HttpError)
      const httpErr = err as V2HttpError
      expect(httpErr.status).toBe(200)
      expect(httpErr.requestId).toBe('req-login-empty')
      expect(httpErr.message).toContain('200')
      expect(httpErr.message).toContain('req-login-empty')
      return true
    })

    // 2) register 收到 200 原始数组/字符串 -> 抛含 status 与 requestId 的 V2HttpError
    invoke.mockResolvedValueOnce({ status: 200, requestId: 'req-reg-arr', bodyText: '[]' })
    await expect(auth.register!({ username: 'alice', password: 'pw', displayName: 'Alice' })).rejects.toMatchObject({
      name: 'V2HttpError',
      status: 200,
      code: 'INVALID_RESPONSE_BODY',
      requestId: 'req-reg-arr'
    })

    // 3) restoreSession 收到 200 空体 -> 抛含 status 与 requestId 的 V2HttpError
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'v2_session_get_state') {
        return {
          active: true,
          sessionEpoch: 3,
          deploymentKey: 'http://huahome.top:18760/api/v2',
          accountId: 'usr_1',
          sessionId: 'sess_1',
          apiBaseUrl: 'http://huahome.top:18760/api/v2'
        }
      }
      if (cmd === 'v2_http_request') {
        return { status: 200, requestId: 'req-restore-null', bodyText: 'null' }
      }
      return null
    })
    await expect(auth.restoreSession()).rejects.toMatchObject({
      name: 'V2HttpError',
      status: 200,
      code: 'INVALID_RESPONSE_BODY',
      requestId: 'req-restore-null'
    })

    // 4) 200 {} 或缺少必填字段（account.id / sessionId / accessToken）均抛出带 status/requestId 的 V2HttpError
    invoke.mockReset()
    invoke.mockResolvedValueOnce({ status: 200, requestId: 'req-login-empty-obj', bodyText: '{}' })
    await expect(auth.login({ username: 'alice', password: 'pw' })).rejects.toMatchObject({
      name: 'V2HttpError',
      status: 200,
      code: 'INVALID_RESPONSE_BODY',
      requestId: 'req-login-empty-obj'
    })

    invoke.mockResolvedValueOnce({
      status: 200,
      requestId: 'req-login-no-sess',
      bodyText: JSON.stringify({
        account: { id: 'usr_1', username: 'alice', displayName: 'Alice', avatarUrl: null },
        accessToken: 'tok_1'
      })
    })
    await expect(auth.login({ username: 'alice', password: 'pw' })).rejects.toMatchObject({
      name: 'V2HttpError',
      status: 200,
      code: 'INVALID_RESPONSE_BODY',
      requestId: 'req-login-no-sess'
    })
    expect(invoke.mock.calls.some(([cmd]) => cmd === 'v2_session_activate')).toBe(false)

    invoke.mockResolvedValueOnce({ status: 200, requestId: 'req-reg-empty-obj', bodyText: '{}' })
    await expect(auth.register!({ username: 'alice', password: 'pw', displayName: 'Alice' })).rejects.toMatchObject({
      name: 'V2HttpError',
      status: 200,
      code: 'INVALID_RESPONSE_BODY',
      requestId: 'req-reg-empty-obj'
    })

    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'v2_session_get_state') {
        return {
          active: true,
          sessionEpoch: 3,
          deploymentKey: 'http://huahome.top:18760/api/v2',
          accountId: 'usr_1',
          sessionId: 'sess_1',
          apiBaseUrl: 'http://huahome.top:18760/api/v2'
        }
      }
      if (cmd === 'v2_http_request') {
        return { status: 200, requestId: 'req-restore-empty-obj', bodyText: '{}' }
      }
      return null
    })
    await expect(auth.restoreSession()).rejects.toMatchObject({
      name: 'V2HttpError',
      status: 200,
      code: 'INVALID_RESPONSE_BODY',
      requestId: 'req-restore-empty-obj'
    })
    expect(auth.getSession()).toBeNull()
  })

  it('tauriWsPort hands WS_CONNECT_TIMEOUT and WS_AUTH_SEND_TIMEOUT errors to reconnect state machine', async () => {
    vi.useFakeTimers()
    try {
      const { bridge, invoke } = createFakeBridge()
      const sessionEpoch = new SessionEpochController()
      const epoch1 = sessionEpoch.bump('login')
      const http = {
        request: vi.fn(async () => ({
          data: { ticket: 't_timeout', expiresAt: '2026-12-10T02:00:00.000Z' },
          requestId: 'req-t',
          status: 200
        })),
        onUnauthorized: vi.fn(() => () => {})
      } as unknown as import('@/platform/contracts/http').HttpPort

      const ws = createTauriWsPort({
        wsUrl: 'ws://huahome.top:18760/ws/chat',
        http,
        sessionEpoch,
        bridge
      })

      invoke.mockRejectedValueOnce(new Error('WS_CONNECT_TIMEOUT: ws connect exceeded 10000ms'))
      await expect(ws.connect(epoch1)).rejects.toThrow('WS_CONNECT_TIMEOUT')
      expect(ws.getState()).toBe('RECONNECTING')

      invoke.mockRejectedValueOnce(new Error('WS_AUTH_SEND_TIMEOUT: ws auth frame send exceeded 5000ms'))
      await vi.advanceTimersByTimeAsync(500)
      expect(ws.getState()).toBe('RECONNECTING')
      expect(invoke).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })
})
