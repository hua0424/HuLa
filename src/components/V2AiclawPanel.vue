<template>
  <section
    class="flex flex-col h-full min-h-0 overflow-y-auto bg-#ffffff p-12px gap-12px box-border"
    data-testid="v2-aiclaw-panel">
    <header class="flex items-center justify-between gap-8px shrink-0">
      <h2 class="text-15px font-600 m-0 text-#111827">Aiclaw 管理</h2>
      <div class="flex items-center gap-6px">
        <button
          type="button"
          class="px-8px py-4px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-12px text-#374151 cursor-pointer"
          data-testid="v2-aiclaw-refresh"
          aria-label="刷新 Aiclaw 实例列表"
          :disabled="aiclawStore.loadingInstances"
          @click="refreshInstances">
          {{ aiclawStore.loadingInstances ? '加载中...' : '刷新' }}
        </button>
        <button
          type="button"
          class="px-10px py-4px rounded-6px bg-#2563eb text-#ffffff border-0 text-12px font-600 cursor-pointer"
          data-testid="v2-aiclaw-open-create"
          aria-label="新建 Aiclaw 实例"
          @click="openCreateForm">
          新建实例
        </button>
      </div>
    </header>

    <div
      v-if="feedback"
      class="px-10px py-8px rounded-8px bg-#eff6ff text-#1d4ed8 text-12px"
      data-testid="v2-aiclaw-feedback">
      {{ feedback }}
    </div>

    <div
      v-if="actionError || aiclawStore.instancesError"
      class="px-10px py-8px rounded-8px bg-#fef2f2 text-#b91c1c text-12px"
      data-testid="v2-aiclaw-error">
      {{ actionError || aiclawStore.instancesError }}
    </div>

    <!-- 一次性密钥展示横幅（关闭/刷新/切号即清除，不再明文回显） -->
    <div
      v-if="aiclawStore.lastIssuedSecret"
      class="border border-solid border-#f59e0b rounded-10px bg-#fffbeb p-10px flex flex-col gap-6px"
      data-testid="v2-aiclaw-secret-banner">
      <div class="text-12px font-600 text-#92400e">
        新实例密钥（{{ aiclawStore.lastIssuedSecret.displayName }} / {{ aiclawStore.lastIssuedSecret.aiclawId }}）
      </div>
      <div class="text-11px text-#b45309">仅本次明文展示，关闭、刷新或切号后将不再显示，请立即妥善保存。</div>
      <code
        class="px-8px py-6px rounded-6px bg-#ffffff border border-solid border-#fcd34d text-11px text-#111827 break-all select-all"
        data-testid="v2-aiclaw-secret-value">
        {{ aiclawStore.lastIssuedSecret.instanceSecret }}
      </code>
      <div class="flex items-center gap-6px">
        <button
          type="button"
          class="px-10px py-4px rounded-6px bg-#d97706 text-#ffffff border-0 text-12px cursor-pointer"
          data-testid="v2-aiclaw-secret-copy"
          aria-label="复制新实例密钥"
          @click="copyIssuedSecret">
          复制密钥
        </button>
        <button
          type="button"
          class="px-10px py-4px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-12px text-#374151 cursor-pointer"
          data-testid="v2-aiclaw-secret-dismiss"
          aria-label="关闭密钥提示"
          @click="dismissIssuedSecret">
          我已保存，关闭
        </button>
      </div>
    </div>

    <!-- 新建 / 编辑实例表单 -->
    <form
      v-if="formMode !== null"
      class="border border-solid border-#dbeafe rounded-10px bg-#f8fafc p-10px flex flex-col gap-8px"
      data-testid="v2-aiclaw-form"
      @submit.prevent="submitForm">
      <div class="flex items-center justify-between gap-8px">
        <h3 class="text-13px font-600 m-0 text-#111827">
          {{ formMode === 'create' ? '新建 Aiclaw 实例' : '编辑 Aiclaw 实例' }}
        </h3>
        <span
          v-if="formMode === 'edit' && editingConfigVersion"
          class="text-11px text-#475569"
          data-testid="v2-aiclaw-form-config-version">
          配置版本 v{{ editingConfigVersion }}
        </span>
      </div>

      <label class="flex flex-col gap-4px text-12px text-#374151">
        <span>名称（必填，≤100字）</span>
        <input
          v-model="formDisplayName"
          type="text"
          maxlength="100"
          class="rounded-6px border border-solid border-#d1d5db bg-#ffffff px-8px py-6px text-13px text-#111827"
          placeholder="例如：代码助手"
          data-testid="v2-aiclaw-form-name"
          aria-label="Aiclaw 实例名称" />
      </label>

      <div class="flex flex-col gap-4px text-12px text-#374151">
        <span>持久头像（≤2 MiB 图片）</span>
        <div class="flex items-center gap-8px flex-wrap">
          <div
            class="w-36px h-36px rounded-full bg-#dbeafe text-#1d4ed8 flex items-center justify-center overflow-hidden text-13px font-600 shrink-0">
            <img
              v-if="formAvatarPreviewUrl"
              :src="formAvatarPreviewUrl"
              alt="实例头像预览"
              class="w-full h-full object-cover"
              data-testid="v2-aiclaw-form-avatar-img" />
            <span v-else>{{ (formDisplayName || 'A').slice(0, 1).toUpperCase() }}</span>
          </div>
          <button
            type="button"
            class="px-8px py-4px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-12px text-#374151 cursor-pointer"
            data-testid="v2-aiclaw-form-avatar-upload"
            aria-label="选择实例头像图片"
            :disabled="submitting"
            @click="pickInstanceAvatar">
            {{ pendingAvatarFile ? `已选：${pendingAvatarFile.name}` : '上传头像' }}
          </button>
          <button
            v-if="formAvatarUrl || pendingAvatarFile"
            type="button"
            class="px-8px py-4px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-12px text-#6b7280 cursor-pointer"
            data-testid="v2-aiclaw-form-avatar-clear"
            aria-label="清除实例头像"
            :disabled="submitting"
            @click="clearFormAvatar">
            清除头像
          </button>
        </div>
      </div>

      <label class="flex flex-col gap-4px text-12px text-#374151">
        <span>人设 Persona（变更将递增 configVersion 并同步在线插件）</span>
        <textarea
          v-model="formPersona"
          rows="3"
          class="rounded-6px border border-solid border-#d1d5db bg-#ffffff p-8px text-12px text-#111827 resize-y box-border"
          placeholder="输入角色设定、回复风格或约束..."
          data-testid="v2-aiclaw-form-persona"
          aria-label="Aiclaw 人设配置" />
      </label>

      <label class="inline-flex items-center gap-6px text-12px text-#374151 cursor-pointer">
        <input v-model="formEnabled" type="checkbox" data-testid="v2-aiclaw-form-enabled" aria-label="启用该实例" />
        <span>启用实例</span>
      </label>

      <div class="flex items-center gap-8px">
        <button
          type="submit"
          class="px-12px py-6px rounded-6px bg-#2563eb text-#ffffff border-0 text-12px font-600 cursor-pointer disabled:opacity-50"
          data-testid="v2-aiclaw-form-submit"
          aria-label="保存实例配置"
          :disabled="submitting || !formDisplayName.trim()">
          {{ submitting ? '保存中...' : '保存' }}
        </button>
        <button
          type="button"
          class="px-10px py-6px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-12px text-#374151 cursor-pointer"
          data-testid="v2-aiclaw-form-cancel"
          aria-label="取消编辑实例"
          :disabled="submitting"
          @click="closeForm">
          取消
        </button>
      </div>
    </form>

    <!-- 实例列表 -->
    <div
      v-if="aiclawStore.loadingInstances && aiclawStore.instances.length === 0"
      class="py-20px text-center text-12px text-#6b7280"
      data-testid="v2-aiclaw-loading">
      正在加载 Aiclaw 实例...
    </div>

    <div
      v-else-if="aiclawStore.instances.length === 0"
      class="py-20px text-center text-12px text-#6b7280 border border-dashed border-#cbd5e1 rounded-10px"
      data-testid="v2-aiclaw-empty">
      暂无 Aiclaw 实例，点击右上角「新建实例」创建
    </div>

    <div v-else class="flex flex-col gap-10px" data-testid="v2-aiclaw-list">
      <article
        v-for="inst in aiclawStore.instances"
        :key="inst.aiclawId"
        class="border border-solid border-#e5e7eb rounded-10px p-10px flex flex-col gap-8px bg-#ffffff"
        :data-testid="`v2-aiclaw-item-${inst.aiclawId}`">
        <div class="flex items-start gap-10px">
          <div
            class="w-36px h-36px rounded-full bg-#dbeafe text-#1d4ed8 flex items-center justify-center overflow-hidden text-14px font-600 shrink-0">
            <img
              v-if="resolveInstanceAvatar(inst.avatarUrl)"
              :src="resolveInstanceAvatar(inst.avatarUrl)!"
              :alt="inst.displayName"
              class="w-full h-full object-cover"
              :data-testid="`v2-aiclaw-avatar-${inst.aiclawId}`" />
            <span v-else>{{ (inst.displayName || 'A').slice(0, 1).toUpperCase() }}</span>
          </div>
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-6px flex-wrap">
              <span class="text-13px font-600 text-#111827 truncate" :data-testid="`v2-aiclaw-name-${inst.aiclawId}`">
                {{ inst.displayName }}
              </span>
              <span
                class="px-5px py-1px rounded-4px text-10px font-600"
                :class="inst.enabled ? 'bg-#dcfce7 text-#166534' : 'bg-#f3f4f6 text-#6b7280'"
                :data-testid="`v2-aiclaw-status-${inst.aiclawId}`">
                {{ inst.enabled ? '已启用' : '已停用' }}
              </span>
              <span
                class="px-5px py-1px rounded-4px bg-#eff6ff text-#1d4ed8 text-10px"
                :data-testid="`v2-aiclaw-version-${inst.aiclawId}`">
                v{{ inst.configVersion }}
              </span>
            </div>
            <div class="flex items-center gap-6px flex-wrap mt-2px">
              <code
                class="text-11px text-#6b7280 break-all select-all"
                :data-testid="`v2-aiclaw-account-id-${inst.aiclawId}`">
                {{ inst.aiclawId }}
              </code>
              <button
                type="button"
                class="px-6px py-1px rounded-4px border border-solid border-#d1d5db bg-#ffffff text-10px text-#374151 cursor-pointer shrink-0"
                :data-testid="`v2-aiclaw-copy-id-${inst.aiclawId}`"
                aria-label="复制 Aiclaw 账号 ID"
                @click="copyAiclawId(inst.aiclawId)">
                复制 ID
              </button>
            </div>
            <div
              v-if="inst.persona"
              class="text-11px text-#4b5563 mt-4px line-clamp-2 break-words"
              :data-testid="`v2-aiclaw-persona-${inst.aiclawId}`">
              {{ inst.persona }}
            </div>
          </div>
        </div>

        <div class="flex flex-wrap items-center gap-6px">
          <button
            v-if="inst.enabled && !isInstanceFriend(inst.aiclawId)"
            type="button"
            class="px-8px py-3px rounded-6px border border-solid border-#0f766e bg-#0f766e text-11px text-#ffffff cursor-pointer disabled:opacity-50"
            :data-testid="`v2-aiclaw-add-friend-${inst.aiclawId}`"
            aria-label="添加为好友"
            :disabled="busyInstanceId === inst.aiclawId"
            @click="handleAddFriend(inst)">
            {{ addingFriendId === inst.aiclawId ? '添加中...' : '加好友' }}
          </button>
          <span
            v-else-if="isInstanceFriend(inst.aiclawId)"
            class="px-8px py-3px rounded-6px border border-solid border-#a7f3d0 bg-#ecfdf5 text-11px text-#047857 font-600"
            :data-testid="`v2-aiclaw-friend-badge-${inst.aiclawId}`">
            已是好友
          </span>
          <button
            type="button"
            class="px-8px py-3px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-11px text-#374151 cursor-pointer"
            :data-testid="`v2-aiclaw-edit-${inst.aiclawId}`"
            aria-label="编辑实例资料与人设"
            @click="openEditForm(inst)">
            编辑
          </button>
          <button
            type="button"
            class="px-8px py-3px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-11px text-#374151 cursor-pointer"
            :data-testid="`v2-aiclaw-toggle-${inst.aiclawId}`"
            :aria-label="inst.enabled ? '停用实例' : '启用实例'"
            :disabled="busyInstanceId === inst.aiclawId"
            @click="handleToggleEnabled(inst)">
            {{ inst.enabled ? '停用' : '启用' }}
          </button>
          <button
            type="button"
            class="px-8px py-3px rounded-6px border border-solid border-#f59e0b bg-#fffbeb text-11px text-#b45309 cursor-pointer"
            :data-testid="`v2-aiclaw-rotate-${inst.aiclawId}`"
            aria-label="轮换实例密钥"
            :disabled="busyInstanceId === inst.aiclawId"
            @click="handleRotateSecret(inst)">
            轮换密钥
          </button>
          <button
            type="button"
            class="px-8px py-3px rounded-6px border border-solid border-#93c5fd bg-#eff6ff text-11px text-#1d4ed8 cursor-pointer"
            :data-testid="`v2-aiclaw-history-${inst.aiclawId}`"
            aria-label="查看在线框架历史"
            @click="openHistory(inst)">
            框架历史
          </button>
          <button
            type="button"
            class="px-8px py-3px rounded-6px border border-solid border-#fca5a5 bg-#ffffff text-11px text-#dc2626 cursor-pointer"
            :data-testid="`v2-aiclaw-delete-${inst.aiclawId}`"
            aria-label="删除实例"
            @click="confirmDeleteId = inst.aiclawId">
            删除
          </button>
        </div>

        <!-- 删除二次确认 -->
        <div
          v-if="confirmDeleteId === inst.aiclawId"
          class="p-8px rounded-6px bg-#fef2f2 border border-solid border-#fca5a5 flex flex-col gap-6px"
          :data-testid="`v2-aiclaw-delete-box-${inst.aiclawId}`">
          <div class="text-11px text-#991b1b">
            确认软删除「{{ inst.displayName }}」？删除后将立即断开插件并禁止再触发。
          </div>
          <div class="flex items-center gap-6px">
            <button
              type="button"
              class="px-8px py-3px rounded-4px bg-#dc2626 text-#ffffff border-0 text-11px cursor-pointer"
              :data-testid="`v2-aiclaw-delete-confirm-${inst.aiclawId}`"
              aria-label="确认删除实例"
              :disabled="busyInstanceId === inst.aiclawId"
              @click="handleConfirmDelete(inst.aiclawId)">
              确认删除
            </button>
            <button
              type="button"
              class="px-8px py-3px rounded-4px border border-solid border-#d1d5db bg-#ffffff text-11px text-#374151 cursor-pointer"
              :data-testid="`v2-aiclaw-delete-cancel-${inst.aiclawId}`"
              aria-label="取消删除实例"
              @click="confirmDeleteId = null">
              取消
            </button>
          </div>
        </div>
      </article>
    </div>

    <!-- 主人在线只读框架历史浏览（严格纯内存，不落盘） -->
    <div
      v-if="aiclawStore.historyAiclawId"
      class="border border-solid border-#cbd5e1 rounded-10px bg-#f8fafc p-10px flex flex-col gap-8px"
      data-testid="v2-aiclaw-history-panel">
      <div class="flex items-center justify-between gap-6px">
        <div class="min-w-0">
          <h3 class="text-13px font-600 m-0 text-#111827 truncate">在线框架历史（{{ historyInstanceLabel }}）</h3>
          <div class="text-10px text-#64748b mt-2px">
            仅当前主人内存态只读浏览，切换账号或退出即刻清空，不落本地磁盘。
          </div>
        </div>
        <div class="flex items-center gap-4px shrink-0">
          <button
            type="button"
            class="px-6px py-3px rounded-4px border border-solid border-#d1d5db bg-#ffffff text-11px text-#374151 cursor-pointer"
            data-testid="v2-aiclaw-history-sessions-refresh"
            aria-label="刷新框架会话列表"
            :disabled="aiclawStore.loadingHistorySessions"
            @click="reloadHistorySessions">
            刷新
          </button>
          <button
            type="button"
            class="px-6px py-3px rounded-4px border border-solid border-#d1d5db bg-#ffffff text-11px text-#374151 cursor-pointer"
            data-testid="v2-aiclaw-history-close"
            aria-label="关闭框架历史浏览"
            @click="aiclawStore.clearHistory()">
            关闭
          </button>
        </div>
      </div>

      <!-- 会话列表区 -->
      <div class="flex flex-col gap-6px">
        <div class="text-11px font-600 text-#475569">框架会话列表</div>
        <div
          v-if="aiclawStore.historySessionsError"
          class="px-8px py-6px rounded-6px bg-#fef2f2 text-#b91c1c text-11px"
          data-testid="v2-aiclaw-history-sessions-error">
          {{ aiclawStore.historySessionsError.message }}
        </div>
        <div
          v-else-if="aiclawStore.loadingHistorySessions && aiclawStore.historySessions.length === 0"
          class="text-11px text-#6b7280"
          data-testid="v2-aiclaw-history-sessions-loading">
          正在拉取在线框架会话...
        </div>
        <div
          v-else-if="aiclawStore.historySessions.length === 0"
          class="text-11px text-#6b7280"
          data-testid="v2-aiclaw-history-sessions-empty">
          暂无框架会话记录
        </div>
        <div v-else class="flex flex-col gap-4px">
          <button
            v-for="sess in aiclawStore.historySessions"
            :key="sess.sessionRef"
            type="button"
            class="text-left px-8px py-6px rounded-6px border border-solid text-11px cursor-pointer break-all"
            :class="
              aiclawStore.selectedHistorySessionRef === sess.sessionRef
                ? 'border-#2563eb bg-#eff6ff text-#1d4ed8 font-600'
                : 'border-#e5e7eb bg-#ffffff text-#111827'
            "
            :data-testid="`v2-aiclaw-history-session-${sess.sessionRef}`"
            @click="selectHistorySession(sess.sessionRef)">
            <div>{{ sess.title || sess.sessionRef }}</div>
            <div v-if="sess.roomId" class="text-10px text-#64748b">房间：{{ sess.roomId }}</div>
          </button>
          <button
            v-if="aiclawStore.historySessionsNextCursor"
            type="button"
            class="self-start px-8px py-3px rounded-4px border border-solid border-#d1d5db bg-#ffffff text-11px text-#2563eb cursor-pointer"
            data-testid="v2-aiclaw-history-sessions-more"
            aria-label="加载更多框架会话"
            :disabled="aiclawStore.loadingHistorySessions"
            @click="loadMoreHistorySessions">
            {{ aiclawStore.loadingHistorySessions ? '加载中...' : '加载更多会话' }}
          </button>
        </div>
      </div>

      <!-- 会话记录详情区 -->
      <div
        v-if="aiclawStore.selectedHistorySessionRef"
        class="border-t border-solid border-#e2e8f0 pt-8px flex flex-col gap-6px"
        data-testid="v2-aiclaw-history-records-section">
        <div class="text-11px font-600 text-#475569 break-all">
          会话记录：{{ aiclawStore.selectedHistorySessionRef }}
        </div>
        <div
          v-if="aiclawStore.historyRecordsError"
          class="px-8px py-6px rounded-6px bg-#fef2f2 text-#b91c1c text-11px"
          data-testid="v2-aiclaw-history-records-error">
          {{ aiclawStore.historyRecordsError.message }}
        </div>
        <div
          v-else-if="aiclawStore.loadingHistoryRecords && aiclawStore.historyRecords.length === 0"
          class="text-11px text-#6b7280"
          data-testid="v2-aiclaw-history-records-loading">
          正在加载会话记录...
        </div>
        <div
          v-else-if="aiclawStore.historyRecords.length === 0"
          class="text-11px text-#6b7280"
          data-testid="v2-aiclaw-history-records-empty">
          该会话暂无记录
        </div>
        <div v-else class="flex flex-col gap-6px">
          <div
            v-for="(rec, idx) in aiclawStore.historyRecords"
            :key="`${rec.runId ?? 'rec'}-${rec.at ?? idx}-${idx}`"
            class="p-8px rounded-6px bg-#ffffff border border-solid border-#e5e7eb text-11px flex flex-col gap-3px"
            :data-testid="`v2-aiclaw-history-record-${idx}`">
            <div class="flex items-center justify-between gap-6px text-10px text-#64748b flex-wrap">
              <span>{{ rec.state || rec.role || 'RECORD' }}</span>
              <span v-if="rec.runId" class="truncate">run: {{ rec.runId }}</span>
              <span v-if="rec.at">{{ rec.at }}</span>
            </div>
            <div v-if="rec.text" class="text-12px text-#111827 whitespace-pre-wrap break-words">{{ rec.text }}</div>
            <div v-if="rec.inChatWindow === false" class="text-10px text-#b45309">
              已超出聊天室窗口，仅框架侧只读可见
            </div>
          </div>
          <button
            v-if="aiclawStore.historyRecordsNextCursor"
            type="button"
            class="self-start px-8px py-3px rounded-4px border border-solid border-#d1d5db bg-#ffffff text-11px text-#2563eb cursor-pointer"
            data-testid="v2-aiclaw-history-records-more"
            aria-label="加载更多会话记录"
            :disabled="aiclawStore.loadingHistoryRecords"
            @click="loadMoreHistoryRecords">
            {{ aiclawStore.loadingHistoryRecords ? '加载中...' : '加载更多记录' }}
          </button>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { resolveV2Endpoints } from '@/config/deployment'
