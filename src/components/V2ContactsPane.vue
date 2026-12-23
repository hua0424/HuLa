<template>
  <section
    class="flex flex-col h-full overflow-y-auto bg-#ffffff p-12px gap-14px box-border"
    data-testid="v2-contacts-pane">
    <div
      v-if="feedback"
      class="px-10px py-8px rounded-8px text-12px"
      :class="feedbackKind === 'error' ? 'bg-#fef2f2 text-#b91c1c' : 'bg-#eff6ff text-#1d4ed8'"
      data-testid="v2-contacts-feedback">
      {{ feedback }}
    </div>

    <!-- 用户搜索与加好友（兼容真人与合法 aiclaw 自动建联） -->
    <div class="border border-solid border-#e5e7eb rounded-10px p-10px flex flex-col gap-8px">
      <h3 class="text-13px font-600 m-0 text-#111827">搜索用户并添加好友</h3>
      <div class="flex gap-6px">
        <input
          v-model="searchQuery"
          type="text"
          class="flex-1 rounded-6px border border-solid border-#d1d5db px-8px py-6px text-13px"
          placeholder="输入账号 ID（u_ / ac_）、昵称或用户名"
          data-testid="v2-user-search-input"
          aria-label="搜索用户"
          @keydown.enter="runSearch" />
        <button
          type="button"
          class="px-12px py-6px rounded-6px bg-#2563eb text-#ffffff border-0 text-12px cursor-pointer"
          data-testid="v2-user-search-submit"
          aria-label="执行搜索"
          :disabled="contactsStore.searchingUsers"
          @click="runSearch">
          搜索
        </button>
      </div>
      <input
        v-model="greeting"
        type="text"
        class="rounded-6px border border-solid border-#d1d5db px-8px py-5px text-12px"
        placeholder="可选：好友验证附言"
        data-testid="v2-contact-request-greeting"
        aria-label="好友申请附言" />

      <ul
        v-if="contactsStore.searchResults.length > 0"
        class="m-0 p-0 list-none flex flex-col gap-6px"
        data-testid="v2-user-search-results">
        <li
          v-for="user in contactsStore.searchResults"
          :key="user.id"
          class="flex items-center justify-between gap-8px p-8px rounded-6px bg-#f9fafb"
          :data-testid="`v2-search-result-${user.id}`">
          <div class="min-w-0 flex-1">
            <div class="text-13px font-600 text-#111827 truncate">
              {{ user.displayName }}
              <span
                v-if="isAiclawAccount(user)"
                class="ml-4px px-4px py-1px rounded-4px bg-#f3e8ff text-#6b21a8 text-10px"
                :data-testid="`v2-search-ai-badge-${user.id}`">
                AI
              </span>
            </div>
            <div v-if="!isAiclawAccount(user) && user.username" class="text-11px text-#6b7280 truncate">
              @{{ user.username }}
            </div>
            <div class="flex items-center gap-6px flex-wrap mt-2px">
              <code
                class="text-11px text-#6b7280 break-all select-all"
                :data-testid="`v2-search-account-id-${user.id}`">
                {{ user.id }}
              </code>
              <button
                type="button"
                class="px-5px py-1px rounded-4px border border-solid border-#d1d5db bg-#ffffff text-10px text-#374151 cursor-pointer shrink-0"
                :data-testid="`v2-search-copy-id-${user.id}`"
                aria-label="复制账号 ID"
                @click="copyAccountId(user.id)">
                复制 ID
              </button>
            </div>
          </div>
          <button
            type="button"
            class="px-10px py-4px rounded-6px bg-#0f766e text-#ffffff border-0 text-12px cursor-pointer shrink-0"
            :data-testid="`v2-send-request-${user.id}`"
            aria-label="发送好友申请"
            @click="sendRequest(user.id)">
            加好友
          </button>
        </li>
      </ul>
    </div>

    <!-- 快捷通知摘要（完整中心位于独立“系统通知”页） -->
    <div class="border border-solid border-#e5e7eb rounded-10px p-10px flex flex-col gap-8px">
      <div class="flex items-center justify-between">
        <h3 class="text-13px font-600 m-0 text-#111827">通知（{{ contactsStore.notifications.length }}）</h3>
        <button
          type="button"
          class="px-8px py-3px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-12px cursor-pointer"
          data-testid="v2-notifications-refresh"
          aria-label="刷新通知"
          :disabled="contactsStore.loadingNotifications"
          @click="contactsStore.refreshNotifications()">
          刷新
        </button>
      </div>

      <div v-if="contactsStore.notifications.length === 0" class="text-12px text-#6b7280">暂无通知</div>
      <ul v-else class="m-0 p-0 list-none flex flex-col gap-6px" data-testid="v2-notifications-list">
        <li
          v-for="item in contactsStore.notifications"
          :key="item.notificationId"
          class="p-8px rounded-6px border border-solid border-#f3f4f6 bg-#f9fafb flex flex-col gap-6px"
          :data-testid="`v2-notification-${item.notificationId}`">
          <div class="flex items-center justify-between gap-6px text-12px">
            <span class="font-600 text-#111827">{{ resolveActorLabel(item.actorId) }} · {{ item.kind }}</span>
            <span class="text-11px text-#6b7280">{{ item.status }}</span>
          </div>
          <div class="flex flex-wrap gap-6px">
            <button
              v-if="item.seenAt === null"
              type="button"
              class="px-8px py-3px rounded-4px border border-solid border-#d1d5db bg-#ffffff text-11px cursor-pointer"
              :data-testid="`v2-notification-seen-${item.notificationId}`"
              aria-label="标记通知已查看"
              @click="markSeen(item.notificationId)">
              标为已读
            </button>
            <template v-if="item.kind === 'CONTACT_REQUEST' && item.status === 'PENDING'">
              <button
                type="button"
                class="px-8px py-3px rounded-4px bg-#15803d text-#ffffff border-0 text-11px cursor-pointer"
                :data-testid="`v2-request-accept-${item.subjectId}`"
                aria-label="同意好友申请"
                @click="decide(item.subjectId, 'accept')">
                同意
              </button>
              <button
                type="button"
                class="px-8px py-3px rounded-4px bg-#b91c1c text-#ffffff border-0 text-11px cursor-pointer"
                :data-testid="`v2-request-decline-${item.subjectId}`"
                aria-label="拒绝好友申请"
                @click="decide(item.subjectId, 'decline')">
                拒绝
              </button>
            </template>
            <template v-else-if="item.kind === 'ROOM_INVITE' && item.status === 'PENDING'">
              <button
                type="button"
                class="px-8px py-3px rounded-4px bg-#2563eb text-#ffffff border-0 text-11px cursor-pointer"
                :data-testid="`v2-invite-accept-${item.subjectId}`"
                aria-label="同意群聊邀请"
                @click="decideInvite(item.subjectId, 'accept')">
                同意入群
              </button>
              <button
                type="button"
                class="px-8px py-3px rounded-4px bg-#b91c1c text-#ffffff border-0 text-11px cursor-pointer"
                :data-testid="`v2-invite-decline-${item.subjectId}`"
                aria-label="拒绝群聊邀请"
                @click="decideInvite(item.subjectId, 'decline')">
                拒绝邀请
              </button>
            </template>
          </div>
        </li>
      </ul>

      <button
        v-if="contactsStore.notificationsHasMore"
        type="button"
        class="self-center px-10px py-4px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-12px text-#2563eb cursor-pointer"
        data-testid="v2-notifications-load-more"
        aria-label="加载更多通知"
        :disabled="contactsStore.loadingNotifications"
        @click="contactsStore.loadMoreNotifications()">
        加载更多通知
      </button>
    </div>

    <!-- 联系人列表（好友详情与私聊设置映射同一 DIRECT 房间） -->
    <div class="border border-solid border-#e5e7eb rounded-10px p-10px flex flex-col gap-8px">
      <div class="flex items-center justify-between">
        <h3 class="text-13px font-600 m-0 text-#111827">好友列表（{{ contactsStore.contacts.length }}）</h3>
        <button
          type="button"
          class="px-8px py-3px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-12px cursor-pointer"
          data-testid="v2-contacts-refresh"
          aria-label="刷新好友列表"
          @click="contactsStore.syncContacts()">
          刷新
        </button>
      </div>

      <div v-if="contactsStore.contacts.length === 0" class="text-12px text-#6b7280">暂无好友</div>
      <ul v-else class="m-0 p-0 list-none flex flex-col gap-8px" data-testid="v2-contacts-list">
        <li
          v-for="contact in contactsStore.contacts"
          :key="contact.user.id"
          class="p-8px rounded-6px border border-solid border-#f3f4f6 flex flex-col gap-6px"
          :data-testid="`v2-contact-${contact.user.id}`">
          <div class="flex items-center justify-between gap-8px">
            <div class="min-w-0 flex-1">
              <div class="text-13px font-600 text-#111827 truncate">
                {{ contact.remark || contact.user.displayName }}
                <span
                  v-if="isAiclawAccount(contact.user)"
                  class="ml-4px px-4px py-1px rounded-4px bg-#f3e8ff text-#6b21a8 text-10px"
                  :data-testid="`v2-contact-ai-badge-${contact.user.id}`">
                  AI
                </span>
              </div>
              <div class="text-11px text-#6b7280 truncate">
                <template v-if="isAiclawAccount(contact.user)">{{ contact.user.displayName }}</template>
                <template v-else>{{ contact.user.displayName }} (@{{ contact.user.username }})</template>
              </div>
              <div class="flex items-center gap-6px flex-wrap mt-2px">
                <code
                  class="text-11px text-#6b7280 break-all select-all"
                  :data-testid="`v2-contact-account-id-${contact.user.id}`">
                  {{ contact.user.id }}
                </code>
                <button
                  type="button"
                  class="px-5px py-1px rounded-4px border border-solid border-#d1d5db bg-#ffffff text-10px text-#374151 cursor-pointer shrink-0"
                  :data-testid="`v2-contact-copy-id-${contact.user.id}`"
                  aria-label="复制账号 ID"
                  @click="copyAccountId(contact.user.id)">
                  复制 ID
                </button>
              </div>
            </div>
            <div class="flex gap-4px shrink-0">
              <button
                type="button"
                class="px-8px py-4px rounded-6px bg-#2563eb text-#ffffff border-0 text-12px cursor-pointer"
                :data-testid="`v2-contact-chat-${contact.user.id}`"
                aria-label="发起私聊"
                @click="$emit('start-direct', contact.user.id)">
                发消息
              </button>
              <button
                type="button"
                class="px-8px py-4px rounded-6px border border-solid border-#dc2626 bg-#ffffff text-#dc2626 text-12px cursor-pointer"
                :data-testid="`v2-contact-delete-${contact.user.id}`"
                aria-label="删除好友"
                @click="removeContact(contact.user.id)">
                删除
              </button>
            </div>
          </div>

          <div class="flex items-center gap-6px">
            <input
              :value="remarkDrafts[contact.user.id] ?? contact.remark ?? ''"
              type="text"
              maxlength="64"
              class="flex-1 rounded-6px border border-solid border-#d1d5db px-8px py-4px text-12px"
              placeholder="单向好友备注（留空保存即清空）"
              :data-testid="`v2-contact-remark-input-${contact.user.id}`"
              aria-label="编辑好友备注"
              :disabled="Boolean(savingRemarkByUserId[contact.user.id])"
              @input="onRemarkInput(contact.user.id, ($event.target as HTMLInputElement).value)" />
            <button
              type="button"
              class="px-8px py-4px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-11px cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
              :data-testid="`v2-contact-remark-save-${contact.user.id}`"
              aria-label="保存好友备注"
              :disabled="Boolean(savingRemarkByUserId[contact.user.id])"
              @click="saveRemark(contact.user.id)">
              {{ savingRemarkByUserId[contact.user.id] ? '保存中...' : '保存备注' }}
            </button>
          </div>
          <div
            v-if="remarkFeedbackByUserId[contact.user.id]"
            class="px-8px py-4px rounded-6px text-11px border border-solid"
            :class="
              remarkFeedbackByUserId[contact.user.id].kind === 'error'
                ? 'bg-#fef2f2 text-#b91c1c border-#fecaca'
                : 'bg-#f0fdf4 text-#15803d border-#bbf7d0'
            "
            :data-testid="`v2-contact-remark-feedback-${contact.user.id}`"
            :data-status="remarkFeedbackByUserId[contact.user.id].kind">
            {{ remarkFeedbackByUserId[contact.user.id].message }}
          </div>

          <!-- 好友详情直连私聊房间偏好与拉黑映射 -->
          <div class="flex flex-wrap items-center gap-6px">
            <template v-if="findDirectRoom(contact.user.id)">
              <button
                type="button"
                class="px-7px py-2px rounded-4px border border-solid border-#d1d5db bg-#ffffff text-11px text-#374151 cursor-pointer"
                :data-testid="`v2-contact-direct-pin-${contact.user.id}`"
                @click="toggleDirectPin(contact.user.id)">
                {{ findDirectRoom(contact.user.id)?.pinned ? '取消置顶私聊' : '置顶私聊' }}
              </button>
              <button
                type="button"
                class="px-7px py-2px rounded-4px border border-solid border-#d1d5db bg-#ffffff text-11px text-#374151 cursor-pointer"
                :data-testid="`v2-contact-direct-mute-${contact.user.id}`"
                @click="toggleDirectMute(contact.user.id)">
                {{ findDirectRoom(contact.user.id)?.muted ? '取消免打扰' : '私聊免打扰' }}
              </button>
            </template>
            <button
              type="button"
              class="px-7px py-2px rounded-4px border border-solid text-11px cursor-pointer"
              :class="
                contactsStore.isUserBlocked(contact.user.id)
                  ? 'border-#0f766e bg-#ffffff text-#0f766e'
                  : 'border-#d1d5db bg-#ffffff text-#4b5563'
              "
              :data-testid="`v2-contact-block-${contact.user.id}`"
              @click="toggleBlock(contact.user.id)">
              {{ contactsStore.isUserBlocked(contact.user.id) ? '取消拉黑' : '拉黑' }}
            </button>
          </div>
        </li>
      </ul>
    </div>

    <!-- 黑名单管理 -->
    <div
      class="border border-solid border-#e5e7eb rounded-10px p-10px flex flex-col gap-8px"
      data-testid="v2-blocks-section">
      <div class="flex items-center justify-between">
        <h3 class="text-13px font-600 m-0 text-#111827">黑名单（{{ contactsStore.blockedUserIds.length }}）</h3>
        <button
          type="button"
          class="px-8px py-3px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-12px cursor-pointer"
          data-testid="v2-blocks-refresh"
          aria-label="刷新黑名单"
          @click="contactsStore.syncBlocks()">
          刷新
        </button>
      </div>

      <div v-if="contactsStore.blockedUserIds.length === 0" class="text-12px text-#6b7280">黑名单为空</div>
      <ul v-else class="m-0 p-0 list-none flex flex-col gap-6px" data-testid="v2-blocks-list">
        <li
          v-for="uid in contactsStore.blockedUserIds"
          :key="uid"
          class="flex items-center justify-between gap-8px p-6px rounded-6px bg-#f9fafb"
          :data-testid="`v2-blocked-user-${uid}`">
          <span class="text-12px text-#111827 truncate">{{ resolveActorLabel(uid) }}</span>
          <button
            type="button"
            class="px-8px py-3px rounded-4px border border-solid border-#0f766e bg-#ffffff text-#0f766e text-11px cursor-pointer shrink-0"
            :data-testid="`v2-unblock-${uid}`"
            aria-label="解除拉黑"
            @click="unblockUser(uid)">
            解除拉黑
          </button>
        </li>
      </ul>
    </div>
  </section>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue'
