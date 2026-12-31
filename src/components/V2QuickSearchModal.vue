<template>
  <div
    :class="
      desktopLayout
        ? 'fixed inset-0 z-50 bg-[rgba(15,23,42,0.20)] flex items-start justify-center pt-72px px-16px box-border'
        : 'fixed inset-0 z-50 w-full bg-v2-canvas flex flex-col box-border overflow-hidden'
    "
    :style="
      !desktopLayout
        ? {
            height: 'var(--v2-viewport-height, 100dvh)',
            paddingTop: 'env(safe-area-inset-top)',
            paddingBottom: 'env(safe-area-inset-bottom)'
          }
        : undefined
    "
    data-testid="v2-quick-search-backdrop"
    @click.self="desktopLayout ? $emit('close') : undefined">
    <section
      :class="
        desktopLayout
          ? 'w-full max-w-560px rounded-14px bg-v2-canvas border border-solid border-v2-border shadow-[0_12px_32px_rgba(15,23,42,0.08)] overflow-hidden flex flex-col max-h-[76vh]'
          : 'w-full flex-1 min-h-0 bg-v2-canvas flex flex-col overflow-hidden'
      "
      role="dialog"
      aria-modal="true"
      aria-label="快捷搜索"
      data-testid="v2-quick-search-modal">
      <!-- 顶部搜索输入栏 -->
      <div
        class="border-b border-solid border-v2-border flex items-center shrink-0"
        :class="desktopLayout ? 'px-16px py-12px gap-10px' : 'px-12px py-10px gap-8px'">
        <button
          v-if="!desktopLayout"
          type="button"
          class="inline-flex items-center justify-center w-34px h-34px rounded-8px border border-solid border-v2-border bg-v2-canvas text-v2-muted hover:text-v2-ink cursor-pointer shrink-0"
          data-testid="v2-quick-search-close"
          aria-label="关闭搜索弹窗"
          @click="$emit('close')">
          <ArrowLeft :size="16" />
        </button>
        <Search :size="17" class="text-v2-muted shrink-0" />
        <input
          ref="inputRef"
          v-model="query"
          type="text"
          class="flex-1 min-w-0 border-0 bg-transparent text-14px text-v2-ink placeholder:text-v2-muted outline-none"
          placeholder="搜索已有会话、群聊，或输入账号 ID（u_ / bot_）搜索新用户"
          data-testid="v2-quick-search-input"
          aria-label="快捷搜索输入框"
          @keydown.enter="handleEnterKeydown" />
        <button
          v-if="query.trim()"
          type="button"
          class="px-9px py-4px rounded-6px bg-v2-accent hover:bg-v2-accent-hover text-white border-0 text-12px font-500 cursor-pointer shrink-0 disabled:opacity-50"
          data-testid="v2-quick-search-submit"
          :disabled="searchingRemote"
          @click="runRemoteSearch">
          {{ searchingRemote ? '搜索中...' : '搜用户' }}
        </button>
        <button
          v-if="desktopLayout"
          type="button"
          class="w-28px h-28px rounded-6px border-0 bg-transparent text-v2-muted hover:bg-v2-sidebar hover:text-v2-ink flex items-center justify-center cursor-pointer shrink-0"
          data-testid="v2-quick-search-close"
          aria-label="关闭搜索弹窗"
          @click="$emit('close')">
          <X :size="16" />
        </button>
        <kbd
          v-if="desktopLayout"
          class="px-6px py-2px rounded-6px border border-solid border-v2-border bg-v2-sidebar font-v2-mono text-11px text-v2-muted shrink-0">
          Esc
        </kbd>
      </div>

      <!-- 分类过滤条 -->
      <div
        class="py-8px border-b border-solid border-v2-border flex items-center gap-6px shrink-0 bg-v2-canvas overflow-x-auto whitespace-nowrap"
        :class="desktopLayout ? 'px-16px' : 'px-12px'">
        <button
          v-for="tab in scopeTabs"
          :key="tab.value"
          type="button"
          class="px-10px py-4px rounded-6px border-0 text-12px cursor-pointer transition-colors shrink-0"
          :class="
            scope === tab.value
              ? 'bg-v2-active text-v2-ai-ink font-600'
              : 'bg-transparent text-v2-muted hover:bg-v2-sidebar hover:text-v2-ink'
          "
          :data-testid="`v2-quick-search-tab-${tab.value}`"
          @click="scope = tab.value">
          {{ tab.label }}
        </button>
      </div>

      <!-- 反馈条 -->
      <div
        v-if="feedback"
        class="mx-16px mt-10px px-10px py-7px rounded-8px text-12px border border-solid shrink-0"
        :class="
          feedbackKind === 'error'
            ? 'bg-#fef2f2 text-v2-danger border-#fecaca'
            : 'bg-v2-ai-bg text-v2-ai-ink border-v2-ai-border'
        "
        data-testid="v2-quick-search-feedback">
        {{ feedback }}
      </div>

      <!-- 结果滚动区 -->
      <div class="v2-scroll flex-1 overflow-y-auto p-12px flex flex-col gap-14px">
        <!-- 远程搜索结果（搜新用户 / Bot 加好友） -->
        <div
          v-if="(scope === 'all' || scope === 'users') && (remoteResults.length > 0 || hasSearchedRemote)"
          class="flex flex-col gap-6px">
          <div class="px-6px text-11px font-600 text-v2-muted">可添加的新用户（账号 ID / 昵称匹配）</div>
          <div v-if="searchingRemote" class="px-10px py-8px text-12px text-v2-muted">正在搜索用户...</div>
          <div v-else-if="remoteResults.length === 0" class="px-10px py-8px text-12px text-v2-muted">
            未找到匹配的新用户，可尝试精确输入账号 ID（u_ / bot_）
          </div>
          <ul v-else class="m-0 p-0 list-none flex flex-col gap-4px" data-testid="v2-quick-search-users">
            <li
              v-for="user in remoteResults"
              :key="user.id"
              class="flex items-center justify-between gap-10px px-10px py-8px rounded-10px hover:bg-v2-sidebar transition-colors"
              :data-testid="`v2-quick-search-user-${user.id}`">
              <div class="flex items-center gap-10px min-w-0">
                <div
                  class="w-34px h-34px rounded-8px flex items-center justify-center shrink-0 text-13px font-600"
                  :class="
                    isBotAccount(user)
                      ? 'bg-v2-ai-bg text-v2-accent border border-solid border-v2-ai-border'
                      : 'bg-v2-active text-v2-ai-ink'
                  ">
                  <Bot v-if="isBotAccount(user)" :size="16" />
                  <span v-else>{{ (user.displayName || user.username || '?').slice(0, 1).toUpperCase() }}</span>
                </div>
                <div class="min-w-0">
                  <div class="flex items-center gap-6px">
                    <span class="text-13px font-600 text-v2-ink truncate">{{ user.displayName }}</span>
                    <span
                      v-if="isBotAccount(user)"
                      class="px-5px py-1px rounded-4px bg-v2-active text-v2-ai-ink font-v2-mono text-10px font-600 leading-none">
                      Bot
                    </span>
                  </div>
                  <div class="font-v2-mono text-11px text-v2-muted truncate mt-1px">ID: {{ user.id }}</div>
                  <div
                    v-if="user.description?.trim()"
                    class="text-11px text-v2-muted truncate mt-2px"
                    :data-testid="`v2-quick-search-user-desc-${user.id}`">
                    {{ user.description.trim() }}
                  </div>
                </div>
              </div>

              <button
                v-if="contactsStore.contactByUserId[user.id]"
                type="button"
                class="inline-flex items-center gap-4px px-10px py-5px rounded-8px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-ink hover:border-v2-accent cursor-pointer shrink-0"
                :data-testid="`v2-quick-search-open-dm-${user.id}`"
                @click="handleStartDirect(user.id)">
                <span>发消息</span>
              </button>
              <button
                v-else
                type="button"
                class="inline-flex items-center gap-4px px-10px py-5px rounded-8px bg-v2-accent hover:bg-v2-accent-hover text-white border-0 text-12px font-500 cursor-pointer shrink-0 disabled:opacity-50"
                :data-testid="`v2-quick-search-add-${user.id}`"
                :disabled="sendingRequestUserId === user.id"
                @click="handleAddFriend(user.id)">
                <Plus :size="13" />
                <span>{{ sendingRequestUserId === user.id ? '发送中...' : '加好友' }}</span>
              </button>
            </li>
          </ul>
        </div>

        <!-- 本地已有会话与群聊过滤 -->
        <div v-if="scope === 'all' || scope === 'rooms'" class="flex flex-col gap-6px">
          <div class="px-6px text-11px font-600 text-v2-muted">已有会话与群聊</div>
          <div v-if="filteredRooms.length === 0" class="px-10px py-8px text-12px text-v2-muted">无匹配的本地会话</div>
          <ul v-else class="m-0 p-0 list-none flex flex-col gap-4px" data-testid="v2-quick-search-rooms">
            <li v-for="room in filteredRooms" :key="room.roomId">
              <button
                type="button"
                class="w-full text-left flex items-center justify-between gap-10px px-10px py-8px rounded-10px border-0 cursor-pointer transition-colors"
                :class="
                  room.roomId === activeRoomId
                    ? 'bg-v2-active text-v2-ai-ink'
                    : 'bg-transparent text-v2-ink hover:bg-v2-sidebar'
                "
                :data-testid="`v2-quick-search-room-${room.roomId}`"
                @click="handleSelectRoom(room.roomId)">
                <div class="flex items-center gap-10px min-w-0">
                  <div
                    class="w-30px h-30px rounded-8px flex items-center justify-center shrink-0 text-12px font-600"
                    :class="
                      room.roomType === 'GROUP'
                        ? 'bg-v2-canvas border border-solid border-v2-border text-v2-accent'
                        : 'bg-v2-rail text-v2-ink'
                    ">
                    <Hash v-if="room.roomType === 'GROUP'" :size="15" />
                    <Bot v-else-if="isBotRoom(room)" :size="15" />
                    <span v-else>{{ room.displayName.slice(0, 1).toUpperCase() }}</span>
                  </div>
                  <div class="min-w-0">
                    <div class="text-13px font-600 truncate">
                      {{ room.roomType === 'GROUP' ? `# ${room.displayName}` : room.displayName }}
                    </div>
                    <div
                      v-if="room.unreadCount > 0 || room.previewText"
                      class="text-11px text-v2-muted truncate mt-1px">
                      {{ room.unreadCount > 0 ? `${room.unreadCount} 条未读` : room.previewText }}
                    </div>
                  </div>
                </div>
                <span class="inline-flex items-center gap-4px text-11px text-v2-accent shrink-0">
                  <CornerDownLeft :size="12" />
                  <span>进入</span>
                </span>
              </button>
            </li>
          </ul>
        </div>

        <!-- 已启用 AI 助手快捷入口 -->
        <div v-if="(scope === 'all' || scope === 'bots') && filteredBots.length > 0" class="flex flex-col gap-6px">
          <div class="px-6px text-11px font-600 text-v2-muted">AI 助手</div>
          <ul class="m-0 p-0 list-none flex flex-col gap-4px" data-testid="v2-quick-search-bots">
            <li v-for="bot in filteredBots" :key="bot.botId">
              <button
                type="button"
                class="w-full text-left flex items-center justify-between gap-10px px-10px py-8px rounded-10px border-0 bg-transparent hover:bg-v2-ai-bg cursor-pointer transition-colors"
                :data-testid="`v2-quick-search-bot-${bot.botId}`"
                @click="handleStartDirect(bot.botId)">
                <div class="flex items-center gap-10px min-w-0">
                  <div
                    class="w-32px h-32px rounded-8px bg-v2-ai-bg border border-solid border-v2-ai-border text-v2-accent flex items-center justify-center shrink-0">
                    <Bot :size="16" />
                  </div>
                  <div class="min-w-0">
                    <div class="flex items-center gap-6px">
                      <span class="text-13px font-600 text-v2-ink truncate">{{ bot.displayName }}</span>
                      <span
                        class="px-5px py-1px rounded-4px bg-v2-active text-v2-ai-ink font-v2-mono text-10px font-600 leading-none">
                        AI
                      </span>
                    </div>
                    <div
                      class="text-11px text-v2-muted truncate mt-1px"
                      :data-testid="`v2-quick-search-bot-desc-${bot.botId}`">
                      {{ bot.description?.trim() || bot.persona || '随时提问 · 纪要 · 代码' }}
                    </div>
                  </div>
                </div>
                <span class="text-11px text-v2-accent shrink-0">私聊</span>
              </button>
            </li>
          </ul>
        </div>
      </div>

      <!-- 底部精简提示条（桌面端专属） -->
      <footer
        v-if="desktopLayout"
        class="px-16px py-9px border-t border-solid border-v2-border bg-v2-sidebar flex items-center justify-between text-11px text-v2-muted shrink-0">
        <span>按 Enter 远程搜索用户 · Esc 关闭</span>
        <span>支持精确账号 ID 搜索添加好友</span>
      </footer>
    </section>
  </div>
