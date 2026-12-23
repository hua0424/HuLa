<template>
  <section
    class="flex flex-col h-full overflow-y-auto bg-#ffffff p-12px gap-14px box-border"
    data-testid="v2-profile-pane">
    <div
      v-if="feedback"
      class="px-10px py-8px rounded-8px bg-#eff6ff text-#1d4ed8 text-12px"
      data-testid="v2-profile-feedback">
      {{ feedback }}
    </div>

    <!-- 当前账号与实时连接 -->
    <div class="border border-solid border-#e5e7eb rounded-10px p-12px flex flex-col gap-8px">
      <div class="flex items-center gap-12px">
        <div
          class="w-48px h-48px rounded-full bg-#dbeafe text-#1d4ed8 flex items-center justify-center overflow-hidden font-600 text-18px shrink-0">
          <img
            v-if="sessionStore.currentAvatarDisplayUrl"
            :src="sessionStore.currentAvatarDisplayUrl"
            alt="当前头像"
            class="w-full h-full object-cover"
            data-testid="v2-profile-avatar-img" />
          <span v-else>{{ (sessionStore.currentAccount?.displayName || '?').slice(0, 1).toUpperCase() }}</span>
        </div>
        <div class="min-w-0 flex-1">
          <div class="text-15px font-600 text-#111827 truncate" data-testid="v2-profile-display-name">
            {{ sessionStore.currentAccount?.displayName }}
          </div>
          <div class="text-12px text-#6b7280 truncate">
            @{{ sessionStore.currentAccount?.username }} · epoch={{ sessionStore.sessionEpoch }}
          </div>
          <div v-if="sessionStore.currentAccount?.id" class="flex items-center gap-6px flex-wrap mt-2px">
            <code class="text-11px text-#4b5563 break-all select-all" data-testid="v2-profile-account-id">
              {{ sessionStore.currentAccount.id }}
            </code>
            <button
              type="button"
              class="px-6px py-1px rounded-4px border border-solid border-#d1d5db bg-#ffffff text-10px text-#374151 cursor-pointer shrink-0"
              data-testid="v2-profile-copy-account-id"
              aria-label="复制账号 ID"
              @click="copyAccountId">
              复制 ID
            </button>
          </div>
          <div class="text-11px text-#6b7280 mt-2px" data-testid="v2-profile-ws-state">
            WS 状态：{{ sessionStore.wsState }}
          </div>
        </div>
      </div>

      <div class="flex flex-wrap gap-8px">
        <button
          type="button"
          class="px-10px py-6px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-12px cursor-pointer disabled:opacity-50"
          data-testid="v2-profile-upload-avatar"
          aria-label="上传新头像"
          :disabled="avatarBusy"
          @click="triggerAvatarPick">
          {{ avatarBusy ? '选择中...' : '上传头像 (≤2 MiB)' }}
        </button>
        <button
          type="button"
          class="px-10px py-6px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-12px cursor-pointer"
          data-testid="v2-profile-clear-avatar"
          aria-label="清除头像"
          @click="handleClearAvatar">
          清除头像
        </button>
        <button
          v-if="sessionStore.wsState !== 'READY'"
          type="button"
          class="px-10px py-6px rounded-6px bg-#0f766e text-#ffffff border-0 text-12px cursor-pointer"
          data-testid="v2-profile-reconnect-ws"
          aria-label="重新连接实时通道"
          @click="sessionStore.connectWs()">
          重连 WS
        </button>
      </div>
    </div>

    <!-- 修改昵称 -->
    <div class="border border-solid border-#e5e7eb rounded-10px p-12px flex flex-col gap-8px">
      <h3 class="text-13px font-600 m-0 text-#111827">修改个人资料</h3>
      <div class="flex gap-8px">
        <input
          v-model="displayNameInput"
          type="text"
          class="flex-1 rounded-6px border border-solid border-#d1d5db px-8px py-6px text-13px"
          placeholder="输入新昵称"
          data-testid="v2-profile-name-input"
          aria-label="个人昵称" />
        <button
          type="button"
          class="px-12px py-6px rounded-6px bg-#2563eb text-#ffffff border-0 text-12px cursor-pointer"
          data-testid="v2-profile-name-save"
          aria-label="保存昵称"
          @click="saveDisplayName">
          保存
        </button>
      </div>
    </div>

    <!-- 修改密码 -->
    <div class="border border-solid border-#e5e7eb rounded-10px p-12px flex flex-col gap-8px">
      <h3 class="text-13px font-600 m-0 text-#111827">修改密码</h3>
      <input
        v-model="oldPassword"
        type="password"
        class="rounded-6px border border-solid border-#d1d5db px-8px py-6px text-13px"
        placeholder="当前密码"
        data-testid="v2-password-old-input"
        aria-label="当前密码" />
      <input
        v-model="newPassword"
        type="password"
        class="rounded-6px border border-solid border-#d1d5db px-8px py-6px text-13px"
        placeholder="新密码"
        data-testid="v2-password-new-input"
        aria-label="新密码" />
      <button
        type="button"
        class="self-start px-12px py-6px rounded-6px bg-#b45309 text-#ffffff border-0 text-12px cursor-pointer"
        data-testid="v2-password-submit"
        aria-label="提交修改密码"
        @click="submitPasswordChange">
        修改密码并重新登录
      </button>
    </div>

    <!-- 界面布局（仅 Web 端显示） -->
    <div
      v-if="platform.runtime.isWeb"
      class="border border-solid border-#e5e7eb rounded-10px p-12px flex flex-col gap-8px"
      data-testid="v2-profile-layout-card">
      <h3 class="text-13px font-600 m-0 text-#111827">界面布局</h3>
      <div class="text-12px text-#4b5563" data-testid="v2-profile-layout-current">
        {{ currentLayoutMode === 'desktop' ? '当前：桌面布局' : '当前：移动布局' }}
      </div>
      <div class="flex items-center gap-8px flex-wrap">
        <button
          type="button"
          class="px-12px py-6px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-#111827 text-12px cursor-pointer"
          data-testid="v2-profile-layout-switch"
          :aria-label="targetLayoutMode === 'mobile' ? '切换为移动布局' : '切换为桌面布局'"
          @click="handleSwitchLayout">
          {{ targetLayoutMode === 'mobile' ? '切换为移动布局' : '切换为桌面布局' }}
        </button>
        <span class="text-11px text-#6b7280">切换将刷新当前页面</span>
      </div>
    </div>

    <!-- 退出与切号 -->
    <div class="flex gap-8px">
      <button
        type="button"
        class="px-14px py-8px rounded-8px bg-#dc2626 text-#ffffff border-0 text-13px font-600 cursor-pointer"
        data-testid="v2-logout-button"
        aria-label="退出登录或切换账号"
        @click="$emit('logout')">
        退出登录 / 切换账号
      </button>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { copyTextToClipboard } from '@/core/clipboard'
