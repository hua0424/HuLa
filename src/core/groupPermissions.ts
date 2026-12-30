import { isGroupScopedRoom } from '@/core/roomScope'
import {
  isBotAccount,
  type RoomMemberDto,
  type RoomMemberRole,
  type RoomSummaryDto,
  type V2RoomView
} from '@/core/types'

export { isDirectScopedRoom, isGroupScopedRoom, isTopicRoom, resolveGovernanceRoomId } from '@/core/roomScope'

export type GroupMemberRole = 'OWNER' | 'ADMIN' | 'MEMBER' | 'BOT'

export interface GroupMuteDurationPreset {
  readonly key: '10m' | '1h' | '1d' | 'permanent'
  readonly label: string
  readonly durationSeconds: number | null
}

export const GROUP_MUTE_DURATION_PRESETS: readonly GroupMuteDurationPreset[] = [
  { key: '10m', label: '10 分钟', durationSeconds: 600 },
  { key: '1h', label: '1 小时', durationSeconds: 3600 },
  { key: '1d', label: '1 天', durationSeconds: 86400 },
  { key: 'permanent', label: '永久', durationSeconds: null }
] as const

export const PERMANENT_MUTE_THRESHOLD_MS = Date.UTC(9999, 0, 1)

export interface GroupPermissions {
  isOwner: boolean
  isAdmin: boolean
  isManager: boolean
  canEditGroupInfo: boolean
  canToggleAllMuted: boolean
  canManageAdmins: boolean
  canTransferOwner: boolean
  canDissolveGroup: boolean
  canLeaveGroup: boolean
}

export interface MemberManagePermissions {
  canSetAdmin: boolean
  canRemoveAdmin: boolean
  canTransferOwnerTo: boolean
  canMuteOrUnmute: boolean
  canKick: boolean
}

export type CurrentUserMuteReason = 'MEMBER_MUTED' | 'ROOM_MUTED' | null

export interface CurrentUserMuteState {
  blocked: boolean
  reason: CurrentUserMuteReason
  until: string | null
  isPermanent: boolean
}

function normalizeGroupMemberRole(raw: RoomMemberRole | null | undefined): GroupMemberRole | null {
  if (raw === 'OWNER') return 'OWNER'
  if (raw === 'ADMIN') return 'ADMIN'
  if (raw === 'MEMBER') return 'MEMBER'
  if (raw === 'BOT') return 'BOT'
  return null
}

export function isPermanentMuteUntil(until?: string | null): boolean {
  if (typeof until !== 'string') return false
  const trimmed = until.trim()
  if (!trimmed) return false
  const parsed = Date.parse(trimmed)
  return Number.isFinite(parsed) && parsed >= PERMANENT_MUTE_THRESHOLD_MS
}

export function resolveMyGroupRole(
  room: Pick<RoomSummaryDto, 'ownerId' | 'myRole'> | Pick<V2RoomView, 'ownerId' | 'myRole'> | null | undefined,
  currentUserId: string | null | undefined,
  members?: readonly Pick<RoomMemberDto, 'userId' | 'role'>[] | null
): GroupMemberRole {
  const fromRoom = normalizeGroupMemberRole(room?.myRole)
  if (fromRoom) return fromRoom
  if (currentUserId && room?.ownerId === currentUserId) {
    return 'OWNER'
  }
  if (currentUserId && Array.isArray(members)) {
    const matched = members.find((member) => member.userId === currentUserId)
    const fromMember = normalizeGroupMemberRole(matched?.role)
    if (fromMember) return fromMember
  }
  return 'MEMBER'
}

export function deriveGroupPermissions(role: GroupMemberRole): GroupPermissions {
  const isOwner = role === 'OWNER'
  const isAdmin = role === 'ADMIN'
  const isManager = isOwner || isAdmin
  return {
    isOwner,
    isAdmin,
    isManager,
    canEditGroupInfo: isManager,
    canToggleAllMuted: isManager,
    canManageAdmins: isOwner,
    canTransferOwner: isOwner,
    canDissolveGroup: isOwner,
    canLeaveGroup: !isOwner
  }
}

const NO_MEMBER_MANAGE_PERMISSIONS: MemberManagePermissions = {
  canSetAdmin: false,
  canRemoveAdmin: false,
  canTransferOwnerTo: false,
  canMuteOrUnmute: false,
  canKick: false
}

