<template>
  <section
    class="box-border overflow-hidden flex"
    :class="
      modal
        ? 'w-full max-w-720px max-h-[82vh] rounded-14px bg-v2-canvas border border-solid border-v2-border shadow-[0_12px_32px_rgba(15,23,42,0.08)] flex-row'
        : 'flex-col h-full overflow-y-auto bg-v2-sidebar p-14px gap-14px v2-scroll'
    "
    data-testid="v2-profile-pane">
    <!-- 桌面居中弹窗左侧栏（188px #F7F9FC） -->
    <aside
      v-if="modal"
      class="w-188px box-border shrink-0 bg-v2-sidebar border-r border-solid border-v2-border p-16px flex flex-col justify-between select-none">
      <div class="flex flex-col gap-12px">
        <h2 class="text-16px font-700 m-0 px-8px text-v2-ink">设置</h2>
        <nav class="flex flex-col gap-4px" aria-label="设置分区">
          <button
            v-for="sec in modalSections"
            :key="sec.id"
            type="button"
            class="w-full text-left flex items-center gap-8px px-10px py-8px rounded-8px border-0 text-13px cursor-pointer transition-colors"
            :class="
              activeSection === sec.id
                ? 'bg-v2-active text-v2-ai-ink font-600'
                : 'bg-transparent text-v2-muted hover:bg-v2-rail hover:text-v2-ink'
            "
            @click="scrollToSection(sec.id)">
            <component :is="sec.icon" :size="15" />
            <span>{{ sec.label }}</span>
          </button>
        </nav>
      </div>

      <button
        type="button"
        class="w-full flex items-center gap-8px px-10px py-8px rounded-8px border-0 bg-transparent hover:bg-#fef2f2 text-v2-danger text-13px font-500 cursor-pointer transition-colors"
        data-testid="v2-logout-button"
        aria-label="退出登录或切换账号"
        @click="$emit('logout')">
        <LogOut :size="15" />
        <span>退出登录</span>
      </button>
    </aside>

    <!-- 右侧内容区（弹窗内可滚动 / 独立页直接铺开） -->
    <div
      class="flex-1 min-w-0 flex flex-col gap-16px box-border"
      :class="modal ? 'v2-scroll overflow-y-auto p-24px bg-v2-canvas' : ''">
      <!-- 弹窗顶部关闭栏 -->
      <div v-if="modal" class="flex items-center justify-between -mt-4px">
        <span class="text-12px font-600 text-v2-muted">个人名片与账号偏好</span>
        <button
          type="button"
          class="w-30px h-30px rounded-8px border-0 bg-transparent text-v2-muted hover:bg-v2-sidebar hover:text-v2-ink flex items-center justify-center cursor-pointer"
          data-testid="v2-profile-modal-close"
          aria-label="关闭设置弹窗"
          @click="$emit('close')">
          <X :size="16" />
        </button>
      </div>

      <div
        v-if="feedback"
        class="px-12px py-9px rounded-8px bg-v2-ai-bg border border-solid border-v2-ai-border text-v2-ai-ink text-12px"
        data-testid="v2-profile-feedback">
        {{ feedback }}
      </div>

      <!-- 1. 个人名片与实时连接 -->
      <div
        ref="sectionProfileRef"
        class="border border-solid border-v2-border rounded-12px bg-v2-canvas p-14px flex flex-col gap-12px">
        <div class="flex items-center gap-14px">
          <div
            class="w-50px h-50px rounded-10px bg-v2-active text-v2-ai-ink border border-solid border-v2-border flex items-center justify-center overflow-hidden font-600 text-18px shrink-0">
            <img
              v-if="sessionStore.currentAvatarDisplayUrl"
              :src="sessionStore.currentAvatarDisplayUrl"
              alt="当前头像"
              class="w-full h-full object-cover"
              data-testid="v2-profile-avatar-img" />
            <span v-else>{{ (sessionStore.currentAccount?.displayName || '?').slice(0, 1).toUpperCase() }}</span>
          </div>
          <div class="min-w-0 flex-1">
            <div class="text-16px font-600 text-v2-ink truncate" data-testid="v2-profile-display-name">
              {{ sessionStore.currentAccount?.displayName }}
            </div>
            <div class="text-12px text-v2-muted truncate mt-1px">
              @{{ sessionStore.currentAccount?.username }} · epoch={{ sessionStore.sessionEpoch }}
            </div>
            <div v-if="sessionStore.currentAccount?.id" class="flex items-center gap-6px flex-wrap mt-6px">
              <code
                class="px-7px py-2px rounded-6px bg-v2-sidebar border border-solid border-v2-border font-v2-mono text-11px text-v2-muted break-all select-all"
                data-testid="v2-profile-account-id">
                {{ sessionStore.currentAccount.id }}
              </code>
              <button
                type="button"
                class="inline-flex items-center gap-4px px-7px py-2px rounded-6px border border-solid border-v2-border bg-v2-canvas text-11px text-v2-muted hover:text-v2-accent cursor-pointer shrink-0"
                data-testid="v2-profile-copy-account-id"
                aria-label="复制账号 ID"
                @click="copyAccountId">
                <Copy :size="11" />
                <span>复制</span>
              </button>
            </div>
          </div>
        </div>

        <div class="flex flex-wrap gap-8px">
          <button
            type="button"
            class="inline-flex items-center gap-5px px-10px py-6px rounded-8px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-ink hover:border-v2-accent cursor-pointer disabled:opacity-50"
            data-testid="v2-profile-upload-avatar"
            aria-label="上传新头像"
            :disabled="avatarBusy"
            @click="triggerAvatarPick">
            <Upload :size="13" />
            <span>{{ avatarBusy ? '选择中...' : '上传头像 (≤2 MiB)' }}</span>
          </button>
          <button
            type="button"
            class="px-10px py-6px rounded-8px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-muted hover:text-v2-ink cursor-pointer"
            data-testid="v2-profile-clear-avatar"
            aria-label="清除头像"
            @click="handleClearAvatar">
            清除头像
          </button>
        </div>

        <div class="flex items-center gap-8px pt-4px border-t border-solid border-v2-border">
          <input
            v-model="displayNameInput"
            type="text"
            class="v2-search-input flex-1 min-w-0 rounded-8px border border-solid border-v2-border bg-v2-canvas px-10px py-7px text-13px text-v2-ink outline-none"
            placeholder="输入新昵称"
            data-testid="v2-profile-name-input"
            aria-label="个人昵称" />
          <button
            type="button"
            class="px-14px py-7px rounded-8px bg-v2-accent hover:bg-v2-accent-hover text-white border-0 text-12px font-600 cursor-pointer shrink-0 transition-colors"
            data-testid="v2-profile-name-save"
            aria-label="保存昵称"
            @click="saveDisplayName">
            保存昵称
          </button>
        </div>

        <div class="flex flex-col gap-6px pt-8px border-t border-solid border-v2-border">
          <div class="flex items-center justify-between text-12px text-v2-muted">
            <label for="v2-profile-description-textarea" class="font-500 text-v2-ink">公开简介</label>
            <span class="font-v2-mono text-11px">{{ descriptionCharCount }}/256</span>
          </div>
          <textarea
            id="v2-profile-description-textarea"
            v-model="descriptionInput"
            rows="2"
            maxlength="256"
            class="v2-search-input w-full rounded-8px border border-solid border-v2-border bg-v2-canvas px-10px py-7px text-13px leading-normal text-v2-ink resize-y box-border outline-none"
            placeholder="填写对外展示的公开简介（可选，最多 256 字，留空保存即清空）"
            data-testid="v2-profile-description-input"
            aria-label="个人公开简介" />
          <div class="flex justify-end">
            <button
              type="button"
              class="px-14px py-6px rounded-8px bg-v2-accent hover:bg-v2-accent-hover text-white border-0 text-12px font-600 cursor-pointer shrink-0 transition-colors"
              data-testid="v2-profile-description-save"
              aria-label="保存公开简介"
              @click="saveDescription">
              保存简介
            </button>
          </div>
        </div>
      </div>

      <!-- 2. 我的 AIClaw 状态概览 -->
      <div ref="sectionBotRef" class="flex flex-col gap-6px">
        <div class="text-12px font-600 text-v2-muted">我的 AIClaw 状态</div>
        <div
          class="flex items-center justify-between gap-10px p-12px rounded-10px bg-v2-ai-bg border border-solid border-v2-ai-border">
          <div class="flex items-center gap-10px min-w-0">
            <div
              class="w-36px h-36px rounded-8px bg-v2-canvas border border-solid border-v2-ai-border text-v2-accent flex items-center justify-center shrink-0">
              <Bot :size="18" />
            </div>
            <div class="min-w-0">
              <div class="flex items-center gap-6px">
                <span class="text-13px font-600 text-v2-ink truncate">
                  {{ firstEnabledBot ? firstEnabledBot.displayName : 'AIClaw 助手' }}
                </span>
                <span
                  class="px-5px py-1px rounded-4px bg-v2-active text-v2-ai-ink font-v2-mono text-10px font-600 leading-none">
                  AI
                </span>
              </div>
              <div class="text-11px text-v2-muted mt-2px">
                {{
                  botStore.enabledBots.length > 0
                    ? `已启用 ${botStore.enabledBots.length} 个 Bot · 支持私聊与群聊协作`
                    : '尚未启用 Bot，可在桌面端 Host / Bot 中心配置'
                }}
              </div>
            </div>
          </div>
          <button
            v-if="modal"
            type="button"
            class="inline-flex items-center gap-3px px-10px py-5px rounded-8px border-0 bg-transparent text-12px font-500 text-v2-ai-ink hover:bg-v2-active cursor-pointer shrink-0"
            data-testid="v2-profile-open-bot-hub"
            @click="$emit('open-bot-hub')">
            <span>管理配置</span>
            <ChevronRight :size="14" />
          </button>
        </div>
      </div>

      <!-- 3. 界面布局与实时连接（布局切换严格保留 platform.runtime.isWeb 门控） -->
      <div ref="sectionLayoutRef" class="flex flex-col gap-10px">
        <div
          v-if="platform.runtime.isWeb"
          class="border border-solid border-v2-border rounded-12px bg-v2-canvas p-14px flex items-center justify-between gap-12px flex-wrap"
          data-testid="v2-profile-layout-card">
          <div class="min-w-0">
            <h3 class="text-13px font-600 m-0 text-v2-ink">Web 界面布局偏好</h3>
            <div class="text-12px text-v2-muted mt-3px" data-testid="v2-profile-layout-current">
              {{ currentLayoutMode === 'desktop' ? '当前：桌面布局' : '当前：移动布局' }}
            </div>
            <div class="text-11px text-v2-muted mt-2px">切换将刷新当前页面</div>
          </div>
          <button
            type="button"
            class="inline-flex items-center gap-6px px-12px py-7px rounded-8px border border-solid border-v2-border bg-v2-canvas hover:border-v2-accent text-v2-ink text-12px font-500 cursor-pointer shrink-0 transition-colors"
            data-testid="v2-profile-layout-switch"
            :aria-label="targetLayoutMode === 'mobile' ? '切换为移动布局' : '切换为桌面布局'"
            @click="handleSwitchLayout">
            <Monitor :size="14" class="text-v2-muted" />
            <span>{{ targetLayoutMode === 'mobile' ? '切换为移动布局' : '切换为桌面布局' }}</span>
          </button>
        </div>

        <div
          class="border border-solid border-v2-border rounded-12px bg-v2-canvas p-14px flex items-center justify-between gap-10px flex-wrap">
          <div class="flex items-center gap-8px text-12px text-v2-ink" data-testid="v2-profile-ws-state">
            <Wifi v-if="sessionStore.wsState === 'READY'" :size="15" class="text-v2-online" />
            <WifiOff v-else :size="15" class="text-v2-warn" />
            <span>WS 状态：{{ sessionStore.wsState }}</span>
          </div>
          <button
            v-if="sessionStore.wsState !== 'READY'"
            type="button"
            class="px-10px py-5px rounded-8px bg-v2-accent hover:bg-v2-accent-hover text-white border-0 text-12px cursor-pointer"
            data-testid="v2-profile-reconnect-ws"
            aria-label="重新连接实时通道"
            @click="sessionStore.connectWs()">
            重连 WS
          </button>
        </div>
      </div>

      <!-- 4. 安全与密码修改 -->
      <div
        ref="sectionSecurityRef"
        class="border border-solid border-v2-border rounded-12px bg-v2-canvas p-14px flex flex-col gap-10px">
        <div class="flex items-center gap-6px">
          <Lock :size="14" class="text-v2-muted" />
          <h3 class="text-13px font-600 m-0 text-v2-ink">修改密码</h3>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-8px">
          <input
            v-model="oldPassword"
            type="password"
            class="v2-search-input rounded-8px border border-solid border-v2-border bg-v2-canvas px-10px py-7px text-13px text-v2-ink outline-none"
            placeholder="当前密码"
            data-testid="v2-password-old-input"
            aria-label="当前密码" />
          <input
            v-model="newPassword"
            type="password"
            class="v2-search-input rounded-8px border border-solid border-v2-border bg-v2-canvas px-10px py-7px text-13px text-v2-ink outline-none"
            placeholder="新密码"
            data-testid="v2-password-new-input"
            aria-label="新密码" />
        </div>
        <button
          type="button"
          class="self-start px-12px py-7px rounded-8px border border-solid border-v2-warn-border bg-v2-warn-bg text-v2-warn text-12px font-600 cursor-pointer hover:border-v2-warn transition-colors"
          data-testid="v2-password-submit"
          aria-label="提交修改密码"
          @click="submitPasswordChange">
          修改密码并重新登录
        </button>
      </div>

      <!-- 非弹窗模式下的退出登录按钮 -->
      <div v-if="!modal" class="flex gap-8px pt-4px">
        <button
          type="button"
          class="w-full inline-flex items-center justify-center gap-6px px-14px py-9px rounded-8px bg-v2-canvas hover:bg-#fef2f2 text-v2-danger border border-solid border-#fecaca text-13px font-600 cursor-pointer transition-colors"
          data-testid="v2-logout-button"
          aria-label="退出登录或切换账号"
          @click="$emit('logout')">
          <LogOut :size="15" />
          <span>退出登录 / 切换账号</span>
        </button>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { Bot, ChevronRight, Copy, Lock, LogOut, Monitor, Settings, Upload, Wifi, WifiOff, X } from 'lucide-vue-next'
