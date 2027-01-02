<template>
  <div
    v-if="open"
    class="fixed inset-0 z-50 bg-[rgba(15,23,42,0.35)] flex items-center justify-center box-border"
    :class="desktopLayout ? 'p-16px' : 'p-0 items-end'"
    role="dialog"
    aria-modal="true"
    :aria-label="`邀请成员加入「${room.displayName}」`"
    data-testid="v2-group-invite-modal"
    @click.self="handleClose">
    <div
      class="bg-v2-canvas border border-solid border-v2-border shadow-[0_12px_32px_rgba(15,23,42,0.16)] flex flex-col box-border overflow-hidden"
      :class="
        desktopLayout
          ? 'w-460px max-w-[92vw] max-h-[80vh] rounded-14px'
          : 'w-full max-h-[90dvh] rounded-t-16px border-b-0'
      "
      @click.stop>
      <!-- 顶栏 -->
      <header
        class="px-16px py-12px border-b border-solid border-v2-border flex items-center justify-between gap-8px shrink-0">
        <div class="min-w-0">
          <h3 class="text-14px font-600 text-v2-ink m-0 truncate">邀请成员加入「{{ room.displayName }}」</h3>
          <p class="text-11px text-v2-muted m-0 mt-2px">
            {{
              botMode === 'ALL'
                ? '可多选好友或本人启用的 AI 助手，也可输入账号 ID 直接邀请'
                : '可多选好友或输入目标真人账号 ID 邀请'
            }}
          </p>
        </div>
        <button
          type="button"
          class="w-28px h-28px rounded-8px border-0 bg-transparent text-v2-muted hover:bg-v2-sidebar hover:text-v2-ink flex items-center justify-center cursor-pointer shrink-0 disabled:opacity-45"
          data-testid="v2-group-invite-close"
          aria-label="关闭邀请弹窗"
          :disabled="submitting"
          @click="handleClose">
          <X :size="16" />
        </button>
      </header>

      <!-- 搜索与精准 ID 兜底输入（固定不滚） -->
      <div
        class="px-16px py-10px border-b border-solid border-v2-border bg-v2-sidebar/40 flex flex-col gap-8px shrink-0">
        <div class="relative flex items-center">
          <Search :size="14" class="text-v2-muted absolute left-10px pointer-events-none" />
          <input
            ref="searchInputRef"
            v-model="searchQuery"
            type="text"
            class="v2-search-input w-full h-34px rounded-8px border border-solid border-v2-border bg-v2-canvas pl-30px pr-10px text-12px text-v2-ink outline-none box-border"
            :placeholder="
              botMode === 'ALL' ? '搜索好友昵称、备注、用户名或账号 ID' : '搜索好友昵称、备注、用户名或真人账号 ID'
            "
            data-testid="v2-group-invite-input"
            aria-label="搜索或输入被邀请账号 ID"
            :disabled="submitting"
            @keydown.enter.prevent="handleSearchEnter" />
        </div>

        <!-- 已选人员 Chip 预览条 -->
        <div
          v-if="selectedEntries.length > 0"
          class="v2-scroll max-h-72px overflow-y-auto flex flex-wrap gap-6px"
          data-testid="v2-group-invite-selected-chips">
          <span
            v-for="chip in selectedEntries"
            :key="chip.id"
            class="inline-flex items-center gap-4px px-8px py-3px rounded-full text-11px border border-solid"
            :class="
              chip.isBot
                ? 'bg-v2-ai-bg border-v2-ai-border text-v2-ai-ink'
                : 'bg-v2-active border-v2-ai-border text-v2-ai-ink'
            "
            :data-testid="`v2-group-invite-chip-${chip.id}`">
            <span class="truncate max-w-140px">{{ chip.label }}</span>
            <button
              type="button"
              class="border-0 bg-transparent p-0 text-v2-muted hover:text-v2-ink cursor-pointer flex items-center"
              :aria-label="`移除已选 ${chip.label}`"
              :disabled="submitting"
              @click="toggleSelected(chip.id)">
              <X :size="11" />
            </button>
          </span>
        </div>

        <!-- 失败项汇总（允许用户保留勾选后重试） -->
        <div
          v-if="failedResults.length > 0"
          class="p-8px rounded-8px bg-#fef2f2 border border-solid border-#fecaca text-11px text-v2-danger flex flex-col gap-3px"
          data-testid="v2-group-invite-errors">
          <div class="font-600">部分邀请失败（已保留勾选，可调整后重试）：</div>
          <div v-for="fail in failedResults" :key="fail.id" class="break-words">{{ fail.label }}：{{ fail.error }}</div>
        </div>
      </div>

      <!-- 候选列表（独立滚动） -->
      <div class="v2-scroll flex-1 min-h-0 overflow-y-auto px-12px py-10px flex flex-col gap-12px">
        <!-- 我的好友分组 -->
        <div v-if="filteredFriends.length > 0" class="flex flex-col gap-4px">
          <div class="px-6px text-11px font-600 text-v2-muted">我的好友 ({{ filteredFriends.length }})</div>
          <label
            v-for="item in filteredFriends"
            :key="item.id"
            class="flex items-center gap-10px px-8px py-7px rounded-8px transition-colors"
            :class="
              item.inGroup ? 'opacity-55 cursor-not-allowed bg-v2-sidebar/50' : 'cursor-pointer hover:bg-v2-sidebar'
            "
            :data-testid="`v2-group-invite-option-${item.id}`">
            <input
              type="checkbox"
              :checked="item.inGroup || selectedIdSet.has(item.id)"
              :disabled="item.inGroup || submitting"
              :data-testid="`v2-group-invite-checkbox-${item.id}`"
              @change="toggleSelected(item.id)" />
            <div
              class="w-30px h-30px rounded-8px bg-v2-rail text-v2-ink flex items-center justify-center text-12px font-600 shrink-0 overflow-hidden">
              {{ item.label.slice(0, 1).toUpperCase() }}
            </div>
            <div class="min-w-0 flex-1">
              <div class="text-13px font-500 text-v2-ink truncate">{{ item.label }}</div>
              <div class="text-11px text-v2-muted truncate font-v2-mono">{{ item.sublabel }}</div>
            </div>
            <span
              v-if="item.inGroup"
              class="px-6px py-2px rounded-full bg-v2-rail text-v2-muted text-10px shrink-0"
              :data-testid="`v2-group-invite-in-group-${item.id}`">
              已在群中
            </span>
          </label>
        </div>

        <!-- 我的 AI 助手分组（仅 ALL 模式下显示） -->
        <div v-if="botMode === 'ALL' && filteredBots.length > 0" class="flex flex-col gap-4px">
          <div class="px-6px text-11px font-600 text-v2-muted">我的 AI 助手 ({{ filteredBots.length }})</div>
          <label
            v-for="item in filteredBots"
            :key="item.id"
            class="flex items-center gap-10px px-8px py-7px rounded-8px transition-colors"
            :class="
              item.inGroup ? 'opacity-55 cursor-not-allowed bg-v2-sidebar/50' : 'cursor-pointer hover:bg-v2-sidebar'
            "
            :data-testid="`v2-group-invite-option-${item.id}`">
            <input
              type="checkbox"
              :checked="item.inGroup || selectedIdSet.has(item.id)"
              :disabled="item.inGroup || submitting"
              :data-testid="`v2-group-invite-checkbox-${item.id}`"
              @change="toggleSelected(item.id)" />
            <div
              class="w-30px h-30px rounded-8px bg-v2-ai-bg border border-solid border-v2-ai-border text-v2-accent flex items-center justify-center shrink-0">
              <Bot :size="15" />
            </div>
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-5px">
                <span class="text-13px font-500 text-v2-ink truncate">{{ item.label }}</span>
                <span
                  class="px-4px py-1px rounded-4px bg-v2-active text-v2-ai-ink font-v2-mono text-9px font-600 leading-none shrink-0">
                  Bot
                </span>
              </div>
              <div class="text-11px text-v2-muted truncate font-v2-mono">{{ item.id }}</div>
            </div>
            <span
              v-if="item.inGroup"
              class="px-6px py-2px rounded-full bg-v2-rail text-v2-muted text-10px shrink-0"
              :data-testid="`v2-group-invite-in-group-${item.id}`">
              已在群中
            </span>
          </label>
        </div>

        <!-- 按精准账号 ID 兜底邀请行（保留非好友/外部 Bot 按 ID 邀请能力） -->
        <button
          v-if="directFallbackId"
          type="button"
          class="w-full text-left flex items-center justify-between gap-8px px-10px py-8px rounded-8px border border-dashed border-v2-ai-border bg-v2-ai-bg/60 hover:border-v2-accent cursor-pointer transition-colors disabled:opacity-50"
          data-testid="v2-group-invite-direct-id"
          :disabled="submitting"
          @click="addDirectFallbackId">
          <span class="flex items-center gap-8px min-w-0 text-12px text-v2-ai-ink">
            <UserPlus :size="14" class="shrink-0" />
            <span class="truncate">
              按账号 ID 直接邀请：
              <code class="font-v2-mono">{{ directFallbackId }}</code>
            </span>
          </span>
          <span class="text-11px font-500 text-v2-accent shrink-0">
            {{ selectedIdSet.has(directFallbackId) ? '已勾选' : '添加' }}
          </span>
        </button>

        <!-- 空态 -->
        <div
          v-if="filteredFriends.length === 0 && (botMode !== 'ALL' || filteredBots.length === 0) && !directFallbackId"
          class="py-24px text-center text-12px text-v2-muted"
          data-testid="v2-group-invite-empty">
          {{
            searchQuery.trim()
              ? '未找到匹配的好友或助手，可输入完整账号 ID 直接邀请'
              : '暂无可邀请的好友，可在联系人页添加好友'
          }}
        </div>
      </div>

      <!-- 底栏 -->
      <footer
        class="px-16px py-12px border-t border-solid border-v2-border bg-v2-canvas flex items-center justify-between gap-8px shrink-0"
        :style="!desktopLayout ? { paddingBottom: 'max(12px, env(safe-area-inset-bottom))' } : undefined">
        <div class="flex items-center gap-8px text-12px text-v2-muted">
          <span class="font-v2-mono tabular-nums" data-testid="v2-group-invite-count">
            已选 {{ selectedIds.length }} 人
          </span>
          <button
            v-if="selectedIds.length > 0"
            type="button"
            class="border-0 bg-transparent p-0 text-12px text-v2-accent hover:underline cursor-pointer disabled:opacity-45"
            data-testid="v2-group-invite-clear"
            :disabled="submitting"
            @click="clearSelection">
            清空
          </button>
        </div>
        <div class="flex items-center gap-8px">
          <button
            type="button"
            class="px-12px py-6px rounded-8px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-muted hover:text-v2-ink cursor-pointer disabled:opacity-45"
            data-testid="v2-group-invite-cancel"
            :disabled="submitting"
            @click="handleClose">
            取消
          </button>
          <button
            type="button"
            class="px-14px py-6px rounded-8px border-0 bg-v2-accent hover:bg-v2-accent-hover text-white text-12px font-600 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
            data-testid="v2-group-invite-submit"
            :disabled="submitting || selectedIds.length === 0"
            @click="submitInvites">
            {{ submitting ? '邀请中...' : `确认邀请 (${selectedIds.length})` }}
          </button>
        </div>
      </footer>
    </div>
  </div>
