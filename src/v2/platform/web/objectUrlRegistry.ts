import type { ObjectUrlRegistry } from '@/v2/platform/contracts/file'
import type { SessionEpochController } from '@/v2/platform/sessionEpoch'

export interface ObjectUrlApi {
  createObjectURL(blob: Blob): string
  revokeObjectURL(url: string): void
}

export interface CreateObjectUrlRegistryOptions {
  sessionEpoch: SessionEpochController
  urlApi?: ObjectUrlApi
  attachBeforeUnload?: boolean
}

export interface ManagedObjectUrlRegistry extends ObjectUrlRegistry {
  has(url: string): boolean
  dispose(): void
}

/**
 * H5 受管 ObjectURL 注册表：
 * - 所有 blob: URL 严格绑定当前 sessionEpoch，过期 epoch 拒绝创建；
 * - 切号/登出（sessionEpoch.onChange）与页面卸载（beforeunload）统一全部 revoke，
 *   杜绝账号 B 访问到账号 A 残留的 blob: 引用（T01 隔离）。
 */
export function createObjectUrlRegistry(options: CreateObjectUrlRegistryOptions): ManagedObjectUrlRegistry {
  const urlApi: ObjectUrlApi = options.urlApi ?? {
    createObjectURL: (blob: Blob) => URL.createObjectURL(blob),
    revokeObjectURL: (url: string) => URL.revokeObjectURL(url)
  }

  const activeUrls = new Map<string, number>()

  const revokeAll = () => {
    for (const url of activeUrls.keys()) {
      try {
        urlApi.revokeObjectURL(url)
      } catch {
        // 忽略重复撤销错误
      }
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
    create(blob: Blob, capturedEpoch: number): string {
      options.sessionEpoch.assertCurrent(capturedEpoch, 'objectUrlRegistry.create')
      const url = urlApi.createObjectURL(blob)
      activeUrls.set(url, capturedEpoch)
      return url
    },

    revoke(url: string): void {
      if (!activeUrls.has(url)) return
      activeUrls.delete(url)
      try {
        urlApi.revokeObjectURL(url)
      } catch {
        // ignore
      }
    },

    revokeAll,

    size(): number {
      return activeUrls.size
    },

    has(url: string): boolean {
      return activeUrls.has(url)
    },

    dispose(): void {
      revokeAll()
      unsubEpoch()
      if (shouldAttachUnload) {
        window.removeEventListener('beforeunload', onBeforeUnload)
      }
    }
  }
}
