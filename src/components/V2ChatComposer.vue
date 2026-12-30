<template>
  <footer
    class="bg-v2-canvas shrink-0 flex flex-col gap-8px"
    :class="desktopLayout ? 'px-20px pb-16px pt-8px' : 'px-10px pb-10px pt-6px'"
    :style="{
      paddingBottom: desktopLayout ? 'max(16px, env(safe-area-inset-bottom))' : 'max(10px, env(safe-area-inset-bottom))'
    }"
    data-testid="v2-chat-composer">
    <!-- 群/房间活跃任务忙碌提示（映射为 #F5F9FF 状态条，公开投影严禁暴露 runId / deliveryId） -->
    <div
      v-if="visibleBusyRuns.length > 0"
      class="flex items-center gap-8px px-12px py-7px rounded-8px bg-v2-ai-bg border border-solid border-v2-ai-border border-l-3px border-l-v2-ai-bar text-v2-ai-ink text-12px"
      data-testid="v2-room-busy-banner">
      <Bot :size="14" class="shrink-0" />
      <span class="font-500">{{ busySummaryText }} 处理中…</span>
    </div>

    <!-- 在途上传进度与取消 -->
    <div
      v-for="up in roomUploads"
      :key="up.uploadId"
      class="flex items-center justify-between gap-8px px-12px py-6px rounded-8px bg-v2-ai-bg border border-solid border-v2-ai-border text-v2-ai-ink text-12px"
      :data-testid="`v2-upload-progress-${up.uploadId}`">
      <span class="truncate">
        正在上传 {{ up.fileName }} ({{ up.total > 0 ? Math.min(100, Math.round((up.loaded / up.total) * 100)) : 0 }}%)
      </span>
      <button
        type="button"
        class="px-8px py-2px rounded-6px border border-solid border-v2-accent bg-v2-canvas text-v2-accent text-11px cursor-pointer shrink-0"
        :data-testid="`v2-upload-cancel-${up.uploadId}`"
        aria-label="取消上传"
        @click="$emit('cancel-upload', up.uploadId)">
        取消
      </button>
    </div>

    <!-- 待引用消息预览条 -->
    <div
      v-if="activeReplyTarget && !isBotDirectOff"
      class="flex items-center justify-between gap-8px px-12px py-6px rounded-8px bg-v2-sidebar border border-solid border-v2-border text-12px text-v2-muted"
      data-testid="v2-composer-reply-bar">
      <span class="truncate">
        回复 {{ resolveSenderLabel(activeReplyTarget.senderId) }}: {{ activeReplyTarget.text }}
      </span>
      <button
        type="button"
        class="px-8px py-2px rounded-6px border border-solid border-v2-border bg-v2-canvas text-11px text-v2-muted hover:text-v2-ink cursor-pointer shrink-0"
        data-testid="v2-composer-reply-clear"
        aria-label="取消引用回复"
        @click="$emit('clear-reply')">
        取消
      </button>
    </div>

    <!-- 群 @mentions 已选列表与选择器 -->
    <div v-if="selectedMentions.length > 0" class="flex flex-wrap gap-6px" data-testid="v2-selected-mentions">
      <span
        v-for="uid in selectedMentions"
        :key="uid"
        class="inline-flex items-center gap-4px px-8px py-2px rounded-full bg-v2-active text-v2-ai-ink text-12px font-500"
        :data-testid="`v2-mention-chip-${uid}`">
        @{{ resolveSenderLabel(uid) }}
        <button
          type="button"
          class="border-0 bg-transparent text-v2-ai-ink cursor-pointer p-0 inline-flex items-center"
          aria-label="移除提及成员"
          @click="removeMention(uid)">
          <X :size="12" />
        </button>
      </span>
    </div>

    <div
      v-if="showMentionPicker && isGroupScopedRoom(room)"
      class="flex flex-wrap gap-6px p-8px rounded-8px bg-v2-sidebar border border-solid border-v2-border"
      data-testid="v2-mention-picker">
      <span v-if="mentionableMembers.length === 0" class="text-12px text-v2-muted">暂无可 @ 的群成员</span>
      <button
        v-for="member in mentionableMembers"
        :key="member.userId"
        type="button"
        class="px-8px py-4px rounded-6px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-ink hover:border-v2-accent hover:text-v2-accent cursor-pointer transition-colors"
        :data-testid="`v2-mention-option-${member.userId}`"
        @click="addMention(member.userId)">
        @{{ resolveRoomDisplayName(member.nicknameInRoom, member.user.displayName) }}
      </button>
    </div>

    <div
      v-if="localError || sendError"
      class="flex items-center gap-6px text-12px text-v2-danger"
      data-testid="v2-chat-send-error">
      <AlertCircle :size="14" class="shrink-0" />
      <span>{{ localError || sendError }}</span>
    </div>

    <div
      v-if="cancelError"
      class="flex items-center gap-6px text-12px text-v2-danger"
      data-testid="v2-bot-cancel-error">
      <AlertCircle :size="14" class="shrink-0" />
      <span>{{ cancelError }}</span>
    </div>

    <div
      v-if="isBotDirectOff"
      class="px-12px py-8px rounded-8px bg-v2-warn-bg text-v2-warn text-12px border border-solid border-v2-warn-border"
      data-testid="v2-bot-policy-banner">
      当前策略已暂停向 Bot 发送新消息，仍可查看历史消息与既有附件。
    </div>

    <div
      v-else-if="muteBlocked"
      class="px-12px py-8px rounded-8px bg-v2-warn-bg text-v2-warn text-12px border border-solid border-v2-warn-border"
      data-testid="v2-chat-mute-banner">
      {{ muteBannerText }}
    </div>

    <!-- 本地待发附件暂存队列（点击发送时才执行 presign -> OSS PUT -> POST /messages，绝不进 IDB Outbox） -->
    <div
      v-if="stagedFiles.length > 0 && !isBotDirectOff"
      class="flex flex-col gap-6px px-10px py-8px rounded-8px bg-v2-sidebar border border-solid border-v2-border"
      data-testid="v2-composer-staged-files">
      <div class="flex items-center justify-between gap-8px text-11px text-v2-muted">
        <span>待发送附件 ({{ stagedFiles.length }}/{{ MAX_ATTACHMENTS_PER_MESSAGE }})</span>
        <div class="flex items-center gap-6px">
          <button
            v-if="stagingFailed && !sending"
            type="button"
            class="px-8px py-2px rounded-6px border border-solid border-v2-danger bg-v2-canvas text-v2-danger text-11px cursor-pointer"
            data-testid="v2-staged-retry"
            aria-label="重试发送待传附件"
            @click="submitDraft">
            重试发送
          </button>
          <button
            type="button"
            class="px-8px py-2px rounded-6px border border-solid border-v2-border bg-v2-canvas text-v2-muted hover:text-v2-ink text-11px cursor-pointer disabled:opacity-45"
            data-testid="v2-staged-clear"
            aria-label="清空待发送附件"
            :disabled="sending"
            @click="clearStagedFiles">
            清空
          </button>
        </div>
      </div>
      <div class="flex flex-wrap gap-6px">
        <div
          v-for="file in stagedFiles"
          :key="file.id"
          class="inline-flex items-center gap-6px px-8px py-4px rounded-6px bg-v2-canvas border border-solid border-v2-border text-12px text-v2-ink max-w-220px"
          :data-testid="`v2-staged-file-${file.id}`">
          <img
            v-if="stagedPreviewUrls[file.id]"
            :src="stagedPreviewUrls[file.id]"
            :alt="file.name"
            class="w-24px h-24px rounded-4px object-cover shrink-0 border border-solid border-v2-border"
            :data-testid="`v2-staged-preview-${file.id}`" />
          <ImageIcon v-else-if="isSupportedImageMime(file.mimeType)" :size="13" class="text-v2-accent shrink-0" />
          <FileText v-else :size="13" class="text-v2-muted shrink-0" />
          <span class="truncate">{{ file.name }}</span>
          <span class="text-11px text-v2-muted font-v2-mono shrink-0">{{ formatByteSize(file.byteSize) }}</span>
          <button
            type="button"
            class="border-0 bg-transparent text-v2-muted hover:text-v2-danger cursor-pointer p-0 inline-flex items-center disabled:opacity-45"
            :data-testid="`v2-staged-file-remove-${file.id}`"
            aria-label="移除待发送附件"
            :disabled="sending"
            @click="removeStagedFile(file.id)">
            <X :size="12" />
          </button>
        </div>
      </div>
    </div>

    <!-- 统一圆角输入框卡片（12px 圆角，#FFFFFF，1px #E4E9F0，聚焦 #2563EB + 柔光环） -->
    <div
      v-if="!isBotDirectOff"
      class="v2-composer-box rounded-12px border border-solid border-v2-border bg-v2-canvas transition-all"
      :class="muteBlocked ? 'opacity-70' : ''">
      <textarea
        ref="composerInputRef"
        v-model="draft"
        rows="2"
        class="w-full px-14px pt-12px pb-4px bg-transparent border-0 resize-none text-14px leading-normal text-v2-ink placeholder:text-v2-muted box-border outline-none disabled:cursor-not-allowed"
        :placeholder="composerPlaceholder"
        :enterkeyhint="desktopLayout ? 'send' : 'enter'"
        :disabled="muteBlocked || sending"
        data-testid="v2-composer-input"
        aria-label="消息输入框"
        @compositionstart="imeGuard.onCompositionStart()"
        @compositionend="imeGuard.onCompositionEnd()"
        @keydown="handleKeydown"
        @paste="handlePasteFiles" />
      <div class="flex items-center justify-between px-10px pb-10px pt-4px">
        <!-- 左侧简洁图标工具栏（仅保留附件、图片、@提及；严禁 `/` 斜杠占位按钮） -->
        <div class="flex items-center gap-4px">
          <button
            v-if="canShowAttachmentButtons"
            type="button"
            class="w-32px h-32px rounded-8px border-0 bg-transparent text-v2-muted hover:bg-v2-sidebar hover:text-v2-ink flex items-center justify-center cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
            data-testid="v2-composer-pick-file"
            aria-label="发送文件"
            title="添加文件（最多 5 个）"
            :disabled="muteBlocked || sending"
            @click="pickAndStage('file')">
            <Paperclip :size="16" />
          </button>
          <button
            v-if="canShowAttachmentButtons"
            type="button"
            class="w-32px h-32px rounded-8px border-0 bg-transparent text-v2-muted hover:bg-v2-sidebar hover:text-v2-ink flex items-center justify-center cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
            data-testid="v2-composer-pick-image"
            aria-label="发送图片"
            title="添加图片（最多 5 个）"
            :disabled="muteBlocked || sending"
            @click="pickAndStage('image')">
            <ImageIcon :size="16" />
          </button>
          <button
            v-if="isGroupScopedRoom(room)"
            type="button"
            class="w-32px h-32px rounded-8px border-0 bg-transparent text-v2-muted hover:bg-v2-sidebar hover:text-v2-ink flex items-center justify-center cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
            data-testid="v2-mention-toggle"
            aria-label="选择群成员提及"
            title="提及群成员"
            :disabled="muteBlocked || sending"
            @click="showMentionPicker = !showMentionPicker">
            <AtSign :size="16" />
          </button>
        </div>

        <!-- 右侧主发送按钮 -->
        <button
          type="button"
          class="inline-flex items-center gap-6px px-14px py-6px rounded-8px bg-v2-accent hover:bg-v2-accent-hover text-white border-0 text-13px font-600 cursor-pointer shrink-0 disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
          data-testid="v2-composer-send"
          aria-label="发送消息"
          :disabled="muteBlocked || sending || (!draft.trim() && stagedFiles.length === 0)"
          @click="submitDraft">
          <span>{{ sending ? '发送中...' : '发送' }}</span>
          <Send :size="14" />
        </button>
      </div>
    </div>
  </footer>
