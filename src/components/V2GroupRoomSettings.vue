<template>
  <!-- A4：紧凑群资料头部（去 # 号 + 原地改群名 + 悬停/移动角标改群头像 + 低频恢复默认） -->
  <div class="flex flex-col gap-10px pb-12px border-b border-solid border-v2-border">
    <div class="flex items-start gap-12px">
      <!-- 群头像 -->
      <div class="flex flex-col items-center gap-4px shrink-0">
        <button
          v-if="perms.canEditGroupInfo"
          type="button"
          class="group relative w-48px h-48px rounded-10px bg-v2-active text-v2-accent border border-solid border-v2-ai-border flex items-center justify-center overflow-hidden text-16px font-600 cursor-pointer p-0 outline-none focus-visible:ring-2 focus-visible:ring-v2-accent/50 disabled:opacity-60"
          data-testid="v2-group-avatar-upload"
          aria-label="点击修改群头像"
          :aria-busy="avatarBusy ? 'true' : undefined"
          :disabled="avatarBusy"
          @click="uploadGroupAvatar">
          <img
            v-if="room.displayAvatarUrl"
            :src="room.displayAvatarUrl"
            :alt="room.displayName"
            class="w-full h-full object-cover" />
          <Users v-else :size="20" />
          <!-- 桌面悬停/聚焦半透明遮罩 -->
          <span
            class="absolute inset-0 bg-[rgba(15,23,42,0.48)] text-white flex items-center justify-center transition-opacity duration-150"
            :class="
              avatarBusy
                ? 'opacity-100'
                : desktopLayout
                  ? 'opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100'
                  : 'opacity-0'
            "
            aria-hidden="true">
            <Loader2 v-if="avatarBusy" :size="16" class="animate-spin" />
            <Camera v-else :size="16" />
          </span>
          <!-- 移动端管理员常显右下角迷你 Camera 角标 -->
          <span
            v-if="!desktopLayout && !avatarBusy"
            class="absolute bottom-2px right-2px w-18px h-18px rounded-full bg-[rgba(15,23,42,0.72)] text-white flex items-center justify-center ring-1 ring-white/80"
            data-testid="v2-group-avatar-mobile-badge"
            aria-hidden="true">
            <Camera :size="10" />
          </span>
        </button>
        <div
          v-else
          class="w-48px h-48px rounded-10px bg-v2-active text-v2-accent border border-solid border-v2-ai-border flex items-center justify-center overflow-hidden text-16px font-600">
          <img
            v-if="room.displayAvatarUrl"
            :src="room.displayAvatarUrl"
            :alt="room.displayName"
            class="w-full h-full object-cover" />
          <Users v-else :size="20" />
        </div>
        <!-- 双端在已设自定义头像时保留低频「恢复默认」小入口 -->
        <button
          v-if="perms.canEditGroupInfo && room.displayAvatarUrl"
          type="button"
          class="border-0 bg-transparent p-0 text-10px text-v2-muted hover:text-v2-accent cursor-pointer"
          data-testid="v2-group-avatar-clear"
          aria-label="恢复默认群头像"
          :disabled="avatarBusy"
          @click="clearGroupAvatar">
          恢复默认
        </button>
      </div>

      <!-- 右侧：去 # 号群名（原地编辑） + 群 ID -->
      <div class="min-w-0 flex-1 flex flex-col gap-4px">
        <div v-if="!editingGroupName" class="flex items-center gap-6px min-w-0">
          <span
            class="text-15px font-600 text-v2-ink truncate"
            data-testid="v2-group-settings-name"
            @dblclick="perms.canEditGroupInfo && startEditGroupName()">
            {{ room.displayName }}
          </span>
          <button
            v-if="perms.canEditGroupInfo"
            type="button"
            class="w-24px h-24px rounded-6px border-0 bg-transparent text-v2-muted hover:text-v2-accent hover:bg-v2-sidebar flex items-center justify-center cursor-pointer shrink-0 transition-colors"
            data-testid="v2-group-name-edit-trigger"
            aria-label="修改群名称"
            title="修改群名称"
            @click="startEditGroupName">
            <Pencil :size="13" />
          </button>
        </div>

        <div v-else class="flex flex-col gap-4px">
          <div class="flex items-center gap-4px min-w-0">
            <input
              ref="groupNameInputRef"
              v-model="groupNameInput"
              type="text"
              maxlength="64"
              class="v2-search-input h-28px flex-1 min-w-0 rounded-6px border border-solid bg-v2-canvas px-8px text-13px text-v2-ink outline-none box-border"
              :class="groupNameError ? 'border-v2-danger' : 'border-v2-border'"
              placeholder="输入群名称"
              data-testid="v2-group-name-input"
              aria-label="群名称"
              :aria-invalid="groupNameError ? 'true' : undefined"
              :aria-describedby="groupNameError ? groupNameErrorId : undefined"
              :disabled="savingGroupName"
              @keydown.enter.prevent="saveGroupName"
              @keydown.escape.prevent="cancelEditGroupName" />
            <button
              type="button"
              class="w-26px h-26px rounded-6px bg-v2-accent hover:bg-v2-accent-hover text-white border-0 flex items-center justify-center cursor-pointer shrink-0 disabled:opacity-45"
              data-testid="v2-group-name-save"
              aria-label="保存群名称"
              :disabled="savingGroupName || !groupNameInput.trim()"
              @click="saveGroupName">
              <Check :size="13" />
            </button>
            <button
              type="button"
              class="w-26px h-26px rounded-6px border border-solid border-v2-border bg-v2-canvas text-v2-muted hover:text-v2-ink flex items-center justify-center cursor-pointer shrink-0 disabled:opacity-45"
              data-testid="v2-group-name-cancel"
              aria-label="取消修改群名称"
              :disabled="savingGroupName"
              @click="cancelEditGroupName">
              <X :size="13" />
            </button>
          </div>
          <div
            v-if="groupNameError"
            :id="groupNameErrorId"
            role="alert"
            class="text-11px text-v2-danger break-words"
            data-testid="v2-group-name-error">
            {{ groupNameError }}
          </div>
        </div>

        <div class="flex items-center gap-6px">
          <code
            class="px-6px py-2px rounded-6px bg-v2-sidebar border border-solid border-v2-border font-v2-mono text-11px text-v2-muted truncate">
            {{ room.roomId }}
          </code>
          <button
            type="button"
            class="w-24px h-24px rounded-6px border border-solid border-v2-border bg-v2-canvas text-v2-muted hover:text-v2-accent flex items-center justify-center cursor-pointer shrink-0"
            data-testid="v2-group-id-copy"
            aria-label="复制群聊 ID"
            title="复制群聊 ID"
            @click="copyRoomId(room.roomId)">
            <Copy :size="12" />
          </button>
        </div>
      </div>
    </div>

    <!-- A5：全员禁言 36px 单行 + Info 气泡（桌面 Hover/Focus、移动点击切换） -->
    <div
      v-if="perms.canToggleAllMuted"
      class="relative min-h-36px flex items-center justify-between gap-8px"
      data-testid="v2-group-management-section">
      <div class="flex items-center gap-6px text-13px text-v2-ink">
        <VolumeX :size="14" :class="room.allMuted ? 'text-v2-warn' : 'text-v2-muted'" />
        <span>全员禁言</span>
        <button
          type="button"
          class="w-20px h-20px rounded-full border-0 bg-transparent text-v2-muted hover:text-v2-ink flex items-center justify-center cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-v2-accent/40"
          data-testid="v2-group-all-muted-help"
          aria-label="全员禁言说明"
          :aria-expanded="showAllMutedTooltip"
          :aria-describedby="showAllMutedTooltip ? allMutedTooltipId : undefined"
          @mouseenter="desktopLayout && (showAllMutedTooltip = true)"
          @mouseleave="desktopLayout && (showAllMutedTooltip = false)"
          @focus="desktopLayout && (showAllMutedTooltip = true)"
          @blur="desktopLayout && (showAllMutedTooltip = false)"
          @click.stop="toggleAllMutedTooltip"
          @keydown.escape.prevent="showAllMutedTooltip = false">
          <Info :size="13" />
        </button>
      </div>

      <button
        type="button"
        role="switch"
        :aria-checked="Boolean(room.allMuted)"
        class="px-10px py-4px rounded-full border border-solid text-11px font-500 cursor-pointer disabled:opacity-50 transition-colors"
        :class="
          room.allMuted
            ? 'border-v2-warn-border bg-v2-warn-bg text-v2-warn'
            : 'border-v2-border bg-v2-sidebar text-v2-muted hover:text-v2-ink'
        "
        data-testid="v2-group-all-muted-toggle"
        aria-label="切换全员禁言"
        :disabled="togglingAllMuted"
        @click="toggleAllMuted">
        {{ room.allMuted ? '已开启' : '未开启' }}
      </button>

      <div
        v-if="showAllMutedTooltip"
        :id="allMutedTooltipId"
        role="tooltip"
        class="absolute left-0 top-full mt-4px z-30 max-w-260px px-10px py-7px rounded-8px bg-#18181b text-white text-11px leading-relaxed shadow-[0_8px_24px_rgba(15,23,42,0.2)]"
        data-testid="v2-group-all-muted-tooltip">
        开启后仅群主和管理员可发言或上传文件（群级管控，区别于个人「消息免打扰」）。
      </div>
    </div>
  </div>

  <!-- A7：「我的助手」区块（仅展示本人名下且已入群的 Bots） -->
  <div class="flex flex-col gap-10px" data-testid="v2-group-my-bots-section">
    <div class="flex items-center justify-between gap-8px">
      <span class="text-12px font-600 text-v2-muted">我的助手 ({{ myGroupBots.length }})</span>
      <button
        v-if="effectiveBotMode === 'ALL' && myGroupBots.length > 0"
        type="button"
        class="border-0 bg-transparent p-0 text-11px text-v2-accent hover:underline cursor-pointer"
        data-testid="v2-group-invite-own-bot-btn"
        @click="inviteModalOpen = true">
        + 邀请助手
      </button>
    </div>

    <div
      v-if="myGroupBots.length === 0"
      class="p-12px rounded-10px border border-dashed border-v2-border bg-v2-sidebar/50 flex flex-col items-center gap-8px text-center"
      data-testid="v2-group-my-bots-empty">
      <span class="text-12px text-v2-muted">本群暂无你的 AI 助手</span>
      <button
        v-if="effectiveBotMode === 'ALL'"
        type="button"
        class="inline-flex items-center gap-5px px-10px py-5px rounded-8px border border-solid border-v2-ai-border bg-v2-ai-bg text-v2-accent hover:border-v2-accent text-12px font-500 cursor-pointer"
        data-testid="v2-group-invite-own-bot-btn"
        @click="inviteModalOpen = true">
        <UserPlus :size="13" />
        <span>邀请我的助手入群</span>
      </button>
    </div>

    <div
      v-for="entry in myGroupBots"
      :key="entry.bot.botId"
      class="p-10px rounded-10px bg-v2-ai-bg/70 border border-solid border-v2-ai-border flex flex-col gap-8px"
      :data-testid="`v2-group-my-bot-${entry.bot.botId}`">
      <!-- 顶部主信息行：头像（全局修改） + 名称 + botId + 配置按钮 -->
      <div class="flex items-start gap-8px">
        <button
          type="button"
          class="group relative w-36px h-36px rounded-8px bg-v2-canvas border border-solid border-v2-ai-border text-v2-accent flex items-center justify-center shrink-0 overflow-hidden cursor-pointer p-0 disabled:opacity-50"
          :data-testid="`v2-group-my-bot-avatar-${entry.bot.botId}`"
          :aria-label="`修改 ${entry.bot.displayName} 头像（将全局修改）`"
          title="点击修改头像（将全局修改该 Bot 头像）"
          :disabled="Boolean(botAvatarBusyById[entry.bot.botId])"
          @click="uploadBotGlobalAvatar(entry.bot)">
          <img
            v-if="resolveBotAvatarUrl(entry.bot)"
            :src="resolveBotAvatarUrl(entry.bot)!"
            :alt="entry.bot.displayName"
            class="w-full h-full object-cover" />
          <Bot v-else :size="17" />
          <span
            class="absolute inset-0 bg-[rgba(15,23,42,0.48)] text-white flex items-center justify-center transition-opacity duration-150"
            :class="
              botAvatarBusyById[entry.bot.botId]
                ? 'opacity-100'
                : desktopLayout
                  ? 'opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100'
                  : 'opacity-0'
            "
            aria-hidden="true">
            <Loader2 v-if="botAvatarBusyById[entry.bot.botId]" :size="13" class="animate-spin" />
            <Camera v-else :size="13" />
          </span>
          <span
            v-if="!desktopLayout && !botAvatarBusyById[entry.bot.botId]"
            class="absolute bottom-1px right-1px w-14px h-14px rounded-full bg-[rgba(15,23,42,0.72)] text-white flex items-center justify-center"
            aria-hidden="true">
            <Camera :size="8" />
          </span>
        </button>

        <div class="min-w-0 flex-1 flex flex-col gap-2px">
          <div class="flex items-center gap-4px min-w-0">
            <code class="font-v2-mono text-10px text-v2-muted truncate">{{ entry.bot.botId }}</code>
            <button
              type="button"
              class="w-20px h-20px rounded-4px border border-solid border-v2-border bg-v2-canvas text-v2-muted hover:text-v2-accent flex items-center justify-center cursor-pointer shrink-0"
              :data-testid="`v2-group-my-bot-copy-${entry.bot.botId}`"
              aria-label="复制 Bot ID"
              @click="copyRoomId(entry.bot.botId)">
              <Copy :size="10" />
            </button>
          </div>
          <!-- 当前群生效配置摘要 -->
          <div
            class="font-v2-mono text-10px text-v2-muted truncate"
            :data-testid="`v2-group-my-bot-summary-${entry.bot.botId}`">
            {{ formatBotConfigSummary(entry.bot, entry.config) }}
          </div>
        </div>

        <button
          type="button"
          class="inline-flex items-center gap-4px px-8px py-5px rounded-6px bg-v2-canvas border border-solid border-v2-ai-border text-v2-ai-ink hover:border-v2-accent text-11px font-500 cursor-pointer shrink-0 transition-colors"
          :data-testid="`v2-group-my-bot-config-${entry.bot.botId}`"
          aria-label="配置该群助手"
          @click="openBotConfigModal(entry.bot)">
          <SlidersHorizontal :size="12" />
          <span>配置</span>
        </button>
      </div>

      <!-- Bot 名称原地编辑（明确提示将全局修改） -->
      <div class="pt-4px border-t border-solid border-v2-ai-border/70">
        <V2InlineFieldRow
          :ref="(el) => setBotNameRowRef(entry.bot.botId, el)"
          label="助手名称"
          :model-value="entry.bot.displayName"
          :allow-empty="false"
          :maxlength="100"
          placeholder="输入 Bot 名称"
          hint="注意：将全局修改该 Bot 名称，影响所有会话与联系人"
          :saving="Boolean(botNameSavingById[entry.bot.botId])"
          :error="botNameErrorById[entry.bot.botId] ?? null"
          :edit-trigger-test-id="`v2-group-my-bot-name-edit-${entry.bot.botId}`"
          :input-test-id="`v2-group-my-bot-name-input-${entry.bot.botId}`"
          :save-test-id="`v2-group-my-bot-name-save-${entry.bot.botId}`"
          :cancel-test-id="`v2-group-my-bot-name-cancel-${entry.bot.botId}`"
          :hint-test-id="`v2-group-my-bot-name-hint-${entry.bot.botId}`"
          @save="(val) => saveBotGlobalName(entry.bot.botId, val)" />

        <!-- Bot 在本群的群昵称原地编辑（仅本群及本群子话题生效） -->
        <V2InlineFieldRow
          :ref="(el) => setBotNickRowRef(entry.bot.botId, el)"
          label="群昵称"
          :model-value="entry.member.nicknameInRoom ?? ''"
          empty-text="未设置"
          placeholder="留空保存恢复原名"
          :saving="Boolean(botNickSavingById[entry.bot.botId])"
          :error="botNickErrorById[entry.bot.botId] ?? null"
          :edit-trigger-test-id="`v2-group-my-bot-nick-edit-${entry.bot.botId}`"
          :input-test-id="`v2-group-my-bot-nick-input-${entry.bot.botId}`"
          :save-test-id="`v2-group-my-bot-nick-save-${entry.bot.botId}`"
          :cancel-test-id="`v2-group-my-bot-nick-cancel-${entry.bot.botId}`"
          @save="(val) => saveBotGroupNickname(entry.bot.botId, val)" />
      </div>
    </div>
  </div>

  <!-- A6：我的群昵称单行化（V2InlineFieldRow） -->
  <div class="pt-10px border-t border-solid border-v2-border">
    <V2InlineFieldRow
      ref="myNicknameRowRef"
      label="我的群昵称"
      :model-value="serverMyNickname"
      empty-text="未设置（使用个人昵称）"
      placeholder="留空保存恢复默认"
      :saving="savingNickname"
      :error="myNicknameError"
      edit-trigger-test-id="v2-group-my-nickname-edit"
      input-test-id="v2-group-my-nickname-input"
      save-test-id="v2-group-my-nickname-save"
      cancel-test-id="v2-group-my-nickname-cancel"
      error-test-id="v2-group-my-nickname-error"
      input-aria-label="我在本群的昵称"
      @edit-start="myNicknameError = null"
      @save="saveMyNickname" />
  </div>

  <!-- 群成员列表（当未被外层 Tab 隐藏时渲染） -->
  <V2GroupMemberList
    v-if="!hideMemberList"
    :room-id="room.roomId"
    :my-role="myRole"
    :current-user-id="currentUserId"
    :desktop-layout="desktopLayout"
    @feedback="emit('feedback', $event)"
    @start-direct="emit('start-direct', $event)"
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

  <!-- 群内助手 4 项覆写配置弹窗 -->
  <V2GroupBotConfigModal
    v-if="configuringBot"
    :open="Boolean(configuringBot)"
    :room-id="room.roomId"
    :scope-label="`群聊「${room.displayName}」`"
    :bot="configuringBot"
    :initial-config="roomBotConfigsByBotId[configuringBot.botId] ?? null"
    :desktop-layout="desktopLayout"
    @close="configuringBot = null"
    @saved="handleBotConfigSaved" />

  <!-- 从「我的助手」空态/快捷入口唤起的邀请弹窗 -->
  <V2GroupInviteModal
    :open="inviteModalOpen"
    :room="room"
    :members="members"
    :bot-mode="effectiveBotMode"
    :desktop-layout="desktopLayout"
    @close="inviteModalOpen = false"
    @invited="handleInvitedFromSettings" />

  <!-- 群管高危操作二次确认居中弹窗 -->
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
import {
  Bot,
  Camera,
  Check,
  Copy,
  Info,
  Loader2,
  LogOut,
  Pencil,
  SlidersHorizontal,
  Trash2,
  UserPlus,
  Users,
  VolumeX,
  X
} from 'lucide-vue-next'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { useMobileBackEntry } from '@/components/useMobileBackStack'
import V2GroupBotConfigModal from '@/components/V2GroupBotConfigModal.vue'
import V2GroupInviteModal, { type InviteBatchSummary } from '@/components/V2GroupInviteModal.vue'
import V2GroupMemberList from '@/components/V2GroupMemberList.vue'
import V2InlineFieldRow from '@/components/V2InlineFieldRow.vue'
import { DEFAULT_V2_API_PATH, resolveV2Endpoints } from '@/config/deployment'
import { resolveAvatarDisplayUrl } from '@/core/api'
import { copyTextToClipboard } from '@/core/clipboard'
import { getV2CoreContext } from '@/core/context'
import { formatHostRpcError, formatRoomSettingsError } from '@/core/errorMessages'
import { deriveGroupPermissions, resolveMyGroupRole } from '@/core/groupPermissions'
import { useV2BotAdminStore } from '@/core/stores/botAdmin'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2SessionStore } from '@/core/stores/session'
import {
  type BotDetail,
  type BotMode,
  type RoomBotConfigItemDto,
  type RoomMemberDto,
  resolveRoomDisplayName,
  type UpdateRoomBotConfigResponseDto,
  type V2RoomView
} from '@/core/types'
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
  (e: 'start-direct', peerUserId: string): void
}>()

