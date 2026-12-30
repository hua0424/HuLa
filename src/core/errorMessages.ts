import { V2HttpError } from '@/platform/contracts/http'

// === 403 共享策略与群禁言/权限常量与格式化（原位重导出于 @/core/types） ===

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
export const TOPIC_NOT_FOUND_ERROR_MESSAGE = '该话题不存在或已被删除 (404 TOPIC_NOT_FOUND)'
export const TOPIC_PERMISSION_DENIED_ERROR_MESSAGE = '无权执行此话题操作 (403 TOPIC_PERMISSION_DENIED)'
export const WORKSPACE_UNAVAILABLE_ERROR_MESSAGE =
  '自定义工作目录不可用，请检查宿主机目录是否存在且有读写权限 (WORKSPACE_UNAVAILABLE)'
export const WORKSPACE_PATH_INVALID_ERROR_MESSAGE =
  '工作目录路径格式无效，请填写合法的本机绝对路径（≤1024 字符且不含控制字符） (400 WORKSPACE_PATH_INVALID)'

export function formatTopicErrorCode(code: string | null | undefined): string | null {
  if (code === 'TOPIC_NOT_FOUND') return TOPIC_NOT_FOUND_ERROR_MESSAGE
  if (code === 'TOPIC_PERMISSION_DENIED') return TOPIC_PERMISSION_DENIED_ERROR_MESSAGE
  if (code === 'WORKSPACE_UNAVAILABLE') return WORKSPACE_UNAVAILABLE_ERROR_MESSAGE
  if (code === 'WORKSPACE_PATH_INVALID') return WORKSPACE_PATH_INVALID_ERROR_MESSAGE
  return null
}

export function formatTopicError(error: unknown): string {
  if (error instanceof V2HttpError) {
    const topicErr = formatTopicErrorCode(error.code)
    if (topicErr) return topicErr
    if (error.code === 'BOT_NOT_FOUND') return '该 Bot 已停用或已删除 (404 BOT_NOT_FOUND)'
    return formatRoomSettingsError(error)
  }
  return error instanceof Error ? error.message : String(error)
}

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

// === 1. 聊天消息发送与本地附件上传错误 ===

export function formatChatSendError(error: unknown): string {
  if (error instanceof V2HttpError) {
    const topicErr = formatTopicErrorCode(error.code)
    if (topicErr) return topicErr
  }
  if (error instanceof V2HttpError && error.status === 403) {
    const groupMuteError = formatGroupMuteOrPermissionError(error.code)
    if (groupMuteError) return groupMuteError
    const authError = formatBotShareAuthError(error.code, error.message)
    if (authError) return authError
  }
  if (error instanceof V2HttpError && error.status === 404 && error.code === 'USER_NOT_FOUND') {
    return '该 Bot 已停用或已删除，无法发送消息 (404 USER_NOT_FOUND)'
  }
  if (error instanceof V2HttpError && error.status === 503) {
    return `消息发送暂不可用，请点击重试 (503 ${error.code || 'SERVICE_UNAVAILABLE'})`
  }
  return error instanceof Error ? error.message : String(error)
}

// === 2. 停止 Bot 任务错误 ===

export function formatCancelBotTaskError(error: unknown): string {
  if (error instanceof V2HttpError) {
    if (error.status === 403) {
      return '无权停止该 Bot 任务 (403)'
    }
    return `停止 Bot 任务失败 (${error.status} ${error.code || 'HTTP_ERROR'}): ${error.message}`
  }
  return `停止 Bot 任务失败：${error instanceof Error ? error.message : String(error)}`
}

// === 3. Outbox 失败条目错误码 ===

