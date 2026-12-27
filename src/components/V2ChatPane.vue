<template>
  <section
    class="flex flex-col h-full min-h-0 bg-v2-canvas relative"
    data-testid="v2-chat-pane"
    @dragover.prevent="handleDragOver"
    @dragleave.prevent="isDragOver = false"
    @drop.prevent="handleDropFiles">
    <div
      v-if="isDragOver && room && canUploadAttachment"
      class="absolute inset-0 z-20 bg-v2-accent/10 border-2 border-dashed border-v2-accent flex items-center justify-center pointer-events-none"
      data-testid="v2-chat-drop-overlay">
      <span
        class="px-14px py-8px rounded-8px bg-v2-canvas text-v2-ai-ink text-13px font-600 border border-solid border-v2-ai-border">
        松开鼠标添加图片或文件（单条最多 5 个，单个 ≤50 MiB）
      </span>
    </div>

    <header
      class="h-56px shrink-0 px-20px bg-v2-canvas border-b border-solid border-v2-border flex items-center justify-between gap-12px">
      <div class="flex items-center gap-10px min-w-0">
        <button
          v-if="showBack"
          type="button"
          class="inline-flex items-center gap-4px px-8px py-4px rounded-8px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-muted hover:text-v2-ink cursor-pointer shrink-0"
          data-testid="v2-chat-back"
          aria-label="返回会话列表"
          @click="$emit('back')">
          <ArrowLeft :size="15" />
          <span>返回</span>
        </button>
        <div class="min-w-0">
          <div class="flex items-center gap-8px min-w-0">
            <h2
              class="text-16px font-600 m-0 text-v2-ink truncate flex items-center gap-5px tracking-[-0.015em]"
              data-testid="v2-chat-title">
              <Hash v-if="room?.roomType === 'GROUP'" :size="16" class="text-v2-muted shrink-0" />
              <span class="truncate">{{ room ? room.displayName : '请选择一个会话' }}</span>
            </h2>
            <span
              v-if="headerMetaBadge"
              class="hidden sm:inline-flex items-center text-12px text-v2-muted bg-v2-sidebar px-8px py-2px rounded-6px border border-solid border-v2-border shrink-0">
              {{ headerMetaBadge }}
            </span>
          </div>
          <p v-if="room && (showMessageSeq || room.muted)" class="text-11px text-v2-muted m-0 mt-2px font-v2-mono">
            <span v-if="showMessageSeq" data-testid="v2-chat-header-seq">
              已读 seq={{ room.readSeq }} / 最新 seq={{ room.roomLastSeq }}
            </span>
            <span v-if="room.muted" :class="showMessageSeq ? 'ml-6px' : ''">
              {{ showMessageSeq ? '· 已免打扰' : '已免打扰' }}
            </span>
          </p>
        </div>
      </div>

      <div v-if="room" class="flex items-center gap-6px shrink-0">
        <button
          type="button"
          class="w-32px h-32px rounded-8px border border-solid border-transparent bg-transparent text-v2-muted hover:bg-v2-sidebar hover:text-v2-ink flex items-center justify-center cursor-pointer transition-colors"
          data-testid="v2-chat-mark-read"
          aria-label="标记当前会话已读"
          title="标记已读"
          @click="$emit('mark-read')">
          <CheckCheck :size="16" />
        </button>
        <button
          type="button"
          class="w-32px h-32px rounded-8px border border-solid border-transparent bg-transparent text-v2-muted hover:bg-v2-sidebar hover:text-v2-ink flex items-center justify-center cursor-pointer transition-colors"
          data-testid="v2-chat-settings-toggle"
          aria-label="打开或关闭会话设置"
          :title="room.roomType === 'GROUP' ? '群聊设置' : '会话设置'"
          @click="$emit('toggle-settings')">
          <SlidersHorizontal :size="16" />
        </button>
      </div>
    </header>

    <div
      v-if="!room"
      class="flex-1 flex flex-col items-center justify-center gap-10px text-13px text-v2-muted p-24px bg-v2-canvas">
      <div
        class="w-44px h-44px rounded-12px bg-v2-sidebar border border-solid border-v2-border flex items-center justify-center text-v2-muted">
        <MessageSquare :size="20" />
      </div>
      <span>选择左侧会话开始对话</span>
    </div>

    <template v-else>
      <div
        ref="scrollContainerRef"
        class="v2-scroll flex-1 min-h-0 overflow-y-auto px-24px py-18px flex flex-col gap-16px bg-v2-canvas"
        data-testid="v2-chat-timeline">
        <!-- 顶部加载更早消息 / 安静居中日期分隔 -->
        <div class="flex items-center gap-12px my-2px">
          <div class="h-1px flex-1 bg-v2-border" />
          <button
            v-if="hasMore"
            type="button"
            class="px-12px py-3px rounded-full border border-solid border-v2-border bg-v2-canvas text-12px text-v2-accent hover:border-v2-accent cursor-pointer transition-colors"
            data-testid="v2-chat-load-earlier"
            aria-label="加载更早消息"
            :disabled="loadingHistory"
            @click="$emit('load-earlier')">
            {{ loadingHistory ? '加载中...' : '加载更早消息' }}
          </button>
          <span v-else class="text-12px font-v2-mono text-v2-muted">
            {{ timelineTopDividerLabel }}
          </span>
          <div class="h-1px flex-1 bg-v2-border" />
        </div>

        <!-- Slack 风格统一左对齐消息流（真人消息 + 统一圆角蓝条 AI 卡片） -->
        <div
          v-for="item in visibleTimeline"
          :key="item.key"
          class="flex flex-col items-stretch"
          :data-testid="`v2-msg-bubble-${item.messageId ?? item.clientMessageId}`">
          <!-- 统一圆角 AI 回复卡片（头像 + 标题 + Markdown + 代码块 + 底部操作条一体包裹，左侧 2.5px #60A5FA 竖条） -->
          <div
            v-if="item.senderType === 'BOT'"
            class="relative rounded-10px bg-v2-ai-bg border border-solid border-v2-ai-border overflow-hidden"
            :data-testid="`v2-ai-card-${item.messageId ?? item.clientMessageId}`">
            <span class="absolute left-0 top-0 bottom-0 w-2.5px bg-v2-ai-bar" aria-hidden="true" />
            <div class="flex items-start gap-12px pl-18px pr-16px py-14px">
              <div
                class="w-36px h-36px rounded-8px bg-v2-canvas border border-solid border-v2-ai-border text-v2-accent flex items-center justify-center shrink-0 mt-2px overflow-hidden">
                <img
                  v-if="resolveSenderAvatar(item.senderId)"
                  :src="resolveSenderAvatar(item.senderId)!"
                  :alt="resolveSenderLabel(item.senderId)"
                  class="w-full h-full object-cover" />
                <Bot v-else :size="18" />
              </div>

              <div class="flex-1 min-w-0">
                <div class="flex items-center gap-8px flex-wrap">
                  <span
                    class="text-14px font-600 text-v2-ink"
                    :data-testid="`v2-msg-sender-${item.messageId ?? item.clientMessageId}`">
                    {{ resolveSenderLabel(item.senderId) }}
                  </span>
                  <span
                    class="px-6px py-2px rounded-4px bg-v2-active text-v2-ai-ink font-v2-mono text-11px font-600 leading-none">
                    AI
                  </span>
                  <span
                    v-if="formatMessageTime(item)"
                    class="text-12px font-v2-mono text-v2-muted"
                    :data-testid="`v2-msg-time-${item.messageId ?? item.clientMessageId}`">
                    {{ formatMessageTime(item) }}
                  </span>
                  <span
                    v-if="showMessageSeq && item.seq"
                    class="text-11px font-v2-mono text-v2-muted"
                    :data-testid="`v2-msg-seq-${item.messageId ?? item.clientMessageId}`">
                    seq {{ item.seq }}
                  </span>
                </div>

                <!-- 引用回复预览 -->
                <div
                  v-if="item.inReplyTo"
                  class="mt-6px px-10px py-5px rounded-6px bg-v2-canvas/80 border-l-2 border-solid border-v2-ai-bar text-12px text-v2-muted leading-normal"
                  :data-testid="`v2-msg-quote-${item.messageId ?? item.clientMessageId}`">
                  {{ formatQuotedMessage(item.inReplyTo) }}
                </div>

                <!-- 群 @mentions 展示 -->
                <div
                  v-if="getMentionEntries(item).length > 0"
                  class="flex flex-wrap gap-4px mt-6px"
                  :data-testid="`v2-msg-mentions-${item.messageId ?? item.clientMessageId}`">
                  <span
                    v-for="mention in getMentionEntries(item)"
                    :key="mention.userId"
                    class="px-6px py-1px rounded-4px text-12px"
                    :class="mentionPillClass(mention.isMe)"
                    :data-testid="`v2-msg-mention-${item.messageId ?? item.clientMessageId}-${mention.userId}`"
                    :data-mention-self="mention.isMe ? 'true' : undefined"
                    :aria-label="mention.isMe ? `提及了我 @${mention.label}` : undefined">
                    @{{ mention.label }}
                  </span>
                </div>

                <!-- 共用多块消息体（正文在上 -> FULL_TEXT 展开条 -> 图片网格 -> 文件卡片） -->
                <V2MessageBody
                  class="mt-8px"
                  :item="item"
                  :is-bot="true"
                  :is-native-platform="isNativePlatform"
                  :copied-key="copiedKey"
                  :attachment-preview-by-id="attachmentPreviewById"
                  :attachment-error-by-id="attachmentErrorById"
                  :loading-attachments="loadingAttachments"
                  :full-text-state-by-id="fullTextStateById"
                  @copy-text="handleCopyText"
                  @load-image="loadAttachmentPreview"
                  @open-image="(att) => openImageLightbox(item, att)"
                  @open-lightbox="openSvgLightbox"
                  @preview-file="openFilePreview"
                  @download-file="downloadFileAttachment"
                  @cancel-attachment="cancelAttachmentDownload"
                  @expand-full-text="expandFullText"
                  @collapse-full-text="collapseFullText"
                  @cancel-full-text="cancelFullTextLoad" />

                <!-- AI 卡片底部操作条：复制全文 / 引用回复 / 继续追问 -->
                <div v-if="item.status === 'SENT'" class="mt-12px flex items-center gap-8px flex-wrap">
                  <button
                    v-if="getCopyableText(item)"
                    type="button"
                    class="inline-flex items-center gap-5px px-10px py-4px rounded-6px bg-v2-canvas border border-solid border-v2-border text-12px text-v2-muted hover:text-v2-ink hover:border-v2-ai-bar cursor-pointer transition-colors"
                    :data-testid="`v2-ai-copy-${item.messageId ?? item.clientMessageId}`"
                    @click="handleCopyText(`msg:${item.key}`, getCopyableText(item))">
                    <Check v-if="copiedKey === `msg:${item.key}`" :size="13" class="text-v2-online" />
                    <Copy v-else :size="13" />
                    <span>{{ copiedKey === `msg:${item.key}` ? '已复制' : '复制全文' }}</span>
                  </button>
                  <button
                    v-if="item.messageId"
                    type="button"
                    class="inline-flex items-center gap-5px px-10px py-4px rounded-6px bg-v2-canvas border border-solid border-v2-border text-12px text-v2-muted hover:text-v2-ink hover:border-v2-ai-bar cursor-pointer transition-colors"
                    :data-testid="`v2-msg-reply-${item.messageId}`"
                    aria-label="引用回复该消息"
                    @click="selectReplyTarget(item)">
                    <Quote :size="13" />
                    <span>引用回复</span>
                  </button>
                  <button
                    v-if="item.messageId && !isBotDirectOff && !currentMuteState.blocked"
                    type="button"
                    class="inline-flex items-center gap-5px px-10px py-4px rounded-6px bg-v2-active text-v2-ai-ink border-0 text-12px font-500 hover:bg-v2-ai-border cursor-pointer transition-colors"
                    :data-testid="`v2-ai-followup-${item.messageId}`"
                    aria-label="继续追问该 AI 回复"
                    @click="handleContinueFollowup(item)">
                    <Sparkles :size="13" />
                    <span>继续追问</span>
                  </button>
                </div>
              </div>
            </div>
          </div>

          <!-- 真人消息：直接铺陈在 #FFFFFF 画布，统一左对齐，悬浮显示复制与引用回复 -->
          <div
            v-else
            class="group relative flex items-start gap-12px px-12px py-8px -mx-12px rounded-10px hover:bg-v2-sidebar/70 transition-colors">
            <!-- 悬浮快捷操作条（仅复制与引用回复，无表态/更多占位按钮） -->
            <div
              v-if="item.status === 'SENT' && (getCopyableText(item) || item.messageId)"
              class="opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity duration-150 absolute -top-10px right-12px flex items-center gap-2px bg-v2-canvas border border-solid border-v2-border rounded-8px shadow-[0_6px_18px_rgba(15,23,42,0.07)] p-2px z-10">
              <button
                v-if="getCopyableText(item)"
                type="button"
                class="w-26px h-26px rounded-6px border-0 bg-transparent text-v2-muted hover:bg-v2-sidebar hover:text-v2-ink flex items-center justify-center cursor-pointer transition-colors"
                :data-testid="`v2-msg-copy-${item.messageId ?? item.clientMessageId}`"
                aria-label="复制消息"
                title="复制"
                @click="handleCopyText(`msg:${item.key}`, getCopyableText(item))">
                <Check v-if="copiedKey === `msg:${item.key}`" :size="14" class="text-v2-online" />
                <Copy v-else :size="14" />
              </button>
              <button
                v-if="item.messageId"
                type="button"
                class="w-26px h-26px rounded-6px border-0 bg-transparent text-v2-muted hover:bg-v2-sidebar hover:text-v2-ink flex items-center justify-center cursor-pointer transition-colors"
                :data-testid="`v2-msg-reply-${item.messageId}`"
                aria-label="引用回复该消息"
                title="引用回复"
                @click="selectReplyTarget(item)">
                <Quote :size="14" />
              </button>
            </div>

            <!-- 36px 圆角方形头像 -->
            <div
              class="w-36px h-36px rounded-8px flex items-center justify-center shrink-0 mt-2px overflow-hidden text-14px font-600"
              :class="humanAvatarClass(item)">
              <img
                v-if="resolveSenderAvatar(item.senderId)"
                :src="resolveSenderAvatar(item.senderId)!"
                :alt="resolveSenderLabel(item.senderId)"
                class="w-full h-full object-cover" />
              <span v-else>{{ resolveSenderLabel(item.senderId).slice(0, 1).toUpperCase() }}</span>
            </div>

            <div class="flex-1 min-w-0 max-w-72ch">
              <div class="flex items-baseline gap-8px flex-wrap">
                <span
                  class="text-14px font-600 text-v2-ink"
                  :data-testid="`v2-msg-sender-${item.messageId ?? item.clientMessageId}`">
                  {{ resolveSenderLabel(item.senderId) }}
                </span>
                <span
                  v-if="formatMessageTime(item)"
                  class="text-12px font-v2-mono text-v2-muted"
                  :data-testid="`v2-msg-time-${item.messageId ?? item.clientMessageId}`">
                  {{ formatMessageTime(item) }}
                </span>
                <span
                  v-if="showMessageSeq && item.seq"
                  class="text-11px font-v2-mono text-v2-muted"
                  :data-testid="`v2-msg-seq-${item.messageId ?? item.clientMessageId}`">
                  seq {{ item.seq }}
                </span>
              </div>

              <!-- 引用回复预览 -->
              <div
                v-if="item.inReplyTo"
                class="mt-6px px-10px py-5px rounded-6px bg-v2-sidebar border-l-2 border-solid border-v2-border text-12px text-v2-muted leading-normal"
                :data-testid="`v2-msg-quote-${item.messageId ?? item.clientMessageId}`">
                {{ formatQuotedMessage(item.inReplyTo) }}
              </div>

              <!-- 群 @mentions 展示 -->
              <div
                v-if="getMentionEntries(item).length > 0"
                class="flex flex-wrap gap-4px mt-6px"
                :data-testid="`v2-msg-mentions-${item.messageId ?? item.clientMessageId}`">
                <span
                  v-for="mention in getMentionEntries(item)"
                  :key="mention.userId"
                  class="px-6px py-1px rounded-4px text-12px"
                  :class="mentionPillClass(mention.isMe)"
                  :data-testid="`v2-msg-mention-${item.messageId ?? item.clientMessageId}-${mention.userId}`"
                  :data-mention-self="mention.isMe ? 'true' : undefined"
                  :aria-label="mention.isMe ? `提及了我 @${mention.label}` : undefined">
                  @{{ mention.label }}
                </span>
              </div>

              <!-- 共用多块消息体（正文在上 -> 图片网格 -> 文件卡片） -->
              <V2MessageBody
                class="mt-4px"
                :item="item"
                :is-bot="false"
                :is-native-platform="isNativePlatform"
                :copied-key="copiedKey"
                :attachment-preview-by-id="attachmentPreviewById"
                :attachment-error-by-id="attachmentErrorById"
                :loading-attachments="loadingAttachments"
                @copy-text="handleCopyText"
                @load-image="loadAttachmentPreview"
                @open-image="(att) => openImageLightbox(item, att)"
                @preview-file="openFilePreview"
                @download-file="downloadFileAttachment"
                @cancel-attachment="cancelAttachmentDownload" />

              <!-- 发送中 / 发送失败状态 -->
              <div
                v-if="item.status === 'SENDING' || item.status === 'FAILED'"
                class="flex items-center gap-8px mt-6px text-12px">
                <span v-if="item.status === 'SENDING'" class="text-v2-muted" data-testid="v2-msg-status-sending">
                  发送中...
                </span>
                <template v-else-if="item.status === 'FAILED'">
                  <span class="text-v2-danger" data-testid="v2-msg-status-failed">
                    {{ formatOutboxError(item.errorCode) }}
                  </span>
                  <button
                    v-if="item.clientMessageId && isRetryableOutboxError(item.errorCode)"
                    type="button"
                    class="px-8px py-2px rounded-6px border border-solid border-v2-danger bg-v2-canvas text-v2-danger text-11px cursor-pointer"
                    :data-testid="`v2-msg-retry-${item.clientMessageId}`"
                    aria-label="重试发送消息"
                    @click="$emit('retry', item.clientMessageId)">
                    重试
                  </button>
                  <button
                    v-if="item.clientMessageId"
                    type="button"
                    class="px-8px py-2px rounded-6px border border-solid border-v2-border bg-v2-canvas text-v2-muted text-11px cursor-pointer"
                    :data-testid="`v2-msg-discard-${item.clientMessageId}`"
                    aria-label="移除失败消息"
                    @click="$emit('discard', item.clientMessageId)">
                    移除
                  </button>
                </template>
              </div>
            </div>
          </div>

          <!-- 触发消息下方：真实 Bot 任务状态条（映射至 #F5F9FF 卡片风格，保留 #602 FAILED failureSummary 与手动刷新） -->
          <div
            v-if="getTasksForItem(item).length > 0"
            class="flex flex-col gap-6px mt-6px pl-48px max-w-72ch"
            :data-testid="`v2-msg-tasks-${item.messageId}`">
            <div
              v-for="task in getTasksForItem(item)"
              :key="`${task.messageId}::${task.targetBotId}`"
              class="flex flex-col gap-4px px-12px py-8px rounded-8px border border-solid text-12px"
              :class="taskToneClass(task)"
              :data-testid="`v2-task-item-${task.messageId}-${task.targetBotId}`">
              <div class="flex items-center gap-8px flex-wrap">
                <Bot :size="14" class="shrink-0" />
                <span class="font-600">{{ resolveSenderLabel(task.targetBotId) }}</span>
                <span :data-testid="`v2-task-state-${task.messageId}-${task.targetBotId}`">
                  {{ formatTaskDisplay(task).label }}
                </span>
                <span
                  v-if="formatTaskDisplay(task).detail"
                  class="opacity-90 break-all font-v2-mono text-11px"
                  :data-testid="`v2-task-detail-${task.messageId}-${task.targetBotId}`">
                  ({{ formatTaskDisplay(task).detail }})
                </span>
                <button
                  v-if="item.isSelf && isBotRefreshableTask(task)"
                  type="button"
                  class="inline-flex items-center gap-4px px-8px py-2px rounded-6px border border-solid border-current bg-v2-canvas/90 text-11px cursor-pointer disabled:opacity-50"
                  :data-testid="`v2-task-refresh-${task.messageId}-${task.targetBotId}`"
                  aria-label="手动刷新任务状态"
                  :disabled="task.refreshing"
                  @click="emitRefreshTask(task)">
                  <RefreshCw :size="11" />
                  <span>{{ task.refreshing ? '刷新中...' : '手动刷新' }}</span>
                </button>
                <button
                  v-if="(item.isSelf || allOwnedBotIdSet.has(task.targetBotId)) && isBotCancellableTask(task)"
                  type="button"
                  class="inline-flex items-center gap-4px px-8px py-2px rounded-6px border border-solid border-v2-danger/40 bg-v2-canvas/90 text-v2-danger hover:border-v2-danger text-11px cursor-pointer disabled:opacity-50"
                  :data-testid="`v2-task-cancel-${task.messageId}-${task.targetBotId}`"
                  aria-label="停止该 Bot 任务"
                  :disabled="isTaskCancelling(task.messageId, task.targetBotId)"
                  @click="emitCancelTask(task.messageId, task.targetBotId)">
                  <Square :size="10" />
                  <span>{{ isTaskCancelling(task.messageId, task.targetBotId) ? '停止中…' : '停止' }}</span>
                </button>
              </div>
              <div
                v-if="task.refreshNotice"
                class="text-11px opacity-90 break-words"
                :data-testid="`v2-task-notice-${task.messageId}-${task.targetBotId}`">
                {{ task.refreshNotice }}
              </div>
            </div>
          </div>
        </div>

        <!-- 低频分段临时进展气泡（#607 Q4：纯文本 whitespace-pre-wrap，按 (roomId, triggerMessageId, botId) 独立挂载于时间线末尾） -->
        <div
          v-for="progress in visibleRunProgress"
          :key="progress.key"
          class="flex flex-col items-stretch"
          :data-testid="`v2-run-progress-bubble-${progress.triggerMessageId}-${progress.botId}`">
          <div class="relative rounded-10px bg-v2-ai-bg border border-solid border-v2-ai-border overflow-hidden">
            <span class="absolute left-0 top-0 bottom-0 w-2.5px bg-v2-ai-bar" aria-hidden="true" />
            <div class="flex items-start gap-12px pl-18px pr-16px py-14px">
              <div
                class="w-36px h-36px rounded-8px bg-v2-canvas border border-solid border-v2-ai-border text-v2-accent flex items-center justify-center shrink-0 mt-2px overflow-hidden">
                <img
                  v-if="resolveSenderAvatar(progress.botId)"
                  :src="resolveSenderAvatar(progress.botId)!"
                  :alt="resolveSenderLabel(progress.botId)"
                  class="w-full h-full object-cover" />
                <Bot v-else :size="18" />
              </div>

              <div class="flex-1 min-w-0">
                <div class="flex items-center gap-8px flex-wrap">
                  <span
                    class="text-14px font-600 text-v2-ink"
                    :data-testid="`v2-run-progress-sender-${progress.triggerMessageId}-${progress.botId}`">
                    {{ resolveSenderLabel(progress.botId) }}
                  </span>
                  <span
                    class="px-6px py-2px rounded-4px bg-v2-active text-v2-ai-ink font-v2-mono text-11px font-600 leading-none">
                    AI
                  </span>
                  <span
                    class="inline-flex items-center gap-4px px-7px py-2px rounded-full bg-v2-canvas border border-solid border-v2-ai-border text-11px font-500 text-v2-ai-ink leading-none"
                    :data-testid="`v2-run-progress-badge-${progress.triggerMessageId}-${progress.botId}`">
                    <span class="w-6px h-6px rounded-full bg-v2-ai-bar animate-pulse" aria-hidden="true" />
                    <span>{{ describeRunPhase(progress.phase) }}</span>
                  </span>
                  <button
                    v-if="canCancelRunProgress(progress)"
                    type="button"
                    class="inline-flex items-center gap-4px px-8px py-2px rounded-6px border border-solid border-v2-danger/40 bg-v2-canvas text-v2-danger hover:border-v2-danger text-11px cursor-pointer disabled:opacity-50"
                    :data-testid="`v2-run-progress-cancel-${progress.triggerMessageId}-${progress.botId}`"
                    aria-label="停止该 Bot 任务"
                    :disabled="isTaskCancelling(progress.triggerMessageId, progress.botId)"
                    @click="emitCancelTask(progress.triggerMessageId, progress.botId)">
                    <Square :size="10" />
                    <span>{{ isTaskCancelling(progress.triggerMessageId, progress.botId) ? '停止中…' : '停止' }}</span>
                  </button>
                </div>

                <div
                  v-if="progress.text"
                  class="mt-8px max-w-72ch text-14px leading-normal text-v2-ink whitespace-pre-wrap break-words"
                  :data-testid="`v2-run-progress-text-${progress.triggerMessageId}-${progress.botId}`">
                  {{ progress.text }}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- 底部锚定输入区 -->
      <footer
        class="bg-v2-canvas px-20px pb-16px pt-8px shrink-0 flex flex-col gap-8px"
        style="padding-bottom: max(16px, env(safe-area-inset-bottom))"
        data-testid="v2-chat-composer">
        <!-- 群/房间活跃任务忙碌提示（映射为 #F5F9FF 状态条，公开投影严禁暴露 runId / deliveryId） -->
        <div
          v-if="visibleBusyRuns.length > 0"
          class="flex items-center gap-8px px-12px py-7px rounded-8px bg-v2-ai-bg border border-solid border-v2-ai-border border-l-3px border-l-v2-ai-bar text-v2-ai-ink text-12px"
          data-testid="v2-room-busy-banner">
          <Bot :size="14" class="shrink-0" />
          <span class="font-500">{{ busySummaryText }} 处理中…</span>
        </div>

        <!-- 在途上传进度与取消 -->
        <div
          v-for="up in roomUploads"
          :key="up.uploadId"
          class="flex items-center justify-between gap-8px px-12px py-6px rounded-8px bg-v2-ai-bg border border-solid border-v2-ai-border text-v2-ai-ink text-12px"
          :data-testid="`v2-upload-progress-${up.uploadId}`">
          <span class="truncate">
            正在上传 {{ up.fileName }} ({{
              up.total > 0 ? Math.min(100, Math.round((up.loaded / up.total) * 100)) : 0
            }}%)
          </span>
          <button
            type="button"
            class="px-8px py-2px rounded-6px border border-solid border-v2-accent bg-v2-canvas text-v2-accent text-11px cursor-pointer shrink-0"
            :data-testid="`v2-upload-cancel-${up.uploadId}`"
            aria-label="取消上传"
            @click="$emit('cancel-upload', up.uploadId)">
            取消
          </button>
        </div>

        <!-- 待引用消息预览条 -->
        <div
          v-if="activeReplyTarget && !isBotDirectOff"
          class="flex items-center justify-between gap-8px px-12px py-6px rounded-8px bg-v2-sidebar border border-solid border-v2-border text-12px text-v2-muted"
          data-testid="v2-composer-reply-bar">
          <span class="truncate">
            回复 {{ resolveSenderLabel(activeReplyTarget.senderId) }}: {{ activeReplyTarget.text }}
          </span>
          <button
            type="button"
            class="px-8px py-2px rounded-6px border border-solid border-v2-border bg-v2-canvas text-11px text-v2-muted hover:text-v2-ink cursor-pointer shrink-0"
            data-testid="v2-composer-reply-clear"
            aria-label="取消引用回复"
            @click="clearReplyTarget">
            取消
          </button>
        </div>

        <!-- 群 @mentions 已选列表与选择器 -->
        <div v-if="selectedMentions.length > 0" class="flex flex-wrap gap-6px" data-testid="v2-selected-mentions">
          <span
            v-for="uid in selectedMentions"
            :key="uid"
            class="inline-flex items-center gap-4px px-8px py-2px rounded-full bg-v2-active text-v2-ai-ink text-12px font-500"
            :data-testid="`v2-mention-chip-${uid}`">
            @{{ resolveSenderLabel(uid) }}
            <button
              type="button"
              class="border-0 bg-transparent text-v2-ai-ink cursor-pointer p-0 inline-flex items-center"
              aria-label="移除提及成员"
              @click="removeMention(uid)">
              <X :size="12" />
            </button>
          </span>
        </div>

        <div
          v-if="showMentionPicker && room.roomType === 'GROUP'"
          class="flex flex-wrap gap-6px p-8px rounded-8px bg-v2-sidebar border border-solid border-v2-border"
          data-testid="v2-mention-picker">
          <span v-if="mentionableMembers.length === 0" class="text-12px text-v2-muted">暂无可 @ 的群成员</span>
          <button
            v-for="member in mentionableMembers"
            :key="member.userId"
            type="button"
            class="px-8px py-4px rounded-6px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-ink hover:border-v2-accent hover:text-v2-accent cursor-pointer transition-colors"
            :data-testid="`v2-mention-option-${member.userId}`"
            @click="addMention(member.userId)">
            @{{ resolveRoomDisplayName(member.nicknameInRoom, member.user.displayName) }}
          </button>
        </div>

        <div
          v-if="localError || sendError"
          class="flex items-center gap-6px text-12px text-v2-danger"
          data-testid="v2-chat-send-error">
          <AlertCircle :size="14" class="shrink-0" />
          <span>{{ localError || sendError }}</span>
        </div>

        <div
          v-if="cancelError"
          class="flex items-center gap-6px text-12px text-v2-danger"
          data-testid="v2-bot-cancel-error">
          <AlertCircle :size="14" class="shrink-0" />
          <span>{{ cancelError }}</span>
        </div>

        <div
          v-if="isBotDirectOff"
          class="px-12px py-8px rounded-8px bg-v2-warn-bg text-v2-warn text-12px border border-solid border-v2-warn-border"
          data-testid="v2-bot-policy-banner">
          当前策略已暂停向 Bot 发送新消息，仍可查看历史消息与既有附件。
        </div>

        <div
          v-else-if="currentMuteState.blocked"
          class="px-12px py-8px rounded-8px bg-v2-warn-bg text-v2-warn text-12px border border-solid border-v2-warn-border"
          data-testid="v2-chat-mute-banner">
          {{ muteBannerText }}
        </div>

        <!-- 本地待发附件暂存队列（点击发送时才执行 presign -> OSS PUT -> POST /messages，绝不进 IDB Outbox） -->
        <div
          v-if="stagedFiles.length > 0 && !isBotDirectOff"
          class="flex flex-col gap-6px px-10px py-8px rounded-8px bg-v2-sidebar border border-solid border-v2-border"
          data-testid="v2-composer-staged-files">
          <div class="flex items-center justify-between gap-8px text-11px text-v2-muted">
            <span>待发送附件 ({{ stagedFiles.length }}/{{ MAX_ATTACHMENTS_PER_MESSAGE }})</span>
            <div class="flex items-center gap-6px">
              <button
                v-if="stagingFailed && !sending"
                type="button"
                class="px-8px py-2px rounded-6px border border-solid border-v2-danger bg-v2-canvas text-v2-danger text-11px cursor-pointer"
                data-testid="v2-staged-retry"
                aria-label="重试发送待传附件"
                @click="submitDraft">
                重试发送
              </button>
              <button
                type="button"
                class="px-8px py-2px rounded-6px border border-solid border-v2-border bg-v2-canvas text-v2-muted hover:text-v2-ink text-11px cursor-pointer disabled:opacity-45"
                data-testid="v2-staged-clear"
                aria-label="清空待发送附件"
                :disabled="sending"
                @click="clearStagedFiles">
                清空
              </button>
            </div>
          </div>
          <div class="flex flex-wrap gap-6px">
            <div
              v-for="file in stagedFiles"
              :key="file.id"
              class="inline-flex items-center gap-6px px-8px py-4px rounded-6px bg-v2-canvas border border-solid border-v2-border text-12px text-v2-ink max-w-220px"
              :data-testid="`v2-staged-file-${file.id}`">
              <ImageIcon v-if="isSupportedImageMime(file.mimeType)" :size="13" class="text-v2-accent shrink-0" />
              <FileText v-else :size="13" class="text-v2-muted shrink-0" />
              <span class="truncate">{{ file.name }}</span>
              <span class="text-11px text-v2-muted font-v2-mono shrink-0">{{ formatByteSize(file.byteSize) }}</span>
              <button
                type="button"
                class="border-0 bg-transparent text-v2-muted hover:text-v2-danger cursor-pointer p-0 inline-flex items-center disabled:opacity-45"
                :data-testid="`v2-staged-file-remove-${file.id}`"
                aria-label="移除待发送附件"
                :disabled="sending"
                @click="removeStagedFile(file.id)">
                <X :size="12" />
              </button>
            </div>
          </div>
        </div>

        <!-- 统一圆角输入框卡片（12px 圆角，#FFFFFF，1px #E4E9F0，聚焦 #2563EB + 柔光环） -->
        <div
          v-if="!isBotDirectOff"
          class="v2-composer-box rounded-12px border border-solid border-v2-border bg-v2-canvas transition-all"
          :class="currentMuteState.blocked ? 'opacity-70' : ''">
          <textarea
            ref="composerInputRef"
            v-model="draft"
            rows="2"
            class="w-full px-14px pt-12px pb-4px bg-transparent border-0 resize-none text-14px leading-normal text-v2-ink placeholder:text-v2-muted box-border outline-none disabled:cursor-not-allowed"
            :placeholder="composerPlaceholder"
            :disabled="currentMuteState.blocked || sending"
            data-testid="v2-composer-input"
            aria-label="消息输入框"
            @compositionstart="imeGuard.onCompositionStart()"
            @compositionend="imeGuard.onCompositionEnd()"
            @keydown="handleKeydown"
            @paste="handlePasteFiles" />
          <div class="flex items-center justify-between px-10px pb-10px pt-4px">
            <!-- 左侧简洁图标工具栏（仅保留附件、图片、@提及；严禁 `/` 斜杠占位按钮） -->
            <div class="flex items-center gap-4px">
              <button
                v-if="canShowAttachmentButtons"
                type="button"
                class="w-32px h-32px rounded-8px border-0 bg-transparent text-v2-muted hover:bg-v2-sidebar hover:text-v2-ink flex items-center justify-center cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
                data-testid="v2-composer-pick-file"
                aria-label="发送文件"
                title="添加文件（最多 5 个）"
                :disabled="currentMuteState.blocked || sending"
                @click="pickAndStage('file')">
                <Paperclip :size="16" />
              </button>
              <button
                v-if="canShowAttachmentButtons"
                type="button"
                class="w-32px h-32px rounded-8px border-0 bg-transparent text-v2-muted hover:bg-v2-sidebar hover:text-v2-ink flex items-center justify-center cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
                data-testid="v2-composer-pick-image"
                aria-label="发送图片"
                title="添加图片（最多 5 个）"
                :disabled="currentMuteState.blocked || sending"
                @click="pickAndStage('image')">
                <ImageIcon :size="16" />
              </button>
              <button
                v-if="room.roomType === 'GROUP'"
                type="button"
                class="w-32px h-32px rounded-8px border-0 bg-transparent text-v2-muted hover:bg-v2-sidebar hover:text-v2-ink flex items-center justify-center cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
                data-testid="v2-mention-toggle"
                aria-label="选择群成员提及"
                title="提及群成员"
                :disabled="currentMuteState.blocked || sending"
                @click="showMentionPicker = !showMentionPicker">
                <AtSign :size="16" />
              </button>
            </div>

            <!-- 右侧主发送按钮 -->
            <button
              type="button"
              class="inline-flex items-center gap-6px px-14px py-6px rounded-8px bg-v2-accent hover:bg-v2-accent-hover text-white border-0 text-13px font-600 cursor-pointer shrink-0 disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
              data-testid="v2-composer-send"
              aria-label="发送消息"
              :disabled="currentMuteState.blocked || sending || (!draft.trim() && stagedFiles.length === 0)"
              @click="submitDraft">
              <span>{{ sending ? '发送中...' : '发送' }}</span>
              <Send :size="14" />
            </button>
          </div>
        </div>
      </footer>
    </template>

    <!-- 文件应用内预览弹层（z-50）与图片/Mermaid 灯箱（z-60，Teleport to body） -->
    <V2FilePreviewDialog
      :attachment="previewAttachment"
      :room-id="room?.roomId ?? null"
      :suspend-escape="Boolean(lightboxState)"
      @close="previewAttachment = null"
      @download="downloadFileAttachment"
      @open-lightbox="openSvgLightbox" />
    <V2ImageLightbox :state="lightboxState" @close="lightboxState = null" @download="downloadImageByAttachmentId" />
  </section>
