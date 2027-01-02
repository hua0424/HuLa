import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { getV2CoreContext, registerV2EpochResetHandler } from '@/core/context'
import { classifyBotHistoryError, formatHostRpcError, type V2BotHistoryError } from '@/core/errorMessages'
import { useV2ContactsStore } from '@/core/stores/contacts'
import { onStoreEvent } from '@/core/stores/storeEvents'
import type {
  BotAccessResponseDto,
  BotCreateResponseDto,
  BotDetail,
  BotHistorySessionDto,
  BotHistoryTurnDto,
  BotRuntimeMetaDto,
  BotSharePolicy,
  FrameworkModelDto,
  HostCreateResponseDto,
  HostRotateSecretResponseDto,
  HostScanResponseDto,
  HostSummary
} from '@/core/types'
import type { PickedFile } from '@/platform/contracts/file'
import { SessionEpochStaleError } from '@/platform/contracts/http'

export { classifyBotHistoryError, formatHostRpcError, type V2BotHistoryError } from '@/core/errorMessages'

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

export function makeHostFrameworkKey(hostId: string, frameworkId: string): string {
  return `${hostId}::${frameworkId}`
}

export function makeBotRuntimeMetaKey(botId: string, roomId?: string | null): string {
  return `${botId}::${roomId?.trim() || ''}`
}

export function resolveHistorySessionRoomKey(session: BotHistorySessionDto): string {
  return (session.roomKey || session.sessionRef || session.roomId || '').trim()
}

export const useV2BotAdminStore = defineStore('v2-bot-admin', () => {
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

  // === 非主人只读运行元数据缓存（key = `${botId}::${roomId || ''}`，严格仅含 frameworkId/modelId/reasoningEffort） ===
  const botRuntimeMetaByKey = ref<Record<string, BotRuntimeMetaDto>>({})
  const loadingBotRuntimeByKey = ref<Record<string, boolean>>({})
  const botRuntimeErrorByKey = ref<Record<string, string>>({})

  let hostsOpGen = 0
  let botsOpGen = 0
  let botAccessGen = 0
  let historySessionsGen = 0
  let historyTurnsGen = 0
  const modelsReqGenByKey = new Map<string, number>()
  const botRuntimeReqGenByKey = new Map<string, number>()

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

  const clearHistoryForRoom = (roomId: string): void => {
    if (!selectedHistoryRoomKey.value) return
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
      const resp = await ctx.api.listFrameworkModels(hostId, frameworkId, { refresh: Boolean(options.refresh) }, epoch)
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
        friends: Array.isArray(resp.data.friends) ? resp.data.friends.map((f) => ({ ...f, user: { ...f.user } })) : [],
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
        h.hostId === existing.hostId ? { ...h, botCount: Math.max(0, (botsByHostId.value[h.hostId] ?? []).length) } : h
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

  const loadBotRuntimeMeta = async (botId: string, roomId?: string | null): Promise<BotRuntimeMetaDto | null> => {
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return null

    const trimmedRoomId = roomId?.trim() || undefined
    const key = makeBotRuntimeMetaKey(botId, trimmedRoomId)
    const gen = (botRuntimeReqGenByKey.get(key) ?? 0) + 1
    botRuntimeReqGenByKey.set(key, gen)
    loadingBotRuntimeByKey.value = { ...loadingBotRuntimeByKey.value, [key]: true }
    if (botRuntimeErrorByKey.value[key]) {
      const nextErr = { ...botRuntimeErrorByKey.value }
      delete nextErr[key]
      botRuntimeErrorByKey.value = nextErr
    }

    try {
      const resp = await ctx.api.getBotRuntimeMeta(botId, trimmedRoomId, epoch)
      ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Bot.loadBotRuntimeMeta')
      if (botRuntimeReqGenByKey.get(key) !== gen) {
        return botRuntimeMetaByKey.value[key] ?? null
      }
      const normalized: BotRuntimeMetaDto = {
        botId: resp.data.botId,
        ...(resp.data.roomId ? { roomId: resp.data.roomId } : {}),
        frameworkId: resp.data.frameworkId ?? null,
        modelId: resp.data.modelId ?? null,
        reasoningEffort: resp.data.reasoningEffort ?? null
      }
      botRuntimeMetaByKey.value = {
        ...botRuntimeMetaByKey.value,
        [key]: normalized
      }
      return normalized
    } catch (error) {
      if (error instanceof SessionEpochStaleError || !ctx.platform.sessionEpoch.isCurrent(epoch)) {
        return null
      }
      if (botRuntimeReqGenByKey.get(key) === gen) {
        botRuntimeErrorByKey.value = {
          ...botRuntimeErrorByKey.value,
          [key]: formatHostRpcError(error)
        }
      }
      throw error
    } finally {
      if (botRuntimeReqGenByKey.get(key) === gen && ctx.platform.sessionEpoch.isCurrent(epoch)) {
        const nextLoading = { ...loadingBotRuntimeByKey.value }
        delete nextLoading[key]
        loadingBotRuntimeByKey.value = nextLoading
      }
    }
  }

  const reset = () => {
    hostsOpGen += 1
    botsOpGen += 1
    historySessionsGen += 1
    historyTurnsGen += 1
    modelsReqGenByKey.clear()
    botRuntimeReqGenByKey.clear()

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

    botRuntimeMetaByKey.value = {}
    loadingBotRuntimeByKey.value = {}
    botRuntimeErrorByKey.value = {}

    clearHistory()
    clearBotAccess()
  }

  onStoreEvent('room:evicted', 'botAdmin', ({ roomId }) => {
    clearHistoryForRoom(roomId)
  })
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
    botRuntimeMetaByKey,
    loadingBotRuntimeByKey,
    botRuntimeErrorByKey,
    selectHost,
    loadHosts,
    createHost,
    updateHost,
    deleteHost,
    rotateHostSecret,
    scanHost,
    loadFrameworkModels,
    loadBotRuntimeMeta,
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
    clearHistoryForRoom,
    reset
  }
})
