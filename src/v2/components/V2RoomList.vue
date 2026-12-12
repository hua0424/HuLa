<template>
  <section class="flex flex-col h-full bg-#ffffff" data-testid="v2-room-list">
    <header class="flex items-center justify-between gap-6px px-12px py-10px border-b border-solid border-#e5e7eb">
      <h2 class="text-14px font-600 m-0 text-#111827">消息会话</h2>
      <div class="flex items-center gap-6px">
        <button
          type="button"
          class="px-8px py-4px rounded-6px bg-#2563eb text-#ffffff border-0 text-12px cursor-pointer"
          data-testid="v2-create-group-open"
          aria-label="创建群聊"
          @click="showCreateGroup = !showCreateGroup">
          {{ showCreateGroup ? '取消' : '建群' }}
        </button>
        <button
          type="button"
          class="px-8px py-4px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-12px text-#374151 cursor-pointer"
          data-testid="v2-rooms-refresh"
          aria-label="刷新会话列表"
          :disabled="loading"
          @click="$emit('refresh')">
          {{ loading ? '同步中...' : '刷新' }}
        </button>
      </div>
    </header>

    <!-- 创建群聊面板 -->
    <div
      v-if="showCreateGroup"
      class="p-10px border-b border-solid border-#e5e7eb bg-#f8fafc flex flex-col gap-6px"
      data-testid="v2-create-group-form">
      <input
        v-model="groupName"
        type="text"
        maxlength="64"
        class="rounded-6px border border-solid border-#d1d5db px-8px py-5px text-12px bg-#ffffff"
        placeholder="输入群名称（必填）"
        data-testid="v2-create-group-name"
        aria-label="新群名称" />
      <div class="flex items-center justify-between gap-6px">
        <button
          type="button"
          class="px-8px py-4px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-11px text-#374151 cursor-pointer"
          data-testid="v2-create-group-avatar"
          aria-label="选择群头像"
          @click="pickGroupAvatar">
          {{ selectedAvatar ? `头像: ${selectedAvatar.name}` : '可选：群头像 (≤2 MiB)' }}
        </button>
        <button
          type="button"
          class="px-10px py-4px rounded-6px bg-#0f766e text-#ffffff border-0 text-12px cursor-pointer disabled:opacity-50"
          data-testid="v2-create-group-submit"
          aria-label="确认创建群聊"
          :disabled="!groupName.trim() || Boolean(props.creatingGroup)"
          @click="submitCreateGroup">
          {{ props.creatingGroup ? '创建中...' : '创建群聊' }}
        </button>
      </div>
      <div
        v-if="createError || props.createGroupError"
        class="text-11px text-#dc2626"
        data-testid="v2-create-group-error">
        {{ createError || props.createGroupError }}
      </div>
    </div>

    <div v-if="rooms.length === 0" class="flex-1 flex items-center justify-center p-16px text-13px text-#6b7280">
      暂无会话，可在联系人页发起私聊或点击上方“建群”
    </div>

    <ul v-else class="flex-1 overflow-y-auto m-0 p-0 list-none">
      <li
        v-for="room in rooms"
        :key="room.roomId"
        class="flex items-center gap-10px px-12px py-10px border-b border-solid border-#f3f4f6 cursor-pointer transition-colors"
        :class="room.roomId === activeRoomId ? 'bg-#eff6ff' : 'hover:bg-#f9fafb'"
        :data-testid="`v2-room-item-${room.roomId}`"
        @click="$emit('select', room.roomId)">
        <div
          class="w-38px h-38px rounded-full bg-#dbeafe text-#1d4ed8 flex items-center justify-center shrink-0 overflow-hidden text-14px font-600">
          <img
            v-if="room.displayAvatarUrl"
            :src="room.displayAvatarUrl"
            :alt="room.displayName"
            class="w-full h-full object-cover" />
          <span v-else>{{ room.displayName.slice(0, 1).toUpperCase() }}</span>
        </div>

        <div class="flex-1 min-w-0">
          <div class="flex items-center justify-between gap-6px">
            <span class="text-13px font-600 text-#111827 truncate">
              <span v-if="room.pinned" class="text-11px text-#2563eb mr-4px">[置顶]</span>
              <span v-if="room.roomType === 'GROUP'" class="text-11px text-#0f766e mr-4px">[群]</span>
              {{ room.displayName }}
            </span>
            <span
              v-if="room.unreadCount > 0"
              class="px-6px py-1px rounded-full text-11px font-600 shrink-0"
              :class="room.muted ? 'bg-#d1d5db text-#374151' : 'bg-#ef4444 text-#ffffff'"
              :data-testid="`v2-room-unread-${room.roomId}`">
              {{ room.unreadCount }}
            </span>
          </div>
          <div class="flex items-center justify-between gap-6px mt-2px">
            <span class="text-12px text-#6b7280 truncate">{{ room.previewText || '暂无消息' }}</span>
            <span v-if="room.muted" class="text-10px text-#9ca3af shrink-0">免打扰</span>
          </div>
        </div>

        <div class="flex flex-col gap-4px shrink-0" @click.stop>
          <button
            type="button"
            class="px-6px py-2px rounded-4px border border-solid border-#e5e7eb bg-#ffffff text-10px text-#4b5563 cursor-pointer"
            :data-testid="`v2-room-pin-${room.roomId}`"
            :aria-label="room.pinned ? '取消置顶' : '置顶会话'"
            @click="$emit('toggle-pin', room.roomId, !room.pinned)">
            {{ room.pinned ? '取消置顶' : '置顶' }}
          </button>
          <button
            type="button"
            class="px-6px py-2px rounded-4px border border-solid border-#e5e7eb bg-#ffffff text-10px text-#4b5563 cursor-pointer"
            :data-testid="`v2-room-mute-${room.roomId}`"
            :aria-label="room.muted ? '关闭免打扰' : '开启免打扰'"
            @click="$emit('toggle-mute', room.roomId, !room.muted)">
            {{ room.muted ? '取消静音' : '免打扰' }}
          </button>
        </div>
      </li>
    </ul>
  </section>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { getV2CoreContext } from '@/v2/core/context'
import type { V2RoomView } from '@/v2/core/types'
import { MAX_AVATAR_BYTES, type PickedFile } from '@/v2/platform/contracts/file'

const props = defineProps<{
  rooms: V2RoomView[]
  activeRoomId: string | null
  loading: boolean
  creatingGroup?: boolean
  createGroupError?: string | null
}>()

const emit = defineEmits<{
  (e: 'select', roomId: string): void
  (e: 'refresh'): void
  (e: 'toggle-pin', roomId: string, pinned: boolean): void
  (e: 'toggle-mute', roomId: string, muted: boolean): void
  (e: 'create-group', input: { name: string; avatarFile?: PickedFile | null; onSuccess?: () => void }): void
}>()

const showCreateGroup = ref(false)
const groupName = ref('')
const selectedAvatar = ref<PickedFile | null>(null)
const createError = ref<string | null>(null)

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
      showCreateGroup.value = false
    }
  })
}
</script>
