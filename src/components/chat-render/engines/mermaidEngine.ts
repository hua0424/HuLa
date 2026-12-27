import DOMPurify from 'dompurify'

export interface MermaidRenderResult {
  readonly svg: string
  readonly width: number
  readonly height: number
}

const MERMAID_FORBID_TAGS = [
  'foreignObject',
  'script',
  'iframe',
  'frame',
  'object',
  'embed',
  'form',
  'a',
  'image',
  'feImage',
  'animate',
  'animateTransform',
  'animateMotion',
  'set'
]

const MERMAID_FORBID_TAG_SET = new Set(MERMAID_FORBID_TAGS.map((tag) => tag.toLowerCase()))
const MERMAID_FORBID_TAGS_ALL_CASES = Array.from(
  new Set([...MERMAID_FORBID_TAGS, ...MERMAID_FORBID_TAGS.map((tag) => tag.toLowerCase())])
)

const ALLOWED_SVG_TYPE_SELECTORS = new Set([
  'svg',
  'g',
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'text',
  'tspan',
  'marker',
  'defs',
  'use',
  'lineargradient',
  'radialgradient',
  'stop',
  'clippath',
  'mask',
  'pattern',
  'filter',
  'symbol'
])

function isPureFragmentRef(raw: string | null): boolean {
  if (!raw) return false
  return /^#[^\s#]+$/.test(raw.trim())
}

