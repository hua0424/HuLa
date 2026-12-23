<template>
  <section
    class="flex flex-col h-full min-h-0 bg-#f8fafc relative"
    data-testid="v2-chat-pane"
    @dragover.prevent="handleDragOver"
    @dragleave.prevent="isDragOver = false"
    @drop.prevent="handleDropFiles">
    <div
      v-if="isDragOver && room && canUploadAttachment"
      class="absolute inset-0 z-20 bg-#2563eb/12 border-2 border-dashed border-#2563eb flex items-center justify-center pointer-events-none"
      data-testid="v2-chat-drop-overlay">
      <span class="px-14px py-8px rounded-8px bg-#ffffff text-#1d4ed8 text-13px font-600 shadow-sm">
        松开鼠标上传图片或文件（≤50 MiB）
      </span>
    </div>

    <header
      class="flex items-center justify-between gap-8px px-12px py-10px bg-#ffffff border-b border-solid border-#e5e7eb shrink-0">
      <div class="flex items-center gap-8px min-w-0">
        <button
          v-if="showBack"
          type="button"
          class="px-8px py-4px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-12px text-#374151 cursor-pointer shrink-0"
          data-testid="v2-chat-back"
          aria-label="返回会话列表"
          @click="$emit('back')">
          返回
        </button>
        <div class="min-w-0">
          <h2 class="text-14px font-600 m-0 text-#111827 truncate" data-testid="v2-chat-title">
            <span v-if="room?.roomType === 'GROUP'" class="text-11px text-#0f766e mr-4px">[群]</span>
            {{ room ? room.displayName : '请选择一个会话' }}
          </h2>
          <p v-if="room && (showMessageSeq || room.muted)" class="text-11px text-#6b7280 m-0 mt-2px">
            <span v-if="showMessageSeq" data-testid="v2-chat-header-seq">
              已读 seq={{ room.readSeq }} / 最新 seq={{ room.roomLastSeq }}
            </span>
            <span v-if="room.muted" :class="showMessageSeq ? 'ml-6px text-#9ca3af' : 'text-#9ca3af'">
              {{ showMessageSeq ? '· 已免打扰' : '已免打扰' }}
            </span>
          </p>
        </div>
      </div>

      <div v-if="room" class="flex items-center gap-6px shrink-0">
        <button
          type="button"
          class="px-10px py-4px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-12px text-#374151 cursor-pointer"
          data-testid="v2-chat-settings-toggle"
          aria-label="打开或关闭会话设置"
          @click="$emit('toggle-settings')">
          {{ room.roomType === 'GROUP' ? '群设置' : '设置' }}
        </button>
        <button
          type="button"
          class="px-10px py-4px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-12px text-#374151 cursor-pointer"
          data-testid="v2-chat-mark-read"
          aria-label="标记当前会话已读"
          @click="$emit('mark-read')">
          标记已读
        </button>
      </div>
    </header>

    <div v-if="!room" class="flex-1 flex items-center justify-center text-13px text-#6b7280 p-16px">
      选择左侧会话开始对话
    </div>

    <template v-else>
      <div
        ref="scrollContainerRef"
        class="flex-1 min-h-0 overflow-y-auto px-12px py-10px flex flex-col gap-10px"
        data-testid="v2-chat-timeline">
        <div class="flex justify-center">
          <button
            v-if="hasMore"
            type="button"
            class="px-12px py-4px rounded-full border border-solid border-#d1d5db bg-#ffffff text-12px text-#2563eb cursor-pointer"
            data-testid="v2-chat-load-earlier"
            aria-label="加载更早消息"
            :disabled="loadingHistory"
            @click="$emit('load-earlier')">
            {{ loadingHistory ? '加载中...' : '加载更早消息' }}
          </button>
          <span v-else class="text-11px text-#9ca3af">已加载全部可见历史</span>
        </div>

        <div
          v-for="item in visibleTimeline"
          :key="item.key"
          class="flex flex-col"
          :class="item.isSelf ? 'items-end' : 'items-start'"
          :data-testid="`v2-msg-bubble-${item.messageId ?? item.clientMessageId}`">
          <!-- 群聊发送者名称（优先群昵称 nicknameInRoom，回退个人 displayName） -->
          <div
            v-if="room.roomType === 'GROUP' && !item.isSelf"
            class="text-11px text-#4b5563 mb-2px px-4px"
            :data-testid="`v2-msg-sender-${item.messageId ?? item.clientMessageId}`">
            {{ resolveSenderLabel(item.senderId) }}
          </div>

          <div
            class="max-w-78% rounded-12px px-12px py-8px text-13px leading-normal whitespace-pre-wrap break-words"
            :class="
              item.isSelf ? 'bg-#2563eb text-#ffffff' : 'bg-#ffffff text-#111827 border border-solid border-#e5e7eb'
            ">
            <!-- 引用回复预览 -->
            <div
              v-if="item.inReplyTo"
              class="mb-6px px-8px py-4px rounded-6px text-11px leading-normal border-l-2 border-solid"
              :class="
                item.isSelf ? 'bg-#1d4ed8/50 border-#bfdbfe text-#eff6ff' : 'bg-#f3f4f6 border-#9ca3af text-#4b5563'
              "
              :data-testid="`v2-msg-quote-${item.messageId ?? item.clientMessageId}`">
              {{ formatQuotedMessage(item.inReplyTo) }}
            </div>

            <!-- 群 @mentions 展示 -->
            <div
              v-if="item.mentions.length > 0"
              class="flex flex-wrap gap-4px mb-4px"
              :data-testid="`v2-msg-mentions-${item.messageId ?? item.clientMessageId}`">
              <span
                v-for="uid in item.mentions"
                :key="uid"
                class="px-5px py-1px rounded-4px text-11px font-600"
                :class="item.isSelf ? 'bg-#1d4ed8 text-#dbeafe' : 'bg-#eff6ff text-#1d4ed8'">
                @{{ resolveSenderLabel(uid) }}
              </span>
            </div>

            <!-- TEXT 正文（AICLAW 最终 INLINE 回复走安全 Markdown 净化渲染，真人消息保持纯文本转义） -->
            <template v-if="item.kind === 'TEXT'">
              <div
                v-if="item.senderType === 'AICLAW'"
                class="v2-aiclaw-markdown whitespace-normal break-words"
                :data-testid="`v2-msg-aiclaw-markdown-${item.messageId ?? item.clientMessageId}`"
                v-html="renderSafeAiclawMarkdown(item.text)" />
              <template v-else>{{ item.text }}</template>
            </template>

            <!-- IMAGE 附件展示（原生走 asset://，H5 走受管 ObjectURL + IDB blobs 离线可读） -->
            <template v-else-if="item.kind === 'IMAGE'">
              <div class="flex flex-col gap-6px" :data-testid="`v2-msg-image-${getAttachmentId(item)}`">
                <template v-if="getAttachmentBody(item)">
                  <div
                    v-if="attachmentErrorById[getAttachmentBody(item)!.attachmentId]"
                    class="text-12px p-6px rounded-6px"
                    :class="item.isSelf ? 'bg-#1e3a8a text-#fef2f2' : 'bg-#fef2f2 text-#b91c1c'"
                    :data-testid="`v2-attachment-error-${getAttachmentBody(item)!.attachmentId}`">
                    <div>{{ attachmentErrorById[getAttachmentBody(item)!.attachmentId].message }}</div>
                    <button
                      v-if="attachmentErrorById[getAttachmentBody(item)!.attachmentId].retryable"
                      type="button"
                      class="mt-4px px-8px py-2px rounded-4px border border-solid border-current bg-transparent text-11px cursor-pointer"
                      :data-testid="`v2-attachment-retry-${getAttachmentBody(item)!.attachmentId}`"
                      @click="loadAttachmentPreview(getAttachmentBody(item)!)">
                      重试加载
                    </button>
                  </div>
                  <img
                    v-else-if="attachmentPreviewById[getAttachmentBody(item)!.attachmentId]"
                    :src="attachmentPreviewById[getAttachmentBody(item)!.attachmentId].url"
                    :alt="getAttachmentBody(item)!.fileName"
                    class="max-w-240px max-h-240px rounded-8px object-contain cursor-pointer"
                    :data-testid="`v2-attachment-img-${getAttachmentBody(item)!.attachmentId}`"
                    @click="openAttachment(getAttachmentBody(item)!)" />
                  <div v-else class="flex items-center gap-6px">
                    <button
                      type="button"
                      class="px-10px py-6px rounded-6px border border-solid border-current bg-transparent text-12px cursor-pointer"
                      :data-testid="`v2-attachment-load-${getAttachmentBody(item)!.attachmentId}`"
                      :disabled="loadingAttachments[getAttachmentBody(item)!.attachmentId]"
                      @click="loadAttachmentPreview(getAttachmentBody(item)!)">
                      {{
                        loadingAttachments[getAttachmentBody(item)!.attachmentId]
                          ? '正在加载图片...'
                          : `查看图片：${getAttachmentBody(item)!.fileName}`
                      }}
                    </button>
                    <button
                      v-if="loadingAttachments[getAttachmentBody(item)!.attachmentId]"
                      type="button"
                      class="px-8px py-4px rounded-6px border border-solid border-current bg-transparent text-11px cursor-pointer"
                      :data-testid="`v2-attachment-cancel-${getAttachmentBody(item)!.attachmentId}`"
                      aria-label="取消下载附件"
                      @click="cancelAttachmentDownload(getAttachmentBody(item)!.attachmentId)">
                      取消
                    </button>
                  </div>
                  <div class="flex items-center justify-between gap-8px text-11px opacity-85">
                    <span class="truncate">{{ getAttachmentBody(item)!.fileName }}</span>
                    <span>{{ formatByteSize(getAttachmentBody(item)!.byteSize) }}</span>
                  </div>
                </template>
                <span v-else>{{ item.text }}</span>
              </div>
            </template>

            <!-- FILE 附件展示 -->
            <template v-else>
              <div class="flex flex-col gap-6px" :data-testid="`v2-msg-file-${getAttachmentId(item)}`">
                <template v-if="getAttachmentBody(item)">
                  <div class="font-600 break-all">{{ getAttachmentBody(item)!.fileName }}</div>
                  <div class="text-11px opacity-85">
                    {{ formatByteSize(getAttachmentBody(item)!.byteSize) }} ·
                    {{ getAttachmentBody(item)!.contentType }}
                  </div>
                  <div
                    v-if="attachmentErrorById[getAttachmentBody(item)!.attachmentId]"
                    class="text-11px p-6px rounded-6px"
                    :class="item.isSelf ? 'bg-#1e3a8a text-#fef2f2' : 'bg-#fef2f2 text-#b91c1c'"
                    :data-testid="`v2-attachment-error-${getAttachmentBody(item)!.attachmentId}`">
                    {{ attachmentErrorById[getAttachmentBody(item)!.attachmentId].message }}
                  </div>
                  <div class="flex items-center gap-6px">
                    <button
                      type="button"
                      class="px-8px py-3px rounded-4px border border-solid border-current bg-transparent text-11px cursor-pointer disabled:opacity-50"
                      :data-testid="`v2-attachment-open-${getAttachmentBody(item)!.attachmentId}`"
                      :disabled="
                        loadingAttachments[getAttachmentBody(item)!.attachmentId] ||
                        attachmentErrorById[getAttachmentBody(item)!.attachmentId]?.retryable === false
                      "
                      @click="openAttachment(getAttachmentBody(item)!)">
                      {{
                        loadingAttachments[getAttachmentBody(item)!.attachmentId]
                          ? '下载中...'
                          : attachmentPreviewById[getAttachmentBody(item)!.attachmentId]?.localCached
                            ? isNativePlatform
                              ? '离线打开'
                              : '离线打开 / 保存'
                            : '下载 / 打开'
                      }}
                    </button>
                    <button
                      v-if="loadingAttachments[getAttachmentBody(item)!.attachmentId]"
                      type="button"
                      class="px-8px py-3px rounded-4px border border-solid border-current bg-transparent text-11px cursor-pointer"
                      :data-testid="`v2-attachment-cancel-${getAttachmentBody(item)!.attachmentId}`"
                      aria-label="取消下载附件"
                      @click="cancelAttachmentDownload(getAttachmentBody(item)!.attachmentId)">
                      取消
                    </button>
                  </div>
                </template>
                <span v-else>{{ item.text }}</span>
              </div>
            </template>
          </div>

          <div class="flex items-center gap-6px mt-3px text-11px text-#6b7280">
            <span v-if="showMessageSeq && item.seq" :data-testid="`v2-msg-seq-${item.messageId ?? item.clientMessageId}`">
              seq {{ item.seq }}
            </span>
            <button
              v-if="item.messageId && item.status === 'SENT'"
              type="button"
              class="px-5px py-1px rounded-4px border-0 bg-transparent text-#6b7280 hover:text-#2563eb text-11px cursor-pointer"
              :data-testid="`v2-msg-reply-${item.messageId}`"
              aria-label="引用回复该消息"
              @click="selectReplyTarget(item)">
              回复
            </button>
            <span v-if="item.status === 'SENDING'" data-testid="v2-msg-status-sending">发送中...</span>
            <template v-else-if="item.status === 'FAILED'">
              <span class="text-#dc2626" data-testid="v2-msg-status-failed">
                {{ formatOutboxError(item.errorCode) }}
              </span>
              <button
                v-if="item.clientMessageId && isRetryableOutboxError(item.errorCode)"
                type="button"
                class="px-6px py-1px rounded-4px border border-solid border-#dc2626 bg-#ffffff text-#dc2626 text-11px cursor-pointer"
                :data-testid="`v2-msg-retry-${item.clientMessageId}`"
                aria-label="重试发送消息"
                @click="$emit('retry', item.clientMessageId)">
                重试
              </button>
              <button
                v-if="item.clientMessageId"
                type="button"
                class="px-6px py-1px rounded-4px border border-solid border-#d1d5db bg-#ffffff text-#4b5563 text-11px cursor-pointer"
                :data-testid="`v2-msg-discard-${item.clientMessageId}`"
                aria-label="移除失败消息"
                @click="$emit('discard', item.clientMessageId)">
                移除
              </button>
            </template>
          </div>

          <!-- 触发消息下方：每目标 Aiclaw 任务状态条与触发人手动刷新按钮 -->
          <div
            v-if="getTasksForItem(item).length > 0"
            class="flex flex-col gap-4px mt-4px max-w-82%"
            :data-testid="`v2-msg-tasks-${item.messageId}`">
            <div
              v-for="task in getTasksForItem(item)"
              :key="`${task.messageId}::${task.targetAiclawId}`"
              class="flex flex-col gap-2px px-8px py-4px rounded-6px border border-solid text-11px"
              :class="taskToneClass(task)"
              :data-testid="`v2-task-item-${task.messageId}-${task.targetAiclawId}`">
              <div class="flex items-center gap-6px flex-wrap">
                <span class="font-600">{{ resolveSenderLabel(task.targetAiclawId) }}</span>
                <span :data-testid="`v2-task-state-${task.messageId}-${task.targetAiclawId}`">
                  {{ formatTaskDisplay(task).label }}
                </span>
                <span
                  v-if="formatTaskDisplay(task).detail"
                  class="opacity-85 break-all"
                  :data-testid="`v2-task-detail-${task.messageId}-${task.targetAiclawId}`">
                  ({{ formatTaskDisplay(task).detail }})
                </span>
                <button
                  v-if="item.isSelf && isAiclawRefreshableTask(task)"
                  type="button"
                  class="px-6px py-1px rounded-4px border border-solid border-current bg-#ffffff/80 text-11px cursor-pointer disabled:opacity-50"
                  :data-testid="`v2-task-refresh-${task.messageId}-${task.targetAiclawId}`"
                  aria-label="手动刷新任务状态"
                  :disabled="task.refreshing"
                  @click="emitRefreshTask(task)">
                  {{ task.refreshing ? '刷新中...' : '手动刷新' }}
                </button>
              </div>
              <div
                v-if="task.refreshNotice"
                class="text-10px opacity-90 break-words"
                :data-testid="`v2-task-notice-${task.messageId}-${task.targetAiclawId}`">
                {{ task.refreshNotice }}
              </div>
            </div>
          </div>
        </div>
      </div>

      <footer
        class="bg-#ffffff border-t border-solid border-#e5e7eb p-10px shrink-0 flex flex-col gap-6px"
        style="padding-bottom: max(10px, env(safe-area-inset-bottom))"
        data-testid="v2-chat-composer">
        <!-- 群/房间活跃任务忙碌提示（公开投影严禁暴露 runId / deliveryId） -->
        <div
          v-if="visibleBusyRuns.length > 0"
          class="flex items-center gap-6px px-8px py-5px rounded-6px bg-#fef3c7 text-#92400e text-11px"
          data-testid="v2-room-busy-banner">
          <span class="font-600">{{ busySummaryText }} 处理中…</span>
        </div>

        <!-- 在途上传进度与取消 -->
        <div
          v-for="up in roomUploads"
          :key="up.uploadId"
          class="flex items-center justify-between gap-8px px-8px py-5px rounded-6px bg-#eff6ff text-#1d4ed8 text-11px"
          :data-testid="`v2-upload-progress-${up.uploadId}`">
          <span class="truncate">
            正在上传 {{ up.fileName }} ({{
              up.total > 0 ? Math.min(100, Math.round((up.loaded / up.total) * 100)) : 0
            }}%)
          </span>
          <button
            type="button"
            class="px-6px py-2px rounded-4px border border-solid border-#2563eb bg-#ffffff text-#2563eb text-11px cursor-pointer shrink-0"
            :data-testid="`v2-upload-cancel-${up.uploadId}`"
            aria-label="取消上传"
            @click="$emit('cancel-upload', up.uploadId)">
            取消
          </button>
        </div>

        <!-- 待引用消息预览条 -->
        <div
          v-if="activeReplyTarget && !isAiclawDirectOff"
          class="flex items-center justify-between gap-8px px-8px py-5px rounded-6px bg-#f3f4f6 text-12px text-#374151"
          data-testid="v2-composer-reply-bar">
          <span class="truncate">
            回复 {{ resolveSenderLabel(activeReplyTarget.senderId) }}: {{ activeReplyTarget.text }}
          </span>
          <button
            type="button"
            class="px-6px py-1px rounded-4px border border-solid border-#d1d5db bg-#ffffff text-11px cursor-pointer shrink-0"
            data-testid="v2-composer-reply-clear"
            aria-label="取消引用回复"
            @click="clearReplyTarget">
            取消
          </button>
        </div>

        <!-- 群 @mentions 已选列表与选择器 -->
        <div v-if="selectedMentions.length > 0" class="flex flex-wrap gap-4px" data-testid="v2-selected-mentions">
          <span
            v-for="uid in selectedMentions"
            :key="uid"
            class="inline-flex items-center gap-4px px-6px py-2px rounded-full bg-#dbeafe text-#1d4ed8 text-11px"
            :data-testid="`v2-mention-chip-${uid}`">
            @{{ resolveSenderLabel(uid) }}
            <button
              type="button"
              class="border-0 bg-transparent text-#1d4ed8 cursor-pointer p-0 text-11px"
              aria-label="移除提及成员"
              @click="removeMention(uid)">
              ×
            </button>
          </span>
        </div>

        <div
          v-if="showMentionPicker && room.roomType === 'GROUP'"
          class="flex flex-wrap gap-4px p-6px rounded-6px bg-#f8fafc border border-solid border-#e5e7eb"
          data-testid="v2-mention-picker">
          <span v-if="mentionableMembers.length === 0" class="text-11px text-#6b7280">暂无可 @ 的群成员</span>
          <button
            v-for="member in mentionableMembers"
            :key="member.userId"
            type="button"
            class="px-8px py-3px rounded-4px border border-solid border-#d1d5db bg-#ffffff text-11px text-#111827 cursor-pointer"
            :data-testid="`v2-mention-option-${member.userId}`"
            @click="addMention(member.userId)">
            @{{ resolveRoomDisplayName(member.nicknameInRoom, member.user.displayName) }}
          </button>
        </div>

        <div v-if="sendError || localError" class="text-12px text-#dc2626" data-testid="v2-chat-send-error">
          {{ sendError || localError }}
        </div>

        <div
          v-if="isAiclawDirectOff"
          class="px-10px py-8px rounded-8px bg-#fef3c7 text-#92400e text-12px border border-solid border-#fcd34d"
          data-testid="v2-aiclaw-policy-banner">
          当前策略已暂停向 AIClaw 发送新消息，仍可查看历史消息与既有附件。
        </div>

        <!-- 附件与 @ 工具栏 -->
        <div v-if="canUploadAttachment || room.roomType === 'GROUP'" class="flex items-center gap-6px">
          <button
            v-if="canUploadAttachment"
            type="button"
            class="px-8px py-3px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-11px text-#374151 cursor-pointer"
            data-testid="v2-composer-pick-image"
            aria-label="发送图片"
            @click="pickAndUpload('image')">
            图片
          </button>
          <button
            v-if="canUploadAttachment"
            type="button"
            class="px-8px py-3px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-11px text-#374151 cursor-pointer"
            data-testid="v2-composer-pick-file"
            aria-label="发送文件"
            @click="pickAndUpload('file')">
            文件
          </button>
          <button
            v-if="room.roomType === 'GROUP'"
            type="button"
            class="px-8px py-3px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-11px text-#374151 cursor-pointer"
            data-testid="v2-mention-toggle"
            aria-label="选择群成员提及"
            @click="showMentionPicker = !showMentionPicker">
            @提及
          </button>
        </div>

        <div v-if="!isAiclawDirectOff" class="flex items-end gap-8px">
          <textarea
            v-model="draft"
            rows="2"
            class="flex-1 resize-none rounded-8px border border-solid border-#d1d5db p-8px text-13px text-#111827 bg-#ffffff box-border outline-none"
            :placeholder="
              canUploadAttachment
                ? '输入消息（Enter 发送，Shift+Enter 换行；支持粘贴或拖放图片/文件）'
                : '输入消息（Enter 发送，Shift+Enter 换行）'
            "
            data-testid="v2-composer-input"
            aria-label="消息输入框"
            @compositionstart="imeGuard.onCompositionStart()"
            @compositionend="imeGuard.onCompositionEnd()"
            @keydown="handleKeydown"
            @paste="handlePasteFiles" />
          <button
            type="button"
            class="px-14px py-8px rounded-8px bg-#2563eb text-#ffffff border-0 text-13px font-600 cursor-pointer shrink-0 disabled:opacity-50"
            data-testid="v2-composer-send"
            aria-label="发送消息"
            :disabled="!draft.trim()"
            @click="submitDraft">
            发送
          </button>
        </div>
      </footer>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { showMessageSeq } from '@/config/runtimeConfig'
