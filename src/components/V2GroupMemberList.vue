<template>
  <div
    class="flex flex-col"
    :class="
      desktopLayout ? 'flex-1 min-h-0 overflow-hidden' : 'gap-8px pt-12px border-t border-solid border-v2-border'
    ">
    <div
      class="flex items-center justify-between gap-8px shrink-0"
      :class="desktopLayout ? 'px-14px pt-10px pb-6px' : ''">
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

    <ul
      class="m-0 list-none flex flex-col gap-2px"
      :class="desktopLayout ? 'v2-scroll flex-1 min-h-0 overflow-y-auto px-10px pb-12px' : 'p-0'"
      data-testid="v2-group-members-list">
      <li
        v-for="member in sortedMembers"
        :key="member.userId"
        tabindex="0"
        class="group flex items-center gap-8px px-8px py-6px min-h-40px box-border rounded-8px transition-colors outline-none focus-visible:ring-2 focus-visible:ring-v2-accent/40"
        :class="
          activeMenuMemberId === member.userId ? 'bg-v2-active/60 ring-1 ring-v2-ai-border' : 'hover:bg-v2-sidebar'
        "
        :data-testid="`v2-group-member-${member.userId}`"
        @contextmenu.prevent="handleDesktopContextMenu($event, member)"
        @keydown="handleRowKeydown($event, member)">
        <!-- 头像 28x28 -->
        <div
          class="w-28px h-28px rounded-8px flex items-center justify-center shrink-0 text-12px font-600 overflow-hidden"
          :class="
            isBotMember(member)
              ? 'bg-v2-ai-bg text-v2-accent border border-solid border-v2-ai-border'
              : member.userId === currentUserId
                ? 'bg-v2-active text-v2-ai-ink'
                : 'bg-v2-rail text-v2-ink'
          ">
          <img
            v-if="resolveMemberAvatarUrl(member)"
            :src="resolveMemberAvatarUrl(member)!"
            :alt="resolveRoomDisplayName(member.nicknameInRoom, member.user.displayName)"
            class="w-full h-full object-cover" />
          <Bot v-else-if="isBotMember(member)" :size="14" />
          <span v-else>
            {{ resolveRoomDisplayName(member.nicknameInRoom, member.user.displayName).slice(0, 1).toUpperCase() }}
          </span>
        </div>

        <!-- 名称 + 禁言紧凑图标 -->
        <div class="min-w-0 flex-1 flex items-center gap-5px">
          <span class="text-13px font-500 text-v2-ink truncate">
            {{ resolveRoomDisplayName(member.nicknameInRoom, member.user.displayName) }}
          </span>
          <span
            v-if="isMemberMuted(member)"
            class="inline-flex items-center text-v2-warn shrink-0"
            :title="formatMemberMutedTooltip(member)"
            :aria-label="formatMemberMutedTooltip(member)"
            :data-testid="`v2-member-muted-badge-${member.userId}`">
            <VolumeX :size="12" />
          </span>
        </div>

        <!-- 右侧紧凑角色/身份徽章 -->
        <div class="flex items-center gap-4px shrink-0">
          <span
            v-if="member.role === 'OWNER'"
            class="px-5px py-1px rounded-4px bg-v2-active text-v2-ai-ink text-10px font-500 leading-none">
            群主
          </span>
          <span
            v-else-if="member.role === 'ADMIN'"
            class="px-5px py-1px rounded-4px bg-v2-ai-bg text-v2-ai-ink border border-solid border-v2-ai-border text-10px font-500 leading-none"
            :data-testid="`v2-member-role-admin-${member.userId}`">
            管理员
          </span>
          <span
            v-if="isBotMember(member)"
            class="px-5px py-1px rounded-4px bg-v2-active text-v2-ai-ink font-v2-mono text-10px font-600 leading-none"
            :data-testid="`v2-group-member-bot-badge-${member.userId}`">
            Bot
          </span>
          <span
            v-else-if="member.userId === currentUserId"
            class="px-5px py-1px rounded-4px bg-v2-rail text-v2-muted text-10px leading-none">
            我
          </span>

          <!-- 桌面端键盘/无障碍触发回退；移动端常显 ··· 底部动作表入口 -->
          <button
            type="button"
            class="rounded-6px border-0 bg-transparent text-v2-muted hover:text-v2-ink hover:bg-v2-rail flex items-center justify-center cursor-pointer shrink-0 transition-opacity"
            :class="
              desktopLayout
                ? 'w-24px h-24px opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
                : 'w-32px h-32px opacity-100'
            "
            :data-testid="`v2-group-member-menu-${member.userId}`"
            :aria-label="`成员操作 ${resolveRoomDisplayName(member.nicknameInRoom, member.user.displayName)}`"
            @click.stop="handleMenuButtonClick($event, member)">
            <MoreHorizontal :size="desktopLayout ? 14 : 16" />
          </button>
        </div>
      </li>

      <li v-if="membersNextCursor" class="pt-6px flex justify-center">
        <button
          type="button"
          class="px-10px py-4px rounded-8px border border-solid border-v2-border bg-v2-canvas text-11px text-v2-accent hover:border-v2-accent cursor-pointer"
          data-testid="v2-group-members-load-more"
          aria-label="加载更多群成员"
          :disabled="loadingMembers"
          @click="loadMoreMembers">
          加载更多成员
        </button>
      </li>
    </ul>

    <!-- 桌面端右键上下文菜单原语 -->
    <V2ContextMenu
      v-if="desktopLayout"
      :open="Boolean(desktopMenu)"
      :x="desktopMenu?.x ?? 0"
      :y="desktopMenu?.y ?? 0"
      :header="desktopMenu ? buildMenuHeader(desktopMenu.member) : null"
      :sections="desktopMenu ? buildDesktopMenuSections(desktopMenu.member) : []"
      :return-focus-el="desktopMenu?.triggerEl ?? null"
      menu-test-id="v2-member-context-menu"
      aria-label="群成员操作菜单"
      @close="desktopMenu = null"
      @select="handleDesktopMenuSelect" />

    <!-- 移动端成员操作底部动作表（一级） -->
    <V2MessageActionSheet
      v-if="!desktopLayout"
      :open="Boolean(mobileActionMember)"
      :title="mobileActionMember ? buildMobileSheetTitle(mobileActionMember) : ''"
      :actions="mobileActionMember ? buildMobileSheetActions(mobileActionMember) : []"
      @close="mobileActionMember = null"
      @select="handleMobileSheetSelect" />

    <!-- 移动端成员禁言时长选择底部动作表（二级） -->
    <V2MessageActionSheet
      v-if="!desktopLayout"
      :open="Boolean(mobileMuteMember)"
      :title="
        mobileMuteMember
          ? `选择禁言时长 · ${resolveRoomDisplayName(mobileMuteMember.nicknameInRoom, mobileMuteMember.user.displayName)}`
          : ''
      "
      :actions="mobileMuteMember ? buildMobileMutePresetActions(mobileMuteMember) : []"
      @close="mobileMuteMember = null"
      @select="handleMobileMutePresetSelect" />

    <!-- 修改群内 Bot 群昵称弹窗（仅限 Bot 目标，操作人为 Bot 主人 / 群主 / 管理员） -->
    <div
      v-if="editingBotNicknameMember"
      class="fixed inset-0 z-50 bg-[rgba(15,23,42,0.35)] flex items-center justify-center p-16px box-border"
      role="dialog"
      aria-modal="true"
      aria-label="修改 Bot 群昵称"
      data-testid="v2-bot-nickname-dialog"
      @click.self="closeBotNicknameDialog">
      <div
        class="w-full max-w-360px rounded-12px bg-v2-canvas border border-solid border-v2-border shadow-[0_12px_32px_rgba(15,23,42,0.14)] p-16px flex flex-col gap-10px box-border"
        @click.stop>
        <div class="text-14px font-600 text-v2-ink">修改「{{ editingBotNicknameMember.user.displayName }}」群昵称</div>
        <p class="text-11px text-v2-muted m-0">仅在本群及本群子话题生效；留空保存即恢复 Bot 原名。</p>
        <input
          v-model="botNicknameDraft"
          type="text"
          maxlength="64"
          class="v2-search-input w-full rounded-8px border border-solid border-v2-border bg-v2-canvas px-10px py-7px text-13px text-v2-ink outline-none box-border"
          placeholder="留空保存恢复原名"
          data-testid="v2-bot-nickname-input"
          aria-label="Bot 群昵称"
          :disabled="savingBotNickname"
          @keydown.enter.prevent="submitBotNickname"
          @keydown.escape.prevent="closeBotNicknameDialog" />
        <div v-if="botNicknameError" class="text-11px text-v2-danger break-words" data-testid="v2-bot-nickname-error">
          {{ botNicknameError }}
        </div>
        <div class="flex items-center justify-end gap-8px pt-2px">
          <button
            type="button"
            class="px-12px py-6px rounded-8px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-muted hover:text-v2-ink cursor-pointer disabled:opacity-45"
            data-testid="v2-bot-nickname-cancel"
            :disabled="savingBotNickname"
            @click="closeBotNicknameDialog">
            取消
          </button>
          <button
            type="button"
            class="px-12px py-6px rounded-8px border-0 bg-v2-accent hover:bg-v2-accent-hover text-white text-12px font-500 cursor-pointer disabled:opacity-45"
            data-testid="v2-bot-nickname-save"
            :disabled="savingBotNickname"
            @click="submitBotNickname">
            {{ savingBotNickname ? '保存中...' : '保存' }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { Bot, MoreHorizontal, RefreshCw, VolumeX } from 'lucide-vue-next'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useMobileBackEntry } from '@/components/useMobileBackStack'
