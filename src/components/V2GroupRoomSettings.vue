<template>
  <!-- 群聊专属头部与群资料 -->
  <div class="flex flex-col gap-10px pb-14px border-b border-solid border-v2-border">
    <div class="flex items-center gap-12px">
      <div
        class="w-42px h-42px rounded-10px bg-v2-active text-v2-accent border border-solid border-v2-ai-border flex items-center justify-center overflow-hidden text-16px font-600 shrink-0">
        <img
          v-if="room.displayAvatarUrl"
          :src="room.displayAvatarUrl"
          :alt="room.displayName"
          class="w-full h-full object-cover" />
        <Hash v-else :size="20" />
      </div>
      <div class="min-w-0 flex-1">
        <div class="text-15px font-600 text-v2-ink truncate"># {{ room.displayName }}</div>
        <div class="flex items-center gap-6px mt-4px">
          <code
            class="px-6px py-2px rounded-6px bg-v2-sidebar border border-solid border-v2-border font-v2-mono text-11px text-v2-muted truncate">
            {{ room.roomId }}
          </code>
          <button
            type="button"
            class="w-24px h-24px rounded-6px border border-solid border-v2-border bg-v2-canvas text-v2-muted hover:text-v2-accent flex items-center justify-center cursor-pointer shrink-0"
            aria-label="复制群聊 ID"
            title="复制群聊 ID"
            @click="copyRoomId(room.roomId)">
            <Copy :size="12" />
          </button>
        </div>
      </div>
    </div>

    <!-- 群主/管理员群资料与全员禁言管控 -->
    <template v-if="perms.canEditGroupInfo || perms.canToggleAllMuted">
      <div v-if="perms.canEditGroupInfo" class="flex gap-6px">
        <input
          v-model="groupNameInput"
          type="text"
          maxlength="64"
          class="v2-search-input flex-1 min-w-0 rounded-8px border border-solid border-v2-border bg-v2-canvas px-10px py-6px text-12px text-v2-ink outline-none"
          placeholder="修改群名称"
          data-testid="v2-group-name-input"
          aria-label="群名称" />
        <button
          type="button"
          class="px-10px py-6px rounded-8px bg-v2-accent hover:bg-v2-accent-hover text-white border-0 text-12px font-500 cursor-pointer shrink-0 transition-colors"
          data-testid="v2-group-name-save"
          aria-label="保存群名称"
          @click="saveGroupName">
          改名
        </button>
      </div>
      <div v-if="perms.canEditGroupInfo" class="flex flex-wrap gap-6px">
        <button
          type="button"
          class="inline-flex items-center gap-4px px-9px py-5px rounded-8px border border-solid border-v2-border bg-v2-canvas text-11px text-v2-ink hover:border-v2-accent cursor-pointer disabled:opacity-50 transition-colors"
          data-testid="v2-group-avatar-upload"
          aria-label="上传群头像"
          :disabled="avatarBusy"
          @click="uploadGroupAvatar">
          <Upload :size="12" />
          <span>{{ avatarBusy ? '上传中...' : '上传群头像 (≤2 MiB)' }}</span>
        </button>
        <button
          type="button"
          class="px-9px py-5px rounded-8px border border-solid border-v2-border bg-v2-canvas text-11px text-v2-muted hover:text-v2-ink cursor-pointer transition-colors"
          data-testid="v2-group-avatar-clear"
          aria-label="清除群头像"
          @click="clearGroupAvatar">
          清除头像
        </button>
      </div>
      <div
        v-if="perms.canToggleAllMuted"
        class="mt-4px p-10px rounded-8px bg-v2-sidebar border border-solid border-v2-border flex flex-col gap-6px"
        data-testid="v2-group-management-section">
        <div class="flex items-center justify-between gap-8px text-12px font-600 text-v2-ink">
          <span class="flex items-center gap-6px">
            <VolumeX :size="14" class="text-v2-warn" />
            <span>全员禁言</span>
          </span>
          <button
            type="button"
            class="px-10px py-4px rounded-full border border-solid text-11px font-500 cursor-pointer disabled:opacity-50 transition-colors"
            :class="
              room.allMuted
                ? 'border-v2-warn-border bg-v2-warn-bg text-v2-warn'
                : 'border-v2-border bg-v2-canvas text-v2-muted hover:text-v2-ink'
            "
            data-testid="v2-group-all-muted-toggle"
            aria-label="切换全员禁言"
            :disabled="togglingAllMuted"
            @click="toggleAllMuted">
            {{ room.allMuted ? '已开启' : '未开启' }}
          </button>
        </div>
        <p class="text-11px text-v2-muted m-0 leading-normal">
          开启后仅群主和管理员可发言或上传文件；此为群级发言管控，区别于底部个人「消息免打扰」。
        </p>
      </div>
    </template>
  </div>

  <!-- 群内 AI 助手与快捷拉人 -->
  <div class="flex flex-col gap-10px">
    <div class="text-12px font-600 text-v2-muted">群内 AI 助手与成员邀请</div>

    <div
      v-for="botMember in groupBotMembers"
      :key="botMember.userId"
      class="flex items-center gap-10px p-10px rounded-10px bg-v2-ai-bg border border-solid border-v2-ai-border">
      <div
        class="w-34px h-34px rounded-8px bg-v2-canvas border border-solid border-v2-ai-border text-v2-accent flex items-center justify-center shrink-0">
        <Bot :size="17" />
      </div>
      <div class="min-w-0 flex-1">
        <div class="flex items-center gap-6px">
          <span class="text-13px font-600 text-v2-ink truncate">
            {{ resolveRoomDisplayName(botMember.nicknameInRoom, botMember.user.displayName) }}
          </span>
          <span
            class="px-5px py-1px rounded-4px bg-v2-active text-v2-ai-ink font-v2-mono text-10px font-600 leading-none">
            Bot
          </span>
        </div>
        <div class="text-11px text-v2-muted mt-2px truncate">已接入 · 支持 @ 触发回复</div>
      </div>
    </div>

    <div class="flex gap-6px">
      <input
        v-model="inviteUserIdInput"
        type="text"
        class="v2-search-input flex-1 min-w-0 rounded-8px border border-solid border-v2-border bg-v2-canvas px-10px py-6px text-12px text-v2-ink outline-none"
        :placeholder="effectiveBotMode === 'ALL' ? '输入目标账号 ID（真人或 Bot）' : '输入目标真人账号 ID'"
        data-testid="v2-group-invite-input"
        aria-label="输入被邀请账号 ID" />
      <button
        type="button"
        class="inline-flex items-center gap-4px px-10px py-6px rounded-8px bg-v2-accent hover:bg-v2-accent-hover text-white border-0 text-12px font-500 cursor-pointer shrink-0 transition-colors"
        data-testid="v2-group-invite-submit"
        aria-label="发送入群邀请"
        @click="submitInvite(inviteUserIdInput)">
        <UserPlus :size="13" />
        <span>邀请</span>
      </button>
    </div>

    <div v-if="quickInviteCandidates.length > 0" class="flex flex-wrap gap-6px">
      <button
        v-for="candidate in quickInviteCandidates"
        :key="candidate.id"
        type="button"
        class="px-8px py-4px rounded-8px border border-solid text-11px cursor-pointer inline-flex items-center gap-5px transition-colors"
        :class="
          candidate.isBot
            ? 'border-v2-ai-border bg-v2-ai-bg text-v2-ai-ink hover:border-v2-accent'
            : 'border-v2-border bg-v2-sidebar text-v2-ink hover:border-v2-accent'
        "
        :data-testid="`v2-group-quick-invite-${candidate.id}`"
        @click="submitInvite(candidate.id)">
        <Plus :size="12" />
        <span>{{ candidate.label }}</span>
        <span
          v-if="candidate.isBot"
          class="px-4px py-1px rounded-4px bg-v2-active text-v2-ai-ink font-v2-mono text-9px font-600 leading-none">
          Bot
        </span>
      </button>
    </div>
  </div>

  <!-- 我的群昵称 -->
  <div class="flex flex-col gap-6px pt-12px border-t border-solid border-v2-border">
    <label class="text-12px font-600 text-v2-muted">我的群昵称</label>
    <div class="flex gap-6px">
      <input
        v-model="myNicknameInput"
        type="text"
        maxlength="64"
        class="v2-search-input flex-1 min-w-0 rounded-8px border border-solid border-v2-border bg-v2-canvas px-10px py-6px text-12px text-v2-ink outline-none"
        placeholder="留空保存即回退个人昵称"
        data-testid="v2-group-my-nickname-input"
        aria-label="我在本群的昵称"
        @input="myNicknameDirty = true" />
      <button
        type="button"
        class="px-10px py-6px rounded-8px border border-solid border-v2-border bg-v2-canvas text-v2-ink hover:border-v2-accent text-12px cursor-pointer shrink-0 disabled:opacity-50 transition-colors"
        data-testid="v2-group-my-nickname-save"
        aria-label="保存群昵称"
        :disabled="savingNickname"
        @click="saveMyNickname">
        保存
      </button>
    </div>
  </div>

  <!-- 群成员列表 -->
  <V2GroupMemberList
    v-if="!hideMemberList"
    :room-id="room.roomId"
    :my-role="myRole"
    :current-user-id="currentUserId"
    :desktop-layout="desktopLayout"
    @feedback="emit('feedback', $event)"
    @request-transfer-owner="requestTransferOwner"
    @request-remove-member="requestRemoveMember" />

  <!-- 底部会话偏好（父组件 #preferences 插槽）与退群/解散操作 -->
  <div class="mt-auto pt-14px border-t border-solid border-v2-border flex flex-col gap-10px">
    <slot name="preferences" />

    <button
      v-if="perms.canLeaveGroup"
      type="button"
      class="mt-4px w-full inline-flex items-center justify-center gap-6px px-12px py-8px rounded-8px bg-v2-canvas hover:bg-#fef2f2 text-v2-danger border border-solid border-#fecaca text-13px font-500 cursor-pointer transition-colors"
      data-testid="v2-group-leave"
      aria-label="退出群聊"
      @click="requestLeaveGroup">
      <LogOut :size="14" />
      <span>退出该群聊</span>
    </button>

    <button
      v-else-if="perms.canDissolveGroup"
      type="button"
      class="mt-4px w-full inline-flex items-center justify-center gap-6px px-12px py-8px rounded-8px bg-v2-canvas hover:bg-#fef2f2 text-v2-danger border border-solid border-#fecaca text-13px font-500 cursor-pointer transition-colors"
      data-testid="v2-group-dissolve"
      aria-label="解散群聊"
      @click="requestDissolveGroup">
      <Trash2 :size="14" />
      <span>解散该群聊</span>
    </button>
  </div>

  <!-- 群管高危操作二次确认居中弹窗（直渲 fixed inset-0 z-50，不使用 Teleport） -->
  <div
    v-if="pendingConfirm"
    class="fixed inset-0 z-50 bg-[rgba(15,23,42,0.35)] flex items-center justify-center p-16px box-border"
    role="dialog"
    aria-modal="true"
    :aria-label="pendingConfirmTitle"
    data-testid="v2-group-confirm-dialog"
    @click.self="closePendingConfirm">
    <div
      class="w-full max-w-360px rounded-12px bg-v2-canvas border border-solid border-v2-border shadow-[0_12px_32px_rgba(15,23,42,0.14)] p-16px flex flex-col gap-12px box-border">
      <div class="text-14px font-600 text-v2-danger">{{ pendingConfirmTitle }}</div>
      <p class="text-13px text-v2-ink m-0 leading-relaxed">{{ pendingConfirmMessage }}</p>
      <div
        v-if="confirmError"
        class="px-10px py-8px rounded-8px bg-#fef2f2 border border-solid border-#fecaca text-12px text-v2-danger break-words"
        data-testid="v2-group-confirm-error">
        {{ confirmError }}
      </div>
      <div class="flex items-center justify-end gap-8px pt-4px">
        <button
          type="button"
          class="rounded-8px border border-solid border-v2-border bg-v2-canvas text-v2-muted hover:text-v2-ink cursor-pointer disabled:opacity-50 transition-colors"
          :class="desktopLayout ? 'px-12px py-6px text-12px' : 'min-h-40px px-14px text-13px'"
          data-testid="v2-group-confirm-cancel"
          :disabled="confirmBusy"
          @click="closePendingConfirm">
          取消
        </button>
        <button
          type="button"
          class="rounded-8px border-0 bg-v2-danger text-white font-500 cursor-pointer disabled:opacity-50 transition-colors"
          :class="desktopLayout ? 'px-12px py-6px text-12px' : 'min-h-40px px-14px text-13px'"
          data-testid="v2-group-confirm-ok"
          :disabled="confirmBusy"
          @click="executePendingConfirm">
          {{ confirmBusy ? '处理中...' : '确认' }}
        </button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { Bot, Copy, Hash, LogOut, Plus, Trash2, Upload, UserPlus, VolumeX } from 'lucide-vue-next'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useMobileBackEntry } from '@/components/useMobileBackStack'
