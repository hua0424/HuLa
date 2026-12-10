import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'

const require = createRequire(import.meta.url)
const vitePkgPath = require.resolve('vite/package.json')
const viteBinPath = resolve(dirname(vitePkgPath), 'bin', 'vite.js')

const child = spawn(process.execPath, [viteBinPath, ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: {
    ...process.env,
    TAURI_ENV_PLATFORM: 'web'
  }
})

child.on('error', (error) => {
  console.error('[run-web-vite] Failed to launch Vite:', error)
  process.exit(1)
})

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal)
    return
  }
  process.exit(code ?? 0)
})
