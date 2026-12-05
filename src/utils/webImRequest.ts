import { ImUrlEnum } from '@/enums'
import { WsResponseMessageType } from '@/services/wsType'
import { useMitt } from '@/hooks/useMitt'
import { captureActiveWebCommandAuth } from '@/services/webCommandAuth'

/** 与 Rust im_request_client.rs 保持一致的 HTTP 方法 + 路径映射 */
const URL_MAP: Record<string, { method: string; path: string }> = {
  // Token / 认证相关
  login: { method: 'POST', path: 'oauth/anyTenant/login' },
  refreshToken: { method: 'POST', path: 'oauth/anyTenant/refresh' },
  forgetPassword: { method: 'PUT', path: 'oauth/anyTenant/password' },
  checkToken: { method: 'POST', path: 'oauth/check' },
  logout: { method: 'POST', path: 'oauth/anyUser/logout' },
  register: { method: 'POST', path: 'oauth/anyTenant/registerByEmail' },
  sendCaptcha: { method: 'POST', path: 'oauth/anyTenant/sendEmailCode' },
  getCaptcha: { method: 'GET', path: 'oauth/anyTenant/captcha' },
  generateQRCode: { method: 'GET', path: 'oauth/anyTenant/qr/generate' },
  checkQRStatus: { method: 'GET', path: 'oauth/anyTenant/qr/status/query' },
  scanQRCode: { method: 'POST', path: 'oauth/qrcode/scan' },
  confirmQRCode: { method: 'POST', path: 'oauth/qrcode/confirm' },

  // 系统相关
  getQiniuToken: { method: 'GET', path: 'system/anyTenant/ossToken' },
  initConfig: { method: 'GET', path: 'system/anyTenant/config/init' },
  storageProvider: { method: 'GET', path: 'system/anyTenant/storage/provider' },
  mapCoordTranslate: { method: 'GET', path: 'system/anyTenant/map/coord/translate' },
  mapReverseGeocode: { method: 'GET', path: 'system/anyTenant/map/geocoder/reverse' },
  mapStatic: { method: 'GET', path: 'system/anyTenant/map/static' },
  getAssistantModelList: { method: 'GET', path: 'system/model/list' },

  // 群公告相关
  announcement: { method: 'GET', path: 'im/room/announcement' },
  editAnnouncement: { method: 'POST', path: 'im/room/announcement/edit' },
  deleteAnnouncement: { method: 'POST', path: 'im/room/announcement/delete' },
  pushAnnouncement: { method: 'POST', path: 'im/room/announcement/push' },
  getAnnouncementList: { method: 'GET', path: 'im/room/announcement/list' },

  // 群聊申请相关
  applyGroup: { method: 'POST', path: 'im/room/apply/group' },

  // 群聊搜索和管理
  searchGroup: { method: 'GET', path: 'im/room/search' },
  updateMyRoomInfo: { method: 'POST', path: 'im/room/updateMyRoomInfo' },
  updateRoomInfo: { method: 'POST', path: 'im/room/updateRoomInfo' },
  groupList: { method: 'GET', path: 'im/room/group/list' },
  groupListMember: { method: 'GET', path: 'im/room/group/listMember' },
  groupDetail: { method: 'GET', path: 'im/room/group/detail' },
  groupInfo: { method: 'GET', path: 'im/room/group/info' },
  // #484：群成员/权限当前事实（绕缓存一致读）
  groupUseState: { method: 'GET', path: 'im/room/group/use-state' },

  // 群聊管理员
  revokeAdmin: { method: 'DELETE', path: 'im/room/group/admin' },
  addAdmin: { method: 'PUT', path: 'im/room/group/admin' },

  // 群聊成员管理
  exitGroup: { method: 'DELETE', path: 'im/room/group/member/exit' },
  acceptInvite: { method: 'POST', path: 'im/room/group/invite/accept' },
  inviteList: { method: 'GET', path: 'im/room/group/invite/list' },
  inviteGroupMember: { method: 'POST', path: 'im/room/group/member' },
  removeGroupMember: { method: 'DELETE', path: 'im/room/group/member' },
  createGroup: { method: 'POST', path: 'im/room/group' },

  // 聊天会话相关
  shield: { method: 'POST', path: 'im/chat/setShield' },
  notification: { method: 'POST', path: 'im/chat/notification' },
  deleteSession: { method: 'DELETE', path: 'im/chat/delete' },
  setSessionTop: { method: 'POST', path: 'im/chat/setTop' },
  sessionDetailWithFriends: { method: 'GET', path: 'im/chat/contact/detail/friend' },
  sessionDetail: { method: 'GET', path: 'im/chat/contact/detail' },
  setHide: { method: 'POST', path: 'im/chat/setHide' },

  // 消息已读未读
  getMsgReadCount: { method: 'GET', path: 'im/chat/msg/read' },
  markMsgRead: { method: 'PUT', path: 'im/chat/msg/read' },
  sendMsg: { method: 'POST', path: 'im/chat/msg' },
  getMsgReadList: { method: 'GET', path: 'im/chat/msg/read/page' },

  // 好友相关
  modifyFriendRemark: { method: 'POST', path: 'im/user/friend/updateRemark' },
  deleteFriend: { method: 'DELETE', path: 'im/user/friend' },
  sendAddFriendRequest: { method: 'POST', path: 'im/room/apply/apply' },
  handleInvite: { method: 'POST', path: 'im/room/apply/handler/apply' },
  noticeUnReadCount: { method: 'GET', path: 'im/room/notice/unread' },
  requestNoticePage: { method: 'GET', path: 'im/room/notice/page' },
  getFriendPage: { method: 'GET', path: 'im/user/friend/page' },
  getContactList: { method: 'GET', path: 'im/chat/contact/list' },
  searchFriend: { method: 'GET', path: 'im/user/friend/search' },
  searchUser: { method: 'GET', path: 'im/user/search' },

  // 用户状态相关
  changeUserState: { method: 'POST', path: 'im/user/state/changeState' },
  getAllUserState: { method: 'GET', path: 'im/user/state/list' },

  // 用户信息相关
  uploadAvatar: { method: 'POST', path: 'im/user/avatar' },
  getEmoji: { method: 'GET', path: 'im/user/emoji/list' },
  deleteEmoji: { method: 'DELETE', path: 'im/user/emoji' },
  addEmoji: { method: 'POST', path: 'im/user/emoji' },
  setUserBadge: { method: 'PUT', path: 'im/user/badge' },
  ModifyUserInfo: { method: 'PUT', path: 'im/user/info' },
  getUserInfoDetail: { method: 'GET', path: 'im/user/userInfo' },
  getBadgesBatch: { method: 'POST', path: 'im/user/badges/batch' },
  getBadgeList: { method: 'GET', path: 'im/user/badges' },
  blockUser: { method: 'PUT', path: 'im/user/black' },
  getUserById: { method: 'GET', path: 'im/user/getById/{id}' },
  getUserByIds: { method: 'POST', path: 'im/user/getUserByIds' },

  // 消息相关
  recallMsg: { method: 'PUT', path: 'im/chat/msg/recall' },
  markMsg: { method: 'PUT', path: 'im/chat/msg/mark' },
  getMsgPage: { method: 'GET', path: 'im/chat/msg/page' },
  getMsgList: { method: 'POST', path: 'im/chat/msg/list' },
  getMsgWindow: { method: 'POST', path: 'im/chat/msg/window' },
  getMemberStatistic: { method: 'GET', path: 'im/chat/member/statistic' },
  mergeMsg: { method: 'POST', path: 'im/room/mergeMessage' },

  // 朋友圈相关
  feedList: { method: 'POST', path: 'im/feed/list' },
  pushFeed: { method: 'POST', path: 'im/feed/pushFeed' },
  getFeedPermission: { method: 'GET', path: 'im/feed/getFeedPermission' },
  editFeed: { method: 'POST', path: 'im/feed/edit' },
  delFeed: { method: 'POST', path: 'im/feed/del' },
  feedDetail: { method: 'GET', path: 'im/feed/detail' },
  feedLikeToggle: { method: 'POST', path: 'im/feed/like/toggle' },
  feedLikeList: { method: 'GET', path: 'im/feed/like/list' },
  feedLikeCount: { method: 'GET', path: 'im/feed/like/count' },
  feedLikeHasLiked: { method: 'GET', path: 'im/feed/like/hasLiked' },
  feedCommentAdd: { method: 'POST', path: 'im/feed/comment/add' },
  feedCommentDelete: { method: 'POST', path: 'im/feed/comment/delete' },
  feedCommentList: { method: 'POST', path: 'im/feed/comment/list' },
  feedCommentAll: { method: 'GET', path: 'im/feed/comment/all' },
  feedCommentCount: { method: 'GET', path: 'im/feed/comment/count' },

  // 文件下载签名（BL-003 sign-on-access）
  fileSignDownload: { method: 'POST', path: 'im/file/sign-download' },

  // AIclaw AI 助理（固定路径）
  aiclawCreate: { method: 'POST', path: 'im/aiclaw/create' },
  aiclawList: { method: 'GET', path: 'im/aiclaw/list' },
  // 以下接口为动态路径，需要调用方通过 params._pathUid 传入 uid 替换 {uid}
  aiclawProfile: { method: 'PUT', path: 'im/aiclaw/{uid}/profile' },
  aiclawActivationToken: { method: 'GET', path: 'im/aiclaw/{uid}/activation-token' },
  aiclawRefreshActivation: { method: 'POST', path: 'im/aiclaw/{uid}/refresh-activation' },
  aiclawDeactivate: { method: 'POST', path: 'im/aiclaw/{uid}/deactivate' },
  aiclawRestore: { method: 'POST', path: 'im/aiclaw/{uid}/restore' },
  aiclawAuthConfirm: { method: 'POST', path: 'im/aiclaw/{uid}/auth-confirm' },
  aiclawSetPersona: { method: 'PUT', path: 'im/aiclaw/{uid}/persona' },
  aiclawConversations: { method: 'GET', path: 'im/aiclaw/{uid}/conversations' },
  aiclawConversationMessages: { method: 'GET', path: 'im/aiclaw/{uid}/conversations/{friendUid}/messages' },
  aiclawFriends: { method: 'GET', path: 'im/aiclaw/{uid}/friends' },
  aiclawRemoveFriend: { method: 'DELETE', path: 'im/aiclaw/{uid}/friends/{friendUid}' },
  aiclawSetRelation: { method: 'PUT', path: 'im/aiclaw/{uid}/friends/{friendUid}/relation' },
  aiclawGroupConfigList: { method: 'GET', path: 'im/aiclaw/group/config' },
  aiclawGroupConfigUpdate: { method: 'PUT', path: 'im/aiclaw/group/config' },
  // #484：aiclaw 群配置当前事实（绕缓存一致读，PRESENT/NOT_ACCESSIBLE）
  aiclawGroupConfigCurrent: { method: 'GET', path: 'im/aiclaw/group/config/current' },
  aiclawThinkingDetail: { method: 'GET', path: 'im/aiclaw/thinking/{thinkingId}' },
  aiclawThinkingByTrigger: { method: 'POST', path: 'im/aiclaw/thinking/by-trigger' },
  aiclawCommands: { method: 'POST', path: 'im/aiclaw/commands' },
  aiclawCommandResult: { method: 'GET', path: 'im/aiclaw/commands/{requestId}' },
  aiclawCommandApprove: { method: 'POST', path: 'im/aiclaw/commands/{requestId}/approve' },
  aiclawCommandReject: { method: 'POST', path: 'im/aiclaw/commands/{requestId}/reject' },
  aiclawCommandApprovals: { method: 'GET', path: 'im/aiclaw/commands/approvals' },
  // aichatoverview#504：主人命令权限（默认规则查看、群覆盖、指定名单）
  aiclawCommandPolicy: { method: 'GET', path: 'im/aiclaw/command/policy' },
  aiclawCommandPolicyUpdate: { method: 'PUT', path: 'im/aiclaw/command/policy' }
}

