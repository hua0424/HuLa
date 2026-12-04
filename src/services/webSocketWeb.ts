import type { Router } from 'vue-router'
import { useMitt } from '@/hooks/useMitt'
import { suspendWebCommandSession } from '@/services/webCommandAuth'
import { WsResponseMessageType } from '@/services/wsType'

export enum WebConnectionState {
  DISCONNECTED = 'DISCONNECTED',
  CONNECTING = 'CONNECTING',
  CONNECTED = 'CONNECTED',
  RECONNECTING = 'RECONNECTING',
  ERROR = 'ERROR'
}

const HEARTBEAT_INTERVAL = 9900
const MAX_RECONNECT_DELAY = 30000
const BASE_RECONNECT_DELAY = 1000
/** REQ-017 #198 / server aichatoverview#206：token 失效专属 WS 关闭码（握手 uid==null → 服务端主动关闭） */
const WS_CLOSE_CODE_AUTH_FAILED = 4001
const PUBLIC_WEB_ROUTES = new Set([
  '/login',
  '/mobile/login',
  '/mobile/splashscreen',
  '/mobile/MobileForgetPassword',
  '/mobile/serviceAgreement',
  '/mobile/privacyAgreement'
])

type BootstrapRouter = Pick<Router, 'isReady' | 'currentRoute'>

class WebSocketWebClient {
  private ws: WebSocket | null = null
  private state: WebConnectionState = WebConnectionState.DISCONNECTED
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private reconnectAttempts = 0
  private generation = 0
  private messageListenersSetup = false
  private bootstrap?: Promise<void>

  initCachedConnect(router: BootstrapRouter): Promise<void> {
    // Only cold boot owns cached restoration; login/logout and 4001 supersede it.
    return (this.bootstrap ??= this.connectFromStore(router))
  }

  initConnect(): Promise<void> {
    return this.connectFromStore()
  }

  private async connectFromStore(router?: BootstrapRouter): Promise<void> {
    const generation = this.generation
    if (this.ws || (router && generation !== 0)) return

    const wsUrlRaw = import.meta.env.VITE_WEB_WS_URL
    if (!wsUrlRaw) {
      console.error('[WebWS] VITE_WEB_WS_URL 未配置')
      return
    }
    // 支持相对路径（如 /api/ws/ws），转换为 ws:// 或 wss:// 绝对 URL
    const wsUrl = wsUrlRaw.startsWith('/')
      ? `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}${wsUrlRaw}`
      : wsUrlRaw

    const { useUserStore } = await import('@/stores/user')
    if (generation !== this.generation) return

    const userStore = useUserStore()
    const getToken = () => {
      const userInfo = userStore.userInfo
      return userInfo && 'token' in userInfo ? userInfo.token : undefined
    }
    const token = getToken()
    if (typeof token !== 'string' || !token) {
      if (!router) console.warn('[WebWS] 未找到 token，跳过 WS 连接')
      return
    }

    if (router) {
      // Wait for the initial router guard (including redirects to login) before using the cached bearer.
      await router.isReady()
      const route = router.currentRoute.value.matched.at(-1)
      const userInfo = userStore.userInfo
      if (!route || PUBLIC_WEB_ROUTES.has(route.path)) return
      if (
        !userInfo ||
        !('refreshToken' in userInfo) ||
        typeof userInfo.refreshToken !== 'string' ||
        !userInfo.refreshToken
      ) {
        return
      }
    }

    const isCurrent = () => generation === this.generation && getToken() === token
    await this.connect(wsUrl, token, isCurrent)
  }

