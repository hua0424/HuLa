<template>
  <div v-if="room.peerUserId" class="flex flex-col gap-12px pb-14px border-b border-solid border-v2-border">
    <div class="flex items-center gap-12px">
      <div
        class="w-42px h-42px rounded-10px flex items-center justify-center shrink-0 text-16px font-600 overflow-hidden"
        :class="
          isBotAccount(room.peerUser)
            ? 'bg-v2-ai-bg text-v2-accent border border-solid border-v2-ai-border'
            : 'bg-v2-active text-v2-ai-ink'
        ">
        <img
          v-if="room.displayAvatarUrl"
          :src="room.displayAvatarUrl"
          :alt="room.displayName"
          class="w-full h-full object-cover" />
        <Bot v-else-if="isBotAccount(room.peerUser)" :size="20" />
        <span v-else>{{ (room.peerUser?.displayName || room.displayName).slice(0, 1).toUpperCase() }}</span>
      </div>
      <div class="min-w-0 flex-1">
        <div class="flex items-center gap-6px">
          <span class="text-15px font-600 text-v2-ink truncate">
            {{ room.peerUser?.displayName || room.displayName }}
          </span>
          <span
            v-if="isBotAccount(room.peerUser)"
            class="px-5px py-1px rounded-4px bg-v2-active text-v2-ai-ink font-v2-mono text-10px font-600">
            Bot
          </span>
        </div>
        <div v-if="room.peerUser?.username && !isBotAccount(room.peerUser)" class="text-12px text-v2-muted mt-1px">
          @{{ room.peerUser.username }}
        </div>
        <div
          v-if="directPeerDescription"
          class="text-12px text-v2-muted mt-2px break-words"
          data-testid="v2-direct-peer-desc">
          {{ directPeerDescription }}
        </div>
        <div class="flex items-center gap-4px mt-3px">
          <code class="font-v2-mono text-11px text-v2-muted truncate">{{ room.peerUserId }}</code>
          <button
            type="button"
            class="w-22px h-22px rounded-6px border border-solid border-v2-border bg-v2-canvas text-v2-muted hover:text-v2-accent flex items-center justify-center cursor-pointer shrink-0"
            aria-label="复制对方账号 ID"
            @click="copyPeerAccountId(room.peerUserId)">
            <Copy :size="11" />
          </button>
        </div>
      </div>
    </div>

    <div class="flex flex-col gap-6px">
      <label class="text-12px font-600 text-v2-muted">单向好友备注</label>
      <div class="flex gap-6px">
        <input
          v-model="directRemarkInput"
          type="text"
          maxlength="64"
          class="v2-search-input flex-1 min-w-0 rounded-8px border border-solid border-v2-border bg-v2-canvas px-10px py-6px text-12px text-v2-ink outline-none"
          placeholder="留空保存即清空"
          data-testid="v2-direct-remark-input"
          aria-label="私聊好友备注" />
        <button
          type="button"
          class="px-10px py-6px rounded-8px bg-v2-accent hover:bg-v2-accent-hover text-white border-0 text-12px font-500 cursor-pointer shrink-0 transition-colors"
          data-testid="v2-direct-remark-save"
          aria-label="保存私聊好友备注"
          @click="saveDirectRemark">
          保存
        </button>
      </div>
      <div
        v-if="directRemarkFeedback"
        class="px-8px py-4px rounded-6px text-11px border border-solid"
        :class="
          directRemarkFeedback.kind === 'error'
            ? 'bg-#fef2f2 text-#b91c1c border-#fecaca'
            : 'bg-#f0fdf4 text-#15803d border-#bbf7d0'
        "
        data-testid="v2-direct-remark-feedback">
        {{ directRemarkFeedback.message }}
      </div>
    </div>

    <button
      type="button"
      class="self-start inline-flex items-center gap-6px px-10px py-6px rounded-8px border border-solid text-12px cursor-pointer transition-colors"
      :class="
        isPeerBlocked
          ? 'border-v2-border bg-v2-canvas text-v2-ink hover:border-v2-accent'
          : 'border-#fecaca bg-v2-canvas text-v2-danger hover:bg-#fef2f2'
      "
      data-testid="v2-direct-block-toggle"
      aria-label="拉黑或解除拉黑对方"
      @click="toggleBlockUser(room.peerUserId!)">
      <ShieldOff v-if="isPeerBlocked" :size="14" />
      <Shield v-else :size="14" />
      <span>{{ isPeerBlocked ? '取消拉黑' : '拉黑该用户' }}</span>
    </button>
  </div>
</template>

<script setup lang="ts">
import { Bot, Copy, Shield, ShieldOff } from 'lucide-vue-next'
import { computed, ref, watch } from 'vue'
import { copyTextToClipboard } from '@/core/clipboard'
import { formatRoomSettingsError } from '@/core/errorMessages'
import { useV2ContactsStore } from '@/core/stores/contacts'
import { isBotAccount, type V2RoomView } from '@/core/types'

const props = defineProps<{
  room: V2RoomView
}>()

const emit = defineEmits<(e: 'feedback', payload: { message: string; kind?: 'info' | 'error' } | null) => void>()

const contactsStore = useV2ContactsStore()

const directRemarkInput = ref(props.room.remark ?? '')
const directRemarkFeedback = ref<{ kind: 'success' | 'error'; message: string } | null>(null)

const isPeerBlocked = computed(() =>
  props.room.peerUserId ? contactsStore.isUserBlocked(props.room.peerUserId) : false
)

const directPeerDescription = computed<string | null>(() => {
  const fromPeer = props.room.peerUser?.description?.trim()
  if (fromPeer) return fromPeer
  if (props.room.peerUserId) {
    const fromCache = contactsStore.usersById[props.room.peerUserId]?.description?.trim()
    if (fromCache) return fromCache
  }
  return null
})

watch(
  () => props.room.roomId,
  () => {
    directRemarkFeedback.value = null
    directRemarkInput.value = props.room.remark ?? ''
  }
)

watch(
  () => props.room.remark,
  (val) => {
    directRemarkInput.value = val ?? ''
  }
)

const saveDirectRemark = async () => {
  if (!props.room.peerUserId) return
  emit('feedback', null)
  directRemarkFeedback.value = null
  try {
    await contactsStore.updateRemark(props.room.peerUserId, directRemarkInput.value)
    const msg = directRemarkInput.value.trim() ? '好友备注已更新' : '好友备注已清空'
    directRemarkFeedback.value = { kind: 'success', message: msg }
    emit('feedback', { message: msg, kind: 'info' })
  } catch (error) {
    const msg = formatRoomSettingsError(error)
    directRemarkFeedback.value = { kind: 'error', message: msg }
    emit('feedback', { message: msg, kind: 'error' })
  }
}

const toggleBlockUser = async (userId: string) => {
  emit('feedback', null)
  const nextBlocked = !contactsStore.isUserBlocked(userId)
  try {
    await contactsStore.setBlocked(userId, nextBlocked)
    emit('feedback', { message: nextBlocked ? '已拉黑该用户' : '已取消拉黑', kind: 'info' })
  } catch (error) {
    emit('feedback', { message: formatRoomSettingsError(error), kind: 'error' })
  }
}

const copyPeerAccountId = async (accountId: string) => {
  emit('feedback', null)
  const copied = await copyTextToClipboard(accountId)
  emit('feedback', {
    message: copied ? `账号 ID（${accountId}）已复制` : '复制失败，请手动选中复制',
    kind: copied ? 'info' : 'error'
  })
}
</script>
