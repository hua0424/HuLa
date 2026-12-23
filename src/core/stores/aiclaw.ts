import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { getV2CoreContext, registerV2EpochResetHandler } from '@/core/context'
import { parseSeqBigInt } from '@/core/seq'
import { V2_STORE_OPTIONS } from '@/core/storeOptions'
import { useV2ChatStore } from '@/core/stores/chat'
import {
  type ActiveRunSummaryDto,
  type AiclawHistoryRecordDto,
  type AiclawHistorySessionDto,
  type AiclawInstanceCreateResponseDto,
  type AiclawInstanceDto,
  type AiclawRotateSecretResponseDto,
  type AiclawRunRefreshResponseDto,
  type AiclawTaskState,
  type AiclawTaskViewDto,
  type ChatRunStatusFramePayload,
  type ChatTaskUpdatedFramePayload,
  isAiclawRunningState,
  isAiclawTerminalState
} from '@/core/types'
import type { PickedFile } from '@/platform/contracts/file'
import { SessionEpochStaleError, V2HttpError } from '@/platform/contracts/http'

export const HANDOVER_UNCONFIRMED_MS = 5_000
export const AICLAW_STATUS_POLL_INTERVAL_MS = 60_000
export const AICLAW_STATUS_BATCH_LIMIT = 50

export interface V2AiclawTaskEntry extends AiclawTaskViewDto {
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
  targetAiclawId: string
  state: 'BUSY'
  version: string
  memberEpoch: string
}

export interface V2IssuedAiclawSecret {
  aiclawId: string
  displayName: string
  instanceSecret: string
}

export interface V2AiclawHistoryError {
  code: string
  status?: number
  message: string
}

export interface V2AiclawTaskDisplayInfo {
  label: string
  tone: 'neutral' | 'info' | 'warning' | 'success' | 'danger'
  detail?: string
}

function makeTaskKey(messageId: string, targetAiclawId: string): string {
  return `${messageId}::${targetAiclawId}`
}

