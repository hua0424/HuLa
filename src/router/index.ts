import {
  createRouter,
  createWebHashHistory,
  createWebHistory,
  type NavigationGuardNext,
  type RouteLocationNormalized,
  type Router,
  type RouteRecordRaw
} from 'vue-router'
import { isV2DiagnosticsRouteAllowed, V2_DIAGNOSTICS_ROUTE_PATH } from '@/config/diagnostics'
import { getPlatformContext } from '@/platform/runtime'
import { resolveWebLayoutMode } from '@/router/webLayout'

const { BASE_URL } = import.meta.env

const WEB_ALLOWED_PATHS = new Set(['/v2/desktop/login', '/v2/desktop/chat', '/v2/mobile/login', '/v2/mobile/chat'])
const NATIVE_ALLOWED_PATHS = new Set(['/v2', '/v2/login', '/v2/chat'])

export const createV2Routes = (
  enableDiagnostics = import.meta.env.VITE_ENABLE_V2_DIAGNOSTICS === 'true',
  isWeb = getPlatformContext().isWeb
): Array<RouteRecordRaw> => {
  const diagnosticsRoutes: Array<RouteRecordRaw> = enableDiagnostics
    ? [
        {
          path: V2_DIAGNOSTICS_ROUTE_PATH,
          name: 'v2Diagnostics',
          component: () => import('@/views/V2DiagnosticsView.vue')
        }
      ]
    : []

  if (isWeb) {
    const redirectToWebLogin = () => `/v2/${resolveWebLayoutMode()}/login`
    const redirectToWebChat = () => `/v2/${resolveWebLayoutMode()}/chat`

    return [
      {
        path: '/',
        name: 'root',
        redirect: redirectToWebLogin
      },
      {
        path: '/v2',
        name: 'v2Root',
        redirect: redirectToWebLogin
      },
      {
        path: '/v2/login',
        name: 'v2Login',
        redirect: redirectToWebLogin
      },
      {
        path: '/v2/chat',
        name: 'v2Chat',
        redirect: redirectToWebChat
      },
      {
        path: '/v2/desktop/login',
        name: 'v2DesktopLogin',
        meta: { layoutMode: 'desktop' },
        component: () => import('@/views/V2AuthView.vue')
      },
      {
        path: '/v2/desktop/chat',
        name: 'v2DesktopChat',
        meta: { layoutMode: 'desktop' },
        component: () => import('@/views/V2DesktopShellView.vue')
      },
      {
        path: '/v2/mobile/login',
        name: 'v2MobileLogin',
        meta: { layoutMode: 'mobile' },
        component: () => import('@/views/V2AuthView.vue')
      },
      {
        path: '/v2/mobile/chat',
        name: 'v2MobileChat',
        meta: { layoutMode: 'mobile' },
        component: () => import('@/views/V2MobileShellView.vue')
      },
      ...diagnosticsRoutes,
      {
        path: '/:pathMatch(.*)*',
        name: 'v2Fallback',
        redirect: redirectToWebLogin
      }
    ]
  }

  return [
    {
      path: '/',
      name: 'root',
      redirect: '/v2/login'
    },
    {
      path: '/v2',
      name: 'v2Root',
      redirect: '/v2/login'
    },
    {
      path: '/v2/login',
      name: 'v2Login',
      component: () => import('@/views/V2AuthView.vue')
    },
    {
      path: '/v2/chat',
      name: 'v2Chat',
      component: () => import('@/views/V2ShellView.vue')
    },
    ...diagnosticsRoutes,
    {
      path: '/:pathMatch(.*)*',
      name: 'v2Fallback',
      redirect: '/v2/login'
    }
  ]
}

export const applyV2RouterGuard = (
  targetRouter: Router,
  isWeb: boolean,
  enableDiagnostics = import.meta.env.VITE_ENABLE_V2_DIAGNOSTICS === 'true'
) => {
  targetRouter.beforeEach((to: RouteLocationNormalized, _from: RouteLocationNormalized, next: NavigationGuardNext) => {
    const normalizedPath = to.path.length > 1 ? to.path.replace(/\/+$/, '') : to.path
    const isV2Page = isWeb ? WEB_ALLOWED_PATHS.has(normalizedPath) : NATIVE_ALLOWED_PATHS.has(normalizedPath)
    const isV2DiagnosticsPage =
      enableDiagnostics &&
      isV2DiagnosticsRouteAllowed(normalizedPath, { VITE_ENABLE_V2_DIAGNOSTICS: enableDiagnostics ? 'true' : 'false' })

    if (isV2Page || isV2DiagnosticsPage) {
      return next()
    }

    return next(isWeb ? `/v2/${resolveWebLayoutMode()}/login` : '/v2/login')
  })
}

const isWebRuntime = getPlatformContext().isWeb

// 创建路由（H5 统一使用 Hash 路由，配合 base: './' 支持子路径直达与刷新）
const router = createRouter({
  history: isWebRuntime ? createWebHashHistory() : createWebHistory(BASE_URL),
  routes: createV2Routes(undefined, isWebRuntime)
})

applyV2RouterGuard(router, isWebRuntime)

export default router
