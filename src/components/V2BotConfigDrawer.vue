<template>
  <!-- 新建 / 编辑 Bot 3 级联动配置（桌面 500px 右侧抽屉；移动端容器内全屏覆盖层） -->
  <div
    :class="
      desktopLayout
        ? 'absolute inset-0 z-30 bg-[rgba(15,23,42,0.20)] flex justify-end'
        : 'absolute inset-0 z-30 flex flex-col bg-v2-canvas'
    "
    data-testid="v2-bot-config-drawer-backdrop"
    @click.self="desktopLayout && emit('close')">
    <form
      :class="
        desktopLayout
          ? 'w-500px max-w-full h-full bg-v2-canvas border-l border-solid border-v2-border shadow-[0_12px_32px_rgba(15,23,42,0.08)] flex flex-col box-border'
          : 'w-full flex-1 min-h-0 flex flex-col bg-v2-canvas box-border'
      "
      data-testid="v2-bot-form"
      @submit.prevent="requestSubmitBotForm">
      <!-- 顶栏 -->
      <header
        class="border-b border-solid border-v2-border flex items-start justify-between gap-10px shrink-0"
        :class="desktopLayout ? 'px-20px py-16px' : 'px-14px py-12px'">
        <div class="flex items-start gap-8px min-w-0 flex-1">
          <button
            v-if="!desktopLayout"
            type="button"
            class="inline-flex items-center gap-4px px-8px py-5px rounded-8px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-ink cursor-pointer shrink-0"
            data-testid="v2-bot-form-back"
            aria-label="关闭配置抽屉"
            @click="emit('close')">
            <ArrowLeft :size="14" />
            <span>返回</span>
          </button>
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-8px flex-wrap">
              <h3 class="text-16px font-700 m-0 text-v2-ink">
                {{ formMode === 'create' ? '新建 Bot' : '编辑 Bot 配置' }}
              </h3>
              <span
                v-if="formMode === 'edit' && editingConfigVersion !== null"
                class="px-6px py-2px rounded-6px bg-v2-sidebar border border-solid border-v2-border font-v2-mono text-11px text-v2-muted"
                data-testid="v2-bot-form-config-version">
                v{{ editingConfigVersion }}
              </span>
            </div>
            <div v-if="selectedHost" class="text-12px text-v2-muted mt-3px truncate">
              所属 Host: {{ selectedHost.displayName }}（{{ selectedHost.online ? '在线' : '离线' }}）
            </div>
          </div>
        </div>
        <button
          v-if="desktopLayout"
          type="button"
          class="w-30px h-30px rounded-8px border-0 bg-transparent text-v2-muted hover:bg-v2-sidebar hover:text-v2-ink flex items-center justify-center cursor-pointer shrink-0"
          aria-label="关闭配置抽屉"
          @click="emit('close')">
          <X :size="16" />
        </button>
      </header>

      <!-- 滚动表单区 -->
      <div
        class="v2-scroll flex-1 min-h-0 overflow-y-auto flex flex-col gap-16px"
        :class="desktopLayout ? 'px-20px py-18px' : 'px-14px py-14px'">
        <div
          v-if="formError"
          class="px-10px py-8px rounded-8px bg-#fef2f2 border border-solid border-#fecaca text-v2-danger text-12px break-words"
          data-testid="v2-bot-form-error">
          {{ formError }}
        </div>

        <!-- 头像与启用开关行 -->
        <div class="flex items-center justify-between gap-10px flex-wrap">
          <div class="flex items-center gap-10px flex-wrap">
            <div
              class="w-40px h-40px rounded-10px bg-v2-ai-bg border border-solid border-v2-ai-border text-v2-accent flex items-center justify-center overflow-hidden text-15px font-600 shrink-0">
              <img
                v-if="formAvatarPreviewUrl"
                :src="formAvatarPreviewUrl"
                alt="Bot 头像预览"
                class="w-full h-full object-cover"
                data-testid="v2-bot-form-avatar-img" />
              <Bot v-else :size="20" />
            </div>
            <button
              type="button"
              class="px-10px py-6px rounded-8px border border-solid border-v2-border bg-v2-canvas hover:border-v2-accent text-12px text-v2-ink cursor-pointer"
              data-testid="v2-bot-form-avatar-upload"
              aria-label="选择 Bot 头像图片"
              :disabled="submitting"
              @click="pickBotAvatar">
              {{ pendingAvatarFile ? `已选：${pendingAvatarFile.name}` : '上传头像' }}
            </button>
            <button
              v-if="formAvatarUrl || pendingAvatarFile"
              type="button"
              class="px-8px py-6px rounded-8px border-0 bg-transparent text-12px text-v2-muted hover:text-v2-ink cursor-pointer"
              data-testid="v2-bot-form-avatar-clear"
              aria-label="清除 Bot 头像"
              :disabled="submitting"
              @click="clearFormAvatar">
              清除头像
            </button>
          </div>

          <label
            v-if="formMode === 'edit'"
            class="inline-flex items-center gap-6px text-12px text-v2-ink cursor-pointer">
            <input v-model="formEnabled" type="checkbox" data-testid="v2-bot-form-enabled" aria-label="启用该 Bot" />
            <span>启用该 Bot</span>
          </label>
        </div>

        <label class="flex flex-col gap-6px text-12px font-600 text-v2-ink">
          <span>Bot 名称（必填，≤100字）</span>
          <input
            v-model="formDisplayName"
            type="text"
            maxlength="100"
            class="v2-search-input rounded-8px border border-solid border-v2-border bg-v2-canvas px-12px py-8px text-13px text-v2-ink outline-none"
            placeholder="例如：代码评审助手"
            data-testid="v2-bot-form-name"
            aria-label="Bot 名称" />
        </label>

        <!-- 3 级联动配置卡片：Agent 框架 -> 默认模型 -> 思考强度 -->
        <div class="border border-solid border-v2-border rounded-12px bg-v2-sidebar p-14px flex flex-col gap-12px">
          <div class="text-13px font-600 text-v2-ink">模型与能力配置（三级联动）</div>

          <!-- 1. Agent 框架选择器 -->
          <div class="flex flex-col gap-6px text-12px text-v2-ink">
            <div class="flex items-center justify-between gap-6px flex-wrap">
              <span class="font-500">Agent 框架</span>
              <span
                v-if="isSavedFrameworkUnavailable"
                class="px-6px py-2px rounded-6px bg-#fef2f2 text-v2-danger text-10px font-600"
                data-testid="v2-bot-framework-unavailable">
                当前不可用
              </span>
              <span
                v-else-if="selectedInstalledFramework?.authStatus === 'logged_out'"
                class="px-6px py-2px rounded-6px bg-v2-warn-bg border border-solid border-v2-warn-border text-v2-warn text-10px font-600"
                data-testid="v2-bot-framework-auth-warning">
                未登录{{ selectedInstalledFramework.authDetail ? `（${selectedInstalledFramework.authDetail}）` : '' }}
              </span>
            </div>
            <select
              :value="formFrameworkId"
              class="v2-search-input rounded-8px border border-solid border-v2-border bg-v2-canvas px-10px py-8px text-13px text-v2-ink outline-none"
              data-testid="v2-bot-form-framework"
              aria-label="选择 Agent 框架"
              @change="handleFrameworkChange(($event.target as HTMLSelectElement).value)">
              <option value="">暂不指定框架</option>
              <option v-if="isSavedFrameworkUnavailable" :value="formFrameworkId">
                {{ formFrameworkId }}（当前不可用）
              </option>
              <option v-for="fw in installedFrameworksForSelectedHost" :key="fw.id" :value="fw.id">
                {{ formatFrameworkOptionLabel(fw) }}
              </option>
            </select>
            <div
              v-if="formMode === 'create' && installedFrameworksForSelectedHost.length > 0 && !formFrameworkId"
              class="text-11px text-v2-muted">
              提示：可现在选择一个已安装的框架，也可以先留空创建并在稍后配置。
            </div>
          </div>

          <!-- 切换框架确认框（仅编辑态 frameworkId 相对已保存值发生变化时弹出） -->
          <div
            v-if="showFrameworkSwitchConfirm"
            class="p-12px rounded-10px bg-v2-warn-bg border border-solid border-v2-warn-border flex flex-col gap-10px"
            data-testid="v2-bot-framework-switch-confirm">
            <div class="flex items-start gap-8px text-12px text-#92400e leading-normal">
              <AlertTriangle :size="15" class="text-v2-warn shrink-0 mt-2px" />
              <span>切换框架将清空该 Bot 的上下文历史并重新开始（不会删除工作目录文件或聊天记录），是否继续？</span>
            </div>
            <div class="flex items-center gap-8px flex-wrap">
              <button
                type="button"
                class="px-12px py-6px rounded-8px bg-v2-warn text-white border-0 text-12px font-600 cursor-pointer"
                data-testid="v2-bot-framework-switch-confirm-ok"
                aria-label="确认切换框架并保存"
                :disabled="submitting"
                @click="confirmFrameworkSwitchAndSave">
                确认切换并保存
              </button>
              <button
                type="button"
                class="px-10px py-6px rounded-8px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-ink cursor-pointer"
                data-testid="v2-bot-framework-switch-confirm-cancel"
                aria-label="取消切换框架"
                :disabled="submitting"
                @click="showFrameworkSwitchConfirm = false">
                取消
              </button>
            </div>
          </div>

          <!-- 2. 默认模型选择器 -->
          <div v-if="formFrameworkId" class="flex flex-col gap-6px text-12px text-v2-ink">
            <div class="flex items-center justify-between gap-6px">
              <span class="font-500">默认模型</span>
              <button
                type="button"
                class="inline-flex items-center gap-4px px-8px py-3px rounded-6px border-0 bg-transparent text-11px text-v2-accent hover:bg-v2-active cursor-pointer disabled:opacity-50"
                data-testid="v2-bot-models-refresh"
                aria-label="刷新模型列表"
                :disabled="loadingCurrentModels || isSavedFrameworkUnavailable"
                @click="refreshModelsForCurrentFramework">
                <RefreshCw :size="11" />
                <span>{{ loadingCurrentModels ? '刷新中...' : '刷新模型' }}</span>
              </button>
            </div>

            <div v-if="loadingCurrentModels" class="text-11px text-v2-muted" data-testid="v2-bot-models-loading">
              正在从 Host 获取可用模型列表...
            </div>
            <div v-if="currentModelsError" class="text-11px text-v2-danger" data-testid="v2-bot-models-error">
              {{ currentModelsError }}
            </div>

            <select
              :value="formModelId"
              class="v2-search-input rounded-8px border border-solid border-v2-border bg-v2-canvas px-10px py-8px text-13px text-v2-ink outline-none"
              data-testid="v2-bot-form-model"
              aria-label="选择默认模型"
              :disabled="loadingCurrentModels"
              @change="handleModelChange(($event.target as HTMLSelectElement).value)">
              <option value="">使用框架默认模型</option>
              <option v-if="formModelId && !currentModels.some((m) => m.id === formModelId)" :value="formModelId">
                {{ formModelId }}
              </option>
              <option
                v-for="model in ungroupedCurrentModels"
                :key="model.id"
                :value="model.id"
                :disabled="Boolean(model.disabledReason)">
                {{ formatModelOptionLabel(model) }}
              </option>
              <optgroup v-for="group in groupedCurrentModels" :key="group.provider" :label="group.provider">
                <option
                  v-for="model in group.models"
                  :key="model.id"
                  :value="model.id"
                  :disabled="Boolean(model.disabledReason)">
                  {{ formatModelOptionLabel(model) }}
                </option>
              </optgroup>
            </select>
          </div>

          <!-- 3. 思考强度选择器（仅当选中模型存在 effortLevels 时显示） -->
          <div v-if="availableEffortLevels.length > 0" class="flex flex-col gap-6px text-12px text-v2-ink">
            <span class="font-500">思考强度（Reasoning Effort）</span>
            <select
              v-model="formReasoningEffort"
              class="v2-search-input rounded-8px border border-solid border-v2-border bg-v2-canvas px-10px py-8px text-13px text-v2-ink outline-none"
              data-testid="v2-bot-form-effort"
              aria-label="选择思考强度">
              <option value="">默认</option>
              <option v-for="level in availableEffortLevels" :key="level" :value="level">
                {{ level }}
              </option>
            </select>
          </div>

          <div class="text-11px text-v2-muted" data-testid="v2-bot-cwd-note">
            Bot 工作目录由所属 Host 按聊天作用域自动隔离
          </div>
        </div>

        <label class="flex flex-col gap-6px text-12px font-600 text-v2-ink">
          <span>共享策略（Share Policy）</span>
          <select
            v-model="formSharePolicy"
            class="v2-search-input rounded-8px border border-solid border-v2-border bg-v2-canvas px-10px py-8px text-13px text-v2-ink outline-none"
            data-testid="v2-bot-form-share-policy"
            aria-label="Bot 共享策略">
            <option value="PRIVATE">私有（仅主人可用）</option>
            <option value="APPROVAL">需审批（外部好友与入群需主人审批）</option>
            <option value="PUBLIC">公开（外部可直接加好友与拉群）</option>
          </select>
        </label>

        <label class="flex flex-col gap-6px text-12px font-600 text-v2-ink">
          <div class="flex items-center justify-between gap-8px">
            <span>公开简介（对外展示，最多 256 字）</span>
            <span class="font-v2-mono text-11px font-400 text-v2-muted">
              {{ Array.from(formDescription).length }}/256
            </span>
          </div>
          <textarea
            v-model="formDescription"
            rows="2"
            maxlength="256"
            class="v2-search-input rounded-8px border border-solid border-v2-border bg-v2-canvas p-10px text-13px leading-normal text-v2-ink resize-y box-border outline-none"
            placeholder="对外展示的能力摘要（搜索结果、名片、群成员可见；留空不展示）"
            data-testid="v2-bot-form-description"
            aria-label="Bot 公开简介" />
        </label>

        <label class="flex flex-col gap-6px text-12px font-600 text-v2-ink">
          <span>私密人设与系统提示词（Persona，仅主人可见）</span>
          <textarea
            v-model="formPersona"
            rows="4"
            class="v2-search-input rounded-8px border border-solid border-v2-border bg-v2-canvas p-10px text-13px leading-normal text-v2-ink resize-y box-border outline-none"
            placeholder="输入角色设定、回复风格或约束（绝不对外展示）..."
            data-testid="v2-bot-form-persona"
            aria-label="Bot 人设配置" />
        </label>
      </div>

      <!-- 底部操作栏 -->
      <footer
        class="border-t border-solid border-v2-border bg-v2-canvas flex items-center justify-end gap-8px shrink-0"
        :class="desktopLayout ? 'px-20px py-14px' : 'px-14px py-12px'">
        <button
          type="button"
          class="px-14px py-7px rounded-8px border border-solid border-v2-border bg-v2-canvas text-13px text-v2-ink hover:bg-v2-sidebar cursor-pointer"
          data-testid="v2-bot-form-cancel"
          aria-label="取消编辑 Bot"
          :disabled="submitting"
          @click="emit('close')">
          取消
        </button>
        <button
          type="submit"
          class="px-16px py-7px rounded-8px bg-v2-accent hover:bg-v2-accent-hover text-white border-0 text-13px font-600 cursor-pointer disabled:opacity-50 transition-colors"
          data-testid="v2-bot-form-submit"
          aria-label="保存 Bot 配置"
          :disabled="submitting || !formDisplayName.trim()">
          {{ submitting ? '保存中...' : '保存配置' }}
        </button>
      </footer>
    </form>
  </div>
