import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { SessionEpochStaleError, V2HttpError } from '@/platform/contracts/http'
import { SessionEpochController } from '@/platform/sessionEpoch'
import { createObjectUrlRegistry } from '@/platform/web/objectUrlRegistry'
import { createWebFilePort, DEFAULT_WEB_UPLOAD_TIMEOUT_MS } from '@/platform/web/webFilePort'
import type { CsrfSessionSnapshot } from '@/platform/web/webHttpPort'
import type { WebStoragePort } from '@/platform/web/webStoragePort'

interface FakeXhrInstance {
  method: string
  url: string
  withCredentials: boolean
  timeout: number
  headers: Record<string, string>
  sentBody: unknown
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
      withCredentials: true,
      timeout: 0,
      headers: {},
      sentBody: null,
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
      send(body) {
        this.sentBody = body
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
  const getAttachmentMeta = vi.fn(async () => null)
  const deleteBlob = vi.fn(async () => {})
  const storage = {
    getBlob,
    putBlob,
    deleteBlob,
    upsertAttachmentMeta,
    getAttachmentMeta
  } as unknown as WebStoragePort
  return { storage, putBlob, upsertAttachmentMeta, getBlob, getAttachmentMeta, deleteBlob }
}

describe('v2/platform/web/webFilePort (#624 Group 3: credential-free PUT, same-origin preview, HEAD FILE download)', () => {
  it('performs credential-free XHR PUT (withCredentials=false, no Cookie/CSRF/Request-Id/Auth, skips Content-Length/Host) with progress and epoch abort', async () => {
    const sessionEpoch = new SessionEpochController()
    const epoch1 = sessionEpoch.bump('login_a')
    const { storage } = createStubWebStorage()
    const registry = createObjectUrlRegistry({
      sessionEpoch,
      attachBeforeUnload: false,
      urlApi: { createObjectURL: () => 'blob:unused', revokeObjectURL: () => {} }
    })

    const progressEvents: Array<[number, number]> = []
    const { factory, instances } = createFakeXhrFactory((xhr, idx) => {
      if (idx === 0) {
        queueMicrotask(() => {
          xhr.upload.onprogress?.({ lengthComputable: true, loaded: 512, total: 1024 })
          xhr.upload.onprogress?.({ lengthComputable: true, loaded: 1024, total: 1024 })
          xhr.status = 200
          xhr.responseText = ''
          xhr.onload?.()
        })
      }
    })

    const filePort = createWebFilePort({
      sessionEpoch,
      storage,
      objectUrlRegistry: registry,
      getCsrfToken: () => 'csrf_secret_must_not_leak',
      createXhr: factory
    })

    const rawFile = new File([new Uint8Array(1024)], 'photo.png', { type: 'image/png' })
    await filePort.uploadPresignedAttachment({
      file: {
        id: 'f1',
        name: 'photo.png',
        mimeType: 'image/png',
        byteSize: 1024,
        webFile: rawFile
      },
      uploadUrl: 'https://oss.example.test/bucket/staging/att_1?X-Amz-Signature=sig',
      uploadHeaders: {
        'Content-Type': 'image/png',
        'Content-Length': '1024',
        Host: 'oss.example.test',
        'x-amz-meta-origin': 'web',
        Cookie: 'sid=forbidden',
        'X-CSRF-Token': 'forbidden',
        'X-Request-Id': 'forbidden',
        Authorization: 'Bearer forbidden'
      },
      sessionEpoch: epoch1,
      onProgress: (loaded, total) => progressEvents.push([loaded, total])
    })

    expect(instances).toHaveLength(1)
    const putXhr = instances[0]
    expect(putXhr.method).toBe('PUT')
    expect(putXhr.url).toBe('https://oss.example.test/bucket/staging/att_1?X-Amz-Signature=sig')
    expect(putXhr.withCredentials).toBe(false)
    expect(putXhr.timeout).toBe(DEFAULT_WEB_UPLOAD_TIMEOUT_MS)
    expect(putXhr.sentBody).toBe(rawFile)
    expect(putXhr.headers).toEqual({
      'Content-Type': 'image/png',
      'x-amz-meta-origin': 'web'
    })
    const lowerHeaderKeys = Object.keys(putXhr.headers).map((k) => k.toLowerCase())
    expect(lowerHeaderKeys).not.toContain('cookie')
    expect(lowerHeaderKeys).not.toContain('x-csrf-token')
    expect(lowerHeaderKeys).not.toContain('x-request-id')
    expect(lowerHeaderKeys).not.toContain('authorization')
    expect(lowerHeaderKeys).not.toContain('content-length')
    expect(lowerHeaderKeys).not.toContain('host')
    expect(progressEvents).toEqual([
      [512, 1024],
      [1024, 1024]
    ])

    // 传输过程中切号 -> 立刻 xhr.abort() 并拒绝为 SessionEpochStaleError
    const inFlightPut = filePort.uploadPresignedAttachment({
      file: {
        id: 'f2',
        name: 'big.bin',
        mimeType: 'application/octet-stream',
        byteSize: 2048,
        webFile: new File([new Uint8Array(2048)], 'big.bin')
      },
      uploadUrl: 'https://oss.example.test/bucket/staging/att_2',
      uploadHeaders: { 'Content-Type': 'application/octet-stream' },
      sessionEpoch: epoch1
    })
    expect(instances).toHaveLength(2)
    sessionEpoch.bump('switch_b')
    await expect(inFlightPut).rejects.toBeInstanceOf(SessionEpochStaleError)
    expect(instances[1].aborted).toBe(true)
    registry.dispose()
  })

  it('uses credentials:same-origin with zero non-safelisted headers for IMAGE preview and preserves IDB LRU & single-flight dedupe', async () => {
    const sessionEpoch = new SessionEpochController()
    const epoch1 = sessionEpoch.bump('login_a')
    const { storage, putBlob, upsertAttachmentMeta } = createStubWebStorage()
    putBlob.mockResolvedValue({ cached: true, evictedIds: [] })

    let urlSeq = 0
    const createObjectURL = vi.fn(() => `blob:img_${++urlSeq}`)
    const registry = createObjectUrlRegistry({
      sessionEpoch,
      attachBeforeUnload: false,
      urlApi: { createObjectURL, revokeObjectURL: () => {} }
    })

    const capturedInits: Array<RequestInit | undefined> = []
    let resolveFetch!: (resp: Response) => void
    const fetchImpl = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          capturedInits.push(init)
          resolveFetch = resolve
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
        })
    )

    const filePort = createWebFilePort({
      sessionEpoch,
      storage,
      objectUrlRegistry: registry,
      getCsrfToken: () => 'csrf_a',
      fetchImpl: fetchImpl as unknown as typeof fetch
    })

    // 并发两次图片预览单飞合并为 1 次 GET
    const p1 = filePort.resolveAttachmentPreviewUrl({
      attachmentId: 'att_img_1',
      roomId: 'r1',
      fileName: 'pic.png',
      contentType: 'image/png',
      sessionEpoch: epoch1
    })
    const p2 = filePort.resolveAttachmentPreviewUrl({
      attachmentId: 'att_img_1',
      roomId: 'r1',
      fileName: 'pic.png',
      contentType: 'image/png',
      sessionEpoch: epoch1
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(capturedInits[0]?.method).toBe('GET')
    expect(capturedInits[0]?.credentials).toBe('same-origin')
    expect(capturedInits[0]?.headers).toBeUndefined()

    resolveFetch(new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), { status: 200 }))
    const [r1, r2] = await Promise.all([p1, p2])
    expect(r1.url).toBe('blob:img_1')
    expect(r2.url).toBe('blob:img_1')
    expect(r1.localCached).toBe(true)
    expect(putBlob).toHaveBeenCalledTimes(1)
    expect(upsertAttachmentMeta).toHaveBeenCalledWith(
      expect.objectContaining({
        attachmentId: 'att_img_1',
        sha256: null,
        cachedLocally: true
      }),
      epoch1
    )

    // 切号中止在途图片预览，零 IDB 写入与零 ObjectURL 创建
    putBlob.mockClear()
    upsertAttachmentMeta.mockClear()
    createObjectURL.mockClear()
    const inflightDownload = filePort.resolveAttachmentPreviewUrl({
      attachmentId: 'att_img_slow',
      roomId: 'r1',
      fileName: 'slow.png',
      contentType: 'image/png',
      sessionEpoch: epoch1
    })
    await Promise.resolve()
    sessionEpoch.bump('switch_b')
    await expect(inflightDownload).rejects.toBeInstanceOf(SessionEpochStaleError)
    expect(putBlob).not.toHaveBeenCalled()
    expect(upsertAttachmentMeta).not.toHaveBeenCalled()
    expect(createObjectURL).not.toHaveBeenCalled()
    registry.dispose()
  })

  it('downloads FILE via HEAD (credentials:same-origin, no custom headers) -> native <a href="...?disposition=attachment"> without touching IDB or response.blob(), and surfaces 404/410 without anchor click', async () => {
    const sessionEpoch = new SessionEpochController()
    const epoch1 = sessionEpoch.bump('login_a')
    const { storage, getBlob, putBlob, upsertAttachmentMeta, getAttachmentMeta } = createStubWebStorage()
    const createObjectURL = vi.fn(() => 'blob:should-never-be-called')
    const registry = createObjectUrlRegistry({
      sessionEpoch,
      attachBeforeUnload: false,
      urlApi: { createObjectURL, revokeObjectURL: () => {} }
    })

    const clickedAnchors: Array<{ href: string; rel: string }> = []
    const origCreateElement = document.createElement.bind(document)
    const createElementSpy = vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
      const el = origCreateElement(tagName)
      if (tagName.toLowerCase() === 'a') {
        vi.spyOn(el as HTMLAnchorElement, 'click').mockImplementation(() => {
          clickedAnchors.push({
            href: (el as HTMLAnchorElement).getAttribute('href') ?? '',
            rel: (el as HTMLAnchorElement).rel
          })
        })
      }
      return el
    }) as typeof document.createElement)

    try {
      const blobSpy = vi.fn(async () => new Blob(['forbidden']))
      const headCalls: Array<{ url: string; init?: RequestInit }> = []
      let headStatus = 404

      const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        headCalls.push({ url: String(input), init })
        const resp = new Response(null, { status: headStatus })
        Object.defineProperty(resp, 'blob', { value: blobSpy })
        return resp
      })

      const filePort = createWebFilePort({
        apiBaseUrl: '/api/v2',
        sessionEpoch,
        storage,
        objectUrlRegistry: registry,
        getCsrfToken: () => 'csrf_a',
        fetchImpl: fetchImpl as unknown as typeof fetch
      })

      // 1) HEAD 404 -> 抛 ATTACHMENT_NOT_FOUND，绝不触发 <a> 下载，绝不碰 IDB
      headStatus = 404
      await expect(filePort.openOrSaveAttachment('att_missing', epoch1)).rejects.toMatchObject({
        status: 404,
        code: 'ATTACHMENT_NOT_FOUND'
      })
      expect(clickedAnchors).toHaveLength(0)

      // 2) HEAD 410 -> 抛 ATTACHMENT_EXPIRED，绝不触发 <a> 下载
      headStatus = 410
      await expect(filePort.openOrSaveAttachment('att_expired', epoch1)).rejects.toMatchObject({
        status: 410,
        code: 'ATTACHMENT_EXPIRED'
      })
      expect(clickedAnchors).toHaveLength(0)

      // 3) HEAD 200 -> 触发原生 <a href="/api/v2/attachments/att_doc/content?disposition=attachment">，零 blob()，零 IDB 读写
      headStatus = 200
      await filePort.openOrSaveAttachment('att_doc', epoch1)

      expect(headCalls).toHaveLength(3)
      for (const call of headCalls) {
        expect(call.init?.method).toBe('HEAD')
        expect(call.init?.credentials).toBe('same-origin')
        expect(call.init?.headers).toBeUndefined()
      }
      expect(clickedAnchors).toEqual([
        {
          href: '/api/v2/attachments/att_doc/content?disposition=attachment',
          rel: 'noopener'
        }
      ])
      expect(blobSpy).not.toHaveBeenCalled()
      expect(getBlob).not.toHaveBeenCalled()
      expect(putBlob).not.toHaveBeenCalled()
      expect(upsertAttachmentMeta).not.toHaveBeenCalled()
      expect(getAttachmentMeta).not.toHaveBeenCalled()
      expect(createObjectURL).not.toHaveBeenCalled()
    } finally {
      createElementSpy.mockRestore()
      registry.dispose()
    }
  })

  it('recovers once on 403 CSRF_INVALID for avatar upload and refuses replay on session mismatch', async () => {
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
            avatarUrl: '/api/v2/assets/avatars/av_ok'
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

    const uploaded = await filePort.uploadAvatar({
      file: {
        id: 'av1',
        name: 'av.png',
        mimeType: 'image/png',
        byteSize: 16,
        webFile: new File([new Uint8Array(16)], 'av.png')
      },
      sessionEpoch: epoch1
    })

    expect(uploaded.avatarUrl).toBe('/api/v2/assets/avatars/av_ok')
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
      filePort2.uploadAvatar({
        file: {
          id: 'av2',
          name: 'av.png',
          mimeType: 'image/png',
          byteSize: 16,
          webFile: new File([new Uint8Array(16)], 'av.png')
        },
        sessionEpoch: epoch1
      })
    ).rejects.toBeInstanceOf(V2HttpError)
    expect(instances2).toHaveLength(1)
    expect(onMismatch).toHaveBeenCalledWith('mismatch', epoch1)
    registry.dispose()
  })

  it('aborts presigned PUT, image preview, and FILE HEAD via explicit AbortSignal and sessionEpoch switch', async () => {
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
    const uploadPromise = filePort.uploadPresignedAttachment({
      file: {
        id: 'f_cancel',
        name: 'cancel.bin',
        mimeType: 'application/octet-stream',
        byteSize: 1024,
        webFile: new File([new Uint8Array(1024)], 'cancel.bin')
      },
      uploadUrl: 'https://oss.example.test/staging/cancel',
      uploadHeaders: { 'Content-Type': 'application/octet-stream' },
      sessionEpoch: epoch1,
      signal: uploadController.signal,
      onProgress
    })

    uploadController.abort()
    await expect(uploadPromise).rejects.toMatchObject({ name: 'AbortError' })
    expect(instances[0].aborted).toBe(true)
    instances[0].upload.onprogress?.({ lengthComputable: true, loaded: 512, total: 1024 })
    expect(onProgress).not.toHaveBeenCalled()

    const downloadController = new AbortController()
    const downloadPromise = filePort.resolveAttachmentPreviewUrl({
      attachmentId: 'att_cancel',
      roomId: 'r1',
      fileName: 'cancel.png',
      contentType: 'image/png',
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

    const headCtrl = new AbortController()
    const headPromise = filePort.openOrSaveAttachment('att_head_cancel', epoch1, headCtrl.signal)
    await Promise.resolve()
    headCtrl.abort()
    await expect(headPromise).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetchSignal?.aborted).toBe(true)

    const headEpochPromise = filePort.openOrSaveAttachment('att_head_epoch', epoch1)
    await Promise.resolve()
    sessionEpoch.bump('switch_account_b')
    await expect(headEpochPromise).rejects.toBeInstanceOf(SessionEpochStaleError)
    registry.dispose()
  })

  it('routes 401 on preview/HEAD/avatar to onUnauthorized, enforces 0 B / > 50 MiB bounds, maps 410/404/503/413, and completely removes computeBlobSha256Hex', async () => {
    const webFilePortSource = readFileSync(resolve(process.cwd(), 'src/platform/web/webFilePort.ts'), 'utf8')
    expect(webFilePortSource).not.toContain('computeBlobSha256Hex')
    expect(webFilePortSource).not.toContain('DOWNLOAD_SHA256_MISMATCH')

    const sessionEpoch = new SessionEpochController()
    const epoch1 = sessionEpoch.bump('login_a')
    const { storage } = createStubWebStorage()
    const registry = createObjectUrlRegistry({
      sessionEpoch,
      attachBeforeUnload: false,
      urlApi: { createObjectURL: () => 'blob:1', revokeObjectURL: () => {} }
    })

    const onUnauthorized = vi.fn()
    let nextStatus = 401
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ requestId: 'req-err', error: { code: 'AUTH_EXPIRED', message: 'expired' } }), {
          status: nextStatus,
          headers: { 'x-request-id': 'req-err' }
        })
    )

    const { factory } = createFakeXhrFactory((xhr) => {
      queueMicrotask(() => {
        xhr.status = 413
        xhr.responseText = '<html>413 Request Entity Too Large</html>'
        xhr.onload?.()
      })
    })

    const filePort = createWebFilePort({
      sessionEpoch,
      storage,
      objectUrlRegistry: registry,
      getCsrfToken: () => 'csrf_a',
      onUnauthorized,
      createXhr: factory,
      fetchImpl: fetchImpl as unknown as typeof fetch
    })

    // 401 on preview & HEAD -> onUnauthorized
    nextStatus = 401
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

    await expect(filePort.openOrSaveAttachment('att_401_file', epoch1)).rejects.toBeInstanceOf(V2HttpError)
    expect(onUnauthorized).toHaveBeenCalledTimes(2)

    // 0 B / > 50 MiB bounds
    await expect(
      filePort.uploadPresignedAttachment({
        file: {
          id: 'f0',
          name: 'empty.bin',
          mimeType: 'application/octet-stream',
          byteSize: 0,
          webFile: new File([], 'empty.bin')
        },
        uploadUrl: 'https://oss.example.test/staging/0',
        uploadHeaders: {},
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
          webFile: new File(['x'], 'big.bin')
        },
        uploadUrl: 'https://oss.example.test/staging/big',
        uploadHeaders: {},
        sessionEpoch: epoch1
      })
    ).rejects.toMatchObject({ status: 413, code: 'ATTACHMENT_TOO_LARGE' })

    // Non-JSON 413 mapped to ATTACHMENT_TOO_LARGE
    await expect(
      filePort.uploadPresignedAttachment({
        file: {
          id: 'f413',
          name: 'big.bin',
          mimeType: 'application/octet-stream',
          byteSize: 1024,
          webFile: new File([new Uint8Array(1024)], 'big.bin')
        },
        uploadUrl: 'https://oss.example.test/staging/413',
        uploadHeaders: { 'Content-Type': 'application/octet-stream' },
        sessionEpoch: epoch1
      })
    ).rejects.toMatchObject({ status: 413, code: 'ATTACHMENT_TOO_LARGE' })

    // Plain-text 410/404/503 preview error mapping
    const plainFetch = vi.fn(async () => new Response('plain error', { status: nextStatus }))
    const plainPort = createWebFilePort({
      sessionEpoch,
      storage,
      objectUrlRegistry: registry,
      getCsrfToken: () => 'csrf_a',
      fetchImpl: plainFetch as unknown as typeof fetch
    })

    for (const [status, expectedCode] of [
      [410, 'ATTACHMENT_EXPIRED'],
      [404, 'ATTACHMENT_NOT_FOUND'],
      [503, 'ATTACHMENT_UNAVAILABLE']
    ] as const) {
      nextStatus = status
      const err = await plainPort
        .resolveAttachmentPreviewUrl({
          attachmentId: `att_${status}`,
          roomId: 'r1',
          fileName: 'pic.png',
          contentType: 'image/png',
          sessionEpoch: epoch1
        })
        .catch((e) => e)
      expect(err).toMatchObject({ status, code: expectedCode })
      if (status === 410) {
        expect(err.message).toBe('附件已过期，未缓存到本地')
        expect(err.message).not.toContain('72 小时')
      }
    }

    registry.dispose()
  })
})
