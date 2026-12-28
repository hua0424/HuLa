import { DEFAULT_V2_API_PATH, resolveV2ApiUrl } from '@/config/deployment'
import {
  type AttachmentPreviewResult,
  type FilePort,
  MAX_ATTACHMENT_BYTES,
  MAX_AVATAR_BYTES,
  MIN_ATTACHMENT_BYTES,
  type PickedFile,
  type PresignedUploadParams
} from '@/platform/contracts/file'
import { SessionEpochStaleError, V2HttpError } from '@/platform/contracts/http'
import type { SessionEpochController } from '@/platform/sessionEpoch'
import { filesToPickedFiles } from '@/platform/shared/fileUtils'
import { generateRequestId, parseV2ErrorBody } from '@/platform/shared/httpUtils'
import { type CsrfSessionSnapshot, recoverCsrfAndRetry } from '@/platform/web/csrfRecovery'
import type { ManagedObjectUrlRegistry } from '@/platform/web/objectUrlRegistry'
import type { WebStoragePort } from '@/platform/web/webStoragePort'

export { filesToPickedFiles }

export const DEFAULT_WEB_UPLOAD_TIMEOUT_MS = 10 * 60 * 1000
export const DEFAULT_PICKER_CANCEL_FALLBACK_MS = 300

export interface CreateWebFilePortOptions {
  apiBaseUrl?: string
  sessionEpoch: SessionEpochController
  storage: WebStoragePort
  objectUrlRegistry: ManagedObjectUrlRegistry
  getCsrfToken: () => string | null
  getSessionSnapshot?: () => CsrfSessionSnapshot | null
  refreshCsrfSession?: (capturedEpoch: number, signal?: AbortSignal) => Promise<CsrfSessionSnapshot | null>
  onCsrfRecoveryMismatch?: (reason: 'mismatch' | 'expired', epoch: number) => void | Promise<void>
  onUnauthorized?: (err: V2HttpError, epoch: number) => void
  uploadTimeoutMs?: number
  pickerCancelFallbackMs?: number
  fetchImpl?: typeof fetch
  createXhr?: () => XMLHttpRequest
}

function normalizeAttachmentHttpError(status: number, text: string, requestId: string): V2HttpError {
  const parsed = parseV2ErrorBody(status, text, requestId)
  if (!parsed.code.startsWith('HTTP_')) {
    return parsed
  }
  if (status === 410) {
    return new V2HttpError(410, 'ATTACHMENT_EXPIRED', '附件已过期，未缓存到本地', requestId)
  }
  if (status === 404) {
    return new V2HttpError(404, 'ATTACHMENT_NOT_FOUND', '附件不存在或无权访问', requestId)
  }
  if (status === 503) {
    return new V2HttpError(503, 'ATTACHMENT_UNAVAILABLE', '附件存储暂不可用，请稍后重试', requestId)
  }
  if (status === 413) {
    return new V2HttpError(413, 'ATTACHMENT_TOO_LARGE', '附件大小超出 50 MiB 上限', requestId)
  }
  return parsed
}

const FORBIDDEN_PRESIGNED_PUT_HEADERS = new Set([
  'content-length',
  'host',
  'cookie',
  'authorization',
  'x-csrf-token',
  'x-request-id'
])

