import { ImUrlEnum, TauriCommand, type NotificationTypeEnum } from '@/enums'
import type { CacheBadgeReq, LoginUserReq, ModifyUserInfoType, RegisterUserReq, UserItem } from '@/services/types'
import { ErrorType, invokeSilently, invokeWithErrorHandler } from '@/utils/TauriInvokeHandler'
import { isWeb } from '@/utils/PlatformConstants'
import type { SessionIdentity } from '@/services/sessionBinding'
import { sessionBinding } from '@/services/sessionBinding'
import { useChatStore } from '../stores/chat'
import { useGroupStore } from '../stores/group'

let _webImRequest: (<T = any>(url: ImUrlEnum, body?: any, params?: any) => Promise<T>) | null = null
let _webImRequestWithSync:
  | (<T = any>(
      url: ImUrlEnum,
      body?: any,
      params?: any
    ) => Promise<{ data: T; notificationSync?: NotificationSyncState | null }>)
  | null = null
const getWebImRequest = async () => {
  if (!_webImRequest) {
    _webImRequest = (await import('@/utils/webImRequest')).webImRequest
  }
  return _webImRequest
}

const getWebImRequestWithSync = async () => {
  if (!_webImRequestWithSync) {
    _webImRequestWithSync = (await import('@/utils/webImRequest')).webImRequestWithSync
  }
  return _webImRequestWithSync
}

/**
 * 通知同步状态：后端仅在“部分在线设备未收到通知”时下发该字段
 */
export interface NotificationSyncState {
  state?: string | null
}

/**
 * 带同步状态的请求结果
 */
export interface SyncResult<T> {
  data: T
  notificationSync?: NotificationSyncState | null
}

/**
 * IM 请求参数接口
 */
interface ImRequestParams {
  binding?: SessionIdentity
  /** API URL 枚举 */
  url: ImUrlEnum
  /** 请求体数据 */
  body?: any
  /** 查询参数 */
  params?: Record<string, any>
}

/**
 * IM 请求选项接口
 */
interface ImRequestOptions {
  /** 是否显示错误提示，默认为 true */
  showError?: boolean
  /** 自定义错误消息 */
  customErrorMessage?: string
  /** 错误类型，默认为 Network */
  errorType?: ErrorType
  /** 是否静默调用（不显示错误），默认为 false */
  silent?: boolean
  /** 重试选项 */
  retry?: {
    /** 最大重试次数，默认为 3 */
    maxRetries?: number
    /** 重试间隔（毫秒），默认为 1000 */
    retryDelay?: number
  }
}

/**
 * 统一的 IM API 请求工具
 */
export async function imRequest<T = any>(
  requestParams: ImRequestParams,
  options?: Omit<ImRequestOptions, 'silent'>
): Promise<T> {
  if (isWeb()) {
    const webReq = await getWebImRequest()
    return await webReq<T>(requestParams.url, requestParams.body, requestParams.params)
  }

  const { retry, ...invokeOptions } = options || {}

  // 构建调用参数
  const args = {
    url: requestParams.url,
    binding: requestParams.binding,
    body: requestParams.body || null,
    params: requestParams.params || null
  }

  // 如果需要重试
  if (retry) {
    const { invokeWithRetry } = await import('@/utils/TauriInvokeHandler')
    return await invokeWithRetry<T>('im_request_command', args, {
      ...retry,
      showError: invokeOptions.showError,
      customErrorMessage: invokeOptions.customErrorMessage
    })
  }

  // 普通调用
  return await invokeWithErrorHandler<T>('im_request_command', args, {
    ...invokeOptions,
    errorType: invokeOptions.errorType || ErrorType.Network
  })
}

/**
 * 静默的 IM 请求（不显示错误提示）
 *
 * @example
 * ```typescript
 * const result = await imRequestSilent({
 *   url: ImUrlEnum.NOTICE_UN_READ_COUNT
 * })
 * ```
 */