import V2ContextMenu, {
  type V2ContextMenuHeader,
  type V2ContextMenuItem,
  type V2ContextMenuSection
} from '@/components/V2ContextMenu.vue'
import V2MessageActionSheet, { type V2MessageActionItem } from '@/components/V2MessageActionSheet.vue'
import { DEFAULT_V2_API_PATH, resolveV2Endpoints } from '@/config/deployment'
import { resolveAvatarDisplayUrl } from '@/core/api'
import { copyTextToClipboard } from '@/core/clipboard'
import { getV2CoreContext } from '@/core/context'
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
import { useV2BotAdminStore } from '@/core/stores/botAdmin'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2ContactsStore } from '@/core/stores/contacts'
import { useV2SessionStore } from '@/core/stores/session'
import { formatBotShareAuthError, isBotAccount, type RoomMemberDto, resolveRoomDisplayName } from '@/core/types'
import { V2HttpError } from '@/platform/contracts/http'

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
  (e: 'start-direct', peerUserId: string): void
}>()

const chatStore = useV2ChatStore()
const contactsStore = useV2ContactsStore()
const botAdminStore = useV2BotAdminStore()
const sessionStore = useV2SessionStore()

const desktopMenu = ref<{ member: RoomMemberDto; x: number; y: number; triggerEl: HTMLElement | null } | null>(null)
const mobileActionMember = ref<RoomMemberDto | null>(null)
const mobileMuteMember = ref<RoomMemberDto | null>(null)

