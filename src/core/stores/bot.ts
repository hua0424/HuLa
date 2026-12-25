import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { notifyBotTerminal } from '@/core/botTerminalNotifier'
import { getV2CoreContext, registerV2EpochResetHandler } from '@/core/context'
import { parseSeqBigInt } from '@/core/seq'
import { V2_STORE_OPTIONS } from '@/core/storeOptions'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2ContactsStore } from '@/core/stores/contacts'
import {
  type ActiveRunSummaryDto,
  type BotAccessResponseDto,
  type BotCreateResponseDto,
  type BotDetail,
  type BotHistorySessionDto,
  type BotHistoryTurnDto,
  type BotRunPhase,
  type BotRunRefreshResponseDto,
  type BotSharePolicy,
  type BotTaskState,
  type BotTaskViewDto,
  type CancelBotTaskResponseDto,
  type ChatRunStatusFramePayload,
  type ChatTaskUpdatedFramePayload,
  type FrameworkModelDto,
  type HostCreateResponseDto,
  type HostRotateSecretResponseDto,
  type HostScanResponseDto,
  type HostSummary,
  isBotAccount,
  isBotRunningState,
  isBotTerminalState,
  parseChatRunProgressPayload,
  resolveRoomDisplayName
} from '@/core/types'
import type { PickedFile } from '@/platform/contracts/file'
import { SessionEpochStaleError, V2HttpError } from '@/platform/contracts/http'
import type { LocalMessageRecord } from '@/platform/contracts/storage'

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

export interface V2IssuedHostSecret {
  hostId: string
  displayName: string
  secretVersion?: number | string
  hostSecret: string
}

export interface V2HostFrameworkModelsEntry {
  hostId: string
  frameworkId: string
  models: FrameworkModelDto[]
  cached: boolean
  fetchedAt: string | null
}

export interface V2BotHistoryError {
  code: string
  status?: number
  message: string
}

export interface V2BotTaskDisplayInfo {
  label: string
  tone: 'neutral' | 'info' | 'warning' | 'success' | 'danger'
  detail?: string
}

export function makeHostFrameworkKey(hostId: string, frameworkId: string): string {
  return `${hostId}::${frameworkId}`
}

export function resolveHistorySessionRoomKey(session: BotHistorySessionDto): string {
  return (session.roomKey || session.sessionRef || session.roomId || '').trim()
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

export function formatHostRpcError(error: unknown): string {
  if (error instanceof V2HttpError) {
    if (error.code === 'FRAMEWORK_UNAVAILABLE') {
      return `目标框架当前不可用 (${error.code}): ${error.message}`
    }
    if (error.code === 'FRAMEWORK_NOT_CONFIGURED') {
      return `尚未配置执行框架 (${error.code}): ${error.message}`
    }
    if (error.code === 'INVALID_RUNTIME_OPTION') {
      return `模型或思考强度配置无效 (${error.code}): ${error.message}`
    }
    if (error.status === 503 || error.code === 'HOST_OFFLINE') {
      return `Host 当前离线，请先启动并连接 Host (503 ${error.code || 'HOST_OFFLINE'})`
    }
    if (error.status === 504 || error.code === 'HOST_SCAN_TIMEOUT') {
      return `Host 扫描或模型拉取超时 (504 ${error.code || 'HOST_SCAN_TIMEOUT'})，请稍后重试`
    }
    return `${error.code}: ${error.message}`
  }
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
    return '请求超时，请检查 Host 连接状态后重试'
  }
  return error instanceof Error ? error.message : String(error)
}

