import { describe, expect, it, vi } from 'vitest'
import { isV2DiagnosticsEnabled, isV2DiagnosticsRouteAllowed, V2_DIAGNOSTICS_ROUTE_PATH } from '@/v2/config/diagnostics'
import { runH5DiagnosticsFixtureSmoke } from '@/v2/config/diagnosticsSmoke'
import { SessionEpochController } from '@/v2/platform/sessionEpoch'

function compareDiagIdbKeys(a: any, b: any): number {
  if (Array.isArray(a) && Array.isArray(b)) {
    const len = Math.min(a.length, b.length)
    for (let i = 0; i < len; i += 1) {
      const c = compareDiagIdbKeys(a[i], b[i])
      if (c !== 0) return c
    }
    return a.length - b.length
  }
  if (a === b) return 0
  if (typeof a === 'number' && typeof b === 'number') return a - b
  return String(a) < String(b) ? -1 : 1
}

function diagKeyInRange(key: any, range: any): boolean {
  if (!range) return true
  if (range.lower !== undefined) {
    const c = compareDiagIdbKeys(key, range.lower)
    if (range.lowerOpen ? c <= 0 : c < 0) return false
  }
  if (range.upper !== undefined) {
    const c = compareDiagIdbKeys(key, range.upper)
    if (range.upperOpen ? c >= 0 : c > 0) return false
  }
  return true
}

function extractDiagFieldKey(keyPath: string | string[], value: any): any {
  return Array.isArray(keyPath) ? keyPath.map((k) => value[k]) : value[keyPath]
}

