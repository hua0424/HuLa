import { buildAccountScopeSegment, normalizeDeploymentKey } from '@/config/deployment'
import { SessionEpochStaleError } from '@/platform/contracts/http'
import type {
  ListRoomMessagesParams,
  LocalAttachmentRecord,
  LocalContactRecord,
  LocalMessageRecord,
  LocalOutboxRecord,
  LocalReadPositionRecord,
  LocalRoomRecord,
  StoragePort,
  StorageScope
} from '@/platform/contracts/storage'
import type { SessionEpochController } from '@/platform/sessionEpoch'

export const DEFAULT_MAX_BLOB_CACHE_BYTES = 150 * 1024 * 1024
export const MIN_BLOB_CACHE_BYTES = 20 * 1024 * 1024

export interface CachedBlobRecord {
  attachmentId: string
  roomId: string
  contentType: string
  byteSize: number
  blob: Blob
  lastAccessedAt: number
  cachedAt: number
}

export interface WebStoragePort extends StoragePort {
  getBlob(attachmentId: string, epoch: number): Promise<CachedBlobRecord | null>
  putBlob(
    record: Omit<CachedBlobRecord, 'lastAccessedAt' | 'cachedAt'>,
    epoch: number
  ): Promise<{ cached: boolean; evictedIds: string[] }>
  deleteBlob(attachmentId: string, epoch: number): Promise<boolean>
  getBlobStats(epoch: number): Promise<{ totalBytes: number; itemCount: number; budgetBytes: number }>
  getActiveDbNames(): { historyDbName: string; blobsDbName: string } | null
  onQuotaWarning(listener: (message: string) => void): () => void
}

export interface CreateWebStoragePortOptions {
  sessionEpoch: SessionEpochController
  indexedDB?: IDBFactory
  maxBlobCacheBytes?: number
  estimateStorage?: () => Promise<{ quota?: number; usage?: number }>
}

interface StoredMessageRow extends LocalMessageRecord {
  seqPad: string
}

interface StoredRoomRow extends LocalRoomRecord {
  pinnedNum: number
}

interface BlobStatsRow {
  id: 'stats'
  totalBytes: number
  itemCount: number
}

