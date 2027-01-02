<template>
  <section
    class="flex flex-col h-full min-h-0 bg-v2-canvas relative"
    data-testid="v2-chat-pane"
    @dragover.prevent="handleDragOver"
    @dragleave.prevent="handleDragLeave"
    @drop.prevent="handleDropFiles">
    <div
      v-if="isDragOver && room && canUploadAttachment && !sending"
      class="absolute inset-0 z-20 bg-v2-accent/10 border-2 border-dashed border-v2-accent flex items-center justify-center pointer-events-none"
      data-testid="v2-chat-drop-overlay">
      <span
        class="px-14px py-8px rounded-8px bg-v2-canvas text-v2-ai-ink text-13px font-600 border border-solid border-v2-ai-border">
        松开鼠标添加图片或文件（单条最多 5 个，单个 ≤50 MiB）
      </span>
    </div>

    <header
      class="h-56px shrink-0 bg-v2-canvas border-b border-solid border-v2-border flex items-center justify-between"
      :class="desktopLayout ? 'px-20px gap-12px' : 'px-12px gap-8px'">
      <div class="flex items-center gap-10px min-w-0">
        <button
          v-if="showBack"
          type="button"
          class="inline-flex items-center gap-4px px-8px py-4px rounded-8px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-muted hover:text-v2-ink cursor-pointer shrink-0"
          data-testid="v2-chat-back"
          :aria-label="isCurrentTopic ? '返回主对话' : '返回会话列表'"
          @click="$emit('back')">
          <ArrowLeft :size="15" />
          <span>返回</span>
        </button>
        <div class="min-w-0">
          <div class="flex items-center gap-8px min-w-0">
            <h2
              class="text-16px font-600 m-0 text-v2-ink truncate flex items-center gap-5px tracking-[-0.015em]"
              data-testid="v2-chat-title">
              <Hash v-if="isCurrentTopic" :size="16" class="text-v2-muted shrink-0" />
              <span class="truncate">{{ room ? room.displayName : '请选择一个会话' }}</span>
            </h2>
            <span
              v-if="desktopLayout && topicParentBadge"
              class="hidden sm:inline-flex items-center text-12px text-v2-muted bg-v2-sidebar px-8px py-2px rounded-6px border border-solid border-v2-border shrink-0"
              data-testid="v2-topic-parent-badge">
              {{ topicParentBadge }}
            </span>
            <span
              v-else-if="desktopLayout && headerMetaBadge"
              class="hidden sm:inline-flex items-center text-12px text-v2-muted bg-v2-sidebar px-8px py-2px rounded-6px border border-solid border-v2-border shrink-0">
              {{ headerMetaBadge }}
            </span>
          </div>
          <p
            v-if="desktopLayout && room && !isUnjoinedTopic && (showMessageSeq || room.muted)"
            class="text-11px text-v2-muted m-0 mt-2px font-v2-mono">
            <span v-if="showMessageSeq" data-testid="v2-chat-header-seq">
              已读 seq={{ room.readSeq }} / 最新 seq={{ room.roomLastSeq }}
            </span>
            <span v-if="room.muted" :class="showMessageSeq ? 'ml-6px' : ''">
              {{ showMessageSeq ? '· 已免打扰' : '已免打扰' }}
            </span>
          </p>
          <p
            v-else-if="!desktopLayout && room && isCurrentTopic"
            class="text-11px text-v2-muted m-0 mt-1px truncate flex items-center gap-4px"
            data-testid="v2-chat-header-meta">
            <span v-if="parentRoom" class="truncate">{{ parentRoom.displayName }}</span>
            <span v-if="parentRoom" aria-hidden="true">·</span>
            <button
              type="button"
              class="border-0 bg-transparent p-0 text-11px text-v2-accent cursor-pointer shrink-0"
              data-testid="v2-topic-return-main"
              @click="$emit('return-to-parent')">
              返回主对话
            </button>
          </p>
          <p
            v-else-if="!desktopLayout && room && (headerMetaBadge || room.muted || showMessageSeq)"
            class="text-11px text-v2-muted m-0 mt-1px truncate"
            data-testid="v2-chat-header-meta">
            <span v-if="headerMetaBadge">{{ headerMetaBadge }}</span>
            <span v-if="room.muted" :class="headerMetaBadge ? 'ml-4px' : ''">
              {{ headerMetaBadge ? '· 已免打扰' : '已免打扰' }}
            </span>
            <span
              v-if="showMessageSeq"
              class="font-v2-mono"
              :class="headerMetaBadge || room.muted ? 'ml-4px' : ''"
              data-testid="v2-chat-header-seq">
              {{ headerMetaBadge || room.muted ? '· ' : '' }}已读 seq={{ room.readSeq }} / 最新 seq={{
                room.roomLastSeq
              }}
            </span>
          </p>
        </div>
      </div>

      <div v-if="room" class="flex items-center gap-6px shrink-0">
        <button
          v-if="desktopLayout && isCurrentTopic"
          type="button"
          class="inline-flex items-center gap-5px px-10px py-5px rounded-8px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-ink hover:border-v2-accent hover:text-v2-accent cursor-pointer transition-colors"
          data-testid="v2-topic-return-main"
          aria-label="返回主对话"
          @click="$emit('return-to-parent')">
          <ArrowLeft :size="13" />
          <span>返回主对话</span>
        </button>
        <!-- A7：群主对话顶栏以多选邀请按钮取代「标记已读」（群子话题顶栏隐藏群邀请） -->
        <button
          v-if="isGroupScoped && !isCurrentTopic"
          type="button"
          class="inline-flex items-center justify-center rounded-8px border border-solid border-v2-border bg-v2-canvas text-v2-ink hover:border-v2-accent hover:text-v2-accent cursor-pointer transition-colors"
          :class="desktopLayout ? 'gap-5px h-32px px-10px text-12px font-500' : 'w-32px h-32px'"
          data-testid="v2-group-invite-open"
          aria-label="邀请好友加入群聊"
          title="邀请成员"
          @click="inviteModalOpen = true">
          <UserPlus :size="desktopLayout ? 14 : 16" />
          <span v-if="desktopLayout">邀请成员</span>
        </button>
        <!-- 私聊 / Bot 单聊保留「标记已读」按钮；群聊与群子话题已由切回前台/重连自动已读覆盖 -->
        <button
          v-if="!isUnjoinedTopic && !isGroupScoped"
          type="button"
          class="w-32px h-32px rounded-8px border border-solid border-transparent bg-transparent text-v2-muted hover:bg-v2-sidebar hover:text-v2-ink flex items-center justify-center cursor-pointer transition-colors"
          data-testid="v2-chat-mark-read"
          aria-label="标记当前会话已读"
          title="标记已读"
          @click="$emit('mark-read')">
          <CheckCheck :size="16" />
        </button>
        <button
          v-if="!desktopLayout"
          type="button"
          class="w-32px h-32px rounded-8px border border-solid border-transparent bg-transparent text-v2-muted hover:bg-v2-sidebar hover:text-v2-ink flex items-center justify-center cursor-pointer transition-colors"
          data-testid="v2-chat-settings-toggle"
          aria-label="打开或关闭会话设置"
          :title="isGroupScoped ? '话题与群聊设置' : '话题与会话设置'"
          @click="$emit('toggle-settings')">
          <SlidersHorizontal :size="16" />
        </button>
      </div>
    </header>

    <div
      v-if="topicNotice || inviteToast"
      class="px-16px py-8px bg-v2-ai-bg text-v2-ai-ink text-12px border-b border-solid border-v2-ai-border shrink-0"
      role="status"
      aria-live="polite"
      :data-testid="topicNotice ? 'v2-topic-notice' : 'v2-group-invite-toast'">
      {{ topicNotice || inviteToast }}
    </div>

    <div
      v-if="!room"
      class="flex-1 flex flex-col items-center justify-center gap-10px text-13px text-v2-muted p-24px bg-v2-canvas">
      <div
        class="w-44px h-44px rounded-12px bg-v2-sidebar border border-solid border-v2-border flex items-center justify-center text-v2-muted">
        <MessageSquare :size="20" />
      </div>
      <span>选择左侧会话开始对话</span>
    </div>

    <!-- 未加入群话题引导态（不暴露正文与输入框，免审核自助加入，对齐 Stitch 屏 17） -->
    <div
      v-else-if="isUnjoinedTopic && activeTopic"
      class="flex-1 flex flex-col items-center justify-center gap-12px p-24px bg-v2-canvas text-center"
      data-testid="v2-topic-unjoined-guide">
      <div
        class="w-48px h-48px rounded-12px bg-v2-active text-v2-accent border border-solid border-v2-ai-border flex items-center justify-center">
        <Hash :size="22" />
      </div>
      <div class="text-18px font-600 text-v2-ink">{{ activeTopic.name }}</div>
      <div class="text-14px text-v2-ink">加入后可查看话题内容并参与讨论</div>
      <div class="text-12px text-v2-muted">免审核自助加入，默认拉取最近 7 天历史消息</div>
      <div
        v-if="joinTopicError"
        class="px-12px py-7px rounded-8px bg-#fef2f2 border border-solid border-#fecaca text-12px text-v2-danger max-w-360px break-words"
        data-testid="v2-topic-join-error">
        {{ joinTopicError }}
      </div>
      <button
        type="button"
        class="mt-4px px-20px py-9px rounded-8px bg-v2-accent hover:bg-v2-accent-hover text-white border-0 text-13px font-600 cursor-pointer disabled:opacity-50 transition-colors"
        data-testid="v2-topic-join-btn"
        :disabled="joiningTopic"
        @click="$emit('join-topic', activeTopic.topicId)">
        {{ joiningTopic ? '加入中...' : '加入话题' }}
      </button>
    </div>

    <template v-else>
      <div
        ref="scrollContainerRef"
        class="v2-scroll flex-1 min-h-0 overflow-y-auto flex flex-col bg-v2-canvas"
        :class="desktopLayout ? 'px-24px py-18px gap-16px' : 'px-10px py-12px gap-12px'"
        data-testid="v2-chat-timeline"
        @scroll.passive="messageLongPress.cancel()">
        <!-- 顶部加载更早消息 / 安静居中日期分隔 -->
        <div class="flex items-center gap-12px my-2px">
          <div class="h-1px flex-1 bg-v2-border" />
          <button
            v-if="hasMore"
            type="button"
            class="px-12px py-3px rounded-full border border-solid border-v2-border bg-v2-canvas text-12px text-v2-accent hover:border-v2-accent cursor-pointer transition-colors"
            :class="desktopLayout ? '' : 'min-h-32px'"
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
            <div
              class="flex items-start"
              :class="desktopLayout ? 'gap-12px pl-18px pr-16px py-14px' : 'gap-8px pl-12px pr-10px py-10px'">
              <div
                class="rounded-8px bg-v2-canvas border border-solid border-v2-ai-border text-v2-accent flex items-center justify-center shrink-0 mt-2px overflow-hidden"
                :class="desktopLayout ? 'w-36px h-36px' : 'w-28px h-28px'">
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

                <!-- 共用多块消息体（正文在上 -> FULL_TEXT 展开条 -> 图片网格 -> 文件卡片；仅传单条消息切片态） -->
                <V2MessageBody
                  class="mt-8px"
                  :item="item"
                  :is-bot="true"
                  :is-native-platform="isNativePlatform"
                  :attachment-preview-by-id="getMessageAttachmentSlice(item).previews"
                  :attachment-error-by-id="getMessageAttachmentSlice(item).errors"
                  :loading-attachments="getMessageAttachmentSlice(item).loading"
                  :full-text-state-by-id="getMessageAttachmentSlice(item).fullText"
                  @copy-text="handleCopyText"
                  @load-image="loadAttachmentPreview"
                  @open-image="openImageLightbox"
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
                    :class="desktopLayout ? '' : 'min-h-32px'"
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
                    :class="desktopLayout ? '' : 'min-h-32px'"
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
                    :class="desktopLayout ? '' : 'min-h-32px'"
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

          <!-- 真人消息：直接铺陈在 #FFFFFF 画布，统一左对齐，桌面悬浮显示复制与引用回复，移动长按弹出动作表 -->
          <div
            v-else
            class="group relative flex items-start rounded-10px hover:bg-v2-sidebar/70 transition-colors"
            :class="
              desktopLayout
                ? 'gap-12px px-12px py-8px -mx-12px'
                : 'v2-mobile-human-row gap-8px px-6px py-6px -mx-6px select-none [-webkit-touch-callout:none]'
            "
            @pointerdown="handleHumanRowPointerDown($event, item)"
            @pointermove="!desktopLayout ? messageLongPress.onPointerMove($event) : undefined"
            @pointerup="!desktopLayout ? messageLongPress.onPointerUp($event) : undefined"
            @pointercancel="!desktopLayout ? messageLongPress.onPointerCancel($event) : undefined"
            @click.capture="!desktopLayout ? messageLongPress.onClickCapture($event) : undefined"
            @contextmenu="handleHumanRowContextMenu">
            <!-- 悬浮快捷操作条（桌面端保留；仅复制与引用回复，无表态/更多占位按钮） -->
            <div
              v-if="desktopLayout && item.status === 'SENT' && (getCopyableText(item) || item.messageId)"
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

            <!-- 圆角方形头像 -->
            <div
              class="rounded-8px flex items-center justify-center shrink-0 mt-2px overflow-hidden text-14px font-600"
              :class="[desktopLayout ? 'w-36px h-36px' : 'w-28px h-28px', humanAvatarClass(item)]">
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

              <!-- 共用多块消息体（正文在上 -> 图片网格 -> 文件卡片；仅传单条消息切片态） -->
              <V2MessageBody
                class="mt-4px"
                :item="item"
                :is-bot="false"
                :is-native-platform="isNativePlatform"
                :attachment-preview-by-id="getMessageAttachmentSlice(item).previews"
                :attachment-error-by-id="getMessageAttachmentSlice(item).errors"
                :loading-attachments="getMessageAttachmentSlice(item).loading"
                @copy-text="handleCopyText"
                @load-image="loadAttachmentPreview"
                @open-image="openImageLightbox"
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
                    class="rounded-6px border border-solid border-v2-danger bg-v2-canvas text-v2-danger cursor-pointer"
                    :class="desktopLayout ? 'px-8px py-2px text-11px' : 'min-h-34px px-10px py-6px text-12px'"
                    :data-testid="`v2-msg-retry-${item.clientMessageId}`"
                    aria-label="重试发送消息"
                    @click="$emit('retry', item.clientMessageId)">
                    重试
                  </button>
                  <button
                    v-if="item.clientMessageId"
                    type="button"
                    class="rounded-6px border border-solid border-v2-border bg-v2-canvas text-v2-muted cursor-pointer"
                    :class="desktopLayout ? 'px-8px py-2px text-11px' : 'min-h-34px px-10px py-6px text-12px'"
                    :data-testid="`v2-msg-discard-${item.clientMessageId}`"
                    aria-label="移除失败消息"
                    @click="$emit('discard', item.clientMessageId)">
                    移除
                  </button>
                </template>
              </div>
            </div>
          </div>

          <!-- 触发消息下方：真实 Bot 任务状态条（1s 倒计时隔离在独立子组件 V2TaskStatusItem 内） -->
          <div
            v-if="getTasksForItem(item).length > 0"
            class="flex flex-col gap-6px mt-6px max-w-72ch"
            :class="desktopLayout ? 'pl-48px' : 'pl-36px'"
            :data-testid="`v2-msg-tasks-${item.messageId}`">
            <V2TaskStatusItem
              v-for="task in getTasksForItem(item)"
              :key="`${task.messageId}::${task.targetBotId}`"
              :task="task"
              :sender-label="resolveSenderLabel(task.targetBotId)"
              :can-refresh="item.isSelf"
              :can-cancel="item.isSelf || allOwnedBotIdSet.has(task.targetBotId)"
              :cancelling="isTaskCancelling(task.messageId, task.targetBotId)"
              :now-ms="nowMs"
              :desktop-layout="desktopLayout"
              @refresh="emitRefreshTask"
              @cancel="emitCancelTask" />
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
            <div
              class="flex items-start"
              :class="desktopLayout ? 'gap-12px pl-18px pr-16px py-14px' : 'gap-8px pl-12px pr-10px py-10px'">
              <div
                class="rounded-8px bg-v2-canvas border border-solid border-v2-ai-border text-v2-accent flex items-center justify-center shrink-0 mt-2px overflow-hidden"
                :class="desktopLayout ? 'w-36px h-36px' : 'w-28px h-28px'">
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
                    class="inline-flex items-center gap-4px rounded-6px border border-solid border-v2-danger/40 bg-v2-canvas text-v2-danger hover:border-v2-danger cursor-pointer disabled:opacity-50"
                    :class="desktopLayout ? 'px-8px py-2px text-11px' : 'min-h-34px px-10px py-6px text-12px'"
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

      <!-- 底部独立锚定输入区（高频击键隔离，不触发历史消息流重渲染） -->
      <V2ChatComposer
        ref="composerRef"
        :room="room"
        :desktop-layout="desktopLayout"
        :send-error="sendError"
        :sending="sending"
        :cancel-error="cancelError"
        :visible-busy-runs="visibleBusyRuns"
        :busy-summary-text="busySummaryText"
        :room-uploads="roomUploads"
        :active-reply-target="activeReplyTarget"
        :mentionable-members="mentionableMembers"
        :blocked-set="blockedSet"
        :is-direct-bot-room="isDirectBotRoom"
        :is-bot-direct-off="isBotDirectOff"
        :mute-blocked="currentMuteState.blocked"
        :mute-banner-text="muteBannerText"
        :can-show-attachment-buttons="canShowAttachmentButtons"
        :can-upload-attachment="canUploadAttachment"
        :composer-placeholder="composerPlaceholder"
        :resolve-sender-label="resolveSenderLabel"
        :is-positive-bot-user="isPositiveBotUser"
        @send="handleComposerSend"
        @send-composed="handleComposerSendComposed"
        @cancel-upload="handleComposerCancelUpload"
        @clear-reply="clearReplyTarget" />
    </template>

    <!-- 移动端消息长按底部动作表（z-40，Teleport to body） -->
    <V2MessageActionSheet
      v-if="!desktopLayout"
      :open="Boolean(actionSheetItem)"
      :actions="actionSheetActions"
      @close="closeActionSheet"
      @select="handleActionSheetSelect" />

    <!-- 群主对话多选邀请成员弹窗（A7，移动端自动接入 useMobileBackEntry） -->
    <V2GroupInviteModal
      v-if="room && isGroupScoped && !isCurrentTopic"
      :open="inviteModalOpen"
      :room="room"
      :members="members ?? []"
      :bot-mode="botMode ?? 'DIRECT_ONLY'"
      :desktop-layout="desktopLayout"
      @close="inviteModalOpen = false"
      @invited="handleInvitedSummary" />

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
  ArrowLeft,
  Bot,
  Check,
  CheckCheck,
  Copy,
  Hash,
  MessageSquare,
  Quote,
  SlidersHorizontal,
  Sparkles,
  Square,
  UserPlus
} from 'lucide-vue-next'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import V2FilePreviewDialog from '@/components/chat-render/V2FilePreviewDialog.vue'
import V2ImageLightbox from '@/components/chat-render/V2ImageLightbox.vue'
import { useMobileBackEntry } from '@/components/useMobileBackStack'
import { useTimedFeedback } from '@/components/useTimedFeedback'
import { useV2RoomAttachments } from '@/components/useV2RoomAttachments'
import V2ChatComposer from '@/components/V2ChatComposer.vue'
import V2GroupInviteModal, { type InviteBatchSummary } from '@/components/V2GroupInviteModal.vue'
import V2MessageActionSheet, {
  useLongPressTrigger,
  type V2MessageActionItem
} from '@/components/V2MessageActionSheet.vue'
import V2MessageBody from '@/components/V2MessageBody.vue'
import V2TaskStatusItem from '@/components/V2TaskStatusItem.vue'
import { DEFAULT_V2_API_PATH, resolveV2Endpoints } from '@/config/deployment'
import { showMessageSeq } from '@/config/runtimeConfig'
import { resolveAccountLabel } from '@/core/accountLabel'
import { resolveAvatarDisplayUrl } from '@/core/api'
import { copyTextToClipboard } from '@/core/clipboard'
import { getV2CoreContext } from '@/core/context'
import { formatOutboxError } from '@/core/errorMessages'
import { deriveCurrentUserMuteState, formatMuteUntilLabel, resolveMyGroupRole } from '@/core/groupPermissions'
import { isDirectScopedRoom, isGroupScopedRoom, isTopicRoom } from '@/core/roomScope'
import { resolveQuotedMessagePreview } from '@/core/seq'
import { describeRunPhase, type V2BotTaskEntry, type V2RoomBusyEntry, type V2RunProgressEntry } from '@/core/stores/bot'
import type { V2InFlightUpload } from '@/core/stores/chat'
import {
  type BotMode,
  isBotAccount,
  isNonRetryableBotAuthErrorCode,
  isNonRetryableGroupMuteErrorCode,
  normalizeMentions,
  type RoomMemberDto,
  resolveRoomDisplayName,
  type V2RoomView,
  type V2TimelineItem,
  type V2TopicSummary
} from '@/core/types'
import type { PublicUser } from '@/platform/contracts/auth'
import type { PickedFile } from '@/platform/contracts/file'
import type { NativeFileDropEvent } from '@/platform/contracts/window'