import V2GroupMemberList from '@/components/V2GroupMemberList.vue'
import { copyTextToClipboard } from '@/core/clipboard'
import { getV2CoreContext } from '@/core/context'
import { formatRoomSettingsError } from '@/core/errorMessages'
import { deriveGroupPermissions, resolveMyGroupRole } from '@/core/groupPermissions'
import { useV2BotAdminStore } from '@/core/stores/botAdmin'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2ContactsStore } from '@/core/stores/contacts'
import { useV2SessionStore } from '@/core/stores/session'
import { type BotMode, isBotAccount, type RoomMemberDto, resolveRoomDisplayName, type V2RoomView } from '@/core/types'
import { MAX_AVATAR_BYTES } from '@/platform/contracts/file'

const props = withDefaults(
  defineProps<{
    room: V2RoomView
    botMode?: BotMode
    desktopLayout?: boolean
    hideMemberList?: boolean
  }>(),
  {
    desktopLayout: true,
    hideMemberList: false
  }
)

const emit = defineEmits<{
  (e: 'feedback', payload: { message: string; kind?: 'info' | 'error' } | null): void
  (e: 'left-room'): void
}>()

const sessionStore = useV2SessionStore()
const chatStore = useV2ChatStore()
const contactsStore = useV2ContactsStore()
const botAdminStore = useV2BotAdminStore()