const sessionStore = useV2SessionStore()
const chatStore = useV2ChatStore()
const botAdminStore = useV2BotAdminStore()

type GroupConfirmAction =
  | { kind: 'remove-member'; targetUserId: string; targetName: string }
  | { kind: 'transfer-owner'; targetUserId: string; targetName: string }
  | { kind: 'leave' }
  | { kind: 'dissolve' }

const groupNameErrorId = `v2-group-name-err-${useId()}`
const allMutedTooltipId = `v2-all-muted-tip-${useId()}`

const effectiveBotMode = computed<BotMode>(() => props.botMode ?? chatStore.botMode)
const currentUserId = computed(() => sessionStore.currentAccount?.id ?? '')
const members = computed(() => chatStore.membersByRoom[props.room.roomId] ?? [])
const myRole = computed(() => resolveMyGroupRole(props.room, currentUserId.value, members.value))
const perms = computed(() => deriveGroupPermissions(myRole.value))

const apiBaseUrl = computed(() => {
  try {
    const ctx = getV2CoreContext()
    return resolveV2Endpoints({ runtimePlatform: ctx.platform.runtime.runtimePlatform }).apiBaseUrl
  } catch {
    return DEFAULT_V2_API_PATH
  }
})

// A4 群名原地编辑状态
const editingGroupName = ref(false)
const groupNameInput = ref(props.room.name)
const savingGroupName = ref(false)
const groupNameError = ref<string | null>(null)
const groupNameInputRef = ref<HTMLInputElement | null>(null)
const avatarBusy = ref(false)

