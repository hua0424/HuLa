import type { MessageKind } from '@/platform/contracts/storage'

export const MAX_HUMAN_TEXT_CODE_POINTS = 16_384
export const MAX_HUMAN_TEXT_UTF8_BYTES = 65_536
export const MAX_ATTACHMENTS_PER_MESSAGE = 5
export const FULL_TEXT_ATTACHMENT_ROLE = 'FULL_TEXT'

export interface FullTextViewState {
  expanded: boolean
  loading: boolean
  text: string | null
  error: { code: string; message: string; retryable: boolean } | null
}

export type AttachmentKind = 'IMAGE' | 'FILE'

/**
 * 文本消息体
 */
export interface TextMessageBody {
  text: string
}

/**
 * 旧单块上行发送 IMAGE / FILE 消息时的 body DTO（向后兼容）
 */
export interface OutgoingAttachmentMessageBody {
  attachmentId: string
}

/**
 * #624 统一上行多块消息体（服务端魔数嗅探唯一裁定 IMAGE / FILE / MIXED）
 */
export interface OutgoingMixedMessageBody {
  text?: string
  attachmentIds?: string[]
}

/**
 * 下行读接口 / WS chat.message / 会话预览中的单附件消息体
 * （去 sha256 强校验；兼容历史残留 sha256 / expiresAt 字段）
 */
export interface AttachmentMessageBody {
  attachmentId: string
  fileName: string
  contentType: string
  byteSize: number
  sha256?: string
  expiresAt?: string
  role?: string
}

export interface MixedAttachmentItem extends AttachmentMessageBody {
  kind: AttachmentKind
}

export interface MixedMessageBody {
  text?: string
  attachments: MixedAttachmentItem[]
}

export type OutgoingMessageBody = TextMessageBody | OutgoingAttachmentMessageBody | OutgoingMixedMessageBody
export type ServerMessageBody = TextMessageBody | AttachmentMessageBody | MixedMessageBody

export interface NormalizedMessageBody {
  text: string
  images: MixedAttachmentItem[]
  files: MixedAttachmentItem[]
  attachments: MixedAttachmentItem[]
}

export interface SendMessagePayload {
  clientMessageId: string
  memberEpoch: string
  kind?: MessageKind
  body: OutgoingMessageBody
  mentions?: string[]
  inReplyTo?: string
}

export type HumanTextLimitValidationResult =
  | { ok: true; codePoints: number; utf8Bytes: number }
  | {
      ok: false
      codePoints: number
      utf8Bytes: number
      reason: 'CODE_POINTS' | 'UTF8_BYTES'
      message: string
    }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SUPPORTED_IMAGE_MIME_SET = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/gif', 'image/webp'])
const utf8Encoder = new TextEncoder()

export function isSupportedImageMime(contentType: string | null | undefined): boolean {
  if (typeof contentType !== 'string') return false
  const base = contentType.split(';')[0]?.trim().toLowerCase() ?? ''
  return SUPPORTED_IMAGE_MIME_SET.has(base)
}

export function countUnicodeCodePoints(text: string): number {
  let count = 0
  for (const _ of text) {
    count += 1
  }
  return count
}

export function countUtf8Bytes(text: string): number {
  return utf8Encoder.encode(text).byteLength
}

export function validateHumanTextLimit(text: string): HumanTextLimitValidationResult {
  const codePoints = countUnicodeCodePoints(text)
  const utf8Bytes = countUtf8Bytes(text)
  if (codePoints > MAX_HUMAN_TEXT_CODE_POINTS) {
    return {
      ok: false,
      codePoints,
      utf8Bytes,
      reason: 'CODE_POINTS',
      message: `消息正文不能超过 ${MAX_HUMAN_TEXT_CODE_POINTS} 个字符`
    }
  }
  if (utf8Bytes > MAX_HUMAN_TEXT_UTF8_BYTES) {
    return {
      ok: false,
      codePoints,
      utf8Bytes,
      reason: 'UTF8_BYTES',
      message: `消息正文 UTF-8 字节数不能超过 ${MAX_HUMAN_TEXT_UTF8_BYTES} 字节`
    }
  }
  return { ok: true, codePoints, utf8Bytes }
}

export function assertHumanTextLimit(text: string): void {
  const result = validateHumanTextLimit(text)
  if (!result.ok) {
    throw new Error(result.message)
  }
}

export function normalizeMentions(mentions?: string[] | null): string[] {
  if (!Array.isArray(mentions) || mentions.length === 0) return []
  const seen = new Set<string>()
  const deduped: string[] = []
  for (const raw of mentions) {
    if (typeof raw !== 'string') continue
    const id = raw.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    deduped.push(id)
  }
  return deduped
}

export function isAttachmentMessageBody(body: unknown): body is AttachmentMessageBody {
  if (!body || typeof body !== 'object') return false
  const rec = body as Record<string, unknown>
  return (
    typeof rec.attachmentId === 'string' &&
    rec.attachmentId.trim().length > 0 &&
    typeof rec.fileName === 'string' &&
    typeof rec.contentType === 'string' &&
    typeof rec.byteSize === 'number' &&
    Number.isInteger(rec.byteSize) &&
    rec.byteSize >= 0
  )
}