</template>

<script setup lang="ts">
import { AlertCircle, AtSign, Bot, FileText, Image as ImageIcon, Paperclip, Send, X } from 'lucide-vue-next'
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ensurePermissionOnGesture } from '@/core/botTerminalNotifier'
import { getV2CoreContext } from '@/core/context'
import { formatChatSendError } from '@/core/errorMessages'
import { createImeComposerGuard } from '@/core/ime'
import { isSupportedImageMime, MAX_ATTACHMENTS_PER_MESSAGE, validateHumanTextLimit } from '@/core/messageBody'
import { isGroupScopedRoom } from '@/core/roomScope'
import type { V2RoomBusyEntry } from '@/core/stores/bot'
import type { V2InFlightUpload } from '@/core/stores/chat'
import {
  normalizeMentions,
  type RoomMemberDto,
  resolveRoomDisplayName,
  type V2RoomView,
  type V2TimelineItem
} from '@/core/types'
import { MAX_ATTACHMENT_BYTES, type PickedFile } from '@/platform/contracts/file'
import { extractClipboardFiles, filesToPickedFiles } from '@/platform/shared/fileUtils'

const props = withDefaults(
  defineProps<{
    room: V2RoomView
    desktopLayout?: boolean
    sendError?: string | null
    sending?: boolean
    cancelError?: string | null
    visibleBusyRuns: V2RoomBusyEntry[]
    busySummaryText: string
    roomUploads: V2InFlightUpload[]
    activeReplyTarget: V2TimelineItem | null
    mentionableMembers: RoomMemberDto[]
    blockedSet: ReadonlySet<string>
    isDirectBotRoom: boolean
    isBotDirectOff: boolean
    muteBlocked: boolean
    muteBannerText: string
    canShowAttachmentButtons: boolean
    canUploadAttachment: boolean
    composerPlaceholder: string
    resolveSenderLabel: (userId: string) => string
    isPositiveBotUser: (userId: string | null | undefined) => boolean
  }>(),
  {
    desktopLayout: true
  }
)

