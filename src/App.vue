<template>
  <div class="h-100vh w-100vw">
    <NaiveProvider :message-max="3" :notific-max="3" class="h-full">
      <div v-if="!isLock" class="h-full">
        <router-view />
      </div>
      <!-- 锁屏页面 -->
      <LockScreen v-else />
    </NaiveProvider>
    <!-- 内存监控组件（仅开发环境 + PC home 窗口） -->
    <MemoryMonitor v-if="isDev && showMemoryMonitor && isHomeDesktopWindow" />
  </div>
  <component :is="mobileRtcCallFloatCell" v-if="mobileRtcCallFloatCell" />
</template>
<script setup lang="ts">
import { info as tauriInfo } from '@tauri-apps/plugin-log'
import { exit } from '@tauri-apps/plugin-process'
import { loadLanguage } from '@/services/i18n'
import { CallTypeEnum, EventEnum, ThemeEnum, ChangeTypeEnum, MittEnum, OnlineEnum, RoomTypeEnum } from '@/enums'
import { useGlobalShortcut } from '@/hooks/useGlobalShortcut.ts'
import { useMitt } from '@/hooks/useMitt.ts'
import { useGhostSessionGuard } from '@/hooks/useGhostSessionGuard.ts'
import { armBootSuppression } from '@/utils/errorToastSuppression'
import { broadcastMemberChange, broadcastRoomDissolution } from '@/utils/memberChangeBroadcast'
import { useWindow } from '@/hooks/useWindow.ts'
import { useNetworkStatus } from '@/hooks/useNetworkStatus'
import { useGlobalStore } from '@/stores/global'
import { useSettingStore } from '@/stores/setting.ts'
import { isDesktop, isIOS, isMobile, isWeb, isWindows10 } from '@/utils/PlatformConstants'
// Web 模式下 @tauri-apps/plugin-log 不可用，使用 console 替代
const info = isWeb() ? (..._args: any[]) => Promise.resolve() : tauriInfo
import LockScreen from '@/views/LockScreen.vue'
import MemoryMonitor from '@/components/common/MemoryMonitor.vue'
import { unreadCountManager } from '@/utils/UnreadCountManager'
import { handleUserInfoChange, type UserInfoChangePayload } from '@/utils/userInfoChange'
import { handleSessionExpired, handleWebTokenExpired } from '@/utils/sessionExpired'
import webSocketWebClient from '@/services/webSocketWeb'
import {
  type LoginSuccessResType,
  type OnStatusChangeType,
  WsResponseMessageType,
  type WsTokenExpire
} from '@/services/wsType.ts'
import { useContactStore } from '@/stores/contacts.ts'
import { useGroupStore } from '@/stores/group'
import { useUserStore } from '@/stores/user'
import { useChatStore } from '@/stores/chat'
import { useAnnouncementStore } from '@/stores/announcement'
import { useFeedStore } from '@/stores/feed'
import { useFeedNotificationStore } from '@/stores/feedNotification'
import type { MarkItemType, RevokedMsgType, UserItem } from '@/services/types.ts'
import * as ImRequestUtils from '@/utils/ImRequestUtils'
import { listen } from '@tauri-apps/api/event'
import { listenBound } from '@/services/sessionBinding'
import { useTauriListener } from '@/hooks/useTauriListener'
import { updateSettings } from '@/services/tauriCommand.ts'
import { useI18n } from 'vue-i18n'
const mobileRtcCallFloatCell = isMobile()
  ? defineAsyncComponent(() => import('@/mobile/components/RtcCallFloatCell.vue'))
  : null

const isDev = import.meta.env.DEV
const showMemoryMonitor = ref(true)

// Web 模式不使用 WebviewWindow
// 注意：不能使用顶层 await（会使组件变成 async component，无 Suspense 则渲染空白）
const appWindow = ref<any>(null)
if (!isWeb()) {
  import('@tauri-apps/api/webviewWindow').then(({ WebviewWindow }) => {
    appWindow.value = WebviewWindow.getCurrent()
  })
}

const isHomeDesktopWindow = computed(() => isDesktop() && !isWeb() && appWindow.value?.label === 'home')

const userStore = useUserStore()
const contactStore = useContactStore()
const announcementStore = useAnnouncementStore()
const feedStore = useFeedStore()
const feedNotificationStore = useFeedNotificationStore()
const userUid = computed(() => userStore.userInfo!.uid)
const groupStore = useGroupStore()
const chatStore = useChatStore()
const { createRtcCallWindow, sendWindowPayload } = useWindow()
const globalStore = useGlobalStore()
const router = useRouter()
const { addListener } = useTauriListener()
// 只在桌面端初始化窗口管理功能
const { createWebviewWindow } = isDesktop() && !isWeb() ? useWindow() : { createWebviewWindow: () => {} }
const settingStore = useSettingStore()
const { themes, lockScreen, page, login } = storeToRefs(settingStore)
// 全局快捷键管理
const { initializeGlobalShortcut, cleanupGlobalShortcut } = useGlobalShortcut()
// 提前初始化网络状态监听，确保不错过 WebSocket 状态变化事件
if (isDesktop() && !isWeb()) {
  useNetworkStatus()
}

