import type { AccountType, PublicUser, V2Account } from '@/platform/contracts/auth'
import type {
  LocalMessageRecord,
  LocalOutboxRecord,
  LocalRoomRecord,
  MessageKind,
  OutboxStatus,
  RoomType
} from '@/platform/contracts/storage'

/**
 * 文本消息体（与 #537 及 contract-decisions-20261211-v1.md 对齐）
 */
export interface TextMessageBody {
  text: string
}

/**
 * 上行发送 IMAGE / FILE 消息时的 body DTO（仅传 attachmentId，供 #541/#542 复用）
 */
export interface OutgoingAttachmentMessageBody {
  attachmentId: string
}

/**
 * 下行读接口 / WS chat.message / 会话预览中的 IMAGE / FILE 消息体（严格 6 字段，与 POST /attachments 201 响应一致）
 */
export interface AttachmentMessageBody {
  attachmentId: string
  fileName: string
  contentType: string
  byteSize: number
  sha256: string
  expiresAt: string
}

export type OutgoingMessageBody = TextMessageBody | OutgoingAttachmentMessageBody
export type ServerMessageBody = TextMessageBody | AttachmentMessageBody

export interface SendMessagePayload {
  clientMessageId: string
  memberEpoch: string
  kind: MessageKind
  body: OutgoingMessageBody
  mentions?: string[]
  inReplyTo?: string
}

export interface SendMessageReceiptDto {
  messageId: string
  seq: string
  clientMessageId: string
  committedAt: string
}

export interface ServerMessageDto {
  messageId: string
  seq: string
  senderId: string
  senderType: AccountType
  kind: MessageKind
  body: ServerMessageBody
  mentions: string[]
  inReplyTo: string | null
  committedAt: string
  clientMessageId?: string
}

export type BotTaskState =
  | 'OFFLINE'
  | 'ROUTE_UNCERTAIN'
  | 'PENDING_HANDOVER'
  | 'DELIVERY_EXPIRED'
  | 'QUEUED'
  | 'RUNNING'
  | 'UNKNOWN_AFTER_RESTART'
  | 'COMPLETED'
  | 'NO_REPLY'
  | 'FAILED'
  | 'CANCELLED'
  | 'REJECTED_PERMISSION'
  | (string & {})

export interface BotTaskViewDto {
  deliveryId: string
  messageId: string
  targetBotId: string
  state: BotTaskState
  version: string
  runId?: string | null
  lastHeartbeatAt?: string | null
  awaitingConfirmation?: boolean
  replyMessageId?: string | null
  failureCode?: string | null
  failureSummary?: string | null
  handoverDeadline?: string | null
}

export interface SendMessageResponseDto {
  receipt: SendMessageReceiptDto
  /** 24h 重试且原消息已被服务端裁剪出窗时可为 null */
  message: ServerMessageDto | null
  deliveries: BotTaskViewDto[]
}

export interface ActiveRunSummaryDto {
  messageId: string
  targetBotId: string
  state: 'BUSY' | string
}

export interface RoomSummaryDto {
  roomId: string
  roomType: RoomType
  peerUserId: string | null
  name?: string | null
  avatarUrl?: string | null
  ownerId?: string | null
  myRole?: RoomMemberRole | null
  allMuted?: boolean
  mySpeakMutedUntil?: string | null
  updatedAt: string
  memberEpoch: string
  membershipVersion: string
  joinAfterSeq?: string | null
  roomLastSeq: string
  readSeq: string
  pinned: boolean
  muted: boolean
  remark: string | null
  previewMessage: ServerMessageDto | null
  visibleUnreadCount: number
}

export type BotMode = 'DIRECT_ONLY' | 'OFF' | 'ALL'

export function normalizeBotMode(raw: unknown): BotMode {
  return raw === 'DIRECT_ONLY' || raw === 'OFF' || raw === 'ALL' ? raw : 'DIRECT_ONLY'
}

export const BOT_POLICY_DENIED_FALLBACK = '当前策略已限制该 Bot 操作（BOT_POLICY_DENIED）'
export const BOT_PRIVATE_ERROR_MESSAGE = '该 Bot 仅主人可用或已暂停对外服务 (403 BOT_PRIVATE)'
export const BOT_NOT_FRIEND_ERROR_MESSAGE = '你与该 Bot 尚非好友，无法发起私聊 (403 BOT_NOT_FRIEND)'

export function formatBotPolicyDeniedError(serverMessage?: string | null): string {
  const trimmed = typeof serverMessage === 'string' ? serverMessage.trim() : ''
  if (!trimmed || trimmed === 'HTTP 403') {
    return BOT_POLICY_DENIED_FALLBACK
  }
  return trimmed.includes('BOT_POLICY_DENIED') ? trimmed : `${trimmed}（BOT_POLICY_DENIED）`
}

export function formatBotShareAuthError(code: string | null | undefined, serverMessage?: string | null): string | null {
  if (code === 'BOT_POLICY_DENIED' || code === 'AICLAW_POLICY_DENIED') {
    return formatBotPolicyDeniedError(serverMessage)
  }
  if (code === 'BOT_PRIVATE') {
    return BOT_PRIVATE_ERROR_MESSAGE
  }
  if (code === 'BOT_NOT_FRIEND') {
    return BOT_NOT_FRIEND_ERROR_MESSAGE
  }
  return null
}

