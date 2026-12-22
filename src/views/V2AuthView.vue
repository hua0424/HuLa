<template>
  <main
    class="w-full bg-#f1f5f9 text-#111827 flex items-center justify-center p-16px box-border"
    style="min-height: 100dvh"
    data-testid="v2-auth-page">
    <section
      class="w-full max-w-400px bg-#ffffff rounded-14px border border-solid border-#e5e7eb p-20px box-border flex flex-col gap-14px">
      <header class="flex flex-col gap-4px">
        <h1 class="text-18px font-600 m-0 text-#111827">aichat V2</h1>
        <p class="text-12px text-#6b7280 m-0">
          {{ platform.runtime.runtimePlatform }} · {{ effectiveLayoutMode }} · {{ platform.runtime.clientType }}
        </p>
      </header>

      <div
        v-if="sessionStore.notice"
        class="px-10px py-8px rounded-8px text-12px border border-solid"
        :class="
          sessionStore.notice.level === 'warning' || sessionStore.notice.level === 'error'
            ? 'bg-#fef3c7 border-#f59e0b text-#92400e'
            : 'bg-#eff6ff border-#93c5fd text-#1e40af'
        "
        data-testid="v2-auth-notice">
        {{ sessionStore.notice.message }}
      </div>

      <div v-if="restoring" class="py-24px text-center text-13px text-#6b7280" data-testid="v2-auth-restoring">
        正在恢复会话...
      </div>

      <div v-else class="flex flex-col gap-12px">
        <div class="flex gap-8px" role="tablist">
          <button
            type="button"
            class="flex-1 py-8px rounded-8px border border-solid text-13px font-600 cursor-pointer"
            :class="
              mode === 'login' ? 'bg-#2563eb text-#ffffff border-#2563eb' : 'bg-#ffffff text-#374151 border-#d1d5db'
            "
            data-testid="v2-auth-tab-login"
            aria-label="切换到登录表单"
            @click="switchMode('login')">
            登录
          </button>
          <button
            type="button"
            class="flex-1 py-8px rounded-8px border border-solid text-13px font-600 cursor-pointer"
            :class="
              mode === 'register' ? 'bg-#2563eb text-#ffffff border-#2563eb' : 'bg-#ffffff text-#374151 border-#d1d5db'
            "
            data-testid="v2-auth-tab-register"
            aria-label="切换到注册表单"
            @click="switchMode('register')">
            注册
          </button>
        </div>

        <form class="flex flex-col gap-10px" @submit.prevent="handleSubmit">
          <label class="flex flex-col gap-4px text-12px text-#374151">
            <span>用户名</span>
            <input
              v-model="username"
              type="text"
              autocomplete="username"
              required
              class="rounded-8px border border-solid border-#d1d5db px-10px py-8px text-13px"
              placeholder="小写字母、数字、._-"
              data-testid="v2-auth-username"
              aria-label="用户名" />
          </label>

          <label v-if="mode === 'register'" class="flex flex-col gap-4px text-12px text-#374151">
            <span>显示昵称</span>
            <input
              v-model="displayName"
              type="text"
              required
              class="rounded-8px border border-solid border-#d1d5db px-10px py-8px text-13px"
              placeholder="输入昵称"
              data-testid="v2-auth-display-name"
              aria-label="显示昵称" />
          </label>

          <label class="flex flex-col gap-4px text-12px text-#374151">
            <span>密码</span>
            <input
              v-model="password"
              type="password"
              :autocomplete="mode === 'login' ? 'current-password' : 'new-password'"
              required
              class="rounded-8px border border-solid border-#d1d5db px-10px py-8px text-13px"
              placeholder="输入密码"
              data-testid="v2-auth-password"
              aria-label="密码" />
          </label>

          <div v-if="errorMessage" class="text-12px text-#dc2626" data-testid="v2-auth-error">
            {{ errorMessage }}
          </div>
          <div v-if="successMessage" class="text-12px text-#15803d" data-testid="v2-auth-success">
            {{ successMessage }}
          </div>

          <button
            type="submit"
            class="mt-4px py-10px rounded-8px bg-#2563eb text-#ffffff border-0 text-14px font-600 cursor-pointer disabled:opacity-50"
            data-testid="v2-auth-submit"
            :aria-label="mode === 'login' ? '提交登录' : '提交注册'"
            :disabled="sessionStore.busy">
            {{ sessionStore.busy ? '处理中...' : mode === 'login' ? '登录进入私聊' : '创建账号' }}
          </button>
        </form>
      </div>
    </section>
  </main>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { getV2CoreContext } from '@/core/context'