/** 不需要锁屏的页面 */
const LockExclusion = new Set(['/login', '/tray', '/qrCode', '/about', '/onlineStatus', '/capture'])
const isLock = computed(() => {
  return !LockExclusion.has(router.currentRoute.value.path) && lockScreen.value.enable
})

/** 禁止图片以及输入框的拖拽 */
const preventDrag = (e: MouseEvent) => {
  const event = e.target as HTMLElement
  // 检查目标元素是否是<img>元素
  if (event.nodeName.toLowerCase() === 'img' || event.nodeName.toLowerCase() === 'input') {
    e.preventDefault()
  }
}
const preventGlobalContextMenu = (event: MouseEvent) => event.preventDefault()

useMitt.on(WsResponseMessageType.VideoCallRequest, (event) => {
  info(`收到通话请求：${JSON.stringify(event)}`)
  const remoteUid = event.callerUid
  const callType = event.isVideo ? CallTypeEnum.VIDEO : CallTypeEnum.AUDIO

  if (isMobile()) {
    useMitt.emit(MittEnum.MOBILE_RTC_CALL_REQUEST, {
      ...event,
      callerUid: remoteUid
    })
    return
  }

  handleVideoCall(remoteUid, callType)
})

useMitt.on(WsResponseMessageType.LOGIN_SUCCESS, async (data: LoginSuccessResType) => {
  const { ...rest } = data
  // 自己更新自己上线
  groupStore.updateOnlineNum({
    uid: rest.uid,
    isAdd: true
  })
  groupStore.updateUserItem(rest.uid, {
    activeStatus: OnlineEnum.ONLINE,
    avatar: rest.avatar,
    account: rest.account,
    lastOptTime: Date.now(),
    name: rest.name,
    uid: rest.uid
  })
  // 刚登录成功时同步当前/首个群聊的成员信息，避免消息显示“未知用户”
  await refreshActiveGroupMembers()
  await chatStore.reconcileThinkingAfterReconnect()
  chatStore.startOnlineThinkingCalibration()
})

useMitt.on(WsResponseMessageType.MSG_RECALL, (data: RevokedMsgType) => {
  chatStore.updateRecallMsg(data)
})

useMitt.on(WsResponseMessageType.MY_ROOM_INFO_CHANGE, (data: { myName: string; roomId: string; uid: string }) => {
  // 更新用户在群聊中的昵称
  groupStore.updateUserItem(data.uid, { myName: data.myName }, data.roomId)
})

useMitt.on(
  WsResponseMessageType.REQUEST_NEW_FRIEND,
  async (data: { uid: number; unReadCount4Friend: number; unReadCount4Group: number }) => {
    console.log('收到好友申请')
    // 更新未读数
    globalStore.unReadMark.newFriendUnreadCount = data.unReadCount4Friend || 0
    globalStore.unReadMark.newGroupUnreadCount = data.unReadCount4Group || 0

    unreadCountManager.refreshBadge(globalStore.unReadMark, feedStore.unreadCount)

    // 刷新好友申请列表
    await contactStore.getApplyPage('friend', true)
  }
)

useMitt.on(WsResponseMessageType.NOTIFY_EVENT, async () => {
  await contactStore.getApplyUnReadCount()
  await Promise.all([contactStore.getApplyPage('friend', true), contactStore.getApplyPage('group', true)])
})

// #484：成员变更通知只作失效提示，真正事实以一次「当前读」为准（设计 §4.2）。
// 旧实现直接按通知载荷增删成员/改人数，晚到的旧包会把已撤销的管理员或已退出的成员写回去。
const handleSelfRemove = async (roomId: string) => {
  info('本人退出群聊提示，按服务端当前事实校准')
  groupStore.invalidateGroupUse(roomId, 'self-remove-hint')
  const state = await groupStore.ensureGroupUse(roomId)
  // 只有可信「不可访问」才清理；读失败保留可读缓存（不假称已校准）
  if (state?.outcome !== 'NOT_ACCESSIBLE') return
  chatStore.removeSession(roomId)
  groupStore.removeAllUsers(roomId)
  // 如果当前会话就是被移除的群聊，切换到其他会话
  if (globalStore.currentSessionRoomId === roomId) {
    globalStore.updateCurrentSessionRoomId(chatStore.sessionList[0]?.roomId ?? '')
  }
}