import { resolveAvatarDisplayUrl } from '@/core/api'
import { copyTextToClipboard } from '@/core/clipboard'
import { getV2CoreContext } from '@/core/context'
import { useV2AiclawStore } from '@/core/stores/aiclaw'
import { useV2ContactsStore } from '@/core/stores/contacts'
import { useV2SessionStore } from '@/core/stores/session'
import type { AiclawInstanceDto } from '@/core/types'
import { MAX_AVATAR_BYTES, type PickedFile } from '@/platform/contracts/file'
import { SessionEpochStaleError } from '@/platform/contracts/http'

const sessionStore = useV2SessionStore()
const aiclawStore = useV2AiclawStore()
const contactsStore = useV2ContactsStore()

const feedback = ref<string | null>(null)
const actionError = ref<string | null>(null)
const submitting = ref(false)
const busyInstanceId = ref<string | null>(null)
const addingFriendId = ref<string | null>(null)
const confirmDeleteId = ref<string | null>(null)

const formMode = ref<'create' | 'edit' | null>(null)
const editingId = ref<string | null>(null)
const editingConfigVersion = ref<string | null>(null)
const editingOriginalPersona = ref('')
const formDisplayName = ref('')
const formPersona = ref('')
const formEnabled = ref(true)
const formAvatarUrl = ref<string | null>(null)
const formAvatarCleared = ref(false)
const pendingAvatarFile = ref<PickedFile | null>(null)

