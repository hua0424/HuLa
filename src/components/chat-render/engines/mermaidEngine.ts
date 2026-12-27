import DOMPurify from 'dompurify'

export interface MermaidRenderResult {
  readonly svg: string
  readonly width: number
  readonly height: number
}

const MERMAID_FORBID_TAGS = ['foreignObject', 'script', 'iframe', 'frame', 'object', 'embed', 'form', 'a']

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

/**
 * 对 pele 输出的 SVG 执行 DOMPurify 二次净化：
 * pele 零 <foreignObject> 依赖，严格禁用 foreignObject/script/iframe/on* 与外链标签。
 */
export function sanitizeMermaidSvg(rawSvg: string): string {
  let prepared = rawSvg ?? ''
  // 兼容测试环境（happy-dom）在 DOMPurify 遍历中删除前置禁用节点时提前终止的问题：先做结构剥离再交 DOMPurify
  if (
    typeof DOMParser !== 'undefined' &&
    /<(?:foreignObject|script|iframe|frame|object|embed|form)\b/i.test(prepared)
  ) {
    const doc = new DOMParser().parseFromString(prepared, 'image/svg+xml')
    if (!doc.querySelector('parsererror') && doc.documentElement?.tagName.toLowerCase() === 'svg') {
      for (const el of Array.from(doc.querySelectorAll(MERMAID_FORBID_TAGS.join(',')))) {
        el.remove()
      }
      prepared = doc.documentElement.outerHTML
    }
  }
  return String(
    DOMPurify.sanitize(prepared, {
      USE_PROFILES: { svg: true, svgFilters: true },
      FORBID_TAGS: MERMAID_FORBID_TAGS,
      ALLOW_DATA_ATTR: false
    })
  )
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
