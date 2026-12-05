import { ImUrlEnum } from '@/enums'
import { webImRequest } from '@/utils/webImRequest'
import { useLogin } from '@/hooks/useLogin'
import { useLoginHistoriesStore } from '@/stores/loginHistory'
import { useUserStore } from '@/stores/user'
import { useUserStatusStore } from '@/stores/userStatus'
import { getAllUserState } from '@/utils/ImRequestUtils'
import { getEnhancedFingerprint } from '@/services/fingerprint'
import webSocketWebClient from '@/services/webSocketWeb'
import type { UserInfoType } from '@/services/types'
import {
  isCurrentWebCommandAuth,
  resumeWebCommandSession,
  suspendWebCommandSession
} from '@/services/webCommandSession'

interface LoginResponse {
  token: string
  refreshToken: string
  client: string
  expire?: string
  uid?: string
}

export const webLoginCommand = async (
  info: Partial<{
    account: string
    password: string
    avatar: string
    name: string
    uid: string
  }>,
  auto: boolean = false
) => {
  const userStore = useUserStore()
  const epoch = suspendWebCommandSession()
  webSocketWebClient.disconnect()
  const assertCurrent = () => {
    if (!isCurrentWebCommandAuth(epoch)) throw new Error('[webLoginCommand] 登录已被取代')
  }

  const loginInfo = auto ? (userStore.userInfo as UserInfoType) : info
  const clientId = await getEnhancedFingerprint()
  assertCurrent()

  const res = await webImRequest<LoginResponse>(ImUrlEnum.LOGIN, {
    account: loginInfo.account ?? '',
    password: loginInfo.password ?? '',
    deviceType: 'PC',
    systemType: 2,
    clientId,
    grantType: 'PASSWORD'
  })

  assertCurrent()
  if (!res?.token) {
    throw new Error('[webLoginCommand] 登录失败：未获取到 token')
  }

  // 先将 token 存入 userStore，后续 webImRequest 和 WS 连接都依赖它
  userStore.userInfo = {
    ...(userStore.userInfo ?? {}),
    token: res.token,
    refreshToken: res.refreshToken,
    client: res.client
  } as any

  // 连接 WebSocket（initConnect 内部从 userStore 读取 token）
  await webSocketWebClient.initConnect()
  assertCurrent()

  // 后续登录处理（getAllUserState/getUserDetail 也依赖 userStore.token）
  await webLoginProcess(res.token, res.refreshToken, res.client, epoch)
}

const webLoginProcess = async (token: string, refreshToken: string, client: string, epoch: number) => {
  const userStatusStore = useUserStatusStore()
  const userStore = useUserStore()
  const loginHistoriesStore = useLoginHistoriesStore()
  const { setLoginState } = useLogin()

  const isCurrent = () => {
    const userInfo = userStore.userInfo
    return isCurrentWebCommandAuth(epoch) && !!userInfo && 'token' in userInfo && userInfo.token === token
  }
  const assertCurrent = () => {
    if (!isCurrent()) throw new Error('[webLoginCommand] 登录已被取代')
  }
  const stateList = await getAllUserState()
  assertCurrent()
  const userDetail = await webImRequest<UserInfoType>(ImUrlEnum.GET_USER_INFO_DETAIL, undefined, undefined, {
    token,
    isCurrent
  })
  assertCurrent()
  if (!userDetail?.uid) throw new Error('[webLoginCommand] 登录未返回有效用户')
  userStatusStore.stateList = stateList
  userStatusStore.stateId = userDetail.userStateId

  const account = {
    ...userDetail,
    token,
    refreshToken,
    client
  }
  userStore.userInfo = account
  loginHistoriesStore.addLoginHistory(account)

  // Web 模式跳过 SQLite 存储，直接依赖 Pinia 持久化
  await setLoginState()
  assertCurrent()

  // 跳转到移动端主页（替代 openHomeWindow 创建 Tauri 窗口）
  const router = await import('@/router')
  assertCurrent()
  resumeWebCommandSession(epoch)
  await router.default.push('/mobile/home')
}
