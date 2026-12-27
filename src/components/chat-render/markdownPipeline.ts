import rehypeSanitize, { defaultSchema } from 'rehype-sanitize'
import remarkCjkFriendly from 'remark-cjk-friendly'
import remarkFrontmatter from 'remark-frontmatter'
import remarkGfm from 'remark-gfm'
import remarkAlert from 'remark-github-blockquote-alert'
import remarkMath from 'remark-math'
import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import { type Plugin, unified } from 'unified'
import { sanitizeExternalUrl } from '@/platform/contracts/window'

export interface HastText {
  type: 'text'
  value: string
}

export interface HastElement {
  type: 'element'
  tagName: string
  properties?: Record<string, unknown>
  children: HastElementContent[]
}

export interface HastOtherNode {
  type: 'comment' | 'doctype' | 'raw'
  value?: string
  children?: HastElementContent[]
}

export type HastElementContent = HastElement | HastText | HastOtherNode

export interface HastRoot {
  type: 'root'
  children: HastElementContent[]
}

type SanitizeSchema = NonNullable<Parameters<typeof rehypeSanitize>[0]>
type SanitizeAttrList = NonNullable<NonNullable<SanitizeSchema['attributes']>[string]>

export const BOT_MAX_INLINE_TEXT_BYTES = 262_144
export const BOT_FULL_TEXT_EXPAND_MAX_BYTES = 2 * 1024 * 1024

// 单段落 `[` 数量超过此阈值时规避 micromark 链式标签 O(n^2) 回溯（仍按纯文本段落安全输出）
const MAX_BRACKETS_PER_PARAGRAPH = 1024

export function clampUtf8Text(input: string, maxBytes: number): string {
  if (!input) return ''
  // 快速路径：任意 UTF-16 code unit 至多占 3 字节 UTF-8
  if (input.length * 3 <= maxBytes) {
    return input
  }
  const encoder = new TextEncoder()
  const bytes = encoder.encode(input)
  if (bytes.byteLength <= maxBytes) {
    return input
  }
  let cut = maxBytes
  while (cut > 0 && (bytes[cut] & 0xc0) === 0x80) {
    cut -= 1
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, cut))
}

function isDigitCode(code: number): boolean {
  return code >= 0x30 && code <= 0x39
}

function isMathContinuationChar(code: number): boolean {
  // +, -, *, /, =, ^, _, \, <, >, (, ), {, }, [, ], |, !, %, $
  return (
    code === 0x2b ||
    code === 0x2d ||
    code === 0x2a ||
    code === 0x2f ||
    code === 0x3d ||
    code === 0x5e ||
    code === 0x5f ||
    code === 0x5c ||
    code === 0x3c ||
    code === 0x3e ||
    code === 0x28 ||
    code === 0x29 ||
    code === 0x7b ||
    code === 0x7d ||
    code === 0x5b ||
    code === 0x5d ||
    code === 0x7c ||
    code === 0x21 ||
    code === 0x25 ||
    code === 0x24
  )
}

/**
 * 无回溯 O(n) 货币 `$` 保护（位于 remark-math 之前）：
 * 跳过围栏代码块与反引号行内代码；将 `$5` / `$10.50` / `$5 和 $10` 等货币金额转义为 `\$`，
 * 同时完整保留 `$x^2$` / `$$E=mc^2$$` / `$1 + 2$` / `$2x$` 等数学公式。
 */