</template>

<script setup lang="ts">
import {
  AlertCircle,
  ArrowLeft,
  AtSign,
  Bot,
  Check,
  CheckCheck,
  Copy,
  FileText,
  Hash,
  Image as ImageIcon,
  MessageSquare,
  Paperclip,
  Quote,
  RefreshCw,
  Send,
  SlidersHorizontal,
  Sparkles,
  Square,
  X
} from 'lucide-vue-next'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import V2FilePreviewDialog from '@/components/chat-render/V2FilePreviewDialog.vue'
import V2ImageLightbox from '@/components/chat-render/V2ImageLightbox.vue'
import type { LightboxItem, LightboxState } from '@/components/chat-render/lightboxTypes'
import V2MessageBody from '@/components/V2MessageBody.vue'
import { DEFAULT_V2_API_PATH, resolveV2Endpoints } from '@/config/deployment'
import { showMessageSeq } from '@/config/runtimeConfig'
import { resolveAvatarDisplayUrl } from '@/core/api'
import { ensurePermissionOnGesture } from '@/core/botTerminalNotifier'
import { copyTextToClipboard } from '@/core/clipboard'
import { getV2CoreContext } from '@/core/context'
import { deriveCurrentUserMuteState, formatMuteUntilLabel, resolveMyGroupRole } from '@/core/groupPermissions'
import { createImeComposerGuard } from '@/core/ime'
import { BOT_FULL_TEXT_EXPAND_MAX_BYTES } from '@/core/markdown'
import {
  FULL_TEXT_ATTACHMENT_ROLE,
  type FullTextViewState,
  isSupportedImageMime,
  MAX_ATTACHMENTS_PER_MESSAGE,
  type MixedAttachmentItem,
  normalizeMessageBody,
  validateHumanTextLimit
} from '@/core/messageBody'
import { isSeqAfterJoinBoundary, resolveQuotedMessagePreview } from '@/core/seq'
import {
  describeBotTaskState,
  describeRunPhase,
  type V2BotTaskEntry,
  type V2RoomBusyEntry,
  type V2RunProgressEntry
} from '@/core/stores/bot'
import type { V2InFlightUpload } from '@/core/stores/chat'
import {
  BOT_NOT_FRIEND_ERROR_MESSAGE,
  BOT_POLICY_DENIED_FALLBACK,
  BOT_PRIVATE_ERROR_MESSAGE,
  type BotMode,
  formatBotShareAuthError,
  formatGroupMuteOrPermissionError,
  isBotAccount,
  isBotRefreshableTask,
  isNonRetryableBotAuthErrorCode,
  isNonRetryableGroupMuteErrorCode,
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
  sending?: boolean
  members?: RoomMemberDto[]
  usersById?: Record<string, PublicUser>
  currentUserId?: string
  blockedUserIds?: string[]
  inFlightUploads?: V2InFlightUpload[]
  tasksByMessageId?: Record<string, V2BotTaskEntry[]>
  busyRuns?: V2RoomBusyEntry[]
  runProgress?: V2RunProgressEntry[]
  botMode?: BotMode
  botIds?: string[]
  allOwnedBotIds?: string[]
  cancellingKeys?: Record<string, boolean>
  cancelError?: string | null
  nowMs?: number
}>()