import { useV2SessionStore } from '@/core/stores/session'
import { resolveEffectiveLayoutMode, resolveRouteFamily } from '@/router/webLayout'

const route = useRoute()
const router = useRouter()
const sessionStore = useV2SessionStore()
const platform = getV2CoreContext().platform
const effectiveLayoutMode = computed(() => resolveEffectiveLayoutMode(route, platform.runtime))

const mode = ref<'login' | 'register'>('login')
const username = ref('')
const displayName = ref('')
const password = ref('')
const errorMessage = ref<string | null>(null)
const successMessage = ref<string | null>(null)
const restoring = ref(false)

const switchMode = (next: 'login' | 'register') => {
  mode.value = next
  errorMessage.value = null
  successMessage.value = null
}

const showCurrentWindowsWindow = async () => {
  if (!platform.runtime.isWindows || platform.mode !== 'real') return
  try {
    const { getCurrentWebviewWindow } = await import('@tauri-apps/api/webviewWindow')
    await getCurrentWebviewWindow().show()
  } catch {
    // 非 Tauri 运行时忽略
  }
}

const navigateToChatAfterAuth = async (expectedEpoch: number) => {
  if (!platform.sessionEpoch.isCurrent(expectedEpoch)) return
  if (platform.runtime.isWindows) {
    await platform.window.openHomeAndCloseLogin()
    return
  }
  await router.replace(resolveRouteFamily(route).chatPath)
}

onMounted(async () => {
  sessionStore.bindPlatform()
  void showCurrentWindowsWindow()

  const noticeMsg = typeof route.query.noticeMessage === 'string' ? route.query.noticeMessage : null
  if (noticeMsg) {
    sessionStore.setNotice({
      code: typeof route.query.noticeCode === 'string' ? route.query.noticeCode : undefined,
      message: noticeMsg,
      level: (route.query.noticeLevel as 'info' | 'warning' | 'error' | undefined) ?? 'warning'
    })
  }

  if (sessionStore.isAuthenticated) {
    await navigateToChatAfterAuth(sessionStore.sessionEpoch)
    return
  }

  restoring.value = true
  try {
    const restored = await sessionStore.restoreSession({ openDesktopHomeWindow: true })
    if (restored && !platform.runtime.isWindows && platform.sessionEpoch.isCurrent(restored.sessionEpoch)) {
      await router.replace(resolveRouteFamily(route).chatPath)
    }
  } finally {
    restoring.value = false
  }
})

const handleSubmit = async () => {
  errorMessage.value = null
  successMessage.value = null
  try {
    if (mode.value === 'register') {
      await sessionStore.register({
        username: username.value.trim(),
        password: password.value,
        displayName: displayName.value.trim()
      })
      successMessage.value = '注册成功，正在自动登录...'
    }

    const loggedIn = await sessionStore.login(
      {
        username: username.value.trim(),
        password: password.value
      },
      { openDesktopHomeWindow: true }
    )
    if (!platform.runtime.isWindows && platform.sessionEpoch.isCurrent(loggedIn.sessionEpoch)) {
      await router.replace(resolveRouteFamily(route).chatPath)
    }
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : String(error)
  }
}
</script>
