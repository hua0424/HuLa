<template>
  <div class="v2-code-block" data-testid="v2-code-block" :data-language="normalizedLang">
    <div class="v2-code-block-header">
      <div class="v2-code-block-left">
        <div v-if="canPreviewStaticHtml" class="v2-code-block-tabs" role="tablist" aria-label="HTML 代码与预览切换">
          <button
            type="button"
            role="tab"
            class="v2-code-tab-btn"
            :class="{ 'is-active': activeTab === 'code' }"
            :aria-selected="activeTab === 'code'"
            data-testid="v2-code-html-tab-code"
            @click="activeTab = 'code'">
            Code
          </button>
          <button
            type="button"
            role="tab"
            class="v2-code-tab-btn"
            :class="{ 'is-active': activeTab === 'preview' }"
            :aria-selected="activeTab === 'preview'"
            data-testid="v2-code-html-tab-preview"
            @click="activeTab = 'preview'">
            Preview
          </button>
        </div>
        <span class="v2-code-lang-label" data-testid="v2-code-block-lang">{{ displayLanguageLabel }}</span>
      </div>

      <div class="v2-code-block-actions">
        <button
          v-if="activeTab === 'code'"
          type="button"
          class="v2-code-action-btn"
          :class="{ 'is-active': isWrapped }"
          data-testid="v2-code-block-wrap"
          :aria-pressed="isWrapped"
          aria-label="切换代码自动折行"
          @click="isWrapped = !isWrapped">
          <WrapText :size="13" />
          <span>Wrap</span>
        </button>

        <button
          v-if="activeTab === 'code' && isCollapsible"
          type="button"
          class="v2-code-action-btn"
          data-testid="v2-code-block-toggle-collapse"
          :aria-expanded="!isCollapsed"
          @click="isCollapsed = !isCollapsed">
          <ChevronDown v-if="isCollapsed" :size="13" />
          <ChevronUp v-else :size="13" />
          <span>{{ isCollapsed ? `展开全部 (${totalLines} 行)` : '收起' }}</span>
        </button>

        <button
          type="button"
          class="v2-code-action-btn"
          data-testid="v2-code-block-copy"
          aria-label="复制代码"
          @click="handleCopy">
          <Check v-if="copied" :size="13" class="v2-code-copied-icon" />
          <Copy v-else :size="13" />
          <span>{{ copied ? '已复制' : '复制' }}</span>
        </button>
      </div>
    </div>

    <V2StaticHtmlFrame
      v-if="canPreviewStaticHtml && activeTab === 'preview'"
      :html="code"
      title="HTML 代码块安全预览" />

    <div v-else class="v2-code-block-body">
      <pre
        class="v2-md-pre"
        :class="{ 'is-wrapped': isWrapped }"
        :data-highlighted="highlightedLines ? 'true' : 'false'"><code
          :class="normalizedLang && normalizedLang !== 'text' ? `language-${normalizedLang}` : undefined"><template
            v-if="visibleHighlightedLines"><span
              v-for="(line, lineIdx) in visibleHighlightedLines"
              :key="lineIdx"
              class="v2-code-line"><span
                v-for="(tok, tokIdx) in line"
                :key="tokIdx"
                :style="tokenStyle(tok)">{{ tok.content }}</span><template
                v-if="lineIdx < visibleHighlightedLines.length - 1">{{ '\n' }}</template></span></template><template
            v-else>{{ visiblePlainCode }}</template></code></pre>
      <div v-if="isCollapsible && isCollapsed" class="v2-code-collapse-fade">
        <button
          type="button"
          class="v2-code-expand-pill"
          data-testid="v2-code-block-expand-footer"
          @click="isCollapsed = false">
          展开剩余 {{ totalLines - COLLAPSE_LINE_LIMIT }} 行
        </button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { Check, ChevronDown, ChevronUp, Copy, WrapText } from 'lucide-vue-next'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import {
  HIGHLIGHT_MAX_BYTES,
  type HighlightTokenRun,
  highlightCodeLines,
  normalizeHighlightLanguage
} from '@/components/chat-render/engines/highlightEngine'
import V2StaticHtmlFrame from '@/components/chat-render/V2StaticHtmlFrame.vue'
import { copyTextToClipboard } from '@/core/clipboard'

