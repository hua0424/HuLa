import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { convertFileSrcSpy } = vi.hoisted(() => ({
  convertFileSrcSpy: vi.fn((filePath: string) => `asset://localhost/${encodeURIComponent(filePath)}`)
}))

vi.mock('@tauri-apps/api/core', () => ({
  convertFileSrc: convertFileSrcSpy,
  invoke: vi.fn()
}))

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async () => () => {})
}))

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: vi.fn(async () => null)
}))

vi.mock('@tauri-apps/plugin-fs', () => ({
  copyFile: vi.fn(async () => {}),
  stat: vi.fn(async () => ({ size: 0 }))
}))

import V2ChatPane from '@/components/V2ChatPane.vue'
import { bindV2CoreContext, resetV2CoreContextForTest } from '@/core/context'
import type { V2RoomView, V2TimelineItem } from '@/core/types'
import type { PlatformContainer } from '@/platform'
import type { AttachmentPreviewResult, FilePort } from '@/platform/contracts/file'
import { SessionEpochStaleError } from '@/platform/contracts/http'
import { createTauriFilePort } from '@/platform/native/tauriFilePort'
import type { NativeBridge } from '@/platform/native/tauriInvoke'
import { createTauriStoragePort } from '@/platform/native/tauriStoragePort'
import { createPlatformContext } from '@/platform/runtime'
import { SessionEpochController } from '@/platform/sessionEpoch'

function makeDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeRoom(roomId = 'room_shared'): V2RoomView {
  return {
    roomId,
    roomType: 'GROUP',
    name: 'Shared Group',
    avatarUrl: null,
    peerUserId: null,
    ownerId: 'usr_a',
    memberEpoch: '1',
    membershipVersion: '1',
    pinned: false,
    muted: false,
    roomLastSeq: '1',
    serverUnreadCount: 0,
    previewJson: null,
    updatedAt: '2026-12-13T10:00:00.000Z',
    readSeq: '1',
    remark: null,
    peerUser: null,
    displayName: 'Shared Group',
    displayAvatarUrl: null,
    previewText: '[图片]',
    unreadCount: 0
  }
}

function makeImageItem(roomId: string, attachmentId: string, fileName = 'shared.png'): V2TimelineItem {
  return {
    key: `msg:m_${attachmentId}`,
    roomId,
    messageId: `m_${attachmentId}`,
    clientMessageId: null,
    seq: '1',
    senderId: 'usr_a',
    senderType: 'HUMAN',
    kind: 'IMAGE',
    body: {
      attachmentId,
      fileName,
      contentType: 'image/png',
      byteSize: 128,
      sha256: 'a'.repeat(64),
      expiresAt: '2026-12-20T10:00:00.000Z'
    },
    text: '',
    mentions: [],
    inReplyTo: null,
    committedAt: '2026-12-13T10:00:00.000Z',
    createdAtMs: 1765620000000,
    isSelf: false,
    status: 'SENT',
    errorCode: null
  }
}

function createFakeTauriFileHarness() {
  const sessionEpoch = new SessionEpochController()
  const invoke = vi.fn()
  const bridge: NativeBridge = {
    invoke: invoke as NativeBridge['invoke'],
    listen: vi.fn(async () => () => {})
  }
  const storage = createTauriStoragePort({ sessionEpoch, bridge })
  const filePort = createTauriFilePort({
    apiBaseUrl: 'http://192.168.8.83:18080/api/v2',
    runtime: createPlatformContext('tauri-windows'),
    sessionEpoch,
    storage,
    bridge
  })
  return { sessionEpoch, invoke, bridge, filePort }
}

function createMinimalPlatformForPane(sessionEpoch: SessionEpochController, file: FilePort): PlatformContainer {
  return {
    mode: 'real',
    runtime: createPlatformContext('web'),
    sessionEpoch,
    auth: {} as PlatformContainer['auth'],
    http: {
      request: vi.fn(),
      onUnauthorized: vi.fn(() => () => {})
    },
    ws: {} as PlatformContainer['ws'],
    storage: {} as PlatformContainer['storage'],
    file,
    window: {
      openHomeAndCloseLogin: vi.fn(async () => {}),
      openLoginAndCloseHome: vi.fn(async () => {}),
      openExternalUrl: vi.fn(async () => true)
    }
  }
}

