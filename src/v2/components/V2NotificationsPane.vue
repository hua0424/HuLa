<template>
  <section
    class="flex flex-col h-full overflow-y-auto bg-#ffffff p-12px gap-12px box-border"
    data-testid="v2-notifications-pane">
    <header class="flex items-center justify-between border-b border-solid border-#e5e7eb pb-8px">
      <div>
        <h2 class="text-14px font-600 m-0 text-#111827">系统通知</h2>
        <p class="text-11px text-#6b7280 m-0 mt-2px">
          共 {{ contactsStore.notifications.length }} 条 · 未处理/未读 {{ contactsStore.unreadNotificationCount }} 条
        </p>
      </div>
      <button
        type="button"
        class="px-10px py-4px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-12px text-#374151 cursor-pointer"
        data-testid="v2-notifications-center-refresh"
        aria-label="刷新系统通知"
        :disabled="contactsStore.loadingNotifications"
        @click="handleRefresh">
        {{ contactsStore.loadingNotifications ? '同步中...' : '刷新' }}
      </button>
    </header>

    <div
      v-if="feedback"
      class="px-10px py-8px rounded-8px bg-#eff6ff text-#1d4ed8 text-12px"
      data-testid="v2-notifications-feedback">
      {{ feedback }}
    </div>

    <div
      v-if="contactsStore.notifications.length === 0"
      class="flex-1 flex items-center justify-center text-13px text-#6b7280">
      暂无系统通知
    </div>

    <ul v-else class="m-0 p-0 list-none flex flex-col gap-8px" data-testid="v2-notifications-center-list">
      <li
        v-for="item in contactsStore.notifications"
        :key="item.notificationId"
        class="p-10px rounded-8px border border-solid flex flex-col gap-6px"
        :class="item.seenAt === null ? 'border-#93c5fd bg-#eff6ff/50' : 'border-#e5e7eb bg-#f9fafb'"
        :data-testid="`v2-notif-center-item-${item.notificationId}`">
        <div class="flex items-center justify-between gap-8px text-12px">
          <span class="font-600 text-#111827 truncate">
            {{ kindLabel(item.kind) }} · {{ resolveActorLabel(item.actorId) }}
          </span>
          <span
            class="px-6px py-1px rounded-full text-10px font-600 shrink-0"
            :class="statusBadgeClass(item.status)"
            :data-testid="`v2-notif-status-${item.notificationId}`">
            {{ statusLabel(item.status) }}
          </span>
        </div>

        <div class="text-11px text-#4b5563 flex flex-wrap gap-x-10px gap-y-2px">
          <span v-if="item.roomId">群 ID: {{ item.roomId }}</span>
          <span>{{ item.seenAt ? '已查看' : '未读' }}</span>
          <span>v{{ item.version }}</span>
        </div>

        <div class="flex flex-wrap gap-6px mt-2px">
          <button
            v-if="item.seenAt === null"
            type="button"
            class="px-8px py-3px rounded-4px border border-solid border-#d1d5db bg-#ffffff text-11px text-#374151 cursor-pointer"
            :data-testid="`v2-notif-center-seen-${item.notificationId}`"
            aria-label="标记通知已读"
            @click="handleMarkSeen(item.notificationId)">
            标为已读
          </button>

          <template v-if="item.kind === 'CONTACT_REQUEST' && item.status === 'PENDING'">
            <button
              type="button"
              class="px-8px py-3px rounded-4px bg-#15803d text-#ffffff border-0 text-11px cursor-pointer"
              :data-testid="`v2-notif-contact-accept-${item.subjectId}`"
              aria-label="同意好友申请"
              @click="handleDecideContact(item.subjectId, 'accept')">
              同意好友
            </button>
            <button
              type="button"
              class="px-8px py-3px rounded-4px bg-#b91c1c text-#ffffff border-0 text-11px cursor-pointer"
              :data-testid="`v2-notif-contact-decline-${item.subjectId}`"
              aria-label="拒绝好友申请"
              @click="handleDecideContact(item.subjectId, 'decline')">
              拒绝
            </button>
          </template>

          <template v-else-if="item.kind === 'ROOM_INVITE' && item.status === 'PENDING'">
            <button
              type="button"
              class="px-8px py-3px rounded-4px bg-#2563eb text-#ffffff border-0 text-11px cursor-pointer"
              :data-testid="`v2-notif-invite-accept-${item.subjectId}`"
              aria-label="同意群聊邀请"
              @click="handleDecideInvite(item.subjectId, 'accept')">
              同意入群
            </button>
            <button
              type="button"
              class="px-8px py-3px rounded-4px bg-#b91c1c text-#ffffff border-0 text-11px cursor-pointer"
              :data-testid="`v2-notif-invite-decline-${item.subjectId}`"
              aria-label="拒绝群聊邀请"
              @click="handleDecideInvite(item.subjectId, 'decline')">
              拒绝邀请
            </button>
          </template>
        </div>
      </li>
    </ul>

    <button
      v-if="contactsStore.notificationsHasMore"
      type="button"
      class="self-center px-12px py-5px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-12px text-#2563eb cursor-pointer"
      data-testid="v2-notif-center-load-more"
      aria-label="加载更多系统通知"
      :disabled="contactsStore.loadingNotifications"
      @click="handleLoadMore">
      {{ contactsStore.loadingNotifications ? '加载中...' : '加载更多通知' }}
    </button>
  </section>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue'
