<template>
  <div
    v-if="open"
    class="fixed inset-0 z-50 bg-[rgba(15,23,42,0.35)] flex items-center justify-center p-16px box-border"
    role="dialog"
    aria-modal="true"
    aria-label="新建话题"
    data-testid="v2-topic-create-modal"
    @click.self="closeModal">
    <div
      class="w-full max-w-440px max-h-[88dvh] rounded-12px bg-v2-canvas border border-solid border-v2-border shadow-[0_12px_32px_rgba(15,23,42,0.14)] flex flex-col overflow-hidden box-border">
      <header class="px-16px py-12px border-b border-solid border-v2-border flex items-center justify-between shrink-0">
        <div class="min-w-0">
          <h3 class="text-15px font-600 text-v2-ink m-0">新建话题</h3>
          <p class="text-11px text-v2-muted m-0 mt-2px truncate">
            所属{{ parentRoom.roomType === 'GROUP' ? '群聊' : '私聊' }}：{{ parentRoom.displayName }}
          </p>
        </div>
        <button
          type="button"
          class="w-28px h-28px rounded-8px border-0 bg-transparent text-v2-muted hover:bg-v2-sidebar hover:text-v2-ink flex items-center justify-center cursor-pointer"
          data-testid="v2-topic-create-close"
          aria-label="关闭新建话题弹窗"
          :disabled="submitting"
          @click="closeModal">
          <X :size="16" />
        </button>
      </header>

      <div class="v2-scroll flex-1 overflow-y-auto p-16px flex flex-col gap-14px">
        <div class="flex flex-col gap-6px">
          <label class="text-12px font-600 text-v2-ink" for="v2-topic-create-name-input">话题名称（必填）</label>
          <input
            id="v2-topic-create-name-input"
            ref="nameInputRef"
            v-model="topicName"
            type="text"
            maxlength="64"
            class="v2-search-input w-full rounded-8px border border-solid border-v2-border bg-v2-canvas px-10px py-8px text-13px text-v2-ink outline-none box-border"
            placeholder="例如：接口联调方案、版本发布清单"
            data-testid="v2-topic-create-name"
            aria-label="话题名称"
            :disabled="submitting"
            @keydown.enter.prevent="submit" />
        </div>

        <!-- 群聊：勾选父群活跃成员/启用态 Bot（默认锁定创建人） -->
        <div v-if="parentRoom.roomType === 'GROUP'" class="flex flex-col gap-8px">
          <div class="flex items-center justify-between">
            <span class="text-12px font-600 text-v2-ink">初始成员（父群成员与启用态 Bot）</span>
            <span class="text-11px text-v2-muted">已选 {{ selectedMemberIds.length }} 人</span>
          </div>

          <div
            v-if="selectableGroupMembers.length === 0"
            class="px-10px py-8px rounded-8px bg-v2-sidebar text-12px text-v2-muted">
            正在加载父群成员或仅包含当前创建人
          </div>
          <ul
            v-else
            class="m-0 p-0 list-none flex flex-col gap-4px max-h-180px overflow-y-auto v2-scroll pr-2px"
            data-testid="v2-topic-create-members-list">
            <li
              v-for="member in selectableGroupMembers"
              :key="member.userId"
              class="flex items-center gap-8px px-8px py-6px rounded-8px border border-solid border-v2-border/80 bg-v2-sidebar/50">
              <input
                :id="`v2-topic-member-${member.userId}`"
                type="checkbox"
                class="cursor-pointer accent-v2-accent"
                :checked="isMemberSelected(member.userId)"
                :disabled="submitting || member.userId === currentUserId"
                :data-testid="`v2-topic-create-member-${member.userId}`"
                @change="toggleMember(member.userId)" />
              <label
                :for="`v2-topic-member-${member.userId}`"
                class="flex-1 min-w-0 flex items-center gap-6px text-12px text-v2-ink cursor-pointer">
                <span class="truncate font-500">
                  {{ resolveRoomDisplayName(member.nicknameInRoom, member.user.displayName) }}
                </span>
                <span
                  v-if="member.userId === currentUserId"
                  class="px-5px py-1px rounded-4px bg-v2-rail text-v2-muted text-10px shrink-0">
                  创建人
                </span>
                <span
                  v-if="isBotAccount(member.user)"
                  class="px-5px py-1px rounded-4px bg-v2-active text-v2-ai-ink font-v2-mono text-10px font-600 shrink-0">
                  Bot
                </span>
              </label>
            </li>
          </ul>
        </div>

        <!-- 本人已启用 Bot 可选自定义工作目录（私聊对端或群聊已选成员中的本人 Bot） -->
        <div
          v-if="selectedOwnedBots.length > 0"
          class="flex flex-col gap-10px p-12px rounded-10px bg-v2-ai-bg border border-solid border-v2-ai-border"
          data-testid="v2-topic-create-bot-workspaces">
          <div class="flex items-center justify-between gap-8px">
            <span class="text-12px font-600 text-v2-ai-ink">本话题 Bot 工作目录（可选）</span>
            <span
              class="px-6px py-1px rounded-4px bg-v2-canvas border border-solid border-v2-ai-border text-10px text-v2-muted">
              仅主人可见可改
            </span>
          </div>
          <div v-for="bot in selectedOwnedBots" :key="bot.botId" class="flex flex-col gap-4px">
            <label class="text-11px font-500 text-v2-ink">{{ bot.displayName }} 的本机绝对路径</label>
            <input
              v-model="botCwdByBotId[bot.botId]"
              type="text"
              maxlength="1024"
              class="v2-search-input w-full rounded-8px border border-solid border-v2-border bg-v2-canvas px-10px py-6px text-12px font-v2-mono text-v2-ink outline-none box-border"
              placeholder="留空则使用系统默认隔离目录"
              :data-testid="`v2-topic-create-bot-cwd-${bot.botId}`"
              :aria-label="`${bot.displayName} 自定义工作目录`"
              :disabled="submitting" />
          </div>
          <p class="text-11px text-v2-muted m-0 leading-normal">
            路径须为宿主机已存在的可读写绝对目录；删除话题不会删除本机磁盘文件。
          </p>
        </div>

        <div
          v-if="errorMessage"
          class="px-10px py-8px rounded-8px bg-#fef2f2 border border-solid border-#fecaca text-12px text-v2-danger break-words"
          data-testid="v2-topic-create-error">
          {{ errorMessage }}
        </div>
      </div>

      <footer
        class="px-16px py-12px border-t border-solid border-v2-border flex items-center justify-end gap-8px shrink-0 bg-v2-canvas">
        <button
          type="button"
          class="rounded-8px border border-solid border-v2-border bg-v2-canvas text-v2-muted hover:text-v2-ink cursor-pointer disabled:opacity-50"
          :class="desktopLayout ? 'px-12px py-6px text-12px' : 'min-h-40px px-14px text-13px'"
          data-testid="v2-topic-create-cancel"
          :disabled="submitting"
          @click="closeModal">
          取消
        </button>
        <button
          type="button"
          class="rounded-8px border-0 bg-v2-accent hover:bg-v2-accent-hover text-white font-500 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
          :class="desktopLayout ? 'px-14px py-6px text-12px' : 'min-h-40px px-16px text-13px'"
          data-testid="v2-topic-create-submit"
          :disabled="!topicName.trim() || submitting"
          @click="submit">
          {{ submitting ? '创建中...' : '创建并进入' }}
        </button>
      </footer>
    </div>
  </div>
