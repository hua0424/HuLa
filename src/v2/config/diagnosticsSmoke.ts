import { SessionEpochStaleError } from '@/v2/platform/contracts/http'
import { generateRequestId } from '@/v2/platform/native/tauriInvoke'
import { SessionEpochController } from '@/v2/platform/sessionEpoch'
import { createObjectUrlRegistry, type ObjectUrlApi } from '@/v2/platform/web/objectUrlRegistry'
import { createWebStoragePort, deleteWebDatabasesForScope } from '@/v2/platform/web/webStoragePort'

export interface H5DiagnosticsSmokeOptions {
  indexedDB?: IDBFactory
  urlApi?: ObjectUrlApi
  fetchImpl?: typeof fetch
  /** 仅用于单测验证失败路径自动清理夹具 */
  forceErrorAfterWrite?: boolean
  onLog?: (message: string) => void
}

export interface H5DiagnosticsSmokeResult {
  runId: string
  fixtureDeploymentKey: string
  accounts: string[]
  objectUrlCountBefore: number
  objectUrlCountAfter: number
  postRevokeFetchRejected: boolean
  staleEpochRejected: boolean
  lruEvictedCount: number
  historyMessageCount: number
  isolationVerified: boolean
  idbCountBefore: number | null
  idbCountDuring: number | null
  idbCountAfter: number | null
  fixtureCleaned: boolean
  logs: string[]
  cleanup: () => Promise<void>
}

async function countIndexedDatabases(idbFactory?: IDBFactory): Promise<number | null> {
  const factory = idbFactory ?? (typeof indexedDB !== 'undefined' ? indexedDB : undefined)
  const listFn = (factory as (IDBFactory & { databases?: () => Promise<Array<{ name?: string }>> }) | undefined)
    ?.databases
  if (typeof listFn !== 'function') {
    return null
  }
  try {
    const dbs = await listFn.call(factory)
    return Array.isArray(dbs) ? dbs.length : null
  } catch {
    return null
  }
}

/**
 * 独立夹具 H5 隔离烟雾自检：
 * - 使用局部 SessionEpochController 与独立 `https://diag-fixture.invalid/run/<runId>` 命名空间，
 *   零触碰全局 `platform.sessionEpoch` 与真实账号 IndexedDB；
 * - 无论成功还是失败，均在 `finally` 中关闭并删除本次 `runId` 创建的全部 4 个专用夹具 IDB 库并撤销全部夹具 ObjectURL，
 *   绝不触碰任何既有真实账号库；
 * - 所有日志严格脱敏：仅输出计数与布尔断言，绝不打印真实账号库名、原始 `blob:` URL 或凭据。
 */