</template>

<script setup lang="ts">
import { ArrowLeft, Bot, CornerDownLeft, Hash, Plus, Search, X } from 'lucide-vue-next'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useV2BotStore } from '@/core/stores/bot'
import { useV2ContactsStore } from '@/core/stores/contacts'
import { formatBotShareAuthError, isBotAccount, type V2RoomView } from '@/core/types'
import type { PublicUser } from '@/platform/contracts/auth'
import { V2HttpError } from '@/platform/contracts/http'

type SearchScope = 'all' | 'users' | 'rooms' | 'bots'

const props = withDefaults(
  defineProps<{
    rooms: V2RoomView[]
    activeRoomId: string | null
    botIds?: string[]
    desktopLayout?: boolean
  }>(),
  {
    desktopLayout: true
  }
)

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'select-room', roomId: string): void
  (e: 'start-direct', peerUserId: string): void
}>()

const contactsStore = useV2ContactsStore()
const botStore = useV2BotStore()

const scopeTabs: Array<{ value: SearchScope; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'users', label: '账号 ID / 新用户' },
  { value: 'rooms', label: '群聊与会话' },
  { value: 'bots', label: 'AI 助手' }
]

const inputRef = ref<HTMLInputElement | null>(null)
const query = ref('')
const scope = ref<SearchScope>('all')
const remoteResults = ref<PublicUser[]>([])
const searchingRemote = ref(false)
const hasSearchedRemote = ref(false)
const sendingRequestUserId = ref<string | null>(null)
const feedback = ref<string | null>(null)
const feedbackKind = ref<'info' | 'error'>('info')
let searchSeq = 0

