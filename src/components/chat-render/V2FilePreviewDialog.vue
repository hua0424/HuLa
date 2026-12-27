<template>
  <Teleport to="body">
    <div
      v-if="attachment"
      class="v2-file-preview-backdrop"
      role="dialog"
      aria-modal="true"
      :aria-label="`预览文件 ${attachment.fileName}`"
      data-testid="v2-file-preview-dialog"
      @click.self="closeDialog">
      <div class="v2-file-preview-panel">
        <header class="v2-file-preview-header">
          <div class="v2-file-preview-title-group">
            <span class="v2-file-preview-badge" data-testid="v2-file-preview-badge">{{ policy.badge }}</span>
            <h3 class="v2-file-preview-title" data-testid="v2-file-preview-title">{{ attachment.fileName }}</h3>
            <span class="v2-file-preview-meta">{{ formatByteSize(attachment.byteSize) }}</span>
          </div>

          <div class="v2-file-preview-actions">
            <div
              v-if="hasSourceToggle && contentText !== null"
              class="v2-file-preview-tabs"
              role="tablist"
              aria-label="预览与源码切换">
              <button
                type="button"
                role="tab"
                class="v2-file-preview-tab-btn"
                :class="{ 'is-active': viewMode === 'preview' }"
                :aria-selected="viewMode === 'preview'"
                data-testid="v2-file-preview-tab-preview"
                @click="viewMode = 'preview'">
                预览
              </button>
              <button
                type="button"
                role="tab"
                class="v2-file-preview-tab-btn"
                :class="{ 'is-active': viewMode === 'source' }"
                :aria-selected="viewMode === 'source'"
                data-testid="v2-file-preview-tab-source"
                @click="viewMode = 'source'">
                源码
              </button>
            </div>

            <button
              v-if="contentText !== null"
              type="button"
              class="v2-file-preview-btn"
              data-testid="v2-file-preview-copy"
              aria-label="复制文件内容"
              @click="handleCopy">
              <Check v-if="copied" :size="14" class="v2-file-preview-copied" />
              <Copy v-else :size="14" />
              <span>{{ copied ? '已复制' : '复制' }}</span>
            </button>

            <button
              type="button"
              class="v2-file-preview-btn"
              data-testid="v2-file-preview-download"
              aria-label="下载文件"
              @click="emit('download', attachment)">
              <Download :size="14" />
              <span>下载 / 打开</span>
            </button>

            <button
              type="button"
              class="v2-file-preview-btn v2-file-preview-close"
              data-testid="v2-file-preview-close"
              aria-label="关闭文件预览"
              @click="closeDialog">
              <X :size="15" />
            </button>
          </div>
        </header>

        <div class="v2-file-preview-body">
          <div v-if="isOversized" class="v2-file-preview-state" data-testid="v2-file-preview-oversized">
            <p class="v2-file-preview-state-text">文件超过 2 MiB，不支持应用内预览，请下载后查看。</p>
            <button
              type="button"
              class="v2-file-preview-primary-btn"
              data-testid="v2-file-preview-oversized-download"
              @click="emit('download', attachment)">
              <Download :size="14" />
              <span>下载文件</span>
            </button>
          </div>

          <div v-else-if="loading" class="v2-file-preview-state" data-testid="v2-file-preview-loading">
            <p class="v2-file-preview-state-text">正在加载文件内容（仅内存读取，关闭即释放）...</p>
          </div>

          <div v-else-if="loadError" class="v2-file-preview-state" data-testid="v2-file-preview-error">
            <p class="v2-file-preview-error-text">{{ loadError.message }}</p>
            <div class="v2-file-preview-state-actions">
              <button
                v-if="loadError.retryable"
                type="button"
                class="v2-file-preview-btn"
                data-testid="v2-file-preview-retry"
                @click="loadContent">
                重试加载
              </button>
              <button type="button" class="v2-file-preview-btn" @click="emit('download', attachment)">
                下载 / 打开
              </button>
            </div>
          </div>

          <template v-else-if="contentText !== null">
            <!-- 1. Markdown 文件 -->
            <template v-if="policy.kind === 'markdown'">
              <div v-if="viewMode === 'preview'" class="v2-file-preview-md-wrap" data-testid="v2-file-preview-markdown">
                <V2MarkdownContent
                  :source="contentText"
                  :max-bytes="FILE_PREVIEW_MAX_BYTES"
                  @open-lightbox="emit('open-lightbox', $event)" />
              </div>
              <V2CodeBlock v-else :code="contentText" language="markdown" :default-expanded="true" />
            </template>

            <!-- 2. 静态 HTML 文件 -->
            <template v-else-if="policy.kind === 'html'">
              <V2StaticHtmlFrame
                v-if="viewMode === 'preview'"
                :html="contentText"
                :title="attachment.fileName"
                :height-px="520" />
              <V2CodeBlock v-else :code="contentText" language="html" :default-expanded="true" />
            </template>

            <!-- 3. CSV / TSV 文件（<= 1 MiB 表格，> 1 MiB 自动降级纯文本） -->
            <template v-else-if="policy.kind === 'csv'">
              <template v-if="csvFallbackToPlainText">
                <div class="v2-file-preview-notice" data-testid="v2-file-preview-csv-fallback">
                  CSV/TSV 文件超过 1 MiB，已自动降级为纯文本预览。
                </div>
                <V2CodeBlock :code="contentText" language="text" :default-expanded="true" />
              </template>
              <template v-else-if="viewMode === 'preview'">
                <div class="v2-file-preview-csv-wrap" data-testid="v2-file-preview-csv-table">
                  <table class="v2-csv-table">
                    <thead v-if="csvRows.length > 0">
                      <tr>
                        <th v-for="(cell, colIdx) in csvRows[0]" :key="colIdx">{{ cell }}</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr v-for="(row, rowIdx) in csvRows.slice(1)" :key="rowIdx">
                        <td v-for="(cell, colIdx) in row" :key="colIdx">{{ cell }}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </template>
              <V2CodeBlock v-else :code="contentText" :language="policy.language" :default-expanded="true" />
            </template>

            <!-- 4. 代码 / 脚本 / JSON / YAML / XML / SQL / Log / TXT -->
            <V2CodeBlock v-else :code="contentText" :language="policy.language" :default-expanded="true" />
          </template>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { Check, Copy, Download, X } from 'lucide-vue-next'
