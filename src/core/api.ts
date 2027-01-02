import { resolveV2ApiUrl } from '@/config/deployment'
import { type M1EvidenceRecorder, sharedM1EvidenceRecorder } from '@/core/m1Evidence'
import {
  type AddTopicMembersResponseDto,
  type BatchUsersResponseDto,
  type BlockItemDto,
  type BlockListResponseDto,
  type BotAccessResponseDto,
  type BotCreateResponseDto,
  type BotHistorySessionsPageDto,
  type BotHistoryTurnsPageDto,
  type BotListResponseDto,
  type BotNicknameInRoomResponseDto,
  type BotPatchResponseDto,
  type BotRunRefreshResponseDto,
  type BotRuntimeMetaDto,
  type BotSharePolicy,
  type BotTasksStatusResponseDto,
  buildBotNicknameInRoomPatchPayload,
  buildCreateBotPayload,
  buildCreateGroupPayload,
  buildCreateHostPayload,
  buildCreateTopicPayload,
  buildNicknameInRoomPatchPayload,
  buildPatchBotPayload,
  buildPatchHostPayload,
  buildProfilePatchPayload,
  buildRemarkPatchPayload,
  buildRoomPreferencesPayload,
  buildSendMessagePayload,
  buildUpdateRoomBotConfigPayload,
  buildUpdateRoomPayload,
  buildUpdateTopicBotWorkspacePayload,
  buildUpdateTopicPayload,
  type CancelBotTaskResponseDto,
  type ContactListPageDto,
  type ContactRequestCreateResponseDto,
  type ContactRequestDecision,
  type ContactRequestDto,
  type CreateGroupResponseDto,
  type CreateTopicResponseDto,
  type DeleteTopicResponseDto,
  type DirectRoomResponseDto,
  type GroupAdminRoleResponseDto,
  type GroupDissolveResponseDto,
  type GroupMemberMuteResponseDto,
  type GroupTransferOwnerResponseDto,
  type HostCreateResponseDto,
  type HostFrameworkModelsResponseDto,
  type HostListResponseDto,
  type HostPatchResponseDto,
  type HostRotateSecretResponseDto,
  type HostScanResponseDto,
  type JoinTopicResponseDto,
  type LeaveRoomResponseDto,
  type LeaveTopicResponseDto,
  type NicknameInRoomResponseDto,
  type NotificationKindFilter,
  type NotificationListPageDto,
  type NotificationSeenResponseDto,
  type NotificationStatusFilter,
  type PresignAttachmentPayload,
  type PresignAttachmentResponseDto,
  type ProfilePatchResponseDto,
  type ReadPositionResponseDto,
  type RemarkPatchResponseDto,
  type RemoveRoomMemberResponseDto,
  type RemoveTopicMemberResponseDto,
  type RenameTopicResponseDto,
  type RoomBotConfigsResponseDto,
  type RoomInviteDecision,
  type RoomInviteDecisionResponseDto,
  type RoomInviteResponseDto,
  type RoomListPageDto,
  type RoomMembersPageDto,
  type RoomMessagesPageDto,
  type RoomPreferencesResponseDto,
  type SendMessagePayload,
  type SendMessageResponseDto,
  type TopicBotWorkspacesResponseDto,
  type TopicCreateBotWorkspaceInput,
  type TopicListResponseDto,
  type UpdateRoomBotConfigPayload,
  type UpdateRoomBotConfigResponseDto,
  type UpdateRoomResponseDto,
  type UpdateTopicBotWorkspaceResponseDto,
  type UpdateTopicResponseDto,
  type UserSearchPageDto
} from '@/core/types'
import type { HttpPort, HttpRequestOptions, HttpResponse } from '@/platform/contracts/http'
import type { MessageKind } from '@/platform/contracts/storage'

/** Host 扫描与模型拉取前端 HTTP 超时（覆盖服务端 45s RPC 超时预算） */
export const HOST_RPC_TIMEOUT_MS = 55_000

export interface V2ApiClientOptions {
  http: HttpPort
  evidence?: M1EvidenceRecorder
}

const TRAVERSAL_SEGMENT_RE = /(^|\/)\.\.(\/|$)|%2e%2e/i

function hasControlOrBackslash(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f || code === 0x5c) {
      return true
    }
  }
  return false
}

/**
 * 解析并白名单校验头像展示 URL（P0-3）：
 * - 仅放行显式白名单：
 *   1) 单斜杠相对路径 `/...`（拒绝 `//evil` 协议相对 URL 与 `..` 路径穿越）
 *   2) `http://` / `https://`（不含 userinfo）
 *   3) `blob:`（仅 `blob:https?://` 或 `blob:null/`，拒绝 `blob:javascript:`）
 *   4) `asset:`（仅 Tauri `asset://localhost/...` 且不含 `..`）
 * - 其余一切协议（`javascript:`、`data:`、`file:`、`vbscript:`、未知协议、裸路径等）一律返回 `null`
 */
