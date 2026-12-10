import SHA256 from 'crypto-js/sha256'
import type { RuntimePlatform } from '@/v2/platform/runtime'

export const DEFAULT_V2_API_PATH = '/api/v2'
export const DEFAULT_V2_WS_PATH = '/ws/chat'
export const DEFAULT_NATIVE_V2_API_BASE_URL = 'http://localhost:8088/api/v2'

const SAFE_ACCOUNT_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/
const HASHED_SEGMENT_PREFIX = '_h_'

export interface V2ResolvedEndpoints {
  readonly deploymentKey: string
  readonly deploymentHash: string
  readonly apiBaseUrl: string
  readonly wsUrl: string
}

export interface ResolveV2EndpointsOptions {
  runtimePlatform: RuntimePlatform
  apiBaseUrl?: string
  wsUrl?: string
  location?: {
    origin: string
    protocol: string
    host: string
  }
}

/**
 * 与 Rust 侧 normalize_backend_key 保持完全一致的部署地址规范化规则：
 * - 仅允许 http / https 协议且必须有 host
 * - 小写 scheme/host、移除默认端口（80/443）、去除路径尾部的 /
 * - 拒绝 userinfo、query（含裸 ?）、fragment（含裸 #）
 */
export function normalizeDeploymentKey(rawBaseUrl: string): string {
  const trimmed = rawBaseUrl.trim()
  if (!trimmed) {
    throw new Error('部署地址不能为空')
  }
  if (trimmed.includes('?') || trimmed.includes('#')) {
    throw new Error('部署地址不允许包含 query 或 fragment')
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`无效的部署地址: ${rawBaseUrl}`)
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('部署地址仅支持 http 或 https 协议')
  }
  if (!parsed.hostname) {
    throw new Error('部署地址缺少有效主机名')
  }
  if (parsed.username || parsed.password) {
    throw new Error('部署地址不允许包含凭据信息')
  }
  if (parsed.search || parsed.hash) {
    throw new Error('部署地址不允许包含 query 或 fragment')
  }

  const normalizedPath = parsed.pathname.replace(/\/+$/, '')
  parsed.pathname = normalizedPath || '/'
  return parsed.toString().replace(/\/+$/, '')
}

export function sha256Hex(input: string): string {
  return SHA256(input).toString()
}

export function computeDeploymentHash(deploymentKey: string): string {
  const normalized = normalizeDeploymentKey(deploymentKey)
  return sha256Hex(normalized).slice(0, 16)
}

/**
 * 将任意非空 account.id 编码为文件系统与 IndexedDB 均安全的短分区段（与 Rust `encode_safe_account_key` 逐字节同源）：
 * - 不假设纯数字，支持字母、连字符、下划线、UUID、Unicode 等任意字符串
 * - 统一附带大小写敏感的 SHA-256 哈希后缀，防止 Windows/macOS 大小写不敏感文件系统将 `Alice` 与 `alice` 撞到同一目录
 * - 拒绝空串与纯空白，防止路径穿越（.. / \ 等）与超长文件名截断冲突
 */
export function encodeSafeAccountKey(accountId: string): string {
  const raw = accountId.trim()
  if (!raw) {
    throw new Error('accountId 不能为空')
  }
  const digest = sha256Hex(accountId)
  if (raw === accountId && SAFE_ACCOUNT_SEGMENT_RE.test(raw) && !raw.startsWith(HASHED_SEGMENT_PREFIX)) {
    return `${raw.toLowerCase()}_${digest.slice(0, 12)}`
  }
  return `${HASHED_SEGMENT_PREFIX}${digest.slice(0, 24)}`
}

export function buildAccountScopeSegment(deploymentKey: string, accountId: string): string {
  return `${computeDeploymentHash(deploymentKey)}_${encodeSafeAccountKey(accountId)}`
}

function deriveWsUrlFromHttpOrigin(origin: string, wsPath: string): string {
  const parsed = new URL(origin)
  const wsProtocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:'
  const normalizedPath = wsPath.startsWith('/') ? wsPath : `/${wsPath}`
  return `${wsProtocol}//${parsed.host}${normalizedPath}`
}

function getBrowserLocationFallback(): { origin: string; protocol: string; host: string } {
  if (typeof window !== 'undefined' && window.location && window.location.host) {
    return {
      origin: window.location.origin,
      protocol: window.location.protocol,
      host: window.location.host
    }
  }
  return {
    origin: 'http://localhost',
    protocol: 'http:',
    host: 'localhost'
  }
}