import Papa from 'papaparse'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  CSV_TABLE_PREVIEW_MAX_BYTES,
  FILE_PREVIEW_MAX_BYTES,
  resolveFilePreviewPolicy
} from '@/components/chat-render/filePreviewPolicy'
import type { LightboxItem } from '@/components/chat-render/lightboxTypes'
import V2CodeBlock from '@/components/chat-render/V2CodeBlock.vue'
import V2MarkdownContent from '@/components/chat-render/V2MarkdownContent.vue'
import V2StaticHtmlFrame from '@/components/chat-render/V2StaticHtmlFrame.vue'
import { copyTextToClipboard } from '@/core/clipboard'
import { getV2CoreContext } from '@/core/context'
import type { MixedAttachmentItem } from '@/core/messageBody'
import { SessionEpochStaleError, V2HttpError } from '@/platform/contracts/http'

const props = withDefaults(
  defineProps<{
    attachment: MixedAttachmentItem | null
    roomId: string | null
    suspendEscape?: boolean
  }>(),
  {
    suspendEscape: false
  }
)

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'download', att: MixedAttachmentItem): void
  (e: 'open-lightbox', item: LightboxItem): void
}>()

const loading = ref(false)
const contentText = ref<string | null>(null)
const loadError = ref<{ code: string; message: string; retryable: boolean } | null>(null)
const viewMode = ref<'preview' | 'source'>('preview')
const copied = ref(false)
let copiedTimer: ReturnType<typeof setTimeout> | null = null
let activeAbort: AbortController | null = null
let unsubEpochChange: (() => void) | null = null

