<template>
  <!-- Bot 共享管理（停用 Bot 亦可查看并撤权，无确认弹窗） -->
  <div
    v-if="botAdminStore.accessBotId"
    :class="
      desktopLayout
        ? 'absolute inset-0 z-30 bg-[rgba(15,23,42,0.20)] flex justify-end'
        : 'absolute inset-0 z-30 flex flex-col bg-v2-canvas'
    "
    data-testid="v2-bot-access-backdrop"
    @click.self="desktopLayout && closeBotAccess()">
    <aside
      :class="
        desktopLayout
          ? 'w-500px max-w-full h-full bg-v2-canvas border-l border-solid border-v2-border shadow-[0_12px_32px_rgba(15,23,42,0.08)] flex flex-col box-border'
          : 'w-full flex-1 min-h-0 flex flex-col bg-v2-canvas box-border'
      "
      data-testid="v2-bot-access-panel">
      <header
        class="border-b border-solid border-v2-border flex items-start justify-between gap-10px shrink-0"
        :class="desktopLayout ? 'px-20px py-16px' : 'px-14px py-12px'">
        <div class="flex items-start gap-8px min-w-0 flex-1">
          <button
            v-if="!desktopLayout"
            type="button"
            class="inline-flex items-center gap-4px px-8px py-5px rounded-8px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-ink cursor-pointer shrink-0"
            data-testid="v2-bot-access-close"
            aria-label="关闭共享管理"
            @click="closeBotAccess">
            <ArrowLeft :size="14" />
            <span>返回</span>
          </button>
          <div class="min-w-0 flex-1">
            <h3 class="text-16px font-700 m-0 text-v2-ink truncate">共享管理（{{ accessBotLabel }}）</h3>
            <div class="text-11px text-v2-muted mt-3px">
              查看并即时撤销该 Bot 的外部好友与已加入群聊权限（停用状态亦可操作）。
            </div>
          </div>
        </div>
        <div class="flex items-center gap-6px shrink-0">
          <button
            type="button"
            class="inline-flex items-center gap-4px px-9px py-5px rounded-8px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-muted hover:text-v2-ink cursor-pointer disabled:opacity-50"
            data-testid="v2-bot-access-refresh"
            aria-label="刷新共享管理列表"
            :disabled="botAdminStore.loadingBotAccess"
            @click="refreshBotAccess">
            <RefreshCw :size="12" />
            <span>刷新</span>
          </button>
          <button
            v-if="desktopLayout"
            type="button"
            class="w-30px h-30px rounded-8px border-0 bg-transparent text-v2-muted hover:bg-v2-sidebar hover:text-v2-ink flex items-center justify-center cursor-pointer"
            data-testid="v2-bot-access-close"
            aria-label="关闭共享管理"
            @click="closeBotAccess">
            <X :size="16" />
          </button>
        </div>
      </header>

      <div
        class="v2-scroll flex-1 min-h-0 overflow-y-auto flex flex-col gap-16px"
        :class="desktopLayout ? 'px-20px py-16px' : 'px-14px py-14px'">
        <div
          v-if="accessActionError || botAdminStore.botAccessError"
          class="px-10px py-8px rounded-8px bg-#fef2f2 border border-solid border-#fecaca text-v2-danger text-12px"
          data-testid="v2-bot-access-error">
          {{ accessActionError || botAdminStore.botAccessError }}
        </div>

        <div
          v-if="botAdminStore.loadingBotAccess && !botAdminStore.botAccess"
          class="py-24px text-center text-12px text-v2-muted"
          data-testid="v2-bot-access-loading">
          正在加载共享权限清单...
        </div>

        <template v-else-if="botAdminStore.botAccess">
          <!-- 外部好友区 -->
          <div class="flex flex-col gap-8px" data-testid="v2-bot-access-friends">
            <div class="text-12px font-600 text-v2-muted">外部好友（{{ botAdminStore.botAccess.friends.length }}）</div>
            <div
              v-if="botAdminStore.botAccess.friends.length === 0"
              class="text-12px text-v2-muted px-10px py-10px rounded-8px bg-v2-sidebar border border-solid border-v2-border"
              data-testid="v2-bot-access-friends-empty">
              暂无外部好友
            </div>
            <ul v-else class="m-0 p-0 list-none flex flex-col gap-8px">
              <li
                v-for="friend in botAdminStore.botAccess.friends"
                :key="friend.user.id"
                class="flex items-start justify-between gap-10px flex-wrap p-10px rounded-10px bg-v2-sidebar border border-solid border-v2-border"
                :data-testid="`v2-bot-access-friend-${friend.user.id}`">
                <div class="flex items-start gap-10px min-w-0 flex-1">
                  <div
                    class="w-34px h-34px rounded-8px bg-v2-active text-v2-ai-ink flex items-center justify-center overflow-hidden text-13px font-600 shrink-0">
                    <img
                      v-if="resolveBotAvatar(friend.user.avatarUrl)"
                      :src="resolveBotAvatar(friend.user.avatarUrl)!"
                      :alt="friend.user.displayName"
                      class="w-full h-full object-cover"
                      :data-testid="`v2-bot-access-friend-avatar-${friend.user.id}`" />
                    <span v-else>{{ (friend.user.displayName || friend.user.id).slice(0, 1).toUpperCase() }}</span>
                  </div>
                  <div class="min-w-0 flex-1">
                    <div class="text-13px font-600 text-v2-ink truncate">{{ friend.user.displayName }}</div>
                    <div class="font-v2-mono text-11px text-v2-muted truncate">{{ friend.user.id }}</div>
                    <div
                      v-if="friend.user.description?.trim()"
                      class="text-11px text-v2-muted mt-2px break-words"
                      :data-testid="`v2-bot-access-friend-desc-${friend.user.id}`">
                      {{ friend.user.description.trim() }}
                    </div>
                    <div class="font-v2-mono text-10px text-v2-muted mt-2px">{{ friend.createdAt }}</div>
                  </div>
                </div>
                <button
                  type="button"
                  class="px-10px py-5px rounded-8px border border-solid border-#fecaca bg-v2-canvas text-v2-danger hover:bg-#fef2f2 text-12px cursor-pointer shrink-0 disabled:opacity-50 disabled:cursor-not-allowed"
                  :data-testid="`v2-bot-access-remove-friend-${friend.user.id}`"
                  aria-label="解除好友"
                  :disabled="isRevokingFriend(botAdminStore.accessBotId, friend.user.id)"
                  @click="handleRemoveBotFriend(botAdminStore.accessBotId, friend.user.id)">
                  {{ isRevokingFriend(botAdminStore.accessBotId, friend.user.id) ? '处理中...' : '解除好友' }}
                </button>
              </li>
            </ul>
          </div>

          <!-- 已加入群聊区 -->
          <div
            class="border-t border-solid border-v2-border pt-14px flex flex-col gap-8px"
            data-testid="v2-bot-access-groups">
            <div class="text-12px font-600 text-v2-muted">
              已加入群聊（{{ botAdminStore.botAccess.groups.length }}）
            </div>
            <div
              v-if="botAdminStore.botAccess.groups.length === 0"
              class="text-12px text-v2-muted px-10px py-10px rounded-8px bg-v2-sidebar border border-solid border-v2-border"
              data-testid="v2-bot-access-groups-empty">
              暂未加入任何群聊
            </div>
            <ul v-else class="m-0 p-0 list-none flex flex-col gap-8px">
              <li
                v-for="group in botAdminStore.botAccess.groups"
                :key="group.roomId"
                class="flex items-start justify-between gap-10px flex-wrap p-10px rounded-10px bg-v2-sidebar border border-solid border-v2-border"
                :data-testid="`v2-bot-access-group-${group.roomId}`">
                <div class="flex items-start gap-10px min-w-0 flex-1">
                  <div
                    class="w-34px h-34px rounded-8px bg-v2-active text-v2-accent flex items-center justify-center overflow-hidden text-13px font-600 shrink-0">
                    <img
                      v-if="resolveBotAvatar(group.avatarUrl)"
                      :src="resolveBotAvatar(group.avatarUrl)!"
                      :alt="group.name || group.roomId"
                      class="w-full h-full object-cover"
                      :data-testid="`v2-bot-access-group-avatar-${group.roomId}`" />
                    <span v-else>#</span>
                  </div>
                  <div class="min-w-0 flex-1">
                    <div class="text-13px font-600 text-v2-ink truncate">{{ group.name || group.roomId }}</div>
                    <div class="font-v2-mono text-11px text-v2-muted truncate">{{ group.roomId }}</div>
                    <div class="font-v2-mono text-10px text-v2-muted mt-2px">{{ group.joinedAt }}</div>
                  </div>
                </div>
                <button
                  type="button"
                  class="px-10px py-5px rounded-8px border border-solid border-#fecaca bg-v2-canvas text-v2-danger hover:bg-#fef2f2 text-12px cursor-pointer shrink-0 disabled:opacity-50 disabled:cursor-not-allowed"
                  :data-testid="`v2-bot-access-remove-group-${group.roomId}`"
                  aria-label="移出群"
                  :disabled="isRevokingGroup(botAdminStore.accessBotId, group.roomId)"
                  @click="handleRemoveBotFromGroup(botAdminStore.accessBotId, group.roomId)">
                  {{ isRevokingGroup(botAdminStore.accessBotId, group.roomId) ? '处理中...' : '移出群' }}
                </button>
              </li>
            </ul>
          </div>
        </template>
      </div>
    </aside>
  </div>
