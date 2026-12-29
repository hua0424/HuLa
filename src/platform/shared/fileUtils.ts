import { MAX_ATTACHMENT_BYTES, MIN_ATTACHMENT_BYTES, type PickedFile } from '@/platform/contracts/file'
import { V2HttpError } from '@/platform/contracts/http'
import { generateRequestId } from '@/platform/shared/httpUtils'

const IMAGE_MIME_TO_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp'
}

export function resolveImageExtensionFromMime(mimeType: string | null | undefined): string | null {
  if (typeof mimeType !== 'string') return null
  const base = mimeType.split(';')[0]?.trim().toLowerCase() ?? ''
  return IMAGE_MIME_TO_EXT[base] ?? null
}

export function resolvePickedFileName(
  rawName: string | null | undefined,
  mimeType: string | null | undefined,
  nowMs: number = Date.now(),
  namelessIndex = 0
): string {
  const trimmed = typeof rawName === 'string' ? rawName.trim() : ''
  const imageExt = resolveImageExtensionFromMime(mimeType)
  if (trimmed) {
    if (imageExt && !trimmed.includes('.')) {
      return `${trimmed}.${imageExt}`
    }
    return trimmed
  }
  if (imageExt) {
    const suffix = namelessIndex > 0 ? `-${namelessIndex + 1}` : ''
    return `pasted-image-${nowMs}${suffix}.${imageExt}`
  }
  return 'attachment.bin'
}

function clipboardFileKey(file: File): string {
  return `${file.name}\0${file.size}\0${file.type}`
}

/**
 * 提取剪贴板文件：同时兼容 `clipboardData.files` 与 `clipboardData.items` (`kind === 'file'`) 回退，
 * 修复 Windows WebView2 粘贴位图截图时 `clipboardData.files` 为空的问题，并对双路径并存去重。
 */
export function extractClipboardFiles(clipboardData: DataTransfer | null | undefined): File[] {
  if (!clipboardData) return []
  const fromFiles = clipboardData.files ? Array.from(clipboardData.files) : []
  const fromItems: File[] = []
  if (clipboardData.items) {
    for (let i = 0; i < clipboardData.items.length; i += 1) {
      const item = clipboardData.items[i]
      if (!item || item.kind !== 'file' || typeof item.getAsFile !== 'function') continue
      const file = item.getAsFile()
      if (file) {
        fromItems.push(file)
      }
    }
  }

  if (fromFiles.length === 0) return fromItems
  if (fromItems.length === 0) return fromFiles

  const seenRefs = new Set<File>(fromFiles)
  const keyCounts = new Map<string, number>()
  for (const file of fromFiles) {
    const key = clipboardFileKey(file)
    keyCounts.set(key, (keyCounts.get(key) ?? 0) + 1)
  }

  const merged = [...fromFiles]
  for (const file of fromItems) {
    if (seenRefs.has(file)) continue
    const key = clipboardFileKey(file)
    const remaining = keyCounts.get(key) ?? 0
    if (remaining > 0) {
      keyCounts.set(key, remaining - 1)
      continue
    }
    merged.push(file)
  }
  return merged
}

export function filesToPickedFiles(
  files: FileList | File[],
  maxBytes: number = MAX_ATTACHMENT_BYTES,
  nowMs: number = Date.now()
): PickedFile[] {
  const list = Array.from(files)
  const picked: PickedFile[] = []
  let namelessImageCount = 0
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
    const isNamelessImage = !f.name?.trim() && resolveImageExtensionFromMime(f.type) !== null
    const resolvedName = resolvePickedFileName(f.name, f.type, nowMs, isNamelessImage ? namelessImageCount : 0)
    if (isNamelessImage) {
      namelessImageCount += 1
    }
    picked.push({
      id: generateRequestId(),
      name: resolvedName,
      mimeType: f.type || 'application/octet-stream',
      byteSize: f.size,
      webFile: f
    })
  }
  return picked
}