watch(query, (val) => {
  if (!val.trim()) {
    searchSeq += 1
    remoteResults.value = []
    searchingRemote.value = false
    hasSearchedRemote.value = false
    feedback.value = null
  }
})

const botIdSet = computed(() => new Set(props.botIds ?? []))

const isBotRoom = (room: V2RoomView): boolean => {
  if (room.roomType !== 'DIRECT' || !room.peerUserId) return false
  return isBotAccount(room.peerUser) || isBotAccount({ id: room.peerUserId }) || botIdSet.value.has(room.peerUserId)
}

const filteredRooms = computed(() => {
  const kw = query.value.trim().toLowerCase()
  const matched = props.rooms.filter((room) => {
    if (!kw) return true
    return (
      room.displayName.toLowerCase().includes(kw) ||
      room.name.toLowerCase().includes(kw) ||
      (room.peerUserId?.toLowerCase().includes(kw) ?? false) ||
      room.roomId.toLowerCase().includes(kw)
    )
  })
  return matched.slice(0, 8)
})

const filteredBots = computed(() => {
  const kw = query.value.trim().toLowerCase()
  return botStore.enabledBots.filter((bot) => {
    if (!kw) return true
    return bot.displayName.toLowerCase().includes(kw) || bot.botId.toLowerCase().includes(kw)
  })
})