</template>

<script setup lang="ts">
import { AlertTriangle, ArrowLeft, Bot, RefreshCw, X } from 'lucide-vue-next'
import { computed, onBeforeUnmount, ref } from 'vue'
import type { V2BotConfigTarget } from '@/components/useV2BotManagement'
import { resolveV2Endpoints } from '@/config/deployment'
import { resolveAvatarDisplayUrl } from '@/core/api'
import { getV2CoreContext } from '@/core/context'
import { formatHostRpcError } from '@/core/errorMessages'
import { makeHostFrameworkKey, useV2BotAdminStore } from '@/core/stores/botAdmin'
import {
  type BotSharePolicy,
  type FrameworkModelDto,
  type HostFrameworkDto,
  normalizeBotSharePolicy
} from '@/core/types'
import { MAX_AVATAR_BYTES, type PickedFile } from '@/platform/contracts/file'
import { SessionEpochStaleError } from '@/platform/contracts/http'

const normalizeDraftNullable = (raw: string): string | null => {
  const trimmed = raw.trim()
  return trimmed.length > 0 ? trimmed : null
}

const props = withDefaults(
  defineProps<{
    target: V2BotConfigTarget
    desktopLayout?: boolean
  }>(),
  {
    desktopLayout: true
  }
)

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'saved', feedback: string): void
}>()

