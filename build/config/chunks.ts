/**
 * 需要强制分离到独立 chunk 的模块配置
 * 格式: { 模块路径片段: chunk 名称 }
 */
export const manualChunkConfig: Record<string, string> = {
  'src/router/index.ts': 'router'
}

const MARKDOWN_ENGINE_RE =
  /node_modules\/(?:\.pnpm\/[^/]+\/node_modules\/)?(?:unified|remark-[^/]+|rehype-[^/]+|hast-[^/]+|mdast-[^/]+|micromark[^/]*|unist-[^/]+|vfile[^/]*|property-information|comma-separated-tokens|space-separated-tokens|style-to-object|decode-named-character-reference|character-entities[^/]*|zwitch|trough|bail|is-plain-obj|devlop|ccount|markdown-table|longest-streak|trim-lines|stringify-entities|html-void-elements|web-namespaces|estree-util-is-identifier-name|direction)\//

const LAZY_HIGHLIGHTS_RE = /node_modules\/(?:\.pnpm\/[^/]+\/node_modules\/)?@pierre\/highlights\//
const LAZY_KATEX_RE = /node_modules\/(?:\.pnpm\/[^/]+\/node_modules\/)?katex\//
const LAZY_PELE_RE = /node_modules\/(?:\.pnpm\/[^/]+\/node_modules\/)?pele\//
const LAZY_TAURI_OPENER_RE = /node_modules\/(?:\.pnpm\/[^/]+\/node_modules\/)?@tauri-apps\/plugin-opener\//

/**
 * 创建 manualChunks 函数
 * @param dependencies - 项目依赖列表，用于处理 node_modules 的分离
 * @returns manualChunks 函数
 */
export function createManualChunks(dependencies: string[]) {
  return (id: string): string | undefined => {
    // 统一路径分隔符并移除查询参数以进行精确匹配
    const cleanId = id.replace(/\\/g, '/').split('?')[0]

    // 防止 Vite preload-helper 落入动态懒加载引擎 chunk（如 pierre-highlights）导致首屏误 modulepreload
    if (cleanId.includes('vite/preload-helper')) {
      return 'vendor'
    }

    // 检查是否需要强制分离到独立 chunk
    for (const [modulePath, chunkName] of Object.entries(manualChunkConfig)) {
      if (cleanId.includes(modulePath)) {
        return chunkName
      }
    }

    // 处理 node_modules 的分离
    if (cleanId.includes('node_modules/')) {
      // 1) 三大重型渲染引擎与 Tauri opener 保持独立动态懒加载 chunk（首屏 0 KB）
      if (LAZY_HIGHLIGHTS_RE.test(cleanId)) {
        return 'pierre-highlights'
      }
      if (LAZY_KATEX_RE.test(cleanId)) {
        return 'katex'
      }
      if (LAZY_PELE_RE.test(cleanId)) {
        // 返回 undefined 保留 pele/lazy 与各图种的天然动态分包，同时不落入 vendor
        return undefined
      }
      if (LAZY_TAURI_OPENER_RE.test(cleanId)) {
        return undefined
      }

      // 2) unified / remark-* / rehype-* / hast-* / mdast-* / micromark* 统一归并为一个 markdown-engine chunk
      if (MARKDOWN_ENGINE_RE.test(cleanId)) {
        return 'markdown-engine'
      }

      // 3) 其余直接依赖按包名分离
      const matchedDep = dependencies.find((dep) => cleanId.includes(`node_modules/${dep}/`))
      if (matchedDep) {
        return matchedDep.replace(/[@/]/g, '-')
      }
      return 'vendor'
    }

    return undefined
  }
}