export function classifyBotHistoryError(error: unknown): V2BotHistoryError {
  if (error instanceof V2HttpError) {
    if (error.status === 403 || error.status === 404 || error.code === 'USER_NOT_FOUND') {
      return {
        code: error.code || 'FORBIDDEN',
        status: error.status,
        message: '仅 Bot 主人可查看执行历史，当前账号无权访问或 Bot 已删除'
      }
    }
    if (
      error.status === 503 ||
      error.code === 'HOST_OFFLINE' ||
      error.code === 'HISTORY_CONNECTION_LOST' ||
      error.code === 'ROUTE_UNCERTAIN'
    ) {
      return {
        code: error.code || 'HOST_OFFLINE',
        status: error.status,
        message: 'Host 当前未连接或已离线，无法读取执行历史 (503 HOST_OFFLINE)'
      }
    }
    if (error.status === 504 || error.code === 'HISTORY_QUERY_TIMEOUT') {
      return {
        code: error.code || 'HISTORY_QUERY_TIMEOUT',
        status: error.status,
        message: '查询执行历史超时 (504)，请稍后重试'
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

export function formatBotRefreshError(error: unknown): string {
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
    if (error.status === 503 || error.code === 'HOST_OFFLINE' || error.code === 'RUN_QUERY_INTERRUPTED') {
      return 'Host 离线或连接中断，暂无法刷新 (503 HOST_OFFLINE)'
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

export const useV2BotStore = defineStore(
  'v2-bot',
  () => {
    // === Host 两级管理状态（纯内存态，严禁落盘） ===
    const hosts = ref<HostSummary[]>([])
    const hostsLoaded = ref(false)
    const loadingHosts = ref(false)
    const hostsError = ref<string | null>(null)
    const selectedHostId = ref<string | null>(null)
    const scanningHostIds = ref<Record<string, boolean>>({})
    const lastIssuedHostSecret = ref<V2IssuedHostSecret | null>(null)

    // === Bot 管理状态（纯内存态，严禁落盘） ===
    const bots = ref<BotDetail[]>([])
    const botsLoaded = ref(false)
    const loadingBots = ref(false)
    const botsError = ref<string | null>(null)

    // === 框架模型目录缓存（key = `${hostId}::${frameworkId}`） ===
    const modelsCacheByHostFramework = ref<Record<string, V2HostFrameworkModelsEntry>>({})
    const loadingModelsByKey = ref<Record<string, boolean>>({})
    const modelsErrorByKey = ref<Record<string, string>>({})

    // === 主人在线只读执行历史（纯内存态，严禁写入 SQLite / IndexedDB / localStorage） ===
    const historyBotId = ref<string | null>(null)
    const historySessions = ref<BotHistorySessionDto[]>([])
    const historySessionsNextCursor = ref<string | null>(null)
    const loadingHistorySessions = ref(false)
    const historySessionsError = ref<V2BotHistoryError | null>(null)
    const selectedHistoryRoomKey = ref<string | null>(null)
    const historyTurns = ref<BotHistoryTurnDto[]>([])
    const historyTurnsNextCursor = ref<string | null>(null)
    const loadingHistoryTurns = ref(false)
    const historyTurnsError = ref<V2BotHistoryError | null>(null)

    // === Bot 共享管理状态（纯内存态，严禁落盘，停用 Bot 亦可读可撤权） ===
    const accessBotId = ref<string | null>(null)
    const botAccess = ref<BotAccessResponseDto | null>(null)
    const loadingBotAccess = ref(false)
    const botAccessError = ref<string | null>(null)
    const revokingAccessKeys = ref<Record<string, boolean>>({})

    // === 每房间任务状态（触发人私有，按 messageId::targetBotId 索引） ===
    const tasksByRoom = ref<Record<string, Record<string, V2BotTaskEntry>>>({})
    // === 每房间公开忙碌态（绝不含 runId / deliveryId） ===
    const busyByRoom = ref<Record<string, Record<string, V2RoomBusyEntry>>>({})
    // === 每房间纯内存临时分段进展（按 triggerMessageId::botId 索引，绝不落盘） ===
    const runProgressByRoom = ref<Record<string, Record<string, V2RunProgressEntry>>>({})

    let hostsOpGen = 0
    let botsOpGen = 0
    let botAccessGen = 0
    let historySessionsGen = 0
    let historyTurnsGen = 0
    let globalTaskUpdateSeq = 0
    let statusRequestSeq = 0
    let progressOrderSeq = 0
    const modelsReqGenByKey = new Map<string, number>()

    const roomFenceGenByRoom = new Map<string, number>()
    const minAcceptedMemberEpochByRoom = new Map<string, bigint>()
    const doneVersionByRoom = new Map<string, Map<string, bigint>>()
    const lastAppliedStatusSeqByRoom = new Map<string, Map<string, number>>()
    const attemptedReplyBackfillByRoom = new Map<string, Set<string>>()

    // 当前可见房 60s 单飞补查状态
    let pollingRoomId: string | null = null
    let pollingTimer: ReturnType<typeof setInterval> | null = null
    const inFlightPollByRoom = new Map<string, Promise<V2BotTaskEntry[]>>()

    // === 派生视图 ===
    const botsByHostId = computed<Record<string, BotDetail[]>>(() => {
      const grouped: Record<string, BotDetail[]> = {}
      for (const bot of bots.value) {
        const list = grouped[bot.hostId] ?? []
        list.push(bot)
        grouped[bot.hostId] = list
      }
      return grouped
    })

    const selectedHost = computed<HostSummary | null>(() => {
      if (!selectedHostId.value) return null
      return hosts.value.find((h) => h.hostId === selectedHostId.value) ?? null
    })

    const selectedHostBots = computed<BotDetail[]>(() => {
      if (!selectedHostId.value) return []
      return botsByHostId.value[selectedHostId.value] ?? []
    })

    const enabledBots = computed<BotDetail[]>(() => bots.value.filter((b) => b.enabled))

    /** 跨全部 Host 聚合当前用户所有已启用 Bot ID（供联系人、统一搜索、群快捷邀请消费） */
    const ownedBotIds = computed<string[]>(() => enabledBots.value.map((b) => b.botId))

    /** 跨全部 Host 聚合当前用户全部 Bot ID（含已停用 Bot，专供任务停止权限判断） */
    const allOwnedBotIds = computed<string[]>(() => bots.value.map((b) => b.botId))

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

    const invalidateModelsCacheForHost = (hostId: string) => {
      const prefix = `${hostId}::`
      const nextCache = { ...modelsCacheByHostFramework.value }
      let cacheChanged = false
      for (const key of Object.keys(nextCache)) {
        if (key.startsWith(prefix)) {
          delete nextCache[key]
          cacheChanged = true
        }
      }
      if (cacheChanged) {
        modelsCacheByHostFramework.value = nextCache
      }

      const nextErrors = { ...modelsErrorByKey.value }
      let errChanged = false
      for (const key of Object.keys(nextErrors)) {
        if (key.startsWith(prefix)) {
          delete nextErrors[key]
          errChanged = true
        }
      }
      if (errChanged) {
        modelsErrorByKey.value = nextErrors
      }

      const nextLoading = { ...loadingModelsByKey.value }
      let loadingChanged = false
      for (const key of Object.keys(nextLoading)) {
        if (key.startsWith(prefix)) {
          delete nextLoading[key]
          loadingChanged = true
        }
      }
      if (loadingChanged) {
        loadingModelsByKey.value = nextLoading
      }

      for (const key of Array.from(modelsReqGenByKey.keys())) {
        if (key.startsWith(prefix)) {
          modelsReqGenByKey.set(key, (modelsReqGenByKey.get(key) ?? 0) + 1)
        }
      }
    }

    const stopRoomTaskPolling = () => {
      if (pollingTimer !== null) {
        clearInterval(pollingTimer)
        pollingTimer = null
      }
      pollingRoomId = null
    }

    const clearBotAccess = () => {
      botAccessGen += 1
      accessBotId.value = null
      botAccess.value = null
      loadingBotAccess.value = false
      botAccessError.value = null
      revokingAccessKeys.value = {}
    }

    const clearHistory = () => {
      historySessionsGen += 1
      historyTurnsGen += 1
      historyBotId.value = null
      historySessions.value = []
      historySessionsNextCursor.value = null
      loadingHistorySessions.value = false
      historySessionsError.value = null
      selectedHistoryRoomKey.value = null
      historyTurns.value = []
      historyTurnsNextCursor.value = null
      loadingHistoryTurns.value = false
      historyTurnsError.value = null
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

      if (selectedHistoryRoomKey.value) {
        const activeSession = historySessions.value.find(
          (s) => resolveHistorySessionRoomKey(s) === selectedHistoryRoomKey.value
        )
        if (activeSession?.roomId === roomId || selectedHistoryRoomKey.value === roomId) {
          historyTurnsGen += 1
          selectedHistoryRoomKey.value = null
          historyTurns.value = []
          historyTurnsNextCursor.value = null
          loadingHistoryTurns.value = false
          historyTurnsError.value = null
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

    const clearRunProgressForBotInRoom = (roomId: string, botId: string): void => {
      const roomEntries = runProgressByRoom.value[roomId]
      if (!roomEntries) return
      let changed = false
      const nextRoom: Record<string, V2RunProgressEntry> = {}
      for (const [k, entry] of Object.entries(roomEntries)) {
        if (entry.botId === botId) {
          changed = true
        } else {
          nextRoom[k] = entry
        }
      }
      if (!changed) return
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

    const clearRunProgressForMessages = (
      roomId: string,
      messages: ReadonlyArray<Pick<LocalMessageRecord, 'senderId' | 'senderType' | 'inReplyTo'>>
    ): void => {
      if (!runProgressByRoom.value[roomId] || messages.length === 0) return
      for (const msg of messages) {
        if (!runProgressByRoom.value[roomId]) break
        if (msg.inReplyTo) {
          clearRunProgressEntry(roomId, msg.inReplyTo, msg.senderId)
        } else if (isBotAccount({ id: msg.senderId, accountType: msg.senderType })) {
          clearRunProgressForBotInRoom(roomId, msg.senderId)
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
      const existingFormalReply = (useV2ChatStore().messagesByRoom[payload.roomId] ?? []).some(
        (m) => m.senderId === payload.botId && m.inReplyTo === payload.triggerMessageId
      )
      if (existingFormalReply) {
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

      if (isProgressTerminalState(nextEntry.state)) {
        removeBusyEntry(roomId, key, nextEntry.version)
        clearRunProgressEntry(roomId, nextEntry.messageId, nextEntry.targetBotId)
      } else if (isBotRunningState(nextEntry.state) && !nextEntry.temporarilyPaused) {
        upsertBusyEntry(roomId, memberEpoch, nextEntry.messageId, nextEntry.targetBotId, nextEntry.version)
      }

      return nextEntry
    }

    // === Host 管理 ===

    const selectHost = (hostId: string | null) => {
      selectedHostId.value = hostId
    }

    const loadHosts = async (expectedEpoch?: number): Promise<HostSummary[]> => {
      const ctx = getV2CoreContext()
      const epoch = expectedEpoch ?? ctx.platform.sessionEpoch.current
      if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return []

      const gen = ++hostsOpGen
      loadingHosts.value = true
      hostsError.value = null
      try {
        const resp = await ctx.api.listHosts(epoch)
        ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Bot.loadHosts')
        if (gen !== hostsOpGen) return hosts.value
        const items = Array.isArray(resp.data.items)
          ? resp.data.items.map((item) => ({
              ...item,
              frameworks: Array.isArray(item.frameworks) ? item.frameworks.map((fw) => ({ ...fw })) : []
            }))
          : []
        hosts.value = items
        hostsLoaded.value = true
        if (!selectedHostId.value || !items.some((h) => h.hostId === selectedHostId.value)) {
          selectedHostId.value = items[0]?.hostId ?? null
        }
        return hosts.value
      } catch (error) {
        if (error instanceof SessionEpochStaleError || !ctx.platform.sessionEpoch.isCurrent(epoch)) {
          return []
        }
        if (gen === hostsOpGen) {
          hostsError.value = formatHostRpcError(error)
        }
        throw error
      } finally {
        if (gen === hostsOpGen && ctx.platform.sessionEpoch.isCurrent(epoch)) {
          loadingHosts.value = false
        }
      }
    }

    const createHost = async (input: { displayName: string }): Promise<HostCreateResponseDto> => {
      const ctx = getV2CoreContext()
      const epoch = ctx.platform.sessionEpoch.current
      const resp = await ctx.api.createHost(input, epoch)
      ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Bot.createHost')
      const created: HostSummary = {
        ...resp.data.host,
        frameworks: Array.isArray(resp.data.host.frameworks) ? resp.data.host.frameworks.map((fw) => ({ ...fw })) : []
      }
      hosts.value = [...hosts.value.filter((h) => h.hostId !== created.hostId), created]
      selectedHostId.value = created.hostId
      if (resp.data.hostSecret) {
        lastIssuedHostSecret.value = {
          hostId: created.hostId,
          displayName: created.displayName,
          secretVersion: created.secretVersion,
          hostSecret: resp.data.hostSecret
        }
      }
      return resp.data
    }

    const updateHost = async (
      hostId: string,
      patch: { displayName?: string; enabled?: boolean }
    ): Promise<HostSummary> => {
      const ctx = getV2CoreContext()
      const epoch = ctx.platform.sessionEpoch.current
      const resp = await ctx.api.updateHost(hostId, patch, epoch)
      ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Bot.updateHost')
      const updated: HostSummary = {
        ...resp.data.host,
        frameworks: Array.isArray(resp.data.host.frameworks) ? resp.data.host.frameworks.map((fw) => ({ ...fw })) : []
      }
      hosts.value = hosts.value.some((h) => h.hostId === updated.hostId)
        ? hosts.value.map((h) => (h.hostId === updated.hostId ? updated : h))
        : [...hosts.value, updated]
      return updated
    }

    const deleteHost = async (hostId: string): Promise<void> => {
      const ctx = getV2CoreContext()
      const epoch = ctx.platform.sessionEpoch.current
      await ctx.api.deleteHost(hostId, epoch)
      ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Bot.deleteHost')

      const removedBotIds = new Set(bots.value.filter((b) => b.hostId === hostId).map((b) => b.botId))
      hosts.value = hosts.value.filter((h) => h.hostId !== hostId)
      bots.value = bots.value.filter((b) => b.hostId !== hostId)
      invalidateModelsCacheForHost(hostId)

      if (lastIssuedHostSecret.value?.hostId === hostId) {
        lastIssuedHostSecret.value = null
      }
      if (historyBotId.value && removedBotIds.has(historyBotId.value)) {
        clearHistory()
      }
      if (accessBotId.value && removedBotIds.has(accessBotId.value)) {
        clearBotAccess()
      }
      if (selectedHostId.value === hostId) {
        selectedHostId.value = hosts.value[0]?.hostId ?? null
      }
    }

    const rotateHostSecret = async (hostId: string): Promise<HostRotateSecretResponseDto> => {
      const ctx = getV2CoreContext()
      const epoch = ctx.platform.sessionEpoch.current
      const resp = await ctx.api.rotateHostSecret(hostId, epoch)
      ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Bot.rotateHostSecret')
      const target = hosts.value.find((h) => h.hostId === hostId)
      hosts.value = hosts.value.map((h) => (h.hostId === hostId ? { ...h, secretVersion: resp.data.secretVersion } : h))
      lastIssuedHostSecret.value = {
        hostId: resp.data.hostId,
        displayName: target?.displayName ?? resp.data.hostId,
        secretVersion: resp.data.secretVersion,
        hostSecret: resp.data.hostSecret
      }
      return resp.data
    }

    const scanHost = async (hostId: string): Promise<HostScanResponseDto> => {
      const ctx = getV2CoreContext()
      const epoch = ctx.platform.sessionEpoch.current
      scanningHostIds.value = { ...scanningHostIds.value, [hostId]: true }
      try {
        const resp = await ctx.api.scanHost(hostId, epoch)
        ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Bot.scanHost')
        const scanned = resp.data
        hosts.value = hosts.value.map((h) =>
          h.hostId === hostId
            ? {
                ...h,
                osPlatform: scanned.osPlatform,
                osArch: scanned.osArch,
                frameworks: Array.isArray(scanned.frameworks) ? scanned.frameworks.map((fw) => ({ ...fw })) : [],
                catalogVersion: scanned.catalogVersion
              }
            : h
        )
        // 与服务端清空 models_cache_json 对齐：扫描成功后失效该 Host 的全部本地模型缓存
        invalidateModelsCacheForHost(hostId)
        return scanned
      } finally {
        if (ctx.platform.sessionEpoch.isCurrent(epoch)) {
          const next = { ...scanningHostIds.value }
          delete next[hostId]
          scanningHostIds.value = next
        }
      }
    }

    const loadFrameworkModels = async (
      hostId: string,
      frameworkId: string,
      options: { refresh?: boolean } = {}
    ): Promise<V2HostFrameworkModelsEntry | null> => {
      const ctx = getV2CoreContext()
      const epoch = ctx.platform.sessionEpoch.current
      if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return null

      const key = makeHostFrameworkKey(hostId, frameworkId)
      if (!options.refresh && modelsCacheByHostFramework.value[key]) {
        return modelsCacheByHostFramework.value[key]
      }

      const gen = (modelsReqGenByKey.get(key) ?? 0) + 1
      modelsReqGenByKey.set(key, gen)
      loadingModelsByKey.value = { ...loadingModelsByKey.value, [key]: true }
      if (modelsErrorByKey.value[key]) {
        const nextErr = { ...modelsErrorByKey.value }
        delete nextErr[key]
        modelsErrorByKey.value = nextErr
      }

      try {
        const resp = await ctx.api.listFrameworkModels(
          hostId,
          frameworkId,
          { refresh: Boolean(options.refresh) },
          epoch
        )
        ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Bot.loadFrameworkModels')
        if (modelsReqGenByKey.get(key) !== gen) {
          return modelsCacheByHostFramework.value[key] ?? null
        }
        const entry: V2HostFrameworkModelsEntry = {
          hostId: resp.data.hostId,
          frameworkId: resp.data.frameworkId,
          models: Array.isArray(resp.data.models) ? resp.data.models.map((m) => ({ ...m })) : [],
          cached: Boolean(resp.data.cached),
          fetchedAt: resp.data.fetchedAt ?? null
        }
        modelsCacheByHostFramework.value = {
          ...modelsCacheByHostFramework.value,
          [key]: entry
        }
        return entry
      } catch (error) {
        if (error instanceof SessionEpochStaleError || !ctx.platform.sessionEpoch.isCurrent(epoch)) {
          return null
        }
        if (modelsReqGenByKey.get(key) === gen) {
          modelsErrorByKey.value = {
            ...modelsErrorByKey.value,
            [key]: formatHostRpcError(error)
          }
        }
        throw error
      } finally {
        if (modelsReqGenByKey.get(key) === gen && ctx.platform.sessionEpoch.isCurrent(epoch)) {
          const nextLoading = { ...loadingModelsByKey.value }
          delete nextLoading[key]
          loadingModelsByKey.value = nextLoading
        }
      }
    }

    const clearIssuedHostSecret = () => {
      lastIssuedHostSecret.value = null
    }

    // === Bot 管理 ===

    const loadBots = async (options: { hostId?: string; expectedEpoch?: number } = {}): Promise<BotDetail[]> => {
      const ctx = getV2CoreContext()
      const epoch = options.expectedEpoch ?? ctx.platform.sessionEpoch.current
      if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return []

      const gen = ++botsOpGen
      loadingBots.value = true
      botsError.value = null
      try {
        const resp = await ctx.api.listBots(options.hostId ? { hostId: options.hostId } : {}, epoch)
        ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Bot.loadBots')
        if (gen !== botsOpGen) return bots.value
        const items = Array.isArray(resp.data.items) ? resp.data.items.map((item) => ({ ...item })) : []
        if (options.hostId) {
          bots.value = [...bots.value.filter((b) => b.hostId !== options.hostId), ...items]
        } else {
          bots.value = items
          botsLoaded.value = true
        }
        return bots.value
      } catch (error) {
        if (error instanceof SessionEpochStaleError || !ctx.platform.sessionEpoch.isCurrent(epoch)) {
          return []
        }
        if (gen === botsOpGen) {
          botsError.value = formatHostRpcError(error)
        }
        throw error
      } finally {
        if (gen === botsOpGen && ctx.platform.sessionEpoch.isCurrent(epoch)) {
          loadingBots.value = false
        }
      }
    }

    const loadHostsAndBots = async (expectedEpoch?: number): Promise<void> => {
      await Promise.all([loadHosts(expectedEpoch), loadBots({ expectedEpoch })])
    }

    const createBot = async (input: {
      hostId: string
      displayName: string
      avatarUrl?: string | null
      avatarFile?: PickedFile | null
      description?: string | null
      persona?: string | null
      sharePolicy?: BotSharePolicy
      frameworkId?: string | null
      modelId?: string | null
      reasoningEffort?: string | null
      enabled?: boolean
    }): Promise<BotCreateResponseDto> => {
      const ctx = getV2CoreContext()
      const epoch = ctx.platform.sessionEpoch.current
      let avatarUrl = input.avatarUrl ?? undefined
      if (input.avatarFile) {
        const uploaded = await ctx.platform.file.uploadAvatar({
          file: input.avatarFile,
          sessionEpoch: epoch
        })
        ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Bot.createBot.afterAvatar')
        avatarUrl = uploaded.avatarUrl
      }
      const resp = await ctx.api.createBot(
        {
          hostId: input.hostId,
          displayName: input.displayName,
          avatarUrl,
          description: input.description,
          persona: input.persona,
          sharePolicy: input.sharePolicy,
          frameworkId: input.frameworkId,
          modelId: input.modelId,
          reasoningEffort: input.reasoningEffort,
          enabled: input.enabled
        },
        epoch
      )
      ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Bot.createBot')
      const created: BotDetail = { ...resp.data.bot }
      bots.value = [...bots.value.filter((b) => b.botId !== created.botId), created].sort((a, b) =>
        a.botId.localeCompare(b.botId)
      )
      hosts.value = hosts.value.map((h) =>
        h.hostId === created.hostId ? { ...h, botCount: (botsByHostId.value[h.hostId] ?? []).length } : h
      )
      return resp.data
    }

    const updateBot = async (
      botId: string,
      patch: {
        displayName?: string
        avatarUrl?: string | null
        avatarFile?: PickedFile | null
        description?: string | null
        persona?: string | null
        sharePolicy?: BotSharePolicy
        frameworkId?: string | null
        modelId?: string | null
        reasoningEffort?: string | null
        enabled?: boolean
      }
    ): Promise<BotDetail> => {
      const ctx = getV2CoreContext()
      const epoch = ctx.platform.sessionEpoch.current
      let avatarUrl = patch.avatarUrl
      if (patch.avatarFile) {
        const uploaded = await ctx.platform.file.uploadAvatar({
          file: patch.avatarFile,
          sessionEpoch: epoch
        })
        ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Bot.updateBot.afterAvatar')
        avatarUrl = uploaded.avatarUrl
      }
      const resp = await ctx.api.updateBot(
        botId,
        {
          displayName: patch.displayName,
          avatarUrl,
          description: patch.description,
          persona: patch.persona,
          sharePolicy: patch.sharePolicy,
          frameworkId: patch.frameworkId,
          modelId: patch.modelId,
          reasoningEffort: patch.reasoningEffort,
          enabled: patch.enabled
        },
        epoch
      )
      ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Bot.updateBot')
      const updated: BotDetail = { ...resp.data.bot }
      bots.value = bots.value.some((b) => b.botId === updated.botId)
        ? bots.value.map((b) => (b.botId === updated.botId ? updated : b))
        : [...bots.value, updated]
      // 同步内存态公开资料（严禁写入 persona）
      const contactsStore = useV2ContactsStore()
      const cachedUser = contactsStore.usersById[updated.botId]
      if (cachedUser) {
        contactsStore.cacheUsers([
          {
            ...cachedUser,
            displayName: updated.displayName,
            avatarUrl: updated.avatarUrl,
            ...(updated.description !== undefined ? { description: updated.description } : {})
          }
        ])
      }
      if (!updated.enabled && historyBotId.value === botId) {
        clearHistory()
      }
      return updated
    }

    const updateBotSharePolicy = async (botId: string, sharePolicy: BotSharePolicy): Promise<BotDetail> => {
      return await updateBot(botId, { sharePolicy })
    }

    const loadBotAccess = async (botId: string): Promise<BotAccessResponseDto | null> => {
      const ctx = getV2CoreContext()
      const epoch = ctx.platform.sessionEpoch.current
      if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return null

      const gen = ++botAccessGen
      const switched = accessBotId.value !== botId
      accessBotId.value = botId
      if (switched) {
        botAccess.value = null
      }
      loadingBotAccess.value = true
      botAccessError.value = null
      try {
        const resp = await ctx.api.getBotAccess(botId, epoch)
        ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Bot.loadBotAccess')
        if (gen !== botAccessGen || accessBotId.value !== botId) {
          return botAccess.value
        }
        const normalized: BotAccessResponseDto = {
          friends: Array.isArray(resp.data.friends)
            ? resp.data.friends.map((f) => ({ ...f, user: { ...f.user } }))
            : [],
          groups: Array.isArray(resp.data.groups) ? resp.data.groups.map((g) => ({ ...g })) : []
        }
        botAccess.value = normalized
        return normalized
      } catch (error) {
        if (error instanceof SessionEpochStaleError || !ctx.platform.sessionEpoch.isCurrent(epoch)) {
          return null
        }
        if (gen === botAccessGen && accessBotId.value === botId) {
          botAccessError.value = formatHostRpcError(error)
        }
        throw error
      } finally {
        if (gen === botAccessGen && ctx.platform.sessionEpoch.isCurrent(epoch)) {
          loadingBotAccess.value = false
        }
      }
    }

    const removeBotFromGroup = async (botId: string, roomId: string): Promise<void> => {
      const ctx = getV2CoreContext()
      const epoch = ctx.platform.sessionEpoch.current
      const key = `group:${botId}:${roomId}`
      if (revokingAccessKeys.value[key]) return
      revokingAccessKeys.value = { ...revokingAccessKeys.value, [key]: true }
      try {
        await ctx.api.removeBotFromGroup(botId, roomId, epoch)
        ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Bot.removeBotFromGroup')
        if (accessBotId.value === botId && botAccess.value) {
          botAccess.value = {
            ...botAccess.value,
            groups: botAccess.value.groups.filter((g) => g.roomId !== roomId)
          }
        }
      } finally {
        if (ctx.platform.sessionEpoch.isCurrent(epoch)) {
          const next = { ...revokingAccessKeys.value }
          delete next[key]
          revokingAccessKeys.value = next
        }
      }
    }

    const removeBotFriend = async (botId: string, userId: string): Promise<void> => {
      const ctx = getV2CoreContext()
      const epoch = ctx.platform.sessionEpoch.current
      const key = `friend:${botId}:${userId}`
      if (revokingAccessKeys.value[key]) return
      revokingAccessKeys.value = { ...revokingAccessKeys.value, [key]: true }
      try {
        await ctx.api.removeBotFriend(botId, userId, epoch)
        ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Bot.removeBotFriend')
        if (accessBotId.value === botId && botAccess.value) {
          botAccess.value = {
            ...botAccess.value,
            friends: botAccess.value.friends.filter((f) => f.user.id !== userId)
          }
        }
      } finally {
        if (ctx.platform.sessionEpoch.isCurrent(epoch)) {
          const next = { ...revokingAccessKeys.value }
          delete next[key]
          revokingAccessKeys.value = next
        }
      }
    }

    const toggleBotEnabled = async (botId: string, enabled: boolean): Promise<BotDetail> => {
      return await updateBot(botId, { enabled })
    }

    const deleteBot = async (botId: string): Promise<void> => {
      const ctx = getV2CoreContext()
      const epoch = ctx.platform.sessionEpoch.current
      const existing = bots.value.find((b) => b.botId === botId)
      await ctx.api.deleteBot(botId, epoch)
      ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Bot.deleteBot')
      bots.value = bots.value.filter((b) => b.botId !== botId)
      if (existing) {
        hosts.value = hosts.value.map((h) =>
          h.hostId === existing.hostId
            ? { ...h, botCount: Math.max(0, (botsByHostId.value[h.hostId] ?? []).length) }
            : h
        )
      }
      if (historyBotId.value === botId) {
        clearHistory()
      }
      if (accessBotId.value === botId) {
        clearBotAccess()
      }
    }

    // === 主人在线只读执行历史（严格纯内存） ===

    const loadHistorySessions = async (
      botId: string,
      options: { cursor?: string; limit?: number; reset?: boolean } = {}
    ): Promise<BotHistorySessionDto[]> => {
      const ctx = getV2CoreContext()
      const epoch = ctx.platform.sessionEpoch.current
      if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return []

      const isReset = options.reset || historyBotId.value !== botId || !options.cursor
      const gen = ++historySessionsGen
      if (isReset) {
        historyBotId.value = botId
        historySessions.value = []
        historySessionsNextCursor.value = null
        selectedHistoryRoomKey.value = null
        historyTurns.value = []
        historyTurnsNextCursor.value = null
        historyTurnsError.value = null
      }
      loadingHistorySessions.value = true
      historySessionsError.value = null

      try {
        const resp = await ctx.api.listBotHistorySessions(
          botId,
          { cursor: isReset ? undefined : options.cursor, limit: options.limit ?? 20 },
          epoch
        )
        ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Bot.loadHistorySessions')
        if (gen !== historySessionsGen || historyBotId.value !== botId) {
          return historySessions.value
        }
        const incoming = Array.isArray(resp.data.items) ? resp.data.items : []
        const base = isReset ? [] : historySessions.value
        const byKey = new Map<string, BotHistorySessionDto>()
        for (const item of base) {
          const rk = resolveHistorySessionRoomKey(item)
          if (rk) byKey.set(rk, item)
        }
        for (const item of incoming) {
          const rk = resolveHistorySessionRoomKey(item)
          if (rk) byKey.set(rk, item)
        }
        historySessions.value = Array.from(byKey.values())
        historySessionsNextCursor.value = resp.data.nextCursor ?? null
        return historySessions.value
      } catch (error) {
        if (error instanceof SessionEpochStaleError || !ctx.platform.sessionEpoch.isCurrent(epoch)) {
          return []
        }
        if (gen === historySessionsGen && historyBotId.value === botId) {
          const classified = classifyBotHistoryError(error)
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

    const loadHistoryTurns = async (
      botId: string,
      roomKey: string,
      options: { cursor?: string; limit?: number; reset?: boolean } = {}
    ): Promise<BotHistoryTurnDto[]> => {
      const ctx = getV2CoreContext()
      const epoch = ctx.platform.sessionEpoch.current
      if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return []

      const isReset =
        options.reset || historyBotId.value !== botId || selectedHistoryRoomKey.value !== roomKey || !options.cursor
      const gen = ++historyTurnsGen
      historyBotId.value = botId
      selectedHistoryRoomKey.value = roomKey
      if (isReset) {
        historyTurns.value = []
        historyTurnsNextCursor.value = null
      }
      loadingHistoryTurns.value = true
      historyTurnsError.value = null

      try {
        const resp = await ctx.api.listBotHistoryTurns(
          botId,
          { roomKey, cursor: isReset ? undefined : options.cursor, limit: options.limit ?? 30 },
          epoch
        )
        ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Bot.loadHistoryTurns')
        if (gen !== historyTurnsGen || historyBotId.value !== botId || selectedHistoryRoomKey.value !== roomKey) {
          return historyTurns.value
        }
        const incoming = Array.isArray(resp.data.items) ? resp.data.items : []
        historyTurns.value = isReset ? incoming : [...historyTurns.value, ...incoming]
        historyTurnsNextCursor.value = resp.data.nextCursor ?? null
        return historyTurns.value
      } catch (error) {
        if (error instanceof SessionEpochStaleError || !ctx.platform.sessionEpoch.isCurrent(epoch)) {
          return []
        }
        if (gen === historyTurnsGen && historyBotId.value === botId && selectedHistoryRoomKey.value === roomKey) {
          const classified = classifyBotHistoryError(error)
          historyTurnsError.value = classified
          if (classified.status === 403 || classified.status === 404) {
            historyTurns.value = []
            historyTurnsNextCursor.value = null
          }
        }
        throw error
      } finally {
        if (gen === historyTurnsGen && ctx.platform.sessionEpoch.isCurrent(epoch)) {
          loadingHistoryTurns.value = false
        }
      }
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
        const contactsStore = useV2ContactsStore()
        let botName: string | null = null
        if (room?.roomType === 'GROUP') {
          const member = (chatStore.membersByRoom[payload.roomId] ?? []).find((m) => m.userId === merged.targetBotId)
          if (member) {
            botName = resolveRoomDisplayName(member.nicknameInRoom, member.user.displayName)
          }
        }
        if (!botName) {
          const user = contactsStore.usersById[merged.targetBotId]
          botName =
            user?.displayName ||
            user?.username ||
            bots.value.find((b) => b.botId === merged.targetBotId)?.displayName ||
            (room?.roomType === 'DIRECT' ? room.name : '') ||
            merged.targetBotId
        }
        const title = room?.roomType === 'GROUP' ? `${room.name || room.roomId} · ${botName}` : botName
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

    const cancelBotTask = async (
      roomId: string,
      messageId: string,
      botId: string
    ): Promise<CancelBotTaskResponseDto> => {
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
      return Object.values(roomEntries).sort(
        (a, b) => a.firstSeenOrder - b.firstSeenOrder || a.key.localeCompare(b.key)
      )
    }

    const reset = () => {
      stopRoomTaskPolling()
      hostsOpGen += 1
      botsOpGen += 1
      historySessionsGen += 1
      historyTurnsGen += 1
      statusRequestSeq += 1
      progressOrderSeq = 0
      modelsReqGenByKey.clear()
      roomFenceGenByRoom.clear()
      minAcceptedMemberEpochByRoom.clear()
      doneVersionByRoom.clear()
      lastAppliedStatusSeqByRoom.clear()
      attemptedReplyBackfillByRoom.clear()
      inFlightPollByRoom.clear()

      hosts.value = []
      hostsLoaded.value = false
      loadingHosts.value = false
      hostsError.value = null
      selectedHostId.value = null
      scanningHostIds.value = {}
      lastIssuedHostSecret.value = null

      bots.value = []
      botsLoaded.value = false
      loadingBots.value = false
      botsError.value = null

      modelsCacheByHostFramework.value = {}
      loadingModelsByKey.value = {}
      modelsErrorByKey.value = {}

      clearHistory()
      clearBotAccess()

      tasksByRoom.value = {}
      busyByRoom.value = {}
      runProgressByRoom.value = {}
    }

    registerV2EpochResetHandler(reset)

    return {
      hosts,
      hostsLoaded,
      loadingHosts,
      hostsError,
      selectedHostId,
      selectedHost,
      scanningHostIds,
      lastIssuedHostSecret,
      bots,
      botsLoaded,
      loadingBots,
      botsError,
      botsByHostId,
      selectedHostBots,
      enabledBots,
      ownedBotIds,
      allOwnedBotIds,
      modelsCacheByHostFramework,
      loadingModelsByKey,
      modelsErrorByKey,
      historyBotId,
      historySessions,
      historySessionsNextCursor,
      loadingHistorySessions,
      historySessionsError,
      selectedHistoryRoomKey,
      historyTurns,
      historyTurnsNextCursor,
      loadingHistoryTurns,
      historyTurnsError,
      accessBotId,
      botAccess,
      loadingBotAccess,
      botAccessError,
      revokingAccessKeys,
      tasksByRoom,
      busyByRoom,
      runProgressByRoom,
      selectHost,
      loadHosts,
      createHost,
      updateHost,
      deleteHost,
      rotateHostSecret,
      scanHost,
      loadFrameworkModels,
      clearIssuedHostSecret,
      loadBots,
      loadHostsAndBots,
      createBot,
      updateBot,
      updateBotSharePolicy,
      loadBotAccess,
      removeBotFromGroup,
      removeBotFriend,
      clearBotAccess,
      toggleBotEnabled,
      deleteBot,
      loadHistorySessions,
      loadHistoryTurns,
      clearHistory,
      clearRoomState,
      ingestMessageDeliveries,
      hydrateRoomActiveRuns,
      handleTaskUpdatedFrame,
      handleRunStatusFrame,
      handleRunProgressFrame,
      clearRunProgressForMessages,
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
  },
  V2_STORE_OPTIONS
)
