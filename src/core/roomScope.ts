import type { ParentRoomType, RoomType } from '@/platform/contracts/storage'

export interface RoomScopeLike {
  roomId?: string | null
  roomType?: RoomType | string | null
  parentRoomId?: string | null
  parentRoomType?: ParentRoomType | string | null
}

export function isTopicRoom(room: RoomScopeLike | null | undefined): boolean {
  return room?.roomType === 'TOPIC'
}

export function isGroupScopedRoom(room: RoomScopeLike | null | undefined): boolean {
  if (!room) return false
  if (room.roomType === 'GROUP') return true
  return room.roomType === 'TOPIC' && room.parentRoomType === 'GROUP'
}

export function isDirectScopedRoom(room: RoomScopeLike | null | undefined): boolean {
  if (!room) return false
  if (room.roomType === 'DIRECT') return true
  return room.roomType === 'TOPIC' && room.parentRoomType === 'DIRECT'
}

export function resolveGovernanceRoomId(room: RoomScopeLike | null | undefined): string | null {
  if (!room) return null
  if (room.roomType === 'TOPIC' && room.parentRoomId) {
    return room.parentRoomId
  }
  return room.roomId ?? null
}
