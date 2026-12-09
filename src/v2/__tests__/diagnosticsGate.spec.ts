import { describe, expect, it, vi } from 'vitest'
import { isV2DiagnosticsEnabled, isV2DiagnosticsRouteAllowed, V2_DIAGNOSTICS_ROUTE_PATH } from '@/v2/config/diagnostics'
import { runH5DiagnosticsFixtureSmoke } from '@/v2/config/diagnosticsSmoke'
import { SessionEpochController } from '@/v2/platform/sessionEpoch'

function createTrackingIndexedDB() {
  const databases = new Map<string, Map<string, { keyPath: string | string[]; rows: Map<string, any> }>>()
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
            stores!.set(s, { keyPath: opts.keyPath, rows: new Map() })
            return { createIndex: () => {} }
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
            maybeFinish()
            tx.objectStore = (storeName: string) => {
              const table = stores!.get(storeName)!
              return {
                get: (key: any) => trackReq(() => table.rows.get(normalizeLookupKey(table.keyPath, key))),
                getAll: () => trackReq(() => Array.from(table.rows.values())),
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

  it('runs H5 fixture smoke with sanitized ObjectURL/stale/LRU assertions without touching global sessionEpoch', async () => {
    const globalEpoch = new SessionEpochController()
    const initialGlobalEpoch = globalEpoch.bump('real_user_session')

    const idb = createTrackingIndexedDB()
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

    // 脱敏断言：日志包含计数/布尔断言，绝不泄漏原始 blob: URL
    const joined = result.logs.join('\n')
    expect(joined).toContain('ObjectURL count 1 -> 0, postRevokeFetchRejected=true')
    expect(joined).toContain('H5 stale epoch write rejected (code=SESSION_EPOCH_STALE)')
    expect(joined).toContain('H5 LRU evictedCount=1, historyMessageCount=1 (intact)')
    expect(joined).not.toContain('blob:')
    expect(joined).not.toContain('secret-guid')

    // 显式清理后夹具 IDB 全部删除
    await result.cleanup()
    expect(idb.databases.size).toBe(0)
    expect(idb.deletedDbs.length).toBe(4)
  })

  it('cleans up all fixture IDBs and ObjectURLs automatically on failure path', async () => {
    const idb = createTrackingIndexedDB()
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
    expect(idb.databases.size).toBe(0)
    expect(idb.deletedDbs.length).toBe(4)
  })
})
