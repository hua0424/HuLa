import { formatMessagePreviewText } from '@/core/messageBody'
import type { V2BotTaskEntry } from '@/core/stores/bot'
import type {
  BotDetail,
  ContactItemDto,
  HostSummary,
  NotificationItemDto,
  RoomMemberDto,
  RoomSummaryDto,
  ServerMessageDto,
  V2RoomView,
  V2TimelineItem
} from '@/core/types'
import type { PublicUser } from '@/platform/contracts/auth'
import type { LocalMessageRecord } from '@/platform/contracts/storage'

export function makeDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

export function makePublicUser(overrides: Partial<PublicUser> = {}): PublicUser {
  return {
    id: 'usr_bob_02',
    username: 'bob',
    displayName: 'Bob',
    avatarUrl: null,
    accountType: 'HUMAN',
    ...overrides
  }
}

export function makeHostSummary(overrides: Partial<HostSummary> = {}): HostSummary {
  return {
    hostId: 'h_alpha',
    ownerId: 'usr_alice_01',
    displayName: '开发机 Host',
    secretVersion: 1,
    enabled: true,
    online: true,
    osPlatform: 'win32',
    osArch: 'x64',
    frameworks: [],
    catalogVersion: '1',
    botCount: 0,
    lastSeenAt: '2026-12-20T12:00:00.000Z',
    createdAt: '2026-12-20T12:00:00.000Z',
    updatedAt: '2026-12-20T12:00:00.000Z',
    ...overrides
  }
}

export function makeBotDetail(overrides: Partial<BotDetail> = {}): BotDetail {
  return {
    botId: 'bot_owner_1',
    hostId: 'h_alpha',
    ownerId: 'usr_alice_01',
    displayName: '我的代码助手',
    avatarUrl: null,
    persona: '严谨简洁',
    frameworkId: null,
    modelId: null,
    reasoningEffort: null,
    configVersion: '1',
    contextGeneration: '1',
    enabled: true,
    createdAt: '2026-12-20T12:00:00.000Z',
    updatedAt: '2026-12-20T12:00:00.000Z',
    ...overrides
  }
}

export function makeBotContact(bot: BotDetail): ContactItemDto {
  return {
    user: {
      id: bot.botId,
      username: `bot_${bot.botId}`,
      displayName: bot.displayName,
      avatarUrl: bot.avatarUrl,
      accountType: 'BOT'
    },
    remark: null
  }
}

export function makeRoomSummary(overrides: Partial<RoomSummaryDto> = {}): RoomSummaryDto {
  return {
    roomId: 'room_1',
    roomType: 'GROUP',
    peerUserId: null,
    name: 'Test Group',
    avatarUrl: null,
    ownerId: 'usr_alice_01',
    updatedAt: '2026-12-20T10:00:00.000Z',
    memberEpoch: '1',
    membershipVersion: '1',
    joinAfterSeq: '0',
    roomLastSeq: '10',
    readSeq: '10',
    pinned: false,
    muted: false,
    remark: null,
    previewMessage: null,
    visibleUnreadCount: 0,
    ...overrides
  }
}

export function makeRoomView(overrides: Partial<V2RoomView> = {}): V2RoomView {
  const name = overrides.name ?? 'Test Group'
  return {
    roomId: 'room_1',
    roomType: 'GROUP',
    name,
    avatarUrl: null,
    peerUserId: null,
    ownerId: 'usr_alice_01',
    memberEpoch: '1',
    membershipVersion: '1',
    joinAfterSeq: '0',
    pinned: false,
    muted: false,
    roomLastSeq: '10',
    serverUnreadCount: 0,
    previewJson: null,
    updatedAt: '2026-12-20T10:00:00.000Z',
    readSeq: '10',
    remark: null,
    peerUser: null,
    displayName: overrides.displayName ?? name,
    displayAvatarUrl: null,
    previewText: '',
    unreadCount: 0,
    ...overrides
  }
}

export function makeRoomMember(overrides: Partial<RoomMemberDto> = {}): RoomMemberDto {
  const userId = overrides.userId ?? overrides.user?.id ?? 'usr_bob_02'
  return {
    userId,
    role: 'MEMBER',
    memberEpoch: '1',
    nicknameInRoom: null,
    user: overrides.user ?? makePublicUser({ id: userId }),
    ...overrides
  }
}