const emit = defineEmits<{
  (e: 'back'): void
  (e: 'send', text: string, meta?: { inReplyTo?: string | null; mentions?: string[] }): void
  (
    e: 'send-composed',
    payload: {
      text: string
      files: PickedFile[]
      inReplyTo?: string | null
      mentions?: string[]
      onUploadsReady?: () => void
      onSuccess?: () => void
      onError?: (message: string) => void
    }
  ): void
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
  (e: 'refresh-task', payload: { roomId: string; runId: string; messageId: string; targetBotId: string }): void
  (e: 'cancel-task', payload: { roomId: string; messageId: string; botId: string }): void
}>()

const draft = ref('')
const stagedFiles = ref<PickedFile[]>([])
const stagingFailed = ref(false)
const localError = ref<string | null>(null)
const isDragOver = ref(false)
const showMentionPicker = ref(false)
const selectedMentions = ref<string[]>([])
const activeReplyTarget = ref<V2TimelineItem | null>(null)
const scrollContainerRef = ref<HTMLElement | null>(null)
const composerInputRef = ref<HTMLTextAreaElement | null>(null)
const imeGuard = createImeComposerGuard()

const copiedKey = ref<string | null>(null)
let copiedTimer: ReturnType<typeof setTimeout> | null = null

const isNativePlatform = ref(false)
const lightboxState = ref<LightboxState | null>(null)
const previewAttachment = ref<MixedAttachmentItem | null>(null)
const attachmentPreviewById = ref<Record<string, { url: string; localCached: boolean }>>({})
const attachmentErrorById = ref<Record<string, { code: string; message: string; retryable: boolean }>>({})
const loadingAttachments = ref<Record<string, boolean>>({})
const attachmentAbortControllers = new Map<string, AbortController>()
const inFlightPreviewPromises = new Map<string, Promise<void>>()
// #625：FULL_TEXT 展开全文严格仅存在当前房间组件内存中，切房/卸载/切号即中止并清空
const fullTextStateById = ref<Record<string, FullTextViewState>>({})
const fullTextAbortControllers = new Map<string, AbortController>()
const inFlightFullTextPromises = new Map<string, Promise<void>>()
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
    (run) => run.roomId === props.room!.roomId && run.state === 'BUSY' && !blockedSet.value.has(run.targetBotId)
  )
})

