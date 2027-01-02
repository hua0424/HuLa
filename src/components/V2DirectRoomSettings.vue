<template>
  <div v-if="room.peerUserId" class="flex flex-col gap-12px pb-14px border-b border-solid border-v2-border">
    <!-- 身份卡 -->
    <div class="flex items-start gap-12px">
      <div
        class="relative w-42px h-42px rounded-10px flex items-center justify-center shrink-0 text-16px font-600 overflow-visible"
        :class="
          isBotPeer
            ? 'bg-v2-ai-bg text-v2-accent border border-solid border-v2-ai-border'
            : 'bg-v2-active text-v2-ai-ink'
        ">
        <img
          v-if="room.displayAvatarUrl"
          :src="room.displayAvatarUrl"
          :alt="room.displayName"
          class="w-full h-full rounded-9px object-cover" />
        <Bot v-else-if="isBotPeer" :size="20" />
        <span v-else>{{ (room.peerUser?.displayName || room.displayName).slice(0, 1).toUpperCase() }}</span>
        <span
          v-if="ownedBot && ownedBotHost"
          class="absolute -bottom-2px -right-2px w-9px h-9px rounded-full ring-2 ring-v2-canvas"
          :class="ownedBotHost.online ? 'bg-v2-online' : 'bg-v2-border'"
          :title="ownedBotHost.online ? 'Host 在线' : 'Host 离线'"
          data-testid="v2-bot-direct-host-status" />
      </div>

      <div class="min-w-0 flex-1">
        <div class="flex items-center gap-6px">
          <span class="text-15px font-600 text-v2-ink truncate">
            {{ room.peerUser?.displayName || room.displayName }}
          </span>
          <span
            v-if="isBotPeer"
            class="px-5px py-1px rounded-4px bg-v2-active text-v2-ai-ink font-v2-mono text-10px font-600">
            Bot
          </span>
        </div>
        <div v-if="room.peerUser?.username && !isBotPeer" class="text-12px text-v2-muted mt-1px">
          @{{ room.peerUser.username }}
        </div>
        <div
          v-if="directPeerDescription"
          class="text-12px text-v2-muted mt-2px break-words"
          data-testid="v2-direct-peer-desc">
          {{ directPeerDescription }}
        </div>
        <div class="flex items-center gap-4px mt-3px">
          <code class="font-v2-mono text-11px text-v2-muted truncate">{{ room.peerUserId }}</code>
          <button
            type="button"
            class="w-22px h-22px rounded-6px border border-solid border-v2-border bg-v2-canvas text-v2-muted hover:text-v2-accent flex items-center justify-center cursor-pointer shrink-0"
            data-testid="v2-direct-peer-copy-id"
            aria-label="复制对方账号 ID"
            @click="copyPeerAccountId(room.peerUserId)">
            <Copy :size="11" />
          </button>
        </div>
      </div>
    </div>

    <!-- B1：Bot 单聊运行信息与配置卡（主对话改全局默认；子话题 4 项独立覆写；非主人 /runtime 只读脱敏） -->
    <section
      v-if="isBotPeer"
      class="p-12px rounded-10px bg-v2-ai-bg/60 border border-solid border-v2-ai-border flex flex-col gap-10px"
      data-testid="v2-bot-direct-info-card">
      <div class="flex items-start justify-between gap-8px">
        <div class="min-w-0">
          <div class="flex items-center gap-6px text-12px font-600 text-v2-ink">
            <Cpu :size="13" class="text-v2-accent shrink-0" />
            <span>Bot 运行配置</span>
          </div>
          <div class="text-11px text-v2-muted mt-2px truncate" data-testid="v2-bot-direct-scope-badge">
            <template v-if="activeTopic">当前作用域：# {{ activeTopic.name }}</template>
            <template v-else-if="ownedBot">全局默认配置</template>
            <template v-else>当前生效运行参数</template>
          </div>
        </div>

        <!-- 主人态操作按钮 -->
        <button
          v-if="ownedBot && !editingMainGlobal"
          type="button"
          class="inline-flex items-center gap-4px px-8px py-4px rounded-6px border border-solid border-v2-ai-border bg-v2-canvas text-11px font-500 text-v2-ai-ink hover:border-v2-accent cursor-pointer shrink-0"
          data-testid="v2-bot-direct-config-edit"
          :aria-label="activeTopic ? '配置本话题 Bot 参数' : '编辑 Bot 全局默认配置'"
          @click="openBotConfigEditor">
          <Pencil :size="11" />
          <span>{{ activeTopic ? '配置' : '编辑' }}</span>
        </button>

        <!-- 非主人态只读标签（无编辑按钮、无禁用表单） -->
        <span
          v-else-if="!ownedBot"
          class="px-6px py-2px rounded-4px bg-v2-sidebar border border-solid border-v2-border text-10px text-v2-muted shrink-0"
          data-testid="v2-bot-direct-readonly-badge">
          只读
        </span>
      </div>

      <!-- 主人态 · Bot 单聊主对话原地编辑全局默认配置（框架 / 模型 / 思考强度；工作目录保持系统默认隔离目录） -->
      <form
        v-if="ownedBot && !activeTopic && editingMainGlobal"
        class="flex flex-col gap-10px"
        data-testid="v2-bot-direct-global-form"
        @submit.prevent="requestSaveMainGlobal">
        <div
          class="px-8px py-6px rounded-6px bg-v2-warn-bg border border-solid border-v2-warn-border text-11px text-#92400e leading-normal"
          data-testid="v2-bot-direct-global-scope-warning">
          此处修改为 Bot 全局默认配置，将影响所有未单独覆写的会话；单聊主对话工作目录维持系统默认隔离目录。
        </div>

        <div
          v-if="globalFormError"
          class="px-8px py-6px rounded-6px bg-#fef2f2 border border-solid border-#fecaca text-11px text-v2-danger break-words"
          data-testid="v2-bot-direct-global-error">
          {{ globalFormError }}
        </div>

        <!-- 1. Agent 框架 -->
        <div class="flex flex-col gap-4px text-12px text-v2-ink">
          <div class="flex items-center justify-between gap-4px">
            <span class="font-500">Agent 框架</span>
            <span
              v-if="cascade.isSavedFrameworkUnavailable.value"
              class="px-5px py-1px rounded-4px bg-#fef2f2 text-v2-danger text-10px font-600">
              当前不可用
            </span>
            <span
              v-else-if="cascade.selectedInstalledFramework.value?.authStatus === 'logged_out'"
              class="px-5px py-1px rounded-4px bg-v2-warn-bg text-v2-warn text-10px font-600">
              未登录
            </span>
          </div>
          <select
            :value="formFrameworkId"
            class="v2-search-input rounded-8px border border-solid border-v2-border bg-v2-canvas px-8px py-6px text-12px text-v2-ink outline-none"
            data-testid="v2-bot-direct-framework-select"
            aria-label="选择 Agent 框架"
            :disabled="savingGlobal"
            @change="handleMainFrameworkChange(($event.target as HTMLSelectElement).value)">
            <option value="">暂不指定框架</option>
            <option v-if="cascade.isSavedFrameworkUnavailable.value" :value="formFrameworkId">
              {{ formFrameworkId }}（当前不可用）
            </option>
            <option v-for="fw in cascade.installedFrameworks.value" :key="fw.id" :value="fw.id">
              {{ cascade.formatFrameworkOptionLabel(fw) }}
            </option>
          </select>
        </div>

        <!-- 2. 模型 -->
        <div v-if="formFrameworkId" class="flex flex-col gap-4px text-12px text-v2-ink">
          <div class="flex items-center justify-between gap-4px">
            <span class="font-500">模型</span>
            <button
              type="button"
              class="inline-flex items-center gap-3px border-0 bg-transparent p-0 text-11px text-v2-accent cursor-pointer disabled:opacity-45"
              data-testid="v2-bot-direct-models-refresh"
              :disabled="cascade.loadingCurrentModels.value || cascade.isSavedFrameworkUnavailable.value"
              @click="cascade.refreshModelsForCurrentFramework">
              <RefreshCw :size="10" />
              <span>{{ cascade.loadingCurrentModels.value ? '刷新中...' : '刷新模型' }}</span>
            </button>
          </div>
          <select
            :value="formModelId"
            class="v2-search-input rounded-8px border border-solid border-v2-border bg-v2-canvas px-8px py-6px text-12px text-v2-ink outline-none"
            data-testid="v2-bot-direct-model-select"
            aria-label="选择默认模型"
            :disabled="savingGlobal || cascade.loadingCurrentModels.value"
            @change="cascade.handleModelChange(($event.target as HTMLSelectElement).value)">
            <option value="">使用框架默认模型</option>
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

        <!-- 3. 思考强度 -->
        <div v-if="cascade.availableEffortLevels.value.length > 0" class="flex flex-col gap-4px text-12px text-v2-ink">
          <span class="font-500">思考强度</span>
          <select
            v-model="formReasoningEffort"
            class="v2-search-input rounded-8px border border-solid border-v2-border bg-v2-canvas px-8px py-6px text-12px text-v2-ink outline-none"
            data-testid="v2-bot-direct-effort-select"
            aria-label="选择思考强度"
            :disabled="savingGlobal">
            <option value="">默认</option>
            <option v-for="level in cascade.availableEffortLevels.value" :key="level" :value="level">
              {{ level }}
            </option>
          </select>
        </div>

        <!-- 切换框架确认条 -->
        <div
          v-if="showMainFrameworkSwitchConfirm"
          class="p-8px rounded-8px bg-v2-warn-bg border border-solid border-v2-warn-border flex flex-col gap-6px"
          data-testid="v2-bot-direct-fw-confirm">
          <span class="text-11px text-#92400e leading-normal">
            切换框架将重置该 Bot 的上下文历史（不删除本地文件或聊天记录），是否继续？
          </span>
          <div class="flex items-center justify-end gap-6px">
            <button
              type="button"
              class="px-8px py-4px rounded-6px border border-solid border-v2-border bg-v2-canvas text-11px text-v2-ink cursor-pointer"
              @click="showMainFrameworkSwitchConfirm = false">
              取消
            </button>
            <button
              type="button"
              class="px-8px py-4px rounded-6px border-0 bg-v2-warn text-white text-11px font-600 cursor-pointer"
              data-testid="v2-bot-direct-fw-confirm-ok"
              :disabled="savingGlobal"
              @click="executeSaveMainGlobal">
              确认切换并保存
            </button>
          </div>
        </div>

        <div class="flex items-center justify-end gap-6px pt-2px">
          <button
            type="button"
            class="px-10px py-5px rounded-6px border border-solid border-v2-border bg-v2-canvas text-11px text-v2-muted hover:text-v2-ink cursor-pointer"
            data-testid="v2-bot-direct-config-cancel"
            :disabled="savingGlobal"
            @click="editingMainGlobal = false">
            取消
          </button>
          <button
            type="submit"
            class="px-12px py-5px rounded-6px border-0 bg-v2-accent hover:bg-v2-accent-hover text-white text-11px font-600 cursor-pointer disabled:opacity-45"
            data-testid="v2-bot-direct-config-save"
            :disabled="savingGlobal">
            {{ savingGlobal ? '保存中...' : '保存配置' }}
          </button>
        </div>
      </form>

      <!-- 结构化 4 项只读/展示网格 -->
      <dl v-else class="m-0 grid grid-cols-[72px_1fr] gap-x-8px gap-y-6px text-12px items-baseline">
        <dt class="text-v2-muted">工作目录</dt>
        <dd v-if="!ownedBot" class="m-0 font-v2-mono text-11px text-v2-muted" data-testid="v2-bot-direct-cwd-masked">
          由主人宿主机隔离
        </dd>
        <dd v-else class="m-0 font-v2-mono text-11px text-v2-ink break-all" data-testid="v2-bot-direct-cwd-value">
          {{ activeTopic ? topicBotConfig?.customCwd || '系统默认隔离目录' : '系统默认隔离目录' }}
        </dd>

        <dt class="text-v2-muted">Agent 框架</dt>
        <dd class="m-0 text-v2-ink font-500 truncate" data-testid="v2-bot-direct-framework-value">
          {{ loadingNonOwnerMeta ? '加载中...' : displayFrameworkLabel }}
        </dd>

        <dt class="text-v2-muted">模型</dt>
        <dd class="m-0 font-v2-mono text-11px text-v2-ink truncate" data-testid="v2-bot-direct-model-value">
          {{ loadingNonOwnerMeta ? '加载中...' : displayModelLabel }}
        </dd>

        <dt class="text-v2-muted">思考强度</dt>
        <dd class="m-0" data-testid="v2-bot-direct-effort-value">
          <span
            v-if="displayEffortValue"
            class="px-6px py-1px rounded-4px bg-v2-active text-v2-ai-ink font-v2-mono text-11px font-500">
            {{ displayEffortValue }}
          </span>
          <span v-else class="text-12px text-v2-muted">默认</span>
        </dd>
      </dl>

      <div
        v-if="!ownedBot && nonOwnerMetaError"
        class="text-11px text-v2-muted"
        data-testid="v2-bot-direct-runtime-error">
        {{ nonOwnerMetaError }}
      </div>
    </section>

    <!-- B2 & C1：单行好友备注原地编辑原语（成功反馈统一收口顶部 5s Toast） -->
    <V2InlineFieldRow
      ref="remarkRowRef"
      label="好友备注"
      :model-value="room.remark ?? ''"
      empty-text="未设置"
      placeholder="留空保存即清空"
      :saving="savingRemark"
      :error="directRemarkError"
      edit-trigger-test-id="v2-direct-remark-edit"
      input-test-id="v2-direct-remark-input"
      save-test-id="v2-direct-remark-save"
      cancel-test-id="v2-direct-remark-cancel"
      error-test-id="v2-direct-remark-error"
      input-aria-label="私聊好友备注"
      @edit-start="directRemarkError = null"
      @save="saveDirectRemark" />

    <button
      type="button"
      class="self-start inline-flex items-center gap-6px px-10px py-6px rounded-8px border border-solid text-12px cursor-pointer transition-colors"
      :class="
        isPeerBlocked
          ? 'border-v2-border bg-v2-canvas text-v2-ink hover:border-v2-accent'
          : 'border-#fecaca bg-v2-canvas text-v2-danger hover:bg-#fef2f2'
      "
      data-testid="v2-direct-block-toggle"
      aria-label="拉黑或解除拉黑对方"
      @click="toggleBlockUser(room.peerUserId!)">
      <ShieldOff v-if="isPeerBlocked" :size="14" />
      <Shield v-else :size="14" />
      <span>{{ isPeerBlocked ? '取消拉黑' : '拉黑该用户' }}</span>
    </button>

    <!-- Bot 单聊子话题：4 项独立覆写配置弹窗（复用 V2GroupBotConfigModal，移动端接入 useMobileBackEntry） -->
    <V2GroupBotConfigModal
      v-if="ownedBot && activeTopic"
      :open="topicConfigModalOpen"
      :room-id="activeTopic.topicId"
      :scope-label="`私聊话题「# ${activeTopic.name}」`"
      :bot="ownedBot"
      :initial-config="topicBotConfig"
      :desktop-layout="desktopLayout"
      @close="topicConfigModalOpen = false"
      @saved="handleTopicBotConfigSaved" />
  </div>