// 处理其他成员被移除
const handleOtherMemberRemove = async (_uid: string, roomId: string) => {
  info('群成员退出群聊提示，按服务端当前事实校准')
  groupStore.invalidateGroupUse(roomId, 'member-remove-hint')
  // 展示列表按当前事实重拉（旧包不再直接增删成员）；失败不阻塞校准
  await groupStore.getGroupUserList(roomId, true).catch(() => undefined)
  await groupStore.ensureGroupUse(roomId)
}

// 处理群成员移除
const handleMemberRemove = async (userList: UserItem[], roomId: string) => {
  for (const user of userList) {
    if (isSelfUser(user.uid)) {
      await handleSelfRemove(roomId)
    } else {
      await handleOtherMemberRemove(user.uid, roomId)
    }
  }
}

// 处理其他成员加入群聊
const handleOtherMemberAdd = async (_user: UserItem, roomId: string) => {
  info('群成员加入群聊提示，按服务端当前事实校准')
  groupStore.invalidateGroupUse(roomId, 'member-add-hint')
  // 新人可能不在本地列表里：重拉展示列表后，再由当前读覆盖角色/人数等权威字段
  await groupStore.getGroupUserList(roomId, true).catch(() => undefined)
  await groupStore.ensureGroupUse(roomId)
}

// 检查是否为当前用户
const isSelfUser = (uid: string): boolean => {
  return uid === userStore.userInfo!.uid
}

// 处理自己加入群聊
const handleSelfAdd = async (roomId: string) => {
  info('本人加入群聊提示，加载会话并按当前事实校准')
  await chatStore.addSession(roomId)
  groupStore.invalidateGroupUse(roomId, 'self-add-hint')
  try {
    await groupStore.getGroupUserList(roomId, true)
  } catch (error) {
    console.error('初始化群成员失败:', error)
  }
  await groupStore.ensureGroupUse(roomId)
}

// 处理群成员添加
const handleMemberAdd = async (userList: UserItem[], roomId: string) => {
  for (const user of userList) {
    if (isSelfUser(user.uid)) {
      await handleSelfAdd(roomId)
    } else {
      await handleOtherMemberAdd(user, roomId)
    }
  }
}

useMitt.on(
  WsResponseMessageType.WS_MEMBER_CHANGE,
  async (param: {
    roomId: string
    changeType: ChangeTypeEnum
    userList: UserItem[]
    totalNum: number
    onlineNum: number
  }) => {
    info('监听到群成员变更消息')
    const isRemoveAction = param.changeType === ChangeTypeEnum.REMOVE || param.changeType === ChangeTypeEnum.EXIT_GROUP
    if (isRemoveAction) {
      await handleMemberRemove(param.userList, param.roomId)
    } else {
      await handleMemberAdd(param.userList, param.roomId)
    }

    // #210 二期：跨窗直驱广播（#239 PR2 后与活同步按 #67 P1 互斥——防双写，见 memberChangeBroadcast.ts）
    void broadcastMemberChange(param)
  }
)

useMitt.on(WsResponseMessageType.MSG_MARK_ITEM, async (data: { markList: MarkItemType[] }) => {
  console.log('收到消息标记更新:', data)

  // 确保data.markList是一个数组再传递给updateMarkCount
  if (data && data.markList && Array.isArray(data.markList)) {
    await chatStore.updateMarkCount(data.markList)
  } else if (data && !Array.isArray(data)) {
    // 兼容处理：如果直接收到了单个MarkItemType对象
    await chatStore.updateMarkCount([data as unknown as MarkItemType])
  }
})

useMitt.on(WsResponseMessageType.REQUEST_APPROVAL_FRIEND, async () => {
  // 刷新好友列表以获取最新状态
  await contactStore.getContactList(true)
  await contactStore.getApplyUnReadCount()
  unreadCountManager.refreshBadge(globalStore.unReadMark, feedStore.unreadCount)
})

useMitt.on(WsResponseMessageType.ROOM_INFO_CHANGE, async (data: { roomId: string; name: string; avatar: string }) => {
  // 根据roomId修改对应房间中的群名称和群头像
  const { roomId, name, avatar } = data

  // 更新chatStore中的会话信息
  chatStore.updateSession(roomId, {
    name,
    avatar
  })
})

// REQ-016 #194：资料变更（改名/简介/头像/好友备注）→ 失效缓存重拉并 patch 各视图
useMitt.on(WsResponseMessageType.USER_INFO_CHANGE, async (data: UserInfoChangePayload) => {
  await handleUserInfoChange(data)
})

// REQ-017 #198：WS 鉴权失败（4001 + refresh 自愈失败 / web 直连 4001）→ 跳登录重鉴（绝不假在线）
useMitt.on(WsResponseMessageType.WS_AUTH_FAILED, async () => {
  await handleSessionExpired()
})