interface QuickInviteCandidate {
  id: string
  label: string
  isBot: boolean
}

type GroupConfirmAction =
  | { kind: 'remove-member'; targetUserId: string; targetName: string }
  | { kind: 'transfer-owner'; targetUserId: string; targetName: string }
  | { kind: 'leave' }
  | { kind: 'dissolve' }

const effectiveBotMode = computed<BotMode>(() => props.botMode ?? chatStore.botMode)
const ownedBotIdSet = computed(() => new Set(botAdminStore.ownedBotIds))

const groupNameInput = ref(props.room.name)
const inviteUserIdInput = ref('')
const avatarBusy = ref(false)
const togglingAllMuted = ref(false)
const myNicknameDirty = ref(false)
const savingNickname = ref(false)
const pendingConfirm = ref<GroupConfirmAction | null>(null)
const confirmBusy = ref(false)
const confirmError = ref<string | null>(null)
let nicknameSaveSeq = 0
let isUnmounted = false

const currentUserId = computed(() => sessionStore.currentAccount?.id ?? '')
const members = computed(() => chatStore.membersByRoom[props.room.roomId] ?? [])
const myRole = computed(() => resolveMyGroupRole(props.room, currentUserId.value, members.value))
const perms = computed(() => deriveGroupPermissions(myRole.value))
const groupBotMembers = computed(() => members.value.filter((member) => isBotAccount(member.user)))
const memberIdSet = computed(() => new Set(members.value.map((member) => member.userId)))