</template>

<script setup lang="ts">
import { Bot, Search, UserPlus, X } from 'lucide-vue-next'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useMobileBackEntry } from '@/components/useMobileBackStack'
import { formatRoomSettingsError } from '@/core/errorMessages'
import { useV2BotAdminStore } from '@/core/stores/botAdmin'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2ContactsStore } from '@/core/stores/contacts'
import {
  type BotMode,
  isBotAccount,
  type RoomInviteResponseDto,
  type RoomMemberDto,
  type V2RoomView
} from '@/core/types'

export interface InviteBatchSummary {
  joined: number
  pending: number
  alreadyMember: number
  failed: number
  summaryText: string
}

interface InviteCandidate {
  id: string
  label: string
  sublabel: string
  searchText: string
  isBot: boolean
  inGroup: boolean
}

const MAX_INVITE_CONCURRENCY = 3

const props = withDefaults(
  defineProps<{
    open: boolean
    room: V2RoomView
    members: RoomMemberDto[]
    botMode: BotMode
    desktopLayout?: boolean
  }>(),
  {
    desktopLayout: true
  }
)

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'invited', summary: InviteBatchSummary): void
}>()

const chatStore = useV2ChatStore()
const contactsStore = useV2ContactsStore()
const botAdminStore = useV2BotAdminStore()