export function makeServerMessage(overrides: Partial<ServerMessageDto> = {}): ServerMessageDto {
  const seq = overrides.seq ?? '1'
  const senderId = overrides.senderId ?? 'usr_alice_01'
  return {
    messageId: overrides.messageId ?? `m_${seq}`,
    seq,
    senderId,
    senderType: overrides.senderType ?? (senderId.startsWith('bot_') ? 'BOT' : 'HUMAN'),
    kind: 'TEXT',
    body: { text: `msg-${seq}` },
    mentions: [],
    inReplyTo: null,
    committedAt: '2026-12-20T10:00:00.000Z',
    ...overrides
  }
}

export function makeLocalMessage(overrides: Partial<LocalMessageRecord> = {}): LocalMessageRecord {
  const roomId = overrides.roomId ?? 'room_1'
  const seq = overrides.seq ?? '1'
  const senderId = overrides.senderId ?? 'usr_alice_01'
  return {
    roomId,
    messageId: overrides.messageId ?? `m_${roomId}_${seq}`,
    seq,
    senderId,
    senderType: overrides.senderType ?? (senderId.startsWith('bot_') ? 'BOT' : 'HUMAN'),
    kind: 'TEXT',
    bodyJson: JSON.stringify({ text: `msg-${seq}` }),
    mentionsJson: null,
    inReplyTo: null,
    clientMessageId: null,
    committedAt: '2026-12-20T10:00:00.000Z',
    ...overrides
  }
}

export function makeTimelineItem(overrides: Partial<V2TimelineItem> = {}): V2TimelineItem {
  const messageId = overrides.messageId !== undefined ? overrides.messageId : 'm_1'
  const kind = overrides.kind ?? 'TEXT'
  const body = overrides.body ?? { text: overrides.text ?? 'Hello' }
  const text = overrides.text ?? formatMessagePreviewText(kind, body)
  const committedAt = overrides.committedAt !== undefined ? overrides.committedAt : '2026-12-20T10:00:00.000Z'
  return {
    key: overrides.key ?? (messageId ? `msg:${messageId}` : `client:${overrides.clientMessageId ?? 'cid_1'}`),
    roomId: 'room_1',
    messageId,
    clientMessageId: null,
    seq: '1',
    senderId: 'usr_alice_01',
    senderType: 'HUMAN',
    kind,
    body,
    text,
    mentions: [],
    inReplyTo: null,
    committedAt,
    createdAtMs: committedAt ? Date.parse(committedAt) : 1_798_000_000_000,
    isSelf: true,
    status: 'SENT',
    errorCode: null,
    ...overrides
  }
}

export function makeTaskEntry(overrides: Partial<V2BotTaskEntry> = {}): V2BotTaskEntry {
  const ts = Date.parse('2026-12-20T10:00:00.000Z')
  return {
    deliveryId: 'd_1',
    messageId: 'm_1',
    targetBotId: 'bot_1',
    state: 'RUNNING',
    version: '2',
    runId: 'run_1',
    lastHeartbeatAt: '2026-12-20T10:00:00.000Z',
    awaitingConfirmation: false,
    replyMessageId: null,
    failureCode: null,
    failureSummary: null,
    handoverDeadline: null,
    roomId: 'room_1',
    memberEpoch: '1',
    firstSeenAtMs: ts,
    updatedAtMs: ts,
    localUpdateSeq: 1,
    refreshing: false,
    refreshNotice: null,
    refreshBlocked: false,
    temporarilyPaused: false,
    statusUnconfirmed: false,
    ...overrides
  }
}

export function makeNotificationItem(overrides: Partial<NotificationItemDto> = {}): NotificationItemDto {
  return {
    notificationId: 'notif_1',
    kind: 'CONTACT_REQUEST',
    subjectId: 'req_1',
    actorId: 'usr_bob_02',
    status: 'PENDING',
    version: '1',
    createdAt: '2026-12-20T10:00:00.000Z',
    seenAt: null,
    ...overrides
  }
}
