import { DEFAULT_V2_API_PATH, resolveV2ApiUrl } from '@/v2/config/deployment'
import {
  type AttachmentPreviewResult,
  type FilePort,
  MAX_ATTACHMENT_BYTES,
  MAX_AVATAR_BYTES,
  MIN_ATTACHMENT_BYTES,
  type PickedFile,
  type UploadedAttachment
} from '@/v2/platform/contracts/file'
import { canRetryAfterCsrfRefresh, SessionEpochStaleError, V2HttpError } from '@/v2/platform/contracts/http'
import { generateRequestId, parseV2ErrorBody } from '@/v2/platform/native/tauriInvoke'
import type { SessionEpochController } from '@/v2/platform/sessionEpoch'
import type { ManagedObjectUrlRegistry } from '@/v2/platform/web/objectUrlRegistry'
import type { CsrfSessionSnapshot } from '@/v2/platform/web/webHttpPort'
import type { WebStoragePort } from '@/v2/platform/web/webStoragePort'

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

export function filesToPickedFiles(files: FileList | File[], maxBytes: number = MAX_ATTACHMENT_BYTES): PickedFile[] {
  const list = Array.from(files)
  const picked: PickedFile[] = []
  for (const f of list) {
    if (f.size < MIN_ATTACHMENT_BYTES) {
      throw new V2HttpError(400, 'INVALID_ARGUMENT', '空文件 (0 B) 不允许上传', generateRequestId())
    }
    if (f.size > maxBytes) {
      throw new V2HttpError(
        413,
        'ATTACHMENT_TOO_LARGE',
        `文件大小超出限制 (${f.size} > ${maxBytes})`,
        generateRequestId()
      )
    }
    picked.push({
      id: generateRequestId(),
      name: f.name || 'attachment.bin',
      mimeType: f.type || 'application/octet-stream',
      byteSize: f.size,
      webFile: f
    })
  }
  return picked
}