export async function runH5DiagnosticsFixtureSmoke(
  options: H5DiagnosticsSmokeOptions = {}
): Promise<H5DiagnosticsSmokeResult> {
  const runId = generateRequestId()
  const fixtureDeploymentKey = `https://diag-fixture.invalid/run/${runId}`
  const accountA = 'diag_alice_a'
  const accountB = 'diag_bob_b'
  const accounts = [accountA, accountB]
  const logs: string[] = []
  const emitLog = (msg: string) => {
    logs.push(msg)
    options.onLog?.(msg)
  }

  const idbCountBefore = await countIndexedDatabases(options.indexedDB)
  const fetchFn: typeof fetch = options.fetchImpl ?? ((...args) => globalThis.fetch(...args))
  const epochCtrl = new SessionEpochController()
  const registry = createObjectUrlRegistry({
    sessionEpoch: epochCtrl,
    urlApi: options.urlApi,
    attachBeforeUnload: false
  })
  const storage = createWebStoragePort({
    sessionEpoch: epochCtrl,
    indexedDB: options.indexedDB,
    maxBlobCacheBytes: 1024
  })

  let cleaned = false
  const cleanup = async () => {
    if (cleaned) return
    cleaned = true
    try {
      registry.dispose()
    } catch {
      // ignore
    }
    try {
      await storage.closeScope(epochCtrl.current + 1)
    } catch {
      // ignore
    }
    await Promise.all(accounts.map((acc) => deleteWebDatabasesForScope(fixtureDeploymentKey, acc, options.indexedDB)))
  }

  let succeeded = false
  let objectUrlCountBefore = 0
  let objectUrlCountAfter = 0
  let postRevokeFetchRejected = false
  let staleEpochRejected = false
  let lruEvictedCount = 0
  let historyMessageCount = 0
  let isolationVerified = false
  let idbCountDuring: number | null = null

  try {
    const epochA = epochCtrl.bump('diag_a')
    await storage.openScope({
      deploymentKey: fixtureDeploymentKey,
      accountId: accountA,
      sessionEpoch: epochA
    })
    await storage.setMeta('diag_owner', 'alice', epochA)
    await storage.upsertMessages(
      [
        {
          roomId: 'r_diag',
          messageId: 'm_1',
          seq: '1',
          senderId: accountA,
          senderType: 'HUMAN',
          kind: 'TEXT',
          bodyJson: JSON.stringify({ text: 'keep history on LRU' }),
          mentionsJson: null,
          inReplyTo: null,
          clientMessageId: null,
          committedAt: new Date().toISOString()
        }
      ],
      epochA
    )

    const blobA = new Blob([new Uint8Array(400)], { type: 'application/octet-stream' })
    const urlA = registry.create(blobA, epochA)
    objectUrlCountBefore = registry.size()

    await storage.putBlob(
      { attachmentId: 'att_1', roomId: 'r_diag', contentType: 'application/octet-stream', byteSize: 400, blob: blobA },
      epochA
    )
    await storage.putBlob(
      { attachmentId: 'att_2', roomId: 'r_diag', contentType: 'application/octet-stream', byteSize: 400, blob: blobA },
      epochA
    )
    const lruRes = await storage.putBlob(
      { attachmentId: 'att_3', roomId: 'r_diag', contentType: 'application/octet-stream', byteSize: 400, blob: blobA },
      epochA
    )

    if (options.forceErrorAfterWrite) {
      throw new Error('FORCED_H5_DIAG_ERROR')
    }

    const msgsAfterLru = await storage.listRoomMessages({ roomId: 'r_diag', limit: 10 }, epochA)
    lruEvictedCount = lruRes.evictedIds.length
    historyMessageCount = msgsAfterLru.length
    if (lruEvictedCount === 0 || historyMessageCount !== 1) {
      throw new Error(`H5 LRU assertion failed: evictedCount=${lruEvictedCount}, historyCount=${historyMessageCount}`)
    }
    emitLog(`H5 LRU evictedCount=${lruEvictedCount}, historyMessageCount=${historyMessageCount} (intact)`)

    // 切号同步撤销 ObjectURL，并在 revoke 后真实执行 fetch(urlA) 断言读取失败（日志不打印原始 blob: URL）
    const epochB = epochCtrl.bump('diag_b')
    objectUrlCountAfter = registry.size()
    if (registry.has(urlA) || objectUrlCountAfter !== 0) {
      throw new Error(`ObjectURL revoke count mismatch: ${objectUrlCountBefore} -> ${objectUrlCountAfter}`)
    }
    try {
      const resp = await fetchFn(urlA)
      if (!resp.ok) {
        postRevokeFetchRejected = true
      }
    } catch {
      postRevokeFetchRejected = true
    }
    if (!postRevokeFetchRejected) {
      throw new Error('Revoked ObjectURL was still fetchable')
    }
    emitLog(
      `ObjectURL count ${objectUrlCountBefore} -> ${objectUrlCountAfter}, postRevokeFetchRejected=${String(postRevokeFetchRejected)}`
    )

    // 验证旧 epoch A 写入被 SESSION_EPOCH_STALE 拒绝
    try {
      await storage.setMeta('poison', 'bad', epochA)
    } catch (error) {
      if (error instanceof SessionEpochStaleError) {
        staleEpochRejected = true
      }
    }
    if (!staleEpochRejected) {
      throw new Error('H5 stale epoch write was not rejected')
    }
    emitLog('H5 stale epoch write rejected (code=SESSION_EPOCH_STALE)')

    // 切入夹具 B 验证隔离
    await storage.openScope({
      deploymentKey: fixtureDeploymentKey,
      accountId: accountB,
      sessionEpoch: epochB
    })
    const seenInB = await storage.getMeta('diag_owner', epochB)
    if (seenInB !== null) {
      throw new Error('H5 account B observed account A fixture data')
    }

    idbCountDuring = await countIndexedDatabases(options.indexedDB)

    // 切回夹具 A 验证无损恢复
    const epochA2 = epochCtrl.bump('diag_a2')
    await storage.openScope({
      deploymentKey: fixtureDeploymentKey,
      accountId: accountA,
      sessionEpoch: epochA2
    })
    const restoredA = await storage.getMeta('diag_owner', epochA2)
    isolationVerified = seenInB === null && restoredA === 'alice'
    if (!isolationVerified) {
      throw new Error('H5 account A fixture restore verification failed')
    }
    emitLog('H5 fixture A -> B -> A isolationVerified=true (zero global session impact)')

    await storage.closeScope(epochA2)
    succeeded = true
  } finally {
    // 无论成功还是失败，均自动关闭并删除本次 runId 的 4 个专用夹具库并撤销全部夹具 ObjectURL
    await cleanup()
  }

  const idbCountAfter = await countIndexedDatabases(options.indexedDB)
  const fixtureCleaned =
    idbCountBefore !== null && idbCountAfter !== null ? idbCountAfter === idbCountBefore : succeeded
  if (idbCountBefore !== null && idbCountDuring !== null && idbCountAfter !== null) {
    emitLog(
      `H5 fixture cleanup: idbCount ${idbCountBefore} -> ${idbCountDuring} -> ${idbCountAfter}, fixtureCleaned=${String(fixtureCleaned)}`
    )
    if (!fixtureCleaned) {
      throw new Error(
        `H5 fixture cleanup count mismatch: before=${idbCountBefore}, during=${idbCountDuring}, after=${idbCountAfter}`
      )
    }
  } else {
    emitLog(`H5 fixture cleanup: fixtureCleaned=${String(fixtureCleaned)}`)
  }

  return {
    runId,
    fixtureDeploymentKey,
    accounts,
    objectUrlCountBefore,
    objectUrlCountAfter,
    postRevokeFetchRejected,
    staleEpochRejected,
    lruEvictedCount,
    historyMessageCount,
    isolationVerified,
    idbCountBefore,
    idbCountDuring,
    idbCountAfter,
    fixtureCleaned,
    logs,
    cleanup
  }
}
