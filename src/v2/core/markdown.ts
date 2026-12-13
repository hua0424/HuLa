import DOMPurify from 'dompurify'

export const AICLAW_MAX_INLINE_TEXT_BYTES = 262_144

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

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

const HTML_ENTITY_DECODE_MAP: Record<string, string> = {
  '&amp;': '&',
  '&quot;': '"',
  '&#39;': "'",
  '&lt;': '<',
  '&gt;': '>'
}

function unescapeBasicEntitiesForUrlCheck(raw: string): string {
  return raw.replace(/&(?:amp|quot|#39|lt|gt);/g, (entity) => HTML_ENTITY_DECODE_MAP[entity] ?? entity)
}

export function sanitizeMarkdownLinkUrl(rawEscapedUrl: string): string | null {
  const unescaped = unescapeBasicEntitiesForUrlCheck(rawEscapedUrl).trim()
  if (!unescaped) return null
  for (let i = 0; i < unescaped.length; i += 1) {
    const code = unescaped.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) {
      return null
    }
  }
  try {
    const parsed = new URL(unescaped)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:' && parsed.protocol !== 'mailto:') {
      return null
    }
    return parsed.toString()
  } catch {
    return null
  }
}

function clampUtf8Text(input: string, maxBytes: number): string {
  if (!input) return ''
  // 快速路径：ASCII 最大 1 字节，任意 UTF-16 code unit 至多占 3 字节 UTF-8
  if (input.length * 3 <= maxBytes) {
    return input
  }
  const encoder = new TextEncoder()
  const bytes = encoder.encode(input)
  if (bytes.byteLength <= maxBytes) {
    return input
  }
  // 截断至合法 UTF-8 字符边界
  let cut = maxBytes
  while (cut > 0 && (bytes[cut] & 0xc0) === 0x80) {
    cut -= 1
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, cut))
}

function renderInlineMarkdown(escapedLine: string): string {
  // 先抽出行内代码段，避免代码内部被加粗/斜体/链接二次改写
  const codeTokens: string[] = []
  let work = escapedLine.replace(/`([^`\n]+)`/g, (_match, code: string) => {
    const idx = codeTokens.length
    codeTokens.push(`<code class="v2-md-inline-code">${code}</code>`)
    return `\uE000CODE${idx}\uE001`
  })

  // Markdown 链接：[label](url)，仅放行 http/https/mailto；禁用图片标签防止外部资源/XSS
  work = work.replace(/!?\[([^\]]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g, (full, label: string, rawUrl: string) => {
    if (full.startsWith('!')) {
      return label
    }
    const safeUrl = sanitizeMarkdownLinkUrl(rawUrl)
    if (!safeUrl) {
      return label
    }
    return `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">${label}</a>`
  })

  work = work.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
  work = work.replace(/__([^_\n]+)__/g, '<strong>$1</strong>')
  work = work.replace(/~~([^~\n]+)~~/g, '<del>$1</del>')
  work = work.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>')
  work = work.replace(/(^|[^_])_([^_\n]+)_(?!_)/g, '$1<em>$2</em>')

  return work.replace(/\uE000CODE(\d+)\uE001/g, (_m, idxStr: string) => codeTokens[Number(idxStr)] ?? '')
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed.includes('|') || !trimmed.includes('-')) return false
  const cells = trimmed
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim())
  return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c))
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim())
}