import { getV2CoreContext } from '@/core/context'
import { createImeComposerGuard } from '@/core/ime'
import { renderSafeAiclawMarkdown } from '@/core/markdown'
import { isSeqAfterJoinBoundary, resolveQuotedMessagePreview } from '@/core/seq'
import { describeAiclawTaskState, type V2AiclawTaskEntry, type V2RoomBusyEntry } from '@/core/stores/aiclaw'
import type { V2InFlightUpload } from '@/core/stores/chat'
import {
  AICLAW_POLICY_DENIED_FALLBACK,
  type AiclawMode,
  type AttachmentMessageBody,
  isAiclawRefreshableTask,
  isAttachmentMessageBody,
  normalizeMentions,
  type RoomMemberDto,
  resolveRoomDisplayName,
  type V2RoomView,
  type V2TimelineItem
} from '@/core/types'
import type { PublicUser } from '@/platform/contracts/auth'
import { MAX_ATTACHMENT_BYTES, type PickedFile } from '@/platform/contracts/file'
import { SessionEpochStaleError, V2HttpError } from '@/platform/contracts/http'
import { filesToPickedFiles } from '@/platform/web/webFilePort'

const props = defineProps<{
  room: V2RoomView | null
  timeline: V2TimelineItem[]
  hasMore: boolean
  loadingHistory: boolean
  showBack?: boolean
  sendError?: string | null
  members?: RoomMemberDto[]
  usersById?: Record<string, PublicUser>
  currentUserId?: string
  blockedUserIds?: string[]
  inFlightUploads?: V2InFlightUpload[]
  tasksByMessageId?: Record<string, V2AiclawTaskEntry[]>
  busyRuns?: V2RoomBusyEntry[]
  aiclawMode?: AiclawMode
  aiclawInstanceIds?: string[]
  nowMs?: number
}>()