const emit = defineEmits<{
  (e: 'send', text: string, meta?: { inReplyTo?: string | null; mentions?: string[] }): void
  (
    e: 'send-composed',
    payload: {
      text: string
      files: PickedFile[]
      inReplyTo?: string | null
      mentions?: string[]
      onUploadsReady?: () => void
      onSuccess?: () => void
      onError?: (message: string) => void
    }
  ): void
  (e: 'cancel-upload', uploadId: string): void
  (e: 'clear-reply'): void
}>()

const draft = ref('')
const stagedFiles = ref<PickedFile[]>([])
const stagedPreviewUrls = ref<Record<string, string>>({})
const stagingFailed = ref(false)
const localError = ref<string | null>(null)
const showMentionPicker = ref(false)
const selectedMentions = ref<string[]>([])
const composerInputRef = ref<HTMLTextAreaElement | null>(null)
const imeGuard = createImeComposerGuard()
let isUnmounted = false
let unsubSessionEpoch: (() => void) | null = null

const createStagedPreviews = (incoming: PickedFile[]) => {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return
  let next: Record<string, string> | null = null
  for (const file of incoming) {
    if (!file.webFile || !isSupportedImageMime(file.mimeType)) continue
    try {
      const url = URL.createObjectURL(file.webFile)
      if (!next) {
        next = { ...stagedPreviewUrls.value }
      }
      next[file.id] = url
    } catch {
      // 忽略当前环境不支持 ObjectURL 的异常
    }
  }
  if (next) {
    stagedPreviewUrls.value = next
  }
}

