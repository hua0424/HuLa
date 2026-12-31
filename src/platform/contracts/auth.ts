import type { WindowNotice } from '@/platform/contracts/window'

export type ClientType = 'WINDOWS' | 'ANDROID' | 'IOS' | 'H5'

export type AccountType = 'HUMAN' | 'BOT'

export type LogoutReason = 'user' | 'expired' | 'kicked' | 'switch'

/**
 * 账号与公开用户主键统一为 `id: string`（不假设纯数字）。
 */
export interface PublicUser {
  id: string
  username: string
  displayName: string
  avatarUrl: string | null
  accountType: AccountType
  description?: string | null
}

export interface V2Account {
  id: string
  username: string
  displayName: string
  avatarUrl: string | null
  accountType?: AccountType
  description?: string | null
}

export interface V2Session {
  deploymentKey: string
  account: V2Account
  sessionId: string
  expiresAt: string
  sessionEpoch: number
  clientType: ClientType
  /** 仅 H5 会话存在，同会话稳定；原生端为 null/undefined */
  csrfToken?: string | null
}

export interface LoginInput {
  username: string
  password: string
  deviceLabel?: string
}

export interface RegisterInput {
  username: string
  password: string
  displayName: string
}

export interface AuthPort {
  getSession(): V2Session | null
  getSessionEpoch(): number
  /**
   * 启动期校验当前登录态：
   * - 原生端读取隔离凭据并调用 GET /api/v2/auth/session
   * - H5 凭 HttpOnly Cookie 调用 GET /api/v2/auth/session 并获取会话稳定 csrfToken
   */
  restoreSession(): Promise<V2Session | null>
  login(input: LoginInput): Promise<V2Session>
  register?(input: RegisterInput): Promise<V2Account>
  logout(reason?: LogoutReason, notice?: WindowNotice): Promise<void>
  onSessionChanged(listener: (session: V2Session | null, epoch: number) => void): () => void
  /** 仅原生端返回 Bearer Token；H5 始终返回 null */
  getAccessToken(): Promise<string | null>
  /** 仅 H5 返回会话绑定的稳定 CSRF Token；原生端始终返回 null */
  getCsrfToken(): string | null
}
