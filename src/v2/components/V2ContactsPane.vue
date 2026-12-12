<template>
  <section
    class="flex flex-col h-full overflow-y-auto bg-#ffffff p-12px gap-14px box-border"
    data-testid="v2-contacts-pane">
    <div
      v-if="feedback"
      class="px-10px py-8px rounded-8px bg-#eff6ff text-#1d4ed8 text-12px"
      data-testid="v2-contacts-feedback">
      {{ feedback }}
    </div>

    <!-- 用户搜索与加好友 -->
    <div class="border border-solid border-#e5e7eb rounded-10px p-10px flex flex-col gap-8px">
      <h3 class="text-13px font-600 m-0 text-#111827">搜索用户并添加好友</h3>
      <div class="flex gap-6px">
        <input
          v-model="searchQuery"
          type="text"
          class="flex-1 rounded-6px border border-solid border-#d1d5db px-8px py-6px text-13px"
          placeholder="输入用户名或昵称"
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
          class="flex items-center justify-between gap-8px p-8px rounded-6px bg-#f9fafb">
          <div class="min-w-0">
            <div class="text-13px font-600 text-#111827 truncate">{{ user.displayName }}</div>
            <div class="text-11px text-#6b7280 truncate">@{{ user.username }}</div>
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

    <!-- 系统与好友通知（不透明游标分页） -->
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

    <!-- 联系人列表 -->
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
            <div class="min-w-0">
              <div class="text-13px font-600 text-#111827 truncate">
                {{ contact.remark || contact.user.displayName }}
              </div>
              <div class="text-11px text-#6b7280 truncate">
                {{ contact.user.displayName }} (@{{ contact.user.username }})
              </div>
            </div>
            <div class="flex gap-6px shrink-0">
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
              class="flex-1 rounded-6px border border-solid border-#d1d5db px-8px py-4px text-12px"
              placeholder="单向好友备注（留空保存即清空）"
              :data-testid="`v2-contact-remark-input-${contact.user.id}`"
              aria-label="编辑好友备注"
              @input="onRemarkInput(contact.user.id, ($event.target as HTMLInputElement).value)" />
            <button
              type="button"
              class="px-8px py-4px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-11px cursor-pointer"
              :data-testid="`v2-contact-remark-save-${contact.user.id}`"
              aria-label="保存好友备注"
              @click="saveRemark(contact.user.id)">
              保存备注
            </button>
          </div>
        </li>
      </ul>
    </div>
  </section>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue'
import { useV2ContactsStore } from '@/v2/core/stores/contacts'
import { useV2SessionStore } from '@/v2/core/stores/session'
import type { ContactRequestDecision } from '@/v2/core/types'

defineEmits<(e: 'start-direct', peerUserId: string) => void>()

const sessionStore = useV2SessionStore()
const contactsStore = useV2ContactsStore()
const searchQuery = ref('')
const greeting = ref('')
const feedback = ref<string | null>(null)
const remarkDrafts = ref<Record<string, string>>({})

watch(
  () => sessionStore.sessionEpoch,
  () => {
    searchQuery.value = ''
    greeting.value = ''
    feedback.value = null
    remarkDrafts.value = {}
  }
)

const resolveActorLabel = (actorId: string): string => {
  const user = contactsStore.usersById[actorId]
  return user ? `${user.displayName} (@${user.username})` : actorId
}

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
    await contactsStore.sendFriendRequest(targetUserId, greeting.value)
    feedback.value = '好友申请已发送'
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
  feedback.value = null
  const draft = remarkDrafts.value[peerUserId] ?? contactsStore.contactByUserId[peerUserId]?.remark ?? ''
  try {
    await contactsStore.updateRemark(peerUserId, draft)
    feedback.value = draft.trim() ? '备注已更新' : '备注已清空'
  } catch (error) {
    feedback.value = error instanceof Error ? error.message : String(error)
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
</script>