const quickInviteCandidates = computed<QuickInviteCandidate[]>(() => {
  const allowBot = effectiveBotMode.value === 'ALL'
  const seen = new Set<string>()
  const result: QuickInviteCandidate[] = []

  for (const contact of contactsStore.contacts) {
    const id = contact.user.id
    if (!id || seen.has(id) || memberIdSet.value.has(id)) continue
    const isBot = isBotAccount(contact.user) || ownedBotIdSet.value.has(id)
    if (!allowBot && isBot) continue
    seen.add(id)
    result.push({
      id,
      label: contact.remark || contact.user.displayName,
      isBot
    })
  }

  if (allowBot) {
    for (const bot of botAdminStore.enabledBots) {
      const id = bot.botId
      if (!id || seen.has(id) || memberIdSet.value.has(id)) continue
      seen.add(id)
      result.push({
        id,
        label: bot.displayName,
        isBot: true
      })
    }
  }

  return result
})

const ensureOwnBotsLoaded = () => {
  if (
    sessionStore.isAuthenticated &&
    !botAdminStore.botsLoaded &&
    botAdminStore.bots.length === 0 &&
    !botAdminStore.loadingBots
  ) {
    void botAdminStore.loadBots().catch(() => {})
  }
}

const serverMyNickname = computed(
  () => members.value.find((m) => m.userId === currentUserId.value)?.nicknameInRoom ?? ''
)
const myNicknameInput = ref(serverMyNickname.value)

