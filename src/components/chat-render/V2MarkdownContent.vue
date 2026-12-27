<script lang="ts">
import '@/components/chat-render/markdown.css'
import { toJsxRuntime, type Components } from 'hast-util-to-jsx-runtime'
import { AlertTriangle, Check, Copy, Info, Lightbulb, MessageSquareWarning, OctagonAlert } from 'lucide-vue-next'
import { computed, defineComponent, h, onBeforeUnmount, ref, type PropType, type Slots, type VNode } from 'vue'
import { Fragment, jsx } from 'vue/jsx-runtime'
import type { LightboxItem } from '@/components/chat-render/lightboxTypes'
import {
  BOT_MAX_INLINE_TEXT_BYTES,
  extractHastText,
  type HastElement,
  type HastElementContent,
  parseMarkdownToHast
} from '@/components/chat-render/markdownPipeline'
import V2CodeBlock from '@/components/chat-render/V2CodeBlock.vue'
import V2MathNode from '@/components/chat-render/V2MathNode.vue'
import V2MermaidBlock from '@/components/chat-render/V2MermaidBlock.vue'
import { copyTextToClipboard } from '@/core/clipboard'
import { getV2CoreContext } from '@/core/context'
import { sanitizeExternalUrl } from '@/platform/contracts/window'

function getClassList(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map(String)
  if (typeof raw === 'string') return raw.split(/\s+/).filter(Boolean)
  return []
}

function serializeTableAsTsv(tableNode?: HastElement): string {
  if (!tableNode) return ''
  const rows: string[] = []
  const collectRows = (el: HastElement) => {
    if (el.tagName === 'tr') {
      const cells: string[] = []
      for (const child of el.children) {
        if (child.type === 'element' && (child.tagName === 'th' || child.tagName === 'td')) {
          cells.push(extractHastText(child).replace(/\r?\n/g, ' ').trim())
        }
      }
      if (cells.length > 0) rows.push(cells.join('\t'))
      return
    }
    for (const child of el.children) {
      if (child.type === 'element') collectRows(child)
    }
  }
  collectRows(tableNode)
  return rows.join('\n')
}

function resolveCalloutIcon(titleText: string) {
  const normalized = titleText.trim().toUpperCase()
  if (normalized.startsWith('TIP')) return Lightbulb
  if (normalized.startsWith('IMPORTANT')) return MessageSquareWarning
  if (normalized.startsWith('WARNING')) return AlertTriangle
  if (normalized.startsWith('CAUTION')) return OctagonAlert
  return Info
}

