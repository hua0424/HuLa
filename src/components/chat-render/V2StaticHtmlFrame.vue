<template>
  <div class="v2-static-html-frame" data-testid="v2-static-html-frame">
    <iframe
      class="v2-static-html-iframe"
      :style="{ height: `${heightPx}px` }"
      sandbox=""
      referrerpolicy="no-referrer"
      :title="title || '静态 HTML 安全预览'"
      :srcdoc="safeDocument"
      data-testid="v2-static-html-iframe" />
  </div>
</template>

<script lang="ts">
import DOMPurify from 'dompurify'

export const STATIC_HTML_CSP_CONTENT = "default-src 'none'; style-src 'unsafe-inline'; img-src data:;"

const EMPTY_SAFE_STATIC_HTML_DOCUMENT = `<!DOCTYPE html><html><head><meta http-equiv="Content-Security-Policy" content="${STATIC_HTML_CSP_CONTENT}"></head><body></body></html>`

const STATIC_HTML_FORBID_TAGS = [
  'script',
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'base',
  'meta',
  'link',
  'form',
  'foreignObject',
  'foreignobject',
  'audio',
  'video',
  'source',
  'track'
]

const STATIC_HTML_FORBID_TAG_SET = new Set(STATIC_HTML_FORBID_TAGS.map((tag) => tag.toLowerCase()))

const STATIC_HTML_FORBID_ATTR = ['srcset', 'ping', 'formaction']

function isPureFragmentHref(raw: string | null): boolean {
  if (!raw) return false
  return /^#[^\s#]+$/.test(raw.trim())
}

/**
 * 静态 HTML 双重安全隔离文档构造器：
 * 1. 无 DOMParser 时安全降级为空白 CSP 文档（不保留任何未净化载荷）；
 * 2. DOMPurify(WHOLE_DOCUMENT: true) 剥离危险标签与属性；
 * 3. DOM 大小写无关复核清理禁用标签/属性、剥离 a/area 的 target 与非纯页内锚点 href；
 * 4. 通过 DOM 在 doc.head 首部强注入无脚本/无外网请求 CSP <meta>；
 * 5. 配合 <iframe sandbox="" referrerpolicy="no-referrer" :srcdoc> 实现 DOM 与网络层双重零脚本隔离。
 */
export function buildSafeStaticHtmlDocument(rawHtml: string): string {
  if (typeof DOMParser === 'undefined') {
    return EMPTY_SAFE_STATIC_HTML_DOCUMENT
  }

  const sanitized = String(
    DOMPurify.sanitize(rawHtml ?? '', {
      WHOLE_DOCUMENT: true,
      FORBID_TAGS: STATIC_HTML_FORBID_TAGS,
      FORBID_ATTR: STATIC_HTML_FORBID_ATTR
    })
  )

  const doc = new DOMParser().parseFromString(sanitized, 'text/html')
  const forbidAttrSet = new Set(STATIC_HTML_FORBID_ATTR)
  for (const el of Array.from(doc.querySelectorAll('*'))) {
    if (el !== doc.documentElement && !el.parentNode) continue
    const tag = el.tagName.toLowerCase()
    if (STATIC_HTML_FORBID_TAG_SET.has(tag)) {
      el.remove()
      continue
    }
    for (const attr of Array.from(el.attributes)) {
      const lower = attr.name.toLowerCase()
      if (lower.startsWith('on') || forbidAttrSet.has(lower)) {
        el.removeAttribute(attr.name)
      }
    }
    if (tag === 'a' || tag === 'area') {
      el.removeAttribute('target')
      if (el.hasAttribute('href') && !isPureFragmentHref(el.getAttribute('href'))) {
        el.removeAttribute('href')
      }
      if (el.hasAttribute('xlink:href') && !isPureFragmentHref(el.getAttribute('xlink:href'))) {
        el.removeAttribute('xlink:href')
      }
    }
  }

  let head = doc.head
  if (!head) {
    head = doc.createElement('head')
    doc.documentElement.prepend(head)
  }
  const cspMeta = doc.createElement('meta')
  cspMeta.setAttribute('http-equiv', 'Content-Security-Policy')
  cspMeta.setAttribute('content', STATIC_HTML_CSP_CONTENT)
  head.prepend(cspMeta)

  return `<!DOCTYPE html>${doc.documentElement.outerHTML}`
}
</script>

<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(
  defineProps<{
    html: string
    title?: string
    heightPx?: number
  }>(),
  {
    title: '静态 HTML 安全预览',
    heightPx: 360
  }
)

const safeDocument = computed(() => buildSafeStaticHtmlDocument(props.html))
</script>

<style scoped>
.v2-static-html-frame {
  width: 100%;
  background: var(--v2-bg-canvas, #ffffff);
  overflow: hidden;
}

.v2-static-html-iframe {
  display: block;
  width: 100%;
  border: 0;
  background: #ffffff;
}
</style>
