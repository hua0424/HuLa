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

const STATIC_HTML_CSP_META = `<meta http-equiv="Content-Security-Policy" content="${STATIC_HTML_CSP_CONTENT}">`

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
  'form'
]

const STATIC_HTML_FORBID_ATTR = ['srcset', 'ping', 'formaction']

function isPureFragmentHref(raw: string | null): boolean {
  if (!raw) return false
  return /^#[^\s#]+$/.test(raw.trim())
}

/**
 * 静态 HTML 双重安全隔离文档构造器：
 * 1. DOMPurify(WHOLE_DOCUMENT: true) 剥离危险标签与属性；
 * 2. DOM 复核清理禁用标签/属性、剥离 a/area 的 target 与非纯页内锚点 href；
 * 3. 通过 DOM 在 doc.head 首部强注入无脚本/无外网请求 CSP <meta>；
 * 4. 配合 <iframe sandbox="" referrerpolicy="no-referrer" :srcdoc> 实现 DOM 与网络层双重零脚本隔离。
 */
export function buildSafeStaticHtmlDocument(rawHtml: string): string {
  const sanitized = String(
    DOMPurify.sanitize(rawHtml ?? '', {
      WHOLE_DOCUMENT: true,
      FORBID_TAGS: STATIC_HTML_FORBID_TAGS,
      FORBID_ATTR: STATIC_HTML_FORBID_ATTR
    })
  )

  if (typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(sanitized, 'text/html')
    const forbidSelector = STATIC_HTML_FORBID_TAGS.join(',')
    for (const el of Array.from(doc.querySelectorAll(forbidSelector))) {
      el.remove()
    }
    const forbidAttrSet = new Set(STATIC_HTML_FORBID_ATTR)
    for (const el of Array.from(doc.querySelectorAll('*'))) {
      const tag = el.tagName.toLowerCase()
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

  let withCsp: string
  if (/<head(?:\s[^>]*)?>/i.test(sanitized)) {
    withCsp = sanitized.replace(/<head(?:\s[^>]*)?>/i, (match) => `${match}${STATIC_HTML_CSP_META}`)
  } else if (/<html(?:\s[^>]*)?>/i.test(sanitized)) {
    withCsp = sanitized.replace(/<html(?:\s[^>]*)?>/i, (match) => `${match}<head>${STATIC_HTML_CSP_META}</head>`)
  } else {
    withCsp = `<html><head>${STATIC_HTML_CSP_META}</head><body>${sanitized}</body></html>`
  }

  return /^<!doctype\s+html/i.test(withCsp.trimStart()) ? withCsp : `<!DOCTYPE html>${withCsp}`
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