export function protectCurrencyDollars(source: string): string {
  if (!source.includes('$')) return source
  const n = source.length
  const out: string[] = []
  let segStart = 0
  let i = 0
  let atLineStart = true
  let fenceChar = 0
  let fenceLen = 0
  let inlineTickLen = 0

  while (i < n) {
    const code = source.charCodeAt(i)

    // 行首检测代码围栏开关（0-3 空格后连续 >=3 个 ` 或 ~）
    if (atLineStart && inlineTickLen === 0) {
      let spaces = 0
      while (i + spaces < n && spaces < 4 && source.charCodeAt(i + spaces) === 0x20) {
        spaces += 1
      }
      if (spaces <= 3 && i + spaces < n) {
        const ch = source.charCodeAt(i + spaces)
        if (ch === 0x60 || ch === 0x7e) {
          let run = 0
          while (i + spaces + run < n && source.charCodeAt(i + spaces + run) === ch) {
            run += 1
          }
          if (run >= 3) {
            let lineEnd = source.indexOf('\n', i + spaces + run)
            if (lineEnd === -1) lineEnd = n
            const rest = source.slice(i + spaces + run, lineEnd)
            if (fenceLen === 0) {
              if (!(ch === 0x60 && rest.includes('`'))) {
                fenceChar = ch
                fenceLen = run
                i = lineEnd < n ? lineEnd + 1 : n
                atLineStart = true
                continue
              }
            } else if (ch === fenceChar && run >= fenceLen && /^[ \t]*$/.test(rest)) {
              fenceChar = 0
              fenceLen = 0
              i = lineEnd < n ? lineEnd + 1 : n
              atLineStart = true
              continue
            }
          }
        }
      }
    }

    if (fenceLen > 0) {
      const nl = source.indexOf('\n', i)
      i = nl === -1 ? n : nl + 1
      atLineStart = true
      continue
    }

    if (code === 0x0a) {
      atLineStart = true
      i += 1
      continue
    }
    atLineStart = false

    // 跳过反斜杠转义字符
    if (code === 0x5c && inlineTickLen === 0 && i + 1 < n) {
      i += 2
      continue
    }

    // 跳过行内反引号代码段
    if (code === 0x60) {
      let run = 0
      while (i + run < n && source.charCodeAt(i + run) === 0x60) {
        run += 1
      }
      if (inlineTickLen === 0) {
        inlineTickLen = run
      } else if (inlineTickLen === run) {
        inlineTickLen = 0
      }
      i += run
      continue
    }

    if (inlineTickLen > 0) {
      i += 1
      continue
    }

    // 单个 `$`（排除 `$$`）且紧跟数字：判定是否为货币金额
    if (code === 0x24) {
      if (i + 1 < n && source.charCodeAt(i + 1) === 0x24) {
        i += 2
        continue
      }
      if (i + 1 < n && isDigitCode(source.charCodeAt(i + 1))) {
        let j = i + 1
        while (j < n && isDigitCode(source.charCodeAt(j))) {
          j += 1
        }
        while (
          j + 1 < n &&
          (source.charCodeAt(j) === 0x2e || source.charCodeAt(j) === 0x2c) &&
          isDigitCode(source.charCodeAt(j + 1))
        ) {
          j += 1
          while (j < n && isDigitCode(source.charCodeAt(j))) {
            j += 1
          }
        }
        // 仅当数字后紧跟行尾、空白+非数学符、或非字母非数学标点时判定为货币
        let isCurrency = false
        if (j >= n) {
          isCurrency = true
        } else {
          const next = source.charCodeAt(j)
          if (next === 0x20 || next === 0x09 || next === 0x0a || next === 0x0d) {
            let k = j
            while (k < n && (source.charCodeAt(k) === 0x20 || source.charCodeAt(k) === 0x09)) {
              k += 1
            }
            if (k >= n || !isMathContinuationChar(source.charCodeAt(k))) {
              isCurrency = true
            }
          } else if (
            !isMathContinuationChar(next) &&
            !((next >= 0x41 && next <= 0x5a) || (next >= 0x61 && next <= 0x7a))
          ) {
            isCurrency = true
          }
        }
        if (isCurrency) {
          out.push(source.slice(segStart, i), '\\$')
          segStart = i + 1
          i = j
          continue
        }
      }
    }

    i += 1
  }

  if (out.length === 0) return source
  out.push(source.slice(segStart))
  return out.join('')
}