  private async connect(wsUrl: string, token: string, isCurrent: () => boolean): Promise<void> {
    if (!isCurrent() || this.ws) return
    const [{ getEnhancedFingerprint }, { useContactStore }] = await Promise.all([
      import('@/services/fingerprint'),
      import('@/stores/contacts')
    ])
    if (!isCurrent() || this.ws) return
    const clientId = await getEnhancedFingerprint()
    if (!isCurrent() || this.ws) return

    this.clearReconnectTimer()
    this.state = WebConnectionState.CONNECTING
    const url = `${wsUrl}?token=${encodeURIComponent(token)}&clientId=${encodeURIComponent(clientId)}`
    const ws = new WebSocket(url)
    this.ws = ws
    const isCurrentSocket = () => this.ws === ws && isCurrent()

    ws.onopen = () => {
      if (!isCurrentSocket()) return
      console.log('[WebWS] 连接已建立')
      this.state = WebConnectionState.CONNECTED
      this.reconnectAttempts = 0
      this.startHeartbeat(ws, isCurrentSocket)
      useMitt.emit(WsResponseMessageType.COMMAND_TRANSPORT_RECONNECTED)
    }

    const deleteContact = (uid: string) => useContactStore().deleteContact(uid)
    ws.onmessage = (event) => {
      if (isCurrentSocket()) this.handleMessage(event.data, deleteContact)
    }

    ws.onerror = (err) => {
      if (!isCurrentSocket()) return
      console.error('[WebWS] 连接错误:', err)
      this.state = WebConnectionState.ERROR
    }

    ws.onclose = (event) => {
      if (this.ws !== ws) return
      this.ws = null
      console.warn('[WebWS] 连接已关闭, code:', event.code)
      this.state = WebConnectionState.DISCONNECTED
      this.stopHeartbeat()
      if (!isCurrent()) return
      // REQ-017 #198：4001 = 服务端判定 token 失效。web 端无 refresh 流，
      // 直接停止无限裸重连并通知跳登录重鉴（绝不伪装在线）
      if (event.code === WS_CLOSE_CODE_AUTH_FAILED) {
        console.warn('[WebWS] 收到 4001 鉴权失败关闭码，停止重连，跳登录重鉴')
        this.generation++
        this.state = WebConnectionState.ERROR
        useMitt.emit(WsResponseMessageType.WS_AUTH_FAILED, { reason: 'token_invalid', timestamp: Date.now() })
        return
      }
      this.scheduleReconnect(() => this.connect(wsUrl, token, isCurrent))
    }
  }

  private handleMessage(raw: string, deleteContact: (uid: string) => void): void {
    let parsed: { type: string; data: any }
    try {
      parsed = JSON.parse(raw)
    } catch {
      console.warn('[WebWS] 无法解析消息:', raw)
      return
    }

    const { type, data } = parsed
    const mitt = useMitt

    switch (type) {
      case 'loginSuccess':
        mitt.emit(WsResponseMessageType.LOGIN_SUCCESS, data)
        break
      case 'receiveMessage':
        mitt.emit(WsResponseMessageType.RECEIVE_MESSAGE, data)
        break
      case 'msgRecall':
        mitt.emit(WsResponseMessageType.MSG_RECALL, data)
        break
      case 'msgMarkItem':
        mitt.emit(WsResponseMessageType.MSG_MARK_ITEM, data)
        break
      case 'online':
        mitt.emit(WsResponseMessageType.ONLINE, data)
        break
      case 'offline':
        mitt.emit(WsResponseMessageType.OFFLINE, data)
        break
      case 'userStateChange':
        mitt.emit(WsResponseMessageType.USER_STATE_CHANGE, data)
        break
      case 'newApply':
        mitt.emit(WsResponseMessageType.REQUEST_NEW_FRIEND, data)
        break
      case 'groupSetAdmin':
        mitt.emit(WsResponseMessageType.GROUP_SET_ADMIN_SUCCESS, data)
        break
      case 'notifyEvent':
        mitt.emit(WsResponseMessageType.NOTIFY_EVENT, data)
        break
      case 'requestApprovalFriend':
        mitt.emit(WsResponseMessageType.REQUEST_APPROVAL_FRIEND, data)
        break
      case 'memberChange':
        mitt.emit(WsResponseMessageType.WS_MEMBER_CHANGE, data)
        break
      case 'roomInfoChange':
        mitt.emit(WsResponseMessageType.ROOM_INFO_CHANGE, data)
        break
      case 'userInfoChange':
        mitt.emit(WsResponseMessageType.USER_INFO_CHANGE, data)
        break
      case 'myRoomInfoChange':
        mitt.emit(WsResponseMessageType.MY_ROOM_INFO_CHANGE, data)
        break
      case 'roomGroupNoticeMsg':
        mitt.emit(WsResponseMessageType.ROOM_GROUP_NOTICE_MSG, data)
        break
      case 'roomEditGroupNoticeMsg':
        mitt.emit(WsResponseMessageType.ROOM_EDIT_GROUP_NOTICE_MSG, data)
        break
      case 'roomDissolution':
        mitt.emit(WsResponseMessageType.ROOM_DISSOLUTION, data)
        break
      case 'VideoCallRequest':
        mitt.emit(WsResponseMessageType.VideoCallRequest, data)
        break
      case 'CallAccepted':
        mitt.emit(WsResponseMessageType.CallAccepted, data)
        break
      case 'CallRejected':
        mitt.emit(WsResponseMessageType.CallRejected, data)
        break
      case 'RoomClosed':
        mitt.emit(WsResponseMessageType.RoomClosed, data)
        break
      case 'WEBRTC_SIGNAL':
        mitt.emit(WsResponseMessageType.WEBRTC_SIGNAL, data)
        break
      case 'JoinVideo':
        mitt.emit(WsResponseMessageType.JoinVideo, data)
        break
      case 'LeaveVideo':
        mitt.emit(WsResponseMessageType.LeaveVideo, data)
        break
      case 'DROPPED':
        mitt.emit(WsResponseMessageType.DROPPED, data)
        break
      case 'CANCEL':
        mitt.emit(WsResponseMessageType.CANCEL, data)
        break
      case 'tokenExpired':
        mitt.emit(WsResponseMessageType.TOKEN_EXPIRED, data)
        break
      case 'invalidUser':
        mitt.emit(WsResponseMessageType.INVALID_USER, data)
        break
      case 'deleteFriend':
        deleteContact(data)
        break
      case 'feedSendMsg':
        mitt.emit(WsResponseMessageType.FEED_SEND_MSG, data)
        break
      case 'feedNotify':
        mitt.emit(WsResponseMessageType.FEED_NOTIFY, data)
        break
      // AIclaw 流式消息
      case 'streamStart':
        mitt.emit(WsResponseMessageType.STREAM_START, data)
        break
      case 'streamDelta':
        mitt.emit(WsResponseMessageType.STREAM_DELTA, data)
        break
      case 'streamEnd':
        mitt.emit(WsResponseMessageType.STREAM_END, data)
        break
      case 'aiclawAuthRequest':
        mitt.emit(WsResponseMessageType.AICLAW_AUTH_REQUEST, data)
        break
      // REQ-004: AIclaw 思考流式消息
      case 'thinkingStart':
        mitt.emit(WsResponseMessageType.THINKING_START, data)
        break
      // S4 起客户端不再处理 thinkingDelta（思考全文改为按需 REST 拉取）
      case 'thinkingEnd':
        mitt.emit(WsResponseMessageType.THINKING_END, data)
        break
      // REQ-004: 群配置变更广播
      case 'groupConfigChange':
        mitt.emit(WsResponseMessageType.AICLAW_GROUP_CONFIG_UPDATE, data)
        break
      case 'commandApprovalRequest':
        mitt.emit(WsResponseMessageType.COMMAND_APPROVAL_REQUEST, data)
        break
      case 'commandApprovalResult':
        mitt.emit(WsResponseMessageType.COMMAND_APPROVAL_RESULT, data)
        break
      default:
        console.debug('[WebWS] 未处理的消息类型:', type)
    }
  }