const pendingConfirmTitle = computed(() => {
  if (!pendingConfirm.value) return ''
  if (pendingConfirm.value.kind === 'remove-member') return '确认移出群成员'
  if (pendingConfirm.value.kind === 'transfer-owner') return '确认转让群主'
  if (pendingConfirm.value.kind === 'dissolve') return '确认解散群聊'
  return '确认退出群聊'
})

const pendingConfirmMessage = computed(() => {
  if (!pendingConfirm.value) return ''
  if (pendingConfirm.value.kind === 'remove-member') {
    return `确认将「${pendingConfirm.value.targetName}」移出群聊？移出后对方将无法继续接收本群新消息。`
  }
  if (pendingConfirm.value.kind === 'transfer-owner') {
    return `确认将群主转让给「${pendingConfirm.value.targetName}」？转让后你将变为普通成员。`
  }
  if (pendingConfirm.value.kind === 'dissolve') {
    return `确认解散群聊「${props.room.displayName}」？解散后所有成员都将无法继续访问该群聊。`
  }
  return `确认退出群聊「${props.room.displayName}」？退出后将清空本地会话状态。`
})

// 同类型群切房不卸载本组件，必须同步重置昵称保存竞态序号与危险操作确认态
watch(
  () => props.room.roomId,
  () => {
    nicknameSaveSeq += 1
    savingNickname.value = false
    myNicknameDirty.value = false
    myNicknameInput.value = serverMyNickname.value
    groupNameInput.value = props.room.name
    inviteUserIdInput.value = ''
    pendingConfirm.value = null
    confirmError.value = null
    void chatStore.loadRoomMembers(props.room.roomId, { reset: true }).catch(() => {})
    ensureOwnBotsLoaded()
  }
)

watch(
  () => props.room.name,
  (val) => {
    groupNameInput.value = val
  }
)

