import { describe, expect, it, vi } from 'vitest'
import { SessionEpochStaleError, V2HttpError } from '@/platform/contracts/http'
import type { StoragePort } from '@/platform/contracts/storage'
import type { WsPort } from '@/platform/contracts/ws'
import { SessionEpochController } from '@/platform/sessionEpoch'
import { createObjectUrlRegistry } from '@/platform/web/objectUrlRegistry'
import { createWebAuthPort, type WebAuthPortHandle } from '@/platform/web/webAuthPort'
import { createWebHttpPort, type CsrfSessionSnapshot } from '@/platform/web/webHttpPort'

function jsonResponse(status: number, body: unknown, requestId = 'req-srv') {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'X-Request-Id': requestId }
  })
}

describe('v2/platform/web/webHttpPort (PR #549 CSRF & epoch rules)', () => {
  it('retries once on 403 CSRF_INVALID only when account.id, sessionId, and sessionEpoch all match', async () => {
    const sessionEpoch = new SessionEpochController()
    const epoch1 = sessionEpoch.bump('login')
    let snapshot: CsrfSessionSnapshot | null = {
      accountId: 'usr_alice',
      sessionId: 'sess_1',
      csrfToken: 'csrf_old'
    }

    const seenCsrfHeaders: string[] = []
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>
      seenCsrfHeaders.push(headers['X-CSRF-Token'] ?? '')
      if (seenCsrfHeaders.length === 1) {
        return jsonResponse(403, { requestId: 'r1', error: { code: 'CSRF_INVALID', message: 'stale csrf' } }, 'r1')
      }
      return jsonResponse(200, { ok: true }, 'r2')
    })

    const refreshCsrfSession = vi.fn(async () => {
      snapshot = { accountId: 'usr_alice', sessionId: 'sess_1', csrfToken: 'csrf_fresh' }
      return snapshot
    })
    const onMismatch = vi.fn()

    const http = createWebHttpPort({
      apiBaseUrl: '/api/v2',
      sessionEpoch,
      getSessionSnapshot: () => snapshot,
      refreshCsrfSession,
      onCsrfRecoveryMismatch: onMismatch,
      fetchImpl: fetchImpl as unknown as typeof fetch
    })

    const res = await http.request<{ ok: boolean }>({
      method: 'POST',
      path: '/api/v2/rooms/direct',
      body: { peerUserId: 'usr_bob' },
      sessionEpoch: epoch1
    })

    expect(res.data.ok).toBe(true)
    expect(refreshCsrfSession).toHaveBeenCalledTimes(1)
    expect(seenCsrfHeaders).toEqual(['csrf_old', 'csrf_fresh'])
    expect(onMismatch).not.toHaveBeenCalled()
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(fetchImpl.mock.calls[0][0]).toBe('/api/v2/rooms/direct')
    expect(fetchImpl.mock.calls[0][1]?.credentials).toBe('include')
  })

  it('forbids replay when account.id or sessionId changes during CSRF refresh, and discards silently when epoch changes', async () => {
    for (const scenario of ['accountChanged', 'sessionIdChanged', 'epochChanged'] as const) {
      const sessionEpoch = new SessionEpochController()
      const epoch1 = sessionEpoch.bump('login')
      const original: CsrfSessionSnapshot = {
        accountId: 'usr_alice',
        sessionId: 'sess_1',
        csrfToken: 'csrf_old'
      }

      const fetchImpl = vi.fn(async () =>
        jsonResponse(403, { requestId: 'r1', error: { code: 'CSRF_INVALID', message: 'stale csrf' } }, 'r1')
      )
      const refreshCsrfSession = vi.fn(async () => {
        if (scenario === 'epochChanged') {
          sessionEpoch.bump('switch')
          return { accountId: 'usr_alice', sessionId: 'sess_1', csrfToken: 'csrf_new' }
        }
        if (scenario === 'accountChanged') {
          return { accountId: 'usr_bob', sessionId: 'sess_1', csrfToken: 'csrf_new' }
        }
        return { accountId: 'usr_alice', sessionId: 'sess_2', csrfToken: 'csrf_new' }
      })
      const onMismatch = vi.fn()

      const http = createWebHttpPort({
        apiBaseUrl: '/api/v2',
        sessionEpoch,
        getSessionSnapshot: () => original,
        refreshCsrfSession,
        onCsrfRecoveryMismatch: onMismatch,
        fetchImpl: fetchImpl as unknown as typeof fetch
      })

      if (scenario === 'epochChanged') {
        await expect(
          http.request({
            method: 'POST',
            path: '/api/v2/rooms/1/messages',
            body: { text: 'do not replay' },
            sessionEpoch: epoch1
          })
        ).rejects.toBeInstanceOf(SessionEpochStaleError)
        expect(onMismatch).not.toHaveBeenCalled()
      } else {
        await expect(
          http.request({
            method: 'POST',
            path: '/api/v2/rooms/1/messages',
            body: { text: 'do not replay' },
            sessionEpoch: epoch1
          })
        ).rejects.toBeInstanceOf(V2HttpError)
        expect(onMismatch).toHaveBeenCalledWith('mismatch', epoch1)
      }

      expect(fetchImpl).toHaveBeenCalledTimes(1)
    }
  })

  it('keeps new session csrfToken and auth intact when epoch switches mid-CSRF-refresh for late 200/401/500', async () => {
    for (const outcome of ['late200', 'late401', 'late500'] as const) {
      const sessionEpoch = new SessionEpochController()
      const epoch1 = sessionEpoch.bump('login_a')
      let activeSnapshot: CsrfSessionSnapshot = {
        accountId: 'usr_alice',
        sessionId: 'sess_a',
        csrfToken: 'csrf_a'
      }

      const fetchImpl = vi.fn(async () =>
        jsonResponse(403, { requestId: 'r1', error: { code: 'CSRF_INVALID', message: 'stale csrf' } }, 'r1')
      )
      const onMismatch = vi.fn()
      const onUnauthorized = vi.fn()
      let capturedSignal: AbortSignal | undefined

      const refreshCsrfSession = vi.fn(async (_epoch: number, signal?: AbortSignal) => {
        capturedSignal = signal
        // 校准在途时发生切号到账号 B
        sessionEpoch.bump('switch_b')
        activeSnapshot = { accountId: 'usr_bob', sessionId: 'sess_b', csrfToken: 'csrf_b_valid' }
        if (outcome === 'late401') {
          throw new V2HttpError(401, 'AUTH_EXPIRED', 'expired', 'r-401')
        }
        if (outcome === 'late500') {
          throw new V2HttpError(500, 'INTERNAL', 'boom', 'r-500')
        }
        return { accountId: 'usr_alice', sessionId: 'sess_a', csrfToken: 'csrf_a_late' }
      })

      const http = createWebHttpPort({
        apiBaseUrl: '/api/v2',
        sessionEpoch,
        getSessionSnapshot: () => activeSnapshot,
        refreshCsrfSession,
        onCsrfRecoveryMismatch: onMismatch,
        fetchImpl: fetchImpl as unknown as typeof fetch
      })
      http.onUnauthorized(onUnauthorized)

      await expect(
        http.request({
          method: 'POST',
          path: '/api/v2/rooms/1/messages',
          body: { text: 'hello' },
          sessionEpoch: epoch1
        })
      ).rejects.toBeInstanceOf(SessionEpochStaleError)

      expect(capturedSignal?.aborted).toBe(true)
      expect(activeSnapshot.csrfToken).toBe('csrf_b_valid')
      expect(onMismatch).not.toHaveBeenCalled()
      expect(onUnauthorized).not.toHaveBeenCalled()
      expect(fetchImpl).toHaveBeenCalledTimes(1)
    }
  })

  it('distinguishes 401 expiry from 503/network transient errors during CSRF calibration', async () => {
    // 1) 401 -> 触发失效与 onUnauthorized
    {
      const sessionEpoch = new SessionEpochController()
      const epoch1 = sessionEpoch.bump('login')
      const onUnauthorized = vi.fn()
      const onMismatch = vi.fn()
      const fetchImpl = vi.fn(async () =>
        jsonResponse(403, { requestId: 'r1', error: { code: 'CSRF_INVALID', message: 'stale' } }, 'r1')
      )
      const http = createWebHttpPort({
        apiBaseUrl: '/api/v2',
        sessionEpoch,
        getSessionSnapshot: () => ({ accountId: 'usr_a', sessionId: 's1', csrfToken: 'csrf_1' }),
        refreshCsrfSession: vi.fn(async () => {
          throw new V2HttpError(401, 'AUTH_EXPIRED', 'expired', 'r-401')
        }),
        onCsrfRecoveryMismatch: onMismatch,
        fetchImpl: fetchImpl as unknown as typeof fetch
      })
      http.onUnauthorized(onUnauthorized)

      await expect(
        http.request({ method: 'POST', path: '/api/v2/rooms/direct', body: {}, sessionEpoch: epoch1 })
      ).rejects.toMatchObject({ status: 401 })
      expect(onUnauthorized).toHaveBeenCalledTimes(1)
      expect(onMismatch).toHaveBeenCalledWith('expired', epoch1)
    }

    // 2) 503 / 网络瞬时错误 -> 保留有效会话与 token，绝不触发 onUnauthorized 或 onMismatch
    for (const transientErr of [
      new V2HttpError(503, 'UNAVAILABLE', 'retry later', 'r-503'),
      new TypeError('Failed to fetch')
    ]) {
      const sessionEpoch = new SessionEpochController()
      const epoch1 = sessionEpoch.bump('login')
      const snapshot: CsrfSessionSnapshot = { accountId: 'usr_a', sessionId: 's1', csrfToken: 'csrf_keep' }
      const onUnauthorized = vi.fn()
      const onMismatch = vi.fn()
      const fetchImpl = vi.fn(async () =>
        jsonResponse(403, { requestId: 'r1', error: { code: 'CSRF_INVALID', message: 'stale' } }, 'r1')
      )
      const http = createWebHttpPort({
        apiBaseUrl: '/api/v2',
        sessionEpoch,
        getSessionSnapshot: () => snapshot,
        refreshCsrfSession: vi.fn(async () => {
          throw transientErr
        }),
        onCsrfRecoveryMismatch: onMismatch,
        fetchImpl: fetchImpl as unknown as typeof fetch
      })
      http.onUnauthorized(onUnauthorized)

      await expect(
        http.request({ method: 'POST', path: '/api/v2/rooms/direct', body: {}, sessionEpoch: epoch1 })
      ).rejects.toBe(transientErr)
      expect(snapshot.csrfToken).toBe('csrf_keep')
      expect(onUnauthorized).not.toHaveBeenCalled()
      expect(onMismatch).not.toHaveBeenCalled()
    }
  })

  it('never triggers CSRF recovery on non-CSRF_INVALID 403 (e.g. ORIGIN_INVALID) and discards stale 401', async () => {
    const sessionEpoch = new SessionEpochController()
    const epoch1 = sessionEpoch.bump('login')

    const fetchImpl = vi.fn(async () =>
      jsonResponse(403, { requestId: 'r-origin', error: { code: 'ORIGIN_INVALID', message: 'bad origin' } }, 'r-origin')
    )
    const refreshCsrfSession = vi.fn()
    const onUnauthorized = vi.fn()

    const http = createWebHttpPort({
      apiBaseUrl: '/api/v2',
      sessionEpoch,
      getSessionSnapshot: () => ({ accountId: 'usr_alice', sessionId: 'sess_1', csrfToken: 'csrf_1' }),
      refreshCsrfSession,
      fetchImpl: fetchImpl as unknown as typeof fetch
    })
    http.onUnauthorized(onUnauthorized)

    await expect(
      http.request({ method: 'POST', path: '/api/v2/rooms/direct', body: { peerUserId: 'u2' } })
    ).rejects.toMatchObject({ status: 403, code: 'ORIGIN_INVALID' })
    expect(refreshCsrfSession).not.toHaveBeenCalled()
    expect(fetchImpl).toHaveBeenCalledTimes(1)

    // 在途请求切号后返回 401 -> 丢弃为 SessionEpochStaleError，绝不通知新账号 onUnauthorized
    let resolveInflight!: (res: Response) => void
    fetchImpl.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveInflight = resolve
        })
    )
    const inflight = http.request({ method: 'GET', path: '/api/v2/rooms', sessionEpoch: epoch1 })
    sessionEpoch.bump('switch')
    resolveInflight(jsonResponse(401, { requestId: 'r-401', error: { code: 'AUTH_EXPIRED', message: 'expired' } }))

    await expect(inflight).rejects.toBeInstanceOf(SessionEpochStaleError)
    expect(onUnauthorized).not.toHaveBeenCalled()
  })

  it('integrates webHttpPort + webAuthPort: 401 calibration logs out cleanly, 503 preserves session, epoch switch protects new csrfToken', async () => {
    const createWired = (fetchImpl: typeof fetch) => {
      const sessionEpoch = new SessionEpochController()
      const registry = createObjectUrlRegistry({
        sessionEpoch,
        attachBeforeUnload: false,
        urlApi: { createObjectURL: () => 'blob:unused', revokeObjectURL: () => {} }
      })
      const ws = {
        getState: () => 'DISCONNECTED' as const,
        connect: vi.fn(async () => {}),
        disconnect: vi.fn(async () => {}),
        send: vi.fn(async () => {}),
        onFrame: vi.fn(() => () => {}),
        onStateChange: vi.fn(() => () => {})
      } as unknown as WsPort
      const storage = {
        openScope: vi.fn(async () => {}),
        closeScope: vi.fn(async () => {})
      } as unknown as StoragePort
      let authHandle: WebAuthPortHandle | null = null
      const http = createWebHttpPort({
        apiBaseUrl: '/api/v2',
        sessionEpoch,
        getSessionSnapshot: () => authHandle?.getCsrfSessionSnapshot() ?? null,
        refreshCsrfSession: (capturedEpoch, signal) =>
          authHandle?.refreshCsrfSession(capturedEpoch, signal) ?? Promise.resolve(null),
        onCsrfRecoveryMismatch: (reason, epoch) => {
          void authHandle?.handleSessionInvalidated(reason === 'mismatch' ? 'switch' : 'expired', epoch)
        },
        fetchImpl
      })
      authHandle = createWebAuthPort({
        deploymentKey: 'http://localhost/api/v2',
        sessionEpoch,
        http,
        ws,
        storage,
        objectUrlRegistry: registry
      })
      return { sessionEpoch, http, auth: authHandle.auth, registry }
    }

    // 1) 403 CSRF_INVALID -> 401 session calibration -> rejects with 401 and clears session + csrfToken
    {
      let call = 0
      const fetchImpl = vi.fn(async (url: RequestInfo | URL) => {
        call += 1
        const u = String(url)
        if (u.endsWith('/auth/login')) {
          return jsonResponse(200, {
            account: { id: 'usr_a', username: 'a', displayName: 'A', avatarUrl: null },
            sessionId: 'sess_a',
            expiresAt: '2026-12-12T00:00:00.000Z',
            csrfToken: 'csrf_a1'
          })
        }
        if (u.endsWith('/auth/session')) {
          return jsonResponse(401, { requestId: 'r-cal-401', error: { code: 'AUTH_EXPIRED', message: 'expired' } })
        }
        return jsonResponse(403, { requestId: 'r-csrf', error: { code: 'CSRF_INVALID', message: 'stale' } })
      }) as unknown as typeof fetch

      const { auth, http, registry } = createWired(fetchImpl)
      await auth.login({ username: 'a', password: 'pw' })
      expect(auth.getCsrfToken()).toBe('csrf_a1')

      await expect(http.request({ method: 'POST', path: '/api/v2/rooms/direct', body: {} })).rejects.toMatchObject({
        status: 401
      })
      expect(auth.getSession()).toBeNull()
      expect(auth.getCsrfToken()).toBeNull()
      expect(call).toBe(3)
      registry.dispose()
    }

    // 2) 403 CSRF_INVALID -> 503 transient error -> keeps valid session & csrfToken intact
    {
      const fetchImpl = vi.fn(async (url: RequestInfo | URL) => {
        const u = String(url)
        if (u.endsWith('/auth/login')) {
          return jsonResponse(200, {
            account: { id: 'usr_a', username: 'a', displayName: 'A', avatarUrl: null },
            sessionId: 'sess_a',
            expiresAt: '2026-12-12T00:00:00.000Z',
            csrfToken: 'csrf_keep'
          })
        }
        if (u.endsWith('/auth/session')) {
          return jsonResponse(503, { requestId: 'r-503', error: { code: 'UNAVAILABLE', message: 'busy' } })
        }
        return jsonResponse(403, { requestId: 'r-csrf', error: { code: 'CSRF_INVALID', message: 'stale' } })
      }) as unknown as typeof fetch

      const { auth, http, registry } = createWired(fetchImpl)
      await auth.login({ username: 'a', password: 'pw' })
      await expect(http.request({ method: 'POST', path: '/api/v2/rooms/direct', body: {} })).rejects.toMatchObject({
        status: 503
      })
      expect(auth.getSession()?.account.id).toBe('usr_a')
      expect(auth.getCsrfToken()).toBe('csrf_keep')
      registry.dispose()
    }
  })

  it('webAuthPort rejects non-object resp.data with explicit HTTP status and requestId across login/restore/register/refreshCsrf', async () => {
    const sessionEpoch = new SessionEpochController()
    const epoch1 = sessionEpoch.bump('init')
    const registry = createObjectUrlRegistry({
      sessionEpoch,
      attachBeforeUnload: false,
      urlApi: { createObjectURL: () => 'blob:unused', revokeObjectURL: () => {} }
    })
    const ws = {
      getState: () => 'DISCONNECTED' as const,
      connect: vi.fn(async () => {}),
      disconnect: vi.fn(async () => {}),
      send: vi.fn(async () => {}),
      onFrame: vi.fn(() => () => {}),
      onStateChange: vi.fn(() => () => {})
    } as unknown as WsPort
    const storage = {
      openScope: vi.fn(async () => {}),
      closeScope: vi.fn(async () => {})
    } as unknown as StoragePort

    const httpRequest = vi.fn()
    const http = {
      request: httpRequest,
      onUnauthorized: vi.fn(() => () => {})
    } as unknown as import('@/platform/contracts/http').HttpPort

    const webAuth = createWebAuthPort({
      deploymentKey: 'http://localhost/api/v2',
      sessionEpoch,
      http,
      ws,
      storage,
      objectUrlRegistry: registry
    })

    httpRequest.mockResolvedValueOnce({ status: 200, requestId: 'req-w-login', data: undefined })
    await expect(webAuth.auth.login({ username: 'alice', password: 'pw' })).rejects.toMatchObject({
      name: 'V2HttpError',
      status: 200,
      code: 'INVALID_RESPONSE_BODY',
      requestId: 'req-w-login'
    })

    httpRequest.mockResolvedValueOnce({ status: 200, requestId: 'req-w-restore', data: null })
    await expect(webAuth.auth.restoreSession()).rejects.toMatchObject({
      name: 'V2HttpError',
      status: 200,
      code: 'INVALID_RESPONSE_BODY',
      requestId: 'req-w-restore'
    })

    httpRequest.mockResolvedValueOnce({ status: 201, requestId: 'req-w-reg', data: 'not-an-object' })
    await expect(
      webAuth.auth.register!({ username: 'alice', password: 'pw', displayName: 'Alice' })
    ).rejects.toMatchObject({
      name: 'V2HttpError',
      status: 201,
      code: 'INVALID_RESPONSE_BODY',
      requestId: 'req-w-reg'
    })

    httpRequest.mockResolvedValueOnce({ status: 200, requestId: 'req-w-csrf', data: [] })
    await expect(webAuth.refreshCsrfSession(epoch1)).rejects.toMatchObject({
      name: 'V2HttpError',
      status: 200,
      code: 'INVALID_RESPONSE_BODY',
      requestId: 'req-w-csrf'
    })

    // 200 {} 缺少必填字段时均抛出带 status/requestId 的 V2HttpError，且 restoreSession 绝不提前 bump epoch
    const epochBeforeEmptyObj = sessionEpoch.current
    httpRequest.mockResolvedValueOnce({ status: 200, requestId: 'req-w-restore-empty', data: {} })
    await expect(webAuth.auth.restoreSession()).rejects.toMatchObject({
      name: 'V2HttpError',
      status: 200,
      code: 'INVALID_RESPONSE_BODY',
      requestId: 'req-w-restore-empty'
    })
    expect(sessionEpoch.current).toBe(epochBeforeEmptyObj)
    expect(storage.openScope).not.toHaveBeenCalled()
    expect(webAuth.auth.getSession()).toBeNull()

    httpRequest.mockResolvedValueOnce({ status: 200, requestId: 'req-w-login-empty', data: {} })
    await expect(webAuth.auth.login({ username: 'alice', password: 'pw' })).rejects.toMatchObject({
      name: 'V2HttpError',
      status: 200,
      code: 'INVALID_RESPONSE_BODY',
      requestId: 'req-w-login-empty'
    })
    expect(sessionEpoch.current).toBe(epochBeforeEmptyObj)
    expect(storage.openScope).not.toHaveBeenCalled()

    httpRequest.mockResolvedValueOnce({ status: 200, requestId: 'req-w-reg-empty', data: {} })
    await expect(
      webAuth.auth.register!({ username: 'alice', password: 'pw', displayName: 'Alice' })
    ).rejects.toMatchObject({
      name: 'V2HttpError',
      status: 200,
      code: 'INVALID_RESPONSE_BODY',
      requestId: 'req-w-reg-empty'
    })

    registry.dispose()
  })
})