export async function imRequestSilent<T = any>(requestParams: ImRequestParams): Promise<T | null> {
  if (isWeb()) {
    try {
      const webReq = await getWebImRequest()
      return await webReq<T>(requestParams.url, requestParams.body, requestParams.params)
    } catch {
      return null
    }
  }
  const args = {
    url: requestParams.url,
    binding: requestParams.binding,
    body: requestParams.body || null,
    params: requestParams.params || null
  }
  return await invokeSilently<T>('im_request_command', args)
}

/**
 * 带重试机制的 IM 请求
 *
 * @example
 * ```typescript
 * const result = await imRequestWithRetry({
 *   url: ImUrlEnum.GET_CONTACT_LIST,
 *   params: { pageSize: 100 }
 * }, {
 *   maxRetries: 5,
 *   retryDelay: 2000
 * })
 * ```
 */
export async function imRequestWithRetry<T = any>(
  requestParams: ImRequestParams,
  retryOptions?: {
    maxRetries?: number
    retryDelay?: number
    showError?: boolean
    customErrorMessage?: string
  }
): Promise<T> {
  return await imRequest<T>(requestParams, {
    retry: retryOptions,
    showError: retryOptions?.showError,
    customErrorMessage: retryOptions?.customErrorMessage
  })
}

/**
 * 带 notificationSync 的 IM 请求（仅写操作需要读取“其他端同步未完成”时使用）
 *
 * @example
 * ```typescript
 * const result = await imRequestWithSync({ url: ImUrlEnum.UPDATE_ROOM_INFO, body })
 * if (result.notificationSync?.state === 'INCOMPLETE') { ... }
 * ```
 */
export async function imRequestWithSync<T = any>(
  requestParams: ImRequestParams,
  options?: Omit<ImRequestOptions, 'silent'>
): Promise<SyncResult<T>> {
  if (isWeb()) {
    const webReq = await getWebImRequestWithSync()
    const result = await webReq<T>(requestParams.url, requestParams.body, requestParams.params)
    return { data: result?.data as T, notificationSync: result?.notificationSync ?? null }
  }

  const args = {
    url: requestParams.url,
    binding: requestParams.binding,
    body: requestParams.body || null,
    params: requestParams.params || null
  }
  const result = await invokeWithErrorHandler<SyncResult<T> | null>('im_sync_request_command', args, {
    ...options,
    errorType: options?.errorType || ErrorType.Network
  })
  return { data: result?.data as T, notificationSync: result?.notificationSync ?? null }
}

/**
 * 快捷方法：获取用户详情
 */
export async function getUserDetail() {
  return await imRequest({
    url: ImUrlEnum.GET_USER_INFO_DETAIL
  })
}

/**
 * 快捷方法：获取群组详情
 */
export async function getGroupDetail(roomId: string, options?: { showError?: boolean }) {
  return await imRequest(
    {
      url: ImUrlEnum.GROUP_DETAIL,
      params: { id: roomId }
    },
    { showError: options?.showError }
  )
}

/**
 * 获取群组基础信息 [没进群的人、逻辑删除的群也可以查询]
 */
export async function getGroupInfo(roomId: string) {
  return await imRequest({
    url: ImUrlEnum.GROUP_INFO,
    params: { id: roomId }
  })
}

/**
 * 快捷方法：获取联系人列表
 */
export async function getContactList(options?: { pageSize?: number; cursor?: string }) {
  return await imRequest({
    url: ImUrlEnum.GET_CONTACT_LIST,
    params: {
      pageSize: options?.pageSize || 100,
      cursor: options?.cursor || ''
    }
  })
}

/**
 * 获取通知未读数
 */
export async function getNoticeUnreadCount() {
  return await imRequestSilent({
    url: ImUrlEnum.NOTICE_UN_READ_COUNT
  })
}

/**
 * 快捷方法：获取群公告列表
 */
export async function getAnnouncementList(roomId: string, page: number, pageSize: number = 10) {
  return await imRequest({
    url: ImUrlEnum.GET_ANNOUNCEMENT_LIST,
    params: {
      roomId,
      current: page,
      size: pageSize
    }
  })
}

