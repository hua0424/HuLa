import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import { resetV2CoreContextForTest } from '@/core/context'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2ContactsStore } from '@/core/stores/contacts'
import { useV2SessionStore } from '@/core/stores/session'
import { createPlatformContainer } from '@/platform'
import V2AuthView from '@/views/V2AuthView.vue'

function createAuthTestRouter(initialPath = '/v2/login') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/v2/login', component: { template: '<div />' } },
      { path: '/v2/chat', component: { template: '<div />' } }
    ]
  })
  void router.push(initialPath)
  return router
}

describe('Windows login window switch and non-blocking WS hydration fixes', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetV2CoreContextForTest()
  })

  it('Windows login with openDesktopHomeWindow switches directly without hydrating or connecting WS in login window', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'tauri-windows' })
    const wsConnectSpy = vi.spyOn(platform.ws, 'connect')
    const openHomeSpy = vi.spyOn(platform.window, 'openHomeAndCloseLogin')

    const sessionStore = useV2SessionStore()
    sessionStore.bindPlatform(platform)
    const chatHydrateSpy = vi.spyOn(useV2ChatStore(), 'hydrateFromStorage')
    const contactsHydrateSpy = vi.spyOn(useV2ContactsStore(), 'hydrateFromStorage')

    const loggedIn = await sessionStore.login(
      { username: 'alice', password: 'password123' },
      { openDesktopHomeWindow: true }
    )

    expect(loggedIn.account.username).toBe('alice')
    expect(openHomeSpy).toHaveBeenCalledTimes(1)
    expect(chatHydrateSpy).not.toHaveBeenCalled()
    expect(contactsHydrateSpy).not.toHaveBeenCalled()
    expect(wsConnectSpy).not.toHaveBeenCalled()
  })

  it('Windows restoreSession with openDesktopHomeWindow switches directly without hydrating or connecting WS in login window', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'tauri-windows' })
    // 预先激活底层 auth 会话以模拟已有持久化登录态
    await platform.auth.login({ username: 'alice', password: 'password123' })

    const wsConnectSpy = vi.spyOn(platform.ws, 'connect')
    const openHomeSpy = vi.spyOn(platform.window, 'openHomeAndCloseLogin')

    const sessionStore = useV2SessionStore()
    sessionStore.bindPlatform(platform)
    const chatHydrateSpy = vi.spyOn(useV2ChatStore(), 'hydrateFromStorage')
    const contactsHydrateSpy = vi.spyOn(useV2ContactsStore(), 'hydrateFromStorage')

    const restored = await sessionStore.restoreSession({ openDesktopHomeWindow: true })

    expect(restored?.account.username).toBe('alice')
    expect(openHomeSpy).toHaveBeenCalledTimes(1)
    expect(chatHydrateSpy).not.toHaveBeenCalled()
    expect(contactsHydrateSpy).not.toHaveBeenCalled()
    expect(wsConnectSpy).not.toHaveBeenCalled()
  })

  it('propagates openHomeAndCloseLogin failure to V2AuthView so user sees error and submit button stays retryable', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'tauri-windows' })
    let failSwitch = true
    const openHomeSpy = vi.spyOn(platform.window, 'openHomeAndCloseLogin').mockImplementation(async () => {
      if (failSwitch) {
        failSwitch = false
        throw new Error('Timed out creating window "home" after 15000ms')
      }
    })

    const sessionStore = useV2SessionStore()
    sessionStore.bindPlatform(platform)

    const router = createAuthTestRouter('/v2/login')
    await router.isReady()

    const wrapper = mount(V2AuthView, {
      global: { plugins: [router] }
    })
    await flushPromises()

    await wrapper.get('[data-testid="v2-auth-username"]').setValue('alice')
    await wrapper.get('[data-testid="v2-auth-password"]').setValue('password123')
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    // 切窗失败后显示明确错误、复位为 unauthenticated 且按钮恢复可重试
    expect(wrapper.get('[data-testid="v2-auth-error"]').text()).toContain('Timed out creating window "home"')
    expect(sessionStore.status).toBe('unauthenticated')
    expect(sessionStore.isAuthenticated).toBe(false)
    expect(sessionStore.busy).toBe(false)
    expect((wrapper.get('[data-testid="v2-auth-submit"]').element as HTMLButtonElement).disabled).toBe(false)

    // 用户重试再次提交应成功切窗
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(openHomeSpy).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-testid="v2-auth-error"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('restoreSession records error and falls back to unauthenticated if openHomeAndCloseLogin throws', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'tauri-windows' })
    await platform.auth.login({ username: 'alice', password: 'password123' })
    vi.spyOn(platform.window, 'openHomeAndCloseLogin').mockRejectedValueOnce(new Error('home window failed'))

    const sessionStore = useV2SessionStore()
    sessionStore.bindPlatform(platform)

    const restored = await sessionStore.restoreSession({ openDesktopHomeWindow: true })
    expect(restored).toBeNull()
    expect(sessionStore.status).toBe('unauthenticated')
    expect(sessionStore.lastError).toContain('home window failed')
  })

  it('displays v2-auth-error in V2AuthView when restoreSession or authenticated onMounted window switch fails', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'tauri-windows' })
    await platform.auth.login({ username: 'alice', password: 'password123' })
    vi.spyOn(platform.window, 'openHomeAndCloseLogin').mockRejectedValueOnce(new Error('restore home window failed'))

    const sessionStore = useV2SessionStore()
    sessionStore.bindPlatform(platform)

    const router = createAuthTestRouter('/v2/login')
    await router.isReady()

    const wrapper = mount(V2AuthView, {
      global: { plugins: [router] }
    })
    await flushPromises()

    expect(wrapper.get('[data-testid="v2-auth-error"]').text()).toContain('restore home window failed')
    expect(sessionStore.status).toBe('unauthenticated')
    expect(sessionStore.isAuthenticated).toBe(false)
    wrapper.unmount()

    // onMounted 已认证分支切窗失败同样将错误展示给用户而非未捕获异常
    sessionStore.session = platform.auth.getSession()
    sessionStore.status = 'authenticated'
    vi.spyOn(platform.window, 'openHomeAndCloseLogin').mockRejectedValueOnce(new Error('mounted switch failed'))

    const wrapper2 = mount(V2AuthView, {
      global: { plugins: [router] }
    })
    await flushPromises()

    expect(wrapper2.get('[data-testid="v2-auth-error"]').text()).toContain('mounted switch failed')
    wrapper2.unmount()
  })

  it('hydrateAndSyncAuthenticatedState triggers WS connect non-blockingly so home window is not stalled by hanging WS', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'tauri-windows' })
    platform.mockControls!.setHttpHandler((req) => {
      if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/blocks') return { items: [] }
      return {}
    })

    // 模拟 WS 建连长时间挂起（永不 resolve）
    const wsConnectSpy = vi.spyOn(platform.ws, 'connect').mockImplementation(() => new Promise<void>(() => {}))

    const sessionStore = useV2SessionStore()
    sessionStore.bindPlatform(platform)

    // home 窗内调用 restoreSession()（不传 openDesktopHomeWindow）或非 Windows 登录都走 hydrateAndSyncAuthenticatedState
    await platform.auth.login({ username: 'alice', password: 'password123' })
    const restored = await sessionStore.restoreSession()

    expect(restored?.account.username).toBe('alice')
    expect(sessionStore.status).toBe('authenticated')
    expect(wsConnectSpy).toHaveBeenCalledTimes(1)
  })
})