const botAdminStore = useV2BotAdminStore()

const initialBot = props.target.mode === 'edit' ? props.target.bot : null
const initialDescription = initialBot ? normalizeDraftNullable(initialBot.description ?? '') : null
const initialPersona = initialBot?.persona ?? ''
const initialSharePolicy: BotSharePolicy = initialBot ? normalizeBotSharePolicy(initialBot.sharePolicy) : 'PRIVATE'

// 全部 18 个表单 ref 随 v-if 卸载自动重置
const formMode = computed(() => props.target.mode)
const editingBotId = ref<string | null>(initialBot?.botId ?? null)
const editingConfigVersion = ref<string | null>(initialBot?.configVersion ?? null)
const editingOriginalDescription = ref<string | null>(initialDescription)
const editingOriginalPersona = ref(initialPersona)
const editingOriginalSharePolicy = ref<BotSharePolicy>(initialSharePolicy)
const editingOriginalFrameworkId = ref<string | null>(initialBot?.frameworkId ?? null)
const editingOriginalModelId = ref<string | null>(initialBot?.modelId ?? null)
const editingOriginalEffort = ref<string | null>(initialBot?.reasoningEffort ?? null)

const formDisplayName = ref(initialBot?.displayName ?? '')
const formDescription = ref(initialDescription ?? '')
const formPersona = ref(initialPersona)
const formSharePolicy = ref<BotSharePolicy>(initialSharePolicy)
const formEnabled = ref(initialBot ? initialBot.enabled : true)
const formAvatarUrl = ref<string | null>(initialBot?.avatarUrl ?? null)
const formAvatarCleared = ref(false)
const pendingAvatarFile = ref<PickedFile | null>(null)
const formFrameworkId = ref(initialBot?.frameworkId ?? '')
const formModelId = ref(initialBot?.modelId ?? '')
const formReasoningEffort = ref(initialBot?.reasoningEffort ?? '')
const showFrameworkSwitchConfirm = ref(false)
const submitting = ref(false)
const formError = ref<string | null>(null)
let isUnmounted = false