function isFencedBlockClosed(source: string, startOffset?: number, endOffset?: number): boolean {
  if (startOffset === undefined || endOffset === undefined || endOffset <= startOffset) {
    return false
  }
  const raw = source.slice(startOffset, endOffset)
  const firstNl = raw.indexOf('\n')
  if (firstNl === -1) return false
  const firstLine = raw.slice(0, firstNl)
  const openMatch = firstLine.match(/^ {0,3}(`{3,}|~{3,})/)
  if (!openMatch) return false
  const fenceChar = openMatch[1][0]
  const fenceLen = openMatch[1].length
  const lastNl = raw.lastIndexOf('\n')
  if (lastNl < firstNl) return false
  const lastLine = raw.slice(lastNl + 1)
  const closeMatch = lastLine.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/)
  return Boolean(closeMatch && closeMatch[1][0] === fenceChar && closeMatch[1].length >= fenceLen)
}

interface GenericMdastNode {
  type: string
  value?: string
  alt?: string
  lang?: string | null
  children?: GenericMdastNode[]
  position?: { start?: { offset?: number }; end?: { offset?: number } }
  data?: {
    hName?: string
    hProperties?: Record<string, unknown>
    hChildren?: unknown[]
    [key: string]: unknown
  }
}

const PHRASING_PARENTS = new Set(['paragraph', 'heading', 'emphasis', 'strong', 'delete', 'link', 'tableCell'])

/**
 * 禁用 CommonMark 多行 HTML Block（htmlFlow），确保 `<script>`/`<iframe>` 等未知标签行
 * 不会吞没后续正常 Markdown 链接/图片，全部作为内联 `html` 节点交由 remarkEscapeRawHtml 转为可见字面文本。
 */
const remarkDisableHtmlFlow: Plugin = function remarkDisableHtmlFlow() {
  const data = this.data() as { micromarkExtensions?: unknown[] }
  const micromarkExtensions = data.micromarkExtensions ?? []
  data.micromarkExtensions = micromarkExtensions
  micromarkExtensions.push({ disable: { null: ['htmlFlow'] } })
}

/**
 * 位于 remark-rehype 之前的安全 AST 变换（零 rehype-raw 依赖）：
 * 1. 表格单元格内 `<br>` / `<br/>` 转为标准 `break` 节点；
 * 2. 其他原生 `html` 节点转为可见字面 `text` 节点（不静默吞字、不执行）；
 * 3. Markdown `![alt](url)` 的 `image` 节点降级为零外网请求的文本占位；
 * 4. 为 fenced `code` 节点标记 `data-fence-closed` 供闭合 html 围栏预览判定。
 */
function createRemarkEscapeRawHtml(source: string): Plugin {
  return () => (tree) => {
    const walk = (node: GenericMdastNode, inTableCell: boolean) => {
      if (!Array.isArray(node.children)) return
      const nextInTableCell = inTableCell || node.type === 'tableCell'
      const isPhrasingParent = PHRASING_PARENTS.has(node.type)

      for (let i = 0; i < node.children.length; i += 1) {
        const child = node.children[i]
        if (child.type === 'html') {
          const raw = child.value ?? ''
          if (nextInTableCell && /^<br\s*\/?>$/i.test(raw.trim())) {
            node.children[i] = { type: 'break' }
          } else if (isPhrasingParent) {
            node.children[i] = { type: 'text', value: raw }
          } else {
            node.children[i] = {
              type: 'paragraph',
              children: [{ type: 'text', value: raw }]
            }
          }
          continue
        }
        if (child.type === 'image') {
          const alt = (child.alt ?? '').trim()
          node.children[i] = {
            type: 'emphasis',
            data: {
              hName: 'span',
              hProperties: { className: ['v2-md-image-placeholder'] }
            },
            children: [{ type: 'text', value: alt ? `[图片: ${alt}]` : '[图片]' }]
          }
          continue
        }
        if (child.type === 'code') {
          const closed = isFencedBlockClosed(source, child.position?.start?.offset, child.position?.end?.offset)
          child.data = child.data ?? {}
          child.data.hProperties = {
            ...(child.data.hProperties ?? {}),
            dataFenceClosed: closed ? 'true' : 'false'
          }
        }
        walk(child, nextInTableCell)
      }
    }

    walk(tree as unknown as GenericMdastNode, false)
  }
}

const CALLOUT_CLASSES = [
  'markdown-alert',
  'markdown-alert-note',
  'markdown-alert-tip',
  'markdown-alert-important',
  'markdown-alert-warning',
  'markdown-alert-caution'
]

function withoutClassNameAttr(attrs: SanitizeAttrList | undefined): SanitizeAttrList {
  return (attrs ?? []).filter((entry) => !(Array.isArray(entry) && entry[0] === 'className') && entry !== 'className')
}

const SANITIZE_SCHEMA: SanitizeSchema = {
  ...defaultSchema,
  // 显式移除 img 与 svg/script/iframe 等危险标签（Callout 图标由前端 lucide-vue-next 渲染）
  tagNames: (defaultSchema.tagNames ?? []).filter((tag) => tag !== 'img' && tag !== 'svg' && tag !== 'script'),
  protocols: {
    ...defaultSchema.protocols,
    href: ['http', 'https', 'mailto']
  },
  attributes: {
    ...defaultSchema.attributes,
    div: [...withoutClassNameAttr(defaultSchema.attributes?.div), ['className', ...CALLOUT_CLASSES], ['dir', 'auto']],
    p: [...withoutClassNameAttr(defaultSchema.attributes?.p), ['className', 'markdown-alert-title'], ['dir', 'auto']],
    span: [
      ...withoutClassNameAttr(defaultSchema.attributes?.span),
      ['className', 'v2-md-image-placeholder', 'math', 'math-inline', 'math-display']
    ],
    code: [
      ...withoutClassNameAttr(defaultSchema.attributes?.code),
      ['className', /^language-[a-zA-Z0-9_+-]+$/, 'math-inline', 'math-display', 'v2-md-inline-code'],
      ['dataFenceClosed', 'true', 'false']
    ],
    ul: [...withoutClassNameAttr(defaultSchema.attributes?.ul), ['className', 'contains-task-list']],
    li: [...withoutClassNameAttr(defaultSchema.attributes?.li), ['className', 'task-list-item']],
    input: [['type', 'checkbox'], 'checked', 'disabled']
  }
}

/**
 * 后处理净化后的 HAST：
 * 1. 对所有 `<a href>` 施加唯一共享 `sanitizeExternalUrl`，无效协议剥离为纯文本 `<span>`；
 * 2. 为有效外链补齐 `target="_blank" rel="noopener noreferrer"`；
 * 3. 为非块级行内 `<code>` 添加 `v2-md-inline-code` 类名。
 */
function postProcessSanitizedHast(root: HastRoot): HastRoot {
  const walk = (children: HastElementContent[], parentTag: string | null) => {
    for (let i = 0; i < children.length; i += 1) {
      const node = children[i]
      if (node.type !== 'element') continue

      if (node.tagName === 'a') {
        const rawHref = typeof node.properties?.href === 'string' ? node.properties.href : ''
        const safeHref = sanitizeExternalUrl(rawHref)
        if (!safeHref) {
          // 非法协议链接降级为安全纯文本节点，保留内部标签文本但不生成可点击 <a>
          node.tagName = 'span'
          node.properties = {}
        } else {
          node.properties = {
            ...node.properties,
            href: safeHref,
            target: '_blank',
            rel: 'noopener noreferrer'
          }
        }
      } else if (node.tagName === 'code' && parentTag !== 'pre') {
        const classes = Array.isArray(node.properties?.className)
          ? node.properties.className.map(String)
          : typeof node.properties?.className === 'string'
            ? node.properties.className.split(/\s+/)
            : []
        if (!classes.includes('math-inline') && !classes.includes('v2-md-inline-code')) {
          node.properties = {
            ...node.properties,
            className: [...classes, 'v2-md-inline-code']
          }
        }
      } else if (node.tagName === 'input' && node.properties?.type === 'checkbox') {
        node.properties = {
          ...node.properties,
          disabled: true
        }
      }

      if (node.children.length > 0) {
        walk(node.children, node.tagName)
      }
    }
  }

  walk(root.children as HastElementContent[], null)
  return root
}

function hasPathologicalBracketDensity(text: string): boolean {
  let count = 0
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 0x5b) {
      count += 1
      if (count > MAX_BRACKETS_PER_PARAGRAPH) return true
    }
  }
  return false
}

function runUnifiedPipeline(markdown: string): HastRoot {
  const guarded = protectCurrencyDollars(markdown)

  const processor = unified()
    .use(remarkParse)
    .use(remarkDisableHtmlFlow)
    .use(remarkGfm, { singleTilde: false })
    .use(remarkCjkFriendly)
    .use(remarkFrontmatter, ['yaml', 'toml'])
    .use(remarkAlert)
    .use(remarkMath)
    .use(createRemarkEscapeRawHtml(guarded))
    .use(remarkRehype)
    .use(rehypeSanitize, SANITIZE_SCHEMA)

  const mdast = processor.parse(guarded)
  const hast = processor.runSync(mdast) as HastRoot
  return postProcessSanitizedHast(hast)
}

interface MarkdownFenceSegment {
  readonly fenced: boolean
  readonly frontmatter?: boolean
  readonly text: string
}

function findClosedFrontmatterEndLine(lines: string[]): number {
  if (lines.length < 2) return -1
  const firstLine = lines[0]
  const closePattern = /^---[ \t]*$/.test(firstLine)
    ? /^---[ \t]*$/
    : /^\+\+\+[ \t]*$/.test(firstLine)
      ? /^\+\+\+[ \t]*$/
      : null
  if (!closePattern) return -1
  for (let i = 1; i < lines.length; i += 1) {
    if (closePattern.test(lines[i])) {
      return i
    }
  }
  return -1
}

/**
 * 轻量逐行 CommonMark 代码围栏分段器（0-3 前导空格 + >=3 个 ` 或 ~），
 * 先跳过行首已闭合的 YAML (`---`) / TOML (`+++`) frontmatter，避免其内部包含围栏起始符
 * 干扰正文围栏状态；仅用于将围栏外病态 `[` 密度段落与正常代码围栏隔离，不误伤任何合法代码块。
 */
function splitByFencedCodeBlocks(source: string): MarkdownFenceSegment[] {
  const lines = source.split('\n')
  const segments: MarkdownFenceSegment[] = []
  let startLine = 0

  const frontmatterEnd = findClosedFrontmatterEndLine(lines)
  if (frontmatterEnd > 0) {
    segments.push({
      fenced: false,
      frontmatter: true,
      text: lines.slice(0, frontmatterEnd + 1).join('\n')
    })
    startLine = frontmatterEnd + 1
  }

  let buf: string[] = []
  let fenceChar = ''
  let fenceLen = 0

  const flush = (fenced: boolean) => {
    if (buf.length === 0) return
    segments.push({ fenced, text: buf.join('\n') })
    buf = []
  }

  for (let idx = startLine; idx < lines.length; idx += 1) {
    const line = lines[idx]
    if (fenceLen === 0) {
      const openMatch = line.match(/^ {0,3}(`{3,}|~{3,})([^\n]*)$/)
      if (openMatch) {
        const ch = openMatch[1][0]
        const info = openMatch[2]
        if (!(ch === '`' && info.includes('`'))) {
          flush(false)
          fenceChar = ch
          fenceLen = openMatch[1].length
          buf.push(line)
          continue
        }
      }
      buf.push(line)
    } else {
      buf.push(line)
      const closeMatch = line.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/)
      if (closeMatch && closeMatch[1][0] === fenceChar && closeMatch[1].length >= fenceLen) {
        flush(true)
        fenceChar = ''
        fenceLen = 0
      }
    }
  }

  flush(fenceLen > 0)
  return segments
}

/**
 * 唯一统一 Markdown AST 入口（ChatMarkdownEngine）：
 * UTF-8 截断 -> 货币 `$` 保护 -> unified + remark-parse + remark-gfm(singleTilde:false)
 * + remark-cjk-friendly + remark-frontmatter + remark-github-blockquote-alert + remark-math
 * + remarkEscapeRawHtml -> remark-rehype -> rehype-sanitize -> 外链白名单后处理。
 */
export function parseMarkdownToHast(markdown: string, maxBytes: number = BOT_MAX_INLINE_TEXT_BYTES): HastRoot {
  const clamped = clampUtf8Text(markdown ?? '', maxBytes).replace(/\r\n?/g, '\n')
  if (!clamped.trim()) {
    return { type: 'root', children: [] }
  }

  // 快速防护：按代码围栏状态分段，仅对围栏外单段落 >1024 个 `[` 的病态回溯载荷降级为纯文本 <p>，
  // 含正常围栏代码块与围栏外病态段落的混合文档可同时保留代码块渲染与线性耗时
  if (hasPathologicalBracketDensity(clamped)) {
    const segments = splitByFencedCodeBlocks(clamped)
    const hasOutsidePathological = segments.some(
      (seg) =>
        !seg.fenced &&
        !seg.frontmatter &&
        seg.text.split(/\n[ \t]*\n/).some((para) => hasPathologicalBracketDensity(para))
    )
    if (hasOutsidePathological) {
      const children: HastElementContent[] = []
      for (const seg of segments) {
        if (!seg.text.trim()) continue
        if (seg.fenced || seg.frontmatter) {
          const sub = runUnifiedPipeline(seg.text)
          children.push(...(sub.children as HastElementContent[]))
          continue
        }
        const blocks = seg.text.split(/\n[ \t]*\n/)
        for (const block of blocks) {
          if (!block.trim()) continue
          if (hasPathologicalBracketDensity(block)) {
            children.push({
              type: 'element',
              tagName: 'p',
              properties: {},
              children: [{ type: 'text', value: block }]
            })
          } else {
            const sub = runUnifiedPipeline(block)
            children.push(...(sub.children as HastElementContent[]))
          }
        }
      }
      return { type: 'root', children }
    }
  }

  return runUnifiedPipeline(clamped)
}

const VOID_HTML_TAGS = new Set(['br', 'hr', 'input', 'wbr'])

function escapeHtmlAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function escapeHtmlText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function serializeHastNode(node: HastElementContent): string {
  if (node.type === 'text') {
    return escapeHtmlText(node.value)
  }
  if (node.type !== 'element') {
    return ''
  }
  const el = node as HastElement
  const attrs: string[] = []
  for (const [key, rawVal] of Object.entries(el.properties ?? {})) {
    if (rawVal === undefined || rawVal === null || rawVal === false) continue
    const attrName = key === 'className' ? 'class' : key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)
    if (rawVal === true) {
      attrs.push(attrName)
    } else if (Array.isArray(rawVal)) {
      const joined = rawVal.filter(Boolean).join(' ')
      if (joined) attrs.push(`${attrName}="${escapeHtmlAttr(joined)}"`)
    } else {
      attrs.push(`${attrName}="${escapeHtmlAttr(String(rawVal))}"`)
    }
  }
  const attrStr = attrs.length > 0 ? ` ${attrs.join(' ')}` : ''
  if (VOID_HTML_TAGS.has(el.tagName)) {
    return `<${el.tagName}${attrStr} />`
  }
  const inner = el.children.map(serializeHastNode).join('')
  return `<${el.tagName}${attrStr}>${inner}</${el.tagName}>`
}

/**
 * 将同一份 unified AST 管道产出的净化 HAST 序列化为安全 HTML 字符串（供单测与工具复用，严禁双引擎）。
 */
export function renderMarkdownToSafeHtml(markdown: string, maxBytes: number = BOT_MAX_INLINE_TEXT_BYTES): string {
  const hast = parseMarkdownToHast(markdown, maxBytes)
  return (hast.children as HastElementContent[]).map(serializeHastNode).join('')
}

export function extractHastText(node: HastElement | HastElementContent | undefined): string {
  if (!node) return ''
  if (node.type === 'text') return node.value ?? ''
  if (node.type === 'element' && Array.isArray(node.children)) {
    return node.children.map((child: HastElementContent) => extractHastText(child)).join('')
  }
  return ''
}
