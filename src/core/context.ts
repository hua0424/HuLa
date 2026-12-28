import { createV2ApiClient, type V2ApiClient } from '@/core/api'
import { type M1EvidenceRecorder, sharedM1EvidenceRecorder } from '@/core/m1Evidence'
import { clearStoreEventsForTest } from '@/core/stores/storeEvents'
import { getPlatform, type PlatformContainer } from '@/platform'

export interface V2CoreContext {
  platform: PlatformContainer
  api: V2ApiClient
  evidence: M1EvidenceRecorder
}

let activeContext: V2CoreContext | null = null
const epochResetHandlers = new Set<() => void>()

export function registerV2EpochResetHandler(handler: () => void): () => void {
  epochResetHandlers.add(handler)
  return () => {
    epochResetHandlers.delete(handler)
  }
}

export function runV2EpochResetHandlersSync(): void {
  for (const handler of epochResetHandlers) {
    try {
      handler()
    } catch {
      // ignore individual handler reset errors so all stores clear atomically
    }
  }
}

export function bindV2CoreContext(
  platform: PlatformContainer,
  evidence: M1EvidenceRecorder = sharedM1EvidenceRecorder
): V2CoreContext {
  activeContext = {
    platform,
    api: createV2ApiClient({ http: platform.http, evidence }),
    evidence
  }
  return activeContext
}

export function getV2CoreContext(): V2CoreContext {
  if (!activeContext) {
    return bindV2CoreContext(getPlatform(), sharedM1EvidenceRecorder)
  }
  return activeContext
}

export function resetV2CoreContextForTest(): void {
  activeContext = null
  epochResetHandlers.clear()
  clearStoreEventsForTest()
}
