import DOMPurify from 'dompurify'

export const BOT_MAX_INLINE_TEXT_BYTES = 262_144
export const BOT_FULL_TEXT_EXPAND_MAX_BYTES = 2 * 1024 * 1024

const MAX_LINK_URL_CHARS = 2048
const MAX_TABLE_COLUMNS = 64

const ALLOWED_MD_TAGS = [
  'p',
  'br',
  'strong',
  'em',
  'del',
  'code',
  'pre',
  'blockquote',
  'ul',
  'ol',
  'li',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'a',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td'
]

const ALLOWED_MD_ATTRS = ['href', 'target', 'rel', 'class']

const FORBIDDEN_MD_TAGS = [
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'form',
  'input',
  'textarea',
  'select',
  'button',
  'svg',
  'math',
  'img',
  'video',
  'audio',
  'source',
  'link',
  'meta',
  'base'
]

const ALLOWED_LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function isAsciiPunctuation(code: number): boolean {
  return (
    (code >= 0x21 && code <= 0x2f) ||
    (code >= 0x3a && code <= 0x40) ||
    (code >= 0x5b && code <= 0x60) ||
    (code >= 0x7b && code <= 0x7e)
  )
}

function isWordChar(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || code >= 0x80
  )
}

function isWhitespaceCode(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d || code === 0x0c
}

function unescapeBackslashUrl(raw: string): string {
  if (!raw.includes('\\')) return raw
  let out = ''
  let i = 0
  while (i < raw.length) {
    if (raw.charCodeAt(i) === 0x5c && i + 1 < raw.length && isAsciiPunctuation(raw.charCodeAt(i + 1))) {
      out += raw[i + 1]
      i += 2
    } else {
      out += raw[i]
      i += 1
    }
  }
  return out
}

export function sanitizeMarkdownLinkUrl(rawUrl: string): string | null {
  if (typeof rawUrl !== 'string') return null
  const trimmed = unescapeBackslashUrl(rawUrl).trim()
  if (!trimmed || trimmed.length > MAX_LINK_URL_CHARS) return null

  // 快速协议前缀检查，拒绝非白名单协议与控制字符（含实体绕过）
  if (!/^(?:https?:\/\/|mailto:)/i.test(trimmed)) {
    return null
  }
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f || isWhitespaceCode(code)) {
      return null
    }
  }
  try {
    const parsed = new URL(trimmed)
    if (!ALLOWED_LINK_PROTOCOLS.has(parsed.protocol)) {
      return null
    }
    return parsed.toString()
  } catch {
    return null
  }
}