export function resolveAvatarDisplayUrl(avatarUrl: string | null | undefined, apiBaseUrl: string): string | null {
  if (typeof avatarUrl !== 'string') return null
  const trimmed = avatarUrl.trim()
  if (!trimmed || hasControlOrBackslash(trimmed)) return null

  // 拒绝协议相对 URL（//evil.example/x.png）
  if (trimmed.startsWith('//')) {
    return null
  }

  // 单斜杠相对路径（如 /api/v2/assets/avatars/...）
  if (trimmed.startsWith('/')) {
    if (TRAVERSAL_SEGMENT_RE.test(trimmed)) {
      return null
    }
    return resolveV2ApiUrl(apiBaseUrl, trimmed)
  }

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed)
      if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password) {
        return null
      }
      return parsed.toString()
    } catch {
      return null
    }
  }

  if (/^blob:(https?:\/\/|null\/)/i.test(trimmed)) {
    return trimmed
  }

  if (/^asset:\/\/localhost\//i.test(trimmed) && !TRAVERSAL_SEGMENT_RE.test(trimmed)) {
    return trimmed
  }

  return null
}

export function createV2ApiClient(options: V2ApiClientOptions) {
  const evidence = options.evidence ?? sharedM1EvidenceRecorder

  const request = async <T>(req: HttpRequestOptions, meta?: { clientMessageId?: string }): Promise<HttpResponse<T>> => {
    const resp = await options.http.request<T>(req)
    evidence.recordHttp({
      method: req.method,
      path: req.path,
      status: resp.status,
      requestId: resp.requestId,
      ...(meta?.clientMessageId ? { clientMessageId: meta.clientMessageId } : {})
    })
    return resp
  }

  return {
    async updateProfile(
      patch: { displayName?: string; avatarUrl?: string | null; description?: string | null },
      sessionEpoch?: number
    ): Promise<HttpResponse<ProfilePatchResponseDto>> {
      const body = buildProfilePatchPayload(patch)
      return await request<ProfilePatchResponseDto>({
        method: 'PATCH',
        path: '/api/v2/me/profile',
        body,
        sessionEpoch
      })
    },

    async changePassword(
      input: { oldPassword: string; newPassword: string },
      sessionEpoch?: number
    ): Promise<HttpResponse<void>> {
      return await request<void>({
        method: 'PUT',
        path: '/api/v2/me/password',
        body: {
          oldPassword: input.oldPassword,
          newPassword: input.newPassword
        },
        sessionEpoch
      })
    },

    async searchUsers(
      params: { q: string; cursor?: string; limit?: number },
      sessionEpoch?: number
    ): Promise<HttpResponse<UserSearchPageDto>> {
      return await request<UserSearchPageDto>({
        method: 'GET',
        path: '/api/v2/users/search',
        query: {
          q: params.q,
          ...(params.cursor ? { cursor: params.cursor } : {}),
          limit: params.limit ?? 20
        },
        sessionEpoch
      })
    },

    async batchUsers(userIds: string[], sessionEpoch?: number): Promise<HttpResponse<BatchUsersResponseDto>> {
      const deduped = Array.from(new Set(userIds.filter((id) => typeof id === 'string' && id.trim().length > 0)))
      if (deduped.length === 0) {
        return { data: { users: {} }, requestId: 'local-empty', status: 200 }
      }
      return await request<BatchUsersResponseDto>({
        method: 'POST',
        path: '/api/v2/users/batch',
        body: { userIds: deduped.slice(0, 100) },
        sessionEpoch
      })
    },

    async listContacts(
      params: { cursor?: string; limit?: number } = {},
      sessionEpoch?: number
    ): Promise<HttpResponse<ContactListPageDto>> {
      return await request<ContactListPageDto>({
        method: 'GET',
        path: '/api/v2/contacts',
        query: {
          ...(params.cursor ? { cursor: params.cursor } : {}),
          limit: params.limit ?? 50
        },
        sessionEpoch
      })
    },

    async sendContactRequest(
      input: { targetUserId: string; greeting?: string },
      sessionEpoch?: number
    ): Promise<HttpResponse<ContactRequestCreateResponseDto>> {
      const greeting = input.greeting?.trim()
      return await request<ContactRequestCreateResponseDto>({
        method: 'POST',
        path: '/api/v2/contact-requests',
        body: {
          targetUserId: input.targetUserId,
          ...(greeting ? { greeting } : {})
        },
        sessionEpoch
      })
    },

    async decideContactRequest(
      requestId: string,
      decision: ContactRequestDecision,
      sessionEpoch?: number
    ): Promise<HttpResponse<{ contactRequest: ContactRequestDto }>> {
      return await request<{ contactRequest: ContactRequestDto }>({
        method: 'PUT',
        path: `/api/v2/contact-requests/${encodeURIComponent(requestId)}/decision`,
        body: { decision },
        sessionEpoch
      })
    },

    async updateContactRemark(
      peerUserId: string,
      remark: string,
      sessionEpoch?: number
    ): Promise<HttpResponse<RemarkPatchResponseDto>> {
      const body = buildRemarkPatchPayload(remark)
      return await request<RemarkPatchResponseDto>({
        method: 'PATCH',
        path: `/api/v2/contacts/${encodeURIComponent(peerUserId)}/remark`,
        body,
        sessionEpoch
      })
    },

    async deleteContact(peerUserId: string, sessionEpoch?: number): Promise<HttpResponse<void>> {
      return await request<void>({
        method: 'DELETE',
        path: `/api/v2/contacts/${encodeURIComponent(peerUserId)}`,
        sessionEpoch
      })
    },

    async listNotifications(
      params: {
        cursor?: string
        limit?: number
        kind?: NotificationKindFilter
        status?: NotificationStatusFilter
      } = {},
      sessionEpoch?: number
    ): Promise<HttpResponse<NotificationListPageDto>> {
      // 严格遵循 notification-cursor-addendum-20261211.md 与 #650 服务端过滤契约：
      // 首页省略 cursor；翻页原样透传服务端返回的不透明 nextCursor 字符串（n2.* 或旧 bare ID）
      const query: Record<string, string | number | undefined> = {
        limit: params.limit ?? 30
      }
      if (params.cursor !== undefined && params.cursor !== '') {
        query.cursor = params.cursor
      }
      if (params.kind) {
        query.kind = params.kind
      }
      if (params.status) {
        query.status = params.status
      }
      return await request<NotificationListPageDto>({
        method: 'GET',
        path: '/api/v2/notifications',
        query,
        sessionEpoch
      })
    },

    async markNotificationSeen(
      notificationId: string,
      sessionEpoch?: number
    ): Promise<HttpResponse<NotificationSeenResponseDto>> {
      return await request<NotificationSeenResponseDto>({
        method: 'PUT',
        path: `/api/v2/notifications/${encodeURIComponent(notificationId)}/seen`,
        body: {},
        sessionEpoch
      })
    },

    async listBlocks(sessionEpoch?: number): Promise<HttpResponse<BlockListResponseDto>> {
      return await request<BlockListResponseDto>({
        method: 'GET',
        path: '/api/v2/blocks',
        sessionEpoch
      })
    },

    async setUserBlocked(userId: string, blocked: boolean, sessionEpoch?: number): Promise<HttpResponse<BlockItemDto>> {
      return await request<BlockItemDto>({
        method: 'PUT',
        path: `/api/v2/blocks/${encodeURIComponent(userId)}`,
        body: { blocked },
        sessionEpoch
      })
    },

    async openDirectRoom(peerUserId: string, sessionEpoch?: number): Promise<HttpResponse<DirectRoomResponseDto>> {
      return await request<DirectRoomResponseDto>({
        method: 'POST',
        path: '/api/v2/rooms/direct',
        body: { peerUserId },
        sessionEpoch
      })
    },

    async createGroupRoom(
      input: { name: string; avatarUrl?: string | null },
      sessionEpoch?: number
    ): Promise<HttpResponse<CreateGroupResponseDto>> {
      const body = buildCreateGroupPayload(input)
      return await request<CreateGroupResponseDto>({
        method: 'POST',
        path: '/api/v2/rooms/groups',
        body,
        sessionEpoch
      })
    },

    async updateRoom(
      roomId: string,
      patch: { name?: string; avatarUrl?: string | null; allMuted?: boolean; announcement?: string | null },
      sessionEpoch?: number
    ): Promise<HttpResponse<UpdateRoomResponseDto>> {
      const body = buildUpdateRoomPayload(patch)
      return await request<UpdateRoomResponseDto>({
        method: 'PATCH',
        path: `/api/v2/rooms/${encodeURIComponent(roomId)}`,
        body,
        sessionEpoch
      })
    },

    async updateRoomAnnouncement(
      roomId: string,
      announcement: string | null,
      sessionEpoch?: number
    ): Promise<HttpResponse<UpdateRoomResponseDto>> {
      const body = buildUpdateRoomPayload({ announcement })
      return await request<UpdateRoomResponseDto>({
        method: 'PATCH',
        path: `/api/v2/rooms/${encodeURIComponent(roomId)}`,
        body,
        sessionEpoch
      })
    },

    async updateGroup(
      roomId: string,
      patch: { name?: string; avatarUrl?: string | null; allMuted?: boolean; announcement?: string | null },
      sessionEpoch?: number
    ): Promise<HttpResponse<UpdateRoomResponseDto>> {
      const body = buildUpdateRoomPayload(patch)
      return await request<UpdateRoomResponseDto>({
        method: 'PATCH',
        path: `/api/v2/rooms/${encodeURIComponent(roomId)}`,
        body,
        sessionEpoch
      })
    },

    async setGroupAdmin(
      roomId: string,
      targetUserId: string,
      sessionEpoch?: number
    ): Promise<HttpResponse<GroupAdminRoleResponseDto>> {
      return await request<GroupAdminRoleResponseDto>({
        method: 'PUT',
        path: `/api/v2/rooms/${encodeURIComponent(roomId)}/admins/${encodeURIComponent(targetUserId)}`,
        sessionEpoch
      })
    },

    async removeGroupAdmin(
      roomId: string,
      targetUserId: string,
      sessionEpoch?: number
    ): Promise<HttpResponse<GroupAdminRoleResponseDto>> {
      return await request<GroupAdminRoleResponseDto>({
        method: 'DELETE',
        path: `/api/v2/rooms/${encodeURIComponent(roomId)}/admins/${encodeURIComponent(targetUserId)}`,
        sessionEpoch
      })
    },

    async muteGroupMember(
      roomId: string,
      targetUserId: string,
      durationSeconds: number | null,
      sessionEpoch?: number
    ): Promise<HttpResponse<GroupMemberMuteResponseDto>> {
      return await request<GroupMemberMuteResponseDto>({
        method: 'PUT',
        path: `/api/v2/rooms/${encodeURIComponent(roomId)}/members/${encodeURIComponent(targetUserId)}/mute`,
        body: { durationSeconds },
        sessionEpoch
      })
    },

    async unmuteGroupMember(
      roomId: string,
      targetUserId: string,
      sessionEpoch?: number
    ): Promise<HttpResponse<GroupMemberMuteResponseDto>> {
      return await request<GroupMemberMuteResponseDto>({
        method: 'DELETE',
        path: `/api/v2/rooms/${encodeURIComponent(roomId)}/members/${encodeURIComponent(targetUserId)}/mute`,
        sessionEpoch
      })
    },

    async transferGroupOwner(
      roomId: string,
      targetUserId: string,
      sessionEpoch?: number
    ): Promise<HttpResponse<GroupTransferOwnerResponseDto>> {
      return await request<GroupTransferOwnerResponseDto>({
        method: 'PUT',
        path: `/api/v2/rooms/${encodeURIComponent(roomId)}/owner`,
        body: { targetUserId },
        sessionEpoch
      })
    },

    async dissolveGroup(roomId: string, sessionEpoch?: number): Promise<HttpResponse<GroupDissolveResponseDto>> {
      return await request<GroupDissolveResponseDto>({
        method: 'DELETE',
        path: `/api/v2/rooms/${encodeURIComponent(roomId)}`,
        sessionEpoch
      })
    },

    async listRoomMembers(
      roomId: string,
      params: { cursor?: string; limit?: number } = {},
      sessionEpoch?: number
    ): Promise<HttpResponse<RoomMembersPageDto>> {
      return await request<RoomMembersPageDto>({
        method: 'GET',
        path: `/api/v2/rooms/${encodeURIComponent(roomId)}/members`,
        query: {
          ...(params.cursor ? { cursor: params.cursor } : {}),
          limit: Math.min(100, Math.max(1, params.limit ?? 100))
        },
        sessionEpoch
      })
    },

    async inviteRoomMember(
      roomId: string,
      targetUserId: string,
      sessionEpoch?: number
    ): Promise<HttpResponse<RoomInviteResponseDto>> {
      return await request<RoomInviteResponseDto>({
        method: 'POST',
        path: `/api/v2/rooms/${encodeURIComponent(roomId)}/invites`,
        body: { targetUserId },
        sessionEpoch
      })
    },

    async decideRoomInvite(
      inviteId: string,
      decision: RoomInviteDecision,
      sessionEpoch?: number
    ): Promise<HttpResponse<RoomInviteDecisionResponseDto>> {
      return await request<RoomInviteDecisionResponseDto>({
        method: 'PUT',
        path: `/api/v2/room-invites/${encodeURIComponent(inviteId)}/decision`,
        body: { decision },
        sessionEpoch
      })
    },

    async leaveRoom(
      roomId: string,
      memberEpoch: string,
      sessionEpoch?: number
    ): Promise<HttpResponse<LeaveRoomResponseDto>> {
      return await request<LeaveRoomResponseDto>({
        method: 'POST',
        path: `/api/v2/rooms/${encodeURIComponent(roomId)}/leave`,
        body: { memberEpoch: memberEpoch.trim() },
        sessionEpoch
      })
    },

    async removeRoomMember(
      roomId: string,
      userId: string,
      sessionEpoch?: number
    ): Promise<HttpResponse<RemoveRoomMemberResponseDto>> {
      // 按裁定：DELETE 路径不含目标代次，客户端绝不自动重试跨目标退群/重入
      return await request<RemoveRoomMemberResponseDto>({
        method: 'DELETE',
        path: `/api/v2/rooms/${encodeURIComponent(roomId)}/members/${encodeURIComponent(userId)}`,
        sessionEpoch
      })
    },

    async updateMyRoomNickname(
      roomId: string,
      memberEpoch: string,
      nicknameInRoom: string,
      sessionEpoch?: number
    ): Promise<HttpResponse<NicknameInRoomResponseDto>> {
      const body = buildNicknameInRoomPatchPayload(memberEpoch, nicknameInRoom)
      return await request<NicknameInRoomResponseDto>({
        method: 'PATCH',
        path: `/api/v2/rooms/${encodeURIComponent(roomId)}/members/me`,
        body,
        sessionEpoch
      })
    },

    async updateGroupBotNickname(
      roomId: string,
      botId: string,
      nicknameInRoom: string | null,
      sessionEpoch?: number
    ): Promise<HttpResponse<BotNicknameInRoomResponseDto>> {
      const body = buildBotNicknameInRoomPatchPayload(nicknameInRoom)
      return await request<BotNicknameInRoomResponseDto>({
        method: 'PATCH',
        path: `/api/v2/rooms/${encodeURIComponent(roomId)}/members/${encodeURIComponent(botId)}/nickname`,
        body,
        sessionEpoch
      })
    },

    async listRoomBotConfigs(roomId: string, sessionEpoch?: number): Promise<HttpResponse<RoomBotConfigsResponseDto>> {
      return await request<RoomBotConfigsResponseDto>({
        method: 'GET',
        path: `/api/v2/rooms/${encodeURIComponent(roomId)}/bot-configs`,
        sessionEpoch
      })
    },

    async updateRoomBotConfig(
      roomId: string,
      botId: string,
      patch: UpdateRoomBotConfigPayload,
      sessionEpoch?: number
    ): Promise<HttpResponse<UpdateRoomBotConfigResponseDto>> {
      const body = buildUpdateRoomBotConfigPayload(patch)
      return await request<UpdateRoomBotConfigResponseDto>({
        method: 'PUT',
        path: `/api/v2/rooms/${encodeURIComponent(roomId)}/bot-configs/${encodeURIComponent(botId)}`,
        body,
        sessionEpoch
      })
    },

    async listRooms(
      params: { cursor?: string; limit?: number } = {},
      sessionEpoch?: number
    ): Promise<HttpResponse<RoomListPageDto>> {
      return await request<RoomListPageDto>({
        method: 'GET',
        path: '/api/v2/rooms',
        query: {
          ...(params.cursor ? { cursor: params.cursor } : {}),
          limit: params.limit ?? 50
        },
        sessionEpoch
      })
    },

    async updateRoomPreferences(
      roomId: string,
      patch: { memberEpoch: string; pinned?: boolean; muted?: boolean },
      sessionEpoch?: number
    ): Promise<HttpResponse<RoomPreferencesResponseDto>> {
      const body = buildRoomPreferencesPayload(patch)
      return await request<RoomPreferencesResponseDto>({
        method: 'PATCH',
        path: `/api/v2/rooms/${encodeURIComponent(roomId)}/preferences`,
        body,
        sessionEpoch
      })
    },

    async listRoomMessages(
      roomId: string,
      params: { beforeSeq?: string; limit?: number } = {},
      sessionEpoch?: number
    ): Promise<HttpResponse<RoomMessagesPageDto>> {
      return await request<RoomMessagesPageDto>({
        method: 'GET',
        path: `/api/v2/rooms/${encodeURIComponent(roomId)}/messages`,
        query: {
          ...(params.beforeSeq ? { beforeSeq: params.beforeSeq } : {}),
          limit: Math.min(50, Math.max(1, params.limit ?? 50))
        },
        sessionEpoch
      })
    },

    async presignRoomAttachment(
      roomId: string,
      input: PresignAttachmentPayload,
      sessionEpoch?: number
    ): Promise<HttpResponse<PresignAttachmentResponseDto>> {
      const fileName = input.fileName.trim() || 'attachment.bin'
      const contentType = input.contentType.trim() || 'application/octet-stream'
      return await request<PresignAttachmentResponseDto>({
        method: 'POST',
        path: `/api/v2/rooms/${encodeURIComponent(roomId)}/attachments/presign`,
        body: {
          fileName,
          contentType,
          byteSize: input.byteSize
        },
        sessionEpoch
      })
    },

    async sendMessage(
      roomId: string,
      input: {
        clientMessageId: string
        memberEpoch: string
        kind?: MessageKind
        body: SendMessagePayload['body']
        mentions?: string[]
        inReplyTo?: string | null
      },
      sessionEpoch?: number
    ): Promise<HttpResponse<SendMessageResponseDto>> {
      const body = buildSendMessagePayload(input)
      return await request<SendMessageResponseDto>(
        {
          method: 'POST',
          path: `/api/v2/rooms/${encodeURIComponent(roomId)}/messages`,
          body,
          sessionEpoch
        },
        { clientMessageId: body.clientMessageId }
      )
    },

    async updateReadPosition(
      roomId: string,
      input: { throughSeq: string; memberEpoch: string },
      sessionEpoch?: number
    ): Promise<HttpResponse<ReadPositionResponseDto>> {
      return await request<ReadPositionResponseDto>({
        method: 'PUT',
        path: `/api/v2/rooms/${encodeURIComponent(roomId)}/read-position`,
        body: {
          throughSeq: input.throughSeq,
          memberEpoch: input.memberEpoch
        },
        sessionEpoch
      })
    },

    // === Host 管理 ===

    async createHost(
      input: { displayName: string },
      sessionEpoch?: number
    ): Promise<HttpResponse<HostCreateResponseDto>> {
      const body = buildCreateHostPayload(input)
      return await request<HostCreateResponseDto>({
        method: 'POST',
        path: '/api/v2/hosts',
        body,
        sessionEpoch
      })
    },

    async listHosts(sessionEpoch?: number): Promise<HttpResponse<HostListResponseDto>> {
      return await request<HostListResponseDto>({
        method: 'GET',
        path: '/api/v2/hosts',
        sessionEpoch
      })
    },

    async updateHost(
      hostId: string,
      patch: { displayName?: string; enabled?: boolean },
      sessionEpoch?: number
    ): Promise<HttpResponse<HostPatchResponseDto>> {
      const body = buildPatchHostPayload(patch)
      return await request<HostPatchResponseDto>({
        method: 'PATCH',
        path: `/api/v2/hosts/${encodeURIComponent(hostId)}`,
        body,
        sessionEpoch
      })
    },

    async deleteHost(hostId: string, sessionEpoch?: number): Promise<HttpResponse<void>> {
      return await request<void>({
        method: 'DELETE',
        path: `/api/v2/hosts/${encodeURIComponent(hostId)}`,
        sessionEpoch
      })
    },

    async rotateHostSecret(hostId: string, sessionEpoch?: number): Promise<HttpResponse<HostRotateSecretResponseDto>> {
      return await request<HostRotateSecretResponseDto>({
        method: 'POST',
        path: `/api/v2/hosts/${encodeURIComponent(hostId)}/secret/rotate`,
        body: {},
        sessionEpoch
      })
    },

    async scanHost(hostId: string, sessionEpoch?: number): Promise<HttpResponse<HostScanResponseDto>> {
      return await request<HostScanResponseDto>({
        method: 'POST',
        path: `/api/v2/hosts/${encodeURIComponent(hostId)}/scan`,
        body: {},
        timeoutMs: HOST_RPC_TIMEOUT_MS,
        sessionEpoch
      })
    },

    async listFrameworkModels(
      hostId: string,
      frameworkId: string,
      params: { refresh?: boolean } = {},
      sessionEpoch?: number
    ): Promise<HttpResponse<HostFrameworkModelsResponseDto>> {
      return await request<HostFrameworkModelsResponseDto>({
        method: 'GET',
        path: `/api/v2/hosts/${encodeURIComponent(hostId)}/frameworks/${encodeURIComponent(frameworkId)}/models`,
        query: {
          refresh: Boolean(params.refresh)
        },
        timeoutMs: HOST_RPC_TIMEOUT_MS,
        sessionEpoch
      })
    },

    // === Bot 管理 ===

    async createBot(
      input: {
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
      },
      sessionEpoch?: number
    ): Promise<HttpResponse<BotCreateResponseDto>> {
      const body = buildCreateBotPayload(input)
      return await request<BotCreateResponseDto>({
        method: 'POST',
        path: '/api/v2/bots',
        body,
        sessionEpoch
      })
    },

    async listBots(params: { hostId?: string } = {}, sessionEpoch?: number): Promise<HttpResponse<BotListResponseDto>> {
      return await request<BotListResponseDto>({
        method: 'GET',
        path: '/api/v2/bots',
        query: params.hostId ? { hostId: params.hostId } : undefined,
        sessionEpoch
      })
    },

    async updateBot(
      botId: string,
      patch: {
        displayName?: string
        avatarUrl?: string | null
        description?: string | null
        persona?: string | null
        sharePolicy?: BotSharePolicy
        frameworkId?: string | null
        modelId?: string | null
        reasoningEffort?: string | null
        enabled?: boolean
      },
      sessionEpoch?: number
    ): Promise<HttpResponse<BotPatchResponseDto>> {
      const body = buildPatchBotPayload(patch)
      return await request<BotPatchResponseDto>({
        method: 'PATCH',
        path: `/api/v2/bots/${encodeURIComponent(botId)}`,
        body,
        sessionEpoch
      })
    },

    async deleteBot(botId: string, sessionEpoch?: number): Promise<HttpResponse<void>> {
      return await request<void>({
        method: 'DELETE',
        path: `/api/v2/bots/${encodeURIComponent(botId)}`,
        sessionEpoch
      })
    },

    async getBotRuntimeMeta(
      botId: string,
      roomId?: string,
      sessionEpoch?: number
    ): Promise<HttpResponse<BotRuntimeMetaDto>> {
      const trimmedRoomId = roomId?.trim()
      return await request<BotRuntimeMetaDto>({
        method: 'GET',
        path: `/api/v2/bots/${encodeURIComponent(botId)}/runtime`,
        query: trimmedRoomId ? { roomId: trimmedRoomId } : undefined,
        sessionEpoch
      })
    },

    async getBotAccess(botId: string, sessionEpoch?: number): Promise<HttpResponse<BotAccessResponseDto>> {
      return await request<BotAccessResponseDto>({
        method: 'GET',
        path: `/api/v2/bots/${encodeURIComponent(botId)}/access`,
        sessionEpoch
      })
    },

    async removeBotFromGroup(botId: string, roomId: string, sessionEpoch?: number): Promise<HttpResponse<void>> {
      return await request<void>({
        method: 'DELETE',
        path: `/api/v2/bots/${encodeURIComponent(botId)}/groups/${encodeURIComponent(roomId)}`,
        sessionEpoch
      })
    },

    async removeBotFriend(botId: string, userId: string, sessionEpoch?: number): Promise<HttpResponse<void>> {
      return await request<void>({
        method: 'DELETE',
        path: `/api/v2/bots/${encodeURIComponent(botId)}/friends/${encodeURIComponent(userId)}`,
        sessionEpoch
      })
    },

    async listBotHistorySessions(
      botId: string,
      params: { cursor?: string; limit?: number } = {},
      sessionEpoch?: number
    ): Promise<HttpResponse<BotHistorySessionsPageDto>> {
      return await request<BotHistorySessionsPageDto>({
        method: 'GET',
        path: `/api/v2/bots/${encodeURIComponent(botId)}/history/sessions`,
        query: {
          ...(params.cursor ? { cursor: params.cursor } : {}),
          limit: Math.min(100, Math.max(1, params.limit ?? 20))
        },
        sessionEpoch
      })
    },

    async listBotHistoryTurns(
      botId: string,
      params: { roomKey?: string; cursor?: string; limit?: number } = {},
      sessionEpoch?: number
    ): Promise<HttpResponse<BotHistoryTurnsPageDto>> {
      const roomKey = params.roomKey?.trim()
      if (params.roomKey !== undefined && (!roomKey || roomKey.length > 512)) {
        throw new Error('无效的 roomKey')
      }
      return await request<BotHistoryTurnsPageDto>({
        method: 'GET',
        path: `/api/v2/bots/${encodeURIComponent(botId)}/history/turns`,
        query: {
          ...(roomKey ? { roomKey } : {}),
          ...(params.cursor ? { cursor: params.cursor } : {}),
          limit: Math.min(100, Math.max(1, params.limit ?? 30))
        },
        sessionEpoch
      })
    },

    async queryRoomBotTaskStatuses(
      roomId: string,
      messageIds: string[],
      sessionEpoch?: number
    ): Promise<HttpResponse<BotTasksStatusResponseDto>> {
      const unique = Array.from(new Set(messageIds.map((id) => id.trim()).filter(Boolean))).slice(0, 50)
      if (unique.length === 0) {
        return { data: { items: [] }, requestId: 'local-empty', status: 200 }
      }
      return await request<BotTasksStatusResponseDto>({
        method: 'POST',
        path: `/api/v2/rooms/${encodeURIComponent(roomId)}/bot-tasks/status`,
        body: { messageIds: unique },
        sessionEpoch
      })
    },

    async refreshRoomBotRun(
      roomId: string,
      runId: string,
      sessionEpoch?: number
    ): Promise<HttpResponse<BotRunRefreshResponseDto>> {
      return await request<BotRunRefreshResponseDto>({
        method: 'POST',
        path: `/api/v2/rooms/${encodeURIComponent(roomId)}/runs/${encodeURIComponent(runId)}/refresh`,
        body: {},
        sessionEpoch
      })
    },

    async cancelRoomBotTask(
      roomId: string,
      messageId: string,
      botId: string,
      sessionEpoch?: number
    ): Promise<HttpResponse<CancelBotTaskResponseDto>> {
      return await request<CancelBotTaskResponseDto>({
        method: 'POST',
        path: `/api/v2/rooms/${encodeURIComponent(roomId)}/messages/${encodeURIComponent(messageId)}/bot-tasks/${encodeURIComponent(botId)}/cancel`,
        body: {},
        sessionEpoch
      })
    },

    // === 话题（Topic）子房间端点（#645 / #646） ===

    async listRoomTopics(roomId: string, sessionEpoch?: number): Promise<HttpResponse<TopicListResponseDto>> {
      return await request<TopicListResponseDto>({
        method: 'GET',
        path: `/api/v2/rooms/${encodeURIComponent(roomId)}/topics`,
        sessionEpoch
      })
    },

    async createRoomTopic(
      roomId: string,
      input: {
        name: string
        memberIds?: string[]
        botWorkspaces?: TopicCreateBotWorkspaceInput[]
      },
      sessionEpoch?: number
    ): Promise<HttpResponse<CreateTopicResponseDto>> {
      const body = buildCreateTopicPayload(input)
      return await request<CreateTopicResponseDto>({
        method: 'POST',
        path: `/api/v2/rooms/${encodeURIComponent(roomId)}/topics`,
        body,
        sessionEpoch
      })
    },

    async updateTopic(
      topicId: string,
      patch: { name?: string; announcement?: string | null },
      sessionEpoch?: number
    ): Promise<HttpResponse<UpdateTopicResponseDto>> {
      const body = buildUpdateTopicPayload(patch)
      return await request<UpdateTopicResponseDto>({
        method: 'PATCH',
        path: `/api/v2/topics/${encodeURIComponent(topicId)}`,
        body,
        sessionEpoch
      })
    },

    async renameTopic(
      topicId: string,
      name: string,
      sessionEpoch?: number
    ): Promise<HttpResponse<RenameTopicResponseDto>> {
      return await this.updateTopic(topicId, { name }, sessionEpoch)
    },

    async deleteTopic(topicId: string, sessionEpoch?: number): Promise<HttpResponse<DeleteTopicResponseDto>> {
      return await request<DeleteTopicResponseDto>({
        method: 'DELETE',
        path: `/api/v2/topics/${encodeURIComponent(topicId)}`,
        sessionEpoch
      })
    },

    async joinTopic(topicId: string, sessionEpoch?: number): Promise<HttpResponse<JoinTopicResponseDto>> {
      return await request<JoinTopicResponseDto>({
        method: 'POST',
        path: `/api/v2/topics/${encodeURIComponent(topicId)}/join`,
        body: {},
        sessionEpoch
      })
    },

    async addTopicMembers(
      topicId: string,
      userIds: string[],
      sessionEpoch?: number
    ): Promise<HttpResponse<AddTopicMembersResponseDto>> {
      const unique = Array.from(new Set(userIds.map((id) => id.trim()).filter(Boolean)))
      if (unique.length === 0) {
        throw new Error('请至少选择一名成员')
      }
      return await request<AddTopicMembersResponseDto>({
        method: 'POST',
        path: `/api/v2/topics/${encodeURIComponent(topicId)}/members`,
        body: { userIds: unique },
        sessionEpoch
      })
    },

    async leaveTopic(topicId: string, sessionEpoch?: number): Promise<HttpResponse<LeaveTopicResponseDto>> {
      return await request<LeaveTopicResponseDto>({
        method: 'DELETE',
        path: `/api/v2/topics/${encodeURIComponent(topicId)}/members/me`,
        sessionEpoch
      })
    },

    async removeTopicMember(
      topicId: string,
      userId: string,
      sessionEpoch?: number
    ): Promise<HttpResponse<RemoveTopicMemberResponseDto>> {
      return await request<RemoveTopicMemberResponseDto>({
        method: 'DELETE',
        path: `/api/v2/topics/${encodeURIComponent(topicId)}/members/${encodeURIComponent(userId)}`,
        sessionEpoch
      })
    },

    async listTopicBotWorkspaces(
      topicId: string,
      sessionEpoch?: number
    ): Promise<HttpResponse<TopicBotWorkspacesResponseDto>> {
      return await request<TopicBotWorkspacesResponseDto>({
        method: 'GET',
        path: `/api/v2/topics/${encodeURIComponent(topicId)}/bot-workspaces`,
        sessionEpoch
      })
    },

    async updateTopicBotWorkspace(
      topicId: string,
      botId: string,
      customCwd: string | null,
      sessionEpoch?: number
    ): Promise<HttpResponse<UpdateTopicBotWorkspaceResponseDto>> {
      const body = buildUpdateTopicBotWorkspacePayload(customCwd)
      return await request<UpdateTopicBotWorkspaceResponseDto>({
        method: 'PUT',
        path: `/api/v2/topics/${encodeURIComponent(topicId)}/bot-workspaces/${encodeURIComponent(botId)}`,
        body,
        sessionEpoch
      })
    }
  }
}

export type V2ApiClient = ReturnType<typeof createV2ApiClient>
