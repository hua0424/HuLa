import { resolveV2ApiUrl } from '@/v2/config/deployment'
import { type M1EvidenceRecorder, sharedM1EvidenceRecorder } from '@/v2/core/m1Evidence'
import {
  type BatchUsersResponseDto,
  type BlockItemDto,
  type BlockListResponseDto,
  buildProfilePatchPayload,
  buildRemarkPatchPayload,
  buildRoomPreferencesPayload,
  buildSendMessagePayload,
  type ContactListPageDto,
  type ContactRequestCreateResponseDto,
  type ContactRequestDecision,
  type ContactRequestDto,
  type DirectRoomResponseDto,
  type NotificationListPageDto,
  type NotificationSeenResponseDto,
  type ProfilePatchResponseDto,
  type ReadPositionResponseDto,
  type RemarkPatchResponseDto,
  type RoomListPageDto,
  type RoomMessagesPageDto,
  type RoomPreferencesResponseDto,
  type SendMessagePayload,
  type SendMessageResponseDto,
  type UserSearchPageDto
} from '@/v2/core/types'
import type { HttpPort, HttpRequestOptions, HttpResponse } from '@/v2/platform/contracts/http'
import type { MessageKind } from '@/v2/platform/contracts/storage'

export interface V2ApiClientOptions {
  http: HttpPort
  evidence?: M1EvidenceRecorder
}

/**
 * 解析持久化头像展示 URL：
 * - H5 下保留根相对路径 `/api/v2/assets/avatars/...`
 * - 原生端（Windows / Android）将相对路径补全到当前部署的 HTTP(S) 基址
 */
export function resolveAvatarDisplayUrl(avatarUrl: string | null | undefined, apiBaseUrl: string): string | null {
  const trimmed = avatarUrl?.trim()
  if (!trimmed) return null
  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('blob:') || trimmed.startsWith('asset:')) {
    return trimmed
  }
  if (trimmed.startsWith('/')) {
    return resolveV2ApiUrl(apiBaseUrl, trimmed)
  }
  return trimmed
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
      patch: { displayName?: string; avatarUrl?: string | null },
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
      params: { cursor?: string; limit?: number } = {},
      sessionEpoch?: number
    ): Promise<HttpResponse<NotificationListPageDto>> {
      // 严格遵循 notification-cursor-addendum-20261211.md：
      // 首页省略 cursor；翻页原样透传服务端返回的不透明 nextCursor 字符串（n2.* 或旧 bare ID）
      const query: Record<string, string | number | undefined> = {
        limit: params.limit ?? 30
      }
      if (params.cursor !== undefined && params.cursor !== '') {
        query.cursor = params.cursor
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

    async sendMessage(
      roomId: string,
      input: {
        clientMessageId: string
        memberEpoch: string
        kind: MessageKind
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
    }
  }
}

export type V2ApiClient = ReturnType<typeof createV2ApiClient>
