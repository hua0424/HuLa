import type { ObjectUrlRegistry } from '@/platform/contracts/file'
import type { SessionEpochController } from '@/platform/sessionEpoch'

export const DEFAULT_OBJECT_URL_MAX_ENTRIES = 64

export interface ObjectUrlApi {
  createObjectURL(blob: Blob): string
  revokeObjectURL(url: string): void
}

export interface CreateObjectUrlRegistryOptions {
  sessionEpoch: SessionEpochController
  urlApi?: ObjectUrlApi
  attachBeforeUnload?: boolean
  maxEntries?: number
  onEvict?: (url: string) => void
}

export interface ManagedObjectUrlRegistry extends ObjectUrlRegistry {
  has(url: string): boolean
  onEvict?(listener: (url: string) => void): () => void
  dispose(): void
}

interface ObjectUrlEntry {
  epoch: number
  refCount: number
}

/**
 * H5 受管 ObjectURL 注册表（引用计数租约 + 有界 LRU）：
 * - 所有 blob: URL 严格绑定当前 sessionEpoch，过期 epoch 拒绝创建；
 * - 支持 retain / release 引用计数租约 + 有界 LRU（默认 64）：仅淘汰 refCount === 0 的最久未用条目，
 *   保护当前房已加载预览与 V2ImageLightbox 打开中的图片永不被误杀破图；
 * - 切号/登出（sessionEpoch.onChange）与页面卸载（beforeunload）无视 refCount 立即同步全量 revokeAll()，
 *   杜绝账号 B 访问到账号 A 残留的 blob: 引用（T01 隔离）。
 */
export function createObjectUrlRegistry(options: CreateObjectUrlRegistryOptions): ManagedObjectUrlRegistry {
  const urlApi: ObjectUrlApi = options.urlApi ?? {
    createObjectURL: (blob: Blob) => URL.createObjectURL(blob),
    revokeObjectURL: (url: string) => URL.revokeObjectURL(url)
  }
  const maxEntries = Math.max(1, Math.trunc(options.maxEntries ?? DEFAULT_OBJECT_URL_MAX_ENTRIES))

  // Map 迭代顺序即为 LRU 顺序（头部最久未用，尾部最近使用）
  const activeUrls = new Map<string, ObjectUrlEntry>()
  const evictListeners = new Set<(url: string) => void>()
  if (options.onEvict) {
    evictListeners.add(options.onEvict)
  }

  const safeRevokeUrl = (url: string) => {
    try {
      urlApi.revokeObjectURL(url)
    } catch {
      // 忽略重复撤销错误
    }
  }

  const evictOverflow = (protectedUrl?: string) => {
    while (activeUrls.size > maxEntries) {
      let evictedUrl: string | null = null
      for (const [candidateUrl, entry] of activeUrls.entries()) {
        if (candidateUrl === protectedUrl) continue
        if (entry.refCount === 0) {
          evictedUrl = candidateUrl
          break
        }
      }
      if (!evictedUrl) {
        // 剩余全部条目均持有活跃租约（refCount > 0），严禁误杀
        break
      }
      activeUrls.delete(evictedUrl)
      safeRevokeUrl(evictedUrl)
      for (const listener of evictListeners) {
        listener(evictedUrl)
      }
    }
  }

  const revokeAll = () => {
    for (const url of activeUrls.keys()) {
      safeRevokeUrl(url)
    }
    activeUrls.clear()
  }

  const unsubEpoch = options.sessionEpoch.onChange(() => {
    revokeAll()
  })

  const shouldAttachUnload = options.attachBeforeUnload !== false && typeof window !== 'undefined'
  const onBeforeUnload = () => {
    revokeAll()
  }
  if (shouldAttachUnload) {
    window.addEventListener('beforeunload', onBeforeUnload)
  }

  return {
    create(blob: Blob, capturedEpoch: number, createOptions?: { retain?: boolean }): string {
      options.sessionEpoch.assertCurrent(capturedEpoch, 'objectUrlRegistry.create')
      const url = urlApi.createObjectURL(blob)
      activeUrls.set(url, {
        epoch: capturedEpoch,
        refCount: createOptions?.retain ? 1 : 0
      })
      evictOverflow(url)
      return url
    },

    retain(url: string): boolean {
      const entry = activeUrls.get(url)
      if (!entry) return false
      entry.refCount += 1
      activeUrls.delete(url)
      activeUrls.set(url, entry)
      return true
    },

    release(url: string): number {
      const entry = activeUrls.get(url)
      if (!entry) return 0
      entry.refCount = Math.max(0, entry.refCount - 1)
      evictOverflow()
      return activeUrls.get(url)?.refCount ?? 0
    },

    getRefCount(url: string): number {
      return activeUrls.get(url)?.refCount ?? 0
    },

    revoke(url: string): void {
      if (!activeUrls.has(url)) return
      activeUrls.delete(url)
      safeRevokeUrl(url)
    },

    revokeAll,

    size(): number {
      return activeUrls.size
    },

    has(url: string): boolean {
      return activeUrls.has(url)
    },

    onEvict(listener: (url: string) => void): () => void {
      evictListeners.add(listener)
      return () => {
        evictListeners.delete(listener)
      }
    },

    dispose(): void {
      revokeAll()
      evictListeners.clear()
      unsubEpoch()
      if (shouldAttachUnload) {
        window.removeEventListener('beforeunload', onBeforeUnload)
      }
    }
  }
}