watch(serverMyNickname, (nextVal) => {
  if (!myNicknameDirty.value && !savingNickname.value) {
    myNicknameInput.value = nextVal
  }
})

const closePendingConfirm = () => {
  if (confirmBusy.value) return
  pendingConfirm.value = null
  confirmError.value = null
}

useMobileBackEntry(
  () => pendingConfirm.value !== null,
  () => {
    if (confirmBusy.value) return false
    closePendingConfirm()
  }
)

const handleConfirmKeydown = (event: KeyboardEvent) => {
  if (event.key === 'Escape' && pendingConfirm.value && !confirmBusy.value) {
    event.preventDefault()
    closePendingConfirm()
  }
}

onMounted(() => {
  void chatStore.loadRoomMembers(props.room.roomId, { reset: true }).catch(() => {})
  ensureOwnBotsLoaded()
  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', handleConfirmKeydown)
  }
})

onBeforeUnmount(() => {
  isUnmounted = true
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', handleConfirmKeydown)
  }
})

const copyRoomId = async (accountId: string) => {
  emit('feedback', null)
  const copied = await copyTextToClipboard(accountId)
  emit('feedback', {
    message: copied ? `账号 ID（${accountId}）已复制` : '复制失败，请手动选中复制',
    kind: copied ? 'info' : 'error'
  })
}

const saveGroupName = async () => {
  emit('feedback', null)
  try {
    await chatStore.updateGroupInfo(props.room.roomId, { name: groupNameInput.value })
    emit('feedback', { message: '群名称已更新', kind: 'info' })
  } catch (error) {
    emit('feedback', { message: formatRoomSettingsError(error), kind: 'error' })
  }
}

const uploadGroupAvatar = async () => {
  if (avatarBusy.value) return
  emit('feedback', null)
  avatarBusy.value = true
  try {
    const ctx = getV2CoreContext()
    const files = await ctx.platform.file.pickFiles({
      accept: 'image',
      multiple: false,
      maxBytes: MAX_AVATAR_BYTES
    })
    if (files.length === 0) return
    await chatStore.updateGroupInfo(props.room.roomId, { avatarFile: files[0] })
    emit('feedback', { message: '群头像已更新', kind: 'info' })
  } catch (error) {
    emit('feedback', { message: formatRoomSettingsError(error), kind: 'error' })
  } finally {
    avatarBusy.value = false
  }
}

const clearGroupAvatar = async () => {
  emit('feedback', null)
  try {
    await chatStore.updateGroupInfo(props.room.roomId, { avatarUrl: null })
    emit('feedback', { message: '群头像已清除', kind: 'info' })
  } catch (error) {
    emit('feedback', { message: formatRoomSettingsError(error), kind: 'error' })
  }
}

const toggleAllMuted = async () => {
  if (togglingAllMuted.value) return
  emit('feedback', null)
  togglingAllMuted.value = true
  try {
    const nextVal = !props.room.allMuted
    await chatStore.setGroupAllMuted(props.room.roomId, nextVal)
    emit('feedback', { message: nextVal ? '已开启全员禁言' : '已关闭全员禁言', kind: 'info' })
  } catch (error) {
    emit('feedback', { message: formatRoomSettingsError(error), kind: 'error' })
  } finally {
    togglingAllMuted.value = false
  }
}

const saveMyNickname = async () => {
  if (savingNickname.value) return
  emit('feedback', null)
  const targetRoomId = props.room.roomId
  const requestSeq = ++nicknameSaveSeq
  const draftValue = myNicknameInput.value
  savingNickname.value = true
  const isLatestForRoom = () => !isUnmounted && requestSeq === nicknameSaveSeq && props.room.roomId === targetRoomId
  try {
    const res = await chatStore.updateMyRoomNickname(targetRoomId, draftValue)
    if (isLatestForRoom()) {
      myNicknameDirty.value = false
      myNicknameInput.value = res.nicknameInRoom ?? ''
      emit('feedback', {
        message: res.nicknameInRoom ? '群昵称已更新' : '群昵称已清空，恢复个人昵称展示',
        kind: 'info'
      })
    }
  } catch (error) {
    if (isLatestForRoom()) {
      emit('feedback', { message: formatRoomSettingsError(error), kind: 'error' })
    }
  } finally {
    if (isLatestForRoom()) {
      savingNickname.value = false
    }
  }
}