/**
 * 解析三端 V2 API / WS 基址与 deploymentKey：
 * - H5（web）默认使用根相对 API 路径 `/api/v2` 与动态 `ws(s)://<location.host>/ws/chat`，
 *   支持同源托管在 8088 或任意子路径下（配合 base: './' 与 Hash 路由）。
 * - 原生端（tauri-windows / tauri-android）解析完整 HTTP(S) 基址并推导对应 ws(s) 地址。
 */
export function resolveV2Endpoints(options: ResolveV2EndpointsOptions): V2ResolvedEndpoints {
  const envApiBase = (import.meta.env?.VITE_V2_API_BASE_URL as string | undefined)?.trim()
  const envWsUrl = (import.meta.env?.VITE_V2_WS_URL as string | undefined)?.trim()

  if (options.runtimePlatform === 'web') {
    const loc = options.location ?? getBrowserLocationFallback()
    const rawApiBase = (options.apiBaseUrl ?? envApiBase ?? DEFAULT_V2_API_PATH).trim() || DEFAULT_V2_API_PATH
    const isAbsoluteApi = /^https?:\/\//i.test(rawApiBase)
    const apiBaseUrl = isAbsoluteApi
      ? normalizeDeploymentKey(rawApiBase)
      : `/${rawApiBase.replace(/^\/+/, '').replace(/\/+$/, '')}`
    const deploymentKey = isAbsoluteApi
      ? apiBaseUrl
      : normalizeDeploymentKey(`${loc.origin.replace(/\/+$/, '')}${apiBaseUrl}`)

    let wsUrl: string
    const explicitWs = (options.wsUrl ?? envWsUrl)?.trim()
    if (explicitWs) {
      if (/^wss?:\/\//i.test(explicitWs)) {
        wsUrl = explicitWs.replace(/\/+$/, '')
      } else {
        const wsProtocol = loc.protocol === 'https:' ? 'wss:' : 'ws:'
        const normalizedWsPath = explicitWs.startsWith('/') ? explicitWs : `/${explicitWs}`
        wsUrl = `${wsProtocol}//${loc.host}${normalizedWsPath}`
      }
    } else if (isAbsoluteApi) {
      wsUrl = deriveWsUrlFromHttpOrigin(deploymentKey, DEFAULT_V2_WS_PATH)
    } else {
      const wsProtocol = loc.protocol === 'https:' ? 'wss:' : 'ws:'
      wsUrl = `${wsProtocol}//${loc.host}${DEFAULT_V2_WS_PATH}`
    }

    return Object.freeze({
      deploymentKey,
      deploymentHash: computeDeploymentHash(deploymentKey),
      apiBaseUrl,
      wsUrl
    })
  }

  const rawNativeApi = (options.apiBaseUrl ?? envApiBase ?? DEFAULT_NATIVE_V2_API_BASE_URL).trim()
  const deploymentKey = normalizeDeploymentKey(rawNativeApi)
  const explicitWs = (options.wsUrl ?? envWsUrl)?.trim()
  const wsUrl = explicitWs
    ? explicitWs.replace(/\/+$/, '')
    : deriveWsUrlFromHttpOrigin(deploymentKey, DEFAULT_V2_WS_PATH)

  return Object.freeze({
    deploymentKey,
    deploymentHash: computeDeploymentHash(deploymentKey),
    apiBaseUrl: deploymentKey,
    wsUrl
  })
}

/**
 * 拼接 API 基址与请求路径，避免重复拼出 `/api/v2/api/v2/...`
 */
export function resolveV2ApiUrl(apiBaseUrl: string, path: string): string {
  const cleanBase = apiBaseUrl.replace(/\/+$/, '')
  const cleanPath = path.startsWith('/') ? path : `/${path}`

  if (cleanBase.endsWith(DEFAULT_V2_API_PATH) && cleanPath.startsWith(`${DEFAULT_V2_API_PATH}/`)) {
    return `${cleanBase}${cleanPath.slice(DEFAULT_V2_API_PATH.length)}`
  }
  if (cleanBase.endsWith(DEFAULT_V2_API_PATH) && cleanPath === DEFAULT_V2_API_PATH) {
    return cleanBase
  }
  return `${cleanBase}${cleanPath}`
}