function nonTerminalStateRank(state: AiclawTaskState): number {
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

function isValidServerTaskItem(item: unknown): item is AiclawTaskViewDto {
  if (!item || typeof item !== 'object') return false
  const rec = item as Record<string, unknown>
  return (
    typeof rec.messageId === 'string' &&
    rec.messageId.trim().length > 0 &&
    typeof rec.targetAiclawId === 'string' &&
    rec.targetAiclawId.trim().length > 0 &&
    typeof rec.state === 'string' &&
    rec.state.trim().length > 0
  )
}

export function classifyAiclawHistoryError(error: unknown): V2AiclawHistoryError {
  if (error instanceof V2HttpError) {
    if (error.status === 403 || error.status === 404 || error.code === 'USER_NOT_FOUND') {
      return {
        code: error.code || 'FORBIDDEN',
        status: error.status,
        message: '仅实例主人可查看框架历史，当前账号无权访问或实例已删除'
      }
    }
    if (
      error.status === 503 ||
      error.code === 'AICLAW_OFFLINE' ||
      error.code === 'HISTORY_CONNECTION_LOST' ||
      error.code === 'ROUTE_UNCERTAIN'
    ) {
      return {
        code: error.code || 'AICLAW_OFFLINE',
        status: error.status,
        message: '插件当前未连接或已离线，无法读取框架历史 (503)'
      }
    }
    if (error.status === 504 || error.code === 'HISTORY_QUERY_TIMEOUT') {
      return {
        code: error.code || 'HISTORY_QUERY_TIMEOUT',
        status: error.status,
        message: '查询插件框架历史超时 (504)，请稍后重试'
      }
    }
    return {
      code: error.code || 'HTTP_ERROR',
      status: error.status,
      message: `${error.code}: ${error.message}`
    }
  }
  return {
    code: 'UNKNOWN_ERROR',
    message: error instanceof Error ? error.message : String(error)
  }
}

export function formatAiclawRefreshError(error: unknown): string {
  if (error instanceof V2HttpError) {
    if (error.status === 404 && error.code === 'RUN_NOT_FOUND') {
      return '状态暂无法确认，正在向服务端核验最新任务状态'
    }
    if (error.status === 404 && error.code === 'ROOM_FORBIDDEN') {
      return '当前已无权访问该房间 (404 ROOM_FORBIDDEN)'
    }
    if (error.status === 409 && error.code === 'RUN_RESULT_CONFLICT') {
      return '任务结果冲突，请保留已有终态 (409 RUN_RESULT_CONFLICT)'
    }
    if (error.status === 503 || error.code === 'AICLAW_OFFLINE' || error.code === 'RUN_QUERY_INTERRUPTED') {
      return '插件离线或连接中断，暂无法刷新 (503)'
    }
    if (error.status === 504 || error.code === 'RUN_QUERY_TIMEOUT') {
      return '刷新任务超时 (504)，请稍后重试'
    }
    return `${error.code}: ${error.message}`
  }
  return error instanceof Error ? error.message : String(error)
}

/**
 * 严格遵循服务端权威字段展示任务状态：
 * - QUEUED / RUNNING 的 180s 无心跳待确认严格采信服务端 `awaitingConfirmation`，
 *   严禁使用端侧 Date.now() / lastHeartbeatAt / handoverDeadline / 首次可见时间做本地超时推断（免疫端侧时钟偏移）；
 * - PENDING_HANDOVER 仅保留 5s 送达未确认 UI 提示，60s 交接超时严格以服务端终态 DELIVERY_EXPIRED 为准。
 */
export function describeAiclawTaskState(task: V2AiclawTaskEntry, nowMs: number = Date.now()): V2AiclawTaskDisplayInfo {
  if (task.temporarilyPaused && !isAiclawTerminalState(task.state)) {
    return { label: '状态核验中…', tone: 'neutral' }
  }

  switch (task.state) {
    case 'OFFLINE':
      return { label: '插件离线（未触发）', tone: 'neutral' }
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

export const useV2AiclawStore = defineStore(
  'v2-aiclaw',
  () => {
    // 实例管理（纯内存态，严禁落盘）
    const instances = ref<AiclawInstanceDto[]>([])
    const instancesLoaded = ref(false)
    const loadingInstances = ref(false)
    const instancesError = ref<string | null>(null)
    const lastIssuedSecret = ref<V2IssuedAiclawSecret | null>(null)

    // 主人在线只读框架历史（纯内存态，严禁写入 SQLite / IndexedDB / localStorage）
    const historyAiclawId = ref<string | null>(null)
    const historySessions = ref<AiclawHistorySessionDto[]>([])
    const historySessionsNextCursor = ref<string | null>(null)
    const loadingHistorySessions = ref(false)
    const historySessionsError = ref<V2AiclawHistoryError | null>(null)
    const selectedHistorySessionRef = ref<string | null>(null)
    const historyRecords = ref<AiclawHistoryRecordDto[]>([])
    const historyRecordsNextCursor = ref<string | null>(null)
    const loadingHistoryRecords = ref(false)
    const historyRecordsError = ref<V2AiclawHistoryError | null>(null)

    // 每房间任务状态（触发人私有，按 messageId::targetAiclawId 索引）
    const tasksByRoom = ref<Record<string, Record<string, V2AiclawTaskEntry>>>({})
    // 每房间公开忙碌态（绝不含 runId / deliveryId）
    const busyByRoom = ref<Record<string, Record<string, V2RoomBusyEntry>>>({})

    let instancesOpGen = 0
    let historySessionsGen = 0
    let historyRecordsGen = 0
    let globalTaskUpdateSeq = 0
    let statusRequestSeq = 0

    const roomFenceGenByRoom = new Map<string, number>()
    const minAcceptedMemberEpochByRoom = new Map<string, bigint>()
    const doneVersionByRoom = new Map<string, Map<string, bigint>>()
    const lastAppliedStatusSeqByRoom = new Map<string, Map<string, number>>()
    const attemptedReplyBackfillByRoom = new Map<string, Set<string>>()

    // 当前可见房 60s 单飞补查状态
    let pollingRoomId: string | null = null
    let pollingTimer: ReturnType<typeof setInterval> | null = null
    const inFlightPollByRoom = new Map<string, Promise<V2AiclawTaskEntry[]>>()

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

    const clearHistory = () => {
      historySessionsGen += 1
      historyRecordsGen += 1
      historyAiclawId.value = null
      historySessions.value = []
      historySessionsNextCursor.value = null
      loadingHistorySessions.value = false
      historySessionsError.value = null
      selectedHistorySessionRef.value = null
      historyRecords.value = []
      historyRecordsNextCursor.value = null
      loadingHistoryRecords.value = false
      historyRecordsError.value = null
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
      doneVersionByRoom.delete(roomId)

      // 若当前内存浏览的框架历史会话关联到已撤权/换代房间，同步清理防止旧期泄漏
      if (selectedHistorySessionRef.value) {
        const activeSession = historySessions.value.find((s) => s.sessionRef === selectedHistorySessionRef.value)
        if (activeSession?.roomId === roomId) {
          historyRecordsGen += 1
          selectedHistorySessionRef.value = null
          historyRecords.value = []
          historyRecordsNextCursor.value = null
          loadingHistoryRecords.value = false
          historyRecordsError.value = null
        }
      }
    }

    const removeBusyEntry = (roomId: string, key: string, doneVersion?: string) => {
      if (doneVersion) {
        let roomDone = doneVersionByRoom.get(roomId)
        if (!roomDone) {
          roomDone = new Map()
          doneVersionByRoom.set(roomId, roomDone)
        }
        const incomingV = parseSeqBigInt(doneVersion)
        const existingV = roomDone.get(key) ?? 0n
        if (incomingV > existingV) {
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

    const removePrivateNonTerminalTask = (roomId: string, key: string) => {
      const roomTasks = tasksByRoom.value[roomId]
      const target = roomTasks?.[key]
      if (target && !isAiclawTerminalState(target.state)) {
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
      // 仅移除当前条目忙碌标，不写 doneVersion（不伪造 DONE，同代恢复仍可重新展示）
      removeBusyEntry(roomId, key)
    }

    const upsertBusyEntry = (
      roomId: string,
      memberEpoch: string,
      messageId: string,
      targetAiclawId: string,
      version: string
    ) => {
      const key = makeTaskKey(messageId, targetAiclawId)
      const incomingV = parseSeqBigInt(version || '0')
      const doneV = doneVersionByRoom.get(roomId)?.get(key)
      if (doneV !== undefined && incomingV <= doneV) {
        return
      }
      const existing = busyByRoom.value[roomId]?.[key]
      if (existing && compareVersionStrings(version, existing.version) < 0) {
        return
      }
      // 仅保存公开投影字段，严禁写入 runId / deliveryId
      const entry: V2RoomBusyEntry = {
        roomId,
        messageId,
        targetAiclawId,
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
      incoming: AiclawTaskViewDto,
      options: { source: 'delivery' | 'ws' | 'status' | 'refresh'; nowMs?: number } = { source: 'status' }
    ): V2AiclawTaskEntry | null => {
      if (!incoming.messageId || !incoming.targetAiclawId) return null
      if (!isMemberEpochAccepted(roomId, memberEpoch)) return null

      const nowMs = options.nowMs ?? Date.now()
      const key = makeTaskKey(incoming.messageId, incoming.targetAiclawId)
      const roomTasks = tasksByRoom.value[roomId] ?? {}
      const existing = roomTasks[key]
      const normalizedIncomingHb = normalizeHeartbeatTimestamp(incoming.lastHeartbeatAt)
      const hasExplicitAwaiting = typeof incoming.awaitingConfirmation === 'boolean'

      let nextEntry: V2AiclawTaskEntry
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
        const existingTerminal = isAiclawTerminalState(existing.state)
        const incomingTerminal = isAiclawTerminalState(incoming.state)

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
            version:
              compareVersionStrings(incoming.version, existing.version) > 0 ? incoming.version : existing.version,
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
          // 严格对齐阿杰裁定：服务端同状态心跳只写 Redis、不升 version，因此 verCmp === 0 时
          // 必须照常更新 lastHeartbeatAt 与 awaitingConfirmation（显式 false 立即清警告）；
          // refresh 返回非终态不携带心跳/布尔值，严禁伪造心跳或强行清 awaitingConfirmation: true。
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
            statusUnconfirmed:
              options.source === 'status' || options.source === 'ws' ? false : existing.statusUnconfirmed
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

      if (isAiclawTerminalState(nextEntry.state)) {
        removeBusyEntry(roomId, key, nextEntry.version)
      } else if (isAiclawRunningState(nextEntry.state) && !nextEntry.temporarilyPaused) {
        upsertBusyEntry(roomId, memberEpoch, nextEntry.messageId, nextEntry.targetAiclawId, nextEntry.version)
      }

      return nextEntry
    }

    // === 实例管理 ===

    const loadInstances = async (expectedEpoch?: number): Promise<AiclawInstanceDto[]> => {
      const ctx = getV2CoreContext()
      const epoch = expectedEpoch ?? ctx.platform.sessionEpoch.current
      if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return []

      const gen = ++instancesOpGen
      loadingInstances.value = true
      instancesError.value = null
      try {
        const resp = await ctx.api.listAiclawInstances(epoch)
        ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Aiclaw.loadInstances')
        if (gen !== instancesOpGen) return instances.value
        instances.value = Array.isArray(resp.data.items) ? resp.data.items.map((item) => ({ ...item })) : []
        instancesLoaded.value = true
        return instances.value
      } catch (error) {
        if (error instanceof SessionEpochStaleError || !ctx.platform.sessionEpoch.isCurrent(epoch)) {
          return []
        }
        if (gen === instancesOpGen) {
          instancesError.value = error instanceof V2HttpError ? `${error.code}: ${error.message}` : String(error)
        }
        throw error
      } finally {
        if (gen === instancesOpGen && ctx.platform.sessionEpoch.isCurrent(epoch)) {
          loadingInstances.value = false
        }
      }
    }

    const createInstance = async (input: {
      displayName: string
      avatarUrl?: string | null
      avatarFile?: PickedFile | null
      persona?: string | null
      enabled?: boolean
    }): Promise<AiclawInstanceCreateResponseDto> => {
      const ctx = getV2CoreContext()
      const epoch = ctx.platform.sessionEpoch.current
      let avatarUrl = input.avatarUrl ?? undefined
      if (input.avatarFile) {
        const uploaded = await ctx.platform.file.uploadAvatar({
          file: input.avatarFile,
          sessionEpoch: epoch
        })
        ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Aiclaw.createInstance.afterAvatar')
        avatarUrl = uploaded.avatarUrl
      }
      const resp = await ctx.api.createAiclawInstance(
        {
          displayName: input.displayName,
          avatarUrl,
          persona: input.persona,
          enabled: input.enabled
        },
        epoch
      )
      ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Aiclaw.createInstance')
      const created: AiclawInstanceDto = {
        aiclawId: resp.data.aiclawId,
        displayName: resp.data.displayName,
        avatarUrl: resp.data.avatarUrl ?? null,
        persona: resp.data.persona ?? null,
        configVersion: resp.data.configVersion,
        enabled: resp.data.enabled
      }
      instances.value = [...instances.value.filter((i) => i.aiclawId !== created.aiclawId), created].sort((a, b) =>
        a.aiclawId.localeCompare(b.aiclawId)
      )
      if (resp.data.instanceSecret) {
        lastIssuedSecret.value = {
          aiclawId: resp.data.aiclawId,
          displayName: resp.data.displayName,
          instanceSecret: resp.data.instanceSecret
        }
      }
      return resp.data
    }

    const updateInstance = async (
      aiclawId: string,
      patch: {
        displayName?: string
        avatarUrl?: string | null
        avatarFile?: PickedFile | null
        persona?: string
        enabled?: boolean
      }
    ): Promise<AiclawInstanceDto> => {
      const ctx = getV2CoreContext()
      const epoch = ctx.platform.sessionEpoch.current
      let avatarUrl = patch.avatarUrl
      if (patch.avatarFile) {
        const uploaded = await ctx.platform.file.uploadAvatar({
          file: patch.avatarFile,
          sessionEpoch: epoch
        })
        ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Aiclaw.updateInstance.afterAvatar')
        avatarUrl = uploaded.avatarUrl
      }
      const resp = await ctx.api.updateAiclawInstance(
        aiclawId,
        {
          displayName: patch.displayName,
          avatarUrl,
          persona: patch.persona,
          enabled: patch.enabled
        },
        epoch
      )
      ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Aiclaw.updateInstance')
      const updated: AiclawInstanceDto = { ...resp.data }
      instances.value = instances.value.some((i) => i.aiclawId === updated.aiclawId)
        ? instances.value.map((i) => (i.aiclawId === updated.aiclawId ? updated : i))
        : [...instances.value, updated]
      if (!updated.enabled && historyAiclawId.value === aiclawId) {
        clearHistory()
      }
      return updated
    }

    const toggleInstanceEnabled = async (aiclawId: string, enabled: boolean): Promise<AiclawInstanceDto> => {
      return await updateInstance(aiclawId, { enabled })
    }

    const deleteInstance = async (aiclawId: string): Promise<void> => {
      const ctx = getV2CoreContext()
      const epoch = ctx.platform.sessionEpoch.current
      await ctx.api.deleteAiclawInstance(aiclawId, epoch)
      ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Aiclaw.deleteInstance')
      instances.value = instances.value.filter((i) => i.aiclawId !== aiclawId)
      if (lastIssuedSecret.value?.aiclawId === aiclawId) {
        lastIssuedSecret.value = null
      }
      if (historyAiclawId.value === aiclawId) {
        clearHistory()
      }
    }

    const rotateSecret = async (aiclawId: string): Promise<AiclawRotateSecretResponseDto> => {
      const ctx = getV2CoreContext()
      const epoch = ctx.platform.sessionEpoch.current
      const resp = await ctx.api.rotateAiclawSecret(aiclawId, epoch)
      ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Aiclaw.rotateSecret')
      const target = instances.value.find((i) => i.aiclawId === aiclawId)
      lastIssuedSecret.value = {
        aiclawId: resp.data.aiclawId,
        displayName: target?.displayName ?? resp.data.aiclawId,
        instanceSecret: resp.data.instanceSecret
      }
      return resp.data
    }

    const clearIssuedSecret = () => {
      lastIssuedSecret.value = null
    }

    // === 主人在线只读框架历史（严格纯内存） ===

    const loadHistorySessions = async (
      aiclawId: string,
      options: { cursor?: string; limit?: number; reset?: boolean } = {}
    ): Promise<AiclawHistorySessionDto[]> => {
      const ctx = getV2CoreContext()
      const epoch = ctx.platform.sessionEpoch.current
      if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return []

      const isReset = options.reset || historyAiclawId.value !== aiclawId || !options.cursor
      const gen = ++historySessionsGen
      if (isReset) {
        historyAiclawId.value = aiclawId
        historySessions.value = []
        historySessionsNextCursor.value = null
        selectedHistorySessionRef.value = null
        historyRecords.value = []
        historyRecordsNextCursor.value = null
        historyRecordsError.value = null
      }
      loadingHistorySessions.value = true
      historySessionsError.value = null

      try {
        const resp = await ctx.api.listAiclawHistorySessions(
          aiclawId,
          { cursor: isReset ? undefined : options.cursor, limit: options.limit ?? 20 },
          epoch
        )
        ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Aiclaw.loadHistorySessions')
        if (gen !== historySessionsGen || historyAiclawId.value !== aiclawId) {
          return historySessions.value
        }
        const incoming = Array.isArray(resp.data.items) ? resp.data.items : []
        const base = isReset ? [] : historySessions.value
        const byRef = new Map<string, AiclawHistorySessionDto>()
        for (const item of base) {
          byRef.set(item.sessionRef, item)
        }
        for (const item of incoming) {
          if (item?.sessionRef) {
            byRef.set(item.sessionRef, item)
          }
        }
        historySessions.value = Array.from(byRef.values())
        historySessionsNextCursor.value = resp.data.nextCursor ?? null
        return historySessions.value
      } catch (error) {
        if (error instanceof SessionEpochStaleError || !ctx.platform.sessionEpoch.isCurrent(epoch)) {
          return []
        }
        if (gen === historySessionsGen && historyAiclawId.value === aiclawId) {
          const classified = classifyAiclawHistoryError(error)
          historySessionsError.value = classified
          if (classified.status === 403 || classified.status === 404) {
            historySessions.value = []
            historySessionsNextCursor.value = null
          }
        }
        throw error
      } finally {
        if (gen === historySessionsGen && ctx.platform.sessionEpoch.isCurrent(epoch)) {
          loadingHistorySessions.value = false
        }
      }
    }

    const loadHistoryRecords = async (
      aiclawId: string,
      sessionRef: string,
      options: { cursor?: string; limit?: number; reset?: boolean } = {}
    ): Promise<AiclawHistoryRecordDto[]> => {
      const ctx = getV2CoreContext()
      const epoch = ctx.platform.sessionEpoch.current
      if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return []

      const isReset =
        options.reset ||
        historyAiclawId.value !== aiclawId ||
        selectedHistorySessionRef.value !== sessionRef ||
        !options.cursor
      const gen = ++historyRecordsGen
      historyAiclawId.value = aiclawId
      selectedHistorySessionRef.value = sessionRef
      if (isReset) {
        historyRecords.value = []
        historyRecordsNextCursor.value = null
      }
      loadingHistoryRecords.value = true
      historyRecordsError.value = null

      try {
        const resp = await ctx.api.listAiclawHistoryRecords(
          aiclawId,
          sessionRef,
          { cursor: isReset ? undefined : options.cursor, limit: options.limit ?? 20 },
          epoch
        )
        ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Aiclaw.loadHistoryRecords')
        if (
          gen !== historyRecordsGen ||
          historyAiclawId.value !== aiclawId ||
          selectedHistorySessionRef.value !== sessionRef
        ) {
          return historyRecords.value
        }
        const incoming = Array.isArray(resp.data.items) ? resp.data.items : []
        historyRecords.value = isReset ? incoming : [...historyRecords.value, ...incoming]
        historyRecordsNextCursor.value = resp.data.nextCursor ?? null
        return historyRecords.value
      } catch (error) {
        if (error instanceof SessionEpochStaleError || !ctx.platform.sessionEpoch.isCurrent(epoch)) {
          return []
        }
        if (
          gen === historyRecordsGen &&
          historyAiclawId.value === aiclawId &&
          selectedHistorySessionRef.value === sessionRef
        ) {
          const classified = classifyAiclawHistoryError(error)
          historyRecordsError.value = classified
          if (classified.status === 403 || classified.status === 404) {
            historyRecords.value = []
            historyRecordsNextCursor.value = null
          }
        }
        throw error
      } finally {
        if (gen === historyRecordsGen && ctx.platform.sessionEpoch.isCurrent(epoch)) {
          loadingHistoryRecords.value = false
        }
      }
    }

    // === 任务状态、群忙碌、权威 status 分批补查与手动刷新 ===

    const ingestMessageDeliveries = (
      roomId: string,
      memberEpoch: string,
      messageId: string,
      deliveries: AiclawTaskViewDto[],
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
        if (!run?.messageId || !run?.targetAiclawId) continue
        if (run.state !== 'BUSY') continue
        const key = makeTaskKey(run.messageId, run.targetAiclawId)
        const existingTask = tasksByRoom.value[roomId]?.[key]
        if (existingTask && isAiclawTerminalState(existingTask.state)) {
          continue
        }
        if (roomDone?.has(key) && !existingRoomBusy[key]) {
          continue
        }
        const prevVersion = existingRoomBusy[key]?.version ?? '0'
        nextRoomBusy[key] = {
          roomId,
          messageId: run.messageId,
          targetAiclawId: run.targetAiclawId,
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

    const patchTaskUi = (roomId: string, key: string | null, patch: Partial<V2AiclawTaskEntry>) => {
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
        refreshNotice: '该回复已发布，请从本机历史或主人框架历史查看'
      })
    }

    const handleTaskUpdatedFrame = (payload: ChatTaskUpdatedFramePayload, epoch: number): void => {
      const ctx = getV2CoreContext()
      const accountId = getCurrentAccountId()
      if (!ctx.platform.sessionEpoch.isCurrent(epoch) || !accountId) return
      if (!payload?.roomId || !payload?.task?.targetAiclawId) return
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
      }

      const capturedFence = getRoomFenceGen(payload.roomId)
      const merged = mergeTaskEntry(
        payload.roomId,
        frameEpoch!,
        {
          ...payload.task,
          messageId: payload.task.messageId || payload.messageId
        },
        { source: 'ws' }
      )
      if (merged?.state === 'COMPLETED' && merged.replyMessageId) {
        void ensureCompletedReplyLoaded({
          roomId: payload.roomId,
          taskKey: makeTaskKey(merged.messageId, merged.targetAiclawId),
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
      if (!payload?.roomId || !payload?.messageId || !payload?.targetAiclawId) return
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
      }

      const key = makeTaskKey(payload.messageId, payload.targetAiclawId)
      if (payload.state === 'DONE') {
        removeBusyEntry(payload.roomId, key, payload.version || '1')
        return
      }
      if (payload.state === 'BUSY') {
        const existingTask = tasksByRoom.value[payload.roomId]?.[key]
        if (existingTask && isAiclawTerminalState(existingTask.state)) {
          return
        }
        upsertBusyEntry(payload.roomId, frameEpoch!, payload.messageId, payload.targetAiclawId, payload.version || '0')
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
    ): Promise<{ entries: V2AiclawTaskEntry[]; validResponse: boolean }> => {
      const ctx = getV2CoreContext()
      const chatStore = useV2ChatStore()
      const batchIdSet = new Set(batchIds)
      const myReqSeq = ++statusRequestSeq

      // 发起前快照本批涉及的既有非终态条目及其 localUpdateSeq，仅核对这批发起前已知且在途未更新的项
      const preExistingNonTerminal = new Map<string, number>()
      const roomTasksBefore = tasksByRoom.value[roomId] ?? {}
      for (const [key, entry] of Object.entries(roomTasksBefore)) {
        if (batchIdSet.has(entry.messageId) && !isAiclawTerminalState(entry.state)) {
          preExistingNonTerminal.set(key, entry.localUpdateSeq)
        }
      }

      const resp = await ctx.api.queryRoomAiclawTaskStatuses(roomId, batchIds, scope.epoch)
      ctx.platform.sessionEpoch.assertCurrent(scope.epoch, 'v2Aiclaw.syncRoomTaskStatuses')

      // 回写前严格校验 sessionEpoch、accountId、roomFenceGen、当前房权威 memberEpoch 与请求序号
      if (
        getCurrentAccountId() !== scope.accountId ||
        getRoomFenceGen(roomId) !== scope.capturedFence ||
        chatStore.roomsById[roomId]?.memberEpoch !== scope.memberEpoch ||
        !isMemberEpochAccepted(roomId, scope.memberEpoch)
      ) {
        return { entries: [], validResponse: false }
      }

      // 坏包校验：必须是合法 200 且 items 为完整合法数组；坏包严禁执行省略清理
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
      const merged: V2AiclawTaskEntry[] = []
      for (const item of resp.data.items) {
        if (!freshBatchIds.has(item.messageId)) continue
        const key = makeTaskKey(item.messageId, item.targetAiclawId)
        returnedKeys.add(key)
        const entry = mergeTaskEntry(roomId, scope.memberEpoch, item, { source: 'status' })
        if (entry) {
          merged.push(entry)
        }
      }

      // 精准省略收敛：仅对本批实际发出、未过序、发起前已知非终态且在途未被更新的缺失项移除私有非终态与条目忙碌标
      // 严禁伪造 REJECTED_PERMISSION / DONE，也不触碰未发出的第 51+ 条或已终态条目
      for (const [key, snapshotSeq] of preExistingNonTerminal.entries()) {
        if (returnedKeys.has(key)) continue
        const current = tasksByRoom.value[roomId]?.[key]
        if (!current || !freshBatchIds.has(current.messageId) || isAiclawTerminalState(current.state)) continue
        if (current.localUpdateSeq !== snapshotSeq) continue
        removePrivateNonTerminalTask(roomId, key)
      }

      for (const entry of merged) {
        if (entry.state === 'COMPLETED' && entry.replyMessageId) {
          void ensureCompletedReplyLoaded({
            roomId,
            taskKey: makeTaskKey(entry.messageId, entry.targetAiclawId),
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
    ): Promise<V2AiclawTaskEntry[]> => {
      const ctx = getV2CoreContext()
      const epoch = expectedEpoch ?? ctx.platform.sessionEpoch.current
      const accountId = getCurrentAccountId()
      if (!ctx.platform.sessionEpoch.isCurrent(epoch) || !accountId) return []

      // 前提校验：房间与实际权威 memberEpoch 必须已就绪，严禁用默认 '1' 推断或清理
      const chatStore = useV2ChatStore()
      const room = chatStore.roomsById[roomId]
      if (!room || !isValidMemberEpoch(room.memberEpoch)) return []
      const memberEpoch = room.memberEpoch
      if (!isMemberEpochAccepted(roomId, memberEpoch)) return []

      const uniqueIds = Array.from(new Set(messageIds.map((id) => id.trim()).filter(Boolean)))
      if (uniqueIds.length === 0) return []

      const capturedFence = getRoomFenceGen(roomId)
      const allMerged: V2AiclawTaskEntry[] = []

      try {
        for (let offset = 0; offset < uniqueIds.length; offset += AICLAW_STATUS_BATCH_LIMIT) {
          if (
            !ctx.platform.sessionEpoch.isCurrent(epoch) ||
            getCurrentAccountId() !== accountId ||
            getRoomFenceGen(roomId) !== capturedFence ||
            chatStore.roomsById[roomId]?.memberEpoch !== memberEpoch
          ) {
            break
          }
          const batch = uniqueIds.slice(offset, offset + AICLAW_STATUS_BATCH_LIMIT)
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

    const calibrateRoomPendingTasks = async (roomId: string, expectedEpoch?: number): Promise<V2AiclawTaskEntry[]> => {
      const ctx = getV2CoreContext()
      const epoch = expectedEpoch ?? ctx.platform.sessionEpoch.current
      if (!ctx.platform.sessionEpoch.isCurrent(epoch) || !getCurrentAccountId()) return []

      const roomTasks = tasksByRoom.value[roomId]
      if (!roomTasks) return []
      const pendingMessageIds = Array.from(
        new Set(
          Object.values(roomTasks)
            .filter((t) => !isAiclawTerminalState(t.state))
            .map((t) => t.messageId)
        )
      )
      if (pendingMessageIds.length === 0) return []

      // 单飞：同房间正在轮询补查时复用在途 Promise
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
      }, AICLAW_STATUS_POLL_INTERVAL_MS)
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
      meta?: { messageId?: string; targetAiclawId?: string }
    ): Promise<AiclawRunRefreshResponseDto | null> => {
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
        if (meta?.messageId && meta?.targetAiclawId) {
          const directKey = makeTaskKey(meta.messageId, meta.targetAiclawId)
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
        const resp = await ctx.api.refreshRoomAiclawRun(roomId, runId, epoch)
        ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Aiclaw.refreshTaskRun')
        if (!isScopeStillValid()) {
          return null
        }

        const outcome = resp.data
        const resolvedKey = findTaskKey()
        const existing = resolvedKey ? tasksByRoom.value[roomId]?.[resolvedKey] : undefined
        const targetMessageId = outcome.inReplyTo || existing?.messageId || meta?.messageId || null

        let mergedAfterRefresh: V2AiclawTaskEntry | null = null
        if (existing) {
          const merged = mergeTaskEntry(
            roomId,
            memberEpoch,
            {
              deliveryId: existing.deliveryId,
              messageId: outcome.inReplyTo || existing.messageId,
              targetAiclawId: existing.targetAiclawId,
              state: outcome.state,
              version: existing.version,
              runId: outcome.runId || existing.runId,
              lastHeartbeatAt: existing.lastHeartbeatAt ?? null,
              // 非终态 refresh 响应绝不强行清除 awaitingConfirmation，留待紧随其后的 status 补查权威覆盖
              awaitingConfirmation:
                outcome.terminal || isAiclawTerminalState(outcome.state) ? false : existing.awaitingConfirmation,
              replyMessageId: outcome.replyMessageId ?? existing.replyMessageId ?? null,
              failureCode: outcome.failureCode ?? existing.failureCode ?? null,
              failureSummary: outcome.failureSummary ?? existing.failureSummary ?? null
            },
            { source: 'refresh' }
          )
          mergedAfterRefresh = merged

          // COMPLETED 且回复消息未在本地时间线中时尝试拉一次最新页；若已被服务端软裁出窗，展示 V1 刷新边界提示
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

        // 阿杰裁定：refresh 返回非终态且本地尚未落终态时，必须立刻补查一次 status 获取权威心跳与 awaitingConfirmation
        const stillNonTerminal =
          !outcome.terminal &&
          !isAiclawTerminalState(outcome.state) &&
          (!mergedAfterRefresh || !isAiclawTerminalState(mergedAfterRefresh.state))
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
          // 第一步：先暂停旧运行态提示、对应条目忙碌标与手动刷新按钮（不删整房、不落终态、不合成 REJECTED_PERMISSION）
          const targetKey =
            resolvedKey ??
            (meta?.messageId && meta?.targetAiclawId ? makeTaskKey(meta.messageId, meta.targetAiclawId) : null)
          if (targetKey) {
            removeBusyEntry(roomId, targetKey)
          }
          patchTaskUi(roomId, resolvedKey, {
            refreshing: false,
            temporarilyPaused: true,
            refreshNotice: null
          })

          // 第二步：立即发起一次定向 status 补查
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
              // 定向 status 临时失败：展示「状态暂无法确认」并恢复可重试入口，禁止永久卡死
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

        // 未知 404 或其他临时错误：绝不推定撤权，保留可重试入口
        const isOther404 = error instanceof V2HttpError && error.status === 404
        patchTaskUi(roomId, resolvedKey, {
          refreshing: false,
          ...(isOther404 ? { statusUnconfirmed: true } : {}),
          refreshNotice: isOther404 ? '状态暂无法确认，可重试刷新' : formatAiclawRefreshError(error)
        })
        throw error
      }
    }

    const getTasksByMessageForRoom = (roomId: string | null): Record<string, V2AiclawTaskEntry[]> => {
      if (!roomId) return {}
      const roomTasks = tasksByRoom.value[roomId]
      if (!roomTasks) return {}
      const grouped: Record<string, V2AiclawTaskEntry[]> = {}
      for (const task of Object.values(roomTasks)) {
        const list = grouped[task.messageId] ?? []
        list.push(task)
        grouped[task.messageId] = list
      }
      for (const list of Object.values(grouped)) {
        list.sort((a, b) => a.targetAiclawId.localeCompare(b.targetAiclawId))
      }
      return grouped
    }

    const getBusyRunsForRoom = (roomId: string | null): V2RoomBusyEntry[] => {
      if (!roomId) return []
      const roomBusy = busyByRoom.value[roomId]
      if (!roomBusy) return []
      return Object.values(roomBusy).sort((a, b) => a.targetAiclawId.localeCompare(b.targetAiclawId))
    }

    const enabledInstances = computed(() => instances.value.filter((i) => i.enabled))

    const reset = () => {
      stopRoomTaskPolling()
      instancesOpGen += 1
      historySessionsGen += 1
      historyRecordsGen += 1
      statusRequestSeq += 1
      roomFenceGenByRoom.clear()
      minAcceptedMemberEpochByRoom.clear()
      doneVersionByRoom.clear()
      lastAppliedStatusSeqByRoom.clear()
      attemptedReplyBackfillByRoom.clear()
      inFlightPollByRoom.clear()

      instances.value = []
      instancesLoaded.value = false
      loadingInstances.value = false
      instancesError.value = null
      lastIssuedSecret.value = null

      clearHistory()

      tasksByRoom.value = {}
      busyByRoom.value = {}
    }

    registerV2EpochResetHandler(reset)

    return {
      instances,
      instancesLoaded,
      enabledInstances,
      loadingInstances,
      instancesError,
      lastIssuedSecret,
      historyAiclawId,
      historySessions,
      historySessionsNextCursor,
      loadingHistorySessions,
      historySessionsError,
      selectedHistorySessionRef,
      historyRecords,
      historyRecordsNextCursor,
      loadingHistoryRecords,
      historyRecordsError,
      tasksByRoom,
      busyByRoom,
      loadInstances,
      createInstance,
      updateInstance,
      toggleInstanceEnabled,
      deleteInstance,
      rotateSecret,
      clearIssuedSecret,
      loadHistorySessions,
      loadHistoryRecords,
      clearHistory,
      clearRoomState,
      ingestMessageDeliveries,
      hydrateRoomActiveRuns,
      handleTaskUpdatedFrame,
      handleRunStatusFrame,
      syncRoomTaskStatuses,
      calibrateRoomPendingTasks,
      calibrateActiveRoomTasks,
      startRoomTaskPolling,
      stopRoomTaskPolling,
      refreshTaskRun,
      getTasksByMessageForRoom,
      getBusyRunsForRoom,
      reset
    }
  },
  V2_STORE_OPTIONS
)