const apiBaseUrl = computed(() => {
  try {
    const ctx = getV2CoreContext()
    return resolveV2Endpoints({ runtimePlatform: ctx.platform.runtime.runtimePlatform }).apiBaseUrl
  } catch {
    return '/api'
  }
})

const resolveInstanceAvatar = (avatarUrl: string | null | undefined): string | null => {
  return resolveAvatarDisplayUrl(avatarUrl, apiBaseUrl.value)
}

const formAvatarPreviewUrl = computed<string | null>(() => {
  if (formAvatarCleared.value) return null
  return resolveInstanceAvatar(formAvatarUrl.value)
})

const historyInstanceLabel = computed(() => {
  const id = aiclawStore.historyAiclawId
  if (!id) return ''
  return aiclawStore.instances.find((i) => i.aiclawId === id)?.displayName || id
})

const isInstanceFriend = (aiclawId: string) => Boolean(contactsStore.contactByUserId[aiclawId])

const resetLocalUiState = () => {
  feedback.value = null
  actionError.value = null
  submitting.value = false
  busyInstanceId.value = null
  addingFriendId.value = null
  confirmDeleteId.value = null
  formMode.value = null
  editingId.value = null
  editingConfigVersion.value = null
  editingOriginalPersona.value = ''
  formDisplayName.value = ''
  formPersona.value = ''
  formEnabled.value = true
  formAvatarUrl.value = null
  formAvatarCleared.value = false
  pendingAvatarFile.value = null
}

