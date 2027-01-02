import { defineStore } from 'pinia'
import { computed, toRef } from 'vue'
import { useV2BotAdminStore } from './botAdmin'
import { useV2BotRuntimeStore } from './botRuntime'

export * from './botAdmin'
export * from './botRuntime'

/**
 * Pinia 3.0.4 薄兼容门面：
 * - 所有可写状态通过 toRef 显式双向转发，保障直接赋值、嵌套写/删与 storeToRefs 实时同步；
 * - 所有只读派生 getter 通过 computed 显式转发，避免污染 Pinia 3 的可写 $state；
 * - 严禁重复注册 registerV2EpochResetHandler（由 botAdmin / botRuntime 各自注册）。
 */
export const useV2BotStore = defineStore('v2-bot', () => {
  const admin = useV2BotAdminStore()
  const runtime = useV2BotRuntimeStore()

  const clearRoomState = (
    roomId: string,
    options?: { revokedMemberEpoch?: string; nextMemberEpoch?: string }
  ): void => {
    runtime.clearRoomState(roomId, options)
    admin.clearHistoryForRoom(roomId)
  }

  const reset = () => {
    admin.reset()
    runtime.reset()
  }

  return {
    // === Writable state (admin) ===
    hosts: toRef(admin, 'hosts'),
    hostsLoaded: toRef(admin, 'hostsLoaded'),
    loadingHosts: toRef(admin, 'loadingHosts'),
    hostsError: toRef(admin, 'hostsError'),
    selectedHostId: toRef(admin, 'selectedHostId'),
    scanningHostIds: toRef(admin, 'scanningHostIds'),
    lastIssuedHostSecret: toRef(admin, 'lastIssuedHostSecret'),
    bots: toRef(admin, 'bots'),
    botsLoaded: toRef(admin, 'botsLoaded'),
    loadingBots: toRef(admin, 'loadingBots'),
    botsError: toRef(admin, 'botsError'),
    modelsCacheByHostFramework: toRef(admin, 'modelsCacheByHostFramework'),
    loadingModelsByKey: toRef(admin, 'loadingModelsByKey'),
    modelsErrorByKey: toRef(admin, 'modelsErrorByKey'),
    historyBotId: toRef(admin, 'historyBotId'),
    historySessions: toRef(admin, 'historySessions'),
    historySessionsNextCursor: toRef(admin, 'historySessionsNextCursor'),
    loadingHistorySessions: toRef(admin, 'loadingHistorySessions'),
    historySessionsError: toRef(admin, 'historySessionsError'),
    selectedHistoryRoomKey: toRef(admin, 'selectedHistoryRoomKey'),
    historyTurns: toRef(admin, 'historyTurns'),
    historyTurnsNextCursor: toRef(admin, 'historyTurnsNextCursor'),
    loadingHistoryTurns: toRef(admin, 'loadingHistoryTurns'),
    historyTurnsError: toRef(admin, 'historyTurnsError'),
    accessBotId: toRef(admin, 'accessBotId'),
    botAccess: toRef(admin, 'botAccess'),
    loadingBotAccess: toRef(admin, 'loadingBotAccess'),
    botAccessError: toRef(admin, 'botAccessError'),
    revokingAccessKeys: toRef(admin, 'revokingAccessKeys'),
    botRuntimeMetaByKey: toRef(admin, 'botRuntimeMetaByKey'),
    loadingBotRuntimeByKey: toRef(admin, 'loadingBotRuntimeByKey'),
    botRuntimeErrorByKey: toRef(admin, 'botRuntimeErrorByKey'),

    // === Writable state (runtime) ===
    tasksByRoom: toRef(runtime, 'tasksByRoom'),
    busyByRoom: toRef(runtime, 'busyByRoom'),
    runProgressByRoom: toRef(runtime, 'runProgressByRoom'),

    // === Read-only derived getters (computed, excluded from writable $state) ===
    selectedHost: computed(() => admin.selectedHost),
    botsByHostId: computed(() => admin.botsByHostId),
    selectedHostBots: computed(() => admin.selectedHostBots),
    enabledBots: computed(() => admin.enabledBots),
    ownedBotIds: computed(() => admin.ownedBotIds),
    allOwnedBotIds: computed(() => admin.allOwnedBotIds),

    // === Actions (admin) ===
    selectHost: admin.selectHost,
    loadHosts: admin.loadHosts,
    createHost: admin.createHost,
    updateHost: admin.updateHost,
    deleteHost: admin.deleteHost,
    rotateHostSecret: admin.rotateHostSecret,
    scanHost: admin.scanHost,
    loadFrameworkModels: admin.loadFrameworkModels,
    loadBotRuntimeMeta: admin.loadBotRuntimeMeta,
    clearIssuedHostSecret: admin.clearIssuedHostSecret,
    loadBots: admin.loadBots,
    loadHostsAndBots: admin.loadHostsAndBots,
    createBot: admin.createBot,
    updateBot: admin.updateBot,
    updateBotSharePolicy: admin.updateBotSharePolicy,
    loadBotAccess: admin.loadBotAccess,
    removeBotFromGroup: admin.removeBotFromGroup,
    removeBotFriend: admin.removeBotFriend,
    clearBotAccess: admin.clearBotAccess,
    toggleBotEnabled: admin.toggleBotEnabled,
    deleteBot: admin.deleteBot,
    loadHistorySessions: admin.loadHistorySessions,
    loadHistoryTurns: admin.loadHistoryTurns,
    clearHistory: admin.clearHistory,

    // === Actions (runtime & composite) ===
    clearRoomState,
    ingestMessageDeliveries: runtime.ingestMessageDeliveries,
    hydrateRoomActiveRuns: runtime.hydrateRoomActiveRuns,
    handleTaskUpdatedFrame: runtime.handleTaskUpdatedFrame,
    handleRunStatusFrame: runtime.handleRunStatusFrame,
    handleRunProgressFrame: runtime.handleRunProgressFrame,
    clearAllRunProgress: runtime.clearAllRunProgress,
    syncRoomTaskStatuses: runtime.syncRoomTaskStatuses,
    calibrateRoomPendingTasks: runtime.calibrateRoomPendingTasks,
    calibrateActiveRoomTasks: runtime.calibrateActiveRoomTasks,
    startRoomTaskPolling: runtime.startRoomTaskPolling,
    stopRoomTaskPolling: runtime.stopRoomTaskPolling,
    refreshTaskRun: runtime.refreshTaskRun,
    cancelBotTask: runtime.cancelBotTask,
    getTasksByMessageForRoom: runtime.getTasksByMessageForRoom,
    getBusyRunsForRoom: runtime.getBusyRunsForRoom,
    getRunProgressForRoom: runtime.getRunProgressForRoom,
    reset
  }
})
