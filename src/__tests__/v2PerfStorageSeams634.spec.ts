import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h, nextTick, ref, watch } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import {
  makeBotDetail,
  makeHostSummary,
  makeLocalMessage,
  makeRoomSummary,
  makeRoomView,
  makeServerMessage,
  makeTaskEntry,
  makeTimelineItem
} from '@/__tests__/helpers/v2Fixtures'
import V2ImageLightbox from '@/components/chat-render/V2ImageLightbox.vue'
import V2BotManagementOverlays from '@/components/V2BotManagementOverlays.vue'
import V2ChatPane from '@/components/V2ChatPane.vue'
import V2ProfilePane from '@/components/V2ProfilePane.vue'
import { useV2BotManagement } from '@/components/useV2BotManagement'
import { bindV2CoreContext, resetV2CoreContextForTest } from '@/core/context'
import { createM1EvidenceRecorder, sharedM1EvidenceRecorder } from '@/core/m1Evidence'
import { buildRoomTimeline, createRoomTimelineCache } from '@/core/seq'
import { useV2BotStore } from '@/core/stores/bot'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2SessionStore } from '@/core/stores/session'
import { BOT_POLICY_DENIED_FALLBACK, formatBotShareAuthError, type ServerMessageDto } from '@/core/types'
import { createPlatformContainer } from '@/platform'
import { type HttpPort, SessionEpochStaleError, V2HttpError } from '@/platform/contracts/http'
import type { NativeBridge } from '@/platform/native/tauriInvoke'
import { createTauriWsPort } from '@/platform/native/tauriWsPort'
import { SessionEpochController } from '@/platform/sessionEpoch'
import { createManagedWsPort, type ManagedWsTransportCallbacks } from '@/platform/shared/createManagedWsPort'
import { recoverCsrfAndRetry } from '@/platform/web/csrfRecovery'
import { createObjectUrlRegistry } from '@/platform/web/objectUrlRegistry'
import { createWebFilePort } from '@/platform/web/webFilePort'
import { createWebStoragePort } from '@/platform/web/webStoragePort'
import V2AuthView from '@/views/V2AuthView.vue'
import V2MobileShellView from '@/views/V2MobileShellView.vue'

function createInstrumentedIdb() {
  const databases = new Map<
    string,
    Map<string, { keyPath: string | string[]; indexes: Map<string, string | string[]>; rows: Map<string, any> }>
  >()
  const txLog: Array<{ dbName: string; stores: string[]; mode: IDBTransactionMode }> = []
  let blobStorePutCount = 0
  let closedDbNames: string[] = []

  const extractFieldKey = (keyPath: string | string[], value: any): any =>
    Array.isArray(keyPath) ? keyPath.map((k) => value[k]) : value[keyPath]
  const extractKey = (keyPath: string | string[], value: any): string =>
    Array.isArray(keyPath) ? JSON.stringify(keyPath.map((k) => value[k])) : String(value[keyPath])
  const normalizeLookupKey = (keyPath: string | string[], key: any): string =>
    Array.isArray(keyPath) ? JSON.stringify(key) : String(key)
  const compareKeys = (a: any, b: any): number => {
    if (Array.isArray(a) && Array.isArray(b)) {
      for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
        const c = compareKeys(a[i], b[i])
        if (c !== 0) return c
      }
      return a.length - b.length
    }
    if (a === b) return 0
    if (typeof a === 'number' && typeof b === 'number') return a - b
    return String(a) < String(b) ? -1 : 1
  }

  const factory: IDBFactory = {
    deleteDatabase(name: string) {
      const req: any = { result: undefined, error: null, onsuccess: null, onerror: null, onblocked: null }
      queueMicrotask(() => {
        databases.delete(name)
        req.onsuccess?.({ target: req })
      })
      return req as IDBOpenDBRequest
    },
    open(name: string, version?: number) {
      expect(version).toBe(1)
      const req: any = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null }
      queueMicrotask(() => {
        let stores = databases.get(name)
        const isNew = !stores
        if (!stores) {
          stores = new Map()
          databases.set(name, stores)
        }
        const db: any = {
          name,
          onversionchange: null,
          objectStoreNames: { contains: (s: string) => stores!.has(s) },
          createObjectStore: (storeName: string, opts: { keyPath: string | string[] }) => {
            const table = { keyPath: opts.keyPath, indexes: new Map<string, string | string[]>(), rows: new Map() }
            stores!.set(storeName, table)
            return {
              createIndex: (idxName: string, kp: string | string[]) => table.indexes.set(idxName, kp)
            }
          },
          close: () => {
            closedDbNames.push(name)
          },
          transaction: (storeNames: string | string[], mode: IDBTransactionMode = 'readonly') => {
            const list = Array.isArray(storeNames) ? storeNames : [storeNames]
            txLog.push({ dbName: name, stores: list, mode })
            let oncompleteHandler: ((ev: any) => void) | null = null
            let pending = 0
            let finished = false
            const maybeFinish = () => {
              if (finished || pending > 0) return
              setTimeout(() => {
                if (finished || pending > 0) return
                finished = true
                oncompleteHandler?.({ target: tx })
              }, 0)
            }
            const tx: any = {
              error: null,
              onabort: null,
              onerror: null,
              get oncomplete() {
                return oncompleteHandler
              },
              set oncomplete(fn: ((ev: any) => void) | null) {
                oncompleteHandler = fn
                if (finished && fn) queueMicrotask(() => fn({ target: tx }))
              }
            }
            const trackReq = <T>(fn: () => T): IDBRequest<T> => {
              pending += 1
              const r: any = { result: undefined, error: null, onsuccess: null, onerror: null }
              queueMicrotask(() => {
                try {
                  r.result = fn()
                  r.onsuccess?.({ target: r })
                } catch (err) {
                  r.error = err
                  r.onerror?.({ target: r })
                } finally {
                  pending -= 1
                  maybeFinish()
                }
              })
              return r as IDBRequest<T>
            }
            const makeCursorReq = (table: any, keyPath: string | string[]) => {
              const entries = Array.from(table.rows.entries() as Iterable<[string, any]>)
                .map(([pkStr, value]) => ({
                  pkStr,
                  pkVal: extractFieldKey(table.keyPath, value),
                  idxVal: extractFieldKey(keyPath, value),
                  value
                }))
                .sort((a, b) => compareKeys(a.idxVal, b.idxVal) || compareKeys(a.pkVal, b.pkVal))
              const cursorReq: any = { result: null, error: null, onsuccess: null, onerror: null }
              let idx = 0
              const emit = () => {
                pending += 1
                queueMicrotask(() => {
                  try {
                    if (idx >= entries.length) {
                      cursorReq.result = null
                    } else {
                      const cur = entries[idx]
                      cursorReq.result = {
                        key: cur.idxVal,
                        primaryKey: cur.pkVal,
                        value: cur.value,
                        delete: () => {
                          table.rows.delete(cur.pkStr)
                          return trackReq(() => undefined)
                        },
                        continue: () => {
                          idx += 1
                          emit()
                        }
                      }
                    }
                    cursorReq.onsuccess?.({ target: cursorReq })
                  } finally {
                    pending -= 1
                    maybeFinish()
                  }
                })
              }
              emit()
              return cursorReq as IDBRequest<IDBCursorWithValue | null>
            }
            maybeFinish()
            tx.objectStore = (storeName: string) => {
              const table = stores!.get(storeName)!
              return {
                get: (key: any) => trackReq(() => table.rows.get(normalizeLookupKey(table.keyPath, key))),
                getAll: () => trackReq(() => Array.from(table.rows.values())),
                openCursor: () => makeCursorReq(table, table.keyPath),
                index: (idxName: string) => ({
                  openCursor: () => makeCursorReq(table, table.indexes.get(idxName)!)
                }),
                put: (value: any) => {
                  if (mode === 'readonly') {
                    throw new Error(`ReadOnlyError: cannot put into ${storeName} in readonly tx`)
                  }
                  if (storeName === 'blobs') blobStorePutCount += 1
                  const k = extractKey(table.keyPath, value)
                  table.rows.set(k, value)
                  return trackReq(() => k)
                },
                delete: (key: any) => {
                  table.rows.delete(normalizeLookupKey(table.keyPath, key))
                  return trackReq(() => undefined)
                }
              }
            }
            return tx
          }
        }
        req.result = db
        if (isNew) req.onupgradeneeded?.({ target: req })
        req.onsuccess?.({ target: req })
      })
      return req as IDBOpenDBRequest
    }
  } as unknown as IDBFactory

  return {
    factory,
    txLog,
    getBlobStorePutCount: () => blobStorePutCount,
    resetMetrics: () => {
      txLog.length = 0
      blobStorePutCount = 0
      closedDbNames = []
    },
    getClosedDbNames: () => [...closedDbNames]
  }
}