export function formatOutboxError(errorCode: string | null): string {
  const topicErr = formatTopicErrorCode(errorCode)
  if (topicErr) return topicErr
  const groupMuteError = formatGroupMuteOrPermissionError(errorCode)
  if (groupMuteError) return groupMuteError
  if (errorCode === 'BOT_POLICY_DENIED' || errorCode === 'AICLAW_POLICY_DENIED') return BOT_POLICY_DENIED_FALLBACK
  if (errorCode === 'BOT_PRIVATE') return BOT_PRIVATE_ERROR_MESSAGE
  if (errorCode === 'BOT_NOT_FRIEND') return BOT_NOT_FRIEND_ERROR_MESSAGE
  if (errorCode === 'SEND_KEY_CONFLICT') return '发送键冲突 (409 SEND_KEY_CONFLICT)'
  if (errorCode === 'SEND_IN_PROGRESS') return '消息正在处理中，请稍后重试 (503 SEND_IN_PROGRESS)'
  if (errorCode === 'MESSAGE_CACHE_UNAVAILABLE') return '消息缓存暂不可用，请稍后重试 (503 MESSAGE_CACHE_UNAVAILABLE)'
  if (
    errorCode === 'MESSAGE_DELIVERY_UNAVAILABLE' ||
    errorCode === 'SERVICE_UNAVAILABLE' ||
    errorCode === 'MQ_SEND_FAILED' ||
    errorCode === 'MESSAGE_PUBLISH_FAILED' ||
    errorCode === 'HTTP_503'
  ) {
    return `消息发送暂不可用，请点击重试 (503 ${errorCode})`
  }
  if (errorCode === 'INVALID_ARGUMENT') return '消息参数或附件校验失败，请重新上传发送 (400 INVALID_ARGUMENT)'
  if (errorCode === 'ATTACHMENT_ALREADY_BOUND') return '附件已被绑定 (409 ATTACHMENT_ALREADY_BOUND)'
  if (errorCode === 'ATTACHMENT_EXPIRED') return '附件已过期，请重新上传 (410 ATTACHMENT_EXPIRED)'
  if (errorCode === 'ATTACHMENT_NOT_FOUND') return '附件不存在或无权绑定 (404 ATTACHMENT_NOT_FOUND)'
  if (errorCode === 'MEMBER_EPOCH_STALE') return '成员代次已变更，请刷新后重发 (409 MEMBER_EPOCH_STALE)'
  if (errorCode === 'USER_BLOCKED') return '因屏蔽关系无法发送 (403 USER_BLOCKED)'
  if (errorCode === 'USER_NOT_FOUND') return '该 Bot 已停用或已删除 (404 USER_NOT_FOUND)'
  if (errorCode === 'ROOM_FORBIDDEN') return '无权访问该房间 (404 ROOM_FORBIDDEN)'
  return `发送失败 (${errorCode || 'NETWORK_ERROR'})`
}

// === 4. 会话设置（私聊/群聊/成员管理）错误 ===

export function formatRoomSettingsError(error: unknown): string {
  if (error instanceof V2HttpError) {
    const topicErr = formatTopicErrorCode(error.code)
    if (topicErr) return topicErr
    if (error.code === 'GROUP_OWNER_CANNOT_LEAVE') return '群主无法退出或移出自己（409 GROUP_OWNER_CANNOT_LEAVE）'
    if (error.code === 'MEMBER_EPOCH_STALE') return '成员代次已过期，已自动刷新会话状态'
    if (error.code === 'MEMBER_NOT_FOUND') return '该用户不是群成员（404 MEMBER_NOT_FOUND）'
    if (error.code === 'ROOM_FORBIDDEN') return '无权访问该群聊或群聊已解散 (404 ROOM_FORBIDDEN)'
    if (error.code === 'INVALID_ARGUMENT') return `参数无效：${error.message || '请检查输入'} (400 INVALID_ARGUMENT)`
    const groupMuteErr = formatGroupMuteOrPermissionError(error.code)
    if (groupMuteErr) return groupMuteErr
    if (error.status === 403) {
      const authError = formatBotShareAuthError(error.code, error.message)
      if (authError) return authError
    }
    if (error.code === 'USER_BLOCKED') return '存在屏蔽关系，无法执行此操作（403 USER_BLOCKED）'
    return `${error.code}: ${error.message}`
  }
  return error instanceof Error ? error.message : String(error)
}

// === 5. 附件加载 / 完整回复展开 / 文件预览 3 组语境错误分类 ===

export type AttachmentErrorVariant = 'attachment' | 'fullText' | 'preview'

export interface ClassifiedAttachmentError {
  code: string
  message: string
  retryable: boolean
}

const ATTACHMENT_ERROR_TABLES: Record<
  AttachmentErrorVariant,
  {
    expired: string
    notFound: string
    unavailable: string
    fallbackCode: string
  }
> = {
  attachment: {
    expired: '附件已过期，未缓存到本地',
    notFound: '附件不存在或当前无权访问',
    unavailable: '附件存储暂不可用，请稍后重试',
    fallbackCode: 'DOWNLOAD_ERROR'
  },
  fullText: {
    expired: '完整回复已过期，无法展开，请查看上方预览',
    notFound: '完整回复不存在或当前无权访问',
    unavailable: '完整回复加载暂不可用，请稍后重试',
    fallbackCode: 'FULL_TEXT_LOAD_ERROR'
  },
  preview: {
    expired: '附件已过期，无法预览 (410)',
    notFound: '附件不存在或当前无权访问 (404)',
    unavailable: '附件服务暂不可用，请稍后重试 (503)',
    fallbackCode: 'PREVIEW_LOAD_ERROR'
  }
}