// A5 全员禁言状态与说明气泡
const togglingAllMuted = ref(false)
const showAllMutedTooltip = ref(false)

// A6 我的群昵称状态与竞态保护
const myNicknameRowRef = ref<InstanceType<typeof V2InlineFieldRow> | null>(null)
const savingNickname = ref(false)
const myNicknameError = ref<string | null>(null)
let scopeGen = 0
let groupNameSaveSeq = 0
let groupAvatarOpSeq = 0
let allMutedOpSeq = 0
let nicknameSaveSeq = 0
let confirmOpSeq = 0
const botAvatarOpSeqById: Record<string, number> = {}
const botNameOpSeqById: Record<string, number> = {}
const botNickOpSeqById: Record<string, number> = {}
let isUnmounted = false

// A7 「我的助手」群级配置与原地修改
const roomBotConfigsByBotId = ref<Record<string, RoomBotConfigItemDto>>({})
const configuringBot = ref<BotDetail | null>(null)
const inviteModalOpen = ref(false)
const botAvatarBusyById = ref<Record<string, boolean>>({})
const botNameSavingById = ref<Record<string, boolean>>({})
const botNameErrorById = ref<Record<string, string | null>>({})
const botNickSavingById = ref<Record<string, boolean>>({})
const botNickErrorById = ref<Record<string, string | null>>({})
const botNameRowRefs = new Map<string, InstanceType<typeof V2InlineFieldRow>>()
const botNickRowRefs = new Map<string, InstanceType<typeof V2InlineFieldRow>>()
let botConfigsLoadSeq = 0

