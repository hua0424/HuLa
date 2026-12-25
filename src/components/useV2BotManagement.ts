import { computed, onBeforeUnmount, onMounted, type Ref, ref, watch } from 'vue'
import { resolveV2Endpoints } from '@/config/deployment'
import { resolveAvatarDisplayUrl } from '@/core/api'
import { copyTextToClipboard } from '@/core/clipboard'
import { getV2CoreContext } from '@/core/context'
import { formatHostRpcError, makeHostFrameworkKey, useV2BotStore } from '@/core/stores/bot'
import { useV2ContactsStore } from '@/core/stores/contacts'
import { useV2SessionStore } from '@/core/stores/session'
import {
  type BotDetail,
  type BotSharePolicy,
  type FrameworkModelDto,
  type HostFrameworkDto,
  type HostSummary,
  normalizeBotSharePolicy
} from '@/core/types'
import { MAX_AVATAR_BYTES, type PickedFile } from '@/platform/contracts/file'
import { SessionEpochStaleError } from '@/platform/contracts/http'

export type V2BotMobileStage = 'hosts' | 'bots'

export const SHARE_POLICY_OPTIONS: Array<{ value: BotSharePolicy; label: string }> = [
  { value: 'PRIVATE', label: '私有' },
  { value: 'APPROVAL', label: '需审批' },
  { value: 'PUBLIC', label: '公开' }
]

const normalizeDraftNullable = (raw: string): string | null => {
  const trimmed = raw.trim()
  return trimmed.length > 0 ? trimmed : null
}