describe('T01 late attachment callback isolation (TauriFilePort & V2ChatPane)', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    convertFileSrcSpy.mockClear()
    resetV2CoreContextForTest()
  })

  afterEach(() => {
    resetV2CoreContextForTest()
  })

  it('TauriFilePort.resolveAttachmentPreviewUrl discards late resolve & late reject after epoch switch without external AbortSignal', async () => {
    const { sessionEpoch, invoke, filePort } = createFakeTauriFileHarness()
    const epochA = sessionEpoch.syncAuthoritative(1, 'login_a')

    const deferredResolve = makeDeferred<{
      status: number
      requestId: string
      localPath: string | null
      relPath: string | null
      byteSize: number
      sha256: string | null
      errorBody: string | null
    }>()
    const deferredReject = makeDeferred<never>()
    let callIndex = 0
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'v2_download_attachment') {
        callIndex += 1
        return callIndex === 1 ? await deferredResolve.promise : await deferredReject.promise
      }
      return null
    })

    // 账号 A 在无外部 AbortSignal 路径下并发触发两次读取（一次将迟到 resolve，一次将迟到 reject）
    const pendingLateResolve = filePort.resolveAttachmentPreviewUrl({
      attachmentId: 'att_collide',
      roomId: 'room_shared',
      fileName: 'a_ok.png',
      contentType: 'image/png',
      sessionEpoch: epochA
    })
    const pendingLateReject = filePort.resolveAttachmentPreviewUrl({
      attachmentId: 'att_collide_err',
      roomId: 'room_shared',
      fileName: 'a_err.png',
      contentType: 'image/png',
      sessionEpoch: epochA
    })
    await flushPromises()

    // 切号 A -> B
    const epochB = sessionEpoch.syncAuthoritative(2, 'login_b')
    expect(epochB).toBe(2)

    // 1) A 迟到成功回调：必须抛出 SessionEpochStaleError 且绝不调用 convertFileSrc
    deferredResolve.resolve({
      status: 200,
      requestId: 'req-a-late-ok',
      localPath: 'C:\\accounts\\alpha\\attachments\\a_ok.png',
      relPath: 'attachments/a_ok.png',
      byteSize: 128,
      sha256: 'a'.repeat(64),
      errorBody: null
    })
    await expect(pendingLateResolve).rejects.toBeInstanceOf(SessionEpochStaleError)
    expect(convertFileSrcSpy).not.toHaveBeenCalled()

    // 2) A 迟到失败回调：必须转为 SessionEpochStaleError 静默收敛，而非透出旧账号普通错误
    deferredReject.reject(new Error('network reset on account A'))
    await expect(pendingLateReject).rejects.toBeInstanceOf(SessionEpochStaleError)
    expect(convertFileSrcSpy).not.toHaveBeenCalled()

    // 3) 账号 B 在新代次读取同 attachmentId 正常完成
    invoke.mockResolvedValueOnce({
      status: 200,
      requestId: 'req-b-ok',
      localPath: 'C:\\accounts\\beta\\attachments\\b_ok.png',
      relPath: 'attachments/b_ok.png',
      byteSize: 128,
      sha256: 'b'.repeat(64),
      errorBody: null
    })
    const bPreview = await filePort.resolveAttachmentPreviewUrl({
      attachmentId: 'att_collide',
      roomId: 'room_shared',
      fileName: 'b_ok.png',
      contentType: 'image/png',
      sessionEpoch: epochB
    })
    expect(bPreview.localCached).toBe(true)
    expect(bPreview.url).toContain('b_ok.png')
    expect(convertFileSrcSpy).toHaveBeenCalledTimes(1)
  })

  it('TauriFilePort supports explicit AbortSignal cancellation and same-epoch retry', async () => {
    const { sessionEpoch, invoke, filePort } = createFakeTauriFileHarness()
    const epoch = sessionEpoch.syncAuthoritative(1, 'login_same')

    const deferredDownload = makeDeferred<never>()
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'v2_download_attachment') {
        return await deferredDownload.promise
      }
      if (cmd === 'v2_cancel_transfer') {
        deferredDownload.reject(new Error('TRANSFER_CANCELLED'))
        return true
      }
      return null
    })

    const ctrl = new AbortController()
    const abortedPromise = filePort.resolveAttachmentPreviewUrl({
      attachmentId: 'att_retry',
      roomId: 'room_1',
      fileName: 'retry.png',
      contentType: 'image/png',
      sessionEpoch: epoch,
      signal: ctrl.signal
    })
    await flushPromises()

    // 同代次显式 AbortSignal 取消 -> 抛出 AbortError 并触发 v2_cancel_transfer
    ctrl.abort()
    await expect(abortedPromise).rejects.toMatchObject({ name: 'AbortError' })
    expect(invoke.mock.calls.some(([cmd]) => cmd === 'v2_cancel_transfer')).toBe(true)
    expect(convertFileSrcSpy).not.toHaveBeenCalled()

    // 同代次重试正常通过
    invoke.mockResolvedValueOnce({
      status: 200,
      requestId: 'req-retry-ok',
      localPath: 'C:\\accounts\\same\\attachments\\retry.png',
      relPath: 'attachments/retry.png',
      byteSize: 64,
      sha256: 'c'.repeat(64),
      errorBody: null
    })
    const retryPreview = await filePort.resolveAttachmentPreviewUrl({
      attachmentId: 'att_retry',
      roomId: 'room_1',
      fileName: 'retry.png',
      contentType: 'image/png',
      sessionEpoch: epoch
    })
    expect(retryPreview.localCached).toBe(true)
    expect(retryPreview.url).toContain('retry.png')
    expect(convertFileSrcSpy).toHaveBeenCalledTimes(1)
  })

  it('V2ChatPane preserves account B loading state when account A late-resolves or late-rejects on colliding attachmentId, then B finishes cleanly', async () => {
    const sessionEpoch = new SessionEpochController()
    sessionEpoch.syncAuthoritative(1, 'login_a')

    const calls: Array<{
      epoch: number
      attachmentId: string
      signal?: AbortSignal
      deferred: ReturnType<typeof makeDeferred<AttachmentPreviewResult>>
    }> = []

    const filePort: FilePort = {
      pickFiles: vi.fn(async () => []),
      uploadPresignedAttachment: vi.fn(),
      uploadAvatar: vi.fn(),
      resolveAttachmentPreviewUrl: vi.fn((params) => {
        const deferred = makeDeferred<AttachmentPreviewResult>()
        calls.push({
          epoch: params.sessionEpoch,
          attachmentId: params.attachmentId,
          signal: params.signal,
          deferred
        })
        return deferred.promise
      }),
      openOrSaveAttachment: vi.fn(async () => {}),
      readAttachmentText: vi.fn(async () => ''),
      revokeAllObjectUrls: vi.fn()
    }

    bindV2CoreContext(createMinimalPlatformForPane(sessionEpoch, filePort))

    const room = makeRoom('room_shared')
    const itemResolve = makeImageItem('room_shared', 'att_shared_resolve', 'shared_resolve.png')
    const itemReject = makeImageItem('room_shared', 'att_shared_reject', 'shared_reject.png')

    const wrapper = mount(V2ChatPane, {
      props: {
        room,
        timeline: [itemResolve, itemReject],
        hasMore: false,
        loadingHistory: false,
        currentUserId: 'usr_a'
      }
    })

    try {
      // 1) 账号 A 触发两个附件加载（均挂起）
      await wrapper.get('[data-testid="v2-attachment-load-att_shared_resolve"]').trigger('click')
      await wrapper.get('[data-testid="v2-attachment-load-att_shared_reject"]').trigger('click')
      await flushPromises()
      expect(calls).toHaveLength(2)
      expect(calls[0].epoch).toBe(1)
      expect(calls[1].epoch).toBe(1)

      // 2) 切号 A -> B（模拟传输层忽略 abort 并迟到回调）
      sessionEpoch.syncAuthoritative(2, 'login_b')
      await wrapper.setProps({ currentUserId: 'usr_b' })
      await flushPromises()

      // 3) 账号 B 对相同两个 attachmentId 发起加载
      await wrapper.get('[data-testid="v2-attachment-load-att_shared_resolve"]').trigger('click')
      await wrapper.get('[data-testid="v2-attachment-load-att_shared_reject"]').trigger('click')
      await flushPromises()
      expect(calls).toHaveLength(4)
      expect(calls[2].epoch).toBe(2)
      expect(calls[3].epoch).toBe(2)

      // 4) 账号 A 分别迟到 resolve 与迟到 reject
      calls[0].deferred.resolve({ url: 'blob:leaked-from-a', localCached: true })
      calls[1].deferred.reject(new Error('late error from account A'))
      await flushPromises()

      // 断言：A 的图片与错误均不得泄露到 B，且 B 的两个加载态仍保持 pending
      expect(wrapper.find('[data-testid="v2-attachment-img-att_shared_resolve"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="v2-attachment-error-att_shared_reject"]').exists()).toBe(false)

      const bResolveBtn = wrapper.get('[data-testid="v2-attachment-load-att_shared_resolve"]')
      const bRejectBtn = wrapper.get('[data-testid="v2-attachment-load-att_shared_reject"]')
      expect(bResolveBtn.text().trim()).toBe('正在加载图片...')
      expect((bResolveBtn.element as HTMLButtonElement).disabled).toBe(true)
      expect(wrapper.find('[data-testid="v2-attachment-cancel-att_shared_resolve"]').exists()).toBe(true)

      expect(bRejectBtn.text().trim()).toBe('正在加载图片...')
      expect((bRejectBtn.element as HTMLButtonElement).disabled).toBe(true)
      expect(wrapper.find('[data-testid="v2-attachment-cancel-att_shared_reject"]').exists()).toBe(true)

      // 5) 账号 B 随后独立完成 -> 正常渲染 B 的图片并结束 loading
      calls[2].deferred.resolve({ url: 'blob:b-clean-resolve', localCached: true })
      calls[3].deferred.resolve({ url: 'blob:b-clean-reject', localCached: true })
      await flushPromises()

      const bImg1 = wrapper.get('[data-testid="v2-attachment-img-att_shared_resolve"]')
      const bImg2 = wrapper.get('[data-testid="v2-attachment-img-att_shared_reject"]')
      expect(bImg1.attributes('src')).toBe('blob:b-clean-resolve')
      expect(bImg2.attributes('src')).toBe('blob:b-clean-reject')
      expect(wrapper.find('[data-testid="v2-attachment-cancel-att_shared_resolve"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="v2-attachment-cancel-att_shared_reject"]').exists()).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })

  it('V2ChatPane supports explicit manual cancel and same-epoch retry without late-finally interference', async () => {
    const sessionEpoch = new SessionEpochController()
    sessionEpoch.syncAuthoritative(1, 'login_same')

    const calls: Array<{
      signal?: AbortSignal
      deferred: ReturnType<typeof makeDeferred<AttachmentPreviewResult>>
    }> = []

    const filePort: FilePort = {
      pickFiles: vi.fn(async () => []),
      uploadPresignedAttachment: vi.fn(),
      uploadAvatar: vi.fn(),
      resolveAttachmentPreviewUrl: vi.fn((params) => {
        const deferred = makeDeferred<AttachmentPreviewResult>()
        calls.push({ signal: params.signal, deferred })
        return deferred.promise
      }),
      openOrSaveAttachment: vi.fn(async () => {}),
      readAttachmentText: vi.fn(async () => ''),
      revokeAllObjectUrls: vi.fn()
    }

    bindV2CoreContext(createMinimalPlatformForPane(sessionEpoch, filePort))

    const room = makeRoom('room_retry')
    const item = makeImageItem('room_retry', 'att_manual_retry', 'manual.png')
    const wrapper = mount(V2ChatPane, {
      props: {
        room,
        timeline: [item],
        hasMore: false,
        loadingHistory: false,
        currentUserId: 'usr_a'
      }
    })

    try {
      // 1) 启动首次加载并手动点击取消
      await wrapper.get('[data-testid="v2-attachment-load-att_manual_retry"]').trigger('click')
      await flushPromises()
      expect(calls).toHaveLength(1)
      expect(calls[0].signal?.aborted).toBe(false)

      await wrapper.get('[data-testid="v2-attachment-cancel-att_manual_retry"]').trigger('click')
      await flushPromises()
      expect(calls[0].signal?.aborted).toBe(true)
      expect(wrapper.find('[data-testid="v2-attachment-cancel-att_manual_retry"]').exists()).toBe(false)

      // 2) 同代次立即重试 -> 首次已取消请求若此时迟到 settle，不得影响重试中的 loading 状态
      await wrapper.get('[data-testid="v2-attachment-load-att_manual_retry"]').trigger('click')
      await flushPromises()
      expect(calls).toHaveLength(2)
      expect(calls[1].signal?.aborted).toBe(false)

      calls[0].deferred.resolve({ url: 'blob:aborted-first-attempt', localCached: true })
      await flushPromises()
      expect(wrapper.find('[data-testid="v2-attachment-img-att_manual_retry"]').exists()).toBe(false)
      expect(wrapper.get('[data-testid="v2-attachment-load-att_manual_retry"]').text().trim()).toBe('正在加载图片...')

      // 3) 重试请求正常完成
      calls[1].deferred.resolve({ url: 'blob:retry-success', localCached: true })
      await flushPromises()
      expect(wrapper.get('[data-testid="v2-attachment-img-att_manual_retry"]').attributes('src')).toBe(
        'blob:retry-success'
      )
    } finally {
      wrapper.unmount()
    }
  })
})
