<template>
  <aside
    class="w-300px max-w-full h-full overflow-y-auto bg-#ffffff border-l border-solid border-#e5e7eb p-12px flex flex-col gap-12px box-border shrink-0"
    data-testid="v2-room-settings-panel">
    <header class="flex items-center justify-between border-b border-solid border-#e5e7eb pb-8px">
      <h3 class="text-14px font-600 m-0 text-#111827">
        {{ room.roomType === 'GROUP' ? '群聊设置与成员' : '私聊设置' }}
      </h3>
      <button
        type="button"
        class="px-8px py-3px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-12px text-#374151 cursor-pointer"
        data-testid="v2-settings-close"
        aria-label="关闭会话设置"
        @click="$emit('close')">
        关闭
      </button>
    </header>

    <div
      v-if="feedback"
      class="px-10px py-8px rounded-8px bg-#eff6ff text-#1d4ed8 text-12px"
      data-testid="v2-settings-feedback">
      {{ feedback }}
    </div>

    <!-- 会话偏好（私聊与群聊共用） -->
    <div class="border border-solid border-#e5e7eb rounded-8px p-10px flex flex-col gap-8px">
      <h4 class="text-12px font-600 m-0 text-#374151">会话偏好</h4>
      <div class="flex items-center justify-between text-12px">
        <span>置顶会话</span>
        <button
          type="button"
          class="px-10px py-3px rounded-6px border border-solid text-11px cursor-pointer"
          :class="room.pinned ? 'border-#2563eb bg-#2563eb text-#ffffff' : 'border-#d1d5db bg-#ffffff text-#374151'"
          data-testid="v2-settings-pin-toggle"
          aria-label="切换置顶会话"
          @click="togglePin">
          {{ room.pinned ? '已置顶' : '未置顶' }}
        </button>
      </div>
      <div class="flex items-center justify-between text-12px">
        <span>消息免打扰</span>
        <button
          type="button"
          class="px-10px py-3px rounded-6px border border-solid text-11px cursor-pointer"
          :class="room.muted ? 'border-#2563eb bg-#2563eb text-#ffffff' : 'border-#d1d5db bg-#ffffff text-#374151'"
          data-testid="v2-settings-mute-toggle"
          aria-label="切换消息免打扰"
          @click="toggleMute">
          {{ room.muted ? '已免打扰' : '正常提醒' }}
        </button>
      </div>
      <p class="text-11px text-#6b7280 m-0">免打扰仅抑制声音与弹窗提醒，未读数与消息收发不受影响。</p>
    </div>

    <!-- 私聊专属设置：备注与拉黑（与好友详情映射同一 DIRECT 房间） -->
    <template v-if="room.roomType === 'DIRECT' && room.peerUserId">
      <div class="border border-solid border-#e5e7eb rounded-8px p-10px flex flex-col gap-8px">
        <h4 class="text-12px font-600 m-0 text-#374151">对方信息与单向备注</h4>
        <div class="text-12px text-#111827">
          {{ room.peerUser?.displayName || room.displayName }}
          <span v-if="room.peerUser?.username && !isAiclawAccount(room.peerUser)" class="text-#6b7280">
            (@{{ room.peerUser.username }})
          </span>
        </div>
        <div class="flex gap-6px">
          <input
            v-model="directRemarkInput"
            type="text"
            maxlength="64"
            class="flex-1 rounded-6px border border-solid border-#d1d5db px-8px py-5px text-12px"
            placeholder="单向备注（留空保存即清空）"
            data-testid="v2-direct-remark-input"
            aria-label="私聊好友备注" />
          <button
            type="button"
            class="px-10px py-5px rounded-6px bg-#2563eb text-#ffffff border-0 text-11px cursor-pointer"
            data-testid="v2-direct-remark-save"
            aria-label="保存私聊好友备注"
            @click="saveDirectRemark">
            保存
          </button>
        </div>
        <button
          type="button"
          class="self-start px-10px py-5px rounded-6px border border-solid text-12px cursor-pointer"
          :class="isPeerBlocked ? 'border-#0f766e bg-#ffffff text-#0f766e' : 'border-#dc2626 bg-#ffffff text-#dc2626'"
          data-testid="v2-direct-block-toggle"
          aria-label="拉黑或解除拉黑对方"
          @click="toggleBlockUser(room.peerUserId!)">
          {{ isPeerBlocked ? '取消拉黑' : '拉黑该用户' }}
        </button>
      </div>
    </template>

    <!-- 群聊专属设置 -->
    <template v-else-if="room.roomType === 'GROUP'">
      <!-- 群资料（群主可改群名与持久群头像） -->
      <div class="border border-solid border-#e5e7eb rounded-8px p-10px flex flex-col gap-8px">
        <div class="flex items-center gap-10px">
          <div
            class="w-40px h-40px rounded-full bg-#dbeafe text-#1d4ed8 flex items-center justify-center overflow-hidden text-15px font-600 shrink-0">
            <img
              v-if="room.displayAvatarUrl"
              :src="room.displayAvatarUrl"
              :alt="room.displayName"
              class="w-full h-full object-cover" />
            <span v-else>{{ room.displayName.slice(0, 1).toUpperCase() }}</span>
          </div>
          <div class="min-w-0">
            <div class="text-13px font-600 text-#111827 truncate">{{ room.displayName }}</div>
            <div class="text-11px text-#6b7280">v{{ room.membershipVersion }} · epoch {{ room.memberEpoch }}</div>
          </div>
        </div>

        <template v-if="isOwner">
          <div class="flex gap-6px">
            <input
              v-model="groupNameInput"
              type="text"
              maxlength="64"
              class="flex-1 rounded-6px border border-solid border-#d1d5db px-8px py-5px text-12px"
              placeholder="修改群名称"
              data-testid="v2-group-name-input"
              aria-label="群名称" />
            <button
              type="button"
              class="px-10px py-5px rounded-6px bg-#2563eb text-#ffffff border-0 text-11px cursor-pointer"
              data-testid="v2-group-name-save"
              aria-label="保存群名称"
              @click="saveGroupName">
              改名
            </button>
          </div>
          <div class="flex flex-wrap gap-6px">
            <button
              type="button"
              class="px-8px py-4px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-11px cursor-pointer"
              data-testid="v2-group-avatar-upload"
              aria-label="上传群头像"
              :disabled="avatarBusy"
              @click="uploadGroupAvatar">
              {{ avatarBusy ? '上传中...' : '上传群头像 (≤2 MiB)' }}
            </button>
            <button
              type="button"
              class="px-8px py-4px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-11px cursor-pointer"
              data-testid="v2-group-avatar-clear"
              aria-label="清除群头像"
              @click="clearGroupAvatar">
              清除头像
            </button>
          </div>
        </template>
      </div>

      <!-- 我的群昵称 -->
      <div class="border border-solid border-#e5e7eb rounded-8px p-10px flex flex-col gap-6px">
        <h4 class="text-12px font-600 m-0 text-#374151">我的群昵称</h4>
        <div class="flex gap-6px">
          <input
            v-model="myNicknameInput"
            type="text"
            maxlength="64"
            class="flex-1 rounded-6px border border-solid border-#d1d5db px-8px py-5px text-12px"
            placeholder="留空保存即清空，回退个人昵称"
            data-testid="v2-group-my-nickname-input"
            aria-label="我在本群的昵称"
            @input="myNicknameDirty = true" />
          <button
            type="button"
            class="px-10px py-5px rounded-6px bg-#2563eb text-#ffffff border-0 text-11px cursor-pointer"
            data-testid="v2-group-my-nickname-save"
            aria-label="保存群昵称"
            :disabled="savingNickname"
            @click="saveMyNickname">
            保存
          </button>
        </div>
      </div>

      <!-- 邀请新成员（真人发送邀请，合法 aiclaw 直接加入） -->
      <div class="border border-solid border-#e5e7eb rounded-8px p-10px flex flex-col gap-6px">
        <h4 class="text-12px font-600 m-0 text-#374151">邀请成员入群</h4>
        <div class="flex gap-6px">
          <input
            v-model="inviteUserIdInput"
            type="text"
            class="flex-1 rounded-6px border border-solid border-#d1d5db px-8px py-5px text-12px"
            :placeholder="effectiveAiclawMode === 'ALL' ? '输入目标账号 ID（真人或 aiclaw）' : '输入目标真人账号 ID'"
            data-testid="v2-group-invite-input"
            aria-label="输入被邀请账号 ID" />
          <button
            type="button"
            class="px-10px py-5px rounded-6px bg-#0f766e text-#ffffff border-0 text-11px cursor-pointer"
            data-testid="v2-group-invite-submit"
            aria-label="发送入群邀请"
            @click="submitInvite(inviteUserIdInput)">
            邀请
          </button>
        </div>
        <div v-if="quickInviteCandidates.length > 0" class="flex flex-wrap gap-4px">
          <button
            v-for="candidate in quickInviteCandidates"
            :key="candidate.id"
            type="button"
            class="px-6px py-2px rounded-4px border border-solid border-#d1d5db bg-#f9fafb text-11px text-#374151 cursor-pointer inline-flex items-center gap-4px"
            :data-testid="`v2-group-quick-invite-${candidate.id}`"
            @click="submitInvite(candidate.id)">
            <span>+ {{ candidate.label }}</span>
            <span
              v-if="candidate.isAiclaw"
              class="px-3px py-0.5px rounded-3px bg-#f3e8ff text-#6b21a8 text-9px font-600">
              AI
            </span>
          </button>
        </div>
      </div>

      <!-- 群成员列表（分页） -->
      <div class="border border-solid border-#e5e7eb rounded-8px p-10px flex flex-col gap-8px">
        <div class="flex items-center justify-between">
          <h4 class="text-12px font-600 m-0 text-#374151">群成员（{{ members.length }}）</h4>
          <button
            type="button"
            class="px-8px py-2px rounded-4px border border-solid border-#d1d5db bg-#ffffff text-11px cursor-pointer"
            data-testid="v2-group-members-refresh"
            aria-label="刷新群成员"
            :disabled="loadingMembers"
            @click="refreshMembers">
            刷新
          </button>
        </div>

        <ul class="m-0 p-0 list-none flex flex-col gap-6px" data-testid="v2-group-members-list">
          <li
            v-for="member in members"
            :key="member.userId"
            class="flex items-center justify-between gap-6px p-6px rounded-6px bg-#f9fafb"
            :data-testid="`v2-group-member-${member.userId}`">
            <div class="min-w-0 flex-1">
              <div class="text-12px font-600 text-#111827 truncate">
                {{ resolveRoomDisplayName(member.nicknameInRoom, member.user.displayName) }}
                <span
                  v-if="member.role === 'OWNER'"
                  class="ml-4px px-4px py-1px rounded-4px bg-#dbeafe text-#1d4ed8 text-10px">
                  群主
                </span>
                <span
                  v-if="isAiclawAccount(member.user)"
                  class="ml-4px px-4px py-1px rounded-4px bg-#f3e8ff text-#6b21a8 text-10px"
                  :data-testid="`v2-group-member-ai-badge-${member.userId}`">
                  AI
                </span>
              </div>
              <div
                v-if="!isAiclawAccount(member.user) || member.nicknameInRoom"
                class="text-10px text-#6b7280 truncate">
                <template v-if="!isAiclawAccount(member.user)">@{{ member.user.username }}</template>
                <span v-if="member.nicknameInRoom">
                  {{
                    isAiclawAccount(member.user)
                      ? `原名 ${member.user.displayName}`
                      : `· 原名 ${member.user.displayName}`
                  }}
                </span>
              </div>
              <div class="flex items-center gap-4px flex-wrap mt-2px">
                <code
                  class="text-10px text-#6b7280 break-all select-all"
                  :data-testid="`v2-group-member-account-id-${member.userId}`">
                  {{ member.userId }}
                </code>
                <button
                  type="button"
                  class="px-5px py-1px rounded-4px border border-solid border-#d1d5db bg-#ffffff text-9px text-#374151 cursor-pointer shrink-0"
                  :data-testid="`v2-group-member-copy-id-${member.userId}`"
                  aria-label="复制群成员账号 ID"
                  @click="copyMemberAccountId(member.userId)">
                  复制 ID
                </button>
              </div>
            </div>
            <div v-if="member.userId !== currentUserId" class="flex gap-4px shrink-0">
              <button
                type="button"
                class="px-6px py-2px rounded-4px border border-solid border-#d1d5db bg-#ffffff text-10px text-#374151 cursor-pointer"
                :data-testid="`v2-group-block-${member.userId}`"
                @click="toggleBlockUser(member.userId)">
                {{ contactsStore.isUserBlocked(member.userId) ? '解拉黑' : '拉黑' }}
              </button>
              <button
                v-if="isOwner && member.role !== 'OWNER'"
                type="button"
                class="px-6px py-2px rounded-4px border border-solid border-#dc2626 bg-#ffffff text-10px text-#dc2626 cursor-pointer"
                :data-testid="`v2-group-remove-${member.userId}`"
                aria-label="移出群成员"
                @click="kickMember(member.userId)">
                移出
              </button>
            </div>
          </li>
        </ul>

        <button
          v-if="membersNextCursor"
          type="button"
          class="self-center px-10px py-3px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-11px text-#2563eb cursor-pointer"
          data-testid="v2-group-members-load-more"
          aria-label="加载更多群成员"
          :disabled="loadingMembers"
          @click="loadMoreMembers">
          加载更多成员
        </button>
      </div>

      <!-- 退出群聊 -->
      <button
        type="button"
        class="px-12px py-7px rounded-8px bg-#dc2626 text-#ffffff border-0 text-12px font-600 cursor-pointer"
        data-testid="v2-group-leave"
        aria-label="退出群聊"
        @click="handleLeaveGroup">
        退出群聊
      </button>
    </template>
  </aside>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { copyTextToClipboard } from '@/core/clipboard'