export async function getMsgReadCount(msgIds: number[]) {
  return await imRequest(
    {
      url: ImUrlEnum.GET_MSG_READ_COUNT,
      params: {
        msgIds
      }
    },
    // #209：后台调用断网静默+日志。#229 后注意：唯一调用方 ReadCountQueue 已确认为
    // 整体死代码移除（无生产者无消费者），本 wrapper 暂无调用点，保留待已读计数功能复活时复用
    { showError: false }
  )
}

export async function markMsgRead(roomId: string, binding?: SessionIdentity) {
  return await imRequest(
    {
      binding,
      url: ImUrlEnum.MARK_MSG_READ,
      body: {
        roomId
      }
    },
    // #209：后台已读上报（chat store 队列 .catch 记日志；移动端滑动标记自带领域文案），不弹裸 toast
    { showError: false }
  )
}

export async function getFriendPage(
  options?: { pageSize?: number; cursor?: string },
  requestOptions?: { showError?: boolean }
) {
  return await imRequest(
    {
      url: ImUrlEnum.GET_FRIEND_PAGE,
      params: {
        pageSize: options?.pageSize || 100,
        cursor: options?.cursor || ''
      }
    },
    { showError: requestOptions?.showError }
  )
}

export async function getBadgeList() {
  return await imRequest({
    url: ImUrlEnum.GET_BADGE_LIST
  })
}

export async function getBadgesBatch(body: CacheBadgeReq[], options?: { showError?: boolean }) {
  return await imRequest(
    {
      url: ImUrlEnum.GET_BADGES_BATCH,
      body: {
        reqList: body
      }
    },
    { showError: options?.showError }
  )
}

export async function groupListMember(roomId: string, options?: { showError?: boolean }) {
  if (isWeb()) return await imRequest<UserItem[]>({ url: ImUrlEnum.GROUP_LIST_MEMBER, params: { roomId } }, options)
  const args: Record<string, any> = { roomId, room_id: roomId }
  return await invokeWithErrorHandler(TauriCommand.GET_ROOM_MEMBERS, args, {
    errorType: ErrorType.Network,
    showError: options?.showError
  })
}

/**
 * #484：群成员/权限当前事实（server 绕缓存一致读）。
 * 走 imRequest 而非 GET_ROOM_MEMBERS：后者是旧的整表成员列表（无调用者权限校验、profile 缺失即丢成员）。
 */
export async function groupUseState(
  params: { roomId: string | number; memberUids?: Array<string | number> },
  options?: { showError?: boolean }
) {
  return await imRequest<unknown>(
    {
      url: ImUrlEnum.GROUP_USE_STATE,
      params: {
        roomId: Number(params.roomId),
        ...(params.memberUids?.length ? { memberUids: params.memberUids.map((uid) => String(uid)) } : {})
      }
    },
    { showError: options?.showError }
  )
}

export async function getMsgList(body: { msgIds?: string[]; async?: boolean }) {
  return await imRequest({
    url: ImUrlEnum.GET_MSG_LIST,
    body
  })
}

export async function ModifyUserInfo(body: ModifyUserInfoType) {
  return await imRequest({
    url: ImUrlEnum.MODIFY_USER_INFO,
    body
  })
}

export async function setUserBadge(body: { badgeId: string }) {
  return await imRequest({
    url: ImUrlEnum.SET_USER_BADGE,
    body
  })
}

export async function markMsg(body: { msgId: string; markType: number; actType: number }) {
  return await imRequest({
    url: ImUrlEnum.MARK_MSG,
    body
  })
}

export async function blockUser(body: { uid: string; deadline: string }) {
  return await imRequest({
    url: ImUrlEnum.BLOCK_USER,
    body
  })
}

export async function recallMsg(body: { msgId: string; roomId: string }) {
  return await imRequest({
    url: ImUrlEnum.RECALL_MSG,
    body
  })
}