const editingBotNicknameMember = ref<RoomMemberDto | null>(null)
const botNicknameDraft = ref('')
const savingBotNickname = ref(false)
const botNicknameError = ref<string | null>(null)
let scopeGen = 0
let botNicknameOpSeq = 0
let isUnmounted = false

const members = computed(() => chatStore.membersByRoom[props.roomId] ?? [])
const sortedMembers = computed(() => sortGroupMembersForDisplay(members.value))
const ownedBotIdSet = computed(() => new Set(botAdminStore.allOwnedBotIds))

const memberPermsById = computed<Record<string, MemberManagePermissions>>(() => {
  const map: Record<string, MemberManagePermissions> = {}
  for (const member of sortedMembers.value) {
    map[member.userId] = deriveMemberManagePermissions(props.myRole, props.currentUserId, member)
  }
  return map
})

const membersNextCursor = computed(() => chatStore.membersNextCursorByRoom[props.roomId] ?? null)
const loadingMembers = computed(() => Boolean(chatStore.loadingMembersByRoom[props.roomId]))

const activeMenuMemberId = computed(
  () => desktopMenu.value?.member.userId ?? mobileActionMember.value?.userId ?? mobileMuteMember.value?.userId ?? null
)

const apiBaseUrl = computed(() => {
  try {
    const ctx = getV2CoreContext()
    return resolveV2Endpoints({ runtimePlatform: ctx.platform.runtime.runtimePlatform }).apiBaseUrl
  } catch {
    return DEFAULT_V2_API_PATH
  }
})

