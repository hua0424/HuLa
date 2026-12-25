import { formatBotShareAuthError, isBotAccount, type NotificationItemDto } from '@/core/types'
import type { PublicUser } from '@/platform/contracts/auth'
import { V2HttpError } from '@/platform/contracts/http'

export interface FormattedNotificationCard {
  isBotApproval: boolean
  targetBotId: string | null
  targetBotLabel: string | null
  actorLabel: string
  kindLabel: string
  title: string
  roomName: string | null
  greeting: string | null
  statusLabel: string
  acceptLabel: string
  declineLabel: string
}

export function resolveNotificationActorLabel(actorId: string, usersById: Record<string, PublicUser> = {}): string {
  const user = usersById[actorId]
  if (!user) return actorId
  return isBotAccount(user) ? `${user.displayName} (${user.id})` : `${user.displayName} (@${user.username})`
}

export function formatNotificationCard(
  item: NotificationItemDto,
  usersById: Record<string, PublicUser> = {}
): FormattedNotificationCard {
  const actorLabel = resolveNotificationActorLabel(item.actorId, usersById)
  const targetBotId = item.payload?.targetBotId?.trim() || null
  const isBotApproval = Boolean(targetBotId)
  const targetBotLabel = targetBotId
    ? item.payload?.targetBotName?.trim() || usersById[targetBotId]?.displayName || targetBotId
    : null
  const roomName = item.payload?.roomName?.trim() || null
  const greeting = item.payload?.greeting?.trim() || null

  let kindLabel = item.kind
  if (isBotApproval) {
    if (item.kind === 'CONTACT_REQUEST') kindLabel = 'Bot 好友审批'
    else if (item.kind === 'ROOM_INVITE') kindLabel = 'Bot 入群审批'
  } else {
    if (item.kind === 'CONTACT_REQUEST') kindLabel = '好友申请'
    else if (item.kind === 'ROOM_INVITE') kindLabel = '群聊邀请'
  }

  let title: string
  if (isBotApproval && item.kind === 'CONTACT_REQUEST') {
    title = `${actorLabel} 申请添加 Bot「${targetBotLabel}」为好友`
  } else if (isBotApproval && item.kind === 'ROOM_INVITE') {
    const groupText = roomName ? `群「${roomName}」` : item.roomId ? `群 ${item.roomId}` : '群聊'
    title = `${actorLabel} 邀请 Bot「${targetBotLabel}」加入${groupText}`
  } else {
    title = `${kindLabel} · ${actorLabel}`
  }

  const statusLabel =
    item.status === 'PENDING'
      ? '待处理'
      : item.status === 'ACCEPTED'
        ? '已同意'
        : item.status === 'DECLINED'
          ? '已拒绝'
          : item.status === 'EXPIRED'
            ? '已失效'
            : item.status

  const acceptLabel = item.kind === 'CONTACT_REQUEST' ? (isBotApproval ? '同意添加' : '同意好友') : '同意入群'
  const declineLabel = item.kind === 'ROOM_INVITE' ? '拒绝邀请' : '拒绝'

  return {
    isBotApproval,
    targetBotId,
    targetBotLabel,
    actorLabel,
    kindLabel,
    title,
    roomName,
    greeting,
    statusLabel,
    acceptLabel,
    declineLabel
  }
}

export function formatNotificationActionError(error: unknown): string {
  if (error instanceof V2HttpError) {
    if (error.status === 403) {
      const authError = formatBotShareAuthError(error.code, error.message)
      if (authError) return authError
    }
    if (error.code === 'CONTACT_REQUEST_EXPIRED') {
      return '该好友申请已失效（目标 Bot 可能已停用或删除）'
    }
    if (error.code === 'INVITE_ALREADY_DECIDED') {
      return '该邀请已在其他设备处理，通知状态已同步'
    }
    if (error.code === 'INVITE_EXPIRED') {
      return '该邀请已失效（邀请人已退群、存在屏蔽关系或目标 Bot 已不可用）'
    }
    if (error.code === 'INVITE_NOT_FOUND') {
      return '该邀请记录不存在或已过期清理'
    }
    return `${error.code}: ${error.message}`
  }
  return error instanceof Error ? error.message : String(error)
}