watch(
  () => sessionStore.sessionEpoch,
  () => {
    resetLocalUiState()
  }
)

onMounted(() => {
  if (sessionStore.isAuthenticated) {
    void aiclawStore.loadInstances().catch(() => {})
  }
})

onBeforeUnmount(() => {
  // 关闭面板即不再明文回显一次性密钥
  aiclawStore.clearIssuedSecret()
})

const refreshInstances = async () => {
  feedback.value = null
  actionError.value = null
  try {
    await aiclawStore.loadInstances()
  } catch (error) {
    actionError.value = error instanceof Error ? error.message : String(error)
  }
}

const openCreateForm = () => {
  feedback.value = null
  actionError.value = null
  formMode.value = 'create'
  editingId.value = null
  editingConfigVersion.value = null
  editingOriginalPersona.value = ''
  formDisplayName.value = ''
  formPersona.value = ''
  formEnabled.value = true
  formAvatarUrl.value = null
  formAvatarCleared.value = false
  pendingAvatarFile.value = null
}

const openEditForm = (inst: AiclawInstanceDto) => {
  feedback.value = null
  actionError.value = null
  formMode.value = 'edit'
  editingId.value = inst.aiclawId
  editingConfigVersion.value = inst.configVersion
  formDisplayName.value = inst.displayName
  const initialPersona = inst.persona ?? ''
  editingOriginalPersona.value = initialPersona
  formPersona.value = initialPersona
  formEnabled.value = inst.enabled
  formAvatarUrl.value = inst.avatarUrl ?? null
  formAvatarCleared.value = false
  pendingAvatarFile.value = null
}