import { copyTextToClipboard } from '@/core/clipboard'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2ContactsStore } from '@/core/stores/contacts'
import { useV2SessionStore } from '@/core/stores/session'
import { type ContactRequestDecision, isAiclawAccount, type RoomInviteDecision } from '@/core/types'

defineEmits<(e: 'start-direct', peerUserId: string) => void>()

const sessionStore = useV2SessionStore()
const chatStore = useV2ChatStore()
const contactsStore = useV2ContactsStore()
const searchQuery = ref('')
const greeting = ref('')
const feedback = ref<string | null>(null)
const feedbackKind = ref<'info' | 'error'>('info')
const remarkDrafts = ref<Record<string, string>>({})
const savingRemarkByUserId = ref<Record<string, boolean>>({})
const remarkFeedbackByUserId = ref<Record<string, { kind: 'success' | 'error'; message: string }>>({})

watch(
  feedback,
  (val) => {
    if (!val) {
      feedbackKind.value = 'info'
    }
  },
  { flush: 'sync' }
)

watch(
  () => sessionStore.sessionEpoch,
  () => {
    searchQuery.value = ''
    greeting.value = ''
    feedback.value = null
    feedbackKind.value = 'info'
    remarkDrafts.value = {}
    savingRemarkByUserId.value = {}
    remarkFeedbackByUserId.value = {}
  }
)