const searchQuery = ref('')
const selectedIds = ref<string[]>([])
const submitting = ref(false)
const failedResults = ref<Array<{ id: string; label: string; error: string }>>([])
const searchInputRef = ref<HTMLInputElement | null>(null)
let inviteOpSeq = 0

const memberIdSet = computed(() => new Set(props.members.map((m) => m.userId)))
const ownedBotIdSet = computed(() => new Set(botAdminStore.ownedBotIds))
const selectedIdSet = computed(() => new Set(selectedIds.value))

const allFriends = computed<InviteCandidate[]>(() => {
  const allowBot = props.botMode === 'ALL'
  const seen = new Set<string>()
  const result: InviteCandidate[] = []
  for (const contact of contactsStore.contacts) {
    const id = contact.user.id
    if (!id || seen.has(id)) continue
    const isBot = isBotAccount(contact.user) || ownedBotIdSet.value.has(id)
    if (isBot && !allowBot) continue
    if (isBot && ownedBotIdSet.value.has(id)) continue // 本人 Bot 归入「我的 AI 助手」分组避免重复
    seen.add(id)
    const label = contact.remark || contact.user.displayName
    const sublabel = isBot ? id : `@${contact.user.username} · ${id}`
    result.push({
      id,
      label,
      sublabel,
      searchText: `${label} ${contact.user.displayName} ${contact.user.username} ${id}`.toLowerCase(),
      isBot,
      inGroup: memberIdSet.value.has(id)
    })
  }
  return result
})

