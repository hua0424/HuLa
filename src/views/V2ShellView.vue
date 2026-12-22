<template>
  <V2DesktopShellView v-if="layoutMode === 'desktop'" />
  <V2MobileShellView v-else />
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { getV2CoreContext } from '@/core/context'
import { resolveEffectiveLayoutMode } from '@/router/webLayout'
import V2DesktopShellView from '@/views/V2DesktopShellView.vue'
import V2MobileShellView from '@/views/V2MobileShellView.vue'

const route = useRoute()
const platform = getV2CoreContext().platform
const layoutMode = computed(() => resolveEffectiveLayoutMode(route, platform.runtime))
</script>
