export type FilePreviewKind = 'markdown' | 'code' | 'html' | 'csv' | 'none'

export type FileBadgeType = 'MD' | 'HTML' | 'CODE' | 'CSV' | 'PDF' | 'FILE'

export const FILE_PREVIEW_MAX_BYTES = 2 * 1024 * 1024
export const CSV_TABLE_PREVIEW_MAX_BYTES = 1 * 1024 * 1024

export interface FilePreviewPolicyResult {
  readonly kind: FilePreviewKind
  readonly canPreview: boolean
  readonly badge: FileBadgeType
  readonly language: string
  readonly delimiterHint?: ',' | '\t'
}

const CODE_EXTENSION_LANGUAGE: Record<string, string> = {
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'tsx',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'jsx',
  vue: 'vue',
  css: 'css',
  scss: 'scss',
  less: 'less',
  json: 'json',
  jsonc: 'json',
  json5: 'json',
  yaml: 'yaml',
  yml: 'yaml',
  toml: 'toml',
  xml: 'xml',
  svg: 'xml',
  xhtml: 'xml',
  plist: 'xml',
  sql: 'sql',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  fish: 'bash',
  ps1: 'powershell',
  psm1: 'powershell',
  bat: 'batch',
  cmd: 'batch',
  py: 'python',
  pyi: 'python',
  rs: 'rust',
  go: 'go',
  java: 'java',
  kt: 'kotlin',
  kts: 'kotlin',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  hh: 'cpp',
  cs: 'csharp',
  rb: 'ruby',
  php: 'php',
  swift: 'swift',
  dart: 'dart',
  lua: 'lua',
  r: 'r',
  graphql: 'graphql',
  gql: 'graphql',
  proto: 'protobuf',
  ini: 'ini',
  cfg: 'ini',
  conf: 'ini',
  env: 'ini',
  properties: 'ini',
  txt: 'text',
  text: 'text',
  log: 'text',
  out: 'text'
}

const SPECIAL_BASENAME_LANGUAGE: Record<string, string> = {
  dockerfile: 'dockerfile',
  makefile: 'makefile',
  '.env': 'ini',
  '.gitignore': 'ini',
  '.dockerignore': 'ini',
  '.editorconfig': 'ini'
}

function extractFileParts(fileName: string): { baseName: string; ext: string } {
  const normalized = fileName.trim().replace(/\\/g, '/')
  const lastSlash = normalized.lastIndexOf('/')
  const rawBase = lastSlash >= 0 ? normalized.slice(lastSlash + 1) : normalized
  const baseName = rawBase.toLowerCase()
  const lastDot = baseName.lastIndexOf('.')
  if (lastDot <= 0 || lastDot === baseName.length - 1) {
    return { baseName, ext: '' }
  }
  return { baseName, ext: baseName.slice(lastDot + 1) }
}

/**
 * 附件应用内预览扩展名路由表（Phase 1 不含 PDF；Phase 2 追加 diff 分支）。
 */
export function resolveFilePreviewPolicy(fileName: string, contentType?: string | null): FilePreviewPolicyResult {
  const normalizedMime = (contentType ?? '').trim().toLowerCase()
  const { baseName, ext } = extractFileParts(fileName || '')

  if (ext === 'pdf' || normalizedMime === 'application/pdf') {
    return { kind: 'none', canPreview: false, badge: 'PDF', language: '' }
  }

  if (ext === 'md' || ext === 'markdown' || ext === 'mdx') {
    return { kind: 'markdown', canPreview: true, badge: 'MD', language: 'markdown' }
  }

  if (ext === 'html' || ext === 'htm') {
    return { kind: 'html', canPreview: true, badge: 'HTML', language: 'html' }
  }

  if (ext === 'csv') {
    return { kind: 'csv', canPreview: true, badge: 'CSV', language: 'csv', delimiterHint: ',' }
  }

  if (ext === 'tsv') {
    return { kind: 'csv', canPreview: true, badge: 'CSV', language: 'tsv', delimiterHint: '\t' }
  }

  const specialLang = SPECIAL_BASENAME_LANGUAGE[baseName]
  if (specialLang) {
    return { kind: 'code', canPreview: true, badge: 'CODE', language: specialLang }
  }

  const codeLang = ext ? CODE_EXTENSION_LANGUAGE[ext] : undefined
  if (codeLang) {
    return { kind: 'code', canPreview: true, badge: 'CODE', language: codeLang }
  }

  return { kind: 'none', canPreview: false, badge: 'FILE', language: '' }
}