const visibleRunProgress = computed<V2RunProgressEntry[]>(() => {
  if (!props.room || !props.runProgress) return []
  return props.runProgress.filter((entry) => entry.roomId === props.room!.roomId && !blockedSet.value.has(entry.botId))
})

const runProgressSignature = computed(() =>
  visibleRunProgress.value.map((entry) => `${entry.key}:${entry.chunkSeq}:${entry.phase ?? ''}`).join('|')
)

const CANCELLABLE_BOT_TASK_STATES = new Set<string>(['PENDING_HANDOVER', 'QUEUED', 'RUNNING', 'UNKNOWN_AFTER_RESTART'])

const isBotCancellableTask = (task: V2BotTaskEntry): boolean => {
  return CANCELLABLE_BOT_TASK_STATES.has(task.state)
}

const allOwnedBotIdSet = computed(() => new Set(props.allOwnedBotIds ?? []))

const canCancelRunProgress = (progress: V2RunProgressEntry): boolean => {
  if (allOwnedBotIdSet.value.has(progress.botId)) {
    return true
  }
  const triggerMsg = timelineByMessageId.value[progress.triggerMessageId]
  if (triggerMsg) {
    return Boolean(triggerMsg.isSelf || (props.currentUserId && triggerMsg.senderId === props.currentUserId))
  }
  const tasks = props.tasksByMessageId?.[progress.triggerMessageId]
  return Boolean(tasks?.some((t) => t.targetBotId === progress.botId))
}