export function isNonRetryableBotAuthErrorCode(code: string | null | undefined): boolean {
  return (
    code === 'BOT_POLICY_DENIED' ||
    code === 'AICLAW_POLICY_DENIED' ||
    code === 'BOT_PRIVATE' ||
    code === 'BOT_NOT_FRIEND'
  )
}

export const ROOM_MUTED_ERROR_MESSAGE = '当前已开启全员禁言，仅群主和管理员可发言或上传文件 (403 ROOM_MUTED)'
export const MEMBER_MUTED_ERROR_MESSAGE = '你已被管理员禁言，暂无法发言或上传文件 (403 MEMBER_MUTED)'
export const BOT_MUTED_ERROR_MESSAGE = '该 Bot 已被禁言，暂不可触发 (403 BOT_MUTED)'
export const GROUP_PERMISSION_DENIED_ERROR_MESSAGE = '当前群角色无权执行此操作 (403 GROUP_PERMISSION_DENIED)'

export function formatGroupMuteOrPermissionError(code: string | null | undefined): string | null {
  if (code === 'ROOM_MUTED') return ROOM_MUTED_ERROR_MESSAGE
  if (code === 'MEMBER_MUTED') return MEMBER_MUTED_ERROR_MESSAGE
  if (code === 'BOT_MUTED') return BOT_MUTED_ERROR_MESSAGE
  if (code === 'GROUP_PERMISSION_DENIED') return GROUP_PERMISSION_DENIED_ERROR_MESSAGE
  return null
}

export function isNonRetryableGroupMuteErrorCode(code: string | null | undefined): boolean {
  return code === 'ROOM_MUTED' || code === 'MEMBER_MUTED' || code === 'BOT_MUTED'
}

export interface RoomListPageDto {
  items: RoomSummaryDto[]
  nextCursor: string | null
  botMode?: string
}

export type RoomListResponseDto = RoomListPageDto

export interface DirectRoomResponseDto {
  roomId: string
  roomType: 'DIRECT'
  memberEpoch: string
  membershipVersion: string
}

export interface CreateGroupPayload {
  name: string
  avatarUrl?: string
}

export interface CreateGroupResponseDto {
  roomId: string
  roomType: 'GROUP'
  name: string
  avatarUrl?: string | null
  ownerId: string
  memberEpoch: string
  membershipVersion: string
}

export interface UpdateRoomPayload {
  name?: string
  /** 省略保持原头像；显式 null 清除头像；严禁发送空字符串 "" */
  avatarUrl?: string | null
  /** 省略保持原状态；显式布尔值更新全员禁言 */
  allMuted?: boolean
}

export interface UpdateRoomResponseDto {
  roomId: string
  name: string
  avatarUrl?: string | null
  allMuted?: boolean
  membershipVersion: string
}

export type RoomMemberRole = 'OWNER' | 'ADMIN' | 'MEMBER' | 'BOT' | (string & {})

export interface RoomMemberDto {
  userId: string
  role: RoomMemberRole
  memberEpoch: string
  nicknameInRoom?: string | null
  speakMutedUntil?: string | null
  user: PublicUser
}

export interface GroupAdminRoleResponseDto {
  roomId: string
  userId: string
  role: RoomMemberRole
  membershipVersion: string
}

export interface GroupMemberMuteResponseDto {
  roomId: string
  userId: string
  speakMutedUntil: string | null
  membershipVersion: string
}

export interface GroupTransferOwnerResponseDto {
  roomId: string
  ownerId: string
  membershipVersion: string
}

export interface GroupDissolveResponseDto {
  roomId: string
  dissolved: boolean
  membershipVersion: string
}

export interface RoomMembersPageDto {
  roomId: string
  membershipVersion: string
  items: RoomMemberDto[]
  nextCursor: string | null
}

export type RoomInviteDecision = 'accept' | 'decline'

export type RoomInviteResponseDto =
  | {
      inviteId: string
      roomId: string
      targetUserId: string
      status: 'PENDING'
    }
  | {
      roomId: string
      targetUserId: string
      status: 'ALREADY_MEMBER'
    }
  | {
      roomId: string
      targetUserId: string
      status: 'JOINED'
      memberEpoch: string
      membershipVersion: string
    }

export interface RoomInviteDecisionResponseDto {
  inviteId: string
  roomId: string
  targetUserId: string
  status: 'ACCEPTED' | 'DECLINED'
}

export interface LeaveRoomResponseDto {
  roomId: string
  active: false
  memberEpoch: string
  membershipVersion: string
}

export interface RemoveRoomMemberResponseDto {
  roomId: string
  removedUserId: string
  membershipVersion: string
}

export interface NicknameInRoomResponseDto {
  roomId: string
  memberEpoch: string
  nicknameInRoom: string | null
}

export interface RoomPreferencesPatchPayload {
  memberEpoch: string
  pinned?: boolean
  muted?: boolean
}

export interface RoomPreferencesResponseDto {
  roomId: string
  memberEpoch: string
  pinned: boolean
  muted: boolean
}

export interface RoomMessagesPageDto {
  roomId: string
  memberEpoch: string
  membershipVersion: string
  joinAfterSeq?: string | null
  roomLastSeq: string
  readSeq: string
  messages: ServerMessageDto[]
  activeRuns: ActiveRunSummaryDto[]
  hasMore: boolean
  /** 服务端本次分页从当前页上界向下连续完整扫描覆盖到的最低 seq；空窗/上界缺口为 null；旧版服务端可省略 */
  historyStartSeq?: string | null
}

