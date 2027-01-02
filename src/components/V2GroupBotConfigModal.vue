<template>
  <div
    v-if="open"
    class="fixed inset-0 z-50 bg-[rgba(15,23,42,0.35)] flex items-center justify-center box-border"
    :class="desktopLayout ? 'p-16px' : 'p-0 items-end'"
    role="dialog"
    aria-modal="true"
    :aria-label="`配置助手 · ${bot.displayName}`"
    data-testid="v2-group-bot-config-modal"
    @click.self="handleClose">
    <form
      class="bg-v2-canvas border border-solid border-v2-border shadow-[0_12px_32px_rgba(15,23,42,0.16)] flex flex-col box-border overflow-hidden"
      :class="
        desktopLayout
          ? 'w-440px max-w-[92vw] max-h-[85vh] rounded-14px'
          : 'w-full max-h-[90dvh] rounded-t-16px border-b-0'
      "
      @submit.prevent="requestSave"
      @click.stop>
      <!-- 顶栏 -->
      <header
        class="px-16px py-12px border-b border-solid border-v2-border flex items-start justify-between gap-8px shrink-0">
        <div class="min-w-0">
          <h3 class="text-14px font-600 text-v2-ink m-0 truncate">配置助手 · {{ bot.displayName }}</h3>
          <p class="text-11px text-v2-muted m-0 mt-2px truncate" data-testid="v2-bot-config-scope-label">
            作用域：{{ scopeLabel }}（留空逐项继承上层配置）
          </p>
        </div>
        <button
          type="button"
          class="w-28px h-28px rounded-8px border-0 bg-transparent text-v2-muted hover:bg-v2-sidebar hover:text-v2-ink flex items-center justify-center cursor-pointer shrink-0 disabled:opacity-45"
          data-testid="v2-bot-config-close"
          aria-label="关闭助手配置弹窗"
          :disabled="saving"
          @click="handleClose">
          <X :size="16" />
        </button>
      </header>

      <!-- 表单滚动区 -->
      <div class="v2-scroll flex-1 min-h-0 overflow-y-auto px-16px py-14px flex flex-col gap-12px">
        <div
          v-if="loadingConfig"
          class="px-10px py-8px rounded-8px bg-v2-sidebar border border-solid border-v2-border text-12px text-v2-muted"
          data-testid="v2-bot-config-loading">
          正在加载当前作用域权威配置...
        </div>

        <div
          v-else-if="loadError"
          class="px-10px py-8px rounded-8px bg-#fef2f2 border border-solid border-#fecaca text-12px text-v2-danger flex items-center justify-between gap-8px break-words"
          data-testid="v2-bot-config-load-error">
          <span class="min-w-0 flex-1">{{ loadError }}</span>
          <button
            type="button"
            class="px-8px py-4px rounded-6px border border-solid border-#fecaca bg-v2-canvas text-11px font-500 text-v2-danger hover:bg-#fee2e2 cursor-pointer shrink-0"
            data-testid="v2-bot-config-retry"
            @click="loadAuthoritativeConfig">
            重试
          </button>
        </div>

        <div
          v-if="formError"
          class="px-10px py-8px rounded-8px bg-#fef2f2 border border-solid border-#fecaca text-12px text-v2-danger break-words"
          data-testid="v2-bot-config-error">
          {{ formError }}
        </div>

        <!-- 1. 工作目录 -->
        <div class="flex flex-col gap-5px text-12px text-v2-ink">
          <div class="flex items-center justify-between gap-6px">
            <label for="v2-bot-config-cwd" class="font-500">工作目录</label>
            <button
              type="button"
              class="border-0 bg-transparent p-0 text-11px text-v2-accent hover:underline cursor-pointer disabled:opacity-45"
              data-testid="v2-bot-config-cwd-reset"
              :disabled="saving || !formCustomCwd"
              @click="formCustomCwd = ''">
              恢复默认
            </button>
          </div>
          <input
            id="v2-bot-config-cwd"
            v-model="formCustomCwd"
            type="text"
            maxlength="1024"
            class="v2-search-input w-full rounded-8px border border-solid border-v2-border bg-v2-canvas px-10px py-7px text-12px font-v2-mono text-v2-ink outline-none box-border"
            :placeholder="cwdPlaceholder"
            data-testid="v2-bot-config-cwd-input"
            aria-label="自定义工作目录"
            :disabled="saving" />
          <p class="text-11px text-v2-muted m-0 leading-normal">
            宿主机已存在的可读写绝对路径；留空继承上层或使用系统默认隔离目录。
          </p>
        </div>

        <!-- 2. Agent 框架 -->
        <div class="flex flex-col gap-5px text-12px text-v2-ink">
          <div class="flex items-center justify-between gap-6px flex-wrap">
            <label for="v2-bot-config-framework" class="font-500">Agent 框架</label>
            <span
              v-if="cascade.isSavedFrameworkUnavailable.value"
              class="px-6px py-1px rounded-6px bg-#fef2f2 text-v2-danger text-10px font-600"
              data-testid="v2-bot-config-framework-unavailable">
              当前不可用
            </span>
            <span
              v-else-if="cascade.selectedInstalledFramework.value?.authStatus === 'logged_out'"
              class="px-6px py-1px rounded-6px bg-v2-warn-bg border border-solid border-v2-warn-border text-v2-warn text-10px font-600"
              data-testid="v2-bot-config-framework-auth-warning">
              未登录{{
                cascade.selectedInstalledFramework.value.authDetail
                  ? `（${cascade.selectedInstalledFramework.value.authDetail}）`
                  : ''
              }}
            </span>
          </div>
          <select
            id="v2-bot-config-framework"
            :value="formFrameworkId"
            class="v2-search-input rounded-8px border border-solid border-v2-border bg-v2-canvas px-10px py-7px text-12px text-v2-ink outline-none"
            data-testid="v2-bot-config-framework"
            aria-label="选择 Agent 框架"
            :disabled="saving"
            @change="handleFrameworkChange(($event.target as HTMLSelectElement).value)">
            <option value="">{{ inheritFrameworkLabel }}</option>
            <option v-if="cascade.isSavedFrameworkUnavailable.value" :value="formFrameworkId">
              {{ formFrameworkId }}（当前不可用）
            </option>
            <option v-for="fw in cascade.installedFrameworks.value" :key="fw.id" :value="fw.id">
              {{ cascade.formatFrameworkOptionLabel(fw) }}
            </option>
          </select>
        </div>

        <!-- 3. 模型 -->
        <div v-if="cascade.effectiveFrameworkId.value" class="flex flex-col gap-5px text-12px text-v2-ink">
          <div class="flex items-center justify-between gap-6px">
            <label for="v2-bot-config-model" class="font-500">模型</label>
            <button
              type="button"
              class="inline-flex items-center gap-4px px-7px py-2px rounded-6px border-0 bg-transparent text-11px text-v2-accent hover:bg-v2-active cursor-pointer disabled:opacity-45"
              data-testid="v2-bot-config-models-refresh"
              aria-label="刷新模型列表"
              :disabled="cascade.loadingCurrentModels.value || cascade.isEffectiveFrameworkUnavailable.value"
              @click="cascade.refreshModelsForCurrentFramework">
              <RefreshCw :size="11" />
              <span>{{ cascade.loadingCurrentModels.value ? '刷新中...' : '刷新模型' }}</span>
            </button>
          </div>
          <div v-if="cascade.loadingCurrentModels.value" class="text-11px text-v2-muted">
            正在从 Host 获取可用模型列表...
          </div>
          <div v-if="cascade.currentModelsError.value" class="text-11px text-v2-danger">
            {{ cascade.currentModelsError.value }}
          </div>
          <select
            id="v2-bot-config-model"
            :value="formModelId"
            class="v2-search-input rounded-8px border border-solid border-v2-border bg-v2-canvas px-10px py-7px text-12px text-v2-ink outline-none"
            data-testid="v2-bot-config-model"
            aria-label="选择模型"
            :disabled="saving || cascade.loadingCurrentModels.value"
            @change="cascade.handleModelChange(($event.target as HTMLSelectElement).value)">
            <option value="">{{ inheritModelLabel }}</option>
            <option
              v-if="formModelId && !cascade.currentModels.value.some((m) => m.id === formModelId)"
              :value="formModelId">
              {{ formModelId }}
            </option>
            <option
              v-for="model in cascade.ungroupedCurrentModels.value"
              :key="model.id"
              :value="model.id"
              :disabled="Boolean(model.disabledReason)">
              {{ cascade.formatModelOptionLabel(model) }}
            </option>
            <optgroup v-for="group in cascade.groupedCurrentModels.value" :key="group.provider" :label="group.provider">
              <option
                v-for="model in group.models"
                :key="model.id"
                :value="model.id"
                :disabled="Boolean(model.disabledReason)">
                {{ cascade.formatModelOptionLabel(model) }}
              </option>
            </optgroup>
          </select>
        </div>

        <!-- 4. 思考强度 -->
        <div
          v-if="cascade.availableEffortLevels.value.length > 0 || formReasoningEffort"
          class="flex flex-col gap-5px text-12px text-v2-ink">
          <label for="v2-bot-config-effort" class="font-500">思考强度（Reasoning Effort）</label>
          <select
            id="v2-bot-config-effort"
            v-model="formReasoningEffort"
            class="v2-search-input rounded-8px border border-solid border-v2-border bg-v2-canvas px-10px py-7px text-12px text-v2-ink outline-none"
            data-testid="v2-bot-config-effort"
            aria-label="选择思考强度"
            :disabled="saving">
            <option value="">{{ inheritEffortLabel }}</option>
            <option
              v-if="formReasoningEffort && !cascade.availableEffortLevels.value.includes(formReasoningEffort)"
              :value="formReasoningEffort">
              {{ formReasoningEffort }}
            </option>
            <option v-for="level in cascade.availableEffortLevels.value" :key="level" :value="level">
              {{ level }}
            </option>
          </select>
        </div>

        <!-- 重置上下文二次确认条 -->
        <div
          v-if="showResetContextConfirm"
          class="p-10px rounded-8px bg-v2-warn-bg border border-solid border-v2-warn-border flex flex-col gap-8px"
          data-testid="v2-bot-config-reset-confirm">
          <div class="flex items-start gap-6px text-12px text-#92400e leading-normal">
            <AlertTriangle :size="14" class="text-v2-warn shrink-0 mt-2px" />
            <span>
              该 Bot 在当前作用域已有对话记录。修改工作目录或 Agent
              框架将重置当前作用域的会话上下文（不会删除宿主机磁盘文件或聊天记录），是否继续？
            </span>
          </div>
          <div class="flex items-center justify-end gap-6px">
            <button
              type="button"
              class="px-10px py-5px rounded-6px border border-solid border-v2-border bg-v2-canvas text-11px text-v2-ink cursor-pointer"
              data-testid="v2-bot-config-reset-cancel"
              :disabled="saving"
              @click="showResetContextConfirm = false">
              取消
            </button>
            <button
              type="button"
              class="px-10px py-5px rounded-6px border-0 bg-v2-warn text-white text-11px font-600 cursor-pointer"
              data-testid="v2-bot-config-reset-ok"
              :disabled="saving"
              @click="executeSave()">
              确认重置并保存
            </button>
          </div>
        </div>
      </div>

      <!-- 底栏 -->
      <footer
        class="px-16px py-12px border-t border-solid border-v2-border bg-v2-canvas flex items-center justify-between gap-8px shrink-0"
        :style="!desktopLayout ? { paddingBottom: 'max(12px, env(safe-area-inset-bottom))' } : undefined">
        <span class="text-11px text-v2-muted truncate">仅对当前作用域独立生效</span>
        <div class="flex items-center gap-8px shrink-0">
          <button
            type="button"
            class="px-12px py-6px rounded-8px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-muted hover:text-v2-ink cursor-pointer disabled:opacity-45"
            data-testid="v2-bot-config-cancel"
            :disabled="saving"
            @click="handleClose">
            取消
          </button>
          <button
            type="submit"
            class="px-14px py-6px rounded-8px border-0 bg-v2-accent hover:bg-v2-accent-hover text-white text-12px font-600 cursor-pointer disabled:opacity-45 transition-colors"
            data-testid="v2-bot-config-save"
            :disabled="saving || loadingConfig || Boolean(loadError)">
            {{ saving ? '保存中...' : '保存配置' }}
          </button>
        </div>
      </footer>
    </form>
  </div>