import { useV2ContactsStore } from '@/v2/core/stores/contacts'
import { useV2SessionStore } from '@/v2/core/stores/session'
import type { ContactRequestDecision, RoomInviteDecision } from '@/v2/core/types'
import { V2HttpError } from '@/v2/platform/contracts/http'

const sessionStore = useV2SessionStore()
const contactsStore = useV2ContactsStore()
const feedback = ref<string | null>(null)

watch(
  () => sessionStore.sessionEpoch,
  () => {
    feedback.value = null
  }
)

const resolveActorLabel = (actorId: string): string => {
  const user = contactsStore.usersById[actorId]
  return user ? `${user.displayName} (@${user.username})` : actorId
}

const kindLabel = (kind: string): string => {
  if (kind === 'CONTACT_REQUEST') return '好友申请'
  if (kind === 'ROOM_INVITE') return '群聊邀请'
  return kind
}

const statusLabel = (status: string): string => {
  if (status === 'PENDING') return '待处理'
  if (status === 'ACCEPTED') return '已同意'
  if (status === 'DECLINED') return '已拒绝'
  if (status === 'EXPIRED') return '已失效'
  return status
}

const statusBadgeClass = (status: string): string => {
  if (status === 'PENDING') return 'bg-#fef3c7 text-#92400e'
  if (status === 'ACCEPTED') return 'bg-#dcfce7 text-#166534'
  if (status === 'DECLINED') return 'bg-#fee2e2 text-#991b1b'
  return 'bg-#e5e7eb text-#4b5563'
}

const formatDecisionError = (error: unknown): string => {
  if (error instanceof V2HttpError) {
    if (error.code === 'INVITE_ALREADY_DECIDED') return '该邀请已在其他设备处理，通知状态已同步'
    if (error.code === 'INVITE_EXPIRED') return '该邀请已失效（邀请人已退群或存在屏蔽关系）'
    if (error.code === 'INVITE_NOT_FOUND') return '该邀请记录不存在或已过期清理'
    return `${error.code}: ${error.message}`
  }
  return error instanceof Error ? error.message : String(error)
}

const handleRefresh = async () => {
  feedback.value = null
  try {
    await contactsStore.refreshNotifications()
  } catch (error) {
    feedback.value = formatDecisionError(error)
  }
}

const handleLoadMore = async () => {
  feedback.value = null
  try {
    await contactsStore.loadMoreNotifications()
  } catch (error) {
    feedback.value = formatDecisionError(error)
  }
}

const handleMarkSeen = async (notificationId: string) => {
  feedback.value = null
  try {
    await contactsStore.markNotificationSeen(notificationId)
  } catch (error) {
    feedback.value = formatDecisionError(error)
  }
}

const handleDecideContact = async (requestId: string, decision: ContactRequestDecision) => {
  feedback.value = null
  try {
    await contactsStore.decideFriendRequest(requestId, decision)
    feedback.value = decision === 'accept' ? '已同意好友申请' : '已拒绝好友申请'
  } catch (error) {
    feedback.value = formatDecisionError(error)
  }
}

const handleDecideInvite = async (inviteId: string, decision: RoomInviteDecision) => {
  feedback.value = null
  try {
    await contactsStore.decideRoomInvite(inviteId, decision)
    feedback.value = decision === 'accept' ? '已同意群聊邀请并加入群聊' : '已拒绝群聊邀请'
  } catch (error) {
    feedback.value = formatDecisionError(error)
  }
}
</script>