const revokeStagedPreview = (id: string) => {
  const url = stagedPreviewUrls.value[id]
  if (!url) return
  if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    try {
      URL.revokeObjectURL(url)
    } catch {
      // ignore
    }
  }
  const next = { ...stagedPreviewUrls.value }
  delete next[id]
  stagedPreviewUrls.value = next
}

const revokeAllStagedPreviews = () => {
  const urls = Object.values(stagedPreviewUrls.value)
  if (urls.length === 0) return
  stagedPreviewUrls.value = {}
  if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    for (const url of urls) {
      try {
        URL.revokeObjectURL(url)
      } catch {
        // ignore
      }
    }
  }
}

const resetForRoom = () => {
  draft.value = ''
  revokeAllStagedPreviews()
  stagedFiles.value = []
  stagingFailed.value = false
  localError.value = null
  selectedMentions.value = []
  showMentionPicker.value = false
}

onMounted(() => {
  try {
    unsubSessionEpoch = getV2CoreContext().platform.sessionEpoch.onChange(() => {
      resetForRoom()
    })
  } catch {
    // 独立组件单测未绑定 core context 时忽略
  }
})

onBeforeUnmount(() => {
  isUnmounted = true
  unsubSessionEpoch?.()
  unsubSessionEpoch = null
  revokeAllStagedPreviews()
})

watch(
  () => props.room.roomId,
  (nextRoomId, prevRoomId) => {
    if (nextRoomId !== prevRoomId) {
      resetForRoom()
    }
  }
)

watch(
  () => props.sendError,
  (nextError) => {
    if (nextError) {
      localError.value = null
    }
  }
)