const policy = computed(() =>
  props.attachment
    ? resolveFilePreviewPolicy(props.attachment.fileName, props.attachment.contentType)
    : resolveFilePreviewPolicy('', '')
)

const isOversized = computed(() => Boolean(props.attachment && props.attachment.byteSize > FILE_PREVIEW_MAX_BYTES))

const csvFallbackToPlainText = computed(() => {
  if (policy.value.kind !== 'csv' || !props.attachment) return false
  if (props.attachment.byteSize > CSV_TABLE_PREVIEW_MAX_BYTES) return true
  if (
    contentText.value !== null &&
    new TextEncoder().encode(contentText.value).byteLength > CSV_TABLE_PREVIEW_MAX_BYTES
  ) {
    return true
  }
  return false
})

const hasSourceToggle = computed(() => {
  if (policy.value.kind === 'markdown' || policy.value.kind === 'html') return true
  if (policy.value.kind === 'csv' && !csvFallbackToPlainText.value) return true
  return false
})

const csvRows = computed<string[][]>(() => {
  if (policy.value.kind !== 'csv' || csvFallbackToPlainText.value || contentText.value === null) {
    return []
  }
  const parsed = Papa.parse<string[]>(contentText.value, {
    header: false,
    skipEmptyLines: 'greedy',
    ...(policy.value.delimiterHint === '\t' ? { delimiter: '\t' } : { delimitersToGuess: [',', ';', '\t', '|'] })
  })
  return parsed.data.map((row) => (Array.isArray(row) ? row.map((cell) => String(cell ?? '')) : [String(row ?? '')]))
})