</template>

<script setup lang="ts">
import { Bot, Copy, Cpu, Pencil, RefreshCw, Shield, ShieldOff } from 'lucide-vue-next'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useBotRuntimeCascade } from '@/components/useBotRuntimeCascade'
import V2GroupBotConfigModal from '@/components/V2GroupBotConfigModal.vue'
import V2InlineFieldRow from '@/components/V2InlineFieldRow.vue'
import { copyTextToClipboard } from '@/core/clipboard'
import { formatHostRpcError, formatRoomSettingsError } from '@/core/errorMessages'
import { makeBotRuntimeMetaKey, useV2BotAdminStore } from '@/core/stores/botAdmin'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2ContactsStore } from '@/core/stores/contacts'
import { useV2SessionStore } from '@/core/stores/session'
import {
  type BotDetail,
  isBotAccount,
  type RoomBotConfigItemDto,
  type UpdateRoomBotConfigResponseDto,
  type V2RoomView,
  type V2TopicSummary
} from '@/core/types'

const props = withDefaults(
  defineProps<{
    room: V2RoomView
    activeTopic?: V2TopicSummary | null
    desktopLayout?: boolean
  }>(),
  {
    activeTopic: null,
    desktopLayout: true
  }
)

const emit = defineEmits<(e: 'feedback', payload: { message: string; kind?: 'info' | 'error' } | null) => void>()