const resolveActorLabel = (actorId: string): string => {
  const user = contactsStore.usersById[actorId]
  if (!user) return actorId
  return isAiclawAccount(user) ? `${user.displayName} (${user.id})` : `${user.displayName} (@${user.username})`
}

const copyAccountId = async (accountId: string) => {
  feedback.value = null
  const copied = await copyTextToClipboard(accountId)
  feedback.value = copied ? `账号 ID（${accountId}）已复制` : '复制失败，请手动选中复制'
}

const findDirectRoom = (peerUserId: string) => chatStore.findDirectRoomByPeer(peerUserId)

const runSearch = async () => {
  feedback.value = null
  try {
    await contactsStore.searchUsers(searchQuery.value)
  } catch (error) {
    feedback.value = error instanceof Error ? error.message : String(error)
  }
}

const sendRequest = async (targetUserId: string) => {
  feedback.value = null
  try {
    const res = await contactsStore.sendFriendRequest(targetUserId, greeting.value)
    feedback.value = res.autoAccepted ? '已直接添加为联系人（aiclaw 自动通过）' : '好友申请已发送'
    greeting.value = ''
  } catch (error) {
    feedback.value = error instanceof Error ? error.message : String(error)
  }
}

const decide = async (requestId: string, decision: ContactRequestDecision) => {
  feedback.value = null
  try {
    await contactsStore.decideFriendRequest(requestId, decision)
    feedback.value = decision === 'accept' ? '已同意好友申请' : '已拒绝好友申请'
  } catch (error) {
    feedback.value = error instanceof Error ? error.message : String(error)
  }
}