function markdownToUnsafeHtml(markdown: string): string {
  const normalized = clampUtf8Text(markdown, AICLAW_MAX_INLINE_TEXT_BYTES).replace(/\r\n?/g, '\n')
  const lines = normalized.split('\n')
  const out: string[] = []
  let i = 0

  while (i < lines.length) {
    const rawLine = lines[i]
    const trimmed = rawLine.trim()

    if (!trimmed) {
      i += 1
      continue
    }

    // Fenced code block ```lang
    const fenceMatch = /^```([A-Za-z0-9_-]{0,32})\s*$/.exec(trimmed)
    if (fenceMatch) {
      const lang = fenceMatch[1]
      const codeLines: string[] = []
      i += 1
      while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
        codeLines.push(escapeHtml(lines[i]))
        i += 1
      }
      if (i < lines.length) {
        i += 1
      }
      const langClass = lang ? ` class="language-${escapeHtml(lang)}"` : ''
      out.push(`<pre class="v2-md-pre"><code${langClass}>${codeLines.join('\n')}</code></pre>`)
      continue
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      out.push('<hr />')
      i += 1
      continue
    }

    // Heading
    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed)
    if (headingMatch) {
      const level = headingMatch[1].length
      out.push(`<h${level}>${renderInlineMarkdown(escapeHtml(headingMatch[2]))}</h${level}>`)
      i += 1
      continue
    }

    // Table (header + separator + rows)
    if (rawLine.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) {
      const headers = splitTableRow(rawLine)
      i += 2
      const rows: string[][] = []
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(splitTableRow(lines[i]))
        i += 1
      }
      const headHtml = headers.map((h) => `<th>${renderInlineMarkdown(escapeHtml(h))}</th>`).join('')
      const bodyHtml = rows
        .map((r) => `<tr>${r.map((c) => `<td>${renderInlineMarkdown(escapeHtml(c))}</td>`).join('')}</tr>`)
        .join('')
      out.push(`<table><thead><tr>${headHtml}</tr></thead><tbody>${bodyHtml}</tbody></table>`)
      continue
    }

    // Blockquote
    if (/^>\s?/.test(trimmed)) {
      const quoteLines: string[] = []
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        quoteLines.push(renderInlineMarkdown(escapeHtml(lines[i].trim().replace(/^>\s?/, ''))))
        i += 1
      }
      out.push(`<blockquote><p>${quoteLines.join('<br />')}</p></blockquote>`)
      continue
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = []
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(`<li>${renderInlineMarkdown(escapeHtml(lines[i].trim().replace(/^[-*+]\s+/, '')))}</li>`)
        i += 1
      }
      out.push(`<ul>${items.join('')}</ul>`)
      continue
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = []
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(`<li>${renderInlineMarkdown(escapeHtml(lines[i].trim().replace(/^\d+\.\s+/, '')))}</li>`)
        i += 1
      }
      out.push(`<ol>${items.join('')}</ol>`)
      continue
    }

    // Paragraph (collect consecutive non-block lines)
    const paraLines: string[] = []
    while (i < lines.length) {
      const nextTrimmed = lines[i].trim()
      if (
        !nextTrimmed ||
        /^```/.test(nextTrimmed) ||
        /^#{1,6}\s+/.test(nextTrimmed) ||
        /^>\s?/.test(nextTrimmed) ||
        /^[-*+]\s+/.test(nextTrimmed) ||
        /^\d+\.\s+/.test(nextTrimmed) ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(nextTrimmed)
      ) {
        break
      }
      paraLines.push(renderInlineMarkdown(escapeHtml(lines[i])))
      i += 1
    }
    out.push(`<p>${paraLines.join('<br />')}</p>`)
  }

  return out.join('')
}

/**
 * 将 AICLAW 最终 INLINE 回复（<=256 KiB）安全渲染为净化后的 HTML：
 * 1) 原始输入先转义 HTML 实体，禁止执行任何原生 HTML 标签；
 * 2) 链接协议白名单仅放行 http/https/mailto；
 * 3) 最终结果强制经 DOMPurify 严格净化。
 */
export function renderSafeAiclawMarkdown(text: string): string {
  if (typeof text !== 'string' || !text) return ''
  const html = markdownToUnsafeHtml(text)
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS: ALLOWED_MD_TAGS,
    ALLOWED_ATTR: ALLOWED_MD_ATTRS,
    ALLOW_DATA_ATTR: false,
    FORBID_TAGS: FORBIDDEN_MD_TAGS,
    FORBID_ATTR: ['style', 'onerror', 'onload', 'onclick', 'onmouseover', 'onfocus', 'onblur']
  })
}