const sessionStore = useV2SessionStore()
const contactsStore = useV2ContactsStore()
const botAdminStore = useV2BotAdminStore()
const chatStore = useV2ChatStore()

const remarkRowRef = ref<InstanceType<typeof V2InlineFieldRow> | null>(null)
const savingRemark = ref(false)
const directRemarkError = ref<string | null>(null)

// Bot 配置相关状态
const editingMainGlobal = ref(false)
const topicConfigModalOpen = ref(false)
const topicBotConfig = ref<RoomBotConfigItemDto | null>(null)
const formFrameworkId = ref('')
const formModelId = ref('')
const formReasoningEffort = ref('')
const showMainFrameworkSwitchConfirm = ref(false)
const savingGlobal = ref(false)
const globalFormError = ref<string | null>(null)
let scopeGen = 0
let topicConfigLoadSeq = 0
let remarkSaveOpSeq = 0
let globalSaveOpSeq = 0
let isUnmounted = false

onBeforeUnmount(() => {
  isUnmounted = true
})

const isBotPeer = computed(
  () => isBotAccount(props.room.peerUser) || isBotAccount({ id: props.room.peerUserId ?? undefined })
)

const ownedBot = computed<BotDetail | null>(() => {
  if (!isBotPeer.value || !props.room.peerUserId) return null
  return botAdminStore.bots.find((b) => b.botId === props.room.peerUserId) ?? null
})

