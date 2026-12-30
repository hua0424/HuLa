import { isGroupScopedRoom } from '@/core/roomScope'
import { type RoomMemberDto, resolveRoomDisplayName } from '@/core/types'
import type { PublicUser } from '@/platform/contracts/auth'
import type { ParentRoomType, RoomType } from '@/platform/contracts/storage'

export interface ResolveAccountLabelOptions {
  member?: Pick<RoomMemberDto, 'nicknameInRoom' | 'user'> | null
  remark?: string | null
  user?: Pick<PublicUser, 'displayName' | 'username'> | null
  botDisplayName?: string | null
  peerUser?: Pick<PublicUser, 'id' | 'displayName' | 'username'> | null
  directRoomName?: string | null
  currentUserId?: string | null
  selfFallback?: string
}

export function resolveAccountLabel(userId: string, opts: ResolveAccountLabelOptions = {}): string {
  if (opts.member) {
    return resolveRoomDisplayName(opts.member.nicknameInRoom, opts.member.user.displayName)
  }
  const trimmedRemark = opts.remark?.trim()
  if (trimmedRemark) {
    return trimmedRemark
  }
  if (opts.user?.displayName || opts.user?.username) {
    return opts.user.displayName || opts.user.username
  }
  if (opts.botDisplayName) {
    return opts.botDisplayName
  }
  if (opts.peerUser?.id === userId && (opts.peerUser.displayName || opts.peerUser.username)) {
    return opts.peerUser.displayName || opts.peerUser.username
  }
  if (opts.directRoomName) {
    return opts.directRoomName
  }
  if (opts.currentUserId && userId === opts.currentUserId && opts.selfFallback) {
    return opts.selfFallback
  }
  return userId
}

export function formatBotTerminalTitle(
  room:
    | { roomId: string; roomType: RoomType; parentRoomType?: ParentRoomType | null; name?: string | null }
    | null
    | undefined,
  botLabel: string
): string {
  return isGroupScopedRoom(room) ? `${room?.name || room?.roomId} · ${botLabel}` : botLabel
}