export function useV2BotManagement(desktopLayout: Ref<boolean>) {
  const sessionStore = useV2SessionStore()
  const botStore = useV2BotStore()
  const contactsStore = useV2ContactsStore()

  // 移动端两级钻取状态（仅内存态，默认 L1 Host 列表；初始化数据水合绝不自动钻入 L2）
  const mobileStage = ref<V2BotMobileStage>('hosts')
  const activeMobileHostId = ref<string | null>(null)

  const feedback = ref<string | null>(null)
  const actionError = ref<string | null>(null)

  // 溢出菜单状态
  const openHostMenuId = ref<string | null>(null)
  const openBotMenuId = ref<string | null>(null)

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

  // Host 操作态
  const showCreateHostForm = ref(false)
  const createHostName = ref('')
  const creatingHost = ref(false)
  const busyHostId = ref<string | null>(null)
  const renamingHostId = ref<string | null>(null)
  const renameHostInput = ref('')
  const confirmDeleteHostId = ref<string | null>(null)

  // Bot 操作态与统一保存表单态
  const submitting = ref(false)
  const busyBotId = ref<string | null>(null)
  const addingFriendId = ref<string | null>(null)
  const confirmDeleteBotId = ref<string | null>(null)
  const updatingSharePolicyByBotId = ref<Record<string, boolean>>({})
  const sharePolicyErrorByBotId = ref<Record<string, string>>({})
  const accessActionError = ref<string | null>(null)

  const formMode = ref<'create' | 'edit' | null>(null)
  const editingBotId = ref<string | null>(null)
  const editingConfigVersion = ref<string | null>(null)
  const editingOriginalDescription = ref<string | null>(null)
  const editingOriginalPersona = ref('')
  const editingOriginalSharePolicy = ref<BotSharePolicy>('PRIVATE')
  const editingOriginalFrameworkId = ref<string | null>(null)
  const editingOriginalModelId = ref<string | null>(null)
  const editingOriginalEffort = ref<string | null>(null)

  const formDisplayName = ref('')
  const formDescription = ref('')
  const formPersona = ref('')
  const formSharePolicy = ref<BotSharePolicy>('PRIVATE')
  const formEnabled = ref(true)
  const formAvatarUrl = ref<string | null>(null)
  const formAvatarCleared = ref(false)
  const pendingAvatarFile = ref<PickedFile | null>(null)
  const formFrameworkId = ref('')
  const formModelId = ref('')
  const formReasoningEffort = ref('')
  const showFrameworkSwitchConfirm = ref(false)

  const selectedHost = computed(() => botStore.selectedHost)
  const selectedHostBots = computed(() => botStore.selectedHostBots)

  const apiBaseUrl = computed(() => {
    try {
      const ctx = getV2CoreContext()
      return resolveV2Endpoints({ runtimePlatform: ctx.platform.runtime.runtimePlatform }).apiBaseUrl
    } catch {
      return '/api'
    }
  })

  const resolveBotAvatar = (avatarUrl: string | null | undefined): string | null => {
    return resolveAvatarDisplayUrl(avatarUrl, apiBaseUrl.value)
  }

  const formAvatarPreviewUrl = computed<string | null>(() => {
    if (formAvatarCleared.value) return null
    return resolveBotAvatar(formAvatarUrl.value)
  })

  const getInstalledFrameworks = (host: HostSummary): HostFrameworkDto[] => {
    return (host.frameworks ?? []).filter((fw) => fw.installed === true)
  }

  const installedFrameworksForSelectedHost = computed<HostFrameworkDto[]>(() => {
    if (!selectedHost.value) return []
    return getInstalledFrameworks(selectedHost.value)
  })

  const selectedInstalledFramework = computed<HostFrameworkDto | null>(() => {
    if (!formFrameworkId.value) return null
    return installedFrameworksForSelectedHost.value.find((fw) => fw.id === formFrameworkId.value) ?? null
  })

  const isSavedFrameworkUnavailable = computed(() => {
    return Boolean(formFrameworkId.value && !selectedInstalledFramework.value)
  })

  const currentModelsKey = computed(() => {
    if (!selectedHost.value || !formFrameworkId.value) return null
    return makeHostFrameworkKey(selectedHost.value.hostId, formFrameworkId.value)
  })

  const currentModels = computed<FrameworkModelDto[]>(() => {
    if (!currentModelsKey.value) return []
    return botStore.modelsCacheByHostFramework[currentModelsKey.value]?.models ?? []
  })

  const loadingCurrentModels = computed(() => {
    if (!currentModelsKey.value) return false
    return Boolean(botStore.loadingModelsByKey[currentModelsKey.value])
  })

  const currentModelsError = computed(() => {
    if (!currentModelsKey.value) return null
    return botStore.modelsErrorByKey[currentModelsKey.value] ?? null
  })

  const ungroupedCurrentModels = computed(() => currentModels.value.filter((m) => !m.provider?.trim()))

  const groupedCurrentModels = computed<Array<{ provider: string; models: FrameworkModelDto[] }>>(() => {
    const byProvider = new Map<string, FrameworkModelDto[]>()
    for (const model of currentModels.value) {
      const provider = model.provider?.trim()
      if (!provider) continue
      const list = byProvider.get(provider) ?? []
      list.push(model)
      byProvider.set(provider, list)
    }
    return Array.from(byProvider.entries()).map(([provider, models]) => ({ provider, models }))
  })

  const selectedModelDto = computed<FrameworkModelDto | null>(() => {
    if (!formModelId.value) return null
    return currentModels.value.find((m) => m.id === formModelId.value) ?? null
  })

  const availableEffortLevels = computed<string[]>(() => {
    const levels = selectedModelDto.value?.effortLevels
    if (!Array.isArray(levels) || levels.length === 0) return []
    return levels.filter((lvl) => typeof lvl === 'string' && lvl.trim().length > 0)
  })

  const historyBotLabel = computed(() => {
    const id = botStore.historyBotId
    if (!id) return ''
    return botStore.bots.find((b) => b.botId === id)?.displayName || id
  })

  const accessBotLabel = computed(() => {
    const id = botStore.accessBotId
    if (!id) return ''
    return botStore.bots.find((b) => b.botId === id)?.displayName || id
  })

  const isBotFriend = (botId: string) => Boolean(contactsStore.contactByUserId[botId])

  const resolveHostBotCount = (host: HostSummary): number => {
    if (botStore.botsLoaded) {
      return (botStore.botsByHostId[host.hostId] ?? []).length
    }
    return host.botCount
  }

  const formatHostOsArch = (osPlatform: string | null | undefined, osArch: string | null | undefined): string => {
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

  const formatFrameworkOptionLabel = (fw: HostFrameworkDto): string => {
    const parts = [fw.displayName]
    if (fw.version) parts.push(`v${fw.version}`)
    if (fw.authStatus === 'logged_out') parts.push('(未登录)')
    return parts.join(' ')
  }

  const formatModelOptionLabel = (model: FrameworkModelDto): string => {
    if (model.disabledReason) {
      return `${model.label}（不可用：${model.disabledReason}）`
    }
    return model.label
  }

  const closeBotForm = () => {
    formMode.value = null
    editingBotId.value = null
    editingConfigVersion.value = null
    editingOriginalDescription.value = null
    editingOriginalPersona.value = ''
    editingOriginalSharePolicy.value = 'PRIVATE'
    editingOriginalFrameworkId.value = null
    editingOriginalModelId.value = null
    editingOriginalEffort.value = null
    formDisplayName.value = ''
    formDescription.value = ''
    formPersona.value = ''
    formSharePolicy.value = 'PRIVATE'
    formEnabled.value = true
    formAvatarUrl.value = null
    formAvatarCleared.value = false
    pendingAvatarFile.value = null
    formFrameworkId.value = ''
    formModelId.value = ''
    formReasoningEffort.value = ''
    showFrameworkSwitchConfirm.value = false
  }

  const closeBotAccess = () => {
    accessActionError.value = null
    botStore.clearBotAccess()
  }

  const returnToMobileHosts = () => {
    closeOverflowMenus()
    closeBotForm()
    closeBotAccess()
    botStore.clearHistory()
    renamingHostId.value = null
    confirmDeleteHostId.value = null
    confirmDeleteBotId.value = null
    activeMobileHostId.value = null
    mobileStage.value = 'hosts'
  }

  const resetLocalUiState = () => {
    feedback.value = null
    actionError.value = null
    closeOverflowMenus()
    showCreateHostForm.value = false
    createHostName.value = ''
    creatingHost.value = false
    busyHostId.value = null
    renamingHostId.value = null
    renameHostInput.value = ''
    confirmDeleteHostId.value = null
    submitting.value = false
    busyBotId.value = null
    addingFriendId.value = null
    confirmDeleteBotId.value = null
    updatingSharePolicyByBotId.value = {}
    sharePolicyErrorByBotId.value = {}
    accessActionError.value = null
    closeBotForm()
    activeMobileHostId.value = null
    mobileStage.value = 'hosts'
  }

  const handleGlobalKeydown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return
    if (openHostMenuId.value || openBotMenuId.value) {
      closeOverflowMenus()
      return
    }
    if (formMode.value !== null) {
      closeBotForm()
      return
    }
    if (botStore.accessBotId) {
      closeBotAccess()
      return
    }
    if (botStore.historyBotId) {
      botStore.clearHistory()
    }
  }

  watch(
    () => sessionStore.sessionEpoch,
    () => {
      resetLocalUiState()
    }
  )

  // L2 选中 Host 被删除或失效时自动回退 L1
  watch([() => botStore.hosts, () => botStore.selectedHostId, mobileStage], ([nextHosts]) => {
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
    () => botStore.bots,
    (nextBots) => {
      const botIds = new Set(nextBots.map((b) => b.botId))
      if (formMode.value === 'edit' && editingBotId.value && !botIds.has(editingBotId.value)) {
        closeBotForm()
      }
      if (botStore.accessBotId && !botIds.has(botStore.accessBotId)) {
        closeBotAccess()
      }
      if (botStore.historyBotId && !botIds.has(botStore.historyBotId)) {
        botStore.clearHistory()
      }
      if (confirmDeleteBotId.value && !botIds.has(confirmDeleteBotId.value)) {
        confirmDeleteBotId.value = null
      }
    }
  )

  onMounted(() => {
    window.addEventListener('keydown', handleGlobalKeydown)
    if (sessionStore.isAuthenticated) {
      void botStore.loadHostsAndBots().catch(() => {})
    }
  })

  onBeforeUnmount(() => {
    window.removeEventListener('keydown', handleGlobalKeydown)
    botStore.clearIssuedHostSecret()
  })

  const refreshAll = async () => {
    feedback.value = null
    actionError.value = null
    try {
      await botStore.loadHostsAndBots()
    } catch (error) {
      actionError.value = formatHostRpcError(error)
    }
  }

  const handleSelectHost = (hostId: string) => {
    closeOverflowMenus()
    if (botStore.selectedHostId !== hostId) {
      closeBotForm()
      closeBotAccess()
      botStore.clearHistory()
      confirmDeleteBotId.value = null
    }
    botStore.selectHost(hostId)
    if (!desktopLayout.value) {
      activeMobileHostId.value = hostId
      mobileStage.value = 'bots'
    }
  }

  // === Host 操作 ===

  const openCreateHostForm = () => {
    closeOverflowMenus()
    feedback.value = null
    actionError.value = null
    createHostName.value = ''
    showCreateHostForm.value = true
  }

  const submitCreateHost = async () => {
    if (creatingHost.value || !createHostName.value.trim()) return
    creatingHost.value = true
    feedback.value = null
    actionError.value = null
    try {
      const created = await botStore.createHost({ displayName: createHostName.value })
      showCreateHostForm.value = false
      createHostName.value = ''
      closeBotForm()
      feedback.value = `已创建 Host「${created.host.displayName}」，请妥善保存一次性密钥`
    } catch (error) {
      actionError.value = formatHostRpcError(error)
    } finally {
      creatingHost.value = false
    }
  }

  const startRenameHost = (host: HostSummary) => {
    closeOverflowMenus()
    renamingHostId.value = host.hostId
    renameHostInput.value = host.displayName
  }

  const submitRenameHost = async (hostId: string) => {
    if (busyHostId.value || !renameHostInput.value.trim()) return
    busyHostId.value = hostId
    feedback.value = null
    actionError.value = null
    try {
      const updated = await botStore.updateHost(hostId, { displayName: renameHostInput.value })
      renamingHostId.value = null
      feedback.value = `已将 Host 重命名为「${updated.displayName}」`
    } catch (error) {
      actionError.value = formatHostRpcError(error)
    } finally {
      busyHostId.value = null
    }
  }

  const handleToggleHostEnabled = async (host: HostSummary) => {
    if (busyHostId.value) return
    closeOverflowMenus()
    busyHostId.value = host.hostId
    feedback.value = null
    actionError.value = null
    try {
      const updated = await botStore.updateHost(host.hostId, { enabled: !host.enabled })
      feedback.value = updated.enabled
        ? `已启用 Host「${updated.displayName}」`
        : `已停用 Host「${updated.displayName}」`
    } catch (error) {
      actionError.value = formatHostRpcError(error)
    } finally {
      busyHostId.value = null
    }
  }

  const handleRotateHostSecret = async (host: HostSummary) => {
    if (busyHostId.value) return
    closeOverflowMenus()
    busyHostId.value = host.hostId
    feedback.value = null
    actionError.value = null
    try {
      await botStore.rotateHostSecret(host.hostId)
      feedback.value = `已轮换 Host「${host.displayName}」密钥，请立即保存新密钥`
    } catch (error) {
      actionError.value = formatHostRpcError(error)
    } finally {
      busyHostId.value = null
    }
  }

  const requestDeleteHost = (hostId: string) => {
    closeOverflowMenus()
    confirmDeleteHostId.value = hostId
  }

  const handleScanHost = async (host: HostSummary) => {
    if (botStore.scanningHostIds[host.hostId]) return
    closeOverflowMenus()
    feedback.value = null
    actionError.value = null
    try {
      const scanned = await botStore.scanHost(host.hostId)
      const installedCount = (scanned.frameworks ?? []).filter((fw) => fw.installed).length
      feedback.value = `已完成 Host「${host.displayName}」环境扫描，发现 ${installedCount} 个已安装框架`
    } catch (error) {
      actionError.value = formatHostRpcError(error)
    }
  }

  const handleConfirmDeleteHost = async (hostId: string) => {
    if (busyHostId.value) return
    const wasActiveMobileHost =
      !desktopLayout.value &&
      mobileStage.value === 'bots' &&
      (activeMobileHostId.value === hostId || botStore.selectedHostId === hostId)
    busyHostId.value = hostId
    feedback.value = null
    actionError.value = null
    try {
      await botStore.deleteHost(hostId)
      confirmDeleteHostId.value = null
      closeBotForm()
      if (wasActiveMobileHost) {
        returnToMobileHosts()
      }
      feedback.value = 'Host 及所属 Bot 已软删除（宿主机本地工作目录保留）'
    } catch (error) {
      actionError.value = formatHostRpcError(error)
    } finally {
      busyHostId.value = null
    }
  }

  const copyIssuedHostSecret = async () => {
    const secret = botStore.lastIssuedHostSecret?.hostSecret
    if (!secret) return
    const copied = await copyTextToClipboard(secret)
    feedback.value = copied ? 'Host 密钥已复制到剪贴板' : '复制失败，请手动选中复制'
  }

  const dismissIssuedHostSecret = () => {
    botStore.clearIssuedHostSecret()
  }

  // === Bot 表单与 3 级联动 ===

  const triggerLoadModels = (hostId: string, frameworkId: string, refresh = false) => {
    if (!hostId || !frameworkId) return
    void botStore.loadFrameworkModels(hostId, frameworkId, { refresh }).catch(() => {})
  }

  const openCreateBotForm = () => {
    if (!selectedHost.value || !selectedHost.value.online) return
    closeOverflowMenus()
    botStore.clearHistory()
    closeBotAccess()
    feedback.value = null
    actionError.value = null
    formMode.value = 'create'
    editingBotId.value = null
    editingConfigVersion.value = null
    editingOriginalDescription.value = null
    editingOriginalPersona.value = ''
    editingOriginalSharePolicy.value = 'PRIVATE'
    editingOriginalFrameworkId.value = null
    editingOriginalModelId.value = null
    editingOriginalEffort.value = null
    formDisplayName.value = ''
    formDescription.value = ''
    formPersona.value = ''
    formSharePolicy.value = 'PRIVATE'
    formEnabled.value = true
    formAvatarUrl.value = null
    formAvatarCleared.value = false
    pendingAvatarFile.value = null
    formFrameworkId.value = ''
    formModelId.value = ''
    formReasoningEffort.value = ''
    showFrameworkSwitchConfirm.value = false
  }

  const openEditBotForm = (bot: BotDetail) => {
    closeOverflowMenus()
    botStore.clearHistory()
    closeBotAccess()
    feedback.value = null
    actionError.value = null
    formMode.value = 'edit'
    editingBotId.value = bot.botId
    editingConfigVersion.value = bot.configVersion
    formDisplayName.value = bot.displayName
    const initialDescription = normalizeDraftNullable(bot.description ?? '')
    editingOriginalDescription.value = initialDescription
    formDescription.value = initialDescription ?? ''
    const initialPersona = bot.persona ?? ''
    editingOriginalPersona.value = initialPersona
    formPersona.value = initialPersona
    const initialSharePolicy = normalizeBotSharePolicy(bot.sharePolicy)
    editingOriginalSharePolicy.value = initialSharePolicy
    formSharePolicy.value = initialSharePolicy
    formEnabled.value = bot.enabled
    formAvatarUrl.value = bot.avatarUrl ?? null
    formAvatarCleared.value = false
    pendingAvatarFile.value = null
    editingOriginalFrameworkId.value = bot.frameworkId ?? null
    editingOriginalModelId.value = bot.modelId ?? null
    editingOriginalEffort.value = bot.reasoningEffort ?? null
    formFrameworkId.value = bot.frameworkId ?? ''
    formModelId.value = bot.modelId ?? ''
    formReasoningEffort.value = bot.reasoningEffort ?? ''
    showFrameworkSwitchConfirm.value = false

    if (
      selectedHost.value &&
      bot.frameworkId &&
      installedFrameworksForSelectedHost.value.some((fw) => fw.id === bot.frameworkId)
    ) {
      triggerLoadModels(selectedHost.value.hostId, bot.frameworkId, false)
    }
  }

  const handleFrameworkChange = (nextFrameworkId: string) => {
    formFrameworkId.value = nextFrameworkId
    formModelId.value = ''
    formReasoningEffort.value = ''
    showFrameworkSwitchConfirm.value = false
    if (
      selectedHost.value &&
      nextFrameworkId &&
      installedFrameworksForSelectedHost.value.some((fw) => fw.id === nextFrameworkId)
    ) {
      triggerLoadModels(selectedHost.value.hostId, nextFrameworkId, false)
    }
  }

  const handleModelChange = (nextModelId: string) => {
    formModelId.value = nextModelId
    const model = currentModels.value.find((m) => m.id === nextModelId)
    const levels = Array.isArray(model?.effortLevels)
      ? model.effortLevels.filter((lvl) => typeof lvl === 'string' && lvl.trim().length > 0)
      : []
    if (levels.length === 0) {
      formReasoningEffort.value = ''
      return
    }
    if (model?.defaultEffort && levels.includes(model.defaultEffort)) {
      formReasoningEffort.value = model.defaultEffort
    } else {
      formReasoningEffort.value = levels[0]
    }
  }

  const refreshModelsForCurrentFramework = () => {
    if (!selectedHost.value || !formFrameworkId.value || isSavedFrameworkUnavailable.value) return
    triggerLoadModels(selectedHost.value.hostId, formFrameworkId.value, true)
  }

  const pickBotAvatar = async () => {
    actionError.value = null
    try {
      const ctx = getV2CoreContext()
      const files = await ctx.platform.file.pickFiles({
        accept: 'image',
        multiple: false,
        maxBytes: MAX_AVATAR_BYTES
      })
      if (files.length === 0) return
      pendingAvatarFile.value = files[0]
      formAvatarCleared.value = false
    } catch (error) {
      actionError.value = error instanceof Error ? error.message : String(error)
    }
  }

  const clearFormAvatar = () => {
    pendingAvatarFile.value = null
    formAvatarUrl.value = null
    formAvatarCleared.value = true
  }

  const requestSubmitBotForm = async () => {
    if (submitting.value || !formDisplayName.value.trim()) return
    if (formMode.value === 'edit' && editingBotId.value) {
      const nextFrameworkId = normalizeDraftNullable(formFrameworkId.value)
      if (nextFrameworkId !== editingOriginalFrameworkId.value) {
        showFrameworkSwitchConfirm.value = true
        return
      }
    }
    await executeSubmitBotForm()
  }

  const confirmFrameworkSwitchAndSave = async () => {
    showFrameworkSwitchConfirm.value = false
    await executeSubmitBotForm()
  }

  const executeSubmitBotForm = async () => {
    if (submitting.value) return
    submitting.value = true
    feedback.value = null
    actionError.value = null
    try {
      const nextFrameworkId = normalizeDraftNullable(formFrameworkId.value)
      const nextModelId = nextFrameworkId ? normalizeDraftNullable(formModelId.value) : null
      const nextEffort =
        nextFrameworkId && availableEffortLevels.value.length > 0
          ? normalizeDraftNullable(formReasoningEffort.value)
          : nextFrameworkId && formModelId.value === editingOriginalModelId.value
            ? normalizeDraftNullable(formReasoningEffort.value)
            : null

      if (formMode.value === 'create' && selectedHost.value) {
        const normalizedDescription = normalizeDraftNullable(formDescription.value)
        const created = await botStore.createBot({
          hostId: selectedHost.value.hostId,
          displayName: formDisplayName.value,
          description: normalizedDescription,
          persona: formPersona.value,
          sharePolicy: formSharePolicy.value,
          frameworkId: nextFrameworkId,
          modelId: nextModelId,
          reasoningEffort: nextEffort,
          enabled: formEnabled.value,
          avatarFile: pendingAvatarFile.value
        })
        feedback.value = `已创建 Bot「${created.bot.displayName}」(v${created.bot.configVersion})`
        closeBotForm()
      } else if (formMode.value === 'edit' && editingBotId.value) {
        const normalizedDescription = normalizeDraftNullable(formDescription.value)
        const descriptionChanged = normalizedDescription !== editingOriginalDescription.value
        const personaChanged = formPersona.value !== editingOriginalPersona.value
        const sharePolicyChanged = formSharePolicy.value !== editingOriginalSharePolicy.value
        const frameworkChanged = nextFrameworkId !== editingOriginalFrameworkId.value
        const modelChanged = nextModelId !== editingOriginalModelId.value
        const effortChanged = nextEffort !== editingOriginalEffort.value

        const updated = await botStore.updateBot(editingBotId.value, {
          displayName: formDisplayName.value,
          ...(descriptionChanged ? { description: normalizedDescription } : {}),
          ...(personaChanged ? { persona: formPersona.value } : {}),
          ...(sharePolicyChanged ? { sharePolicy: formSharePolicy.value } : {}),
          ...(frameworkChanged
            ? { frameworkId: nextFrameworkId, modelId: nextModelId, reasoningEffort: nextEffort }
            : {}),
          ...(!frameworkChanged && modelChanged ? { modelId: nextModelId } : {}),
          ...(!frameworkChanged && effortChanged ? { reasoningEffort: nextEffort } : {}),
          enabled: formEnabled.value,
          ...(pendingAvatarFile.value
            ? { avatarFile: pendingAvatarFile.value }
            : formAvatarCleared.value
              ? { avatarUrl: null }
              : {})
        })
        editingConfigVersion.value = updated.configVersion
        feedback.value = `已保存 Bot「${updated.displayName}」配置 (v${updated.configVersion})`
        closeBotForm()
      }
    } catch (error) {
      actionError.value = formatHostRpcError(error)
    } finally {
      submitting.value = false
    }
  }

  // === Bot 行操作 ===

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
      const updated = await botStore.toggleBotEnabled(bot.botId, !bot.enabled)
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
      await botStore.deleteBot(botId)
      confirmDeleteBotId.value = null
      if (editingBotId.value === botId) {
        closeBotForm()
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
      await botStore.updateBotSharePolicy(bot.botId, nextPolicy)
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
    closeBotForm()
    botStore.clearHistory()
    accessActionError.value = null
    await botStore.loadBotAccess(bot.botId).catch(() => {})
  }

  const refreshBotAccess = async () => {
    if (!botStore.accessBotId) return
    accessActionError.value = null
    await botStore.loadBotAccess(botStore.accessBotId).catch(() => {})
  }

  const isRevokingFriend = (botId: string | null, userId: string): boolean =>
    Boolean(botId && botStore.revokingAccessKeys[`friend:${botId}:${userId}`])

  const isRevokingGroup = (botId: string | null, roomId: string): boolean =>
    Boolean(botId && botStore.revokingAccessKeys[`group:${botId}:${roomId}`])

  const handleRemoveBotFriend = async (botId: string | null, userId: string) => {
    if (!botId || isRevokingFriend(botId, userId)) return
    accessActionError.value = null
    try {
      await botStore.removeBotFriend(botId, userId)
    } catch (error) {
      if (error instanceof SessionEpochStaleError) return
      accessActionError.value = formatHostRpcError(error)
    }
  }

  const handleRemoveBotFromGroup = async (botId: string | null, roomId: string) => {
    if (!botId || isRevokingGroup(botId, roomId)) return
    accessActionError.value = null
    try {
      await botStore.removeBotFromGroup(botId, roomId)
    } catch (error) {
      if (error instanceof SessionEpochStaleError) return
      accessActionError.value = formatHostRpcError(error)
    }
  }

  // === 执行历史 ===

  const openHistory = async (bot: BotDetail) => {
    closeOverflowMenus()
    closeBotForm()
    closeBotAccess()
    feedback.value = null
    actionError.value = null
    await botStore.loadHistorySessions(bot.botId, { reset: true }).catch(() => {})
  }

  const reloadHistorySessions = async () => {
    if (!botStore.historyBotId) return
    await botStore.loadHistorySessions(botStore.historyBotId, { reset: true }).catch(() => {})
  }

  const loadMoreHistorySessions = async () => {
    if (!botStore.historyBotId || !botStore.historySessionsNextCursor) return
    await botStore
      .loadHistorySessions(botStore.historyBotId, { cursor: botStore.historySessionsNextCursor })
      .catch(() => {})
  }

  const selectHistorySession = async (roomKey: string) => {
    if (!botStore.historyBotId || !roomKey) return
    await botStore.loadHistoryTurns(botStore.historyBotId, roomKey, { reset: true }).catch(() => {})
  }

  const loadMoreHistoryTurns = async () => {
    if (!botStore.historyBotId || !botStore.selectedHistoryRoomKey || !botStore.historyTurnsNextCursor) return
    await botStore
      .loadHistoryTurns(botStore.historyBotId, botStore.selectedHistoryRoomKey, {
        cursor: botStore.historyTurnsNextCursor
      })
      .catch(() => {})
  }

  return {
    botStore,
    mobileStage,
    feedback,
    actionError,
    openHostMenuId,
    openBotMenuId,
    showCreateHostForm,
    createHostName,
    creatingHost,
    busyHostId,
    renamingHostId,
    renameHostInput,
    confirmDeleteHostId,
    submitting,
    busyBotId,
    addingFriendId,
    confirmDeleteBotId,
    updatingSharePolicyByBotId,
    sharePolicyErrorByBotId,
    accessActionError,
    sharePolicyOptions: SHARE_POLICY_OPTIONS,
    formMode,
    editingConfigVersion,
    formDisplayName,
    formDescription,
    formPersona,
    formSharePolicy,
    formEnabled,
    formAvatarUrl,
    pendingAvatarFile,
    formFrameworkId,
    formModelId,
    formReasoningEffort,
    showFrameworkSwitchConfirm,
    selectedHost,
    selectedHostBots,
    formAvatarPreviewUrl,
    installedFrameworksForSelectedHost,
    selectedInstalledFramework,
    isSavedFrameworkUnavailable,
    currentModels,
    loadingCurrentModels,
    currentModelsError,
    ungroupedCurrentModels,
    groupedCurrentModels,
    availableEffortLevels,
    historyBotLabel,
    accessBotLabel,
    closeOverflowMenus,
    toggleHostMenu,
    toggleBotMenu,
    resolveBotAvatar,
    getInstalledFrameworks,
    isBotFriend,
    resolveHostBotCount,
    formatHostOsArch,
    formatFrameworkOptionLabel,
    formatModelOptionLabel,
    returnToMobileHosts,
    refreshAll,
    handleSelectHost,
    openCreateHostForm,
    submitCreateHost,
    startRenameHost,
    submitRenameHost,
    handleToggleHostEnabled,
    handleRotateHostSecret,
    requestDeleteHost,
    handleScanHost,
    handleConfirmDeleteHost,
    copyIssuedHostSecret,
    dismissIssuedHostSecret,
    openCreateBotForm,
    openEditBotForm,
    closeBotForm,
    handleFrameworkChange,
    handleModelChange,
    refreshModelsForCurrentFramework,
    pickBotAvatar,
    clearFormAvatar,
    requestSubmitBotForm,
    confirmFrameworkSwitchAndSave,
    handleAddFriend,
    handleToggleBotEnabled,
    requestDeleteBot,
    handleConfirmDeleteBot,
    copyBotId,
    handleSelectSharePolicy,
    openBotAccess,
    closeBotAccess,
    refreshBotAccess,
    isRevokingFriend,
    isRevokingGroup,
    handleRemoveBotFriend,
    handleRemoveBotFromGroup,
    openHistory,
    reloadHistorySessions,
    loadMoreHistorySessions,
    selectHistorySession,
    loadMoreHistoryTurns
  }
}

export type V2BotManagementController = ReturnType<typeof useV2BotManagement>