export interface ReadPositionResponseDto {
  roomId: string
  readSeq: string
}

export interface ContactItemDto {
  user: PublicUser
  remark: string | null
}

export interface ContactListPageDto {
  items: ContactItemDto[]
  nextCursor: string | null
}

export interface UserSearchPageDto {
  items: PublicUser[]
  nextCursor: string | null
}

export interface BatchUsersResponseDto {
  users: Record<string, PublicUser>
}

export type ContactRequestStatus = 'PENDING' | 'ACCEPTED' | 'DECLINED'
export type ContactRequestDecision = 'accept' | 'decline'

export interface ContactRequestDto {
  requestId: string
  requesterUserId: string
  targetUserId: string
  greeting: string | null
  status: ContactRequestStatus
  createdAt: string
}

export interface ContactRequestCreateResponseDto {
  contactRequest?: ContactRequestDto
  autoAccepted?: boolean
  contact?: ContactItemDto
}

export interface NotificationPayloadDto {
  targetBotId?: string
  targetBotName?: string
  roomName?: string | null
  greeting?: string | null
}

export interface NotificationItemDto {
  notificationId: string
  kind: string
  subjectId: string
  actorId: string
  roomId?: string | null
  status: string
  version: string
  createdAt: string
  seenAt: string | null
  payload?: NotificationPayloadDto | null
}

export type NotificationDto = NotificationItemDto

export interface NotificationListPageDto {
  items: NotificationItemDto[]
  nextCursor: string | null
}

export interface NotificationSeenResponseDto {
  notificationId: string
  seenAt: string
  version: string
}

export interface BlockItemDto {
  userId: string
  blocked: boolean
}

export interface BlockListResponseDto {
  items: BlockItemDto[]
}

export interface ProfilePatchPayload {
  displayName?: string
  /** 省略表示保持原头像；显式 null 表示清空头像；严禁发送空字符串 "" */
  avatarUrl?: string | null
  /** 省略表示保持原简介；显式 null 表示清空简介；空白字符串规范化为 null；最多 256 字符 */
  description?: string | null
}

export interface ProfilePatchResponseDto {
  account: V2Account
}

export interface RemarkPatchPayload {
  remark: string
}

export interface RemarkPatchResponseDto {
  peerUserId: string
  remark: string
}

export interface NicknameInRoomPatchPayload {
  memberEpoch: string
  nicknameInRoom: string
}

export interface ChatMessageFramePayload {
  roomId: string
  memberEpoch: string
  message: ServerMessageDto
}

export interface ChatReadUpdatedFramePayload {
  roomId: string
  memberEpoch: string
  readSeq: string
}

export type RoomsChangedReason =
  | 'ROOM_CREATED'
  | 'ROOM_UPDATED'
  | 'ROOM_DISSOLVED'
  | 'MEMBER_JOINED'
  | 'MEMBER_LEFT'
  | 'MEMBER_REMOVED'
  | 'MEMBER_PROFILE_CHANGED'
  | 'SELF_PREFERENCES_CHANGED'
  | 'USER_BLOCKED'
  | 'USER_UNBLOCKED'
  | (string & {})

export interface RoomsChangedFramePayload {
  roomId: string
  reason: RoomsChangedReason
  membershipVersion?: string
}

export interface NotificationsChangedFramePayload {
  notificationId: string
  kind: string
  status: string
  version: string
}

export interface ChatTaskUpdatedFramePayload {
  roomId: string
  memberEpoch: string
  messageId: string
  task: BotTaskViewDto
}

export interface ChatRunStatusFramePayload {
  roomId: string
  memberEpoch: string
  messageId: string
  targetBotId: string
  state: 'BUSY' | 'DONE'
  version: string
}

export const BOT_RUN_PHASES = [
  'waiting_model',
  'thinking',
  'responding',
  'compacting',
  'run_command',
  'read_file',
  'edit_file',
  'search',
  'web',
  'fetch',
  'subagent',
  'mcp',
  'wait',
  'other'
] as const

export type BotRunPhase = (typeof BOT_RUN_PHASES)[number]

const BOT_RUN_PHASE_SET: ReadonlySet<string> = new Set(BOT_RUN_PHASES)

export interface ChatRunProgressFramePayload {
  roomId: string
  triggerMessageId: string
  botId: string
  chunkSeq: number
  text: string
  phase?: BotRunPhase
}

export function parseChatRunProgressPayload(raw: unknown): ChatRunProgressFramePayload | null {
  if (!raw || typeof raw !== 'object') return null
  const rec = raw as Record<string, unknown>
  if (
    typeof rec.roomId !== 'string' ||
    rec.roomId.trim().length === 0 ||
    typeof rec.triggerMessageId !== 'string' ||
    rec.triggerMessageId.trim().length === 0 ||
    typeof rec.botId !== 'string' ||
    rec.botId.trim().length === 0 ||
    typeof rec.chunkSeq !== 'number' ||
    !Number.isInteger(rec.chunkSeq) ||
    rec.chunkSeq <= 0 ||
    typeof rec.text !== 'string'
  ) {
    return null
  }
  const phase =
    typeof rec.phase === 'string' && BOT_RUN_PHASE_SET.has(rec.phase) ? (rec.phase as BotRunPhase) : undefined
  if (rec.text.length === 0 && !phase) {
    return null
  }
  return {
    roomId: rec.roomId.trim(),
    triggerMessageId: rec.triggerMessageId.trim(),
    botId: rec.botId.trim(),
    chunkSeq: rec.chunkSeq,
    text: rec.text,
    ...(phase ? { phase } : {})
  }
}