export async function addEmoji(body: { expressionUrl: string }) {
  return await imRequest({
    url: ImUrlEnum.ADD_EMOJI,
    body
  })
}

export async function deleteEmoji(body: { id: string }) {
  return await imRequest({
    url: ImUrlEnum.DELETE_EMOJI,
    body
  })
}

export async function getEmoji() {
  return await imRequest({
    url: ImUrlEnum.GET_EMOJI
  })
}

export async function uploadAvatar(body: { avatar: string }) {
  return await imRequest({
    url: ImUrlEnum.UPLOAD_AVATAR,
    body
  })
}

export async function getAllUserState() {
  return await imRequest({
    url: ImUrlEnum.GET_ALL_USER_STATE
  })
}

export async function changeUserState(params: { id: string }) {
  return await imRequest({
    url: ImUrlEnum.CHANGE_USER_STATE,
    params
  })
}

export async function searchFriend(params: { key: string }) {
  return await imRequest({
    url: ImUrlEnum.SEARCH_FRIEND,
    params
  })
}

export async function searchUser(params: { keyword: string; pageNo?: number; pageSize?: number }) {
  return await imRequest({
    url: ImUrlEnum.SEARCH_USER,
    params
  })
}

export async function sendAddFriendRequest(body: { targetUid: string; msg: string }) {
  return await imRequest({
    url: ImUrlEnum.SEND_ADD_FRIEND_REQUEST,
    body
  })
}

export async function requestNoticePage(params: {
  pageSize: number
  pageNo: number
  cursor: string
  click: boolean
  applyType: string
}) {
  return await imRequest({
    url: ImUrlEnum.REQUEST_NOTICE_PAGE,
    params
  })
}

export async function requestNoticeRead(body: { noticeIdList: string[] }) {
  return await imRequest({
    url: ImUrlEnum.REQUEST_NOTICE_READ,
    body
  })
}

export async function handleInvite(body: { applyId: string; state: number }) {
  return await imRequest({
    url: ImUrlEnum.HANDLE_INVITE,
    body
  })
}

export async function deleteFriend(body: { targetUid: string }) {
  return await imRequest({
    url: ImUrlEnum.DELETE_FRIEND,
    body
  })
}

export async function modifyFriendRemark(body: { targetUid: string; remark: string }) {
  return await imRequest({
    url: ImUrlEnum.MODIFY_FRIEND_REMARK,
    body
  })
}

export async function createGroup(body: { uidList: string[]; groupName?: string }) {
  return await imRequest({
    url: ImUrlEnum.CREATE_GROUP,
    body
  })
}

export async function inviteGroupMember(body: { roomId: string; uidList: string[] }) {
  return await imRequest({
    url: ImUrlEnum.INVITE_GROUP_MEMBER,
    body
  })
}

export async function removeGroupMember(
  body: { roomId: string; uidList: string[] },
  options?: { showError?: boolean }
) {
  return await imRequest(
    {
      url: ImUrlEnum.REMOVE_GROUP_MEMBER,
      body
    },
    options
  )
}

export async function getSessionDetail(params: { id: string }) {
  return await imRequest({
    url: ImUrlEnum.SESSION_DETAIL,
    params
  })
}

export async function getSessionDetailWithFriends(params: { id: string; roomType: number }) {
  return await imRequest({
    url: ImUrlEnum.SESSION_DETAIL_WITH_FRIENDS,
    params
  })
}

export async function setSessionTop(body: { roomId: string; top: boolean }, options?: { showError?: boolean }) {
  return await imRequest(
    {
      url: ImUrlEnum.SET_SESSION_TOP,
      body
    },
    options
  )
}

export async function deleteSession(body: { roomId: string }) {
  return await imRequest({
    url: ImUrlEnum.DELETE_SESSION,
    body
  })
}

export async function notification(
  body: { roomId: string; type: NotificationTypeEnum },
  options?: { showError?: boolean }
) {
  return await imRequest(
    {
      url: ImUrlEnum.NOTIFICATION,
      body
    },
    options
  )
}

