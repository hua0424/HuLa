import { computed, type MaybeRefOrGetter, type Ref, toValue, watch } from 'vue'
import { makeHostFrameworkKey, useV2BotAdminStore } from '@/core/stores/botAdmin'
import type { FrameworkModelDto, HostFrameworkDto, HostSummary } from '@/core/types'

export interface UseBotRuntimeCascadeOptions {
  hostId: MaybeRefOrGetter<string | null | undefined>
  frameworkId: Ref<string>
  modelId: Ref<string>
  reasoningEffort: Ref<string>
  /** 当外层留空 frameworkId（如房间级覆写继承上层）时，用于加载模型列表的回退框架 ID */
  fallbackFrameworkId?: MaybeRefOrGetter<string | null | undefined>
  /** 切换模型时思考强度策略：'auto' 自动选默认档位，'keep-empty' 留空继承上层 */
  effortOnModelChange?: 'auto' | 'keep-empty'
  autoLoadHosts?: boolean
}

export function formatFrameworkOptionLabel(fw: HostFrameworkDto): string {
  const parts = [fw.displayName]
  if (fw.version) parts.push(`v${fw.version}`)
  if (fw.authStatus === 'logged_out') parts.push('(未登录)')
  return parts.join(' ')
}

export function formatModelOptionLabel(model: FrameworkModelDto): string {
  if (model.disabledReason) {
    return `${model.label}（不可用：${model.disabledReason}）`
  }
  return model.label
}