export type HostFrameworkAuthStatus = 'logged_in' | 'logged_out' | 'unknown'

export interface HostFrameworkDto {
  id: string
  displayName: string
  installed: boolean
  version?: string | null
  authStatus: HostFrameworkAuthStatus
  authDetail?: string | null
  supportsEffort: boolean
}

export interface HostSummary {
  hostId: string
  displayName: string
  enabled: boolean
  online: boolean
  osPlatform: string | null
  osArch: string | null
  frameworks: HostFrameworkDto[]
  catalogVersion: string
  botCount: number
  ownerId?: string
  secretVersion?: number | string
  lastSeenAt?: string | null
  createdAt?: string
  updatedAt?: string
}

export interface HostCreatePayload {
  displayName: string
}

export interface HostCreateResponseDto {
  host: HostSummary
  hostSecret: string
}

export interface HostListResponseDto {
  items: HostSummary[]
}

export interface HostPatchPayload {
  displayName?: string
  enabled?: boolean
}

export interface HostPatchResponseDto {
  host: HostSummary
}

export interface HostRotateSecretResponseDto {
  hostId: string
  secretVersion: number | string
  hostSecret: string
}

export interface HostScanResponseDto {
  hostId: string
  osPlatform: string | null
  osArch: string | null
  frameworks: HostFrameworkDto[]
  catalogVersion: string
  scannedAt: string
}

export interface FrameworkModelDto {
  id: string
  label: string
  provider?: string | null
  effortLevels?: string[]
  defaultEffort?: string | null
  disabledReason?: string | null
}

export interface HostFrameworkModelsResponseDto {
  hostId: string
  frameworkId: string
  models: FrameworkModelDto[]
  cached: boolean
  fetchedAt: string | null
}

export const BOT_SHARE_POLICIES = ['PRIVATE', 'APPROVAL', 'PUBLIC'] as const

export type BotSharePolicy = (typeof BOT_SHARE_POLICIES)[number]

export function isBotSharePolicy(raw: unknown): raw is BotSharePolicy {
  return raw === 'PRIVATE' || raw === 'APPROVAL' || raw === 'PUBLIC'
}

export function normalizeBotSharePolicy(raw: unknown): BotSharePolicy {
  return isBotSharePolicy(raw) ? raw : 'PRIVATE'
}

export interface BotDetail {
  botId: string
  hostId: string
  displayName: string
  avatarUrl: string | null
  description?: string | null
  persona: string | null
  sharePolicy?: BotSharePolicy
  enabled: boolean
  frameworkId: string | null
  modelId: string | null
  reasoningEffort: string | null
  contextGeneration: string
  configVersion: string
  ownerId?: string
  createdAt?: string
  updatedAt?: string
  online?: boolean
}

export interface BotCreatePayload {
  hostId: string
  displayName: string
  avatarUrl?: string | null
  description?: string | null
  persona?: string | null
  sharePolicy?: BotSharePolicy
  frameworkId?: string | null
  modelId?: string | null
  reasoningEffort?: string | null
  enabled?: boolean
}

export type CreateBotRequestDto = BotCreatePayload

export interface BotCreateResponseDto {
  bot: BotDetail
}

export interface BotListResponseDto {
  items: BotDetail[]
}

export interface BotPatchPayload {
  displayName?: string
  avatarUrl?: string | null
  description?: string | null
  persona?: string | null
  sharePolicy?: BotSharePolicy
  frameworkId?: string | null
  modelId?: string | null
  reasoningEffort?: string | null
  enabled?: boolean
}

export type UpdateBotRequestDto = BotPatchPayload

export interface BotPatchResponseDto {
  bot: BotDetail
}

export interface BotAccessFriendDto {
  user: PublicUser
  createdAt: string
}

export interface BotAccessGroupDto {
  roomId: string
  name: string
  avatarUrl: string | null
  joinedAt: string
}

export interface BotAccessResponseDto {
  friends: BotAccessFriendDto[]
  groups: BotAccessGroupDto[]
}

export interface BotHistorySessionDto {
  roomKey?: string
  sessionRef?: string
  roomId?: string | null
  title?: string | null
  updatedAt?: string | null
  createdAt?: string | null
  [key: string]: unknown
}

export interface BotHistorySessionsPageDto {
  items: BotHistorySessionDto[]
  nextCursor: string | null
}

export interface BotHistoryTurnDto {
  turnId?: string
  runId?: string
  at?: string
  createdAt?: string
  state?: string
  inChatWindow?: boolean
  text?: string | null
  role?: string | null
  kind?: string | null
  [key: string]: unknown
}

export interface BotHistoryTurnsPageDto {
  items: BotHistoryTurnDto[]
  nextCursor: string | null
}

export interface BotTasksStatusResponseDto {
  items: BotTaskViewDto[]
}

export interface BotRunRefreshResponseDto {
  runId: string
  state: BotTaskState
  roomId: string
  inReplyTo: string
  terminal: boolean
  replyMessageId?: string | null
  replySeq?: string | null
  failureCode?: string | null
  failureSummary?: string | null
}

