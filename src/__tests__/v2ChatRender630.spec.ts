import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  HIGHLIGHT_MAX_BYTES,
  highlightCodeLines,
  setHighlightWasmLoaderForTest
} from '@/components/chat-render/engines/highlightEngine'
import { sanitizeMermaidSvg, toSvgDataUri } from '@/components/chat-render/engines/mermaidEngine'
import {
  CSV_TABLE_PREVIEW_MAX_BYTES,
  FILE_PREVIEW_MAX_BYTES,
  resolveFilePreviewPolicy
} from '@/components/chat-render/filePreviewPolicy'
import {
  BOT_FULL_TEXT_EXPAND_MAX_BYTES,
  BOT_MAX_INLINE_TEXT_BYTES,
  parseMarkdownToHast,
  protectCurrencyDollars,
  renderMarkdownToSafeHtml
} from '@/components/chat-render/markdownPipeline'
import V2CodeBlock from '@/components/chat-render/V2CodeBlock.vue'
import V2FilePreviewDialog from '@/components/chat-render/V2FilePreviewDialog.vue'
import V2ImageLightbox from '@/components/chat-render/V2ImageLightbox.vue'
import V2MarkdownContent from '@/components/chat-render/V2MarkdownContent.vue'
import V2MermaidBlock from '@/components/chat-render/V2MermaidBlock.vue'
import V2StaticHtmlFrame, {
  buildSafeStaticHtmlDocument,
  STATIC_HTML_CSP_CONTENT
} from '@/components/chat-render/V2StaticHtmlFrame.vue'
import V2ChatPane from '@/components/V2ChatPane.vue'
import V2MessageBody from '@/components/V2MessageBody.vue'
import { bindV2CoreContext, resetV2CoreContextForTest } from '@/core/context'
import { formatMessagePreviewText, type MixedAttachmentItem } from '@/core/messageBody'
import type { V2RunProgressEntry } from '@/core/stores/bot'
import type { V2RoomView, V2TimelineItem } from '@/core/types'
import { createPlatformContainer } from '@/platform'
import { V2HttpError } from '@/platform/contracts/http'
import { MAX_EXTERNAL_URL_CHARS, sanitizeExternalUrl } from '@/platform/contracts/window'
import { createTauriWindowPort } from '@/platform/native/tauriWindowPort'
import { createPlatformContext } from '@/platform/runtime'
import {
  makeRoomView as baseMakeRoomView,
  makeTimelineItem as baseMakeTimelineItem
} from '@/__tests__/helpers/v2Fixtures'
import { createWebWindowPort } from '@/platform/web/webWindowPort'

const makeRoomView = (overrides: Partial<V2RoomView> = {}) =>
  baseMakeRoomView({
    roomId: 'room_630',
    roomType: 'DIRECT',
    name: 'AI 助手',
    displayName: 'AI 助手',
    peerUserId: 'bot_630',
    ownerId: null,
    myRole: null,
    allMuted: false,
    mySpeakMutedUntil: null,
    updatedAt: '2026-12-27T08:00:00.000Z',
    peerUser: {
      id: 'bot_630',
      username: 'bot_630',
      displayName: 'AI 助手',
      avatarUrl: null,
      accountType: 'BOT'
    },
    ...overrides
  })

const makeMessageItem = (overrides: Partial<V2TimelineItem> = {}) => {
  const body = overrides.body ?? { text: overrides.text ?? 'hello' }
  const kind = overrides.kind ?? 'TEXT'
  const messageId = overrides.messageId ?? 'm_630_1'
  return baseMakeTimelineItem({
    key: `msg:${messageId}`,
    roomId: 'room_630',
    messageId,
    seq: '10',
    senderId: 'bot_630',
    senderType: 'BOT',
    kind,
    body,
    text: formatMessagePreviewText(kind, body),
    committedAt: '2026-12-27T08:00:00.000Z',
    createdAtMs: 1_798_360_000_000,
    isSelf: false,
    ...overrides
  })
}

function loadLocalHighlightsWasm(): ArrayBuffer {
  const buf = readFileSync(resolve(process.cwd(), 'node_modules/@pierre/highlights/dist/highlights.wasm'))
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
}

