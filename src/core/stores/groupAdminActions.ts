import { getV2CoreContext } from '@/core/context'
import type {
  BotNicknameInRoomResponseDto,
  CreateGroupResponseDto,
  GroupAdminRoleResponseDto,
  GroupDissolveResponseDto,
  GroupMemberMuteResponseDto,
  GroupTransferOwnerResponseDto,
  LeaveRoomResponseDto,
  NicknameInRoomResponseDto,
  RemoveRoomMemberResponseDto,
  RoomBotConfigItemDto,
  RoomInviteResponseDto,
  RoomMemberDto,
  UpdateRoomBotConfigPayload,
  UpdateRoomBotConfigResponseDto,
  UpdateRoomResponseDto
} from '@/core/types'
import type { PickedFile } from '@/platform/contracts/file'
import { V2HttpError } from '@/platform/contracts/http'
import type { LocalRoomRecord } from '@/platform/contracts/storage'

export interface ChatGroupAdminHost {
  getRoomLifecycleGen: (roomId: string) => number
  getRoom: (roomId: string) => LocalRoomRecord | undefined
  patchRoom: (roomId: string, room: LocalRoomRecord) => void
  patchMembers: (roomId: string, updater: (current: RoomMemberDto[]) => RoomMemberDto[]) => void
  evictRoomLocalState: (roomId: string, epoch: number) => Promise<void>
  syncRooms: (expectedEpoch?: number) => Promise<unknown>
  selectRoom: (roomId: string) => Promise<void>
  loadRoomMembers: (
    roomId: string,
    options?: { cursor?: string; reset?: boolean; expectedEpoch?: number }
  ) => Promise<RoomMemberDto[]>
}

function isRoomForbiddenError(error: unknown): boolean {
  return error instanceof V2HttpError && error.status === 404 && error.code === 'ROOM_FORBIDDEN'
}

