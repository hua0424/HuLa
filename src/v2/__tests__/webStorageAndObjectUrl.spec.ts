import { describe, expect, it } from 'vitest'
import { SessionEpochStaleError } from '@/v2/platform/contracts/http'
import { SessionEpochController } from '@/v2/platform/sessionEpoch'
import { createObjectUrlRegistry } from '@/v2/platform/web/objectUrlRegistry'
import { createWebStoragePort, getWebDatabaseNames, padSeqForIdb } from '@/v2/platform/web/webStoragePort'

/**
 * 轻量纯内存 IndexedDB 测试桩（零额外第三方依赖）：
 * 支持多库隔离、keyPath（含复合键数组）、createIndex、get/put/delete/getAll 与模拟 QuotaExceededError。
 */
function createInMemoryIndexedDB() {
  const databases = new Map<string, Map<string, { keyPath: string | string[]; rows: Map<string, any> }>>()
  let failNextBlobPutWithQuota = false
  let closedDbNames: string[] = []
  let requestDelayMs = 0

  const extractKey = (keyPath: string | string[], value: any): string => {
    if (Array.isArray(keyPath)) {
      return JSON.stringify(keyPath.map((k) => value[k]))
    }
    return String(value[keyPath])
  }

  const normalizeLookupKey = (keyPath: string | string[], key: any): string => {
    if (Array.isArray(keyPath)) {
      return JSON.stringify(key)
    }
    return String(key)
  }

  const makeReq = <T>(executor: () => T): IDBRequest<T> => {
    const req: any = { result: undefined, error: null, onsuccess: null, onerror: null }
    const run = () => {
      try {
        req.result = executor()
        req.onsuccess?.({ target: req })
      } catch (err) {
        req.error = err
        req.onerror?.({ target: req })
      }
    }
    if (requestDelayMs > 0) {
      setTimeout(run, requestDelayMs)
    } else {
      queueMicrotask(run)
    }
    return req as IDBRequest<T>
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
    open(name: string) {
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
          objectStoreNames: {
            contains: (storeName: string) => stores!.has(storeName)
          },
          createObjectStore: (storeName: string, opts: { keyPath: string | string[] }) => {
            stores!.set(storeName, { keyPath: opts.keyPath, rows: new Map() })
            return { createIndex: () => {} }
          },
          close: () => {
            closedDbNames.push(name)
          },
          transaction: (_storeNames: string | string[]) => {
            let oncompleteHandler: ((ev: any) => void) | null = null
            let onerrorHandler: ((ev: any) => void) | null = null
            let failed = false
            let finished = false
            let pendingCount = 0

            const maybeFinish = () => {
              if (failed || finished || pendingCount > 0) return
              setTimeout(() => {
                if (failed || finished || pendingCount > 0) return
                finished = true
                oncompleteHandler?.({ target: tx })
              }, 0)
            }

            const tx: any = {
              error: null,
              onabort: null,
              get oncomplete() {
                return oncompleteHandler
              },
              set oncomplete(fn: ((ev: any) => void) | null) {
                oncompleteHandler = fn
                if (finished && fn) {
                  queueMicrotask(() => fn({ target: tx }))
                }
              },
              get onerror() {
                return onerrorHandler
              },
              set onerror(fn: ((ev: any) => void) | null) {
                onerrorHandler = fn
                if (failed && fn) {
                  queueMicrotask(() => fn({ target: tx }))
                }
              }
            }

            const failTx = (err: Error) => {
              failed = true
              tx.error = err
              queueMicrotask(() => {
                onerrorHandler?.({ target: tx })
              })
            }

            const trackReq = <T>(executor: () => T): IDBRequest<T> => {
              pendingCount += 1
              return makeReq(() => {
                try {
                  return executor()
                } finally {
                  pendingCount -= 1
                  maybeFinish()
                }
              })
            }

            maybeFinish()

            tx.objectStore = (storeName: string) => {
              const table = stores!.get(storeName)!
              return {
                get: (key: any) => trackReq(() => table.rows.get(normalizeLookupKey(table.keyPath, key))),
                getAll: () => trackReq(() => Array.from(table.rows.values())),
                put: (value: any) => {
                  if (storeName === 'blobs' && failNextBlobPutWithQuota) {
                    failNextBlobPutWithQuota = false
                    const quotaErr = new Error('Quota exceeded')
                    quotaErr.name = 'QuotaExceededError'
                    failTx(quotaErr)
                    return trackReq(() => {
                      throw quotaErr
                    })
                  }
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
        if (isNew) {
          req.onupgradeneeded?.({ target: req })
        }
        req.onsuccess?.({ target: req })
      })
      return req as IDBOpenDBRequest
    }
  } as unknown as IDBFactory

  return {
    factory,
    databases,
    getClosedDbNames: () => [...closedDbNames],
    resetClosedDbNames: () => {
      closedDbNames = []
    },
    setRequestDelayMs: (ms: number) => {
      requestDelayMs = ms
    },
    triggerNextBlobQuotaError: () => {
      failNextBlobPutWithQuota = true
    }
  }
}

describe('v2/platform/web/webStoragePort & objectUrlRegistry', () => {
  it('isolates dual IDBs per account, paginates BigInt seq via seqPad, and never evicts history on blob LRU', async () => {
    const idb = createInMemoryIndexedDB()
    const sessionEpoch = new SessionEpochController()
    const storage = createWebStoragePort({
      sessionEpoch,
      indexedDB: idb.factory,
      maxBlobCacheBytes: 1000
    })

    const dep = 'http://192.168.8.83:8088/api/v2'
    const namesA = getWebDatabaseNames(dep, 'usr_alice_v2')
    const namesB = getWebDatabaseNames(dep, 'usr_bob_v2')
    expect(namesA.historyDbName).toMatch(/_history$/)
    expect(namesA.blobsDbName).toMatch(/_blobs$/)
    expect(namesA.historyDbName).not.toBe(namesB.historyDbName)

    const epochA = sessionEpoch.bump('login_a')
    await storage.openScope({ deploymentKey: dep, accountId: 'usr_alice_v2', sessionEpoch: epochA })

    // 超出 Number.MAX_SAFE_INTEGER 的 BigInt seq 精确排序与分页
    expect(padSeqForIdb('9007199254740993')).toBe('00009007199254740993')
    await storage.upsertMessages(
      [
        {
          roomId: 'r1',
          messageId: 'm_big2',
          seq: '9007199254740994',
          senderId: 'usr_alice_v2',
          senderType: 'HUMAN',
          kind: 'TEXT',
          bodyJson: '{"text":"second"}',
          mentionsJson: null,
          inReplyTo: null,
          clientMessageId: null,
          committedAt: '2026-12-10T02:00:02.000Z'
        },
        {
          roomId: 'r1',
          messageId: 'm_small',
          seq: '9',
          senderId: 'usr_alice_v2',
          senderType: 'HUMAN',
          kind: 'TEXT',
          bodyJson: '{"text":"first"}',
          mentionsJson: null,
          inReplyTo: null,
          clientMessageId: null,
          committedAt: '2026-12-10T02:00:00.000Z'
        },
        {
          roomId: 'r1',
          messageId: 'm_big1',
          seq: '9007199254740993',
          senderId: 'usr_alice_v2',
          senderType: 'HUMAN',
          kind: 'TEXT',
          bodyJson: '{"text":"mid"}',
          mentionsJson: null,
          inReplyTo: null,
          clientMessageId: null,
          committedAt: '2026-12-10T02:00:01.000Z'
        }
      ],
      epochA
    )

    const latestTwo = await storage.listRoomMessages({ roomId: 'r1', limit: 2 }, epochA)
    expect(latestTwo.map((m) => m.seq)).toEqual(['9007199254740993', '9007199254740994'])
    const olderPage = await storage.listRoomMessages({ roomId: 'r1', beforeSeq: '9007199254740993', limit: 10 }, epochA)
    expect(olderPage.map((m) => m.seq)).toEqual(['9'])

    // 灌满 blobs 库触发 LRU 淘汰，回写 attachment_meta.cachedLocally=false，同时 history 文本消息 100% 完整
    await storage.upsertAttachmentMeta(
      {
        attachmentId: 'att_1',
        roomId: 'r1',
        fileName: 'a.bin',
        contentType: 'application/octet-stream',
        byteSize: 400,
        sha256: null,
        localPathOrKey: 'att_1',
        cachedLocally: true,
        expiresAt: null,
        downloadedAt: Date.now()
      },
      epochA
    )
    const blob = new Blob([new Uint8Array(400)], { type: 'application/octet-stream' })
    await storage.putBlob(
      { attachmentId: 'att_1', roomId: 'r1', contentType: 'application/octet-stream', byteSize: 400, blob },
      epochA
    )
    await storage.putBlob(
      { attachmentId: 'att_2', roomId: 'r1', contentType: 'application/octet-stream', byteSize: 400, blob },
      epochA
    )
    const put3 = await storage.putBlob(
      { attachmentId: 'att_3', roomId: 'r1', contentType: 'application/octet-stream', byteSize: 400, blob },
      epochA
    )
    expect(put3.cached).toBe(true)
    expect(put3.evictedIds).toContain('att_1')
    expect((await storage.getAttachmentMeta('att_1', epochA))?.cachedLocally).toBe(false)

    // 模拟 QuotaExceededError 激进淘汰 50% 重试，依然不影响 history 文本库
    idb.triggerNextBlobQuotaError()
    const put4 = await storage.putBlob(
      { attachmentId: 'att_4', roomId: 'r1', contentType: 'application/octet-stream', byteSize: 200, blob },
      epochA
    )
    expect(put4.cached).toBe(true)
    const allMsgsAfterEvict = await storage.listRoomMessages({ roomId: 'r1', limit: 10 }, epochA)
    expect(allMsgsAfterEvict).toHaveLength(3)

    // 切号到账号 B：独立库、旧 epoch A 写入被拒、切回 A 完整恢复
    const epochB = sessionEpoch.bump('login_b')
    await expect(storage.setMeta('poison', 'x', epochA)).rejects.toBeInstanceOf(SessionEpochStaleError)

    await storage.openScope({ deploymentKey: dep, accountId: 'usr_bob_v2', sessionEpoch: epochB })
    expect(await storage.listRoomMessages({ roomId: 'r1', limit: 10 }, epochB)).toEqual([])

    const epochA2 = sessionEpoch.bump('login_a2')
    await storage.openScope({ deploymentKey: dep, accountId: 'usr_alice_v2', sessionEpoch: epochA2 })
    expect(await storage.listRoomMessages({ roomId: 'r1', limit: 10 }, epochA2)).toHaveLength(3)
  })

  it('ObjectUrlRegistry rejects stale epochs and revokes all URLs synchronously on session bump', () => {
    const sessionEpoch = new SessionEpochController()
    const epoch1 = sessionEpoch.bump('login_a')

    let seq = 0
    const revoked: string[] = []
    const registry = createObjectUrlRegistry({
      sessionEpoch,
      attachBeforeUnload: false,
      urlApi: {
        createObjectURL: () => `blob:test/${++seq}`,
        revokeObjectURL: (url) => {
          revoked.push(url)
        }
      }
    })

    const url1 = registry.create(new Blob(['a']), epoch1)
    const url2 = registry.create(new Blob(['b']), epoch1)
    expect(registry.size()).toBe(2)
    expect(registry.has(url1)).toBe(true)

    // 切号触发同步全量 revoke
    sessionEpoch.bump('switch_b')
    expect(registry.size()).toBe(0)
    expect(registry.has(url1)).toBe(false)
    expect(revoked).toEqual([url1, url2])

    // 旧 epoch 拒绝创建新 ObjectURL
    expect(() => registry.create(new Blob(['stale']), epoch1)).toThrow(SessionEpochStaleError)
    registry.dispose()
  })

  it('closes old IDBs immediately on epoch switch, re-checks epoch after async awaits, and updates overwrite blob_stats accurately', async () => {
    const idb = createInMemoryIndexedDB()
    const sessionEpoch = new SessionEpochController()
    const storage = createWebStoragePort({
      sessionEpoch,
      indexedDB: idb.factory,
      maxBlobCacheBytes: 1000
    })

    const dep = 'http://192.168.8.83:8088/api/v2'
    const epochA = sessionEpoch.bump('login_a')
    await storage.openScope({ deploymentKey: dep, accountId: 'usr_race_a', sessionEpoch: epochA })

    // 1) 覆盖写入同一 attachmentId 时精确扣减旧字节数，不漂移、不误淘汰邻居
    const blob400 = new Blob([new Uint8Array(400)])
    const blob300 = new Blob([new Uint8Array(300)])
    await storage.putBlob(
      { attachmentId: 'att_same', roomId: 'r1', contentType: 'application/octet-stream', byteSize: 400, blob: blob400 },
      epochA
    )
    await storage.putBlob(
      {
        attachmentId: 'att_neighbor',
        roomId: 'r1',
        contentType: 'application/octet-stream',
        byteSize: 400,
        blob: blob400
      },
      epochA
    )
    const overwriteRes = await storage.putBlob(
      { attachmentId: 'att_same', roomId: 'r1', contentType: 'application/octet-stream', byteSize: 300, blob: blob300 },
      epochA
    )
    expect(overwriteRes.evictedIds).toEqual([])
    const stats = await storage.getBlobStats(epochA)
    expect(stats.totalBytes).toBe(700)
    expect(stats.itemCount).toBe(2)

    // 2) 单调已读游标（P1-6）：同 memberEpoch 严格 BigInt 比较只取大，更大 memberEpoch 重置，过期更小 memberEpoch 忽略
    await storage.upsertReadPosition('r1', '9', '1', epochA)
    await storage.upsertReadPosition('r1', '10', '1', epochA)
    await storage.upsertReadPosition('r1', '9', '1', epochA)
    expect((await storage.getReadPosition('r1', epochA))?.readSeq).toBe('10')
    await storage.upsertReadPosition('r1', '3', '2', epochA)
    await storage.upsertReadPosition('r1', '999', '1', epochA)
    expect(await storage.getReadPosition('r1', epochA)).toEqual({ roomId: 'r1', readSeq: '3', memberEpoch: '2' })
    await storage.upsertReadPosition('r1', '9007199254740993', '2', epochA)
    await storage.upsertReadPosition('r1', '9007199254740992', '2', epochA)
    expect((await storage.getReadPosition('r1', epochA))?.readSeq).toBe('9007199254740993')

    // 3) 异步 IDB 读取/写入在途时发生切号 -> 立即关闭旧双库，且 await 返回后抛出 SessionEpochStaleError
    await storage.setMeta('k1', 'secret_a', epochA)
    idb.resetClosedDbNames()
    idb.setRequestDelayMs(20)
    const pendingRead = storage.getMeta('k1', epochA)
    sessionEpoch.bump('switch_b')

    const closed = idb.getClosedDbNames()
    expect(closed).toHaveLength(2)
    expect(closed.some((n) => n.endsWith('_history'))).toBe(true)
    expect(closed.some((n) => n.endsWith('_blobs'))).toBe(true)
    expect(storage.getActiveDbNames()).toBeNull()

    await expect(pendingRead).rejects.toBeInstanceOf(SessionEpochStaleError)
    idb.setRequestDelayMs(0)
  })
})