export function isMixedAttachmentItem(item: unknown): item is MixedAttachmentItem {
  if (!isAttachmentMessageBody(item)) return false
  const rec = item as unknown as Record<string, unknown>
  return rec.kind === 'IMAGE' || rec.kind === 'FILE'
}

export function isMixedMessageBody(body: unknown): body is MixedMessageBody {
  if (!body || typeof body !== 'object') return false
  const rec = body as Record<string, unknown>
  if (!Array.isArray(rec.attachments)) return false
  return rec.attachments.every((entry) => isMixedAttachmentItem(entry))
}

function toMixedAttachmentItem(raw: unknown, fallbackKind?: AttachmentKind): MixedAttachmentItem | null {
  if (!isAttachmentMessageBody(raw)) return null
  const rec = raw as unknown as Record<string, unknown>
  const kind: AttachmentKind =
    rec.kind === 'IMAGE' || rec.kind === 'FILE'
      ? rec.kind
      : (fallbackKind ?? (isSupportedImageMime(raw.contentType) ? 'IMAGE' : 'FILE'))
  return {
    kind,
    attachmentId: raw.attachmentId,
    fileName: raw.fileName,
    contentType: raw.contentType,
    byteSize: raw.byteSize,
    ...(typeof raw.role === 'string' ? { role: raw.role } : {}),
    ...(typeof raw.expiresAt === 'string' ? { expiresAt: raw.expiresAt } : {}),
    ...(typeof raw.sha256 === 'string' ? { sha256: raw.sha256 } : {})
  }
}

/**
 * 归一化任意 TEXT / IMAGE / FILE / MIXED 消息体为统一结构：
 * - 正文若仅为空白且伴随附件，视为空串（绝不渲染空白段落）
 * - 自动按 IMAGE / FILE 分组，支撑固定气泡排版顺序（正文在上 -> 图片网格 -> 文件卡片）
 */
export function normalizeMessageBody(kind: MessageKind, body: unknown): NormalizedMessageBody {
  const rec = body && typeof body === 'object' ? (body as Record<string, unknown>) : null

  if (kind === 'TEXT') {
    const text = typeof rec?.text === 'string' ? rec.text : ''
    return { text, images: [], files: [], attachments: [] }
  }

  if (kind === 'IMAGE' || kind === 'FILE') {
    const item = toMixedAttachmentItem(body, kind)
    if (!item) {
      return { text: '', images: [], files: [], attachments: [] }
    }
    return {
      text: '',
      images: item.kind === 'IMAGE' ? [item] : [],
      files: item.kind === 'FILE' ? [item] : [],
      attachments: [item]
    }
  }

  // MIXED（兼容后端完整 attachments 与本地轻量 Outbox 形状）
  const attachments: MixedAttachmentItem[] = []
  if (rec && Array.isArray(rec.attachments)) {
    for (const rawItem of rec.attachments) {
      const normalized = toMixedAttachmentItem(rawItem)
      if (normalized) {
        attachments.push(normalized)
      }
    }
  }

  const images = attachments.filter((item) => item.kind === 'IMAGE')
  const files = attachments.filter((item) => item.kind === 'FILE')
  const rawText = typeof rec?.text === 'string' ? rec.text : ''
  const hasAnyAttachment =
    attachments.length > 0 || (rec && Array.isArray(rec.attachmentIds) && rec.attachmentIds.length > 0)
  const text = hasAnyAttachment && rawText.trim().length === 0 ? '' : rawText

  return { text, images, files, attachments }
}

export function formatMessagePreviewText(kind: MessageKind, body: unknown): string {
  if (kind === 'TEXT') {
    const text = (body as Partial<TextMessageBody> | null)?.text
    return typeof text === 'string' ? text : ''
  }
  if (kind === 'IMAGE') {
    if (isAttachmentMessageBody(body) && body.fileName) {
      return `[图片] ${body.fileName}`
    }
    return '[图片]'
  }
  if (kind === 'FILE') {
    if (isAttachmentMessageBody(body)) {
      if (body.role === FULL_TEXT_ATTACHMENT_ROLE) {
        return body.fileName ? `[全文附件] ${body.fileName}` : '[全文附件]'
      }
      if (body.fileName) {
        return `[文件] ${body.fileName}`
      }
    }
    return '[文件]'
  }

  // MIXED：组合消息统一简写为 [图片×2] 正文摘要 / [图片×1, 文件×1] / [文件×2] 正文摘要
  // #625：role === 'FULL_TEXT' 附件为 Bot 全文 .md 承载件，不计入 [文件×N] 前缀
  const normalized = normalizeMessageBody('MIXED', body)
  const trimmedText = normalized.text.trim()
  if (normalized.attachments.length > 0) {
    const regularImages = normalized.images.filter((item) => item.role !== FULL_TEXT_ATTACHMENT_ROLE)
    const regularFiles = normalized.files.filter((item) => item.role !== FULL_TEXT_ATTACHMENT_ROLE)
    const fullTextAttachment = normalized.attachments.find((item) => item.role === FULL_TEXT_ATTACHMENT_ROLE)
    const parts: string[] = []
    if (regularImages.length > 0) {
      parts.push(`图片×${regularImages.length}`)
    }
    if (regularFiles.length > 0) {
      parts.push(`文件×${regularFiles.length}`)
    }
    if (parts.length > 0) {
      const prefix = `[${parts.join(', ')}]`
      return trimmedText ? `${prefix} ${trimmedText}` : prefix
    }
    if (trimmedText) {
      return trimmedText
    }
    return fullTextAttachment?.fileName ? `[全文附件] ${fullTextAttachment.fileName}` : '[全文附件]'
  }

  const rec = body && typeof body === 'object' ? (body as Record<string, unknown>) : null
  if (rec && Array.isArray(rec.attachmentIds) && rec.attachmentIds.length > 0) {
    const prefix = `[附件×${rec.attachmentIds.length}]`
    return trimmedText ? `${prefix} ${trimmedText}` : prefix
  }

  return trimmedText
}