</template>

<script setup lang="ts">
import { AlertTriangle, RefreshCw, X } from 'lucide-vue-next'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useBotRuntimeCascade } from '@/components/useBotRuntimeCascade'
import { useMobileBackEntry } from '@/components/useMobileBackStack'
import { formatTopicError } from '@/core/errorMessages'
import { useV2ChatStore } from '@/core/stores/chat'
import {
  type BotDetail,
  normalizeTopicCustomCwd,
  type RoomBotConfigItemDto,
  type UpdateRoomBotConfigResponseDto
} from '@/core/types'

export interface InheritedBotRuntimeSummary {
  customCwd?: string | null
  frameworkId?: string | null
  modelId?: string | null
  reasoningEffort?: string | null
}

const props = withDefaults(
  defineProps<{
    open: boolean
    roomId: string
    scopeLabel: string
    bot: BotDetail
    initialConfig?: RoomBotConfigItemDto | null
    inheritedConfig?: InheritedBotRuntimeSummary | null
    desktopLayout?: boolean
  }>(),
  {
    initialConfig: null,
    inheritedConfig: null,
    desktopLayout: true
  }
)

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'saved', updated: UpdateRoomBotConfigResponseDto): void
}>()

const chatStore = useV2ChatStore()

const formCustomCwd = ref('')
const formFrameworkId = ref('')
const formModelId = ref('')
const formReasoningEffort = ref('')
const originalCustomCwd = ref<string | null>(null)
const originalFrameworkId = ref<string | null>(null)
const hasConversation = ref(false)
const showResetContextConfirm = ref(false)
const loadingConfig = ref(false)
const loadError = ref<string | null>(null)
const authoritativeLoaded = ref(false)
const saving = ref(false)
const formError = ref<string | null>(null)
let loadOpSeq = 0
let saveOpSeq = 0