// 与联调契约一致：Authorization 头直接使用 base64 值（无 "Basic " 前缀）
// 客户端凭证：luohuo_web:luohuo_web_secret（来自数据库 def_client 表）
const BASIC_AUTH = btoa('luohuo_web:luohuo_web_secret')

/**
 * aichatoverview#483：Web 请求的真实期限（毫秒）。
 *
 * 之前这里没有任何 signal/超时：单飞只是不再发起新请求，已悬挂的连接与任务永不释放，
 * 恢复周期会把悬挂请求越堆越多。用 AbortController 真正中断底层 fetch。
 * 30s 覆盖正常 IM 往返（含弱网重传），不作为本票测得的新 SLA。
 */
const WEB_IM_REQUEST_TIMEOUT_MS = 30_000

/**
 * Web 模式 IM HTTP 请求工具，替代 invoke('im_request_command')
 */
export type WebImRequestOrigin = { token: string; isCurrent: () => boolean; onExpired?: () => void }

export async function webImRequest<T = any>(
  url: ImUrlEnum,
  body?: any,
  params?: Record<string, any>,
  origin?: WebImRequestOrigin
): Promise<T> {
  const result = await webImRequestRaw(url, body, params, origin)
  return (result && typeof result === 'object' && 'code' in result ? result.data : result) as T
}