export function classifyAttachmentError(error: unknown, variant: AttachmentErrorVariant): ClassifiedAttachmentError {
  const table = ATTACHMENT_ERROR_TABLES[variant]
  if (error instanceof V2HttpError) {
    if (error.status === 410 || error.code === 'ATTACHMENT_EXPIRED') {
      return { code: 'ATTACHMENT_EXPIRED', message: table.expired, retryable: false }
    }
    if (error.status === 404 || error.code === 'ATTACHMENT_NOT_FOUND') {
      return { code: 'ATTACHMENT_NOT_FOUND', message: table.notFound, retryable: false }
    }
    if (error.status === 503 || error.code === 'ATTACHMENT_UNAVAILABLE') {
      return { code: 'ATTACHMENT_UNAVAILABLE', message: table.unavailable, retryable: true }
    }
    return { code: error.code, message: `${error.code}: ${error.message}`, retryable: true }
  }
  return {
    code: table.fallbackCode,
    message: error instanceof Error ? error.message : String(error),
    retryable: true
  }
}

// === 6. Bot 管理 RPC / 在线执行历史 / 任务刷新错误（原位重导出于 botAdmin / botRuntime / bot） ===

export interface V2BotHistoryError {
  code: string
  status?: number
  message: string
}

export function formatHostRpcError(error: unknown): string {
  if (error instanceof V2HttpError) {
    if (error.code === 'FRAMEWORK_UNAVAILABLE') {
      return `目标框架当前不可用 (${error.code}): ${error.message}`
    }
    if (error.code === 'FRAMEWORK_NOT_CONFIGURED') {
      return `尚未配置执行框架 (${error.code}): ${error.message}`
    }
    if (error.code === 'INVALID_RUNTIME_OPTION') {
      return `模型或思考强度配置无效 (${error.code}): ${error.message}`
    }
    if (error.status === 503 || error.code === 'HOST_OFFLINE') {
      return `Host 当前离线，请先启动并连接 Host (503 ${error.code || 'HOST_OFFLINE'})`
    }
    if (error.status === 504 || error.code === 'HOST_SCAN_TIMEOUT') {
      return `Host 扫描或模型拉取超时 (504 ${error.code || 'HOST_SCAN_TIMEOUT'})，请稍后重试`
    }
    return `${error.code}: ${error.message}`
  }
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
    return '请求超时，请检查 Host 连接状态后重试'
  }
  return error instanceof Error ? error.message : String(error)
}

export function classifyBotHistoryError(error: unknown): V2BotHistoryError {
  if (error instanceof V2HttpError) {
    if (error.status === 403 || error.status === 404 || error.code === 'USER_NOT_FOUND') {
      return {
        code: error.code || 'FORBIDDEN',
        status: error.status,
        message: '仅 Bot 主人可查看执行历史，当前账号无权访问或 Bot 已删除'
      }
    }
    if (
      error.status === 503 ||
      error.code === 'HOST_OFFLINE' ||
      error.code === 'HISTORY_CONNECTION_LOST' ||
      error.code === 'ROUTE_UNCERTAIN'
    ) {
      return {
        code: error.code || 'HOST_OFFLINE',
        status: error.status,
        message: 'Host 当前未连接或已离线，无法读取执行历史 (503 HOST_OFFLINE)'
      }
    }
    if (error.status === 504 || error.code === 'HISTORY_QUERY_TIMEOUT') {
      return {
        code: error.code || 'HISTORY_QUERY_TIMEOUT',
        status: error.status,
        message: '查询执行历史超时 (504)，请稍后重试'
      }
    }
    return {
      code: error.code || 'HTTP_ERROR',
      status: error.status,
      message: `${error.code}: ${error.message}`
    }
  }
  return {
    code: 'UNKNOWN_ERROR',
    message: error instanceof Error ? error.message : String(error)
  }
}

export function formatBotRefreshError(error: unknown): string {
  if (error instanceof V2HttpError) {
    if (error.status === 404 && error.code === 'RUN_NOT_FOUND') {
      return '状态暂无法确认，正在向服务端核验最新任务状态'
    }
    if (error.status === 404 && error.code === 'ROOM_FORBIDDEN') {
      return '当前已无权访问该房间 (404 ROOM_FORBIDDEN)'
    }
    if (error.status === 409 && error.code === 'RUN_RESULT_CONFLICT') {
      return '任务结果冲突，请保留已有终态 (409 RUN_RESULT_CONFLICT)'
    }
    if (error.status === 503 || error.code === 'HOST_OFFLINE' || error.code === 'RUN_QUERY_INTERRUPTED') {
      return 'Host 离线或连接中断，暂无法刷新 (503 HOST_OFFLINE)'
    }
    if (error.status === 504 || error.code === 'RUN_QUERY_TIMEOUT') {
      return '刷新任务超时 (504)，请稍后重试'
    }
    return `${error.code}: ${error.message}`
  }
  return error instanceof Error ? error.message : String(error)
}
