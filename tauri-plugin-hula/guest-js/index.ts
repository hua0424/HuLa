import { invoke } from '@tauri-apps/api/core'

export async function pickImages(multiple = false): Promise<{ paths: string[] }> {
  return await invoke<{ paths: string[] }>('plugin:hula|pick_images', {
    multiple
  })
}

export async function openLocalFile(path: string): Promise<void> {
  await invoke<void>('plugin:hula|open_local_file', {
    path
  })
}
