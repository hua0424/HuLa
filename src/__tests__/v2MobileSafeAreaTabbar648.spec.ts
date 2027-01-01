import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { VNode } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { resetV2CoreContextForTest } from '@/core/context'
import { useV2BotStore } from '@/core/stores/bot'
import { useV2SessionStore } from '@/core/stores/session'
import { createPlatformContainer, resetPlatformForTest } from '@/platform'
import { resetPlatformContextForTest, type RuntimePlatform } from '@/platform/runtime'
import V2MobileShellView from '@/views/V2MobileShellView.vue'

function findVNodeByTestId(node: unknown, testId: string): VNode | null {
  if (!node || typeof node !== 'object') return null
  if (Array.isArray(node)) {
    for (const item of node) {
      const hit = findVNodeByTestId(item, testId)
      if (hit) return hit
    }
    return null
  }
  const vnode = node as VNode
  if (vnode.props?.['data-testid'] === testId) {
    return vnode
  }
  if (vnode.children) {
    const hit = findVNodeByTestId(vnode.children, testId)
    if (hit) return hit
  }
  if (vnode.component?.subTree) {
    const hit = findVNodeByTestId(vnode.component.subTree, testId)
    if (hit) return hit
  }
  return null
}

describe('v2 #648 android safe-area fallback & mobile tabbar sizing', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetV2CoreContextForTest()
    resetPlatformForTest()
    resetPlatformContextForTest()
    if (typeof localStorage !== 'undefined') localStorage.clear()
    if (typeof sessionStorage !== 'undefined') sessionStorage.clear()
  })

  afterEach(() => {
    useV2BotStore().stopRoomTaskPolling()
    useV2SessionStore().resetForTest()
    resetV2CoreContextForTest()
    resetPlatformForTest()
    resetPlatformContextForTest()
    vi.restoreAllMocks()
  })

  async function mountMobileShell(runtimePlatform: RuntimePlatform) {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform })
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

    await sessionStore.login({ username: 'alice', password: 'password123' })

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/v2/m/chat', meta: { layoutMode: 'mobile' }, component: V2MobileShellView },
        { path: '/v2/m/login', meta: { layoutMode: 'mobile' }, component: { template: '<div />' } }
      ]
    })
    await router.push('/v2/m/chat')
    await router.isReady()

    const wrapper = mount(V2MobileShellView, { global: { plugins: [router] } })
    await flushPromises()
    return { wrapper, platform }
  }

  it('renders all 5 mobile tabbar buttons with 24px icons, text-12px, gap-4px, and pt-10px pb-8px while keeping root safe-area-inset-top intact', async () => {
    const { wrapper } = await mountMobileShell('web')

    try {
      const tabIds = ['v2-tab-chat', 'v2-tab-contacts', 'v2-tab-notifications', 'v2-tab-bot', 'v2-tab-profile'] as const

      for (const tabId of tabIds) {
        const btn = wrapper.get(`[data-testid="${tabId}"]`)
        expect(btn.classes()).toEqual(expect.arrayContaining(['text-12px', 'gap-4px', 'pt-10px', 'pb-8px']))
        expect(btn.classes()).not.toContain('text-11px')
        expect(btn.classes()).not.toContain('gap-3px')
        expect(btn.classes()).not.toContain('py-8px')

        const svg = btn.get('svg')
        expect(svg.attributes('width')).toBe('24')
        expect(svg.attributes('height')).toBe('24')
      }

      const tabbar = wrapper.get('[data-testid="v2-mobile-tabbar"]')
      expect(tabbar.findAll('button')).toHaveLength(5)
      expect(tabbar.findAll('svg')).toHaveLength(5)

      const shellSrc = readFileSync(resolve(process.cwd(), 'src/views/V2MobileShellView.vue'), 'utf8')
      expect(shellSrc).toContain('height: var(--v2-viewport-height, 100dvh); padding-top: env(safe-area-inset-top)')
      expect(shellSrc).toContain('<MessageSquare :size="24" />')
      expect(shellSrc).toContain('<Users :size="24" />')
      expect(shellSrc).toContain('<Bell :size="24" />')
      expect(shellSrc).toContain('<Bot :size="24" />')
      expect(shellSrc).toContain('<Settings :size="24" />')
    } finally {
      wrapper.unmount()
    }
  })

  it('applies max(20px, env(safe-area-inset-bottom)) on non-Android mobile (web / iOS) and 0px on Android native to avoid double bottom padding', async () => {
    for (const runtimePlatform of ['web', 'tauri-ios'] as const) {
      const { wrapper, platform } = await mountMobileShell(runtimePlatform)
      try {
        expect(platform.runtime.isAndroid).toBe(false)
        const tabbar = wrapper.get('[data-testid="v2-mobile-tabbar"]')
        const tabbarVNode = findVNodeByTestId(wrapper.vm.$.subTree, 'v2-mobile-tabbar')
        expect(tabbarVNode).not.toBeNull()
        // happy-dom strips CSS env() on style assignment, so assert the live rendered VNode style prop
        expect(tabbarVNode?.props?.style).toEqual({
          paddingBottom: 'max(20px, env(safe-area-inset-bottom))'
        })
        expect((tabbar.element as HTMLElement).style.paddingBottom).not.toBe('0px')
      } finally {
        wrapper.unmount()
      }
      resetV2CoreContextForTest()
      resetPlatformForTest()
      resetPlatformContextForTest()
      setActivePinia(createPinia())
    }

    const { wrapper: androidWrapper, platform: androidPlatform } = await mountMobileShell('tauri-android')
    try {
      expect(androidPlatform.runtime.isAndroid).toBe(true)
      const tabbar = androidWrapper.get('[data-testid="v2-mobile-tabbar"]')
      const tabbarVNode = findVNodeByTestId(androidWrapper.vm.$.subTree, 'v2-mobile-tabbar')
      expect(tabbarVNode).not.toBeNull()
      expect(tabbarVNode?.props?.style).toEqual({
        paddingBottom: '0px'
      })
      expect((tabbar.element as HTMLElement).style.paddingBottom).toBe('0px')
    } finally {
      androidWrapper.unmount()
    }
  })

  it('enforces Android MainActivity.kt native safe-area fallback, 20dp floor, white background, CONSUMED insets, and light system bar theme', () => {
    const root = process.cwd()
    const mainActivitySrc = readFileSync(
      resolve(root, 'src-tauri/gen/android/app/src/main/java/com/hula/app/MainActivity.kt'),
      'utf8'
    )

    expect(mainActivitySrc).toContain('import androidx.activity.SystemBarStyle')
    expect(mainActivitySrc).toMatch(
      /enableEdgeToEdge\([\s\S]*statusBarStyle\s*=\s*SystemBarStyle\.light\(Color\.TRANSPARENT,\s*Color\.TRANSPARENT\)[\s\S]*navigationBarStyle\s*=\s*SystemBarStyle\.light\(Color\.TRANSPARENT,\s*Color\.TRANSPARENT\)[\s\S]*\)/
    )
    expect(mainActivitySrc).toContain('WindowInsetsCompat.Type.systemBars()')
    expect(mainActivitySrc).toContain('WindowInsetsCompat.Type.displayCutout()')
    expect(mainActivitySrc).toContain('WindowInsetsCompat.Type.ime()')
    expect(mainActivitySrc).toContain('20f * resources.displayMetrics.density')
    expect(mainActivitySrc).toContain('maxOf(imeBottom, systemBars.bottom)')
    expect(mainActivitySrc).toContain('maxOf(systemBars.bottom, minBottomPx)')
    expect(mainActivitySrc).toContain('rootView.setBackgroundColor(Color.WHITE)')
    expect(mainActivitySrc).toContain('window.decorView.setBackgroundColor(Color.WHITE)')
    expect(mainActivitySrc).not.toContain('android.R.color.transparent')
    expect(mainActivitySrc).toContain('WindowInsetsCompat.CONSUMED')

    const themesXml = readFileSync(resolve(root, 'src-tauri/gen/android/app/src/main/res/values/themes.xml'), 'utf8')
    const nightThemesXml = readFileSync(
      resolve(root, 'src-tauri/gen/android/app/src/main/res/values-night/themes.xml'),
      'utf8'
    )
    const syncedThemeAttrs = [
      ['android:statusBarColor', '@android:color/transparent'],
      ['android:navigationBarColor', '@android:color/transparent'],
      ['android:windowLightStatusBar', 'true'],
      ['android:windowLightNavigationBar', 'true'],
      ['android:windowDrawsSystemBarBackgrounds', 'true'],
      ['android:enforceStatusBarContrast', 'false'],
      ['android:enforceNavigationBarContrast', 'false']
    ] as const
    for (const [attr, expectedValue] of syncedThemeAttrs) {
      const itemTag = `<item name="${attr}">${expectedValue}</item>`
      expect(themesXml).toContain(itemTag)
      expect(nightThemesXml).toContain(itemTag)
    }
  })
})
