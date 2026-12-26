<template>
  <div class="v2-message-body flex flex-col gap-6px" data-testid="v2-message-body">
    <!-- 1. 正文在上（仅非空白正文渲染；纯空白文本 + 附件绝不渲染空段落） -->
    <template v-if="hasVisibleText">
      <div
        v-if="isBot"
        class="v2-bot-markdown text-14px text-v2-ink whitespace-normal break-words"
        :data-testid="`v2-msg-bot-markdown-${messageTestKey}`">
        <template v-for="(seg, segIdx) in botMarkdownSegments" :key="`${item.key}-seg-${segIdx}`">
          <div
            v-if="seg.type === 'code'"
            class="my-10px rounded-8px border border-solid border-v2-border bg-v2-code overflow-hidden">
            <div
              class="flex items-center justify-between px-12px py-6px border-b border-solid border-v2-border bg-v2-rail">
              <span class="font-v2-mono text-12px text-v2-muted">{{ seg.lang || 'code' }}</span>
              <button
                type="button"
                class="inline-flex items-center gap-4px px-8px py-2px rounded-6px bg-v2-canvas border border-solid border-v2-border text-11px text-v2-muted hover:text-v2-accent hover:border-v2-accent cursor-pointer transition-colors"
                :data-testid="`v2-code-copy-${messageTestKey}-${segIdx}`"
                @click="$emit('copy-text', `code:${item.key}:${segIdx}`, seg.code)">
                <Check v-if="copiedKey === `code:${item.key}:${segIdx}`" :size="13" class="text-v2-online" />
                <Copy v-else :size="13" />
                <span>{{ copiedKey === `code:${item.key}:${segIdx}` ? '已复制' : '复制' }}</span>
              </button>
            </div>
            <pre
              class="v2-md-pre m-0"><code :class="seg.lang ? `language-${seg.lang}` : undefined">{{ seg.code }}</code></pre>
          </div>
          <div v-else class="max-w-72ch" v-html="seg.html" />
        </template>
      </div>
      <div
        v-else
        class="text-14px leading-normal text-v2-ink whitespace-pre-wrap break-words"
        :data-testid="`v2-msg-text-${messageTestKey}`">
        {{ normalized.text }}
      </div>
    </template>

    <!-- 1b. Bot FULL_TEXT .md 原地展开/下载紧凑操作条（严禁弹窗/抽屉，>2 MiB 拦截直链下载） -->
    <div
      v-if="fullTextAttachment"
      class="flex flex-col gap-6px mt-2px pt-6px border-t border-solid border-v2-ai-border/70"
      :data-testid="`v2-fulltext-bar-${fullTextAttachment.attachmentId}`">
      <div class="flex items-center gap-8px flex-wrap">
        <span
          v-if="isFullTextOversized"
          class="text-12px text-v2-muted"
          :data-testid="`v2-fulltext-oversized-${fullTextAttachment.attachmentId}`">
          正文超过 2 MiB，请下载 .md 查看
        </span>
        <button
          v-else-if="isFullTextExpanded"
          type="button"
          class="inline-flex items-center gap-4px px-8px py-4px rounded-6px border border-solid border-v2-ai-border bg-v2-canvas text-12px text-v2-ai-ink hover:border-v2-ai-bar cursor-pointer transition-colors"
          :data-testid="`v2-fulltext-collapse-${fullTextAttachment.attachmentId}`"
          aria-label="收起完整回复"
          @click="$emit('collapse-full-text', fullTextAttachment.attachmentId)">
          <ChevronUp :size="13" />
          <span>收起</span>
        </button>
        <template v-else>
          <button
            type="button"
            class="inline-flex items-center gap-4px px-8px py-4px rounded-6px border border-solid border-v2-ai-border bg-v2-canvas text-12px text-v2-ai-ink hover:border-v2-ai-bar cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            :data-testid="`v2-fulltext-expand-${fullTextAttachment.attachmentId}`"
            aria-label="展开完整回复"
            :disabled="Boolean(fullTextState?.loading) || fullTextState?.error?.retryable === false"
            @click="$emit('expand-full-text', fullTextAttachment)">
            <ChevronDown :size="13" />
            <span>{{ fullTextState?.loading ? '正在加载完整回复...' : '展开完整回复' }}</span>
          </button>
          <button
            v-if="fullTextState?.loading"
            type="button"
            class="px-8px py-4px rounded-6px border border-solid border-v2-border bg-v2-canvas text-11px text-v2-muted cursor-pointer"
            :data-testid="`v2-fulltext-cancel-${fullTextAttachment.attachmentId}`"
            aria-label="取消加载完整回复"
            @click="$emit('cancel-full-text', fullTextAttachment.attachmentId)">
            取消
          </button>
        </template>

        <button
          type="button"
          class="inline-flex items-center gap-4px px-8px py-4px rounded-6px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-ink hover:border-v2-accent cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          :data-testid="`v2-fulltext-download-${fullTextAttachment.attachmentId}`"
          aria-label="下载完整回复 Markdown 文件"
          :disabled="
            loadingAttachments[fullTextAttachment.attachmentId] ||
            attachmentErrorById[fullTextAttachment.attachmentId]?.retryable === false
          "
          @click="$emit('download-file', fullTextAttachment)">
          <Download :size="12" />
          <span>{{ loadingAttachments[fullTextAttachment.attachmentId] ? '下载中...' : '下载 .md' }}</span>
        </button>
        <button
          v-if="loadingAttachments[fullTextAttachment.attachmentId]"
          type="button"
          class="px-8px py-4px rounded-6px border border-solid border-v2-border bg-v2-canvas text-11px text-v2-muted cursor-pointer"
          :data-testid="`v2-attachment-cancel-${fullTextAttachment.attachmentId}`"
          aria-label="取消下载附件"
          @click="$emit('cancel-attachment', fullTextAttachment.attachmentId)">
          取消
        </button>
        <span class="text-11px text-v2-muted font-v2-mono">
          {{ formatByteSize(fullTextAttachment.byteSize) }}
        </span>
      </div>
      <div
        v-if="fullTextState?.error"
        class="text-12px p-6px rounded-6px bg-#fef2f2 text-v2-danger border border-solid border-#fecaca"
        :data-testid="`v2-fulltext-error-${fullTextAttachment.attachmentId}`">
        <span>{{ fullTextState.error.message }}</span>
        <button
          v-if="fullTextState.error.retryable"
          type="button"
          class="ml-8px px-8px py-2px rounded-4px border border-solid border-current bg-transparent text-11px cursor-pointer"
          :data-testid="`v2-fulltext-retry-${fullTextAttachment.attachmentId}`"
          @click="$emit('expand-full-text', fullTextAttachment)">
          重试
        </button>
      </div>
      <div
        v-if="attachmentErrorById[fullTextAttachment.attachmentId]"
        class="text-12px p-6px rounded-6px bg-#fef2f2 text-v2-danger border border-solid border-#fecaca"
        :data-testid="`v2-attachment-error-${fullTextAttachment.attachmentId}`">
        {{ attachmentErrorById[fullTextAttachment.attachmentId].message }}
      </div>
    </div>

    <!-- 2. 图片缩略图网格在中 -->
    <div
      v-if="normalized.images.length > 0"
      class="flex flex-wrap gap-8px"
      :data-testid="`v2-msg-images-${messageTestKey}`">
      <div
        v-for="img in normalized.images"
        :key="img.attachmentId"
        class="flex flex-col gap-4px"
        :data-testid="`v2-msg-image-${img.attachmentId}`">
        <div
          v-if="attachmentErrorById[img.attachmentId]"
          class="text-12px p-8px rounded-6px bg-#fef2f2 text-v2-danger border border-solid border-#fecaca"
          :data-testid="`v2-attachment-error-${img.attachmentId}`">
          <div>{{ attachmentErrorById[img.attachmentId].message }}</div>
          <button
            v-if="attachmentErrorById[img.attachmentId].retryable"
            type="button"
            class="mt-4px px-8px py-2px rounded-4px border border-solid border-current bg-transparent text-11px cursor-pointer"
            :data-testid="`v2-attachment-retry-${img.attachmentId}`"
            @click="$emit('load-image', img)">
            重试加载
          </button>
        </div>
        <img
          v-else-if="attachmentPreviewById[img.attachmentId]"
          :src="attachmentPreviewById[img.attachmentId].url"
          :alt="img.fileName"
          class="rounded-8px object-contain cursor-pointer border border-solid border-v2-border"
          :class="normalized.images.length > 1 ? 'max-w-180px max-h-180px' : 'max-w-280px max-h-260px'"
          :data-testid="`v2-attachment-img-${img.attachmentId}`"
          @click="$emit('open-image', img)" />
        <div v-else class="flex items-center gap-6px">
          <button
            type="button"
            class="px-10px py-6px rounded-8px border border-solid border-v2-border text-12px text-v2-ink cursor-pointer"
            :class="isBot ? 'bg-v2-canvas' : 'bg-v2-sidebar'"
            :data-testid="`v2-attachment-load-${img.attachmentId}`"
            :disabled="loadingAttachments[img.attachmentId]"
            @click="$emit('load-image', img)">
            {{ loadingAttachments[img.attachmentId] ? '正在加载图片...' : `查看图片：${img.fileName}` }}
          </button>
          <button
            v-if="loadingAttachments[img.attachmentId]"
            type="button"
            class="px-8px py-4px rounded-6px border border-solid border-v2-border bg-v2-canvas text-11px text-v2-muted cursor-pointer"
            :data-testid="`v2-attachment-cancel-${img.attachmentId}`"
            aria-label="取消下载附件"
            @click="$emit('cancel-attachment', img.attachmentId)">
            取消
          </button>
        </div>
        <div class="flex items-center gap-8px text-11px text-v2-muted font-v2-mono">
          <span class="truncate max-w-200px">{{ img.fileName }}</span>
          <span>{{ formatByteSize(img.byteSize) }}</span>
        </div>
      </div>
    </div>

    <!-- 3. 文件卡片列表在下（绝不自动拉取；Web 走 HEAD 预检 + 原生下载不进 IDB；排除 FULL_TEXT 避免重复卡片） -->
    <div v-if="regularFiles.length > 0" class="flex flex-col gap-6px" :data-testid="`v2-msg-files-${messageTestKey}`">
      <div
        v-for="file in regularFiles"
        :key="file.attachmentId"
        class="p-10px rounded-8px border border-solid border-v2-border flex flex-col gap-6px max-w-360px"
        :class="isBot ? 'bg-v2-canvas' : 'bg-v2-sidebar'"
        :data-testid="`v2-msg-file-${file.attachmentId}`">
        <div class="flex items-center gap-8px min-w-0">
          <FileText :size="16" class="text-v2-accent shrink-0" />
          <span class="text-13px font-600 text-v2-ink break-all">
            {{ file.fileName }}
          </span>
        </div>
        <div class="text-11px text-v2-muted font-v2-mono">
          {{ formatByteSize(file.byteSize) }} · {{ file.contentType }}
        </div>
        <div
          v-if="attachmentErrorById[file.attachmentId]"
          class="text-11px p-6px rounded-6px bg-#fef2f2 text-v2-danger"
          :data-testid="`v2-attachment-error-${file.attachmentId}`">
          {{ attachmentErrorById[file.attachmentId].message }}
        </div>
        <div class="flex items-center gap-6px">
          <button
            type="button"
            class="inline-flex items-center gap-4px px-8px py-4px rounded-6px border border-solid border-v2-border bg-v2-canvas text-11px text-v2-ink hover:border-v2-accent cursor-pointer disabled:opacity-50"
            :data-testid="`v2-attachment-open-${file.attachmentId}`"
            :disabled="
              loadingAttachments[file.attachmentId] || attachmentErrorById[file.attachmentId]?.retryable === false
            "
            @click="$emit('download-file', file)">
            <Download :size="12" />
            <span>
              {{
                loadingAttachments[file.attachmentId]
                  ? '下载中...'
                  : isNativePlatform && attachmentPreviewById[file.attachmentId]?.localCached
                    ? '离线打开'
                    : '下载 / 打开'
              }}
            </span>
          </button>
          <button
            v-if="loadingAttachments[file.attachmentId]"
            type="button"
            class="px-8px py-4px rounded-6px border border-solid border-v2-border bg-v2-canvas text-11px text-v2-muted cursor-pointer"
            :data-testid="`v2-attachment-cancel-${file.attachmentId}`"
            aria-label="取消下载附件"
            @click="$emit('cancel-attachment', file.attachmentId)">
            取消
          </button>
        </div>
      </div>
    </div>

    <!-- 本地待发轻量 Outbox 占位（仅有 attachmentIds 尚未回填元数据时） -->
    <div
      v-if="!hasVisibleText && normalized.attachments.length === 0 && item.text"
      class="text-13px text-v2-muted"
      :data-testid="`v2-msg-fallback-${messageTestKey}`">
      {{ item.text }}
    </div>
  </div>