useMitt.on(WsResponseMessageType.TOKEN_EXPIRED, async (wsTokenExpire: WsTokenExpire) => {
  if (isWeb()) {
    await handleWebTokenExpired(wsTokenExpire, userStore.userInfo)
    return
  }
  if (Number(userUid.value) === Number(wsTokenExpire.uid) && userStore.userInfo!.client === wsTokenExpire.client) {
    const { useLogin } = await import('@/hooks/useLogin')
    const { resetLoginState, logout } = useLogin()
    if (isMobile()) {
      try {
        // 1. 先重置登录状态（不请求接口，只清理本地）
        await resetLoginState()
        // 2. 调用登出方法
        await logout()

        settingStore.toggleLogin(false, false)

        // 3. 立即跳转到登录页，使用 replace 替换当前路由
        const router = await import('@/router')
        await router.default.replace('/mobile/login')

        // 4. 跳转后再显示弹窗提示（仅在移动原生端，web 端跳转即可）
        if (isMobile()) {
          const { showDialog } = await import('vant')
          await import('vant/es/dialog/style')

          showDialog({
            title: '登录失效',
            message: '您的账号已在其他设备登录，请重新登录',
            confirmButtonText: '我知道了',
            showCancelButton: false,
            closeOnClickOverlay: false,
            closeOnPopstate: false,
            allowHtml: false
          })
        }
      } catch (error) {
        console.error('处理token过期失败：', error)
      }
    } else {
      // 桌面端处理：聚焦主窗口并显示远程登录弹窗
      const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow')
      const home = await WebviewWindow.getByLabel('home')
      await home?.setFocus()
      const remoteIp = wsTokenExpire.ip || '未知IP'
      await sendWindowPayload('login', {
        remoteLogin: {
          ip: remoteIp,
          timestamp: Date.now()
        }
      })
      await ImRequestUtils.logout({ autoLogin: login.value.autoLogin })
      await resetLoginState()
      await logout()
      // aichatoverview#395：与移动共用身份清理行为。
      settingStore.toggleLogin(false, false)
    }
  }
})

useMitt.on(WsResponseMessageType.INVALID_USER, (param: { uid: string }) => {
  console.log('无效用户')
  const data = param
  // 消息列表删掉拉黑的发言
  // chatStore.filterUser(data.uid)
  // 群成员列表删掉拉黑的用户
  groupStore.removeUserItem(data.uid)
})

useMitt.on(WsResponseMessageType.ONLINE, async (onStatusChangeType: OnStatusChangeType) => {
  console.log('收到用户上线通知')
  // 群聊
  if (onStatusChangeType.type === 1) {
    groupStore.updateOnlineNum({
      roomId: onStatusChangeType.roomId,
      onlineNum: onStatusChangeType.onlineNum,
      isAdd: true
    })
    groupStore.updateUserItem(
      onStatusChangeType.uid,
      {
        activeStatus: OnlineEnum.ONLINE,
        lastOptTime: onStatusChangeType.lastOptTime
      },
      onStatusChangeType.roomId
    )
  } else if (onStatusChangeType.type === 2) {
    // 好友上线：更新 groupStore 缓存和联系人列表
    groupStore.cacheFriendInfo(onStatusChangeType.uid, {
      activeStatus: OnlineEnum.ONLINE,
      lastOptTime: onStatusChangeType.lastOptTime
    })
    groupStore.updateUserItem(
      onStatusChangeType.uid,
      {
        activeStatus: OnlineEnum.ONLINE,
        lastOptTime: onStatusChangeType.lastOptTime
      },
      'all'
    )
  }
})

useMitt.on(WsResponseMessageType.ROOM_DISSOLUTION, async (roomId: string) => {
  console.log('收到群解散通知', roomId)
  // #484：解散通知也只作失效提示——先按当前事实确认不可访问，再退场；
  // 读失败时保留合法本地聊天历史（不物理删），不假称已确认解散。
  groupStore.invalidateGroupUse(roomId, 'dissolution-hint')
  const state = await groupStore.ensureGroupUse(roomId)
  if (state?.outcome !== 'NOT_ACCESSIBLE') return
  chatStore.removeDissolvedSession(roomId)
  // #210 二期：跨窗直驱广播（管理窗群设置 tab 移除该群卡片）
  void broadcastRoomDissolution(roomId)
})

// #179：权威联系人同步落地后的统一收尾（启动抑制窗关闭 + 恢复态幽灵优雅移除+轻提示）
const { register: registerGhostSessionGuard } = useGhostSessionGuard()
registerGhostSessionGuard()

// #179 Q2：启动权威同步窗口——桌面端本地快照在首次同步落地前按定义陈旧，
// 窗口内压制 roomId 级错误 toast（web 无本地快照语义，不开窗）
if (!isWeb()) {
  armBootSuppression()
}