function hasDisallowedCssUrl(value: string): boolean {
  const urlRe = /url\s*\(([^)]*)\)/gi
  let match: RegExpExecArray | null = urlRe.exec(value)
  while (match !== null) {
    const inner = match[1]
      .trim()
      .replace(/^['"]|['"]$/g, '')
      .trim()
    if (!isPureFragmentRef(inner)) {
      return true
    }
    match = urlRe.exec(value)
  }
  return false
}

function isSvgScopedSelector(rawSelector: string): boolean {
  const selector = rawSelector.trim()
  if (!selector || selector.includes('*') || /:root\b/i.test(selector)) {
    return false
  }
  // 将组合器拆分为复合选择器逐段检查，必须全部落在 SVG 图形元素或 .pele 作用域内
  const parts = selector.split(/[\s>+~]+/).filter(Boolean)
  if (parts.length === 0) return false

  let hasSvgOrPeleAnchor = false
  for (const part of parts) {
    if (part.startsWith('.pele')) {
      hasSvgOrPeleAnchor = true
      continue
    }
    // 提取前导类型选择器（若有）
    const typeMatch = part.match(/^([a-zA-Z][a-zA-Z0-9-]*)/)
    if (typeMatch) {
      const tag = typeMatch[1].toLowerCase()
      if (!ALLOWED_SVG_TYPE_SELECTORS.has(tag)) {
        return false
      }
      hasSvgOrPeleAnchor = true
      continue
    }
    // 纯类名/ID 选择器仅在已存在 .pele 或 SVG 祖先锚点时放行，避免泄露到宿主页面任意 class
    if (!hasSvgOrPeleAnchor) {
      return false
    }
  }
  return hasSvgOrPeleAnchor
}

function sanitizeSvgDeclarations(rawBody: string): string {
  const kept: string[] = []
  for (const decl of rawBody.split(';')) {
    const trimmed = decl.trim()
    if (!trimmed) continue
    const colonIdx = trimmed.indexOf(':')
    if (colonIdx <= 0) continue
    const prop = trimmed.slice(0, colonIdx).trim()
    const val = trimmed.slice(colonIdx + 1).trim()
    if (!prop || !val) continue
    if (/expression\s*\(|-moz-binding|behavior\s*:|javascript\s*:/i.test(val)) continue
    if (/url\s*\(/i.test(val) && hasDisallowedCssUrl(val)) continue
    kept.push(`${prop}: ${val}`)
  }
  return kept.join('; ')
}

/**
 * 净化 Mermaid SVG 内嵌 <style>：
 * 1. 移除 @import 及所有外部 at-rule URL；
 * 2. 拒绝除纯内部锚点 url(#...) 之外的 url(...) 引用；
 * 3. 过滤非 SVG / 非 .pele 作用域选择器，防止污染宿主页面元素。
 */
export function sanitizeSvgStyleCss(rawCss: string): string {
  if (!rawCss) return ''
  // 去注释并移除尖括号防止样式标签逃逸
  let css = rawCss.replace(/\/\*[\s\S]*?\*\//g, '').replace(/[<>]/g, '')
  // 移除 @import / @charset / @namespace 等分号结尾 at-rule
  css = css.replace(/@(?:import|charset|namespace)\b[^;]*;?/gi, '')

  const keptRules: string[] = []
  let i = 0
  const n = css.length
  while (i < n) {
    while (i < n && /\s/.test(css[i])) i += 1
    if (i >= n) break

    const openBrace = css.indexOf('{', i)
    if (openBrace === -1) break
    const prelude = css.slice(i, openBrace).trim()

    // 匹配对应的闭合花括号（支持嵌套 at-rule 如 @media，直接丢弃含外部资源的 at-rule）
    let depth = 1
    let j = openBrace + 1
    while (j < n && depth > 0) {
      if (css[j] === '{') depth += 1
      else if (css[j] === '}') depth -= 1
      j += 1
    }
    const body = css.slice(openBrace + 1, depth === 0 ? j - 1 : j)
    i = j

    if (!prelude || prelude.startsWith('@')) {
      continue
    }

    const safeSelectors = prelude
      .split(',')
      .map((s) => s.trim())
      .filter(isSvgScopedSelector)
    if (safeSelectors.length === 0) continue

    const safeDecls = sanitizeSvgDeclarations(body)
    if (!safeDecls) continue
    keptRules.push(`${safeSelectors.join(', ')} { ${safeDecls}; }`)
  }

  return keptRules.join('\n')
}

function readCssToken(name: string, fallback: string): string {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return fallback
  }
  try {
    const value = window.getComputedStyle(document.documentElement).getPropertyValue(name).trim()
    return value || fallback
  } catch {
    return fallback
  }
}

export function resolveMermaidThemeVars(): Record<string, string> {
  return {
    '--pele-bg': readCssToken('--v2-bg-canvas', '#ffffff'),
    '--pele-fg': readCssToken('--v2-text-primary', '#18181b'),
    '--pele-muted': readCssToken('--v2-text-secondary', '#64748b'),
    '--pele-line': readCssToken('--v2-text-secondary', '#64748b'),
    '--pele-surface': readCssToken('--v2-bg-sidebar', '#f7f9fc'),
    '--pele-surface-alt': readCssToken('--v2-bg-rail', '#eef2f7'),
    '--pele-border': readCssToken('--v2-border-subtle', '#e4e9f0'),
    '--pele-accent': readCssToken('--v2-accent', '#2563eb'),
    '--pele-font': readCssToken('--v2-font-sans', 'system-ui, -apple-system, sans-serif'),
    '--pele-radius': '6px'
  }
}

interface PreSanitizeResult {
  readonly svgMarkup: string
  readonly sanitizedStyles: string[]
}

function preSanitizeSvgDom(rawSvg: string): PreSanitizeResult {
  if (typeof DOMParser === 'undefined') {
    return { svgMarkup: rawSvg, sanitizedStyles: [] }
  }
  const parser = new DOMParser()
  let svgRoot: Element | null = null
  const xmlDoc = parser.parseFromString(rawSvg, 'image/svg+xml')
  if (!xmlDoc.querySelector('parsererror') && xmlDoc.documentElement?.tagName.toLowerCase() === 'svg') {
    svgRoot = xmlDoc.documentElement
  } else {
    const htmlDoc = parser.parseFromString(rawSvg, 'text/html')
    svgRoot = htmlDoc.querySelector('svg')
  }
  if (!svgRoot) {
    return { svgMarkup: rawSvg, sanitizedStyles: [] }
  }

  const sanitizedStyles: string[] = []
  const elements = [svgRoot, ...Array.from(svgRoot.querySelectorAll('*'))]
  for (const el of elements) {
    if (el !== svgRoot && !el.parentNode) continue
    const tagLower = el.tagName.toLowerCase()
    if (MERMAID_FORBID_TAG_SET.has(tagLower)) {
      el.remove()
      continue
    }
    if (tagLower === 'style') {
      const cleanedCss = sanitizeSvgStyleCss(el.textContent ?? '')
      if (cleanedCss) {
        sanitizedStyles.push(cleanedCss)
      }
      // 先摘除 <style> 再交 DOMPurify（避免 DOMPurify/happy-dom 删前置 <style> 时误丢后续图形节点），
      // 净化完成后仅将通过 SVG/.pele 作用域校验的安全规则通过 textContent 挂回 <svg>
      el.remove()
      continue
    }
    for (const attr of Array.from(el.attributes)) {
      const attrLower = attr.name.toLowerCase()
      if (attrLower.startsWith('on')) {
        el.removeAttribute(attr.name)
        continue
      }
      if (attrLower === 'href' || attrLower === 'xlink:href') {
        if (!isPureFragmentRef(attr.value)) {
          el.removeAttribute(attr.name)
        }
        continue
      }
      if (attrLower === 'style' && /url\s*\(/i.test(attr.value)) {
        const cleanedStyle = sanitizeSvgDeclarations(attr.value)
        if (!cleanedStyle) {
          el.removeAttribute(attr.name)
        } else {
          el.setAttribute(attr.name, cleanedStyle)
        }
      }
    }
  }
  return { svgMarkup: svgRoot.outerHTML, sanitizedStyles }
}

function attachSanitizedSvgStyles(cleanSvg: string, sanitizedStyles: string[]): string {
  if (sanitizedStyles.length === 0 || typeof DOMParser === 'undefined') {
    return cleanSvg
  }
  const parser = new DOMParser()
  const doc = parser.parseFromString(cleanSvg, 'image/svg+xml')
  if (doc.querySelector('parsererror') || doc.documentElement?.tagName.toLowerCase() !== 'svg') {
    return cleanSvg
  }
  const styleEl = doc.createElementNS('http://www.w3.org/2000/svg', 'style')
  styleEl.textContent = sanitizedStyles.join('\n')
  doc.documentElement.prepend(styleEl)
  return doc.documentElement.outerHTML
}

/**
 * 对 pele 输出的 SVG 执行 DOM 预处理 + DOMPurify 二次净化：
 * 严格禁用 foreignObject/script/iframe/image/feImage/animate* /set/a 与 on*、
 * 仅允许纯内部锚点 href/#fragment，并净化 <style> 防止外链与宿主样式泄露。
 */
export function sanitizeMermaidSvg(rawSvg: string): string {
  const { svgMarkup, sanitizedStyles } = preSanitizeSvgDom(rawSvg ?? '')
  const purified = String(
    DOMPurify.sanitize(svgMarkup, {
      USE_PROFILES: { svg: true, svgFilters: true },
      FORBID_TAGS: MERMAID_FORBID_TAGS_ALL_CASES,
      ALLOW_DATA_ATTR: false
    })
  )
  return attachSanitizedSvgStyles(purified, sanitizedStyles)
}

/**
 * 懒加载 pele/lazy 并渲染 Mermaid 图表为净化后的安全 SVG。
 */
export async function renderMermaidSvg(source: string): Promise<MermaidRenderResult> {
  const pele = await import('pele/lazy')
  const themeVars = resolveMermaidThemeVars()
  const rendered = await pele.renderAsync(source, {
    responsive: true,
    links: false,
    images: false,
    fontFamily: themeVars['--pele-font'],
    fontFamilyMono: readCssToken('--v2-font-mono', 'ui-monospace, SFMono-Regular, Consolas, Menlo, monospace')
  })

  const safeSvg = sanitizeMermaidSvg(rendered.svg)
  if (!safeSvg.includes('<svg')) {
    throw new Error('Mermaid 渲染产物为空或未通过安全净化')
  }

  return {
    svg: safeSvg,
    width: rendered.width,
    height: rendered.height
  }
}
