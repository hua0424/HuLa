<template>
  <main
    class="w-full bg-v2-sidebar text-v2-ink flex flex-col justify-between box-border"
    style="min-height: var(--v2-viewport-height, 100dvh)"
    data-testid="v2-auth-page">
    <!-- 顶栏品牌标识 -->
    <header
      class="w-full max-w-1080px mx-auto px-24px pt-24px flex items-center justify-between box-border"
      style="padding-top: max(24px, env(safe-area-inset-top))">
      <div class="flex items-center gap-10px">
        <div class="w-34px h-34px rounded-10px bg-v2-accent text-white flex items-center justify-center shrink-0">
          <MessageSquare :size="18" />
        </div>
        <span class="text-17px font-700 text-v2-ink tracking-[-0.02em]">aichat</span>
      </div>
      <span class="font-v2-mono text-11px text-v2-muted">
        {{ platform.runtime.runtimePlatform }} · {{ effectiveLayoutMode }} · {{ platform.runtime.clientType }}
      </span>
    </header>

    <!-- 中部明亮双栏工作区 -->
    <div
      class="w-full max-w-960px mx-auto px-24px py-32px grid grid-cols-1 lg:grid-cols-2 gap-48px items-center box-border">
      <!-- 左侧价值主张（桌面展示） -->
      <section class="hidden lg:flex flex-col gap-20px pr-16px">
        <div class="flex flex-col gap-10px">
          <h2 class="text-26px font-700 m-0 text-v2-ink leading-snug tracking-[-0.02em]">
            人与 AI 同场协作的清爽聊天空间
          </h2>
          <p class="text-14px text-v2-muted m-0 leading-relaxed">
            单聊、群聊与你的 AI 助手，在同一条清晰消息流里高效同步。
          </p>
        </div>

        <ul class="m-0 p-0 list-none flex flex-col gap-14px">
          <li class="flex items-center gap-12px text-14px text-v2-ink">
            <span
              class="w-32px h-32px rounded-8px bg-v2-canvas border border-solid border-v2-border text-v2-accent flex items-center justify-center shrink-0">
              <MessageSquare :size="16" />
            </span>
            <span>左对齐流式阅读</span>
          </li>
          <li class="flex items-center gap-12px text-14px text-v2-ink">
            <span
              class="w-32px h-32px rounded-8px bg-v2-canvas border border-solid border-v2-border text-v2-accent flex items-center justify-center shrink-0">
              <Bot :size="16" />
            </span>
            <span>一键拉入个人 AI 助手</span>
          </li>
          <li class="flex items-center gap-12px text-14px text-v2-ink">
            <span
              class="w-32px h-32px rounded-8px bg-v2-canvas border border-solid border-v2-border text-v2-accent flex items-center justify-center shrink-0">
              <Monitor :size="16" />
            </span>
            <span>桌面与移动双布局无缝切换</span>
          </li>
        </ul>
      </section>

      <!-- 右侧认证卡片 -->
      <section
        class="w-full max-w-420px mx-auto bg-v2-canvas rounded-14px border border-solid border-v2-border shadow-[0_12px_32px_rgba(15,23,42,0.08)] p-28px box-border flex flex-col gap-18px">
        <header class="flex flex-col gap-6px">
          <h1 class="text-22px font-700 m-0 text-v2-ink tracking-[-0.02em]">
            {{ mode === 'login' ? '登录 aichat' : '创建 aichat 账号' }}
          </h1>
          <p class="text-13px text-v2-muted m-0">
            {{ mode === 'login' ? '使用你的账号进入工作空间' : '填写用户名、昵称与密码完成注册' }}
          </p>
        </header>

        <div
          v-if="sessionStore.notice"
          class="px-12px py-9px rounded-8px text-12px border border-solid"
          :class="
            sessionStore.notice.level === 'warning' || sessionStore.notice.level === 'error'
              ? 'bg-v2-warn-bg border-v2-warn-border text-v2-warn'
              : 'bg-v2-ai-bg border-v2-ai-border text-v2-ai-ink'
          "
          data-testid="v2-auth-notice">
          {{ sessionStore.notice.message }}
        </div>

        <div v-if="restoring" class="py-28px text-center text-13px text-v2-muted" data-testid="v2-auth-restoring">
          正在恢复会话...
        </div>

        <div v-else class="flex flex-col gap-16px">
          <!-- 登录 / 注册切换标签（保持 tablist 语义与测试锚点） -->
          <div class="flex p-3px rounded-8px bg-v2-sidebar border border-solid border-v2-border gap-4px" role="tablist">
            <button
              type="button"
              role="tab"
              :aria-selected="mode === 'login'"
              class="flex-1 py-6px rounded-6px border-0 text-13px font-600 cursor-pointer transition-colors"
              :class="
                mode === 'login'
                  ? 'bg-v2-canvas text-v2-accent shadow-[0_1px_2px_rgba(15,23,42,0.05)]'
                  : 'bg-transparent text-v2-muted hover:text-v2-ink'
              "
              data-testid="v2-auth-tab-login"
              aria-label="切换到登录表单"
              @click="switchMode('login')">
              登录
            </button>
            <button
              type="button"
              role="tab"
              :aria-selected="mode === 'register'"
              class="flex-1 py-6px rounded-6px border-0 text-13px font-600 cursor-pointer transition-colors"
              :class="
                mode === 'register'
                  ? 'bg-v2-canvas text-v2-accent shadow-[0_1px_2px_rgba(15,23,42,0.05)]'
                  : 'bg-transparent text-v2-muted hover:text-v2-ink'
              "
              data-testid="v2-auth-tab-register"
              aria-label="切换到注册表单"
              @click="switchMode('register')">
              注册
            </button>
          </div>

          <form class="flex flex-col gap-14px" @submit.prevent="handleSubmit">
            <label class="flex flex-col gap-6px text-13px font-500 text-v2-ink">
              <span>用户名</span>
              <input
                v-model="username"
                type="text"
                autocomplete="username"
                required
                class="v2-search-input rounded-8px border border-solid border-v2-border bg-v2-canvas px-12px py-9px text-13px text-v2-ink placeholder:text-v2-muted outline-none transition-colors"
                placeholder="小写字母、数字、._-"
                data-testid="v2-auth-username"
                aria-label="用户名" />
            </label>

            <label v-if="mode === 'register'" class="flex flex-col gap-6px text-13px font-500 text-v2-ink">
              <span>显示昵称</span>
              <input
                v-model="displayName"
                type="text"
                required
                class="v2-search-input rounded-8px border border-solid border-v2-border bg-v2-canvas px-12px py-9px text-13px text-v2-ink placeholder:text-v2-muted outline-none transition-colors"
                placeholder="输入昵称"
                data-testid="v2-auth-display-name"
                aria-label="显示昵称" />
            </label>

            <label class="flex flex-col gap-6px text-13px font-500 text-v2-ink">
              <span>密码</span>
              <div class="relative flex items-center">
                <input
                  v-model="password"
                  :type="showPassword ? 'text' : 'password'"
                  :autocomplete="mode === 'login' ? 'current-password' : 'new-password'"
                  required
                  class="v2-search-input w-full box-border rounded-8px border border-solid border-v2-border bg-v2-canvas pl-12px pr-36px py-9px text-13px text-v2-ink placeholder:text-v2-muted outline-none transition-colors"
                  placeholder="输入登录密码"
                  data-testid="v2-auth-password"
                  aria-label="密码" />
                <button
                  type="button"
                  class="absolute right-8px w-26px h-26px rounded-6px border-0 bg-transparent text-v2-muted hover:text-v2-ink flex items-center justify-center cursor-pointer"
                  :aria-label="showPassword ? '隐藏密码' : '显示密码'"
                  @click="showPassword = !showPassword">
                  <EyeOff v-if="showPassword" :size="15" />
                  <Eye v-else :size="15" />
                </button>
              </div>
            </label>

            <div v-if="errorMessage" class="text-12px text-v2-danger" data-testid="v2-auth-error">
              {{ errorMessage }}
            </div>
            <div v-if="successMessage" class="text-12px text-#15803d" data-testid="v2-auth-success">
              {{ successMessage }}
            </div>

            <button
              type="submit"
              class="mt-4px py-10px rounded-8px bg-v2-accent hover:bg-v2-accent-hover text-white border-0 text-14px font-600 cursor-pointer disabled:opacity-50 transition-colors"
              data-testid="v2-auth-submit"
              :aria-label="mode === 'login' ? '提交登录' : '提交注册'"
              :disabled="sessionStore.busy">
              {{ sessionStore.busy ? '处理中...' : mode === 'login' ? '登录工作空间' : '创建账号并进入' }}
            </button>
          </form>

          <div class="flex items-center gap-10px">
            <div class="h-1px flex-1 bg-v2-border" />
            <span class="text-11px text-v2-muted">或</span>
            <div class="h-1px flex-1 bg-v2-border" />
          </div>

          <button
            type="button"
            class="py-9px rounded-8px border border-solid border-v2-border bg-v2-canvas hover:bg-v2-sidebar text-13px font-500 text-v2-ink cursor-pointer transition-colors"
            @click="switchMode(mode === 'login' ? 'register' : 'login')">
            {{ mode === 'login' ? '没有账号？前往快速注册' : '已有账号？返回登录' }}
          </button>
        </div>
      </section>
    </div>

    <!-- 底部简洁页脚 -->
    <footer
      class="w-full py-18px text-center text-12px text-v2-muted"
      style="padding-bottom: max(18px, env(safe-area-inset-bottom))">
      aichat Web V2 · 支持桌面与移动自适应布局
    </footer>
  </main>
</template>

<script setup lang="ts">
import { Bot, Eye, EyeOff, MessageSquare, Monitor } from 'lucide-vue-next'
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
const showPassword = ref(false)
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
    await platform.window.showCurrentWindow?.()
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
    try {
      await navigateToChatAfterAuth(sessionStore.sessionEpoch)
    } catch (error) {
      errorMessage.value = error instanceof Error ? error.message : String(error)
    }
    return
  }

  restoring.value = true
  try {
    const restored = await sessionStore.restoreSession({ openDesktopHomeWindow: true })
    if (restored && !platform.runtime.isWindows && platform.sessionEpoch.isCurrent(restored.sessionEpoch)) {
      await router.replace(resolveRouteFamily(route).chatPath)
    } else if (!restored && sessionStore.lastError) {
      errorMessage.value = sessionStore.lastError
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