const submitInvite = async (rawUserId: string) => {
  const targetUserId = rawUserId.trim()
  if (!targetUserId) return
  emit('feedback', null)
  try {
    const res = await chatStore.inviteMember(props.room.roomId, targetUserId)
    inviteUserIdInput.value = ''
    if (res.status === 'JOINED') {
      emit('feedback', { message: `已直接拉入群聊（memberEpoch=${res.memberEpoch}）`, kind: 'info' })
    } else if (res.status === 'ALREADY_MEMBER') {
      emit('feedback', { message: '对方已在群聊中', kind: 'info' })
    } else {
      const targetUser = contactsStore.usersById[targetUserId]
      const isTargetBot = isBotAccount(targetUser) || isBotAccount({ id: targetUserId })
      emit('feedback', {
        message: isTargetBot
          ? `入群邀请已发送，等待 Bot 主人审批（inviteId=${res.inviteId}）`
          : `入群邀请已发送（inviteId=${res.inviteId}）`,
        kind: 'info'
      })
    }
  } catch (error) {
    emit('feedback', { message: formatRoomSettingsError(error), kind: 'error' })
  }
}

const requestRemoveMember = (member: RoomMemberDto) => {
  emit('feedback', null)
  confirmError.value = null
  pendingConfirm.value = {
    kind: 'remove-member',
    targetUserId: member.userId,
    targetName: resolveRoomDisplayName(member.nicknameInRoom, member.user.displayName)
  }
}

const requestTransferOwner = (member: RoomMemberDto) => {
  emit('feedback', null)
  confirmError.value = null
  pendingConfirm.value = {
    kind: 'transfer-owner',
    targetUserId: member.userId,
    targetName: resolveRoomDisplayName(member.nicknameInRoom, member.user.displayName)
  }
}

const requestLeaveGroup = () => {
  emit('feedback', null)
  confirmError.value = null
  pendingConfirm.value = { kind: 'leave' }
}

const requestDissolveGroup = () => {
  emit('feedback', null)
  confirmError.value = null
  pendingConfirm.value = { kind: 'dissolve' }
}

const executePendingConfirm = async () => {
  const action = pendingConfirm.value
  if (!action || confirmBusy.value) return
  emit('feedback', null)
  confirmError.value = null
  confirmBusy.value = true
  try {
    if (action.kind === 'remove-member') {
      await chatStore.removeMember(props.room.roomId, action.targetUserId)
      pendingConfirm.value = null
      confirmError.value = null
      emit('feedback', { message: '已移出该成员', kind: 'info' })
    } else if (action.kind === 'transfer-owner') {
      await chatStore.transferGroupOwner(props.room.roomId, action.targetUserId)
      pendingConfirm.value = null
      confirmError.value = null
      emit('feedback', { message: `已将群主转让给「${action.targetName}」`, kind: 'info' })
    } else if (action.kind === 'leave') {
      await chatStore.leaveGroup(props.room.roomId)
      pendingConfirm.value = null
      confirmError.value = null
      emit('left-room')
    } else {
      await chatStore.dissolveGroup(props.room.roomId)
      pendingConfirm.value = null
      confirmError.value = null
      emit('left-room')
    }
  } catch (error) {
    const errMessage = formatRoomSettingsError(error)
    confirmError.value = errMessage
    emit('feedback', { message: errMessage, kind: 'error' })
  } finally {
    confirmBusy.value = false
  }
}
</script>