import { getV2CoreContext } from '@/core/context'
import { useV2AiclawStore } from '@/core/stores/aiclaw'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2ContactsStore } from '@/core/stores/contacts'
import { useV2SessionStore } from '@/core/stores/session'
import {
  type AiclawMode,
  formatAiclawPolicyDeniedError,
  isAiclawAccount,
  resolveRoomDisplayName,
  type V2RoomView
} from '@/core/types'
import { MAX_AVATAR_BYTES } from '@/platform/contracts/file'
import { V2HttpError } from '@/platform/contracts/http'

const props = defineProps<{
  room: V2RoomView
  aiclawMode?: AiclawMode
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'left-room'): void
}>()

const sessionStore = useV2SessionStore()
const chatStore = useV2ChatStore()
const contactsStore = useV2ContactsStore()
const aiclawStore = useV2AiclawStore()

interface QuickInviteCandidate {
  id: string
  label: string
  isAiclaw: boolean
}

const effectiveAiclawMode = computed<AiclawMode>(() => props.aiclawMode ?? chatStore.aiclawMode)
const ownedAiclawIds = computed(() => new Set(aiclawStore.instances.map((item) => item.aiclawId)))

const feedback = ref<string | null>(null)
const groupNameInput = ref(props.room.name)
const inviteUserIdInput = ref('')
const directRemarkInput = ref(props.room.remark ?? '')
const avatarBusy = ref(false)
const myNicknameDirty = ref(false)
const savingNickname = ref(false)
let nicknameSaveSeq = 0
let isUnmounted = false

