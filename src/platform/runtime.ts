import type { ClientType } from '@/platform/contracts/auth'
import { getNativeOsType } from '@/platform/osProbe'

export type LayoutMode = 'desktop' | 'mobile'
export type RuntimePlatform = 'tauri-windows' | 'tauri-android' | 'tauri-ios' | 'web'

export interface PlatformContext {
  readonly runtimePlatform: RuntimePlatform
  readonly layoutMode: LayoutMode
  readonly clientType: ClientType
  readonly isNative: boolean
  readonly isWindows: boolean
  readonly isAndroid: boolean
  readonly isIos: boolean
  readonly isWeb: boolean
}

export interface RuntimeProbe {
  isTauri: () => boolean
  getOsType: () => string | undefined
}

export function runtimePlatformToClientType(runtimePlatform: RuntimePlatform): ClientType {
  switch (runtimePlatform) {
    case 'tauri-windows':
      return 'WINDOWS'
    case 'tauri-android':
      return 'ANDROID'
    case 'tauri-ios':
      return 'IOS'
    case 'web':
      return 'H5'
  }
}

export function runtimePlatformToLayoutMode(runtimePlatform: RuntimePlatform): LayoutMode {
  return runtimePlatform === 'tauri-windows' ? 'desktop' : 'mobile'
}

export function createPlatformContext(runtimePlatform: RuntimePlatform): PlatformContext {
  return Object.freeze({
    runtimePlatform,
    layoutMode: runtimePlatformToLayoutMode(runtimePlatform),
    clientType: runtimePlatformToClientType(runtimePlatform),
    isNative: runtimePlatform !== 'web',
    isWindows: runtimePlatform === 'tauri-windows',
    isAndroid: runtimePlatform === 'tauri-android',
    isIos: runtimePlatform === 'tauri-ios',
    isWeb: runtimePlatform === 'web'
  })
}

const defaultProbe: RuntimeProbe = {
  isTauri: () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window,
  getOsType: () => getNativeOsType()
}

/**
 * 正交双轴判定（LayoutMode × RuntimePlatform）：
 * - 非 Tauri 一律为 web × mobile（宽屏浏览器也统一走移动布局，由 CSS 居中容器适配）
 * - Tauri + android -> tauri-android × mobile
 * - Tauri + ios -> tauri-ios × mobile
 * - Tauri + windows（及其他桌面开发兜底） -> tauri-windows × desktop
 */
export function resolvePlatformContext(probe: RuntimeProbe = defaultProbe): PlatformContext {
  if (!probe.isTauri()) {
    return createPlatformContext('web')
  }

  const osType = probe.getOsType()?.toLowerCase()
  if (osType === 'android') {
    return createPlatformContext('tauri-android')
  }
  if (osType === 'ios') {
    return createPlatformContext('tauri-ios')
  }
  return createPlatformContext('tauri-windows')
}

let cachedContext: PlatformContext | null = null
let testOverride: PlatformContext | null = null

export function getPlatformContext(): PlatformContext {
  if (testOverride) {
    return testOverride
  }
  if (!cachedContext) {
    cachedContext = resolvePlatformContext()
  }
  return cachedContext
}

export function setPlatformContextOverride(override: PlatformContext | RuntimePlatform | null): void {
  if (override === null) {
    testOverride = null
    return
  }
  testOverride = typeof override === 'string' ? createPlatformContext(override) : Object.freeze({ ...override })
}

export function resetPlatformContextForTest(): void {
  cachedContext = null
  testOverride = null
}