describe('aichat V2 #634: reactivity isolation, storage optimization, ObjectURL leases & platform seams', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetV2CoreContextForTest()
    if (typeof localStorage !== 'undefined') localStorage.clear()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  // =========================================================================
  // Group 1: Reactivity & render stability
  // =========================================================================
  describe('Group 1: Chat reactivity isolation & render stability', () => {
    it('does not recompute activeRoom or activeTimeline when a background room receives a message, and reuses historical V2TimelineItem object references', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const chatStore = useV2ChatStore()
      sessionStore.bindPlatform(platform)

      const roomA = makeRoomSummary({ roomId: 'room_a', name: 'Room A', roomLastSeq: '2', readSeq: '2' })
      const roomB = makeRoomSummary({ roomId: 'room_b', name: 'Room B', roomLastSeq: '1', readSeq: '1' })
      const msgsA: ServerMessageDto[] = [
        makeServerMessage({ messageId: 'm_a_1', seq: '1', senderId: 'usr_bob_02', body: { text: 'hello A1' } }),
        makeServerMessage({ messageId: 'm_a_2', seq: '2', senderId: 'usr_alice_01', body: { text: 'hello A2' } })
      ]

      platform.mockControls!.setHttpHandler((req) => {
        if (req.method === 'GET' && req.path === '/api/v2/rooms') {
          return { items: [roomA, roomB], nextCursor: null }
        }
        if (req.method === 'GET' && req.path === '/api/v2/rooms/room_a/messages') {
          return {
            roomId: 'room_a',
            memberEpoch: '1',
            membershipVersion: '1',
            roomLastSeq: '2',
            readSeq: '2',
            messages: msgsA,
            activeRuns: [],
            hasMore: false
          }
        }
        return { items: [], nextCursor: null, users: {} }
      })

      await sessionStore.login({ username: 'alice', password: 'password123' })
      await chatStore.syncRooms()
      await chatStore.selectRoom('room_a')

      const initialActiveRoom = chatStore.activeRoom
      const initialTimeline = chatStore.activeTimeline
      expect(initialActiveRoom?.roomId).toBe('room_a')
      expect(initialTimeline).toHaveLength(2)

      let activeRoomTriggers = 0
      let activeTimelineTriggers = 0
      const stopRoomWatch = watch(
        () => chatStore.activeRoom,
        () => {
          activeRoomTriggers += 1
        },
        { flush: 'sync' }
      )
      const stopTimelineWatch = watch(
        () => chatStore.activeTimeline,
        () => {
          activeTimelineTriggers += 1
        },
        { flush: 'sync' }
      )

      // 后台房 room_b 收到新消息 -> activeRoom / activeTimeline 必须 0 次重算
      await chatStore.handleIncomingMessage(
        {
          roomId: 'room_b',
          memberEpoch: '1',
          message: makeServerMessage({
            messageId: 'm_b_2',
            seq: '2',
            senderId: 'usr_bob_02',
            body: { text: 'bg ping' },
            committedAt: '2026-12-20T10:05:00.000Z'
          })
        },
        platform.sessionEpoch.current
      )

      expect(activeRoomTriggers).toBe(0)
      expect(activeTimelineTriggers).toBe(0)
      expect(chatStore.sortedRooms.find((r) => r.roomId === 'room_b')?.unreadCount).toBe(1)

      // 活跃房 room_a 合入第 3 条消息 -> 既有历史两条 V2TimelineItem 100% 复用原对象引用
      const prevItem0 = chatStore.activeTimeline[0]
      const prevItem1 = chatStore.activeTimeline[1]
      await chatStore.handleIncomingMessage(
        {
          roomId: 'room_a',
          memberEpoch: '1',
          message: makeServerMessage({
            messageId: 'm_a_3',
            seq: '3',
            senderId: 'usr_bob_02',
            body: { text: 'new A3' },
            committedAt: '2026-12-20T10:06:00.000Z'
          })
        },
        platform.sessionEpoch.current
      )

      expect(chatStore.activeTimeline).toHaveLength(3)
      expect(chatStore.activeTimeline[0]).toBe(prevItem0)
      expect(chatStore.activeTimeline[1]).toBe(prevItem1)
      expect(chatStore.activeTimeline[2].text).toBe('new A3')

      stopRoomWatch()
      stopTimelineWatch()
    })

    it('reuses cached V2TimelineItem references without re-running JSON.parse on unchanged historical messages', () => {
      const cache = createRoomTimelineCache()
      const m1 = makeLocalMessage({ roomId: 'r_cache', messageId: 'm1', seq: '1', bodyJson: '{"text":"one"}' })
      const m2 = makeLocalMessage({ roomId: 'r_cache', messageId: 'm2', seq: '2', bodyJson: '{"text":"two"}' })
      const first = buildRoomTimeline([m1, m2], [], 'usr_alice_01', { roomId: 'r_cache', cache })

      const parseSpy = vi.spyOn(JSON, 'parse')
      const m3 = makeLocalMessage({ roomId: 'r_cache', messageId: 'm3', seq: '3', bodyJson: '{"text":"three"}' })
      const second = buildRoomTimeline([m1, m2, m3], [], 'usr_alice_01', { roomId: 'r_cache', cache })

      expect(second[0]).toBe(first[0])
      expect(second[1]).toBe(first[1])
      expect(second[2].text).toBe('three')
      // 仅对新增的 m3 做单次 bodyJson 解析（mentionsJson 为 null 直接跳过）
      expect(parseSpy).toHaveBeenCalledTimes(1)
    })

    it('isolates V2ChatComposer typing and 1s PENDING_HANDOVER timer ticks from re-rendering V2MessageBody history items', async () => {
      vi.useFakeTimers()
      const renderCounter = vi.fn()
      const MessageBodySpyStub = defineComponent({
        name: 'V2MessageBody',
        props: {
          item: { type: Object, required: true }
        },
        setup(props) {
          return () => {
            renderCounter((props.item as { messageId?: string }).messageId)
            return h('div', { 'data-testid': `stub-body-${(props.item as { messageId?: string }).messageId}` })
          }
        }
      })

      const room = makeRoomView({ roomId: 'r_iso', name: 'Iso Room', displayName: 'Iso Room' })
      const items = [
        makeTimelineItem({ roomId: 'r_iso', messageId: 'm_1', seq: '1', text: 'first' }),
        makeTimelineItem({ roomId: 'r_iso', messageId: 'm_2', seq: '2', text: 'second' })
      ]
      const pendingTask = makeTaskEntry({
        roomId: 'r_iso',
        messageId: 'm_2',
        targetBotId: 'bot_1',
        state: 'PENDING_HANDOVER',
        firstSeenAtMs: Date.now()
      })

      const wrapper = mount(V2ChatPane, {
        props: {
          room,
          timeline: items,
          hasMore: false,
          loadingHistory: false,
          currentUserId: 'usr_alice_01',
          tasksByMessageId: { m_2: [pendingTask] }
        },
        global: {
          stubs: {
            V2MessageBody: MessageBodySpyStub,
            V2FilePreviewDialog: true,
            V2ImageLightbox: true
          }
        }
      })

      expect(renderCounter).toHaveBeenCalledTimes(2)
      renderCounter.mockClear()

      // 1) 在独立 V2ChatComposer 输入区高频打字 -> 历史 V2MessageBody 0 次重渲染
      const textarea = wrapper.get('[data-testid="v2-composer-input"]')
      await textarea.setValue('a')
      await textarea.setValue('ab')
      await textarea.setValue('abc typing fast')
      await nextTick()
      expect(renderCounter).toHaveBeenCalledTimes(0)

      // 2) 推进 6 秒触发 V2TaskStatusItem 1s 倒计时滴答（展示 5s 未确认提示）-> 历史 V2MessageBody 0 次重渲染
      vi.advanceTimersByTime(6_000)
      await nextTick()
      expect(renderCounter).toHaveBeenCalledTimes(0)
      expect(wrapper.get('[data-testid="v2-task-state-m_2-bot_1"]').text()).toContain('未确认')

      wrapper.unmount()
    })
  })

  // =========================================================================
  // Group 2: Storage read/write split, O(1) listReadPositions, IDB v1 & ObjectURL leases
  // =========================================================================
  describe('Group 2: Storage optimization & ObjectURL ref-counted leases', () => {
    it('causes zero upsertMessages write-backs during selectRoom & loadRoomMessagesPage local pre-reads and uses O(1) listReadPositions in hydrateFromStorage', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const chatStore = useV2ChatStore()
      sessionStore.bindPlatform(platform)

      platform.mockControls!.setHttpHandler((req) => {
        if (req.method === 'GET' && req.path === '/api/v2/rooms') {
          return { items: [], nextCursor: null }
        }
        if (req.method === 'GET' && req.path === '/api/v2/rooms/r_local/messages') {
          return {
            roomId: 'r_local',
            memberEpoch: '1',
            membershipVersion: '1',
            roomLastSeq: '3',
            readSeq: '2',
            messages: [],
            activeRuns: [],
            hasMore: false
          }
        }
        return { items: [], nextCursor: null, users: {} }
      })

      const sess = await sessionStore.login({ username: 'alice', password: 'password123' })
      const epoch = sess.sessionEpoch

      // 预置 2 个房间、3 条本地消息与 2 条已读游标
      await platform.storage.upsertRooms(
        [
          {
            roomId: 'r_local',
            roomType: 'GROUP',
            name: 'Local Room',
            avatarUrl: null,
            peerUserId: null,
            ownerId: 'usr_alice_01',
            memberEpoch: '1',
            membershipVersion: '1',
            joinAfterSeq: '0',
            pinned: false,
            muted: false,
            roomLastSeq: '3',
            serverUnreadCount: 0,
            previewJson: null,
            updatedAt: '2026-12-20T10:00:00.000Z'
          },
          {
            roomId: 'r_local_2',
            roomType: 'GROUP',
            name: 'Local Room 2',
            avatarUrl: null,
            peerUserId: null,
            ownerId: 'usr_alice_01',
            memberEpoch: '1',
            membershipVersion: '1',
            joinAfterSeq: '0',
            pinned: false,
            muted: false,
            roomLastSeq: '5',
            serverUnreadCount: 0,
            previewJson: null,
            updatedAt: '2026-12-20T10:01:00.000Z'
          }
        ],
        epoch
      )
      await platform.storage.upsertReadPosition('r_local', '2', '1', epoch)
      await platform.storage.upsertReadPosition('r_local_2', '5', '1', epoch)
      await platform.storage.upsertMessages(
        [
          makeLocalMessage({ roomId: 'r_local', messageId: 'lm1', seq: '1' }),
          makeLocalMessage({ roomId: 'r_local', messageId: 'lm2', seq: '2' }),
          makeLocalMessage({ roomId: 'r_local', messageId: 'lm3', seq: '3' })
        ],
        epoch
      )

      const listReadPosSpy = vi.spyOn(platform.storage, 'listReadPositions')
      const getReadPosSpy = vi.spyOn(platform.storage, 'getReadPosition')
      const upsertMsgsSpy = vi.spyOn(platform.storage, 'upsertMessages')

      // 1) hydrateFromStorage 走 O(1) listReadPositions，不逐房调用 getReadPosition
      await chatStore.hydrateFromStorage(epoch)
      expect(listReadPosSpy).toHaveBeenCalledTimes(1)
      expect(getReadPosSpy).toHaveBeenCalledTimes(0)
      expect(chatStore.readPositionsByRoom.r_local?.readSeq).toBe('2')
      expect(chatStore.readPositionsByRoom.r_local_2?.readSeq).toBe('5')

      // 2) selectRoom + loadRoomMessagesPage 预读本地消息 -> 0 次回写 upsertMessages
      await chatStore.selectRoom('r_local')
      expect(chatStore.messagesByRoom.r_local).toHaveLength(3)
      expect(upsertMsgsSpy).toHaveBeenCalledTimes(0)
    })

    it('webStoragePort uses pure readonly getBlob (0 binary writes), atomic single-tx putBlob with strict +100ms LRU, and O(1) listReadPositions', async () => {
      const idb = createInstrumentedIdb()
      const sessionEpoch = new SessionEpochController()
      const storage = createWebStoragePort({
        sessionEpoch,
        indexedDB: idb.factory,
        maxBlobCacheBytes: 1000
      })

      const epoch = sessionEpoch.bump('login_634')
      await storage.openScope({
        deploymentKey: 'http://192.168.8.83:18080/api/v2',
        accountId: 'usr_634',
        sessionEpoch: epoch
      })

      // O(1) listReadPositions
      await storage.upsertReadPosition('r1', '12', '1', epoch)
      await storage.upsertReadPosition('r2', '34', '2', epoch)
      idb.resetMetrics()
      const allPositions = await storage.listReadPositions(epoch)
      expect(allPositions.sort((a, b) => a.roomId.localeCompare(b.roomId))).toEqual([
        { roomId: 'r1', readSeq: '12', memberEpoch: '1' },
        { roomId: 'r2', readSeq: '34', memberEpoch: '2' }
      ])
      expect(idb.txLog).toHaveLength(1)
      expect(idb.txLog[0].mode).toBe('readonly')

      // +100ms 严格 LRU + readonly getBlob 0 写盘 + putBlob 单事务原子淘汰
      let fakeNow = 50_000
      vi.spyOn(Date, 'now').mockImplementation(() => {
        fakeNow += 100
        return fakeNow
      })
      const blob400 = new Blob([new Uint8Array(400)])

      await storage.putBlob(
        { attachmentId: 'att_1', roomId: 'r1', contentType: 'image/png', byteSize: 400, blob: blob400 },
        epoch
      )
      await storage.putBlob(
        { attachmentId: 'att_2', roomId: 'r1', contentType: 'image/png', byteSize: 400, blob: blob400 },
        epoch
      )

      // 读命中 att_1：纯 readonly 事务，0 次 blobs.put 写入
      idb.resetMetrics()
      const hit = await storage.getBlob('att_1', epoch)
      expect(hit).not.toBeNull()
      expect(hit?.lastAccessedAt).toBe(fakeNow)
      expect(idb.getBlobStorePutCount()).toBe(0)
      expect(idb.txLog).toHaveLength(1)
      expect(idb.txLog[0].mode).toBe('readonly')

      // 插入 att_3 超预算（800 + 400 > 1000）：在单次 readwrite 事务中就地回写 pendingAccessTouches 并淘汰 att_2
      idb.resetMetrics()
      const put3 = await storage.putBlob(
        { attachmentId: 'att_3', roomId: 'r1', contentType: 'image/png', byteSize: 400, blob: blob400 },
        epoch
      )
      expect(put3.cached).toBe(true)
      expect(put3.evictedIds).toEqual(['att_2'])
      const blobsTxs = idb.txLog.filter((t) => t.dbName.endsWith('_blobs'))
      expect(blobsTxs).toHaveLength(1)
      expect(blobsTxs[0].mode).toBe('readwrite')

      // T01 同步切号清理双库与 pendingAccessTouches
      idb.resetMetrics()
      sessionEpoch.bump('switch_account')
      expect(idb.getClosedDbNames()).toHaveLength(2)
      expect(storage.getActiveDbNames()).toBeNull()
    })

    it('objectUrlRegistry enforces ref-counted LRU (evicting only refCount===0), V2ImageLightbox protects open images, and sessionEpoch.onChange revokes all synchronously', async () => {
      const sessionEpoch = new SessionEpochController()
      const epoch = sessionEpoch.bump('login_lease')
      let seq = 0
      const revoked: string[] = []
      const registry = createObjectUrlRegistry({
        sessionEpoch,
        maxEntries: 2,
        attachBeforeUnload: false,
        urlApi: {
          createObjectURL: () => `blob:test/${++seq}`,
          revokeObjectURL: (url) => {
            revoked.push(url)
          }
        }
      })

      const u1 = registry.create(new Blob(['1']), epoch)
      const u2 = registry.create(new Blob(['2']), epoch)
      // 为 u1 持有 1 份租约（模拟当前房预览或灯箱打开）
      expect(registry.retain(u1)).toBe(true)
      expect(registry.getRefCount(u1)).toBe(1)

      // 创建第 3 个超出上限 2：跳过 refCount=1 的 u1，淘汰 refCount=0 的 u2
      const u3 = registry.create(new Blob(['3']), epoch)
      expect(registry.has(u1)).toBe(true)
      expect(registry.has(u2)).toBe(false)
      expect(registry.has(u3)).toBe(true)
      expect(revoked).toEqual([u2])

      // 再给 u3 持 1 份租约，创建 u4（此时全员有租约或新建保护 -> 不误杀 u1/u3）
      registry.retain(u3)
      const u4 = registry.create(new Blob(['4']), epoch)
      expect(registry.has(u1)).toBe(true)
      expect(registry.has(u3)).toBe(true)
      expect(registry.has(u4)).toBe(true)

      // 释放 u1 后触发回收，降至上限 2
      registry.release(u1)
      expect(registry.size()).toBe(2)

      // 校验 V2ImageLightbox 打开持额外租约，关闭释放租约
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const retainSpy = vi.spyOn(platform.file, 'retainObjectUrl')
      const releaseSpy = vi.spyOn(platform.file, 'releaseObjectUrl')
      bindV2CoreContext(platform)

      const lbWrapper = mount(V2ImageLightbox, {
        props: {
          state: {
            items: [{ kind: 'image', src: u3, title: 'pic.png', attachmentId: 'att_lb' }],
            initialIndex: 0
          }
        }
      })
      expect(retainSpy).toHaveBeenCalledWith(u3)
      await lbWrapper.setProps({ state: null })
      expect(releaseSpy).toHaveBeenCalledWith(u3)
      lbWrapper.unmount()

      // sessionEpoch.onChange 无视 refCount > 0 立即同步全量 revokeAll()
      expect(registry.getRefCount(u3)).toBeGreaterThan(0)
      sessionEpoch.bump('logout_sync')
      expect(registry.size()).toBe(0)
      expect(registry.has(u3)).toBe(false)
      expect(revoked).toContain(u3)
    })
  })

  // =========================================================================
  // Group 3: Platform seams, shared WS/CSRF, M1 evidence switch & Web artifact guard
  // =========================================================================
  describe('Group 3: Platform seams, shared WS/CSRF, evidence no-op & Web build guard', () => {
    it('tauriWsPort inherits online/offline and visibilitychange wakeup from shared createManagedWsPort', async () => {
      const sessionEpoch = new SessionEpochController()
      const epoch = sessionEpoch.bump('login_tauri_ws')
      const listeners = new Map<string, (event: { payload: any }) => void>()
      let connectInvocations = 0

      const bridge: NativeBridge = {
        async invoke(command: string) {
          if (command === 'v2_ws_connect') {
            connectInvocations += 1
          }
          return undefined as any
        },
        async listen(event: string, handler: (e: { payload: any }) => void) {
          listeners.set(event, handler)
          return () => {
            listeners.delete(event)
          }
        }
      }
      const http: HttpPort = {
        async request() {
          return { data: { ticket: 'tk_1', expiresAt: '2099-01-01T00:00:00Z' } as any, requestId: 'r1', status: 200 }
        },
        onUnauthorized: () => () => {}
      }

      const ws = createTauriWsPort({
        wsUrl: 'ws://127.0.0.1:8088/ws/chat',
        http,
        sessionEpoch,
        bridge
      })

      await ws.connect(epoch)
      expect(connectInvocations).toBe(1)

      // 模拟断网后底层断开：进入 RECONNECTING 并挂起不盲连
      window.dispatchEvent(new Event('offline'))
      listeners.get('v2-ws-closed')?.({ payload: { epoch, code: 1006, reason: 'net_drop' } })
      expect(ws.getState()).toBe('RECONNECTING')
      expect(connectInvocations).toBe(1)

      // 网络恢复 online -> 立即重置退避并发起重连
      window.dispatchEvent(new Event('online'))
      await flushPromises()
      expect(connectInvocations).toBe(2)

      await ws.disconnect()
    })

    it('csrfRecovery performs single retry on matching identity, rejects mismatch, and preserves session on 5xx refresh error', async () => {
      const sessionEpoch = new SessionEpochController()
      const epoch = sessionEpoch.bump('login_csrf')
      const csrfErr = new V2HttpError(403, 'CSRF_INVALID', 'bad csrf', 'req_1')

      // 1) 身份一致 -> 单次重试成功
      const retryFn = vi.fn(async (token: string) => ({ ok: true, token }))
      const okRes = await recoverCsrfAndRetry({
        error: csrfErr,
        capturedEpoch: epoch,
        sessionEpoch,
        originalSnapshot: { accountId: 'u1', sessionId: 's1', csrfToken: 'old' },
        refreshCsrfSession: async () => ({ accountId: 'u1', sessionId: 's1', csrfToken: 'new_csrf' }),
        retryWithToken: retryFn,
        contextPrefix: 'test'
      })
      expect(okRes).toEqual({ ok: true, token: 'new_csrf' })
      expect(retryFn).toHaveBeenCalledTimes(1)

      // 2) 身份失配 -> 不重试且通知 mismatch
      const onMismatch = vi.fn()
      const retryNever = vi.fn()
      await expect(
        recoverCsrfAndRetry({
          error: csrfErr,
          capturedEpoch: epoch,
          sessionEpoch,
          originalSnapshot: { accountId: 'u1', sessionId: 's1', csrfToken: 'old' },
          refreshCsrfSession: async () => ({ accountId: 'u2', sessionId: 's2', csrfToken: 'other_csrf' }),
          onCsrfRecoveryMismatch: onMismatch,
          retryWithToken: retryNever,
          contextPrefix: 'test'
        })
      ).rejects.toBe(csrfErr)
      expect(retryNever).not.toHaveBeenCalled()
      expect(onMismatch).toHaveBeenCalledWith('mismatch', epoch)

      // 3) 刷新 5xx 瞬时失败 -> 不触发 mismatch/logout
      const onMismatch5xx = vi.fn()
      const err503 = new V2HttpError(503, 'SERVICE_UNAVAILABLE', 'busy', 'req_503')
      await expect(
        recoverCsrfAndRetry({
          error: csrfErr,
          capturedEpoch: epoch,
          sessionEpoch,
          originalSnapshot: { accountId: 'u1', sessionId: 's1', csrfToken: 'old' },
          refreshCsrfSession: async () => {
            throw err503
          },
          onCsrfRecoveryMismatch: onMismatch5xx,
          retryWithToken: retryNever,
          contextPrefix: 'test'
        })
      ).rejects.toBe(err503)
      expect(onMismatch5xx).not.toHaveBeenCalled()
    })

    it('M1EvidenceRecorder is a direct no-op when disabled (including default sharedM1EvidenceRecorder)', () => {
      expect(sharedM1EvidenceRecorder.isEnabled()).toBe(false)
      sharedM1EvidenceRecorder.clear()
      sharedM1EvidenceRecorder.recordHttp({ method: 'GET', path: '/api/v2/rooms', status: 200, requestId: 'r1' })
      expect(sharedM1EvidenceRecorder.list()).toHaveLength(0)

      const rec = createM1EvidenceRecorder({ enabled: false })
      rec.recordWsReady({ connectionEpoch: '1' })
      expect(rec.list()).toHaveLength(0)

      rec.setEnabled(true)
      rec.recordWsReady({ connectionEpoch: '1' })
      expect(rec.list()).toHaveLength(1)
    })

    it('enforces Web build seam invariants and verifies built dist/ has zero @tauri-apps/*, mockPlatform, or eager #630 engine preloads when dist/ exists', () => {
      const root = process.cwd()
      const osProbeWeb = readFileSync(resolve(root, 'src/platform/osProbe.web.ts'), 'utf8')
      const nativeAssemblyWeb = readFileSync(resolve(root, 'src/platform/nativeAssembly.web.ts'), 'utf8')
      const authView = readFileSync(resolve(root, 'src/views/V2AuthView.vue'), 'utf8')
      const deploymentTs = readFileSync(resolve(root, 'src/config/deployment.ts'), 'utf8')
      const webStorageTs = readFileSync(resolve(root, 'src/platform/web/webStoragePort.ts'), 'utf8')

      expect(osProbeWeb).not.toContain('@tauri-apps/')
      expect(nativeAssemblyWeb).not.toContain('@tauri-apps/')
      expect(nativeAssemblyWeb).not.toContain('mockPlatform')
      expect(authView).not.toContain('@tauri-apps/')
      expect(deploymentTs).toContain('crypto-js/sha256')
      expect(deploymentTs).not.toContain('crypto.subtle')
      expect(webStorageTs).toContain('idb.open(name, 1)')
      expect(webStorageTs).not.toContain('idb.open(name, 2)')

      // 当 dist/ 已由 pnpm web:build 产出且包含静态 JS 产物时，做全量零污染守卫校验
      const distIndexPath = resolve(root, 'dist/index.html')
      const distJsDir = resolve(root, 'dist/static/js')
      if (existsSync(distIndexPath) && existsSync(distJsDir)) {
        const indexHtml = readFileSync(distIndexPath, 'utf8')
        // 仅在 Web 构建（base='./'）产物存在时校验零原生/Mock 污染与零懒加载引擎预加载
        if (indexHtml.includes('./static/')) {
          expect(indexHtml).not.toContain('pierre-highlights')
          expect(indexHtml).not.toContain('katex')
          expect(indexHtml).not.toContain('pele')
          const jsFiles = readdirSync(distJsDir).filter((f) => f.endsWith('.js'))
          expect(jsFiles.length).toBeGreaterThan(0)
          for (const file of jsFiles) {
            expect(file, `${file} must not be a tauri-apps chunk`).not.toContain('tauri-apps')
            expect(file, `${file} must not be a mockPlatform chunk`).not.toContain('mockPlatform')
            const content = readFileSync(join(distJsDir, file), 'utf8')
            expect(content, `${file} must not contain @tauri-apps/`).not.toContain('@tauri-apps/')
            expect(content, `${file} must not contain Tauri event plugin`).not.toContain('plugin:event|listen')
            expect(content, `${file} must not contain mockPlatform`).not.toContain('createMockPlatform')
            expect(content, `${file} must not contain mockPlatform marker`).not.toContain('blob:mock-v2/')
          }
        }
      }
    })
  })

  // =========================================================================
  // Group 4: Blind-spot views, #633 P2-D2 resultText & AIClaw copy cleanup
  // =========================================================================
  describe('Group 4: V2MobileShellView wiring, #633 P2-D2 resultText & AIClaw UI copy cleanup', () => {
    it('mounts V2MobileShellView directly and verifies useV2Shell v-bind/v-on wiring for sending and back navigation', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const chatStore = useV2ChatStore()
      sessionStore.bindPlatform(platform)

      const room = makeRoomSummary({ roomId: 'mob_r1', name: 'Mobile Room', roomLastSeq: '1', readSeq: '1' })
      const sentBodies: unknown[] = []

      platform.mockControls!.setHttpHandler((req) => {
        if (req.method === 'GET' && req.path === '/api/v2/rooms') {
          return { items: [room], nextCursor: null }
        }
        if (req.method === 'GET' && req.path === '/api/v2/rooms/mob_r1/messages') {
          return {
            roomId: 'mob_r1',
            memberEpoch: '1',
            membershipVersion: '1',
            roomLastSeq: '1',
            readSeq: '1',
            messages: [
              makeServerMessage({ messageId: 'm_mob_1', seq: '1', senderId: 'usr_bob_02', body: { text: 'hi mobile' } })
            ],
            activeRuns: [],
            hasMore: false
          }
        }
        if (req.method === 'POST' && req.path === '/api/v2/rooms/mob_r1/messages') {
          sentBodies.push(req.body)
          const reqBody = req.body as { clientMessageId: string; body: { text: string } }
          return {
            receipt: {
              messageId: 'm_mob_2',
              seq: '2',
              committedAt: '2026-12-20T10:10:00.000Z',
              clientMessageId: reqBody.clientMessageId
            },
            message: makeServerMessage({
              messageId: 'm_mob_2',
              seq: '2',
              senderId: 'usr_alice_01',
              body: reqBody.body,
              clientMessageId: reqBody.clientMessageId
            })
          }
        }
        if (req.method === 'PUT' && req.path === '/api/v2/rooms/mob_r1/read-position') {
          return { roomId: 'mob_r1', readSeq: '2' }
        }
        return { items: [], nextCursor: null, users: {} }
      })

      await sessionStore.login({ username: 'alice', password: 'password123' })
      await chatStore.syncRooms()

      const router = createRouter({
        history: createMemoryHistory(),
        routes: [
          { path: '/v2/m/chat', component: V2MobileShellView },
          { path: '/v2/m/login', component: { template: '<div />' } }
        ]
      })
      await router.push('/v2/m/chat')
      await router.isReady()

      const wrapper = mount(V2MobileShellView, {
        global: { plugins: [router] }
      })
      await flushPromises()

      expect(wrapper.find('[data-testid="v2-mobile-shell"]').exists()).toBe(true)
      await wrapper.get('[data-testid="v2-room-item-mob_r1"]').trigger('click')
      await flushPromises()

      // 验证 v-bind="chatPaneProps" 贯通消息流渲染
      expect(wrapper.find('[data-testid="v2-chat-pane"]').exists()).toBe(true)
      expect(wrapper.get('[data-testid="v2-msg-text-m_mob_1"]').text()).toBe('hi mobile')

      // 验证 v-on="chatPaneListeners" 贯通发送消息
      await wrapper.get('[data-testid="v2-composer-input"]').setValue('mobile reply')
      await wrapper.get('[data-testid="v2-composer-send"]').trigger('click')
      await flushPromises()
      expect(sentBodies).toHaveLength(1)

      // 验证 @back="handleMobileBack" 返回会话列表
      await wrapper.get('[data-testid="v2-chat-back"]').trigger('click')
      await flushPromises()
      expect(chatStore.activeRoomId).toBeNull()
      expect(wrapper.find('[data-testid="v2-room-item-mob_r1"]').exists()).toBe(true)

      wrapper.unmount()
    })

    it('#633 P2-D2: V2BotManagementOverlays renders turn.resultText when present and falls back to turn.text', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const botStore = useV2BotStore()
      sessionStore.bindPlatform(platform)

      const host = makeHostSummary({ hostId: 'h_633', online: true })
      const bot = makeBotDetail({ botId: 'bot_633', hostId: 'h_633', displayName: 'History Bot' })
      botStore.hosts = [host]
      botStore.bots = [bot]
      botStore.historyBotId = bot.botId
      botStore.selectedHistoryRoomKey = 'room_633'
      botStore.historyTurns = [
        {
          turnId: 't_1',
          runId: 'run_1',
          state: 'COMPLETED',
          resultText: '来自 resultText 的截断正文预览',
          text: null,
          at: '2026-12-28T01:00:00.000Z'
        },
        {
          turnId: 't_2',
          runId: 'run_2',
          state: 'COMPLETED',
          resultText: null,
          text: '来自兼容 text 字段的回退预览',
          at: '2026-12-28T01:01:00.000Z'
        }
      ]

      const HostHarness = defineComponent({
        setup() {
          const controller = useV2BotManagement(ref(true))
          return () => h(V2BotManagementOverlays, { controller })
        }
      })

      const wrapper = mount(HostHarness)
      expect(wrapper.get('[data-testid="v2-bot-history-turn-0"]').text()).toContain('来自 resultText 的截断正文预览')
      expect(wrapper.get('[data-testid="v2-bot-history-turn-1"]').text()).toContain('来自兼容 text 字段的回退预览')
      wrapper.unmount()
    })

    it('cleans stale AIClaw UI copy in V2ProfilePane and V2AuthView while retaining AICLAW_POLICY_DENIED protocol mapping', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      sessionStore.bindPlatform(platform)

      const router = createRouter({
        history: createMemoryHistory(),
        routes: [
          { path: '/v2/login', component: V2AuthView },
          { path: '/v2/chat', component: { template: '<div />' } }
        ]
      })
      await router.push('/v2/login')
      await router.isReady()

      const authWrapper = mount(V2AuthView, { global: { plugins: [router] } })
      await flushPromises()
      expect(authWrapper.text()).not.toContain('AIClaw')
      authWrapper.unmount()

      const profileWrapper = mount(V2ProfilePane, {
        props: { modal: true },
        global: { plugins: [router] }
      })
      await flushPromises()
      expect(profileWrapper.text()).not.toContain('AIClaw')
      profileWrapper.unmount()

      // 协议兼容错误码 AICLAW_POLICY_DENIED 必须完整保留
      expect(formatBotShareAuthError('AICLAW_POLICY_DENIED')).toBe(BOT_POLICY_DENIED_FALLBACK)
    })
  })

  describe('R1 mandatory fixes (MF-1..MF-4) regressions', () => {
    it('MF-1: computed reading an unhydrated key stays reactive after chatStore.reset() and subsequent write', () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const chatStore = useV2ChatStore()
      sessionStore.bindPlatform(platform)

      const unhydratedRoom = computed(() => chatStore.roomsById['r_after_reset'])
      const hasUnhydrated = computed(() => 'r_after_reset' in chatStore.roomsById)

      expect(unhydratedRoom.value).toBeUndefined()
      expect(hasUnhydrated.value).toBe(false)

      chatStore.reset()

      chatStore.roomsById['r_after_reset'] = makeRoomView({
        roomId: 'r_after_reset',
        name: 'Reset Recovery Room'
      })

      expect(unhydratedRoom.value?.name).toBe('Reset Recovery Room')
      expect(hasUnhydrated.value).toBe(true)
    })

    it('MF-2: in-flight old-epoch putBlob across sessionEpoch switch neither reads nor deletes new-epoch hot touches', async () => {
      const idb = createInstrumentedIdb()
      const sessionEpoch = new SessionEpochController()
      let nowMs = 1_700_000_000_000
      const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => nowMs)

      try {
        const storage = createWebStoragePort({
          sessionEpoch,
          indexedDB: idb.factory,
          maxBlobCacheBytes: 1_000
        })

        // 账号 A (epoch 1) 写入两条记录并预热 att_shared
        const epochA = sessionEpoch.current
        await storage.openScope({
          deploymentKey: 'https://mf2.example.com',
          accountId: 'acc_a',
          sessionEpoch: epochA
        })
        await storage.putBlob(
          {
            attachmentId: 'att_shared',
            roomId: 'r_a',
            contentType: 'image/png',
            byteSize: 400,
            blob: new Blob([new Uint8Array(400)], { type: 'image/png' })
          },
          epochA
        )
        nowMs += 100
        await storage.putBlob(
          {
            attachmentId: 'att_cold_a',
            roomId: 'r_a',
            contentType: 'image/png',
            byteSize: 400,
            blob: new Blob([new Uint8Array(400)], { type: 'image/png' })
          },
          epochA
        )
        nowMs += 100
        expect(await storage.getBlob('att_shared', epochA)).not.toBeNull()

        // 在 epoch A 发起超预算 putBlob，推进到已进入 readwrite 事务内后再切号至账号 B (epoch 2)
        const countBlobReadwriteTxs = () =>
          idb.txLog.filter((t) => t.mode === 'readwrite' && t.stores.includes('blobs')).length
        const blobTxCountBefore = countBlobReadwriteTxs()
        const stalePutOutcome = storage
          .putBlob(
            {
              attachmentId: 'att_trigger_a',
              roomId: 'r_a',
              contentType: 'image/png',
              byteSize: 400,
              blob: new Blob([new Uint8Array(400)], { type: 'image/png' })
            },
            epochA
          )
          .then(
            () => null,
            (err: unknown) => err
          )

        for (let spin = 0; spin < 10 && countBlobReadwriteTxs() === blobTxCountBefore; spin += 1) {
          await Promise.resolve()
        }
        expect(countBlobReadwriteTxs()).toBeGreaterThan(blobTxCountBefore)

        const epochB = sessionEpoch.bump('switch_to_acc_b')
        await storage.openScope({
          deploymentKey: 'https://mf2.example.com',
          accountId: 'acc_b',
          sessionEpoch: epochB
        })
        await storage.putBlob(
          {
            attachmentId: 'att_shared',
            roomId: 'r_b',
            contentType: 'image/png',
            byteSize: 400,
            blob: new Blob([new Uint8Array(400)], { type: 'image/png' })
          },
          epochB
        )
        nowMs += 100
        await storage.putBlob(
          {
            attachmentId: 'att_cold_b',
            roomId: 'r_b',
            contentType: 'image/png',
            byteSize: 400,
            blob: new Blob([new Uint8Array(400)], { type: 'image/png' })
          },
          epochB
        )
        nowMs += 100
        // 账号 B 访问 att_shared，使其成为账号 B 的热点
        expect(await storage.getBlob('att_shared', epochB)).not.toBeNull()

        // 旧 epoch A 的在途 putBlob 必须被拒绝为 SessionEpochStaleError，且不能误删账号 B 的 att_shared 热点
        expect(await stalePutOutcome).toBeInstanceOf(SessionEpochStaleError)

        // 账号 B 触发超预算 LRU 淘汰：热点 att_shared 必须保留，较旧的 att_cold_b 被淘汰
        nowMs += 100
        const evictRes = await storage.putBlob(
          {
            attachmentId: 'att_new_b',
            roomId: 'r_b',
            contentType: 'image/png',
            byteSize: 400,
            blob: new Blob([new Uint8Array(400)], { type: 'image/png' })
          },
          epochB
        )
        expect(evictRes.cached).toBe(true)
        expect(evictRes.evictedIds).toEqual(['att_cold_b'])
        expect(await storage.getBlob('att_shared', epochB)).not.toBeNull()
        expect(await storage.getBlob('att_cold_b', epochB)).toBeNull()
      } finally {
        nowSpy.mockRestore()
      }
    })

    it('MF-3: >64 concurrent preview loads with retainLease hold atomic leases and onEvict synchronously clears resolvedPreviews', async () => {
      const idb = createInstrumentedIdb()
      const sessionEpoch = new SessionEpochController()
      const epoch = sessionEpoch.current
      let nextUrlId = 0
      const revoked: string[] = []
      const registry = createObjectUrlRegistry({
        sessionEpoch,
        attachBeforeUnload: false,
        maxEntries: 64,
        urlApi: {
          createObjectURL: () => `blob:mf3-${++nextUrlId}`,
          revokeObjectURL: (url) => {
            revoked.push(url)
          }
        }
      })
      const storage = createWebStoragePort({
        sessionEpoch,
        indexedDB: idb.factory,
        maxBlobCacheBytes: 10 * 1024 * 1024
      })
      await storage.openScope({ deploymentKey: 'https://mf3.example.com', accountId: 'acc_mf3', sessionEpoch: epoch })

      let fetchCount = 0
      const filePort = createWebFilePort({
        apiBaseUrl: '/api',
        sessionEpoch,
        storage,
        objectUrlRegistry: registry,
        getCsrfToken: () => 'csrf_mf3',
        fetchImpl: vi.fn(async () => {
          fetchCount += 1
          return new Response(new Uint8Array([1, 2, 3, 4]), {
            status: 200,
            headers: { 'content-type': 'image/png' }
          })
        }) as unknown as typeof fetch
      })

      // 并发加载 70 张图片（超过默认 LRU 上限 64），每张原子持有 1 份租约，绝不能在返回前被 LRU 误淘汰
      const results = await Promise.all(
        Array.from({ length: 70 }, (_, idx) =>
          filePort.resolveAttachmentPreviewUrl({
            attachmentId: `att_mf3_${idx}`,
            roomId: 'r_mf3',
            fileName: `img_${idx}.png`,
            contentType: 'image/png',
            sessionEpoch: epoch,
            retainLease: true
          })
        )
      )

      expect(results).toHaveLength(70)
      expect(fetchCount).toBe(70)
      expect(revoked).toHaveLength(0)
      expect(registry.size()).toBe(70)
      for (const item of results) {
        expect(registry.has(item.url)).toBe(true)
        expect(registry.getRefCount(item.url)).toBe(1)
      }

      // 命中 resolvedPreviews 缓存时同样同步递增租约
      const hitAgain = await filePort.resolveAttachmentPreviewUrl({
        attachmentId: 'att_mf3_0',
        roomId: 'r_mf3',
        fileName: 'img_0.png',
        contentType: 'image/png',
        sessionEpoch: epoch,
        retainLease: true
      })
      expect(hitAgain.url).toBe(results[0].url)
      expect(fetchCount).toBe(70)
      expect(registry.getRefCount(results[0].url)).toBe(2)
      filePort.releaseObjectUrl?.(results[0].url)
      expect(registry.getRefCount(results[0].url)).toBe(1)

      // 释放前 8 张租约：由于总数 > 64，前 6 张应立即被 LRU 淘汰并通过 onEvict 同步从 resolvedPreviews 清理
      for (let i = 0; i < 8; i += 1) {
        filePort.releaseObjectUrl?.(results[i].url)
      }
      expect(registry.size()).toBe(64)
      expect(revoked).toContain(results[0].url)
      expect(registry.has(results[0].url)).toBe(false)

      // 再次请求已被淘汰的 att_mf3_0，不得返回已撤销的旧 URL，必须从本地缓存重建全新可用 blob URL 并持有租约
      const reloaded = await filePort.resolveAttachmentPreviewUrl({
        attachmentId: 'att_mf3_0',
        roomId: 'r_mf3',
        fileName: 'img_0.png',
        contentType: 'image/png',
        sessionEpoch: epoch,
        retainLease: true
      })
      expect(reloaded.url).not.toBe(results[0].url)
      expect(reloaded.localCached).toBe(true)
      expect(registry.has(reloaded.url)).toBe(true)
      expect(registry.getRefCount(reloaded.url)).toBe(1)

      registry.dispose()
    })

    it('MF-4: does not swallow onClosed/DISCONNECTED once transport.open has started, while still suppressing pre-open stale closes', async () => {
      vi.useFakeTimers()
      try {
        const sessionEpoch = new SessionEpochController()
        const epoch = sessionEpoch.current
        let ticketRequests = 0
        const releaseSecondTicketRef: { current: (() => void) | null } = { current: null }
        const capturedCallbacksRef: { current: ManagedWsTransportCallbacks | null } = { current: null }

        const http: HttpPort = {
          request: vi.fn(async () => {
            ticketRequests += 1
            if (ticketRequests === 2) {
              await new Promise<void>((resolve) => {
                releaseSecondTicketRef.current = resolve
              })
            }
            return {
              data: { ticket: `tk_${ticketRequests}`, expiresAt: '2026-12-28T03:00:00Z' },
              status: 200,
              headers: {},
              requestId: `req_mf4_${ticketRequests}`
            }
          }) as unknown as HttpPort['request'],
          onUnauthorized: () => () => {}
        }

        let openCallCount = 0
        const wsPort = createManagedWsPort({
          contextName: 'mf4TestWs',
          http,
          sessionEpoch,
          authRetryBackoffMs: () => 500,
          transport: {
            async prepare(callbacks) {
              capturedCallbacksRef.current = callbacks
            },
            async open({ epoch: openEpoch, callbacks }) {
              openCallCount += 1
              if (openCallCount === 1) {
                // 模拟 transport.open 已启动但尚未返回（inFlightConnect 仍活跃）时，服务端立即拒绝 ticket 并断连
                callbacks.onFrame(
                  { v: 2, type: 'ws.error', payload: { code: 'WS_AUTH_FAILED', message: 'ticket rejected' } },
                  openEpoch
                )
                callbacks.onState('DISCONNECTED', openEpoch)
                callbacks.onClosed({ code: 1008, reason: 'WS_AUTH_FAILED' }, openEpoch)
              }
            },
            close() {},
            async send() {}
          }
        })

        const states: string[] = []
        wsPort.onStateChange((s) => {
          states.push(s)
        })

        await wsPort.connect(epoch)

        // 1. transport.open 已开始后的快速断连/ticket 拒绝不得被吞：应看到 DISCONNECTED 并排入重连 RECONNECTING
        expect(states).toContain('DISCONNECTED')
        expect(wsPort.getState()).toBe('RECONNECTING')

        // 2. 触发退避重连进入第 2 次 ticket 拉取阶段（transport.open 尚未开始），此时旧连接的迟到 close/DISCONNECTED 仍应被抑制
        await vi.advanceTimersByTimeAsync(500)
        expect(ticketRequests).toBe(2)
        expect(openCallCount).toBe(1)
        expect(wsPort.getState()).toBe('CONNECTING')

        capturedCallbacksRef.current?.onState('DISCONNECTED', epoch)
        capturedCallbacksRef.current?.onClosed({ code: 1006, reason: 'stale_pre_open_close' }, epoch)
        expect(wsPort.getState()).toBe('CONNECTING')

        // 放行第 2 次 ticket，顺利打开连接
        releaseSecondTicketRef.current?.()
        await flushPromises()
        expect(openCallCount).toBe(2)
      } finally {
        vi.useRealTimers()
      }
    })
  })
})