const closeForm = () => {
  formMode.value = null
  editingId.value = null
  editingConfigVersion.value = null
  editingOriginalPersona.value = ''
  pendingAvatarFile.value = null
  formAvatarCleared.value = false
}

const pickInstanceAvatar = async () => {
  actionError.value = null
  try {
    const ctx = getV2CoreContext()
    const files = await ctx.platform.file.pickFiles({
      accept: 'image',
      multiple: false,
      maxBytes: MAX_AVATAR_BYTES
    })
    if (files.length === 0) return
    pendingAvatarFile.value = files[0]
    formAvatarCleared.value = false
  } catch (error) {
    actionError.value = error instanceof Error ? error.message : String(error)
  }
}

const clearFormAvatar = () => {
  pendingAvatarFile.value = null
  formAvatarUrl.value = null
  formAvatarCleared.value = true
}

const submitForm = async () => {
  if (submitting.value) return
  submitting.value = true
  feedback.value = null
  actionError.value = null
  try {
    if (formMode.value === 'create') {
      const created = await aiclawStore.createInstance({
        displayName: formDisplayName.value,
        persona: formPersona.value,
        enabled: formEnabled.value,
        avatarFile: pendingAvatarFile.value
      })
      feedback.value = `已创建实例「${created.displayName}」(v${created.configVersion})`
      closeForm()
    } else if (formMode.value === 'edit' && editingId.value) {
      const personaChanged = formPersona.value !== editingOriginalPersona.value
      const updated = await aiclawStore.updateInstance(editingId.value, {
        displayName: formDisplayName.value,
        ...(personaChanged ? { persona: formPersona.value } : {}),
        enabled: formEnabled.value,
        ...(pendingAvatarFile.value
          ? { avatarFile: pendingAvatarFile.value }
          : formAvatarCleared.value
            ? { avatarUrl: null }
            : {})
      })
      editingConfigVersion.value = updated.configVersion
      feedback.value = `已更新实例「${updated.displayName}」(v${updated.configVersion})`
      closeForm()
    }
  } catch (error) {
    actionError.value = error instanceof Error ? error.message : String(error)
  } finally {
    submitting.value = false
  }
}

