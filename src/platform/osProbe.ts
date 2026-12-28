import { type as getTauriOsType } from '@tauri-apps/plugin-os'

export function getNativeOsType(): string | undefined {
  try {
    return getTauriOsType()
  } catch {
    return undefined
  }
}