export async function shield(body: { roomId: string; state: boolean }, options?: { showError?: boolean }) {
  return await imRequest(
    {
      url: ImUrlEnum.SHIELD,
      body
    },
    options
  )
}

export async function exitGroup(body: { roomId: string }, options?: { showError?: boolean }) {
  return await imRequest(
    {
      url: ImUrlEnum.EXIT_GROUP,
      body
    },
    options
  )
}

export async function addAdmin(
  body: { roomId: string; uidList: string[] },
  options?: { showError?: boolean }
): Promise<SyncResult<any>> {
  return await imRequestWithSync(
    {
      url: ImUrlEnum.ADD_ADMIN,
      body
    },
    options
  )
}

export async function revokeAdmin(
  body: { roomId: string; uidList: string[] },
  options?: { showError?: boolean }
): Promise<SyncResult<any>> {
  return await imRequestWithSync(
    {
      url: ImUrlEnum.REVOKE_ADMIN,
      body
    },
    options
  )
}

export async function groupList() {
  return await imRequest({
    url: ImUrlEnum.GROUP_LIST
  })
}

/**
 * 业务成功但部分在线端未收到通知时的统一提示文案
 */
export const NOTIFICATION_SYNC_INCOMPLETE_MESSAGE = '变更已保存，其他端同步尚未完成'

export async function updateRoomInfo(
  body: { id: string; name?: string; avatar?: string; allowScanEnter?: boolean },
  options?: { showError?: boolean }
): Promise<SyncResult<boolean>> {
  const chatStore = useChatStore()
  const groupStore = useGroupStore()
  const { useUserStore } = await import('@/stores/user')
  const { useGlobalStore } = await import('@/stores/global')
  const userStore = useUserStore()
  const globalStore = useGlobalStore()

  body.name = body.name ?? groupStore.countInfo!.groupName
  body.avatar = body.avatar ?? groupStore.countInfo!.avatar
  body.allowScanEnter = body.allowScanEnter ?? groupStore.countInfo!.allowScanEnter

  const roomId = body.id
  // 请求发出前的账号代次与当前会话，用于丢弃过期反馈（切换账号/切换房间后不再提示旧结果）
  const accountEpoch = `${userStore.userInfo?.uid ?? ''}#${sessionBinding.value?.sessionEpoch ?? -1}`

  const result = await imRequestWithSync<boolean>(
    {
      url: ImUrlEnum.UPDATE_ROOM_INFO,
      body
    },
    options
  )

  chatStore.updateSession(roomId, body)
  groupStore.updateGroupDetail(roomId, body)

  const currentEpoch = `${userStore.userInfo?.uid ?? ''}#${sessionBinding.value?.sessionEpoch ?? -1}`
  if (currentEpoch !== accountEpoch || globalStore.currentSessionRoomId !== roomId) {
    return result
  }

  if (result.notificationSync?.state === 'INCOMPLETE') {
    window.$message.warning(NOTIFICATION_SYNC_INCOMPLETE_MESSAGE)
  } else {
    window.$message.success('更新成功')
  }

  return result
}

export async function updateMyRoomInfo(
  body: { id: string; myName: string; remark: string },
  options?: { showError?: boolean }
) {
  return await imRequest(
    {
      url: ImUrlEnum.UPDATE_MY_ROOM_INFO,
      body
    },
    options
  )
}

export async function searchGroup(params: { account: string }) {
  return await imRequest({
    url: ImUrlEnum.SEARCH_GROUP,
    params
  })
}

export async function applyGroup(body: { account: string; msg: string; type: number }) {
  return await imRequest({
    url: ImUrlEnum.APPLY_GROUP,
    body
  })
}

export async function pushAnnouncement(body: { roomId: string; content: string; top: boolean }) {
  return await imRequest({
    url: ImUrlEnum.PUSH_ANNOUNCEMENT,
    body
  })
}