const currentUserId = computed(() => sessionStore.currentAccount?.id ?? '')
const isOwner = computed(() => props.room.roomType === 'GROUP' && props.room.ownerId === currentUserId.value)
const members = computed(() => chatStore.membersByRoom[props.room.roomId] ?? [])
const memberIdSet = computed(() => new Set(members.value.map((member) => member.userId)))

const quickInviteCandidates = computed<QuickInviteCandidate[]>(() => {
  const allowAiclaw = effectiveAiclawMode.value === 'ALL'
  const seen = new Set<string>()
  const result: QuickInviteCandidate[] = []

  for (const contact of contactsStore.contacts) {
    const id = contact.user.id
    if (!id || seen.has(id) || memberIdSet.value.has(id)) continue
    const isAi = isAiclawAccount(contact.user) || ownedAiclawIds.value.has(id)
    if (!allowAiclaw && isAi) continue
    seen.add(id)
    result.push({
      id,
      label: contact.remark || contact.user.displayName,
      isAiclaw: isAi
    })
  }

  if (allowAiclaw) {
    for (const inst of aiclawStore.enabledInstances) {
      const id = inst.aiclawId
      if (!id || seen.has(id) || memberIdSet.value.has(id)) continue
      seen.add(id)
      result.push({
        id,
        label: inst.displayName,
        isAiclaw: true
      })
    }
  }

  return result
})