export function createWebFilePort(options: CreateWebFilePortOptions): FilePort {
  const apiBaseUrl = options.apiBaseUrl ?? DEFAULT_V2_API_PATH
  const fetchFn: typeof fetch = options.fetchImpl ?? ((...args) => globalThis.fetch(...args))
  const createXhr = options.createXhr ?? (() => new XMLHttpRequest())
  const uploadTimeoutMs = options.uploadTimeoutMs ?? DEFAULT_WEB_UPLOAD_TIMEOUT_MS
  const pickerCancelFallbackMs = options.pickerCancelFallbackMs ?? DEFAULT_PICKER_CANCEL_FALLBACK_MS

  const createAbortError = (message = '传输已取消'): Error => {
    if (typeof DOMException !== 'undefined') {
      return new DOMException(message, 'AbortError')
    }
    const err = new Error(message)
    err.name = 'AbortError'
    return err
  }

  interface ResolvedPreviewEntry {
    url: string
    localCached: boolean
    fileName: string
  }

  interface InFlightWaiter {
    sessionEpoch: number
    signal?: AbortSignal
    retainLease: boolean
    settled: boolean
    onAbort: () => void
    resolve: (entry: ResolvedPreviewEntry) => void
    reject: (err: unknown) => void
  }

  interface InFlightDownloadEntry {
    controller: AbortController
    waiters: Set<InFlightWaiter>
  }

  const inFlightDownloads = new Map<string, InFlightDownloadEntry>()
  const resolvedPreviews = new Map<string, ResolvedPreviewEntry>()

  const getDownloadKey = (sessionEpoch: number, attachmentId: string): string => `${sessionEpoch}:${attachmentId}`

  const removeResolvedPreviewByUrl = (url: string) => {
    for (const [key, entry] of resolvedPreviews.entries()) {
      if (entry.url === url) {
        resolvedPreviews.delete(key)
      }
    }
  }

  options.objectUrlRegistry.onEvict?.(removeResolvedPreviewByUrl)

  options.sessionEpoch.onChange(() => {
    for (const entry of inFlightDownloads.values()) {
      entry.controller.abort()
    }
    inFlightDownloads.clear()
    resolvedPreviews.clear()
  })

  const raceWithSignal = <T>(
    promise: Promise<T>,
    signal: AbortSignal,
    sessionEpoch: number,
    abortMessage: string,
    onAbort?: () => void
  ): Promise<T> => {
    if (signal.aborted) {
      onAbort?.()
      void promise.catch(() => {})
      if (!options.sessionEpoch.isCurrent(sessionEpoch)) {
        return Promise.reject(new SessionEpochStaleError(sessionEpoch, options.sessionEpoch.current, 'webFile.aborted'))
      }
      return Promise.reject(createAbortError(abortMessage))
    }

    return new Promise<T>((resolve, reject) => {
      let settled = false
      const onSignalAbort = () => {
        if (settled) return
        settled = true
        onAbort?.()
        if (!options.sessionEpoch.isCurrent(sessionEpoch)) {
          reject(new SessionEpochStaleError(sessionEpoch, options.sessionEpoch.current, 'webFile.aborted'))
        } else {
          reject(createAbortError(abortMessage))
        }
      }
      signal.addEventListener('abort', onSignalAbort, { once: true })
      promise.then(
        (value) => {
          if (settled) return
          settled = true
          signal.removeEventListener('abort', onSignalAbort)
          resolve(value)
        },
        (error) => {
          if (settled) return
          settled = true
          signal.removeEventListener('abort', onSignalAbort)
          reject(error)
        }
      )
    })
  }

  const awaitSingleFlight = (
    key: string,
    entry: InFlightDownloadEntry,
    sessionEpoch: number,
    callerSignal?: AbortSignal,
    retainLease = false
  ): Promise<ResolvedPreviewEntry> => {
    if (!options.sessionEpoch.isCurrent(sessionEpoch)) {
      return Promise.reject(
        new SessionEpochStaleError(sessionEpoch, options.sessionEpoch.current, 'webFile.singleFlightStale')
      )
    }
    if (callerSignal?.aborted) {
      return Promise.reject(createAbortError('下载已取消'))
    }

    return new Promise<ResolvedPreviewEntry>((resolve, reject) => {
      const waiter: InFlightWaiter = {
        sessionEpoch,
        signal: callerSignal,
        retainLease,
        settled: false,
        onAbort: () => {},
        resolve,
        reject
      }

      const onCallerAbort = () => {
        if (waiter.settled) return
        waiter.settled = true
        callerSignal?.removeEventListener('abort', onCallerAbort)
        entry.waiters.delete(waiter)
        if (entry.waiters.size === 0) {
          if (inFlightDownloads.get(key) === entry) {
            inFlightDownloads.delete(key)
          }
          entry.controller.abort()
        }
        if (!options.sessionEpoch.isCurrent(sessionEpoch)) {
          reject(new SessionEpochStaleError(sessionEpoch, options.sessionEpoch.current, 'webFile.downloadAborted'))
        } else {
          reject(createAbortError('下载已取消'))
        }
      }

      waiter.onAbort = onCallerAbort
      entry.waiters.add(waiter)
      callerSignal?.addEventListener('abort', onCallerAbort, { once: true })
    })
  }

  const settleSingleFlightSuccess = (key: string, entry: InFlightDownloadEntry, resolved: ResolvedPreviewEntry) => {
    if (inFlightDownloads.get(key) === entry) {
      inFlightDownloads.delete(key)
    }
    const waiters = Array.from(entry.waiters)
    entry.waiters.clear()
    for (const waiter of waiters) {
      if (waiter.settled) continue
      waiter.settled = true
      waiter.signal?.removeEventListener('abort', waiter.onAbort)
      if (!options.sessionEpoch.isCurrent(waiter.sessionEpoch)) {
        waiter.reject(
          new SessionEpochStaleError(waiter.sessionEpoch, options.sessionEpoch.current, 'webFile.downloadStale')
        )
        continue
      }
      if (waiter.signal?.aborted) {
        waiter.reject(createAbortError('下载已取消'))
        continue
      }
      if (waiter.retainLease) {
        options.objectUrlRegistry.retain(resolved.url)
      }
      waiter.resolve(resolved)
    }
  }

  const settleSingleFlightError = (key: string, entry: InFlightDownloadEntry, error: unknown) => {
    if (inFlightDownloads.get(key) === entry) {
      inFlightDownloads.delete(key)
    }
    const waiters = Array.from(entry.waiters)
    entry.waiters.clear()
    for (const waiter of waiters) {
      if (waiter.settled) continue
      waiter.settled = true
      waiter.signal?.removeEventListener('abort', waiter.onAbort)
      if (!options.sessionEpoch.isCurrent(waiter.sessionEpoch)) {
        waiter.reject(
          new SessionEpochStaleError(waiter.sessionEpoch, options.sessionEpoch.current, 'webFile.downloadStale')
        )
        continue
      }
      if (waiter.signal?.aborted) {
        waiter.reject(createAbortError('下载已取消'))
        continue
      }
      waiter.reject(error)
    }
  }

  const resolveAttachmentPreviewEntry = async (params: {
    attachmentId: string
    roomId: string
    fileName: string
    contentType: string
    expiresAt?: string | null
    sessionEpoch: number
    signal?: AbortSignal
    retainLease?: boolean
  }): Promise<ResolvedPreviewEntry> => {
    options.sessionEpoch.assertCurrent(params.sessionEpoch, 'webFile.resolveAttachmentPreviewUrl')
    if (params.signal?.aborted) {
      throw createAbortError('下载已取消')
    }

    const shouldRetain = params.retainLease === true
    const key = getDownloadKey(params.sessionEpoch, params.attachmentId)
    const existingResolved = resolvedPreviews.get(key)
    if (existingResolved) {
      if (options.objectUrlRegistry.has(existingResolved.url)) {
        if (shouldRetain) {
          options.objectUrlRegistry.retain(existingResolved.url)
        }
        return existingResolved
      }
      resolvedPreviews.delete(key)
    }

    const existingFlight = inFlightDownloads.get(key)
    if (existingFlight) {
      return await awaitSingleFlight(key, existingFlight, params.sessionEpoch, params.signal, shouldRetain)
    }

    const cached = await options.storage.getBlob(params.attachmentId, params.sessionEpoch)
    options.sessionEpoch.assertCurrent(params.sessionEpoch, 'webFile.resolveAttachmentPreviewUrl.afterCache')
    if (params.signal?.aborted) {
      throw createAbortError('下载已取消')
    }

    // await getBlob 期间可能有并发调用已完成或已启动单飞，优先复用避免重复 HTTP GET
    const resolvedAfterCache = resolvedPreviews.get(key)
    if (resolvedAfterCache) {
      if (options.objectUrlRegistry.has(resolvedAfterCache.url)) {
        if (shouldRetain) {
          options.objectUrlRegistry.retain(resolvedAfterCache.url)
        }
        return resolvedAfterCache
      }
      resolvedPreviews.delete(key)
    }
    if (cached) {
      const url = options.objectUrlRegistry.create(cached.blob, params.sessionEpoch, { retain: shouldRetain })
      if (!options.sessionEpoch.isCurrent(params.sessionEpoch) || params.signal?.aborted) {
        if (shouldRetain) {
          options.objectUrlRegistry.release(url)
        }
        options.objectUrlRegistry.revoke(url)
        if (!options.sessionEpoch.isCurrent(params.sessionEpoch)) {
          throw new SessionEpochStaleError(params.sessionEpoch, options.sessionEpoch.current, 'webFile.afterCacheUrl')
        }
        throw createAbortError('下载已取消')
      }
      const entry: ResolvedPreviewEntry = { url, localCached: true, fileName: params.fileName }
      resolvedPreviews.set(key, entry)
      return entry
    }
    const flightAfterCache = inFlightDownloads.get(key)
    if (flightAfterCache) {
      return await awaitSingleFlight(key, flightAfterCache, params.sessionEpoch, params.signal, shouldRetain)
    }

    const controller = new AbortController()
    const scopedSignal = options.sessionEpoch.createScopedSignal(params.sessionEpoch, controller.signal)
    const flightEntry: InFlightDownloadEntry = {
      controller,
      waiters: new Set()
    }
    inFlightDownloads.set(key, flightEntry)

    const waiterPromise = awaitSingleFlight(key, flightEntry, params.sessionEpoch, params.signal, shouldRetain)

    void (async () => {
      try {
        let resp: Response
        try {
          // #624：图片预览严禁 credentials:'include' 与 X-Request-Id 等非 safelisted 头，确保跨源 302 到 OSS 零预检
          resp = await fetchFn(
            resolveV2ApiUrl(apiBaseUrl, `/api/v2/attachments/${encodeURIComponent(params.attachmentId)}/content`),
            {
              method: 'GET',
              credentials: 'same-origin',
              cache: 'no-store',
              signal: scopedSignal
            }
          )
        } catch (error) {
          if (!options.sessionEpoch.isCurrent(params.sessionEpoch)) {
            throw new SessionEpochStaleError(
              params.sessionEpoch,
              options.sessionEpoch.current,
              'webFile.downloadAborted'
            )
          }
          if (controller.signal.aborted) {
            throw createAbortError('下载已取消')
          }
          throw error
        }

        options.sessionEpoch.assertCurrent(params.sessionEpoch, 'webFile.resolveAttachmentPreviewUrl.afterFetch')
        if (controller.signal.aborted) {
          void resp.body?.cancel?.().catch(() => {})
          throw createAbortError('下载已取消')
        }

        if (resp.status >= 400) {
          const text = await raceWithSignal(resp.text(), scopedSignal, params.sessionEpoch, '下载已取消', () => {
            void resp.body?.cancel?.().catch(() => {})
          })
          options.sessionEpoch.assertCurrent(params.sessionEpoch, 'webFile.resolveAttachmentPreviewUrl.afterErrorBody')
          if (controller.signal.aborted) {
            throw createAbortError('下载已取消')
          }
          const httpErr = normalizeAttachmentHttpError(
            resp.status,
            text,
            resp.headers.get('x-request-id') || generateRequestId()
          )
          if (resp.status === 401) {
            options.onUnauthorized?.(httpErr, params.sessionEpoch)
          }
          throw httpErr
        }

        let blob: Blob
        try {
          blob = await raceWithSignal(resp.blob(), scopedSignal, params.sessionEpoch, '下载已取消', () => {
            void resp.body?.cancel?.().catch(() => {})
          })
        } catch (error) {
          if (!options.sessionEpoch.isCurrent(params.sessionEpoch)) {
            throw new SessionEpochStaleError(params.sessionEpoch, options.sessionEpoch.current, 'webFile.blobAborted')
          }
          if (controller.signal.aborted) {
            throw createAbortError('下载已取消')
          }
          throw error
        }

        options.sessionEpoch.assertCurrent(params.sessionEpoch, 'webFile.resolveAttachmentPreviewUrl.afterBlob')
        if (controller.signal.aborted) {
          throw createAbortError('下载已取消')
        }

        const putResult = await options.storage.putBlob(
          {
            attachmentId: params.attachmentId,
            roomId: params.roomId,
            contentType: params.contentType || blob.type || 'application/octet-stream',
            byteSize: blob.size,
            blob
          },
          params.sessionEpoch
        )
        options.sessionEpoch.assertCurrent(params.sessionEpoch, 'webFile.resolveAttachmentPreviewUrl.afterPutBlob')
        if (controller.signal.aborted) {
          if (putResult.cached) {
            await options.storage.deleteBlob(params.attachmentId, params.sessionEpoch).catch(() => {})
          }
          throw createAbortError('下载已取消')
        }

        await options.storage.upsertAttachmentMeta(
          {
            attachmentId: params.attachmentId,
            roomId: params.roomId,
            fileName: params.fileName,
            contentType: params.contentType || blob.type || 'application/octet-stream',
            byteSize: blob.size,
            sha256: null,
            localPathOrKey: putResult.cached ? params.attachmentId : null,
            cachedLocally: putResult.cached,
            expiresAt: params.expiresAt ?? null,
            downloadedAt: Date.now()
          },
          params.sessionEpoch
        )
        options.sessionEpoch.assertCurrent(params.sessionEpoch, 'webFile.resolveAttachmentPreviewUrl.afterMeta')
        if (controller.signal.aborted) {
          if (putResult.cached) {
            await options.storage.deleteBlob(params.attachmentId, params.sessionEpoch).catch(() => {})
          }
          throw createAbortError('下载已取消')
        }

        // 先以临时 flight 租约（refCount=1）原子创建 URL，防止高并发下载在通知调用方前被 LRU 淘汰
        const url = options.objectUrlRegistry.create(blob, params.sessionEpoch, { retain: true })
        if (!options.sessionEpoch.isCurrent(params.sessionEpoch) || controller.signal.aborted) {
          options.objectUrlRegistry.release(url)
          options.objectUrlRegistry.revoke(url)
          if (!options.sessionEpoch.isCurrent(params.sessionEpoch)) {
            throw new SessionEpochStaleError(
              params.sessionEpoch,
              options.sessionEpoch.current,
              'webFile.afterObjectUrl'
            )
          }
          if (putResult.cached) {
            await options.storage.deleteBlob(params.attachmentId, params.sessionEpoch).catch(() => {})
          }
          throw createAbortError('下载已取消')
        }

        const resolved: ResolvedPreviewEntry = { url, localCached: putResult.cached, fileName: params.fileName }
        resolvedPreviews.set(key, resolved)
        // 先为所有需要 retainLease 的等待者同步增加租约，再释放临时 flight 租约，保证零 refCount===0 空窗
        settleSingleFlightSuccess(key, flightEntry, resolved)
        options.objectUrlRegistry.release(url)
      } catch (error) {
        settleSingleFlightError(key, flightEntry, error)
      }
    })()

    return await waiterPromise
  }

  const sendXhrOnce = <T>(params: {
    url: string
    file: PickedFile
    sessionEpoch: number
    signal?: AbortSignal
    csrfTokenOverride?: string | null
    onProgress?: (loaded: number, total: number) => void
  }): Promise<T> => {
    const webFile = params.file.webFile
    if (!webFile) {
      return Promise.reject(new Error('H5 上传缺少浏览器 File 对象'))
    }
    if (!options.sessionEpoch.isCurrent(params.sessionEpoch)) {
      return Promise.reject(
        new SessionEpochStaleError(params.sessionEpoch, options.sessionEpoch.current, 'webFile.beforeUpload')
      )
    }
    if (params.signal?.aborted) {
      return Promise.reject(createAbortError('上传已取消'))
    }

    const requestId = generateRequestId()

    return new Promise<T>((resolve, reject) => {
      const xhr = createXhr()
      const formData = new FormData()
      formData.append('file', webFile, params.file.name)
      const signal = options.sessionEpoch.createScopedSignal(params.sessionEpoch, params.signal)
      let settled = false

      const finish = (fn: () => void) => {
        if (settled) return
        settled = true
        cleanup()
        fn()
      }

      const abortTransfer = () => {
        try {
          xhr.abort()
        } catch {
          // ignore
        }
        finish(() => {
          if (!options.sessionEpoch.isCurrent(params.sessionEpoch)) {
            reject(
              new SessionEpochStaleError(params.sessionEpoch, options.sessionEpoch.current, 'webFile.uploadAborted')
            )
          } else {
            reject(createAbortError('上传已取消'))
          }
        })
      }

      const onEpochChange = () => {
        if (!options.sessionEpoch.isCurrent(params.sessionEpoch)) {
          abortTransfer()
        }
      }
      const unsub = options.sessionEpoch.onChange(onEpochChange)
      signal.addEventListener('abort', abortTransfer, { once: true })

      const cleanup = () => {
        unsub()
        signal.removeEventListener('abort', abortTransfer)
      }

      if (signal.aborted) {
        abortTransfer()
        return
      }

      xhr.open('POST', params.url, true)
      xhr.withCredentials = true
      try {
        xhr.timeout = uploadTimeoutMs
      } catch {
        // 部分测试桩 XHR 可能不支持设置 timeout
      }
      xhr.setRequestHeader('X-Request-Id', requestId)
      const csrf =
        params.csrfTokenOverride !== undefined
          ? params.csrfTokenOverride
          : (options.getSessionSnapshot?.()?.csrfToken ?? options.getCsrfToken())
      if (csrf) {
        xhr.setRequestHeader('X-CSRF-Token', csrf)
      }

      if (xhr.upload && params.onProgress) {
        xhr.upload.onprogress = (evt) => {
          if (settled || signal.aborted || !options.sessionEpoch.isCurrent(params.sessionEpoch)) {
            abortTransfer()
            return
          }
          if (evt.lengthComputable) {
            params.onProgress?.(evt.loaded, evt.total)
          }
        }
      }

      xhr.onload = () => {
        finish(() => {
          if (!options.sessionEpoch.isCurrent(params.sessionEpoch)) {
            reject(new SessionEpochStaleError(params.sessionEpoch, options.sessionEpoch.current, 'webFile.afterUpload'))
            return
          }
          if (params.signal?.aborted) {
            reject(createAbortError('上传已取消'))
            return
          }
          const respRequestId = xhr.getResponseHeader?.('x-request-id') || requestId
          if (xhr.status >= 400) {
            reject(normalizeAttachmentHttpError(xhr.status, xhr.responseText || '', respRequestId))
            return
          }
          try {
            resolve(JSON.parse(xhr.responseText || '{}') as T)
          } catch {
            reject(new Error('上传响应 JSON 解析失败'))
          }
        })
      }

      xhr.ontimeout = () => {
        finish(() => {
          if (!options.sessionEpoch.isCurrent(params.sessionEpoch)) {
            reject(new SessionEpochStaleError(params.sessionEpoch, options.sessionEpoch.current, 'webFile.timeout'))
          } else {
            reject(new Error('上传超时'))
          }
        })
      }

      xhr.onerror = () => {
        finish(() => {
          if (!options.sessionEpoch.isCurrent(params.sessionEpoch)) {
            reject(new SessionEpochStaleError(params.sessionEpoch, options.sessionEpoch.current, 'webFile.error'))
          } else {
            reject(new Error('网络错误导致上传失败'))
          }
        })
      }

      xhr.onabort = () => {
        finish(() => {
          if (!options.sessionEpoch.isCurrent(params.sessionEpoch)) {
            reject(new SessionEpochStaleError(params.sessionEpoch, options.sessionEpoch.current, 'webFile.aborted'))
          } else {
            reject(createAbortError('上传已取消'))
          }
        })
      }

      xhr.send(formData)
    })
  }

  const uploadViaXhr = async <T>(params: {
    url: string
    file: PickedFile
    sessionEpoch: number
    signal?: AbortSignal
    onProgress?: (loaded: number, total: number) => void
  }): Promise<T> => {
    const capturedEpoch = params.sessionEpoch
    const originalSnapshot = options.getSessionSnapshot?.() ?? null

    try {
      return await sendXhrOnce<T>(params)
    } catch (error) {
      if (error instanceof SessionEpochStaleError) {
        throw error
      }
      if (!options.sessionEpoch.isCurrent(capturedEpoch)) {
        throw new SessionEpochStaleError(capturedEpoch, options.sessionEpoch.current, 'webFile.errorDiscarded')
      }
      if (params.signal?.aborted) {
        throw createAbortError('上传已取消')
      }

      if (error instanceof V2HttpError) {
        if (error.status === 401) {
          options.onUnauthorized?.(error, capturedEpoch)
          throw error
        }

        // PR #549：与 webHttpPort 同源的 403 CSRF_INVALID 单次校准重试守卫
        if (error.status === 403 && error.code === 'CSRF_INVALID' && options.refreshCsrfSession) {
          return await recoverCsrfAndRetry<T>({
            error,
            capturedEpoch,
            sessionEpoch: options.sessionEpoch,
            originalSnapshot,
            signal: params.signal,
            refreshCsrfSession: options.refreshCsrfSession,
            onCsrfRecoveryMismatch: options.onCsrfRecoveryMismatch,
            onUnauthorized: options.onUnauthorized,
            retryWithToken: (csrfToken) =>
              sendXhrOnce<T>({
                ...params,
                csrfTokenOverride: csrfToken
              }),
            contextPrefix: 'webFile',
            createAbortError: () => createAbortError('上传已取消')
          })
        }
      }

      throw error
    }
  }

  const sendPresignedPutOnce = (params: PresignedUploadParams): Promise<void> => {
    const webFile = params.file.webFile
    if (!webFile) {
      return Promise.reject(new Error('H5 上传缺少浏览器 File 对象'))
    }
    if (!options.sessionEpoch.isCurrent(params.sessionEpoch)) {
      return Promise.reject(
        new SessionEpochStaleError(params.sessionEpoch, options.sessionEpoch.current, 'webFile.beforePresignedPut')
      )
    }
    if (params.signal?.aborted) {
      return Promise.reject(createAbortError('上传已取消'))
    }

    return new Promise<void>((resolve, reject) => {
      const xhr = createXhr()
      const signal = options.sessionEpoch.createScopedSignal(params.sessionEpoch, params.signal)
      let settled = false

      const finish = (fn: () => void) => {
        if (settled) return
        settled = true
        cleanup()
        fn()
      }

      const abortTransfer = () => {
        try {
          xhr.abort()
        } catch {
          // ignore
        }
        finish(() => {
          if (!options.sessionEpoch.isCurrent(params.sessionEpoch)) {
            reject(
              new SessionEpochStaleError(params.sessionEpoch, options.sessionEpoch.current, 'webFile.presignedAborted')
            )
          } else {
            reject(createAbortError('上传已取消'))
          }
        })
      }

      const onEpochChange = () => {
        if (!options.sessionEpoch.isCurrent(params.sessionEpoch)) {
          abortTransfer()
        }
      }
      const unsub = options.sessionEpoch.onChange(onEpochChange)
      signal.addEventListener('abort', abortTransfer, { once: true })

      const cleanup = () => {
        unsub()
        signal.removeEventListener('abort', abortTransfer)
      }

      if (signal.aborted) {
        abortTransfer()
        return
      }

      // #624：直传 OSS 严禁凭证与任何站内请求头（withCredentials = false）
      xhr.open('PUT', params.uploadUrl, true)
      xhr.withCredentials = false
      try {
        xhr.timeout = uploadTimeoutMs
      } catch {
        // 部分测试桩 XHR 可能不支持设置 timeout
      }

      for (const [rawKey, rawVal] of Object.entries(params.uploadHeaders ?? {})) {
        const key = rawKey.trim()
        if (!key || FORBIDDEN_PRESIGNED_PUT_HEADERS.has(key.toLowerCase())) {
          continue
        }
        xhr.setRequestHeader(key, rawVal)
      }

      if (xhr.upload && params.onProgress) {
        xhr.upload.onprogress = (evt) => {
          if (settled || signal.aborted || !options.sessionEpoch.isCurrent(params.sessionEpoch)) {
            abortTransfer()
            return
          }
          if (evt.lengthComputable) {
            params.onProgress?.(evt.loaded, evt.total)
          }
        }
      }

      xhr.onload = () => {
        finish(() => {
          if (!options.sessionEpoch.isCurrent(params.sessionEpoch)) {
            reject(
              new SessionEpochStaleError(params.sessionEpoch, options.sessionEpoch.current, 'webFile.afterPresignedPut')
            )
            return
          }
          if (params.signal?.aborted) {
            reject(createAbortError('上传已取消'))
            return
          }
          if (xhr.status >= 200 && xhr.status < 300) {
            resolve()
            return
          }
          const respRequestId = xhr.getResponseHeader?.('x-request-id') || generateRequestId()
          reject(normalizeAttachmentHttpError(xhr.status, xhr.responseText || '', respRequestId))
        })
      }

      xhr.ontimeout = () => {
        finish(() => {
          if (!options.sessionEpoch.isCurrent(params.sessionEpoch)) {
            reject(new SessionEpochStaleError(params.sessionEpoch, options.sessionEpoch.current, 'webFile.timeout'))
          } else {
            reject(new Error('上传超时'))
          }
        })
      }

      xhr.onerror = () => {
        finish(() => {
          if (!options.sessionEpoch.isCurrent(params.sessionEpoch)) {
            reject(new SessionEpochStaleError(params.sessionEpoch, options.sessionEpoch.current, 'webFile.error'))
          } else {
            reject(new Error('网络错误导致上传失败'))
          }
        })
      }

      xhr.onabort = () => {
        finish(() => {
          if (!options.sessionEpoch.isCurrent(params.sessionEpoch)) {
            reject(new SessionEpochStaleError(params.sessionEpoch, options.sessionEpoch.current, 'webFile.aborted'))
          } else {
            reject(createAbortError('上传已取消'))
          }
        })
      }

      xhr.send(webFile)
    })
  }

  return {
    requiresLocalCacheBeforeOpen: false,

    async pickFiles(pickOptions): Promise<PickedFile[]> {
      if (typeof document === 'undefined') {
        return []
      }
      return await new Promise<PickedFile[]>((resolve, reject) => {
        const input = document.createElement('input')
        input.type = 'file'
        input.multiple = Boolean(pickOptions.multiple)
        input.style.display = 'none'
        if (pickOptions.accept === 'image') {
          input.accept = 'image/*'
        }

        let settled = false
        let focusFallbackTimer: ReturnType<typeof setTimeout> | null = null

        const cleanup = () => {
          if (focusFallbackTimer !== null) {
            clearTimeout(focusFallbackTimer)
            focusFallbackTimer = null
          }
          input.removeEventListener('change', onChange)
          input.removeEventListener('cancel', onCancel)
          if (typeof window !== 'undefined') {
            window.removeEventListener('focus', onWindowFocus)
          }
          unsubEpoch()
          try {
            input.value = ''
          } catch {
            // ignore
          }
          input.remove()
        }

        const finishResolve = (files: PickedFile[]) => {
          if (settled) return
          settled = true
          cleanup()
          resolve(files)
        }

        const finishReject = (err: Error) => {
          if (settled) return
          settled = true
          cleanup()
          reject(err)
        }

        const onCancel = () => {
          finishResolve([])
        }

        const onWindowFocus = () => {
          // 兼容未派发 cancel 事件的浏览器：窗口重获焦点后若短时间内无 change，视为取消并返回 []
          if (settled || focusFallbackTimer !== null) return
          focusFallbackTimer = setTimeout(() => {
            focusFallbackTimer = null
            if (!settled && (!input.files || input.files.length === 0)) {
              finishResolve([])
            }
          }, pickerCancelFallbackMs)
        }

        const onChange = () => {
          try {
            const picked = filesToPickedFiles(input.files ?? [], pickOptions.maxBytes)
            finishResolve(picked)
          } catch (err) {
            finishReject(err instanceof Error ? err : new Error(String(err)))
          }
        }

        const unsubEpoch = options.sessionEpoch.onChange(() => {
          finishResolve([])
        })

        input.addEventListener('change', onChange, { once: true })
        input.addEventListener('cancel', onCancel, { once: true })
        if (typeof window !== 'undefined') {
          window.addEventListener('focus', onWindowFocus)
        }
        if (document.body) {
          document.body.appendChild(input)
        }
        input.click()
      })
    },

    async uploadPresignedAttachment(params): Promise<void> {
      options.sessionEpoch.assertCurrent(params.sessionEpoch, 'webFile.uploadPresignedAttachment')
      if (params.signal?.aborted) {
        throw createAbortError('上传已取消')
      }
      if (params.file.byteSize < MIN_ATTACHMENT_BYTES) {
        throw new V2HttpError(400, 'INVALID_ARGUMENT', '空文件 (0 B) 不允许上传', generateRequestId())
      }
      if (params.file.byteSize > MAX_ATTACHMENT_BYTES) {
        throw new V2HttpError(413, 'ATTACHMENT_TOO_LARGE', '单附件超过 50 MiB 上限', generateRequestId())
      }
      await sendPresignedPutOnce(params)
    },

    async uploadAvatar(params): Promise<{ avatarUrl: string }> {
      options.sessionEpoch.assertCurrent(params.sessionEpoch, 'webFile.uploadAvatar')
      if (params.signal?.aborted) {
        throw createAbortError('上传已取消')
      }
      if (params.file.byteSize < MIN_ATTACHMENT_BYTES) {
        throw new V2HttpError(400, 'INVALID_ARGUMENT', '空文件 (0 B) 不允许上传', generateRequestId())
      }
      if (params.file.byteSize > MAX_AVATAR_BYTES) {
        throw new V2HttpError(413, 'ATTACHMENT_TOO_LARGE', '头像超过 2 MiB 上限', generateRequestId())
      }
      return await uploadViaXhr<{ avatarUrl: string }>({
        url: resolveV2ApiUrl(apiBaseUrl, '/api/v2/assets/avatars'),
        file: params.file,
        sessionEpoch: params.sessionEpoch,
        signal: params.signal
      })
    },

    async resolveAttachmentPreviewUrl(params): Promise<AttachmentPreviewResult> {
      const resolved = await resolveAttachmentPreviewEntry(params)
      return { url: resolved.url, localCached: resolved.localCached }
    },

    async readAttachmentText(params): Promise<string> {
      options.sessionEpoch.assertCurrent(params.sessionEpoch, 'webFile.readAttachmentText')
      if (params.signal?.aborted) {
        throw createAbortError('加载已取消')
      }

      const contentUrl = resolveV2ApiUrl(
        apiBaseUrl,
        `/api/v2/attachments/${encodeURIComponent(params.attachmentId)}/content`
      )
      const scopedSignal = options.sessionEpoch.createScopedSignal(params.sessionEpoch, params.signal)

      // #625：严禁写 IDB、严禁创建 ObjectURL、严禁附加非 CORS-safelisted 请求头，确保跨源 302 到 OSS 零预检
      let resp: Response
      try {
        resp = await fetchFn(contentUrl, {
          method: 'GET',
          credentials: 'same-origin',
          cache: 'no-store',
          signal: scopedSignal
        })
      } catch (error) {
        if (!options.sessionEpoch.isCurrent(params.sessionEpoch)) {
          throw new SessionEpochStaleError(
            params.sessionEpoch,
            options.sessionEpoch.current,
            'webFile.readAttachmentTextAborted'
          )
        }
        if (params.signal?.aborted) {
          throw createAbortError('加载已取消')
        }
        throw error
      }

      options.sessionEpoch.assertCurrent(params.sessionEpoch, 'webFile.readAttachmentText.afterFetch')
      if (params.signal?.aborted) {
        void resp.body?.cancel?.().catch(() => {})
        throw createAbortError('加载已取消')
      }

      if (resp.status >= 400) {
        const errText = await raceWithSignal(resp.text(), scopedSignal, params.sessionEpoch, '加载已取消', () => {
          void resp.body?.cancel?.().catch(() => {})
        })
        options.sessionEpoch.assertCurrent(params.sessionEpoch, 'webFile.readAttachmentText.afterErrorBody')
        if (params.signal?.aborted) {
          throw createAbortError('加载已取消')
        }
        const httpErr = normalizeAttachmentHttpError(
          resp.status,
          errText,
          resp.headers.get('x-request-id') || generateRequestId()
        )
        if (resp.status === 401) {
          options.onUnauthorized?.(httpErr, params.sessionEpoch)
        }
        throw httpErr
      }

      let text: string
      try {
        text = await raceWithSignal(resp.text(), scopedSignal, params.sessionEpoch, '加载已取消', () => {
          void resp.body?.cancel?.().catch(() => {})
        })
      } catch (error) {
        if (!options.sessionEpoch.isCurrent(params.sessionEpoch)) {
          throw new SessionEpochStaleError(
            params.sessionEpoch,
            options.sessionEpoch.current,
            'webFile.readAttachmentTextDecodeAborted'
          )
        }
        if (params.signal?.aborted) {
          throw createAbortError('加载已取消')
        }
        throw error
      }

      options.sessionEpoch.assertCurrent(params.sessionEpoch, 'webFile.readAttachmentText.afterText')
      if (params.signal?.aborted) {
        throw createAbortError('加载已取消')
      }
      return text
    },

    async openOrSaveAttachment(attachmentId: string, sessionEpoch: number, signal?: AbortSignal): Promise<void> {
      options.sessionEpoch.assertCurrent(sessionEpoch, 'webFile.openOrSaveAttachment')
      if (signal?.aborted) {
        throw createAbortError('下载已取消')
      }

      const contentPath = `/api/v2/attachments/${encodeURIComponent(attachmentId)}/content`
      const headUrl = resolveV2ApiUrl(apiBaseUrl, contentPath)
      const scopedSignal = options.sessionEpoch.createScopedSignal(sessionEpoch, signal)

      // #624：所有 FILE 严禁自动拉取/进 IDB/调用 response.blob()；先发同源 HEAD 预检再触发原生浏览器下载
      let resp: Response
      try {
        resp = await fetchFn(headUrl, {
          method: 'HEAD',
          credentials: 'same-origin',
          cache: 'no-store',
          signal: scopedSignal
        })
      } catch (error) {
        if (!options.sessionEpoch.isCurrent(sessionEpoch)) {
          throw new SessionEpochStaleError(sessionEpoch, options.sessionEpoch.current, 'webFile.headAborted')
        }
        if (signal?.aborted) {
          throw createAbortError('下载已取消')
        }
        throw error
      }

      options.sessionEpoch.assertCurrent(sessionEpoch, 'webFile.openOrSaveAttachment.afterHead')
      if (signal?.aborted) {
        throw createAbortError('下载已取消')
      }

      if (resp.status >= 400) {
        const httpErr = normalizeAttachmentHttpError(
          resp.status,
          '',
          resp.headers.get('x-request-id') || generateRequestId()
        )
        if (resp.status === 401) {
          options.onUnauthorized?.(httpErr, sessionEpoch)
        }
        throw httpErr
      }

      options.sessionEpoch.assertCurrent(sessionEpoch, 'webFile.openOrSaveAttachment.beforeClick')
      if (signal?.aborted || typeof document === 'undefined') return
      const downloadUrl = resolveV2ApiUrl(apiBaseUrl, `${contentPath}?disposition=attachment`)
      const anchor = document.createElement('a')
      anchor.href = downloadUrl
      anchor.rel = 'noopener'
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
    },

    retainObjectUrl(url: string): void {
      options.objectUrlRegistry.retain(url)
    },

    releaseObjectUrl(url: string): void {
      options.objectUrlRegistry.release(url)
      if (!options.objectUrlRegistry.has(url)) {
        removeResolvedPreviewByUrl(url)
      }
    },

    revokeAllObjectUrls(): void {
      resolvedPreviews.clear()
      options.objectUrlRegistry.revokeAll()
    }
  }
}
