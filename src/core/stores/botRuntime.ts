import { defineStore } from 'pinia'
import { ref } from 'vue'
import { formatBotTerminalTitle, resolveAccountLabel } from '@/core/accountLabel'
import { notifyBotTerminal } from '@/core/botTerminalNotifier'
import { getV2CoreContext, registerV2EpochResetHandler } from '@/core/context'
import { formatBotRefreshError, WORKSPACE_UNAVAILABLE_ERROR_MESSAGE } from '@/core/errorMessages'
import { isDirectScopedRoom, isGroupScopedRoom } from '@/core/roomScope'
import { parseSeqBigInt } from '@/core/seq'
import { useV2BotAdminStore } from '@/core/stores/botAdmin'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2ContactsStore } from '@/core/stores/contacts'
import { onStoreEvent } from '@/core/stores/storeEvents'
import {
  type ActiveRunSummaryDto,
  type BotRunPhase,
  type BotRunRefreshResponseDto,
  type BotTaskState,
  type BotTaskViewDto,
  type CancelBotTaskResponseDto,
  type ChatRunStatusFramePayload,
  type ChatTaskUpdatedFramePayload,
  isBotAccount,
  isBotRunningState,
  isBotTerminalState,
  parseChatRunProgressPayload
} from '@/core/types'
import { SessionEpochStaleError, V2HttpError } from '@/platform/contracts/http'

export { formatBotRefreshError } from '@/core/errorMessages'

export const HANDOVER_UNCONFIRMED_MS = 5_000
export const BOT_STATUS_POLL_INTERVAL_MS = 60_000
export const BOT_STATUS_BATCH_LIMIT = 50

export interface V2BotTaskEntry extends BotTaskViewDto {
  roomId: string
  memberEpoch: string
  firstSeenAtMs: number
  updatedAtMs: number
  localUpdateSeq: number
  refreshing: boolean
  refreshNotice: string | null
  refreshBlocked: boolean
  /** refresh 遇 404 RUN_NOT_FOUND 后定向 status 核验期间临时暂停旧运行态与手动刷新 */
  temporarilyPaused: boolean
  /** 补查/刷新临时失败（网络/5xx/坏包）时标记，保留可重试入口 */
  statusUnconfirmed: boolean
}

/**
 * 群忙碌公开投影：严格不包含 runId 与 deliveryId，防止向非触发人泄露私有任务标识。
 */
export interface V2RoomBusyEntry {
  roomId: string
  messageId: string
  targetBotId: string
  state: 'BUSY'
  version: string
  memberEpoch: string
}

/**
 * 纯内存临时分段进展投影（四不原则：不占 seq、不落盘、不入历史数组、不发 ACK）。
 */
export interface V2RunProgressEntry {
  key: string
  roomId: string
  triggerMessageId: string
  botId: string
  chunkSeq: number
  text: string
  phase?: BotRunPhase
  firstSeenOrder: number
}

const RUN_PHASE_LABELS: Record<BotRunPhase, string> = {
  waiting_model: '等待响应中…',
  thinking: '思考中…',
  responding: '生成中…',
  compacting: '整理上下文中…',
  run_command: '执行命令中…',
  read_file: '读取文件中…',
  edit_file: '编辑文件中…',
  search: '检索代码中…',
  web: '联网搜索中…',
  fetch: '获取网页中…',
  subagent: '调用子任务中…',
  mcp: '调用扩展工具中…',
  wait: '等待中…',
  other: '调用工具中…'
}

export function describeRunPhase(phase?: string | null): string {
  if (!phase) return '生成中…'
  return (RUN_PHASE_LABELS as Record<string, string>)[phase] ?? '生成中…'
}

export interface V2BotTaskDisplayInfo {
  label: string
  tone: 'neutral' | 'info' | 'warning' | 'success' | 'danger'
  detail?: string
}

function makeTaskKey(messageId: string, targetBotId: string): string {
  return `${messageId}::${targetBotId}`
}

function isProgressTerminalState(state: string): boolean {
  return isBotTerminalState(state) || state === 'DONE' || state === 'TIMED_OUT'
}

function nonTerminalStateRank(state: BotTaskState): number {
  switch (state) {
    case 'PENDING_HANDOVER':
      return 1
    case 'QUEUED':
      return 2
    case 'RUNNING':
      return 3
    case 'UNKNOWN_AFTER_RESTART':
      return 3
    default:
      return 0
  }
}

function compareVersionStrings(a: string | undefined, b: string | undefined): number {
  const va = parseSeqBigInt(a || '0')
  const vb = parseSeqBigInt(b || '0')
  if (va < vb) return -1
  if (va > vb) return 1
  return 0
}

function isRoomForbiddenError(error: unknown): boolean {
  return error instanceof V2HttpError && error.status === 404 && error.code === 'ROOM_FORBIDDEN'
}

function isValidMemberEpoch(epoch: string | null | undefined): epoch is string {
  return typeof epoch === 'string' && /^\d+$/.test(epoch.trim()) && parseSeqBigInt(epoch.trim()) > 0n
}

function readStoredRoomRemark(previewJson: string | null | undefined): string | null {
  if (!previewJson) return null
  try {
    const parsed = JSON.parse(previewJson) as { remark?: string | null }
    return typeof parsed.remark === 'string' ? parsed.remark : null
  } catch {
    return null
  }
}

const ISO_TIMESTAMP_PREFIX_RE = /^\d{4}-\d{2}-\d{2}T/

/**
 * 规范化服务端心跳时间：仅接受合法非零 ISO-8601 字符串，将 null/undefined/""/0/"0"/epoch-0 统一归为 null。
 */
export function normalizeHeartbeatTimestamp(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || !ISO_TIMESTAMP_PREFIX_RE.test(trimmed)) return null
  const parsed = Date.parse(trimmed)
  if (!Number.isFinite(parsed) || parsed <= 0) return null
  return trimmed
}

function isValidServerTaskItem(item: unknown): item is BotTaskViewDto {
  if (!item || typeof item !== 'object') return false
  const rec = item as Record<string, unknown>
  return (
    typeof rec.messageId === 'string' &&
    rec.messageId.trim().length > 0 &&
    typeof rec.targetBotId === 'string' &&
    rec.targetBotId.trim().length > 0 &&
    typeof rec.state === 'string' &&
    rec.state.trim().length > 0
  )
}

/**
 * 严格遵循服务端权威字段展示任务状态：
 * - QUEUED / RUNNING 的 180s 无心跳待确认严格采信服务端 `awaitingConfirmation`，
 *   严禁使用端侧 Date.now() / lastHeartbeatAt / handoverDeadline / 首次可见时间做本地超时推断（免疫端侧时钟偏移）；
 * - PENDING_HANDOVER 仅保留 5s 送达未确认 UI 提示，60s 交接超时严格以服务端终态 DELIVERY_EXPIRED 为准。
 */
