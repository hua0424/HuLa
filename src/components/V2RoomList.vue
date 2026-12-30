<template>
  <section class="flex flex-col h-full bg-v2-sidebar select-none" data-testid="v2-room-list" @click="closeRoomMenu">
    <!-- 顶部检索与建群条 -->
    <header class="p-12px border-b border-solid border-v2-border flex items-center gap-8px shrink-0">
      <button
        v-if="!desktopLayout"
        type="button"
        class="flex-1 min-w-0 h-34px px-10px rounded-8px border border-solid border-v2-border bg-v2-canvas text-13px text-v2-muted hover:border-v2-accent flex items-center gap-8px cursor-pointer transition-colors text-left"
        data-testid="v2-quick-search-trigger"
        aria-label="搜索会话、群聊或账号 ID"
        @click="$emit('open-quick-search')">
        <Search :size="15" class="text-v2-muted shrink-0" />
        <span class="truncate">搜索会话、群聊或账号 ID</span>
      </button>
      <div v-else class="relative flex-1 flex items-center min-w-0">
        <Search :size="15" class="text-v2-muted absolute left-10px pointer-events-none" />
        <input
          v-model="searchQuery"
          type="search"
          class="v2-search-input w-full h-32px box-border rounded-8px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-ink placeholder:text-v2-muted pl-30px pr-36px outline-none transition-colors"
          placeholder="搜索人、群或 ID"
          data-testid="v2-rooms-search"
          aria-label="搜索会话" />
        <button
          v-if="showShortcutHint && !searchQuery"
          type="button"
          class="absolute right-6px px-5px py-1px text-10px font-v2-mono text-v2-muted hover:text-v2-accent bg-v2-sidebar border border-solid border-v2-border hover:border-v2-accent rounded-4px cursor-pointer transition-colors"
          data-testid="v2-quick-search-trigger"
          aria-label="打开快捷搜索弹窗"
          title="快捷搜索 (⌘K / Ctrl+K)"
          @click="$emit('open-quick-search')">
          ⌘K
        </button>
      </div>
      <button
        type="button"
        class="w-32px h-32px shrink-0 rounded-8px border border-solid border-v2-border bg-v2-canvas text-v2-muted hover:text-v2-accent hover:border-v2-accent hover:bg-v2-active flex items-center justify-center cursor-pointer transition-colors"
        data-testid="v2-create-group-open"
        :aria-label="showCreateGroup ? '取消创建群聊' : '创建群聊'"
        :title="showCreateGroup ? '取消建群' : '创建群聊'"
        @click="showCreateGroup = !showCreateGroup">
        <X v-if="showCreateGroup" :size="16" />
        <Plus v-else :size="16" />
      </button>
    </header>

    <!-- 4 项快速筛选条（全部 / 群聊 / Bot / 私聊） -->
    <div
      class="px-12px py-8px border-b border-solid border-v2-border flex items-center gap-4px shrink-0 bg-v2-sidebar"
      data-testid="v2-room-filters"
      role="tablist"
      aria-label="会话快速筛选">
      <button
        v-for="tab in filterOptions"
        :key="tab.value"
        type="button"
        role="tab"
        :aria-selected="activeFilter === tab.value"
        class="flex-1 py-4px rounded-6px border-0 text-12px cursor-pointer transition-colors"
        :class="
          activeFilter === tab.value
            ? 'bg-v2-active text-v2-ai-ink font-600'
            : 'bg-transparent text-v2-muted hover:bg-v2-canvas hover:text-v2-ink'
        "
        :data-testid="`v2-room-filter-${tab.value}`"
        @click="handleSelectFilter(tab.value)">
        {{ tab.label }}
      </button>
    </div>

    <!-- 创建群聊面板 -->
    <div
      v-if="showCreateGroup"
      class="p-10px border-b border-solid border-v2-border bg-v2-canvas flex flex-col gap-8px shrink-0"
      data-testid="v2-create-group-form">
      <input
        v-model="groupName"
        type="text"
        maxlength="64"
        class="v2-search-input rounded-8px border border-solid border-v2-border px-10px py-6px text-12px text-v2-ink bg-v2-canvas outline-none"
        placeholder="输入群名称（必填）"
        data-testid="v2-create-group-name"
        aria-label="新群名称" />
      <div class="flex items-center justify-between gap-6px">
        <button
          type="button"
          class="px-8px py-4px rounded-6px border border-solid border-v2-border bg-v2-canvas text-11px text-v2-muted hover:text-v2-ink cursor-pointer truncate"
          data-testid="v2-create-group-avatar"
          aria-label="选择群头像"
          @click="pickGroupAvatar">
          {{ selectedAvatar ? `头像: ${selectedAvatar.name}` : '可选：群头像 (≤2 MiB)' }}
        </button>
        <button
          type="button"
          class="px-10px py-5px rounded-6px bg-v2-accent hover:bg-v2-accent-hover text-white border-0 text-12px font-500 cursor-pointer shrink-0 disabled:opacity-45 disabled:cursor-not-allowed"
          data-testid="v2-create-group-submit"
          aria-label="确认创建群聊"
          :disabled="!groupName.trim() || Boolean(props.creatingGroup)"
          @click="submitCreateGroup">
          {{ props.creatingGroup ? '创建中...' : '创建群聊' }}
        </button>
      </div>
      <div
        v-if="createError || props.createGroupError"
        class="text-11px text-v2-danger"
        data-testid="v2-create-group-error">
        {{ createError || props.createGroupError }}
      </div>
    </div>

    <!-- 侧栏滚动区：顶置「我的 AIClaw」卡 + 会话列表 -->
    <div
      class="v2-scroll flex-1 overflow-y-auto px-10px py-10px flex flex-col gap-14px"
      :class="desktopLayout ? '' : 'pb-84px'"
      @scroll.passive="closeRoomMenu">
      <!-- 顶置「我的 AIClaw」卡片（仅当存在已启用 Bot 时展示，0 个时完全隐藏） -->
      <button
        v-if="pinnedBot"
        type="button"
        class="w-full text-left flex items-center justify-between gap-8px p-10px rounded-10px bg-v2-canvas border border-solid border-v2-border hover:border-v2-accent cursor-pointer transition-colors shrink-0"
        data-testid="v2-pinned-bot-card"
        :aria-label="`打开 ${pinnedBot.displayName} 私聊`"
        @click="$emit('start-bot-direct', pinnedBot.botId)">
        <div class="flex items-center gap-10px min-w-0">
          <div
            class="relative w-32px h-32px rounded-8px bg-v2-ai-bg border border-solid border-v2-ai-border flex items-center justify-center text-v2-accent shrink-0 overflow-visible">
            <img
              v-if="pinnedBot.avatarUrl"
              :src="pinnedBot.avatarUrl"
              :alt="pinnedBot.displayName"
              class="w-full h-full rounded-7px object-cover" />
            <Bot v-else :size="17" />
            <span
              v-if="pinnedBot.hostOnline"
              class="absolute -bottom-2px -right-2px w-8px h-8px rounded-full bg-v2-online ring-2 ring-v2-canvas"
              data-testid="v2-pinned-bot-online" />
          </div>
          <div class="min-w-0">
            <div class="flex items-center gap-6px">
              <span class="truncate text-13px font-600 text-v2-ink">{{ pinnedBot.displayName }}</span>
              <span
                class="px-5px py-1px rounded-4px bg-v2-active text-v2-ai-ink font-v2-mono text-10px font-600 leading-none shrink-0">
                AI
              </span>
            </div>
            <p class="truncate text-11px text-v2-muted m-0 mt-2px">随时提问 · 纪要 · 代码</p>
          </div>
        </div>
        <ChevronRight :size="15" class="text-v2-muted shrink-0" />
      </button>

      <div
        v-if="displayedRooms.length === 0"
        class="flex-1 flex items-center justify-center p-16px text-12px text-v2-muted text-center">
        {{ emptyHintText }}
      </div>

      <template v-else>
        <div v-for="section in displaySections" :key="section.key" class="flex flex-col gap-4px">
          <div v-if="section.title" class="px-8px py-2px text-11px font-600 text-v2-muted tracking-wide">
            {{ section.title }}
          </div>
          <ul class="m-0 p-0 list-none flex flex-col gap-2px">
            <li
              v-for="room in section.rooms"
              :key="room.roomId"
              class="group relative flex items-center gap-10px px-8px py-7px rounded-8px cursor-pointer transition-colors"
              :class="room.roomId === activeRoomId ? 'bg-v2-active text-v2-ai-ink' : 'text-v2-ink hover:bg-v2-rail'"
              :data-testid="`v2-room-item-${room.roomId}`"
              @click="handleSelectRoom(room.roomId)">
              <div
                class="w-30px h-30px rounded-8px flex items-center justify-center shrink-0 overflow-hidden text-12px font-600"
                :class="roomAvatarClass(room)">
                <img
                  v-if="room.displayAvatarUrl"
                  :src="room.displayAvatarUrl"
                  :alt="room.displayName"
                  class="w-full h-full object-cover" />
                <Hash v-else-if="room.roomType === 'GROUP'" :size="15" />
                <Bot v-else-if="isBotRoom(room)" :size="15" />
                <span v-else>{{ room.displayName.slice(0, 1).toUpperCase() }}</span>
              </div>

              <div class="flex-1 min-w-0">
                <div class="flex items-center justify-between gap-6px">
                  <span
                    class="text-13px truncate"
                    :class="room.roomId === activeRoomId ? 'font-600 text-v2-ai-ink' : 'font-500 text-v2-ink'">
                    {{ room.displayName }}
                  </span>
                  <div class="flex items-center gap-4px shrink-0">
                    <span
                      v-if="room.hasTopicUnreadMention"
                      class="px-5px py-1px rounded-4px bg-v2-active border border-solid border-v2-ai-border text-10px font-600 text-v2-accent leading-none shrink-0"
                      :data-testid="`v2-room-topic-mention-${room.roomId}`"
                      aria-label="话题内有提及我的消息"
                      title="话题中有人 @我">
                      @
                    </span>
                    <BellOff v-if="room.muted" :size="12" class="text-v2-muted" />
                    <span
                      v-if="room.unreadCount > 0"
                      class="px-6px py-1px min-w-18px text-center rounded-full font-v2-mono text-11px font-600 leading-tight shrink-0"
                      :class="room.muted ? 'bg-v2-border text-v2-muted' : 'bg-v2-accent text-white'"
                      :data-testid="`v2-room-unread-${room.roomId}`">
                      {{ room.unreadCount }}
                    </span>
                  </div>
                </div>
                <div v-if="room.previewText" class="text-11px text-v2-muted truncate mt-1px">
                  {{ room.previewText }}
                </div>
              </div>

              <div
                v-if="desktopLayout"
                class="absolute right-6px top-1/2 -translate-y-1/2 flex items-center gap-2px pl-6px rounded-6px opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-within:opacity-100 focus-within:pointer-events-auto transition-opacity"
                :class="room.roomId === activeRoomId ? 'bg-v2-active' : 'bg-v2-rail'"
                @click.stop>
                <button
                  type="button"
                  class="w-22px h-22px rounded-6px border border-solid border-v2-border bg-v2-canvas text-v2-muted hover:text-v2-accent flex items-center justify-center cursor-pointer"
                  :data-testid="`v2-room-pin-${room.roomId}`"
                  :aria-label="room.pinned ? '取消置顶' : '置顶会话'"
                  :title="room.pinned ? '取消置顶' : '置顶会话'"
                  @click="$emit('toggle-pin', room.roomId, !room.pinned)">
                  <PinOff v-if="room.pinned" :size="12" />
                  <Pin v-else :size="12" />
                </button>
                <button
                  type="button"
                  class="w-22px h-22px rounded-6px border border-solid border-v2-border bg-v2-canvas text-v2-muted hover:text-v2-accent flex items-center justify-center cursor-pointer"
                  :data-testid="`v2-room-mute-${room.roomId}`"
                  :aria-label="room.muted ? '关闭免打扰' : '开启免打扰'"
                  :title="room.muted ? '取消静音' : '免打扰'"
                  @click="$emit('toggle-mute', room.roomId, !room.muted)">
                  <Bell v-if="room.muted" :size="12" />
                  <BellOff v-else :size="12" />
                </button>
              </div>

              <div v-else class="relative shrink-0" @click.stop>
                <button
                  type="button"
                  class="w-32px h-32px rounded-8px border-0 bg-transparent text-v2-muted hover:bg-v2-rail hover:text-v2-ink flex items-center justify-center cursor-pointer"
                  :data-testid="`v2-room-menu-${room.roomId}`"
                  :aria-label="`更多会话操作 ${room.displayName}`"
                  :aria-expanded="openRoomMenuId === room.roomId"
                  @click.stop="toggleRoomMenu(room.roomId)">
                  <MoreHorizontal :size="16" />
                </button>
                <div
                  v-if="openRoomMenuId === room.roomId"
                  class="absolute right-0 top-34px z-20 min-w-128px rounded-10px bg-v2-canvas border border-solid border-v2-border shadow-[0_12px_32px_rgba(15,23,42,0.08)] p-4px flex flex-col gap-2px"
                  :data-testid="`v2-room-menu-popover-${room.roomId}`">
                  <button
                    type="button"
                    class="w-full text-left flex items-center gap-7px px-10px py-8px rounded-6px border-0 bg-transparent hover:bg-v2-sidebar text-12px text-v2-ink cursor-pointer"
                    :data-testid="`v2-room-pin-${room.roomId}`"
                    :aria-label="room.pinned ? '取消置顶' : '置顶会话'"
                    @click="handleTogglePin(room.roomId, !room.pinned)">
                    <PinOff v-if="room.pinned" :size="13" class="text-v2-muted" />
                    <Pin v-else :size="13" class="text-v2-muted" />
                    <span>{{ room.pinned ? '取消置顶' : '置顶会话' }}</span>
                  </button>
                  <button
                    type="button"
                    class="w-full text-left flex items-center gap-7px px-10px py-8px rounded-6px border-0 bg-transparent hover:bg-v2-sidebar text-12px text-v2-ink cursor-pointer"
                    :data-testid="`v2-room-mute-${room.roomId}`"
                    :aria-label="room.muted ? '关闭免打扰' : '开启免打扰'"
                    @click="handleToggleMute(room.roomId, !room.muted)">
                    <Bell v-if="room.muted" :size="13" class="text-v2-muted" />
                    <BellOff v-else :size="13" class="text-v2-muted" />
                    <span>{{ room.muted ? '关闭免打扰' : '开启免打扰' }}</span>
                  </button>
                </div>
              </div>
            </li>
          </ul>
        </div>
      </template>
    </div>
  </section>