export function padSeqForIdb(seq: string): string {
  const trimmed = seq.trim()
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid numeric seq: ${seq}`)
  }
  return trimmed.padStart(20, '0')
}

export function getWebDatabaseNames(
  deploymentKey: string,
  accountId: string
): {
  historyDbName: string
  blobsDbName: string
} {
  const segment = buildAccountScopeSegment(normalizeDeploymentKey(deploymentKey), accountId)
  return {
    historyDbName: `aichat_v2_${segment}_history`,
    blobsDbName: `aichat_v2_${segment}_blobs`
  }
}

function deleteSingleDatabase(idb: IDBFactory, name: string): Promise<void> {
  return new Promise((resolve) => {
    try {
      const req = idb.deleteDatabase(name)
      req.onsuccess = () => resolve()
      req.onerror = () => resolve()
      req.onblocked = () => resolve()
    } catch {
      resolve()
    }
  })
}

export async function deleteWebDatabasesForScope(
  deploymentKey: string,
  accountId: string,
  idbFactory?: IDBFactory
): Promise<void> {
  const factory = idbFactory ?? (typeof indexedDB !== 'undefined' ? indexedDB : undefined)
  if (!factory || typeof factory.deleteDatabase !== 'function') {
    return
  }
  const { historyDbName, blobsDbName } = getWebDatabaseNames(deploymentKey, accountId)
  await Promise.all([deleteSingleDatabase(factory, historyDbName), deleteSingleDatabase(factory, blobsDbName)])
}

function idbRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'))
  })
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'))
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'))
  })
}

function makeKeyRangeBound(lower: unknown, upper: unknown, lowerOpen = false, upperOpen = false): IDBKeyRange {
  if (typeof globalThis.IDBKeyRange !== 'undefined' && typeof globalThis.IDBKeyRange.bound === 'function') {
    return globalThis.IDBKeyRange.bound(lower, upper, lowerOpen, upperOpen)
  }
  return { lower, upper, lowerOpen, upperOpen } as unknown as IDBKeyRange
}

function makeKeyRangeOnly(value: unknown): IDBKeyRange {
  if (typeof globalThis.IDBKeyRange !== 'undefined' && typeof globalThis.IDBKeyRange.only === 'function') {
    return globalThis.IDBKeyRange.only(value)
  }
  return { lower: value, upper: value, lowerOpen: false, upperOpen: false } as unknown as IDBKeyRange
}

function walkCursor<T>(
  req: IDBRequest<IDBCursorWithValue | null>,
  onEntry: (cursor: IDBCursorWithValue, value: T) => boolean | void
): Promise<void> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => {
      const cursor = req.result
      if (!cursor) {
        resolve()
        return
      }
      try {
        const shouldContinue = onEntry(cursor, cursor.value as T)
        if (shouldContinue === false) {
          resolve()
          return
        }
        cursor.continue()
      } catch (err) {
        reject(err)
      }
    }
    req.onerror = () => reject(req.error ?? new Error('IndexedDB cursor failed'))
  })
}

function openHistoryDb(idb: IDBFactory, name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = idb.open(name, 1)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains('scope_meta')) {
        db.createObjectStore('scope_meta', { keyPath: 'id' })
      }
      if (!db.objectStoreNames.contains('rooms')) {
        const rooms = db.createObjectStore('rooms', { keyPath: 'roomId' })
        rooms.createIndex('by_sort', ['pinnedNum', 'updatedAt', 'roomId'])
      }
      if (!db.objectStoreNames.contains('messages')) {
        const msgs = db.createObjectStore('messages', { keyPath: ['roomId', 'messageId'] })
        msgs.createIndex('by_room_seq', ['roomId', 'seqPad'])
        msgs.createIndex('by_client_id', ['roomId', 'clientMessageId'])
      }
      if (!db.objectStoreNames.contains('outbox')) {
        const outbox = db.createObjectStore('outbox', { keyPath: 'clientMessageId' })
        outbox.createIndex('by_room', 'roomId')
      }
      if (!db.objectStoreNames.contains('contacts')) {
        db.createObjectStore('contacts', { keyPath: 'userId' })
      }
      if (!db.objectStoreNames.contains('read_positions')) {
        db.createObjectStore('read_positions', { keyPath: 'roomId' })
      }
      if (!db.objectStoreNames.contains('attachment_meta')) {
        const att = db.createObjectStore('attachment_meta', { keyPath: 'attachmentId' })
        att.createIndex('by_room', 'roomId')
      }
      if (!db.objectStoreNames.contains('kv_meta')) {
        db.createObjectStore('kv_meta', { keyPath: 'key' })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error(`Failed to open history IDB ${name}`))
  })
}

function openBlobsDb(idb: IDBFactory, name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = idb.open(name, 1)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains('blobs')) {
        const blobs = db.createObjectStore('blobs', { keyPath: 'attachmentId' })
        blobs.createIndex('by_last_accessed', 'lastAccessedAt')
        blobs.createIndex('by_room', 'roomId')
      }
      if (!db.objectStoreNames.contains('blob_stats')) {
        db.createObjectStore('blob_stats', { keyPath: 'id' })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error(`Failed to open blobs IDB ${name}`))
  })
}

function isQuotaExceededError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const name = (error as { name?: string }).name
  return name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED'
}

/**
 * H5 双库 IndexedDB 存储实现：
 * - 库 1 `*_history`：文本消息、房间、待发队列、联系人、已读游标与元数据（永不自动 LRU 淘汰）
 * - 库 2 `*_blobs`：附件二进制 Blob 缓存（按软上限与 `by_last_accessed` LRU 淘汰，绝不影响 `*_history`）
 */
export function createWebStoragePort(options: CreateWebStoragePortOptions): WebStoragePort {
  const idbFactory = options.indexedDB ?? (typeof indexedDB !== 'undefined' ? indexedDB : undefined)
  const hardCap = options.maxBlobCacheBytes ?? DEFAULT_MAX_BLOB_CACHE_BYTES
  const quotaWarningListeners = new Set<(message: string) => void>()

  let historyDb: IDBDatabase | null = null
  let blobsDb: IDBDatabase | null = null
  let activeEpoch: number | null = null
  let activeDbNames: { historyDbName: string; blobsDbName: string } | null = null
  // 读命中仅在内存记录最新访问时间戳（零读盘写放大），仅在超预算触发 LRU 淘汰前就地回写刷新；
  // 切号时替换为全新 Map 实例，隔离旧 epoch 在途异步操作（T01）
  let pendingAccessTouches = new Map<string, number>()

  const emitQuotaWarning = (msg: string) => {
    for (const listener of quotaWarningListeners) {
      listener(msg)
    }
  }

  const computeBlobBudgetBytes = async (): Promise<number> => {
    const estimator =
      options.estimateStorage ??
      (typeof navigator !== 'undefined' && navigator.storage?.estimate ? () => navigator.storage.estimate() : undefined)
    if (!estimator) {
      return hardCap
    }
    try {
      const est = await estimator()
      if (typeof est.quota === 'number' && typeof est.usage === 'number' && est.quota > est.usage) {
        const available25 = Math.floor((est.quota - est.usage) * 0.25)
        const floor = Math.min(MIN_BLOB_CACHE_BYTES, hardCap)
        return Math.max(floor, Math.min(hardCap, available25))
      }
    } catch {
      // 忽略 estimate 失败，回退默认软上限
    }
    return hardCap
  }

  const closeCurrentDbs = () => {
    pendingAccessTouches = new Map()
    if (historyDb) {
      historyDb.onversionchange = null
      historyDb.close()
      historyDb = null
    }
    if (blobsDb) {
      blobsDb.onversionchange = null
      blobsDb.close()
      blobsDb = null
    }
    activeEpoch = null
    activeDbNames = null
  }

  // 切号/登出与页面卸载瞬间同步清空待刷时间戳并关闭双库句柄（T01 同步清理，无异步竞态）
  options.sessionEpoch.onChange(() => {
    closeCurrentDbs()
  })
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('beforeunload', closeCurrentDbs)
  }

  const assertStillCurrent = (epoch: number, context: string) => {
    options.sessionEpoch.assertCurrent(epoch, context)
    if (activeEpoch !== epoch) {
      throw new SessionEpochStaleError(epoch, options.sessionEpoch.current, context)
    }
  }

  const requireDbs = (epoch: number): { history: IDBDatabase; blobs: IDBDatabase; touches: Map<string, number> } => {
    options.sessionEpoch.assertCurrent(epoch, 'webStorage')
    if (!historyDb || !blobsDb || activeEpoch !== epoch) {
      throw new SessionEpochStaleError(epoch, options.sessionEpoch.current, 'webStorage_scope_closed')
    }
    return { history: historyDb, blobs: blobsDb, touches: pendingAccessTouches }
  }

  const computeStatsViaCursor = async (blobStore: IDBObjectStore): Promise<BlobStatsRow> => {
    let totalBytes = 0
    let itemCount = 0
    await walkCursor<CachedBlobRecord>(blobStore.openCursor(), (_cursor, item) => {
      totalBytes += item.byteSize
      itemCount += 1
    })
    return { id: 'stats', totalBytes, itemCount }
  }

  const readBlobStatsInternal = async (blobs: IDBDatabase): Promise<BlobStatsRow> => {
    const tx = blobs.transaction(['blob_stats', 'blobs'], 'readonly')
    const stats = (await idbRequest(tx.objectStore('blob_stats').get('stats'))) as BlobStatsRow | undefined
    if (stats) {
      return stats
    }
    return await computeStatsViaCursor(tx.objectStore('blobs'))
  }

  const markAttachmentsEvictedInHistory = async (history: IDBDatabase, evictedIds: string[]) => {
    if (evictedIds.length === 0) return
    const tx = history.transaction('attachment_meta', 'readwrite')
    const store = tx.objectStore('attachment_meta')
    for (const id of evictedIds) {
      const existing = (await idbRequest(store.get(id))) as LocalAttachmentRecord | undefined
      if (existing) {
        existing.cachedLocally = false
        store.put(existing)
      }
    }
    await txDone(tx)
  }

  return {
    async openScope(scope: StorageScope): Promise<void> {
      options.sessionEpoch.assertCurrent(scope.sessionEpoch, 'webStorage.openScope')
      if (!idbFactory) {
        throw new Error('当前环境不支持 IndexedDB')
      }

      closeCurrentDbs()
      const normalizedDeployment = normalizeDeploymentKey(scope.deploymentKey)
      const names = getWebDatabaseNames(normalizedDeployment, scope.accountId)

      const nextHistory = await openHistoryDb(idbFactory, names.historyDbName)
      const nextBlobs = await openBlobsDb(idbFactory, names.blobsDbName)

      // 校验 scope_meta 归属，防极端哈希碰撞串号
      const checkTx = nextHistory.transaction('scope_meta', 'readwrite')
      const scopeStore = checkTx.objectStore('scope_meta')
      const existing = (await idbRequest(scopeStore.get('scope'))) as
        | { id: string; deploymentKey: string; accountId: string; createdAt: string }
        | undefined

      if (existing) {
        if (existing.deploymentKey !== normalizedDeployment || existing.accountId !== scope.accountId) {
          nextHistory.close()
          nextBlobs.close()
          throw new Error(
            `SCOPE_COLLISION: IDB ${names.historyDbName} belongs to (${existing.deploymentKey}, ${existing.accountId})`
          )
        }
      } else {
        scopeStore.put({
          id: 'scope',
          deploymentKey: normalizedDeployment,
          accountId: scope.accountId,
          createdAt: new Date().toISOString()
        })
      }
      await txDone(checkTx)

      if (!options.sessionEpoch.isCurrent(scope.sessionEpoch)) {
        nextHistory.close()
        nextBlobs.close()
        throw new SessionEpochStaleError(scope.sessionEpoch, options.sessionEpoch.current, 'webStorage.openScope.after')
      }

      nextHistory.onversionchange = () => closeCurrentDbs()
      nextBlobs.onversionchange = () => closeCurrentDbs()

      historyDb = nextHistory
      blobsDb = nextBlobs
      activeEpoch = scope.sessionEpoch
      activeDbNames = names

      if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
        void navigator.storage.persist().catch(() => {})
      }
    },

    async closeScope(sessionEpoch: number): Promise<void> {
      if (activeEpoch === null || sessionEpoch >= activeEpoch) {
        closeCurrentDbs()
      }
    },

    async upsertRooms(rooms: LocalRoomRecord[], epoch: number): Promise<void> {
      const { history } = requireDbs(epoch)
      if (rooms.length === 0) return
      const tx = history.transaction('rooms', 'readwrite')
      const store = tx.objectStore('rooms')
      for (const room of rooms) {
        const row: StoredRoomRow = { ...room, pinnedNum: room.pinned ? 1 : 0 }
        store.put(row)
      }
      await txDone(tx)
      assertStillCurrent(epoch, 'webStorage.upsertRooms.after')
    },

    async listRooms(epoch: number): Promise<LocalRoomRecord[]> {
      const { history } = requireDbs(epoch)
      const tx = history.transaction('rooms', 'readonly')
      const rows = (await idbRequest(tx.objectStore('rooms').getAll())) as StoredRoomRow[]
      assertStillCurrent(epoch, 'webStorage.listRooms.after')
      return rows
        .map(({ pinnedNum: _unused, ...room }) => room)
        .sort((a, b) => {
          if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
          if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt ? -1 : 1
          if (a.roomId === b.roomId) return 0
          return a.roomId < b.roomId ? -1 : 1
        })
    },

    async deleteRoom(roomId: string, epoch: number): Promise<void> {
      const { history, blobs, touches } = requireDbs(epoch)
      const historyTx = history.transaction(
        ['rooms', 'messages', 'read_positions', 'outbox', 'attachment_meta'],
        'readwrite'
      )
      historyTx.objectStore('rooms').delete(roomId)
      historyTx.objectStore('read_positions').delete(roomId)
      const msgRange = makeKeyRangeBound([roomId, ''], [roomId, '\uffff'], false, false)
      const roomOnlyRange = makeKeyRangeOnly(roomId)
      await Promise.all([
        walkCursor<StoredMessageRow>(
          historyTx.objectStore('messages').index('by_room_seq').openCursor(msgRange, 'next'),
          (cursor) => {
            cursor.delete()
          }
        ),
        walkCursor<LocalOutboxRecord>(
          historyTx.objectStore('outbox').index('by_room').openCursor(roomOnlyRange, 'next'),
          (cursor) => {
            cursor.delete()
          }
        ),
        walkCursor<LocalAttachmentRecord>(
          historyTx.objectStore('attachment_meta').index('by_room').openCursor(roomOnlyRange, 'next'),
          (cursor) => {
            cursor.delete()
          }
        )
      ])
      await txDone(historyTx)
      assertStillCurrent(epoch, 'webStorage.deleteRoom.afterHistory')

      const blobsTx = blobs.transaction(['blobs', 'blob_stats'], 'readwrite')
      const blobStore = blobsTx.objectStore('blobs')
      const statsStore = blobsTx.objectStore('blob_stats')
      let deletedBytes = 0
      let deletedCount = 0
      const deletedBlobIds: string[] = []
      await walkCursor<CachedBlobRecord>(
        blobStore.index('by_room').openCursor(roomOnlyRange, 'next'),
        (cursor, item) => {
          cursor.delete()
          deletedBlobIds.push(item.attachmentId)
          deletedBytes += item.byteSize
          deletedCount += 1
        }
      )
      const existingStats = (await idbRequest(statsStore.get('stats'))) as BlobStatsRow | undefined
      if (existingStats) {
        statsStore.put({
          id: 'stats',
          totalBytes: Math.max(0, existingStats.totalBytes - deletedBytes),
          itemCount: Math.max(0, existingStats.itemCount - deletedCount)
        })
      } else if (deletedCount > 0) {
        const recalculated = await computeStatsViaCursor(blobStore)
        statsStore.put(recalculated)
      }
      await txDone(blobsTx)
      assertStillCurrent(epoch, 'webStorage.deleteRoom.after')
      for (const blobId of deletedBlobIds) {
        touches.delete(blobId)
      }
    },

    async upsertMessages(messages: LocalMessageRecord[], epoch: number): Promise<void> {
      const { history } = requireDbs(epoch)
      if (messages.length === 0) return
      const tx = history.transaction('messages', 'readwrite')
      const store = tx.objectStore('messages')
      for (const msg of messages) {
        const row: StoredMessageRow = {
          ...msg,
          seqPad: padSeqForIdb(msg.seq)
        }
        store.put(row)
      }
      await txDone(tx)
      assertStillCurrent(epoch, 'webStorage.upsertMessages.after')
    },

    async listRoomMessages(params: ListRoomMessagesParams, epoch: number): Promise<LocalMessageRecord[]> {
      const { history } = requireDbs(epoch)
      if (params.limit <= 0) return []
      const tx = history.transaction('messages', 'readonly')
      const idx = tx.objectStore('messages').index('by_room_seq')
      const beforePad = params.beforeSeq ? padSeqForIdb(params.beforeSeq) : null
      const range = makeKeyRangeBound(
        [params.roomId, ''],
        beforePad !== null ? [params.roomId, beforePad] : [params.roomId, '\uffff'],
        false,
        beforePad !== null
      )
      const collected: LocalMessageRecord[] = []
      await walkCursor<StoredMessageRow>(idx.openCursor(range, 'prev'), (_cursor, row) => {
        const { seqPad: _unused, ...msg } = row
        collected.push(msg)
        return collected.length < params.limit
      })
      assertStillCurrent(epoch, 'webStorage.listRoomMessages.after')
      collected.reverse()
      return collected
    },

    async deleteRoomMessagesUpToSeq(roomId: string, maxSeqInclusive: string, epoch: number): Promise<void> {
      const { history } = requireDbs(epoch)
      const maxPad = padSeqForIdb(maxSeqInclusive)
      const tx = history.transaction('messages', 'readwrite')
      const idx = tx.objectStore('messages').index('by_room_seq')
      const range = makeKeyRangeBound([roomId, ''], [roomId, maxPad], false, false)
      await walkCursor<StoredMessageRow>(idx.openCursor(range, 'next'), (cursor) => {
        cursor.delete()
      })
      await txDone(tx)
      assertStillCurrent(epoch, 'webStorage.deleteRoomMessagesUpToSeq.after')
    },

    async putOutboxItem(item: LocalOutboxRecord, epoch: number): Promise<void> {
      const { history } = requireDbs(epoch)
      const tx = history.transaction('outbox', 'readwrite')
      tx.objectStore('outbox').put({ ...item })
      await txDone(tx)
      assertStillCurrent(epoch, 'webStorage.putOutboxItem.after')
    },

    async removeOutboxItem(clientMessageId: string, epoch: number): Promise<void> {
      const { history } = requireDbs(epoch)
      const tx = history.transaction('outbox', 'readwrite')
      tx.objectStore('outbox').delete(clientMessageId)
      await txDone(tx)
      assertStillCurrent(epoch, 'webStorage.removeOutboxItem.after')
    },

    async listOutboxItems(roomId: string | undefined, epoch: number): Promise<LocalOutboxRecord[]> {
      const { history } = requireDbs(epoch)
      const tx = history.transaction('outbox', 'readonly')
      const store = tx.objectStore('outbox')
      const items: LocalOutboxRecord[] = []
      const cursorReq = roomId
        ? store.index('by_room').openCursor(makeKeyRangeOnly(roomId), 'next')
        : store.openCursor(null, 'next')
      await walkCursor<LocalOutboxRecord>(cursorReq, (_cursor, row) => {
        items.push(row)
      })
      assertStillCurrent(epoch, 'webStorage.listOutboxItems.after')
      return items.sort((a, b) => a.createdAt - b.createdAt)
    },

    async upsertContacts(contacts: LocalContactRecord[], epoch: number): Promise<void> {
      const { history } = requireDbs(epoch)
      if (contacts.length === 0) return
      const tx = history.transaction('contacts', 'readwrite')
      const store = tx.objectStore('contacts')
      for (const c of contacts) {
        store.put({ ...c })
      }
      await txDone(tx)
      assertStillCurrent(epoch, 'webStorage.upsertContacts.after')
    },

    async listContacts(epoch: number): Promise<LocalContactRecord[]> {
      const { history } = requireDbs(epoch)
      const tx = history.transaction('contacts', 'readonly')
      const all = (await idbRequest(tx.objectStore('contacts').getAll())) as LocalContactRecord[]
      assertStillCurrent(epoch, 'webStorage.listContacts.after')
      return all.sort((a, b) => a.username.localeCompare(b.username))
    },

    async deleteContact(userId: string, epoch: number): Promise<void> {
      const { history } = requireDbs(epoch)
      const tx = history.transaction('contacts', 'readwrite')
      tx.objectStore('contacts').delete(userId)
      await txDone(tx)
      assertStillCurrent(epoch, 'webStorage.deleteContact.after')
    },

    async replaceContacts(contacts: LocalContactRecord[], epoch: number): Promise<void> {
      const { history } = requireDbs(epoch)
      const tx = history.transaction('contacts', 'readwrite')
      const store = tx.objectStore('contacts')
      store.clear()
      for (const c of contacts) {
        store.put({ ...c })
      }
      await txDone(tx)
      assertStillCurrent(epoch, 'webStorage.replaceContacts.after')
    },

    async upsertReadPosition(roomId: string, readSeq: string, memberEpoch: string, epoch: number): Promise<void> {
      const { history } = requireDbs(epoch)
      const nextRead = BigInt(padSeqForIdb(readSeq))
      const nextMemberEpoch = BigInt(padSeqForIdb(memberEpoch))
      const tx = history.transaction('read_positions', 'readwrite')
      const store = tx.objectStore('read_positions')
      const existing = (await idbRequest(store.get(roomId))) as LocalReadPositionRecord | undefined
      assertStillCurrent(epoch, 'webStorage.upsertReadPosition.afterRead')
      if (existing) {
        const existingMemberEpoch = BigInt(padSeqForIdb(existing.memberEpoch))
        const existingRead = BigInt(padSeqForIdb(existing.readSeq))
        if (
          nextMemberEpoch < existingMemberEpoch ||
          (nextMemberEpoch === existingMemberEpoch && nextRead <= existingRead)
        ) {
          await txDone(tx)
          assertStillCurrent(epoch, 'webStorage.upsertReadPosition.after')
          return
        }
      }
      store.put({ roomId, readSeq: nextRead.toString(), memberEpoch: nextMemberEpoch.toString() })
      await txDone(tx)
      assertStillCurrent(epoch, 'webStorage.upsertReadPosition.after')
    },

    async getReadPosition(roomId: string, epoch: number): Promise<LocalReadPositionRecord | null> {
      const { history } = requireDbs(epoch)
      const tx = history.transaction('read_positions', 'readonly')
      const row = (await idbRequest(tx.objectStore('read_positions').get(roomId))) as
        | LocalReadPositionRecord
        | undefined
      assertStillCurrent(epoch, 'webStorage.getReadPosition.after')
      return row ?? null
    },

    async listReadPositions(epoch: number): Promise<LocalReadPositionRecord[]> {
      const { history } = requireDbs(epoch)
      const tx = history.transaction('read_positions', 'readonly')
      const rows = (await idbRequest(tx.objectStore('read_positions').getAll())) as LocalReadPositionRecord[]
      assertStillCurrent(epoch, 'webStorage.listReadPositions.after')
      return rows
    },

    async upsertAttachmentMeta(meta: LocalAttachmentRecord, epoch: number): Promise<void> {
      const { history } = requireDbs(epoch)
      const tx = history.transaction('attachment_meta', 'readwrite')
      tx.objectStore('attachment_meta').put({ ...meta })
      await txDone(tx)
      assertStillCurrent(epoch, 'webStorage.upsertAttachmentMeta.after')
    },

    async getAttachmentMeta(attachmentId: string, epoch: number): Promise<LocalAttachmentRecord | null> {
      const { history } = requireDbs(epoch)
      const tx = history.transaction('attachment_meta', 'readonly')
      const row = (await idbRequest(tx.objectStore('attachment_meta').get(attachmentId))) as
        | LocalAttachmentRecord
        | undefined
      assertStillCurrent(epoch, 'webStorage.getAttachmentMeta.after')
      return row ?? null
    },

    async getMeta(key: string, epoch: number): Promise<string | null> {
      const { history } = requireDbs(epoch)
      const tx = history.transaction('kv_meta', 'readonly')
      const row = (await idbRequest(tx.objectStore('kv_meta').get(key))) as { key: string; value: string } | undefined
      assertStillCurrent(epoch, 'webStorage.getMeta.after')
      return row?.value ?? null
    },

    async setMeta(key: string, value: string, epoch: number): Promise<void> {
      const { history } = requireDbs(epoch)
      const tx = history.transaction('kv_meta', 'readwrite')
      tx.objectStore('kv_meta').put({ key, value })
      await txDone(tx)
      assertStillCurrent(epoch, 'webStorage.setMeta.after')
    },

    async deleteMeta(key: string, epoch: number): Promise<void> {
      const { history } = requireDbs(epoch)
      const tx = history.transaction('kv_meta', 'readwrite')
      tx.objectStore('kv_meta').delete(key)
      await txDone(tx)
      assertStillCurrent(epoch, 'webStorage.deleteMeta.after')
    },

    // ---------- 双库分离：仅 blobs 库执行 LRU 与配额降级，绝不碰 history 库 ----------

    async getBlob(attachmentId: string, epoch: number): Promise<CachedBlobRecord | null> {
      const { blobs, touches } = requireDbs(epoch)
      const tx = blobs.transaction('blobs', 'readonly')
      const store = tx.objectStore('blobs')
      const found = (await idbRequest(store.get(attachmentId))) as CachedBlobRecord | undefined
      assertStillCurrent(epoch, 'webStorage.getBlob.afterRead')
      if (!found) {
        return null
      }
      const now = Date.now()
      touches.set(attachmentId, now)
      return { ...found, lastAccessedAt: now }
    },

    async putBlob(record, epoch): Promise<{ cached: boolean; evictedIds: string[] }> {
      const { history, blobs, touches } = requireDbs(epoch)
      const budget = await computeBlobBudgetBytes()
      assertStillCurrent(epoch, 'webStorage.putBlob.afterBudget')
      if (record.byteSize > Math.floor(budget * 0.5)) {
        return { cached: false, evictedIds: [] }
      }

      const executePutTransaction = async (forceEvictRatio?: number): Promise<string[]> => {
        assertStillCurrent(epoch, 'webStorage.putBlob.beforeWrite')
        const tx = blobs.transaction(['blobs', 'blob_stats'], 'readwrite')
        const blobStore = tx.objectStore('blobs')
        const statsStore = tx.objectStore('blob_stats')
        const existing = (await idbRequest(blobStore.get(record.attachmentId))) as CachedBlobRecord | undefined
        assertStillCurrent(epoch, 'webStorage.putBlob.inWrite')
        let stats = (await idbRequest(statsStore.get('stats'))) as BlobStatsRow | undefined
        if (!stats) {
          stats = await computeStatsViaCursor(blobStore)
        }

        let totalBytes = stats.totalBytes
        let itemCount = stats.itemCount
        const deltaBytes = Math.max(0, record.byteSize - (existing?.byteSize ?? 0))
        const needsEviction = forceEvictRatio !== undefined || totalBytes + deltaBytes > budget
        const evictedIds: string[] = []
        const flushedTouches: Array<[string, number]> = []

        if (needsEviction) {
          const targetFreeToBytes =
            forceEvictRatio !== undefined ? Math.floor(totalBytes * forceEvictRatio) : Math.max(0, budget - deltaBytes)

          // 超预算真正触发淘汰前，在同一事务内把内存 touches 快照就地回写刷新索引，保持严格 LRU 顺序
          const touchSnapshot = Array.from(touches.entries())
          for (const [touchedId, touchedAt] of touchSnapshot) {
            if (touchedId === record.attachmentId) continue
            const row = (await idbRequest(blobStore.get(touchedId))) as CachedBlobRecord | undefined
            if (row && touchedAt > row.lastAccessedAt) {
              blobStore.put({ ...row, lastAccessedAt: touchedAt })
            }
            flushedTouches.push([touchedId, touchedAt])
          }

          if (totalBytes > targetFreeToBytes) {
            const lruIndex = blobStore.index('by_last_accessed')
            await walkCursor<CachedBlobRecord>(lruIndex.openCursor(null, 'next'), (cursor, candidate) => {
              if (totalBytes <= targetFreeToBytes) {
                return false
              }
              if (candidate.attachmentId === record.attachmentId) {
                return true
              }
              cursor.delete()
              totalBytes = Math.max(0, totalBytes - candidate.byteSize)
              itemCount = Math.max(0, itemCount - 1)
              evictedIds.push(candidate.attachmentId)
              return totalBytes > targetFreeToBytes
            })
          }
        }

        const now = Date.now()
        const nextRow: CachedBlobRecord = {
          ...record,
          lastAccessedAt: now,
          cachedAt: existing?.cachedAt ?? now
        }
        blobStore.put(nextRow)
        const nextTotal = Math.max(0, totalBytes - (existing?.byteSize ?? 0) + record.byteSize)
        const nextCount = itemCount + (existing ? 0 : 1)
        statsStore.put({ id: 'stats', totalBytes: nextTotal, itemCount: nextCount })
        await txDone(tx)
        assertStillCurrent(epoch, 'webStorage.putBlob.afterWrite')

        touches.delete(record.attachmentId)
        for (const [touchedId, touchedAt] of flushedTouches) {
          if (touches.get(touchedId) === touchedAt) {
            touches.delete(touchedId)
          }
        }
        for (const evictedId of evictedIds) {
          touches.delete(evictedId)
        }
        return evictedIds
      }

      const evictedIds: string[] = []
      try {
        const txEvicted = await executePutTransaction()
        evictedIds.push(...txEvicted)
        if (evictedIds.length > 0) {
          await markAttachmentsEvictedInHistory(history, evictedIds)
          assertStillCurrent(epoch, 'webStorage.putBlob.afterHistoryUpdate')
        }
        return { cached: true, evictedIds }
      } catch (error) {
        if (error instanceof SessionEpochStaleError || !options.sessionEpoch.isCurrent(epoch)) {
          throw new SessionEpochStaleError(epoch, options.sessionEpoch.current, 'webStorage.putBlob.stale')
        }
        if (!isQuotaExceededError(error)) {
          throw error
        }
        // 配额满时单事务激进淘汰 blobs 库 50% 旧条目并重试写入，绝不影响 history 文本库
        try {
          const retryEvicted = await executePutTransaction(0.5)
          evictedIds.push(...retryEvicted)
          if (evictedIds.length > 0) {
            await markAttachmentsEvictedInHistory(history, evictedIds)
            assertStillCurrent(epoch, 'webStorage.putBlob.quotaAfterHistoryUpdate')
          }
          return { cached: true, evictedIds }
        } catch (retryErr) {
          if (retryErr instanceof SessionEpochStaleError || !options.sessionEpoch.isCurrent(epoch)) {
            throw new SessionEpochStaleError(epoch, options.sessionEpoch.current, 'webStorage.putBlob.quotaStale')
          }
          if (isQuotaExceededError(retryErr)) {
            emitQuotaWarning('浏览器存储空间不足，已暂停本地附件缓存，文字记录不受影响')
            return { cached: false, evictedIds }
          }
          throw retryErr
        }
      }
    },

    async deleteBlob(attachmentId: string, epoch: number): Promise<boolean> {
      const { history, blobs, touches } = requireDbs(epoch)
      const tx = blobs.transaction(['blobs', 'blob_stats'], 'readwrite')
      const blobStore = tx.objectStore('blobs')
      const statsStore = tx.objectStore('blob_stats')
      const existing = (await idbRequest(blobStore.get(attachmentId))) as CachedBlobRecord | undefined
      assertStillCurrent(epoch, 'webStorage.deleteBlob.afterRead')
      if (!existing) {
        await txDone(tx)
        assertStillCurrent(epoch, 'webStorage.deleteBlob.after')
        return false
      }
      let stats = (await idbRequest(statsStore.get('stats'))) as BlobStatsRow | undefined
      if (!stats) {
        stats = await computeStatsViaCursor(blobStore)
      }
      blobStore.delete(attachmentId)
      statsStore.put({
        id: 'stats',
        totalBytes: Math.max(0, stats.totalBytes - existing.byteSize),
        itemCount: Math.max(0, stats.itemCount - 1)
      })
      await txDone(tx)
      assertStillCurrent(epoch, 'webStorage.deleteBlob.afterDelete')
      touches.delete(attachmentId)
      await markAttachmentsEvictedInHistory(history, [attachmentId])
      assertStillCurrent(epoch, 'webStorage.deleteBlob.after')
      return true
    },

    async getBlobStats(epoch: number) {
      const { blobs } = requireDbs(epoch)
      const [stats, budgetBytes] = await Promise.all([readBlobStatsInternal(blobs), computeBlobBudgetBytes()])
      assertStillCurrent(epoch, 'webStorage.getBlobStats.after')
      return {
        totalBytes: stats.totalBytes,
        itemCount: stats.itemCount,
        budgetBytes
      }
    },

    getActiveDbNames() {
      return activeDbNames ? { ...activeDbNames } : null
    },

    onQuotaWarning(listener): () => void {
      quotaWarningListeners.add(listener)
      return () => {
        quotaWarningListeners.delete(listener)
      }
    }
  }
}