</template>

<script setup lang="ts">
import { Check, ChevronDown, ChevronUp, Copy, Download, FileText } from 'lucide-vue-next'
import { computed } from 'vue'
import { BOT_FULL_TEXT_EXPAND_MAX_BYTES, BOT_MAX_INLINE_TEXT_BYTES, renderSafeBotMarkdown } from '@/core/markdown'
import {
  FULL_TEXT_ATTACHMENT_ROLE,
  type FullTextViewState,
  type MixedAttachmentItem,
  normalizeMessageBody
} from '@/core/messageBody'
import type { V2TimelineItem } from '@/core/types'

type BotMarkdownSegment = { type: 'md'; html: string } | { type: 'code'; lang: string; code: string }

const props = defineProps<{
  item: V2TimelineItem
  isBot?: boolean
  isNativePlatform?: boolean
  copiedKey?: string | null
  attachmentPreviewById: Record<string, { url: string; localCached: boolean }>
  attachmentErrorById: Record<string, { code: string; message: string; retryable: boolean }>
  loadingAttachments: Record<string, boolean>
  fullTextStateById?: Record<string, FullTextViewState>
}>()

defineEmits<{
  (e: 'copy-text', key: string, text: string): void
  (e: 'load-image', att: MixedAttachmentItem): void
  (e: 'open-image', att: MixedAttachmentItem): void
  (e: 'download-file', att: MixedAttachmentItem): void
  (e: 'cancel-attachment', attachmentId: string): void
  (e: 'expand-full-text', att: MixedAttachmentItem): void
  (e: 'collapse-full-text', attachmentId: string): void
  (e: 'cancel-full-text', attachmentId: string): void
}>()