const setBotNameRowRef = (botId: string, el: unknown) => {
  if (el) {
    botNameRowRefs.set(botId, el as InstanceType<typeof V2InlineFieldRow>)
  } else {
    botNameRowRefs.delete(botId)
  }
}

const setBotNickRowRef = (botId: string, el: unknown) => {
  if (el) {
    botNickRowRefs.set(botId, el as InstanceType<typeof V2InlineFieldRow>)
  } else {
    botNickRowRefs.delete(botId)
  }
}

const ownedBotById = computed<Record<string, BotDetail>>(() => {
  const map: Record<string, BotDetail> = {}
  for (const bot of botAdminStore.bots) {
    map[bot.botId] = bot
  }
  return map
})

const myGroupBots = computed<Array<{ bot: BotDetail; member: RoomMemberDto; config: RoomBotConfigItemDto | null }>>(
  () => {
    const result: Array<{ bot: BotDetail; member: RoomMemberDto; config: RoomBotConfigItemDto | null }> = []
    for (const member of members.value) {
      const owned = ownedBotById.value[member.userId]
      if (!owned) continue
      result.push({
        bot: owned,
        member,
        config: roomBotConfigsByBotId.value[owned.botId] ?? null
      })
    }
    return result
  }
)

const serverMyNickname = computed(
  () => members.value.find((m) => m.userId === currentUserId.value)?.nicknameInRoom ?? ''
)