</template>

<script setup lang="ts">
import { Bell, BellOff, Bot, ChevronRight, Hash, MoreHorizontal, Pin, PinOff, Plus, Search, X } from 'lucide-vue-next'
import { computed, ref, watch } from 'vue'
import { getV2CoreContext } from '@/core/context'
import { isBotAccount, type V2RoomView } from '@/core/types'
import { MAX_AVATAR_BYTES, type PickedFile } from '@/platform/contracts/file'

export interface V2PinnedBotInfo {
  botId: string
  displayName: string
  avatarUrl: string | null
  hostOnline: boolean
}

type RoomQuickFilter = 'all' | 'groups' | 'bots' | 'direct'

const props = withDefaults(
  defineProps<{
    rooms: V2RoomView[]
    activeRoomId: string | null
    loading: boolean
    desktopLayout?: boolean
    creatingGroup?: boolean
    createGroupError?: string | null
    mode?: 'all' | 'groups'
    botIds?: string[]
    pinnedBot?: V2PinnedBotInfo | null
    showShortcutHint?: boolean
  }>(),
  {
    desktopLayout: true
  }
)

const emit = defineEmits<{
  (e: 'select', roomId: string): void
  (e: 'refresh'): void
  (e: 'toggle-pin', roomId: string, pinned: boolean): void
  (e: 'toggle-mute', roomId: string, muted: boolean): void
  (e: 'create-group', input: { name: string; avatarFile?: PickedFile | null; onSuccess?: () => void }): void
  (e: 'start-bot-direct', botId: string): void
  (e: 'open-quick-search'): void
}>()