describe('aichat V2 #630: Orca-aligned chat rich-text rendering, lightbox & text-file preview', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetV2CoreContextForTest()
    setHighlightWasmLoaderForTest(async () => loadLocalHighlightsWasm())
  })

  afterEach(() => {
    setHighlightWasmLoaderForTest(null)
    document.body.innerHTML = ''
    vi.restoreAllMocks()
  })

  // =========================================================================
  // Group 1 — ChatMarkdownEngine & WindowPort External URL Security
  // =========================================================================
  describe('Group 1: ChatMarkdownEngine & WindowPort.openExternalUrl', () => {
    it('renders GFM tables (with Copy Table), nested lists, read-only task lists, double ~~ without breaking 1~2, CJK bold, and GitHub Callouts', async () => {
      const writeText = vi.fn(async (_text: string) => {})
      const origClipboard = navigator.clipboard
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText }
      })

      const md = [
        '价格区间 1~2 元，~~已下架~~，**「中文标点」**直接加粗！',
        '',
        '- 外层项',
        '  - 嵌套项 A',
        '  - 嵌套项 B',
        '',
        '- [x] 已完成任务',
        '- [ ] 待办任务',
        '',
        '| 名称 | 说明 |',
        '| --- | --- |',
        '| Alpha | 第一行<br/>第二行 |',
        '| Beta | `code` |',
        '',
        '> [!NOTE]',
        '> 这是一条提示说明',
        '',
        '> [!WARNING]',
        '> 注意安全边界'
      ].join('\n')

      const wrapper = mount(V2MarkdownContent, {
        props: { source: md }
      })

      try {
        // 1~2 不误伤删除线，~~已下架~~ 正常渲染为 <del>
        expect(wrapper.text()).toContain('1~2')
        expect(wrapper.find('del').text()).toBe('已下架')

        // remark-cjk-friendly 中文标点紧邻加粗
        expect(wrapper.find('strong').text()).toBe('「中文标点」')

        // 嵌套列表与只读任务列表
        expect(wrapper.findAll('ul ul li')).toHaveLength(2)
        const checkboxes = wrapper.findAll('input[type="checkbox"]')
        expect(checkboxes).toHaveLength(2)
        expect((checkboxes[0].element as HTMLInputElement).checked).toBe(true)
        expect((checkboxes[0].element as HTMLInputElement).disabled).toBe(true)
        expect((checkboxes[1].element as HTMLInputElement).checked).toBe(false)
        expect((checkboxes[1].element as HTMLInputElement).disabled).toBe(true)

        // GFM 表格保留 <br> 换行，并支持复制表格
        const table = wrapper.get('table')
        expect(table.find('td br').exists()).toBe(true)
        await wrapper.get('[data-testid="v2-md-table-copy"]').trigger('click')
        await flushPromises()
        expect(writeText).toHaveBeenCalledTimes(1)
        expect(writeText.mock.calls[0][0]).toContain('名称\t说明')
        expect(writeText.mock.calls[0][0]).toContain('Alpha\t')

        // remark-github-blockquote-alert Callout 结构与安全图标
        expect(wrapper.find('.markdown-alert.markdown-alert-note').exists()).toBe(true)
        expect(wrapper.find('.markdown-alert.markdown-alert-warning').exists()).toBe(true)
        expect(wrapper.find('.markdown-alert-title').text()).toContain('NOTE')
      } finally {
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: origClipboard
        })
        wrapper.unmount()
      }
    })

    it('protects currency $5 / $5 和 $10 / $10.50 from remark-math while lazily rendering real inline & display math with KaTeX + copy-tex', async () => {
      // 1) 货币金额绝不误判为公式
      expect(protectCurrencyDollars('费用为 $5 和 $10，含税 $10.50，代码 `$5` 不改')).toBe(
        '费用为 \\$5 和 \\$10，含税 \\$10.50，代码 `$5` 不改'
      )

      const currencyWrapper = mount(V2MarkdownContent, {
        props: { source: '单价 $5，区间 $5 和 $10，总计 $10.50。' }
      })
      await flushPromises()
      expect(currencyWrapper.find('[data-testid="v2-math-inline"]').exists()).toBe(false)
      expect(currencyWrapper.find('[data-testid="v2-math-display"]').exists()).toBe(false)
      expect(currencyWrapper.text()).toContain('$5 和 $10')
      expect(currencyWrapper.text()).toContain('$10.50')
      currencyWrapper.unmount()

      // 2) 真实行内公式与块级公式通过懒加载 KaTeX + copy-tex 渲染
      const mathWrapper = mount(V2MarkdownContent, {
        props: {
          source: '行内公式 $x^2 + 1$ 以及价格 $5 和 $10。\n\n$$\nE = mc^2\n$$'
        }
      })
      await vi.waitFor(
        () => {
          expect(mathWrapper.get('[data-testid="v2-math-inline"]').attributes('data-katex-ready')).toBe('true')
          expect(mathWrapper.get('[data-testid="v2-math-display"]').attributes('data-katex-ready')).toBe('true')
        },
        { timeout: 5000 }
      )

      const inlineMath = mathWrapper.get('[data-testid="v2-math-inline"]')
      const displayMath = mathWrapper.get('[data-testid="v2-math-display"]')
      expect(inlineMath.html()).toContain('katex')
      expect(inlineMath.html()).toContain('application/x-tex')
      expect(displayMath.html()).toContain('katex-display')
      expect(mathWrapper.text()).toContain('$5 和 $10')
      mathWrapper.unmount()
    })

    it('renders unknown raw HTML as visible literal text, downgrades Markdown images to zero-network placeholders, blocks XSS, enforces 256 KiB / 2 MiB clamp & 12 pathological payloads < 1500ms', () => {
      const md = [
        '可见标签：<CustomTag attr="1">保留文本</CustomTag>',
        '',
        '<script>window.__xss=1</script>',
        '<iframe src="https://evil.example"></iframe>',
        '![外部追踪图](https://evil.example/tracker.png)',
        '[bad-js](javascript:alert(1))',
        '[bad-file](file:///C:/Windows/win.ini)',
        '[ok](https://example.com/safe)'
      ].join('\n')

      const html = renderMarkdownToSafeHtml(md)
      const container = document.createElement('div')
      container.innerHTML = html

      // 未知原生 HTML 退化为可见字面文本（不吞字、不执行）
      expect(container.textContent).toContain('<CustomTag attr="1">保留文本</CustomTag>')
      // 严禁危险标签与远程 <img>
      expect(container.querySelectorAll('script, iframe, img, svg, object, embed, form')).toHaveLength(0)
      expect(container.querySelector('.v2-md-image-placeholder')?.textContent).toBe('[图片: 外部追踪图]')

      // 仅白名单外链保留 <a>
      const anchors = Array.from(container.querySelectorAll('a'))
      expect(anchors).toHaveLength(1)
      expect(anchors[0].getAttribute('href')).toBe('https://example.com/safe')
      expect(html).not.toContain('javascript:')
      expect(html).not.toContain('file:///')

      // 256 KiB 默认截断 vs 2 MiB 展开上限
      const over256k = `${'a'.repeat(300_000)}\n\n**TAIL_630**`
      expect(renderMarkdownToSafeHtml(over256k, BOT_MAX_INLINE_TEXT_BYTES)).not.toContain('TAIL_630')
      expect(renderMarkdownToSafeHtml(over256k, BOT_FULL_TEXT_EXPAND_MAX_BYTES)).toContain('<strong>TAIL_630</strong>')

      // 12 组 256 KiB 病态 Markdown 载荷全部 < 1500ms
      const payloads = [
        '['.repeat(262_144),
        '('.repeat(262_144),
        '`'.repeat(262_144),
        '*'.repeat(262_144),
        '_'.repeat(262_144),
        '~'.repeat(262_144),
        '|'.repeat(262_144),
        '[a]('.repeat(65_000),
        '[a](('.repeat(50_000),
        `${'[a](https://x('.repeat(8_000)}${')'.repeat(8_000)}`,
        '```foo bar\n'.repeat(15_000),
        '```a`b\n'.repeat(15_000)
      ]
      for (const payload of payloads) {
        const t0 = performance.now()
        const hast = parseMarkdownToHast(payload)
        const elapsedMs = performance.now() - t0
        expect(hast.type).toBe('root')
        expect(elapsedMs).toBeLessThan(1500)
      }
    })

    it('enforces WindowPort.openExternalUrl whitelist across Web, Tauri, Mock adapters and intercepts Markdown link clicks without isTauri branches', async () => {
      // 1) 共享白名单函数 sanitizeExternalUrl
      expect(sanitizeExternalUrl('https://example.com/docs?a=1')).toBe('https://example.com/docs?a=1')
      expect(sanitizeExternalUrl('http://localhost:8088/v2')).toBe('http://localhost:8088/v2')
      expect(sanitizeExternalUrl('mailto:team@example.com')).toBe('mailto:team@example.com')
      expect(sanitizeExternalUrl('javascript:alert(1)')).toBeNull()
      expect(sanitizeExternalUrl('file:///etc/passwd')).toBeNull()
      expect(sanitizeExternalUrl('data:text/html,<script>1</script>')).toBeNull()
      expect(sanitizeExternalUrl('https://example.com/has space')).toBeNull()
      expect(sanitizeExternalUrl('https://example.com/\x00bad')).toBeNull()
      expect(sanitizeExternalUrl(`https://example.com/${'a'.repeat(MAX_EXTERNAL_URL_CHARS)}`)).toBeNull()

      // 2) Web 适配器
      const webOpen = vi.fn()
      const webPort = createWebWindowPort({ openFn: webOpen })
      expect(await webPort.openExternalUrl('https://example.com/web')).toBe(true)
      expect(webOpen).toHaveBeenCalledWith('https://example.com/web', '_blank', 'noopener,noreferrer')
      expect(await webPort.openExternalUrl('file:///etc/passwd')).toBe(false)
      expect(webOpen).toHaveBeenCalledTimes(1)

      // 3) Tauri 适配器（Windows 与 Android 均通过 plugin-opener 接缝打开）
      const nativeOpener = vi.fn(async (_url: string) => {})
      for (const rp of ['tauri-windows', 'tauri-android'] as const) {
        nativeOpener.mockClear()
        const tauriPort = createTauriWindowPort(createPlatformContext(rp), {
          getByLabel: vi.fn(async () => null),
          create: vi.fn(),
          openExternalUrl: nativeOpener
        })
        expect(await tauriPort.openExternalUrl('https://example.com/native')).toBe(true)
        expect(nativeOpener).toHaveBeenCalledWith('https://example.com/native')
        expect(await tauriPort.openExternalUrl('javascript:void(0)')).toBe(false)
        expect(nativeOpener).toHaveBeenCalledTimes(1)
      }

      // 4) Mock 适配器 + V2MarkdownContent 链接点击拦截
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      bindV2CoreContext(platform)

      const parentClick = vi.fn()
      const wrapper = mount({
        components: { V2MarkdownContent },
        template: '<div @click="onParent"><V2MarkdownContent source="[前往文档](https://example.com/guide)" /></div>',
        setup() {
          return { onParent: parentClick }
        }
      })
      await wrapper.get('a').trigger('click')
      await flushPromises()
      expect(parentClick).not.toHaveBeenCalled()
      expect(platform.mockControls!.getOpenedExternalUrls()).toEqual(['https://example.com/guide'])
      wrapper.unmount()
    })
  })

  // =========================================================================
  // Group 2 — RichBlockViewers (@pierre/highlights, V2StaticHtmlFrame, pele, papaparse)
  // =========================================================================
  describe('Group 2: RichBlockViewers & papaparse', () => {
    it('highlights code asynchronously via @pierre/highlights WASM, skips > 50 KiB to plain text, supports Wrap, Copy, >40-line collapse, and closed ```html Code|Preview', async () => {
      const writeText = vi.fn(async (_text: string) => {})
      const origClipboard = navigator.clipboard
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText }
      })

      try {
        // 1) @pierre/highlights WASM 高亮 + 50 KiB 护栏
        const lines50 = Array.from({ length: 45 }, (_, idx) => `export const line${idx} = ${idx}`).join('\n')
        const codeWrapper = mount(V2CodeBlock, {
          props: { code: lines50, language: 'ts', closed: true }
        })
        await vi.waitFor(
          () => {
            expect(codeWrapper.get('pre.v2-md-pre').attributes('data-highlighted')).toBe('true')
          },
          { timeout: 5000 }
        )

        expect(codeWrapper.get('[data-testid="v2-code-block-lang"]').text()).toBe('TypeScript')

        // > 40 行默认折叠，支持展开与收起
        expect(codeWrapper.find('[data-testid="v2-code-block-toggle-collapse"]').exists()).toBe(true)
        expect(codeWrapper.find('[data-testid="v2-code-block-expand-footer"]').exists()).toBe(true)
        await codeWrapper.get('[data-testid="v2-code-block-toggle-collapse"]').trigger('click')
        expect(codeWrapper.find('[data-testid="v2-code-block-expand-footer"]').exists()).toBe(false)

        // Wrap 折行切换
        expect(codeWrapper.get('pre.v2-md-pre').classes()).not.toContain('is-wrapped')
        await codeWrapper.get('[data-testid="v2-code-block-wrap"]').trigger('click')
        expect(codeWrapper.get('pre.v2-md-pre').classes()).toContain('is-wrapped')

        // 语义化复制按钮复制完整源码
        await codeWrapper.get('[data-testid="v2-code-block-copy"]').trigger('click')
        await flushPromises()
        expect(writeText).toHaveBeenCalledWith(lines50)
        codeWrapper.unmount()

        // > 50 KiB 跳过高亮降级纯文本
        const oversizedCode = `const big = "${'x'.repeat(HIGHLIGHT_MAX_BYTES + 20)}"`
        expect(await highlightCodeLines(oversizedCode, 'ts')).toBeNull()
        const bigWrapper = mount(V2CodeBlock, {
          props: { code: oversizedCode, language: 'ts' }
        })
        await flushPromises()
        expect(bigWrapper.get('pre.v2-md-pre').attributes('data-highlighted')).toBe('false')
        bigWrapper.unmount()

        // 2) 闭合 <!doctype html> 围栏展示 Code | Preview，未闭合围栏不展示 Preview
        const rawHtmlDoc =
          '<!DOCTYPE html><html><head><link rel="stylesheet" href="https://evil.example/a.css"><base href="https://evil.example/"></head><body><h1>Hello</h1><script>alert(1)</script><iframe src="https://evil.example"></iframe><form action="https://evil.example"><button formaction="https://evil.example">go</button></form><img srcset="https://evil.example/a.png 1x" onerror="alert(2)"><a ping="https://evil.example">x</a></body></html>'

        const unclosedHtml = mount(V2CodeBlock, {
          props: { code: rawHtmlDoc, language: 'html', closed: false }
        })
        expect(unclosedHtml.find('[data-testid="v2-code-html-tab-preview"]').exists()).toBe(false)
        unclosedHtml.unmount()

        const closedHtml = mount(V2CodeBlock, {
          props: { code: rawHtmlDoc, language: 'html', closed: true }
        })
        await closedHtml.get('[data-testid="v2-code-html-tab-preview"]').trigger('click')
        const iframe = closedHtml.get('[data-testid="v2-static-html-iframe"]')
        expect(iframe.attributes('sandbox')).toBe('')
        expect(iframe.attributes('referrerpolicy')).toBe('no-referrer')
        const srcdoc = iframe.attributes('srcdoc') ?? ''
        expect(srcdoc).toContain(
          `<head><meta http-equiv="Content-Security-Policy" content="${STATIC_HTML_CSP_CONTENT}">`
        )
        expect(srcdoc).not.toContain('<script')
        expect(srcdoc).not.toContain('<iframe')
        expect(srcdoc).not.toContain('<form')
        expect(srcdoc).not.toContain('<link')
        expect(srcdoc).not.toContain('<base')
        expect(srcdoc).not.toContain('srcset=')
        expect(srcdoc).not.toContain('ping=')
        expect(srcdoc).not.toContain('formaction=')
        expect(srcdoc).not.toContain('onerror=')
        expect(srcdoc).toContain('<h1>Hello</h1>')
        closedHtml.unmount()

        // 独立检验无 <head> 文档也会自动创建 <head> 并在首部注入 CSP
        const fragmentSafeDoc = buildSafeStaticHtmlDocument('<div>Safe</div><script>evil()</script>')
        expect(fragmentSafeDoc).toContain(
          `<head><meta http-equiv="Content-Security-Policy" content="${STATIC_HTML_CSP_CONTENT}">`
        )
        expect(fragmentSafeDoc).not.toContain('<script')

        const frameWrapper = mount(V2StaticHtmlFrame, {
          props: { html: '<html><body><p>Preview</p></body></html>' }
        })
        expect(frameWrapper.get('iframe').attributes('sandbox')).toBe('')
        frameWrapper.unmount()
      } finally {
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: origClipboard
        })
      }
    })

    it('renders Mermaid diagrams via pele/lazy, sanitizes SVG with DOMPurify, emits lightbox on click, and falls back to source on syntax error', async () => {
      // 1) DOMPurify SVG 二次净化严禁 foreignObject/script/iframe/on*
      const dirtySvg =
        '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><div>bad</div></foreignObject><script>alert(1)</script><rect width="10" height="10" onclick="alert(2)" /></svg>'
      const cleanSvg = sanitizeMermaidSvg(dirtySvg)
      expect(cleanSvg).not.toContain('foreignObject')
      expect(cleanSvg).not.toContain('<script')
      expect(cleanSvg).not.toContain('onclick')
      expect(cleanSvg).toContain('<rect')

      // 2) 合法 Mermaid 流程图渲染、切换源码、点击触发灯箱
      const validMermaid = mount(V2MermaidBlock, {
        props: {
          code: 'flowchart LR\n  A[Start] --> B[End]'
        }
      })
      await flushPromises()
      await new Promise((r) => setTimeout(r, 40))
      await flushPromises()

      expect(validMermaid.find('[data-testid="v2-mermaid-error"]').exists()).toBe(false)
      const diagram = validMermaid.get('[data-testid="v2-mermaid-diagram"]')
      expect(diagram.find('svg').exists()).toBe(false)
      const mermaidImg = diagram.get('[data-testid="v2-mermaid-img"]')
      const mermaidSrc = mermaidImg.attributes('src') ?? ''
      expect(mermaidSrc.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true)
      const decodedMermaidSvg = decodeURIComponent(mermaidSrc.slice('data:image/svg+xml;charset=utf-8,'.length))
      expect(decodedMermaidSvg).toContain('<svg')
      expect(decodedMermaidSvg).not.toContain('foreignObject')

      await diagram.trigger('click')
      const emitted = validMermaid.emitted('open-lightbox')
      expect(emitted).toHaveLength(1)
      expect(emitted?.[0]?.[0]).toMatchObject({ kind: 'svg' })

      await validMermaid.get('[data-testid="v2-mermaid-tab-source"]').trigger('click')
      expect(validMermaid.get('[data-testid="v2-mermaid-source"]').text()).toContain('A[Start] --> B[End]')
      validMermaid.unmount()

      // 3) 语法错误优雅回退源码
      const invalidMermaid = mount(V2MermaidBlock, {
        props: {
          code: 'not_a_valid_diagram @@@ ###'
        }
      })
      await flushPromises()
      await new Promise((r) => setTimeout(r, 40))
      await flushPromises()

      expect(invalidMermaid.find('[data-testid="v2-mermaid-error"]').exists()).toBe(true)
      expect(invalidMermaid.get('[data-testid="v2-mermaid-source"]').text()).toContain('not_a_valid_diagram')
      invalidMermaid.unmount()
    })

    it('parses CSV & TSV via papaparse up to 1 MiB and automatically falls back to plain text above 1 MiB', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      bindV2CoreContext(platform)

      const csvAtt: MixedAttachmentItem = {
        kind: 'FILE',
        attachmentId: 'att_csv_1',
        fileName: 'report.csv',
        contentType: 'text/csv',
        byteSize: 128
      }
      vi.spyOn(platform.file, 'readAttachmentText').mockResolvedValueOnce(
        'Name,Note,Score\n"Alice","Hello, World",98\n"Bob","Line ""Q""",95'
      )

      const csvWrapper = mount(V2FilePreviewDialog, {
        props: { attachment: csvAtt, roomId: 'room_630' }
      })
      await flushPromises()

      const table = document.body.querySelector('[data-testid="v2-file-preview-csv-table"]')
      expect(table).not.toBeNull()
      expect(table!.textContent).toContain('Hello, World')
      expect(table!.textContent).toContain('Line "Q"')
      csvWrapper.unmount()

      // TSV
      const tsvAtt: MixedAttachmentItem = {
        kind: 'FILE',
        attachmentId: 'att_tsv_1',
        fileName: 'metrics.tsv',
        contentType: 'text/tab-separated-values',
        byteSize: 64
      }
      vi.spyOn(platform.file, 'readAttachmentText').mockResolvedValueOnce('Key\tValue\nLatency\t12ms')
      const tsvWrapper = mount(V2FilePreviewDialog, {
        props: { attachment: tsvAtt, roomId: 'room_630' }
      })
      await flushPromises()
      const tsvTable = document.body.querySelector('[data-testid="v2-file-preview-csv-table"]')
      expect(tsvTable?.querySelectorAll('th')).toHaveLength(2)
      expect(tsvTable?.textContent).toContain('12ms')
      tsvWrapper.unmount()

      // > 1 MiB CSV 自动降级纯文本
      const bigCsvAtt: MixedAttachmentItem = {
        kind: 'FILE',
        attachmentId: 'att_csv_big',
        fileName: 'huge.csv',
        contentType: 'text/csv',
        byteSize: CSV_TABLE_PREVIEW_MAX_BYTES + 10
      }
      vi.spyOn(platform.file, 'readAttachmentText').mockResolvedValueOnce('col1,col2\n1,2')
      const bigCsvWrapper = mount(V2FilePreviewDialog, {
        props: { attachment: bigCsvAtt, roomId: 'room_630' }
      })
      await flushPromises()
      expect(document.body.querySelector('[data-testid="v2-file-preview-csv-fallback"]')).not.toBeNull()
      expect(document.body.querySelector('[data-testid="v2-file-preview-csv-table"]')).toBeNull()
      bigCsvWrapper.unmount()
    })
  })

  // =========================================================================
  // Group 3 — ChatOverlayViewers & Regression Protection
  // =========================================================================
  describe('Group 3: ChatOverlayViewers (Lightbox, FilePreviewDialog, PDF boundary & run.progress)', () => {
    it('opens V2ImageLightbox for loaded message images with panzoom zoom/reset, ←/→ navigation, download original, Mermaid SVG lightbox, Esc & room-switch close', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      bindV2CoreContext(platform)

      const openOrSaveSpy = vi.spyOn(platform.file, 'openOrSaveAttachment').mockResolvedValue(undefined)
      const roomA = makeRoomView({ roomId: 'room_a' })
      const roomB = makeRoomView({ roomId: 'room_b', displayName: 'Room B' })

      const multiImageMsg = makeMessageItem({
        messageId: 'm_imgs',
        senderType: 'HUMAN',
        senderId: 'usr_alice_01',
        isSelf: true,
        kind: 'MIXED',
        body: {
          text: '**human-plain**',
          attachments: [
            { kind: 'IMAGE', attachmentId: 'img_1', fileName: 'one.png', contentType: 'image/png', byteSize: 512 },
            { kind: 'IMAGE', attachmentId: 'img_2', fileName: 'two.png', contentType: 'image/png', byteSize: 768 },
            { kind: 'IMAGE', attachmentId: 'img_3', fileName: 'three.png', contentType: 'image/png', byteSize: 900 }
          ]
        }
      })

      const wrapper = mount(V2ChatPane, {
        props: {
          room: roomA,
          timeline: [multiImageMsg],
          hasMore: false,
          loadingHistory: false,
          currentUserId: 'usr_alice_01'
        }
      })

      try {
        // 真人正文维持纯文本
        expect(wrapper.get('[data-testid="v2-msg-text-m_imgs"]').text()).toBe('**human-plain**')
        expect(wrapper.find('strong').exists()).toBe(false)

        // 仅加载前两张图片（第 3 张未加载，不进入灯箱列表）
        await wrapper.get('[data-testid="v2-attachment-load-img_1"]').trigger('click')
        await wrapper.get('[data-testid="v2-attachment-load-img_2"]').trigger('click')
        await flushPromises()

        // 点击第 1 张已加载图片 -> 打开灯箱，页码 1 / 2
        await wrapper.get('[data-testid="v2-attachment-img-img_1"]').trigger('click')
        await flushPromises()

        expect(document.body.querySelector('[data-testid="v2-image-lightbox"]')).not.toBeNull()
        expect(document.body.querySelector('[data-testid="v2-lightbox-counter"]')?.textContent?.trim()).toBe('1 / 2')
        expect(document.body.querySelector('[data-testid="v2-lightbox-title"]')?.textContent?.trim()).toBe('one.png')

        // 缩放与重置
        const zoomInBtn = document.body.querySelector('[data-testid="v2-lightbox-zoom-in"]') as HTMLButtonElement
        const resetBtn = document.body.querySelector('[data-testid="v2-lightbox-reset"]') as HTMLButtonElement
        zoomInBtn.click()
        await flushPromises()
        expect(document.body.querySelector('[data-testid="v2-lightbox-scale"]')?.textContent).not.toBe('100%')
        resetBtn.click()
        await flushPromises()
        expect(document.body.querySelector('[data-testid="v2-lightbox-scale"]')?.textContent).toBe('100%')

        // 键盘 ArrowRight 切到第 2 张
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }))
        await flushPromises()
        expect(document.body.querySelector('[data-testid="v2-lightbox-counter"]')?.textContent?.trim()).toBe('2 / 2')
        expect(document.body.querySelector('[data-testid="v2-lightbox-title"]')?.textContent?.trim()).toBe('two.png')

        // 点击下载原图 -> 调用 openOrSaveAttachment('img_2')
        const dlBtn = document.body.querySelector('[data-testid="v2-lightbox-download"]') as HTMLButtonElement
        dlBtn.click()
        await flushPromises()
        expect(openOrSaveSpy).toHaveBeenCalledWith('img_2', expect.any(Number), expect.any(AbortSignal))

        // Esc 关闭灯箱
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
        await flushPromises()
        expect(document.body.querySelector('[data-testid="v2-image-lightbox"]')).toBeNull()

        // 再次打开后切房 -> 自动关闭灯箱
        await wrapper.get('[data-testid="v2-attachment-img-img_1"]').trigger('click')
        await flushPromises()
        expect(document.body.querySelector('[data-testid="v2-image-lightbox"]')).not.toBeNull()
        await wrapper.setProps({ room: roomB, timeline: [] })
        await flushPromises()
        expect(document.body.querySelector('[data-testid="v2-image-lightbox"]')).toBeNull()
      } finally {
        wrapper.unmount()
      }

      // 独立验证 SVG 模式灯箱（Mermaid 放大，SVG-as-Image 隔离渲染）
      const svgLb = mount(V2ImageLightbox, {
        props: {
          state: {
            initialIndex: 0,
            items: [{ kind: 'svg', svgMarkup: '<svg><circle r="5" /></svg>', title: '架构图' }]
          }
        }
      })
      await flushPromises()
      const svgContainer = document.body.querySelector('[data-testid="v2-lightbox-svg"]')
      expect(svgContainer?.querySelector('svg')).toBeNull()
      const svgImg = document.body.querySelector('[data-testid="v2-lightbox-svg-img"]') as HTMLImageElement | null
      expect(svgImg?.getAttribute('src')?.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true)
      expect(document.body.querySelector('[data-testid="v2-lightbox-download"]')).toBeNull()
      svgLb.unmount()
    })

    it('previews .md / code / .csv / .html via memory-only readAttachmentText (0 IDB writes), handles > 2 MiB & 410, hides preview for .pdf, and keeps run.progress plain text', async () => {
      // 1) filePreviewPolicy 扩展名路由
      expect(resolveFilePreviewPolicy('README.md', 'text/markdown')).toMatchObject({
        kind: 'markdown',
        canPreview: true,
        badge: 'MD'
      })
      expect(resolveFilePreviewPolicy('index.html', 'text/html')).toMatchObject({
        kind: 'html',
        canPreview: true,
        badge: 'HTML'
      })
      expect(resolveFilePreviewPolicy('main.ts', 'text/plain')).toMatchObject({
        kind: 'code',
        canPreview: true,
        badge: 'CODE',
        language: 'typescript'
      })
      expect(resolveFilePreviewPolicy('data.csv', 'text/csv')).toMatchObject({
        kind: 'csv',
        canPreview: true,
        badge: 'CSV'
      })
      expect(resolveFilePreviewPolicy('manual.pdf', 'application/pdf')).toMatchObject({
        kind: 'none',
        canPreview: false,
        badge: 'PDF'
      })
      expect(resolveFilePreviewPolicy('archive.zip', 'application/zip')).toMatchObject({
        kind: 'none',
        canPreview: false,
        badge: 'FILE'
      })

      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      bindV2CoreContext(platform)

      const upsertAttMetaSpy = vi.spyOn(platform.storage, 'upsertAttachmentMeta')
      const readTextSpy = vi.spyOn(platform.file, 'readAttachmentText').mockImplementation(async (params) => {
        if (params.attachmentId === 'att_md') {
          return '# 设计文档\n\n```mermaid\nflowchart LR\n  A --> B\n```'
        }
        if (params.attachmentId === 'att_ts') {
          return 'export const version = 630'
        }
        if (params.attachmentId === 'att_html') {
          return '<!DOCTYPE html><html><body><h2>Static Preview</h2><script>bad()</script></body></html>'
        }
        if (params.attachmentId === 'att_410') {
          throw new V2HttpError(410, 'ATTACHMENT_EXPIRED', 'expired', 'req_410')
        }
        return ''
      })

      const roomA = makeRoomView({ roomId: 'room_files_a' })
      const roomB = makeRoomView({ roomId: 'room_files_b', displayName: 'Room B' })

      const filesMsg = makeMessageItem({
        messageId: 'm_files',
        kind: 'MIXED',
        body: {
          text: '附件清单',
          attachments: [
            { kind: 'FILE', attachmentId: 'att_md', fileName: 'spec.md', contentType: 'text/markdown', byteSize: 256 },
            { kind: 'FILE', attachmentId: 'att_ts', fileName: 'index.ts', contentType: 'text/plain', byteSize: 128 },
            { kind: 'FILE', attachmentId: 'att_html', fileName: 'card.html', contentType: 'text/html', byteSize: 200 },
            {
              kind: 'FILE',
              attachmentId: 'att_pdf',
              fileName: 'doc.pdf',
              contentType: 'application/pdf',
              byteSize: 4096
            },
            {
              kind: 'FILE',
              attachmentId: 'att_big',
              fileName: 'giant.log',
              contentType: 'text/plain',
              byteSize: FILE_PREVIEW_MAX_BYTES + 1
            },
            {
              kind: 'FILE',
              attachmentId: 'att_410',
              fileName: 'old.json',
              contentType: 'application/json',
              byteSize: 64
            }
          ]
        }
      })

      const runProgress: V2RunProgressEntry[] = [
        {
          key: 'room_files_a::m_trig::bot_630',
          roomId: 'room_files_a',
          triggerMessageId: 'm_trig',
          botId: 'bot_630',
          phase: 'thinking',
          text: '**progress-plain** <script>nope</script>',
          chunkSeq: 1,
          firstSeenOrder: 1
        }
      ]

      const wrapper = mount(V2ChatPane, {
        props: {
          room: roomA,
          timeline: [filesMsg],
          runProgress,
          hasMore: false,
          loadingHistory: false,
          currentUserId: 'usr_alice_01'
        }
      })

      try {
        // run.progress 保持纯文本轻渲染（whitespace-pre-wrap，无 Markdown 解析）
        const progressEl = wrapper.get('[data-testid="v2-run-progress-text-m_trig-bot_630"]')
        expect(progressEl.text()).toBe('**progress-plain** <script>nope</script>')
        expect(progressEl.find('strong').exists()).toBe(false)

        // 徽标展示正确；.pdf 绝无「预览」按钮
        expect(wrapper.get('[data-testid="v2-file-badge-att_md"]').text().trim()).toBe('MD')
        expect(wrapper.get('[data-testid="v2-file-badge-att_ts"]').text().trim()).toBe('CODE')
        expect(wrapper.get('[data-testid="v2-file-badge-att_html"]').text().trim()).toBe('HTML')
        expect(wrapper.get('[data-testid="v2-file-badge-att_pdf"]').text().trim()).toBe('PDF')
        expect(wrapper.find('[data-testid="v2-attachment-preview-att_pdf"]').exists()).toBe(false)
        expect(wrapper.find('[data-testid="v2-attachment-open-att_pdf"]').exists()).toBe(true)

        // 1) 预览 .md + 源码切换 + Mermaid 二次叠加灯箱（z-60 在 z-50 上方）
        await wrapper.get('[data-testid="v2-attachment-preview-att_md"]').trigger('click')
        await flushPromises()
        await new Promise((r) => setTimeout(r, 40))
        await flushPromises()

        expect(document.body.querySelector('[data-testid="v2-file-preview-markdown"]')?.innerHTML).toContain(
          '<h1>设计文档</h1>'
        )
        const mermaidStage = document.body.querySelector('[data-testid="v2-mermaid-diagram"]') as HTMLElement | null
        expect(mermaidStage).not.toBeNull()
        mermaidStage!.click()
        await flushPromises()
        expect(document.body.querySelector('[data-testid="v2-image-lightbox"]')).not.toBeNull()
        expect(document.body.querySelector('[data-testid="v2-file-preview-dialog"]')).not.toBeNull()

        // 第一次 Esc 仅关闭灯箱，第二次 Esc 关闭文件预览弹层
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
        await flushPromises()
        expect(document.body.querySelector('[data-testid="v2-image-lightbox"]')).toBeNull()
        expect(document.body.querySelector('[data-testid="v2-file-preview-dialog"]')).not.toBeNull()

        // 切到源码标签再关闭
        ;(document.body.querySelector('[data-testid="v2-file-preview-tab-source"]') as HTMLButtonElement).click()
        await flushPromises()
        expect(document.body.querySelector('[data-testid="v2-file-preview-markdown"]')).toBeNull()
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
        await flushPromises()
        expect(document.body.querySelector('[data-testid="v2-file-preview-dialog"]')).toBeNull()

        // 2) 预览 .html（V2StaticHtmlFrame 静态安全预览）
        await wrapper.get('[data-testid="v2-attachment-preview-att_html"]').trigger('click')
        await flushPromises()
        const htmlIframe = document.body.querySelector('[data-testid="v2-static-html-iframe"]')
        expect(htmlIframe?.getAttribute('sandbox')).toBe('')
        expect(htmlIframe?.getAttribute('srcdoc')).toContain('<h2>Static Preview</h2>')
        expect(htmlIframe?.getAttribute('srcdoc')).not.toContain('<script')

        // 切房自动关闭文件预览并释放内存
        await wrapper.setProps({ room: roomB, timeline: [] })
        await flushPromises()
        expect(document.body.querySelector('[data-testid="v2-file-preview-dialog"]')).toBeNull()

        // 切回房间测试 > 2 MiB 前置拦截（0 次 readAttachmentText）与 410 错误态
        await wrapper.setProps({ room: roomA, timeline: [filesMsg] })
        await flushPromises()
        const callsBeforeBig = readTextSpy.mock.calls.length
        await wrapper.get('[data-testid="v2-attachment-preview-att_big"]').trigger('click')
        await flushPromises()
        expect(readTextSpy.mock.calls.length).toBe(callsBeforeBig)
        expect(document.body.querySelector('[data-testid="v2-file-preview-oversized"]')).not.toBeNull()
        ;(document.body.querySelector('[data-testid="v2-file-preview-close"]') as HTMLButtonElement).click()
        await flushPromises()

        await wrapper.get('[data-testid="v2-attachment-preview-att_410"]').trigger('click')
        await flushPromises()
        expect(document.body.querySelector('[data-testid="v2-file-preview-error"]')?.textContent).toContain('410')

        // 全程 H5 FILE 零 IDB 写入
        expect(upsertAttMetaSpy).not.toHaveBeenCalled()
      } finally {
        wrapper.unmount()
      }
    })
  })

  // =========================================================================
  // MF-8: R1 Review Mandatory Fixes (MF-1..MF-6) & Targeted Behavioral Tests
  // =========================================================================
  describe('R1 Review Mandatory Fixes (MF-1..MF-6 & Behavioral Assertions)', () => {
    it('MF-1: injects CSP <meta> as doc.head.firstElementChild via DOM even with fake <head> text/comments or missing <head>', () => {
      const fakeHeadInBody =
        '<!-- <head>fake</head> --><html><body><p>literal &lt;head&gt; tag</p><div data-note="<head>">ok</div></body></html>'
      const out1 = buildSafeStaticHtmlDocument(fakeHeadInBody)
      const doc1 = new DOMParser().parseFromString(out1, 'text/html')
      const first1 = doc1.head?.firstElementChild
      expect(first1?.tagName.toLowerCase()).toBe('meta')
      expect(first1?.getAttribute('http-equiv')).toBe('Content-Security-Policy')
      expect(first1?.getAttribute('content')).toBe(STATIC_HTML_CSP_CONTENT)
      expect(doc1.body?.textContent).toContain('literal <head> tag')

      const withoutHead = '<html><body><style>p{color:blue}</style><p>body only</p></body></html>'
      const out2 = buildSafeStaticHtmlDocument(withoutHead)
      const doc2 = new DOMParser().parseFromString(out2, 'text/html')
      const first2 = doc2.head?.firstElementChild
      expect(first2?.tagName.toLowerCase()).toBe('meta')
      expect(first2?.getAttribute('http-equiv')).toBe('Content-Security-Policy')
      expect(first2?.getAttribute('content')).toBe(STATIC_HTML_CSP_CONTENT)
    })

    it('MF-2: strips non-fragment href and target on <a> and <area> while preserving pure in-page #section-1 anchor', () => {
      const html = [
        '<!DOCTYPE html><html><body>',
        '<a id="frag" href="#section-1" target="_blank">Jump</a>',
        '<a id="ext" href="https://evil.example/phish" target="_top">External</a>',
        '<a id="proto" href="//evil.example/rel" target="_blank">ProtocolRel</a>',
        '<a id="path" href="/internal/admin" target="_self">Path</a>',
        '<a id="rel" href="other.html">Rel</a>',
        '<a id="mail" href="mailto:test@example.com">Mail</a>',
        '<a id="empty-hash" href="#">EmptyHash</a>',
        '<map name="m">',
        '  <area id="area-frag" href="#section-2" target="_blank" shape="rect" coords="0,0,10,10">',
        '  <area id="area-ext" href="https://evil.example/area" target="_blank" shape="rect" coords="0,0,10,10">',
        '</map>',
        '</body></html>'
      ].join('\n')

      const safe = buildSafeStaticHtmlDocument(html)
      const doc = new DOMParser().parseFromString(safe, 'text/html')

      const frag = doc.getElementById('frag')
      expect(frag?.getAttribute('href')).toBe('#section-1')
      expect(frag?.hasAttribute('target')).toBe(false)

      for (const id of ['ext', 'proto', 'path', 'rel', 'mail', 'empty-hash']) {
        const el = doc.getElementById(id)
        expect(el?.hasAttribute('href')).toBe(false)
        expect(el?.hasAttribute('target')).toBe(false)
      }

      const areaFrag = doc.getElementById('area-frag')
      expect(areaFrag?.getAttribute('href')).toBe('#section-2')
      expect(areaFrag?.hasAttribute('target')).toBe(false)

      const areaExt = doc.getElementById('area-ext')
      expect(areaExt?.hasAttribute('href')).toBe(false)
      expect(areaExt?.hasAttribute('target')).toBe(false)
    })

    it('MF-3: hardens sanitizeMermaidSvg against image/feImage/animate*/set and non-fragment href/xlink:href while preserving native <style> and standalone SVG attributes', () => {
      const maliciousSvg = [
        '<svg xmlns:xlink="http://www.w3.org/1999/xlink" class="diagram-custom" style="max-width: 100%;">',
        '  <style>',
        '    .pele-node rect { fill: #f7f9fc; filter: url(#shadow); }',
        '    path.edge { stroke: #64748b; }',
        '  </style>',
        '  <defs>',
        '    <linearGradient id="base-grad"><stop offset="0%" stop-color="#fff" /></linearGradient>',
        '    <linearGradient id="good-ref" href="#base-grad" />',
        '    <linearGradient id="bad-ref" href="https://evil.example/sprite.svg#icon" xlink:href="https://evil.example/x.svg#y" />',
        '  </defs>',
        '  <image href="https://evil.example/pixel.png" width="10" height="10" />',
        '  <filter id="f"><feImage xlink:href="https://evil.example/fe.png" /></filter>',
        '  <rect width="40" height="20" onclick="alert(1)">',
        '    <animate attributeName="x" from="0" to="10" dur="1s" />',
        '    <animateTransform attributeName="transform" type="rotate" from="0" to="360" dur="1s" />',
        '    <animateMotion path="M0,0 L10,10" dur="1s" />',
        '    <set attributeName="fill" to="red" />',
        '  </rect>',
        '</svg>'
      ].join('\n')

      const cleaned = sanitizeMermaidSvg(maliciousSvg)
      const lower = cleaned.toLowerCase()
      expect(lower).not.toContain('<image')
      expect(lower).not.toContain('<feimage')
      expect(lower).not.toContain('<animate')
      expect(lower).not.toContain('<animatetransform')
      expect(lower).not.toContain('<animatemotion')
      expect(lower).not.toContain('<set')
      expect(lower).not.toContain('onclick')
      expect(lower).not.toContain('evil.example')

      const doc = new DOMParser().parseFromString(cleaned, 'image/svg+xml')
      const svgRoot = doc.documentElement
      expect(svgRoot.getAttribute('xmlns')).toBe('http://www.w3.org/2000/svg')
      expect(svgRoot.getAttribute('class')?.split(/\s+/)).toEqual(expect.arrayContaining(['diagram-custom', 'pele']))
      expect(svgRoot.getAttribute('style')).toContain('--pele-bg:')
      expect(svgRoot.getAttribute('style')).toContain('--pele-accent:')
      expect(svgRoot.getAttribute('style')).toContain('max-width: 100%')

      const goodRef = doc.querySelector('#good-ref')
      expect(goodRef?.getAttribute('href')).toBe('#base-grad')
      const badRef = doc.querySelector('#bad-ref')
      expect(badRef?.hasAttribute('href')).toBe(false)
      expect(badRef?.hasAttribute('xlink:href')).toBe(false)

      const styleText = doc.querySelector('style')?.textContent ?? ''
      expect(styleText).toContain('.pele-node rect')
      expect(styleText).toContain('path.edge')
      expect(doc.querySelector('rect')).not.toBeNull()
    })

    it('MF-4: protects outside pathological bracket paragraph even when mixed with normal fenced code blocks (< 1500ms)', () => {
      const mixed = [
        '```ts',
        'export const safe = [1, 2, 3]',
        '```',
        '',
        '[a]('.repeat(60_000),
        '',
        '~~~python',
        'print("still rendered")',
        '~~~'
      ].join('\n')

      const t0 = performance.now()
      const hast = parseMarkdownToHast(mixed)
      const elapsedMs = performance.now() - t0

      expect(elapsedMs).toBeLessThan(1500)
      expect(hast.type).toBe('root')
      const html = renderMarkdownToSafeHtml(mixed)
      expect(html).toContain('class="language-ts"')
      expect(html).toContain('export const safe = [1, 2, 3]')
      expect(html).toContain('class="language-python"')
      expect(html).toContain('print("still rendered")')
    })

    it('MF-5: clicking Copy Table updates only table state without remounting or resetting sibling V2CodeBlock Wrap state', async () => {
      const writeText = vi.fn(async (_text: string) => {})
      const origClipboard = navigator.clipboard
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText }
      })

      const md = [
        '| ColA | ColB |',
        '| --- | --- |',
        '| 1 | 2 |',
        '',
        '```ts',
        'export const preserveState = true',
        '```'
      ].join('\n')

      const wrapper = mount(V2MarkdownContent, {
        props: { source: md }
      })

      try {
        // 先切换兄弟 V2CodeBlock 的 Wrap 局部状态为开启，并记录其 DOM 实例引用
        const codeBlockElBefore = wrapper.get('[data-testid="v2-code-block"]').element
        await wrapper.get('[data-testid="v2-code-block-wrap"]').trigger('click')
        expect(wrapper.get('pre.v2-md-pre').classes()).toContain('is-wrapped')

        // 点击复制表格 -> 表格按钮变为「已复制」，但兄弟 V2CodeBlock DOM 节点与 Wrap 状态保持不变
        await wrapper.get('[data-testid="v2-md-table-copy"]').trigger('click')
        await flushPromises()

        expect(writeText).toHaveBeenCalledWith('ColA\tColB\n1\t2')
        expect(wrapper.get('[data-testid="v2-md-table-copy"]').text()).toContain('已复制')
        expect(wrapper.get('[data-testid="v2-code-block"]').element).toBe(codeBlockElBefore)
        expect(wrapper.get('pre.v2-md-pre').classes()).toContain('is-wrapped')
      } finally {
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: origClipboard
        })
        wrapper.unmount()
      }
    })

    it('MF-6: initializes Panzoom once on open (even with non-zero initialIndex) and detaches tracked target/stage listeners on switch and close', async () => {
      let listenerOwner: object | null = document.createElement('div')
      while (listenerOwner && !Object.hasOwn(listenerOwner, 'addEventListener')) {
        listenerOwner = Object.getPrototypeOf(listenerOwner)
      }
      const proto = listenerOwner as EventTarget
      const targetAddSpy = vi.spyOn(proto, 'addEventListener')
      const targetRemoveSpy = vi.spyOn(proto, 'removeEventListener')

      const items = [
        { kind: 'image' as const, src: 'blob:1', title: 'first.png', attachmentId: 'i1' },
        { kind: 'image' as const, src: 'blob:2', title: 'second.png', attachmentId: 'i2' }
      ]

      const wrapper = mount(V2ImageLightbox, {
        props: {
          state: { items, initialIndex: 1 }
        }
      })
      await flushPromises()

      try {
        const panzoomAdds = targetAddSpy.mock.calls.filter(([evt]) => evt === 'panzoomchange')
        const wheelAdds = targetAddSpy.mock.calls.filter(([evt]) => evt === 'wheel')
        expect(panzoomAdds).toHaveLength(1)
        expect(wheelAdds).toHaveLength(1)
        expect(document.body.querySelector('[data-testid="v2-lightbox-counter"]')?.textContent?.trim()).toBe('2 / 2')

        // 切换到上一张：旧监听被解绑，新监听重新绑定一次
        ;(document.body.querySelector('[data-testid="v2-lightbox-prev"]') as HTMLButtonElement).click()
        await flushPromises()
        expect(targetRemoveSpy.mock.calls.filter(([evt]) => evt === 'panzoomchange')).toHaveLength(1)
        expect(targetRemoveSpy.mock.calls.filter(([evt]) => evt === 'wheel')).toHaveLength(1)
        expect(targetAddSpy.mock.calls.filter(([evt]) => evt === 'panzoomchange')).toHaveLength(2)
        expect(targetAddSpy.mock.calls.filter(([evt]) => evt === 'wheel')).toHaveLength(2)

        // 关闭（state -> null）：即便 v-if 已卸载 DOM，仍精确解绑已跟踪的 target/stage 监听
        await wrapper.setProps({ state: null })
        await flushPromises()
        expect(targetRemoveSpy.mock.calls.filter(([evt]) => evt === 'panzoomchange')).toHaveLength(2)
        expect(targetRemoveSpy.mock.calls.filter(([evt]) => evt === 'wheel')).toHaveLength(2)
      } finally {
        wrapper.unmount()
      }
    })

    it('Behavioral 7: previews att_ts code file in V2FilePreviewDialog via readAttachmentText -> V2CodeBlock with TypeScript label', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      bindV2CoreContext(platform)

      const tsSource = 'export function greet(name: string): string {\n  return "hello " + name\n}'
      const readTextSpy = vi.spyOn(platform.file, 'readAttachmentText').mockResolvedValueOnce(tsSource)

      const tsAtt: MixedAttachmentItem = {
        kind: 'FILE',
        attachmentId: 'att_ts',
        fileName: 'index.ts',
        contentType: 'text/plain',
        byteSize: tsSource.length
      }

      const wrapper = mount(V2FilePreviewDialog, {
        props: { attachment: tsAtt, roomId: 'room_630' }
      })

      try {
        await vi.waitFor(
          () => {
            expect(document.body.querySelector('[data-testid="v2-code-block-lang"]')?.textContent).toBe('TypeScript')
          },
          { timeout: 5000 }
        )
        expect(readTextSpy).toHaveBeenCalledTimes(1)
        expect(document.body.querySelector('[data-testid="v2-code-block"]')?.textContent).toContain(
          'export function greet'
        )
      } finally {
        wrapper.unmount()
      }
    })

    it('Behavioral 8: aborts pending readAttachmentText on dialog close or attachment switch and ignores late resolution/rejection', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      bindV2CoreContext(platform)

      const signals: AbortSignal[] = []
      let resolveFirst!: (val: string) => void
      let rejectSecond!: (err: Error) => void
      let callNum = 0

      vi.spyOn(platform.file, 'readAttachmentText').mockImplementation((params) => {
        callNum += 1
        if (params.signal) signals.push(params.signal)
        if (callNum === 1) {
          return new Promise<string>((resolve) => {
            resolveFirst = resolve
          })
        }
        if (callNum === 2) {
          return new Promise<string>((_resolve, reject) => {
            rejectSecond = reject
          })
        }
        return Promise.resolve('export const fresh = 3')
      })

      const att1: MixedAttachmentItem = {
        kind: 'FILE',
        attachmentId: 'att_slow_1',
        fileName: 'a.ts',
        contentType: 'text/plain',
        byteSize: 64
      }
      const att2: MixedAttachmentItem = {
        kind: 'FILE',
        attachmentId: 'att_slow_2',
        fileName: 'b.ts',
        contentType: 'text/plain',
        byteSize: 64
      }
      const att3: MixedAttachmentItem = {
        kind: 'FILE',
        attachmentId: 'att_fast_3',
        fileName: 'c.ts',
        contentType: 'text/plain',
        byteSize: 64
      }

      const wrapper = mount(V2FilePreviewDialog, {
        props: { attachment: att1, roomId: 'room_630' }
      })

      try {
        await flushPromises()
        expect(signals).toHaveLength(1)
        expect(signals[0].aborted).toBe(false)

        // 切换附件 att1 -> att2：att1 的 AbortSignal 立即中止，迟到 resolve 绝不覆盖 att2
        await wrapper.setProps({ attachment: att2 })
        await flushPromises()
        expect(signals[0].aborted).toBe(true)
        expect(signals).toHaveLength(2)

        resolveFirst('STALE_CONTENT_FROM_ATT1')
        await flushPromises()
        expect(document.body.textContent).not.toContain('STALE_CONTENT_FROM_ATT1')

        // 再切换到 att3：att2 的 AbortSignal 立即中止，迟到 reject 绝不污染 att3 成功内容
        await wrapper.setProps({ attachment: att3 })
        await flushPromises()
        expect(signals[1].aborted).toBe(true)

        rejectSecond(new V2HttpError(503, 'ATTACHMENT_UNAVAILABLE', 'late error', 'req_late'))
        await flushPromises()
        expect(document.body.querySelector('[data-testid="v2-file-preview-error"]')).toBeNull()
        expect(document.body.querySelector('[data-testid="v2-code-block"]')?.textContent).toContain(
          'export const fresh = 3'
        )
      } finally {
        wrapper.unmount()
      }
    })

    it('Behavioral 9: sessionEpoch account switch closes BOTH V2FilePreviewDialog and V2ImageLightbox', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      bindV2CoreContext(platform)

      vi.spyOn(platform.file, 'readAttachmentText').mockResolvedValue('# Account A Doc')

      const roomA = makeRoomView({ roomId: 'room_epoch' })
      const msg = makeMessageItem({
        messageId: 'm_epoch',
        kind: 'MIXED',
        body: {
          text: '切号测试',
          attachments: [
            { kind: 'IMAGE', attachmentId: 'img_ep', fileName: 'ep.png', contentType: 'image/png', byteSize: 256 },
            { kind: 'FILE', attachmentId: 'file_ep', fileName: 'ep.md', contentType: 'text/markdown', byteSize: 128 }
          ]
        }
      })

      // 1) 在 V2ChatPane 集成中同时打开文件预览与图片灯箱，sessionEpoch.bump() 一键关闭两个弹层
      const pane = mount(V2ChatPane, {
        props: {
          room: roomA,
          timeline: [msg],
          hasMore: false,
          loadingHistory: false,
          currentUserId: 'usr_alice_01'
        }
      })

      try {
        await pane.get('[data-testid="v2-attachment-load-img_ep"]').trigger('click')
        await flushPromises()
        await pane.get('[data-testid="v2-attachment-preview-file_ep"]').trigger('click')
        await flushPromises()
        await pane.get('[data-testid="v2-attachment-img-img_ep"]').trigger('click')
        await flushPromises()

        expect(document.body.querySelector('[data-testid="v2-file-preview-dialog"]')).not.toBeNull()
        expect(document.body.querySelector('[data-testid="v2-image-lightbox"]')).not.toBeNull()

        platform.sessionEpoch.bump('account_switch')
        await flushPromises()

        expect(document.body.querySelector('[data-testid="v2-file-preview-dialog"]')).toBeNull()
        expect(document.body.querySelector('[data-testid="v2-image-lightbox"]')).toBeNull()
      } finally {
        pane.unmount()
      }

      // 2) 独立挂载的 V2ImageLightbox 与 V2FilePreviewDialog 也会在 sessionEpoch.bump() 时各自发射 close
      const standaloneLb = mount(V2ImageLightbox, {
        props: {
          state: {
            initialIndex: 0,
            items: [{ kind: 'image', src: 'blob:solo', title: 'solo.png', attachmentId: 'solo_1' }]
          }
        }
      })
      const standaloneDlg = mount(V2FilePreviewDialog, {
        props: {
          attachment: {
            kind: 'FILE',
            attachmentId: 'solo_md',
            fileName: 'solo.md',
            contentType: 'text/markdown',
            byteSize: 64
          },
          roomId: 'room_epoch'
        }
      })

      try {
        await flushPromises()
        platform.sessionEpoch.bump('account_switch_2')
        await flushPromises()
        expect(standaloneLb.emitted('close')).toHaveLength(1)
        expect(standaloneDlg.emitted('close')).toHaveLength(1)
      } finally {
        standaloneLb.unmount()
        standaloneDlg.unmount()
      }
    })
  })

  // =========================================================================
  // R2 Review Blocking Fixes (3 targeted regression tests)
  // =========================================================================
  describe('R2 Review Blocking Fixes', () => {
    it('R2-1: mounts Mermaid via SVG-as-Image data URI in V2MermaidBlock and V2ImageLightbox with 0 inline <svg> in host DOM and complete standalone attributes/sanitization', async () => {
      // 1) V2MermaidBlock 使用 <img src="data:image/svg+xml;charset=utf-8,...">，宿主 DOM 零内联 <svg>
      const card = mount(V2MermaidBlock, {
        props: {
          code: 'flowchart LR\n  A[Client] --> B[Server]'
        }
      })

      try {
        await vi.waitFor(
          () => {
            expect(card.find('[data-testid="v2-mermaid-img"]').exists()).toBe(true)
          },
          { timeout: 5000 }
        )

        const stage = card.get('[data-testid="v2-mermaid-diagram"]')
        expect(stage.find('svg').exists()).toBe(false)

        const cardSrc = card.get('[data-testid="v2-mermaid-img"]').attributes('src') ?? ''
        expect(cardSrc.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true)
        const cardDecoded = decodeURIComponent(cardSrc.slice('data:image/svg+xml;charset=utf-8,'.length))
        const cardDoc = new DOMParser().parseFromString(cardDecoded, 'image/svg+xml')
        expect(cardDoc.documentElement.tagName.toLowerCase()).toBe('svg')
        expect(cardDoc.documentElement.getAttribute('xmlns')).toBe('http://www.w3.org/2000/svg')
        expect(cardDoc.documentElement.getAttribute('class')?.split(/\s+/)).toContain('pele')
        const cardStyle = cardDoc.documentElement.getAttribute('style') ?? ''
        expect(cardStyle).toContain('--pele-bg: #ffffff')
        expect(cardStyle).toContain('--pele-fg: #18181b')
        expect(cardStyle).toContain('--pele-accent: #2563eb')
        expect(cardDecoded).toContain('Client')
        expect(cardDecoded).toContain('Server')
      } finally {
        card.unmount()
      }

      // 2) V2ImageLightbox SVG 模式同样走 SVG-as-Image data URI，零内联 <svg>，且解码后确认完整净化与原生 <style>/图形保留
      const dirtySvg = [
        '<svg xmlns:xlink="http://www.w3.org/1999/xlink" class="custom-flow" style="background: transparent">',
        '  <style>.pele-node { stroke-width: 1.5px; }</style>',
        '  <foreignObject><div>xss</div></foreignObject>',
        '  <script>alert(1)</script>',
        '  <iframe src="https://evil.example"></iframe>',
        '  <image href="https://evil.example/p.png" width="10" height="10" />',
        '  <filter id="flt"><feImage xlink:href="https://evil.example/fe.png" /></filter>',
        '  <defs>',
        '    <linearGradient id="g0"><stop offset="0%" stop-color="#000" /></linearGradient>',
        '    <linearGradient id="g-ok" href="#g0" />',
        '    <linearGradient id="g-bad" href="https://evil.example/ext.svg#id" xlink:href="https://evil.example/ext2.svg#id" />',
        '  </defs>',
        '  <rect width="80" height="30" onload="alert(2)" onclick="alert(3)">',
        '    <animate attributeName="x" from="0" to="5" dur="1s" />',
        '    <animateTransform attributeName="transform" type="scale" from="1" to="2" dur="1s" />',
        '    <animateMotion path="M0,0 L5,5" dur="1s" />',
        '    <set attributeName="opacity" to="0" />',
        '  </rect>',
        '</svg>'
      ].join('\n')

      const lb = mount(V2ImageLightbox, {
        props: {
          state: {
            initialIndex: 0,
            items: [{ kind: 'svg', svgMarkup: dirtySvg, title: 'R2 Mermaid' }]
          }
        }
      })

      try {
        await flushPromises()
        const lbWrap = document.body.querySelector('[data-testid="v2-lightbox-svg"]')
        expect(lbWrap).not.toBeNull()
        expect(lbWrap?.querySelector('svg')).toBeNull()

        const lbImg = document.body.querySelector('[data-testid="v2-lightbox-svg-img"]') as HTMLImageElement | null
        const lbSrc = lbImg?.getAttribute('src') ?? ''
        expect(lbSrc.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true)
        expect(toSvgDataUri(sanitizeMermaidSvg(dirtySvg))).toBe(lbSrc)

        const decoded = decodeURIComponent(lbSrc.slice('data:image/svg+xml;charset=utf-8,'.length))
        const lower = decoded.toLowerCase()
        for (const forbidden of [
          '<foreignobject',
          '<script',
          '<iframe',
          '<image',
          '<feimage',
          '<animate',
          '<animatetransform',
          '<animatemotion',
          '<set',
          'onload=',
          'onclick=',
          'evil.example'
        ]) {
          expect(lower).not.toContain(forbidden)
        }

        const doc = new DOMParser().parseFromString(decoded, 'image/svg+xml')
        expect(doc.documentElement.getAttribute('xmlns')).toBe('http://www.w3.org/2000/svg')
        expect(doc.documentElement.getAttribute('class')?.split(/\s+/)).toEqual(
          expect.arrayContaining(['custom-flow', 'pele'])
        )
        expect(doc.documentElement.getAttribute('style')).toContain('--pele-bg: #ffffff')
        expect(doc.documentElement.getAttribute('style')).toContain('background: transparent')
        expect(doc.querySelector('style')?.textContent).toContain('.pele-node { stroke-width: 1.5px; }')
        expect(doc.querySelector('rect')).not.toBeNull()
        expect(doc.querySelector('#g-ok')?.getAttribute('href')).toBe('#g0')
        expect(doc.querySelector('#g-bad')?.hasAttribute('href')).toBe(false)
        expect(doc.querySelector('#g-bad')?.hasAttribute('xlink:href')).toBe(false)
      } finally {
        lb.unmount()
      }
    })

    it('R2-2: V2StaticHtmlFrame strips foreignObject/audio/video/source/track and degrades to empty CSP-only doc when DOMParser is undefined', () => {
      const payload = [
        '<!DOCTYPE html><html><body>',
        '<p id="safe">Allowed text</p>',
        '<svg><foreignObject><div>hidden html</div></foreignObject></svg>',
        '<audio src="https://evil.example/a.mp3"><source src="https://evil.example/a.ogg" type="audio/ogg" /></audio>',
        '<video src="https://evil.example/v.mp4"><source src="https://evil.example/v.webm" type="video/webm" /><track src="https://evil.example/sub.vtt" /></video>',
        '</body></html>'
      ].join('\n')

      const safe = buildSafeStaticHtmlDocument(payload)
      const lower = safe.toLowerCase()
      expect(lower).not.toContain('<foreignobject')
      expect(lower).not.toContain('<audio')
      expect(lower).not.toContain('<video')
      expect(lower).not.toContain('<source')
      expect(lower).not.toContain('<track')
      expect(safe).toContain('Allowed text')

      // 当 DOMParser 不可用时，安全降级为空白 CSP 文档（绝不保留任何未净化载荷文本）
      const originalDOMParser = globalThis.DOMParser
      try {
        Object.defineProperty(globalThis, 'DOMParser', {
          configurable: true,
          writable: true,
          value: undefined
        })
        const degraded = buildSafeStaticHtmlDocument(
          '<html><body><p>UNTRUSTED_PAYLOAD_TOKEN</p><script>alert(1)</script></body></html>'
        )
        expect(degraded).toBe(
          `<!DOCTYPE html><html><head><meta http-equiv="Content-Security-Policy" content="${STATIC_HTML_CSP_CONTENT}"></head><body></body></html>`
        )
        expect(degraded).not.toContain('UNTRUSTED_PAYLOAD_TOKEN')
        expect(degraded).not.toContain('<script')
      } finally {
        Object.defineProperty(globalThis, 'DOMParser', {
          configurable: true,
          writable: true,
          value: originalDOMParser
        })
      }
    })

    it('R2-3: protects body after YAML (---) and TOML (+++) closed frontmatter containing a fence opener (< 1500ms) while preserving unclosed frontmatter scan behavior', () => {
      const pathologicalBody = '[a]('.repeat(65_000)

      // 1) YAML 已闭合 frontmatter 内含 ``` 起始符 + 256 KiB 病态 `[` 段落
      const yamlPayload = ['---', 'title: yaml-test', 'snippet: |', '```ts', '---', '', pathologicalBody].join('\n')
      const tYaml = performance.now()
      const yamlHast = parseMarkdownToHast(yamlPayload)
      const yamlMs = performance.now() - tYaml
      expect(yamlMs).toBeLessThan(1500)
      expect(yamlHast.children.some((node) => node.type === 'element' && node.tagName === 'p')).toBe(true)
      expect(yamlHast.children.some((node) => node.type === 'element' && node.tagName === 'pre')).toBe(false)

      // 2) TOML 已闭合 frontmatter 内含 ``` 起始符 + 256 KiB 病态 `[` 段落
      const tomlPayload = ['+++', 'title = "toml-test"', '```js', '+++', '', pathologicalBody].join('\n')
      const tToml = performance.now()
      const tomlHast = parseMarkdownToHast(tomlPayload)
      const tomlMs = performance.now() - tToml
      expect(tomlMs).toBeLessThan(1500)
      expect(tomlHast.children.some((node) => node.type === 'element' && node.tagName === 'p')).toBe(true)
      expect(tomlHast.children.some((node) => node.type === 'element' && node.tagName === 'pre')).toBe(false)

      // 3) 未闭合 frontmatter 保持原有围栏扫描行为（普通代码围栏按代码块正常解析）
      const unclosedFrontmatter = [
        '---',
        'not closed frontmatter',
        '```ts',
        'export const keptInFence = 1',
        '```',
        '',
        '[x]('.repeat(2_000)
      ].join('\n')
      const unclosedHtml = renderMarkdownToSafeHtml(unclosedFrontmatter)
      expect(unclosedHtml).toContain('class="language-ts"')
      expect(unclosedHtml).toContain('export const keptInFence = 1')
    })
  })

  // =========================================================================
  // #640 Narrow-screen anti-clipping contracts (V2FilePreviewDialog / V2CodeBlock / V2MermaidBlock / markdown.css / V2MessageBody)
  // =========================================================================
  describe('#640 narrow-screen anti-clipping contracts', () => {
    it('keeps V2FilePreviewDialog, V2CodeBlock, V2MermaidBlock, markdown.css, and V2MessageBody safe on 360px narrow viewports', async () => {
      const dialogSrc = readFileSync(
        resolve(process.cwd(), 'src/components/chat-render/V2FilePreviewDialog.vue'),
        'utf8'
      )
      const codeBlockSrc = readFileSync(resolve(process.cwd(), 'src/components/chat-render/V2CodeBlock.vue'), 'utf8')
      const mermaidSrc = readFileSync(resolve(process.cwd(), 'src/components/chat-render/V2MermaidBlock.vue'), 'utf8')
      const markdownCss = readFileSync(resolve(process.cwd(), 'src/components/chat-render/markdown.css'), 'utf8')

      // 1) V2FilePreviewDialog 窄屏全屏（100dvh + safe-area）、操作条换行、按钮文字隐藏仅留图标与 HTML 预览高度自适应
      expect(dialogSrc).toContain('v2-file-preview-btn-label')
      expect(dialogSrc).toMatch(/\.v2-file-preview-actions\s*\{[^}]*flex-wrap:\s*wrap/)
      expect(dialogSrc).toMatch(/\.v2-file-preview-actions\s*\{[^}]*max-width:\s*100%/)
      expect(dialogSrc).toContain('@media (max-width: 640px)')
      expect(dialogSrc).toContain('100dvh')
      expect(dialogSrc).toContain('env(safe-area-inset-top)')
      expect(dialogSrc).toContain('env(safe-area-inset-bottom)')
      expect(dialogSrc).toMatch(/\.v2-file-preview-btn-label\s*\{\s*display:\s*none;?\s*\}/)
      expect(dialogSrc).toContain('min(520px, calc(100dvh - 140px))')

      // 挂载态确认 V2FilePreviewDialog 的操作按钮保留 aria-label / data-testid 且文字包在 .v2-file-preview-btn-label
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      bindV2CoreContext(platform)
      vi.spyOn(platform.file, 'readAttachmentText').mockResolvedValueOnce('console.log(640)')
      const previewWrapper = mount(V2FilePreviewDialog, {
        props: {
          attachment: {
            kind: 'FILE',
            attachmentId: 'att_narrow_1',
            fileName: 'narrow.ts',
            contentType: 'text/plain',
            byteSize: 16
          },
          roomId: 'rm_narrow_1'
        }
      })
      try {
        await flushPromises()
        const copyBtn = document.body.querySelector('[data-testid="v2-file-preview-copy"]')
        const dlBtn = document.body.querySelector('[data-testid="v2-file-preview-download"]')
        const closeBtn = document.body.querySelector('[data-testid="v2-file-preview-close"]')
        expect(copyBtn?.getAttribute('aria-label')).toBe('复制文件内容')
        expect(copyBtn?.querySelector('.v2-file-preview-btn-label')).not.toBeNull()
        expect(dlBtn?.getAttribute('aria-label')).toBe('下载文件')
        expect(dlBtn?.querySelector('.v2-file-preview-btn-label')).not.toBeNull()
        expect(closeBtn?.getAttribute('aria-label')).toBe('关闭文件预览')
      } finally {
        previewWrapper.unmount()
      }

      // 2) V2CodeBlock & V2MermaidBlock 头部换行与语言标签省略
      expect(codeBlockSrc).toMatch(/\.v2-code-block-left\s*\{[^}]*flex-wrap:\s*wrap/)
      expect(codeBlockSrc).toMatch(/\.v2-code-block-left\s*\{[^}]*max-width:\s*100%/)
      expect(codeBlockSrc).toMatch(/\.v2-code-block-actions\s*\{[^}]*flex-wrap:\s*wrap/)
      expect(codeBlockSrc).toMatch(/\.v2-code-block-actions\s*\{[^}]*max-width:\s*100%/)
      expect(codeBlockSrc).toMatch(/\.v2-code-lang-label\s*\{[^}]*text-overflow:\s*ellipsis/)

      expect(mermaidSrc).toMatch(/\.v2-mermaid-header\s*\{[^}]*flex-wrap:\s*wrap/)
      expect(mermaidSrc).toMatch(/\.v2-mermaid-left\s*\{[^}]*flex-wrap:\s*wrap/)
      expect(mermaidSrc).toMatch(/\.v2-mermaid-actions\s*\{[^}]*flex-wrap:\s*wrap/)

      // 3) markdown.css：根容器防溢出且严格保留 table overflow-x/max-width（守住 webDesktop589Fixes）
      expect(markdownCss).toMatch(/\.v2-bot-markdown\s*\{[^}]*min-width:\s*0/)
      expect(markdownCss).toMatch(/\.v2-bot-markdown\s*\{[^}]*max-width:\s*100%/)
      expect(markdownCss).toMatch(/\.v2-bot-markdown\s+table\s*\{[^}]*overflow-x:\s*auto/)
      expect(markdownCss).toMatch(/\.v2-bot-markdown\s+table\s*\{[^}]*max-width:\s*100%/)

      // 4) V2MessageBody 挂载态：单图/多图 max-w-[min(...,100%)] h-auto、未加载按钮折行、文件卡 box-border w-full 与 MIME break-all
      const singleImgItem = makeMessageItem({
        messageId: 'm_narrow_single',
        kind: 'MIXED',
        body: {
          text: '单图与文件',
          attachments: [
            {
              kind: 'IMAGE',
              attachmentId: 'img_single',
              fileName: 'wide.png',
              contentType: 'image/png',
              byteSize: 512
            },
            {
              kind: 'FILE',
              attachmentId: 'file_mime',
              fileName: 'super-long-report-name.docx',
              contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
              byteSize: 2048
            }
          ]
        }
      })

      const singleBody = mount(V2MessageBody, {
        props: {
          item: singleImgItem,
          isBot: false,
          attachmentPreviewById: { img_single: { url: 'blob:single', localCached: false } },
          attachmentErrorById: {},
          loadingAttachments: {}
        }
      })
      try {
        expect(singleBody.get('[data-testid="v2-message-body"]').classes()).toContain('min-w-0')
        const imgWrap = singleBody.get('[data-testid="v2-msg-image-img_single"]')
        expect(imgWrap.classes()).toContain('max-w-full')
        expect(imgWrap.classes()).toContain('min-w-0')
        const imgEl = singleBody.get('[data-testid="v2-attachment-img-img_single"]')
        expect(imgEl.classes()).toContain('max-w-[min(280px,100%)]')
        expect(imgEl.classes()).toContain('h-auto')
        const fileCard = singleBody.get('[data-testid="v2-msg-file-file_mime"]')
        expect(fileCard.classes()).toContain('box-border')
        expect(fileCard.classes()).toContain('w-full')
        const mimeLine = fileCard.findAll('div').find((d) => d.text().includes('wordprocessingml'))
        expect(mimeLine?.classes()).toContain('break-all')
      } finally {
        singleBody.unmount()
      }

      const multiImgItem = makeMessageItem({
        messageId: 'm_narrow_multi',
        kind: 'MIXED',
        body: {
          text: '',
          attachments: [
            { kind: 'IMAGE', attachmentId: 'img_m1', fileName: 'a.png', contentType: 'image/png', byteSize: 256 },
            {
              kind: 'IMAGE',
              attachmentId: 'img_m2',
              fileName: 'very_long_unloaded_image_filename_for_360px.png',
              contentType: 'image/png',
              byteSize: 256
            }
          ]
        }
      })
      const multiBody = mount(V2MessageBody, {
        props: {
          item: multiImgItem,
          isBot: false,
          attachmentPreviewById: { img_m1: { url: 'blob:m1', localCached: false } },
          attachmentErrorById: {},
          loadingAttachments: {}
        }
      })
      try {
        const m1Img = multiBody.get('[data-testid="v2-attachment-img-img_m1"]')
        expect(m1Img.classes()).toContain('max-w-[min(180px,100%)]')
        expect(m1Img.classes()).toContain('h-auto')
        const loadBtn = multiBody.get('[data-testid="v2-attachment-load-img_m2"]')
        expect(loadBtn.classes()).toContain('max-w-full')
        expect(loadBtn.classes()).toContain('break-all')
        expect(loadBtn.classes()).toContain('text-left')
      } finally {
        multiBody.unmount()
      }
    })
  })
})