const decideInvite = async (inviteId: string, decision: RoomInviteDecision) => {
  feedback.value = null
  try {
    await contactsStore.decideRoomInvite(inviteId, decision)
    feedback.value = decision === 'accept' ? '已同意群聊邀请' : '已拒绝群聊邀请'
  } catch (error) {
    feedback.value = error instanceof Error ? error.message : String(error)
  }
}

const markSeen = async (notificationId: string) => {
  feedback.value = null
  try {
    await contactsStore.markNotificationSeen(notificationId)
  } catch (error) {
    feedback.value = error instanceof Error ? error.message : String(error)
  }
}

const onRemarkInput = (peerUserId: string, val: string) => {
  remarkDrafts.value = {
    ...remarkDrafts.value,
    [peerUserId]: val
  }
}

const saveRemark = async (peerUserId: string) => {
  if (savingRemarkByUserId.value[peerUserId]) return
  feedback.value = null
  feedbackKind.value = 'info'
  savingRemarkByUserId.value = {
    ...savingRemarkByUserId.value,
    [peerUserId]: true
  }
  const clearedFeedback = { ...remarkFeedbackByUserId.value }
  delete clearedFeedback[peerUserId]
  remarkFeedbackByUserId.value = clearedFeedback

  const draft = remarkDrafts.value[peerUserId] ?? contactsStore.contactByUserId[peerUserId]?.remark ?? ''
  try {
    await contactsStore.updateRemark(peerUserId, draft)
    const msg = draft.trim() ? '备注已更新' : '备注已清空'
    remarkFeedbackByUserId.value = {
      ...remarkFeedbackByUserId.value,
      [peerUserId]: { kind: 'success', message: msg }
    }
    feedback.value = msg
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    remarkFeedbackByUserId.value = {
      ...remarkFeedbackByUserId.value,
      [peerUserId]: { kind: 'error', message: msg }
    }
    feedbackKind.value = 'error'
    feedback.value = msg
  } finally {
    const nextSaving = { ...savingRemarkByUserId.value }
    delete nextSaving[peerUserId]
    savingRemarkByUserId.value = nextSaving
  }
}

