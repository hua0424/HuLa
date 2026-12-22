export const MIN_ATTACHMENT_BYTES = 1
export const MAX_ATTACHMENT_BYTES = 52_428_800
export const MAX_AVATAR_BYTES = 2 * 1024 * 1024

export interface PickedFile {
  id: string
  name: string
  mimeType: string
  byteSize: number
  /** 原生端为本地路径或暂存区路径 */
  nativePath?: string
  /** H5 端为浏览器 File 对象 */
  webFile?: File
}

export interface UploadedAttachment {
  attachmentId: string
  fileName: string
  contentType: string
  byteSize: number
  sha256: string
  expiresAt: string
}

export interface AttachmentPreviewResult {
  url: string
  localCached: boolean
}

export interface ObjectUrlRegistry {
  create(blob: Blob, capturedEpoch: number): string
  revoke(url: string): void
  revokeAll(): void
  size(): number
}

export interface FilePort {
  pickFiles(options: { accept: 'image' | 'file'; multiple?: boolean; maxBytes: number }): Promise<PickedFile[]>
  uploadRoomAttachment(params: {
    roomId: string
    file: PickedFile
    sessionEpoch: number
    signal?: AbortSignal
    onProgress?: (loaded: number, total: number) => void
  }): Promise<UploadedAttachment>
  uploadAvatar(params: { file: PickedFile; sessionEpoch: number; signal?: AbortSignal }): Promise<{ avatarUrl: string }>
  resolveAttachmentPreviewUrl(params: {
    attachmentId: string
    roomId: string
    fileName: string
    contentType: string
    expiresAt?: string | null
    expectedSha256?: string | null
    sessionEpoch: number
    signal?: AbortSignal
  }): Promise<AttachmentPreviewResult>
  openOrSaveAttachment(attachmentId: string, sessionEpoch: number, signal?: AbortSignal): Promise<void>
  /** H5 释放当前或历史全部受管 ObjectURL；原生端为 no-op */
  revokeAllObjectUrls(): void
}