const filterOptions: Array<{ value: RoomQuickFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'groups', label: '群聊' },
  { value: 'bots', label: 'Bot' },
  { value: 'direct', label: '私聊' }
]

const showCreateGroup = ref(false)
const groupName = ref('')
const selectedAvatar = ref<PickedFile | null>(null)
const createError = ref<string | null>(null)
const searchQuery = ref('')
const activeFilter = ref<RoomQuickFilter>(props.mode === 'groups' ? 'groups' : 'all')
const openRoomMenuId = ref<string | null>(null)

const closeRoomMenu = () => {
  openRoomMenuId.value = null
}

const toggleRoomMenu = (roomId: string) => {
  openRoomMenuId.value = openRoomMenuId.value === roomId ? null : roomId
}

const handleSelectFilter = (filter: RoomQuickFilter) => {
  closeRoomMenu()
  activeFilter.value = filter
}

const handleSelectRoom = (roomId: string) => {
  closeRoomMenu()
  emit('select', roomId)
}

const handleTogglePin = (roomId: string, pinned: boolean) => {
  closeRoomMenu()
  emit('toggle-pin', roomId, pinned)
}

const handleToggleMute = (roomId: string, muted: boolean) => {
  closeRoomMenu()
  emit('toggle-mute', roomId, muted)
}