export function deriveMemberManagePermissions(
  actorRole: GroupMemberRole,
  actorId: string | null | undefined,
  target: Pick<RoomMemberDto, 'userId' | 'role' | 'user'> | null | undefined
): MemberManagePermissions {
  if (!target || (actorId && target.userId === actorId)) {
    return { ...NO_MEMBER_MANAGE_PERMISSIONS }
  }

  const targetIsBot = target.role === 'BOT' || isBotAccount(target.user)

  if (actorRole === 'OWNER') {
    const isManageableTarget = target.role === 'ADMIN' || target.role === 'MEMBER' || target.role === 'BOT'
    return {
      canSetAdmin: target.role === 'MEMBER' && !targetIsBot,
      canRemoveAdmin: target.role === 'ADMIN',
      canTransferOwnerTo: target.role !== 'OWNER' && !targetIsBot,
      canMuteOrUnmute: isManageableTarget,
      canKick: isManageableTarget
    }
  }

  if (actorRole === 'ADMIN') {
    const isManageableTarget = target.role === 'MEMBER' || target.role === 'BOT'
    return {
      canSetAdmin: false,
      canRemoveAdmin: false,
      canTransferOwnerTo: false,
      canMuteOrUnmute: isManageableTarget,
      canKick: isManageableTarget
    }
  }

  return { ...NO_MEMBER_MANAGE_PERMISSIONS }
}

function getMemberDisplayRank(member: Pick<RoomMemberDto, 'role' | 'user'>): number {
  if (member.role === 'BOT' || isBotAccount(member.user)) return 3
  if (member.role === 'OWNER') return 0
  if (member.role === 'ADMIN') return 1
  return 2
}

export function sortGroupMembersForDisplay<T extends Pick<RoomMemberDto, 'role' | 'user'>>(members: readonly T[]): T[] {
  return members
    .map((member, index) => ({ member, index, rank: getMemberDisplayRank(member) }))
    .sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.index - b.index))
    .map((entry) => entry.member)
}

export function isMemberCurrentlyMuted(speakMutedUntil?: string | null, nowMs = Date.now()): boolean {
  if (typeof speakMutedUntil !== 'string') return false
  const trimmed = speakMutedUntil.trim()
  if (!trimmed) return false
  const parsed = Date.parse(trimmed)
  return Number.isFinite(parsed) && parsed > nowMs
}

export function deriveCurrentUserMuteState(
  room:
    | Pick<RoomSummaryDto, 'roomType' | 'parentRoomType' | 'allMuted' | 'mySpeakMutedUntil'>
    | Pick<V2RoomView, 'roomType' | 'parentRoomType' | 'allMuted' | 'mySpeakMutedUntil'>
    | null
    | undefined,
  role: GroupMemberRole,
  nowMs = Date.now()
): CurrentUserMuteState {
  if (!room || !isGroupScopedRoom(room)) {
    return { blocked: false, reason: null, until: null, isPermanent: false }
  }

  if (isMemberCurrentlyMuted(room.mySpeakMutedUntil, nowMs)) {
    const until = room.mySpeakMutedUntil ?? null
    return {
      blocked: true,
      reason: 'MEMBER_MUTED',
      until,
      isPermanent: isPermanentMuteUntil(until)
    }
  }

  if (Boolean(room.allMuted) && role !== 'OWNER' && role !== 'ADMIN') {
    return {
      blocked: true,
      reason: 'ROOM_MUTED',
      until: null,
      isPermanent: false
    }
  }

  return { blocked: false, reason: null, until: null, isPermanent: false }
}

export function formatMuteUntilLabel(until: string | null, isPermanent?: boolean): string {
  if (isPermanent || isPermanentMuteUntil(until)) {
    return '永久'
  }
  if (!until) return ''
  const parsed = Date.parse(until)
  if (!Number.isFinite(parsed)) {
    return until
  }
  const dt = new Date(parsed)
  const year = dt.getFullYear()
  const month = String(dt.getMonth() + 1).padStart(2, '0')
  const day = String(dt.getDate()).padStart(2, '0')
  const hours = String(dt.getHours()).padStart(2, '0')
  const minutes = String(dt.getMinutes()).padStart(2, '0')
  return `${year}-${month}-${day} ${hours}:${minutes}`
}
