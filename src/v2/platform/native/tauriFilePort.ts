import { convertFileSrc } from '@tauri-apps/api/core'
import { open as openFileDialog } from '@tauri-apps/plugin-dialog'
import { copyFile, stat } from '@tauri-apps/plugin-fs'
import { openPath } from '@tauri-apps/plugin-opener'
import { resolveV2ApiUrl } from '@/v2/config/deployment'
import {
  type AttachmentPreviewResult,
  type FilePort,
  MAX_ATTACHMENT_BYTES,
  MAX_AVATAR_BYTES,
  type PickedFile,
  type UploadedAttachment
} from '@/v2/platform/contracts/file'
import { V2HttpError } from '@/v2/platform/contracts/http'
import type { StoragePort } from '@/v2/platform/contracts/storage'
import {
  defaultNativeBridge,
  generateRequestId,
  type NativeBridge,
  normalizeNativeError,
  parseV2ErrorBody
} from '@/v2/platform/native/tauriInvoke'
import type { PlatformContext } from '@/v2/platform/runtime'
import type { SessionEpochController } from '@/v2/platform/sessionEpoch'

interface NativeUploadOutput {
  status: number
  requestId: string
  bodyText: string
  localSha256: string
  byteSize: number
}

interface NativeDownloadOutput {
  status: number
  requestId: string
  localPath: string | null
  relPath: string | null
  byteSize: number
  sha256: string | null
  errorBody: string | null
}

interface NativeUploadProgressEvent {
  uploadId: string
  sessionEpoch: number
  loaded: number
  total: number
}

export interface CreateTauriFilePortOptions {
  apiBaseUrl: string | (() => string)
  runtime: PlatformContext
  sessionEpoch: SessionEpochController
  storage: StoragePort
  bridge?: NativeBridge
}

function guessMimeFromName(fileName: string): string {
  const lower = fileName.toLowerCase()
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.gif')) return 'image/gif'
  if (lower.endsWith('.pdf')) return 'application/pdf'
  if (lower.endsWith('.md')) return 'text/markdown'
  if (lower.endsWith('.txt')) return 'text/plain'
  return 'application/octet-stream'
}

function extractFileName(pathOrUri: string): string {
  const cleaned = pathOrUri.replace(/\\/g, '/')
  const last = cleaned.split('/').pop() || 'attachment.bin'
  return decodeURIComponent(last.split('?')[0] || 'attachment.bin')
}