onBeforeUnmount(() => {
  isUnmounted = true
})

const selectedHost = computed(() => botAdminStore.selectedHost)

const apiBaseUrl = computed(() => {
  try {
    const ctx = getV2CoreContext()
    return resolveV2Endpoints({ runtimePlatform: ctx.platform.runtime.runtimePlatform }).apiBaseUrl
  } catch {
    return '/api'
  }
})

const formAvatarPreviewUrl = computed<string | null>(() => {
  if (formAvatarCleared.value) return null
  return resolveAvatarDisplayUrl(formAvatarUrl.value, apiBaseUrl.value)
})

const installedFrameworksForSelectedHost = computed<HostFrameworkDto[]>(() => {
  if (!selectedHost.value) return []
  return (selectedHost.value.frameworks ?? []).filter((fw) => fw.installed === true)
})

const selectedInstalledFramework = computed<HostFrameworkDto | null>(() => {
  if (!formFrameworkId.value) return null
  return installedFrameworksForSelectedHost.value.find((fw) => fw.id === formFrameworkId.value) ?? null
})

const isSavedFrameworkUnavailable = computed(() => {
  return Boolean(formFrameworkId.value && !selectedInstalledFramework.value)
})

const currentModelsKey = computed(() => {
  if (!selectedHost.value || !formFrameworkId.value) return null
  return makeHostFrameworkKey(selectedHost.value.hostId, formFrameworkId.value)
})