const handleAddFriend = async (inst: AiclawInstanceDto) => {
  if (!inst.enabled || isInstanceFriend(inst.aiclawId) || busyInstanceId.value !== null) return
  const epoch = sessionStore.sessionEpoch
  busyInstanceId.value = inst.aiclawId
  addingFriendId.value = inst.aiclawId
  feedback.value = null
  actionError.value = null
  try {
    const res = await contactsStore.sendFriendRequest(inst.aiclawId)
    if (sessionStore.sessionEpoch !== epoch) return
    feedback.value = res.autoAccepted
      ? `已将「${inst.displayName}」添加为好友，可在好友列表发起私聊`
      : `已向「${inst.displayName}」发送好友申请`
  } catch (error) {
    if (error instanceof SessionEpochStaleError || sessionStore.sessionEpoch !== epoch) return
    actionError.value = error instanceof Error ? error.message : String(error)
  } finally {
    if (sessionStore.sessionEpoch === epoch) {
      busyInstanceId.value = null
      addingFriendId.value = null
    }
  }
}

const handleToggleEnabled = async (inst: AiclawInstanceDto) => {
  if (busyInstanceId.value) return
  busyInstanceId.value = inst.aiclawId
  feedback.value = null
  actionError.value = null
  try {
    const updated = await aiclawStore.toggleInstanceEnabled(inst.aiclawId, !inst.enabled)
    feedback.value = updated.enabled ? `已启用「${updated.displayName}」` : `已停用「${updated.displayName}」`
  } catch (error) {
    actionError.value = error instanceof Error ? error.message : String(error)
  } finally {
    busyInstanceId.value = null
  }
}