const COLLAPSE_LINE_LIMIT = 40

const PRETTY_LANGUAGE_LABELS: Record<string, string> = {
  typescript: 'TypeScript',
  tsx: 'TSX',
  javascript: 'JavaScript',
  jsx: 'JSX',
  python: 'Python',
  rust: 'Rust',
  go: 'Go',
  java: 'Java',
  kotlin: 'Kotlin',
  csharp: 'C#',
  cpp: 'C++',
  c: 'C',
  html: 'HTML',
  css: 'CSS',
  scss: 'SCSS',
  less: 'Less',
  vue: 'Vue',
  json: 'JSON',
  yaml: 'YAML',
  toml: 'TOML',
  xml: 'XML',
  sql: 'SQL',
  bash: 'Shell',
  powershell: 'PowerShell',
  batch: 'Batch',
  markdown: 'Markdown',
  dockerfile: 'Dockerfile',
  makefile: 'Makefile',
  graphql: 'GraphQL',
  protobuf: 'Protobuf',
  ruby: 'Ruby',
  php: 'PHP',
  swift: 'Swift',
  dart: 'Dart',
  lua: 'Lua',
  ini: 'Config',
  csv: 'CSV',
  tsv: 'TSV',
  text: 'Plain Text'
}

const props = withDefaults(
  defineProps<{
    code: string
    language?: string
    closed?: boolean
    defaultExpanded?: boolean
  }>(),
  {
    language: '',
    closed: true,
    defaultExpanded: false
  }
)

const isWrapped = ref(false)
const activeTab = ref<'code' | 'preview'>('code')
const copied = ref(false)
let copiedTimer: ReturnType<typeof setTimeout> | null = null

const normalizedLang = computed(() => normalizeHighlightLanguage(props.language || ''))

const displayLanguageLabel = computed(() => {
  const norm = normalizedLang.value
  if (PRETTY_LANGUAGE_LABELS[norm]) {
    return PRETTY_LANGUAGE_LABELS[norm]
  }
  const raw = (props.language || '').trim()
  if (!raw) return 'Plain Text'
  return raw.charAt(0).toUpperCase() + raw.slice(1)
})

const canPreviewStaticHtml = computed(() => {
  if (!props.closed || normalizedLang.value !== 'html') return false
  const trimmed = props.code.trimStart().toLowerCase()
  return trimmed.startsWith('<!doctype html') || trimmed.startsWith('<html')
})

const codeLines = computed(() => props.code.split('\n'))
const totalLines = computed(() => codeLines.value.length)
const isCollapsible = computed(() => totalLines.value > COLLAPSE_LINE_LIMIT)
const isCollapsed = ref(!props.defaultExpanded && props.code.split('\n').length > COLLAPSE_LINE_LIMIT)

watch(
  () => [props.code, props.defaultExpanded] as const,
  ([nextCode, expanded]) => {
    isCollapsed.value = !expanded && nextCode.split('\n').length > COLLAPSE_LINE_LIMIT
    if (!canPreviewStaticHtml.value) {
      activeTab.value = 'code'
    }
  }
)

const visiblePlainCode = computed(() => {
  if (!isCollapsible.value || !isCollapsed.value) {
    return props.code
  }
  return codeLines.value.slice(0, COLLAPSE_LINE_LIMIT).join('\n')
})

const highlightedLines = ref<HighlightTokenRun[][] | null>(null)
let highlightSeq = 0

const runHighlight = async () => {
  const seq = (highlightSeq += 1)
  const src = props.code
  const lang = normalizedLang.value
  // 1 行长度护栏：超 50 KiB 或纯文本直接跳过高亮保持纯文本
  if (!src || src.length > HIGHLIGHT_MAX_BYTES || lang === 'text') {
    highlightedLines.value = null
    return
  }
  try {
    const lines = await highlightCodeLines(src, lang)
    if (seq === highlightSeq) {
      highlightedLines.value = lines
    }
  } catch {
    if (seq === highlightSeq) {
      highlightedLines.value = null
    }
  }
}

watch(
  () => [props.code, normalizedLang.value] as const,
  () => {
    highlightedLines.value = null
    void runHighlight()
  },
  { immediate: true }
)