const currentModels = computed<FrameworkModelDto[]>(() => {
  if (!currentModelsKey.value) return []
  return botAdminStore.modelsCacheByHostFramework[currentModelsKey.value]?.models ?? []
})

const loadingCurrentModels = computed(() => {
  if (!currentModelsKey.value) return false
  return Boolean(botAdminStore.loadingModelsByKey[currentModelsKey.value])
})

const currentModelsError = computed(() => {
  if (!currentModelsKey.value) return null
  return botAdminStore.modelsErrorByKey[currentModelsKey.value] ?? null
})

const ungroupedCurrentModels = computed(() => currentModels.value.filter((m) => !m.provider?.trim()))

const groupedCurrentModels = computed<Array<{ provider: string; models: FrameworkModelDto[] }>>(() => {
  const byProvider = new Map<string, FrameworkModelDto[]>()
  for (const model of currentModels.value) {
    const provider = model.provider?.trim()
    if (!provider) continue
    const list = byProvider.get(provider) ?? []
    list.push(model)
    byProvider.set(provider, list)
  }
  return Array.from(byProvider.entries()).map(([provider, models]) => ({ provider, models }))
})

const selectedModelDto = computed<FrameworkModelDto | null>(() => {
  if (!formModelId.value) return null
  return currentModels.value.find((m) => m.id === formModelId.value) ?? null
})