const ownedBotHost = computed(() => {
  if (!ownedBot.value) return null
  return botAdminStore.hosts.find((h) => h.hostId === ownedBot.value?.hostId) ?? null
})

const cascade = useBotRuntimeCascade({
  hostId: () => ownedBot.value?.hostId ?? null,
  frameworkId: formFrameworkId,
  modelId: formModelId,
  reasoningEffort: formReasoningEffort,
  effortOnModelChange: 'auto'
})

const runtimeMetaKey = computed(() => {
  if (!isBotPeer.value || !props.room.peerUserId) return null
  const scopeRoomId = props.activeTopic?.topicId ?? props.room.roomId
  return makeBotRuntimeMetaKey(props.room.peerUserId, scopeRoomId)
})

const nonOwnerRuntimeMeta = computed(() => {
  if (!runtimeMetaKey.value) return null
  return botAdminStore.botRuntimeMetaByKey[runtimeMetaKey.value] ?? null
})

const loadingNonOwnerMeta = computed(() => {
  if (!runtimeMetaKey.value || ownedBot.value) return false
  return Boolean(botAdminStore.loadingBotRuntimeByKey[runtimeMetaKey.value])
})

const nonOwnerMetaError = computed(() => {
  if (!runtimeMetaKey.value || ownedBot.value) return null
  return botAdminStore.botRuntimeErrorByKey[runtimeMetaKey.value] ?? null
})