const hasLocalConversationForBot = (roomId: string, botId: string): boolean => {
  const msgs = chatStore.messagesByRoom[roomId] ?? []
  const outbox = chatStore.outboxByRoom[roomId] ?? []
  const roomRec = chatStore.roomsById[roomId]
  if (roomRec?.parentRoomType === 'DIRECT' || roomRec?.roomType === 'DIRECT') {
    if (msgs.length > 0 || outbox.length > 0) return true
  }
  const hasMention = (mentionsJson: string | null | undefined): boolean => {
    if (!mentionsJson) return false
    try {
      const parsed = JSON.parse(mentionsJson)
      return Array.isArray(parsed) && parsed.includes(botId)
    } catch {
      return false
    }
  }
  return (
    msgs.some((m) => m.senderId === botId || hasMention(m.mentionsJson)) ||
    outbox.some((item) => hasMention(item.mentionsJson))
  )
}

const fallbackFrameworkId = computed(() => props.inheritedConfig?.frameworkId ?? props.bot.frameworkId ?? null)
const fallbackModelId = computed(() => {
  if (props.inheritedConfig?.frameworkId) {
    return props.inheritedConfig.modelId ?? null
  }
  return props.inheritedConfig?.modelId ?? props.bot.modelId ?? null
})

const cascade = useBotRuntimeCascade({
  hostId: () => props.bot.hostId,
  frameworkId: formFrameworkId,
  modelId: formModelId,
  reasoningEffort: formReasoningEffort,
  fallbackFrameworkId,
  fallbackModelId,
  effortOnModelChange: 'keep-empty'
})

