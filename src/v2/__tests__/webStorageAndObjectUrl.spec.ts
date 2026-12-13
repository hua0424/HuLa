import { describe, expect, it, vi } from 'vitest'
import { SessionEpochStaleError } from '@/v2/platform/contracts/http'
import { SessionEpochController } from '@/v2/platform/sessionEpoch'
import { createObjectUrlRegistry } from '@/v2/platform/web/objectUrlRegistry'
import { createWebStoragePort, getWebDatabaseNames, padSeqForIdb } from '@/v2/platform/web/webStoragePort'

/**
 * 轻量纯内存 IndexedDB 测试桩（零额外第三方依赖）：
 * 支持多库隔离、keyPath（含复合键数组）、createIndex、index().openCursor(range, direction)、
 * cursor.delete()、get/put/delete、getAll 调用计数与模拟 QuotaExceededError。
 */
function compareIdbKeys(a: any, b: any): number {
  if (Array.isArray(a) && Array.isArray(b)) {
    const len = Math.min(a.length, b.length)
    for (let i = 0; i < len; i += 1) {
      const c = compareIdbKeys(a[i], b[i])
      if (c !== 0) return c
    }
    return a.length - b.length
  }
  if (a === b) return 0
  if (typeof a === 'number' && typeof b === 'number') return a - b
  return String(a) < String(b) ? -1 : 1
}

function keyInRange(key: any, range: any): boolean {
  if (!range) return true
  if (range.lower !== undefined) {
    const c = compareIdbKeys(key, range.lower)
    if (range.lowerOpen ? c <= 0 : c < 0) return false
  }
  if (range.upper !== undefined) {
    const c = compareIdbKeys(key, range.upper)
    if (range.upperOpen ? c >= 0 : c > 0) return false
  }
  return true
}

function extractFieldKey(keyPath: string | string[], value: any): any {
  if (Array.isArray(keyPath)) {
    return keyPath.map((k) => value[k])
  }
  return value[keyPath]
}

