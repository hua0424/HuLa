import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TauriCommand } from '@/enums'
import { groupListMember } from '@/utils/ImRequestUtils'

const { browser, invokeWithErrorHandler, members } = vi.hoisted(() => ({
  browser: { value: true },
  invokeWithErrorHandler: vi.fn(),
  members: [{ uid: '224666066130432', name: 'OpenCmdTestAI', myName: 'Agent', userType: 4 }]
}))
vi.mock('@/utils/PlatformConstants', () => ({ isWeb: () => browser.value }))
vi.mock('@/utils/TauriInvokeHandler', () => ({ ErrorType: { Network: 'Network' }, invokeWithErrorHandler }))
vi.mock('@/stores/chat', () => ({ useChatStore: vi.fn() }))
vi.mock('@/stores/group', () => ({ useGroupStore: vi.fn() }))
vi.mock('@/stores/user', () => ({ useUserStore: () => ({ userInfo: { token: 'mock-caller-token' } }) }))

const roomId = '227571649285632'

describe('group member loading for the @ picker', () => {
  beforeEach(() => {
    browser.value = true
    invokeWithErrorHandler.mockReset().mockRejectedValue(new Error('No native IPC in the browser'))
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('loads the exact group and returns its selectable member identities via Web HTTP, not Tauri IPC', async () => {
    const base = 'http://127.0.0.1:9/api'
    vi.stubEnv('VITE_WEB_API_URL', base)
    const fetch = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ code: 200, success: true, data: members }) })
    vi.stubGlobal('fetch', fetch)

    await expect(groupListMember(roomId, { showError: false })).resolves.toEqual(members)
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      `${base}/im/room/group/listMember?roomId=${roomId}`,
      expect.objectContaining({ method: 'GET', headers: expect.objectContaining({ Token: 'mock-caller-token' }) })
    )
    expect(invokeWithErrorHandler).not.toHaveBeenCalled()
  })

  it('preserves the scoped native command and silent-error option on Android and desktop', async () => {
    browser.value = false
    invokeWithErrorHandler.mockResolvedValue(members)

    await expect(groupListMember(roomId, { showError: false })).resolves.toEqual(members)
    expect(invokeWithErrorHandler).toHaveBeenCalledExactlyOnceWith(
      TauriCommand.GET_ROOM_MEMBERS,
      { roomId, room_id: roomId },
      { errorType: 'Network', showError: false }
    )
  })
})