const cwdPlaceholder = computed(() => {
  const inherited = props.inheritedConfig?.customCwd?.trim()
  return inherited ? `留空继承上层（${inherited}）` : '留空使用系统默认隔离目录'
})

const inheritFrameworkLabel = computed(() => {
  const inherited = fallbackFrameworkId.value
  return inherited ? `留空继承上层（${inherited}）` : '留空继承上层 / Bot 全局默认'
})

const inheritModelLabel = computed(() => {
  const overriddenFw = formFrameworkId.value.trim()
  if (overriddenFw) {
    return '使用该框架默认模型'
  }
  const inheritedModel = fallbackModelId.value
  return inheritedModel ? `留空继承上层（${inheritedModel}）` : '留空继承上层 / 框架默认'
})

const inheritEffortLabel = computed(() => {
  const overriddenFw = formFrameworkId.value.trim()
  const overriddenModel = formModelId.value.trim()
  if (overriddenFw || overriddenModel) {
    return '默认'
  }
  const inheritedEffort = props.inheritedConfig?.reasoningEffort ?? props.bot.reasoningEffort
  return inheritedEffort ? `留空继承上层（${inheritedEffort}）` : '默认'
})

const applyConfigToForm = (cfg: RoomBotConfigItemDto | null | undefined) => {
  formCustomCwd.value = cfg?.customCwd ?? ''
  formFrameworkId.value = cfg?.frameworkId ?? ''
  formModelId.value = cfg?.modelId ?? ''
  formReasoningEffort.value = cfg?.reasoningEffort ?? ''
  originalCustomCwd.value = cfg?.customCwd ?? null
  originalFrameworkId.value = cfg?.frameworkId ?? null
  hasConversation.value = Boolean(cfg?.hasConversation)
  showResetContextConfirm.value = false
  formError.value = null
}

