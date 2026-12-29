<template>
  <div class="flex flex-col gap-10px pt-12px border-t border-solid border-v2-border">
    <div class="flex items-center justify-between">
      <span class="text-12px font-600 text-v2-muted">群成员 ({{ members.length }})</span>
      <button
        type="button"
        class="inline-flex items-center gap-4px px-7px py-3px rounded-6px border border-solid border-v2-border bg-v2-canvas text-11px text-v2-muted hover:text-v2-ink cursor-pointer disabled:opacity-50"
        data-testid="v2-group-members-refresh"
        aria-label="刷新群成员"
        :disabled="loadingMembers"
        @click="refreshMembers">
        <RefreshCw :size="11" />
        <span>刷新</span>
      </button>
    </div>

    <ul class="m-0 p-0 list-none flex flex-col gap-8px" data-testid="v2-group-members-list">
      <li
        v-for="member in sortedMembers"
        :key="member.userId"
        class="flex items-start gap-10px p-8px rounded-8px bg-v2-sidebar/70 border border-solid border-v2-border/70"
        :data-testid="`v2-group-member-${member.userId}`">
        <div
          class="w-30px h-30px rounded-8px flex items-center justify-center shrink-0 text-12px font-600 overflow-hidden mt-1px"
          :class="
            isBotAccount(member.user)
              ? 'bg-v2-ai-bg text-v2-accent border border-solid border-v2-ai-border'
              : member.userId === currentUserId
                ? 'bg-v2-active text-v2-ai-ink'
                : 'bg-v2-rail text-v2-ink'
          ">
          <Bot v-if="isBotAccount(member.user)" :size="15" />
          <span v-else>
            {{ resolveRoomDisplayName(member.nicknameInRoom, member.user.displayName).slice(0, 1).toUpperCase() }}
          </span>
        </div>

        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-5px flex-wrap">
            <span class="text-13px font-600 text-v2-ink truncate">
              {{ resolveRoomDisplayName(member.nicknameInRoom, member.user.displayName) }}
            </span>
            <span
              v-if="member.role === 'OWNER'"
              class="px-5px py-1px rounded-4px bg-v2-active text-v2-ai-ink text-10px font-500">
              群主
            </span>
            <span
              v-else-if="member.role === 'ADMIN'"
              class="px-5px py-1px rounded-4px bg-v2-ai-bg text-v2-ai-ink border border-solid border-v2-ai-border text-10px font-500"
              :data-testid="`v2-member-role-admin-${member.userId}`">
              管理员
            </span>
            <span
              v-if="isBotAccount(member.user)"
              class="px-5px py-1px rounded-4px bg-v2-active text-v2-ai-ink font-v2-mono text-10px font-600"
              :data-testid="`v2-group-member-bot-badge-${member.userId}`">
              Bot
            </span>
            <span
              v-else-if="member.userId === currentUserId"
              class="px-5px py-1px rounded-4px bg-v2-rail text-v2-muted text-10px">
              我
            </span>
            <span
              v-if="isMemberMuted(member)"
              class="px-5px py-1px rounded-4px bg-v2-warn-bg text-v2-warn border border-solid border-v2-warn-border text-10px font-500"
              :data-testid="`v2-member-muted-badge-${member.userId}`">
              {{ formatMemberMutedBadge(member) }}
            </span>
          </div>

          <div
            v-if="!isBotAccount(member.user) || member.nicknameInRoom"
            class="text-11px text-v2-muted truncate mt-1px">
            <template v-if="!isBotAccount(member.user)">@{{ member.user.username }}</template>
            <span v-if="member.nicknameInRoom">
              {{ isBotAccount(member.user) ? `原名 ${member.user.displayName}` : ` · 原名 ${member.user.displayName}` }}
            </span>
          </div>

          <div
            v-if="member.user.description?.trim()"
            class="text-11px text-v2-muted mt-2px break-words"
            :data-testid="`v2-group-member-desc-${member.userId}`">
            {{ member.user.description.trim() }}
          </div>

          <div class="flex items-center gap-4px flex-wrap mt-4px">
            <code
              class="font-v2-mono text-10px text-v2-muted break-all select-all"
              :data-testid="`v2-group-member-account-id-${member.userId}`">
              {{ member.userId }}
            </code>
            <button
              type="button"
              class="inline-flex items-center gap-3px rounded-4px border border-solid border-v2-border bg-v2-canvas text-v2-muted hover:text-v2-accent cursor-pointer shrink-0"
              :class="desktopLayout ? 'px-5px py-1px text-10px' : 'min-h-28px px-8px py-3px text-11px'"
              :data-testid="`v2-group-member-copy-id-${member.userId}`"
              aria-label="复制群成员账号 ID"
              @click="copyMemberAccountId(member.userId)">
              <Copy :size="10" />
              <span>复制</span>
            </button>
          </div>

          <div
            v-if="hasAnyMemberAction(member)"
            class="flex flex-wrap items-center mt-6px"
            :class="desktopLayout ? 'gap-6px' : 'gap-8px'">
            <button
              v-if="memberPermsById[member.userId]?.canSetAdmin"
              type="button"
              class="rounded-6px border border-solid border-v2-border bg-v2-canvas text-v2-ink hover:border-v2-accent cursor-pointer"
              :class="memberActionBtnClass"
              :data-testid="`v2-group-set-admin-${member.userId}`"
              aria-label="设为管理员"
              @click="handleSetAdmin(member.userId)">
              设为管理员
            </button>
            <button
              v-if="memberPermsById[member.userId]?.canRemoveAdmin"
              type="button"
              class="rounded-6px border border-solid border-v2-border bg-v2-canvas text-v2-muted hover:text-v2-ink cursor-pointer"
              :class="memberActionBtnClass"
              :data-testid="`v2-group-remove-admin-${member.userId}`"
              aria-label="取消管理员"
              @click="handleRemoveAdmin(member.userId)">
              取消管理员
            </button>
            <button
              v-if="memberPermsById[member.userId]?.canTransferOwnerTo"
              type="button"
              class="rounded-6px border border-solid border-v2-ai-border bg-v2-ai-bg text-v2-ai-ink hover:border-v2-accent cursor-pointer"
              :class="memberActionBtnClass"
              :data-testid="`v2-group-transfer-owner-${member.userId}`"
              aria-label="转让群主"
              @click="emit('request-transfer-owner', member)">
              转让群主
            </button>
            <button
              v-if="memberPermsById[member.userId]?.canMuteOrUnmute"
              type="button"
              class="rounded-6px border border-solid border-v2-warn-border bg-v2-warn-bg text-v2-warn cursor-pointer"
              :class="memberActionBtnClass"
              :data-testid="`v2-group-mute-trigger-${member.userId}`"
              aria-label="禁言群成员"
              @click="toggleMuteMenu(member.userId)">
              禁言
            </button>
            <button
              v-if="memberPermsById[member.userId]?.canMuteOrUnmute && isMemberMuted(member)"
              type="button"
              class="rounded-6px border border-solid border-v2-border bg-v2-canvas text-v2-ink hover:border-v2-accent cursor-pointer"
              :class="memberActionBtnClass"
              :data-testid="`v2-group-unmute-${member.userId}`"
              aria-label="解除群成员禁言"
              @click="handleUnmuteMember(member.userId)">
              解禁
            </button>
            <button
              v-if="memberPermsById[member.userId]?.canKick"
              type="button"
              class="rounded-6px border border-solid border-#fecaca bg-v2-canvas text-v2-danger hover:bg-#fef2f2 cursor-pointer"
              :class="memberActionBtnClass"
              :data-testid="`v2-group-remove-${member.userId}`"
              aria-label="移出群成员"
              @click="emit('request-remove-member', member)">
              移出
            </button>
          </div>

          <div
            v-if="openMutePickerUserId === member.userId && memberPermsById[member.userId]?.canMuteOrUnmute"
            class="flex flex-wrap items-center mt-6px p-6px rounded-6px bg-v2-canvas border border-solid border-v2-warn-border"
            :class="desktopLayout ? 'gap-4px' : 'gap-8px'"
            :data-testid="`v2-group-mute-picker-${member.userId}`">
            <span class="text-10px text-v2-muted mr-2px">禁言时长：</span>
            <button
              v-for="preset in GROUP_MUTE_DURATION_PRESETS"
              :key="preset.key"
              type="button"
              class="rounded-4px border border-solid border-v2-warn-border bg-v2-warn-bg text-v2-warn hover:opacity-85 cursor-pointer"
              :class="desktopLayout ? 'px-6px py-2px text-10px' : 'min-h-34px px-10px py-6px text-12px'"
              :data-testid="`v2-group-mute-opt-${member.userId}-${preset.key}`"
              @click="handleMuteMember(member.userId, preset.durationSeconds)">
              {{ preset.label }}
            </button>
          </div>
        </div>
      </li>
    </ul>

    <button
      v-if="membersNextCursor"
      type="button"
      class="self-center px-10px py-4px rounded-8px border border-solid border-v2-border bg-v2-canvas text-11px text-v2-accent hover:border-v2-accent cursor-pointer"
      data-testid="v2-group-members-load-more"
      aria-label="加载更多群成员"
      :disabled="loadingMembers"
      @click="loadMoreMembers">
      加载更多成员
    </button>
  </div>
