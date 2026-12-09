import { createPinia, disposePinia, setActivePinia, type PiniaPluginContext, type StoreGeneric } from 'pinia'
import { createPersistedState } from 'pinia-plugin-persistedstate'
import { createApp, isRef, nextTick, toRaw } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MessageStatusEnum, MsgEnum, StoresEnum } from '@/enums'
import type { MessageType, SessionItem } from '@/services/types'
import type { SessionIdentity } from '@/services/sessionBinding'

const native = vi.hoisted(() => ({
  label: 'home',
  identity: { backendKey: 'http://a/api', uid: '4', sessionEpoch: 476 } as SessionIdentity,
  invoke: vi.fn(),
  listeners: new Set<() => void>()
}))
vi.hoisted(() => {
  class WorkerStub {
    postMessage() {}
    terminate() {}
    addEventListener() {}
    removeEventListener() {}
  }
  globalThis.Worker = WorkerStub as unknown as typeof Worker
})
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: any[]) => native.invoke(...args) }))
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async () => {
    const unsubscribe = () => native.listeners.delete(unsubscribe)
    native.listeners.add(unsubscribe)
    return unsubscribe
  })
}))
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label: native.label }) }))
vi.mock('@tauri-apps/api/webviewWindow', () => ({
  WebviewWindow: { getByLabel: vi.fn(async () => null), getCurrent: () => ({ label: native.label }) }
}))
vi.mock('@tauri-apps/plugin-log', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }))
vi.mock('@tauri-apps/plugin-notification', () => ({ sendNotification: vi.fn() }))
vi.mock('@/utils/PlatformConstants', () => ({
  isWeb: () => false,
  isMobile: () => native.label === 'mobile-home',
  isDesktop: () => native.label !== 'mobile-home',
  isWindows: () => true,
  isMac: () => false,
  isIOS: () => false
}))
vi.mock('vue-router', () => ({ useRoute: () => ({ path: '/message' }), useRouter: () => ({ push: vi.fn() }) }))

const room = '3'
const message = (id = '10', content = 'initial'): MessageType =>
  ({
    fromUser: { uid: '2', username: 'fixture', avatar: '', locPlace: '' },
    message: {
      id,
      roomId: room,
      type: MsgEnum.TEXT,
      body: { content },
      sendTime: Number(id) || 1,
      messageMarks: {},
      status: MessageStatusEnum.SUCCESS
    },
    sendTime: Number(id) || 1
  }) as MessageType
const session = (): SessionItem =>
  ({ roomId: room, id: room, name: 'fixture', type: 1, unreadCount: 0, activeTime: 1 }) as SessionItem
const scopeKey = () => `${StoresEnum.CHAT}:${JSON.stringify([native.identity.backendKey, native.identity.uid])}`
const settle = async () => {
  await nextTick()
  await flushPromises()
}

type WindowStore = {
  chat: ReturnType<typeof import('@/stores/chat')['useChatStore']>
  global: ReturnType<typeof import('@/stores/global')['useGlobalStore']>
  binding: typeof import('@/services/sessionBinding')
  pinia: ReturnType<typeof createPinia>
  options: PiniaPluginContext['options']
  stores: StoreGeneric[]
  label: string
}
const windows: WindowStore[] = []
function close(item: WindowStore) {
  item.chat.clearAllExpirationTimers()
  item.chat.stopOnlineThinkingCalibration()
  for (const store of item.stores) store.$dispose()
  disposePinia(item.pinia)
  windows.splice(windows.indexOf(item), 1)
}
async function open(label: string, selectedRoom = room): Promise<WindowStore> {
  native.label = label
  vi.resetModules()
  const binding = await import('@/services/sessionBinding')
  await binding.initializeSessionBinding()
  const { useChatStore } = await import('@/stores/chat')
  const { useGlobalStore } = await import('@/stores/global')
  const { useUserStore } = await import('@/stores/user')
  let options!: PiniaPluginContext['options']
  const stores: StoreGeneric[] = []
  const pinia = createPinia()
    .use((context) => {
      stores.push(context.store)
      if (context.store.$id === StoresEnum.CHAT) options = context.options
    })
    .use(createPersistedState())
  createApp({ render: () => null }).use(pinia)
  setActivePinia(pinia)
  const global = useGlobalStore(pinia)
  global.currentSessionRoomId = selectedRoom
  useUserStore(pinia).userInfo = { uid: '4' } as never
  const chat = useChatStore(pinia)
  const result = { chat, pinia, global, binding, options, stores, label }
  windows.push(result)
  await settle()
  return result
}
let handle: (command: string, args: any) => unknown

