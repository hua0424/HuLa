import { computed, onBeforeUnmount, onMounted, type Ref, ref, watch } from 'vue'
import { useMobileBackEntry } from '@/components/useMobileBackStack'
import { resolveV2Endpoints } from '@/config/deployment'
import { resolveAvatarDisplayUrl } from '@/core/api'
import { copyTextToClipboard } from '@/core/clipboard'
import { getV2CoreContext } from '@/core/context'
import { formatHostRpcError } from '@/core/errorMessages'
import { useV2BotAdminStore } from '@/core/stores/botAdmin'
import { useV2ContactsStore } from '@/core/stores/contacts'
import { useV2SessionStore } from '@/core/stores/session'
import {
  type BotDetail,
  type BotSharePolicy,
  type HostFrameworkDto,
  type HostSummary,
  normalizeBotSharePolicy
} from '@/core/types'
import { SessionEpochStaleError } from '@/platform/contracts/http'

export type V2BotMobileStage = 'hosts' | 'bots'

export type V2BotConfigTarget = { mode: 'create' } | { mode: 'edit'; bot: BotDetail }

export const SHARE_POLICY_OPTIONS: Array<{ value: BotSharePolicy; label: string }> = [
  { value: 'PRIVATE', label: '私有' },
  { value: 'APPROVAL', label: '需审批' },
  { value: 'PUBLIC', label: '公开' }
]

export function getInstalledFrameworks(host: HostSummary): HostFrameworkDto[] {
  return (host.frameworks ?? []).filter((fw) => fw.installed === true)
}

export function formatHostOsArch(osPlatform: string | null | undefined, osArch: string | null | undefined): string {
  const rawOs = (osPlatform || '').trim().toLowerCase()
  const osLabel =
    rawOs === 'win32' || rawOs === 'windows'
      ? 'Windows'
      : rawOs === 'darwin' || rawOs === 'macos'
        ? 'macOS'
        : rawOs === 'linux'
          ? 'Linux'
          : (osPlatform || '').trim()
  const archLabel = (osArch || '').trim()
  const combined = [osLabel, archLabel].filter(Boolean).join(' ')
  return combined || '待连接上报'
}