const loadAuthoritativeConfig = async () => {
  if (!props.open) return
  const seq = ++loadOpSeq
  const capturedRoomId = props.roomId
  const capturedBotId = props.bot.botId
  loadingConfig.value = true
  loadError.value = null
  authoritativeLoaded.value = false
  try {
    const items = await chatStore.loadRoomBotConfigs(capturedRoomId)
    if (seq !== loadOpSeq || !props.open || props.roomId !== capturedRoomId || props.bot.botId !== capturedBotId) {
      return
    }
    const fresh = items.find((item) => item.botId === capturedBotId) ?? null
    applyConfigToForm(fresh)
    authoritativeLoaded.value = true
    cascade.ensureHostLoaded()
    cascade.ensureModelsLoaded(false)
  } catch (error) {
    if (seq !== loadOpSeq || !props.open || props.roomId !== capturedRoomId || props.bot.botId !== capturedBotId) {
      return
    }
    loadError.value = formatTopicError(error)
  } finally {
    if (seq === loadOpSeq) {
      loadingConfig.value = false
    }
  }
}

watch(
  [() => props.open, () => props.roomId, () => props.bot.botId],
  ([isOpen]) => {
    loadOpSeq += 1
    saveOpSeq += 1
    loadingConfig.value = false
    loadError.value = null
    authoritativeLoaded.value = false
    saving.value = false
    showResetContextConfirm.value = false
    formError.value = null
    if (isOpen) {
      applyConfigToForm(props.initialConfig)
      cascade.ensureHostLoaded()
      cascade.ensureModelsLoaded(false)
      void loadAuthoritativeConfig()
    }
  },
  { immediate: true }
)

const handleFrameworkChange = (nextFrameworkId: string) => {
  showResetContextConfirm.value = false
  cascade.handleFrameworkChange(nextFrameworkId)
}

const handleClose = () => {
  if (saving.value) return
  emit('close')
}

const normalizeOptional = (raw: string): string | null => {
  const trimmed = raw.trim()
  return trimmed.length > 0 ? trimmed : null
}

