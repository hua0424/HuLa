import { afterEach, expect, it, vi } from 'vitest'
import { effectScope } from 'vue'
import { ImUrlEnum } from '@/enums'
import {
  captureActiveWebCommandAuth,
  resumeWebCommandSession,
  suspendWebCommandSession
} from '@/services/webCommandAuth'
import { useWebCommandSession } from '@/services/webCommandSession'
import { WsResponseMessageType } from '@/services/wsType'
import { webImRequest } from '@/utils/webImRequest'

const emit = vi.hoisted(() => vi.fn())
vi.mock('@/stores/user', () => ({ useUserStore: () => ({ userInfo: { uid: '11', token: 'old-bearer' } }) }))
vi.mock('@/hooks/useMitt', () => ({ useMitt: { emit } }))

const routerReplace = vi.hoisted(() => vi.fn())
vi.mock('@/router', () => ({ default: { replace: routerReplace } }))
vi.mock('@/hooks/useLogin', () => ({
  useLogin: () => ({ resetLoginState: vi.fn(), logout: vi.fn() })
}))
vi.mock('@/stores/setting', () => ({ useSettingStore: () => ({ toggleLogin: vi.fn() }) }))
vi.mock('@/services/webSocketWeb', () => ({ beginWebLogout: () => suspendWebCommandSession() }))

afterEach(() => {
  emit.mockClear()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('maps command POST and expands result UUID in the real Web adapter', async () => {
  vi.stubEnv('VITE_WEB_API_URL', 'https://example.test/api')
  const requestId = '12345678-1234-4234-8234-123456789abc'
  const body = { requestId, roomId: 'r1', aiclawUid: 'agent', operation: 'discover' }
  const result = { ...body, status: 'accepted' }
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ code: 200, data: result }) })
  vi.stubGlobal('fetch', fetchMock)

  expect(await webImRequest(ImUrlEnum.AICLAW_COMMANDS, body)).toEqual(result)
  expect(fetchMock).toHaveBeenNthCalledWith(
    1,
    'https://example.test/api/im/aiclaw/commands',
    expect.objectContaining({ method: 'POST', body: JSON.stringify(body) })
  )
  expect(await webImRequest(ImUrlEnum.AICLAW_COMMAND_RESULT, undefined, { requestId })).toEqual(result)
  expect(fetchMock).toHaveBeenNthCalledWith(
    2,
    `https://example.test/api/im/aiclaw/commands/${requestId}`,
    expect.objectContaining({ method: 'GET' })
  )
  expect(fetchMock.mock.calls[1][1]).not.toHaveProperty('body')
  expect(fetchMock).toHaveBeenCalledTimes(2)
})

it('does not emit an old generic 406 after the auth epoch changes even when the bearer is unchanged', async () => {
  vi.stubEnv('VITE_WEB_API_URL', 'https://example.test/api')
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      json: async () => {
        resumeWebCommandSession(suspendWebCommandSession())
        return { code: 406 }
      }
    }))
  )

  await expect(webImRequest(ImUrlEnum.GET_USER_INFO_DETAIL)).rejects.toThrow('code 406')
  expect(emit).not.toHaveBeenCalled()
})

it('emits a current generic 406 as a client-less expiration without exposing the bearer', async () => {
  vi.stubEnv('VITE_WEB_API_URL', 'https://example.test/api')
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ code: 406 }) }))

  await expect(webImRequest(ImUrlEnum.GET_USER_INFO_DETAIL)).rejects.toThrow('code 406')
  expect(emit).toHaveBeenCalledExactlyOnceWith(WsResponseMessageType.TOKEN_EXPIRED, { uid: '11' })
})

it.each([401, 406])('reports scoped expiry %i only to the still-current command origin', async (code) => {
  vi.stubEnv('VITE_WEB_API_URL', 'https://example.test/api')
  const response = { ok: code === 406, status: code, json: async () => ({ code }) }
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response))
  const onExpired = vi.fn()
  const origin = { token: 'old-bearer', isCurrent: vi.fn().mockReturnValue(true), onExpired }

  await expect(webImRequest(ImUrlEnum.GET_USER_INFO_DETAIL, undefined, undefined, origin)).rejects.toThrow(String(code))
  expect(onExpired).toHaveBeenCalledTimes(1)
  origin.isCurrent.mockReturnValueOnce(true).mockReturnValue(false)
  await expect(webImRequest(ImUrlEnum.GET_USER_INFO_DETAIL, undefined, undefined, origin)).rejects.toThrow('代次已失效')
  expect(onExpired).toHaveBeenCalledTimes(1)
  expect(emit).not.toHaveBeenCalled()
})

it('expires the Web session on a current scoped profile 406 and disallows another proof request', async () => {
  vi.stubEnv('VITE_WEB_API_URL', 'https://example.test/api')
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ code: 406 }) })
  vi.stubGlobal('fetch', fetchMock)
  const scope = effectScope()
  try {
    const session = scope.run(() => useWebCommandSession(() => ({ uid: '11', token: 'old-bearer' })))!
    await expect(session.ensure()).resolves.toBeUndefined()
    expect(captureActiveWebCommandAuth()).toBeUndefined()
    await expect(session.ensure()).resolves.toBeUndefined()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(routerReplace).toHaveBeenCalledExactlyOnceWith('/mobile/login'))
    expect(emit).not.toHaveBeenCalled()
  } finally {
    scope.stop()
    resumeWebCommandSession(suspendWebCommandSession())
  }
})
