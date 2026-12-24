import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import V2ProfilePane from '@/components/V2ProfilePane.vue'
import { resetV2CoreContextForTest } from '@/core/context'
import { useV2SessionStore } from '@/core/stores/session'
import { createPlatformContainer } from '@/platform'
import { createPlatformContext } from '@/platform/runtime'
import { applyV2RouterGuard, createV2Routes } from '@/router'
import {
  detectWebLayoutMode,
  readWebLayoutPreference,
  resolveEffectiveLayoutMode,
  resolveRouteFamily,
  resolveWebLayoutMode,
  switchWebLayoutMode,
  WEB_LAYOUT_PREFERENCE_KEY,
  writeWebLayoutPreference
} from '@/router/webLayout'
import V2AuthView from '@/views/V2AuthView.vue'

const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'
const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'

describe('#588 Web Desktop/Mobile auto layout routing, route family closure & manual switch', () => {
  const originalInnerWidth = window.innerWidth
  const originalUserAgentDescriptor = Object.getOwnPropertyDescriptor(window.navigator, 'userAgent')

  const setViewport = (width: number, userAgent = DESKTOP_UA) => {
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: width
    })
    Object.defineProperty(window.navigator, 'userAgent', {
      configurable: true,
      value: userAgent
    })
  }

  beforeEach(() => {
    window.localStorage.removeItem(WEB_LAYOUT_PREFERENCE_KEY)
    setViewport(1280, DESKTOP_UA)
    setActivePinia(createPinia())
    resetV2CoreContextForTest()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    window.localStorage.removeItem(WEB_LAYOUT_PREFERENCE_KEY)
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: originalInnerWidth
    })
    if (originalUserAgentDescriptor) {
      Object.defineProperty(window.navigator, 'userAgent', originalUserAgentDescriptor)
    }
    resetV2CoreContextForTest()
  })

  describe('1. Pure functions (detection, preference precedence & route family mapping)', () => {
    it('detects desktop for wide PC viewport, mobile for narrow viewport or mobile UA, and prefers localStorage', () => {
      expect(detectWebLayoutMode({ innerWidth: 900, userAgent: DESKTOP_UA })).toBe('desktop')
      expect(detectWebLayoutMode({ innerWidth: 1440, userAgent: DESKTOP_UA })).toBe('desktop')
      expect(detectWebLayoutMode({ innerWidth: 899, userAgent: DESKTOP_UA })).toBe('mobile')
      expect(detectWebLayoutMode({ innerWidth: 1280, userAgent: MOBILE_UA })).toBe('mobile')
      expect(
        detectWebLayoutMode({
          innerWidth: 1280,
          userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/130.0.0.0 Mobile Safari/537.36'
        })
      ).toBe('mobile')

      expect(readWebLayoutPreference()).toBeNull()
      expect(resolveWebLayoutMode({ innerWidth: 1280, userAgent: DESKTOP_UA })).toBe('desktop')

      writeWebLayoutPreference('mobile')
      expect(readWebLayoutPreference()).toBe('mobile')
      expect(resolveWebLayoutMode({ innerWidth: 1440, userAgent: DESKTOP_UA })).toBe('mobile')

      writeWebLayoutPreference('desktop')
      expect(resolveWebLayoutMode({ innerWidth: 390, userAgent: MOBILE_UA })).toBe('desktop')
    })

    it('maps desktop, mobile, and native/fallback route families and effective layout mode', () => {
      expect(resolveRouteFamily({ path: '/v2/desktop/login' })).toEqual({
        loginPath: '/v2/desktop/login',
        chatPath: '/v2/desktop/chat'
      })
      expect(resolveRouteFamily({ path: '/v2/desktop/chat' })).toEqual({
        loginPath: '/v2/desktop/login',
        chatPath: '/v2/desktop/chat'
      })
      expect(resolveRouteFamily({ path: '/v2/mobile/login' })).toEqual({
        loginPath: '/v2/mobile/login',
        chatPath: '/v2/mobile/chat'
      })
      expect(resolveRouteFamily({ path: '/v2/mobile/chat' })).toEqual({
        loginPath: '/v2/mobile/login',
        chatPath: '/v2/mobile/chat'
      })
      expect(resolveRouteFamily({ path: '/v2/login' })).toEqual({
        loginPath: '/v2/login',
        chatPath: '/v2/chat'
      })
      expect(resolveRouteFamily({ path: '/v2/home' })).toEqual({
        loginPath: '/v2/login',
        chatPath: '/v2/chat'
      })

      const webRuntime = createPlatformContext('web')
      const winRuntime = createPlatformContext('tauri-windows')
      expect(resolveEffectiveLayoutMode({ meta: { layoutMode: 'desktop' } }, webRuntime)).toBe('desktop')
      expect(resolveEffectiveLayoutMode({ meta: { layoutMode: 'mobile' } }, winRuntime)).toBe('mobile')
      expect(resolveEffectiveLayoutMode({ meta: {} }, webRuntime)).toBe('mobile')
      expect(resolveEffectiveLayoutMode({ meta: {} }, winRuntime)).toBe('desktop')
    })
  })

  describe('2. Route redirects & explicit direct entry (Web vs Native)', () => {
    it('redirects Web neutral entries by auto-detection and localStorage preference', async () => {
      const router = createRouter({
        history: createMemoryHistory(),
        routes: createV2Routes(false, true)
      })
      applyV2RouterGuard(router, true, false)

      setViewport(1280, DESKTOP_UA)
      await router.push('/')
      expect(router.currentRoute.value.path).toBe('/v2/desktop/login')
      expect(router.currentRoute.value.meta.layoutMode).toBe('desktop')

      await router.push('/v2/chat')
      expect(router.currentRoute.value.path).toBe('/v2/desktop/chat')
      expect(router.currentRoute.value.meta.layoutMode).toBe('desktop')

      setViewport(720, DESKTOP_UA)
      await router.push('/v2/login')
      expect(router.currentRoute.value.path).toBe('/v2/mobile/login')
      expect(router.currentRoute.value.meta.layoutMode).toBe('mobile')

      await router.push('/v2/chat')
      expect(router.currentRoute.value.path).toBe('/v2/mobile/chat')

      // localStorage preference overrides narrow viewport
      writeWebLayoutPreference('desktop')
      await router.push('/v2')
      expect(router.currentRoute.value.path).toBe('/v2/desktop/login')
    })

    it('renders explicit direct /v2/desktop/* and /v2/mobile/* without writing localStorage', async () => {
      const router = createRouter({
        history: createMemoryHistory(),
        routes: createV2Routes(false, true)
      })
      applyV2RouterGuard(router, true, false)

      setViewport(1440, DESKTOP_UA)
      await router.push('/v2/mobile/login')
      expect(router.currentRoute.value.path).toBe('/v2/mobile/login')
      expect(router.currentRoute.value.meta.layoutMode).toBe('mobile')
      expect(readWebLayoutPreference()).toBeNull()

      await router.push('/v2/mobile/chat')
      expect(router.currentRoute.value.path).toBe('/v2/mobile/chat')
      expect(router.currentRoute.value.meta.layoutMode).toBe('mobile')
      expect(readWebLayoutPreference()).toBeNull()

      setViewport(390, MOBILE_UA)
      await router.push('/v2/desktop/login')
      expect(router.currentRoute.value.path).toBe('/v2/desktop/login')
      expect(router.currentRoute.value.meta.layoutMode).toBe('desktop')
      expect(readWebLayoutPreference()).toBeNull()
    })

    it('keeps Native /v2/login and /v2/chat without redirecting', async () => {
      const router = createRouter({
        history: createMemoryHistory(),
        routes: createV2Routes(false, false)
      })
      applyV2RouterGuard(router, false, false)

      await router.push('/v2/login')
      expect(router.currentRoute.value.path).toBe('/v2/login')

      await router.push('/v2/chat')
      expect(router.currentRoute.value.path).toBe('/v2/chat')
    })
  })

  describe('3. Manual switch in V2ProfilePane & login route-family closure in V2AuthView', () => {
    it('renders layout switch only on Web and writes preference + replaceState + reload on click', async () => {
      const replaceStateSpy = vi.spyOn(window.history, 'replaceState').mockImplementation(() => {})
      const reloadSpy = vi.fn()
      const originalLocation = window.location
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: {
          ...originalLocation,
          reload: reloadSpy
        }
      })

      try {
        // Web desktop route -> shows switch to mobile
        const webPlatform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
        const sessionStore = useV2SessionStore()
        sessionStore.bindPlatform(webPlatform)

        const webRouter = createRouter({
          history: createMemoryHistory(),
          routes: [
            { path: '/v2/desktop/chat', meta: { layoutMode: 'desktop' }, component: { template: '<div />' } },
            { path: '/v2/mobile/chat', meta: { layoutMode: 'mobile' }, component: { template: '<div />' } }
          ]
        })
        await webRouter.push('/v2/desktop/chat')
        await webRouter.isReady()

        const webWrapper = mount(V2ProfilePane, { global: { plugins: [webRouter] } })
        expect(webWrapper.find('[data-testid="v2-profile-layout-card"]').exists()).toBe(true)
        expect(webWrapper.get('[data-testid="v2-profile-layout-current"]').text()).toBe('当前：桌面布局')
        const switchBtn = webWrapper.get('[data-testid="v2-profile-layout-switch"]')
        expect(switchBtn.text()).toBe('切换为移动布局')

        await switchBtn.trigger('click')
        expect(readWebLayoutPreference()).toBe('mobile')
        expect(replaceStateSpy).toHaveBeenCalledWith(null, '', '#/v2/mobile/chat')
        expect(reloadSpy).toHaveBeenCalledTimes(1)
        webWrapper.unmount()

        // Direct helper check for mobile -> desktop
        const customReplace = vi.fn()
        const customReload = vi.fn()
        const targetHash = switchWebLayoutMode('desktop', {
          replaceState: customReplace,
          reload: customReload
        })
        expect(targetHash).toBe('#/v2/desktop/chat')
        expect(readWebLayoutPreference()).toBe('desktop')
        expect(customReplace).toHaveBeenCalledWith('#/v2/desktop/chat')
        expect(customReload).toHaveBeenCalledTimes(1)

        // Native Windows does NOT render the switch card
        setActivePinia(createPinia())
        resetV2CoreContextForTest()
        const winPlatform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'tauri-windows' })
        useV2SessionStore().bindPlatform(winPlatform)

        const nativeRouter = createRouter({
          history: createMemoryHistory(),
          routes: [{ path: '/v2/chat', component: { template: '<div />' } }]
        })
        await nativeRouter.push('/v2/chat')
        await nativeRouter.isReady()

        const nativeWrapper = mount(V2ProfilePane, { global: { plugins: [nativeRouter] } })
        expect(nativeWrapper.find('[data-testid="v2-profile-layout-card"]').exists()).toBe(false)
        nativeWrapper.unmount()
      } finally {
        Object.defineProperty(window, 'location', {
          configurable: true,
          value: originalLocation
        })
      }
    })

    it('V2AuthView at /v2/desktop/login shows desktop subtitle and navigates to /v2/desktop/chat after login', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      sessionStore.bindPlatform(platform)
      platform.mockControls!.setHttpHandler((req) => {
        if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/blocks') return { items: [] }
        if (req.path === '/api/v2/hosts') return { items: [] }
        if (req.path === '/api/v2/bots') return { items: [] }
        return {}
      })

      const router = createRouter({
        history: createMemoryHistory(),
        routes: [
          { path: '/v2/desktop/login', meta: { layoutMode: 'desktop' }, component: V2AuthView },
          { path: '/v2/desktop/chat', meta: { layoutMode: 'desktop' }, component: { template: '<div />' } }
        ]
      })
      await router.push('/v2/desktop/login')
      await router.isReady()

      const replaceSpy = vi.spyOn(router, 'replace')
      const wrapper = mount(V2AuthView, { global: { plugins: [router] } })
      await flushPromises()

      expect(wrapper.text()).toContain('web · desktop · H5')

      await wrapper.get('[data-testid="v2-auth-username"]').setValue('alice')
      await wrapper.get('[data-testid="v2-auth-password"]').setValue('password123')
      await wrapper.get('form').trigger('submit')
      await flushPromises()

      expect(replaceSpy).toHaveBeenCalledWith('/v2/desktop/chat')
      expect(router.currentRoute.value.path).toBe('/v2/desktop/chat')
      wrapper.unmount()
    })
  })
})