watch([() => props.roomId, () => props.currentUserId, () => sessionStore.sessionEpoch], () => {
  scopeGen += 1
  botNicknameOpSeq += 1
  desktopMenu.value = null
  mobileActionMember.value = null
  mobileMuteMember.value = null
  editingBotNicknameMember.value = null
  botNicknameDraft.value = ''
  savingBotNickname.value = false
  botNicknameError.value = null
})

onBeforeUnmount(() => {
  isUnmounted = true
})

const isBotMember = (member: RoomMemberDto): boolean => member.role === 'BOT' || isBotAccount(member.user)

const resolveMemberAvatarUrl = (member: RoomMemberDto): string | null =>
  resolveAvatarDisplayUrl(member.user.avatarUrl, apiBaseUrl.value)

const isMemberMuted = (member: RoomMemberDto): boolean => isMemberCurrentlyMuted(member.speakMutedUntil)

const formatMemberMutedTooltip = (member: RoomMemberDto): string => {
  if (isPermanentMuteUntil(member.speakMutedUntil)) {
    return '禁言中 · 永久'
  }
  return `禁言中 · 至 ${formatMuteUntilLabel(member.speakMutedUntil ?? null, false)}`
}

const canDirectChatMember = (member: RoomMemberDto): boolean => {
  if (member.userId === props.currentUserId) return false
  return Boolean(contactsStore.contactByUserId[member.userId] || chatStore.findDirectRoomByPeer(member.userId))
}

const canEditBotNickname = (member: RoomMemberDto): boolean => {
  if (!isBotMember(member)) return false
  return ownedBotIdSet.value.has(member.userId) || props.myRole === 'OWNER' || props.myRole === 'ADMIN'
}

const buildMenuHeader = (member: RoomMemberDto): V2ContextMenuHeader => {
  const displayName = resolveRoomDisplayName(member.nicknameInRoom, member.user.displayName)
  const isBot = isBotMember(member)
  const subtitleParts: string[] = []
  if (!isBot && member.user.username) {
    subtitleParts.push(`@${member.user.username}`)
  }
  if (member.nicknameInRoom?.trim()) {
    subtitleParts.push(`原名 ${member.user.displayName}`)
  }
  if (member.user.description?.trim()) {
    subtitleParts.push(member.user.description.trim())
  }
  return {
    title: displayName,
    badge: isBot ? 'Bot' : null,
    subtitle: subtitleParts.length > 0 ? subtitleParts.join(' · ') : null,
    code: member.userId,
    extra: isMemberMuted(member) ? formatMemberMutedTooltip(member) : null
  }
}

const buildDesktopMenuSections = (member: RoomMemberDto): V2ContextMenuSection[] => {
  const perms = memberPermsById.value[member.userId]
  const uid = member.userId
  const muted = isMemberMuted(member)

  const infoItems: V2ContextMenuItem[] = [
    {
      id: 'copy-id',
      label: '复制账号 ID',
      testId: `v2-group-member-copy-id-${uid}`
    }
  ]

  if (uid !== props.currentUserId) {
    if (canDirectChatMember(member)) {
      infoItems.push({
        id: 'start-direct',
        label: '发起私聊',
        testId: `v2-group-member-start-direct-${uid}`
      })
    } else {
      infoItems.push({
        id: 'add-friend',
        label: '添加好友',
        testId: `v2-group-member-add-friend-${uid}`
      })
    }
  }

  if (canEditBotNickname(member)) {
    infoItems.push({
      id: 'edit-bot-nickname',
      label: '修改群昵称',
      testId: `v2-group-member-edit-bot-nickname-${uid}`
    })
  }

  const roleItems: V2ContextMenuItem[] = []
  if (perms?.canSetAdmin) {
    roleItems.push({ id: 'set-admin', label: '设为管理员', testId: `v2-group-set-admin-${uid}` })
  }
  if (perms?.canRemoveAdmin) {
    roleItems.push({ id: 'remove-admin', label: '取消管理员', testId: `v2-group-remove-admin-${uid}` })
  }
  if (perms?.canTransferOwnerTo) {
    roleItems.push({ id: 'transfer-owner', label: '转让群主', testId: `v2-group-transfer-owner-${uid}` })
  }

  const muteItems: V2ContextMenuItem[] = []
  if (perms?.canMuteOrUnmute) {
    muteItems.push({
      id: 'mute',
      label: '禁言',
      testId: `v2-group-mute-trigger-${uid}`,
      submenuTestId: `v2-group-mute-picker-${uid}`,
      children: GROUP_MUTE_DURATION_PRESETS.map((preset) => ({
        id: preset.key,
        label: preset.label,
        testId: `v2-group-mute-opt-${uid}-${preset.key}`
      }))
    })
    if (muted) {
      muteItems.push({
        id: 'unmute',
        label: '解除禁言',
        testId: `v2-group-unmute-${uid}`
      })
    }
  }

  const dangerItems: V2ContextMenuItem[] = []
  if (perms?.canKick) {
    dangerItems.push({
      id: 'kick',
      label: '移出群聊',
      testId: `v2-group-remove-${uid}`,
      danger: true
    })
  }

  return [
    { id: 'info', items: infoItems },
    { id: 'role', items: roleItems },
    { id: 'mute', items: muteItems },
    { id: 'danger', items: dangerItems }
  ]
}