const formatByteSize = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`
}

const classifyPreviewError = (error: unknown): { code: string; message: string; retryable: boolean } => {
  if (error instanceof V2HttpError) {
    if (error.status === 410 || error.code === 'ATTACHMENT_EXPIRED') {
      return { code: 'ATTACHMENT_EXPIRED', message: '附件已过期，无法预览 (410)', retryable: false }
    }
    if (error.status === 404 || error.code === 'ATTACHMENT_NOT_FOUND') {
      return { code: 'ATTACHMENT_NOT_FOUND', message: '附件不存在或当前无权访问 (404)', retryable: false }
    }
    if (error.status === 503 || error.code === 'ATTACHMENT_UNAVAILABLE') {
      return { code: 'ATTACHMENT_UNAVAILABLE', message: '附件服务暂不可用，请稍后重试 (503)', retryable: true }
    }
    return { code: error.code, message: `${error.code}: ${error.message}`, retryable: true }
  }
  return {
    code: 'PREVIEW_LOAD_ERROR',
    message: error instanceof Error ? error.message : String(error),
    retryable: true
  }
}

const abortAndClearMemory = () => {
  if (activeAbort) {
    activeAbort.abort()
    activeAbort = null
  }
  loading.value = false
  contentText.value = null
  loadError.value = null
  viewMode.value = 'preview'
}

const closeDialog = () => {
  abortAndClearMemory()
  emit('close')
}

const loadContent = async () => {
  abortAndClearMemory()
  const att = props.attachment
  const roomId = props.roomId
  if (!att || !roomId) return
  // 前置拦截 > 2 MiB，绝不发起网络请求
  if (att.byteSize > FILE_PREVIEW_MAX_BYTES) return

  let ctx: ReturnType<typeof getV2CoreContext>
  try {
    ctx = getV2CoreContext()
  } catch {
    loadError.value = { code: 'NO_CONTEXT', message: '当前预览上下文不可用', retryable: false }
    return
  }

  const epoch = ctx.platform.sessionEpoch.current
  const ctrl = new AbortController()
  activeAbort = ctrl
  loading.value = true

  try {
    const text = await ctx.platform.file.readAttachmentText({
      attachmentId: att.attachmentId,
      roomId,
      fileName: att.fileName,
      contentType: att.contentType,
      expiresAt: att.expiresAt,
      sessionEpoch: epoch,
      signal: ctrl.signal
    })
    if (
      ctrl.signal.aborted ||
      activeAbort !== ctrl ||
      !ctx.platform.sessionEpoch.isCurrent(epoch) ||
      props.roomId !== roomId ||
      props.attachment?.attachmentId !== att.attachmentId
    ) {
      return
    }
    contentText.value = text
  } catch (error) {
    if (
      ctrl.signal.aborted ||
      activeAbort !== ctrl ||
      error instanceof SessionEpochStaleError ||
      (error instanceof Error && error.name === 'AbortError')
    ) {
      return
    }
    if (
      !ctx.platform.sessionEpoch.isCurrent(epoch) ||
      props.roomId !== roomId ||
      props.attachment?.attachmentId !== att.attachmentId
    ) {
      return
    }
    loadError.value = classifyPreviewError(error)
  } finally {
    if (activeAbort === ctrl) {
      loading.value = false
    }
  }
}

const handleCopy = async () => {
  if (contentText.value === null) return
  const ok = await copyTextToClipboard(contentText.value)
  if (!ok) return
  copied.value = true
  if (copiedTimer !== null) clearTimeout(copiedTimer)
  copiedTimer = setTimeout(() => {
    copied.value = false
    copiedTimer = null
  }, 1800)
}

const handleWindowKeydown = (event: KeyboardEvent) => {
  if (!props.attachment || props.suspendEscape) return
  if (event.key === 'Escape') {
    event.preventDefault()
    closeDialog()
  }
}

watch(
  () => [props.attachment?.attachmentId ?? null, props.roomId] as const,
  ([nextAttId, nextRoomId], prev) => {
    const [prevAttId, prevRoomId] = prev ?? [null, null]
    if (!nextAttId || !nextRoomId) {
      abortAndClearMemory()
      return
    }
    if (prevRoomId && nextRoomId !== prevRoomId) {
      closeDialog()
      return
    }
    if (nextAttId !== prevAttId || nextRoomId !== prevRoomId) {
      void loadContent()
    }
  },
  { immediate: true }
)

onMounted(() => {
  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', handleWindowKeydown)
  }
  try {
    const ctx = getV2CoreContext()
    unsubEpochChange = ctx.platform.sessionEpoch.onChange(() => {
      if (props.attachment) {
        closeDialog()
      } else {
        abortAndClearMemory()
      }
    })
  } catch {
    // 隔离单测无核心上下文时忽略
  }
})

onBeforeUnmount(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', handleWindowKeydown)
  }
  if (copiedTimer !== null) {
    clearTimeout(copiedTimer)
    copiedTimer = null
  }
  unsubEpochChange?.()
  unsubEpochChange = null
  abortAndClearMemory()
})
</script>

<style scoped>
.v2-file-preview-backdrop {
  position: fixed;
  inset: 0;
  z-index: 50;
  background: var(--v2-scrim, rgba(15, 23, 42, 0.35));
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
}

.v2-file-preview-panel {
  width: min(920px, 100%);
  max-height: 86vh;
  border-radius: var(--v2-radius-modal, 14px);
  border: 1px solid var(--v2-border-subtle, #e4e9f0);
  background: var(--v2-bg-canvas, #ffffff);
  box-shadow: var(--v2-shadow-float, 0 12px 32px rgba(15, 23, 42, 0.14));
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.v2-file-preview-header {
  padding: 12px 16px;
  border-bottom: 1px solid var(--v2-border-subtle, #e4e9f0);
  background: var(--v2-bg-sidebar, #f7f9fc);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.v2-file-preview-title-group {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1;
}

.v2-file-preview-badge {
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--v2-active-fill, #e8f0fe);
  color: var(--v2-ai-ink, #1d4ed8);
  font-family: var(--v2-font-mono, ui-monospace, SFMono-Regular, Consolas, Menlo, monospace);
  font-size: 11px;
  font-weight: 600;
  flex-shrink: 0;
}

.v2-file-preview-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--v2-text-primary, #18181b);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.v2-file-preview-meta {
  font-family: var(--v2-font-mono, ui-monospace, SFMono-Regular, Consolas, Menlo, monospace);
  font-size: 11px;
  color: var(--v2-text-secondary, #64748b);
  flex-shrink: 0;
}

.v2-file-preview-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.v2-file-preview-tabs {
  display: inline-flex;
  border: 1px solid var(--v2-border-subtle, #e4e9f0);
  border-radius: 6px;
  background: var(--v2-bg-canvas, #ffffff);
  overflow: hidden;
}

.v2-file-preview-tab-btn {
  padding: 4px 10px;
  border: 0;
  background: transparent;
  color: var(--v2-text-secondary, #64748b);
  font-size: 12px;
  cursor: pointer;
}

.v2-file-preview-tab-btn.is-active {
  background: var(--v2-active-fill, #e8f0fe);
  color: var(--v2-ai-ink, #1d4ed8);
  font-weight: 600;
}

.v2-file-preview-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 5px 10px;
  border-radius: 6px;
  border: 1px solid var(--v2-border-subtle, #e4e9f0);
  background: var(--v2-bg-canvas, #ffffff);
  color: var(--v2-text-primary, #18181b);
  font-size: 12px;
  cursor: pointer;
}

.v2-file-preview-btn:hover {
  border-color: var(--v2-accent, #2563eb);
  color: var(--v2-accent, #2563eb);
}

.v2-file-preview-close {
  padding: 5px 7px;
}

.v2-file-preview-copied {
  color: var(--v2-status-online, #10b981);
}

.v2-file-preview-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 16px;
  background: var(--v2-bg-canvas, #ffffff);
}

.v2-file-preview-state {
  min-height: 180px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  text-align: center;
}

.v2-file-preview-state-text {
  margin: 0;
  font-size: 13px;
  color: var(--v2-text-secondary, #64748b);
}

.v2-file-preview-error-text {
  margin: 0;
  font-size: 13px;
  color: var(--v2-status-danger, #dc2626);
}

.v2-file-preview-state-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.v2-file-preview-primary-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 7px 14px;
  border-radius: 8px;
  border: 0;
  background: var(--v2-accent, #2563eb);
  color: #ffffff;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

.v2-file-preview-md-wrap {
  max-width: 78ch;
  margin: 0 auto;
}

.v2-file-preview-notice {
  margin-bottom: 10px;
  padding: 8px 12px;
  border-radius: 6px;
  background: var(--v2-status-warn-bg, #fffbeb);
  border: 1px solid var(--v2-status-warn-border, #fcd34d);
  color: var(--v2-status-warn, #d97706);
  font-size: 12px;
}

.v2-file-preview-csv-wrap {
  width: 100%;
  overflow: auto;
  border: 1px solid var(--v2-border-subtle, #e4e9f0);
  border-radius: 8px;
}

.v2-csv-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
  color: var(--v2-text-primary, #18181b);
}

.v2-csv-table th,
.v2-csv-table td {
  padding: 6px 10px;
  border-bottom: 1px solid var(--v2-border-subtle, #e4e9f0);
  border-right: 1px solid var(--v2-border-subtle, #e4e9f0);
  text-align: left;
  white-space: pre-wrap;
  vertical-align: top;
}

.v2-csv-table th:last-child,
.v2-csv-table td:last-child {
  border-right: 0;
}

.v2-csv-table tr:last-child td {
  border-bottom: 0;
}

.v2-csv-table th {
  background: var(--v2-bg-sidebar, #f7f9fc);
  font-weight: 600;
  position: sticky;
  top: 0;
}
</style>