export function createTauriFilePort(options: CreateTauriFilePortOptions): FilePort {
  const bridge = options.bridge ?? defaultNativeBridge
  const resolveBase = () => (typeof options.apiBaseUrl === 'function' ? options.apiBaseUrl() : options.apiBaseUrl)

  const stageAndroidContentUriIfNeeded = async (
    file: PickedFile,
    epoch: number
  ): Promise<{ uploadPath: string; cleanupTmpPath: string | null }> => {
    const rawPath = file.nativePath
    if (!rawPath) {
      throw new Error('原生端缺少本地文件路径')
    }
    if (!options.runtime.isAndroid || !rawPath.startsWith('content://')) {
      return { uploadPath: rawPath, cleanupTmpPath: null }
    }
    // Android content:// URI 需先经 tauri-plugin-fs 流式复制到当前账号 tmp/，再交 Rust 流式上传
    const tmpPath = await bridge.invoke<string>('v2_prepare_tmp_file_path', {
      fileName: file.name,
      sessionEpoch: epoch
    })
    await copyFile(rawPath, tmpPath)
    return { uploadPath: tmpPath, cleanupTmpPath: tmpPath }
  }

  const createAbortError = (message = '传输已取消'): Error => {
    if (typeof DOMException !== 'undefined') {
      return new DOMException(message, 'AbortError')
    }
    const err = new Error(message)
    err.name = 'AbortError'
    return err
  }

  return {
    async pickFiles(pickOptions): Promise<PickedFile[]> {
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
      const results: PickedFile[] = []

      for (const nativePath of rawPaths) {
        const name = extractFileName(nativePath)
        const info = await stat(nativePath)
        const byteSize = info.size ?? 0
        if (byteSize < 1) {
          throw new V2HttpError(400, 'INVALID_ARGUMENT', '空文件 (0 B) 不允许上传', generateRequestId())
        }
        if (byteSize > pickOptions.maxBytes) {
          throw new V2HttpError(
            413,
            'ATTACHMENT_TOO_LARGE',
            `文件大小超出限制 (${byteSize} > ${pickOptions.maxBytes})`,
            generateRequestId()
          )
        }
        results.push({
          id: generateRequestId(),
          name,
          mimeType: guessMimeFromName(name),
          byteSize,
          nativePath
        })
      }
      return results
    },

    async uploadRoomAttachment(params): Promise<UploadedAttachment> {
      options.sessionEpoch.assertCurrent(params.sessionEpoch, 'tauriFile.uploadRoomAttachment')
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
      const { uploadPath, cleanupTmpPath } = await stageAndroidContentUriIfNeeded(params.file, params.sessionEpoch)
      if (params.signal?.aborted) {
        if (cleanupTmpPath) {
          await bridge
            .invoke('v2_cleanup_tmp_file', { tmpPath: cleanupTmpPath, sessionEpoch: params.sessionEpoch })
            .catch(() => {})
        }
        throw createAbortError('上传已取消')
      }

      let unlisten: (() => void) | null = null
      if (params.onProgress) {
        unlisten = await bridge.listen<NativeUploadProgressEvent>('v2-upload-progress', ({ payload }) => {
          if (
            !params.signal?.aborted &&
            payload.uploadId === uploadId &&
            payload.sessionEpoch === params.sessionEpoch
          ) {
            params.onProgress?.(payload.loaded, payload.total)
          }
        })
      }

      try {
        const out = await bridge.invoke<NativeUploadOutput>('v2_upload_multipart', {
          input: {
            uploadId,
            url: resolveV2ApiUrl(resolveBase(), `/api/v2/rooms/${encodeURIComponent(params.roomId)}/attachments`),
            filePath: uploadPath,
            fileName: params.file.name,
            contentType: params.file.mimeType || 'application/octet-stream',
            fieldName: 'file',
            isAvatar: false,
            sessionEpoch: params.sessionEpoch
          }
        })
        if (params.signal?.aborted) {
          throw createAbortError('上传已取消')
        }
        if (out.status >= 400) {
          throw parseV2ErrorBody(out.status, out.bodyText, out.requestId)
        }
        return JSON.parse(out.bodyText) as UploadedAttachment
      } catch (error) {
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
      const { uploadPath, cleanupTmpPath } = await stageAndroidContentUriIfNeeded(params.file, params.sessionEpoch)
      if (params.signal?.aborted) {
        params.signal?.removeEventListener('abort', onAbort)
        if (cleanupTmpPath) {
          await bridge
            .invoke('v2_cleanup_tmp_file', { tmpPath: cleanupTmpPath, sessionEpoch: params.sessionEpoch })
            .catch(() => {})
        }
        throw createAbortError('上传已取消')
      }
      try {
        const out = await bridge.invoke<NativeUploadOutput>('v2_upload_multipart', {
          input: {
            uploadId,
            url: resolveV2ApiUrl(resolveBase(), '/api/v2/assets/avatars'),
            filePath: uploadPath,
            fileName: params.file.name,
            contentType: params.file.mimeType || 'image/png',
            fieldName: 'file',
            isAvatar: true,
            sessionEpoch: params.sessionEpoch
          }
        })
        if (params.signal?.aborted) {
          throw createAbortError('上传已取消')
        }
        if (out.status >= 400) {
          throw parseV2ErrorBody(out.status, out.bodyText, out.requestId)
        }
        return JSON.parse(out.bodyText) as { avatarUrl: string }
      } catch (error) {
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
            expectedSha256: params.expectedSha256 ?? null,
            transferId,
            sessionEpoch: params.sessionEpoch
          }
        })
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
        if (params.signal?.aborted) {
          throw createAbortError('下载已取消')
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
        const fullPath = await bridge.invoke<string>('v2_resolve_local_attachment_path', {
          attachmentId,
          sessionEpoch
        })
        options.sessionEpoch.assertCurrent(sessionEpoch, 'tauriFile.openOrSaveAttachment.afterResolve')
        if (signal?.aborted) {
          throw createAbortError('打开已取消')
        }
        await openPath(fullPath)
      } catch (error) {
        if (signal?.aborted) {
          throw createAbortError('打开已取消')
        }
        throw normalizeNativeError(error, sessionEpoch, options.sessionEpoch.current)
      }
    },

    revokeAllObjectUrls(): void {
      // 原生端使用 asset:// 本地文件协议，无浏览器 ObjectURL 需释放
    }
  }
}