/**
 * 构造 POST /api/v2/rooms/{roomId}/messages 请求体：
 * - 纯文本：保留 #537 TEXT 无 @ 时的最小请求体字节语义（kind: 'TEXT'，body: { text }），校验 16K 码点 / 64 KiB UTF-8
 * - 统一多附件 / 图文混排（body.attachmentIds）：省略 kind（交由服务端 12B 魔数嗅探裁定），纯空白正文自动忽略
 * - 兼容旧单块 { attachmentId } 调用
 */
export function buildSendMessagePayload(input: {
  clientMessageId: string
  memberEpoch: string
  kind?: MessageKind
  body: OutgoingMessageBody
  mentions?: string[]
  inReplyTo?: string | null
}): SendMessagePayload {
  const clientId = input.clientMessageId.trim().toLowerCase()
  if (!UUID_RE.test(clientId)) {
    throw new Error(`clientMessageId 必须为标准 UUID: ${input.clientMessageId}`)
  }
  const memberEpoch = input.memberEpoch.trim()
  if (!/^\d+$/.test(memberEpoch)) {
    throw new Error(`无效的 memberEpoch: ${input.memberEpoch}`)
  }

  const rawBody = input.body as Record<string, unknown> | null | undefined
  const rawAttachmentIds = rawBody && Array.isArray(rawBody.attachmentIds) ? rawBody.attachmentIds : null

  let body: OutgoingMessageBody
  let kind: MessageKind | undefined

  if (rawAttachmentIds && rawAttachmentIds.length > 0) {
    if (rawAttachmentIds.length > MAX_ATTACHMENTS_PER_MESSAGE) {
      throw new Error(`单条消息最多 ${MAX_ATTACHMENTS_PER_MESSAGE} 个附件`)
    }
    const seenIds = new Set<string>()
    const normalizedIds: string[] = []
    for (const rawId of rawAttachmentIds) {
      if (typeof rawId !== 'string' || !rawId.trim()) {
        throw new Error('附件 ID 不能为空')
      }
      const trimmedId = rawId.trim()
      if (seenIds.has(trimmedId)) {
        throw new Error(`重复的附件 ID: ${trimmedId}`)
      }
      seenIds.add(trimmedId)
      normalizedIds.push(trimmedId)
    }

    const rawText = typeof rawBody?.text === 'string' ? rawBody.text : undefined
    const mixedBody: OutgoingMixedMessageBody = { attachmentIds: normalizedIds }
    if (rawText !== undefined && rawText.trim().length > 0) {
      assertHumanTextLimit(rawText)
      mixedBody.text = rawText
    }
    body = mixedBody
    // 省略 kind，由服务端 12B 魔数嗅探唯一裁定 IMAGE / FILE / MIXED
    kind = undefined
  } else if (input.kind === 'IMAGE' || input.kind === 'FILE') {
    const attachmentId = (input.body as OutgoingAttachmentMessageBody)?.attachmentId?.trim()
    if (!attachmentId) {
      throw new Error(`${input.kind} 消息缺少 attachmentId`)
    }
    body = { attachmentId }
    kind = input.kind
  } else {
    const text = (input.body as TextMessageBody)?.text
    if (typeof text !== 'string' || !text.trim()) {
      throw new Error('消息正文不能为空')
    }
    assertHumanTextLimit(text)
    body = { text }
    kind = 'TEXT'
  }

  const payload: SendMessagePayload = {
    clientMessageId: clientId,
    memberEpoch,
    ...(kind ? { kind } : {}),
    body
  }

  if (Array.isArray(input.mentions) && input.mentions.length > 0) {
    const deduped = normalizeMentions(input.mentions)
    if (deduped.length > 0) {
      payload.mentions = deduped
    }
  }

  if (typeof input.inReplyTo === 'string' && input.inReplyTo.trim().length > 0) {
    payload.inReplyTo = input.inReplyTo.trim()
  }

  return payload
}
