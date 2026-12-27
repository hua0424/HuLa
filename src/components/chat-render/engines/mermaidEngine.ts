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

function isPureFragmentRef(raw: string | null): boolean {
  if (!raw) return false
  return /^#[^\s#]+$/.test(raw.trim())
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

function parseSvgRoot(rawSvg: string): { doc: Document; svgRoot: Element } | null {
  if (typeof DOMParser === 'undefined') return null
  const parser = new DOMParser()
  const xmlDoc = parser.parseFromString(rawSvg, 'image/svg+xml')
  if (!xmlDoc.querySelector('parsererror') && xmlDoc.documentElement?.tagName.toLowerCase() === 'svg') {
    return { doc: xmlDoc, svgRoot: xmlDoc.documentElement }
  }
  const htmlDoc = parser.parseFromString(rawSvg, 'text/html')
  const svgRoot = htmlDoc.querySelector('svg')
  return svgRoot ? { doc: htmlDoc, svgRoot } : null
}

interface PreSanitizeResult {
  readonly svgMarkup: string
  readonly preservedStyles: string[]
}

function preSanitizeSvgDom(rawSvg: string): PreSanitizeResult {
  const parsed = parseSvgRoot(rawSvg)
  if (!parsed) {
    return { svgMarkup: rawSvg, preservedStyles: [] }
  }
  const { svgRoot } = parsed
  const preservedStyles: string[] = []
  const elements = [svgRoot, ...Array.from(svgRoot.querySelectorAll('*'))]

  for (const el of elements) {
    if (el !== svgRoot && !el.parentNode) continue
    const tagLower = el.tagName.toLowerCase()
    if (MERMAID_FORBID_TAG_SET.has(tagLower)) {
      el.remove()
      continue
    }
    if (tagLower === 'style') {
      const cssText = el.textContent ?? ''
      if (cssText.trim()) {
        preservedStyles.push(cssText)
      }
      // 先暂存原生 <style> 再交 DOMPurify（避免 DOMPurify/happy-dom 删前置 <style> 时误丢后续图形节点），
      // SVG-as-Image 隔离由 <img> 文档边界保障，净化后再原样挂回 root <svg>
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
      }
    }
  }
  return { svgMarkup: svgRoot.outerHTML, preservedStyles }
}

function finalizeStandaloneSvg(cleanSvg: string, preservedStyles: string[]): string {
  const parsed = parseSvgRoot(cleanSvg)
  if (!parsed) return cleanSvg
  const { doc, svgRoot } = parsed

  // SVG-as-Image 独立文档必须显式携带 XML 命名空间
  svgRoot.setAttribute('xmlns', 'http://www.w3.org/2000/svg')

  // 确保根 <svg> 含 pele 类名且保留既有 class
  const classes = (svgRoot.getAttribute('class') ?? '').split(/\s+/).filter(Boolean)
  if (!classes.includes('pele')) {
    classes.push('pele')
  }
  svgRoot.setAttribute('class', classes.join(' '))

  // 将当前主题 --pele-* 具体色值内联到根 <svg> style（保留既有非 --pele-* 样式声明，幂等去重）
  const themeVars = resolveMermaidThemeVars()
  const themeDecls = Object.entries(themeVars).map(([key, val]) => `${key}: ${val}`)
  const existingDecls = (svgRoot.getAttribute('style') ?? '')
    .split(';')
    .map((part) => part.trim())
    .filter((part) => Boolean(part) && !part.startsWith('--pele-'))
  svgRoot.setAttribute('style', `${[...themeDecls, ...existingDecls].join('; ')};`)

  // 挂回原生 <style>（由 SVG-as-Image 隔离文档承载，不泄漏到宿主 DOM）
  for (let i = preservedStyles.length - 1; i >= 0; i -= 1) {
    const styleEl = doc.createElementNS('http://www.w3.org/2000/svg', 'style')
    styleEl.textContent = preservedStyles[i]
    svgRoot.prepend(styleEl)
  }

  return svgRoot.outerHTML
}

/**
 * 将净化后的独立 SVG 转为 SVG-as-Image Data URI，交由 <img :src> 在隔离图片文档中渲染。
 */
export function toSvgDataUri(svgMarkup: string): string {
  if (!svgMarkup) return ''
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`
}

/**
 * 对 pele 输出的 SVG 执行 DOM 预处理 + DOMPurify 二次净化，并补齐独立 SVG-as-Image 所需的
 * xmlns、pele 类名与具体 --pele-* 主题色变量。
 */
export function sanitizeMermaidSvg(rawSvg: string): string {
  const { svgMarkup, preservedStyles } = preSanitizeSvgDom(rawSvg ?? '')
  const purified = String(
    DOMPurify.sanitize(svgMarkup, {
      USE_PROFILES: { svg: true, svgFilters: true },
      FORBID_TAGS: MERMAID_FORBID_TAGS_ALL_CASES,
      ALLOW_DATA_ATTR: false
    })
  )
  return finalizeStandaloneSvg(purified, preservedStyles)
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
