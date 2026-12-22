import type { RouteLocationNormalizedLoaded } from 'vue-router'
import type { LayoutMode, PlatformContext } from '@/platform/runtime'

export const WEB_LAYOUT_PREFERENCE_KEY = 'hula.v2.webLayoutMode'
export const WEB_DESKTOP_MIN_WIDTH = 900

const MOBILE_UA_RE = /Mobile|iPhone|iPod|Android.*Mobile/i

export interface WebLayoutDetectEnv {
  userAgent?: string
  innerWidth?: number
}

export interface V2RouteFamily {
  readonly loginPath: string
  readonly chatPath: string
}

export interface SwitchWebLayoutDeps {
  writePreference?: (mode: LayoutMode) => void
  replaceState?: (targetHash: string) => void
  reload?: () => void
}

function isLayoutMode(value: unknown): value is LayoutMode {
  return value === 'desktop' || value === 'mobile'
}

export function readWebLayoutPreference(): LayoutMode | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return null
    }
    const stored = window.localStorage.getItem(WEB_LAYOUT_PREFERENCE_KEY)
    return isLayoutMode(stored) ? stored : null
  } catch {
    return null
  }
}

export function writeWebLayoutPreference(mode: LayoutMode): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return
    }
    window.localStorage.setItem(WEB_LAYOUT_PREFERENCE_KEY, mode)
  } catch {
    // 隐私模式或禁用 localStorage 时降级忽略
  }
}

export function detectWebLayoutMode(env: WebLayoutDetectEnv = {}): LayoutMode {
  const userAgent = env.userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '')
  const innerWidth = env.innerWidth ?? (typeof window !== 'undefined' ? window.innerWidth : WEB_DESKTOP_MIN_WIDTH)

  if (MOBILE_UA_RE.test(userAgent) || innerWidth < WEB_DESKTOP_MIN_WIDTH) {
    return 'mobile'
  }
  return 'desktop'
}

export function resolveWebLayoutMode(env?: WebLayoutDetectEnv): LayoutMode {
  return readWebLayoutPreference() ?? detectWebLayoutMode(env)
}

export function resolveEffectiveLayoutMode(
  route: Pick<RouteLocationNormalizedLoaded, 'meta'> | null | undefined,
  runtime: Pick<PlatformContext, 'layoutMode'>
): LayoutMode {
  const metaMode = route?.meta?.layoutMode
  return isLayoutMode(metaMode) ? metaMode : runtime.layoutMode
}

export function resolveRouteFamily(
  route: Pick<RouteLocationNormalizedLoaded, 'path'> | null | undefined
): V2RouteFamily {
  const path = route?.path ?? ''
  if (path === '/v2/desktop' || path.startsWith('/v2/desktop/')) {
    return { loginPath: '/v2/desktop/login', chatPath: '/v2/desktop/chat' }
  }
  if (path === '/v2/mobile' || path.startsWith('/v2/mobile/')) {
    return { loginPath: '/v2/mobile/login', chatPath: '/v2/mobile/chat' }
  }
  return { loginPath: '/v2/login', chatPath: '/v2/chat' }
}

export function switchWebLayoutMode(targetMode: LayoutMode, deps: SwitchWebLayoutDeps = {}): string {
  const targetHash = `#/v2/${targetMode}/chat`
  const writePref = deps.writePreference ?? writeWebLayoutPreference
  writePref(targetMode)

  if (deps.replaceState) {
    deps.replaceState(targetHash)
  } else if (typeof window !== 'undefined') {
    window.history.replaceState(null, '', targetHash)
  }

  if (deps.reload) {
    deps.reload()
  } else if (typeof window !== 'undefined') {
    window.location.reload()
  }

  return targetHash
}