</template>

<script setup lang="ts">
import { Bot, Copy, RefreshCw } from 'lucide-vue-next'
import { computed, ref, watch } from 'vue'
import { copyTextToClipboard } from '@/core/clipboard'
import { formatRoomSettingsError } from '@/core/errorMessages'
import {
  deriveMemberManagePermissions,
  formatMuteUntilLabel,
  GROUP_MUTE_DURATION_PRESETS,
  type GroupMemberRole,
  isMemberCurrentlyMuted,
  isPermanentMuteUntil,
  type MemberManagePermissions,
  sortGroupMembersForDisplay
} from '@/core/groupPermissions'
import { useV2ChatStore } from '@/core/stores/chat'
import { isBotAccount, type RoomMemberDto, resolveRoomDisplayName } from '@/core/types'

const props = withDefaults(
  defineProps<{
    roomId: string
    myRole: GroupMemberRole
    currentUserId: string
    desktopLayout?: boolean
  }>(),
  {
    desktopLayout: true
  }
)

const emit = defineEmits<{
  (e: 'feedback', payload: { message: string; kind?: 'info' | 'error' } | null): void
  (e: 'request-transfer-owner', member: RoomMemberDto): void
  (e: 'request-remove-member', member: RoomMemberDto): void
}>()

const memberActionBtnClass = computed(() =>
  props.desktopLayout ? 'px-7px py-2px text-10px' : 'min-h-34px px-10px py-6px text-12px'
)