const ensureOwnAiclawsLoaded = () => {
  if (
    props.room.roomType === 'GROUP' &&
    sessionStore.isAuthenticated &&
    !aiclawStore.instancesLoaded &&
    aiclawStore.instances.length === 0 &&
    !aiclawStore.loadingInstances
  ) {
    void aiclawStore.loadInstances().catch(() => {})
  }
}
const serverMyNickname = computed(
  () => members.value.find((m) => m.userId === currentUserId.value)?.nicknameInRoom ?? ''
)
const myNicknameInput = ref(serverMyNickname.value)
const membersNextCursor = computed(() => chatStore.membersNextCursorByRoom[props.room.roomId] ?? null)
const loadingMembers = computed(() => Boolean(chatStore.loadingMembersByRoom[props.room.roomId]))
const isPeerBlocked = computed(() =>
  props.room.peerUserId ? contactsStore.isUserBlocked(props.room.peerUserId) : false
)

watch(
  () => props.room.roomId,
  () => {
    nicknameSaveSeq += 1
    savingNickname.value = false
    myNicknameDirty.value = false
    myNicknameInput.value = serverMyNickname.value
    feedback.value = null
    groupNameInput.value = props.room.name
    directRemarkInput.value = props.room.remark ?? ''
    inviteUserIdInput.value = ''
    if (props.room.roomType === 'GROUP') {
      void chatStore.loadRoomMembers(props.room.roomId, { reset: true }).catch(() => {})
      ensureOwnAiclawsLoaded()
    }
  }
)