const messageTestKey = computed(() => props.item.messageId ?? props.item.clientMessageId ?? props.item.key)

const normalized = computed(() => {
  const base = normalizeMessageBody(props.item.kind, props.item.body)
  if (props.item.kind === 'TEXT' && props.item.text && props.item.text !== base.text) {
    return { ...base, text: props.item.text }
  }
  return base
})

const fullTextAttachment = computed<MixedAttachmentItem | null>(() => {
  if (!props.isBot) return null
  return normalized.value.files.find((file) => file.role === FULL_TEXT_ATTACHMENT_ROLE) ?? null
})

const regularFiles = computed<MixedAttachmentItem[]>(() => {
  if (!fullTextAttachment.value) return normalized.value.files
  return normalized.value.files.filter((file) => file.attachmentId !== fullTextAttachment.value!.attachmentId)
})

const fullTextState = computed<FullTextViewState | null>(() => {
  const att = fullTextAttachment.value
  if (!att) return null
  return props.fullTextStateById?.[att.attachmentId] ?? null
})

const isFullTextOversized = computed(() =>
  Boolean(fullTextAttachment.value && fullTextAttachment.value.byteSize > BOT_FULL_TEXT_EXPAND_MAX_BYTES)
)

const isFullTextExpanded = computed(() => Boolean(fullTextState.value?.expanded && fullTextState.value.text !== null))

