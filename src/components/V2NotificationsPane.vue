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
              共 {{ contactsStore.notifications.length }} 条 · 未处理/未读 {{ contactsStore.unreadNotificationCount }} 条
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
          v-for="item in contactsStore.notifications"
          :key="item.notificationId"
          class="p-12px rounded-10px border border-solid flex flex-col gap-8px"
          :class="
            item.seenAt === null ? 'border-v2-ai-border bg-v2-ai-bg/60' : 'border-v2-border bg-v2-sidebar'
          "
          :data-testid="`v2-notif-center-item-${item.notificationId}`">
          <div class="flex items-center justify-between gap-8px text-13px">
            <span class="font-600 text-v2-ink truncate">
              {{ kindLabel(item.kind) }} · {{ resolveActorLabel(item.actorId) }}
            </span>
            <span
              class="px-7px py-2px rounded-full text-11px font-600 shrink-0"
              :class="statusBadgeClass(item.status)"
              :data-testid="`v2-notif-status-${item.notificationId}`">
              {{ statusLabel(item.status) }}
            </span>
          </div>

          <div class="text-11px text-v2-muted flex flex-wrap gap-x-10px gap-y-2px font-v2-mono">
            <span v-if="item.roomId">群 ID: {{ item.roomId }}</span>
            <span>{{ item.seenAt ? '已查看' : '未读' }}</span>
            <span>v{{ item.version }}</span>
          </div>

          <div class="flex flex-wrap gap-6px mt-2px">
            <button
              v-if="item.seenAt === null"
              type="button"
              class="px-9px py-5px rounded-8px border border-solid border-v2-border bg-v2-canvas text-11px text-v2-muted hover:text-v2-ink cursor-pointer"
              :data-testid="`v2-notif-center-seen-${item.notificationId}`"
              aria-label="标记通知已读"
              @click="handleMarkSeen(item.notificationId)">
              标为已读
            </button>

            <template v-if="item.kind === 'CONTACT_REQUEST' && item.status === 'PENDING'">
              <button
                type="button"
                class="px-11px py-5px rounded-8px bg-v2-accent hover:bg-v2-accent-hover text-white border-0 text-12px font-500 cursor-pointer"
                :data-testid="`v2-notif-contact-accept-${item.subjectId}`"
                aria-label="同意好友申请"
                @click="handleDecideContact(item.subjectId, 'accept')">
                同意好友
              </button>
              <button
                type="button"
                class="px-10px py-5px rounded-8px border border-solid border-#fecaca bg-v2-canvas text-v2-danger hover:bg-#fef2f2 text-12px cursor-pointer"
                :data-testid="`v2-notif-contact-decline-${item.subjectId}`"
                aria-label="拒绝好友申请"
                @click="handleDecideContact(item.subjectId, 'decline')">
                拒绝
              </button>
            </template>

            <template v-else-if="item.kind === 'ROOM_INVITE' && item.status === 'PENDING'">
              <button
                type="button"
                class="px-11px py-5px rounded-8px bg-v2-accent hover:bg-v2-accent-hover text-white border-0 text-12px font-500 cursor-pointer"
                :data-testid="`v2-notif-invite-accept-${item.subjectId}`"
                aria-label="同意群聊邀请"
                @click="handleDecideInvite(item.subjectId, 'accept')">
                同意入群
              </button>
              <button
                type="button"
                class="px-10px py-5px rounded-8px border border-solid border-#fecaca bg-v2-canvas text-v2-danger hover:bg-#fef2f2 text-12px cursor-pointer"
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
import { ref, watch } from 'vue'
import { useV2ContactsStore } from '@/core/stores/contacts'
import { useV2SessionStore } from '@/core/stores/session'
import type { ContactRequestDecision, RoomInviteDecision } from '@/core/types'
import { V2HttpError } from '@/platform/contracts/http'

defineProps<{
  desktopLayout?: boolean
}>()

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
  if (status === 'PENDING') return 'bg-v2-warn-bg text-v2-warn border border-solid border-v2-warn-border'
  if (status === 'ACCEPTED') return 'bg-#ecfdf5 text-#047857'
  if (status === 'DECLINED') return 'bg-#fef2f2 text-v2-danger'
  return 'bg-v2-rail text-v2-muted'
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