const emit = defineEmits<{
  (e: 'back'): void
  (e: 'send', text: string, meta?: { inReplyTo?: string | null; mentions?: string[] }): void
  (
    e: 'upload-file',
    payload: { file: PickedFile; kind?: 'IMAGE' | 'FILE'; inReplyTo?: string | null; mentions?: string[] }
  ): void
  (e: 'cancel-upload', uploadId: string): void
  (e: 'toggle-settings'): void
  (e: 'retry', clientMessageId: string): void
  (e: 'discard', clientMessageId: string): void
  (e: 'load-earlier'): void
  (e: 'mark-read'): void
  (e: 'refresh-task', payload: { roomId: string; runId: string; messageId: string; targetAiclawId: string }): void
}>()

const draft = ref('')
const localError = ref<string | null>(null)
const isDragOver = ref(false)
const showMentionPicker = ref(false)
const selectedMentions = ref<string[]>([])
const activeReplyTarget = ref<V2TimelineItem | null>(null)
const scrollContainerRef = ref<HTMLElement | null>(null)
const imeGuard = createImeComposerGuard()

const isNativePlatform = ref(false)
const attachmentPreviewById = ref<Record<string, { url: string; localCached: boolean }>>({})
const attachmentErrorById = ref<Record<string, { code: string; message: string; retryable: boolean }>>({})
const loadingAttachments = ref<Record<string, boolean>>({})
const attachmentAbortControllers = new Map<string, AbortController>()
const inFlightPreviewPromises = new Map<string, Promise<void>>()
let unsubEpochChange: (() => void) | null = null
const liveNowMs = ref(Date.now())
let taskClockTimer: ReturnType<typeof setInterval> | null = null

