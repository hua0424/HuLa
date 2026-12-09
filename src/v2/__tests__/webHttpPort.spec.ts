import { describe, expect, it, vi } from 'vitest'
import { SessionEpochStaleError, V2HttpError } from '@/v2/platform/contracts/http'
import { SessionEpochController } from '@/v2/platform/sessionEpoch'
import { createWebHttpPort, type CsrfSessionSnapshot } from '@/v2/platform/web/webHttpPort'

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

  it('forbids replay when account.id, sessionId, or sessionEpoch changes during CSRF refresh', async () => {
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

      await expect(
        http.request({
          method: 'POST',
          path: '/api/v2/rooms/1/messages',
          body: { text: 'do not replay' },
          sessionEpoch: epoch1
        })
      ).rejects.toBeInstanceOf(V2HttpError)

      expect(fetchImpl).toHaveBeenCalledTimes(1)
      expect(onMismatch).toHaveBeenCalledWith('mismatch', epoch1)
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
})