beforeEach(() => {
  vi.stubGlobal('$message', { error: vi.fn() })
  Object.assign(window, { __TAURI_INTERNALS__: {} })
  localStorage.clear()
  native.identity = { backendKey: 'http://a/api', uid: '4', sessionEpoch: native.identity.sessionEpoch + 1 }
  handle = (command) => {
    if (command === 'page_msg') return { list: [], cursor: '', isLast: true, total: 0 }
    if (command === 'read_thinking_cache') return { items: [], loadedTriggerIds: [], visibleTriggerIds: [] }
    if (command === 'im_request_command') return []
  }
  native.invoke.mockReset().mockImplementation(async (command: string, args: any) => {
    if (command === 'get_session_binding')
      return { sessionEpoch: native.identity.sessionEpoch, binding: { ...native.identity } }
    if (args?.binding && JSON.stringify(args.binding) !== JSON.stringify(native.identity))
      throw new Error('native origin expired')
    return handle(command, args)
  })
})
afterEach(async () => {
  for (const item of [...windows]) close(item)
  for (const unsubscribe of native.listeners) unsubscribe()
  await settle()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function seed(chat: WindowStore['chat'], content = 'initial', count = 2) {
  chat.messageMap[room] = { '10': message('10', content) }
  chat.recordRecallMsg({ recallUid: '4', msg: message('10', content) })
  chat.currentNewMsgCount = { count, isStart: true }
}

describe('#476 chat store single-window persistence and pagination', () => {
  it('keeps three raw refs, two closure-only tables, removes share option, and keeps persist.pick contract', async () => {
    const { chat, options } = await open('home')
    for (const key of ['messageMap', 'recalledMessages', 'newMsgCount'])
      expect.soft(isRef(toRaw(chat.$state)[key as keyof typeof chat.$state]), `${key} raw binding`).toBe(true)
    for (const key of ['messageOptions', 'replyMapping']) expect(Object.hasOwn(chat.$state, key)).toBe(false)
    expect((options as unknown as Record<string, unknown>).share).toBeUndefined()
    expect((options.persist as { pick: string[] }).pick).toEqual([
      'sessionList',
      'sessionMap',
      'messageMap',
      'lastReadActiveTime'
    ])
  })

  it.each(['home', 'mobile-home'])('%s hydrates four picks and remains the sole persistence writer', async (label) => {
    localStorage.setItem(
      scopeKey(),
      JSON.stringify({
        sessionList: [session()],
        sessionMap: { [room]: session() },
        messageMap: { [room]: { '10': message('10', 'disk') } },
        lastReadActiveTime: { [room]: 7 }
      })
    )
    const main = await open(label, '')
    expect(main.chat.chatMessageListByRoomId(room)[0].message.body.content).toBe('disk')
    expect(Reflect.get(main.chat.$state, 'lastReadActiveTime')).toEqual({ [room]: 7 })
    main.global.currentSessionRoomId = room
    await settle()
    seed(main.chat, 'fresh')
    main.chat.sessionList = [session()]
    main.chat.sessionMap = { [room]: session() }
    await settle()
    const saved = JSON.parse(localStorage.getItem(scopeKey())!)
    expect(Object.keys(saved).sort()).toEqual(['sessionList', 'sessionMap', 'messageMap', 'lastReadActiveTime'].sort())
    expect(saved).toMatchObject({
      sessionList: [session()],
      sessionMap: { [room]: session() },
      messageMap: { [room]: { '10': message('10', 'fresh') } },
      lastReadActiveTime: { [room]: 7 }
    })
  })

  it('preserves existing WS seq, pagination progress, and failure-retry behavior', async () => {
    const main = await open('home')
    seed(main.chat)
    const progress = main.chat.currentMessageOptions
    Object.assign(progress, { localExhausted: true, remoteStatus: 'more', remoteCursor: 'before', isLast: false })
    const pages: Array<{ resolve: (data: unknown) => void; reject: (error: Error) => void; cursor: string }> = []
    handle = (command, args) =>
      command === 'page_msg'
        ? new Promise((resolve, reject) => pages.push({ resolve, reject, cursor: args.param.cursor }))
        : undefined
    const pending = main.chat.loadMore()
    await settle()
    expect(pages).toHaveLength(1)
    expect(pages[0].cursor).toBe('before')
    expect(main.chat.historyState.isLoading).toBe(true)

    await main.chat.pushMsg(message('10', 'WS updated'))
    pages[0].resolve({
      list: [message('10', 'old page'), message('9', 'history')],
      cursor: 'after',
      isLast: false,
      total: 2
    })
    await pending
    await settle()
    expect(main.chat.getMessage('10')?.message.body.content).toBe('WS updated')
    expect(main.chat.getMessage('9')?.message.body.content).toBe('history')
    expect(progress).toMatchObject({ remoteCursor: 'after', remoteStatus: 'more', isLoading: false, error: '' })
    expect(JSON.parse(localStorage.getItem(scopeKey())!).messageMap[room]['10'].message.body.content).toBe('WS updated')

    const failed = main.chat.loadMore()
    await settle()
    pages[1].reject(new Error('offline fixture'))
    await failed
    expect(progress).toMatchObject({ remoteCursor: 'after', isLoading: false })
    expect(progress.error).toContain('获取消息列表失败')
    expect(main.chat.getMessage('10')?.message.body.content).toBe('WS updated')

    const retry = main.chat.loadMore()
    await settle()
    expect(pages[2].cursor).toBe('after')
    pages[2].resolve({ list: [message('8', 'retry history')], cursor: 'retry', isLast: true, total: 1 })
    await retry
    expect(progress).toMatchObject({ remoteCursor: 'retry', remoteStatus: 'end', isLoading: false, error: '' })
    expect(main.chat.getMessage('8')?.message.body.content).toBe('retry history')
  })

  const transitions = ['account', 'relogin', 'backend'] as const
  for (const label of ['home', 'mobile-home']) {
    it.each(transitions)(`${label} %s transition fences pending IPC from stale binding`, async (transition) => {
      const current = await open(label)
      seed(current.chat)
      let resolve!: (data: unknown) => void
      handle = (command) =>
        command === 'page_msg'
          ? new Promise((done) => {
              resolve = done
            })
          : undefined
      const pending = current.chat.fetchCurrentRoomRemoteOnce()
      await settle()
      expect(resolve).toBeTypeOf('function')
      native.identity = {
        ...native.identity,
        uid: transition === 'account' ? '5' : '4',
        backendKey: transition === 'backend' ? 'http://b/api' : 'http://a/api',
        sessionEpoch: native.identity.sessionEpoch + 1
      }
      await current.binding.initializeSessionBinding()
      resolve({ list: [message('10', 'stale IPC')], cursor: 'old', isLast: false, total: 1 })
      await pending
      expect(current.chat.getMessage('10')?.message.body.content).not.toBe('stale IPC')
      await settle()
    })
  }
})