const effectiveOwnerRuntime = computed(() => {
  const bot = ownedBot.value
  if (!bot) return null
  const t = props.activeTopic ? topicBotConfig.value : null
  const effectiveFw = t?.frameworkId ?? bot.frameworkId ?? null
  let effectiveModel: string | null
  let effectiveEffort: string | null
  if (t?.frameworkId) {
    effectiveModel = t.modelId ?? null
    effectiveEffort = t.reasoningEffort ?? null
  } else {
    effectiveModel = t?.modelId ?? bot.modelId ?? null
    effectiveEffort = t?.modelId ? (t.reasoningEffort ?? null) : (t?.reasoningEffort ?? bot.reasoningEffort ?? null)
  }
  return {
    frameworkId: effectiveFw,
    modelId: effectiveModel,
    reasoningEffort: effectiveEffort
  }
})

const displayFrameworkLabel = computed(() => {
  if (ownedBot.value) {
    return effectiveOwnerRuntime.value?.frameworkId || '未指定'
  }
  return nonOwnerRuntimeMeta.value?.frameworkId || '未指定'
})

const displayModelLabel = computed(() => {
  if (ownedBot.value) {
    return effectiveOwnerRuntime.value?.modelId || '框架默认'
  }
  return nonOwnerRuntimeMeta.value?.modelId || '框架默认'
})

const displayEffortValue = computed<string | null>(() => {
  if (ownedBot.value) {
    return effectiveOwnerRuntime.value?.reasoningEffort ?? null
  }
  return nonOwnerRuntimeMeta.value?.reasoningEffort ?? null
})