export function useBotRuntimeCascade(options: UseBotRuntimeCascadeOptions) {
  const botAdminStore = useV2BotAdminStore()
  const autoLoadHosts = options.autoLoadHosts ?? true
  const effortOnModelChange = options.effortOnModelChange ?? 'auto'

  const resolvedHostId = computed<string | null>(() => {
    const raw = toValue(options.hostId)
    const trimmed = typeof raw === 'string' ? raw.trim() : ''
    return trimmed || null
  })

  const host = computed<HostSummary | null>(() => {
    const hid = resolvedHostId.value
    if (!hid) return null
    return botAdminStore.hosts.find((item) => item.hostId === hid) ?? null
  })

  const installedFrameworks = computed<HostFrameworkDto[]>(() => {
    if (!host.value) return []
    return (host.value.frameworks ?? []).filter((fw) => fw.installed === true)
  })

  const effectiveFrameworkId = computed<string>(() => {
    const own = options.frameworkId.value.trim()
    if (own) return own
    const fallback = toValue(options.fallbackFrameworkId)
    return typeof fallback === 'string' ? fallback.trim() : ''
  })

  const selectedInstalledFramework = computed<HostFrameworkDto | null>(() => {
    const fwId = options.frameworkId.value.trim()
    if (!fwId) return null
    return installedFrameworks.value.find((fw) => fw.id === fwId) ?? null
  })

  const effectiveInstalledFramework = computed<HostFrameworkDto | null>(() => {
    const fwId = effectiveFrameworkId.value
    if (!fwId) return null
    return installedFrameworks.value.find((fw) => fw.id === fwId) ?? null
  })

  const isSavedFrameworkUnavailable = computed<boolean>(() => {
    return Boolean(options.frameworkId.value.trim() && !selectedInstalledFramework.value)
  })

  const isEffectiveFrameworkUnavailable = computed<boolean>(() => {
    return Boolean(effectiveFrameworkId.value && !effectiveInstalledFramework.value)
  })

  const currentModelsKey = computed<string | null>(() => {
    if (!host.value || !effectiveFrameworkId.value) return null
    return makeHostFrameworkKey(host.value.hostId, effectiveFrameworkId.value)
  })

  const currentModels = computed<FrameworkModelDto[]>(() => {
    if (!currentModelsKey.value) return []
    return botAdminStore.modelsCacheByHostFramework[currentModelsKey.value]?.models ?? []
  })

  const loadingCurrentModels = computed<boolean>(() => {
    if (!currentModelsKey.value) return false
    return Boolean(botAdminStore.loadingModelsByKey[currentModelsKey.value])
  })

  const currentModelsError = computed<string | null>(() => {
    if (!currentModelsKey.value) return null
    return botAdminStore.modelsErrorByKey[currentModelsKey.value] ?? null
  })

  const ungroupedCurrentModels = computed<FrameworkModelDto[]>(() =>
    currentModels.value.filter((m) => !m.provider?.trim())
  )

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
    const mid = options.modelId.value.trim()
    if (!mid) return null
    return currentModels.value.find((m) => m.id === mid) ?? null
  })

  const availableEffortLevels = computed<string[]>(() => {
    const levels = selectedModelDto.value?.effortLevels
    if (!Array.isArray(levels) || levels.length === 0) return []
    return levels.filter((lvl) => typeof lvl === 'string' && lvl.trim().length > 0)
  })

  const ensureHostLoaded = () => {
    if (!autoLoadHosts || !resolvedHostId.value) return
    if (host.value) return
    if (!botAdminStore.hostsLoaded && !botAdminStore.loadingHosts) {
      void botAdminStore.loadHostsAndBots().catch(() => {})
    }
  }

  const triggerLoadModels = (targetHostId: string, targetFrameworkId: string, refresh = false) => {
    if (!targetHostId || !targetFrameworkId) return
    void botAdminStore.loadFrameworkModels(targetHostId, targetFrameworkId, { refresh }).catch(() => {})
  }

  const ensureModelsLoaded = (refresh = false) => {
    if (!host.value || !effectiveFrameworkId.value || isEffectiveFrameworkUnavailable.value) return
    triggerLoadModels(host.value.hostId, effectiveFrameworkId.value, refresh)
  }

  const handleFrameworkChange = (nextFrameworkId: string) => {
    options.frameworkId.value = nextFrameworkId
    options.modelId.value = ''
    options.reasoningEffort.value = ''
    const targetFw = nextFrameworkId.trim() || effectiveFrameworkId.value
    if (host.value && targetFw && installedFrameworks.value.some((fw) => fw.id === targetFw)) {
      triggerLoadModels(host.value.hostId, targetFw, false)
    }
  }

  const handleModelChange = (nextModelId: string) => {
    options.modelId.value = nextModelId
    if (!nextModelId.trim()) {
      options.reasoningEffort.value = ''
      return
    }
    const model = currentModels.value.find((m) => m.id === nextModelId)
    const levels = Array.isArray(model?.effortLevels)
      ? model.effortLevels.filter((lvl) => typeof lvl === 'string' && lvl.trim().length > 0)
      : []
    if (levels.length === 0) {
      options.reasoningEffort.value = ''
      return
    }
    if (effortOnModelChange === 'keep-empty') {
      if (options.reasoningEffort.value && !levels.includes(options.reasoningEffort.value)) {
        options.reasoningEffort.value = ''
      }
      return
    }
    if (model?.defaultEffort && levels.includes(model.defaultEffort)) {
      options.reasoningEffort.value = model.defaultEffort
    } else {
      options.reasoningEffort.value = levels[0]
    }
  }

  const refreshModelsForCurrentFramework = () => {
    ensureModelsLoaded(true)
  }

  watch(
    [resolvedHostId, effectiveFrameworkId, () => installedFrameworks.value.map((fw) => fw.id).join(',')],
    () => {
      ensureHostLoaded()
      ensureModelsLoaded(false)
    },
    { immediate: true }
  )

  return {
    resolvedHostId,
    host,
    installedFrameworks,
    effectiveFrameworkId,
    selectedInstalledFramework,
    effectiveInstalledFramework,
    isSavedFrameworkUnavailable,
    isEffectiveFrameworkUnavailable,
    currentModelsKey,
    currentModels,
    loadingCurrentModels,
    currentModelsError,
    ungroupedCurrentModels,
    groupedCurrentModels,
    selectedModelDto,
    availableEffortLevels,
    formatFrameworkOptionLabel,
    formatModelOptionLabel,
    ensureHostLoaded,
    ensureModelsLoaded,
    handleFrameworkChange,
    handleModelChange,
    refreshModelsForCurrentFramework
  }
}