const effectiveNowMs = computed(() => props.nowMs ?? liveNowMs.value)

// 仅 PENDING_HANDOVER 需要本地 5s 送达未确认 UI 提示；QUEUED/RUNNING 严格由服务端 awaitingConfirmation 驱动，不做端侧时钟推断
const hasPendingHandoverTasks = computed(() => {
  const map = props.tasksByMessageId
  if (!map) return false
  for (const list of Object.values(map)) {
    if (list.some((task) => task.state === 'PENDING_HANDOVER')) {
      return true
    }
  }
  return false
})

const stopTaskClock = () => {
  if (taskClockTimer !== null) {
    clearInterval(taskClockTimer)
    taskClockTimer = null
  }
}

watch(
  hasPendingHandoverTasks,
  (active) => {
    if (active && props.nowMs === undefined) {
      liveNowMs.value = Date.now()
      if (taskClockTimer === null) {
        taskClockTimer = setInterval(() => {
          liveNowMs.value = Date.now()
        }, 1000)
      }
    } else {
      stopTaskClock()
    }
  },
  { immediate: true }
)

const visibleBusyRuns = computed<V2RoomBusyEntry[]>(() => {
  if (!props.room || !props.busyRuns) return []
  return props.busyRuns.filter(
    (run) => run.roomId === props.room!.roomId && run.state === 'BUSY' && !blockedSet.value.has(run.targetAiclawId)
  )
})