const chatStore = useV2ChatStore()

const openMutePickerUserId = ref<string | null>(null)

const members = computed(() => chatStore.membersByRoom[props.roomId] ?? [])
const sortedMembers = computed(() => sortGroupMembersForDisplay(members.value))
const memberPermsById = computed<Record<string, MemberManagePermissions>>(() => {
  const map: Record<string, MemberManagePermissions> = {}
  for (const member of sortedMembers.value) {
    map[member.userId] = deriveMemberManagePermissions(props.myRole, props.currentUserId, member)
  }
  return map
})
const membersNextCursor = computed(() => chatStore.membersNextCursorByRoom[props.roomId] ?? null)
const loadingMembers = computed(() => Boolean(chatStore.loadingMembersByRoom[props.roomId]))

watch(
  () => props.roomId,
  () => {
    openMutePickerUserId.value = null
  }
)

const isMemberMuted = (member: RoomMemberDto): boolean => isMemberCurrentlyMuted(member.speakMutedUntil)

const formatMemberMutedBadge = (member: RoomMemberDto): string => {
  if (isPermanentMuteUntil(member.speakMutedUntil)) {
    return '禁言中 · 永久'
  }
  return `禁言中 · 至 ${formatMuteUntilLabel(member.speakMutedUntil ?? null, false)}`
}

const hasAnyMemberAction = (member: RoomMemberDto): boolean => {
  const mp = memberPermsById.value[member.userId]
  if (!mp) return false
  return mp.canSetAdmin || mp.canRemoveAdmin || mp.canTransferOwnerTo || mp.canMuteOrUnmute || mp.canKick
}

const copyMemberAccountId = async (accountId: string) => {
  emit('feedback', null)
  const copied = await copyTextToClipboard(accountId)
  emit('feedback', {
    message: copied ? `账号 ID（${accountId}）已复制` : '复制失败，请手动选中复制',
    kind: copied ? 'info' : 'error'
  })
}

const refreshMembers = async () => {
  emit('feedback', null)
  try {
    await chatStore.loadRoomMembers(props.roomId, { reset: true })
  } catch (error) {
    emit('feedback', { message: formatRoomSettingsError(error), kind: 'error' })
  }
}

const loadMoreMembers = async () => {
  if (!membersNextCursor.value) return
  emit('feedback', null)
  try {
    await chatStore.loadRoomMembers(props.roomId, { cursor: membersNextCursor.value })
  } catch (error) {
    emit('feedback', { message: formatRoomSettingsError(error), kind: 'error' })
  }
}

const handleSetAdmin = async (userId: string) => {
  emit('feedback', null)
  try {
    await chatStore.setGroupAdmin(props.roomId, userId)
    emit('feedback', { message: '已设为管理员', kind: 'info' })
  } catch (error) {
    emit('feedback', { message: formatRoomSettingsError(error), kind: 'error' })
  }
}

const handleRemoveAdmin = async (userId: string) => {
  emit('feedback', null)
  try {
    await chatStore.removeGroupAdmin(props.roomId, userId)
    emit('feedback', { message: '已取消管理员', kind: 'info' })
  } catch (error) {
    emit('feedback', { message: formatRoomSettingsError(error), kind: 'error' })
  }
}

const toggleMuteMenu = (userId: string) => {
  openMutePickerUserId.value = openMutePickerUserId.value === userId ? null : userId
}

const handleMuteMember = async (userId: string, durationSeconds: number | null) => {
  emit('feedback', null)
  try {
    await chatStore.muteGroupMember(props.roomId, userId, durationSeconds)
    openMutePickerUserId.value = null
    emit('feedback', { message: durationSeconds === null ? '已永久禁言该成员' : '已禁言该成员', kind: 'info' })
  } catch (error) {
    emit('feedback', { message: formatRoomSettingsError(error), kind: 'error' })
  }
}

const handleUnmuteMember = async (userId: string) => {
  emit('feedback', null)
  try {
    await chatStore.unmuteGroupMember(props.roomId, userId)
    if (openMutePickerUserId.value === userId) {
      openMutePickerUserId.value = null
    }
    emit('feedback', { message: '已解除该成员禁言', kind: 'info' })
  } catch (error) {
    emit('feedback', { message: formatRoomSettingsError(error), kind: 'error' })
  }
}
</script>