import { getV2CoreContext } from '@/core/context'
import { useV2SessionStore } from '@/core/stores/session'
import { MAX_AVATAR_BYTES } from '@/platform/contracts/file'
import type { LayoutMode } from '@/platform/runtime'
import { resolveEffectiveLayoutMode, switchWebLayoutMode } from '@/router/webLayout'

const emit = defineEmits<{
  (e: 'logout'): void
  (e: 'password-changed'): void
}>()

const route = useRoute()
const platform = getV2CoreContext().platform
const currentLayoutMode = computed(() => resolveEffectiveLayoutMode(route, platform.runtime))
const targetLayoutMode = computed<LayoutMode>(() => (currentLayoutMode.value === 'desktop' ? 'mobile' : 'desktop'))

const sessionStore = useV2SessionStore()
const displayNameInput = ref(sessionStore.currentAccount?.displayName ?? '')
const oldPassword = ref('')
const newPassword = ref('')
const feedback = ref<string | null>(null)
const avatarBusy = ref(false)

watch(
  () => sessionStore.sessionEpoch,
  () => {
    displayNameInput.value = sessionStore.currentAccount?.displayName ?? ''
    oldPassword.value = ''
    newPassword.value = ''
    feedback.value = null
    avatarBusy.value = false
  }
)

watch(
  () => sessionStore.currentAccount?.displayName,
  (val) => {
    if (val) displayNameInput.value = val
  }
)

const saveDisplayName = async () => {
  feedback.value = null
  try {
    await sessionStore.updateProfile({ displayName: displayNameInput.value })
    feedback.value = '昵称已更新'
  } catch (error) {
    feedback.value = error instanceof Error ? error.message : String(error)
  }
}

const triggerAvatarPick = async () => {
  if (avatarBusy.value) return
  feedback.value = null
  avatarBusy.value = true
  try {
    const ctx = getV2CoreContext()
    const files = await ctx.platform.file.pickFiles({
      accept: 'image',
      multiple: false,
      maxBytes: MAX_AVATAR_BYTES
    })
    if (files.length === 0) return
    await sessionStore.uploadAndSetAvatar(files[0])
    feedback.value = '头像已更新'
  } catch (error) {
    feedback.value = error instanceof Error ? error.message : String(error)
  } finally {
    avatarBusy.value = false
  }
}

const handleClearAvatar = async () => {
  feedback.value = null
  try {
    await sessionStore.clearAvatar()
    feedback.value = '头像已清空'
  } catch (error) {
    feedback.value = error instanceof Error ? error.message : String(error)
  }
}

const submitPasswordChange = async () => {
  feedback.value = null
  try {
    await sessionStore.changePassword(oldPassword.value, newPassword.value)
    oldPassword.value = ''
    newPassword.value = ''
    emit('password-changed')
  } catch (error) {
    feedback.value = error instanceof Error ? error.message : String(error)
  }
}

const handleSwitchLayout = () => {
  switchWebLayoutMode(targetLayoutMode.value)
}

const copyAccountId = async () => {
  const accountId = sessionStore.currentAccount?.id
  if (!accountId) return
  const copied = await copyTextToClipboard(accountId)
  feedback.value = copied ? '账号 ID 已复制' : '复制失败，请手动选中复制'
}
</script>