const isTaskCancelling = (messageId: string, botId: string): boolean => {
  if (!props.room || !props.cancellingKeys) return false
  return Boolean(props.cancellingKeys[`${props.room.roomId}::${messageId}::${botId}`])
}

const emitCancelTask = (messageId: string, botId: string) => {
  if (!props.room || isTaskCancelling(messageId, botId)) return
  emit('cancel-task', {
    roomId: props.room.roomId,
    messageId,
    botId
  })
}

const busySummaryText = computed(() => {
  const names = Array.from(new Set(visibleBusyRuns.value.map((run) => resolveSenderLabel(run.targetBotId))))
  return names.join('、')
})

const getTasksForItem = (item: V2TimelineItem): V2BotTaskEntry[] => {
  if (!item.messageId || !props.tasksByMessageId) return []
  return props.tasksByMessageId[item.messageId] ?? []
}

const formatTaskDisplay = (task: V2BotTaskEntry) => {
  return describeBotTaskState(task, effectiveNowMs.value)
}

const taskToneClass = (task: V2BotTaskEntry): string => {
  const tone = formatTaskDisplay(task).tone
  if (tone === 'success') return 'bg-#f0fdf4 border-#bbf7d0 text-#166534'
  if (tone === 'warning') return 'bg-v2-warn-bg border-v2-warn-border text-v2-warn'
  if (tone === 'danger') return 'bg-#fef2f2 border-#fecaca text-v2-danger'
  if (tone === 'info') return 'bg-v2-ai-bg border-v2-ai-border border-l-3px border-l-v2-ai-bar text-v2-ai-ink'
  return 'bg-v2-sidebar border-v2-border text-v2-muted'
}