useMitt.on(WsResponseMessageType.USER_STATE_CHANGE, async (data: { uid: string; userStateId: string }) => {
  console.log('收到用户状态改变', data)
  groupStore.updateUserItem(data.uid, {
    userStateId: data.userStateId
  })
})

useMitt.on(WsResponseMessageType.FEED_SEND_MSG, (data: { uid: string }) => {
  if (data.uid !== userStore.userInfo!.uid) {
    feedStore.increaseUnreadCount()
    // 同步更新角标（包含朋友圈未读数）
    unreadCountManager.refreshBadge(globalStore.unReadMark, feedStore.unreadCount)
  } else {
    console.log('[App.vue] 是自己发布的，不增加未读数')
  }
})

// 朋友圈通知监听（全局）- 处理点赞和评论通知
useMitt.on(WsResponseMessageType.FEED_NOTIFY, async (data: any) => {
  try {
    console.log('收到朋友圈通知:', JSON.stringify(data, null, 2))
    console.log('通知类型判断 - isUnlike:', data.isUnlike, 'hasComment:', !!data.comment)

    // 获取朋友圈内容用于通知显示
    const feed = feedStore.feedList.find((f) => f.id === data.feedId)
    const feedContent = feed?.content || data.feedContent || '朋友圈'

    if (data.isUnlike) {
      // 取消点赞时减少未读数
      feedStore.decreaseUnreadCount(1)
      const likeListResult = await feedStore.getLikeList(data.feedId)
      if (likeListResult) {
        const feed = feedStore.feedList.find((f) => f.id === data.feedId)
        if (feed) {
          feed.likeList = likeListResult
          feed.likeCount = likeListResult.length
        }
      }
    }
    // 如果是点赞通知
    else if (!data.comment) {
      console.log('处理点赞通知')
      feedStore.increaseUnreadCount(1)
      const likeListResult = await feedStore.getLikeList(data.feedId)
      if (likeListResult) {
        const feed = feedStore.feedList.find((f) => f.id === data.feedId)
        if (feed) {
          feed.likeList = likeListResult
          feed.likeCount = likeListResult.length
        }
      }
      // 添加点赞通知到本地存储
      const likeNotification = {
        id: `${data.feedId}_${data.operatorUid}_like_${Date.now()}`,
        type: 'like' as const,
        feedId: String(data.feedId),
        feedContent: feedContent,
        operatorUid: String(data.operatorUid),
        operatorName: data.operatorName || '未知用户',
        operatorAvatar: data.operatorAvatar || '',
        createTime: Date.now(),
        isRead: false
      }
      feedNotificationStore.addNotification(likeNotification)
    } else {
      feedStore.increaseUnreadCount(1)
      try {
        const commentListResult = await feedStore.getCommentList(data.feedId)
        if (Array.isArray(commentListResult)) {
          const feed = feedStore.feedList.find((f) => f.id === data.feedId)
          if (feed) {
            feed.commentList = commentListResult
            feed.commentCount = commentListResult.length
          }
        }
      } catch (error) {
        console.error('获取评论列表失败:', error)
      }
      // 添加评论通知到本地存储
      const commentNotification = {
        id: `${data.feedId}_${data.operatorUid}_comment_${Date.now()}`,
        type: 'comment' as const,
        feedId: String(data.feedId),
        feedContent: feedContent,
        operatorUid: String(data.operatorUid),
        operatorName: data.operatorName || '未知用户',
        operatorAvatar: data.operatorAvatar || '',
        commentContent: data.comment?.content || '',
        createTime: Date.now(),
        isRead: false
      }
      feedNotificationStore.addNotification(commentNotification)
    }
    // 朋友圈未读数变化后，同步更新程序坞图标（包含朋友圈未读数）
    unreadCountManager.refreshBadge(globalStore.unReadMark, feedStore.unreadCount)
  } catch (error) {
    console.error('处理朋友圈通知失败:', error)
  }
})

useMitt.on(WsResponseMessageType.GROUP_SET_ADMIN_SUCCESS, (event) => {
  console.log('设置群管理员---> ', event)
  // #484：管理员变更通知只作失效提示，角色以当前读为准（旧包不能直接改本地 roleId）
  groupStore.invalidateGroupUse(event.roomId, 'admin-change-hint')
  void groupStore.ensureGroupUse(event.roomId)
})