const availableEffortLevels = computed<string[]>(() => {
  const levels = selectedModelDto.value?.effortLevels
  if (!Array.isArray(levels) || levels.length === 0) return []
  return levels.filter((lvl) => typeof lvl === 'string' && lvl.trim().length > 0)
})

const formatFrameworkOptionLabel = (fw: HostFrameworkDto): string => {
  const parts = [fw.displayName]
  if (fw.version) parts.push(`v${fw.version}`)
  if (fw.authStatus === 'logged_out') parts.push('(未登录)')
  return parts.join(' ')
}

const formatModelOptionLabel = (model: FrameworkModelDto): string => {
  if (model.disabledReason) {
    return `${model.label}（不可用：${model.disabledReason}）`
  }
  return model.label
}

const triggerLoadModels = (hostId: string, frameworkId: string, refresh = false) => {
  if (!hostId || !frameworkId) return
  void botAdminStore.loadFrameworkModels(hostId, frameworkId, { refresh }).catch(() => {})
}

if (
  initialBot &&
  selectedHost.value &&
  initialBot.frameworkId &&
  installedFrameworksForSelectedHost.value.some((fw) => fw.id === initialBot.frameworkId)
) {
  triggerLoadModels(selectedHost.value.hostId, initialBot.frameworkId, false)
}

const handleFrameworkChange = (nextFrameworkId: string) => {
  formFrameworkId.value = nextFrameworkId
  formModelId.value = ''
  formReasoningEffort.value = ''
  showFrameworkSwitchConfirm.value = false
  if (
    selectedHost.value &&
    nextFrameworkId &&
    installedFrameworksForSelectedHost.value.some((fw) => fw.id === nextFrameworkId)
  ) {
    triggerLoadModels(selectedHost.value.hostId, nextFrameworkId, false)
  }
}

const handleModelChange = (nextModelId: string) => {
  formModelId.value = nextModelId
  const model = currentModels.value.find((m) => m.id === nextModelId)
  const levels = Array.isArray(model?.effortLevels)
    ? model.effortLevels.filter((lvl) => typeof lvl === 'string' && lvl.trim().length > 0)
    : []
  if (levels.length === 0) {
    formReasoningEffort.value = ''
    return
  }
  if (model?.defaultEffort && levels.includes(model.defaultEffort)) {
    formReasoningEffort.value = model.defaultEffort
  } else {
    formReasoningEffort.value = levels[0]
  }
}

const refreshModelsForCurrentFramework = () => {
  if (!selectedHost.value || !formFrameworkId.value || isSavedFrameworkUnavailable.value) return
  triggerLoadModels(selectedHost.value.hostId, formFrameworkId.value, true)
}

const pickBotAvatar = async () => {
  formError.value = null
  try {
    const ctx = getV2CoreContext()
    const files = await ctx.platform.file.pickFiles({
      accept: 'image',
      multiple: false,
      maxBytes: MAX_AVATAR_BYTES
    })
    if (files.length === 0) return
    pendingAvatarFile.value = files[0]
    formAvatarCleared.value = false
  } catch (error) {
    formError.value = error instanceof Error ? error.message : String(error)
  }
}