const handleRotateSecret = async (inst: AiclawInstanceDto) => {
  if (busyInstanceId.value) return
  busyInstanceId.value = inst.aiclawId
  feedback.value = null
  actionError.value = null
  try {
    await aiclawStore.rotateSecret(inst.aiclawId)
    feedback.value = `已轮换「${inst.displayName}」密钥，旧插件连接已断开`
  } catch (error) {
    actionError.value = error instanceof Error ? error.message : String(error)
  } finally {
    busyInstanceId.value = null
  }
}

const handleConfirmDelete = async (aiclawId: string) => {
  if (busyInstanceId.value) return
  busyInstanceId.value = aiclawId
  feedback.value = null
  actionError.value = null
  try {
    await aiclawStore.deleteInstance(aiclawId)
    confirmDeleteId.value = null
    if (editingId.value === aiclawId) {
      closeForm()
    }
    feedback.value = '实例已软删除'
  } catch (error) {
    actionError.value = error instanceof Error ? error.message : String(error)
  } finally {
    busyInstanceId.value = null
  }
}

const copyAiclawId = async (aiclawId: string) => {
  actionError.value = null
  const copied = await copyTextToClipboard(aiclawId)
  feedback.value = copied ? `账号 ID（${aiclawId}）已复制` : '复制失败，请手动选中复制'
}