  private startHeartbeat(ws: WebSocket, isCurrent: () => boolean): void {
    this.stopHeartbeat()
    this.heartbeatTimer = setInterval(() => {
      if (isCurrent() && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: '2' }))
      }
    }, HEARTBEAT_INTERVAL)
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
  }

  private scheduleReconnect(reconnect: () => Promise<void>): void {
    if (this.reconnectTimer !== null) return
    const delay = Math.min(BASE_RECONNECT_DELAY * 2 ** this.reconnectAttempts, MAX_RECONNECT_DELAY)
    this.reconnectAttempts++
    this.state = WebConnectionState.RECONNECTING
    console.log(`[WebWS] ${delay}ms 后尝试重连 (第${this.reconnectAttempts}次)`)
    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null
      await reconnect()
    }, delay)
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
  }

  disconnect(): void {
    this.generation++
    this.reconnectAttempts = 0
    this.stopHeartbeat()
    this.clearReconnectTimer()
    const ws = this.ws
    this.ws = null
    this.state = WebConnectionState.DISCONNECTED
    ws?.close()
  }

  async sendMessage(data: any): Promise<void> {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(data))
    } else {
      console.warn('[WebWS] WebSocket 未连接，消息发送失败')
    }
  }

  async getState(): Promise<WebConnectionState> {
    return this.state
  }

  async isConnected(): Promise<boolean> {
    return this.state === WebConnectionState.CONNECTED
  }

  async forceReconnect(): Promise<void> {
    this.disconnect()
    await this.initConnect()
  }

  async setupBusinessMessageListeners(): Promise<void> {
    if (this.messageListenersSetup) return
    this.messageListenersSetup = true
    // Web 模式下消息监听已在 onmessage 中处理，此处为兼容接口
    console.log('[WebWS] setupBusinessMessageListeners (Web 模式，消息监听已在 onmessage 中处理)')
  }
}

const webSocketWebClient = new WebSocketWebClient()

/** Invalidate Web work before starting an HTTP logout or yielding to local cleanup. */
export function beginWebLogout() {
  const epoch = suspendWebCommandSession()
  webSocketWebClient.disconnect()
  return epoch
}
// 注册到全局，供 webSocketRust.ts 中的 web 代理使用
;(globalThis as any).__webSocketWebClient = webSocketWebClient

export default webSocketWebClient