const visibleHighlightedLines = computed<HighlightTokenRun[][] | null>(() => {
  if (!highlightedLines.value) return null
  if (!isCollapsible.value || !isCollapsed.value) {
    return highlightedLines.value
  }
  return highlightedLines.value.slice(0, COLLAPSE_LINE_LIMIT)
})

const tokenStyle = (tok: HighlightTokenRun): Record<string, string> | undefined => {
  const style: Record<string, string> = {}
  if (tok.color) style.color = tok.color
  if (tok.fontStyle) {
    if (tok.fontStyle & 1) style.fontStyle = 'italic'
    if (tok.fontStyle & 2) style.fontWeight = '600'
    if (tok.fontStyle & 4) style.textDecoration = 'underline'
    if (tok.fontStyle & 8) style.textDecoration = 'line-through'
  }
  return Object.keys(style).length > 0 ? style : undefined
}

const handleCopy = async () => {
  const ok = await copyTextToClipboard(props.code)
  if (!ok) return
  copied.value = true
  if (copiedTimer !== null) clearTimeout(copiedTimer)
  copiedTimer = setTimeout(() => {
    copied.value = false
    copiedTimer = null
  }, 1800)
}

onBeforeUnmount(() => {
  if (copiedTimer !== null) {
    clearTimeout(copiedTimer)
    copiedTimer = null
  }
})
</script>

<style scoped>
.v2-code-block {
  margin: 10px 0;
  border-radius: 8px;
  border: 1px solid var(--v2-border-subtle, #e4e9f0);
  background: var(--v2-bg-code, #f8fafc);
  overflow: hidden;
}

.v2-code-block-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 12px;
  border-bottom: 1px solid var(--v2-border-subtle, #e4e9f0);
  background: var(--v2-bg-rail, #eef2f7);
  flex-wrap: wrap;
}

.v2-code-block-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex-wrap: wrap;
  max-width: 100%;
}

.v2-code-block-tabs {
  display: inline-flex;
  align-items: center;
  border: 1px solid var(--v2-border-subtle, #e4e9f0);
  border-radius: 6px;
  background: var(--v2-bg-canvas, #ffffff);
  overflow: hidden;
}

.v2-code-tab-btn {
  padding: 2px 8px;
  border: 0;
  background: transparent;
  color: var(--v2-text-secondary, #64748b);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
}

.v2-code-tab-btn.is-active {
  background: var(--v2-active-fill, #e8f0fe);
  color: var(--v2-ai-ink, #1d4ed8);
  font-weight: 600;
}

.v2-code-lang-label {
  font-family: var(--v2-font-mono, ui-monospace, SFMono-Regular, Consolas, Menlo, monospace);
  font-size: 12px;
  color: var(--v2-text-secondary, #64748b);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.v2-code-block-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  max-width: 100%;
}

.v2-code-action-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 6px;
  border: 1px solid var(--v2-border-subtle, #e4e9f0);
  background: var(--v2-bg-canvas, #ffffff);
  color: var(--v2-text-secondary, #64748b);
  font-size: 11px;
  cursor: pointer;
  transition:
    color 0.15s ease,
    border-color 0.15s ease,
    background-color 0.15s ease;
}

.v2-code-action-btn:hover,
.v2-code-action-btn.is-active {
  color: var(--v2-accent, #2563eb);
  border-color: var(--v2-accent, #2563eb);
}

.v2-code-copied-icon {
  color: var(--v2-status-online, #10b981);
}

.v2-code-block-body {
  position: relative;
}

.v2-code-collapse-fade {
  display: flex;
  justify-content: center;
  padding: 8px 12px;
  border-top: 1px solid var(--v2-border-subtle, #e4e9f0);
  background: var(--v2-bg-sidebar, #f7f9fc);
}

.v2-code-expand-pill {
  padding: 3px 10px;
  border-radius: 9999px;
  border: 1px solid var(--v2-border-subtle, #e4e9f0);
  background: var(--v2-bg-canvas, #ffffff);
  color: var(--v2-accent, #2563eb);
  font-size: 11px;
  cursor: pointer;
}
</style>
