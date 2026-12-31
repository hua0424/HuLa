import { convertFileSrc } from '@tauri-apps/api/core'
import { open as openFileDialog } from '@tauri-apps/plugin-dialog'
import { copyFile, stat, writeFile } from '@tauri-apps/plugin-fs'
import { resolveV2ApiUrl } from '@/config/deployment'
import {
  type AttachmentPreviewResult,
  type FilePort,
  MAX_ATTACHMENT_BYTES,
  MAX_AVATAR_BYTES,
  MIN_ATTACHMENT_BYTES,
  type PickedFile
} from '@/platform/contracts/file'
import { SessionEpochStaleError, V2HttpError } from '@/platform/contracts/http'
import type { StoragePort } from '@/platform/contracts/storage'
import { defaultNativeBridge, type NativeBridge, normalizeNativeError } from '@/platform/native/tauriInvoke'
import type { PlatformContext } from '@/platform/runtime'
import type { SessionEpochController } from '@/platform/sessionEpoch'
import { generateRequestId, parseV2ErrorBody } from '@/platform/shared/httpUtils'

interface NativeUploadOutput {
  status: number
  requestId: string
  bodyText: string
  localSha256: string
  byteSize: number
}

interface NativePresignedPutOutput {
  status: number
  requestId: string
  bodyText: string
  byteSize: number
}

interface NativeDownloadOutput {
  status: number
  requestId: string
  localPath: string | null
  relPath: string | null
  byteSize: number
  errorBody: string | null
}

interface NativeUploadProgressEvent {
  uploadId: string
  sessionEpoch: number
  loaded: number
  total: number
}

export interface TauriFsAdapter {
  stat: typeof stat
  copyFile: typeof copyFile
  writeFile: typeof writeFile
}

export interface CreateTauriFilePortOptions {
  apiBaseUrl: string | (() => string)
  runtime: PlatformContext
  sessionEpoch: SessionEpochController
  storage: StoragePort
  bridge?: NativeBridge
  fetchImpl?: typeof fetch
  fs?: TauriFsAdapter
}

function guessMimeFromName(fileName: string): string {
  const lower = fileName.toLowerCase()
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.gif')) return 'image/gif'
  if (lower.endsWith('.pdf')) return 'application/pdf'
  if (lower.endsWith('.md')) return 'text/markdown'
  if (lower.endsWith('.txt') || lower.endsWith('.log')) return 'text/plain'
  if (lower.endsWith('.json')) return 'application/json'
  if (lower.endsWith('.csv')) return 'text/csv'
  return 'application/octet-stream'
}

function extractFileName(pathOrUri: string): string {
  const isUri = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(pathOrUri)
  const cleaned = pathOrUri.replace(/\\/g, '/').replace(/\/+$/, '')
  const rawLast = cleaned.split('/').pop() || 'attachment.bin'
  if (!isUri) {
    return rawLast || 'attachment.bin'
  }
  const withoutQuery = rawLast.split('?')[0] || 'attachment.bin'
  try {
    return decodeURIComponent(withoutQuery) || 'attachment.bin'
  } catch {
    return withoutQuery
  }
}