const pendingConfirm = ref<GroupConfirmAction | null>(null)
const confirmBusy = ref(false)
const confirmError = ref<string | null>(null)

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

const resolveBotAvatarUrl = (bot: BotDetail): string | null => resolveAvatarDisplayUrl(bot.avatarUrl, apiBaseUrl.value)

const formatBotConfigSummary = (bot: BotDetail, config: RoomBotConfigItemDto | null): string => {
  const fw = config?.frameworkId ?? bot.frameworkId ?? '未指定框架'
  const model = config?.frameworkId ? (config.modelId ?? '框架默认') : (config?.modelId ?? bot.modelId ?? '框架默认')
  const effort = config?.reasoningEffort ?? (!config?.frameworkId && !config?.modelId ? bot.reasoningEffort : null)
  const cwdTag = config?.customCwd ? '自定义目录' : '默认目录'
  const parts = [fw, model]
  if (effort) parts.push(effort)
  parts.push(cwdTag)
  return parts.join(' · ')
}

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

const loadGroupBotConfigs = async () => {
  const seq = ++botConfigsLoadSeq
  const roomId = props.room.roomId
  if (!roomId || !sessionStore.isAuthenticated) {
    roomBotConfigsByBotId.value = {}
    return
  }
  try {
    const items = await chatStore.loadRoomBotConfigs(roomId)
    if (isUnmounted || seq !== botConfigsLoadSeq || props.room.roomId !== roomId) return
    const map: Record<string, RoomBotConfigItemDto> = {}
    for (const item of items) {
      map[item.botId] = item
    }
    roomBotConfigsByBotId.value = map
  } catch {
    // 非本人 Bot 或无配置时静默忽略
  }
}