export function useV2BotManagement(desktopLayout: Ref<boolean>) {
  const sessionStore = useV2SessionStore()
  const botAdminStore = useV2BotAdminStore()
  const contactsStore = useV2ContactsStore()

  // 移动端两级钻取状态（仅内存态，默认 L1 Host 列表；初始化数据水合绝不自动钻入 L2）
  const mobileStage = ref<V2BotMobileStage>('hosts')
  const activeMobileHostId = ref<string | null>(null)
  const configTarget = ref<V2BotConfigTarget | null>(null)

  const feedback = ref<string | null>(null)
  const actionError = ref<string | null>(null)

  // 溢出菜单互斥状态
  const openHostMenuId = ref<string | null>(null)
  const openBotMenuId = ref<string | null>(null)

  // Bot 卡片行操作态
  const busyBotId = ref<string | null>(null)
  const addingFriendId = ref<string | null>(null)
  const confirmDeleteBotId = ref<string | null>(null)
  const updatingSharePolicyByBotId = ref<Record<string, boolean>>({})
  const sharePolicyErrorByBotId = ref<Record<string, string>>({})

  const selectedHost = computed(() => botAdminStore.selectedHost)
  const selectedHostBots = computed(() => botAdminStore.selectedHostBots)

  const apiBaseUrl = computed(() => {
    try {
      const ctx = getV2CoreContext()
      return resolveV2Endpoints({ runtimePlatform: ctx.platform.runtime.runtimePlatform }).apiBaseUrl
    } catch {
      return '/api'
    }
  })

  const resolveBotAvatar = (avatarUrl: string | null | undefined): string | null =>
    resolveAvatarDisplayUrl(avatarUrl, apiBaseUrl.value)

  const isBotFriend = (botId: string) => Boolean(contactsStore.contactByUserId[botId])

  const closeOverflowMenus = () => {
    openHostMenuId.value = null
    openBotMenuId.value = null
  }

  const toggleHostMenu = (hostId: string) => {
    openBotMenuId.value = null
    openHostMenuId.value = openHostMenuId.value === hostId ? null : hostId
  }

  const toggleBotMenu = (botId: string) => {
    openHostMenuId.value = null
    openBotMenuId.value = openBotMenuId.value === botId ? null : botId
  }

  const closeBotConfig = () => {
    configTarget.value = null
  }

  const returnToMobileHosts = () => {
    closeOverflowMenus()
    closeBotConfig()
    botAdminStore.clearBotAccess()
    botAdminStore.clearHistory()
    confirmDeleteBotId.value = null
    activeMobileHostId.value = null
    mobileStage.value = 'hosts'
  }

  useMobileBackEntry(
    () => !desktopLayout.value && mobileStage.value === 'bots',
    () => {
      returnToMobileHosts()
    }
  )

  useMobileBackEntry(
    () =>
      !desktopLayout.value &&
      (configTarget.value !== null || Boolean(botAdminStore.accessBotId) || Boolean(botAdminStore.historyBotId)),
    () => {
      if (configTarget.value !== null) {
        closeBotConfig()
        return
      }
      if (botAdminStore.accessBotId) {
        botAdminStore.clearBotAccess()
        return
      }
      if (botAdminStore.historyBotId) {
        botAdminStore.clearHistory()
      }
    }
  )

  const resetLocalUiState = () => {
    feedback.value = null
    actionError.value = null
    closeOverflowMenus()
    busyBotId.value = null
    addingFriendId.value = null
    confirmDeleteBotId.value = null
    updatingSharePolicyByBotId.value = {}
    sharePolicyErrorByBotId.value = {}
    closeBotConfig()
    activeMobileHostId.value = null
    mobileStage.value = 'hosts'
  }

  const handleGlobalKeydown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return
    if (openHostMenuId.value || openBotMenuId.value) {
      closeOverflowMenus()
      return
    }
    if (configTarget.value !== null) {
      closeBotConfig()
      return
    }
    if (botAdminStore.accessBotId) {
      botAdminStore.clearBotAccess()
      return
    }
    if (botAdminStore.historyBotId) {
      botAdminStore.clearHistory()
    }
  }

  watch(
    () => sessionStore.sessionEpoch,
    () => {
      resetLocalUiState()
    }
  )

  // L2 选中 Host 被删除或失效时自动回退 L1
  watch([() => botAdminStore.hosts, () => botAdminStore.selectedHostId, mobileStage], ([nextHosts]) => {
    if (mobileStage.value !== 'bots') return
    const hostMissing =
      !selectedHost.value ||
      (activeMobileHostId.value !== null && !nextHosts.some((h) => h.hostId === activeMobileHostId.value))
    if (hostMissing) {
      returnToMobileHosts()
    }
  })

  // L3 正在查看/编辑的 Bot 被删除时自动关闭子视图并回退 L2
  watch(
    () => botAdminStore.bots,
    (nextBots) => {
      const botIds = new Set(nextBots.map((b) => b.botId))
      if (configTarget.value?.mode === 'edit' && !botIds.has(configTarget.value.bot.botId)) {
        closeBotConfig()
      }
      if (botAdminStore.accessBotId && !botIds.has(botAdminStore.accessBotId)) {
        botAdminStore.clearBotAccess()
      }
      if (botAdminStore.historyBotId && !botIds.has(botAdminStore.historyBotId)) {
        botAdminStore.clearHistory()
      }
      if (confirmDeleteBotId.value && !botIds.has(confirmDeleteBotId.value)) {
        confirmDeleteBotId.value = null
      }
    }
  )

  onMounted(() => {
    window.addEventListener('keydown', handleGlobalKeydown)
    if (sessionStore.isAuthenticated) {
      void botAdminStore.loadHostsAndBots().catch(() => {})
    }
  })

  onBeforeUnmount(() => {
    window.removeEventListener('keydown', handleGlobalKeydown)
    botAdminStore.clearIssuedHostSecret()
    botAdminStore.clearBotAccess()
    botAdminStore.clearHistory()
  })

  const refreshAll = async () => {
    feedback.value = null
    actionError.value = null
    try {
      await botAdminStore.loadHostsAndBots()
    } catch (error) {
      actionError.value = formatHostRpcError(error)
    }
  }

  const handleSelectHost = (hostId: string) => {
    closeOverflowMenus()
    if (botAdminStore.selectedHostId !== hostId) {
      closeBotConfig()
      botAdminStore.clearBotAccess()
      botAdminStore.clearHistory()
      confirmDeleteBotId.value = null
    }
    botAdminStore.selectHost(hostId)
    if (!desktopLayout.value) {
      activeMobileHostId.value = hostId
      mobileStage.value = 'bots'
    }
  }

  const handleHostDeleted = (hostId: string) => {
    closeBotConfig()
    if (
      !desktopLayout.value &&
      mobileStage.value === 'bots' &&
      (activeMobileHostId.value === hostId || botAdminStore.selectedHostId === hostId)
    ) {
      returnToMobileHosts()
    }
  }

  const handleScanHost = async (host: HostSummary) => {
    if (botAdminStore.scanningHostIds[host.hostId]) return
    closeOverflowMenus()
    feedback.value = null
    actionError.value = null
    try {
      const scanned = await botAdminStore.scanHost(host.hostId)
      const installedCount = (scanned.frameworks ?? []).filter((fw) => fw.installed).length
      feedback.value = `已完成 Host「${host.displayName}」环境扫描，发现 ${installedCount} 个已安装框架`
    } catch (error) {
      actionError.value = formatHostRpcError(error)
    }
  }

  const copyIssuedHostSecret = async () => {
    const secret = botAdminStore.lastIssuedHostSecret?.hostSecret
    if (!secret) return
    const copied = await copyTextToClipboard(secret)
    feedback.value = copied ? 'Host 密钥已复制到剪贴板' : '复制失败，请手动选中复制'
  }

  const dismissIssuedHostSecret = () => {
    botAdminStore.clearIssuedHostSecret()
  }

  const openCreateBotForm = () => {
    if (!selectedHost.value || !selectedHost.value.online) return
    closeOverflowMenus()
    botAdminStore.clearHistory()
    botAdminStore.clearBotAccess()
    feedback.value = null
    actionError.value = null
    configTarget.value = { mode: 'create' }
  }

  const openEditBotForm = (bot: BotDetail) => {
    closeOverflowMenus()
    botAdminStore.clearHistory()
    botAdminStore.clearBotAccess()
    feedback.value = null
    actionError.value = null
    configTarget.value = { mode: 'edit', bot }
  }

  const handleBotConfigSaved = (msg: string) => {
    feedback.value = msg
    closeBotConfig()
  }

  const handleAddFriend = async (bot: BotDetail) => {
    if (!bot.enabled || isBotFriend(bot.botId) || busyBotId.value !== null) return
    closeOverflowMenus()
    const epoch = sessionStore.sessionEpoch
    busyBotId.value = bot.botId
    addingFriendId.value = bot.botId
    feedback.value = null
    actionError.value = null
    try {
      const res = await contactsStore.sendFriendRequest(bot.botId)
      if (sessionStore.sessionEpoch !== epoch) return
      feedback.value = res.autoAccepted
        ? `已将「${bot.displayName}」添加为好友，可在好友列表或此处发起私聊`
        : `已向「${bot.displayName}」发送好友申请`
    } catch (error) {
      if (error instanceof SessionEpochStaleError || sessionStore.sessionEpoch !== epoch) return
      actionError.value = error instanceof Error ? error.message : String(error)
    } finally {
      if (sessionStore.sessionEpoch === epoch) {
        busyBotId.value = null
        addingFriendId.value = null
      }
    }
  }

  const handleToggleBotEnabled = async (bot: BotDetail) => {
    if (busyBotId.value) return
    closeOverflowMenus()
    busyBotId.value = bot.botId
    feedback.value = null
    actionError.value = null
    try {
      const updated = await botAdminStore.toggleBotEnabled(bot.botId, !bot.enabled)
      feedback.value = updated.enabled ? `已启用「${updated.displayName}」` : `已停用「${updated.displayName}」`
    } catch (error) {
      actionError.value = formatHostRpcError(error)
    } finally {
      busyBotId.value = null
    }
  }

  const requestDeleteBot = (botId: string) => {
    closeOverflowMenus()
    confirmDeleteBotId.value = botId
  }

  const handleConfirmDeleteBot = async (botId: string) => {
    if (busyBotId.value) return
    busyBotId.value = botId
    feedback.value = null
    actionError.value = null
    try {
      await botAdminStore.deleteBot(botId)
      confirmDeleteBotId.value = null
      if (configTarget.value?.mode === 'edit' && configTarget.value.bot.botId === botId) {
        closeBotConfig()
      }
      feedback.value = 'Bot 已软删除'
    } catch (error) {
      actionError.value = formatHostRpcError(error)
    } finally {
      busyBotId.value = null
    }
  }

  const copyBotId = async (botId: string) => {
    actionError.value = null
    const copied = await copyTextToClipboard(botId)
    feedback.value = copied ? `账号 ID（${botId}）已复制` : '复制失败，请手动选中复制'
  }

  const handleSelectSharePolicy = async (bot: BotDetail, nextPolicy: BotSharePolicy) => {
    if (updatingSharePolicyByBotId.value[bot.botId]) return
    if (normalizeBotSharePolicy(bot.sharePolicy) === nextPolicy) return
    const epoch = sessionStore.sessionEpoch
    updatingSharePolicyByBotId.value = { ...updatingSharePolicyByBotId.value, [bot.botId]: true }
    if (sharePolicyErrorByBotId.value[bot.botId]) {
      const nextErrors = { ...sharePolicyErrorByBotId.value }
      delete nextErrors[bot.botId]
      sharePolicyErrorByBotId.value = nextErrors
    }
    try {
      await botAdminStore.updateBotSharePolicy(bot.botId, nextPolicy)
    } catch (error) {
      if (error instanceof SessionEpochStaleError || sessionStore.sessionEpoch !== epoch) return
      sharePolicyErrorByBotId.value = {
        ...sharePolicyErrorByBotId.value,
        [bot.botId]: formatHostRpcError(error)
      }
    } finally {
      if (sessionStore.sessionEpoch === epoch) {
        const next = { ...updatingSharePolicyByBotId.value }
        delete next[bot.botId]
        updatingSharePolicyByBotId.value = next
      }
    }
  }

  const openBotAccess = async (bot: BotDetail) => {
    closeOverflowMenus()
    closeBotConfig()
    botAdminStore.clearHistory()
    await botAdminStore.loadBotAccess(bot.botId).catch(() => {})
  }

  const openHistory = async (bot: BotDetail) => {
    closeOverflowMenus()
    closeBotConfig()
    botAdminStore.clearBotAccess()
    feedback.value = null
    actionError.value = null
    await botAdminStore.loadHistorySessions(bot.botId, { reset: true }).catch(() => {})
  }

  return {
    botAdminStore,
    mobileStage,
    configTarget,
    feedback,
    actionError,
    openHostMenuId,
    openBotMenuId,
    busyBotId,
    addingFriendId,
    confirmDeleteBotId,
    updatingSharePolicyByBotId,
    sharePolicyErrorByBotId,
    sharePolicyOptions: SHARE_POLICY_OPTIONS,
    selectedHost,
    selectedHostBots,
    closeOverflowMenus,
    toggleHostMenu,
    toggleBotMenu,
    closeBotConfig,
    resolveBotAvatar,
    isBotFriend,
    returnToMobileHosts,
    refreshAll,
    handleSelectHost,
    handleHostDeleted,
    handleScanHost,
    copyIssuedHostSecret,
    dismissIssuedHostSecret,
    openCreateBotForm,
    openEditBotForm,
    handleBotConfigSaved,
    handleAddFriend,
    handleToggleBotEnabled,
    requestDeleteBot,
    handleConfirmDeleteBot,
    copyBotId,
    handleSelectSharePolicy,
    openBotAccess,
    openHistory
  }
}