watch(
  () => props.blockedSet,
  (nextBlocked) => {
    if (selectedMentions.value.some((uid) => nextBlocked.has(uid))) {
      selectedMentions.value = selectedMentions.value.filter((uid) => !nextBlocked.has(uid))
    }
  }
)

const addMention = (userId: string) => {
  selectedMentions.value = normalizeMentions([...selectedMentions.value, userId])
  showMentionPicker.value = false
}

const removeMention = (userId: string) => {
  selectedMentions.value = selectedMentions.value.filter((id) => id !== userId)
}

const formatByteSize = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`
}

const getDirectAttachmentBlockedError = (): string => {
  if (props.muteBlocked) {
    return props.muteBannerText
  }
  return props.isBotDirectOff
    ? '当前策略已暂停向 Bot 发送消息或附件（BOT_POLICY_DENIED）'
    : '当前策略仅支持向 Bot 发送文本消息，暂不支持上传图片或文件（BOT_POLICY_DENIED）'
}

const maybeRequestBotNotifyPermission = (mentions?: string[]) => {
  if (props.isDirectBotRoom) {
    ensurePermissionOnGesture()
    return
  }
  if (
    isGroupScopedRoom(props.room) &&
    Array.isArray(mentions) &&
    mentions.some((uid) => props.isPositiveBotUser(uid))
  ) {
    ensurePermissionOnGesture()
  }
}

const stagePickedFiles = (incoming: PickedFile[]): boolean => {
  if (incoming.length === 0) return false
  // #624：单次多选/拖入/粘贴或累加超过 5 个附件时，整批拒绝（绝不静默截断前 5 个）
  if (
    incoming.length > MAX_ATTACHMENTS_PER_MESSAGE ||
    stagedFiles.value.length + incoming.length > MAX_ATTACHMENTS_PER_MESSAGE
  ) {
    localError.value = `单条消息最多 ${MAX_ATTACHMENTS_PER_MESSAGE} 个附件`
    return false
  }
  stagedFiles.value = [...stagedFiles.value, ...incoming]
  createStagedPreviews(incoming)
  stagingFailed.value = false
  localError.value = null
  return true
}

const removeStagedFile = (id: string) => {
  if (props.sending) return
  revokeStagedPreview(id)
  stagedFiles.value = stagedFiles.value.filter((f) => f.id !== id)
  if (stagedFiles.value.length === 0) {
    stagingFailed.value = false
    localError.value = null
  }
}

const clearStagedFiles = () => {
  if (props.sending) return
  revokeAllStagedPreviews()
  stagedFiles.value = []
  stagingFailed.value = false
  localError.value = null
}

const pickAndStage = async (accept: 'image' | 'file') => {
  if (props.sending) return
  if (!props.canUploadAttachment) {
    localError.value = getDirectAttachmentBlockedError()
    return
  }
  const targetRoomId = props.room.roomId
  localError.value = null
  try {
    const ctx = getV2CoreContext()
    const files = await ctx.platform.file.pickFiles({
      accept,
      multiple: true,
      maxBytes: MAX_ATTACHMENT_BYTES
    })
    if (props.room.roomId !== targetRoomId || !props.canUploadAttachment || props.sending) {
      return
    }
    stagePickedFiles(files)
  } catch (error) {
    if (props.room.roomId !== targetRoomId) return
    localError.value = formatChatSendError(error)
  }
}

const stageWebFiles = (files: FileList | File[]) => {
  if (props.sending || files.length === 0) return
  if (!props.canUploadAttachment) {
    localError.value = getDirectAttachmentBlockedError()
    return
  }
  localError.value = null
  const rawList = Array.from(files)
  if (
    rawList.length > MAX_ATTACHMENTS_PER_MESSAGE ||
    stagedFiles.value.length + rawList.length > MAX_ATTACHMENTS_PER_MESSAGE
  ) {
    localError.value = `单条消息最多 ${MAX_ATTACHMENTS_PER_MESSAGE} 个附件`
    return
  }
  try {
    const picked = filesToPickedFiles(rawList, MAX_ATTACHMENT_BYTES)
    stagePickedFiles(picked)
  } catch (error) {
    localError.value = formatChatSendError(error)
  }
}

const stageNativePaths = async (paths: string[]) => {
  if (isUnmounted || props.sending || paths.length === 0) return
  if (!props.canUploadAttachment) return
  const targetRoomId = props.room.roomId
  localError.value = null
  if (
    paths.length > MAX_ATTACHMENTS_PER_MESSAGE ||
    stagedFiles.value.length + paths.length > MAX_ATTACHMENTS_PER_MESSAGE
  ) {
    localError.value = `单条消息最多 ${MAX_ATTACHMENTS_PER_MESSAGE} 个附件`
    return
  }
  try {
    const ctx = getV2CoreContext()
    if (typeof ctx.platform.file.resolveNativePaths !== 'function') {
      return
    }
    const picked = await ctx.platform.file.resolveNativePaths(paths, { maxBytes: MAX_ATTACHMENT_BYTES })
    if (isUnmounted || props.room.roomId !== targetRoomId || !props.canUploadAttachment || props.sending) {
      return
    }
    stagePickedFiles(picked)
  } catch (error) {
    if (isUnmounted || props.room.roomId !== targetRoomId || !props.canUploadAttachment) return
    localError.value = formatChatSendError(error)
  }
}

const handlePasteFiles = (event: ClipboardEvent) => {
  const files = extractClipboardFiles(event.clipboardData)
  if (files.length === 0) return
  event.preventDefault()
  stageWebFiles(files)
}

const submitDraft = () => {
  if (props.isBotDirectOff || props.muteBlocked || props.sending) return
  const text = draft.value
  const hasNonBlankText = text.trim().length > 0
  const hasFiles = stagedFiles.value.length > 0
  if (!hasNonBlankText && !hasFiles) return

  if (hasNonBlankText) {
    const limitCheck = validateHumanTextLimit(text)
    if (!limitCheck.ok) {
      localError.value = limitCheck.message
      return
    }
  }

  const inReplyTo = props.activeReplyTarget?.messageId ?? undefined
  // 私聊免 @ 直发即触发；仅群聊与群话题携带显式 mentions
  const mentions = isGroupScopedRoom(props.room) ? normalizeMentions(selectedMentions.value) : []
  maybeRequestBotNotifyPermission(mentions)
  localError.value = null

  if (!hasFiles) {
    draft.value = ''
    selectedMentions.value = []
    showMentionPicker.value = false
    emit('clear-reply')

    if (inReplyTo || mentions.length > 0) {
      emit('send', text, {
        ...(inReplyTo ? { inReplyTo } : {}),
        ...(mentions.length > 0 ? { mentions } : {})
      })
    } else {
      emit('send', text)
    }
    return
  }

  // 含暂存附件：Phase A（presign -> PUT）停留在输入区，全部上传完成移交轻量 Outbox（Phase B）时立即清空输入区；
  // 切房保护：回调严格核对 targetRoomId，绝不污染新切换房间的草稿、暂存队列或错误提示
  const targetRoomId = props.room.roomId
  let handedOffToOutbox = false
  const resetComposerForTargetRoom = () => {
    draft.value = ''
    revokeAllStagedPreviews()
    stagedFiles.value = []
    stagingFailed.value = false
    localError.value = null
    selectedMentions.value = []
    showMentionPicker.value = false
    emit('clear-reply')
  }
  stagingFailed.value = false
  emit('send-composed', {
    text,
    files: [...stagedFiles.value],
    ...(inReplyTo ? { inReplyTo } : {}),
    ...(mentions.length > 0 ? { mentions } : {}),
    onUploadsReady: () => {
      handedOffToOutbox = true
      if (props.room.roomId !== targetRoomId) return
      resetComposerForTargetRoom()
    },
    onSuccess: () => {
      if (props.room.roomId !== targetRoomId) return
      if (!handedOffToOutbox) {
        resetComposerForTargetRoom()
      }
    },
    onError: (message: string) => {
      if (props.room.roomId !== targetRoomId) return
      if (!handedOffToOutbox) {
        stagingFailed.value = true
      }
      if (message) {
        localError.value = message
      }
    }
  })
}

const handleKeydown = (event: KeyboardEvent) => {
  if (!props.desktopLayout) return
  if (!imeGuard.shouldSubmitOnKeydown(event)) {
    return
  }
  event.preventDefault()
  submitDraft()
}

const focus = () => {
  void nextTick(() => {
    composerInputRef.value?.focus()
  })
}

defineExpose({
  focus,
  addMention,
  stageWebFiles,
  stageNativePaths,
  resetForRoom
})
</script>