watch([() => props.room.roomId, () => sessionStore.sessionEpoch, () => currentUserId.value], () => {
  scopeGen += 1
  groupNameSaveSeq += 1
  groupAvatarOpSeq += 1
  allMutedOpSeq += 1
  nicknameSaveSeq += 1
  confirmOpSeq += 1
  botConfigsLoadSeq += 1
  savingNickname.value = false
  myNicknameError.value = null
  myNicknameRowRef.value?.closeEdit(serverMyNickname.value)
  editingGroupName.value = false
  savingGroupName.value = false
  groupNameInput.value = props.room.name
  groupNameError.value = null
  avatarBusy.value = false
  togglingAllMuted.value = false
  showAllMutedTooltip.value = false
  configuringBot.value = null
  inviteModalOpen.value = false
  roomBotConfigsByBotId.value = {}
  botAvatarBusyById.value = {}
  botNameSavingById.value = {}
  botNameErrorById.value = {}
  botNickSavingById.value = {}
  botNickErrorById.value = {}
  for (const row of botNameRowRefs.values()) row.closeEdit()
  for (const row of botNickRowRefs.values()) row.closeEdit()
  pendingConfirm.value = null
  confirmBusy.value = false
  confirmError.value = null
  void chatStore.loadRoomMembers(props.room.roomId, { reset: true }).catch(() => {})
  ensureOwnBotsLoaded()
  void loadGroupBotConfigs()
})

watch(
  () => props.room.name,
  (val) => {
    if (!editingGroupName.value) {
      groupNameInput.value = val
    }
  }
)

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

const handleWindowKeydown = (event: KeyboardEvent) => {
  if (event.key === 'Escape') {
    if (showAllMutedTooltip.value) {
      showAllMutedTooltip.value = false
    } else if (pendingConfirm.value && !confirmBusy.value) {
      event.preventDefault()
      closePendingConfirm()
    }
  }
}

const handleWindowClick = () => {
  if (showAllMutedTooltip.value && !props.desktopLayout) {
    showAllMutedTooltip.value = false
  }
}

onMounted(() => {
  void chatStore.loadRoomMembers(props.room.roomId, { reset: true }).catch(() => {})
  ensureOwnBotsLoaded()
  void loadGroupBotConfigs()
  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', handleWindowKeydown)
    window.addEventListener('click', handleWindowClick)
  }
})

onBeforeUnmount(() => {
  isUnmounted = true
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', handleWindowKeydown)
    window.removeEventListener('click', handleWindowClick)
  }
})

const copyRoomId = async (accountId: string) => {
  const copied = await copyTextToClipboard(accountId)
  emit('feedback', {
    message: copied ? `账号 ID（${accountId}）已复制` : '复制失败，请手动选中复制',
    kind: copied ? 'info' : 'error'
  })
}

const startEditGroupName = () => {
  if (!perms.value.canEditGroupInfo) return
  groupNameInput.value = props.room.name
  groupNameError.value = null
  editingGroupName.value = true
  void nextTick(() => {
    groupNameInputRef.value?.focus()
    groupNameInputRef.value?.select()
  })
}

const cancelEditGroupName = () => {
  if (savingGroupName.value) return
  groupNameInput.value = props.room.name
  groupNameError.value = null
  editingGroupName.value = false
}

const saveGroupName = async () => {
  if (savingGroupName.value) return
  const trimmed = groupNameInput.value.trim()
  if (!trimmed) {
    groupNameError.value = '群名称不能为空'
    return
  }
  if (trimmed === props.room.name) {
    editingGroupName.value = false
    groupNameError.value = null
    return
  }
  const targetRoomId = props.room.roomId
  const capturedScope = scopeGen
  const opSeq = ++groupNameSaveSeq
  savingGroupName.value = true
  groupNameError.value = null
  const isCurrent = () =>
    !isUnmounted && capturedScope === scopeGen && opSeq === groupNameSaveSeq && props.room.roomId === targetRoomId
  try {
    await chatStore.updateGroupInfo(targetRoomId, { name: trimmed })
    if (!isCurrent()) return
    editingGroupName.value = false
    emit('feedback', { message: '群名称已更新', kind: 'info' })
  } catch (error) {
    if (!isCurrent()) return
    const msg = formatRoomSettingsError(error)
    groupNameError.value = msg
    emit('feedback', { message: msg, kind: 'error' })
  } finally {
    if (isCurrent()) {
      savingGroupName.value = false
    }
  }
}

const uploadGroupAvatar = async () => {
  if (avatarBusy.value) return
  const targetRoomId = props.room.roomId
  const capturedScope = scopeGen
  const opSeq = ++groupAvatarOpSeq
  avatarBusy.value = true
  const isCurrent = () =>
    !isUnmounted && capturedScope === scopeGen && opSeq === groupAvatarOpSeq && props.room.roomId === targetRoomId
  try {
    const ctx = getV2CoreContext()
    const files = await ctx.platform.file.pickFiles({
      accept: 'image',
      multiple: false,
      maxBytes: MAX_AVATAR_BYTES
    })
    if (!isCurrent() || files.length === 0) return
    await chatStore.updateGroupInfo(targetRoomId, { avatarFile: files[0] })
    if (!isCurrent()) return
    emit('feedback', { message: '群头像已更新', kind: 'info' })
  } catch (error) {
    if (!isCurrent()) return
    emit('feedback', { message: formatRoomSettingsError(error), kind: 'error' })
  } finally {
    if (isCurrent()) {
      avatarBusy.value = false
    }
  }
}

const clearGroupAvatar = async () => {
  const targetRoomId = props.room.roomId
  const capturedScope = scopeGen
  const opSeq = ++groupAvatarOpSeq
  const isCurrent = () =>
    !isUnmounted && capturedScope === scopeGen && opSeq === groupAvatarOpSeq && props.room.roomId === targetRoomId
  try {
    await chatStore.updateGroupInfo(targetRoomId, { avatarUrl: null })
    if (!isCurrent()) return
    emit('feedback', { message: '群头像已恢复默认', kind: 'info' })
  } catch (error) {
    if (!isCurrent()) return
    emit('feedback', { message: formatRoomSettingsError(error), kind: 'error' })
  }
}