function createTrackingIndexedDB() {
  const databases = new Map<
    string,
    Map<string, { keyPath: string | string[]; indexes?: Map<string, string | string[]>; rows: Map<string, any> }>
  >()
  const deletedDbs: string[] = []

  const extractKey = (keyPath: string | string[], value: any): string =>
    Array.isArray(keyPath) ? JSON.stringify(keyPath.map((k) => value[k])) : String(value[keyPath])
  const normalizeLookupKey = (keyPath: string | string[], key: any): string =>
    Array.isArray(keyPath) ? JSON.stringify(key) : String(key)

  const makeReq = <T>(executor: () => T): IDBRequest<T> => {
    const req: any = { result: undefined, error: null, onsuccess: null, onerror: null }
    queueMicrotask(() => {
      try {
        req.result = executor()
        req.onsuccess?.({ target: req })
      } catch (err) {
        req.error = err
        req.onerror?.({ target: req })
      }
    })
    return req as IDBRequest<T>
  }

  const factory: IDBFactory = {
    async databases() {
      return Array.from(databases.keys()).map((name) => ({ name, version: 1 }))
    },
    deleteDatabase(name: string) {
      const req: any = { result: undefined, error: null, onsuccess: null, onerror: null, onblocked: null }
      queueMicrotask(() => {
        databases.delete(name)
        deletedDbs.push(name)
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
          objectStoreNames: { contains: (s: string) => stores!.has(s) },
          createObjectStore: (s: string, opts: { keyPath: string | string[] }) => {
            const table = { keyPath: opts.keyPath, indexes: new Map<string, string | string[]>(), rows: new Map() }
            stores!.set(s, table)
            return {
              createIndex: (idxName: string, keyPath: string | string[]) => {
                table.indexes.set(idxName, keyPath)
              }
            }
          },
          close: () => {},
          transaction: () => {
            let oncompleteHandler: ((ev: any) => void) | null = null
            let finished = false
            let pendingCount = 0
            const maybeFinish = () => {
              if (finished || pendingCount > 0) return
              setTimeout(() => {
                if (finished || pendingCount > 0) return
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
            const trackReq = <T>(executor: () => T) => {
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
            ) => {
              const entries = Array.from(table.rows.entries())
                .map(([pkStr, value]) => ({
                  pkStr,
                  pkVal: extractDiagFieldKey(table.keyPath, value),
                  idxVal: extractDiagFieldKey(keyPath, value),
                  value
                }))
                .filter((e) => diagKeyInRange(e.idxVal, range))
                .sort((a, b) => {
                  const cmp = compareDiagIdbKeys(a.idxVal, b.idxVal)
                  return cmp !== 0 ? cmp : compareDiagIdbKeys(a.pkVal, b.pkVal)
                })
              if (direction === 'prev' || direction === 'prevunique') entries.reverse()
              const cReq: any = { result: null, error: null, onsuccess: null, onerror: null }
              let idx = 0
              const emitNext = () => {
                pendingCount += 1
                queueMicrotask(() => {
                  try {
                    if (idx >= entries.length) {
                      cReq.result = null
                    } else {
                      const current = entries[idx]
                      cReq.result = {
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
                    cReq.onsuccess?.({ target: cReq })
                  } catch (err) {
                    cReq.error = err
                    cReq.onerror?.({ target: cReq })
                  } finally {
                    pendingCount -= 1
                    maybeFinish()
                  }
                })
              }
              emitNext()
              return cReq
            }
            maybeFinish()
            tx.objectStore = (storeName: string) => {
              const table = stores!.get(storeName)!
              return {
                get: (key: any) => trackReq(() => table.rows.get(normalizeLookupKey(table.keyPath, key))),
                getAll: () => trackReq(() => Array.from(table.rows.values())),
                openCursor: (range?: any, direction: IDBCursorDirection = 'next') =>
                  makeCursorReq(table, table.keyPath, range, direction),
                index: (idxName: string) => ({
                  openCursor: (range?: any, direction: IDBCursorDirection = 'next') =>
                    makeCursorReq(table, table.indexes?.get(idxName) ?? table.keyPath, range, direction)
                }),
                put: (value: any) => {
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

  return { factory, databases, deletedDbs }
}

describe('v2/config/diagnostics (P0-6 gate, isolation & sanitized logs)', () => {
  it('disables diagnostics route & whitelist by default (production login gate preserved)', () => {
    expect(isV2DiagnosticsEnabled({})).toBe(false)
    expect(isV2DiagnosticsEnabled({ VITE_ENABLE_V2_DIAGNOSTICS: 'false' })).toBe(false)
    expect(isV2DiagnosticsRouteAllowed(V2_DIAGNOSTICS_ROUTE_PATH, {})).toBe(false)

    expect(isV2DiagnosticsEnabled({ VITE_ENABLE_V2_DIAGNOSTICS: 'true' })).toBe(true)
    expect(isV2DiagnosticsRouteAllowed(V2_DIAGNOSTICS_ROUTE_PATH, { VITE_ENABLE_V2_DIAGNOSTICS: 'true' })).toBe(true)
    expect(isV2DiagnosticsRouteAllowed('/home', { VITE_ENABLE_V2_DIAGNOSTICS: 'true' })).toBe(false)
  })

  it('auto-cleans all 4 fixture IDBs on PASS while preserving pre-existing real account IDBs and exact DB count', async () => {
    const globalEpoch = new SessionEpochController()
    const initialGlobalEpoch = globalEpoch.bump('real_user_session')

    const idb = createTrackingIndexedDB()
    // 预置既有真实账号双库，验证自检完成后真实库 100% 完好且总数恢复原值
    const realHistoryStore = new Map<string, { keyPath: string | string[]; rows: Map<string, any> }>()
    realHistoryStore.set('kv_meta', {
      keyPath: 'key',
      rows: new Map([['sentinel', { key: 'sentinel', value: 'real-user-data' }]])
    })
    const realBlobsStore = new Map<string, { keyPath: string | string[]; rows: Map<string, any> }>()
    idb.databases.set('aichat_v2_realdep_usr_real_1_history', realHistoryStore)
    idb.databases.set('aichat_v2_realdep_usr_real_1_blobs', realBlobsStore)

    const activeBlobUrls = new Set<string>()
    let seq = 0
    const urlApi = {
      createObjectURL: () => {
        const url = `blob:https://example.invalid/secret-guid-${++seq}`
        activeBlobUrls.add(url)
        return url
      },
      revokeObjectURL: (url: string) => {
        activeBlobUrls.delete(url)
      }
    }
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) => {
      if (!activeBlobUrls.has(String(url))) {
        throw new TypeError('Failed to fetch revoked blob URL')
      }
      return new Response('ok', { status: 200 })
    })

    const result = await runH5DiagnosticsFixtureSmoke({
      indexedDB: idb.factory,
      urlApi,
      fetchImpl: fetchImpl as unknown as typeof fetch
    })

    // 全局真实会话代次零受影响
    expect(globalEpoch.current).toBe(initialGlobalEpoch)
    expect(result.objectUrlCountBefore).toBe(1)
    expect(result.objectUrlCountAfter).toBe(0)
    expect(result.postRevokeFetchRejected).toBe(true)
    expect(result.staleEpochRejected).toBe(true)
    expect(result.lruEvictedCount).toBeGreaterThanOrEqual(1)
    expect(result.historyMessageCount).toBe(1)
    expect(result.isolationVerified).toBe(true)
    expect(result.idbCountBefore).toBe(2)
    expect(result.idbCountDuring).toBe(6)
    expect(result.idbCountAfter).toBe(2)
    expect(result.fixtureCleaned).toBe(true)

    // 无需手动调用 cleanup：PASS 后 4 个本次专用夹具库已自动删除，事前存在的真实账号库 100% 完好
    expect(idb.deletedDbs.length).toBe(4)
    expect(idb.databases.size).toBe(2)
    expect(idb.databases.has('aichat_v2_realdep_usr_real_1_history')).toBe(true)
    expect(idb.databases.has('aichat_v2_realdep_usr_real_1_blobs')).toBe(true)
    expect(idb.databases.get('aichat_v2_realdep_usr_real_1_history')?.get('kv_meta')?.rows.get('sentinel')?.value).toBe(
      'real-user-data'
    )

    // 脱敏断言：日志包含计数/布尔断言，绝不泄漏真实库名或原始 blob: URL
    const joined = result.logs.join('\n')
    expect(joined).toContain('ObjectURL count 1 -> 0, postRevokeFetchRejected=true')
    expect(joined).toContain('H5 stale epoch write rejected (code=SESSION_EPOCH_STALE)')
    expect(joined).toContain('H5 LRU evictedCount=1, historyMessageCount=1 (intact)')
    expect(joined).toContain('H5 fixture cleanup: idbCount 2 -> 6 -> 2, fixtureCleaned=true')
    expect(joined).not.toContain('blob:')
    expect(joined).not.toContain('secret-guid')
    expect(joined).not.toContain('usr_real_1')
    expect(joined).not.toContain('realdep')
  })

  it('cleans up all fixture IDBs and ObjectURLs automatically on failure path without touching real IDBs', async () => {
    const idb = createTrackingIndexedDB()
    idb.databases.set('aichat_v2_realdep_keep_history', new Map())
    const revoked: string[] = []
    const urlApi = {
      createObjectURL: () => 'blob:https://example.invalid/fail-url',
      revokeObjectURL: (url: string) => {
        revoked.push(url)
      }
    }

    await expect(
      runH5DiagnosticsFixtureSmoke({
        indexedDB: idb.factory,
        urlApi,
        forceErrorAfterWrite: true
      })
    ).rejects.toThrow('FORCED_H5_DIAG_ERROR')

    expect(revoked).toEqual(['blob:https://example.invalid/fail-url'])
    expect(idb.databases.size).toBe(1)
    expect(idb.databases.has('aichat_v2_realdep_keep_history')).toBe(true)
    expect(idb.deletedDbs.length).toBe(4)
  })
})