function clampUtf8Text(input: string, maxBytes: number): string {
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

// === 严格 O(n) 行内解析：先分词保护行内代码与行内链接，再仅对纯文本段做强调 ===

interface InlineSegment {
  readonly rawHtml: boolean
  readonly value: string
}

interface PrecomputedInline {
  readonly codeSpanEnd: Map<number, number>
  readonly bracketClose: Map<number, number>
  readonly parenClose: Map<number, number>
  readonly nextWhitespace: Int32Array
}

function precomputeInline(line: string): PrecomputedInline {
  const n = line.length

  // Pass 1 (O(n))：收集所有反引号连续段位置，按长度分组
  const tickRunsByLen = new Map<number, number[]>()
  const tickLenAt = new Map<number, number>()
  let p = 0
  while (p < n) {
    const code = line.charCodeAt(p)
    if (code === 0x5c && p + 1 < n && isAsciiPunctuation(line.charCodeAt(p + 1))) {
      p += 2
      continue
    }
    if (code === 0x60) {
      let end = p + 1
      while (end < n && line.charCodeAt(end) === 0x60) {
        end += 1
      }
      const len = end - p
      let list = tickRunsByLen.get(len)
      if (!list) {
        list = []
        tickRunsByLen.set(len, list)
      }
      list.push(p)
      tickLenAt.set(p, len)
      p = end
      continue
    }
    p += 1
  }

  // Pass 2 (O(n))：按顺序匹配反引号代码段起止，每长度游标单调前移
  const codeSpanEnd = new Map<number, number>()
  const cursorByLen = new Map<number, number>()
  p = 0
  while (p < n) {
    const len = tickLenAt.get(p)
    if (len !== undefined) {
      const list = tickRunsByLen.get(len)!
      let cur = cursorByLen.get(len) ?? 0
      while (cur < list.length && list[cur] <= p) {
        cur += 1
      }
      cursorByLen.set(len, cur)
      if (cur < list.length) {
        const closeStart = list[cur]
        codeSpanEnd.set(p, closeStart + len)
        cursorByLen.set(len, cur + 1)
        p = closeStart + len
        continue
      }
      p += len
      continue
    }
    p += 1
  }

  // Pass 3 (O(n))：跳过代码段与反斜杠转义，单遍栈匹配 [...] 与 (...)
  const bracketClose = new Map<number, number>()
  const parenClose = new Map<number, number>()
  const bracketStack: number[] = []
  const parenStack: number[] = []
  p = 0
  while (p < n) {
    const codeEnd = codeSpanEnd.get(p)
    if (codeEnd !== undefined) {
      p = codeEnd
      continue
    }
    const code = line.charCodeAt(p)
    if (code === 0x5c && p + 1 < n && isAsciiPunctuation(line.charCodeAt(p + 1))) {
      p += 2
      continue
    }
    if (code === 0x5b) {
      bracketStack.push(p)
    } else if (code === 0x5d) {
      const open = bracketStack.pop()
      if (open !== undefined) {
        bracketClose.set(open, p)
      }
    } else if (code === 0x28) {
      parenStack.push(p)
    } else if (code === 0x29) {
      const open = parenStack.pop()
      if (open !== undefined) {
        parenClose.set(open, p)
      }
    }
    p += 1
  }

  // Pass 4 (O(n))：反向预处理下一个空白字符位置，O(1) 判定无尖括号 URL 是否含空白
  const nextWhitespace = new Int32Array(n + 1)
  let nextWs = n
  nextWhitespace[n] = n
  for (let k = n - 1; k >= 0; k -= 1) {
    if (isWhitespaceCode(line.charCodeAt(k))) {
      nextWs = k
    }
    nextWhitespace[k] = nextWs
  }

  return { codeSpanEnd, bracketClose, parenClose, nextWhitespace }
}

function normalizeCodeSpanContent(raw: string): string {
  // CommonMark: 若首尾均为空格且不全为空格，剥离首尾各一个空格
  if (raw.length >= 2 && raw.startsWith(' ') && raw.endsWith(' ') && raw.trim().length > 0) {
    return raw.slice(1, -1)
  }
  return raw
}

function parseLinkDestination(
  line: string,
  openParenIdx: number,
  pre: PrecomputedInline
): { rawUrl: string; closeParenIdx: number } | null {
  const n = line.length
  let destStart = openParenIdx + 1
  while (destStart < n && (line.charCodeAt(destStart) === 0x20 || line.charCodeAt(destStart) === 0x09)) {
    destStart += 1
  }
  if (destStart >= n) return null

  // 形式 1：<url> 尖括号目标
  if (line.charCodeAt(destStart) === 0x3c) {
    const limit = Math.min(n, destStart + 1 + MAX_LINK_URL_CHARS)
    let j = destStart + 1
    while (j < limit) {
      const ch = line.charCodeAt(j)
      if (ch === 0x5c && j + 1 < limit && isAsciiPunctuation(line.charCodeAt(j + 1))) {
        j += 2
        continue
      }
      if (ch === 0x3c || ch === 0x0a || ch === 0x0d) {
        return null
      }
      if (ch === 0x3e) {
        let after = j + 1
        while (after < n && (line.charCodeAt(after) === 0x20 || line.charCodeAt(after) === 0x09)) {
          after += 1
        }
        if (after < n && line.charCodeAt(after) === 0x29) {
          return {
            rawUrl: line.slice(destStart + 1, j),
            closeParenIdx: after
          }
        }
        return null
      }
      j += 1
    }
    return null
  }

  // 形式 2：普通平衡括号目标 (url)，依赖 O(n) 预处理 parenClose 与 nextWhitespace 保证 O(1) 判定
  const closeParenIdx = pre.parenClose.get(openParenIdx)
  if (closeParenIdx === undefined) return null

  let destEnd = closeParenIdx
  while (destEnd > destStart && (line.charCodeAt(destEnd - 1) === 0x20 || line.charCodeAt(destEnd - 1) === 0x09)) {
    destEnd -= 1
  }
  if (destEnd <= destStart || destEnd - destStart > MAX_LINK_URL_CHARS) return null
  if (pre.nextWhitespace[destStart] < destEnd) return null

  return {
    rawUrl: line.slice(destStart, destEnd),
    closeParenIdx
  }
}

function applyDoubleDelimiter(text: string, marker: string, openTag: string, closeTag: string): string {
  const mLen = marker.length
  const first = text.indexOf(marker)
  if (first === -1) return text

  const parts: string[] = []
  let i = 0
  while (i < text.length) {
    const open = text.indexOf(marker, i)
    if (open === -1) {
      parts.push(text.slice(i))
      break
    }
    // 跳过 marker 紧接的同字符（如 ***），确保单调前进
    const contentStart = open + mLen
    if (contentStart >= text.length) {
      parts.push(text.slice(i))
      break
    }
    const close = text.indexOf(marker, contentStart)
    if (close === -1) {
      parts.push(text.slice(i))
      break
    }
    if (close === contentStart) {
      parts.push(text.slice(i, contentStart))
      i = contentStart
      continue
    }
    parts.push(text.slice(i, open), openTag, text.slice(contentStart, close), closeTag)
    i = close + mLen
  }
  return parts.join('')
}

function applySingleDelimiter(
  text: string,
  markerChar: string,
  openTag: string,
  closeTag: string,
  checkWordBoundary: boolean
): string {
  if (text.indexOf(markerChar) === -1) return text
  const markerCode = markerChar.charCodeAt(0)
  const parts: string[] = []
  let i = 0

  while (i < text.length) {
    const open = text.indexOf(markerChar, i)
    if (open === -1) {
      parts.push(text.slice(i))
      break
    }
    // 忽略连续双符号（留给上一步或字面保留）
    if (open + 1 < text.length && text.charCodeAt(open + 1) === markerCode) {
      let runEnd = open + 2
      while (runEnd < text.length && text.charCodeAt(runEnd) === markerCode) {
        runEnd += 1
      }
      parts.push(text.slice(i, runEnd))
      i = runEnd
      continue
    }
    if (
      checkWordBoundary &&
      open > 0 &&
      isWordChar(text.charCodeAt(open - 1)) &&
      open + 1 < text.length &&
      isWordChar(text.charCodeAt(open + 1))
    ) {
      parts.push(text.slice(i, open + 1))
      i = open + 1
      continue
    }

    let searchFrom = open + 1
    let close = -1
    while (searchFrom < text.length) {
      const cand = text.indexOf(markerChar, searchFrom)
      if (cand === -1) {
        break
      }
      if (cand + 1 < text.length && text.charCodeAt(cand + 1) === markerCode) {
        let runEnd = cand + 2
        while (runEnd < text.length && text.charCodeAt(runEnd) === markerCode) {
          runEnd += 1
        }
        searchFrom = runEnd
        continue
      }
      if (
        checkWordBoundary &&
        cand > 0 &&
        isWordChar(text.charCodeAt(cand - 1)) &&
        cand + 1 < text.length &&
        isWordChar(text.charCodeAt(cand + 1))
      ) {
        searchFrom = cand + 1
        continue
      }
      if (cand > open + 1) {
        close = cand
        break
      }
      searchFrom = cand + 1
    }

    if (close === -1) {
      // 后方不再存在合法闭合符，直接输出剩余文本并终止，保证严格 O(n)
      parts.push(text.slice(i))
      break
    }

    parts.push(text.slice(i, open), openTag, text.slice(open + 1, close), closeTag)
    i = close + 1
  }

  return parts.join('')
}

function renderEmphasisOnPlainText(plain: string): string {
  if (!plain) return ''
  let html = escapeHtml(plain)
  html = applyDoubleDelimiter(html, '**', '<strong>', '</strong>')
  html = applyDoubleDelimiter(html, '__', '<strong>', '</strong>')
  html = applyDoubleDelimiter(html, '~~', '<del>', '</del>')
  html = applySingleDelimiter(html, '*', '<em>', '</em>', false)
  html = applySingleDelimiter(html, '_', '<em>', '</em>', true)
  return html
}

function renderInlineSegments(line: string, allowLinks: boolean): string {
  if (!line) return ''
  // 快速路径：不含反引号、方括号、反斜杠时直接跳过预处理与分词扫描
  if (!line.includes('`') && !line.includes('\\') && (!allowLinks || !line.includes('['))) {
    return renderEmphasisOnPlainText(line)
  }
  const pre = precomputeInline(line)
  const segments: InlineSegment[] = []
  let plainStart = 0
  let p = 0
  const n = line.length

  const flushPlain = (end: number) => {
    if (end > plainStart) {
      segments.push({ rawHtml: false, value: line.slice(plainStart, end) })
    }
  }

  while (p < n) {
    const stepStart = p

    // 1) 行内代码段（最高优先级，先分词保护）
    const codeEnd = pre.codeSpanEnd.get(p)
    if (codeEnd !== undefined) {
      flushPlain(p)
      let tickLen = 0
      while (p + tickLen < codeEnd && line.charCodeAt(p + tickLen) === 0x60) {
        tickLen += 1
      }
      const rawCode = normalizeCodeSpanContent(line.slice(p + tickLen, codeEnd - tickLen))
      segments.push({
        rawHtml: true,
        value: `<code class="v2-md-inline-code">${escapeHtml(rawCode)}</code>`
      })
      p = codeEnd
      plainStart = p
      continue
    }

    const ch = line.charCodeAt(p)

    // 2) 反斜杠转义 ASCII 标点（立即固化为纯文本 HTML 片段，防止被后续强调/链接误解析）
    if (ch === 0x5c && p + 1 < n && isAsciiPunctuation(line.charCodeAt(p + 1))) {
      flushPlain(p)
      segments.push({ rawHtml: true, value: escapeHtml(line[p + 1]) })
      p += 2
      plainStart = p
      continue
    }

    // 3) 行内链接 [label](dest) 与图片 ![alt](dest)（图片禁 <img>，按纯文本 label 渲染）
    if (allowLinks && (ch === 0x5b || (ch === 0x21 && p + 1 < n && line.charCodeAt(p + 1) === 0x5b))) {
      const isImage = ch === 0x21
      const openBracket = isImage ? p + 1 : p
      const closeBracket = pre.bracketClose.get(openBracket)
      if (closeBracket !== undefined && closeBracket + 1 < n && line.charCodeAt(closeBracket + 1) === 0x28) {
        const parsedDest = parseLinkDestination(line, closeBracket + 1, pre)
        if (parsedDest) {
          const rawLabel = line.slice(openBracket + 1, closeBracket)
          const renderedLabel = renderInlineSegments(rawLabel, false)
          flushPlain(p)
          if (isImage) {
            segments.push({ rawHtml: true, value: renderedLabel })
          } else {
            const safeUrl = sanitizeMarkdownLinkUrl(parsedDest.rawUrl)
            if (safeUrl) {
              segments.push({
                rawHtml: true,
                value: `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">${renderedLabel}</a>`
              })
            } else {
              segments.push({ rawHtml: true, value: renderedLabel })
            }
          }
          p = parsedDest.closeParenIdx + 1
          plainStart = p
          continue
        }
      }
    }

    p = stepStart + 1
  }

  flushPlain(n)

  let result = ''
  for (const seg of segments) {
    result += seg.rawHtml ? seg.value : renderEmphasisOnPlainText(seg.value)
  }
  return result
}

// === 块级解析：严格遵守 CommonMark 代码围栏边界与循环单调递增 ===

interface FenceOpen {
  readonly indent: number
  readonly char: '`' | '~'
  readonly length: number
  readonly lang: string
}

function countLeadingSpaces(line: string): number {
  let count = 0
  while (count < line.length && line.charCodeAt(count) === 0x20) {
    count += 1
  }
  return count
}

function matchFenceOpen(rawLine: string): FenceOpen | null {
  const indent = countLeadingSpaces(rawLine)
  if (indent > 3) return null
  const rest = rawLine.slice(indent)
  if (rest.length < 3) return null
  const first = rest[0]
  if (first !== '`' && first !== '~') return null

  let length = 0
  while (length < rest.length && rest[length] === first) {
    length += 1
  }
  if (length < 3) return null

  const info = rest.slice(length)
  // CommonMark: 反引号围栏的 info-string 不允许包含反引号
  if (first === '`' && info.includes('`')) {
    return null
  }
  const rawLang = info.trim().split(/\s+/)[0] ?? ''
  const safeLang = /^[A-Za-z0-9_+-]{1,32}$/.test(rawLang) ? rawLang.replace(/[^A-Za-z0-9_-]/g, '') : ''
  return { indent, char: first, length, lang: safeLang }
}

function isFenceClose(rawLine: string, fence: FenceOpen): boolean {
  const indent = countLeadingSpaces(rawLine)
  if (indent > 3) return false
  const rest = rawLine.slice(indent)
  if (rest.length < fence.length || rest[0] !== fence.char) return false

  let count = 0
  while (count < rest.length && rest[count] === fence.char) {
    count += 1
  }
  if (count < fence.length) return false

  for (let j = count; j < rest.length; j += 1) {
    const code = rest.charCodeAt(j)
    if (code !== 0x20 && code !== 0x09) {
      return false
    }
  }
  return true
}

function stripIndentUpTo(line: string, maxSpaces: number): string {
  if (maxSpaces <= 0) return line
  let removed = 0
  while (removed < maxSpaces && removed < line.length && line.charCodeAt(removed) === 0x20) {
    removed += 1
  }
  return removed > 0 ? line.slice(removed) : line
}

function matchHorizontalRule(rawLine: string): boolean {
  const indent = countLeadingSpaces(rawLine)
  if (indent > 3) return false
  const rest = rawLine.slice(indent)
  let marker = ''
  let count = 0
  for (let i = 0; i < rest.length; i += 1) {
    const ch = rest[i]
    if (ch === ' ' || ch === '\t') continue
    if (ch !== '-' && ch !== '*' && ch !== '_') return false
    if (!marker) {
      marker = ch
    } else if (ch !== marker) {
      return false
    }
    count += 1
  }
  return count >= 3
}

function matchHeading(rawLine: string): { level: number; content: string } | null {
  const indent = countLeadingSpaces(rawLine)
  if (indent > 3) return null
  const rest = rawLine.slice(indent)
  let level = 0
  while (level < rest.length && level < 7 && rest.charCodeAt(level) === 0x23) {
    level += 1
  }
  if (level < 1 || level > 6) return null
  if (level >= rest.length || (rest.charCodeAt(level) !== 0x20 && rest.charCodeAt(level) !== 0x09)) {
    return null
  }
  const content = rest.slice(level + 1).trim()
  if (!content) return null
  return { level, content }
}

function matchBlockquote(rawLine: string): string | null {
  const indent = countLeadingSpaces(rawLine)
  if (indent > 3) return null
  const rest = rawLine.slice(indent)
  if (!rest.startsWith('>')) return null
  return rest.length > 1 && (rest[1] === ' ' || rest[1] === '\t') ? rest.slice(2) : rest.slice(1)
}

function matchUnorderedListItem(rawLine: string): string | null {
  const indent = countLeadingSpaces(rawLine)
  if (indent > 3) return null
  const rest = rawLine.slice(indent)
  if (rest.length < 2) return null
  const marker = rest[0]
  if (marker !== '-' && marker !== '*' && marker !== '+') return null
  if (rest[1] !== ' ' && rest[1] !== '\t') return null
  return rest.slice(2).trimStart()
}

function matchOrderedListItem(rawLine: string): string | null {
  const indent = countLeadingSpaces(rawLine)
  if (indent > 3) return null
  const rest = rawLine.slice(indent)
  let digits = 0
  while (digits < rest.length && digits < 10 && rest.charCodeAt(digits) >= 0x30 && rest.charCodeAt(digits) <= 0x39) {
    digits += 1
  }
  if (digits < 1 || digits > 9 || digits + 1 >= rest.length) return null
  const sep = rest[digits]
  if (sep !== '.' && sep !== ')') return null
  if (rest[digits + 1] !== ' ' && rest[digits + 1] !== '\t') return null
  return rest.slice(digits + 2).trimStart()
}

function splitTableRowBounded(line: string): string[] | null {
  const trimmed = line.trim()
  if (!trimmed.includes('|')) return null
  const start = trimmed.startsWith('|') ? 1 : 0
  const end = trimmed.endsWith('|') && trimmed.length > start ? trimmed.length - 1 : trimmed.length
  const cells: string[] = []
  let cellStart = start
  for (let i = start; i <= end; i += 1) {
    if (i === end || trimmed.charCodeAt(i) === 0x7c) {
      cells.push(trimmed.slice(cellStart, i).trim())
      if (cells.length > MAX_TABLE_COLUMNS) {
        return null
      }
      cellStart = i + 1
    }
  }
  return cells.length > 0 ? cells : null
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed.includes('|') || !trimmed.includes('-')) return false
  const cells = splitTableRowBounded(trimmed)
  if (!cells || cells.length === 0) return false
  return cells.every((c) => /^:?-{3,}:?$/.test(c))
}