const emitRefreshTask = (task: V2BotTaskEntry) => {
  if (!props.room || !task.runId) return
  emit('refresh-task', {
    roomId: props.room.roomId,
    runId: task.runId,
    messageId: task.messageId,
    targetBotId: task.targetBotId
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

const timelineTopDividerLabel = computed(() => {
  if (visibleTimeline.value.length === 0) return '暂无消息'
  const first = visibleTimeline.value[0]
  const ms = first.committedAt ? Date.parse(first.committedAt) : first.createdAtMs
  if (!Number.isFinite(ms) || ms <= 0) return '已加载全部可见历史'
  const target = new Date(ms)
  const now = new Date()
  if (
    target.getFullYear() === now.getFullYear() &&
    target.getMonth() === now.getMonth() &&
    target.getDate() === now.getDate()
  ) {
    return '今天'
  }
  return `${target.getMonth() + 1}月${target.getDate()}日`
})

const lastTailKey = computed(() =>
  visibleTimeline.value.length > 0 ? visibleTimeline.value[visibleTimeline.value.length - 1].key : null
)

const roomUploads = computed(() => {
  if (!props.room || !props.inFlightUploads) return []
  return props.inFlightUploads.filter((u) => u.roomId === props.room!.roomId)
})

const effectiveBotMode = computed<BotMode>(() => props.botMode ?? 'DIRECT_ONLY')
const ownedBotIdSet = computed(() => new Set(props.botIds ?? []))

const membersByUserId = computed<Record<string, RoomMemberDto>>(() => {
  const map: Record<string, RoomMemberDto> = {}
  for (const m of props.members ?? []) {
    map[m.userId] = m
  }
  return map
})

const isPositiveBotUser = (userId: string | null | undefined, user?: PublicUser | null): boolean => {
  if (!userId) return false
  if (isBotAccount(user)) return true
  if (isBotAccount(props.usersById?.[userId])) return true
  if (isBotAccount(membersByUserId.value[userId]?.user)) return true
  if (isBotAccount({ id: userId })) return true
  return ownedBotIdSet.value.has(userId)
}

const isDirectBotRoom = computed(() => {
  if (!props.room || props.room.roomType !== 'DIRECT' || !props.room.peerUserId) return false
  return isPositiveBotUser(props.room.peerUserId, props.room.peerUser)
})

const myGroupRole = computed(() => resolveMyGroupRole(props.room, props.currentUserId, props.members))
const currentMuteState = computed(() =>
  deriveCurrentUserMuteState(props.room, myGroupRole.value, props.nowMs ?? Date.now())
)
const muteBannerText = computed(() => {
  const state = currentMuteState.value
  if (!state.blocked) return ''
  if (state.reason === 'MEMBER_MUTED') {
    if (state.isPermanent) {
      return '你已被禁言（永久禁言），暂无法发言或上传文件'
    }
    return `你已被禁言（至 ${formatMuteUntilLabel(state.until, false)}），暂无法发言或上传文件`
  }
  return '当前已开启全员禁言，仅群主和管理员可发言或上传文件'
})

const isBotDirectOff = computed(() => isDirectBotRoom.value && effectiveBotMode.value === 'OFF')
const canShowAttachmentButtons = computed(() => !(isDirectBotRoom.value && effectiveBotMode.value !== 'ALL'))
const canUploadAttachment = computed(() => canShowAttachmentButtons.value && !currentMuteState.value.blocked)

const headerMetaBadge = computed<string | null>(() => {
  if (!props.room) return null
  if (props.room.roomType === 'GROUP') {
    const memberList = props.members ?? []
    if (memberList.length === 0) return '群聊'
    const firstBot = memberList.find((m) => isPositiveBotUser(m.userId, m.user))
    if (firstBot) {
      const botName = resolveRoomDisplayName(firstBot.nicknameInRoom, firstBot.user.displayName)
      return `${memberList.length} 位成员 · 已拉入 ${botName}`
    }
    return `${memberList.length} 位成员`
  }
  if (isDirectBotRoom.value) return 'AI 助手'
  return null
})

const composerPlaceholder = computed(() => {
  if (!props.room) return '输入消息'
  if (props.room.roomType === 'GROUP') {
    const groupBot = (props.members ?? []).find((m) => isPositiveBotUser(m.userId, m.user))
    if (groupBot && effectiveBotMode.value === 'ALL') {
      const botName = resolveRoomDisplayName(groupBot.nicknameInRoom, groupBot.user.displayName)
      return `发送消息给 #${props.room.displayName}，或 @${botName} 提问…`
    }
    return `发送消息给 #${props.room.displayName}…`
  }
  return `发送消息给 ${props.room.displayName}…`
})

const mentionableMembers = computed(() => {
  return (props.members ?? []).filter((m) => {
    if (m.userId === props.currentUserId || blockedSet.value.has(m.userId)) return false
    if (effectiveBotMode.value !== 'ALL' && isPositiveBotUser(m.userId, m.user)) return false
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
  if (props.room?.peerUser?.id === userId && (props.room.peerUser.displayName || props.room.peerUser.username)) {
    return props.room.peerUser.displayName || props.room.peerUser.username
  }
  if (props.currentUserId && userId === props.currentUserId) {
    return '我'
  }
  return userId
}

interface MentionBadgeEntry {
  userId: string
  label: string
  isMe: boolean
}

const getMentionEntries = (item: V2TimelineItem): MentionBadgeEntry[] => {
  const mentions = normalizeMentions(item.mentions)
  if (mentions.length === 0) return []
  return mentions.map((userId) => ({
    userId,
    label: resolveSenderLabel(userId),
    isMe: Boolean(props.currentUserId && userId === props.currentUserId)
  }))
}

const mentionPillClass = (isMe: boolean): string => {
  if (isMe) {
    return 'bg-v2-warn-bg text-v2-warn border border-solid border-v2-warn-border font-600'
  }
  return 'bg-v2-active text-v2-ai-ink font-500'
}

const apiBaseUrl = computed(() => {
  try {
    const ctx = getV2CoreContext()
    return resolveV2Endpoints({ runtimePlatform: ctx.platform.runtime.runtimePlatform }).apiBaseUrl
  } catch {
    return DEFAULT_V2_API_PATH
  }
})

const resolveSenderAvatar = (userId: string): string | null => {
  const member = membersByUserId.value[userId]
  const peerAvatar = props.room?.peerUser?.id === userId ? props.room.peerUser.avatarUrl : null
  const rawUrl = member?.user?.avatarUrl ?? props.usersById?.[userId]?.avatarUrl ?? peerAvatar ?? null
  return resolveAvatarDisplayUrl(rawUrl, apiBaseUrl.value)
}

const humanAvatarClass = (item: V2TimelineItem): string => {
  if (item.isSelf) {
    return 'bg-v2-active text-v2-ai-ink border border-solid border-v2-border'
  }
  return 'bg-v2-rail text-v2-ink'
}

const formatMessageTime = (item: V2TimelineItem): string => {
  const ms = item.committedAt ? Date.parse(item.committedAt) : item.createdAtMs
  if (!Number.isFinite(ms) || ms <= 0) return ''
  const dt = new Date(ms)
  const hh = String(dt.getHours()).padStart(2, '0')
  const mm = String(dt.getMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

// #625：WYSIWYG 同步复制 — 收起态仅复制预览正文，展开态复制已加载的完整 .md 正文，绝不触发异步 fetch
const getCopyableText = (item: V2TimelineItem): string => {
  const normalized = normalizeMessageBody(item.kind, item.body)
  if (item.senderType === 'BOT') {
    const fullTextAtt = normalized.files.find((file) => file.role === FULL_TEXT_ATTACHMENT_ROLE)
    if (fullTextAtt) {
      const state = fullTextStateById.value[fullTextAtt.attachmentId]
      if (state?.expanded && state.text !== null && state.text.trim().length > 0) {
        return state.text
      }
    }
  }
  const text = item.kind === 'TEXT' && item.text ? item.text : normalized.text
  return text.trim().length > 0 ? text : ''
}

const handleCopyText = async (key: string, text: string) => {
  const ok = await copyTextToClipboard(text)
  if (!ok) return
  copiedKey.value = key
  if (copiedTimer !== null) clearTimeout(copiedTimer)
  copiedTimer = setTimeout(() => {
    if (copiedKey.value === key) copiedKey.value = null
    copiedTimer = null
  }, 1800)
}

const handleContinueFollowup = (item: V2TimelineItem) => {
  if (isBotDirectOff.value || currentMuteState.value.blocked) return
  selectReplyTarget(item)
  if (
    props.room?.roomType === 'GROUP' &&
    effectiveBotMode.value === 'ALL' &&
    item.senderId &&
    !blockedSet.value.has(item.senderId)
  ) {
    addMention(item.senderId)
  }
  void nextTick(() => {
    composerInputRef.value?.focus()
  })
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

const formatByteSize = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`
}

const isRetryableOutboxError = (errorCode: string | null): boolean => {
  return (
    errorCode !== 'SEND_KEY_CONFLICT' &&
    errorCode !== 'INVALID_ARGUMENT' &&
    errorCode !== 'ATTACHMENT_NOT_FOUND' &&
    errorCode !== 'ATTACHMENT_ALREADY_BOUND' &&
    errorCode !== 'ATTACHMENT_EXPIRED' &&
    errorCode !== 'USER_NOT_FOUND' &&
    !isNonRetryableBotAuthErrorCode(errorCode) &&
    !isNonRetryableGroupMuteErrorCode(errorCode)
  )
}

const formatOutboxError = (errorCode: string | null): string => {
  const groupMuteError = formatGroupMuteOrPermissionError(errorCode)
  if (groupMuteError) return groupMuteError
  if (errorCode === 'BOT_POLICY_DENIED' || errorCode === 'AICLAW_POLICY_DENIED') return BOT_POLICY_DENIED_FALLBACK
  if (errorCode === 'BOT_PRIVATE') return BOT_PRIVATE_ERROR_MESSAGE
  if (errorCode === 'BOT_NOT_FRIEND') return BOT_NOT_FRIEND_ERROR_MESSAGE
  if (errorCode === 'SEND_KEY_CONFLICT') return '发送键冲突 (409 SEND_KEY_CONFLICT)'
  if (errorCode === 'SEND_IN_PROGRESS') return '消息正在处理中，请稍后重试 (503 SEND_IN_PROGRESS)'
  if (errorCode === 'MESSAGE_CACHE_UNAVAILABLE') return '消息缓存暂不可用，请稍后重试 (503 MESSAGE_CACHE_UNAVAILABLE)'
  if (
    errorCode === 'MESSAGE_DELIVERY_UNAVAILABLE' ||
    errorCode === 'SERVICE_UNAVAILABLE' ||
    errorCode === 'MQ_SEND_FAILED' ||
    errorCode === 'MESSAGE_PUBLISH_FAILED' ||
    errorCode === 'HTTP_503'
  ) {
    return `消息发送暂不可用，请点击重试 (503 ${errorCode})`
  }
  if (errorCode === 'INVALID_ARGUMENT') return '消息参数或附件校验失败，请重新上传发送 (400 INVALID_ARGUMENT)'
  if (errorCode === 'ATTACHMENT_ALREADY_BOUND') return '附件已被绑定 (409 ATTACHMENT_ALREADY_BOUND)'
  if (errorCode === 'ATTACHMENT_EXPIRED') return '附件已过期，请重新上传 (410 ATTACHMENT_EXPIRED)'
  if (errorCode === 'ATTACHMENT_NOT_FOUND') return '附件不存在或无权绑定 (404 ATTACHMENT_NOT_FOUND)'
  if (errorCode === 'MEMBER_EPOCH_STALE') return '成员代次已变更，请刷新后重发 (409 MEMBER_EPOCH_STALE)'
  if (errorCode === 'USER_BLOCKED') return '因屏蔽关系无法发送 (403 USER_BLOCKED)'
  if (errorCode === 'USER_NOT_FOUND') return '该 Bot 已停用或已删除 (404 USER_NOT_FOUND)'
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

const loadAttachmentPreview = async (body: MixedAttachmentItem): Promise<void> => {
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

const openImageLightbox = (item: V2TimelineItem, clickedImg: MixedAttachmentItem) => {
  const normalized = normalizeMessageBody(item.kind, item.body)
  const loadedItems: LightboxItem[] = []
  let initialIndex = 0
  for (const img of normalized.images) {
    const preview = attachmentPreviewById.value[img.attachmentId]
    if (!preview) continue
    if (img.attachmentId === clickedImg.attachmentId) {
      initialIndex = loadedItems.length
    }
    loadedItems.push({
      kind: 'image',
      src: preview.url,
      title: img.fileName,
      attachmentId: img.attachmentId
    })
  }
  if (loadedItems.length === 0) return
  lightboxState.value = { items: loadedItems, initialIndex }
}

const openSvgLightbox = (svgItem: LightboxItem) => {
  lightboxState.value = { items: [svgItem], initialIndex: 0 }
}

const openFilePreview = (file: MixedAttachmentItem) => {
  previewAttachment.value = file
}

const downloadImageByAttachmentId = async (attachmentId: string) => {
  for (const item of visibleTimeline.value) {
    const normalized = normalizeMessageBody(item.kind, item.body)
    const found = normalized.images.find((img) => img.attachmentId === attachmentId)
    if (found) {
      await openImageAttachment(found)
      return
    }
  }
}

const openImageAttachment = async (body: MixedAttachmentItem) => {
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

  if (isNativePlatform.value && !attachmentPreviewById.value[body.attachmentId]) {
    await loadAttachmentPreview(body)
    if (
      signal.aborted ||
      !ctx.platform.sessionEpoch.isCurrent(epoch) ||
      props.room?.roomId !== roomId ||
      !attachmentPreviewById.value[body.attachmentId]
    ) {
      return
    }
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

const downloadFileAttachment = async (body: MixedAttachmentItem) => {
  if (!props.room) return
  let ctx: ReturnType<typeof getV2CoreContext>
  try {
    ctx = getV2CoreContext()
  } catch {
    return
  }
  const epoch = ctx.platform.sessionEpoch.current
  const roomId = props.room.roomId

  // 原生端仍落盘至账号本地 attachments/ 并调用系统打开；
  // Web 端严禁走 resolveAttachmentPreviewUrl / IDB，直接走 HEAD 预检 + 原生下载流
  if (isNativePlatform.value) {
    if (!attachmentPreviewById.value[body.attachmentId]) {
      await loadAttachmentPreview(body)
    }
    if (
      !ctx.platform.sessionEpoch.isCurrent(epoch) ||
      props.room?.roomId !== roomId ||
      !attachmentPreviewById.value[body.attachmentId]
    ) {
      return
    }
    const ctrl = ensureAttachmentAbortController(body.attachmentId)
    try {
      await ctx.platform.file.openOrSaveAttachment(body.attachmentId, epoch, ctrl.signal)
    } catch (error) {
      if (
        ctrl.signal.aborted ||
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
    return
  }

  if (loadingAttachments.value[body.attachmentId]) return
  const ctrl = ensureAttachmentAbortController(body.attachmentId)
  const signal = ctrl.signal
  loadingAttachments.value = { ...loadingAttachments.value, [body.attachmentId]: true }
  if (attachmentErrorById.value[body.attachmentId]) {
    const nextErr = { ...attachmentErrorById.value }
    delete nextErr[body.attachmentId]
    attachmentErrorById.value = nextErr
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
    const isCurrentCtrl = attachmentAbortControllers.get(body.attachmentId) === ctrl
    if (isCurrentCtrl) {
      attachmentAbortControllers.delete(body.attachmentId)
    }
    if (isCurrentCtrl && loadingAttachments.value[body.attachmentId]) {
      const nextLoading = { ...loadingAttachments.value }
      delete nextLoading[body.attachmentId]
      loadingAttachments.value = nextLoading
    }
  }
}

const classifyFullTextLoadError = (error: unknown): { code: string; message: string; retryable: boolean } => {
  if (error instanceof V2HttpError) {
    if (error.status === 410 || error.code === 'ATTACHMENT_EXPIRED') {
      return { code: 'ATTACHMENT_EXPIRED', message: '完整回复已过期，无法展开，请查看上方预览', retryable: false }
    }
    if (error.status === 404 || error.code === 'ATTACHMENT_NOT_FOUND') {
      return { code: 'ATTACHMENT_NOT_FOUND', message: '完整回复不存在或当前无权访问', retryable: false }
    }
    if (error.status === 503 || error.code === 'ATTACHMENT_UNAVAILABLE') {
      return { code: 'ATTACHMENT_UNAVAILABLE', message: '完整回复加载暂不可用，请稍后重试', retryable: true }
    }
    return { code: error.code, message: `${error.code}: ${error.message}`, retryable: true }
  }
  return {
    code: 'FULL_TEXT_LOAD_ERROR',
    message: error instanceof Error ? error.message : String(error),
    retryable: true
  }
}

const cancelFullTextLoad = (attachmentId: string) => {
  const ctrl = fullTextAbortControllers.get(attachmentId)
  if (ctrl) {
    fullTextAbortControllers.delete(attachmentId)
    ctrl.abort()
  }
  inFlightFullTextPromises.delete(attachmentId)
  const existing = fullTextStateById.value[attachmentId]
  if (existing?.loading) {
    if (existing.text !== null) {
      fullTextStateById.value = {
        ...fullTextStateById.value,
        [attachmentId]: { ...existing, loading: false }
      }
    } else {
      const next = { ...fullTextStateById.value }
      delete next[attachmentId]
      fullTextStateById.value = next
    }
  }
}

const collapseFullText = (attachmentId: string) => {
  const existing = fullTextStateById.value[attachmentId]
  if (!existing) return
  fullTextStateById.value = {
    ...fullTextStateById.value,
    [attachmentId]: { ...existing, expanded: false }
  }
}

const expandFullText = async (body: MixedAttachmentItem): Promise<void> => {
  if (!props.room) return
  // #625：> 2 MiB 展开前即拦截，绝不发起网络请求
  if (body.byteSize > BOT_FULL_TEXT_EXPAND_MAX_BYTES) {
    return
  }

  const existingState = fullTextStateById.value[body.attachmentId]
  if (existingState?.text !== null && existingState?.text !== undefined) {
    fullTextStateById.value = {
      ...fullTextStateById.value,
      [body.attachmentId]: {
        expanded: true,
        loading: false,
        text: existingState.text,
        error: null
      }
    }
    return
  }

  const existingPromise = inFlightFullTextPromises.get(body.attachmentId)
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
  const ctrl = new AbortController()
  fullTextAbortControllers.set(body.attachmentId, ctrl)
  const signal = ctrl.signal

  fullTextStateById.value = {
    ...fullTextStateById.value,
    [body.attachmentId]: {
      expanded: false,
      loading: true,
      text: null,
      error: null
    }
  }

  let registered = false
  let settled = false
  let run!: Promise<void>
  run = (async () => {
    try {
      const text = await ctx.platform.file.readAttachmentText({
        attachmentId: body.attachmentId,
        roomId,
        fileName: body.fileName,
        contentType: body.contentType,
        expiresAt: body.expiresAt,
        sessionEpoch: epoch,
        signal
      })
      if (signal.aborted || !ctx.platform.sessionEpoch.isCurrent(epoch) || props.room?.roomId !== roomId) return
      fullTextStateById.value = {
        ...fullTextStateById.value,
        [body.attachmentId]: {
          expanded: true,
          loading: false,
          text,
          error: null
        }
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
      fullTextStateById.value = {
        ...fullTextStateById.value,
        [body.attachmentId]: {
          expanded: false,
          loading: false,
          text: null,
          error: classifyFullTextLoadError(error)
        }
      }
    } finally {
      settled = true
      const isCurrentRun = registered
        ? inFlightFullTextPromises.get(body.attachmentId) === run
        : fullTextAbortControllers.get(body.attachmentId) === ctrl
      if (inFlightFullTextPromises.get(body.attachmentId) === run) {
        inFlightFullTextPromises.delete(body.attachmentId)
      }
      if (fullTextAbortControllers.get(body.attachmentId) === ctrl) {
        fullTextAbortControllers.delete(body.attachmentId)
      }
      if (isCurrentRun && fullTextStateById.value[body.attachmentId]?.loading) {
        const next = { ...fullTextStateById.value }
        delete next[body.attachmentId]
        fullTextStateById.value = next
      }
    }
  })()

  if (!settled) {
    registered = true
    inFlightFullTextPromises.set(body.attachmentId, run)
  }
  await run
}

const abortAndResetPreviews = () => {
  lightboxState.value = null
  previewAttachment.value = null
  for (const ctrl of attachmentAbortControllers.values()) {
    ctrl.abort()
  }
  attachmentAbortControllers.clear()
  inFlightPreviewPromises.clear()
  attachmentPreviewById.value = {}
  attachmentErrorById.value = {}
  loadingAttachments.value = {}
  for (const ctrl of fullTextAbortControllers.values()) {
    ctrl.abort()
  }
  fullTextAbortControllers.clear()
  inFlightFullTextPromises.clear()
  fullTextStateById.value = {}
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
  if (copiedTimer !== null) {
    clearTimeout(copiedTimer)
    copiedTimer = null
  }
  unsubEpochChange?.()
  unsubEpochChange = null
  abortAndResetPreviews()
})

watch(
  () => props.sendError,
  (nextError) => {
    if (nextError) {
      localError.value = null
    }
  }
)

watch(blockedSet, (nextBlocked) => {
  if (activeReplyTarget.value && nextBlocked.has(activeReplyTarget.value.senderId)) {
    activeReplyTarget.value = null
  }
  if (selectedMentions.value.some((uid) => nextBlocked.has(uid))) {
    selectedMentions.value = selectedMentions.value.filter((uid) => !nextBlocked.has(uid))
  }
})

const NEAR_BOTTOM_THRESHOLD_PX = 80

const isNearBottom = (el: HTMLElement | null): boolean => {
  if (!el) return true
  return el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR_BOTTOM_THRESHOLD_PX
}

const scrollToBottom = async () => {
  await nextTick()
  const el = scrollContainerRef.value
  if (el) {
    el.scrollTop = el.scrollHeight
  }
}

watch(runProgressSignature, (nextSig, prevSig) => {
  if (!nextSig || nextSig === prevSig) return
  if (isNearBottom(scrollContainerRef.value)) {
    void scrollToBottom()
  }
})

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
      stagedFiles.value = []
      stagingFailed.value = false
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
      stagedFiles.value = []
      stagingFailed.value = false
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
  if (currentMuteState.value.blocked) {
    return muteBannerText.value
  }
  return isBotDirectOff.value
    ? '当前策略已暂停向 Bot 发送消息或附件（BOT_POLICY_DENIED）'
    : '当前策略仅支持向 Bot 发送文本消息，暂不支持上传图片或文件（BOT_POLICY_DENIED）'
}

const handleDragOver = () => {
  if (canUploadAttachment.value) {
    isDragOver.value = true
  }
}

const maybeRequestBotNotifyPermission = (mentions?: string[]) => {
  if (isDirectBotRoom.value) {
    ensurePermissionOnGesture()
    return
  }
  if (props.room?.roomType === 'GROUP' && Array.isArray(mentions) && mentions.some((uid) => isPositiveBotUser(uid))) {
    ensurePermissionOnGesture()
  }
}

const formatLocalUploadError = (error: unknown): string => {
  if (error instanceof V2HttpError && error.status === 403) {
    const groupMuteError = formatGroupMuteOrPermissionError(error.code)
    if (groupMuteError) return groupMuteError
    const authError = formatBotShareAuthError(error.code, error.message)
    if (authError) return authError
  }
  return error instanceof Error ? error.message : String(error)
}

const stagePickedFiles = (incoming: PickedFile[]): boolean => {
  if (incoming.length === 0) return false
  // #624：单次多选/拖入/粘贴或累加超过 5 个附件时，整批拒绝（绝不静默截断前 5 个）
  if (
    incoming.length > MAX_ATTACHMENTS_PER_MESSAGE ||
    stagedFiles.value.length + incoming.length > MAX_ATTACHMENTS_PER_MESSAGE
  ) {
    localError.value = `单条消息最多 ${MAX_ATTACHMENTS_PER_MESSAGE} 个附件`
    return false
  }
  stagedFiles.value = [...stagedFiles.value, ...incoming]
  stagingFailed.value = false
  localError.value = null
  return true
}

const removeStagedFile = (id: string) => {
  if (props.sending) return
  stagedFiles.value = stagedFiles.value.filter((f) => f.id !== id)
  if (stagedFiles.value.length === 0) {
    stagingFailed.value = false
    localError.value = null
  }
}

const clearStagedFiles = () => {
  if (props.sending) return
  stagedFiles.value = []
  stagingFailed.value = false
  localError.value = null
}

const pickAndStage = async (accept: 'image' | 'file') => {
  if (!props.room || props.sending) return
  if (!canUploadAttachment.value) {
    localError.value = getDirectAttachmentBlockedError()
    return
  }
  const targetRoomId = props.room.roomId
  localError.value = null
  try {
    const ctx = getV2CoreContext()
    const files = await ctx.platform.file.pickFiles({
      accept,
      multiple: true,
      maxBytes: MAX_ATTACHMENT_BYTES
    })
    if (!props.room || props.room.roomId !== targetRoomId || !canUploadAttachment.value || props.sending) {
      return
    }
    stagePickedFiles(files)
  } catch (error) {
    if (!props.room || props.room.roomId !== targetRoomId) return
    localError.value = formatLocalUploadError(error)
  }
}

const stageWebFiles = (files: FileList | File[]) => {
  if (!props.room || props.sending || files.length === 0) return
  localError.value = null
  const rawList = Array.from(files)
  if (
    rawList.length > MAX_ATTACHMENTS_PER_MESSAGE ||
    stagedFiles.value.length + rawList.length > MAX_ATTACHMENTS_PER_MESSAGE
  ) {
    localError.value = `单条消息最多 ${MAX_ATTACHMENTS_PER_MESSAGE} 个附件`
    return
  }
  try {
    const picked = filesToPickedFiles(rawList, MAX_ATTACHMENT_BYTES)
    stagePickedFiles(picked)
  } catch (error) {
    localError.value = formatLocalUploadError(error)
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
  stageWebFiles(files)
}

const handleDropFiles = (event: DragEvent) => {
  isDragOver.value = false
  const files = event.dataTransfer?.files
  if (!files || files.length === 0) return
  if (!canUploadAttachment.value) {
    localError.value = getDirectAttachmentBlockedError()
    return
  }
  stageWebFiles(files)
}

const submitDraft = () => {
  if (isBotDirectOff.value || currentMuteState.value.blocked || props.sending) return
  const text = draft.value
  const hasNonBlankText = text.trim().length > 0
  const hasFiles = stagedFiles.value.length > 0
  if (!hasNonBlankText && !hasFiles) return

  if (hasNonBlankText) {
    const limitCheck = validateHumanTextLimit(text)
    if (!limitCheck.ok) {
      localError.value = limitCheck.message
      return
    }
  }

  const inReplyTo = activeReplyTarget.value?.messageId ?? undefined
  // 私聊免 @ 直发即触发；仅群聊携带显式 mentions
  const mentions = props.room?.roomType === 'GROUP' ? normalizeMentions(selectedMentions.value) : []
  maybeRequestBotNotifyPermission(mentions)
  localError.value = null

  if (!hasFiles) {
    draft.value = ''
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
    return
  }

  // 含暂存附件：Phase A（presign -> PUT）停留在输入区，全部上传完成移交轻量 Outbox（Phase B）时立即清空输入区；
  // 切房保护：回调严格核对 targetRoomId，绝不污染新切换房间的草稿、暂存队列或错误提示
  const targetRoomId = props.room?.roomId
  let handedOffToOutbox = false
  const resetComposerForTargetRoom = () => {
    draft.value = ''
    stagedFiles.value = []
    stagingFailed.value = false
    localError.value = null
    activeReplyTarget.value = null
    selectedMentions.value = []
    showMentionPicker.value = false
  }
  stagingFailed.value = false
  emit('send-composed', {
    text,
    files: [...stagedFiles.value],
    ...(inReplyTo ? { inReplyTo } : {}),
    ...(mentions.length > 0 ? { mentions } : {}),
    onUploadsReady: () => {
      handedOffToOutbox = true
      if (props.room?.roomId !== targetRoomId) return
      resetComposerForTargetRoom()
    },
    onSuccess: () => {
      if (props.room?.roomId !== targetRoomId) return
      if (!handedOffToOutbox) {
        resetComposerForTargetRoom()
      }
    },
    onError: (message: string) => {
      if (props.room?.roomId !== targetRoomId) return
      if (!handedOffToOutbox) {
        stagingFailed.value = true
      }
      if (message) {
        localError.value = message
      }
    }
  })
}

const handleKeydown = (event: KeyboardEvent) => {
  if (!imeGuard.shouldSubmitOnKeydown(event)) {
    return
  }
  event.preventDefault()
  submitDraft()
}
</script>