const busySummaryText = computed(() => {
  const names = Array.from(new Set(visibleBusyRuns.value.map((run) => resolveSenderLabel(run.targetAiclawId))))
  return names.join('、')
})

const getTasksForItem = (item: V2TimelineItem): V2AiclawTaskEntry[] => {
  if (!item.messageId || !props.tasksByMessageId) return []
  return props.tasksByMessageId[item.messageId] ?? []
}

const formatTaskDisplay = (task: V2AiclawTaskEntry) => {
  return describeAiclawTaskState(task, effectiveNowMs.value)
}

const taskToneClass = (task: V2AiclawTaskEntry): string => {
  const tone = formatTaskDisplay(task).tone
  if (tone === 'success') return 'bg-#f0fdf4 border-#bbf7d0 text-#166534'
  if (tone === 'warning') return 'bg-#fffbeb border-#fde68a text-#92400e'
  if (tone === 'danger') return 'bg-#fef2f2 border-#fecaca text-#b91c1c'
  if (tone === 'info') return 'bg-#eff6ff border-#bfdbfe text-#1d4ed8'
  return 'bg-#f3f4f6 border-#e5e7eb text-#4b5563'
}

const emitRefreshTask = (task: V2AiclawTaskEntry) => {
  if (!props.room || !task.runId) return
  emit('refresh-task', {
    roomId: props.room.roomId,
    runId: task.runId,
    messageId: task.messageId,
    targetAiclawId: task.targetAiclawId
  })
}

const blockedSet = computed(() => new Set(props.blockedUserIds ?? []))

const visibleTimeline = computed<V2TimelineItem[]>(() => {
  const joinAfterSeq = props.room?.joinAfterSeq
  return props.timeline.filter((item) => {
    if (blockedSet.value.size > 0 && blockedSet.value.has(item.senderId)) {
      return false
    }
    if (item.seq && !isSeqAfterJoinBoundary(item.seq, joinAfterSeq)) {
      return false
    }
    return true
  })
})

const lastTailKey = computed(() =>
  visibleTimeline.value.length > 0 ? visibleTimeline.value[visibleTimeline.value.length - 1].key : null
)

const roomUploads = computed(() => {
  if (!props.room || !props.inFlightUploads) return []
  return props.inFlightUploads.filter((u) => u.roomId === props.room!.roomId)
})

const effectiveAiclawMode = computed<AiclawMode>(() => props.aiclawMode ?? 'DIRECT_ONLY')
const ownedAiclawIdSet = computed(() => new Set(props.aiclawInstanceIds ?? []))

const membersByUserId = computed<Record<string, RoomMemberDto>>(() => {
  const map: Record<string, RoomMemberDto> = {}
  for (const m of props.members ?? []) {
    map[m.userId] = m
  }
  return map
})

const isPositiveAiclawUser = (userId: string | null | undefined, user?: PublicUser | null): boolean => {
  if (!userId) return false
  if (user?.accountType === 'AICLAW') return true
  if (props.usersById?.[userId]?.accountType === 'AICLAW') return true
  if (membersByUserId.value[userId]?.user.accountType === 'AICLAW') return true
  return ownedAiclawIdSet.value.has(userId)
}

const isDirectAiclawRoom = computed(() => {
  if (!props.room || props.room.roomType !== 'DIRECT' || !props.room.peerUserId) return false
  return isPositiveAiclawUser(props.room.peerUserId, props.room.peerUser)
})

const isAiclawDirectOff = computed(() => isDirectAiclawRoom.value && effectiveAiclawMode.value === 'OFF')
const canUploadAttachment = computed(() => !(isDirectAiclawRoom.value && effectiveAiclawMode.value !== 'ALL'))

const mentionableMembers = computed(() => {
  return (props.members ?? []).filter((m) => {
    if (m.userId === props.currentUserId || blockedSet.value.has(m.userId)) return false
    if (effectiveAiclawMode.value !== 'ALL' && isPositiveAiclawUser(m.userId, m.user)) return false
    return true
  })
})

const timelineByMessageId = computed<Record<string, V2TimelineItem>>(() => {
  const map: Record<string, V2TimelineItem> = {}
  for (const item of visibleTimeline.value) {
    if (item.messageId) {
      map[item.messageId] = item
    }
  }
  return map
})

const resolveSenderLabel = (userId: string): string => {
  const member = membersByUserId.value[userId]
  if (member) {
    return resolveRoomDisplayName(member.nicknameInRoom, member.user.displayName)
  }
  const user = props.usersById?.[userId]
  if (user?.displayName || user?.username) {
    return user.displayName || user.username
  }
  if (props.currentUserId && userId === props.currentUserId) {
    return '我'
  }
  return userId
}