export function createTauriFilePort(options: CreateTauriFilePortOptions): FilePort {
  const bridge = options.bridge ?? defaultNativeBridge
  const fetchFn: typeof fetch = options.fetchImpl ?? ((...args) => globalThis.fetch(...args))
  const resolveBase = () => (typeof options.apiBaseUrl === 'function' ? options.apiBaseUrl() : options.apiBaseUrl)
  const statPath = (path: string) => (options.fs ? options.fs.stat(path) : stat(path))
  const copyNativeFile = (fromPath: string, toPath: string) =>
    options.fs ? options.fs.copyFile(fromPath, toPath) : copyFile(fromPath, toPath)
  const writeNativeFile = (path: string, data: Uint8Array) =>
    options.fs ? options.fs.writeFile(path, data) : writeFile(path, data)

  const createAbortError = (message = '传输已取消'): Error => {
    if (typeof DOMException !== 'undefined') {
      return new DOMException(message, 'AbortError')
    }
    const err = new Error(message)
    err.name = 'AbortError'
    return err
  }

  const inspectNativePaths = async (rawPaths: string[], maxBytes: number): Promise<PickedFile[]> => {
    const results: PickedFile[] = []
    for (const rawPath of rawPaths) {
      if (typeof rawPath !== 'string' || !rawPath.trim()) {
        throw new V2HttpError(400, 'INVALID_ARGUMENT', '无效的文件路径，无法添加附件', generateRequestId())
      }
      const name = extractFileName(rawPath)
      let info: Awaited<ReturnType<typeof stat>>
      try {
        info = await statPath(rawPath)
      } catch {
        throw new V2HttpError(
          400,
          'INVALID_ARGUMENT',
          `无法读取文件「${name}」（文件不存在或无访问权限）`,
          generateRequestId()
        )
      }
      if (info.isDirectory) {
        throw new V2HttpError(
          400,
          'INVALID_ARGUMENT',
          `暂不支持发送文件夹「${name}」，请选择常规文件`,
          generateRequestId()
        )
      }
      if (info.isFile === false) {
        throw new V2HttpError(400, 'INVALID_ARGUMENT', `「${name}」不是有效的常规文件，无法上传`, generateRequestId())
      }
      const byteSize = info.size ?? 0
      if (byteSize < MIN_ATTACHMENT_BYTES) {
        throw new V2HttpError(400, 'INVALID_ARGUMENT', '空文件 (0 B) 不允许上传', generateRequestId())
      }
      if (byteSize > maxBytes) {
        throw new V2HttpError(
          413,
          'ATTACHMENT_TOO_LARGE',
          `文件大小超出限制 (${byteSize} > ${maxBytes})`,
          generateRequestId()
        )
      }
      results.push({
        id: generateRequestId(),
        name,
        mimeType: guessMimeFromName(name),
        byteSize,
        nativePath: rawPath
      })
    }
    return results
  }

  const stageUploadSourceIfNeeded = async (
    file: PickedFile,
    epoch: number,
    maxBytes: number,
    signal?: AbortSignal
  ): Promise<{ uploadPath: string; cleanupTmpPath: string | null }> => {
    const rawPath = file.nativePath
    if (rawPath) {
      if (!options.runtime.isAndroid || !rawPath.startsWith('content://')) {
        return { uploadPath: rawPath, cleanupTmpPath: null }
      }
      // Android content:// URI 需先经 tauri-plugin-fs 流式复制到当前账号 tmp/（.part 后缀便于启动清扫），再交 Rust 流式上传
      const tmpPath = await bridge.invoke<string>('v2_prepare_tmp_file_path', {
        fileName: file.name,
        sessionEpoch: epoch
      })
      try {
        await copyNativeFile(rawPath, tmpPath)
      } catch (error) {
        await bridge.invoke('v2_cleanup_tmp_file', { tmpPath, sessionEpoch: epoch }).catch(() => {})
        throw error
      }
      return { uploadPath: tmpPath, cleanupTmpPath: tmpPath }
    }

    if (file.webFile) {
      // 剪贴板粘贴位图等内存 File 仅在实际发送时落入当前账号隔离 tmp/（.part），finally 中立即清理
      options.sessionEpoch.assertCurrent(epoch, 'tauriFile.stageWebFile.beforeRead')
      if (signal?.aborted) {
        throw createAbortError('上传已取消')
      }
      const bytes = new Uint8Array(await file.webFile.arrayBuffer())
      if (bytes.byteLength < MIN_ATTACHMENT_BYTES) {
        throw new V2HttpError(400, 'INVALID_ARGUMENT', '空文件 (0 B) 不允许上传', generateRequestId())
      }
      if (bytes.byteLength > maxBytes) {
        throw new V2HttpError(
          413,
          'ATTACHMENT_TOO_LARGE',
          maxBytes === MAX_AVATAR_BYTES ? '头像超过 2 MiB 上限' : '单附件超过 50 MiB 上限',
          generateRequestId()
        )
      }
      options.sessionEpoch.assertCurrent(epoch, 'tauriFile.stageWebFile.beforePrepare')
      if (signal?.aborted) {
        throw createAbortError('上传已取消')
      }
      const tmpPath = await bridge.invoke<string>('v2_prepare_tmp_file_path', {
        fileName: file.name,
        sessionEpoch: epoch
      })
      try {
        options.sessionEpoch.assertCurrent(epoch, 'tauriFile.stageWebFile.beforeWrite')
        if (signal?.aborted) {
          throw createAbortError('上传已取消')
        }
        await writeNativeFile(tmpPath, bytes)
      } catch (error) {
        await bridge.invoke('v2_cleanup_tmp_file', { tmpPath, sessionEpoch: epoch }).catch(() => {})
        throw error
      }
      return { uploadPath: tmpPath, cleanupTmpPath: tmpPath }
    }

    throw new Error('原生端缺少本地文件路径')
  }

  return {
    requiresLocalCacheBeforeOpen: true,

    async pickFiles(pickOptions): Promise<PickedFile[]> {
      if (options.runtime.isIos) {
        if (pickOptions.accept === 'image') {
          const res = await bridge.invoke<{ paths?: string[] }>('plugin:hula|pick_images', {
            multiple: Boolean(pickOptions.multiple)
          })
          const rawPaths = Array.isArray(res?.paths) ? res.paths : []
          if (rawPaths.length === 0) return []
          return await inspectNativePaths(rawPaths, pickOptions.maxBytes)
        }

        // iOS 通用选文件绕开 tauri-plugin-dialog@2.4.2 kUTTagClassMIMEType bug，不传 filters
        const selected = await openFileDialog({
          multiple: Boolean(pickOptions.multiple),
          directory: false
        })
        if (!selected) return []
        const rawPaths = Array.isArray(selected) ? selected : [selected]
        return await inspectNativePaths(rawPaths, pickOptions.maxBytes)
      }

      const selected = await openFileDialog({
        multiple: Boolean(pickOptions.multiple),
        directory: false,
        filters:
          pickOptions.accept === 'image'
            ? [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }]
            : undefined
      })

      if (!selected) return []
      const rawPaths = Array.isArray(selected) ? selected : [selected]
      return await inspectNativePaths(rawPaths, pickOptions.maxBytes)
    },

    async resolveNativePaths(paths, resolveOptions): Promise<PickedFile[]> {
      if (!paths || paths.length === 0) return []
      return await inspectNativePaths(paths, resolveOptions?.maxBytes ?? MAX_ATTACHMENT_BYTES)
    },

    async uploadPresignedAttachment(params): Promise<void> {
      options.sessionEpoch.assertCurrent(params.sessionEpoch, 'tauriFile.uploadPresignedAttachment')
      if (params.signal?.aborted) {
        throw createAbortError('上传已取消')
      }
      if (params.file.byteSize < 1) {
        throw new V2HttpError(400, 'INVALID_ARGUMENT', '空文件 (0 B) 不允许上传', generateRequestId())
      }
      if (params.file.byteSize > MAX_ATTACHMENT_BYTES) {
        throw new V2HttpError(413, 'ATTACHMENT_TOO_LARGE', '单附件超过 50 MiB 上限', generateRequestId())
      }

      const uploadId = generateRequestId()
      const onAbort = () => {
        void bridge.invoke('v2_cancel_transfer', { transferId: uploadId }).catch(() => {})
      }
      params.signal?.addEventListener('abort', onAbort, { once: true })
      let cleanupTmpPath: string | null = null
      let unlisten: (() => void) | null = null
      try {
        const staged = await stageUploadSourceIfNeeded(
          params.file,
          params.sessionEpoch,
          MAX_ATTACHMENT_BYTES,
          params.signal
        )
        cleanupTmpPath = staged.cleanupTmpPath
        options.sessionEpoch.assertCurrent(params.sessionEpoch, 'tauriFile.uploadPresignedAttachment.afterStage')
        if (params.signal?.aborted) {
          throw createAbortError('上传已取消')
        }

        if (params.onProgress) {
          unlisten = await bridge.listen<NativeUploadProgressEvent>('v2-upload-progress', ({ payload }) => {
            if (
              !params.signal?.aborted &&
              payload.uploadId === uploadId &&
              payload.sessionEpoch === params.sessionEpoch &&
              options.sessionEpoch.isCurrent(params.sessionEpoch)
            ) {
              params.onProgress?.(payload.loaded, payload.total)
            }
          })
        }
        options.sessionEpoch.assertCurrent(params.sessionEpoch, 'tauriFile.uploadPresignedAttachment.afterListen')
        if (params.signal?.aborted) {
          throw createAbortError('上传已取消')
        }

        const out = await bridge.invoke<NativePresignedPutOutput>('v2_upload_presigned_put', {
          input: {
            uploadId,
            uploadUrl: params.uploadUrl,
            uploadHeaders: params.uploadHeaders,
            filePath: staged.uploadPath,
            sessionEpoch: params.sessionEpoch
          }
        })
        options.sessionEpoch.assertCurrent(params.sessionEpoch, 'tauriFile.uploadPresignedAttachment.afterUpload')
        if (params.signal?.aborted) {
          throw createAbortError('上传已取消')
        }
        if (out.status >= 400) {
          throw parseV2ErrorBody(out.status, out.bodyText, out.requestId)
        }
      } catch (error) {
        if (error instanceof SessionEpochStaleError) {
          throw error
        }
        options.sessionEpoch.assertCurrent(params.sessionEpoch, 'tauriFile.uploadPresignedAttachment.onError')
        if (params.signal?.aborted) {
          throw createAbortError('上传已取消')
        }
        throw normalizeNativeError(error, params.sessionEpoch, options.sessionEpoch.current)
      } finally {
        params.signal?.removeEventListener('abort', onAbort)
        unlisten?.()
        if (cleanupTmpPath) {
          await bridge
            .invoke('v2_cleanup_tmp_file', { tmpPath: cleanupTmpPath, sessionEpoch: params.sessionEpoch })
            .catch(() => {})
        }
      }
    },

    async uploadAvatar(params): Promise<{ avatarUrl: string }> {
      options.sessionEpoch.assertCurrent(params.sessionEpoch, 'tauriFile.uploadAvatar')
      if (params.signal?.aborted) {
        throw createAbortError('上传已取消')
      }
      if (params.file.byteSize < 1) {
        throw new V2HttpError(400, 'INVALID_ARGUMENT', '空文件 (0 B) 不允许上传', generateRequestId())
      }
      if (params.file.byteSize > MAX_AVATAR_BYTES) {
        throw new V2HttpError(413, 'ATTACHMENT_TOO_LARGE', '头像超过 2 MiB 上限', generateRequestId())
      }

      const uploadId = generateRequestId()
      const onAbort = () => {
        void bridge.invoke('v2_cancel_transfer', { transferId: uploadId }).catch(() => {})
      }
      params.signal?.addEventListener('abort', onAbort, { once: true })
      let cleanupTmpPath: string | null = null
      try {
        const staged = await stageUploadSourceIfNeeded(
          params.file,
          params.sessionEpoch,
          MAX_AVATAR_BYTES,
          params.signal
        )
        cleanupTmpPath = staged.cleanupTmpPath
        options.sessionEpoch.assertCurrent(params.sessionEpoch, 'tauriFile.uploadAvatar.afterStage')
        if (params.signal?.aborted) {
          throw createAbortError('上传已取消')
        }
        const out = await bridge.invoke<NativeUploadOutput>('v2_upload_multipart', {
          input: {
            uploadId,
            url: resolveV2ApiUrl(resolveBase(), '/api/v2/assets/avatars'),
            filePath: staged.uploadPath,
            fileName: params.file.name,
            contentType: params.file.mimeType || 'image/png',
            fieldName: 'file',
            isAvatar: true,
            sessionEpoch: params.sessionEpoch
          }
        })
        options.sessionEpoch.assertCurrent(params.sessionEpoch, 'tauriFile.uploadAvatar.afterUpload')
        if (params.signal?.aborted) {
          throw createAbortError('上传已取消')
        }
        if (out.status >= 400) {
          throw parseV2ErrorBody(out.status, out.bodyText, out.requestId)
        }
        return JSON.parse(out.bodyText) as { avatarUrl: string }
      } catch (error) {
        if (error instanceof SessionEpochStaleError) {
          throw error
        }
        options.sessionEpoch.assertCurrent(params.sessionEpoch, 'tauriFile.uploadAvatar.onError')
        if (params.signal?.aborted) {
          throw createAbortError('上传已取消')
        }
        throw normalizeNativeError(error, params.sessionEpoch, options.sessionEpoch.current)
      } finally {
        params.signal?.removeEventListener('abort', onAbort)
        if (cleanupTmpPath) {
          await bridge
            .invoke('v2_cleanup_tmp_file', { tmpPath: cleanupTmpPath, sessionEpoch: params.sessionEpoch })
            .catch(() => {})
        }
      }
    },

    async resolveAttachmentPreviewUrl(params): Promise<AttachmentPreviewResult> {
      options.sessionEpoch.assertCurrent(params.sessionEpoch, 'tauriFile.resolveAttachmentPreviewUrl')
      if (params.signal?.aborted) {
        throw createAbortError('下载已取消')
      }
      const transferId = generateRequestId()
      const onAbort = () => {
        void bridge.invoke('v2_cancel_transfer', { transferId }).catch(() => {})
      }
      params.signal?.addEventListener('abort', onAbort, { once: true })
      try {
        const out = await bridge.invoke<NativeDownloadOutput>('v2_download_attachment', {
          input: {
            url: resolveV2ApiUrl(
              resolveBase(),
              `/api/v2/attachments/${encodeURIComponent(params.attachmentId)}/content`
            ),
            attachmentId: params.attachmentId,
            roomId: params.roomId,
            fileName: params.fileName,
            contentType: params.contentType,
            expiresAt: params.expiresAt ?? null,
            transferId,
            sessionEpoch: params.sessionEpoch
          }
        })
        options.sessionEpoch.assertCurrent(params.sessionEpoch, 'tauriFile.resolveAttachmentPreviewUrl.afterDownload')
        if (params.signal?.aborted) {
          throw createAbortError('下载已取消')
        }
        if (out.status >= 400 || !out.localPath) {
          throw parseV2ErrorBody(out.status, out.errorBody ?? '', out.requestId)
        }
        return {
          url: convertFileSrc(out.localPath),
          localCached: true
        }
      } catch (error) {
        if (error instanceof SessionEpochStaleError) {
          throw error
        }
        options.sessionEpoch.assertCurrent(params.sessionEpoch, 'tauriFile.resolveAttachmentPreviewUrl.onError')
        if (params.signal?.aborted) {
          throw createAbortError('下载已取消')
        }
        throw normalizeNativeError(error, params.sessionEpoch, options.sessionEpoch.current)
      } finally {
        params.signal?.removeEventListener('abort', onAbort)
      }
    },

    async readAttachmentText(params): Promise<string> {
      options.sessionEpoch.assertCurrent(params.sessionEpoch, 'tauriFile.readAttachmentText')
      if (params.signal?.aborted) {
        throw createAbortError('加载已取消')
      }
      const transferId = generateRequestId()
      const onAbort = () => {
        void bridge.invoke('v2_cancel_transfer', { transferId }).catch(() => {})
      }
      params.signal?.addEventListener('abort', onAbort, { once: true })
      try {
        // #625：零 Rust 变更，复用既有 v2_download_attachment 落盘后通过 asset:// 读取 UTF-8 全文
        const out = await bridge.invoke<NativeDownloadOutput>('v2_download_attachment', {
          input: {
            url: resolveV2ApiUrl(
              resolveBase(),
              `/api/v2/attachments/${encodeURIComponent(params.attachmentId)}/content`
            ),
            attachmentId: params.attachmentId,
            roomId: params.roomId,
            fileName: params.fileName,
            contentType: params.contentType,
            expiresAt: params.expiresAt ?? null,
            transferId,
            sessionEpoch: params.sessionEpoch
          }
        })
        options.sessionEpoch.assertCurrent(params.sessionEpoch, 'tauriFile.readAttachmentText.afterDownload')
        if (params.signal?.aborted) {
          throw createAbortError('加载已取消')
        }
        if (out.status >= 400 || !out.localPath) {
          throw parseV2ErrorBody(out.status, out.errorBody ?? '', out.requestId)
        }
        const scopedSignal = options.sessionEpoch.createScopedSignal(params.sessionEpoch, params.signal)
        const resp = await fetchFn(convertFileSrc(out.localPath), { signal: scopedSignal })
        options.sessionEpoch.assertCurrent(params.sessionEpoch, 'tauriFile.readAttachmentText.afterAssetFetch')
        if (params.signal?.aborted) {
          throw createAbortError('加载已取消')
        }
        if (!resp.ok) {
          throw new Error(`读取本地附件文本失败 (HTTP ${resp.status})`)
        }
        const text = await resp.text()
        options.sessionEpoch.assertCurrent(params.sessionEpoch, 'tauriFile.readAttachmentText.afterRead')
        if (params.signal?.aborted) {
          throw createAbortError('加载已取消')
        }
        return text
      } catch (error) {
        if (error instanceof SessionEpochStaleError) {
          throw error
        }
        options.sessionEpoch.assertCurrent(params.sessionEpoch, 'tauriFile.readAttachmentText.onError')
        if (params.signal?.aborted) {
          throw createAbortError('加载已取消')
        }
        throw normalizeNativeError(error, params.sessionEpoch, options.sessionEpoch.current)
      } finally {
        params.signal?.removeEventListener('abort', onAbort)
      }
    },

    async openOrSaveAttachment(attachmentId: string, sessionEpoch: number, signal?: AbortSignal): Promise<void> {
      options.sessionEpoch.assertCurrent(sessionEpoch, 'tauriFile.openOrSaveAttachment')
      if (signal?.aborted) {
        throw createAbortError('打开已取消')
      }
      try {
        if (options.runtime.isIos) {
          const localPath = await bridge.invoke<string>('v2_resolve_local_attachment_path', {
            attachmentId,
            sessionEpoch
          })
          options.sessionEpoch.assertCurrent(sessionEpoch, 'tauriFile.openOrSaveAttachment.afterResolve')
          if (signal?.aborted) {
            throw createAbortError('打开已取消')
          }
          await bridge.invoke<void>('plugin:hula|open_local_file', {
            path: localPath
          })
        } else {
          await bridge.invoke<void>('v2_open_local_attachment', {
            attachmentId,
            sessionEpoch
          })
        }
        options.sessionEpoch.assertCurrent(sessionEpoch, 'tauriFile.openOrSaveAttachment.afterOpen')
        if (signal?.aborted) {
          throw createAbortError('打开已取消')
        }
      } catch (error) {
        if (error instanceof SessionEpochStaleError) {
          throw error
        }
        options.sessionEpoch.assertCurrent(sessionEpoch, 'tauriFile.openOrSaveAttachment.onError')
        if (signal?.aborted) {
          throw createAbortError('打开已取消')
        }
        throw normalizeNativeError(error, sessionEpoch, options.sessionEpoch.current)
      }
    },

    retainObjectUrl(): void {},

    releaseObjectUrl(): void {},

    revokeAllObjectUrls(): void {
      // 原生端使用 asset:// 本地文件协议，无浏览器 ObjectURL 需释放
    }
  }
}