useMitt.on(WsResponseMessageType.OFFLINE, async (onStatusChangeType: OnStatusChangeType) => {
  console.log('收到用户下线通知', onStatusChangeType)
  // 群聊
  if (onStatusChangeType.type === 1) {
    groupStore.updateOnlineNum({
      roomId: onStatusChangeType.roomId,
      onlineNum: onStatusChangeType.onlineNum,
      isAdd: false
    })
    groupStore.updateUserItem(
      onStatusChangeType.uid,
      {
        activeStatus: OnlineEnum.OFFLINE,
        lastOptTime: onStatusChangeType.lastOptTime
      },
      onStatusChangeType.roomId
    )
  } else if (onStatusChangeType.type === 2) {
    // 好友下线：更新 groupStore 缓存和联系人列表
    groupStore.cacheFriendInfo(onStatusChangeType.uid, {
      activeStatus: OnlineEnum.OFFLINE,
      lastOptTime: onStatusChangeType.lastOptTime
    })
    groupStore.updateUserItem(
      onStatusChangeType.uid,
      {
        activeStatus: OnlineEnum.OFFLINE,
        lastOptTime: onStatusChangeType.lastOptTime
      },
      'all'
    )
  }
})

const handleVideoCall = async (remotedUid: string, callType: CallTypeEnum) => {
  info(`监听到视频通话调用，remotedUid: ${remotedUid}, callType: ${callType}`)
  const currentSession = globalStore.currentSession
  const targetUid = remotedUid || currentSession?.detailId
  if (!targetUid) {
    console.warn('[App] 当前会话尚未就绪或无法解析对端用户，忽略通话事件')
    return
  }
  if (isMobile()) {
    router.push({
      path: '/mobile/rtcCall',
      query: {
        remoteUserId: targetUid,
        roomId: globalStore.currentSessionRoomId,
        callType: callType,
        // 接受方
        isIncoming: 'true'
      }
    })
  } else {
    await createRtcCallWindow(true, targetUid, globalStore.currentSessionRoomId, callType)
  }
}

const listenMobileReLogin = async () => {
  if (isMobile()) {
    const { useLogin } = await import('@/hooks/useLogin')

    const { resetLoginState, logout } = useLogin()
    addListener(
      listen('relogin', async () => {
        info('收到重新登录事件')
        await resetLoginState()
        await logout()
      }),
      'mobile-relogin'
    )
  }
}

// 登录/重连后兜底刷新：仅刷新当前（或首个）群聊成员，避免消息渲染成“未知用户”
const refreshActiveGroupMembers = async () => {
  const tasks: Promise<unknown>[] = []
  try {
    const isCurrentGroup = globalStore.currentSession?.type === RoomTypeEnum.GROUP
    const activeRoomId =
      (isCurrentGroup && globalStore.currentSessionRoomId) ||
      chatStore.sessionList.find((item) => item.type === RoomTypeEnum.GROUP)?.roomId

    if (activeRoomId) {
      tasks.push(groupStore.getGroupUserList(activeRoomId, true))
    }
    await Promise.allSettled(tasks)
  } catch (error) {
    console.error('[Network] 刷新群成员失败:', error)
  }
}

let lastWsConnectionState: string | null = null
let isReconnectInFlight = false

const handleWebsocketEvent = async (event: any) => {
  const payload: any = event.payload
  if (!payload || payload.type !== 'connectionStateChanged') return

  const previousState = (lastWsConnectionState || '').toUpperCase() || null
  const nextStateRaw = payload.state
  const nextState = typeof nextStateRaw === 'string' ? nextStateRaw.toUpperCase() : ''
  const isReconnectionFlag = payload.isReconnection ?? payload.is_reconnection
  // 只有明确标记为重连的情况才触发同步，避免首次连接时触发不必要的全量同步
  const shouldHandleReconnect = nextState === 'CONNECTED' && isReconnectionFlag

  lastWsConnectionState = nextState || previousState

  if (!shouldHandleReconnect) return
  // This event was admitted by listenBound; keep the exact origin on the payload.
  useMitt.emit(WsResponseMessageType.COMMAND_TRANSPORT_RECONNECTED, payload)
  // 防止并行重连/同步导致 syncLoading 卡死
  if (isReconnectInFlight || chatStore.syncLoading) return
  isReconnectInFlight = true

  // 开始同步，显示加载状态
  chatStore.syncLoading = true
  try {
    // Rust 端已通过 schedule_post_reconnect_sync 调用 sync_messages，前端无需重复调用
    await chatStore.getSessionList(true)
    await chatStore.reconcileThinkingAfterReconnect()
    chatStore.startOnlineThinkingCalibration()
    // aichatoverview#483：重连也进入同一恢复接缝（当前阅读范围 + 已知 thinking），
    // 与本票的消息窗口校准共用单飞许可与代次校验。
    chatStore.requestRecovery('reconnect')

    // 重连后同步当前/首个群聊成员信息，避免展示断网前的旧数据
    await refreshActiveGroupMembers()

    if (globalStore.currentSessionRoomId) {
      const currentRoomId = globalStore.currentSessionRoomId
      const currentSession = chatStore.getSession(currentRoomId)

      // 增量拉取当前会话的新消息，而不是清空重建
      await chatStore.fetchCurrentRoomRemoteOnce(20)

      // 重连后如果当前会话仍有未读，补一次已读上报和本地清零，避免气泡卡住
      if (currentSession?.unreadCount) {
        chatStore.markSessionRead(currentRoomId)
      }
    }
    unreadCountManager.refreshBadge(globalStore.unReadMark, feedStore.unreadCount)
  } finally {
    // 同步完成，隐藏加载状态
    chatStore.syncLoading = false
    isReconnectInFlight = false
  }
}