const props = withDefaults(
  defineProps<{
    room: V2RoomView | null
    parentRoom?: V2RoomView | null
    activeTopic?: V2TopicSummary | null
    joiningTopic?: boolean
    joinTopicError?: string | null
    topicNotice?: string | null
    timeline: V2TimelineItem[]
    hasMore: boolean
    loadingHistory: boolean
    desktopLayout?: boolean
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
  }>(),
  {
    desktopLayout: true,
    parentRoom: null,
    activeTopic: null,
    joiningTopic: false,
    joinTopicError: null,
    topicNotice: null
  }
)

const emit = defineEmits<{
  (e: 'back'): void
  (e: 'return-to-parent'): void
  (e: 'join-topic', topicId: string): void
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

const isDragOver = ref(false)
const nativeFileDropActive = ref(false)
let unsubNativeFileDrop: (() => void) | null = null
const activeReplyTarget = ref<V2TimelineItem | null>(null)
const actionSheetItem = ref<V2TimelineItem | null>(null)
const inviteModalOpen = ref(false)
const scrollContainerRef = ref<HTMLElement | null>(null)
const composerRef = ref<InstanceType<typeof V2ChatComposer> | null>(null)

const { feedback: inviteToast, showFeedback: showInviteToast } = useTimedFeedback({
  durationMs: 5000,
  resetOn: () => props.room?.roomId ?? null
})

watch(
  () => props.room?.roomId,
  () => {
    inviteModalOpen.value = false
  }
)

const handleInvitedSummary = (summary: InviteBatchSummary) => {
  showInviteToast({ message: summary.summaryText, kind: 'info' })
}

const messageLongPress = useLongPressTrigger<V2TimelineItem>({
  onTrigger: (item) => {
    actionSheetItem.value = item
  }
})

const copiedKey = ref<string | null>(null)
let copiedTimer: ReturnType<typeof setTimeout> | null = null

const blockedSet = computed(() => new Set(props.blockedUserIds ?? []))
const isCurrentTopic = computed(() => isTopicRoom(props.room))
const isGroupScoped = computed(() => isGroupScopedRoom(props.room))
const isDirectScoped = computed(() => isDirectScopedRoom(props.room))
const isUnjoinedTopic = computed(() => Boolean(props.activeTopic && !props.activeTopic.joined))

const visibleTimeline = computed<V2TimelineItem[]>(() => {
  if (isUnjoinedTopic.value) return []
  return props.timeline.filter((item) => {
    if (blockedSet.value.size > 0 && blockedSet.value.has(item.senderId)) {
      return false
    }
    return true
  })
})

const activeRoomIdRef = computed(() => props.room?.roomId ?? null)

const {
  isNativePlatform,
  lightboxState,
  previewAttachment,
  getCopyableText,
  getMessageAttachmentSlice,
  loadAttachmentPreview,
  cancelAttachmentDownload,
  openImageLightbox,
  openSvgLightbox,
  openFilePreview,
  downloadImageByAttachmentId,
  downloadFileAttachment,
  expandFullText,
  collapseFullText,
  cancelFullTextLoad,
  abortAndResetPreviews
} = useV2RoomAttachments({
  roomId: activeRoomIdRef,
  visibleTimeline
})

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

const emitRefreshTask = (task: V2BotTaskEntry) => {
  if (!props.room || !task.runId) return
  emit('refresh-task', {
    roomId: props.room.roomId,
    runId: task.runId,
    messageId: task.messageId,
    targetBotId: task.targetBotId
  })
}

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
  if (!props.room || !isDirectScoped.value || !props.room.peerUserId) return false
  return isPositiveBotUser(props.room.peerUserId, props.room.peerUser)
})