const displayedText = computed(() => {
  if (isFullTextExpanded.value && fullTextState.value?.text !== null && fullTextState.value?.text !== undefined) {
    return fullTextState.value.text
  }
  return normalized.value.text
})

const hasVisibleText = computed(() => displayedText.value.trim().length > 0)

const botMarkdownSegments = computed<BotMarkdownSegment[]>(() => {
  if (!props.isBot || !hasVisibleText.value) return []
  const text = displayedText.value
  const maxBytes = isFullTextExpanded.value ? BOT_FULL_TEXT_EXPAND_MAX_BYTES : BOT_MAX_INLINE_TEXT_BYTES
  if (!text.includes('```') && !text.includes('~~~')) {
    return [{ type: 'md', html: renderSafeBotMarkdown(text, maxBytes) }]
  }
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const segments: BotMarkdownSegment[] = []
  const mdBuf: string[] = []
  let i = 0

  const flushMd = () => {
    if (mdBuf.length === 0) return
    const chunk = mdBuf.join('\n')
    mdBuf.length = 0
    const html = renderSafeBotMarkdown(chunk, maxBytes)
    if (html) segments.push({ type: 'md', html })
  }

  while (i < lines.length) {
    const raw = lines[i]
    const fenceMatch = raw.match(/^( {0,3})(`{3,}|~{3,})([^\n]*)$/)
    if (fenceMatch) {
      const indentLen = fenceMatch[1].length
      const fenceStr = fenceMatch[2]
      const fenceChar = fenceStr[0]
      const info = fenceMatch[3]
      if (fenceChar === '`' && info.includes('`')) {
        mdBuf.push(raw)
        i += 1
        continue
      }
      flushMd()
      const rawLang = info.trim().split(/\s+/)[0] ?? ''
      const lang = /^[A-Za-z0-9_+-]{1,32}$/.test(rawLang) ? rawLang.replace(/[^A-Za-z0-9_-]/g, '') : ''
      const codeLines: string[] = []
      i += 1
      while (i < lines.length) {
        const closeLine = lines[i]
        const closeMatch = closeLine.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/)
        if (closeMatch && closeMatch[1][0] === fenceChar && closeMatch[1].length >= fenceStr.length) {
          i += 1
          break
        }
        let strip = 0
        while (strip < indentLen && strip < closeLine.length && closeLine.charCodeAt(strip) === 0x20) {
          strip += 1
        }
        codeLines.push(strip > 0 ? closeLine.slice(strip) : closeLine)
        i += 1
      }
      segments.push({ type: 'code', lang, code: codeLines.join('\n') })
      continue
    }
    mdBuf.push(raw)
    i += 1
  }
  flushMd()
  return segments
})

const formatByteSize = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`
}
</script>

<style scoped>
.v2-bot-markdown {
  line-height: 1.6;
}

.v2-bot-markdown :deep(p) {
  margin: 0 0 8px;
  white-space: pre-wrap;
}

.v2-bot-markdown :deep(p:last-child) {
  margin-bottom: 0;
}

.v2-bot-markdown :deep(h1),
.v2-bot-markdown :deep(h2),
.v2-bot-markdown :deep(h3),
.v2-bot-markdown :deep(h4),
.v2-bot-markdown :deep(h5),
.v2-bot-markdown :deep(h6) {
  margin: 8px 0 4px;
  font-weight: 600;
  line-height: 1.35;
}

.v2-bot-markdown :deep(h1) {
  font-size: 18px;
}

.v2-bot-markdown :deep(h2) {
  font-size: 16px;
}

.v2-bot-markdown :deep(h3) {
  font-size: 15px;
}

.v2-bot-markdown :deep(h4) {
  font-size: 14px;
}

.v2-bot-markdown :deep(h5) {
  font-size: 13px;
}

.v2-bot-markdown :deep(h6) {
  font-size: 12px;
}

.v2-bot-markdown :deep(strong) {
  font-weight: 600;
}

.v2-bot-markdown :deep(em) {
  font-style: italic;
}

.v2-bot-markdown :deep(ul),
.v2-bot-markdown :deep(ol) {
  margin: 6px 0 8px;
  padding-left: 20px;
}

.v2-bot-markdown :deep(ul) {
  list-style-type: disc;
}

.v2-bot-markdown :deep(ol) {
  list-style-type: decimal;
}

.v2-bot-markdown :deep(li) {
  margin: 3px 0;
}

.v2-bot-markdown :deep(blockquote) {
  margin: 6px 0 8px;
  padding: 6px 10px;
  border-left: 3px solid var(--v2-ai-bar, #60a5fa);
  background: var(--v2-bg-canvas, #ffffff);
  color: var(--v2-text-secondary, #64748b);
  border-radius: 4px;
}

.v2-bot-markdown :deep(pre.v2-md-pre) {
  margin: 0;
  padding: 12px 14px;
  background: var(--v2-bg-code, #f8fafc);
  color: var(--v2-text-primary, #18181b);
  overflow-x: auto;
  white-space: pre;
  font-family: var(--v2-font-mono, ui-monospace, SFMono-Regular, Consolas, Menlo, monospace);
  font-size: 12.5px;
  line-height: 1.5;
}

.v2-bot-markdown :deep(code.v2-md-inline-code) {
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--v2-bg-code, #f8fafc);
  border: 1px solid var(--v2-border-subtle, #e4e9f0);
  font-family: var(--v2-font-mono, ui-monospace, SFMono-Regular, Consolas, Menlo, monospace);
  font-size: 12px;
}

.v2-bot-markdown :deep(a) {
  color: var(--v2-ai-ink, #1d4ed8);
  text-decoration: underline;
}

.v2-bot-markdown :deep(table) {
  display: block;
  max-width: 100%;
  overflow-x: auto;
  border-collapse: collapse;
  margin: 8px 0;
  font-size: 12px;
}

.v2-bot-markdown :deep(th),
.v2-bot-markdown :deep(td) {
  border: 1px solid var(--v2-border-subtle, #e4e9f0);
  padding: 5px 8px;
}
</style>