export async function deleteAnnouncement(params: { id: string }) {
  return await imRequest({
    url: ImUrlEnum.DELETE_ANNOUNCEMENT,
    params
  })
}

export async function editAnnouncement(body: { id: string; roomId: string; content: string; top: boolean }) {
  return await imRequest({
    url: ImUrlEnum.EDIT_ANNOUNCEMENT,
    body
  })
}

export async function getAnnouncementDetail(params: { roomId: string; announcementId: string }) {
  return await imRequest({
    url: ImUrlEnum.ANNOUNCEMENT,
    params
  })
}

export async function getCaptcha() {
  return await imRequest({
    url: ImUrlEnum.GET_CAPTCHA
  })
}

export async function sendCaptcha(body: {
  email: string
  uuid?: string
  operationType?: 'register' | 'forgot'
  templateCode: 'REGISTER_EMAIL' | 'REGISTER_SMS' | 'MOBILE_LOGIN' | 'MOBILE_EDIT' | 'EMAIL_EDIT' | 'PASSWORD_EDIT'
}) {
  return await imRequest({
    url: ImUrlEnum.SEND_CAPTCHA,
    body
  })
}

export async function initConfig() {
  return await imRequest({
    url: ImUrlEnum.INIT_CONFIG
  })
}

export async function getQiniuToken(params?: { scene?: string; fileName?: string }) {
  return await imRequest({
    url: ImUrlEnum.GET_QINIU_TOKEN,
    params: params || undefined
  })
}

/** 获取默认上传提供者 */
let __uploadProviderCache: { provider: 'qiniu' | 'minio' } | null = null
let __uploadProviderPending: Promise<{ provider: 'qiniu' | 'minio' }> | null = null

export async function getUploadProvider(): Promise<{ provider: 'qiniu' | 'minio' }> {
  if (__uploadProviderCache) return __uploadProviderCache
  if (__uploadProviderPending) return await __uploadProviderPending
  __uploadProviderPending = imRequest<{ provider: 'qiniu' | 'minio' }>({
    url: ImUrlEnum.STORAGE_PROVIDER
  }).then((res) => {
    __uploadProviderCache = res
    __uploadProviderPending = null
    return res
  })
  return await __uploadProviderPending
}

export async function register(body: RegisterUserReq) {
  return await imRequest({
    url: ImUrlEnum.REGISTER,
    body
  })
}

export async function login(body: LoginUserReq) {
  return await imRequest({
    url: ImUrlEnum.LOGIN,
    body
  })
}

export async function logout(body: { autoLogin: boolean }) {
  return await imRequest({
    url: ImUrlEnum.LOGOUT,
    body
  })
}

export async function forgetPassword(body: {
  email: string
  code: string
  uuid: string
  password: string
  confirmPassword: string
  key: string
}) {
  return await imRequest({
    url: ImUrlEnum.FORGET_PASSWORD,
    body
  })
}

export async function mergeMsg(
  body: { fromRoomId: string; type: number; roomIds: string[]; messageIds: string[] },
  binding?: SessionIdentity
) {
  return await imRequest({
    url: ImUrlEnum.MERGE_MSG,
    binding,
    body
  })
}

export async function getUserByIds(uidList: string[]): Promise<UserItem[]> {
  return await imRequest({
    url: ImUrlEnum.GET_USER_BY_IDS,
    body: { uidList }
  })
}

export async function generateQRCode(): Promise<UserItem[]> {
  return await imRequest({
    url: ImUrlEnum.GENERATE_QR_CODE
  })
}

export async function checkQRStatus(params: {
  qrId: string
  clientId: string
  deviceHash: string
  deviceType: string
}): Promise<UserItem[]> {
  return await imRequest(
    {
      url: ImUrlEnum.CHECK_QR_STATUS,
      params
    },
    {
      showError: false
    }
  )
}

// 扫描二维码
export async function scanQRCodeAPI(data: { qrId: string }) {
  return await imRequest({
    url: ImUrlEnum.SCAN_QR_CODE,
    body: data
  })
}