/**
 * 与 webImRequest 同一请求路径，但返回归一化后的 { data, notificationSync }，
 * 用于需要读取顶层 notificationSync（部分端同步未完成）的写操作。
 */
export async function webImRequestWithSync<T = any>(
  url: ImUrlEnum,
  body?: any,
  params?: Record<string, any>
): Promise<{ data: T; notificationSync?: { state?: string } | null }> {
  const result = await webImRequestRaw(url, body, params)
  const isEnvelope = result && typeof result === 'object' && 'code' in result
  return {
    data: (isEnvelope ? result.data : result) as T,
    notificationSync: isEnvelope ? (result.notificationSync ?? null) : null
  }
}

async function webImRequestRaw(
  url: ImUrlEnum,
  body?: any,
  params?: Record<string, any>,
  origin?: WebImRequestOrigin
): Promise<any> {
  const baseUrl = import.meta.env.VITE_WEB_API_URL
  if (!baseUrl) {
    throw new Error('[webImRequest] VITE_WEB_API_URL 未配置')
  }

  const mapping = URL_MAP[url as string]
  if (!mapping) {
    throw new Error(`[webImRequest] 未找到 URL 映射: ${url}`)
  }

  const { method } = mapping
  // 支持路径变量替换（如 {uid}）
  let resolvedPath = mapping.path
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      const placeholder = `{${k}}`
      if (resolvedPath.includes(placeholder)) {
        resolvedPath = resolvedPath.replace(placeholder, String(v))
        delete params[k]
      }
    }
  }

  // 构建完整 URL，附加查询参数
  let fullUrl = `${baseUrl}/${resolvedPath}`
  if (params && Object.keys(params).length > 0) {
    const searchParams = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null) {
        if (Array.isArray(v)) {
          v.forEach((item) => searchParams.append(k, String(item)))
        } else {
          searchParams.set(k, String(v))
        }
      }
    }
    const qs = searchParams.toString()
    if (qs) fullUrl += `?${qs}`
  }

  const authEpoch = captureActiveWebCommandAuth()
  const { useUserStore } = await import('@/stores/user')
  const userStore = useUserStore()
  const getToken = () => {
    const userInfo = userStore.userInfo
    return userInfo && 'token' in userInfo && typeof userInfo.token === 'string' ? userInfo.token : undefined
  }
  const token = origin?.token ?? getToken()
  const uid = userStore.userInfo?.uid
  const assertOrigin = () => {
    if (origin && (!origin.isCurrent() || getToken() !== token)) {
      throw new Error('[webImRequest] 账号或后端代次已失效')
    }
  }
  assertOrigin()

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: BASIC_AUTH
  }
  if (token) {
    headers['Token'] = token
  }

  const fetchOptions: RequestInit = {
    method,
    headers,
    ...(origin && method === 'GET' ? { cache: 'no-store' } : {})
  }

  // GET 不带 body，其他方法（含 DELETE）有 body 时携带
  if (method !== 'GET' && body !== undefined && body !== null) {
    fetchOptions.body = JSON.stringify(body)
  }

  // aichatoverview#483：Web 侧同样需要真实期限。没有 signal 时 fetch 永不结束，
  // 单飞只是不再发起新请求，悬挂的连接/任务并不释放。AbortSignal.timeout 会真正中断底层请求。
  // 30s 覆盖正常 IM 往返（含弱网重传），不作为本票测得的新 SLA。
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), WEB_IM_REQUEST_TIMEOUT_MS)
  fetchOptions.signal = controller.signal

  let response: Response
  try {
    response = await fetch(fullUrl, fetchOptions)
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error(`[webImRequest] 请求超时（${WEB_IM_REQUEST_TIMEOUT_MS}ms）: ${resolvedPath}`)
    }
    throw error
  } finally {
    clearTimeout(timer)
  }

  assertOrigin()
  if (!response.ok) {
    if (response.status === 401) origin?.onExpired?.()
    throw new Error(`[webImRequest] HTTP ${response.status}: ${response.statusText}`)
  }

  const result = await response.json()
  assertOrigin()

  // 后端统一响应格式: { code, success, data, msg }
  // code 406 = Token 已过期（HTTP 状态码仍为 200，需判断 code 字段）
  if (result && typeof result === 'object' && 'code' in result) {
    if (result.code === 406) {
      if (origin) origin.onExpired?.()
      else if (
        token &&
        authEpoch !== undefined &&
        captureActiveWebCommandAuth() === authEpoch &&
        getToken() === token
      ) {
        useMitt.emit(WsResponseMessageType.TOKEN_EXPIRED, { uid })
      }
      throw new Error('[webImRequest] Token 已过期 (code 406)')
    }
    if (result.code !== 200 && result.code !== 0) {
      throw new Error(`[webImRequest] 业务错误 ${result.code}: ${result.msg || '未知错误'}`)
    }
    return result
  }

  return result
}