</template>

<script setup lang="ts">
import { ArrowLeft, RefreshCw, X } from 'lucide-vue-next'
import { computed, ref, watch } from 'vue'
import { resolveV2Endpoints } from '@/config/deployment'
import { resolveAvatarDisplayUrl } from '@/core/api'
import { getV2CoreContext } from '@/core/context'
import { formatHostRpcError } from '@/core/errorMessages'
import { useV2BotAdminStore } from '@/core/stores/botAdmin'
import { SessionEpochStaleError } from '@/platform/contracts/http'

withDefaults(
  defineProps<{
    desktopLayout?: boolean
  }>(),
  {
    desktopLayout: true
  }
)

const botAdminStore = useV2BotAdminStore()
const accessActionError = ref<string | null>(null)

watch(
  () => botAdminStore.accessBotId,
  () => {
    accessActionError.value = null
  }
)

const apiBaseUrl = computed(() => {
  try {
    const ctx = getV2CoreContext()
    return resolveV2Endpoints({ runtimePlatform: ctx.platform.runtime.runtimePlatform }).apiBaseUrl
  } catch {
    return '/api'
  }
})

const resolveBotAvatar = (avatarUrl: string | null | undefined): string | null =>
  resolveAvatarDisplayUrl(avatarUrl, apiBaseUrl.value)