function isParagraphInterruptor(lines: string[], idx: number): boolean {
  const raw = lines[idx]
  if (!raw.trim()) return true
  if (matchFenceOpen(raw) !== null) return true
  if (matchHorizontalRule(raw)) return true
  if (matchHeading(raw) !== null) return true
  if (matchBlockquote(raw) !== null) return true
  if (matchUnorderedListItem(raw) !== null) return true
  if (matchOrderedListItem(raw) !== null) return true
  if (idx + 1 < lines.length && isTableSeparatorLine(lines[idx + 1]) && splitTableRowBounded(raw) !== null) {
    return true
  }
  return false
}

function markdownToUnsafeHtml(markdown: string, maxBytes: number = BOT_MAX_INLINE_TEXT_BYTES): string {
  const normalized = clampUtf8Text(markdown, maxBytes).replace(/\r\n?/g, '\n')
  const lines = normalized.split('\n')
  const out: string[] = []
  let i = 0

  while (i < lines.length) {
    const iterStart = i
    const rawLine = lines[i]

    if (!rawLine.trim()) {
      i += 1
      continue
    }

    // 1) CommonMark Fenced Code Block (``` / ~~~)
    const fence = matchFenceOpen(rawLine)
    if (fence !== null) {
      const codeLines: string[] = []
      i += 1
      while (i < lines.length && !isFenceClose(lines[i], fence)) {
        codeLines.push(escapeHtml(stripIndentUpTo(lines[i], fence.indent)))
        i += 1
      }
      if (i < lines.length) {
        i += 1
      }
      const langClass = fence.lang ? ` class="language-${escapeHtml(fence.lang)}"` : ''
      out.push(`<pre class="v2-md-pre"><code${langClass}>${codeLines.join('\n')}</code></pre>`)
      continue
    }

    // 2) Horizontal rule
    if (matchHorizontalRule(rawLine)) {
      out.push('<hr />')
      i += 1
      continue
    }

    // 3) Heading
    const heading = matchHeading(rawLine)
    if (heading !== null) {
      out.push(`<h${heading.level}>${renderInlineSegments(heading.content, true)}</h${heading.level}>`)
      i += 1
      continue
    }

    // 4) GFM Table (header + separator + rows, 列数受控保证 O(n))
    if (i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) {
      const headers = splitTableRowBounded(rawLine)
      if (headers) {
        i += 2
        const rows: string[][] = []
        while (i < lines.length && lines[i].trim()) {
          const row = splitTableRowBounded(lines[i])
          if (!row) break
          rows.push(row)
          i += 1
        }
        const headHtml = headers.map((h) => `<th>${renderInlineSegments(h, true)}</th>`).join('')
        const bodyHtml = rows
          .map((r) => `<tr>${r.map((c) => `<td>${renderInlineSegments(c, true)}</td>`).join('')}</tr>`)
          .join('')
        out.push(`<table><thead><tr>${headHtml}</tr></thead><tbody>${bodyHtml}</tbody></table>`)
        continue
      }
    }

    // 5) Blockquote
    if (matchBlockquote(rawLine) !== null) {
      const quoteLines: string[] = []
      while (i < lines.length) {
        const content = matchBlockquote(lines[i])
        if (content === null) break
        quoteLines.push(renderInlineSegments(content, true))
        i += 1
      }
      out.push(`<blockquote><p>${quoteLines.join('\n')}</p></blockquote>`)
      continue
    }

    // 6) Unordered list
    if (matchUnorderedListItem(rawLine) !== null) {
      const items: string[] = []
      while (i < lines.length) {
        const item = matchUnorderedListItem(lines[i])
        if (item === null) break
        items.push(`<li>${renderInlineSegments(item, true)}</li>`)
        i += 1
      }
      out.push(`<ul>${items.join('')}</ul>`)
      continue
    }

    // 7) Ordered list
    if (matchOrderedListItem(rawLine) !== null) {
      const items: string[] = []
      while (i < lines.length) {
        const item = matchOrderedListItem(lines[i])
        if (item === null) break
        items.push(`<li>${renderInlineSegments(item, true)}</li>`)
        i += 1
      }
      out.push(`<ol>${items.join('')}</ol>`)
      continue
    }

    // 8) Paragraph：始终至少消费当前行 lines[i]，杜绝任何边界不匹配引发的死循环
    const paraLines: string[] = [renderInlineSegments(rawLine, true)]
    i += 1
    while (i < lines.length && !isParagraphInterruptor(lines, i)) {
      paraLines.push(renderInlineSegments(lines[i], true))
      i += 1
    }
    out.push(`<p>${paraLines.join('\n')}</p>`)

    // 防御性不变量：保证每次外层迭代索引严格前进
    if (i <= iterStart) {
      i = iterStart + 1
    }
  }

  return out.join('')
}