const buildMobileSheetTitle = (member: RoomMemberDto): string => {
  const name = resolveRoomDisplayName(member.nicknameInRoom, member.user.displayName)
  return `${name} (${member.userId})`
}

const buildMobileSheetActions = (member: RoomMemberDto): V2MessageActionItem[] => {
  const perms = memberPermsById.value[member.userId]
  const uid = member.userId
  const actions: V2MessageActionItem[] = [
    { id: 'copy-id', label: '复制账号 ID', testId: `v2-group-member-copy-id-${uid}` }
  ]
  if (uid !== props.currentUserId) {
    if (canDirectChatMember(member)) {
      actions.push({ id: 'start-direct', label: '发起私聊', testId: `v2-group-member-start-direct-${uid}` })
    } else {
      actions.push({ id: 'add-friend', label: '添加好友', testId: `v2-group-member-add-friend-${uid}` })
    }
  }
  if (canEditBotNickname(member)) {
    actions.push({ id: 'edit-bot-nickname', label: '修改群昵称', testId: `v2-group-member-edit-bot-nickname-${uid}` })
  }
  if (perms?.canSetAdmin) {
    actions.push({ id: 'set-admin', label: '设为管理员', testId: `v2-group-set-admin-${uid}` })
  }
  if (perms?.canRemoveAdmin) {
    actions.push({ id: 'remove-admin', label: '取消管理员', testId: `v2-group-remove-admin-${uid}` })
  }
  if (perms?.canTransferOwnerTo) {
    actions.push({ id: 'transfer-owner', label: '转让群主', testId: `v2-group-transfer-owner-${uid}` })
  }
  if (perms?.canMuteOrUnmute) {
    actions.push({ id: 'mute', label: '禁言', testId: `v2-group-mute-trigger-${uid}` })
    if (isMemberMuted(member)) {
      actions.push({ id: 'unmute', label: '解除禁言', testId: `v2-group-unmute-${uid}` })
    }
  }
  if (perms?.canKick) {
    actions.push({ id: 'kick', label: '移出群聊', testId: `v2-group-remove-${uid}`, danger: true })
  }
  return actions
}

const buildMobileMutePresetActions = (member: RoomMemberDto): V2MessageActionItem[] =>
  GROUP_MUTE_DURATION_PRESETS.map((preset) => ({
    id: preset.key,
    label: `禁言 ${preset.label}`,
    testId: `v2-group-mute-opt-${member.userId}-${preset.key}`
  }))

const handleDesktopContextMenu = (event: MouseEvent, member: RoomMemberDto) => {
  if (!props.desktopLayout) return
  desktopMenu.value = {
    member,
    x: event.clientX,
    y: event.clientY,
    triggerEl: event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  }
}

const handleRowKeydown = (event: KeyboardEvent, member: RoomMemberDto) => {
  if (!props.desktopLayout) return
  if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
    event.preventDefault()
    const el = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
    const rect = el?.getBoundingClientRect()
    desktopMenu.value = {
      member,
      x: rect ? rect.left + Math.min(rect.width - 24, 120) : 120,
      y: rect ? rect.bottom : 120,
      triggerEl: el
    }
  }
}

