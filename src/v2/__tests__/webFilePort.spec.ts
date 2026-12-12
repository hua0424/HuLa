import { describe, expect, it, vi } from 'vitest'
import { SessionEpochStaleError, V2HttpError } from '@/v2/platform/contracts/http'
import { SessionEpochController } from '@/v2/platform/sessionEpoch'
import { createObjectUrlRegistry } from '@/v2/platform/web/objectUrlRegistry'
import { createWebFilePort, DEFAULT_WEB_UPLOAD_TIMEOUT_MS } from '@/v2/platform/web/webFilePort'
import type { CsrfSessionSnapshot } from '@/v2/platform/web/webHttpPort'
import type { WebStoragePort } from '@/v2/platform/web/webStoragePort'

interface FakeXhrInstance {
  method: string
  url: string
  withCredentials: boolean
  timeout: number
  headers: Record<string, string>
  aborted: boolean
  status: number
  responseText: string
  upload: { onprogress: ((evt: { lengthComputable: boolean; loaded: number; total: number }) => void) | null }
  onload: (() => void) | null
  onerror: (() => void) | null
  onabort: (() => void) | null
  ontimeout: (() => void) | null
  open(method: string, url: string): void
  setRequestHeader(key: string, val: string): void
  getResponseHeader(key: string): string | null
  send(body: unknown): void
  abort(): void
}

function createFakeXhrFactory(onSend?: (xhr: FakeXhrInstance, index: number) => void) {
  const instances: FakeXhrInstance[] = []
  const factory = () => {
    const idx = instances.length
    const xhr: FakeXhrInstance = {
      method: '',
      url: '',
      withCredentials: false,
      timeout: 0,
      headers: {},
      aborted: false,
      status: 0,
      responseText: '',
      upload: { onprogress: null },
      onload: null,
      onerror: null,
      onabort: null,
      ontimeout: null,
      open(method, url) {
        this.method = method
        this.url = url
      },
      setRequestHeader(key, val) {
        this.headers[key] = val
      },
      getResponseHeader() {
        return 'req-xhr'
      },
      send() {
        onSend?.(this, idx)
      },
      abort() {
        this.aborted = true
        this.onabort?.()
      }
    }
    instances.push(xhr)
    return xhr as unknown as XMLHttpRequest
  }
  return { factory, instances }
}

function createStubWebStorage() {
  const putBlob = vi.fn(async () => ({ cached: true, evictedIds: [] }))
  const upsertAttachmentMeta = vi.fn(async () => {})
  const getBlob = vi.fn(async () => null)
  const storage = {
    getBlob,
    putBlob,
    upsertAttachmentMeta,
    getAttachmentMeta: vi.fn(async () => null)
  } as unknown as WebStoragePort
  return { storage, putBlob, upsertAttachmentMeta, getBlob }
}