const formatQuotedMessage = (replyToId: string): string => {
  return resolveQuotedMessagePreview({
    replyToMessageId: replyToId,
    visibleTimelineById: timelineByMessageId.value,
    blockedUserIds: blockedSet.value,
    joinAfterSeq: props.room?.joinAfterSeq,
    resolveSenderLabel
  })
}

const getAttachmentBody = (item: V2TimelineItem): AttachmentMessageBody | null => {
  return isAttachmentMessageBody(item.body) ? item.body : null
}

const getAttachmentId = (item: V2TimelineItem): string => {
  const body = item.body as Partial<AttachmentMessageBody> | null
  return body?.attachmentId ?? item.messageId ?? item.clientMessageId ?? 'att'
}

const formatByteSize = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`
}

const isRetryableOutboxError = (errorCode: string | null): boolean => {
  return (
    errorCode !== 'SEND_KEY_CONFLICT' &&
    errorCode !== 'ATTACHMENT_ALREADY_BOUND' &&
    errorCode !== 'ATTACHMENT_EXPIRED' &&
    errorCode !== 'USER_NOT_FOUND' &&
    errorCode !== 'AICLAW_POLICY_DENIED'
  )
}

const formatOutboxError = (errorCode: string | null): string => {
  if (errorCode === 'AICLAW_POLICY_DENIED') return AICLAW_POLICY_DENIED_FALLBACK
  if (errorCode === 'SEND_KEY_CONFLICT') return '发送键冲突 (409 SEND_KEY_CONFLICT)'
  if (errorCode === 'SEND_IN_PROGRESS') return '消息正在处理中，请稍后重试 (503 SEND_IN_PROGRESS)'
  if (errorCode === 'MESSAGE_CACHE_UNAVAILABLE') return '消息缓存暂不可用，请稍后重试 (503 MESSAGE_CACHE_UNAVAILABLE)'
  if (errorCode === 'ATTACHMENT_ALREADY_BOUND') return '附件已被绑定 (409 ATTACHMENT_ALREADY_BOUND)'
  if (errorCode === 'ATTACHMENT_EXPIRED') return '附件已过期，请重新上传 (410 ATTACHMENT_EXPIRED)'
  if (errorCode === 'ATTACHMENT_NOT_FOUND') return '附件不存在或无权绑定 (404 ATTACHMENT_NOT_FOUND)'
  if (errorCode === 'MEMBER_EPOCH_STALE') return '成员代次已变更，请刷新后重发 (409 MEMBER_EPOCH_STALE)'
  if (errorCode === 'USER_BLOCKED') return '因屏蔽关系无法发送 (403 USER_BLOCKED)'
  if (errorCode === 'USER_NOT_FOUND') return '该 Aiclaw 实例已停用或已删除 (404 USER_NOT_FOUND)'
  if (errorCode === 'ROOM_FORBIDDEN') return '无权访问该房间 (404 ROOM_FORBIDDEN)'
  return `发送失败 (${errorCode || 'NETWORK_ERROR'})`
}

const classifyAttachmentLoadError = (error: unknown): { code: string; message: string; retryable: boolean } => {
  if (error instanceof V2HttpError) {
    if (error.status === 410 || error.code === 'ATTACHMENT_EXPIRED') {
      return { code: 'ATTACHMENT_EXPIRED', message: '附件已过期，未缓存到本地', retryable: false }
    }
    if (error.status === 404 || error.code === 'ATTACHMENT_NOT_FOUND') {
      return { code: 'ATTACHMENT_NOT_FOUND', message: '附件不存在或当前无权访问', retryable: false }
    }
    if (error.status === 503 || error.code === 'ATTACHMENT_UNAVAILABLE') {
      return { code: 'ATTACHMENT_UNAVAILABLE', message: '附件存储暂不可用，请稍后重试', retryable: true }
    }
    return { code: error.code, message: `${error.code}: ${error.message}`, retryable: true }
  }
  return {
    code: 'DOWNLOAD_ERROR',
    message: error instanceof Error ? error.message : String(error),
    retryable: true
  }
}

const ensureAttachmentAbortController = (attachmentId: string): AbortController => {
  const existing = attachmentAbortControllers.get(attachmentId)
  if (existing && !existing.signal.aborted) {
    return existing
  }
  const next = new AbortController()
  attachmentAbortControllers.set(attachmentId, next)
  return next
}

const cancelAttachmentDownload = (attachmentId: string) => {
  const ctrl = attachmentAbortControllers.get(attachmentId)
  if (ctrl) {
    attachmentAbortControllers.delete(attachmentId)
    ctrl.abort()
  }
  inFlightPreviewPromises.delete(attachmentId)
  if (loadingAttachments.value[attachmentId]) {
    const nextLoading = { ...loadingAttachments.value }
    delete nextLoading[attachmentId]
    loadingAttachments.value = nextLoading
  }
}

const loadAttachmentPreview = async (body: AttachmentMessageBody): Promise<void> => {
  if (!props.room) return
  const existingPromise = inFlightPreviewPromises.get(body.attachmentId)
  if (existingPromise) {
    await existingPromise
    return
  }

  let ctx: ReturnType<typeof getV2CoreContext>
  try {
    ctx = getV2CoreContext()
  } catch {
    return
  }
  const epoch = ctx.platform.sessionEpoch.current
  const roomId = props.room.roomId
  const ctrl = ensureAttachmentAbortController(body.attachmentId)
  const signal = ctrl.signal

  loadingAttachments.value = { ...loadingAttachments.value, [body.attachmentId]: true }
  if (attachmentErrorById.value[body.attachmentId]) {
    const nextErr = { ...attachmentErrorById.value }
    delete nextErr[body.attachmentId]
    attachmentErrorById.value = nextErr
  }

  let registered = false
  let settled = false
  let run!: Promise<void>
  run = (async () => {
    try {
      const res = await ctx.platform.file.resolveAttachmentPreviewUrl({
        attachmentId: body.attachmentId,
        roomId,
        fileName: body.fileName,
        contentType: body.contentType,
        expiresAt: body.expiresAt,
        expectedSha256: body.sha256,
        sessionEpoch: epoch,
        signal
      })
      if (signal.aborted || !ctx.platform.sessionEpoch.isCurrent(epoch) || props.room?.roomId !== roomId) return
      attachmentPreviewById.value = {
        ...attachmentPreviewById.value,
        [body.attachmentId]: res
      }
    } catch (error) {
      if (
        signal.aborted ||
        error instanceof SessionEpochStaleError ||
        (error instanceof Error && error.name === 'AbortError')
      ) {
        return
      }
      if (!ctx.platform.sessionEpoch.isCurrent(epoch) || props.room?.roomId !== roomId) return
      attachmentErrorById.value = {
        ...attachmentErrorById.value,
        [body.attachmentId]: classifyAttachmentLoadError(error)
      }
    } finally {
      settled = true
      // 仅允许当前仍持有该 attachmentId 令牌的本次任务清理 loading，避免旧账号迟到回调误删新账号进行中状态
      const isCurrentRun = registered
        ? inFlightPreviewPromises.get(body.attachmentId) === run
        : attachmentAbortControllers.get(body.attachmentId) === ctrl
      if (inFlightPreviewPromises.get(body.attachmentId) === run) {
        inFlightPreviewPromises.delete(body.attachmentId)
      }
      if (attachmentAbortControllers.get(body.attachmentId) === ctrl) {
        attachmentAbortControllers.delete(body.attachmentId)
      }
      if (isCurrentRun && loadingAttachments.value[body.attachmentId]) {
        const nextLoading = { ...loadingAttachments.value }
        delete nextLoading[body.attachmentId]
        loadingAttachments.value = nextLoading
      }
    }
  })()

  if (!settled) {
    registered = true
    inFlightPreviewPromises.set(body.attachmentId, run)
  }
  await run
}

const openAttachment = async (body: AttachmentMessageBody) => {
  if (!props.room) return
  let ctx: ReturnType<typeof getV2CoreContext>
  try {
    ctx = getV2CoreContext()
  } catch {
    return
  }
  const epoch = ctx.platform.sessionEpoch.current
  const roomId = props.room.roomId
  const ctrl = ensureAttachmentAbortController(body.attachmentId)
  const signal = ctrl.signal

  if (!attachmentPreviewById.value[body.attachmentId]) {
    await loadAttachmentPreview(body)
  }
  if (
    signal.aborted ||
    !ctx.platform.sessionEpoch.isCurrent(epoch) ||
    props.room?.roomId !== roomId ||
    !attachmentPreviewById.value[body.attachmentId]
  ) {
    return
  }
  try {
    await ctx.platform.file.openOrSaveAttachment(body.attachmentId, epoch, signal)
  } catch (error) {
    if (
      signal.aborted ||
      error instanceof SessionEpochStaleError ||
      (error instanceof Error && error.name === 'AbortError')
    ) {
      return
    }
    if (!ctx.platform.sessionEpoch.isCurrent(epoch) || props.room?.roomId !== roomId) return
    attachmentErrorById.value = {
      ...attachmentErrorById.value,
      [body.attachmentId]: classifyAttachmentLoadError(error)
    }
  } finally {
    if (attachmentAbortControllers.get(body.attachmentId) === ctrl) {
      attachmentAbortControllers.delete(body.attachmentId)
    }
  }
}

const abortAndResetPreviews = () => {
  for (const ctrl of attachmentAbortControllers.values()) {
    ctrl.abort()
  }
  attachmentAbortControllers.clear()
  inFlightPreviewPromises.clear()
  attachmentPreviewById.value = {}
  attachmentErrorById.value = {}
  loadingAttachments.value = {}
}

onMounted(() => {
  try {
    const ctx = getV2CoreContext()
    isNativePlatform.value = ctx.platform.runtime.isNative
    unsubEpochChange = ctx.platform.sessionEpoch.onChange(() => {
      abortAndResetPreviews()
    })
  } catch {
    // 组件在无 V2CoreContext 的纯展示单测中挂载时忽略
  }
})

onBeforeUnmount(() => {
  stopTaskClock()
  unsubEpochChange?.()
  unsubEpochChange = null
  abortAndResetPreviews()
})

watch(blockedSet, (nextBlocked) => {
  if (activeReplyTarget.value && nextBlocked.has(activeReplyTarget.value.senderId)) {
    activeReplyTarget.value = null
  }
  if (selectedMentions.value.some((uid) => nextBlocked.has(uid))) {
    selectedMentions.value = selectedMentions.value.filter((uid) => !nextBlocked.has(uid))
  }
})

const scrollToBottom = async () => {
  await nextTick()
  const el = scrollContainerRef.value
  if (el) {
    el.scrollTop = el.scrollHeight
  }
}

const preserveScrollAnchor = async (prevScrollHeight: number, prevScrollTop: number) => {
  await nextTick()
  const el = scrollContainerRef.value
  if (el) {
    const delta = el.scrollHeight - prevScrollHeight
    if (delta > 0) {
      el.scrollTop = prevScrollTop + delta
    }
  }
}

watch(
  () => [props.room?.roomId ?? null, lastTailKey.value, visibleTimeline.value.length] as const,
  ([nextRoom, nextTailKey, nextLen], [prevRoom, prevTailKey, prevLen]) => {
    if (!nextRoom) {
      draft.value = ''
      localError.value = null
      activeReplyTarget.value = null
      selectedMentions.value = []
      showMentionPicker.value = false
      abortAndResetPreviews()
      return
    }
    const switchedRoom = nextRoom !== prevRoom
    if (switchedRoom) {
      draft.value = ''
      localError.value = null
      activeReplyTarget.value = null
      selectedMentions.value = []
      showMentionPicker.value = false
      abortAndResetPreviews()
      void scrollToBottom()
      // 仅当新切入会话已渲染出可见消息时才触发已读，避免消息尚未加载且用户立刻切走时误标旧房已读
      if (nextLen > 0) {
        emit('mark-read')
      }
      return
    }
    const tailChanged = nextTailKey !== prevTailKey && nextTailKey !== null
    if (tailChanged) {
      void scrollToBottom()
      emit('mark-read')
      return
    }
    // 向上加载更早历史（列表前插，尾部最新消息未变）：保持当前滚动锚点，严禁拽回底部或误触发 mark-read
    if (typeof prevLen === 'number' && nextLen > prevLen) {
      const el = scrollContainerRef.value
      if (el) {
        void preserveScrollAnchor(el.scrollHeight, el.scrollTop)
      }
    }
  }
)

const selectReplyTarget = (item: V2TimelineItem) => {
  activeReplyTarget.value = item
}

const clearReplyTarget = () => {
  activeReplyTarget.value = null
}

const addMention = (userId: string) => {
  selectedMentions.value = normalizeMentions([...selectedMentions.value, userId])
  showMentionPicker.value = false
}

const removeMention = (userId: string) => {
  selectedMentions.value = selectedMentions.value.filter((id) => id !== userId)
}

const getDirectAttachmentBlockedError = (): string => {
  return isAiclawDirectOff.value
    ? '当前策略已暂停向 AIClaw 发送消息或附件（AICLAW_POLICY_DENIED）'
    : '当前策略仅支持向 AIClaw 发送文本消息，暂不支持上传图片或文件（AICLAW_POLICY_DENIED）'
}

const handleDragOver = () => {
  if (canUploadAttachment.value) {
    isDragOver.value = true
  }
}

const pickAndUpload = async (accept: 'image' | 'file') => {
  if (!props.room) return
  if (!canUploadAttachment.value) {
    localError.value = getDirectAttachmentBlockedError()
    return
  }
  localError.value = null
  try {
    const ctx = getV2CoreContext()
    const files = await ctx.platform.file.pickFiles({
      accept,
      multiple: false,
      maxBytes: MAX_ATTACHMENT_BYTES
    })
    if (files.length === 0) return
    const inReplyTo = activeReplyTarget.value?.messageId ?? undefined
    const mentions = selectedMentions.value.length > 0 ? [...selectedMentions.value] : undefined
    activeReplyTarget.value = null
    selectedMentions.value = []
    emit('upload-file', {
      file: files[0],
      kind: accept === 'image' ? 'IMAGE' : 'FILE',
      ...(inReplyTo ? { inReplyTo } : {}),
      ...(mentions ? { mentions } : {})
    })
  } catch (error) {
    localError.value = error instanceof Error ? error.message : String(error)
  }
}

const dispatchWebFiles = (files: FileList | File[]) => {
  if (!props.room || files.length === 0) return
  localError.value = null
  try {
    const picked = filesToPickedFiles(files, MAX_ATTACHMENT_BYTES)
    const inReplyTo = activeReplyTarget.value?.messageId ?? undefined
    const mentions = selectedMentions.value.length > 0 ? [...selectedMentions.value] : undefined
    activeReplyTarget.value = null
    selectedMentions.value = []
    for (const file of picked) {
      emit('upload-file', {
        file,
        ...(inReplyTo ? { inReplyTo } : {}),
        ...(mentions ? { mentions } : {})
      })
    }
  } catch (error) {
    localError.value = error instanceof Error ? error.message : String(error)
  }
}

const handlePasteFiles = (event: ClipboardEvent) => {
  const files = event.clipboardData?.files
  if (!files || files.length === 0) return
  event.preventDefault()
  if (!canUploadAttachment.value) {
    localError.value = getDirectAttachmentBlockedError()
    return
  }
  dispatchWebFiles(files)
}

const handleDropFiles = (event: DragEvent) => {
  isDragOver.value = false
  const files = event.dataTransfer?.files
  if (!files || files.length === 0) return
  if (!canUploadAttachment.value) {
    localError.value = getDirectAttachmentBlockedError()
    return
  }
  dispatchWebFiles(files)
}

const submitDraft = () => {
  if (isAiclawDirectOff.value) return
  const text = draft.value
  if (!text.trim()) return
  const inReplyTo = activeReplyTarget.value?.messageId ?? undefined
  // 私聊免 @ 直发即触发；仅群聊携带显式 mentions
  const mentions = props.room?.roomType === 'GROUP' ? normalizeMentions(selectedMentions.value) : []
  draft.value = ''
  localError.value = null
  activeReplyTarget.value = null
  selectedMentions.value = []
  showMentionPicker.value = false

  if (inReplyTo || mentions.length > 0) {
    emit('send', text, {
      ...(inReplyTo ? { inReplyTo } : {}),
      ...(mentions.length > 0 ? { mentions } : {})
    })
  } else {
    emit('send', text)
  }
}

const handleKeydown = (event: KeyboardEvent) => {
  if (!imeGuard.shouldSubmitOnKeydown(event)) {
    return
  }
  event.preventDefault()
  submitDraft()
}
</script>

<style scoped>
.v2-aiclaw-markdown {
  line-height: 1.6;
}

.v2-aiclaw-markdown :deep(p) {
  margin: 0 0 6px;
  white-space: pre-wrap;
}

.v2-aiclaw-markdown :deep(p:last-child) {
  margin-bottom: 0;
}

.v2-aiclaw-markdown :deep(h1),
.v2-aiclaw-markdown :deep(h2),
.v2-aiclaw-markdown :deep(h3),
.v2-aiclaw-markdown :deep(h4),
.v2-aiclaw-markdown :deep(h5),
.v2-aiclaw-markdown :deep(h6) {
  margin: 6px 0 4px;
  font-weight: 600;
  line-height: 1.35;
}

.v2-aiclaw-markdown :deep(h1) {
  font-size: 18px;
}

.v2-aiclaw-markdown :deep(h2) {
  font-size: 16px;
}

.v2-aiclaw-markdown :deep(h3) {
  font-size: 15px;
}

.v2-aiclaw-markdown :deep(h4) {
  font-size: 14px;
}

.v2-aiclaw-markdown :deep(h5) {
  font-size: 13px;
}

.v2-aiclaw-markdown :deep(h6) {
  font-size: 12px;
}

.v2-aiclaw-markdown :deep(strong) {
  font-weight: 600;
}

.v2-aiclaw-markdown :deep(em) {
  font-style: italic;
}

.v2-aiclaw-markdown :deep(ul),
.v2-aiclaw-markdown :deep(ol) {
  margin: 4px 0 6px;
  padding-left: 18px;
}

.v2-aiclaw-markdown :deep(ul) {
  list-style-type: disc;
}

.v2-aiclaw-markdown :deep(ol) {
  list-style-type: decimal;
}

.v2-aiclaw-markdown :deep(blockquote) {
  margin: 4px 0 6px;
  padding: 4px 8px;
  border-left: 3px solid #cbd5e1;
  background: #f8fafc;
  color: #475569;
}

.v2-aiclaw-markdown :deep(pre.v2-md-pre) {
  margin: 6px 0;
  padding: 8px;
  border-radius: 6px;
  background: #0f172a;
  color: #f8fafc;
  overflow-x: auto;
  white-space: pre-wrap;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace;
  font-size: 12px;
  line-height: 1.5;
}

.v2-aiclaw-markdown :deep(code.v2-md-inline-code) {
  padding: 1px 4px;
  border-radius: 4px;
  background: #f1f5f9;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace;
  font-size: 12px;
}

.v2-aiclaw-markdown :deep(a) {
  color: #2563eb;
  text-decoration: underline;
}

.v2-aiclaw-markdown :deep(table) {
  display: block;
  max-width: 100%;
  overflow-x: auto;
  border-collapse: collapse;
  margin: 6px 0;
  font-size: 12px;
}

.v2-aiclaw-markdown :deep(th),
.v2-aiclaw-markdown :deep(td) {
  border: 1px solid #cbd5e1;
  padding: 4px 6px;
}
</style>