const handleMenuButtonClick = (event: MouseEvent, member: RoomMemberDto) => {
  if (props.desktopLayout) {
    const el = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
    const rect = el?.getBoundingClientRect()
    desktopMenu.value = {
      member,
      x: rect ? rect.right : event.clientX,
      y: rect ? rect.bottom + 4 : event.clientY,
      triggerEl: el
    }
    return
  }
  mobileMuteMember.value = null
  mobileActionMember.value = member
}

const executeMemberAction = async (member: RoomMemberDto, actionId: string, subId?: string) => {
  if (actionId === 'copy-id') {
    await copyMemberAccountId(member.userId)
    return
  }
  if (actionId === 'start-direct') {
    emit('start-direct', member.userId)
    return
  }
  if (actionId === 'add-friend') {
    await handleAddFriend(member)
    return
  }
  if (actionId === 'edit-bot-nickname') {
    editingBotNicknameMember.value = member
    botNicknameDraft.value = member.nicknameInRoom ?? ''
    botNicknameError.value = null
    return
  }
  if (actionId === 'set-admin') {
    await handleSetAdmin(member.userId)
    return
  }
  if (actionId === 'remove-admin') {
    await handleRemoveAdmin(member.userId)
    return
  }
  if (actionId === 'transfer-owner') {
    emit('request-transfer-owner', member)
    return
  }
  if (actionId === 'mute' && subId) {
    const preset = GROUP_MUTE_DURATION_PRESETS.find((p) => p.key === subId)
    if (preset) {
      await handleMuteMember(member.userId, preset.durationSeconds)
    }
    return
  }
  if (actionId === 'unmute') {
    await handleUnmuteMember(member.userId)
    return
  }
  if (actionId === 'kick') {
    emit('request-remove-member', member)
  }
}

const handleDesktopMenuSelect = (actionId: string, subId?: string) => {
  const target = desktopMenu.value?.member
  desktopMenu.value = null
  if (!target) return
  void executeMemberAction(target, actionId, subId)
}

const handleMobileSheetSelect = (actionId: string) => {
  const target = mobileActionMember.value
  mobileActionMember.value = null
  if (!target) return
  if (actionId === 'mute') {
    mobileMuteMember.value = target
    return
  }
  void executeMemberAction(target, actionId)
}

const handleMobileMutePresetSelect = (presetKey: string) => {
  const target = mobileMuteMember.value
  mobileMuteMember.value = null
  if (!target) return
  void executeMemberAction(target, 'mute', presetKey)
}

const closeBotNicknameDialog = () => {
  if (savingBotNickname.value) return
  editingBotNicknameMember.value = null
  botNicknameError.value = null
}

const submitBotNickname = async () => {
  const target = editingBotNicknameMember.value
  if (!target || savingBotNickname.value) return
  const targetRoomId = props.roomId
  const targetBotId = target.userId
  const capturedScope = scopeGen
  const opSeq = ++botNicknameOpSeq
  savingBotNickname.value = true
  botNicknameError.value = null
  const isCurrent = () =>
    !isUnmounted && capturedScope === scopeGen && opSeq === botNicknameOpSeq && props.roomId === targetRoomId
  try {
    const res = await chatStore.updateGroupBotNickname(targetRoomId, targetBotId, botNicknameDraft.value)
    if (!isCurrent()) return
    editingBotNicknameMember.value = null
    emit('feedback', {
      message: res.nicknameInRoom ? 'Bot 群昵称已更新' : 'Bot 群昵称已恢复默认',
      kind: 'info'
    })
  } catch (error) {
    if (!isCurrent()) return
    botNicknameError.value = formatRoomSettingsError(error)
  } finally {
    if (isCurrent()) {
      savingBotNickname.value = false
    }
  }
}

const copyMemberAccountId = async (accountId: string) => {
  const copied = await copyTextToClipboard(accountId)
  emit('feedback', {
    message: copied ? `账号 ID（${accountId}）已复制` : '复制失败，请手动选中复制',
    kind: copied ? 'info' : 'error'
  })
}