const topicParentBadge = computed<string | null>(() => {
  if (!isCurrentTopic.value || !props.parentRoom) return null
  if (props.parentRoom.roomType === 'GROUP') {
    return `所属群：${props.parentRoom.displayName}`
  }
  return `私聊：${props.parentRoom.displayName}`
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
  if (isGroupScoped.value) {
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
  if (isCurrentTopic.value) {
    return `在 #${props.room.displayName} 中发送消息…`
  }
  if (isGroupScoped.value) {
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

const resolveSenderLabel = (userId: string): string =>
  resolveAccountLabel(userId, {
    member: membersByUserId.value[userId],
    user: props.usersById?.[userId],
    peerUser: props.room?.peerUser,
    currentUserId: props.currentUserId,
    selfFallback: '我'
  })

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

const selectReplyTarget = (item: V2TimelineItem) => {
  activeReplyTarget.value = item
}

const clearReplyTarget = () => {
  activeReplyTarget.value = null
}

const canOpenMessageActionSheet = (item: V2TimelineItem): boolean =>
  item.status === 'SENT' && Boolean(getCopyableText(item) || item.messageId)

const handleHumanRowPointerDown = (event: PointerEvent, item: V2TimelineItem) => {
  if (props.desktopLayout || !canOpenMessageActionSheet(item)) return
  messageLongPress.onPointerDown(event, item)
}

const handleHumanRowContextMenu = (event: MouseEvent) => {
  if (!props.desktopLayout) {
    event.preventDefault()
  }
}

const actionSheetActions = computed<V2MessageActionItem[]>(() => {
  const item = actionSheetItem.value
  if (!item || item.status !== 'SENT') return []
  const items: V2MessageActionItem[] = []
  if (getCopyableText(item)) {
    items.push({
      id: 'copy',
      label: '复制消息',
      testId: `v2-msg-copy-${item.messageId ?? item.clientMessageId}`
    })
  }
  if (item.messageId) {
    items.push({
      id: 'reply',
      label: '引用回复',
      testId: `v2-msg-reply-${item.messageId}`
    })
  }
  return items
})

const closeActionSheet = () => {
  actionSheetItem.value = null
  messageLongPress.clearClickSwallow()
}

useMobileBackEntry(
  () => actionSheetItem.value !== null,
  () => {
    closeActionSheet()
  }
)

useMobileBackEntry(
  () => previewAttachment.value !== null,
  () => {
    previewAttachment.value = null
  }
)

useMobileBackEntry(
  () => lightboxState.value !== null,
  () => {
    lightboxState.value = null
  }
)

const handleActionSheetSelect = (actionId: string) => {
  const item = actionSheetItem.value
  closeActionSheet()
  if (!item) return
  if (actionId === 'copy') {
    void handleCopyText(`msg:${item.key}`, getCopyableText(item))
  } else if (actionId === 'reply' && item.messageId) {
    selectReplyTarget(item)
  }
}

const handleContinueFollowup = (item: V2TimelineItem) => {
  if (isBotDirectOff.value || currentMuteState.value.blocked) return
  selectReplyTarget(item)
  if (
    isGroupScoped.value &&
    effectiveBotMode.value === 'ALL' &&
    item.senderId &&
    !blockedSet.value.has(item.senderId)
  ) {
    composerRef.value?.addMention(item.senderId)
  }
  composerRef.value?.focus()
}

const formatQuotedMessage = (replyToId: string): string => {
  return resolveQuotedMessagePreview({
    replyToMessageId: replyToId,
    visibleTimelineById: timelineByMessageId.value,
    blockedUserIds: blockedSet.value,
    resolveSenderLabel
  })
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

const canAcceptNativeDrop = (): boolean => {
  return Boolean(
    props.room && canUploadAttachment.value && !props.sending && !previewAttachment.value && !lightboxState.value
  )
}

const handleNativeFileDrop = (event: NativeFileDropEvent) => {
  if (event.type === 'enter' || event.type === 'over') {
    isDragOver.value = canAcceptNativeDrop()
    return
  }
  if (event.type === 'leave') {
    isDragOver.value = false
    return
  }
  isDragOver.value = false
  if (!canAcceptNativeDrop() || event.paths.length === 0) {
    return
  }
  void composerRef.value?.stageNativePaths(event.paths)
}

const handleDragOver = () => {
  if (nativeFileDropActive.value) return
  if (canUploadAttachment.value && !props.sending) {
    isDragOver.value = true
  }
}

const handleDragLeave = () => {
  if (nativeFileDropActive.value) return
  isDragOver.value = false
}

const handleDropFiles = (event: DragEvent) => {
  if (nativeFileDropActive.value) return
  isDragOver.value = false
  const files = event.dataTransfer?.files
  if (!files || files.length === 0) return
  composerRef.value?.stageWebFiles(files)
}

const handleComposerSend = (text: string, meta?: { inReplyTo?: string | null; mentions?: string[] }) => {
  if (meta) {
    emit('send', text, meta)
  } else {
    emit('send', text)
  }
}

const handleComposerSendComposed = (payload: {
  text: string
  files: PickedFile[]
  inReplyTo?: string | null
  mentions?: string[]
  onUploadsReady?: () => void
  onSuccess?: () => void
  onError?: (message: string) => void
}) => {
  emit('send-composed', payload)
}

const handleComposerCancelUpload = (uploadId: string) => {
  emit('cancel-upload', uploadId)
}

onMounted(() => {
  // 重进已缓存房间时同步滚底（严禁 await nextTick，避免覆盖单测/切房后的同步 scrollTop 锚点）
  if (props.room && visibleTimeline.value.length > 0 && scrollContainerRef.value) {
    scrollContainerRef.value.scrollTop = scrollContainerRef.value.scrollHeight
  }
  try {
    const platform = getV2CoreContext().platform
    if (
      platform.runtime.isWindows &&
      typeof platform.window.onFileDrop === 'function' &&
      typeof platform.file.resolveNativePaths === 'function'
    ) {
      nativeFileDropActive.value = true
      unsubNativeFileDrop = platform.window.onFileDrop(handleNativeFileDrop)
    }
  } catch {
    nativeFileDropActive.value = false
  }
})

onBeforeUnmount(() => {
  unsubNativeFileDrop?.()
  unsubNativeFileDrop = null
  nativeFileDropActive.value = false
  isDragOver.value = false
  if (copiedTimer !== null) {
    clearTimeout(copiedTimer)
    copiedTimer = null
  }
})

watch(
  () => [props.room?.roomId ?? null, canUploadAttachment.value, Boolean(props.sending)] as const,
  ([nextRoom, nextCanUpload, nextSending], [prevRoom]) => {
    if (nextRoom !== prevRoom || !nextRoom || !nextCanUpload || nextSending) {
      isDragOver.value = false
    }
  }
)

watch(blockedSet, (nextBlocked) => {
  if (activeReplyTarget.value && nextBlocked.has(activeReplyTarget.value.senderId)) {
    activeReplyTarget.value = null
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
      activeReplyTarget.value = null
      actionSheetItem.value = null
      messageLongPress.cancel()
      composerRef.value?.resetForRoom()
      abortAndResetPreviews()
      return
    }
    const switchedRoom = nextRoom !== prevRoom
    if (switchedRoom) {
      activeReplyTarget.value = null
      actionSheetItem.value = null
      messageLongPress.cancel()
      composerRef.value?.resetForRoom()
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
</script>

<style scoped>
.v2-mobile-human-row {
  -webkit-touch-callout: none;
  -webkit-user-select: none;
}
</style>