watch(
  () => props.mode,
  (nextMode) => {
    if (nextMode === 'groups') {
      activeFilter.value = 'groups'
    } else if (nextMode === 'all' && activeFilter.value === 'groups') {
      activeFilter.value = 'all'
    }
  }
)

const botIdSet = computed(() => new Set(props.botIds ?? []))

const isBotRoom = (room: V2RoomView): boolean => {
  if (room.roomType !== 'DIRECT' || !room.peerUserId) return false
  return isBotAccount(room.peerUser) || isBotAccount({ id: room.peerUserId }) || botIdSet.value.has(room.peerUserId)
}

const roomAvatarClass = (room: V2RoomView): string => {
  if (room.roomType === 'GROUP') {
    return room.roomId === props.activeRoomId
      ? 'bg-v2-canvas text-v2-accent border border-solid border-v2-ai-border'
      : 'bg-v2-rail text-v2-muted'
  }
  if (isBotRoom(room)) {
    return 'bg-v2-ai-bg text-v2-accent border border-solid border-v2-ai-border'
  }
  return 'bg-v2-rail text-v2-ink'
}

const displayedRooms = computed<V2RoomView[]>(() => {
  const keyword = searchQuery.value.trim().toLowerCase()
  return props.rooms.filter((room) => {
    if (activeFilter.value === 'groups' && room.roomType !== 'GROUP') return false
    if (activeFilter.value === 'bots' && !isBotRoom(room)) return false
    if (activeFilter.value === 'direct' && (room.roomType !== 'DIRECT' || isBotRoom(room))) return false
    if (!keyword) return true
    return (
      room.displayName.toLowerCase().includes(keyword) ||
      room.name.toLowerCase().includes(keyword) ||
      (room.peerUser?.username?.toLowerCase().includes(keyword) ?? false) ||
      (room.peerUserId?.toLowerCase().includes(keyword) ?? false) ||
      room.roomId.toLowerCase().includes(keyword)
    )
  })
})

