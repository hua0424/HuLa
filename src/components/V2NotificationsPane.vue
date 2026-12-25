<template>
  <section
    class="v2-scroll flex flex-col h-full overflow-y-auto bg-v2-canvas box-border"
    :class="desktopLayout ? 'p-24px' : 'p-14px'"
    data-testid="v2-notifications-pane">
    <div :class="desktopLayout ? 'w-full max-w-760px mx-auto flex flex-col gap-14px' : 'flex flex-col gap-12px'">
      <header class="flex items-center justify-between border-b border-solid border-v2-border pb-12px">
        <div class="flex items-center gap-10px">
          <div
            class="w-34px h-34px rounded-8px bg-v2-ai-bg border border-solid border-v2-ai-border text-v2-accent flex items-center justify-center shrink-0">
            <Bell :size="17" />
          </div>
          <div>
            <h2 class="text-15px font-600 m-0 text-v2-ink">系统通知</h2>
            <p class="text-12px text-v2-muted m-0 mt-2px">
              共 {{ contactsStore.notifications.length }} 条 · 未处理/未读
              {{ contactsStore.unreadNotificationCount }} 条
            </p>
          </div>
        </div>
        <button
          type="button"
          class="inline-flex items-center gap-5px px-10px py-6px rounded-8px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-muted hover:text-v2-ink cursor-pointer disabled:opacity-50"
          data-testid="v2-notifications-center-refresh"
          aria-label="刷新系统通知"
          :disabled="contactsStore.loadingNotifications"
          @click="handleRefresh">
          <RefreshCw :size="12" />
          <span>{{ contactsStore.loadingNotifications ? '同步中...' : '刷新' }}</span>
        </button>
      </header>

      <div
        v-if="feedback"
        class="px-12px py-9px rounded-8px bg-v2-ai-bg border border-solid border-v2-ai-border text-v2-ai-ink text-12px"
        data-testid="v2-notifications-feedback">
        {{ feedback }}
      </div>

      <div
        v-if="contactsStore.notifications.length === 0"
        class="py-48px flex flex-col items-center justify-center gap-8px text-13px text-v2-muted">
        <Bell :size="24" class="text-v2-muted/60" />
        <span>暂无系统通知</span>
      </div>

      <ul v-else class="m-0 p-0 list-none flex flex-col gap-10px" data-testid="v2-notifications-center-list">
        <li
          v-for="entry in formattedNotifications"
          :key="entry.item.notificationId"
          class="p-12px rounded-10px border border-solid flex flex-col gap-8px"
          :class="entry.item.seenAt === null ? 'border-v2-ai-border bg-v2-ai-bg/60' : 'border-v2-border bg-v2-sidebar'"
          :data-testid="`v2-notif-center-item-${entry.item.notificationId}`">
          <div class="flex items-center justify-between gap-8px text-13px">
            <div class="flex items-center gap-6px min-w-0 flex-wrap">
              <span
                v-if="entry.card.isBotApproval"
                class="px-5px py-1px rounded-4px bg-v2-active text-v2-ai-ink font-v2-mono text-10px font-600 shrink-0"
                :data-testid="`v2-notif-bot-badge-${entry.item.notificationId}`">
                {{ entry.card.kindLabel }}
              </span>
              <span class="font-600 text-v2-ink truncate" :data-testid="`v2-notif-title-${entry.item.notificationId}`">
                {{ entry.card.title }}
              </span>
            </div>
            <span
              class="px-7px py-2px rounded-full text-11px font-600 shrink-0"
              :class="statusBadgeClass(entry.item.status)"
              :data-testid="`v2-notif-status-${entry.item.notificationId}`">
              {{ entry.card.statusLabel }}
            </span>
          </div>

          <div
            v-if="entry.card.greeting"
            class="text-12px text-v2-ink/90 break-words"
            :data-testid="`v2-notif-greeting-${entry.item.notificationId}`">
            附言：{{ entry.card.greeting }}
          </div>

          <div class="text-11px text-v2-muted flex flex-wrap gap-x-10px gap-y-2px font-v2-mono">
            <span v-if="entry.card.targetBotId">目标 Bot: {{ entry.card.targetBotLabel }}</span>
            <span v-if="entry.card.roomName">群聊: {{ entry.card.roomName }}</span>
            <span v-if="entry.item.roomId">群 ID: {{ entry.item.roomId }}</span>
            <span>{{ entry.item.seenAt ? '已查看' : '未读' }}</span>
            <span>v{{ entry.item.version }}</span>
          </div>

          <div class="flex flex-wrap gap-6px mt-2px">
            <button
              v-if="entry.item.seenAt === null"
              type="button"
              class="px-9px py-5px rounded-8px border border-solid border-v2-border bg-v2-canvas text-11px text-v2-muted hover:text-v2-ink cursor-pointer"
              :data-testid="`v2-notif-center-seen-${entry.item.notificationId}`"
              aria-label="标记通知已读"
              @click="handleMarkSeen(entry.item.notificationId)">
              标为已读
            </button>

            <template v-if="entry.item.kind === 'CONTACT_REQUEST' && entry.item.status === 'PENDING'">
              <button
                type="button"
                class="px-11px py-5px rounded-8px bg-v2-accent hover:bg-v2-accent-hover text-white border-0 text-12px font-500 cursor-pointer"
                :data-testid="`v2-notif-contact-accept-${entry.item.subjectId}`"
                aria-label="同意好友申请"
                @click="handleDecideContact(entry.item.subjectId, 'accept')">
                {{ entry.card.acceptLabel }}
              </button>
              <button
                type="button"
                class="px-10px py-5px rounded-8px border border-solid border-#fecaca bg-v2-canvas text-v2-danger hover:bg-#fef2f2 text-12px cursor-pointer"
                :data-testid="`v2-notif-contact-decline-${entry.item.subjectId}`"
                aria-label="拒绝好友申请"
                @click="handleDecideContact(entry.item.subjectId, 'decline')">
                {{ entry.card.declineLabel }}
              </button>
            </template>

            <template v-else-if="entry.item.kind === 'ROOM_INVITE' && entry.item.status === 'PENDING'">
              <button
                type="button"
                class="px-11px py-5px rounded-8px bg-v2-accent hover:bg-v2-accent-hover text-white border-0 text-12px font-500 cursor-pointer"
                :data-testid="`v2-notif-invite-accept-${entry.item.subjectId}`"
                aria-label="同意群聊邀请"
                @click="handleDecideInvite(entry.item.subjectId, 'accept')">
                {{ entry.card.acceptLabel }}
              </button>
              <button
                type="button"
                class="px-10px py-5px rounded-8px border border-solid border-#fecaca bg-v2-canvas text-v2-danger hover:bg-#fef2f2 text-12px cursor-pointer"
                :data-testid="`v2-notif-invite-decline-${entry.item.subjectId}`"
                aria-label="拒绝群聊邀请"
                @click="handleDecideInvite(entry.item.subjectId, 'decline')">
                {{ entry.card.declineLabel }}
              </button>
            </template>
          </div>
        </li>
      </ul>

      <button
        v-if="contactsStore.notificationsHasMore"
        type="button"
        class="self-center px-12px py-6px rounded-8px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-accent hover:border-v2-accent cursor-pointer"
        data-testid="v2-notif-center-load-more"
        aria-label="加载更多系统通知"
        :disabled="contactsStore.loadingNotifications"
        @click="handleLoadMore">
        {{ contactsStore.loadingNotifications ? '加载中...' : '加载更多通知' }}
      </button>
    </div>
  </section>