watch(
  () => props.room.name,
  (val) => {
    groupNameInput.value = val
  }
)

watch(
  () => props.room.remark,
  (val) => {
    directRemarkInput.value = val ?? ''
  }
)

watch(serverMyNickname, (nextVal) => {
  if (!myNicknameDirty.value && !savingNickname.value) {
    myNicknameInput.value = nextVal
  }
})

onMounted(() => {
  if (props.room.roomType === 'GROUP') {
    void chatStore.loadRoomMembers(props.room.roomId, { reset: true }).catch(() => {})
    ensureOwnAiclawsLoaded()
  }
})

onBeforeUnmount(() => {
  isUnmounted = true
})

const formatError = (error: unknown): string => {
  if (error instanceof V2HttpError) {
    if (error.code === 'GROUP_OWNER_CANNOT_LEAVE') return '群主无法退出或移出自己（409 GROUP_OWNER_CANNOT_LEAVE）'
    if (error.code === 'MEMBER_EPOCH_STALE') return '成员代次已过期，已自动刷新会话状态'
    if (error.code === 'MEMBER_NOT_FOUND') return '该用户不是群成员（404 MEMBER_NOT_FOUND）'
    if (error.status === 403 && error.code === 'AICLAW_POLICY_DENIED') {
      return formatAiclawPolicyDeniedError(error.message)
    }
    if (error.code === 'USER_BLOCKED') return '存在屏蔽关系，无法执行此操作（403 USER_BLOCKED）'
    return `${error.code}: ${error.message}`
  }
  return error instanceof Error ? error.message : String(error)
}

