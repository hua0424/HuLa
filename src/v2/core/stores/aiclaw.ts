import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { getV2CoreContext, registerV2EpochResetHandler } from '@/v2/core/context'
import { parseSeqBigInt } from '@/v2/core/seq'
import { V2_STORE_OPTIONS } from '@/v2/core/storeOptions'
import { useV2ChatStore } from '@/v2/core/stores/chat'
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
} from '@/v2/core/types'
import type { PickedFile } from '@/v2/platform/contracts/file'
import { SessionEpochStaleError, V2HttpError } from '@/v2/platform/contracts/http'

export const HANDOVER_UNCONFIRMED_MS = 5_000
export const HANDOVER_TIMEOUT_MS = 60_000
export const HEARTBEAT_STALE_MS = 180_000

export interface V2AiclawTaskEntry extends AiclawTaskViewDto {
  roomId: string
  memberEpoch: string
  firstSeenAtMs: number
  updatedAtMs: number
  refreshing: boolean
  refreshNotice: string | null
  refreshBlocked: boolean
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
      return '无权刷新该任务或成员代次已变更 (404 RUN_NOT_FOUND)'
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

export function describeAiclawTaskState(task: V2AiclawTaskEntry, nowMs: number = Date.now()): V2AiclawTaskDisplayInfo {
  switch (task.state) {
    case 'OFFLINE':
      return { label: '插件离线（未触发）', tone: 'neutral' }
    case 'ROUTE_UNCERTAIN':
      return { label: '路由不确定（未触发）', tone: 'warning' }
    case 'PENDING_HANDOVER': {
      const deadlineMs = task.handoverDeadline ? Date.parse(task.handoverDeadline) : Number.NaN
      const elapsed = nowMs - task.firstSeenAtMs
      if ((Number.isFinite(deadlineMs) && nowMs > deadlineMs) || elapsed >= HANDOVER_TIMEOUT_MS) {
        return { label: '60s 交接超时', tone: 'danger' }
      }
      if (elapsed >= HANDOVER_UNCONFIRMED_MS) {
        return { label: '5s 未确认送达', tone: 'warning' }
      }
      return { label: '交接中…', tone: 'info' }
    }
    case 'DELIVERY_EXPIRED':
      return { label: '60s 交接超时', tone: 'danger' }
    case 'QUEUED':
    case 'RUNNING': {
      const hbMs = task.lastHeartbeatAt ? Date.parse(task.lastHeartbeatAt) : Number.NaN
      const staleByClock = Number.isFinite(hbMs) && nowMs - hbMs > HEARTBEAT_STALE_MS
      if (task.awaitingConfirmation || staleByClock) {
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
    const roomFenceGenByRoom = new Map<string, number>()
    const minAcceptedMemberEpochByRoom = new Map<string, bigint>()
    const doneVersionByRoom = new Map<string, Map<string, bigint>>()

    const getRoomFenceGen = (roomId: string): number => roomFenceGenByRoom.get(roomId) ?? 0

    const isMemberEpochAccepted = (roomId: string, memberEpoch: string | undefined): boolean => {
      const floor = minAcceptedMemberEpochByRoom.get(roomId)
      const incoming = parseSeqBigInt(memberEpoch || '0')
      if (floor !== undefined && incoming > 0n && incoming < floor) {
        return false
      }
      const chatStore = useV2ChatStore()
      const currentRoom = chatStore.roomsById[roomId]
      if (currentRoom && incoming > 0n && incoming < parseSeqBigInt(currentRoom.memberEpoch || '0')) {
        return false
      }
      return true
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

      if (options?.nextMemberEpoch) {
        const nextFloor = parseSeqBigInt(options.nextMemberEpoch)
        const prevFloor = minAcceptedMemberEpochByRoom.get(roomId) ?? 0n
        if (nextFloor > prevFloor) {
          minAcceptedMemberEpochByRoom.set(roomId, nextFloor)
        }
      } else {
        let maxRevoked = options?.revokedMemberEpoch ? parseSeqBigInt(options.revokedMemberEpoch) : 0n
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
      nowMs: number = Date.now()
    ): V2AiclawTaskEntry | null => {
      if (!incoming.messageId || !incoming.targetAiclawId) return null
      if (!isMemberEpochAccepted(roomId, memberEpoch)) return null

      const key = makeTaskKey(incoming.messageId, incoming.targetAiclawId)
      const roomTasks = tasksByRoom.value[roomId] ?? {}
      const existing = roomTasks[key]

      let nextEntry: V2AiclawTaskEntry
      if (!existing) {
        nextEntry = {
          ...incoming,
          roomId,
          memberEpoch,
          firstSeenAtMs: nowMs,
          updatedAtMs: nowMs,
          refreshing: false,
          refreshNotice: null,
          refreshBlocked: false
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
            refreshing: false
          }
        } else if (!existingTerminal && incomingTerminal) {
          // 规则 3：非终态推进到终态，单调收敛
          nextEntry = {
            ...existing,
            ...incoming,
            roomId,
            memberEpoch,
            runId: incoming.runId ?? existing.runId ?? null,
            firstSeenAtMs: existing.firstSeenAtMs,
            updatedAtMs: nowMs,
            refreshing: false,
            refreshBlocked: incoming.state === 'REJECTED_PERMISSION' ? true : existing.refreshBlocked
          }
        } else {
          // 规则 4：双非终态按 version 与状态序单调前进，丢弃乱序旧帧
          const verCmp = compareVersionStrings(incoming.version, existing.version)
          if (verCmp < 0) {
            return existing
          }
          const shouldAdvanceState =
            verCmp > 0 ||
            nonTerminalStateRank(incoming.state) >= nonTerminalStateRank(existing.state) ||
            incoming.state === 'UNKNOWN_AFTER_RESTART'
          const nextState = shouldAdvanceState ? incoming.state : existing.state
          const nextHeartbeat =
            incoming.lastHeartbeatAt &&
            (!existing.lastHeartbeatAt || incoming.lastHeartbeatAt > existing.lastHeartbeatAt)
              ? incoming.lastHeartbeatAt
              : (existing.lastHeartbeatAt ?? incoming.lastHeartbeatAt ?? null)
          nextEntry = {
            ...existing,
            ...incoming,
            state: nextState,
            version: verCmp >= 0 ? incoming.version : existing.version,
            runId: incoming.runId ?? existing.runId ?? null,
            lastHeartbeatAt: nextHeartbeat,
            awaitingConfirmation:
              incoming.awaitingConfirmation !== undefined
                ? incoming.awaitingConfirmation
                : existing.awaitingConfirmation,
            roomId,
            memberEpoch,
            firstSeenAtMs: existing.firstSeenAtMs,
            updatedAtMs: nowMs,
            refreshing: existing.refreshing,
            refreshNotice: existing.refreshNotice,
            refreshBlocked: existing.refreshBlocked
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
      } else if (isAiclawRunningState(nextEntry.state)) {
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

    // === 任务状态、群忙碌与手动刷新 ===

    const ingestMessageDeliveries = (
      roomId: string,
      memberEpoch: string,
      messageId: string,
      deliveries: AiclawTaskViewDto[],
      expectedEpoch?: number
    ): void => {
      const ctx = getV2CoreContext()
      const epoch = expectedEpoch ?? ctx.platform.sessionEpoch.current
      if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return
      if (!isMemberEpochAccepted(roomId, memberEpoch)) return

      for (const item of deliveries) {
        if (!item || typeof item !== 'object') continue
        mergeTaskEntry(roomId, memberEpoch, {
          ...item,
          messageId: item.messageId || messageId
        })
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
      if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return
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

    const handleTaskUpdatedFrame = (payload: ChatTaskUpdatedFramePayload, epoch: number): void => {
      const ctx = getV2CoreContext()
      if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return
      if (!payload?.roomId || !payload?.task?.targetAiclawId) return
      if (!isMemberEpochAccepted(payload.roomId, payload.memberEpoch)) return

      const chatStore = useV2ChatStore()
      const currentRoom = chatStore.roomsById[payload.roomId]
      if (
        currentRoom &&
        payload.memberEpoch &&
        parseSeqBigInt(payload.memberEpoch) > parseSeqBigInt(currentRoom.memberEpoch || '0')
      ) {
        clearRoomState(payload.roomId, { nextMemberEpoch: payload.memberEpoch })
      }

      mergeTaskEntry(payload.roomId, payload.memberEpoch || currentRoom?.memberEpoch || '1', {
        ...payload.task,
        messageId: payload.task.messageId || payload.messageId
      })
    }

    const handleRunStatusFrame = (payload: ChatRunStatusFramePayload, epoch: number): void => {
      const ctx = getV2CoreContext()
      if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return
      if (!payload?.roomId || !payload?.messageId || !payload?.targetAiclawId) return
      if (!isMemberEpochAccepted(payload.roomId, payload.memberEpoch)) return

      const chatStore = useV2ChatStore()
      const currentRoom = chatStore.roomsById[payload.roomId]
      if (
        currentRoom &&
        payload.memberEpoch &&
        parseSeqBigInt(payload.memberEpoch) > parseSeqBigInt(currentRoom.memberEpoch || '0')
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
        upsertBusyEntry(
          payload.roomId,
          payload.memberEpoch || currentRoom?.memberEpoch || '1',
          payload.messageId,
          payload.targetAiclawId,
          payload.version || '0'
        )
      }
    }

    const syncRoomTaskStatuses = async (
      roomId: string,
      messageIds: string[],
      expectedEpoch?: number
    ): Promise<V2AiclawTaskEntry[]> => {
      const ctx = getV2CoreContext()
      const epoch = expectedEpoch ?? ctx.platform.sessionEpoch.current
      if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return []
      const uniqueIds = Array.from(new Set(messageIds.map((id) => id.trim()).filter(Boolean))).slice(0, 50)
      if (uniqueIds.length === 0) return []

      const chatStore = useV2ChatStore()
      const room = chatStore.roomsById[roomId]
      const memberEpoch = room?.memberEpoch ?? '1'
      if (!isMemberEpochAccepted(roomId, memberEpoch)) return []
      const capturedFence = getRoomFenceGen(roomId)

      try {
        const resp = await ctx.api.queryRoomAiclawTaskStatuses(roomId, uniqueIds, epoch)
        ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Aiclaw.syncRoomTaskStatuses')
        if (getRoomFenceGen(roomId) !== capturedFence || !isMemberEpochAccepted(roomId, memberEpoch)) {
          return []
        }
        const items = Array.isArray(resp.data?.items) ? resp.data.items : []
        const merged: V2AiclawTaskEntry[] = []
        for (const item of items) {
          const entry = mergeTaskEntry(roomId, memberEpoch, item)
          if (entry) merged.push(entry)
        }
        return merged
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

    const refreshTaskRun = async (
      roomId: string,
      runId: string,
      meta?: { messageId?: string; targetAiclawId?: string }
    ): Promise<AiclawRunRefreshResponseDto | null> => {
      const ctx = getV2CoreContext()
      const epoch = ctx.platform.sessionEpoch.current
      if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return null

      const chatStore = useV2ChatStore()
      const room = chatStore.roomsById[roomId]
      const memberEpoch = room?.memberEpoch ?? '1'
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

      const patchTaskUi = (key: string | null, patch: Partial<V2AiclawTaskEntry>) => {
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

      const initialKey = findTaskKey()
      patchTaskUi(initialKey, { refreshing: true, refreshNotice: null })

      try {
        const resp = await ctx.api.refreshRoomAiclawRun(roomId, runId, epoch)
        ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Aiclaw.refreshTaskRun')
        if (getRoomFenceGen(roomId) !== capturedFence || !isMemberEpochAccepted(roomId, memberEpoch)) {
          return null
        }

        const outcome = resp.data
        const resolvedKey = findTaskKey()
        const existing = resolvedKey ? tasksByRoom.value[roomId]?.[resolvedKey] : undefined

        if (existing) {
          const merged = mergeTaskEntry(roomId, existing.memberEpoch, {
            deliveryId: existing.deliveryId,
            messageId: outcome.inReplyTo || existing.messageId,
            targetAiclawId: existing.targetAiclawId,
            state: outcome.state,
            version: existing.version,
            runId: outcome.runId || existing.runId,
            lastHeartbeatAt: existing.lastHeartbeatAt ?? null,
            awaitingConfirmation: outcome.terminal ? false : existing.awaitingConfirmation,
            replyMessageId: outcome.replyMessageId ?? existing.replyMessageId ?? null,
            failureCode: outcome.failureCode ?? existing.failureCode ?? null,
            failureSummary: outcome.failureSummary ?? existing.failureSummary ?? null
          })

          // COMPLETED 且回复消息未在本地时间线中时尝试拉一次最新页；若已被服务端软裁出窗，展示 V1 刷新边界提示
          if (merged?.state === 'COMPLETED' && merged.replyMessageId) {
            const hasReplyLocally = () =>
              (chatStore.messagesByRoom[roomId] ?? []).some((m) => m.messageId === merged.replyMessageId)
            if (!hasReplyLocally()) {
              await chatStore.loadRoomMessagesPage(roomId, { limit: 50, expectedEpoch: epoch }).catch(() => {})
              if (!ctx.platform.sessionEpoch.isCurrent(epoch) || getRoomFenceGen(roomId) !== capturedFence) {
                return null
              }
              if (!hasReplyLocally()) {
                patchTaskUi(resolvedKey, {
                  refreshing: false,
                  refreshNotice: '该回复已发布，请从本机历史或主人框架历史查看'
                })
              }
            }
          }
        }

        patchTaskUi(resolvedKey, { refreshing: false })
        return outcome
      } catch (error) {
        if (error instanceof SessionEpochStaleError || !ctx.platform.sessionEpoch.isCurrent(epoch)) {
          return null
        }
        if (getRoomFenceGen(roomId) !== capturedFence) {
          return null
        }
        if (isRoomForbiddenError(error)) {
          await chatStore.evictRoomLocalState(roomId, epoch)
          return null
        }
        const resolvedKey = findTaskKey()
        const isNotFound = error instanceof V2HttpError && error.status === 404 && error.code === 'RUN_NOT_FOUND'
        if (isNotFound && resolvedKey) {
          removeBusyEntry(roomId, resolvedKey)
          patchTaskUi(resolvedKey, {
            refreshing: false,
            refreshBlocked: true,
            refreshNotice: formatAiclawRefreshError(error)
          })
        } else {
          patchTaskUi(resolvedKey, {
            refreshing: false,
            refreshNotice: formatAiclawRefreshError(error)
          })
        }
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
      instancesOpGen += 1
      historySessionsGen += 1
      historyRecordsGen += 1
      roomFenceGenByRoom.clear()
      minAcceptedMemberEpochByRoom.clear()
      doneVersionByRoom.clear()

      instances.value = []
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
      refreshTaskRun,
      getTasksByMessageForRoom,
      getBusyRunsForRoom,
      reset
    }
  },
  V2_STORE_OPTIONS
)