const copyIssuedSecret = async () => {
  const secret = aiclawStore.lastIssuedSecret?.instanceSecret
  if (!secret) return
  const copied = await copyTextToClipboard(secret)
  feedback.value = copied ? '新密钥已复制到剪贴板' : '复制失败，请手动选中复制'
}

const dismissIssuedSecret = () => {
  aiclawStore.clearIssuedSecret()
}

const openHistory = async (inst: AiclawInstanceDto) => {
  feedback.value = null
  actionError.value = null
  await aiclawStore.loadHistorySessions(inst.aiclawId, { reset: true }).catch(() => {})
}

const reloadHistorySessions = async () => {
  if (!aiclawStore.historyAiclawId) return
  await aiclawStore.loadHistorySessions(aiclawStore.historyAiclawId, { reset: true }).catch(() => {})
}

const loadMoreHistorySessions = async () => {
  if (!aiclawStore.historyAiclawId || !aiclawStore.historySessionsNextCursor) return
  await aiclawStore
    .loadHistorySessions(aiclawStore.historyAiclawId, { cursor: aiclawStore.historySessionsNextCursor })
    .catch(() => {})
}

const selectHistorySession = async (sessionRef: string) => {
  if (!aiclawStore.historyAiclawId) return
  await aiclawStore.loadHistoryRecords(aiclawStore.historyAiclawId, sessionRef, { reset: true }).catch(() => {})
}

const loadMoreHistoryRecords = async () => {
  if (!aiclawStore.historyAiclawId || !aiclawStore.selectedHistorySessionRef || !aiclawStore.historyRecordsNextCursor) {
    return
  }
  await aiclawStore
    .loadHistoryRecords(aiclawStore.historyAiclawId, aiclawStore.selectedHistorySessionRef, {
      cursor: aiclawStore.historyRecordsNextCursor
    })
    .catch(() => {})
}
</script>
