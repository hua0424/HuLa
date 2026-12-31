<template>
  <div class="min-h-100dvh w-full">
    <router-view />
  </div>
</template>
<script setup lang="ts">
import { useMobileViewportHeight } from '@/components/useMobileViewportHeight'
import { getV2CoreContext } from '@/core/context'

// V2 应用根容器：三端统一通过路由挂载 V2 登录与主聊天壳层；仅 iOS 单点挂载 visualViewport 视口高度同步
const platform = getV2CoreContext().platform
if (platform.runtime.isIos) {
  useMobileViewportHeight()
}
</script>