import { computed, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { copyTextToClipboard } from '@/core/clipboard'
import { getV2CoreContext } from '@/core/context'
import { useV2BotStore } from '@/core/stores/bot'
import { useV2SessionStore } from '@/core/stores/session'
import { MAX_AVATAR_BYTES } from '@/platform/contracts/file'
import type { LayoutMode } from '@/platform/runtime'
import { resolveEffectiveLayoutMode, switchWebLayoutMode } from '@/router/webLayout'

defineProps<{
  modal?: boolean
}>()

const emit = defineEmits<{
  (e: 'logout'): void
  (e: 'password-changed'): void
  (e: 'close'): void
  (e: 'open-bot-hub'): void
}>()

const route = useRoute()
const platform = getV2CoreContext().platform
const currentLayoutMode = computed(() => resolveEffectiveLayoutMode(route, platform.runtime))
const targetLayoutMode = computed<LayoutMode>(() => (currentLayoutMode.value === 'desktop' ? 'mobile' : 'desktop'))

const sessionStore = useV2SessionStore()
const botStore = useV2BotStore()
const displayNameInput = ref(sessionStore.currentAccount?.displayName ?? '')
const descriptionInput = ref(sessionStore.currentAccount?.description ?? '')
const descriptionCharCount = computed(() => Array.from(descriptionInput.value).length)
const oldPassword = ref('')
const newPassword = ref('')
const feedback = ref<string | null>(null)
const avatarBusy = ref(false)
const activeSection = ref<'profile' | 'bot' | 'layout' | 'security'>('profile')

const sectionProfileRef = ref<HTMLElement | null>(null)
const sectionBotRef = ref<HTMLElement | null>(null)
const sectionLayoutRef = ref<HTMLElement | null>(null)
const sectionSecurityRef = ref<HTMLElement | null>(null)

const modalSections = [
  { id: 'profile' as const, label: '账号与名片', icon: Settings },
  { id: 'bot' as const, label: '我的 AIClaw', icon: Bot },
  { id: 'layout' as const, label: '界面与连接', icon: Monitor },
  { id: 'security' as const, label: '安全与密码', icon: Lock }
]

const firstEnabledBot = computed(() => botStore.enabledBots[0] ?? null)

const scrollToSection = (id: 'profile' | 'bot' | 'layout' | 'security') => {
  activeSection.value = id
  const map = {
    profile: sectionProfileRef.value,
    bot: sectionBotRef.value,
    layout: sectionLayoutRef.value,
    security: sectionSecurityRef.value
  }
  map[id]?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' })
}

watch(
  () => sessionStore.sessionEpoch,
  () => {
    displayNameInput.value = sessionStore.currentAccount?.displayName ?? ''
    descriptionInput.value = sessionStore.currentAccount?.description ?? ''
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

watch(
  () => sessionStore.currentAccount?.description,
  (val) => {
    descriptionInput.value = val ?? ''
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

const saveDescription = async () => {
  feedback.value = null
  try {
    const updated = await sessionStore.updateProfile({ description: descriptionInput.value })
    descriptionInput.value = updated.description ?? ''
    feedback.value = updated.description ? '公开简介已更新' : '公开简介已清空'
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
