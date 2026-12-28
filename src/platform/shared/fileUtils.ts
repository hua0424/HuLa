import { MAX_ATTACHMENT_BYTES, MIN_ATTACHMENT_BYTES, type PickedFile } from '@/platform/contracts/file'
import { V2HttpError } from '@/platform/contracts/http'
import { generateRequestId } from '@/platform/shared/httpUtils'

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