const removeContact = async (peerUserId: string) => {
  feedback.value = null
  try {
    await contactsStore.deleteContact(peerUserId)
    feedback.value = '已删除好友'
  } catch (error) {
    feedback.value = error instanceof Error ? error.message : String(error)
  }
}

const toggleDirectPin = async (peerUserId: string) => {
  const room = findDirectRoom(peerUserId)
  if (!room) return
  feedback.value = null
  try {
    await chatStore.updateRoomPreferences(room.roomId, { pinned: !room.pinned })
  } catch (error) {
    feedback.value = error instanceof Error ? error.message : String(error)
  }
}

const toggleDirectMute = async (peerUserId: string) => {
  const room = findDirectRoom(peerUserId)
  if (!room) return
  feedback.value = null
  try {
    await chatStore.updateRoomPreferences(room.roomId, { muted: !room.muted })
  } catch (error) {
    feedback.value = error instanceof Error ? error.message : String(error)
  }
}

const toggleBlock = async (userId: string) => {
  feedback.value = null
  const next = !contactsStore.isUserBlocked(userId)
  try {
    await contactsStore.setBlocked(userId, next)
    feedback.value = next ? '已拉黑该用户' : '已取消拉黑'
  } catch (error) {
    feedback.value = error instanceof Error ? error.message : String(error)
  }
}

const unblockUser = async (userId: string) => {
  feedback.value = null
  try {
    await contactsStore.setBlocked(userId, false)
    feedback.value = '已解除拉黑'
  } catch (error) {
    feedback.value = error instanceof Error ? error.message : String(error)
  }
}
</script>