export default defineComponent({
  name: 'V2MarkdownContent',
  props: {
    source: {
      type: String,
      required: true
    },
    maxBytes: {
      type: Number,
      default: BOT_MAX_INLINE_TEXT_BYTES
    },
    testId: {
      type: String as PropType<string | undefined>,
      default: undefined
    }
  },
  emits: {
    'open-lightbox': (_item: LightboxItem) => true
  },
  setup(props, { emit }) {
    const copiedTableKey = ref<string | null>(null)
    let copiedTableTimer: ReturnType<typeof setTimeout> | null = null

    onBeforeUnmount(() => {
      if (copiedTableTimer !== null) {
        clearTimeout(copiedTableTimer)
        copiedTableTimer = null
      }
    })

    // Vue 3 computed 自动缓存 AST 解析结果（无手写 LRU 缓存或单行启发式旁路）
    const hastTree = computed(() => parseMarkdownToHast(props.source, props.maxBytes))

    const openExternalLink = (rawHref: string) => {
      const safeUrl = sanitizeExternalUrl(rawHref)
      if (!safeUrl) return
      try {
        const ctx = getV2CoreContext()
        void ctx.platform.window.openExternalUrl(safeUrl)
      } catch {
        // 无核心上下文（隔离单测）时不做额外副作用
      }
    }

    const copyTable = async (key: string, tableNode?: HastElement) => {
      const text = serializeTableAsTsv(tableNode)
      if (!text) return
      const ok = await copyTextToClipboard(text)
      if (!ok) return
      copiedTableKey.value = key
      if (copiedTableTimer !== null) clearTimeout(copiedTableTimer)
      copiedTableTimer = setTimeout(() => {
        if (copiedTableKey.value === key) copiedTableKey.value = null
        copiedTableTimer = null
      }, 1800)
    }

    const renderComponents = (): Partial<Components> => {
      let tableSeq = 0

      return {
        a(anchorProps: Record<string, unknown>, ctx?: { slots?: Slots }) {
          const href = typeof anchorProps.href === 'string' ? anchorProps.href : ''
          const children = ctx?.slots?.default?.() ?? anchorProps.children
          return h(
            'a',
            {
              href,
              target: '_blank',
              rel: 'noopener noreferrer',
              onClick: (event: MouseEvent) => {
                event.preventDefault()
                event.stopPropagation()
                openExternalLink(href)
              }
            },
            children as any
          )
        },

        pre(preProps: Record<string, unknown>, ctx?: { slots?: Slots }) {
          const preNode = preProps.node as HastElement | undefined
          const codeEl = preNode?.children?.find(
            (child: HastElementContent): child is HastElement => child.type === 'element' && child.tagName === 'code'
          )
          if (!codeEl) {
            return h('pre', { class: 'v2-md-pre' }, (ctx?.slots?.default?.() ?? preProps.children) as any)
          }

          const classes = getClassList(codeEl.properties?.className)
          const rawCode = extractHastText(codeEl).replace(/\n$/, '')

          if (classes.includes('math-display')) {
            return h(V2MathNode, {
              tex: rawCode,
              displayMode: true
            })
          }

          const langClass = classes.find((cls) => cls.startsWith('language-'))
          const language = langClass ? langClass.slice('language-'.length) : ''

          if (language.toLowerCase() === 'mermaid') {
            return h(V2MermaidBlock, {
              code: rawCode,
              onOpenLightbox: (item: LightboxItem) => emit('open-lightbox', item)
            })
          }

          const closed = codeEl.properties?.dataFenceClosed !== 'false'
          return h(V2CodeBlock, {
            code: rawCode,
            language,
            closed
          })
        },

        code(codeProps: Record<string, unknown>, ctx?: { slots?: Slots }) {
          const codeNode = codeProps.node as HastElement | undefined
          const classes = getClassList(codeProps.class ?? codeNode?.properties?.className)
          if (classes.includes('math-inline')) {
            const tex = extractHastText(codeNode)
            return h(V2MathNode, {
              tex,
              displayMode: false
            })
          }
          const children = ctx?.slots?.default?.() ?? codeProps.children
          return h('code', { class: classes.length > 0 ? classes.join(' ') : 'v2-md-inline-code' }, children as any)
        },

        table(tableProps: Record<string, unknown>, ctx?: { slots?: Slots }) {
          const tableNode = tableProps.node as HastElement | undefined
          const key = `table-${(tableSeq += 1)}`
          const isCopied = copiedTableKey.value === key
          const children = ctx?.slots?.default?.() ?? tableProps.children
          return h('div', { class: 'v2-md-table-wrap', 'data-testid': 'v2-md-table-wrap' }, [
            h('div', { class: 'v2-md-table-toolbar' }, [
              h(
                'button',
                {
                  type: 'button',
                  class:
                    'inline-flex items-center gap-4px px-8px py-2px rounded-6px bg-v2-canvas border border-solid border-v2-border text-11px text-v2-muted hover:text-v2-accent hover:border-v2-accent cursor-pointer',
                  'data-testid': 'v2-md-table-copy',
                  'aria-label': '复制表格内容',
                  onClick: () => void copyTable(key, tableNode)
                },
                [h(isCopied ? Check : Copy, { size: 12 }), h('span', isCopied ? '已复制' : '复制表格')]
              )
            ]),
            h('div', { class: 'v2-md-table-scroll' }, [h('table', null, children as any)])
          ])
        },

        p(pProps: Record<string, unknown>, ctx?: { slots?: Slots }) {
          const pNode = pProps.node as HastElement | undefined
          const classes = getClassList(pProps.class ?? pNode?.properties?.className)
          const children = ctx?.slots?.default?.() ?? pProps.children
          if (classes.includes('markdown-alert-title')) {
            const IconComp = resolveCalloutIcon(extractHastText(pNode))
            return h('p', { class: classes.join(' '), dir: pProps.dir ?? 'auto' }, [
              h(IconComp, { size: 15, class: 'shrink-0' }),
              ...(Array.isArray(children) ? children : [children])
            ] as any)
          }
          return h(
            'p',
            {
              ...(classes.length > 0 ? { class: classes.join(' ') } : {}),
              ...(pProps.dir ? { dir: pProps.dir } : {})
            },
            children as any
          )
        }
      } as Partial<Components>
    }

    const vueJsx = (type: any, rawProps: Record<string, unknown>, key?: string) => {
      const { children, ...rest } = rawProps ?? {}
      if (key !== undefined) {
        rest.key = key
      }
      if (typeof type === 'function' || (typeof type === 'object' && type !== null)) {
        return h(type, rest, children !== undefined ? { default: () => children } : undefined)
      }
      return jsx(type, rawProps, key)
    }

    return () => {
      const rendered = toJsxRuntime(hastTree.value as unknown as Parameters<typeof toJsxRuntime>[0], {
        Fragment,
        jsx: vueJsx as any,
        jsxs: vueJsx as any,
        elementAttributeNameCase: 'html',
        passNode: true,
        components: renderComponents()
      }) as unknown as VNode

      return h(
        'div',
        {
          class: 'v2-bot-markdown',
          ...(props.testId ? { 'data-testid': props.testId } : {})
        },
        [rendered]
      )
    }
  }
})
</script>