</template>

<script setup lang="ts">
import { Bell, RefreshCw } from 'lucide-vue-next'
import { computed, ref, watch } from 'vue'
import { formatNotificationActionError, formatNotificationCard } from '@/core/notificationFormat'
import { useV2ContactsStore } from '@/core/stores/contacts'
import { useV2SessionStore } from '@/core/stores/session'
import type { ContactRequestDecision, RoomInviteDecision } from '@/core/types'

defineProps<{
  desktopLayout?: boolean
}>()

const sessionStore = useV2SessionStore()
const contactsStore = useV2ContactsStore()
const feedback = ref<string | null>(null)

const formattedNotifications = computed(() =>
  contactsStore.notifications.map((item) => ({
    item,
    card: formatNotificationCard(item, contactsStore.usersById)
  }))
)

watch(
  () => sessionStore.sessionEpoch,
  () => {
    feedback.value = null
  }
)

const statusBadgeClass = (status: string): string => {
  if (status === 'PENDING') return 'bg-v2-warn-bg text-v2-warn border border-solid border-v2-warn-border'
  if (status === 'ACCEPTED') return 'bg-#ecfdf5 text-#047857'
  if (status === 'DECLINED') return 'bg-#fef2f2 text-v2-danger'
  return 'bg-v2-rail text-v2-muted'
}

const handleRefresh = async () => {
  feedback.value = null
  try {
    await contactsStore.refreshNotifications()
  } catch (error) {
    feedback.value = formatNotificationActionError(error)
  }
}

const handleLoadMore = async () => {
  feedback.value = null
  try {
    await contactsStore.loadMoreNotifications()
  } catch (error) {
    feedback.value = formatNotificationActionError(error)
  }
}

const handleMarkSeen = async (notificationId: string) => {
  feedback.value = null
  try {
    await contactsStore.markNotificationSeen(notificationId)
  } catch (error) {
    feedback.value = formatNotificationActionError(error)
  }
}

const handleDecideContact = async (requestId: string, decision: ContactRequestDecision) => {
  feedback.value = null
  try {
    await contactsStore.decideFriendRequest(requestId, decision)
    feedback.value = decision === 'accept' ? '已同意好友申请' : '已拒绝好友申请'
  } catch (error) {
    feedback.value = formatNotificationActionError(error)
  }
}

const handleDecideInvite = async (inviteId: string, decision: RoomInviteDecision) => {
  feedback.value = null
  try {
    const matched = contactsStore.notifications.find(
      (item) => item.kind === 'ROOM_INVITE' && item.subjectId === inviteId
    )
    const isBotApproval = Boolean(matched?.payload?.targetBotId?.trim())
    await contactsStore.decideRoomInvite(inviteId, decision)
    feedback.value =
      decision === 'accept' ? (isBotApproval ? '已同意 Bot 加入群聊' : '已同意群聊邀请并加入群聊') : '已拒绝群聊邀请'
  } catch (error) {
    feedback.value = formatNotificationActionError(error)
  }
}
</script>