const isPeerBlocked = computed(() =>
  props.room.peerUserId ? contactsStore.isUserBlocked(props.room.peerUserId) : false
)

const directPeerDescription = computed<string | null>(() => {
  const fromPeer = props.room.peerUser?.description?.trim()
  if (fromPeer) return fromPeer
  if (props.room.peerUserId) {
    const fromCache = contactsStore.usersById[props.room.peerUserId]?.description?.trim()
    if (fromCache) return fromCache
  }
  return null
})

const loadTopicBotConfigIfNeeded = async () => {
  const seq = ++topicConfigLoadSeq
  topicBotConfig.value = null
  if (!ownedBot.value || !props.activeTopic || !props.activeTopic.joined) return
  const topicId = props.activeTopic.topicId
  const botId = ownedBot.value.botId
  try {
    const items = await chatStore.loadRoomBotConfigs(topicId)
    if (isUnmounted || seq !== topicConfigLoadSeq || props.activeTopic?.topicId !== topicId) return
    topicBotConfig.value = items.find((item) => item.botId === botId) ?? null
  } catch {
    // ignore transient load failures
  }
}

const loadNonOwnerRuntimeMetaIfNeeded = () => {
  if (!isBotPeer.value || !props.room.peerUserId || ownedBot.value || !sessionStore.isAuthenticated) return
  const scopeRoomId = props.activeTopic?.topicId ?? props.room.roomId
  void botAdminStore.loadBotRuntimeMeta(props.room.peerUserId, scopeRoomId).catch(() => {})
}

watch(
  [
    () => props.room.roomId,
    () => props.room.peerUserId,
    () => props.activeTopic?.topicId ?? null,
    () => ownedBot.value?.botId ?? null,
    () => sessionStore.sessionEpoch,
    () => sessionStore.currentAccount?.id ?? ''
  ],
  () => {
    scopeGen += 1
    topicConfigLoadSeq += 1
    remarkSaveOpSeq += 1
    globalSaveOpSeq += 1
    savingRemark.value = false
    directRemarkError.value = null
    remarkRowRef.value?.closeEdit(props.room.remark ?? '')
    editingMainGlobal.value = false
    topicConfigModalOpen.value = false
    topicBotConfig.value = null
    formFrameworkId.value = ''
    formModelId.value = ''
    formReasoningEffort.value = ''
    showMainFrameworkSwitchConfirm.value = false
    savingGlobal.value = false
    globalFormError.value = null
    if (isBotPeer.value && ownedBot.value) {
      void loadTopicBotConfigIfNeeded()
    } else if (isBotPeer.value && !ownedBot.value) {
      loadNonOwnerRuntimeMetaIfNeeded()
    }
  },
  { immediate: true }
)

const openBotConfigEditor = () => {
  if (!ownedBot.value) return
  if (props.activeTopic) {
    topicConfigModalOpen.value = true
    return
  }
  formFrameworkId.value = ownedBot.value.frameworkId ?? ''
  formModelId.value = ownedBot.value.modelId ?? ''
  formReasoningEffort.value = ownedBot.value.reasoningEffort ?? ''
  showMainFrameworkSwitchConfirm.value = false
  globalFormError.value = null
  editingMainGlobal.value = true
  cascade.ensureHostLoaded()
  cascade.ensureModelsLoaded(false)
}

const handleMainFrameworkChange = (nextFrameworkId: string) => {
  showMainFrameworkSwitchConfirm.value = false
  cascade.handleFrameworkChange(nextFrameworkId)
}

const normalizeOptional = (raw: string): string | null => {
  const trimmed = raw.trim()
  return trimmed.length > 0 ? trimmed : null
}

const requestSaveMainGlobal = async () => {
  if (!ownedBot.value || savingGlobal.value) return
  const nextFw = normalizeOptional(formFrameworkId.value)
  if (nextFw !== (ownedBot.value.frameworkId ?? null) && !showMainFrameworkSwitchConfirm.value) {
    showMainFrameworkSwitchConfirm.value = true
    return
  }
  await executeSaveMainGlobal()
}