// 确认登录
export async function confirmQRCodeAPI(data: { qrId: string }) {
  return await imRequest({
    url: ImUrlEnum.CONFIRM_QR_CODE,
    body: data
  })
}

// 查看单条朋友圈
export async function feedDetail(params: { feedId: string }) {
  return await imRequest({
    url: ImUrlEnum.FEED_DETAIL,
    params
  })
}

export async function feedList(data: { pageSize?: number; cursor?: string }) {
  return await imRequest({
    url: ImUrlEnum.FEED_LIST,
    body: data
  })
}

export async function pushFeed(data: {
  content: string // 朋友圈文案
  mediaType: 0 | 1 | 2 // 媒体类型, 0-纯文本内容,1-图片加内容,2-视频加内容
  urls?: string[] // 图片URL列表
  videoUrl?: string // 视频URL
  permission: 'privacy' | 'open' | 'partVisible' | 'notAnyone' // 可见性权限
  uidList?: number[] // 权限限制的用户ID列表
  targetIds?: number[] // 权限限制的标签ID列表
}) {
  return await imRequest({
    url: ImUrlEnum.PUSH_FEED,
    body: data
  })
}

export async function delFeed(data: { feedId: string }) {
  return await imRequest({
    url: ImUrlEnum.DEL_FEED,
    body: data
  })
}

export async function editFeed(data: {
  id: number // 朋友圈ID
  content: string // 朋友圈文案
  mediaType: 0 | 1 | 2 // 媒体类型
  urls?: string[] // 图片URL列表
  videoUrl?: string // 视频URL
  permission: 'privacy' | 'open' | 'partVisible' | 'notAnyone' // 可见性权限
  uidList?: number[] // 权限限制的用户ID列表
  targetIds?: number[] // 权限限制的标签ID列表
}) {
  return await imRequest({
    url: ImUrlEnum.EDIT_FEED,
    body: data
  })
}

export async function getFeedPermission(params: { feedId: string }) {
  return await imRequest({
    url: ImUrlEnum.GET_FEED_PERMISSION,
    params
  })
}

// ==================== 朋友圈点赞相关 ====================

export async function feedLikeToggle(data: { feedId: string; actType: number }) {
  return await imRequest({
    url: ImUrlEnum.FEED_LIKE_TOGGLE,
    body: data
  })
}

export async function feedLikeList(params: { feedId: string }) {
  return await imRequest({
    url: ImUrlEnum.FEED_LIKE_LIST,
    params
  })
}

export async function feedLikeCount(params: { feedId: string }) {
  return await imRequest({
    url: ImUrlEnum.FEED_LIKE_COUNT,
    params
  })
}

export async function feedLikeHasLiked(params: { feedId: string }) {
  return await imRequest({
    url: ImUrlEnum.FEED_LIKE_HAS_LIKED,
    params
  })
}

// ==================== 朋友圈评论相关 ====================

export async function feedCommentAdd(data: {
  feedId: string
  content: string
  replyCommentId?: string
  replyUid?: string
}) {
  return await imRequest({
    url: ImUrlEnum.FEED_COMMENT_ADD,
    body: data
  })
}

export async function feedCommentDelete(data: { commentId: string }) {
  return await imRequest({
    url: ImUrlEnum.FEED_COMMENT_DELETE,
    body: data
  })
}

export async function feedCommentList(data: { feedId: string; pageSize?: number; cursor?: string }) {
  return await imRequest({
    url: ImUrlEnum.FEED_COMMENT_LIST,
    body: data
  })
}

export async function feedCommentCount(params: { feedId: string }) {
  return await imRequest({
    url: ImUrlEnum.FEED_COMMENT_COUNT,
    params
  })
}

export async function feedCommentAll(params: { feedId: string }) {
  return await imRequest({
    url: ImUrlEnum.FEED_COMMENT_ALL,
    params
  })
}