const togglePin = async () => {
  feedback.value = null
  try {
    await chatStore.updateRoomPreferences(props.room.roomId, { pinned: !props.room.pinned })
  } catch (error) {
    feedback.value = formatError(error)
  }
}

const toggleMute = async () => {
  feedback.value = null
  try {
    await chatStore.updateRoomPreferences(props.room.roomId, { muted: !props.room.muted })
  } catch (error) {
    feedback.value = formatError(error)
  }
}

const saveDirectRemark = async () => {
  if (!props.room.peerUserId) return
  feedback.value = null
  try {
    await contactsStore.updateRemark(props.room.peerUserId, directRemarkInput.value)
    feedback.value = directRemarkInput.value.trim() ? '好友备注已更新' : '好友备注已清空'
  } catch (error) {
    feedback.value = formatError(error)
  }
}

const saveGroupName = async () => {
  feedback.value = null
  try {
    await chatStore.updateGroupInfo(props.room.roomId, { name: groupNameInput.value })
    feedback.value = '群名称已更新'
  } catch (error) {
    feedback.value = formatError(error)
  }
}

const uploadGroupAvatar = async () => {
  if (avatarBusy.value) return
  feedback.value = null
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
    feedback.value = '群头像已更新'
  } catch (error) {
    feedback.value = formatError(error)
  } finally {
    avatarBusy.value = false
  }
}

const clearGroupAvatar = async () => {
  feedback.value = null
  try {
    await chatStore.updateGroupInfo(props.room.roomId, { avatarUrl: null })
    feedback.value = '群头像已清除'
  } catch (error) {
    feedback.value = formatError(error)
  }
}

const saveMyNickname = async () => {
  if (savingNickname.value) return
  feedback.value = null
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
      feedback.value = res.nicknameInRoom ? '群昵称已更新' : '群昵称已清空，恢复个人昵称展示'
    }
  } catch (error) {
    if (isLatestForRoom()) {
      feedback.value = formatError(error)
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
  feedback.value = null
  try {
    const res = await chatStore.inviteMember(props.room.roomId, targetUserId)
    inviteUserIdInput.value = ''
    if (res.status === 'JOINED') {
      feedback.value = `已直接拉入群聊（memberEpoch=${res.memberEpoch}）`
    } else if (res.status === 'ALREADY_MEMBER') {
      feedback.value = '对方已在群聊中'
    } else {
      feedback.value = `入群邀请已发送（inviteId=${res.inviteId}）`
    }
  } catch (error) {
    feedback.value = formatError(error)
  }
}

const refreshMembers = async () => {
  feedback.value = null
  try {
    await chatStore.loadRoomMembers(props.room.roomId, { reset: true })
  } catch (error) {
    feedback.value = formatError(error)
  }
}

const loadMoreMembers = async () => {
  if (!membersNextCursor.value) return
  feedback.value = null
  try {
    await chatStore.loadRoomMembers(props.room.roomId, { cursor: membersNextCursor.value })
  } catch (error) {
    feedback.value = formatError(error)
  }
}

const kickMember = async (userId: string) => {
  feedback.value = null
  try {
    await chatStore.removeMember(props.room.roomId, userId)
    feedback.value = '已移出该成员'
  } catch (error) {
    feedback.value = formatError(error)
  }
}

const toggleBlockUser = async (userId: string) => {
  feedback.value = null
  const nextBlocked = !contactsStore.isUserBlocked(userId)
  try {
    await contactsStore.setBlocked(userId, nextBlocked)
    feedback.value = nextBlocked ? '已拉黑该用户' : '已取消拉黑'
  } catch (error) {
    feedback.value = formatError(error)
  }
}

const copyMemberAccountId = async (accountId: string) => {
  feedback.value = null
  const copied = await copyTextToClipboard(accountId)
  feedback.value = copied ? `账号 ID（${accountId}）已复制` : '复制失败，请手动选中复制'
}

const handleLeaveGroup = async () => {
  feedback.value = null
  try {
    await chatStore.leaveGroup(props.room.roomId)
    emit('left-room')
  } catch (error) {
    feedback.value = formatError(error)
  }
}
</script>