const executeSaveMainGlobal = async () => {
  if (!ownedBot.value || savingGlobal.value) return
  const targetRoomId = props.room.roomId
  const targetBotId = ownedBot.value.botId
  const capturedScope = scopeGen
  const opSeq = ++globalSaveOpSeq
  savingGlobal.value = true
  globalFormError.value = null
  showMainFrameworkSwitchConfirm.value = false
  const isCurrent = () =>
    !isUnmounted &&
    capturedScope === scopeGen &&
    opSeq === globalSaveOpSeq &&
    props.room.roomId === targetRoomId &&
    ownedBot.value?.botId === targetBotId
  try {
    const nextFw = normalizeOptional(formFrameworkId.value)
    const nextModel = nextFw ? normalizeOptional(formModelId.value) : null
    const nextEffort =
      nextFw && cascade.availableEffortLevels.value.length > 0
        ? normalizeOptional(formReasoningEffort.value)
        : nextFw && formModelId.value === (ownedBot.value.modelId ?? '')
          ? normalizeOptional(formReasoningEffort.value)
          : null
    await botAdminStore.updateBot(targetBotId, {
      frameworkId: nextFw,
      modelId: nextModel,
      reasoningEffort: nextEffort
    })
    if (!isCurrent()) return
    editingMainGlobal.value = false
    emit('feedback', { message: 'Bot 全局默认配置已保存', kind: 'info' })
  } catch (error) {
    if (!isCurrent()) return
    const msg = formatHostRpcError(error)
    globalFormError.value = msg
    emit('feedback', { message: msg, kind: 'error' })
  } finally {
    if (isCurrent()) {
      savingGlobal.value = false
    }
  }
}

const handleTopicBotConfigSaved = (updated: UpdateRoomBotConfigResponseDto) => {
  const prev = topicBotConfig.value
  topicBotConfig.value = {
    botId: updated.botId,
    customCwd: updated.customCwd,
    frameworkId: updated.frameworkId,
    modelId: updated.modelId,
    reasoningEffort: updated.reasoningEffort,
    configGeneration: updated.configGeneration,
    workspaceGeneration: updated.workspaceGeneration,
    hasConversation: prev?.hasConversation ?? false,
    updatedAt: updated.updatedAt ?? null
  }
  emit('feedback', { message: '本话题 Bot 配置已保存', kind: 'info' })
}

const saveDirectRemark = async (draftValue: string) => {
  if (!props.room.peerUserId || savingRemark.value) return
  const targetRoomId = props.room.roomId
  const targetPeerUserId = props.room.peerUserId
  const capturedScope = scopeGen
  const opSeq = ++remarkSaveOpSeq
  savingRemark.value = true
  directRemarkError.value = null
  const isCurrent = () =>
    !isUnmounted &&
    capturedScope === scopeGen &&
    opSeq === remarkSaveOpSeq &&
    props.room.roomId === targetRoomId &&
    props.room.peerUserId === targetPeerUserId
  try {
    await contactsStore.updateRemark(targetPeerUserId, draftValue)
    if (!isCurrent()) return
    const msg = draftValue.trim() ? '好友备注已更新' : '好友备注已清空'
    remarkRowRef.value?.closeEdit(draftValue.trim())
    emit('feedback', { message: msg, kind: 'info' })
  } catch (error) {
    if (!isCurrent()) return
    const msg = formatRoomSettingsError(error)
    directRemarkError.value = msg
    emit('feedback', { message: msg, kind: 'error' })
  } finally {
    if (isCurrent()) {
      savingRemark.value = false
    }
  }
}

const toggleBlockUser = async (userId: string) => {
  const capturedScope = scopeGen
  const nextBlocked = !contactsStore.isUserBlocked(userId)
  try {
    await contactsStore.setBlocked(userId, nextBlocked)
    if (isUnmounted || capturedScope !== scopeGen) return
    emit('feedback', { message: nextBlocked ? '已拉黑该用户' : '已取消拉黑', kind: 'info' })
  } catch (error) {
    if (isUnmounted || capturedScope !== scopeGen) return
    emit('feedback', { message: formatRoomSettingsError(error), kind: 'error' })
  }
}

const copyPeerAccountId = async (accountId: string) => {
  const copied = await copyTextToClipboard(accountId)
  emit('feedback', {
    message: copied ? `账号 ID（${accountId}）已复制` : '复制失败，请手动选中复制',
    kind: copied ? 'info' : 'error'
  })
}
</script>
