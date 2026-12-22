import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import { V2_DIAGNOSTICS_ROUTE_PATH } from '@/config/diagnostics'
import { applyV2RouterGuard, createV2Routes } from '@/router'
import { WEB_LAYOUT_PREFERENCE_KEY } from '@/router/webLayout'

const DEAD_PATHS = [
  '/',
  '/v2',
  '/home',
  '/message',
  '/friendsList',
  '/login',
  '/register',
  '/qrCode',
  '/aiAssistant',
  '/mail',
  '/fileManager',
  '/dynamic',
  '/dynamic/123',
  '/rtcCall',
  '/announList/100/1',
  '/settings',
  '/capture',
  '/tray',
  '/mobile/login',
  '/mobile/home',
  '/mobile/community',
  '/mobile/rtcCall',
  '/mobile/mobileMy/aiAssistant',
  '/mobile/confirmQRLogin/1/2/3/4/5',
  '/unknown/deep/link',
  V2_DIAGNOSTICS_ROUTE_PATH
]

describe('T09 router cleanup & dead-route/deep-link redirect verification', () => {
  beforeEach(() => {
    window.localStorage.removeItem(WEB_LAYOUT_PREFERENCE_KEY)
  })

  afterEach(() => {
    window.localStorage.removeItem(WEB_LAYOUT_PREFERENCE_KEY)
  })

  it('Native: redirects root, /v2, and all legacy desktop/mobile deep links to /v2/login', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: createV2Routes(false, false)
    })
    applyV2RouterGuard(router, false, false)

    for (const deadPath of DEAD_PATHS) {
      await router.push(deadPath)
      await router.isReady()
      expect(router.currentRoute.value.path, `expected ${deadPath} to redirect to /v2/login`).toBe('/v2/login')
    }
  })

  it('Native: retains /v2/login, /v2/chat, and gated V2 diagnostics route when enabled', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: createV2Routes(true, false)
    })
    applyV2RouterGuard(router, false, true)

    await router.push('/v2/login')
    expect(router.currentRoute.value.path).toBe('/v2/login')
    expect(router.currentRoute.value.name).toBe('v2Login')

    await router.push('/v2/chat')
    expect(router.currentRoute.value.path).toBe('/v2/chat')
    expect(router.currentRoute.value.name).toBe('v2Chat')

    await router.push(V2_DIAGNOSTICS_ROUTE_PATH)
    expect(router.currentRoute.value.path).toBe(V2_DIAGNOSTICS_ROUTE_PATH)
    expect(router.currentRoute.value.name).toBe('v2Diagnostics')
  })

  it('Web: redirects dead links to resolved layout login and retains desktop/mobile families + gated diagnostics', async () => {
    window.localStorage.setItem(WEB_LAYOUT_PREFERENCE_KEY, 'desktop')

    const routerNoDiag = createRouter({
      history: createMemoryHistory(),
      routes: createV2Routes(false, true)
    })
    applyV2RouterGuard(routerNoDiag, true, false)

    for (const deadPath of DEAD_PATHS) {
      await routerNoDiag.push(deadPath)
      await routerNoDiag.isReady()
      expect(routerNoDiag.currentRoute.value.path, `expected ${deadPath} to redirect to /v2/desktop/login`).toBe(
        '/v2/desktop/login'
      )
    }

    const routerWithDiag = createRouter({
      history: createMemoryHistory(),
      routes: createV2Routes(true, true)
    })
    applyV2RouterGuard(routerWithDiag, true, true)

    await routerWithDiag.push('/v2/desktop/login')
    expect(routerWithDiag.currentRoute.value.path).toBe('/v2/desktop/login')
    expect(routerWithDiag.currentRoute.value.name).toBe('v2DesktopLogin')

    await routerWithDiag.push('/v2/desktop/chat')
    expect(routerWithDiag.currentRoute.value.path).toBe('/v2/desktop/chat')
    expect(routerWithDiag.currentRoute.value.name).toBe('v2DesktopChat')

    await routerWithDiag.push('/v2/mobile/login')
    expect(routerWithDiag.currentRoute.value.path).toBe('/v2/mobile/login')
    expect(routerWithDiag.currentRoute.value.name).toBe('v2MobileLogin')

    await routerWithDiag.push('/v2/mobile/chat')
    expect(routerWithDiag.currentRoute.value.path).toBe('/v2/mobile/chat')
    expect(routerWithDiag.currentRoute.value.name).toBe('v2MobileChat')

    await routerWithDiag.push(V2_DIAGNOSTICS_ROUTE_PATH)
    expect(routerWithDiag.currentRoute.value.path).toBe(V2_DIAGNOSTICS_ROUTE_PATH)
    expect(routerWithDiag.currentRoute.value.name).toBe('v2Diagnostics')
  })
})