function createInMemoryIndexedDB() {
  const databases = new Map<
    string,
    Map<string, { keyPath: string | string[]; indexes: Map<string, string | string[]>; rows: Map<string, any> }>
  >()
  let failNextBlobPutWithQuota = false
  let closedDbNames: string[] = []
  let requestDelayMs = 0
  const getAllCounts: Record<string, number> = {}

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
            const table = { keyPath: opts.keyPath, indexes: new Map<string, string | string[]>(), rows: new Map() }
            stores!.set(storeName, table)
            return {
              createIndex: (indexName: string, keyPath: string | string[]) => {
                table.indexes.set(indexName, keyPath)
              }
            }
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

            const makeCursorReq = (
              table: { keyPath: string | string[]; rows: Map<string, any> },
              keyPath: string | string[],
              range: any,
              direction: IDBCursorDirection = 'next'
            ): IDBRequest<IDBCursorWithValue | null> => {
              const entries = Array.from(table.rows.entries())
                .map(([pkStr, value]) => ({
                  pkStr,
                  pkVal: extractFieldKey(table.keyPath, value),
                  idxVal: extractFieldKey(keyPath, value),
                  value
                }))
                .filter((entry) => keyInRange(entry.idxVal, range))
                .sort((a, b) => {
                  const cmp = compareIdbKeys(a.idxVal, b.idxVal)
                  if (cmp !== 0) return cmp
                  return compareIdbKeys(a.pkVal, b.pkVal)
                })
              if (direction === 'prev' || direction === 'prevunique') {
                entries.reverse()
              }

              const req: any = { result: null, error: null, onsuccess: null, onerror: null }
              let idx = 0
              const emitNext = () => {
                pendingCount += 1
                const run = () => {
                  try {
                    if (idx >= entries.length) {
                      req.result = null
                    } else {
                      const current = entries[idx]
                      req.result = {
                        key: current.idxVal,
                        primaryKey: current.pkVal,
                        value: current.value,
                        delete: () => {
                          table.rows.delete(current.pkStr)
                          return trackReq(() => undefined)
                        },
                        continue: () => {
                          idx += 1
                          emitNext()
                        }
                      }
                    }
                    req.onsuccess?.({ target: req })
                  } catch (err) {
                    req.error = err
                    req.onerror?.({ target: req })
                  } finally {
                    pendingCount -= 1
                    maybeFinish()
                  }
                }
                if (requestDelayMs > 0) {
                  setTimeout(run, requestDelayMs)
                } else {
                  queueMicrotask(run)
                }
              }
              emitNext()
              return req as IDBRequest<IDBCursorWithValue | null>
            }

            maybeFinish()

            tx.objectStore = (storeName: string) => {
              const table = stores!.get(storeName)!
              return {
                get: (key: any) => trackReq(() => table.rows.get(normalizeLookupKey(table.keyPath, key))),
                getAll: () => {
                  getAllCounts[storeName] = (getAllCounts[storeName] ?? 0) + 1
                  return trackReq(() => Array.from(table.rows.values()))
                },
                openCursor: (range?: any, direction: IDBCursorDirection = 'next') =>
                  makeCursorReq(table, table.keyPath, range, direction),
                index: (indexName: string) => {
                  const idxKeyPath = table.indexes.get(indexName)
                  if (!idxKeyPath) {
                    throw new Error(`Index ${indexName} does not exist on store ${storeName}`)
                  }
                  return {
                    openCursor: (range?: any, direction: IDBCursorDirection = 'next') =>
                      makeCursorReq(table, idxKeyPath, range, direction)
                  }
                },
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
                },
                clear: () => {
                  table.rows.clear()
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
    getAllCounts,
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

  it('uses IndexedDB index cursors (zero getAll on messages/blobs/outbox), evicts in strict LRU order, and keeps blob_stats exact', async () => {
    const idb = createInMemoryIndexedDB()
    const sessionEpoch = new SessionEpochController()
    const storage = createWebStoragePort({
      sessionEpoch,
      indexedDB: idb.factory,
      maxBlobCacheBytes: 1000
    })

    const epoch = sessionEpoch.bump('login_cursor')
    await storage.openScope({
      deploymentKey: 'http://192.168.8.83:8088/api/v2',
      accountId: 'usr_cursor_1',
      sessionEpoch: epoch
    })

    // 1) 多房间消息分页：使用 by_room_seq 索引游标，绝不调用 messages.getAll()
    await storage.upsertMessages(
      [
        {
          roomId: 'room_1',
          messageId: 'm1',
          seq: '1',
          senderId: 'u1',
          senderType: 'HUMAN',
          kind: 'TEXT',
          bodyJson: '{"text":"r1-1"}',
          mentionsJson: null,
          inReplyTo: null,
          clientMessageId: null,
          committedAt: '2026-12-11T00:00:01.000Z'
        },
        {
          roomId: 'room_2',
          messageId: 'm_other',
          seq: '2',
          senderId: 'u2',
          senderType: 'HUMAN',
          kind: 'TEXT',
          bodyJson: '{"text":"r2-2"}',
          mentionsJson: null,
          inReplyTo: null,
          clientMessageId: null,
          committedAt: '2026-12-11T00:00:02.000Z'
        },
        {
          roomId: 'room_1',
          messageId: 'm2',
          seq: '2',
          senderId: 'u1',
          senderType: 'HUMAN',
          kind: 'TEXT',
          bodyJson: '{"text":"r1-2"}',
          mentionsJson: null,
          inReplyTo: null,
          clientMessageId: null,
          committedAt: '2026-12-11T00:00:03.000Z'
        },
        {
          roomId: 'room_1',
          messageId: 'm3',
          seq: '10',
          senderId: 'u1',
          senderType: 'HUMAN',
          kind: 'TEXT',
          bodyJson: '{"text":"r1-10"}',
          mentionsJson: null,
          inReplyTo: null,
          clientMessageId: null,
          committedAt: '2026-12-11T00:00:04.000Z'
        }
      ],
      epoch
    )

    const page1 = await storage.listRoomMessages({ roomId: 'room_1', limit: 2 }, epoch)
    expect(page1.map((m) => m.seq)).toEqual(['2', '10'])
    const page2 = await storage.listRoomMessages({ roomId: 'room_1', beforeSeq: '2', limit: 2 }, epoch)
    expect(page2.map((m) => m.seq)).toEqual(['1'])

    // 2) LRU 严格按 by_last_accessed 淘汰：先访问 att_1 刷新时间戳，再插入超预算条目时应淘汰 att_2 而非 att_1
    const nowSpy = vi.spyOn(Date, 'now')
    let fakeTime = 10_000
    nowSpy.mockImplementation(() => {
      fakeTime += 100
      return fakeTime
    })
    try {
      const b400 = new Blob([new Uint8Array(400)])
      await storage.putBlob(
        { attachmentId: 'att_1', roomId: 'room_1', contentType: 'image/png', byteSize: 400, blob: b400 },
        epoch
      )
      await storage.putBlob(
        { attachmentId: 'att_2', roomId: 'room_1', contentType: 'image/png', byteSize: 400, blob: b400 },
        epoch
      )
      // 读取 att_1 使其 lastAccessedAt 最新
      expect(await storage.getBlob('att_1', epoch)).not.toBeNull()

      const res3 = await storage.putBlob(
        { attachmentId: 'att_3', roomId: 'room_1', contentType: 'image/png', byteSize: 400, blob: b400 },
        epoch
      )
      expect(res3.cached).toBe(true)
      expect(res3.evictedIds).toEqual(['att_2'])
      expect(await storage.getBlobStats(epoch)).toMatchObject({ totalBytes: 800, itemCount: 2 })

      // 覆盖 att_1 为 250 B，并显式 deleteBlob('att_3') -> blob_stats.totalBytes 精确为 250 B, itemCount=1
      await storage.putBlob(
        {
          attachmentId: 'att_1',
          roomId: 'room_1',
          contentType: 'image/png',
          byteSize: 250,
          blob: new Blob([new Uint8Array(250)])
        },
        epoch
      )
      expect(await storage.getBlobStats(epoch)).toMatchObject({ totalBytes: 650, itemCount: 2 })
      expect(await storage.deleteBlob('att_3', epoch)).toBe(true)
      expect(await storage.deleteBlob('att_missing', epoch)).toBe(false)
      expect(await storage.getBlobStats(epoch)).toMatchObject({ totalBytes: 250, itemCount: 1 })

      // 文本历史 100% 完好，且全程对 messages / blobs / outbox 零调用 getAll()
      await storage.putOutboxItem(
        {
          clientMessageId: 'cid-1',
          roomId: 'room_1',
          memberEpoch: '1',
          kind: 'TEXT',
          bodyJson: '{"text":"hi"}',
          mentionsJson: null,
          inReplyTo: null,
          status: 'SENDING',
          errorCode: null,
          createdAt: 1
        },
        epoch
      )
      expect(await storage.listOutboxItems('room_1', epoch)).toHaveLength(1)
      expect((await storage.listRoomMessages({ roomId: 'room_1', limit: 10 }, epoch)).map((m) => m.seq)).toEqual([
        '1',
        '2',
        '10'
      ])
      expect(idb.getAllCounts.messages ?? 0).toBe(0)
      expect(idb.getAllCounts.blobs ?? 0).toBe(0)
      expect(idb.getAllCounts.outbox ?? 0).toBe(0)
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('deleteContact & replaceContacts reconcile contacts store including empty list []', async () => {
    const idb = createInMemoryIndexedDB()
    const sessionEpoch = new SessionEpochController()
    const epoch = sessionEpoch.bump('login')
    const storage = createWebStoragePort({ sessionEpoch, indexedDB: idb.factory })

    await storage.openScope({
      deploymentKey: 'http://127.0.0.1:8088',
      accountId: 'usr_contacts_idb',
      sessionEpoch: epoch
    })

    const mkContact = (userId: string, username: string) => ({
      userId,
      username,
      displayName: username.toUpperCase(),
      avatarUrl: null,
      accountType: 'HUMAN' as const,
      remark: null,
      blocked: false,
      updatedAt: Date.now()
    })

    await storage.upsertContacts([mkContact('u1', 'alice'), mkContact('u2', 'bob')], epoch)
    expect((await storage.listContacts(epoch)).map((c) => c.userId)).toEqual(['u1', 'u2'])

    await storage.deleteContact('u1', epoch)
    expect((await storage.listContacts(epoch)).map((c) => c.userId)).toEqual(['u2'])

    await storage.replaceContacts([mkContact('u3', 'carol')], epoch)
    expect((await storage.listContacts(epoch)).map((c) => c.userId)).toEqual(['u3'])

    // 空列表必须调用 store.clear() 清空本地联系人
    await storage.replaceContacts([], epoch)
    expect(await storage.listContacts(epoch)).toEqual([])
  })

  it('deleteRoom atomically purges all room-scoped history stores, room blobs, and updates blob_stats.totalBytes accurately', async () => {
    const idb = createInMemoryIndexedDB()
    const sessionEpoch = new SessionEpochController()
    const epoch = sessionEpoch.bump('login')
    const storage = createWebStoragePort({
      sessionEpoch,
      indexedDB: idb.factory,
      maxBlobCacheBytes: 1024 * 1024
    })

    await storage.openScope({
      deploymentKey: 'http://127.0.0.1:8088',
      accountId: 'usr_room_purge_idb',
      sessionEpoch: epoch
    })

    await storage.upsertRooms(
      [
        {
          roomId: 'r1',
          roomType: 'GROUP',
          name: 'Room 1',
          avatarUrl: null,
          peerUserId: null,
          ownerId: 'u_owner',
          memberEpoch: '3',
          membershipVersion: '2',
          joinAfterSeq: '0',
          pinned: false,
          muted: false,
          roomLastSeq: '5',
          serverUnreadCount: 2,
          previewJson: null,
          updatedAt: '2026-12-12T00:00:00.000Z'
        },
        {
          roomId: 'r2',
          roomType: 'GROUP',
          name: 'Room 2',
          avatarUrl: null,
          peerUserId: null,
          ownerId: 'u_owner',
          memberEpoch: '1',
          membershipVersion: '1',
          joinAfterSeq: '3',
          pinned: false,
          muted: false,
          roomLastSeq: '10',
          serverUnreadCount: 0,
          previewJson: null,
          updatedAt: '2026-12-12T00:00:01.000Z'
        }
      ],
      epoch
    )

    await storage.upsertMessages(
      [
        {
          roomId: 'r1',
          messageId: 'm_r1_1',
          seq: '1',
          senderId: 'u_other',
          senderType: 'HUMAN',
          kind: 'TEXT',
          bodyJson: '{"text":"old r1"}',
          mentionsJson: null,
          inReplyTo: null,
          clientMessageId: null,
          committedAt: '2026-12-12T00:00:00.000Z'
        },
        {
          roomId: 'r2',
          messageId: 'm_r2_2',
          seq: '2',
          senderId: 'u_other',
          senderType: 'HUMAN',
          kind: 'TEXT',
          bodyJson: '{"text":"pre-join r2"}',
          mentionsJson: null,
          inReplyTo: null,
          clientMessageId: null,
          committedAt: '2026-12-12T00:00:01.000Z'
        },
        {
          roomId: 'r2',
          messageId: 'm_r2_4',
          seq: '4',
          senderId: 'u_other',
          senderType: 'HUMAN',
          kind: 'TEXT',
          bodyJson: '{"text":"post-join r2"}',
          mentionsJson: null,
          inReplyTo: null,
          clientMessageId: null,
          committedAt: '2026-12-12T00:00:02.000Z'
        }
      ],
      epoch
    )
    await storage.upsertReadPosition('r1', '5', '3', epoch)
    await storage.upsertReadPosition('r2', '4', '1', epoch)
    await storage.putOutboxItem(
      {
        clientMessageId: 'cid_r1',
        roomId: 'r1',
        memberEpoch: '3',
        kind: 'TEXT',
        bodyJson: '{"text":"out r1"}',
        mentionsJson: null,
        inReplyTo: null,
        status: 'FAILED',
        errorCode: 'NETWORK_ERROR',
        createdAt: 100
      },
      epoch
    )
    await storage.putOutboxItem(
      {
        clientMessageId: 'cid_r2',
        roomId: 'r2',
        memberEpoch: '1',
        kind: 'TEXT',
        bodyJson: '{"text":"out r2"}',
        mentionsJson: null,
        inReplyTo: null,
        status: 'FAILED',
        errorCode: 'NETWORK_ERROR',
        createdAt: 101
      },
      epoch
    )
    await storage.upsertAttachmentMeta(
      {
        attachmentId: 'att_r1_a',
        roomId: 'r1',
        fileName: 'a.bin',
        contentType: 'application/octet-stream',
        byteSize: 1200,
        sha256: null,
        localPathOrKey: 'att_r1_a',
        cachedLocally: true,
        expiresAt: null,
        downloadedAt: 100
      },
      epoch
    )
    await storage.upsertAttachmentMeta(
      {
        attachmentId: 'att_r2_a',
        roomId: 'r2',
        fileName: 'b.bin',
        contentType: 'application/octet-stream',
        byteSize: 2500,
        sha256: null,
        localPathOrKey: 'att_r2_a',
        cachedLocally: true,
        expiresAt: null,
        downloadedAt: 101
      },
      epoch
    )
    await storage.putBlob(
      {
        attachmentId: 'att_r1_a',
        roomId: 'r1',
        contentType: 'application/octet-stream',
        byteSize: 1200,
        blob: new Blob([new Uint8Array(1200)])
      },
      epoch
    )
    await storage.putBlob(
      {
        attachmentId: 'att_r1_b',
        roomId: 'r1',
        contentType: 'application/octet-stream',
        byteSize: 800,
        blob: new Blob([new Uint8Array(800)])
      },
      epoch
    )
    await storage.putBlob(
      {
        attachmentId: 'att_r2_a',
        roomId: 'r2',
        contentType: 'application/octet-stream',
        byteSize: 2500,
        blob: new Blob([new Uint8Array(2500)])
      },
      epoch
    )

    const statsBefore = await storage.getBlobStats(epoch)
    expect(statsBefore.totalBytes).toBe(4500)
    expect(statsBefore.itemCount).toBe(3)

    // 原子删除 r1：必须清空 r1 所有 history store、r1 的全部 blobs，并精确扣减 blob_stats
    await storage.deleteRoom('r1', epoch)

    const remainingRooms = await storage.listRooms(epoch)
    expect(remainingRooms.map((r) => r.roomId)).toEqual(['r2'])
    expect(remainingRooms[0].joinAfterSeq).toBe('3')
    expect(await storage.listRoomMessages({ roomId: 'r1', limit: 50 }, epoch)).toEqual([])
    expect(await storage.getReadPosition('r1', epoch)).toBeNull()
    expect(await storage.listOutboxItems('r1', epoch)).toEqual([])
    expect(await storage.getAttachmentMeta('att_r1_a', epoch)).toBeNull()
    expect(await storage.getBlob('att_r1_a', epoch)).toBeNull()
    expect(await storage.getBlob('att_r1_b', epoch)).toBeNull()

    const statsAfter = await storage.getBlobStats(epoch)
    expect(statsAfter.totalBytes).toBe(2500)
    expect(statsAfter.itemCount).toBe(1)

    // r2 全部数据完好；按 joinAfterSeq="3" 仅删除 seq <= 3，保留 seq=4
    expect(await storage.getBlob('att_r2_a', epoch)).not.toBeNull()
    expect(await storage.getReadPosition('r2', epoch)).toEqual({ roomId: 'r2', readSeq: '4', memberEpoch: '1' })
    expect((await storage.listOutboxItems('r2', epoch)).length).toBe(1)
    expect(await storage.getAttachmentMeta('att_r2_a', epoch)).not.toBeNull()

    await storage.deleteRoomMessagesUpToSeq('r2', '3', epoch)
    const r2Msgs = await storage.listRoomMessages({ roomId: 'r2', limit: 50 }, epoch)
    expect(r2Msgs.map((m) => m.seq)).toEqual(['4'])
  })
})