</template>

<script setup lang="ts">
import { X } from 'lucide-vue-next'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useMobileBackEntry } from '@/components/useMobileBackStack'
import { formatTopicError } from '@/core/errorMessages'
import { sortGroupMembersForDisplay } from '@/core/groupPermissions'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2SessionStore } from '@/core/stores/session'
import {
  isBotAccount,
  type RoomMemberDto,
  resolveRoomDisplayName,
  type TopicCreateBotWorkspaceInput,
  type V2RoomView,
  type V2TopicSummary
} from '@/core/types'

const props = withDefaults(
  defineProps<{
    open: boolean
    parentRoom: V2RoomView
    parentMembers: RoomMemberDto[]
    currentUserId: string
    ownedEnabledBotIds: string[]
    desktopLayout?: boolean
  }>(),
  {
    desktopLayout: true
  }
)

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'created', topic: V2TopicSummary): void
}>()

const chatStore = useV2ChatStore()
const sessionStore = useV2SessionStore()
const nameInputRef = ref<HTMLInputElement | null>(null)
const topicName = ref('')
const selectedMemberIds = ref<string[]>([])
const botCwdByBotId = ref<Record<string, string>>({})
const submitting = ref(false)
const errorMessage = ref<string | null>(null)

const ownedEnabledBotSet = computed(() => new Set(props.ownedEnabledBotIds))