const clearFormAvatar = () => {
  pendingAvatarFile.value = null
  formAvatarUrl.value = null
  formAvatarCleared.value = true
}

const requestSubmitBotForm = async () => {
  if (submitting.value || !formDisplayName.value.trim()) return
  if (formMode.value === 'edit' && editingBotId.value) {
    const nextFrameworkId = normalizeDraftNullable(formFrameworkId.value)
    if (nextFrameworkId !== editingOriginalFrameworkId.value) {
      showFrameworkSwitchConfirm.value = true
      return
    }
  }
  await executeSubmitBotForm()
}

const confirmFrameworkSwitchAndSave = async () => {
  showFrameworkSwitchConfirm.value = false
  await executeSubmitBotForm()
}

const executeSubmitBotForm = async () => {
  if (submitting.value) return
  submitting.value = true
  formError.value = null
  try {
    const nextFrameworkId = normalizeDraftNullable(formFrameworkId.value)
    const nextModelId = nextFrameworkId ? normalizeDraftNullable(formModelId.value) : null
    const nextEffort =
      nextFrameworkId && availableEffortLevels.value.length > 0
        ? normalizeDraftNullable(formReasoningEffort.value)
        : nextFrameworkId && formModelId.value === editingOriginalModelId.value
          ? normalizeDraftNullable(formReasoningEffort.value)
          : null

    if (formMode.value === 'create' && selectedHost.value) {
      const normalizedDescription = normalizeDraftNullable(formDescription.value)
      const created = await botAdminStore.createBot({
        hostId: selectedHost.value.hostId,
        displayName: formDisplayName.value,
        description: normalizedDescription,
        persona: formPersona.value,
        sharePolicy: formSharePolicy.value,
        frameworkId: nextFrameworkId,
        modelId: nextModelId,
        reasoningEffort: nextEffort,
        enabled: formEnabled.value,
        avatarFile: pendingAvatarFile.value
      })
      if (!isUnmounted) {
        emit('saved', `已创建 Bot「${created.bot.displayName}」(v${created.bot.configVersion})`)
      }
    } else if (formMode.value === 'edit' && editingBotId.value) {
      const normalizedDescription = normalizeDraftNullable(formDescription.value)
      const descriptionChanged = normalizedDescription !== editingOriginalDescription.value
      const personaChanged = formPersona.value !== editingOriginalPersona.value
      const sharePolicyChanged = formSharePolicy.value !== editingOriginalSharePolicy.value
      const frameworkChanged = nextFrameworkId !== editingOriginalFrameworkId.value
      const modelChanged = nextModelId !== editingOriginalModelId.value
      const effortChanged = nextEffort !== editingOriginalEffort.value

      const updated = await botAdminStore.updateBot(editingBotId.value, {
        displayName: formDisplayName.value,
        ...(descriptionChanged ? { description: normalizedDescription } : {}),
        ...(personaChanged ? { persona: formPersona.value } : {}),
        ...(sharePolicyChanged ? { sharePolicy: formSharePolicy.value } : {}),
        ...(frameworkChanged
          ? { frameworkId: nextFrameworkId, modelId: nextModelId, reasoningEffort: nextEffort }
          : {}),
        ...(!frameworkChanged && modelChanged ? { modelId: nextModelId } : {}),
        ...(!frameworkChanged && effortChanged ? { reasoningEffort: nextEffort } : {}),
        enabled: formEnabled.value,
        ...(pendingAvatarFile.value
          ? { avatarFile: pendingAvatarFile.value }
          : formAvatarCleared.value
            ? { avatarUrl: null }
            : {})
      })
      if (!isUnmounted) {
        editingConfigVersion.value = updated.configVersion
        emit('saved', `已保存 Bot「${updated.displayName}」配置 (v${updated.configVersion})`)
      }
    }
  } catch (error) {
    if (isUnmounted || error instanceof SessionEpochStaleError) return
    formError.value = formatHostRpcError(error)
  } finally {
    if (!isUnmounted) {
      submitting.value = false
    }
  }
}
</script>
