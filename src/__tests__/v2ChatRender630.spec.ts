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
import { sanitizeMermaidSvg } from '@/components/chat-render/engines/mermaidEngine'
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
import { bindV2CoreContext, resetV2CoreContextForTest } from '@/core/context'
import { formatMessagePreviewText, type MixedAttachmentItem } from '@/core/messageBody'
import type { V2RunProgressEntry } from '@/core/stores/bot'
import type { V2RoomView, V2TimelineItem } from '@/core/types'
import { createPlatformContainer } from '@/platform'
import { V2HttpError } from '@/platform/contracts/http'
import { MAX_EXTERNAL_URL_CHARS, sanitizeExternalUrl } from '@/platform/contracts/window'
import { createTauriWindowPort } from '@/platform/native/tauriWindowPort'
import { createPlatformContext } from '@/platform/runtime'
import { createWebWindowPort } from '@/platform/web/webWindowPort'

function makeRoomView(overrides: Partial<V2RoomView> = {}): V2RoomView {
  return {
    roomId: 'room_630',
    roomType: 'DIRECT',
    name: 'AI 助手',
    avatarUrl: null,
    peerUserId: 'bot_630',
    ownerId: null,
    myRole: null,
    allMuted: false,
    mySpeakMutedUntil: null,
    memberEpoch: '1',
    membershipVersion: '1',
    pinned: false,
    muted: false,
    roomLastSeq: '10',
    serverUnreadCount: 0,
    previewJson: null,
    updatedAt: '2026-12-27T08:00:00.000Z',
    readSeq: '10',
    remark: null,
    peerUser: {
      id: 'bot_630',
      username: 'bot_630',
      displayName: 'AI 助手',
      avatarUrl: null,
      accountType: 'BOT'
    },
    displayName: 'AI 助手',
    displayAvatarUrl: null,
    previewText: '',
    unreadCount: 0,
    ...overrides
  }
}

function makeMessageItem(overrides: Partial<V2TimelineItem> = {}): V2TimelineItem {
  const body = overrides.body ?? { text: overrides.text ?? 'hello' }
  const kind = overrides.kind ?? 'TEXT'
  const messageId = overrides.messageId ?? 'm_630_1'
  return {
    key: `msg:${messageId}`,
    roomId: 'room_630',
    messageId,
    clientMessageId: null,
    seq: '10',
    senderId: 'bot_630',
    senderType: 'BOT',
    kind,
    body,
    text: formatMessagePreviewText(kind, body),
    mentions: [],
    inReplyTo: null,
    committedAt: '2026-12-27T08:00:00.000Z',
    createdAtMs: 1_798_360_000_000,
    isSelf: false,
    status: 'SENT',
    errorCode: null,
    ...overrides
  }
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
      expect(diagram.html()).toContain('<svg')
      expect(diagram.html()).not.toContain('foreignObject')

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

      // 独立验证 SVG 模式灯箱（Mermaid 放大）
      const svgLb = mount(V2ImageLightbox, {
        props: {
          state: {
            initialIndex: 0,
            items: [{ kind: 'svg', svgMarkup: '<svg><circle r="5" /></svg>', title: '架构图' }]
          }
        }
      })
      await flushPromises()
      expect(document.body.querySelector('[data-testid="v2-lightbox-svg"]')?.innerHTML).toContain('<svg')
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
})
