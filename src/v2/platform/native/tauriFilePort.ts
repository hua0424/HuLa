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

interface NativeAccountPaths {
  root: string
  dbPath: string
  attachmentsDir: string
  tmpDir: string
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
        if (byteSize > pickOptions.maxBytes) {
          throw new V2HttpError(
            400,
            'INVALID_ARGUMENT',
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
      if (params.file.byteSize > MAX_ATTACHMENT_BYTES) {
        throw new V2HttpError(400, 'INVALID_ARGUMENT', '单附件超过 50 MiB 上限', generateRequestId())
      }

      const uploadId = generateRequestId()
      const { uploadPath, cleanupTmpPath } = await stageAndroidContentUriIfNeeded(params.file, params.sessionEpoch)

      let unlisten: (() => void) | null = null
      if (params.onProgress) {
        unlisten = await bridge.listen<NativeUploadProgressEvent>('v2-upload-progress', ({ payload }) => {
          if (payload.uploadId === uploadId && payload.sessionEpoch === params.sessionEpoch) {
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
        if (out.status >= 400) {
          throw parseV2ErrorBody(out.status, out.bodyText, out.requestId)
        }
        return JSON.parse(out.bodyText) as UploadedAttachment
      } catch (error) {
        throw normalizeNativeError(error, params.sessionEpoch, options.sessionEpoch.current)
      } finally {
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
      if (params.file.byteSize > MAX_AVATAR_BYTES) {
        throw new V2HttpError(400, 'INVALID_ARGUMENT', '头像超过 2 MiB 上限', generateRequestId())
      }

      const { uploadPath, cleanupTmpPath } = await stageAndroidContentUriIfNeeded(params.file, params.sessionEpoch)
      try {
        const out = await bridge.invoke<NativeUploadOutput>('v2_upload_multipart', {
          input: {
            uploadId: generateRequestId(),
            url: resolveV2ApiUrl(resolveBase(), '/api/v2/assets/avatars'),
            filePath: uploadPath,
            fileName: params.file.name,
            contentType: params.file.mimeType || 'image/png',
            fieldName: 'file',
            isAvatar: true,
            sessionEpoch: params.sessionEpoch
          }
        })
        if (out.status >= 400) {
          throw parseV2ErrorBody(out.status, out.bodyText, out.requestId)
        }
        return JSON.parse(out.bodyText) as { avatarUrl: string }
      } catch (error) {
        throw normalizeNativeError(error, params.sessionEpoch, options.sessionEpoch.current)
      } finally {
        if (cleanupTmpPath) {
          await bridge
            .invoke('v2_cleanup_tmp_file', { tmpPath: cleanupTmpPath, sessionEpoch: params.sessionEpoch })
            .catch(() => {})
        }
      }
    },

    async resolveAttachmentPreviewUrl(params): Promise<AttachmentPreviewResult> {
      options.sessionEpoch.assertCurrent(params.sessionEpoch, 'tauriFile.resolveAttachmentPreviewUrl')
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
            expiresAt: null,
            sessionEpoch: params.sessionEpoch
          }
        })
        if (out.status >= 400 || !out.localPath) {
          throw parseV2ErrorBody(out.status, out.errorBody ?? '', out.requestId)
        }
        return {
          url: convertFileSrc(out.localPath),
          localCached: true
        }
      } catch (error) {
        throw normalizeNativeError(error, params.sessionEpoch, options.sessionEpoch.current)
      }
    },

    async openOrSaveAttachment(attachmentId: string, sessionEpoch: number): Promise<void> {
      options.sessionEpoch.assertCurrent(sessionEpoch, 'tauriFile.openOrSaveAttachment')
      const meta = await options.storage.getAttachmentMeta(attachmentId, sessionEpoch)
      if (!meta?.localPathOrKey) {
        throw new Error(`本地未找到附件缓存: ${attachmentId}`)
      }
      const paths = await bridge.invoke<NativeAccountPaths>('v2_get_account_paths', { sessionEpoch })
      const sep = paths.root.includes('\\') ? '\\' : '/'
      const fullPath = `${paths.root.replace(/[\\/]+$/, '')}${sep}${meta.localPathOrKey.replace(/[\\/]+/g, sep)}`
      await openPath(fullPath)
    },

    revokeAllObjectUrls(): void {
      // 原生端使用 asset:// 本地文件协议，无浏览器 ObjectURL 需释放
    }
  }
}