const toggleAllMutedTooltip = () => {
  showAllMutedTooltip.value = !showAllMutedTooltip.value
}

const toggleAllMuted = async () => {
  if (togglingAllMuted.value) return
  const targetRoomId = props.room.roomId
  const capturedScope = scopeGen
  const opSeq = ++allMutedOpSeq
  togglingAllMuted.value = true
  const isCurrent = () =>
    !isUnmounted && capturedScope === scopeGen && opSeq === allMutedOpSeq && props.room.roomId === targetRoomId
  try {
    const nextVal = !props.room.allMuted
    await chatStore.setGroupAllMuted(targetRoomId, nextVal)
    if (!isCurrent()) return
    emit('feedback', { message: nextVal ? '已开启全员禁言' : '已关闭全员禁言', kind: 'info' })
  } catch (error) {
    if (!isCurrent()) return
    emit('feedback', { message: formatRoomSettingsError(error), kind: 'error' })
  } finally {
    if (isCurrent()) {
      togglingAllMuted.value = false
    }
  }
}

const saveMyNickname = async (draftValue: string) => {
  if (savingNickname.value) return
  myNicknameError.value = null
  const targetRoomId = props.room.roomId
  const capturedScope = scopeGen
  const requestSeq = ++nicknameSaveSeq
  savingNickname.value = true
  const isLatestForRoom = () =>
    !isUnmounted && capturedScope === scopeGen && requestSeq === nicknameSaveSeq && props.room.roomId === targetRoomId
  try {
    const res = await chatStore.updateMyRoomNickname(targetRoomId, draftValue)
    if (isLatestForRoom()) {
      myNicknameRowRef.value?.closeEdit(res.nicknameInRoom ?? '')
      emit('feedback', {
        message: res.nicknameInRoom ? '群昵称已更新' : '群昵称已清空，恢复个人昵称展示',
        kind: 'info'
      })
    }
  } catch (error) {
    if (isLatestForRoom()) {
      const msg = formatRoomSettingsError(error)
      myNicknameError.value = msg
      emit('feedback', { message: msg, kind: 'error' })
    }
  } finally {
    if (isLatestForRoom()) {
      savingNickname.value = false
    }
  }
}

const uploadBotGlobalAvatar = async (bot: BotDetail) => {
  if (botAvatarBusyById.value[bot.botId]) return
  const targetRoomId = props.room.roomId
  const targetBotId = bot.botId
  const capturedScope = scopeGen
  const opSeq = (botAvatarOpSeqById[targetBotId] ?? 0) + 1
  botAvatarOpSeqById[targetBotId] = opSeq
  botAvatarBusyById.value = { ...botAvatarBusyById.value, [targetBotId]: true }
  const isCurrent = () =>
    !isUnmounted &&
    capturedScope === scopeGen &&
    botAvatarOpSeqById[targetBotId] === opSeq &&
    props.room.roomId === targetRoomId
  try {
    const ctx = getV2CoreContext()
    const files = await ctx.platform.file.pickFiles({
      accept: 'image',
      multiple: false,
      maxBytes: MAX_AVATAR_BYTES
    })
    if (!isCurrent() || files.length === 0) return
    await botAdminStore.updateBot(targetBotId, { avatarFile: files[0] })
    // 组件层联动刷新群成员缓存，严守 Layer 2 botAdmin 不反向 import Layer 3 chat
    await chatStore.loadRoomMembers(targetRoomId, { reset: true }).catch(() => {})
    if (!isCurrent()) return
    emit('feedback', { message: `已全局更新「${bot.displayName}」头像`, kind: 'info' })
  } catch (error) {
    if (!isCurrent()) return
    emit('feedback', { message: formatHostRpcError(error), kind: 'error' })
  } finally {
    if (isCurrent()) {
      const next = { ...botAvatarBusyById.value }
      delete next[targetBotId]
      botAvatarBusyById.value = next
    }
  }
}

const saveBotGlobalName = async (botId: string, nextName: string) => {
  const trimmed = nextName.trim()
  if (!trimmed || botNameSavingById.value[botId]) return
  const targetRoomId = props.room.roomId
  const targetBotId = botId
  const capturedScope = scopeGen
  const opSeq = (botNameOpSeqById[targetBotId] ?? 0) + 1
  botNameOpSeqById[targetBotId] = opSeq
  botNameSavingById.value = { ...botNameSavingById.value, [targetBotId]: true }
  botNameErrorById.value = { ...botNameErrorById.value, [targetBotId]: null }
  const isCurrent = () =>
    !isUnmounted &&
    capturedScope === scopeGen &&
    botNameOpSeqById[targetBotId] === opSeq &&
    props.room.roomId === targetRoomId
  try {
    const updated = await botAdminStore.updateBot(targetBotId, { displayName: trimmed })
    // 组件层同步刷新群成员缓存
    await chatStore.loadRoomMembers(targetRoomId, { reset: true }).catch(() => {})
    if (!isCurrent()) return
    botNameRowRefs.get(targetBotId)?.closeEdit(updated.displayName)
    emit('feedback', { message: `已全局更新助手名称为「${updated.displayName}」`, kind: 'info' })
  } catch (error) {
    if (!isCurrent()) return
    const msg = formatHostRpcError(error)
    botNameErrorById.value = { ...botNameErrorById.value, [targetBotId]: msg }
    emit('feedback', { message: msg, kind: 'error' })
  } finally {
    if (isCurrent()) {
      const next = { ...botNameSavingById.value }
      delete next[targetBotId]
      botNameSavingById.value = next
    }
  }
}