/**
 * 将 Bot 回复安全渲染为净化后的 HTML：
 * - 默认上限为 BOT_MAX_INLINE_TEXT_BYTES (256 KiB)，用于常规内联 Bot 气泡；
 * - 展开 FULL_TEXT .md 回复时可显式传入 BOT_FULL_TEXT_EXPAND_MAX_BYTES (2 MiB)。
 * 1) 块级与行内循环严格单调前进且 O(n) 线性复杂度；
 * 2) 先分词保护行内代码与行内链接（白名单 http/https/mailto），避免强调规则损坏标签与 URL；
 * 3) 所有纯文本先转义 HTML 实体，禁止执行原生 HTML；
 * 4) 最终结果强制经 DOMPurify 严格净化。
 */
export function renderSafeBotMarkdown(text: string, maxBytes: number = BOT_MAX_INLINE_TEXT_BYTES): string {
  if (typeof text !== 'string' || !text) return ''
  const effectiveMaxBytes = Number.isFinite(maxBytes) && maxBytes > 0 ? Math.floor(maxBytes) : BOT_MAX_INLINE_TEXT_BYTES
  const html = markdownToUnsafeHtml(text, effectiveMaxBytes)
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS: ALLOWED_MD_TAGS,
    ALLOWED_ATTR: ALLOWED_MD_ATTRS,
    ALLOW_DATA_ATTR: false,
    FORBID_TAGS: FORBIDDEN_MD_TAGS,
    FORBID_ATTR: ['style', 'onerror', 'onload', 'onclick', 'onmouseover', 'onfocus', 'onblur']
  })
}
