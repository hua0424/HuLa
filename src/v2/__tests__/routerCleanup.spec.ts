import { describe, expect, it } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createV2Routes } from '@/router'
import { V2_DIAGNOSTICS_ROUTE_PATH } from '@/v2/config/diagnostics'

describe('T09 router cleanup & dead-route/deep-link redirect verification', () => {
  it('redirects root, /v2, and all legacy desktop/mobile deep links to /v2/login', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: createV2Routes(false)
    })

    const deadPaths = [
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

    for (const deadPath of deadPaths) {
      await router.push(deadPath)
      await router.isReady()
      expect(router.currentRoute.value.path, `expected ${deadPath} to redirect to /v2/login`).toBe('/v2/login')
    }
  })

  it('retains /v2/login, /v2/chat, and gated V2 diagnostics route when enabled', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: createV2Routes(true)
    })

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
})