const handleAddFriend = async (member: RoomMemberDto) => {
  const capturedScope = scopeGen
  try {
    const res = await contactsStore.sendFriendRequest(member.userId)
    if (isUnmounted || capturedScope !== scopeGen) return
    emit('feedback', {
      message: res.autoAccepted
        ? '已添加为好友，现在可以发起私聊'
        : isBotMember(member)
          ? '好友申请已发送，等待 Bot 主人审批'
          : '好友申请已发送',
      kind: 'info'
    })
  } catch (error) {
    if (isUnmounted || capturedScope !== scopeGen) return
    if (error instanceof V2HttpError && error.status === 403) {
      const authError = formatBotShareAuthError(error.code, error.message)
      if (authError) {
        emit('feedback', { message: authError, kind: 'error' })
        return
      }
    }
    emit('feedback', { message: formatRoomSettingsError(error), kind: 'error' })
  }
}

const refreshMembers = async () => {
  const targetRoomId = props.roomId
  const capturedScope = scopeGen
  try {
    await chatStore.loadRoomMembers(targetRoomId, { reset: true })
  } catch (error) {
    if (isUnmounted || capturedScope !== scopeGen || props.roomId !== targetRoomId) return
    emit('feedback', { message: formatRoomSettingsError(error), kind: 'error' })
  }
}

const loadMoreMembers = async () => {
  if (!membersNextCursor.value) return
  const targetRoomId = props.roomId
  const capturedScope = scopeGen
  try {
    await chatStore.loadRoomMembers(targetRoomId, { cursor: membersNextCursor.value })
  } catch (error) {
    if (isUnmounted || capturedScope !== scopeGen || props.roomId !== targetRoomId) return
    emit('feedback', { message: formatRoomSettingsError(error), kind: 'error' })
  }
}

const handleSetAdmin = async (userId: string) => {
  const targetRoomId = props.roomId
  const capturedScope = scopeGen
  try {
    await chatStore.setGroupAdmin(targetRoomId, userId)
    if (isUnmounted || capturedScope !== scopeGen || props.roomId !== targetRoomId) return
    emit('feedback', { message: '已设为管理员', kind: 'info' })
  } catch (error) {
    if (isUnmounted || capturedScope !== scopeGen || props.roomId !== targetRoomId) return
    emit('feedback', { message: formatRoomSettingsError(error), kind: 'error' })
  }
}

const handleRemoveAdmin = async (userId: string) => {
  const targetRoomId = props.roomId
  const capturedScope = scopeGen
  try {
    await chatStore.removeGroupAdmin(targetRoomId, userId)
    if (isUnmounted || capturedScope !== scopeGen || props.roomId !== targetRoomId) return
    emit('feedback', { message: '已取消管理员', kind: 'info' })
  } catch (error) {
    if (isUnmounted || capturedScope !== scopeGen || props.roomId !== targetRoomId) return
    emit('feedback', { message: formatRoomSettingsError(error), kind: 'error' })
  }
}

const handleMuteMember = async (userId: string, durationSeconds: number | null) => {
  const targetRoomId = props.roomId
  const capturedScope = scopeGen
  try {
    await chatStore.muteGroupMember(targetRoomId, userId, durationSeconds)
    if (isUnmounted || capturedScope !== scopeGen || props.roomId !== targetRoomId) return
    emit('feedback', { message: durationSeconds === null ? '已永久禁言该成员' : '已禁言该成员', kind: 'info' })
  } catch (error) {
    if (isUnmounted || capturedScope !== scopeGen || props.roomId !== targetRoomId) return
    emit('feedback', { message: formatRoomSettingsError(error), kind: 'error' })
  }
}

const handleUnmuteMember = async (userId: string) => {
  const targetRoomId = props.roomId
  const capturedScope = scopeGen
  try {
    await chatStore.unmuteGroupMember(targetRoomId, userId)
    if (isUnmounted || capturedScope !== scopeGen || props.roomId !== targetRoomId) return
    emit('feedback', { message: '已解除该成员禁言', kind: 'info' })
  } catch (error) {
    if (isUnmounted || capturedScope !== scopeGen || props.roomId !== targetRoomId) return
    emit('feedback', { message: formatRoomSettingsError(error), kind: 'error' })
  }
}

useMobileBackEntry(
  () => mobileActionMember.value !== null,
  () => {
    mobileActionMember.value = null
  }
)

useMobileBackEntry(
  () => mobileMuteMember.value !== null,
  () => {
    mobileMuteMember.value = null
  }
)

useMobileBackEntry(
  () => editingBotNicknameMember.value !== null,
  () => {
    if (savingBotNickname.value) return false
    closeBotNicknameDialog()
  }
)
</script>