const selectableGroupMembers = computed<RoomMemberDto[]>(() => {
  if (props.parentRoom.roomType !== 'GROUP') return []
  return sortGroupMembersForDisplay(props.parentMembers)
})

const selectedOwnedBots = computed<Array<{ botId: string; displayName: string }>>(() => {
  if (props.parentRoom.roomType === 'DIRECT') {
    const peerId = props.parentRoom.peerUserId
    if (!peerId || !ownedEnabledBotSet.value.has(peerId)) return []
    return [{ botId: peerId, displayName: props.parentRoom.displayName }]
  }
  const selectedSet = new Set(selectedMemberIds.value)
  const bots: Array<{ botId: string; displayName: string }> = []
  for (const member of selectableGroupMembers.value) {
    if (!selectedSet.has(member.userId)) continue
    if (isBotAccount(member.user) && ownedEnabledBotSet.value.has(member.userId)) {
      bots.push({
        botId: member.userId,
        displayName: resolveRoomDisplayName(member.nicknameInRoom, member.user.displayName)
      })
    }
  }
  return bots
})

const resetForm = () => {
  topicName.value = ''
  selectedMemberIds.value = props.currentUserId ? [props.currentUserId] : []
  botCwdByBotId.value = {}
  errorMessage.value = null
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      resetForm()
      void nextTick(() => {
        nameInputRef.value?.focus()
      })
    }
  },
  { immediate: true }
)

watch([() => props.parentRoom.roomId, () => props.currentUserId, () => sessionStore.sessionEpoch], () => {
  submitting.value = false
  resetForm()
})

const isMemberSelected = (userId: string): boolean => selectedMemberIds.value.includes(userId)

const toggleMember = (userId: string) => {
  if (userId === props.currentUserId) return
  if (selectedMemberIds.value.includes(userId)) {
    selectedMemberIds.value = selectedMemberIds.value.filter((id) => id !== userId)
  } else {
    selectedMemberIds.value = [...selectedMemberIds.value, userId]
  }
}

const closeModal = () => {
  if (submitting.value) return
  emit('close')
}

useMobileBackEntry(
  () => props.open,
  () => {
    if (submitting.value) return false
    closeModal()
  }
)

const handleKeydown = (event: KeyboardEvent) => {
  if (event.key === 'Escape' && props.open && !submitting.value) {
    event.preventDefault()
    closeModal()
  }
}

onMounted(() => {
  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', handleKeydown)
  }
})

onBeforeUnmount(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', handleKeydown)
  }
})

const submit = async () => {
  const trimmedName = topicName.value.trim()
  if (!trimmedName || submitting.value) return
  const capturedParentId = props.parentRoom.roomId
  const capturedUserId = props.currentUserId
  const capturedEpoch = sessionStore.sessionEpoch
  submitting.value = true
  errorMessage.value = null
  const isCurrentContext = () =>
    props.parentRoom.roomId === capturedParentId &&
    props.currentUserId === capturedUserId &&
    sessionStore.sessionEpoch === capturedEpoch
  try {
    const botWorkspaces: TopicCreateBotWorkspaceInput[] = []
    for (const bot of selectedOwnedBots.value) {
      const raw = (botCwdByBotId.value[bot.botId] ?? '').trim()
      if (raw) {
        botWorkspaces.push({ botId: bot.botId, customCwd: raw })
      }
    }
    const created = await chatStore.createTopic(capturedParentId, {
      name: trimmedName,
      ...(props.parentRoom.roomType === 'GROUP' ? { memberIds: selectedMemberIds.value } : {}),
      ...(botWorkspaces.length > 0 ? { botWorkspaces } : {})
    })
    if (!isCurrentContext()) return
    emit('created', created)
    emit('close')
  } catch (error) {
    if (!isCurrentContext()) return
    errorMessage.value = formatTopicError(error)
  } finally {
    if (isCurrentContext()) {
      submitting.value = false
    }
  }
}
</script>