const allOwnBots = computed<InviteCandidate[]>(() => {
  if (props.botMode !== 'ALL') return []
  return botAdminStore.enabledBots.map((bot) => ({
    id: bot.botId,
    label: bot.displayName,
    sublabel: bot.botId,
    searchText: `${bot.displayName} ${bot.botId}`.toLowerCase(),
    isBot: true,
    inGroup: memberIdSet.value.has(bot.botId)
  }))
})

const candidateById = computed<Record<string, InviteCandidate>>(() => {
  const map: Record<string, InviteCandidate> = {}
  for (const item of allFriends.value) map[item.id] = item
  for (const item of allOwnBots.value) map[item.id] = item
  return map
})

const filteredFriends = computed(() => {
  const kw = searchQuery.value.trim().toLowerCase()
  if (!kw) return allFriends.value
  return allFriends.value.filter((item) => item.searchText.includes(kw))
})

const filteredBots = computed(() => {
  const kw = searchQuery.value.trim().toLowerCase()
  if (!kw) return allOwnBots.value
  return allOwnBots.value.filter((item) => item.searchText.includes(kw))
})

const directFallbackId = computed<string | null>(() => {
  const trimmed = searchQuery.value.trim()
  if (!trimmed || /\s/.test(trimmed)) return null
  if (candidateById.value[trimmed] || memberIdSet.value.has(trimmed)) return null
  // 匹配典型账号 ID 前缀（u_ / bot_）或无候选命中时的精准账号 ID 兜底
  const looksLikeAccountId = /^(u_|bot_)[A-Za-z0-9._-]+$/i.test(trimmed)
  const noMatches = filteredFriends.value.length === 0 && filteredBots.value.length === 0
  if (!looksLikeAccountId && !noMatches) return null
  return trimmed
})

const selectedEntries = computed(() =>
  selectedIds.value.map((id) => {
    const known = candidateById.value[id]
    if (known) {
      return { id, label: known.label, isBot: known.isBot }
    }
    const cached = contactsStore.usersById[id]
    return {
      id,
      label: cached?.displayName || id,
      isBot: isBotAccount(cached) || isBotAccount({ id })
    }
  })
)

const toggleSelected = (id: string) => {
  if (submitting.value || memberIdSet.value.has(id)) return
  if (selectedIdSet.value.has(id)) {
    selectedIds.value = selectedIds.value.filter((item) => item !== id)
  } else {
    selectedIds.value = [...selectedIds.value, id]
  }
}

const addDirectFallbackId = () => {
  const id = directFallbackId.value
  if (!id || submitting.value) return
  if (!selectedIdSet.value.has(id)) {
    selectedIds.value = [...selectedIds.value, id]
  }
  searchQuery.value = ''
}

const handleSearchEnter = () => {
  if (directFallbackId.value) {
    addDirectFallbackId()
  }
}