export function createGroupAdminActions(host: ChatGroupAdminHost) {
  const createGroup = async (input: {
    name: string
    avatarUrl?: string | null
    avatarFile?: PickedFile | null
  }): Promise<CreateGroupResponseDto> => {
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    let avatarUrl = input.avatarUrl ?? undefined
    if (input.avatarFile) {
      const uploaded = await ctx.platform.file.uploadAvatar({
        file: input.avatarFile,
        sessionEpoch: epoch
      })
      ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.createGroup.afterAvatar')
      avatarUrl = uploaded.avatarUrl
    }
    const resp = await ctx.api.createGroupRoom({ name: input.name, avatarUrl }, epoch)
    ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.createGroup')
    await host.syncRooms(epoch)
    ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.createGroup.afterSync')
    await host.selectRoom(resp.data.roomId)
    return resp.data
  }

  const updateGroupInfo = async (
    roomId: string,
    patch: {
      name?: string
      avatarUrl?: string | null
      avatarFile?: PickedFile | null
      allMuted?: boolean
      announcement?: string | null
    }
  ): Promise<UpdateRoomResponseDto> => {
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    const capturedLifecycleGen = host.getRoomLifecycleGen(roomId)
    let avatarUrl = patch.avatarUrl
    if (patch.avatarFile) {
      const uploaded = await ctx.platform.file.uploadAvatar({
        file: patch.avatarFile,
        sessionEpoch: epoch
      })
      ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.updateGroupInfo.afterAvatar')
      avatarUrl = uploaded.avatarUrl
    }
    let resp: Awaited<ReturnType<typeof ctx.api.updateRoom>>
    try {
      resp = await ctx.api.updateRoom(
        roomId,
        { name: patch.name, avatarUrl, allMuted: patch.allMuted, announcement: patch.announcement },
        epoch
      )
    } catch (error) {
      if (
        isRoomForbiddenError(error) &&
        ctx.platform.sessionEpoch.isCurrent(epoch) &&
        host.getRoomLifecycleGen(roomId) === capturedLifecycleGen
      ) {
        await host.evictRoomLocalState(roomId, epoch)
      }
      throw error
    }
    ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.updateGroupInfo')
    if (host.getRoomLifecycleGen(roomId) !== capturedLifecycleGen) {
      return resp.data
    }
    const existing = host.getRoom(roomId)
    if (existing) {
      const nextAllMuted =
        resp.data.allMuted !== undefined
          ? resp.data.allMuted
          : patch.allMuted !== undefined
            ? patch.allMuted
            : existing.allMuted
      const nextAnnouncement =
        resp.data.announcement !== undefined
          ? resp.data.announcement
          : patch.announcement !== undefined
            ? patch.announcement
            : existing.announcement
      const updated: LocalRoomRecord = {
        ...existing,
        name: resp.data.name ?? existing.name,
        avatarUrl: resp.data.avatarUrl !== undefined ? resp.data.avatarUrl : existing.avatarUrl,
        ...(nextAnnouncement !== undefined ? { announcement: nextAnnouncement } : {}),
        ...(nextAllMuted !== undefined ? { allMuted: nextAllMuted } : {}),
        membershipVersion: resp.data.membershipVersion
      }
      host.patchRoom(roomId, updated)
      await ctx.platform.storage.upsertRooms([updated], epoch).catch(() => {})
    }
    return resp.data
  }

  const updateRoomAnnouncement = async (
    roomId: string,
    announcement: string | null
  ): Promise<UpdateRoomResponseDto> => {
    return await updateGroupInfo(roomId, { announcement })
  }

  const setGroupAllMuted = async (roomId: string, allMuted: boolean): Promise<UpdateRoomResponseDto> => {
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    const data = await updateGroupInfo(roomId, { allMuted })
    if (ctx.platform.sessionEpoch.isCurrent(epoch)) {
      await Promise.allSettled([
        host.syncRooms(epoch),
        host.loadRoomMembers(roomId, { reset: true, expectedEpoch: epoch })
      ])
    }
    return data
  }

  const runGroupManagementAction = async <T>(
    roomId: string,
    contextTag: string,
    action: (epoch: number) => Promise<{ data: T }>
  ): Promise<T> => {
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    const capturedLifecycleGen = host.getRoomLifecycleGen(roomId)
    let resp: { data: T }
    try {
      resp = await action(epoch)
    } catch (error) {
      if (
        isRoomForbiddenError(error) &&
        ctx.platform.sessionEpoch.isCurrent(epoch) &&
        host.getRoomLifecycleGen(roomId) === capturedLifecycleGen
      ) {
        await host.evictRoomLocalState(roomId, epoch)
      }
      throw error
    }
    ctx.platform.sessionEpoch.assertCurrent(epoch, contextTag)
    if (host.getRoomLifecycleGen(roomId) === capturedLifecycleGen) {
      await Promise.allSettled([
        host.syncRooms(epoch),
        host.loadRoomMembers(roomId, { reset: true, expectedEpoch: epoch })
      ])
    }
    return resp.data
  }

  const setGroupAdmin = async (roomId: string, targetUserId: string): Promise<GroupAdminRoleResponseDto> => {
    const ctx = getV2CoreContext()
    return await runGroupManagementAction(roomId, 'v2Chat.setGroupAdmin', (epoch) =>
      ctx.api.setGroupAdmin(roomId, targetUserId, epoch)
    )
  }

  const removeGroupAdmin = async (roomId: string, targetUserId: string): Promise<GroupAdminRoleResponseDto> => {
    const ctx = getV2CoreContext()
    return await runGroupManagementAction(roomId, 'v2Chat.removeGroupAdmin', (epoch) =>
      ctx.api.removeGroupAdmin(roomId, targetUserId, epoch)
    )
  }

  const muteGroupMember = async (
    roomId: string,
    targetUserId: string,
    durationSeconds: number | null
  ): Promise<GroupMemberMuteResponseDto> => {
    const ctx = getV2CoreContext()
    return await runGroupManagementAction(roomId, 'v2Chat.muteGroupMember', (epoch) =>
      ctx.api.muteGroupMember(roomId, targetUserId, durationSeconds, epoch)
    )
  }

  const unmuteGroupMember = async (roomId: string, targetUserId: string): Promise<GroupMemberMuteResponseDto> => {
    const ctx = getV2CoreContext()
    return await runGroupManagementAction(roomId, 'v2Chat.unmuteGroupMember', (epoch) =>
      ctx.api.unmuteGroupMember(roomId, targetUserId, epoch)
    )
  }

  const transferGroupOwner = async (roomId: string, targetUserId: string): Promise<GroupTransferOwnerResponseDto> => {
    const ctx = getV2CoreContext()
    return await runGroupManagementAction(roomId, 'v2Chat.transferGroupOwner', (epoch) =>
      ctx.api.transferGroupOwner(roomId, targetUserId, epoch)
    )
  }

  const dissolveGroup = async (roomId: string): Promise<GroupDissolveResponseDto> => {
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    const capturedLifecycleGen = host.getRoomLifecycleGen(roomId)
    try {
      const resp = await ctx.api.dissolveGroup(roomId, epoch)
      ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.dissolveGroup')
      await host.evictRoomLocalState(roomId, epoch)
      return resp.data
    } catch (error) {
      if (
        isRoomForbiddenError(error) &&
        ctx.platform.sessionEpoch.isCurrent(epoch) &&
        host.getRoomLifecycleGen(roomId) === capturedLifecycleGen
      ) {
        await host.evictRoomLocalState(roomId, epoch)
      }
      throw error
    }
  }

  const inviteMember = async (roomId: string, targetUserId: string): Promise<RoomInviteResponseDto> => {
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    const capturedLifecycleGen = host.getRoomLifecycleGen(roomId)
    let resp: Awaited<ReturnType<typeof ctx.api.inviteRoomMember>>
    try {
      resp = await ctx.api.inviteRoomMember(roomId, targetUserId, epoch)
    } catch (error) {
      if (
        isRoomForbiddenError(error) &&
        ctx.platform.sessionEpoch.isCurrent(epoch) &&
        host.getRoomLifecycleGen(roomId) === capturedLifecycleGen
      ) {
        await host.evictRoomLocalState(roomId, epoch)
      }
      throw error
    }
    ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.inviteMember')
    if (resp.data.status === 'JOINED') {
      await Promise.allSettled([
        host.syncRooms(epoch),
        host.loadRoomMembers(roomId, { reset: true, expectedEpoch: epoch })
      ])
    }
    return resp.data
  }

  const leaveGroup = async (roomId: string): Promise<LeaveRoomResponseDto> => {
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    const capturedLifecycleGen = host.getRoomLifecycleGen(roomId)
    const room = host.getRoom(roomId)
    const memberEpoch = room?.memberEpoch ?? '1'
    try {
      const resp = await ctx.api.leaveRoom(roomId, memberEpoch, epoch)
      ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.leaveGroup')
      await host.evictRoomLocalState(roomId, epoch)
      await host.syncRooms(epoch).catch(() => {})
      return resp.data
    } catch (error) {
      if (
        isRoomForbiddenError(error) &&
        ctx.platform.sessionEpoch.isCurrent(epoch) &&
        host.getRoomLifecycleGen(roomId) === capturedLifecycleGen
      ) {
        await host.evictRoomLocalState(roomId, epoch)
      } else if (error instanceof V2HttpError && error.code === 'MEMBER_EPOCH_STALE') {
        await host.syncRooms(epoch).catch(() => {})
      }
      throw error
    }
  }

  const removeMember = async (roomId: string, userId: string): Promise<RemoveRoomMemberResponseDto> => {
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    const capturedLifecycleGen = host.getRoomLifecycleGen(roomId)
    // 按裁定严禁自动重试踢人
    let resp: Awaited<ReturnType<typeof ctx.api.removeRoomMember>>
    try {
      resp = await ctx.api.removeRoomMember(roomId, userId, epoch)
    } catch (error) {
      if (
        isRoomForbiddenError(error) &&
        ctx.platform.sessionEpoch.isCurrent(epoch) &&
        host.getRoomLifecycleGen(roomId) === capturedLifecycleGen
      ) {
        await host.evictRoomLocalState(roomId, epoch)
      }
      throw error
    }
    ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.removeMember')
    if (host.getRoomLifecycleGen(roomId) === capturedLifecycleGen) {
      host.patchMembers(roomId, (currentMembers) => currentMembers.filter((m) => m.userId !== userId))
    }
    await Promise.allSettled([
      host.syncRooms(epoch),
      host.loadRoomMembers(roomId, { reset: true, expectedEpoch: epoch })
    ])
    return resp.data
  }

  const updateMyRoomNickname = async (roomId: string, nicknameInRoom: string): Promise<NicknameInRoomResponseDto> => {
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    const capturedLifecycleGen = host.getRoomLifecycleGen(roomId)
    const room = host.getRoom(roomId)
    const memberEpoch = room?.memberEpoch ?? '1'
    let resp: Awaited<ReturnType<typeof ctx.api.updateMyRoomNickname>>
    try {
      resp = await ctx.api.updateMyRoomNickname(roomId, memberEpoch, nicknameInRoom, epoch)
    } catch (error) {
      if (
        isRoomForbiddenError(error) &&
        ctx.platform.sessionEpoch.isCurrent(epoch) &&
        host.getRoomLifecycleGen(roomId) === capturedLifecycleGen
      ) {
        await host.evictRoomLocalState(roomId, epoch)
      }
      throw error
    }
    ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.updateMyRoomNickname')
    if (host.getRoomLifecycleGen(roomId) !== capturedLifecycleGen) {
      return resp.data
    }
    const selfId = ctx.platform.auth.getSession()?.account.id ?? ''
    if (selfId) {
      host.patchMembers(roomId, (currentMembers) =>
        currentMembers.map((m) => (m.userId === selfId ? { ...m, nicknameInRoom: resp.data.nicknameInRoom } : m))
      )
    }
    return resp.data
  }

  const updateGroupBotNickname = async (
    roomId: string,
    botId: string,
    nicknameInRoom: string | null
  ): Promise<BotNicknameInRoomResponseDto> => {
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    const capturedLifecycleGen = host.getRoomLifecycleGen(roomId)
    let resp: Awaited<ReturnType<typeof ctx.api.updateGroupBotNickname>>
    try {
      resp = await ctx.api.updateGroupBotNickname(roomId, botId, nicknameInRoom, epoch)
    } catch (error) {
      if (
        isRoomForbiddenError(error) &&
        ctx.platform.sessionEpoch.isCurrent(epoch) &&
        host.getRoomLifecycleGen(roomId) === capturedLifecycleGen
      ) {
        await host.evictRoomLocalState(roomId, epoch)
      }
      throw error
    }
    ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.updateGroupBotNickname')
    if (host.getRoomLifecycleGen(roomId) !== capturedLifecycleGen) {
      return resp.data
    }
    host.patchMembers(roomId, (currentMembers) =>
      currentMembers.map((m) => (m.userId === botId ? { ...m, nicknameInRoom: resp.data.nicknameInRoom } : m))
    )
    return resp.data
  }

  const loadRoomBotConfigs = async (roomId: string): Promise<RoomBotConfigItemDto[]> => {
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    const resp = await ctx.api.listRoomBotConfigs(roomId, epoch)
    ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.loadRoomBotConfigs')
    return resp.data.items ?? []
  }

  const updateRoomBotConfig = async (
    roomId: string,
    botId: string,
    patch: UpdateRoomBotConfigPayload
  ): Promise<UpdateRoomBotConfigResponseDto> => {
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    const resp = await ctx.api.updateRoomBotConfig(roomId, botId, patch, epoch)
    ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.updateRoomBotConfig')
    return resp.data
  }

  return {
    createGroup,
    updateGroupInfo,
    updateRoomAnnouncement,
    setGroupAllMuted,
    setGroupAdmin,
    removeGroupAdmin,
    muteGroupMember,
    unmuteGroupMember,
    transferGroupOwner,
    dissolveGroup,
    inviteMember,
    leaveGroup,
    removeMember,
    updateMyRoomNickname,
    updateGroupBotNickname,
    loadRoomBotConfigs,
    updateRoomBotConfig
  }
}
