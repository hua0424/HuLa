import type { AccountType } from '@/platform/contracts/auth'

export type RoomType = 'DIRECT' | 'GROUP' | 'TOPIC'
export type ParentRoomType = 'DIRECT' | 'GROUP'
export type MessageKind = 'TEXT' | 'IMAGE' | 'FILE' | 'MIXED'
export type OutboxStatus = 'SENDING' | 'FAILED'
export type LocalRoomMemberRole = 'OWNER' | 'ADMIN' | 'MEMBER' | 'BOT' | (string & {})

export interface StorageScope {
  deploymentKey: string
  /** 使用 V2Account.id 作为内部账号分区键（不假设纯数字） */
  accountId: string
  sessionEpoch: number
}

export interface LocalRoomRecord {
  roomId: string
  roomType: RoomType
  parentRoomId?: string | null
  parentRoomType?: ParentRoomType | null
  creatorId?: string | null
  lastMentionSeq?: string | null
  name: string
  avatarUrl: string | null
  announcement?: string | null
  peerUserId: string | null
  ownerId: string | null
  myRole?: LocalRoomMemberRole | null
  allMuted?: boolean
  mySpeakMutedUntil?: string | null
  memberEpoch: string
  membershipVersion: string
  joinAfterSeq?: string | null
  pinned: boolean
  muted: boolean
  roomLastSeq: string
  serverUnreadCount: number
  previewJson: string | null
  updatedAt: string
}

export interface LocalMessageRecord {
  roomId: string
  messageId: string
  seq: string
  senderId: string
  senderType: AccountType
  kind: MessageKind
  bodyJson: string
  mentionsJson: string | null
  inReplyTo: string | null
  clientMessageId: string | null
  committedAt: string
}

export interface LocalOutboxRecord {
  clientMessageId: string
  roomId: string
  memberEpoch: string
  kind: MessageKind
  bodyJson: string
  mentionsJson: string | null
  inReplyTo: string | null
  status: OutboxStatus
  errorCode: string | null
  createdAt: number
}

export interface LocalContactRecord {
  userId: string
  username: string
  displayName: string
  avatarUrl: string | null
  accountType: AccountType
  remark: string | null
  blocked: boolean
  updatedAt: number
}

export interface LocalReadPositionRecord {
  roomId: string
  readSeq: string
  memberEpoch: string
}

export interface LocalAttachmentRecord {
  attachmentId: string
  roomId: string
  fileName: string
  contentType: string
  byteSize: number
  sha256: string | null
  /** 原生端为相对本地路径；H5 为 blobs IDB key 或空 */
  localPathOrKey: string | null
  cachedLocally: boolean
  expiresAt: string | null
  downloadedAt: number
}

export interface ListRoomMessagesParams {
  roomId: string
  beforeSeq?: string
  limit: number
}

export interface StoragePort {
  /** 打开并绑定指定部署+账号分区（与当前 sessionEpoch 绑定）；失败不发布可用状态 */
  openScope(scope: StorageScope): Promise<void>
  /** 关闭当前分区连接并释放资源（切号/登出调用） */
  closeScope(sessionEpoch: number): Promise<void>

  // 会话列表与偏好
  upsertRooms(rooms: LocalRoomRecord[], epoch: number): Promise<void>
  listRooms(epoch: number): Promise<LocalRoomRecord[]>
  deleteRoom(roomId: string, epoch: number): Promise<void>

  // 消息（按 (roomId, messageId) 去重、BigInt(seq) 升序分页读取）
  upsertMessages(messages: LocalMessageRecord[], epoch: number): Promise<void>
  listRoomMessages(params: ListRoomMessagesParams, epoch: number): Promise<LocalMessageRecord[]>
  deleteRoomMessagesUpToSeq(roomId: string, maxSeqInclusive: string, epoch: number): Promise<void>

  // 待发队列（24h clientMessageId 幂等恢复）
  putOutboxItem(item: LocalOutboxRecord, epoch: number): Promise<void>
  removeOutboxItem(clientMessageId: string, epoch: number): Promise<void>
  listOutboxItems(roomId: string | undefined, epoch: number): Promise<LocalOutboxRecord[]>

  // 联系人与已读游标
  upsertContacts(contacts: LocalContactRecord[], epoch: number): Promise<void>
  listContacts(epoch: number): Promise<LocalContactRecord[]>
  deleteContact(userId: string, epoch: number): Promise<void>
  replaceContacts(contacts: LocalContactRecord[], epoch: number): Promise<void>
  upsertReadPosition(roomId: string, readSeq: string, memberEpoch: string, epoch: number): Promise<void>
  getReadPosition(roomId: string, epoch: number): Promise<LocalReadPositionRecord | null>
  listReadPositions(epoch: number): Promise<LocalReadPositionRecord[]>

  // 本地附件索引
  upsertAttachmentMeta(meta: LocalAttachmentRecord, epoch: number): Promise<void>
  getAttachmentMeta(attachmentId: string, epoch: number): Promise<LocalAttachmentRecord | null>

  // 分区内轻量 KV
  getMeta(key: string, epoch: number): Promise<string | null>
  setMeta(key: string, value: string, epoch: number): Promise<void>
  deleteMeta(key: string, epoch: number): Promise<void>

  /** 可选配额告警订阅（H5 端实现，原生端可省略） */
  onQuotaWarning?(listener: (message: string) => void): () => void
}
