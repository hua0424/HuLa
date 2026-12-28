import type { ActiveRunSummaryDto, BotTaskViewDto, RoomsChangedReason, ServerMessageDto } from '@/core/types'

export interface StoreEventMap {
  'room:evicted': {
    roomId: string
    epochFence?: { revokedMemberEpoch?: string; nextMemberEpoch?: string }
  }
  'room:latest-messages-loaded': {
    roomId: string
    memberEpoch: string
    messages: ServerMessageDto[]
    activeRuns: ActiveRunSummaryDto[]
    epoch: number
  }
  'message:deliveries': {
    roomId: string
    memberEpoch: string
    messageId: string
    deliveries: BotTaskViewDto[]
    epoch: number
  }
  'contact:block-changed': {
    userId: string
    blocked: boolean
    epoch: number
  }
  'room:members-changed': {
    roomId: string
    reason: RoomsChangedReason
    epoch: number
  }
  'contact:room-invite-accepted': {
    epoch: number
  }
  'contact:remark-updated': {
    peerUserId: string
    remark: string | null
    epoch: number
  }
}

export type StoreEventName = keyof StoreEventMap
export type StoreEventHandler<K extends StoreEventName> = (payload: StoreEventMap[K]) => void | Promise<void>

const listeners = new Map<StoreEventName, Map<string, StoreEventHandler<any>>>()

export function onStoreEvent<K extends StoreEventName>(
  event: K,
  subscriberKey: string,
  handler: StoreEventHandler<K>
): () => void {
  let bucket = listeners.get(event)
  if (!bucket) {
    bucket = new Map()
    listeners.set(event, bucket)
  }
  bucket.set(subscriberKey, handler)
  return () => {
    const current = listeners.get(event)
    if (current?.get(subscriberKey) === handler) {
      current.delete(subscriberKey)
    }
  }
}

export function emitStoreEventSync<K extends StoreEventName>(event: K, payload: StoreEventMap[K]): void {
  const bucket = listeners.get(event)
  if (!bucket || bucket.size === 0) return
  for (const handler of bucket.values()) {
    try {
      void handler(payload)
    } catch {
      // keep remaining subscribers isolated so one failure never blocks peer stores
    }
  }
}

export async function emitStoreEventAsync<K extends StoreEventName>(
  event: K,
  payload: StoreEventMap[K]
): Promise<void> {
  const bucket = listeners.get(event)
  if (!bucket || bucket.size === 0) return
  const tasks: Array<Promise<unknown>> = []
  for (const handler of bucket.values()) {
    try {
      tasks.push(Promise.resolve(handler(payload)))
    } catch (error) {
      tasks.push(Promise.reject(error))
    }
  }
  await Promise.allSettled(tasks)
}

export function clearStoreEventsForTest(): void {
  listeners.clear()
}