const clearSelection = () => {
  if (submitting.value) return
  selectedIds.value = []
  failedResults.value = []
}

const handleClose = () => {
  if (submitting.value) return
  emit('close')
}

async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
  shouldContinue?: () => boolean
): Promise<Array<PromiseSettledResult<R> | undefined>> {
  const results = new Array<PromiseSettledResult<R> | undefined>(items.length)
  let nextIndex = 0
  const workerCount = Math.min(Math.max(1, concurrency), items.length)
  const workers = Array.from({ length: workerCount }, async () => {
    while (nextIndex < items.length) {
      if (shouldContinue && !shouldContinue()) break
      const current = nextIndex
      nextIndex += 1
      if (shouldContinue && !shouldContinue()) break
      try {
        const value = await worker(items[current])
        results[current] = { status: 'fulfilled', value }
      } catch (reason) {
        results[current] = { status: 'rejected', reason }
      }
    }
  })
  await Promise.all(workers)
  return results
}

const submitInvites = async () => {
  if (submitting.value || selectedIds.value.length === 0) return
  const targetRoomId = props.room.roomId
  const opSeq = ++inviteOpSeq
  const isActiveBatch = () => opSeq === inviteOpSeq && props.open && props.room.roomId === targetRoomId
  const targets = [...selectedIds.value]
  submitting.value = true
  failedResults.value = []

  try {
    const settled = await runWithConcurrency<string, RoomInviteResponseDto>(
      targets,
      MAX_INVITE_CONCURRENCY,
      (targetId) => chatStore.inviteMember(targetRoomId, targetId),
      isActiveBatch
    )

    if (!isActiveBatch()) return

    let joined = 0
    let pending = 0
    let alreadyMember = 0
    const failures: Array<{ id: string; label: string; error: string }> = []

    settled.forEach((outcome, index) => {
      if (!outcome) return
      const id = targets[index]
      if (outcome.status === 'fulfilled') {
        if (outcome.value.status === 'JOINED') {
          joined += 1
        } else if (outcome.value.status === 'ALREADY_MEMBER') {
          alreadyMember += 1
        } else {
          pending += 1
        }
      } else {
        const known = candidateById.value[id]
        failures.push({
          id,
          label: known?.label || id,
          error: formatRoomSettingsError(outcome.reason)
        })
      }
    })

    const parts: string[] = []
    if (joined > 0) parts.push(`已直接拉入 ${joined} 人`)
    if (pending > 0) parts.push(`已发送 ${pending} 份邀请待审批`)
    if (alreadyMember > 0) parts.push(`${alreadyMember} 人已在群中`)
    if (failures.length > 0) parts.push(`${failures.length} 人邀请失败`)
    const summaryText = parts.length > 0 ? parts.join('，') : '邀请已处理'

    const summary: InviteBatchSummary = {
      joined,
      pending,
      alreadyMember,
      failed: failures.length,
      summaryText
    }

    if (failures.length > 0) {
      failedResults.value = failures
      selectedIds.value = failures.map((f) => f.id)
      if (joined > 0 || pending > 0) {
        emit('invited', summary)
      }
    } else {
      selectedIds.value = []
      failedResults.value = []
      emit('invited', summary)
      emit('close')
    }
  } finally {
    if (opSeq === inviteOpSeq) {
      submitting.value = false
    }
  }
}

useMobileBackEntry(
  () => props.open,
  () => {
    if (submitting.value) return false
    emit('close')
  }
)

watch(
  [() => props.open, () => props.room.roomId],
  ([isOpen]) => {
    inviteOpSeq += 1
    submitting.value = false
    searchQuery.value = ''
    selectedIds.value = []
    failedResults.value = []
    if (!isOpen) return
    if (!botAdminStore.botsLoaded && !botAdminStore.loadingBots) {
      void botAdminStore.loadBots().catch(() => {})
    }
    void nextTick(() => {
      searchInputRef.value?.focus()
    })
  },
  { immediate: true }
)

const handleKeydown = (event: KeyboardEvent) => {
  if (!props.open) return
  if (event.key === 'Escape' && !submitting.value) {
    event.preventDefault()
    emit('close')
  }
}

onMounted(() => {
  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', handleKeydown)
  }
})

onBeforeUnmount(() => {
  inviteOpSeq += 1
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', handleKeydown)
  }
})
</script>