const saveBotGroupNickname = async (botId: string, nextNick: string) => {
  if (botNickSavingById.value[botId]) return
  const targetRoomId = props.room.roomId
  const targetBotId = botId
  const capturedScope = scopeGen
  const opSeq = (botNickOpSeqById[targetBotId] ?? 0) + 1
  botNickOpSeqById[targetBotId] = opSeq
  botNickSavingById.value = { ...botNickSavingById.value, [targetBotId]: true }
  botNickErrorById.value = { ...botNickErrorById.value, [targetBotId]: null }
  const isCurrent = () =>
    !isUnmounted &&
    capturedScope === scopeGen &&
    botNickOpSeqById[targetBotId] === opSeq &&
    props.room.roomId === targetRoomId
  try {
    const res = await chatStore.updateGroupBotNickname(targetRoomId, targetBotId, nextNick)
    if (!isCurrent()) return
    botNickRowRefs.get(targetBotId)?.closeEdit(res.nicknameInRoom ?? '')
    emit('feedback', {
      message: res.nicknameInRoom ? 'Bot 群昵称已更新' : 'Bot 群昵称已恢复默认',
      kind: 'info'
    })
  } catch (error) {
    if (!isCurrent()) return
    const msg = formatRoomSettingsError(error)
    botNickErrorById.value = { ...botNickErrorById.value, [targetBotId]: msg }
    emit('feedback', { message: msg, kind: 'error' })
  } finally {
    if (isCurrent()) {
      const next = { ...botNickSavingById.value }
      delete next[targetBotId]
      botNickSavingById.value = next
    }
  }
}

const openBotConfigModal = (bot: BotDetail) => {
  configuringBot.value = bot
}

const handleBotConfigSaved = (updated: UpdateRoomBotConfigResponseDto) => {
  const prev = roomBotConfigsByBotId.value[updated.botId]
  roomBotConfigsByBotId.value = {
    ...roomBotConfigsByBotId.value,
    [updated.botId]: {
      botId: updated.botId,
      customCwd: updated.customCwd,
      frameworkId: updated.frameworkId,
      modelId: updated.modelId,
      reasoningEffort: updated.reasoningEffort,
      configGeneration: updated.configGeneration,
      workspaceGeneration: updated.workspaceGeneration,
      hasConversation: prev?.hasConversation ?? false,
      updatedAt: updated.updatedAt ?? null
    }
  }
  emit('feedback', { message: '群内助手配置已保存', kind: 'info' })
}

const handleInvitedFromSettings = (summary: InviteBatchSummary) => {
  emit('feedback', { message: summary.summaryText, kind: 'info' })
  void loadGroupBotConfigs()
}

const requestRemoveMember = (member: RoomMemberDto) => {
  confirmError.value = null
  pendingConfirm.value = {
    kind: 'remove-member',
    targetUserId: member.userId,
    targetName: resolveRoomDisplayName(member.nicknameInRoom, member.user.displayName)
  }
}

const requestTransferOwner = (member: RoomMemberDto) => {
  confirmError.value = null
  pendingConfirm.value = {
    kind: 'transfer-owner',
    targetUserId: member.userId,
    targetName: resolveRoomDisplayName(member.nicknameInRoom, member.user.displayName)
  }
}

const requestLeaveGroup = () => {
  confirmError.value = null
  pendingConfirm.value = { kind: 'leave' }
}

const requestDissolveGroup = () => {
  confirmError.value = null
  pendingConfirm.value = { kind: 'dissolve' }
}

const executePendingConfirm = async () => {
  const action = pendingConfirm.value
  if (!action || confirmBusy.value) return
  const targetRoomId = props.room.roomId
  const capturedScope = scopeGen
  const opSeq = ++confirmOpSeq
  confirmError.value = null
  confirmBusy.value = true
  const isCurrent = () =>
    !isUnmounted && capturedScope === scopeGen && opSeq === confirmOpSeq && props.room.roomId === targetRoomId
  try {
    if (action.kind === 'remove-member') {
      await chatStore.removeMember(targetRoomId, action.targetUserId)
      if (!isCurrent()) return
      pendingConfirm.value = null
      confirmError.value = null
      emit('feedback', { message: '已移出该成员', kind: 'info' })
    } else if (action.kind === 'transfer-owner') {
      await chatStore.transferGroupOwner(targetRoomId, action.targetUserId)
      if (!isCurrent()) return
      pendingConfirm.value = null
      confirmError.value = null
      emit('feedback', { message: `已将群主转让给「${action.targetName}」`, kind: 'info' })
    } else if (action.kind === 'leave') {
      await chatStore.leaveGroup(targetRoomId)
      if (!isCurrent()) return
      pendingConfirm.value = null
      confirmError.value = null
      emit('left-room')
    } else {
      await chatStore.dissolveGroup(targetRoomId)
      if (!isCurrent()) return
      pendingConfirm.value = null
      confirmError.value = null
      emit('left-room')
    }
  } catch (error) {
    if (!isCurrent()) return
    const errMessage = formatRoomSettingsError(error)
    confirmError.value = errMessage
    emit('feedback', { message: errMessage, kind: 'error' })
  } finally {
    if (isCurrent()) {
      confirmBusy.value = false
    }
  }
}
</script>
