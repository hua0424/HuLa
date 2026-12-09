import { createPinia, defineStore } from 'pinia'
import { createApp, ref } from 'vue'
import { createPersistedState } from 'pinia-plugin-persistedstate'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { StoresEnum } from '@/enums'

const runtime = vi.hoisted(() => ({
  label: 'home',
  epoch: 100,
  backend: 'http://a/api',
  uid: '4',
  listener: undefined as ((event: any) => void) | undefined
}))
vi.mock('@/utils/PlatformConstants', () => ({ isWeb: () => false }))
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label: runtime.label }) }))
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async () => ({
    sessionEpoch: runtime.epoch,
    binding: { backendKey: runtime.backend, uid: runtime.uid, sessionEpoch: runtime.epoch }
  })
}))
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (_name: string, callback: (event: any) => void) => {
    runtime.listener = callback
    return () => {}
  }
}))
import { scopedChatStorage } from '@/stores/persistHomeWindowOnly'
import { initializeSessionBinding } from '@/services/sessionBinding'

const makeStore = () => {
  const pinia = createPinia().use(createPersistedState())
  createApp({ render: () => null }).use(pinia)
  const useStore = defineStore(
    StoresEnum.CHAT,
    () => {
      const sessionList = ref<string[]>([])
      return { sessionList }
    },
    {
      persist: { storage: scopedChatStorage(), pick: ['sessionList'] }
    }
  )
  return useStore(pinia)
}
const key = () => `${StoresEnum.CHAT}:${JSON.stringify([runtime.backend, runtime.uid])}`
const stores: Array<ReturnType<typeof makeStore>> = []
const open = () => {
  const store = makeStore()
  stores.push(store)
  return store
}
beforeEach(async () => {
  Object.assign(window, { __TAURI_INTERNALS__: {} })
  localStorage.clear()
  runtime.label = 'home'
  runtime.backend = 'http://a/api'
  runtime.uid = '4'
  runtime.epoch++
  await initializeSessionBinding()
})
afterEach(() => {
  for (const store of stores.splice(0)) store.$dispose()
  vi.unstubAllGlobals()
})

describe('#348 scoped snapshots (single-window persistence)', () => {
  it('preserves unknown raw snapshots, uses cold scope, and permits only main-window writes', () => {
    localStorage.setItem(StoresEnum.CHAT, JSON.stringify({ sessionList: ['unknown-backend'] }))
    const home = open()
    expect(home.sessionList).toEqual([])
    home.sessionList.push('scope-a')
    home.$persist()
    expect(localStorage.getItem(StoresEnum.CHAT)).toContain('unknown-backend')
    expect(localStorage.getItem(key())).toContain('scope-a')

    runtime.label = 'login'
    const nonHome = open()
    expect(nonHome.sessionList).toEqual(['scope-a'])
    nonHome.sessionList.push('non-home-poison')
    nonHome.$persist()
    expect(localStorage.getItem(key())).not.toContain('non-home-poison')
  })
})
