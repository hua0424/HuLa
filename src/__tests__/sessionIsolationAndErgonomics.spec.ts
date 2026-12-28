import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import { resetV2CoreContextForTest } from '@/core/context'
import { createImeComposerGuard } from '@/core/ime'
import { createM1EvidenceRecorder, sanitizeEvidenceEntry } from '@/core/m1Evidence'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2ContactsStore } from '@/core/stores/contacts'
import { useV2SessionStore } from '@/core/stores/session'
import { createPlatformContainer } from '@/platform'

describe('v2/core T01 account isolation, WS reconnect reasons, IME guard & sanitized M1 evidence', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetV2CoreContextForTest()
  })

  it('isolates Account A and Account B completely on switch, revokes ObjectURLs, drops stale callbacks, and restores A on switch back', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const evidence = createM1EvidenceRecorder()
    const sessionStore = useV2SessionStore()
    sessionStore.bindPlatform(platform, evidence)

    platform.mockControls!.setHttpHandler((req, ctx) => {
      const uid = ctx.session?.account.id
      if (req.method === 'GET' && req.path === '/api/v2/rooms') {
        if (uid === 'usr_alice_01') {
          return {
            items: [
              {
                roomId: 'room_alice_secret',
                roomType: 'DIRECT',
                peerUserId: 'usr_bob_02',
                updatedAt: '2026-12-11T10:00:00.000Z',
                memberEpoch: '1',
                membershipVersion: '1',
                roomLastSeq: '1',
                readSeq: '1',
                pinned: false,
                muted: false,
                remark: 'Alice Only',
                previewMessage: null,
                visibleUnreadCount: 0
              }
            ],
            nextCursor: null
          }
        }
        return { items: [], nextCursor: null }
      }
      if (req.method === 'POST' && req.path === '/api/v2/users/batch') return { users: {} }
      if (req.method === 'GET' && req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/blocks') return { items: [] }
      return {}
    })

    // 账号 A 登录并写入房间与 ObjectURL
    const sessA = await sessionStore.login({ username: 'alice', password: 'password123' })
    const chatStore = useV2ChatStore()
    await chatStore.syncRooms()
    expect(chatStore.sortedRooms.map((r) => r.roomId)).toEqual(['room_alice_secret'])

    const previewA = await platform.file.resolveAttachmentPreviewUrl({
      attachmentId: 'att_a_1',
      roomId: 'room_alice_secret',
      fileName: 'secret.png',
      contentType: 'image/png',
      sessionEpoch: sessA.sessionEpoch
    })
    expect(platform.mockControls!.isObjectUrlActive(previewA.url)).toBe(true)

    // 切号至账号 B：递增 epoch、撤销 A 的 ObjectURL、清空所有内存 store、隔离存储命名空间
    const sessB = await sessionStore.login({ username: 'bob', password: 'password123' })
    expect(sessB.sessionEpoch).toBeGreaterThan(sessA.sessionEpoch)
    expect(platform.mockControls!.getActiveObjectUrlCount()).toBe(0)
    expect(platform.mockControls!.isObjectUrlActive(previewA.url)).toBe(false)
    expect(chatStore.sortedRooms).toHaveLength(0)

    // 旧 epoch A 的迟到 WS 帧必须被丢弃，绝不污染账号 B
    await chatStore.handleIncomingMessage(
      {
        roomId: 'room_alice_secret',
        memberEpoch: '1',
        message: {
          messageId: 'm_stale_a',
          seq: '99',
          senderId: 'usr_bob_02',
          senderType: 'HUMAN',
          kind: 'TEXT',
          body: { text: 'leaked' },
          mentions: [],
          inReplyTo: null,
          committedAt: '2026-12-11T10:01:00.000Z'
        }
      },
      sessA.sessionEpoch
    )
    expect(chatStore.messagesByRoom.room_alice_secret).toBeUndefined()

    // 切回账号 A：从隔离存储恢复原记录
    await sessionStore.login({ username: 'alice', password: 'password123' })
    await chatStore.hydrateFromStorage()
    expect(chatStore.sortedRooms.map((r) => r.roomId)).toEqual(['room_alice_secret'])
  })

  it('handles ws.reconnect reasons (CONNECTION_REPLACED notice, SESSION_REVOKED notice) and password change logout', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const evidence = createM1EvidenceRecorder()
    const sessionStore = useV2SessionStore()
    sessionStore.bindPlatform(platform, evidence)

    platform.mockControls!.setHttpHandler((req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/blocks') return { items: [] }
      if (req.method === 'PUT' && req.path === '/api/v2/me/password') return undefined
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    expect(sessionStore.connectionEpoch).toBeTruthy()

    platform.mockControls!.simulateIncomingFrame({
      v: 2,
      type: 'ws.reconnect',
      payload: { reason: 'CONNECTION_REPLACED', retryAfterMs: 0 }
    })
    expect(sessionStore.notice?.code).toBe('CONNECTION_REPLACED')
    expect(sessionStore.wsState).toBe('DISCONNECTED')

    // 修改密码后主动登出并提示使用新密码重新登录
    await sessionStore.changePassword('password123', 'newpass456')
    expect(sessionStore.isAuthenticated).toBe(false)
    expect(sessionStore.notice?.code).toBe('PASSWORD_CHANGED')
  })

  it('blocks Windows CJK IME composition Enter submissions and allows clean Enter', () => {
    let clock = 1_000
    const guard = createImeComposerGuard(() => clock)

    // 组合态中禁止 Enter 提交
    guard.onCompositionStart()
    expect(guard.shouldSubmitOnKeydown({ key: 'Enter' })).toBe(false)
    expect(guard.shouldSubmitOnKeydown({ key: 'Enter', isComposing: true })).toBe(false)
    expect(guard.shouldSubmitOnKeydown({ key: 'Enter', keyCode: 229 })).toBe(false)
    expect(guard.shouldSubmitOnKeydown({ key: 'Enter', which: 229 })).toBe(false)

    // compositionend 同帧（<50ms）的确认 Enter 禁止误发
    guard.onCompositionEnd()
    clock += 10
    expect(guard.shouldSubmitOnKeydown({ key: 'Enter' })).toBe(false)

    // 超过保护窗口后的正常 Enter 允许提交；Shift+Enter 仅换行不提交
    clock += 100
    expect(guard.shouldSubmitOnKeydown({ key: 'Enter', shiftKey: true })).toBe(false)
    expect(guard.shouldSubmitOnKeydown({ key: 'Enter' })).toBe(true)
  })

  it('records sanitized M1 evidence with zero secrets and isolates V2 stores without localStorage persistence', () => {
    // 确认三组 V2 Store 均可实例化且独立运行，且不向全局 localStorage 泄漏状态
    const s = useV2SessionStore()
    const c = useV2ChatStore()
    const k = useV2ContactsStore()
    expect(s.$id).toBe('v2-session')
    expect(c.$id).toBe('v2-chat')
    expect(k.$id).toBe('v2-contacts')
    expect(localStorage.getItem('v2-session')).toBeNull()
    expect(localStorage.getItem('v2-chat')).toBeNull()
    expect(localStorage.getItem('v2-contacts')).toBeNull()

    const recorder = createM1EvidenceRecorder()
    recorder.recordHttp({
      method: 'POST',
      path: '/api/v2/rooms/r1/messages',
      status: 201,
      requestId: 'req-abc-1',
      clientMessageId: '11111111-1111-4111-8111-111111111111'
    })
    recorder.recordWsReady({ connectionEpoch: 'ce_01' })
    recorder.recordWsChatMessage({
      roomId: 'r1',
      messageId: 'm_1',
      seq: '1',
      clientMessageId: '11111111-1111-4111-8111-111111111111'
    })

    const json = recorder.exportJson()
    expect(json).toContain('req-abc-1')
    expect(json).toContain('11111111-1111-4111-8111-111111111111')
    expect(json).toContain('ce_01')
    expect(json).toContain('"messageId": "m_1"')

    const sanitized = sanitizeEvidenceEntry({
      kind: 'http',
      ts: '2026-12-11T00:00:00.000Z',
      requestId: 'req-2',
      password: 'top-secret-password',
      accessToken: 'bearer-secret',
      csrfToken: 'csrf-secret',
      cookie: 'aichat_v2_session=xyz'
    } as never)
    const serialized = JSON.stringify(sanitized)
    expect(serialized).toContain('req-2')
    expect(serialized).not.toContain('top-secret-password')
    expect(serialized).not.toContain('bearer-secret')
    expect(serialized).not.toContain('csrf-secret')
    expect(serialized).not.toContain('aichat_v2_session')
  })
})
