import type { Lang, ThemedToken } from '@pierre/highlights/core'

export const HIGHLIGHT_MAX_BYTES = 50 * 1024

export interface HighlightTokenRun {
  readonly content: string
  readonly color?: string
  readonly fontStyle?: number
}

export interface HighlightEngineHandle {
  tokenize(code: string, lang: string): HighlightTokenRun[][] | null
  isSupported(lang: string): boolean
}

const LANGUAGE_ALIASES: Record<string, string> = {
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  py: 'python',
  rs: 'rust',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  yml: 'yaml',
  md: 'markdown',
  htm: 'html',
  cs: 'csharp',
  'c++': 'cpp',
  'c#': 'csharp',
  ps1: 'powershell',
  dockerfile: 'dockerfile',
  plaintext: 'text',
  txt: 'text',
  plain: 'text'
}

export function normalizeHighlightLanguage(rawLang: string): string {
  const cleaned = rawLang.trim().toLowerCase()
  if (!cleaned) return 'text'
  return LANGUAGE_ALIASES[cleaned] ?? cleaned
}

let enginePromise: Promise<HighlightEngineHandle> | null = null
let customWasmBytesLoader: ((url: string) => Promise<ArrayBuffer>) | null = null

export function setHighlightWasmLoaderForTest(loader: ((url: string) => Promise<ArrayBuffer>) | null): void {
  customWasmBytesLoader = loader
  enginePromise = null
}

async function fetchWasmBytes(url: string): Promise<ArrayBuffer> {
  if (customWasmBytesLoader) {
    return customWasmBytesLoader(url)
  }
  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(`Failed to fetch @pierre/highlights wasm (${response.status})`)
  }
  return response.arrayBuffer()
}

/**
 * Phase 2 接缝 ①：@pierre/highlights WASM 单例异步懒加载与并发初始化去重。
 * 首屏 0 KB，仅在代码块挂载后按需加载，并供后续 Phase 2 @pierre/diffs 直接复用。
 */
export function getHighlightEngine(): Promise<HighlightEngineHandle> {
  if (!enginePromise) {
    enginePromise = (async () => {
      const [core, themeMod, wasmUrlMod] = await Promise.all([
        import('@pierre/highlights/core'),
        import('@pierre/highlights/themes/github-light'),
        import('@pierre/highlights/highlights.wasm?url')
      ])
      const wasmBytes = await fetchWasmBytes(wasmUrlMod.default)
      const wasmModule = await WebAssembly.compile(wasmBytes)
      core.init(wasmModule)
      const theme = themeMod.default

      return {
        isSupported(lang: string): boolean {
          const normalized = normalizeHighlightLanguage(lang)
          if (normalized === 'text') return false
          return core.isSupportedLanguage(normalized)
        },
        tokenize(code: string, lang: string): HighlightTokenRun[][] | null {
          if (!code || code.length > HIGHLIGHT_MAX_BYTES) {
            return null
          }
          const normalized = normalizeHighlightLanguage(lang)
          if (normalized === 'text' || !core.isSupportedLanguage(normalized)) {
            return null
          }
          const result = core.codeToTokens(code, {
            lang: normalized as Lang,
            theme
          })
          return result.tokens.map((line: ThemedToken[]) =>
            line.map((tok) => ({
              content: tok.content,
              color: tok.color,
              fontStyle: tok.fontStyle
            }))
          )
        }
      }
    })().catch((err) => {
      enginePromise = null
      throw err
    })
  }
  return enginePromise
}

export async function highlightCodeLines(code: string, lang: string): Promise<HighlightTokenRun[][] | null> {
  if (!code || code.length > HIGHLIGHT_MAX_BYTES) {
    return null
  }
  const normalized = normalizeHighlightLanguage(lang)
  if (normalized === 'text') {
    return null
  }
  const engine = await getHighlightEngine()
  return engine.tokenize(code, normalized)
}