const groupedSections = computed<Array<{ key: string; title: string; rooms: V2RoomView[] }> | null>(() => {
  if (activeFilter.value !== 'all' || searchQuery.value.trim()) return null
  const pinned: V2RoomView[] = []
  const groups: V2RoomView[] = []
  const bots: V2RoomView[] = []
  const direct: V2RoomView[] = []

  for (const room of displayedRooms.value) {
    if (room.pinned) {
      pinned.push(room)
    } else if (room.roomType === 'GROUP') {
      groups.push(room)
    } else if (isBotRoom(room)) {
      bots.push(room)
    } else {
      direct.push(room)
    }
  }

  const sections: Array<{ key: string; title: string; rooms: V2RoomView[] }> = []
  if (pinned.length > 0) sections.push({ key: 'pinned', title: '星标置顶', rooms: pinned })
  if (groups.length > 0) sections.push({ key: 'groups', title: '群聊', rooms: groups })
  if (bots.length > 0) sections.push({ key: 'bots', title: 'Bot', rooms: bots })
  if (direct.length > 0) sections.push({ key: 'direct', title: '私聊', rooms: direct })
  return sections
})

const displaySections = computed<Array<{ key: string; title: string | null; rooms: V2RoomView[] }>>(() => {
  if (groupedSections.value) {
    return groupedSections.value
  }
  return [{ key: 'flat', title: null, rooms: displayedRooms.value }]
})

watch(displayedRooms, (nextRooms) => {
  if (openRoomMenuId.value && !nextRooms.some((r) => r.roomId === openRoomMenuId.value)) {
    openRoomMenuId.value = null
  }
})

const emptyHintText = computed(() => {
  if (searchQuery.value.trim()) return '未找到匹配的会话'
  if (activeFilter.value === 'groups') return '暂无群聊，可点击右上角 + 创建群聊'
  if (activeFilter.value === 'bots') return '暂无 Bot 会话'
  if (activeFilter.value === 'direct') return '暂无私聊会话，可在联系人页发起私聊'
  return '暂无会话，可在联系人页发起私聊或点击右上角 + 建群'
})

const pickGroupAvatar = async () => {
  createError.value = null
  try {
    const ctx = getV2CoreContext()
    const files = await ctx.platform.file.pickFiles({
      accept: 'image',
      multiple: false,
      maxBytes: MAX_AVATAR_BYTES
    })
    selectedAvatar.value = files[0] ?? null
  } catch (error) {
    createError.value = error instanceof Error ? error.message : String(error)
  }
}

const submitCreateGroup = () => {
  const name = groupName.value.trim()
  if (!name || props.creatingGroup) return
  createError.value = null
  emit('create-group', {
    name,
    avatarFile: selectedAvatar.value,
    onSuccess: () => {
      groupName.value = ''
      selectedAvatar.value = null
      searchQuery.value = ''
      showCreateGroup.value = false
    }
  })
}
</script>
