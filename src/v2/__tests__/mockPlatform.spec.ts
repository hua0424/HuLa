import { createPinia, defineStore, setActivePinia } from 'pinia'
import { createPersistedState } from 'pinia-plugin-persistedstate'
import { createApp, ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createV2StoreOptions, V2_STORE_OPTIONS } from '@/v2/core/storeOptions'
import { createPlatformContainer, resetPlatformForTest } from '@/v2/platform'
import {
  canRetryAfterCsrfRefresh,
  classifyWsReconnectAction,
  MAX_ATTACHMENT_BYTES,
  MAX_AVATAR_BYTES,
  SessionEpochStaleError,
  shouldAutoReconnect,
  shouldRetryWsAuthFailure,
  V2HttpError
} from '@/v2/platform/contracts'
import { createMockPlatform } from '@/v2/platform/mock/mockPlatform'

describe('v2/platform/mockPlatform & container', () => {
  afterEach(() => {
    resetPlatformForTest()
    localStorage.clear()
  })

  it('isolates account A -> B -> A storage scopes and rejects stale-epoch writes', async () => {
    const platform = createMockPlatform({ runtimePlatform: 'tauri-windows' })
    const sessionA = await platform.auth.login({ username: 'alice', password: 'password123' })
    expect(sessionA.account.id).toBe('usr_alice_01')
    expect(sessionA.clientType).toBe('WINDOWS')
    expect(await platform.auth.getAccessToken()).toBeTruthy()
    expect(platform.auth.getCsrfToken()).toBeNull()

    await platform.storage.upsertRooms(
      [
        {
          roomId: 'room_a1',
          roomType: 'DIRECT',
          name: 'Alice Direct',
          avatarUrl: null,
          peerUserId: 'usr_bob_02',
          ownerId: null,
          memberEpoch: '1',
          membershipVersion: '1',
          pinned: false,
          muted: false,
          roomLastSeq: '2',
          serverUnreadCount: 1,
          previewJson: null,
          updatedAt: '2026-12-10T01:00:00.000Z'
        }
      ],
      sessionA.sessionEpoch
    )
    await platform.storage.upsertMessages(
      [
        {
          roomId: 'room_a1',
          messageId: 'm_10',
          seq: '10',
          senderId: 'usr_alice_01',
          senderType: 'HUMAN',
          kind: 'TEXT',
          bodyJson: JSON.stringify({ text: 'hello' }),
          mentionsJson: null,
          inReplyTo: null,
          clientMessageId: 'cm_1',
          committedAt: '2026-12-10T01:00:00.000Z'
        },
        {
          roomId: 'room_a1',
          messageId: 'm_2',
          seq: '2',
          senderId: 'usr_bob_02',
          senderType: 'HUMAN',
          kind: 'TEXT',
          bodyJson: JSON.stringify({ text: 'earlier' }),
          mentionsJson: null,
          inReplyTo: null,
          clientMessageId: null,
          committedAt: '2026-12-10T00:59:00.000Z'
        }
      ],
      sessionA.sessionEpoch
    )

    // 切换到账号 B：递增 epoch，隔离账号 A 数据
    const sessionB = await platform.auth.login({ username: 'bob', password: 'password123' })
    expect(sessionB.sessionEpoch).toBeGreaterThan(sessionA.sessionEpoch)
    expect(sessionB.account.id).toBe('usr_bob_02')
    expect(await platform.storage.listRooms(sessionB.sessionEpoch)).toEqual([])

    // 使用旧 epoch A 写入/读取必须被拒
    await expect(platform.storage.setMeta('poison', '1', sessionA.sessionEpoch)).rejects.toThrow(SessionEpochStaleError)
    await expect(platform.storage.listRooms(sessionA.sessionEpoch)).rejects.toThrow(SessionEpochStaleError)

    // 切回账号 A：原隔离分区数据完整恢复，且按 BigInt(seq) 升序分页
    const sessionA2 = await platform.auth.login({ username: 'alice', password: 'password123' })
    const rooms = await platform.storage.listRooms(sessionA2.sessionEpoch)
    expect(rooms.map((r) => r.roomId)).toEqual(['room_a1'])
    const msgs = await platform.storage.listRoomMessages({ roomId: 'room_a1', limit: 50 }, sessionA2.sessionEpoch)
    expect(msgs.map((m) => m.seq)).toEqual(['2', '10'])
  })

  it('enforces H5 CSRF token stability across login/restoreSession and drops stale-epoch 401 callbacks', async () => {
    const platform = createMockPlatform({ runtimePlatform: 'web' })
    expect(platform.runtime.clientType).toBe('H5')
    expect(platform.runtime.layoutMode).toBe('mobile')

    const sessionA = await platform.auth.login({ username: 'alice', password: 'password123' })
    expect(await platform.auth.getAccessToken()).toBeNull()
    const csrf = platform.auth.getCsrfToken()
    expect(csrf).toBeTruthy()
    expect(sessionA.csrfToken).toBe(csrf)

    const restored = await platform.auth.restoreSession()
    expect(restored?.csrfToken).toBe(csrf)

    // H5 写请求自动携带并校验 X-CSRF-Token；错误 token 被拒 403
    let seenCsrfHeader = ''
    platform.controls.setHttpHandler((_opts, ctx) => {
      seenCsrfHeader = ctx.headers['X-CSRF-Token'] ?? ''
      return { ok: true }
    })
    const okRes = await platform.http.request<{ ok: boolean }>({
      method: 'POST',
      path: '/api/v2/rooms/direct',
      body: { peerUserId: 'usr_bob_02' }
    })
    expect(okRes.data.ok).toBe(true)
    expect(seenCsrfHeader).toBe(csrf)

    await expect(
      platform.http.request({
        method: 'POST',
        path: '/api/v2/rooms/direct',
        headers: { 'X-CSRF-Token': 'wrong-token' }
      })
    ).rejects.toMatchObject({ status: 403, code: 'CSRF_INVALID' })

    // 在途请求若在切号后才返回 401，必须丢弃为 SessionEpochStaleError，绝不触发新账号 onUnauthorized
    const onUnauthorized = vi.fn()
    platform.http.onUnauthorized(onUnauthorized)

    let rejectInflight!: (err: unknown) => void
    platform.controls.setHttpHandler(
      () =>
        new Promise((_resolve, reject) => {
          rejectInflight = reject
        })
    )
    const inflight = platform.http.request({ method: 'GET', path: '/api/v2/rooms' })
    await platform.auth.login({ username: 'bob', password: 'password123' })
    rejectInflight(new V2HttpError(401, 'AUTH_EXPIRED', 'stale 401', 'req_stale'))

    await expect(inflight).rejects.toThrow(SessionEpochStaleError)
    expect(onUnauthorized).not.toHaveBeenCalled()

    // 当前有效 epoch 的 401 正常触发 onUnauthorized
    platform.controls.simulateUnauthorized()
    expect(onUnauthorized).toHaveBeenCalledTimes(1)
  })

  it('verifies WsPort frames, reconnect semantics, and FilePort upload/ObjectURL revocation', async () => {
    const platform = createMockPlatform({ runtimePlatform: 'web' })
    const session = await platform.auth.login({ username: 'alice', password: 'password123' })

    const states: string[] = []
    const frames: string[] = []
    platform.ws.onStateChange((state) => states.push(state))
    platform.ws.onFrame((frame) => frames.push(frame.type))

    await platform.ws.connect(session.sessionEpoch)
    expect(platform.ws.getState()).toBe('READY')
    expect(states).toEqual(['CONNECTING', 'AUTHENTICATING', 'READY'])
    expect(frames).toEqual(['ws.ready'])

    await platform.ws.send('ws.ping', { ts: 1 })
    expect(platform.controls.getSentWsFrames()).toHaveLength(1)

    // SERVER_DRAINING 允许重连，CONNECTION_REPLACED 停重连，SESSION_REVOKED 停重连并清会话
    expect(shouldAutoReconnect('SERVER_DRAINING')).toBe(true)
    expect(shouldAutoReconnect('CONNECTION_REPLACED')).toBe(false)
    expect(shouldAutoReconnect('SESSION_REVOKED')).toBe(false)
    expect(classifyWsReconnectAction('SERVER_DRAINING')).toBe('RECONNECT')
    expect(classifyWsReconnectAction('CONNECTION_REPLACED')).toBe('STOP')
    expect(classifyWsReconnectAction('SESSION_REVOKED')).toBe('STOP_AND_CLEAR_SESSION')
    expect(shouldRetryWsAuthFailure(0)).toBe(true)
    expect(shouldRetryWsAuthFailure(1)).toBe(true)
    expect(shouldRetryWsAuthFailure(2)).toBe(false)

    // PR #549 CSRF 恢复守卫：仅同 account.id + 同 sessionId + 同 epoch 才允许单次重试
    expect(
      canRetryAfterCsrfRefresh({
        originalAccountId: 'usr_alice_01',
        originalSessionId: 'sess_1',
        capturedEpoch: 1,
        currentEpoch: 1,
        refreshedAccountId: 'usr_alice_01',
        refreshedSessionId: 'sess_1',
        refreshedCsrfToken: 'csrf_1'
      })
    ).toBe(true)
    expect(
      canRetryAfterCsrfRefresh({
        originalAccountId: 'usr_alice_01',
        originalSessionId: 'sess_1',
        capturedEpoch: 1,
        currentEpoch: 1,
        refreshedAccountId: 'usr_bob_02',
        refreshedSessionId: 'sess_1',
        refreshedCsrfToken: 'csrf_1'
      })
    ).toBe(false)
    expect(
      canRetryAfterCsrfRefresh({
        originalAccountId: 'usr_alice_01',
        originalSessionId: 'sess_1',
        capturedEpoch: 1,
        currentEpoch: 2,
        refreshedAccountId: 'usr_alice_01',
        refreshedSessionId: 'sess_1',
        refreshedCsrfToken: 'csrf_1'
      })
    ).toBe(false)

    platform.controls.simulateIncomingFrame({
      v: 2,
      type: 'ws.reconnect',
      payload: { reason: 'SERVER_DRAINING', retryAfterMs: 1000 }
    })
    expect(platform.ws.getState()).toBe('RECONNECTING')

    platform.controls.simulateIncomingFrame({
      v: 2,
      type: 'ws.reconnect',
      payload: { reason: 'CONNECTION_REPLACED' }
    })
    expect(platform.ws.getState()).toBe('DISCONNECTED')

    // 旧 epoch 帧被丢弃
    expect(
      platform.controls.simulateIncomingFrame({ v: 2, type: 'chat.message', payload: {} }, session.sessionEpoch - 1)
    ).toBe(false)

    // FilePort 上传、进度、大小限制与 ObjectURL 切号回收
    const progressCalls: Array<[number, number]> = []
    platform.controls.queuePickedFiles([{ id: 'f1', name: 'report.pdf', mimeType: 'application/pdf', byteSize: 1024 }])
    const [picked] = await platform.file.pickFiles({ accept: 'file', maxBytes: MAX_ATTACHMENT_BYTES })
    const uploaded = await platform.file.uploadRoomAttachment({
      roomId: 'room_1',
      file: picked,
      sessionEpoch: session.sessionEpoch,
      onProgress: (loaded, total) => progressCalls.push([loaded, total])
    })
    expect(uploaded.attachmentId).toMatch(/^att_/)
    expect(uploaded.sha256).toHaveLength(64)
    expect(progressCalls.at(-1)).toEqual([1024, 1024])

    await expect(
      platform.file.uploadAvatar({
        file: { id: 'big', name: 'huge.png', mimeType: 'image/png', byteSize: MAX_AVATAR_BYTES + 1 },
        sessionEpoch: session.sessionEpoch
      })
    ).rejects.toMatchObject({ status: 400, code: 'INVALID_ARGUMENT' })

    const preview = await platform.file.resolveAttachmentPreviewUrl({
      attachmentId: uploaded.attachmentId,
      roomId: 'room_1',
      fileName: uploaded.fileName,
      contentType: uploaded.contentType,
      sessionEpoch: session.sessionEpoch
    })
    expect(platform.controls.isObjectUrlActive(preview.url)).toBe(true)

    // 登出后 ObjectURL 立即撤销
    await platform.auth.logout('user')
    expect(platform.controls.isObjectUrlActive(preview.url)).toBe(false)
    expect(platform.controls.getActiveObjectUrlCount()).toBe(0)
  })

  it('prevents V2 Pinia stores from leaking to localStorage under auto-persistedstate and supports mock/real container', () => {
    const pinia = createPinia().use(createPersistedState({ auto: true }))
    createApp({ render: () => null }).use(pinia)
    setActivePinia(pinia)

    const useV2TestStore = defineStore(
      'v2-test-store',
      () => {
        const secret = ref('alice-private')
        return { secret }
      },
      createV2StoreOptions()
    )
    const store = useV2TestStore(pinia)
    store.secret = 'updated-secret'
    expect(V2_STORE_OPTIONS.persist).toBe(false)
    expect(localStorage.getItem('v2-test-store')).toBeNull()

    const mockContainer = createPlatformContainer({ mode: 'mock', runtimePlatform: 'tauri-android' })
    expect(mockContainer.mode).toBe('mock')
    expect(mockContainer.runtime.clientType).toBe('ANDROID')
    expect(mockContainer.mockControls).toBeDefined()

    const realContainer = createPlatformContainer({ mode: 'real', runtimePlatform: 'web' })
    expect(realContainer.mode).toBe('real')
    expect(realContainer.runtime.clientType).toBe('H5')
    expect(realContainer.auth.getSession()).toBeNull()
    expect(realContainer.auth.getCsrfToken()).toBeNull()
  })
})