export interface CancelBotTaskResponseDto {
  roomId: string
  messageId: string
  targetBotId: string
  state: BotTaskState
  stateVersion: number | string
  cancelled: boolean
}

export interface V2RoomView extends LocalRoomRecord {
  readSeq: string
  remark: string | null
  peerUser: PublicUser | null
  displayName: string
  displayAvatarUrl: string | null
  previewText: string
  unreadCount: number
}

export interface V2TimelineItem {
  key: string
  roomId: string
  messageId: string | null
  clientMessageId: string | null
  seq: string | null
  senderId: string
  senderType: AccountType
  kind: MessageKind
  body: ServerMessageBody | OutgoingMessageBody
  text: string
  mentions: string[]
  inReplyTo: string | null
  committedAt: string | null
  createdAtMs: number
  isSelf: boolean
  status: 'SENT' | OutboxStatus
  errorCode: string | null
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TRUSTED_PERSISTENT_AVATAR_PATH_RE = /^\/api\/v2\/assets\/avatars\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

/**
 * 持久化头像路径白名单校验（P0-3 / contract-decisions-20261211-v1.md）：
 * 仅允许服务端 POST /api/v2/assets/avatars 返回的受控持久头像路径 `/api/v2/assets/avatars/<safe-key>`，
 * 严禁路径穿越 (`..`)、多余斜杠、查询参数/片段、以及外部 URL / javascript: / data: / blob: / file:。
 */
export function isTrustedPersistentAvatarPath(raw: string): boolean {
  if (typeof raw !== 'string') return false
  const trimmed = raw.trim()
  if (trimmed !== raw || !trimmed || trimmed.includes('..') || trimmed.includes('\\')) {
    return false
  }
  return TRUSTED_PERSISTENT_AVATAR_PATH_RE.test(trimmed)
}

export function assertValidPersistentAvatarUrl(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) {
    throw new Error('清空头像必须显式传 avatarUrl: null，禁止发送空字符串 ""')
  }
  if (!isTrustedPersistentAvatarPath(trimmed)) {
    throw new Error('avatarUrl 必须为服务端持久化头像路径 (/api/v2/assets/avatars/...)')
  }
  return trimmed
}

export const MAX_PUBLIC_DESCRIPTION_LENGTH = 256

export function normalizePublicDescription(raw: string | null | undefined): string | null | undefined {
  if (raw === undefined) return undefined
  if (raw === null) return null
  if (typeof raw !== 'string') {
    throw new Error('公开简介必须为字符串或 null')
  }
  const trimmed = raw.trim()
  if (trimmed.length === 0) return null
  if (Array.from(trimmed).length > MAX_PUBLIC_DESCRIPTION_LENGTH) {
    throw new Error(`公开简介不能超过 ${MAX_PUBLIC_DESCRIPTION_LENGTH} 个字符`)
  }
  return trimmed
}

/**
 * 构造 PATCH /api/v2/me/profile（以及后续 PATCH /api/v2/rooms/{roomId}）请求体：
 * - displayName 不可为空白、"" 或 null；未改动时省略
 * - avatarUrl：省略表示保留原头像；显式 null 表示清空头像；非空字符串必须通过持久头像路径白名单校验；严禁发送 ""
 * - description：省略表示保留原简介；显式 null 或空白字符串规范化为 null；最多 256 字符
 */
export function buildProfilePatchPayload(input: {
  displayName?: string
  avatarUrl?: string | null
  description?: string | null
}): ProfilePatchPayload {
  const payload: ProfilePatchPayload = {}

  if (input.displayName !== undefined) {
    if (typeof input.displayName !== 'string' || !input.displayName.trim()) {
      throw new Error('displayName 不能为空')
    }
    payload.displayName = input.displayName.trim()
  }

  if (input.avatarUrl !== undefined) {
    if (input.avatarUrl === null) {
      payload.avatarUrl = null
    } else if (typeof input.avatarUrl === 'string') {
      payload.avatarUrl = assertValidPersistentAvatarUrl(input.avatarUrl)
    } else {
      throw new Error('avatarUrl 必须为受信任的持久头像路径或 null')
    }
  }

  if (input.description !== undefined) {
    payload.description = normalizePublicDescription(input.description) ?? null
  }

  if (payload.displayName === undefined && payload.avatarUrl === undefined && payload.description === undefined) {
    throw new Error('至少需要更新 displayName、avatarUrl 或 description 中的一项')
  }

  return payload
}

/**
 * 构造 POST /api/v2/rooms/groups 请求体：
 * - name 必填且非空白（<= 64 字符）
 * - avatarUrl 未设置或为 null 时直接省略，非空必须通过持久头像白名单校验，严禁发送 ""
 */
export function buildCreateGroupPayload(input: { name: string; avatarUrl?: string | null }): CreateGroupPayload {
  if (typeof input.name !== 'string' || !input.name.trim()) {
    throw new Error('群名称不能为空')
  }
  const name = input.name.trim()
  if (Array.from(name).length > 64) {
    throw new Error('群名称长度不能超过 64 个字符')
  }
  const payload: CreateGroupPayload = { name }
  if (input.avatarUrl !== undefined && input.avatarUrl !== null) {
    payload.avatarUrl = assertValidPersistentAvatarUrl(input.avatarUrl)
  }
  return payload
}

