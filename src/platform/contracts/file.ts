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

export interface PresignedUploadParams {
  file: PickedFile
  uploadUrl: string
  uploadHeaders: Record<string, string>
  sessionEpoch: number
  signal?: AbortSignal
  onProgress?: (loaded: number, total: number) => void
}

export interface AttachmentPreviewResult {
  url: string
  localCached: boolean
}

export interface ObjectUrlRegistry {
  create(blob: Blob, capturedEpoch: number, options?: { retain?: boolean }): string
  retain(url: string): boolean
  release(url: string): number
  getRefCount(url: string): number
  revoke(url: string): void
  revokeAll(): void
  size(): number
}

export interface FilePort {
  /** 原生端在打开附件前需先通过 resolveAttachmentPreviewUrl 落盘缓存；Web 端直接 HEAD 预检触发浏览器下载 */
  readonly requiresLocalCacheBeforeOpen?: boolean
  pickFiles(options: { accept: 'image' | 'file'; multiple?: boolean; maxBytes: number }): Promise<PickedFile[]>
  /** 原生端解析拖拽落下的本地路径并校验元数据（Web 端不提供） */
  resolveNativePaths?(paths: string[], options?: { maxBytes?: number }): Promise<PickedFile[]>
  /** 使用服务端预签发的 OSS 暂存区 PUT 凭证直传附件（无站内凭证） */
  uploadPresignedAttachment(params: PresignedUploadParams): Promise<void>
  uploadAvatar(params: { file: PickedFile; sessionEpoch: number; signal?: AbortSignal }): Promise<{ avatarUrl: string }>
  resolveAttachmentPreviewUrl(params: {
    attachmentId: string
    roomId: string
    fileName: string
    contentType: string
    expiresAt?: string | null
    sessionEpoch: number
    signal?: AbortSignal
    /** H5 端是否在创建/命中 ObjectURL 当刻原子持有 1 份引用计数租约，消除创建到调用方 retain 间的零引用窗口 */
    retainLease?: boolean
  }): Promise<AttachmentPreviewResult>
  /** 读取文本类附件（如 Bot FULL_TEXT .md）UTF-8 全文；Web 端零 IDB / 零 ObjectURL / 零非 safelisted 头 */
  readAttachmentText(params: {
    attachmentId: string
    roomId: string
    fileName: string
    contentType: string
    expiresAt?: string | null
    sessionEpoch: number
    signal?: AbortSignal
  }): Promise<string>
  /** Web 端执行 HEAD 预检 + 原生浏览器下载（不碰 IDB）；原生端打开已缓存本地文件 */
  openOrSaveAttachment(attachmentId: string, sessionEpoch: number, signal?: AbortSignal): Promise<void>
  /** H5 端为受管 ObjectURL 持有 1 份引用计数租约，防止被 LRU 误淘汰；原生端为 no-op */
  retainObjectUrl?(url: string): void
  /** H5 端释放 1 份受管 ObjectURL 引用计数租约；原生端为 no-op */
  releaseObjectUrl?(url: string): void
  /** H5 释放当前或历史全部受管 ObjectURL；原生端为 no-op */
  revokeAllObjectUrls(): void
}