const requestSave = async () => {
  if (saving.value || loadingConfig.value || Boolean(loadError.value)) return
  formError.value = null
  let normalizedCwd: string | null
  try {
    normalizedCwd = normalizeTopicCustomCwd(formCustomCwd.value)
  } catch (error) {
    formError.value = error instanceof Error ? error.message : String(error)
    return
  }
  const nextFw = normalizeOptional(formFrameworkId.value)
  const cwdChanged = normalizedCwd !== originalCustomCwd.value
  const fwChanged = nextFw !== originalFrameworkId.value

  if (!authoritativeLoaded.value || cwdChanged || fwChanged) {
    const opSeq = ++saveOpSeq
    const capturedRoomId = props.roomId
    const capturedBotId = props.bot.botId
    saving.value = true
    try {
      const latestItems = await chatStore.loadRoomBotConfigs(capturedRoomId)
      if (opSeq !== saveOpSeq || props.roomId !== capturedRoomId || props.bot.botId !== capturedBotId || !props.open) {
        return
      }
      const fresh = latestItems.find((item) => item.botId === capturedBotId)
      const authoritativeCwd = fresh?.customCwd ?? null
      const authoritativeFw = fresh?.frameworkId ?? null
      const authoritativeChanged = authoritativeCwd !== normalizedCwd || authoritativeFw !== nextFw
      const authoritativeHasConv =
        Boolean(fresh?.hasConversation) ||
        hasConversation.value ||
        hasLocalConversationForBot(capturedRoomId, capturedBotId)
      if (authoritativeChanged && authoritativeHasConv) {
        hasConversation.value = true
        saving.value = false
        showResetContextConfirm.value = true
        return
      }
    } catch (error) {
      if (opSeq !== saveOpSeq || props.roomId !== capturedRoomId || props.bot.botId !== capturedBotId || !props.open) {
        return
      }
      formError.value = formatTopicError(error)
      saving.value = false
      return
    }
    await executeSave(opSeq)
    return
  }

  await executeSave()
}

const executeSave = async (existingOpSeq?: number) => {
  if (!existingOpSeq && (saving.value || loadingConfig.value || Boolean(loadError.value))) return
  const opSeq = existingOpSeq ?? ++saveOpSeq
  const capturedRoomId = props.roomId
  const capturedBotId = props.bot.botId
  saving.value = true
  formError.value = null
  showResetContextConfirm.value = false
  try {
    const normalizedCwd = normalizeTopicCustomCwd(formCustomCwd.value)
    const nextFw = normalizeOptional(formFrameworkId.value)
    const nextModel = normalizeOptional(formModelId.value)
    const nextEffort = normalizeOptional(formReasoningEffort.value)
    const updated = await chatStore.updateRoomBotConfig(capturedRoomId, capturedBotId, {
      customCwd: normalizedCwd,
      frameworkId: nextFw,
      modelId: nextModel,
      reasoningEffort: nextEffort
    })
    if (opSeq !== saveOpSeq || props.roomId !== capturedRoomId || props.bot.botId !== capturedBotId || !props.open) {
      return
    }
    emit('saved', updated)
    emit('close')
  } catch (error) {
    if (opSeq !== saveOpSeq || props.roomId !== capturedRoomId || props.bot.botId !== capturedBotId || !props.open) {
      return
    }
    formError.value = formatTopicError(error)
  } finally {
    if (opSeq === saveOpSeq) {
      saving.value = false
    }
  }
}

useMobileBackEntry(
  () => props.open,
  () => {
    if (saving.value) return false
    emit('close')
  }
)

const handleKeydown = (event: KeyboardEvent) => {
  if (!props.open) return
  if (event.key === 'Escape' && !saving.value) {
    event.preventDefault()
    emit('close')
  }
}

onMounted(() => {
  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', handleKeydown)
  }
})

onBeforeUnmount(() => {
  loadOpSeq += 1
  saveOpSeq += 1
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', handleKeydown)
  }
})
</script>