/**
 * 构造 PATCH /api/v2/rooms/{roomId} 请求体（群主或管理员）：
 * - name 改动时不可为空串或 null（<= 64 字符）
 * - avatarUrl 省略保持，显式 null 清空，非空必须通过持久头像白名单校验，严禁发送 ""
 * - allMuted 省略保持，显式布尔值更新全员禁言
 */
export function buildUpdateRoomPayload(input: {
  name?: string
  avatarUrl?: string | null
  allMuted?: boolean
}): UpdateRoomPayload {
  const payload: UpdateRoomPayload = {}
  if (input.name !== undefined) {
    if (typeof input.name !== 'string' || !input.name.trim()) {
      throw new Error('群名称不能为空')
    }
    const trimmed = input.name.trim()
    if (Array.from(trimmed).length > 64) {
      throw new Error('群名称长度不能超过 64 个字符')
    }
    payload.name = trimmed
  }
  if (input.avatarUrl !== undefined) {
    if (input.avatarUrl === null) {
      payload.avatarUrl = null
    } else if (typeof input.avatarUrl === 'string') {
      payload.avatarUrl = assertValidPersistentAvatarUrl(input.avatarUrl)
    } else {
      throw new Error('avatarUrl 必须为受信任的持久头像路径或 null')
    }
  }
  if (input.allMuted !== undefined) {
    if (typeof input.allMuted !== 'boolean') {
      throw new Error('allMuted 必须为布尔值')
    }
    payload.allMuted = input.allMuted
  }
  if (payload.name === undefined && payload.avatarUrl === undefined && payload.allMuted === undefined) {
    throw new Error('至少需要更新群名称、群头像或全员禁言中的一项')
  }
  return payload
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

const SUPPORTED_IMAGE_MIME_SET = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/gif', 'image/webp'])

export function isSupportedImageMime(contentType: string | null | undefined): boolean {
  if (typeof contentType !== 'string') return false
  const base = contentType.split(';')[0]?.trim().toLowerCase() ?? ''
  return SUPPORTED_IMAGE_MIME_SET.has(base)
}

/**
 * 构造 PATCH /api/v2/contacts/{peerUserId}/remark 请求体：
 * - 必填字符串，空串 "" 表示清空，严禁传 null
 */
export function buildRemarkPatchPayload(remark: string): RemarkPatchPayload {
  if (typeof remark !== 'string') {
    throw new Error('remark 必须为字符串（清空请传空串 ""，禁止传 null）')
  }
  const normalized = remark.trim()
  if (Array.from(normalized).length > 64) {
    throw new Error('备注长度不能超过 64 个字符')
  }
  return { remark: normalized }
}

/**
 * 构造 PATCH /api/v2/rooms/{roomId}/members/me 请求体（预留 M2 契约对齐）：
 * - 必填 memberEpoch 与 nicknameInRoom，空串 "" 表示清空，严禁传 null
 */
export function buildNicknameInRoomPatchPayload(
  memberEpoch: string,
  nicknameInRoom: string
): NicknameInRoomPatchPayload {
  if (!/^\d+$/.test(memberEpoch.trim())) {
    throw new Error(`无效的 memberEpoch: ${memberEpoch}`)
  }
  if (typeof nicknameInRoom !== 'string') {
    throw new Error('nicknameInRoom 必须为字符串（清空请传空串 ""，禁止传 null）')
  }
  const normalized = nicknameInRoom.trim()
  if (Array.from(normalized).length > 64) {
    throw new Error('群昵称长度不能超过 64 个字符')
  }
  return {
    memberEpoch: memberEpoch.trim(),
    nicknameInRoom: normalized
  }
}

export function resolveRoomDisplayName(nicknameInRoom: string | null | undefined, displayName: string): string {
  const nick = nicknameInRoom?.trim()
  return nick ? nick : displayName
}

export function isBotAccount(account: { id?: string | null; accountType?: string | null } | null | undefined): boolean {
  return account?.accountType === 'BOT' || Boolean(account?.id?.startsWith('bot_'))
}

/**
 * 构造 POST /api/v2/rooms/{roomId}/messages 请求体：
 * - 严格保留 #537 TEXT 无 @ 时的最小请求体字节语义（省略空 mentions 与缺失 inReplyTo，绝不发 null）
 * - IMAGE / FILE 上行 body 仅含 { attachmentId }
 */
export function buildSendMessagePayload(input: {
  clientMessageId: string
  memberEpoch: string
  kind: MessageKind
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

  let body: OutgoingMessageBody
  if (input.kind === 'TEXT') {
    const text = (input.body as TextMessageBody)?.text
    if (typeof text !== 'string' || !text.trim()) {
      throw new Error('消息正文不能为空')
    }
    if (Array.from(text).length > 32_768) {
      throw new Error('消息正文不能超过 32768 字符')
    }
    body = { text }
  } else {
    const attachmentId = (input.body as OutgoingAttachmentMessageBody)?.attachmentId?.trim()
    if (!attachmentId) {
      throw new Error(`${input.kind} 消息缺少 attachmentId`)
    }
    body = { attachmentId }
  }

  const payload: SendMessagePayload = {
    clientMessageId: clientId,
    memberEpoch,
    kind: input.kind,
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

export function buildRoomPreferencesPayload(input: {
  memberEpoch: string
  pinned?: boolean
  muted?: boolean
}): RoomPreferencesPatchPayload {
  const memberEpoch = input.memberEpoch.trim()
  if (!/^\d+$/.test(memberEpoch)) {
    throw new Error(`无效的 memberEpoch: ${input.memberEpoch}`)
  }
  const payload: RoomPreferencesPatchPayload = { memberEpoch }
  if (typeof input.pinned === 'boolean') {
    payload.pinned = input.pinned
  }
  if (typeof input.muted === 'boolean') {
    payload.muted = input.muted
  }
  if (payload.pinned === undefined && payload.muted === undefined) {
    throw new Error('至少需要传入 pinned 或 muted 布尔值')
  }
  return payload
}

export function isAttachmentMessageBody(body: unknown): body is AttachmentMessageBody {
  if (!body || typeof body !== 'object') return false
  const rec = body as Record<string, unknown>
  return (
    typeof rec.attachmentId === 'string' &&
    typeof rec.fileName === 'string' &&
    typeof rec.contentType === 'string' &&
    typeof rec.byteSize === 'number' &&
    Number.isInteger(rec.byteSize) &&
    typeof rec.sha256 === 'string' &&
    typeof rec.expiresAt === 'string'
  )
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
  if (isAttachmentMessageBody(body) && body.fileName) {
    return `[文件] ${body.fileName}`
  }
  return '[文件]'
}

export function serverMessageToLocalRecord(roomId: string, msg: ServerMessageDto): LocalMessageRecord {
  return {
    roomId,
    messageId: msg.messageId,
    seq: msg.seq,
    senderId: msg.senderId,
    senderType: msg.senderType,
    kind: msg.kind,
    bodyJson: JSON.stringify(msg.body),
    mentionsJson: msg.mentions && msg.mentions.length > 0 ? JSON.stringify(msg.mentions) : null,
    inReplyTo: msg.inReplyTo ?? null,
    clientMessageId: msg.clientMessageId ? msg.clientMessageId.toLowerCase() : null,
    committedAt: msg.committedAt
  }
}

export function outboxToCommittedRecord(
  outbox: LocalOutboxRecord,
  receipt: SendMessageReceiptDto,
  senderId: string
): LocalMessageRecord {
  return {
    roomId: outbox.roomId,
    messageId: receipt.messageId,
    seq: receipt.seq,
    senderId,
    senderType: 'HUMAN',
    kind: outbox.kind,
    bodyJson: outbox.bodyJson,
    mentionsJson: outbox.mentionsJson,
    inReplyTo: outbox.inReplyTo,
    clientMessageId: receipt.clientMessageId.toLowerCase(),
    committedAt: receipt.committedAt
  }
}

export const BOT_TERMINAL_STATES = new Set<string>([
  'OFFLINE',
  'ROUTE_UNCERTAIN',
  'DELIVERY_EXPIRED',
  'COMPLETED',
  'NO_REPLY',
  'FAILED',
  'CANCELLED',
  'REJECTED_PERMISSION'
])

export const BOT_RUNNING_STATES = new Set<string>(['QUEUED', 'RUNNING', 'UNKNOWN_AFTER_RESTART'])

export const BOT_ZERO_BUBBLE_TERMINAL_STATES = new Set<string>(['NO_REPLY', 'FAILED', 'CANCELLED'])

export function isBotTerminalState(state: string): boolean {
  return BOT_TERMINAL_STATES.has(state)
}

export function isBotRunningState(state: string): boolean {
  return BOT_RUNNING_STATES.has(state)
}

export function isBotZeroBubbleTerminalState(state: string): boolean {
  return BOT_ZERO_BUBBLE_TERMINAL_STATES.has(state)
}

export function isBotRefreshableTask(task: {
  state: string
  runId?: string | null
  refreshBlocked?: boolean
  temporarilyPaused?: boolean
}): boolean {
  return Boolean(task.runId && !isBotTerminalState(task.state) && !task.refreshBlocked && !task.temporarilyPaused)
}

export function buildCreateHostPayload(input: { displayName: string }): HostCreatePayload {
  if (typeof input.displayName !== 'string' || !input.displayName.trim()) {
    throw new Error('Host 名称不能为空')
  }
  const displayName = input.displayName.trim()
  if (Array.from(displayName).length > 100) {
    throw new Error('Host 名称长度不能超过 100 个字符')
  }
  return { displayName }
}

export function buildPatchHostPayload(input: { displayName?: string; enabled?: boolean }): HostPatchPayload {
  const payload: HostPatchPayload = {}
  if (input.displayName !== undefined) {
    if (typeof input.displayName !== 'string' || !input.displayName.trim()) {
      throw new Error('Host 名称不能为空')
    }
    const trimmed = input.displayName.trim()
    if (Array.from(trimmed).length > 100) {
      throw new Error('Host 名称长度不能超过 100 个字符')
    }
    payload.displayName = trimmed
  }
  if (input.enabled !== undefined) {
    if (typeof input.enabled !== 'boolean') {
      throw new Error('enabled 必须为布尔值')
    }
    payload.enabled = input.enabled
  }
  if (payload.displayName === undefined && payload.enabled === undefined) {
    throw new Error('至少需要更新一项 Host 配置')
  }
  return payload
}

function normalizeOptionalNullableString(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined
  if (value === null) return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

export function buildCreateBotPayload(input: {
  hostId: string
  displayName: string
  avatarUrl?: string | null
  description?: string | null
  persona?: string | null
  sharePolicy?: BotSharePolicy
  frameworkId?: string | null
  modelId?: string | null
  reasoningEffort?: string | null
  enabled?: boolean
}): BotCreatePayload {
  if (typeof input.hostId !== 'string' || !input.hostId.trim()) {
    throw new Error('所属 Host 不能为空')
  }
  if (typeof input.displayName !== 'string' || !input.displayName.trim()) {
    throw new Error('Bot 名称不能为空')
  }
  const displayName = input.displayName.trim()
  if (Array.from(displayName).length > 100) {
    throw new Error('Bot 名称长度不能超过 100 个字符')
  }

  const payload: BotCreatePayload = {
    hostId: input.hostId.trim(),
    displayName
  }
  if (input.avatarUrl !== undefined && input.avatarUrl !== null) {
    payload.avatarUrl = assertValidPersistentAvatarUrl(input.avatarUrl)
  }
  if (input.description !== undefined) {
    payload.description = normalizePublicDescription(input.description) ?? null
  }
  if (input.persona === null) {
    payload.persona = null
  } else if (typeof input.persona === 'string') {
    if (Array.from(input.persona).length > 16_000) {
      throw new Error('人设内容不能超过 16000 个字符')
    }
    if (input.persona.trim().length > 0) {
      payload.persona = input.persona
    }
  }
  if (input.sharePolicy !== undefined) {
    if (!isBotSharePolicy(input.sharePolicy)) {
      throw new Error(`无效的 sharePolicy: ${String(input.sharePolicy)}`)
    }
    payload.sharePolicy = input.sharePolicy
  }
  const frameworkId = normalizeOptionalNullableString(input.frameworkId)
  if (frameworkId !== undefined) {
    payload.frameworkId = frameworkId
  }
  const modelId = normalizeOptionalNullableString(input.modelId)
  if (modelId !== undefined) {
    payload.modelId = modelId
  }
  const reasoningEffort = normalizeOptionalNullableString(input.reasoningEffort)
  if (reasoningEffort !== undefined) {
    payload.reasoningEffort = reasoningEffort
  }
  if (typeof input.enabled === 'boolean') {
    payload.enabled = input.enabled
  }
  return payload
}

export function buildPatchBotPayload(input: {
  displayName?: string
  avatarUrl?: string | null
  description?: string | null
  persona?: string | null
  sharePolicy?: BotSharePolicy
  frameworkId?: string | null
  modelId?: string | null
  reasoningEffort?: string | null
  enabled?: boolean
}): BotPatchPayload {
  const payload: BotPatchPayload = {}
  if (input.displayName !== undefined) {
    if (typeof input.displayName !== 'string' || !input.displayName.trim()) {
      throw new Error('Bot 名称不能为空')
    }
    const trimmed = input.displayName.trim()
    if (Array.from(trimmed).length > 100) {
      throw new Error('Bot 名称长度不能超过 100 个字符')
    }
    payload.displayName = trimmed
  }
  if (input.avatarUrl !== undefined) {
    if (input.avatarUrl === null) {
      payload.avatarUrl = null
    } else if (typeof input.avatarUrl === 'string') {
      payload.avatarUrl = assertValidPersistentAvatarUrl(input.avatarUrl)
    } else {
      throw new Error('avatarUrl 必须为受信任的持久头像路径或 null')
    }
  }
  if (input.description !== undefined) {
    payload.description = normalizePublicDescription(input.description) ?? null
  }
  if (input.persona !== undefined) {
    if (input.persona === null) {
      payload.persona = null
    } else if (typeof input.persona === 'string') {
      if (Array.from(input.persona).length > 16_000) {
        throw new Error('人设内容不能超过 16000 个字符')
      }
      payload.persona = input.persona.trim().length > 0 ? input.persona : null
    } else {
      throw new Error('persona 必须为字符串或 null')
    }
  }
  if (input.sharePolicy !== undefined) {
    if (!isBotSharePolicy(input.sharePolicy)) {
      throw new Error(`无效的 sharePolicy: ${String(input.sharePolicy)}`)
    }
    payload.sharePolicy = input.sharePolicy
  }
  const frameworkId = normalizeOptionalNullableString(input.frameworkId)
  if (frameworkId !== undefined) {
    payload.frameworkId = frameworkId
  }
  const modelId = normalizeOptionalNullableString(input.modelId)
  if (modelId !== undefined) {
    payload.modelId = modelId
  }
  const reasoningEffort = normalizeOptionalNullableString(input.reasoningEffort)
  if (reasoningEffort !== undefined) {
    payload.reasoningEffort = reasoningEffort
  }
  if (input.enabled !== undefined) {
    if (typeof input.enabled !== 'boolean') {
      throw new Error('enabled 必须为布尔值')
    }
    payload.enabled = input.enabled
  }
  if (
    payload.displayName === undefined &&
    payload.avatarUrl === undefined &&
    payload.description === undefined &&
    payload.persona === undefined &&
    payload.sharePolicy === undefined &&
    payload.frameworkId === undefined &&
    payload.modelId === undefined &&
    payload.reasoningEffort === undefined &&
    payload.enabled === undefined
  ) {
    throw new Error('至少需要更新一项 Bot 配置')
  }
  return payload
}