describe('v2/platform/web/webFilePort (P0-4 cancel/timeout & P1-4 CSRF recovery)', () => {
  it('sets adapted large-file timeout and aborts XHR upload immediately on epoch switch', async () => {
    const sessionEpoch = new SessionEpochController()
    const epoch1 = sessionEpoch.bump('login_a')
    const { storage } = createStubWebStorage()
    const registry = createObjectUrlRegistry({
      sessionEpoch,
      attachBeforeUnload: false,
      urlApi: { createObjectURL: () => 'blob:unused', revokeObjectURL: () => {} }
    })
    const { factory, instances } = createFakeXhrFactory()

    const filePort = createWebFilePort({
      sessionEpoch,
      storage,
      objectUrlRegistry: registry,
      getCsrfToken: () => 'csrf_a',
      createXhr: factory
    })

    const uploadPromise = filePort.uploadRoomAttachment({
      roomId: 'r1',
      file: {
        id: 'f1',
        name: 'big.bin',
        mimeType: 'application/octet-stream',
        byteSize: 1024,
        webFile: new File([new Uint8Array(1024)], 'big.bin')
      },
      sessionEpoch: epoch1
    })

    expect(instances).toHaveLength(1)
    expect(instances[0].timeout).toBe(DEFAULT_WEB_UPLOAD_TIMEOUT_MS)
    expect(instances[0].headers['X-CSRF-Token']).toBe('csrf_a')

    // 传输过程中切号 -> 立刻 xhr.abort() 并拒绝为 SessionEpochStaleError
    sessionEpoch.bump('switch_b')
    await expect(uploadPromise).rejects.toBeInstanceOf(SessionEpochStaleError)
    expect(instances[0].aborted).toBe(true)
    registry.dispose()
  })

  it('aborts in-flight download on epoch switch without writing blobs or creating ObjectURL', async () => {
    const sessionEpoch = new SessionEpochController()
    const epoch1 = sessionEpoch.bump('login_a')
    const { storage, putBlob, upsertAttachmentMeta } = createStubWebStorage()
    const createObjectURL = vi.fn(() => 'blob:should-not-create')
    const registry = createObjectUrlRegistry({
      sessionEpoch,
      attachBeforeUnload: false,
      urlApi: { createObjectURL, revokeObjectURL: () => {} }
    })

    let fetchSignal: AbortSignal | undefined
    const fetchImpl = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          fetchSignal = init?.signal ?? undefined
          fetchSignal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'))
          })
        })
    )

    const filePort = createWebFilePort({
      sessionEpoch,
      storage,
      objectUrlRegistry: registry,
      getCsrfToken: () => 'csrf_a',
      fetchImpl: fetchImpl as unknown as typeof fetch
    })

    const downloadPromise = filePort.resolveAttachmentPreviewUrl({
      attachmentId: 'att_slow',
      roomId: 'r1',
      fileName: 'doc.pdf',
      contentType: 'application/pdf',
      sessionEpoch: epoch1
    })

    await Promise.resolve()
    sessionEpoch.bump('switch_b')

    await expect(downloadPromise).rejects.toBeInstanceOf(SessionEpochStaleError)
    expect(fetchSignal?.aborted).toBe(true)
    expect(putBlob).not.toHaveBeenCalled()
    expect(upsertAttachmentMeta).not.toHaveBeenCalled()
    expect(createObjectURL).not.toHaveBeenCalled()
    expect(registry.size()).toBe(0)
    registry.dispose()
  })

  it('recovers once on 403 CSRF_INVALID for XHR upload and refuses replay on session mismatch', async () => {
    const sessionEpoch = new SessionEpochController()
    const epoch1 = sessionEpoch.bump('login_a')
    const { storage } = createStubWebStorage()
    const registry = createObjectUrlRegistry({
      sessionEpoch,
      attachBeforeUnload: false,
      urlApi: { createObjectURL: () => 'blob:1', revokeObjectURL: () => {} }
    })

    let snapshot: CsrfSessionSnapshot = { accountId: 'usr_a', sessionId: 'sess_1', csrfToken: 'csrf_old' }
    const { factory, instances } = createFakeXhrFactory((xhr, idx) => {
      queueMicrotask(() => {
        if (idx === 0) {
          xhr.status = 403
          xhr.responseText = JSON.stringify({
            requestId: 'r1',
            error: { code: 'CSRF_INVALID', message: 'stale csrf' }
          })
        } else {
          xhr.status = 200
          xhr.responseText = JSON.stringify({
            attachmentId: 'att_ok',
            fileName: 'pic.png',
            contentType: 'image/png',
            byteSize: 16,
            sha256: 'abc',
            expiresAt: '2026-12-13T00:00:00.000Z'
          })
        }
        xhr.onload?.()
      })
    })

    const refreshCsrfSession = vi.fn(async () => {
      snapshot = { accountId: 'usr_a', sessionId: 'sess_1', csrfToken: 'csrf_fresh' }
      return snapshot
    })
    const onMismatch = vi.fn()

    const filePort = createWebFilePort({
      sessionEpoch,
      storage,
      objectUrlRegistry: registry,
      getCsrfToken: () => snapshot.csrfToken,
      getSessionSnapshot: () => snapshot,
      refreshCsrfSession,
      onCsrfRecoveryMismatch: onMismatch,
      createXhr: factory
    })

    const uploaded = await filePort.uploadRoomAttachment({
      roomId: 'r1',
      file: {
        id: 'f2',
        name: 'pic.png',
        mimeType: 'image/png',
        byteSize: 16,
        webFile: new File([new Uint8Array(16)], 'pic.png')
      },
      sessionEpoch: epoch1
    })

    expect(uploaded.attachmentId).toBe('att_ok')
    expect(instances).toHaveLength(2)
    expect(instances[0].headers['X-CSRF-Token']).toBe('csrf_old')
    expect(instances[1].headers['X-CSRF-Token']).toBe('csrf_fresh')
    expect(onMismatch).not.toHaveBeenCalled()

    // 校准返回不同 accountId 时严禁重放
    const { factory: factory2, instances: instances2 } = createFakeXhrFactory((xhr) => {
      queueMicrotask(() => {
        xhr.status = 403
        xhr.responseText = JSON.stringify({
          requestId: 'r2',
          error: { code: 'CSRF_INVALID', message: 'stale csrf' }
        })
        xhr.onload?.()
      })
    })
    const filePort2 = createWebFilePort({
      sessionEpoch,
      storage,
      objectUrlRegistry: registry,
      getCsrfToken: () => snapshot.csrfToken,
      getSessionSnapshot: () => snapshot,
      refreshCsrfSession: vi.fn(async () => ({
        accountId: 'usr_other',
        sessionId: 'sess_1',
        csrfToken: 'csrf_other'
      })),
      onCsrfRecoveryMismatch: onMismatch,
      createXhr: factory2
    })
    await expect(
      filePort2.uploadRoomAttachment({
        roomId: 'r1',
        file: {
          id: 'f3',
          name: 'pic.png',
          mimeType: 'image/png',
          byteSize: 16,
          webFile: new File([new Uint8Array(16)], 'pic.png')
        },
        sessionEpoch: epoch1
      })
    ).rejects.toBeInstanceOf(V2HttpError)
    expect(instances2).toHaveLength(1)
    expect(onMismatch).toHaveBeenCalledWith('mismatch', epoch1)
    registry.dispose()
  })

  it('aborts upload and download via explicit AbortSignal without emitting late progress or creating ObjectURLs', async () => {
    const sessionEpoch = new SessionEpochController()
    const epoch1 = sessionEpoch.bump('login_a')
    const { storage, putBlob, upsertAttachmentMeta } = createStubWebStorage()
    const createObjectURL = vi.fn(() => 'blob:should-not-exist')
    const registry = createObjectUrlRegistry({
      sessionEpoch,
      attachBeforeUnload: false,
      urlApi: { createObjectURL, revokeObjectURL: () => {} }
    })
    const { factory, instances } = createFakeXhrFactory()
    const onProgress = vi.fn()

    let fetchSignal: AbortSignal | undefined
    const fetchImpl = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          fetchSignal = init?.signal ?? undefined
          fetchSignal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'))
          })
        })
    )

    const filePort = createWebFilePort({
      sessionEpoch,
      storage,
      objectUrlRegistry: registry,
      getCsrfToken: () => 'csrf_a',
      createXhr: factory,
      fetchImpl: fetchImpl as unknown as typeof fetch
    })

    const uploadController = new AbortController()
    const uploadPromise = filePort.uploadRoomAttachment({
      roomId: 'r1',
      file: {
        id: 'f_cancel',
        name: 'cancel.bin',
        mimeType: 'application/octet-stream',
        byteSize: 1024,
        webFile: new File([new Uint8Array(1024)], 'cancel.bin')
      },
      sessionEpoch: epoch1,
      signal: uploadController.signal,
      onProgress
    })

    uploadController.abort()
    await expect(uploadPromise).rejects.toMatchObject({ name: 'AbortError' })
    expect(instances[0].aborted).toBe(true)
    // 取消后的迟到进度事件必须被丢弃
    instances[0].upload.onprogress?.({ lengthComputable: true, loaded: 512, total: 1024 })
    expect(onProgress).not.toHaveBeenCalled()

    const downloadController = new AbortController()
    const downloadPromise = filePort.resolveAttachmentPreviewUrl({
      attachmentId: 'att_cancel',
      roomId: 'r1',
      fileName: 'cancel.pdf',
      contentType: 'application/pdf',
      sessionEpoch: epoch1,
      signal: downloadController.signal
    })
    await Promise.resolve()
    downloadController.abort()

    await expect(downloadPromise).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetchSignal?.aborted).toBe(true)
    expect(putBlob).not.toHaveBeenCalled()
    expect(upsertAttachmentMeta).not.toHaveBeenCalled()
    expect(createObjectURL).not.toHaveBeenCalled()
    registry.dispose()
  })

  it('routes 401 on download and on CSRF retry to onUnauthorized instead of silent failure', async () => {
    const sessionEpoch = new SessionEpochController()
    const epoch1 = sessionEpoch.bump('login_a')
    const { storage } = createStubWebStorage()
    const registry = createObjectUrlRegistry({
      sessionEpoch,
      attachBeforeUnload: false,
      urlApi: { createObjectURL: () => 'blob:1', revokeObjectURL: () => {} }
    })
    const onUnauthorized = vi.fn()
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ requestId: 'req-401', error: { code: 'AUTH_EXPIRED', message: 'expired' } }), {
          status: 401,
          headers: { 'x-request-id': 'req-401' }
        })
    )

    const { factory } = createFakeXhrFactory((xhr, idx) => {
      queueMicrotask(() => {
        if (idx === 0) {
          xhr.status = 403
          xhr.responseText = JSON.stringify({ requestId: 'r1', error: { code: 'CSRF_INVALID', message: 'csrf' } })
        } else {
          xhr.status = 401
          xhr.responseText = JSON.stringify({ requestId: 'r2', error: { code: 'AUTH_EXPIRED', message: 'expired' } })
        }
        xhr.onload?.()
      })
    })

    const filePort = createWebFilePort({
      sessionEpoch,
      storage,
      objectUrlRegistry: registry,
      getCsrfToken: () => 'csrf_a',
      getSessionSnapshot: () => ({ accountId: 'u1', sessionId: 's1', csrfToken: 'csrf_a' }),
      refreshCsrfSession: vi.fn(async () => ({ accountId: 'u1', sessionId: 's1', csrfToken: 'csrf_b' })),
      onUnauthorized,
      createXhr: factory,
      fetchImpl: fetchImpl as unknown as typeof fetch
    })

    await expect(
      filePort.resolveAttachmentPreviewUrl({
        attachmentId: 'att_401',
        roomId: 'r1',
        fileName: 'a.png',
        contentType: 'image/png',
        sessionEpoch: epoch1
      })
    ).rejects.toBeInstanceOf(V2HttpError)
    expect(onUnauthorized).toHaveBeenCalledTimes(1)

    await expect(
      filePort.uploadAvatar({
        file: {
          id: 'av1',
          name: 'av.png',
          mimeType: 'image/png',
          byteSize: 32,
          webFile: new File([new Uint8Array(32)], 'av.png')
        },
        sessionEpoch: epoch1
      })
    ).rejects.toBeInstanceOf(V2HttpError)
    expect(onUnauthorized).toHaveBeenCalledTimes(2)
    registry.dispose()
  })

  it('rejects 0 B and > 50 MiB uploads client-side and maps 410/404/503 download errors distinctly', async () => {
    const sessionEpoch = new SessionEpochController()
    const epoch1 = sessionEpoch.bump('login_a')
    const { storage } = createStubWebStorage()
    const registry = createObjectUrlRegistry({
      sessionEpoch,
      attachBeforeUnload: false,
      urlApi: { createObjectURL: () => 'blob:1', revokeObjectURL: () => {} }
    })

    let nextStatus = 410
    const fetchImpl = vi.fn(async () => new Response('plain error', { status: nextStatus }))
    const filePort = createWebFilePort({
      sessionEpoch,
      storage,
      objectUrlRegistry: registry,
      getCsrfToken: () => 'csrf_a',
      fetchImpl: fetchImpl as unknown as typeof fetch
    })

    await expect(
      filePort.uploadRoomAttachment({
        roomId: 'r1',
        file: {
          id: 'f0',
          name: 'empty.bin',
          mimeType: 'application/octet-stream',
          byteSize: 0,
          webFile: new File([], 'empty.bin')
        },
        sessionEpoch: epoch1
      })
    ).rejects.toMatchObject({ status: 400, code: 'INVALID_ARGUMENT' })

    await expect(
      filePort.uploadRoomAttachment({
        roomId: 'r1',
        file: {
          id: 'fbig',
          name: 'big.bin',
          mimeType: 'application/octet-stream',
          byteSize: 52_428_801,
          webFile: new File(['x'], 'big.bin')
        },
        sessionEpoch: epoch1
      })
    ).rejects.toMatchObject({ status: 413, code: 'ATTACHMENT_TOO_LARGE' })

    for (const [status, expectedCode] of [
      [410, 'ATTACHMENT_EXPIRED'],
      [404, 'ATTACHMENT_NOT_FOUND'],
      [503, 'ATTACHMENT_UNAVAILABLE']
    ] as const) {
      nextStatus = status
      await expect(
        filePort.resolveAttachmentPreviewUrl({
          attachmentId: `att_${status}`,
          roomId: 'r1',
          fileName: 'doc.pdf',
          contentType: 'application/pdf',
          sessionEpoch: epoch1
        })
      ).rejects.toMatchObject({ status, code: expectedCode })
    }

    registry.dispose()
  })
})