const handleEnterKeydown = (event: KeyboardEvent) => {
  if (event.isComposing || event.keyCode === 229) return
  void runRemoteSearch()
}

const runRemoteSearch = async () => {
  const kw = query.value.trim()
  if (!kw) return
  const seq = ++searchSeq
  feedback.value = null
  hasSearchedRemote.value = true
  searchingRemote.value = true
  try {
    const items = await contactsStore.searchUsers(kw)
    if (seq !== searchSeq) return
    remoteResults.value = items
  } catch (error) {
    if (seq !== searchSeq) return
    feedbackKind.value = 'error'
    feedback.value = error instanceof Error ? error.message : String(error)
  } finally {
    if (seq === searchSeq) {
      searchingRemote.value = false
    }
  }
}

const handleAddFriend = async (userId: string) => {
  if (sendingRequestUserId.value) return
  sendingRequestUserId.value = userId
  feedback.value = null
  try {
    const targetUser = remoteResults.value.find((u) => u.id === userId)
    const isTargetBot = isBotAccount(targetUser) || isBotAccount({ id: userId })
    const res = await contactsStore.sendFriendRequest(userId)
    feedbackKind.value = 'info'
    feedback.value = res.autoAccepted
      ? '已直接添加为联系人（Bot 自动通过）'
      : isTargetBot
        ? '好友申请已发送，等待 Bot 主人审批'
        : '好友申请已发送'
  } catch (error) {
    feedbackKind.value = 'error'
    if (error instanceof V2HttpError && error.status === 403) {
      const authError = formatBotShareAuthError(error.code, error.message)
      if (authError) {
        feedback.value = authError
        return
      }
    }
    feedback.value = error instanceof Error ? error.message : String(error)
  } finally {
    sendingRequestUserId.value = null
  }
}

const handleSelectRoom = (roomId: string) => {
  emit('select-room', roomId)
  emit('close')
}

const handleStartDirect = (peerUserId: string) => {
  emit('start-direct', peerUserId)
  emit('close')
}

const handleGlobalKeydown = (event: KeyboardEvent) => {
  if (event.key === 'Escape') {
    event.preventDefault()
    emit('close')
  }
}

onMounted(() => {
  searchSeq += 1
  remoteResults.value = []
  hasSearchedRemote.value = false
  window.addEventListener('keydown', handleGlobalKeydown)
  void nextTick(() => {
    inputRef.value?.focus()
  })
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleGlobalKeydown)
})
</script>