export function describeBotTaskState(task: V2BotTaskEntry, nowMs: number = Date.now()): V2BotTaskDisplayInfo {
  if (task.temporarilyPaused && !isBotTerminalState(task.state)) {
    return { label: '状态核验中…', tone: 'neutral' }
  }

  switch (task.state) {
    case 'OFFLINE':
      return { label: 'Host 离线（未触发）', tone: 'neutral' }
    case 'ROUTE_UNCERTAIN':
      return { label: '路由不确定（未触发）', tone: 'warning' }
    case 'PENDING_HANDOVER': {
      const elapsed = nowMs - task.firstSeenAtMs
      if (elapsed >= HANDOVER_UNCONFIRMED_MS) {
        return { label: '5s 未确认送达', tone: 'warning' }
      }
      return { label: '交接中…', tone: 'info' }
    }
    case 'DELIVERY_EXPIRED':
      return { label: '60s 交接超时', tone: 'danger' }
    case 'QUEUED':
    case 'RUNNING': {
      if (task.statusUnconfirmed && task.awaitingConfirmation !== true) {
        return { label: '状态暂无法确认', tone: 'warning' }
      }
      if (task.awaitingConfirmation === true) {
        return { label: '180s 无心跳，状态待确认（可刷新）', tone: 'warning' }
      }
      return task.state === 'QUEUED' ? { label: '排队中', tone: 'info' } : { label: '运行中', tone: 'info' }
    }
    case 'UNKNOWN_AFTER_RESTART':
      return { label: '重启待确认（可刷新）', tone: 'warning' }
    case 'COMPLETED':
      return { label: '已完成', tone: 'success' }
    case 'NO_REPLY':
      return { label: '无回复', tone: 'neutral' }
    case 'FAILED': {
      if (task.failureCode === 'WORKSPACE_UNAVAILABLE') {
        const summary = task.failureSummary?.trim()
        return {
          label: '工作目录不可用',
          tone: 'danger',
          detail: summary ? `WORKSPACE_UNAVAILABLE: ${summary}` : WORKSPACE_UNAVAILABLE_ERROR_MESSAGE
        }
      }
      const detail = [task.failureCode, task.failureSummary].filter(Boolean).join(': ')
      return { label: '执行失败', tone: 'danger', ...(detail ? { detail } : {}) }
    }
    case 'CANCELLED':
      return { label: '已取消', tone: 'neutral' }
    case 'REJECTED_PERMISSION':
      return { label: '权限已变更', tone: 'danger' }
    default:
      return { label: task.state, tone: 'neutral' }
  }
}

