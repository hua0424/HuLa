import type katexType from 'katex'

let katexLoaderPromise: Promise<typeof katexType> | null = null

/**
 * 仅在文档实际包含数学公式节点时动态懒加载 katex、katex.min.css 与官方 katex/contrib/copy-tex。
 * 首屏 0 KB，并自动启用 copy-tex 选区复制还原原始 LaTeX 源码。
 */
export function loadKatexEngine(): Promise<typeof katexType> {
  if (!katexLoaderPromise) {
    katexLoaderPromise = Promise.all([
      import('katex'),
      import('katex/dist/katex.min.css'),
      import('katex/contrib/copy-tex')
    ])
      .then(([mod]) => (mod.default ?? mod) as typeof katexType)
      .catch((err) => {
        katexLoaderPromise = null
        throw err
      })
  }
  return katexLoaderPromise
}

export async function renderKatexToHtml(tex: string, displayMode: boolean): Promise<string> {
  const katex = await loadKatexEngine()
  return katex.renderToString(tex, {
    displayMode,
    throwOnError: false,
    strict: false,
    trust: false,
    maxExpand: 100,
    maxSize: 20
  })
}