function normalizeDownloadHttpError(status: number, text: string, requestId: string): V2HttpError {
  const parsed = parseV2ErrorBody(status, text, requestId)
  if (!parsed.code.startsWith('HTTP_')) {
    return parsed
  }
  if (status === 410) {
    return new V2HttpError(410, 'ATTACHMENT_EXPIRED', '附件已过期（超过 72 小时）', requestId)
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
            reject(parseV2ErrorBody(xhr.status, xhr.responseText || '', respRequestId))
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
          if (!originalSnapshot) {
            await options.onCsrfRecoveryMismatch?.('expired', capturedEpoch)
            throw error
          }
          const refreshSignal = options.sessionEpoch.createScopedSignal(capturedEpoch, params.signal)
          let refreshed: CsrfSessionSnapshot | null = null
          try {
            refreshed = await options.refreshCsrfSession(capturedEpoch, refreshSignal)
          } catch (refreshErr) {
            if (!options.sessionEpoch.isCurrent(capturedEpoch) || refreshErr instanceof SessionEpochStaleError) {
              throw new SessionEpochStaleError(capturedEpoch, options.sessionEpoch.current, 'webFile.csrfRefreshStale')
            }
            if (params.signal?.aborted) {
              throw createAbortError('上传已取消')
            }
            if (refreshErr instanceof V2HttpError && refreshErr.status === 401) {
              options.onUnauthorized?.(refreshErr, capturedEpoch)
              await options.onCsrfRecoveryMismatch?.('expired', capturedEpoch)
              throw refreshErr
            }
            throw refreshErr
          }

          if (!options.sessionEpoch.isCurrent(capturedEpoch)) {
            throw new SessionEpochStaleError(capturedEpoch, options.sessionEpoch.current, 'webFile.csrfAfterRefresh')
          }
          if (params.signal?.aborted) {
            throw createAbortError('上传已取消')
          }

          const allowed = canRetryAfterCsrfRefresh({
            originalAccountId: originalSnapshot.accountId,
            originalSessionId: originalSnapshot.sessionId,
            capturedEpoch,
            currentEpoch: options.sessionEpoch.current,
            refreshedAccountId: refreshed?.accountId,
            refreshedSessionId: refreshed?.sessionId,
            refreshedCsrfToken: refreshed?.csrfToken
          })

          if (!allowed || !refreshed?.csrfToken) {
            await options.onCsrfRecoveryMismatch?.(refreshed ? 'mismatch' : 'expired', capturedEpoch)
            throw error
          }

          try {
            return await sendXhrOnce<T>({
              ...params,
              csrfTokenOverride: refreshed.csrfToken
            })
          } catch (retryErr) {
            if (
              retryErr instanceof V2HttpError &&
              retryErr.status === 401 &&
              options.sessionEpoch.isCurrent(capturedEpoch)
            ) {
              options.onUnauthorized?.(retryErr, capturedEpoch)
            }
            throw retryErr
          }
        }
      }

      throw error
    }
  }

  return {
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

    async uploadRoomAttachment(params): Promise<UploadedAttachment> {
      options.sessionEpoch.assertCurrent(params.sessionEpoch, 'webFile.uploadRoomAttachment')
      if (params.signal?.aborted) {
        throw createAbortError('上传已取消')
      }
      if (params.file.byteSize < MIN_ATTACHMENT_BYTES) {
        throw new V2HttpError(400, 'INVALID_ARGUMENT', '空文件 (0 B) 不允许上传', generateRequestId())
      }
      if (params.file.byteSize > MAX_ATTACHMENT_BYTES) {
        throw new V2HttpError(413, 'ATTACHMENT_TOO_LARGE', '单附件超过 50 MiB 上限', generateRequestId())
      }
      return await uploadViaXhr<UploadedAttachment>({
        url: resolveV2ApiUrl(apiBaseUrl, `/api/v2/rooms/${encodeURIComponent(params.roomId)}/attachments`),
        file: params.file,
        sessionEpoch: params.sessionEpoch,
        signal: params.signal,
        onProgress: params.onProgress
      })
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
      options.sessionEpoch.assertCurrent(params.sessionEpoch, 'webFile.resolveAttachmentPreviewUrl')
      if (params.signal?.aborted) {
        throw createAbortError('下载已取消')
      }

      const cached = await options.storage.getBlob(params.attachmentId, params.sessionEpoch)
      options.sessionEpoch.assertCurrent(params.sessionEpoch, 'webFile.resolveAttachmentPreviewUrl.afterCache')
      if (params.signal?.aborted) {
        throw createAbortError('下载已取消')
      }
      if (cached) {
        const url = options.objectUrlRegistry.create(cached.blob, params.sessionEpoch)
        return { url, localCached: true }
      }

      const requestId = generateRequestId()
      const signal = options.sessionEpoch.createScopedSignal(params.sessionEpoch, params.signal)
      let resp: Response
      try {
        resp = await fetchFn(
          resolveV2ApiUrl(apiBaseUrl, `/api/v2/attachments/${encodeURIComponent(params.attachmentId)}/content`),
          {
            method: 'GET',
            credentials: 'include',
            cache: 'no-store',
            headers: { 'X-Request-Id': requestId },
            signal
          }
        )
      } catch (error) {
        if (!options.sessionEpoch.isCurrent(params.sessionEpoch)) {
          throw new SessionEpochStaleError(params.sessionEpoch, options.sessionEpoch.current, 'webFile.downloadAborted')
        }
        if (params.signal?.aborted) {
          throw createAbortError('下载已取消')
        }
        throw error
      }

      options.sessionEpoch.assertCurrent(params.sessionEpoch, 'webFile.resolveAttachmentPreviewUrl.afterFetch')
      if (params.signal?.aborted) {
        throw createAbortError('下载已取消')
      }

      if (resp.status >= 400) {
        const text = await resp.text()
        options.sessionEpoch.assertCurrent(params.sessionEpoch, 'webFile.resolveAttachmentPreviewUrl.afterErrorBody')
        const httpErr = normalizeDownloadHttpError(resp.status, text, resp.headers.get('x-request-id') || requestId)
        if (resp.status === 401) {
          options.onUnauthorized?.(httpErr, params.sessionEpoch)
        }
        throw httpErr
      }

      let blob: Blob
      try {
        blob = await resp.blob()
      } catch (error) {
        if (!options.sessionEpoch.isCurrent(params.sessionEpoch)) {
          throw new SessionEpochStaleError(params.sessionEpoch, options.sessionEpoch.current, 'webFile.blobAborted')
        }
        if (params.signal?.aborted) {
          throw createAbortError('下载已取消')
        }
        throw error
      }
      options.sessionEpoch.assertCurrent(params.sessionEpoch, 'webFile.resolveAttachmentPreviewUrl.afterBlob')
      if (params.signal?.aborted) {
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
      if (params.signal?.aborted) {
        throw createAbortError('下载已取消')
      }

      await options.storage.upsertAttachmentMeta(
        {
          attachmentId: params.attachmentId,
          roomId: params.roomId,
          fileName: params.fileName,
          contentType: params.contentType || blob.type || 'application/octet-stream',
          byteSize: blob.size,
          sha256: params.expectedSha256 ?? null,
          localPathOrKey: putResult.cached ? params.attachmentId : null,
          cachedLocally: putResult.cached,
          expiresAt: params.expiresAt ?? null,
          downloadedAt: Date.now()
        },
        params.sessionEpoch
      )
      options.sessionEpoch.assertCurrent(params.sessionEpoch, 'webFile.resolveAttachmentPreviewUrl.afterMeta')
      if (params.signal?.aborted) {
        throw createAbortError('下载已取消')
      }

      const url = options.objectUrlRegistry.create(blob, params.sessionEpoch)
      return { url, localCached: putResult.cached }
    },

    async openOrSaveAttachment(attachmentId: string, sessionEpoch: number, signal?: AbortSignal): Promise<void> {
      options.sessionEpoch.assertCurrent(sessionEpoch, 'webFile.openOrSaveAttachment')
      if (signal?.aborted) {
        throw createAbortError('下载已取消')
      }
      const meta = await options.storage.getAttachmentMeta(attachmentId, sessionEpoch)
      const preview = await this.resolveAttachmentPreviewUrl({
        attachmentId,
        roomId: meta?.roomId ?? '',
        fileName: meta?.fileName ?? attachmentId,
        contentType: meta?.contentType ?? 'application/octet-stream',
        sessionEpoch,
        signal
      })
      options.sessionEpoch.assertCurrent(sessionEpoch, 'webFile.openOrSaveAttachment.beforeClick')
      if (signal?.aborted || typeof document === 'undefined') return
      const anchor = document.createElement('a')
      anchor.href = preview.url
      anchor.download = meta?.fileName ?? attachmentId
      anchor.rel = 'noopener'
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
    },

    revokeAllObjectUrls(): void {
      options.objectUrlRegistry.revokeAll()
    }
  }
}
