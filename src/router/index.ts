import {
  createRouter,
  createWebHashHistory,
  createWebHistory,
  type NavigationGuardNext,
  type RouteLocationNormalized,
  type RouteRecordRaw
} from 'vue-router'
import { isV2DiagnosticsRouteAllowed, V2_DIAGNOSTICS_ROUTE_PATH } from '@/v2/config/diagnostics'
import { getPlatformContext } from '@/v2/platform/runtime'

const { BASE_URL } = import.meta.env

export const createV2Routes = (
  enableDiagnostics = import.meta.env.VITE_ENABLE_V2_DIAGNOSTICS === 'true'
): Array<RouteRecordRaw> => [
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
    component: () => import('@/v2/views/V2AuthView.vue')
  },
  {
    path: '/v2/chat',
    name: 'v2Chat',
    component: () => import('@/v2/views/V2ShellView.vue')
  },
  ...(enableDiagnostics
    ? [
        {
          path: V2_DIAGNOSTICS_ROUTE_PATH,
          name: 'v2Diagnostics',
          component: () => import('@/v2/views/V2DiagnosticsView.vue')
        }
      ]
    : []),
  {
    path: '/:pathMatch(.*)*',
    name: 'v2Fallback',
    redirect: '/v2/login'
  }
]

// 创建路由（H5 统一使用 Hash 路由，配合 base: './' 支持子路径直达与刷新）
const router = createRouter({
  history: getPlatformContext().isWeb ? createWebHashHistory() : createWebHistory(BASE_URL),
  routes: createV2Routes()
})

router.beforeEach((to: RouteLocationNormalized, _from: RouteLocationNormalized, next: NavigationGuardNext) => {
  const isV2Page = to.path === '/v2' || to.path === '/v2/login' || to.path === '/v2/chat'
  const isV2DiagnosticsPage =
    import.meta.env.VITE_ENABLE_V2_DIAGNOSTICS === 'true' && isV2DiagnosticsRouteAllowed(to.path)

  if (isV2Page || isV2DiagnosticsPage) {
    return next()
  }

  return next('/v2/login')
})

export default router