const accessBotLabel = computed(() => {
  const id = botAdminStore.accessBotId
  if (!id) return ''
  return botAdminStore.bots.find((b) => b.botId === id)?.displayName || id
})

const closeBotAccess = () => {
  accessActionError.value = null
  botAdminStore.clearBotAccess()
}

const refreshBotAccess = async () => {
  if (!botAdminStore.accessBotId) return
  accessActionError.value = null
  await botAdminStore.loadBotAccess(botAdminStore.accessBotId).catch(() => {})
}

const isRevokingFriend = (botId: string | null, userId: string): boolean =>
  Boolean(botId && botAdminStore.revokingAccessKeys[`friend:${botId}:${userId}`])

const isRevokingGroup = (botId: string | null, roomId: string): boolean =>
  Boolean(botId && botAdminStore.revokingAccessKeys[`group:${botId}:${roomId}`])

const handleRemoveBotFriend = async (botId: string | null, userId: string) => {
  if (!botId || isRevokingFriend(botId, userId)) return
  accessActionError.value = null
  try {
    await botAdminStore.removeBotFriend(botId, userId)
  } catch (error) {
    if (error instanceof SessionEpochStaleError) return
    accessActionError.value = formatHostRpcError(error)
  }
}

const handleRemoveBotFromGroup = async (botId: string | null, roomId: string) => {
  if (!botId || isRevokingGroup(botId, roomId)) return
  accessActionError.value = null
  try {
    await botAdminStore.removeBotFromGroup(botId, roomId)
  } catch (error) {
    if (error instanceof SessionEpochStaleError) return
    accessActionError.value = formatHostRpcError(error)
  }
}
</script>