// 在线思考校准：回前台立即按可见房间补一次，30s 节拍由 store 内单 timer 驱动
// aichatoverview#483：前台/网络恢复/重连都汇入 store 的同一有界恢复接缝（单飞、代次、预算），
// 不再各自维护独立遍历。
const handleVisibilityForThinkingCalibration = () => {
  if (document.visibilityState === 'visible') {
    chatStore.startOnlineThinkingCalibration()
    chatStore.requestRecovery('foreground')
  }
}
// 网络恢复：断网期间不排队的恢复请求在这里补一次（离线/hidden 不启新自动请求）。
const handleOnlineForRecovery = () => {
  if (document.visibilityState === 'hidden') return
  chatStore.startOnlineThinkingCalibration()
  chatStore.requestRecovery('online')
}
/**
 * iOS网络权限预请求
 * 在应用启动时发起一个轻量级网络请求，触发iOS的网络权限弹窗
 */
const requestNetworkPermissionForIOS = async () => {
  await fetch('https://www.apple.com/favicon.ico', {
    method: 'HEAD',
    cache: 'no-cache'
  })
}

onMounted(() => {
  // iOS应用启动时预请求网络权限（必须在最开始执行）
  if (isIOS()) {
    requestNetworkPermissionForIOS()
  }

  if (isWindows10() && appWindow.value) {
    void appWindow.value.setShadow(false).catch((err: unknown) => {
      console.warn('禁用窗口阴影失败:', err)
    })
  }
  // 判断是否是桌面端，桌面端需要调整样式
  isDesktop() && import('@/styles/scss/global/desktop.scss')
  // 判断是否是移动端或 Web 端，需要加载安全区域适配样式
  ;(isMobile() || isWeb()) && import('@/styles/scss/global/mobile.scss')

  import(`@/styles/scss/theme/${themes.value.versatile}.scss`)
  if (!settingStore.themes.content) {
    // 首次运行使用跟随系统，保持既有体验
    settingStore.initTheme(ThemeEnum.OS)
  } else {
    // 非首次运行时直接使用已恢复的主题信息，避免被强制改回“跟随系统”
    settingStore.normalizeThemeState()
  }
  document.documentElement.dataset.theme = settingStore.themes.content
  window.addEventListener('dragstart', preventDrag)
  // 在线思考校准：回前台立即按可见房间补一次，30s 节拍由 store 内单 timer 驱动
  window.addEventListener('visibilitychange', handleVisibilityForThinkingCalibration)
  window.addEventListener('online', handleOnlineForRecovery)

  if (isWeb()) {
    void webSocketWebClient
      .initCachedConnect(router)
      .catch((error) => console.error('[WebWS] 恢复缓存连接失败:', error))
  } else {
    addListener(listenBound('websocket-event', handleWebsocketEvent), 'websocket-event')
  }

  // 只在桌面端的主窗口中初始化全局快捷键
  if (isDesktop() && !isWeb() && appWindow.value?.label === 'home') {
    initializeGlobalShortcut()
  }
  /** 开发环境不禁止 */
  if (process.env.NODE_ENV !== 'development') {
    /** 禁用浏览器默认的快捷键 */
    window.addEventListener('keydown', (e) => {
      if (e.ctrlKey && (e.key === 'f' || e.key === 'r' || e.key === 'g' || e.key === 'j')) {
        e.preventDefault()
      }
    })
    /** 禁止右键菜单 */
    window.addEventListener('contextmenu', preventGlobalContextMenu, false)
  }
  // 只在桌面端处理窗口相关事件
  if (isDesktop() && !isWeb()) {
    useMitt.on(MittEnum.CHECK_UPDATE, async () => {
      const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow')
      const checkUpdateWindow = await WebviewWindow.getByLabel('checkupdate')
      await checkUpdateWindow?.show()
    })
    useMitt.on(MittEnum.DO_UPDATE, async (event) => {
      const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow')
      await createWebviewWindow('更新', 'update', 490, 335, '', false, 490, 335, false, true)
      const closeWindow = await WebviewWindow.getByLabel(event.close)
      closeWindow?.close()
    })
    // ISS-008 二次修复: appWindow 通过 import().then() 异步赋值, onMounted 同步执行时 appWindow.value 仍为 null,
    // 旧代码 appWindow.value.listen(...) 抛 TypeError, EXIT 监听永不注册 -> 主程序无法退出.
    // 改用顶部已 import 的全局 listen (@tauri-apps/api/event), 无需 window 引用, EXIT 事件在应用层广播即可收到.
    addListener(
      listen(EventEnum.EXIT, async () => {
        await exit(0)
      }),
      'app-exit'
    )
  }
  listenMobileReLogin()
})