export const useV2BotRuntimeStore = defineStore('v2-bot-runtime', () => {
  // === 每房间任务状态（触发人私有，按 messageId::targetBotId 索引） ===
  const tasksByRoom = ref<Record<string, Record<string, V2BotTaskEntry>>>({})
  // === 每房间公开忙碌态（绝不含 runId / deliveryId） ===
  const busyByRoom = ref<Record<string, Record<string, V2RoomBusyEntry>>>({})
  // === 每房间纯内存临时分段进展（按 triggerMessageId::botId 索引，绝不落盘） ===
  const runProgressByRoom = ref<Record<string, Record<string, V2RunProgressEntry>>>({})

  let globalTaskUpdateSeq = 0
  let statusRequestSeq = 0
  let progressOrderSeq = 0

  const roomFenceGenByRoom = new Map<string, number>()
  const minAcceptedMemberEpochByRoom = new Map<string, bigint>()
  const doneVersionByRoom = new Map<string, Map<string, bigint>>()
  const lastAppliedStatusSeqByRoom = new Map<string, Map<string, number>>()
  const attemptedReplyBackfillByRoom = new Map<string, Set<string>>()

  // 当前可见房 60s 单飞补查状态
  let pollingRoomId: string | null = null
  let pollingTimer: ReturnType<typeof setInterval> | null = null
  const inFlightPollByRoom = new Map<string, Promise<V2BotTaskEntry[]>>()

  const getRoomFenceGen = (roomId: string): number => roomFenceGenByRoom.get(roomId) ?? 0

  const getCurrentAccountId = (): string | null => {
    return getV2CoreContext().platform.auth.getSession()?.account.id ?? null
  }

  const isMemberEpochAccepted = (roomId: string, memberEpoch: string | undefined): boolean => {
    if (!isValidMemberEpoch(memberEpoch)) return false
    const incoming = parseSeqBigInt(memberEpoch)
    const floor = minAcceptedMemberEpochByRoom.get(roomId)
    if (floor !== undefined && incoming < floor) {
      return false
    }
    const chatStore = useV2ChatStore()
    const currentRoom = chatStore.roomsById[roomId]
    if (currentRoom && isValidMemberEpoch(currentRoom.memberEpoch)) {
      if (incoming < parseSeqBigInt(currentRoom.memberEpoch)) {
        return false
      }
    }
    return true
  }

  const stopRoomTaskPolling = () => {
    if (pollingTimer !== null) {
      clearInterval(pollingTimer)
      pollingTimer = null
    }
    pollingRoomId = null
  }

  const clearRoomState = (
    roomId: string,
    options?: { revokedMemberEpoch?: string; nextMemberEpoch?: string }
  ): void => {
    roomFenceGenByRoom.set(roomId, (roomFenceGenByRoom.get(roomId) ?? 0) + 1)
    inFlightPollByRoom.delete(roomId)
    lastAppliedStatusSeqByRoom.delete(roomId)
    attemptedReplyBackfillByRoom.delete(roomId)
    if (pollingRoomId === roomId) {
      stopRoomTaskPolling()
    }

    if (options?.nextMemberEpoch && isValidMemberEpoch(options.nextMemberEpoch)) {
      const nextFloor = parseSeqBigInt(options.nextMemberEpoch)
      const prevFloor = minAcceptedMemberEpochByRoom.get(roomId) ?? 0n
      if (nextFloor > prevFloor) {
        minAcceptedMemberEpochByRoom.set(roomId, nextFloor)
      }
    } else {
      let maxRevoked =
        options?.revokedMemberEpoch && isValidMemberEpoch(options.revokedMemberEpoch)
          ? parseSeqBigInt(options.revokedMemberEpoch)
          : 0n
      for (const entry of Object.values(tasksByRoom.value[roomId] ?? {})) {
        const ep = parseSeqBigInt(entry.memberEpoch || '0')
        if (ep > maxRevoked) maxRevoked = ep
      }
      for (const entry of Object.values(busyByRoom.value[roomId] ?? {})) {
        const ep = parseSeqBigInt(entry.memberEpoch || '0')
        if (ep > maxRevoked) maxRevoked = ep
      }
      if (maxRevoked > 0n) {
        const nextFloor = maxRevoked + 1n
        const prevFloor = minAcceptedMemberEpochByRoom.get(roomId) ?? 0n
        if (nextFloor > prevFloor) {
          minAcceptedMemberEpochByRoom.set(roomId, nextFloor)
        }
      }
    }

    if (tasksByRoom.value[roomId]) {
      const next = { ...tasksByRoom.value }
      delete next[roomId]
      tasksByRoom.value = next
    }
    if (busyByRoom.value[roomId]) {
      const next = { ...busyByRoom.value }
      delete next[roomId]
      busyByRoom.value = next
    }
    if (runProgressByRoom.value[roomId]) {
      const next = { ...runProgressByRoom.value }
      delete next[roomId]
      runProgressByRoom.value = next
    }
    doneVersionByRoom.delete(roomId)
  }

  const removeBusyEntry = (roomId: string, key: string, doneVersion?: string) => {
    if (doneVersion) {
      let roomDone = doneVersionByRoom.get(roomId)
      if (!roomDone) {
        roomDone = new Map()
        doneVersionByRoom.set(roomId, roomDone)
      }
      const incomingV = parseSeqBigInt(doneVersion)
      const existingV = roomDone.get(key)
      if (existingV === undefined || incomingV > existingV) {
        roomDone.set(key, incomingV)
      }
    }
    const roomBusy = busyByRoom.value[roomId]
    if (!roomBusy || !roomBusy[key]) return
    const nextRoomBusy = { ...roomBusy }
    delete nextRoomBusy[key]
    if (Object.keys(nextRoomBusy).length === 0) {
      const nextAll = { ...busyByRoom.value }
      delete nextAll[roomId]
      busyByRoom.value = nextAll
    } else {
      busyByRoom.value = {
        ...busyByRoom.value,
        [roomId]: nextRoomBusy
      }
    }
  }

  const clearRunProgressEntry = (roomId: string, triggerMessageId: string, botId: string): void => {
    const roomEntries = runProgressByRoom.value[roomId]
    if (!roomEntries) return
    const key = makeTaskKey(triggerMessageId, botId)
    if (!roomEntries[key]) return
    const nextRoom = { ...roomEntries }
    delete nextRoom[key]
    if (Object.keys(nextRoom).length === 0) {
      const nextAll = { ...runProgressByRoom.value }
      delete nextAll[roomId]
      runProgressByRoom.value = nextAll
    } else {
      runProgressByRoom.value = {
        ...runProgressByRoom.value,
        [roomId]: nextRoom
      }
    }
  }

  const clearAllRunProgress = (): void => {
    if (Object.keys(runProgressByRoom.value).length > 0) {
      runProgressByRoom.value = {}
    }
  }

  const handleRunProgressFrame = (rawPayload: unknown, epoch: number): void => {
    const ctx = getV2CoreContext()
    if (!ctx.platform.sessionEpoch.isCurrent(epoch) || !getCurrentAccountId()) return
    const payload = parseChatRunProgressPayload(rawPayload)
    if (!payload) return

    const innerKey = makeTaskKey(payload.triggerMessageId, payload.botId)
    if (doneVersionByRoom.get(payload.roomId)?.has(innerKey)) {
      return
    }
    const existingTask = tasksByRoom.value[payload.roomId]?.[innerKey]
    if (existingTask && isProgressTerminalState(existingTask.state)) {
      return
    }

    const roomEntries = runProgressByRoom.value[payload.roomId] ?? {}
    const existing = roomEntries[innerKey]
    if (existing && payload.chunkSeq <= existing.chunkSeq) {
      return
    }

    const nextText = payload.text.length === 0 && existing?.text ? existing.text : payload.text
    const entry: V2RunProgressEntry = {
      key: `${payload.roomId}::${innerKey}`,
      roomId: payload.roomId,
      triggerMessageId: payload.triggerMessageId,
      botId: payload.botId,
      chunkSeq: payload.chunkSeq,
      text: nextText,
      phase: payload.phase,
      firstSeenOrder: existing ? existing.firstSeenOrder : ++progressOrderSeq
    }

    runProgressByRoom.value = {
      ...runProgressByRoom.value,
      [payload.roomId]: {
        ...roomEntries,
        [innerKey]: entry
      }
    }
  }

  const removePrivateNonTerminalTask = (roomId: string, key: string) => {
    const roomTasks = tasksByRoom.value[roomId]
    const target = roomTasks?.[key]
    if (target && !isBotTerminalState(target.state)) {
      const nextRoomTasks = { ...roomTasks }
      delete nextRoomTasks[key]
      if (Object.keys(nextRoomTasks).length === 0) {
        const nextAll = { ...tasksByRoom.value }
        delete nextAll[roomId]
        tasksByRoom.value = nextAll
      } else {
        tasksByRoom.value = {
          ...tasksByRoom.value,
          [roomId]: nextRoomTasks
        }
      }
    }
    removeBusyEntry(roomId, key)
    if (target) {
      clearRunProgressEntry(roomId, target.messageId, target.targetBotId)
    }
  }

  const upsertBusyEntry = (
    roomId: string,
    memberEpoch: string,
    messageId: string,
    targetBotId: string,
    version: string
  ) => {
    const key = makeTaskKey(messageId, targetBotId)
    const incomingV = parseSeqBigInt(version || '0')
    const doneV = doneVersionByRoom.get(roomId)?.get(key)
    if (doneV !== undefined && incomingV <= doneV) {
      return
    }
    const existing = busyByRoom.value[roomId]?.[key]
    if (existing && compareVersionStrings(version, existing.version) < 0) {
      return
    }
    const entry: V2RoomBusyEntry = {
      roomId,
      messageId,
      targetBotId,
      state: 'BUSY',
      version: version || '0',
      memberEpoch
    }
    busyByRoom.value = {
      ...busyByRoom.value,
      [roomId]: {
        ...(busyByRoom.value[roomId] ?? {}),
        [key]: entry
      }
    }
  }

  const mergeTaskEntry = (
    roomId: string,
    memberEpoch: string,
    incoming: BotTaskViewDto,
    options: { source: 'delivery' | 'ws' | 'status' | 'refresh'; nowMs?: number } = { source: 'status' }
  ): V2BotTaskEntry | null => {
    if (!incoming.messageId || !incoming.targetBotId) return null
    if (!isMemberEpochAccepted(roomId, memberEpoch)) return null

    const nowMs = options.nowMs ?? Date.now()
    const key = makeTaskKey(incoming.messageId, incoming.targetBotId)
    const roomTasks = tasksByRoom.value[roomId] ?? {}
    const existing = roomTasks[key]
    const normalizedIncomingHb = normalizeHeartbeatTimestamp(incoming.lastHeartbeatAt)
    const hasExplicitAwaiting = typeof incoming.awaitingConfirmation === 'boolean'

    let nextEntry: V2BotTaskEntry
    if (!existing) {
      nextEntry = {
        ...incoming,
        lastHeartbeatAt: normalizedIncomingHb,
        awaitingConfirmation: hasExplicitAwaiting ? incoming.awaitingConfirmation : undefined,
        roomId,
        memberEpoch,
        firstSeenAtMs: nowMs,
        updatedAtMs: nowMs,
        localUpdateSeq: ++globalTaskUpdateSeq,
        refreshing: false,
        refreshNotice: null,
        refreshBlocked: false,
        temporarilyPaused: false,
        statusUnconfirmed: false
      }
    } else {
      const existingTerminal = isBotTerminalState(existing.state)
      const incomingTerminal = isBotTerminalState(incoming.state)

      // 规则 1：终态绝不回退为非终态
      if (existingTerminal && !incomingTerminal) {
        return existing
      }

      // 规则 2：终态已落地时不改写状态，仅在同状态时补齐元数据
      if (existingTerminal && incomingTerminal) {
        if (incoming.state !== existing.state) {
          return existing
        }
        nextEntry = {
          ...existing,
          version: compareVersionStrings(incoming.version, existing.version) > 0 ? incoming.version : existing.version,
          runId: existing.runId ?? incoming.runId ?? null,
          replyMessageId: existing.replyMessageId ?? incoming.replyMessageId ?? null,
          failureCode: existing.failureCode ?? incoming.failureCode ?? null,
          failureSummary: existing.failureSummary ?? incoming.failureSummary ?? null,
          updatedAtMs: nowMs,
          localUpdateSeq: ++globalTaskUpdateSeq,
          refreshing: false,
          temporarilyPaused: false,
          statusUnconfirmed: false
        }
      } else if (!existingTerminal && incomingTerminal) {
        // 规则 3：非终态推进到终态，单调收敛
        nextEntry = {
          ...existing,
          ...incoming,
          lastHeartbeatAt: normalizedIncomingHb ?? existing.lastHeartbeatAt ?? null,
          awaitingConfirmation: false,
          roomId,
          memberEpoch,
          runId: incoming.runId ?? existing.runId ?? null,
          firstSeenAtMs: existing.firstSeenAtMs,
          updatedAtMs: nowMs,
          localUpdateSeq: ++globalTaskUpdateSeq,
          refreshing: false,
          refreshBlocked: incoming.state === 'REJECTED_PERMISSION' ? true : existing.refreshBlocked,
          temporarilyPaused: false,
          statusUnconfirmed: false
        }
      } else {
        // 规则 4：双非终态
        const verCmp = compareVersionStrings(incoming.version, existing.version)
        if (verCmp < 0) {
          return existing
        }
        const shouldAdvanceState =
          verCmp > 0 ||
          nonTerminalStateRank(incoming.state) >= nonTerminalStateRank(existing.state) ||
          incoming.state === 'UNKNOWN_AFTER_RESTART'
        const nextState = shouldAdvanceState ? incoming.state : existing.state

        let nextHeartbeat = existing.lastHeartbeatAt ?? null
        if (normalizedIncomingHb !== null) {
          const existingHbMs = existing.lastHeartbeatAt ? Date.parse(existing.lastHeartbeatAt) : Number.NaN
          const incomingHbMs = Date.parse(normalizedIncomingHb)
          if (!Number.isFinite(existingHbMs) || incomingHbMs >= existingHbMs) {
            nextHeartbeat = normalizedIncomingHb
          }
        }

        let nextAwaiting = existing.awaitingConfirmation
        if (options.source !== 'refresh' && hasExplicitAwaiting) {
          nextAwaiting = incoming.awaitingConfirmation
        }

        nextEntry = {
          ...existing,
          ...incoming,
          state: nextState,
          version: verCmp >= 0 ? incoming.version : existing.version,
          runId: incoming.runId ?? existing.runId ?? null,
          lastHeartbeatAt: nextHeartbeat,
          awaitingConfirmation: nextAwaiting,
          roomId,
          memberEpoch,
          firstSeenAtMs: existing.firstSeenAtMs,
          updatedAtMs: nowMs,
          localUpdateSeq: ++globalTaskUpdateSeq,
          refreshing: existing.refreshing,
          refreshNotice: options.source === 'status' || options.source === 'ws' ? null : existing.refreshNotice,
          refreshBlocked: options.source === 'status' || options.source === 'ws' ? false : existing.refreshBlocked,
          temporarilyPaused:
            options.source === 'status' || options.source === 'ws' ? false : existing.temporarilyPaused,
          statusUnconfirmed: options.source === 'status' || options.source === 'ws' ? false : existing.statusUnconfirmed
        }
      }
    }

    tasksByRoom.value = {
      ...tasksByRoom.value,
      [roomId]: {
        ...roomTasks,
        [key]: nextEntry
      }
    }

    if (isProgressTerminalState(nextEntry.state)) {
      removeBusyEntry(roomId, key, nextEntry.version || '1')
      clearRunProgressEntry(roomId, nextEntry.messageId, nextEntry.targetBotId)
    } else if (isBotRunningState(nextEntry.state) && !nextEntry.temporarilyPaused) {
      upsertBusyEntry(roomId, memberEpoch, nextEntry.messageId, nextEntry.targetBotId, nextEntry.version)
    }

    return nextEntry
  }

  // === 任务状态、群忙碌、权威 status 分批补查与手动刷新 ===

  const ingestMessageDeliveries = (
    roomId: string,
    memberEpoch: string,
    messageId: string,
    deliveries: BotTaskViewDto[],
    expectedEpoch?: number
  ): void => {
    const ctx = getV2CoreContext()
    const epoch = expectedEpoch ?? ctx.platform.sessionEpoch.current
    if (!ctx.platform.sessionEpoch.isCurrent(epoch) || !getCurrentAccountId()) return
    if (!isMemberEpochAccepted(roomId, memberEpoch)) return

    for (const item of deliveries) {
      if (!item || typeof item !== 'object') continue
      mergeTaskEntry(
        roomId,
        memberEpoch,
        {
          ...item,
          messageId: item.messageId || messageId
        },
        { source: 'delivery' }
      )
    }
  }

  const hydrateRoomActiveRuns = (
    roomId: string,
    memberEpoch: string,
    activeRuns: ActiveRunSummaryDto[],
    expectedEpoch?: number
  ): void => {
    const ctx = getV2CoreContext()
    const epoch = expectedEpoch ?? ctx.platform.sessionEpoch.current
    if (!ctx.platform.sessionEpoch.isCurrent(epoch) || !getCurrentAccountId()) return
    if (!isMemberEpochAccepted(roomId, memberEpoch)) return

    const roomDone = doneVersionByRoom.get(roomId)
    const existingRoomBusy = busyByRoom.value[roomId] ?? {}
    const nextRoomBusy: Record<string, V2RoomBusyEntry> = {}

    for (const run of activeRuns) {
      if (!run?.messageId || !run?.targetBotId) continue
      if (run.state !== 'BUSY') continue
      const key = makeTaskKey(run.messageId, run.targetBotId)
      const existingTask = tasksByRoom.value[roomId]?.[key]
      if (existingTask && isBotTerminalState(existingTask.state)) {
        continue
      }
      if (roomDone?.has(key) && !existingRoomBusy[key]) {
        continue
      }
      const prevVersion = existingRoomBusy[key]?.version ?? '0'
      nextRoomBusy[key] = {
        roomId,
        messageId: run.messageId,
        targetBotId: run.targetBotId,
        state: 'BUSY',
        version: prevVersion,
        memberEpoch
      }
    }

    if (Object.keys(nextRoomBusy).length === 0) {
      if (busyByRoom.value[roomId]) {
        const nextAll = { ...busyByRoom.value }
        delete nextAll[roomId]
        busyByRoom.value = nextAll
      }
    } else {
      busyByRoom.value = {
        ...busyByRoom.value,
        [roomId]: nextRoomBusy
      }
    }
  }

  const patchTaskUi = (roomId: string, key: string | null, patch: Partial<V2BotTaskEntry>) => {
    if (!key) return
    const roomTasks = tasksByRoom.value[roomId]
    if (!roomTasks?.[key]) return
    tasksByRoom.value = {
      ...tasksByRoom.value,
      [roomId]: {
        ...roomTasks,
        [key]: {
          ...roomTasks[key],
          ...patch
        }
      }
    }
  }

  const ensureCompletedReplyLoaded = async (params: {
    roomId: string
    taskKey: string
    memberEpoch: string
    replyMessageId: string
    epoch: number
    accountId: string
    capturedFence: number
    mode: 'auto' | 'manual'
  }): Promise<void> => {
    const replyId = params.replyMessageId.trim()
    if (!replyId) return

    const ctx = getV2CoreContext()
    const chatStore = useV2ChatStore()
    const isScopeValid = (): boolean =>
      ctx.platform.sessionEpoch.isCurrent(params.epoch) &&
      getCurrentAccountId() === params.accountId &&
      getRoomFenceGen(params.roomId) === params.capturedFence &&
      chatStore.roomsById[params.roomId]?.memberEpoch === params.memberEpoch &&
      isMemberEpochAccepted(params.roomId, params.memberEpoch) &&
      (params.mode !== 'auto' || chatStore.activeRoomId === params.roomId)

    if (!isScopeValid()) return

    const hasReplyLocally = (): boolean =>
      (chatStore.messagesByRoom[params.roomId] ?? []).some((m) => m.messageId === replyId)

    if (hasReplyLocally()) return

    const attemptKey = `${params.memberEpoch}::${replyId}`
    let roomAttempts = attemptedReplyBackfillByRoom.get(params.roomId)
    if (params.mode === 'auto' && roomAttempts?.has(attemptKey)) {
      return
    }
    if (!roomAttempts) {
      roomAttempts = new Set<string>()
      attemptedReplyBackfillByRoom.set(params.roomId, roomAttempts)
    }
    roomAttempts.add(attemptKey)

    let loadFailed = false
    try {
      await chatStore.loadRoomMessagesPage(params.roomId, { limit: 50, expectedEpoch: params.epoch })
    } catch (error) {
      if (
        error instanceof SessionEpochStaleError ||
        !ctx.platform.sessionEpoch.isCurrent(params.epoch) ||
        isRoomForbiddenError(error)
      ) {
        return
      }
      loadFailed = true
    }

    if (!isScopeValid()) return

    if (hasReplyLocally()) {
      const currentTask = tasksByRoom.value[params.roomId]?.[params.taskKey]
      if (currentTask?.refreshNotice || params.mode === 'manual') {
        patchTaskUi(params.roomId, params.taskKey, {
          ...(currentTask?.refreshNotice ? { refreshNotice: null } : {}),
          ...(params.mode === 'manual' ? { refreshing: false } : {})
        })
      }
      return
    }

    if (loadFailed) {
      patchTaskUi(params.roomId, params.taskKey, {
        ...(params.mode === 'manual' ? { refreshing: false } : {}),
        refreshNotice: '拉取回复历史失败，请重新进入会话或重试刷新'
      })
      return
    }

    patchTaskUi(params.roomId, params.taskKey, {
      ...(params.mode === 'manual' ? { refreshing: false } : {}),
      refreshNotice: '该回复已发布，请从本机历史或主人执行历史查看'
    })
  }

  const handleTaskUpdatedFrame = (payload: ChatTaskUpdatedFramePayload, epoch: number): void => {
    const ctx = getV2CoreContext()
    const accountId = getCurrentAccountId()
    if (!ctx.platform.sessionEpoch.isCurrent(epoch) || !accountId) return
    if (!payload?.roomId || !payload?.task?.targetBotId) return
    const chatStore = useV2ChatStore()
    const currentRoom = chatStore.roomsById[payload.roomId]
    const frameEpoch = payload.memberEpoch || currentRoom?.memberEpoch
    if (!isMemberEpochAccepted(payload.roomId, frameEpoch)) return

    if (
      currentRoom &&
      isValidMemberEpoch(payload.memberEpoch) &&
      isValidMemberEpoch(currentRoom.memberEpoch) &&
      parseSeqBigInt(payload.memberEpoch) > parseSeqBigInt(currentRoom.memberEpoch)
    ) {
      clearRoomState(payload.roomId, { nextMemberEpoch: payload.memberEpoch })
      useV2BotAdminStore().clearHistoryForRoom(payload.roomId)
    }

    const taskMessageId = payload.task.messageId || payload.messageId
    const taskKey = makeTaskKey(taskMessageId, payload.task.targetBotId)
    const prevState = tasksByRoom.value[payload.roomId]?.[taskKey]?.state
    const capturedFence = getRoomFenceGen(payload.roomId)
    const merged = mergeTaskEntry(
      payload.roomId,
      frameEpoch!,
      {
        ...payload.task,
        messageId: taskMessageId
      },
      { source: 'ws' }
    )
    if (prevState !== 'FAILED' && merged?.state === 'FAILED' && !chatStore.roomsById[payload.roomId]?.muted) {
      const room = chatStore.roomsById[payload.roomId]
      const parentRoom = room?.parentRoomId ? chatStore.roomsById[room.parentRoomId] : undefined
      const effectiveGroup = isGroupScopedRoom(room)
      const effectiveDirect = isDirectScopedRoom(room)
      const contactsStore = useV2ContactsStore()
      const member = effectiveGroup
        ? (chatStore.membersByRoom[payload.roomId] ?? []).find((m) => m.userId === merged.targetBotId)
        : null
      const remark = effectiveGroup
        ? null
        : contactsStore.contactByUserId[merged.targetBotId]?.remark ||
          readStoredRoomRemark(room?.previewJson) ||
          readStoredRoomRemark(parentRoom?.previewJson)
      const botName = resolveAccountLabel(merged.targetBotId, {
        member,
        remark,
        user: contactsStore.usersById[merged.targetBotId],
        botDisplayName: useV2BotAdminStore().bots.find((b) => b.botId === merged.targetBotId)?.displayName,
        directRoomName: effectiveDirect ? (parentRoom?.name ?? room?.name ?? null) : null
      })
      const title = formatBotTerminalTitle(room, botName)
      const summary = merged.failureSummary?.trim()
      const body = summary ? `任务执行失败：${summary}` : '任务执行失败'
      notifyBotTerminal({
        roomId: payload.roomId,
        title,
        body
      })
    }
    if (merged?.state === 'COMPLETED' && merged.replyMessageId) {
      void ensureCompletedReplyLoaded({
        roomId: payload.roomId,
        taskKey: makeTaskKey(merged.messageId, merged.targetBotId),
        memberEpoch: frameEpoch!,
        replyMessageId: merged.replyMessageId,
        epoch,
        accountId,
        capturedFence,
        mode: 'auto'
      })
    }
  }

  const handleRunStatusFrame = (payload: ChatRunStatusFramePayload, epoch: number): void => {
    const ctx = getV2CoreContext()
    if (!ctx.platform.sessionEpoch.isCurrent(epoch) || !getCurrentAccountId()) return
    if (!payload?.roomId || !payload?.messageId || !payload?.targetBotId) return
    const chatStore = useV2ChatStore()
    const currentRoom = chatStore.roomsById[payload.roomId]
    const frameEpoch = payload.memberEpoch || currentRoom?.memberEpoch
    if (!isMemberEpochAccepted(payload.roomId, frameEpoch)) return

    if (
      currentRoom &&
      isValidMemberEpoch(payload.memberEpoch) &&
      isValidMemberEpoch(currentRoom.memberEpoch) &&
      parseSeqBigInt(payload.memberEpoch) > parseSeqBigInt(currentRoom.memberEpoch)
    ) {
      clearRoomState(payload.roomId, { nextMemberEpoch: payload.memberEpoch })
      useV2BotAdminStore().clearHistoryForRoom(payload.roomId)
    }

    const key = makeTaskKey(payload.messageId, payload.targetBotId)
    if (payload.state === 'DONE') {
      removeBusyEntry(payload.roomId, key, payload.version || '1')
      clearRunProgressEntry(payload.roomId, payload.messageId, payload.targetBotId)
      return
    }
    if (payload.state === 'BUSY') {
      const existingTask = tasksByRoom.value[payload.roomId]?.[key]
      if (existingTask && isBotTerminalState(existingTask.state)) {
        return
      }
      upsertBusyEntry(payload.roomId, frameEpoch!, payload.messageId, payload.targetBotId, payload.version || '0')
    }
  }

  const syncStatusBatch = async (
    roomId: string,
    batchIds: string[],
    scope: {
      epoch: number
      accountId: string
      memberEpoch: string
      capturedFence: number
    }
  ): Promise<{ entries: V2BotTaskEntry[]; validResponse: boolean }> => {
    const ctx = getV2CoreContext()
    const chatStore = useV2ChatStore()
    const batchIdSet = new Set(batchIds)
    const myReqSeq = ++statusRequestSeq

    const preExistingNonTerminal = new Map<string, number>()
    const roomTasksBefore = tasksByRoom.value[roomId] ?? {}
    for (const [key, entry] of Object.entries(roomTasksBefore)) {
      if (batchIdSet.has(entry.messageId) && !isBotTerminalState(entry.state)) {
        preExistingNonTerminal.set(key, entry.localUpdateSeq)
      }
    }

    const resp = await ctx.api.queryRoomBotTaskStatuses(roomId, batchIds, scope.epoch)
    ctx.platform.sessionEpoch.assertCurrent(scope.epoch, 'v2Bot.syncRoomTaskStatuses')

    if (
      getCurrentAccountId() !== scope.accountId ||
      getRoomFenceGen(roomId) !== scope.capturedFence ||
      chatStore.roomsById[roomId]?.memberEpoch !== scope.memberEpoch ||
      !isMemberEpochAccepted(roomId, scope.memberEpoch)
    ) {
      return { entries: [], validResponse: false }
    }

    if (
      resp.status !== 200 ||
      !resp.data ||
      !Array.isArray(resp.data.items) ||
      !resp.data.items.every(isValidServerTaskItem)
    ) {
      return { entries: [], validResponse: false }
    }

    let roomSeqMap = lastAppliedStatusSeqByRoom.get(roomId)
    if (!roomSeqMap) {
      roomSeqMap = new Map()
      lastAppliedStatusSeqByRoom.set(roomId, roomSeqMap)
    }
    const freshBatchIds = new Set<string>()
    for (const msgId of batchIds) {
      const prevSeq = roomSeqMap.get(msgId) ?? 0
      if (myReqSeq >= prevSeq) {
        roomSeqMap.set(msgId, myReqSeq)
        freshBatchIds.add(msgId)
      }
    }
    if (freshBatchIds.size === 0) {
      return { entries: [], validResponse: true }
    }

    const returnedKeys = new Set<string>()
    const merged: V2BotTaskEntry[] = []
    for (const item of resp.data.items) {
      if (!freshBatchIds.has(item.messageId)) continue
      const key = makeTaskKey(item.messageId, item.targetBotId)
      returnedKeys.add(key)
      const entry = mergeTaskEntry(roomId, scope.memberEpoch, item, { source: 'status' })
      if (entry) {
        merged.push(entry)
      }
    }

    for (const [key, snapshotSeq] of preExistingNonTerminal.entries()) {
      if (returnedKeys.has(key)) continue
      const current = tasksByRoom.value[roomId]?.[key]
      if (!current || !freshBatchIds.has(current.messageId) || isBotTerminalState(current.state)) continue
      if (current.localUpdateSeq !== snapshotSeq) continue
      removePrivateNonTerminalTask(roomId, key)
    }

    for (const entry of merged) {
      if (entry.state === 'COMPLETED' && entry.replyMessageId) {
        void ensureCompletedReplyLoaded({
          roomId,
          taskKey: makeTaskKey(entry.messageId, entry.targetBotId),
          memberEpoch: scope.memberEpoch,
          replyMessageId: entry.replyMessageId,
          epoch: scope.epoch,
          accountId: scope.accountId,
          capturedFence: scope.capturedFence,
          mode: 'auto'
        })
      }
    }

    return { entries: merged, validResponse: true }
  }

  const syncRoomTaskStatuses = async (
    roomId: string,
    messageIds: string[],
    expectedEpoch?: number
  ): Promise<V2BotTaskEntry[]> => {
    const ctx = getV2CoreContext()
    const epoch = expectedEpoch ?? ctx.platform.sessionEpoch.current
    const accountId = getCurrentAccountId()
    if (!ctx.platform.sessionEpoch.isCurrent(epoch) || !accountId) return []

    const chatStore = useV2ChatStore()
    const room = chatStore.roomsById[roomId]
    if (!room || !isValidMemberEpoch(room.memberEpoch)) return []
    const memberEpoch = room.memberEpoch
    if (!isMemberEpochAccepted(roomId, memberEpoch)) return []

    const uniqueIds = Array.from(new Set(messageIds.map((id) => id.trim()).filter(Boolean)))
    if (uniqueIds.length === 0) return []

    const capturedFence = getRoomFenceGen(roomId)
    const allMerged: V2BotTaskEntry[] = []

    try {
      for (let offset = 0; offset < uniqueIds.length; offset += BOT_STATUS_BATCH_LIMIT) {
        if (
          !ctx.platform.sessionEpoch.isCurrent(epoch) ||
          getCurrentAccountId() !== accountId ||
          getRoomFenceGen(roomId) !== capturedFence ||
          chatStore.roomsById[roomId]?.memberEpoch !== memberEpoch
        ) {
          break
        }
        const batch = uniqueIds.slice(offset, offset + BOT_STATUS_BATCH_LIMIT)
        const { entries } = await syncStatusBatch(roomId, batch, {
          epoch,
          accountId,
          memberEpoch,
          capturedFence
        })
        allMerged.push(...entries)
      }
      return allMerged
    } catch (error) {
      if (error instanceof SessionEpochStaleError || !ctx.platform.sessionEpoch.isCurrent(epoch)) {
        return []
      }
      if (isRoomForbiddenError(error) && getRoomFenceGen(roomId) === capturedFence) {
        await chatStore.evictRoomLocalState(roomId, epoch)
        return []
      }
      throw error
    }
  }

  const calibrateRoomPendingTasks = async (roomId: string, expectedEpoch?: number): Promise<V2BotTaskEntry[]> => {
    const ctx = getV2CoreContext()
    const epoch = expectedEpoch ?? ctx.platform.sessionEpoch.current
    if (!ctx.platform.sessionEpoch.isCurrent(epoch) || !getCurrentAccountId()) return []

    const roomTasks = tasksByRoom.value[roomId]
    if (!roomTasks) return []
    const pendingMessageIds = Array.from(
      new Set(
        Object.values(roomTasks)
          .filter((t) => !isBotTerminalState(t.state))
          .map((t) => t.messageId)
      )
    )
    if (pendingMessageIds.length === 0) return []

    const existing = inFlightPollByRoom.get(roomId)
    if (existing) {
      return await existing
    }

    const run = syncRoomTaskStatuses(roomId, pendingMessageIds, epoch).finally(() => {
      if (inFlightPollByRoom.get(roomId) === run) {
        inFlightPollByRoom.delete(roomId)
      }
    })
    inFlightPollByRoom.set(roomId, run)
    return await run
  }

  const startRoomTaskPolling = (roomId: string | null) => {
    if (!roomId) {
      stopRoomTaskPolling()
      return
    }
    if (pollingRoomId === roomId && pollingTimer !== null) {
      return
    }
    stopRoomTaskPolling()
    pollingRoomId = roomId
    pollingTimer = setInterval(() => {
      if (pollingRoomId !== roomId) return
      void calibrateRoomPendingTasks(roomId).catch(() => {})
    }, BOT_STATUS_POLL_INTERVAL_MS)
  }

  const calibrateActiveRoomTasks = async (expectedEpoch?: number): Promise<void> => {
    const chatStore = useV2ChatStore()
    const activeId = chatStore.activeRoomId
    if (!activeId) return
    await calibrateRoomPendingTasks(activeId, expectedEpoch).catch(() => {})
  }

  const refreshTaskRun = async (
    roomId: string,
    runId: string,
    meta?: { messageId?: string; targetBotId?: string }
  ): Promise<BotRunRefreshResponseDto | null> => {
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    const accountId = getCurrentAccountId()
    if (!ctx.platform.sessionEpoch.isCurrent(epoch) || !accountId) return null

    const chatStore = useV2ChatStore()
    const room = chatStore.roomsById[roomId]
    if (!room || !isValidMemberEpoch(room.memberEpoch)) return null
    const memberEpoch = room.memberEpoch
    if (!isMemberEpochAccepted(roomId, memberEpoch)) return null

    const capturedFence = getRoomFenceGen(roomId)
    const findTaskKey = (): string | null => {
      const roomTasks = tasksByRoom.value[roomId] ?? {}
      if (meta?.messageId && meta?.targetBotId) {
        const directKey = makeTaskKey(meta.messageId, meta.targetBotId)
        if (roomTasks[directKey]) return directKey
      }
      for (const [key, entry] of Object.entries(roomTasks)) {
        if (entry.runId === runId) return key
      }
      return null
    }

    const isScopeStillValid = (): boolean =>
      ctx.platform.sessionEpoch.isCurrent(epoch) &&
      getCurrentAccountId() === accountId &&
      getRoomFenceGen(roomId) === capturedFence &&
      chatStore.roomsById[roomId]?.memberEpoch === memberEpoch &&
      isMemberEpochAccepted(roomId, memberEpoch)

    const initialKey = findTaskKey()
    const initialTask = initialKey ? tasksByRoom.value[roomId]?.[initialKey] : undefined
    patchTaskUi(roomId, initialKey, { refreshing: true, refreshNotice: null })

    try {
      const resp = await ctx.api.refreshRoomBotRun(roomId, runId, epoch)
      ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Bot.refreshTaskRun')
      if (!isScopeStillValid()) {
        return null
      }

      const outcome = resp.data
      const resolvedKey = findTaskKey()
      const existing = resolvedKey ? tasksByRoom.value[roomId]?.[resolvedKey] : undefined
      const targetMessageId = outcome.inReplyTo || existing?.messageId || meta?.messageId || null

      let mergedAfterRefresh: V2BotTaskEntry | null = null
      if (existing) {
        const merged = mergeTaskEntry(
          roomId,
          memberEpoch,
          {
            deliveryId: existing.deliveryId,
            messageId: outcome.inReplyTo || existing.messageId,
            targetBotId: existing.targetBotId,
            state: outcome.state,
            version: existing.version,
            runId: outcome.runId || existing.runId,
            lastHeartbeatAt: existing.lastHeartbeatAt ?? null,
            awaitingConfirmation:
              outcome.terminal || isBotTerminalState(outcome.state) ? false : existing.awaitingConfirmation,
            replyMessageId: outcome.replyMessageId ?? existing.replyMessageId ?? null,
            failureCode: outcome.failureCode ?? existing.failureCode ?? null,
            failureSummary: outcome.failureSummary ?? existing.failureSummary ?? null
          },
          { source: 'refresh' }
        )
        mergedAfterRefresh = merged

        if (resolvedKey && merged?.state === 'COMPLETED' && merged.replyMessageId) {
          await ensureCompletedReplyLoaded({
            roomId,
            taskKey: resolvedKey,
            memberEpoch,
            replyMessageId: merged.replyMessageId,
            epoch,
            accountId,
            capturedFence,
            mode: 'manual'
          })
          if (!isScopeStillValid()) {
            return null
          }
        }
      }

      patchTaskUi(roomId, resolvedKey, { refreshing: false })

      const stillNonTerminal =
        !outcome.terminal &&
        !isBotTerminalState(outcome.state) &&
        (!mergedAfterRefresh || !isBotTerminalState(mergedAfterRefresh.state))
      if (stillNonTerminal && targetMessageId && isScopeStillValid()) {
        try {
          const { validResponse } = await syncStatusBatch(roomId, [targetMessageId], {
            epoch,
            accountId,
            memberEpoch,
            capturedFence
          })
          if (!validResponse && isScopeStillValid()) {
            patchTaskUi(roomId, findTaskKey(), {
              statusUnconfirmed: true,
              refreshNotice: '状态暂无法确认，可重试刷新'
            })
          }
        } catch (followErr) {
          if (followErr instanceof SessionEpochStaleError || !isScopeStillValid()) {
            return outcome
          }
          if (isRoomForbiddenError(followErr)) {
            await chatStore.evictRoomLocalState(roomId, epoch)
            return null
          }
          patchTaskUi(roomId, findTaskKey(), {
            statusUnconfirmed: true,
            refreshNotice: '状态暂无法确认，可重试刷新'
          })
        }
      }

      return outcome
    } catch (error) {
      if (error instanceof SessionEpochStaleError || !ctx.platform.sessionEpoch.isCurrent(epoch)) {
        return null
      }
      if (!isScopeStillValid()) {
        return null
      }
      if (isRoomForbiddenError(error)) {
        await chatStore.evictRoomLocalState(roomId, epoch)
        return null
      }

      const resolvedKey = findTaskKey()
      const isRunNotFound = error instanceof V2HttpError && error.status === 404 && error.code === 'RUN_NOT_FOUND'
      if (isRunNotFound) {
        const targetKey =
          resolvedKey ?? (meta?.messageId && meta?.targetBotId ? makeTaskKey(meta.messageId, meta.targetBotId) : null)
        if (targetKey) {
          removeBusyEntry(roomId, targetKey)
        }
        patchTaskUi(roomId, resolvedKey, {
          refreshing: false,
          temporarilyPaused: true,
          refreshNotice: null
        })

        const targetMessageId =
          (resolvedKey ? tasksByRoom.value[roomId]?.[resolvedKey]?.messageId : null) ??
          initialTask?.messageId ??
          meta?.messageId ??
          null
        if (targetMessageId) {
          try {
            const { validResponse } = await syncStatusBatch(roomId, [targetMessageId], {
              epoch,
              accountId,
              memberEpoch,
              capturedFence
            })
            if (!validResponse && isScopeStillValid()) {
              patchTaskUi(roomId, findTaskKey(), {
                temporarilyPaused: false,
                statusUnconfirmed: true,
                refreshNotice: '状态暂无法确认，可重试刷新'
              })
            }
          } catch (followErr) {
            if (followErr instanceof SessionEpochStaleError || !isScopeStillValid()) {
              return null
            }
            if (isRoomForbiddenError(followErr)) {
              await chatStore.evictRoomLocalState(roomId, epoch)
              return null
            }
            patchTaskUi(roomId, findTaskKey(), {
              temporarilyPaused: false,
              statusUnconfirmed: true,
              refreshNotice: '状态暂无法确认，可重试刷新'
            })
          }
        } else {
          patchTaskUi(roomId, resolvedKey, {
            temporarilyPaused: false,
            statusUnconfirmed: true,
            refreshNotice: '状态暂无法确认，可重试刷新'
          })
        }
        throw error
      }

      const isOther404 = error instanceof V2HttpError && error.status === 404
      patchTaskUi(roomId, resolvedKey, {
        refreshing: false,
        ...(isOther404 ? { statusUnconfirmed: true } : {}),
        refreshNotice: isOther404 ? '状态暂无法确认，可重试刷新' : formatBotRefreshError(error)
      })
      throw error
    }
  }

  const cancelBotTask = async (roomId: string, messageId: string, botId: string): Promise<CancelBotTaskResponseDto> => {
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    const capturedFence = getRoomFenceGen(roomId)
    const resp = await ctx.api.cancelRoomBotTask(roomId, messageId, botId, epoch)
    ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Bot.cancelBotTask')
    if (getRoomFenceGen(roomId) !== capturedFence) {
      return resp.data
    }

    const key = makeTaskKey(messageId, botId)
    const doneVersion = String(resp.data.stateVersion || '1')
    clearRunProgressEntry(roomId, messageId, botId)
    removeBusyEntry(roomId, key, doneVersion)

    const existing = tasksByRoom.value[roomId]?.[key]
    if (existing) {
      const nextState = resp.data.state || 'CANCELLED'
      const nextVersion =
        resp.data.stateVersion !== undefined && resp.data.stateVersion !== null
          ? String(resp.data.stateVersion)
          : existing.version
      mergeTaskEntry(
        roomId,
        existing.memberEpoch,
        {
          ...existing,
          state: nextState,
          version: nextVersion
        },
        { source: 'status' }
      )
    }

    return resp.data
  }

  const getTasksByMessageForRoom = (roomId: string | null): Record<string, V2BotTaskEntry[]> => {
    if (!roomId) return {}
    const roomTasks = tasksByRoom.value[roomId]
    if (!roomTasks) return {}
    const grouped: Record<string, V2BotTaskEntry[]> = {}
    for (const task of Object.values(roomTasks)) {
      const list = grouped[task.messageId] ?? []
      list.push(task)
      grouped[task.messageId] = list
    }
    for (const list of Object.values(grouped)) {
      list.sort((a, b) => a.targetBotId.localeCompare(b.targetBotId))
    }
    return grouped
  }

  const getBusyRunsForRoom = (roomId: string | null): V2RoomBusyEntry[] => {
    if (!roomId) return []
    const roomBusy = busyByRoom.value[roomId]
    if (!roomBusy) return []
    return Object.values(roomBusy).sort((a, b) => a.targetBotId.localeCompare(b.targetBotId))
  }

  const getRunProgressForRoom = (roomId: string | null): V2RunProgressEntry[] => {
    if (!roomId) return []
    const roomEntries = runProgressByRoom.value[roomId]
    if (!roomEntries) return []
    return Object.values(roomEntries).sort((a, b) => a.firstSeenOrder - b.firstSeenOrder || a.key.localeCompare(b.key))
  }

  const reset = () => {
    stopRoomTaskPolling()
    statusRequestSeq += 1
    progressOrderSeq = 0
    roomFenceGenByRoom.clear()
    minAcceptedMemberEpochByRoom.clear()
    doneVersionByRoom.clear()
    lastAppliedStatusSeqByRoom.clear()
    attemptedReplyBackfillByRoom.clear()
    inFlightPollByRoom.clear()

    tasksByRoom.value = {}
    busyByRoom.value = {}
    runProgressByRoom.value = {}
  }

  onStoreEvent('room:evicted', 'botRuntime', ({ roomId, epochFence }) => {
    clearRoomState(roomId, epochFence)
  })

  onStoreEvent('room:latest-messages-loaded', 'botRuntime', ({ roomId, memberEpoch, messages, activeRuns, epoch }) => {
    hydrateRoomActiveRuns(roomId, memberEpoch, activeRuns, epoch)

    const currentUserId = getCurrentAccountId() ?? ''
    const chatStore = useV2ChatStore()
    const roomSnapshot = chatStore.roomsById[roomId]
    const parentSnapshot = roomSnapshot?.parentRoomId ? chatStore.roomsById[roomSnapshot.parentRoomId] : undefined
    const effectivePeerId = roomSnapshot?.peerUserId ?? parentSnapshot?.peerUserId ?? null
    const peerUser = effectivePeerId ? useV2ContactsStore().usersById[effectivePeerId] : null
    const isDirectBot =
      isDirectScopedRoom(roomSnapshot) && (isBotAccount(peerUser) || isBotAccount({ id: effectivePeerId }))
    const activeRunMsgIds = new Set(activeRuns.map((r) => r.messageId))
    const trackedRoomTasks = tasksByRoom.value[roomId]
    const trackedNonTerminalMsgIds = trackedRoomTasks
      ? Object.values(trackedRoomTasks)
          .filter((t) => !isBotTerminalState(t.state))
          .map((t) => t.messageId)
      : []
    const candidateIds = Array.from(
      new Set([
        ...messages
          .filter(
            (m) =>
              (m.senderId === currentUserId &&
                (isDirectBot ||
                  (Array.isArray(m.mentions) && m.mentions.length > 0) ||
                  activeRunMsgIds.has(m.messageId) ||
                  Boolean(
                    trackedRoomTasks && Object.values(trackedRoomTasks).some((t) => t.messageId === m.messageId)
                  ))) ||
              (m.senderType === 'BOT' && Array.isArray(m.mentions) && m.mentions.length > 0)
          )
          .map((m) => m.messageId),
        ...trackedNonTerminalMsgIds
      ])
    )
    if (candidateIds.length > 0) {
      void syncRoomTaskStatuses(roomId, candidateIds, epoch).catch(() => {})
    }
  })

  onStoreEvent('message:deliveries', 'botRuntime', ({ roomId, memberEpoch, messageId, deliveries, epoch }) => {
    ingestMessageDeliveries(roomId, memberEpoch, messageId, deliveries, epoch)
  })

  onStoreEvent('room:members-changed', 'botRuntime', async ({ roomId, epoch }) => {
    const ctx = getV2CoreContext()
    if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return
    if (getBusyRunsForRoom(roomId).length > 0 || Object.keys(getTasksByMessageForRoom(roomId)).length > 0) {
      await useV2ChatStore()
        .loadRoomMessagesPage(roomId, { limit: 50, expectedEpoch: epoch })
        .catch(() => {})
    }
  })

  registerV2EpochResetHandler(reset)

  return {
    tasksByRoom,
    busyByRoom,
    runProgressByRoom,
    clearRoomState,
    ingestMessageDeliveries,
    hydrateRoomActiveRuns,
    handleTaskUpdatedFrame,
    handleRunStatusFrame,
    handleRunProgressFrame,
    clearAllRunProgress,
    syncRoomTaskStatuses,
    calibrateRoomPendingTasks,
    calibrateActiveRoomTasks,
    startRoomTaskPolling,
    stopRoomTaskPolling,
    refreshTaskRun,
    cancelBotTask,
    getTasksByMessageForRoom,
    getBusyRunsForRoom,
    getRunProgressForRoom,
    reset
  }
})