onUnmounted(async () => {
  window.removeEventListener('contextmenu', preventGlobalContextMenu, false)
  window.removeEventListener('dragstart', preventDrag)
  window.removeEventListener('visibilitychange', handleVisibilityForThinkingCalibration)
  window.removeEventListener('online', handleOnlineForRecovery)

  // 只在桌面端的主窗口中清理全局快捷键
  if (isDesktop() && !isWeb() && appWindow.value?.label === 'home') {
    await cleanupGlobalShortcut()
  }
})

/** 控制阴影 */
watch(
  () => page.value.shadow,
  (val) => {
    // 移动端始终禁用阴影
    if (isMobile()) {
      document.documentElement.style.setProperty('--shadow-enabled', '1')
    } else {
      document.documentElement.style.setProperty('--shadow-enabled', val ? '0' : '1')
    }
  },
  { immediate: true }
)

/** 控制高斯模糊 */
watch(
  () => page.value.blur,
  (val) => {
    document.documentElement.setAttribute('data-blur', val ? '1' : '0')
  },
  { immediate: true }
)

/** 控制字体样式 */
watch(
  () => page.value.fonts,
  (val) => {
    document.documentElement.style.setProperty('--font-family', val)
  },
  { immediate: true }
)

/**
 * 语言发生变化
 */
watch(
  () => page.value.lang,
  (lang) => {
    lang = lang === 'AUTO' ? navigator.language : lang
    loadLanguage(lang)
  }
)

/** 控制变化主题 */
watch(
  () => themes.value.versatile,
  async (val, oldVal) => {
    console.log(val)

    await import(`@/styles/scss/theme/${val}.scss`)
    // 然后给最顶层的div设置val的类样式
    const app = document.querySelector('#app')?.classList as DOMTokenList
    app.remove(oldVal as string)
    await nextTick(() => {
      app.add(val)
    })
  },
  { immediate: true }
)

/** 监听会话变化（#349：MSG_INIT 多次触发只注册一次，避免 watchEffect 泄漏重复）。 */
let msgInitWatcherArmed = false
useMitt.on(MittEnum.MSG_INIT, async () => {
  if (msgInitWatcherArmed) return
  msgInitWatcherArmed = true
  watchEffect(async () => {
    // 在同步阶段明确提取需要监听的属性
    const sessionRoomId = globalStore.currentSessionRoomId
    const sessionType = globalStore.currentSession?.type
    const currentSession = globalStore.currentSession

    if (!sessionRoomId || sessionType !== RoomTypeEnum.GROUP) {
      return
    }

    try {
      const result = await groupStore.switchSession(currentSession)
      if (result?.success) {
        await announcementStore.loadGroupAnnouncements()
      }
    } catch (error) {
      console.error('会话切换处理失败:', error)
    }
  })
})

// 初始化的时候需要加载一次用户在localStorage中保存的代理设置
const { t } = useI18n()
const setConfigProxy = async () => {
  const proxySettingsStr = localStorage.getItem('proxySettings')
  // 如果用户没有设置代理，则不需要设置
  if (!proxySettingsStr) {
    return
  }
  const proxySettings = JSON.parse(proxySettingsStr as string)
  const baseUrl =
    proxySettings.apiType + '://' + proxySettings.apiIp + ':' + proxySettings.apiPort + proxySettings.apiSuffix
  const wsUrl = proxySettings.wsType + '://' + proxySettings.wsIp + ':' + proxySettings.wsPort + proxySettings.wsSuffix

  await updateSettings({ baseUrl, wsUrl }).catch((err) => {
    window.$message.error(t('login.network.messages.save_failed', { error: err }))
  })
}
// 在整个应用挂载前，运行一次这段代码（Web 模式跳过代理设置）
if (!isWeb()) {
  onBeforeMount(setConfigProxy)
}
</script>
<style lang="scss">
/* 修改naive-ui select 组件的样式 */
.n-base-selection,
.n-base-select-menu,
.n-base-select-menu .n-base-select-option .n-base-select-option__content,
.n-base-select-menu .n-base-select-option::before {
  border-radius: 8px;
  font-size: 12px;
}

img {
  user-select: none;
  -webkit-user-select: none;
}

input,
button,
a {
  user-select: auto;
  cursor: auto;
}
</style>
