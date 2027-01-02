<template>
  <aside
    class="box-border max-w-full h-full bg-v2-canvas flex flex-col shrink-0 select-none"
    :class="
      desktopLayout
        ? 'w-320px border-l border-solid border-v2-border overflow-hidden'
        : 'v2-scroll w-full border-l-0 overflow-y-auto'
    "
    data-testid="v2-room-right-rail">
    <!-- 移动端顶栏（兼容既有 v2-settings-close 返回入口，桌面端无顶栏与收起按钮） -->
    <header
      v-if="!desktopLayout"
      class="h-56px shrink-0 border-b border-solid border-v2-border flex items-center justify-between px-12px bg-v2-canvas sticky top-0 z-20">
      <button
        type="button"
        class="inline-flex items-center gap-4px px-8px py-4px rounded-8px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-muted hover:text-v2-ink cursor-pointer shrink-0"
        data-testid="v2-settings-close"
        aria-label="关闭话题与设置抽屉"
        @click="$emit('close')">
        <ArrowLeft :size="15" />
        <span>返回</span>
      </button>
      <h3 class="text-15px font-600 m-0 text-v2-ink truncate px-8px flex-1 text-center">
        {{ parentRoom.displayName }}
      </h3>
      <span class="w-56px shrink-0" aria-hidden="true" />
    </header>

    <!-- 群聊态：顶部双 Tab（「话题与成员」默认 +「设置」） -->
    <div
      v-if="parentRoom.roomType === 'GROUP'"
      class="h-44px shrink-0 border-b border-solid border-v2-border bg-v2-canvas flex items-stretch z-10"
      :class="desktopLayout ? '' : 'sticky top-56px'"
      role="tablist"
      aria-label="群聊右侧栏切换"
      data-testid="v2-rail-group-tabs">
      <button
        type="button"
        role="tab"
        :aria-selected="activeGroupTab === 'topics'"
        class="flex-1 border-0 border-b-2 border-solid bg-transparent text-13px cursor-pointer transition-colors"
        :class="
          activeGroupTab === 'topics'
            ? 'border-v2-accent text-v2-accent font-600'
            : 'border-transparent text-v2-muted hover:text-v2-ink font-500'
        "
        data-testid="v2-rail-tab-topics"
        @click="activeGroupTab = 'topics'">
        话题与成员
      </button>
      <button
        type="button"
        role="tab"
        :aria-selected="activeGroupTab === 'settings'"
        class="flex-1 border-0 border-b-2 border-solid bg-transparent text-13px cursor-pointer transition-colors"
        :class="
          activeGroupTab === 'settings'
            ? 'border-v2-accent text-v2-accent font-600'
            : 'border-transparent text-v2-muted hover:text-v2-ink font-500'
        "
        data-testid="v2-rail-tab-settings"
        @click="activeGroupTab = 'settings'">
        设置
      </button>
    </div>

    <!-- 右侧栏主体容器：桌面端按纵向预算分区独立滚动；移动端保持整页单滚 -->
    <div
      class="relative flex-1 flex flex-col"
      :class="desktopLayout ? 'min-h-0 overflow-hidden' : ''"
      :style="!desktopLayout ? { paddingBottom: 'max(16px, env(safe-area-inset-bottom))' } : undefined">
      <!-- A3/B1/C1：绝对定位浮层 5s 自动消失反馈 Toast（CLS=0，error 持久手动关闭） -->
      <div
        v-if="feedback"
        class="absolute top-8px left-12px right-12px z-20 px-10px py-8px rounded-8px text-12px border border-solid shadow-[0_6px_18px_rgba(15,23,42,0.10)] flex items-start justify-between gap-8px break-words"
        :class="
          feedbackKind === 'error'
            ? 'bg-#fef2f2 text-v2-danger border-#fecaca'
            : 'bg-v2-ai-bg text-v2-ai-ink border-v2-ai-border'
        "
        :role="feedbackKind === 'error' ? 'alert' : 'status'"
        :aria-live="feedbackKind === 'error' ? 'assertive' : 'polite'"
        data-testid="v2-settings-feedback">
        <span class="flex-1 min-w-0">{{ feedback }}</span>
        <button
          type="button"
          class="w-18px h-18px rounded-4px border-0 bg-transparent text-current opacity-70 hover:opacity-100 flex items-center justify-center cursor-pointer shrink-0"
          data-testid="v2-settings-feedback-close"
          aria-label="关闭提示"
          @click="clearFeedback">
          <X :size="12" />
        </button>
      </div>

      <!-- ================= 群聊态：Tab 1 话题与成员 ================= -->
      <template v-if="parentRoom.roomType === 'GROUP' && activeGroupTab === 'topics'">
        <!-- A3：群公告 / 已加入群子话题独立公告区（未加入群话题隐藏，私聊无公告区） -->
        <V2RoomAnnouncementCard
          v-if="!activeTopic"
          ref="announcementCardRef"
          :scope-key="`room:${parentRoom.roomId}:${sessionStore.sessionEpoch}`"
          title="群公告"
          :announcement="parentRoom.announcement ?? null"
          :can-edit="groupPerms.canEditGroupInfo"
          :saving="savingAnnouncement"
          :error="announcementError"
          test-id-prefix="v2-group-announcement"
          @save="handleSaveGroupAnnouncement"
          @cancel="announcementError = null" />
        <V2RoomAnnouncementCard
          v-else-if="activeTopic.joined"
          ref="announcementCardRef"
          :scope-key="`topic:${activeTopic.topicId}:${sessionStore.sessionEpoch}`"
          title="话题公告"
          :announcement="activeTopic.announcement ?? null"
          :can-edit="canManageTopic(activeTopic)"
          :saving="savingAnnouncement"
          :error="announcementError"
          test-id-prefix="v2-group-announcement"
          @save="handleSaveTopicAnnouncement"
          @cancel="announcementError = null" />

        <div
          class="flex-1 flex flex-col"
          :class="desktopLayout ? 'min-h-0 overflow-hidden' : 'px-16px py-14px gap-14px'">
          <!-- 上半区：话题列表（桌面端硬上限 max-h-[50%] 独立滚动；移动端自然铺陈单滚） -->
          <section
            class="flex flex-col"
            :class="
              desktopLayout ? 'flex-initial max-h-[50%] min-h-0 border-b border-solid border-v2-border' : 'gap-8px'
            "
            data-testid="v2-topic-list-section">
            <div
              class="flex items-center justify-between gap-8px shrink-0"
              :class="desktopLayout ? 'px-14px pt-10px pb-6px' : ''">
              <span class="text-12px font-600 text-v2-muted">话题列表 ({{ topics.length }})</span>
              <button
                type="button"
                class="inline-flex items-center gap-4px px-8px py-4px rounded-6px border border-solid border-v2-ai-border bg-v2-ai-bg text-v2-accent hover:border-v2-accent text-12px font-500 cursor-pointer transition-colors"
                data-testid="v2-topic-create-open"
                aria-label="新建话题"
                @click="openCreateTopicModal">
                <Plus :size="13" />
                <span>新建话题</span>
              </button>
            </div>

            <ul
              class="m-0 list-none flex flex-col gap-3px"
              :class="desktopLayout ? 'v2-scroll flex-1 min-h-0 overflow-y-auto px-10px pb-8px' : 'p-0'"
              data-testid="v2-topic-list">
              <!-- 首项固定：主群聊 -->
              <li>
                <button
                  type="button"
                  class="w-full text-left flex items-center gap-8px px-10px py-7px rounded-8px border-0 cursor-pointer transition-colors text-13px"
                  :class="
                    !activeTopic
                      ? 'bg-v2-active text-v2-ai-ink font-600'
                      : 'bg-transparent text-v2-ink hover:bg-v2-sidebar font-500'
                  "
                  data-testid="v2-topic-item-main"
                  @click="handleSelectMain">
                  <Pin :size="13" class="shrink-0 text-v2-muted" />
                  <span class="truncate flex-1">主群聊</span>
                </button>
              </li>

              <!-- 群话题列表 -->
              <li
                v-for="topic in topics"
                :key="topic.topicId"
                class="group relative flex items-center gap-4px rounded-8px transition-colors"
                :class="
                  activeTopic?.topicId === topic.topicId
                    ? 'bg-v2-active text-v2-ai-ink'
                    : 'text-v2-ink hover:bg-v2-sidebar'
                "
                :data-testid="`v2-topic-item-${topic.topicId}`"
                @contextmenu.prevent="handleDesktopContextMenu($event, topic)">
                <button
                  type="button"
                  class="flex-1 min-w-0 text-left flex items-center gap-7px px-10px py-7px rounded-8px border-0 bg-transparent cursor-pointer text-13px"
                  :class="activeTopic?.topicId === topic.topicId ? 'font-600 text-v2-ai-ink' : 'font-500 text-v2-ink'"
                  @click="handleSelectTopic(topic.topicId)">
                  <Hash :size="13" class="shrink-0 text-v2-muted" />
                  <span class="truncate flex-1">{{ topic.name }}</span>
                  <span
                    v-if="!topic.joined"
                    class="px-6px py-1px rounded-4px bg-v2-canvas border border-solid border-v2-border text-10px text-v2-muted font-500 shrink-0"
                    :data-testid="`v2-topic-unjoined-badge-${topic.topicId}`">
                    未加入
                  </span>
                  <span
                    v-else-if="topic.hasUnreadMention"
                    class="px-6px py-1px rounded-4px bg-v2-active border border-solid border-v2-ai-border text-10px font-600 text-v2-accent shrink-0"
                    :data-testid="`v2-topic-mention-badge-${topic.topicId}`"
                    aria-label="话题内有提及我的消息">
                    @
                  </span>
                </button>

                <!-- 移动端话题行操作入口 -->
                <button
                  v-if="!desktopLayout && getTopicMenuActions(topic).length > 0"
                  type="button"
                  class="w-32px h-32px mr-4px rounded-6px border-0 bg-transparent text-v2-muted hover:text-v2-ink flex items-center justify-center cursor-pointer shrink-0"
                  :data-testid="`v2-topic-row-menu-${topic.topicId}`"
                  :aria-label="`话题操作 ${topic.name}`"
                  @click.stop="openMobileTopicSheet(topic)">
                  <MoreHorizontal :size="16" />
                </button>
              </li>
            </ul>
          </section>

          <!-- 下半区：成员列表（主群聊 -> 全群成员；已加入话题 -> 当前话题成员；未加入话题 -> 只读成员预览） -->
          <V2GroupMemberList
            v-if="!activeTopic"
            :room-id="parentRoom.roomId"
            :my-role="myGroupRole"
            :current-user-id="currentUserId"
            :desktop-layout="desktopLayout"
            @feedback="handleFeedback"
            @start-direct="$emit('start-direct', $event)"
            @request-transfer-owner="requestGroupTransferOwner"
            @request-remove-member="requestGroupRemoveMember" />

          <!-- 已加入群话题：话题成员 + 邀请父群成员 + 移出 + 本人 Bot 4 项覆写配置弹窗入口 -->
          <section
            v-else-if="activeTopic.joined"
            class="flex flex-col"
            :class="
              desktopLayout
                ? 'flex-1 min-h-0 overflow-hidden'
                : 'gap-10px pt-12px border-t border-solid border-v2-border'
            "
            data-testid="v2-topic-members-section">
            <div
              class="flex items-center justify-between gap-8px shrink-0"
              :class="desktopLayout ? 'px-14px pt-10px pb-6px' : ''">
              <span class="text-12px font-600 text-v2-muted">话题成员 ({{ topicMembers.length }})</span>
              <button
                type="button"
                class="inline-flex items-center gap-4px px-7px py-3px rounded-6px border border-solid border-v2-border bg-v2-canvas text-11px text-v2-accent hover:border-v2-accent cursor-pointer"
                data-testid="v2-topic-add-member-open"
                aria-label="邀请父群成员入话题"
                @click="toggleAddMemberPicker">
                <UserPlus :size="12" />
                <span>{{ showAddMemberPicker ? '收起' : '邀请成员' }}</span>
              </button>
            </div>

            <div
              v-if="showAddMemberPicker"
              class="p-10px rounded-8px bg-v2-sidebar border border-solid border-v2-border flex flex-col gap-6px shrink-0"
              :class="desktopLayout ? 'mx-12px mb-6px' : ''"
              data-testid="v2-topic-add-member-picker">
              <div class="text-11px text-v2-muted">从父群活跃成员与启用态 Bot 中拉入（免审批）</div>
              <div v-if="addableParentMembers.length === 0" class="text-11px text-v2-muted">父群成员均已在该话题中</div>
              <div v-else class="flex flex-wrap gap-6px">
                <button
                  v-for="candidate in addableParentMembers"
                  :key="candidate.userId"
                  type="button"
                  class="inline-flex items-center gap-4px px-8px py-4px rounded-6px border border-solid border-v2-border bg-v2-canvas text-11px text-v2-ink hover:border-v2-accent cursor-pointer disabled:opacity-50"
                  :data-testid="`v2-topic-add-member-${candidate.userId}`"
                  :disabled="addingMemberId === candidate.userId"
                  @click="handleAddTopicMember(candidate.userId)">
                  <Plus :size="11" />
                  <span>{{ resolveRoomDisplayName(candidate.nicknameInRoom, candidate.user.displayName) }}</span>
                  <span
                    v-if="isBotAccount(candidate.user)"
                    class="px-4px py-1px rounded-4px bg-v2-active text-v2-ai-ink font-v2-mono text-9px font-600 leading-none">
                    Bot
                  </span>
                </button>
              </div>
            </div>

            <ul
              class="m-0 list-none flex flex-col gap-6px"
              :class="desktopLayout ? 'v2-scroll flex-1 min-h-0 overflow-y-auto px-12px pb-12px' : 'p-0'"
              data-testid="v2-topic-members-list">
              <li
                v-for="member in sortedTopicMembers"
                :key="member.userId"
                class="flex items-center gap-8px p-8px rounded-8px bg-v2-sidebar/70 border border-solid border-v2-border/70"
                :data-testid="`v2-topic-member-${member.userId}`">
                <div
                  class="w-28px h-28px rounded-8px flex items-center justify-center shrink-0 text-12px font-600"
                  :class="
                    isBotAccount(member.user)
                      ? 'bg-v2-ai-bg text-v2-accent border border-solid border-v2-ai-border'
                      : member.userId === currentUserId
                        ? 'bg-v2-active text-v2-ai-ink'
                        : 'bg-v2-rail text-v2-ink'
                  ">
                  <Bot v-if="isBotAccount(member.user)" :size="14" />
                  <span v-else>
                    {{
                      resolveRoomDisplayName(member.nicknameInRoom, member.user.displayName).slice(0, 1).toUpperCase()
                    }}
                  </span>
                </div>
                <div class="min-w-0 flex-1">
                  <div class="flex items-center gap-5px flex-wrap">
                    <span class="text-12px font-600 text-v2-ink truncate">
                      {{ resolveRoomDisplayName(member.nicknameInRoom, member.user.displayName) }}
                    </span>
                    <span
                      v-if="member.userId === activeTopic.creatorId"
                      class="px-5px py-1px rounded-4px bg-v2-rail text-v2-muted text-10px">
                      创建人
                    </span>
                    <span
                      v-if="isBotAccount(member.user)"
                      class="px-5px py-1px rounded-4px bg-v2-active text-v2-ai-ink font-v2-mono text-10px font-600">
                      Bot
                    </span>
                    <span
                      v-else-if="member.userId === currentUserId"
                      class="px-5px py-1px rounded-4px bg-v2-rail text-v2-muted text-10px">
                      我
                    </span>
                  </div>
                </div>
                <div class="flex items-center gap-4px shrink-0">
                  <button
                    v-if="ownedEnabledBotSet.has(member.userId)"
                    type="button"
                    class="inline-flex items-center gap-3px px-7px py-3px rounded-6px border border-solid border-v2-ai-border bg-v2-canvas text-v2-accent hover:border-v2-accent text-11px cursor-pointer"
                    :data-testid="`v2-topic-bot-config-open-${member.userId}`"
                    aria-label="配置本话题 Bot 参数"
                    @click="openGroupTopicBotConfigModal(member.userId)">
                    <SlidersHorizontal :size="11" />
                    <span>配置</span>
                  </button>
                  <button
                    v-if="canManageTopic(activeTopic) && member.userId !== currentUserId"
                    type="button"
                    class="px-7px py-3px rounded-6px border border-solid border-#fecaca bg-v2-canvas text-v2-danger hover:bg-#fef2f2 text-11px cursor-pointer"
                    :data-testid="`v2-topic-remove-member-${member.userId}`"
                    aria-label="移出话题成员"
                    @click="handleRemoveTopicMember(member.userId)">
                    移出
                  </button>
                </div>
              </li>
            </ul>
          </section>

          <!-- 未加入群话题：只读成员预览 -->
          <section
            v-else
            class="flex flex-col gap-8px"
            :class="
              desktopLayout
                ? 'v2-scroll flex-1 min-h-0 overflow-y-auto px-14px py-10px'
                : 'pt-12px border-t border-solid border-v2-border'
            "
            data-testid="v2-topic-members-readonly">
            <div class="text-12px font-600 text-v2-muted">
              话题成员{{ readonlyPreviewMembers.length > 0 ? ` (${readonlyPreviewMembers.length})` : '' }}
            </div>
            <ul v-if="readonlyPreviewMembers.length > 0" class="m-0 p-0 list-none flex flex-col gap-6px">
              <li
                v-for="member in readonlyPreviewMembers"
                :key="member.userId"
                class="flex items-center gap-8px p-8px rounded-8px bg-v2-sidebar/60 border border-solid border-v2-border/60">
                <div
                  class="w-26px h-26px rounded-8px flex items-center justify-center shrink-0 text-11px font-600"
                  :class="
                    isBotAccount(member.user)
                      ? 'bg-v2-ai-bg text-v2-accent border border-solid border-v2-ai-border'
                      : 'bg-v2-rail text-v2-ink'
                  ">
                  <Bot v-if="isBotAccount(member.user)" :size="13" />
                  <span v-else>
                    {{
                      resolveRoomDisplayName(member.nicknameInRoom, member.user.displayName).slice(0, 1).toUpperCase()
                    }}
                  </span>
                </div>
                <span class="text-12px font-500 text-v2-ink truncate flex-1">
                  {{ resolveRoomDisplayName(member.nicknameInRoom, member.user.displayName) }}
                  <template v-if="member.userId === activeTopic.creatorId">· 创建人</template>
                </span>
                <span
                  v-if="isBotAccount(member.user)"
                  class="px-5px py-1px rounded-4px bg-v2-active text-v2-ai-ink font-v2-mono text-10px font-600">
                  Bot
                </span>
              </li>
            </ul>
            <p class="text-11px text-v2-muted m-0 leading-normal">加入话题后可查看全部话题内容与成员管理。</p>
          </section>
        </div>
      </template>

      <!-- ================= 群聊态：Tab 2 设置 ================= -->
      <div
        v-else-if="parentRoom.roomType === 'GROUP' && activeGroupTab === 'settings'"
        class="p-16px flex flex-col gap-16px"
        :class="desktopLayout ? 'v2-scroll flex-1 min-h-0 overflow-y-auto' : 'flex-1'">
        <V2GroupRoomSettings
          :room="parentRoom"
          :bot-mode="botMode"
          :desktop-layout="desktopLayout"
          :hide-member-list="true"
          @feedback="handleFeedback"
          @start-direct="$emit('start-direct', $event)"
          @left-room="$emit('left-room')">
          <template #preferences>
            <div class="min-h-36px flex items-center justify-between text-13px text-v2-ink">
              <span class="flex items-center gap-6px">
                <Pin :size="14" class="text-v2-muted" />
                <span>置顶会话</span>
              </span>
              <button
                type="button"
                class="px-10px py-4px rounded-full border border-solid text-11px font-500 cursor-pointer transition-colors"
                :class="
                  parentRoom.pinned
                    ? 'border-v2-accent bg-v2-accent text-white'
                    : 'border-v2-border bg-v2-sidebar text-v2-muted hover:text-v2-ink'
                "
                data-testid="v2-settings-pin-toggle"
                aria-label="切换置顶会话"
                @click="togglePin">
                {{ parentRoom.pinned ? '已置顶' : '未置顶' }}
              </button>
            </div>

            <div class="min-h-36px flex items-center justify-between text-13px text-v2-ink">
              <span class="flex items-center gap-6px">
                <BellOff :size="14" class="text-v2-muted" />
                <span>消息免打扰</span>
              </span>
              <button
                type="button"
                class="px-10px py-4px rounded-full border border-solid text-11px font-500 cursor-pointer transition-colors"
                :class="
                  parentRoom.muted
                    ? 'border-v2-accent bg-v2-accent text-white'
                    : 'border-v2-border bg-v2-sidebar text-v2-muted hover:text-v2-ink'
                "
                data-testid="v2-settings-mute-toggle"
                aria-label="切换消息免打扰"
                @click="toggleMute">
                {{ parentRoom.muted ? '已免打扰' : '正常提醒' }}
              </button>
            </div>

            <p class="text-11px text-v2-muted m-0 leading-normal">免打扰仅抑制提醒提示，未读数与消息收发不受影响。</p>
          </template>
        </V2GroupRoomSettings>
      </div>

      <!-- ================= 私聊 / Bot 单聊态：桌面端上半话题限高（Bot 42% / 真人 45%）+ 下半独立滚动；移动端整页单滚 ================= -->
      <div v-else class="flex-1 flex flex-col" :class="desktopLayout ? 'min-h-0 overflow-hidden' : 'p-16px gap-14px'">
        <section
          class="flex flex-col"
          :class="
            desktopLayout
              ? [
                  'flex-initial min-h-0 border-b border-solid border-v2-border',
                  isDirectBotRoom ? 'max-h-[42%]' : 'max-h-[45%]'
                ]
              : 'gap-8px pb-14px border-b border-solid border-v2-border'
          "
          data-testid="v2-topic-list-section">
          <div
            class="flex items-center justify-between gap-8px shrink-0"
            :class="desktopLayout ? 'px-14px pt-10px pb-6px' : ''">
            <span class="text-12px font-600 text-v2-muted">话题列表 ({{ topics.length }})</span>
            <button
              type="button"
              class="inline-flex items-center gap-4px px-8px py-4px rounded-6px border border-solid border-v2-ai-border bg-v2-ai-bg text-v2-accent hover:border-v2-accent text-12px font-500 cursor-pointer transition-colors"
              data-testid="v2-topic-create-open"
              aria-label="新建话题"
              @click="openCreateTopicModal">
              <Plus :size="13" />
              <span>新建话题</span>
            </button>
          </div>

          <ul
            class="m-0 list-none flex flex-col gap-3px"
            :class="desktopLayout ? 'v2-scroll flex-1 min-h-0 overflow-y-auto px-10px pb-8px' : 'p-0'"
            data-testid="v2-topic-list">
            <!-- 首项固定：主对话 -->
            <li>
              <button
                type="button"
                class="w-full text-left flex items-center gap-8px px-10px py-7px rounded-8px border-0 cursor-pointer transition-colors text-13px"
                :class="
                  !activeTopic
                    ? 'bg-v2-active text-v2-ai-ink font-600'
                    : 'bg-transparent text-v2-ink hover:bg-v2-sidebar font-500'
                "
                data-testid="v2-topic-item-main"
                @click="handleSelectMain">
                <Pin :size="13" class="shrink-0 text-v2-muted" />
                <span class="truncate flex-1">主对话</span>
              </button>
            </li>

            <li
              v-for="topic in topics"
              :key="topic.topicId"
              class="group relative flex items-center gap-4px rounded-8px transition-colors"
              :class="
                activeTopic?.topicId === topic.topicId
                  ? 'bg-v2-active text-v2-ai-ink'
                  : 'text-v2-ink hover:bg-v2-sidebar'
              "
              :data-testid="`v2-topic-item-${topic.topicId}`"
              @contextmenu.prevent="handleDesktopContextMenu($event, topic)">
              <button
                type="button"
                class="flex-1 min-w-0 text-left flex items-center gap-7px px-10px py-7px rounded-8px border-0 bg-transparent cursor-pointer text-13px"
                :class="activeTopic?.topicId === topic.topicId ? 'font-600 text-v2-ai-ink' : 'font-500 text-v2-ink'"
                @click="handleSelectTopic(topic.topicId)">
                <Hash :size="13" class="shrink-0 text-v2-muted" />
                <span class="truncate flex-1">{{ topic.name }}</span>
              </button>

              <button
                v-if="!desktopLayout"
                type="button"
                class="w-32px h-32px mr-4px rounded-6px border-0 bg-transparent text-v2-muted hover:text-v2-ink flex items-center justify-center cursor-pointer shrink-0"
                :data-testid="`v2-topic-row-menu-${topic.topicId}`"
                :aria-label="`话题操作 ${topic.name}`"
                @click.stop="openMobileTopicSheet(topic)">
                <MoreHorizontal :size="16" />
              </button>
            </li>
          </ul>
        </section>

        <!-- 下半区：私聊/Bot 单聊资料与配置（桌面独立滚动，移动接续单滚） -->
        <div
          class="flex flex-col gap-14px"
          :class="desktopLayout ? 'v2-scroll flex-1 min-h-0 overflow-y-auto p-16px' : 'flex-1'">
          <V2DirectRoomSettings
            v-if="parentRoom.peerUserId"
            :room="parentRoom"
            :active-topic="activeTopic"
            :desktop-layout="desktopLayout"
            @feedback="handleFeedback" />

          <div class="mt-auto pt-12px border-t border-solid border-v2-border flex flex-col gap-8px">
            <div class="min-h-36px flex items-center justify-between text-13px text-v2-ink">
              <span class="flex items-center gap-6px">
                <Pin :size="14" class="text-v2-muted" />
                <span>置顶会话</span>
              </span>
              <button
                type="button"
                class="px-10px py-4px rounded-full border border-solid text-11px font-500 cursor-pointer transition-colors"
                :class="
                  parentRoom.pinned
                    ? 'border-v2-accent bg-v2-accent text-white'
                    : 'border-v2-border bg-v2-sidebar text-v2-muted hover:text-v2-ink'
                "
                data-testid="v2-settings-pin-toggle"
                aria-label="切换置顶会话"
                @click="togglePin">
                {{ parentRoom.pinned ? '已置顶' : '未置顶' }}
              </button>
            </div>

            <div class="min-h-36px flex items-center justify-between text-13px text-v2-ink">
              <span class="flex items-center gap-6px">
                <BellOff :size="14" class="text-v2-muted" />
                <span>消息免打扰</span>
              </span>
              <button
                type="button"
                class="px-10px py-4px rounded-full border border-solid text-11px font-500 cursor-pointer transition-colors"
                :class="
                  parentRoom.muted
                    ? 'border-v2-accent bg-v2-accent text-white'
                    : 'border-v2-border bg-v2-sidebar text-v2-muted hover:text-v2-ink'
                "
                data-testid="v2-settings-mute-toggle"
                aria-label="切换消息免打扰"
                @click="toggleMute">
                {{ parentRoom.muted ? '已免打扰' : '正常提醒' }}
              </button>
            </div>

            <p class="text-11px text-v2-muted m-0 leading-normal">免打扰仅抑制提醒提示，未读数与消息收发不受影响。</p>
          </div>
        </div>
      </div>
    </div>

    <!-- 桌面端话题行右键上下文菜单（复用 V2ContextMenu 原语） -->
    <V2ContextMenu
      v-if="desktopLayout"
      :open="Boolean(desktopContextMenu)"
      :x="desktopContextMenu?.x ?? 0"
      :y="desktopContextMenu?.y ?? 0"
      :sections="desktopContextMenu ? buildTopicContextSections(desktopContextMenu.topic) : []"
      :return-focus-el="desktopContextMenu?.triggerEl ?? null"
      menu-test-id="v2-topic-context-menu"
      aria-label="话题操作菜单"
      @close="desktopContextMenu = null"
      @select="handleDesktopTopicMenuSelect" />

    <!-- 移动端话题行操作菜单（复用 V2MessageActionSheet） -->
    <V2MessageActionSheet
      v-if="!desktopLayout"
      :open="Boolean(mobileActionTopic)"
      :title="mobileActionTopic ? `# ${mobileActionTopic.name}` : ''"
      :actions="mobileActionTopic ? getTopicMenuActions(mobileActionTopic) : []"
      @close="mobileActionTopic = null"
      @select="handleMobileTopicActionSelect" />

    <!-- 极简新建话题弹窗（唯一入口） -->
    <V2TopicCreateModal
      :open="createModalOpen"
      :parent-room="parentRoom"
      :parent-members="parentMembers"
      :current-user-id="currentUserId"
      :owned-enabled-bot-ids="ownedEnabledBotIds"
      :desktop-layout="desktopLayout"
      @close="createModalOpen = false"
      @created="handleTopicCreated" />

    <!-- 群子话题本人 Bot 4 项覆写配置弹窗（复用 V2GroupBotConfigModal，继承 父群覆写 -> Bot 全局） -->
    <V2GroupBotConfigModal
      v-if="configuringTopicBot && activeTopic"
      :open="Boolean(configuringTopicBot)"
      :room-id="activeTopic.topicId"
      :scope-label="`群话题「# ${activeTopic.name}」`"
      :bot="configuringTopicBot"
      :initial-config="topicBotConfigsByBotId[configuringTopicBot.botId] ?? null"
      :inherited-config="parentGroupBotConfigsByBotId[configuringTopicBot.botId] ?? null"
      :desktop-layout="desktopLayout"
      @close="configuringTopicBot = null"
      @saved="handleTopicBotConfigSaved" />

    <!-- 重命名话题弹窗 -->
    <div
      v-if="renamingTopic"
      class="fixed inset-0 z-50 bg-[rgba(15,23,42,0.35)] flex items-center justify-center p-16px box-border"
      role="dialog"
      aria-modal="true"
      aria-label="重命名话题"
      data-testid="v2-topic-rename-dialog"
      @click.self="closeRenameDialog">
      <div
        class="w-full max-w-360px rounded-12px bg-v2-canvas border border-solid border-v2-border shadow-[0_12px_32px_rgba(15,23,42,0.14)] p-16px flex flex-col gap-12px box-border">
        <div class="text-14px font-600 text-v2-ink">重命名话题</div>
        <input
          v-model="renameInput"
          type="text"
          maxlength="64"
          class="v2-search-input w-full rounded-8px border border-solid border-v2-border bg-v2-canvas px-10px py-7px text-13px text-v2-ink outline-none box-border"
          placeholder="输入新话题名称"
          data-testid="v2-topic-rename-input"
          aria-label="新话题名称"
          :disabled="renameBusy"
          @keydown.enter.prevent="submitRenameTopic" />
        <div
          v-if="renameError"
          class="px-10px py-7px rounded-8px bg-#fef2f2 border border-solid border-#fecaca text-12px text-v2-danger break-words"
          data-testid="v2-topic-rename-error">
          {{ renameError }}
        </div>
        <div class="flex items-center justify-end gap-8px">
          <button
            type="button"
            class="rounded-8px border border-solid border-v2-border bg-v2-canvas text-v2-muted hover:text-v2-ink cursor-pointer disabled:opacity-50"
            :class="desktopLayout ? 'px-12px py-6px text-12px' : 'min-h-40px px-14px text-13px'"
            data-testid="v2-topic-rename-cancel"
            :disabled="renameBusy"
            @click="closeRenameDialog">
            取消
          </button>
          <button
            type="button"
            class="rounded-8px border-0 bg-v2-accent hover:bg-v2-accent-hover text-white font-500 cursor-pointer disabled:opacity-50"
            :class="desktopLayout ? 'px-12px py-6px text-12px' : 'min-h-40px px-14px text-13px'"
            data-testid="v2-topic-rename-ok"
            :disabled="!renameInput.trim() || renameBusy"
            @click="submitRenameTopic">
            {{ renameBusy ? '保存中...' : '保存' }}
          </button>
        </div>
      </div>
    </div>

    <!-- 退出/删除话题二次确认弹窗 -->
    <div
      v-if="pendingTopicAction"
      class="fixed inset-0 z-50 bg-[rgba(15,23,42,0.35)] flex items-center justify-center p-16px box-border"
      role="dialog"
      aria-modal="true"
      :aria-label="pendingTopicAction.kind === 'delete' ? '确认删除话题' : '确认退出话题'"
      data-testid="v2-topic-confirm-dialog"
      @click.self="closeTopicConfirmDialog">
      <div
        class="w-full max-w-360px rounded-12px bg-v2-canvas border border-solid border-v2-border shadow-[0_12px_32px_rgba(15,23,42,0.14)] p-16px flex flex-col gap-12px box-border">
        <div class="text-14px font-600 text-v2-danger">
          {{ pendingTopicAction.kind === 'delete' ? '确认删除话题' : '确认退出话题' }}
        </div>
        <p class="text-13px text-v2-ink m-0 leading-relaxed">
          <template v-if="pendingTopicAction.kind === 'delete'">
            确认删除话题「#
            {{ pendingTopicAction.topic.name }}」？删除话题仅清理会话记录，不会删除宿主机工作目录中的本机文件。
          </template>
          <template v-else>
            确认退出话题「# {{ pendingTopicAction.topic.name }}」？退出话题不会退出主群聊，后续仍可再次自助加入。
          </template>
        </p>
        <div
          v-if="topicConfirmError"
          class="px-10px py-7px rounded-8px bg-#fef2f2 border border-solid border-#fecaca text-12px text-v2-danger break-words"
          data-testid="v2-topic-confirm-error">
          {{ topicConfirmError }}
        </div>
        <div class="flex items-center justify-end gap-8px">
          <button
            type="button"
            class="rounded-8px border border-solid border-v2-border bg-v2-canvas text-v2-muted hover:text-v2-ink cursor-pointer disabled:opacity-50"
            :class="desktopLayout ? 'px-12px py-6px text-12px' : 'min-h-40px px-14px text-13px'"
            data-testid="v2-topic-confirm-cancel"
            :disabled="topicConfirmBusy"
            @click="closeTopicConfirmDialog">
            取消
          </button>
          <button
            type="button"
            class="rounded-8px border-0 bg-v2-danger text-white font-500 cursor-pointer disabled:opacity-50"
            :class="desktopLayout ? 'px-12px py-6px text-12px' : 'min-h-40px px-14px text-13px'"
            data-testid="v2-topic-confirm-ok"
            :disabled="topicConfirmBusy"
            @click="executePendingTopicAction">
            {{ topicConfirmBusy ? '处理中...' : '确认' }}
          </button>
        </div>
      </div>
    </div>

    <!-- 主群聊成员移出/转让群主二次确认弹窗 -->
    <div
      v-if="pendingGroupConfirm"
      class="fixed inset-0 z-50 bg-[rgba(15,23,42,0.35)] flex items-center justify-center p-16px box-border"
      role="dialog"
      aria-modal="true"
      :aria-label="pendingGroupConfirm.kind === 'remove-member' ? '确认移出群成员' : '确认转让群主'"
      data-testid="v2-group-confirm-dialog"
      @click.self="closeGroupConfirm">
      <div
        class="w-full max-w-360px rounded-12px bg-v2-canvas border border-solid border-v2-border shadow-[0_12px_32px_rgba(15,23,42,0.14)] p-16px flex flex-col gap-12px box-border">
        <div class="text-14px font-600 text-v2-danger">
          {{ pendingGroupConfirm.kind === 'remove-member' ? '确认移出群成员' : '确认转让群主' }}
        </div>
        <p class="text-13px text-v2-ink m-0 leading-relaxed">
          <template v-if="pendingGroupConfirm.kind === 'remove-member'">
            确认将「{{ pendingGroupConfirm.targetName }}」移出群聊？移出后对方将同步无法访问本群及全部子话题。
          </template>
          <template v-else>确认将群主转让给「{{ pendingGroupConfirm.targetName }}」？转让后你将变为普通成员。</template>
        </p>
        <div
          v-if="groupConfirmError"
          class="px-10px py-8px rounded-8px bg-#fef2f2 border border-solid border-#fecaca text-12px text-v2-danger break-words"
          data-testid="v2-group-confirm-error">
          {{ groupConfirmError }}
        </div>
        <div class="flex items-center justify-end gap-8px">
          <button
            type="button"
            class="rounded-8px border border-solid border-v2-border bg-v2-canvas text-v2-muted hover:text-v2-ink cursor-pointer disabled:opacity-50"
            :class="desktopLayout ? 'px-12px py-6px text-12px' : 'min-h-40px px-14px text-13px'"
            data-testid="v2-group-confirm-cancel"
            :disabled="groupConfirmBusy"
            @click="closeGroupConfirm">
            取消
          </button>
          <button
            type="button"
            class="rounded-8px border-0 bg-v2-danger text-white font-500 cursor-pointer disabled:opacity-50"
            :class="desktopLayout ? 'px-12px py-6px text-12px' : 'min-h-40px px-14px text-13px'"
            data-testid="v2-group-confirm-ok"
            :disabled="groupConfirmBusy"
            @click="executeGroupConfirm">
            {{ groupConfirmBusy ? '处理中...' : '确认' }}
          </button>
        </div>
      </div>
    </div>
  </aside>
</template>

<script setup lang="ts">
import {
  ArrowLeft,
  BellOff,
  Bot,
  Hash,
  MoreHorizontal,
  Pin,
  Plus,
  SlidersHorizontal,
  UserPlus,
  X
} from 'lucide-vue-next'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useMobileBackEntry } from '@/components/useMobileBackStack'
import { useTimedFeedback } from '@/components/useTimedFeedback'
import V2ContextMenu, { type V2ContextMenuSection } from '@/components/V2ContextMenu.vue'
import V2DirectRoomSettings from '@/components/V2DirectRoomSettings.vue'
import V2GroupBotConfigModal from '@/components/V2GroupBotConfigModal.vue'
import V2GroupMemberList from '@/components/V2GroupMemberList.vue'
import V2GroupRoomSettings from '@/components/V2GroupRoomSettings.vue'
import V2MessageActionSheet, { type V2MessageActionItem } from '@/components/V2MessageActionSheet.vue'
import V2RoomAnnouncementCard from '@/components/V2RoomAnnouncementCard.vue'
import V2TopicCreateModal from '@/components/V2TopicCreateModal.vue'
import { formatRoomSettingsError, formatTopicError } from '@/core/errorMessages'
import { deriveGroupPermissions, resolveMyGroupRole, sortGroupMembersForDisplay } from '@/core/groupPermissions'
import { useV2BotAdminStore } from '@/core/stores/botAdmin'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2SessionStore } from '@/core/stores/session'
import {
  type BotDetail,
  type BotMode,
  isBotAccount,
  type RoomBotConfigItemDto,
  type RoomMemberDto,
  resolveRoomDisplayName,
  type UpdateRoomBotConfigResponseDto,
  type V2RoomView,
  type V2TopicSummary
} from '@/core/types'

const props = withDefaults(
  defineProps<{
    parentRoom: V2RoomView
    activeTopic?: V2TopicSummary | null
    botMode?: BotMode
    desktopLayout?: boolean
  }>(),
  {
    activeTopic: null,
    desktopLayout: true
  }
)

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'left-room'): void
  (e: 'select-main'): void
  (e: 'select-topic', topicId: string): void
  (e: 'start-direct', peerUserId: string): void
}>()

const chatStore = useV2ChatStore()
const sessionStore = useV2SessionStore()
const botAdminStore = useV2BotAdminStore()

const activeGroupTab = ref<'topics' | 'settings'>('topics')
const { feedback, feedbackKind, showFeedback, clearFeedback } = useTimedFeedback({
  durationMs: 5000,
  resetOn: () => props.parentRoom.roomId
})

// A3：群公告 / 群子话题公告编辑状态
const announcementCardRef = ref<InstanceType<typeof V2RoomAnnouncementCard> | null>(null)
const savingAnnouncement = ref(false)
const announcementError = ref<string | null>(null)
let announcementSaveOpSeq = 0
let railScopeGen = 0
let renameOpSeq = 0
let topicConfirmOpSeq = 0
let groupConfirmOpSeq = 0
let topicMemberOpSeq = 0
let isUnmounted = false

// 新建/右键菜单/移动动作表/重命名/删除退出确认状态
const createModalOpen = ref(false)
const desktopContextMenu = ref<{ topic: V2TopicSummary; x: number; y: number; triggerEl: HTMLElement | null } | null>(
  null
)
const mobileActionTopic = ref<V2TopicSummary | null>(null)
const renamingTopic = ref<V2TopicSummary | null>(null)
const renameInput = ref('')
const renameBusy = ref(false)
const renameError = ref<string | null>(null)
const pendingTopicAction = ref<{ kind: 'delete' | 'leave'; topic: V2TopicSummary } | null>(null)
const topicConfirmBusy = ref(false)
const topicConfirmError = ref<string | null>(null)

// 话题拉人状态
const showAddMemberPicker = ref(false)
const addingMemberId = ref<string | null>(null)

// 群子话题 Bot 4 项覆写配置状态
const topicBotConfigsByBotId = ref<Record<string, RoomBotConfigItemDto>>({})
const parentGroupBotConfigsByBotId = ref<Record<string, RoomBotConfigItemDto>>({})
const configuringTopicBot = ref<BotDetail | null>(null)
let topicBotConfigLoadSeq = 0

// 主群成员移出/转让群主确认状态
type RailGroupConfirmAction =
  | { kind: 'remove-member'; targetUserId: string; targetName: string }
  | { kind: 'transfer-owner'; targetUserId: string; targetName: string }

const pendingGroupConfirm = ref<RailGroupConfirmAction | null>(null)
const groupConfirmBusy = ref(false)
const groupConfirmError = ref<string | null>(null)

const currentUserId = computed(() => sessionStore.currentAccount?.id ?? '')
const topics = computed<V2TopicSummary[]>(() => chatStore.topicsByParentRoom[props.parentRoom.roomId] ?? [])
const parentMembers = computed<RoomMemberDto[]>(() => chatStore.membersByRoom[props.parentRoom.roomId] ?? [])
const topicMembers = computed<RoomMemberDto[]>(() =>
  props.activeTopic ? (chatStore.membersByRoom[props.activeTopic.topicId] ?? []) : []
)
const sortedTopicMembers = computed<RoomMemberDto[]>(() => sortGroupMembersForDisplay(topicMembers.value))
const myGroupRole = computed(() => resolveMyGroupRole(props.parentRoom, currentUserId.value, parentMembers.value))
const groupPerms = computed(() => deriveGroupPermissions(myGroupRole.value))
const ownedEnabledBotIds = computed(() => botAdminStore.ownedBotIds)
const ownedEnabledBotSet = computed(() => new Set(ownedEnabledBotIds.value))

const isDirectBotRoom = computed(() => {
  if (props.parentRoom.roomType !== 'DIRECT') return false
  return isBotAccount(props.parentRoom.peerUser) || isBotAccount({ id: props.parentRoom.peerUserId ?? undefined })
})

const readonlyPreviewMembers = computed<RoomMemberDto[]>(() => {
  if (sortedTopicMembers.value.length > 0) return sortedTopicMembers.value
  const creatorId = props.activeTopic?.creatorId
  if (!creatorId) return []
  const creator = parentMembers.value.find((m) => m.userId === creatorId)
  return creator ? [creator] : []
})

const addableParentMembers = computed<RoomMemberDto[]>(() => {
  const existingIds = new Set(topicMembers.value.map((m) => m.userId))
  return sortGroupMembersForDisplay(parentMembers.value.filter((m) => !existingIds.has(m.userId)))
})

const canManageTopic = (topic: V2TopicSummary): boolean => {
  if (props.parentRoom.roomType === 'DIRECT') return true
  if (currentUserId.value && topic.creatorId === currentUserId.value) return true
  return groupPerms.value.isManager
}

const getTopicMenuActions = (topic: V2TopicSummary): V2MessageActionItem[] => {
  const actions: V2MessageActionItem[] = []
  const canManage = canManageTopic(topic)
  if (canManage) {
    actions.push({ id: 'rename', label: '重命名', testId: 'v2-topic-action-rename' })
  }
  if (props.parentRoom.roomType === 'GROUP' && topic.joined) {
    actions.push({ id: 'leave', label: '退出话题', testId: 'v2-topic-action-leave' })
  }
  if (canManage) {
    actions.push({ id: 'delete', label: '删除话题', testId: 'v2-topic-action-delete', danger: true })
  }
  return actions
}

const buildTopicContextSections = (topic: V2TopicSummary): V2ContextMenuSection[] => {
  const actions = getTopicMenuActions(topic)
  const normal = actions.filter((a) => !a.danger)
  const danger = actions.filter((a) => a.danger)
  return [
    { id: 'main', items: normal },
    { id: 'danger', items: danger }
  ]
}

const handleFeedback = (payload: { message: string; kind?: 'info' | 'error' } | null) => {
  showFeedback(payload)
}

const handleSaveGroupAnnouncement = async (nextAnnouncement: string | null) => {
  if (savingAnnouncement.value) return
  const targetRoomId = props.parentRoom.roomId
  const capturedScope = railScopeGen
  const opSeq = ++announcementSaveOpSeq
  savingAnnouncement.value = true
  announcementError.value = null
  const isCurrent = () =>
    !isUnmounted &&
    capturedScope === railScopeGen &&
    opSeq === announcementSaveOpSeq &&
    props.parentRoom.roomId === targetRoomId &&
    !props.activeTopic
  try {
    await chatStore.updateRoomAnnouncement(targetRoomId, nextAnnouncement)
    if (!isCurrent()) return
    announcementCardRef.value?.closeEdit()
    showFeedback({
      message: nextAnnouncement ? '群公告已更新' : '群公告已清空',
      kind: 'info'
    })
  } catch (error) {
    if (!isCurrent()) return
    announcementError.value = formatRoomSettingsError(error)
  } finally {
    if (isCurrent()) {
      savingAnnouncement.value = false
    }
  }
}

const handleSaveTopicAnnouncement = async (nextAnnouncement: string | null) => {
  if (!props.activeTopic || savingAnnouncement.value) return
  const targetRoomId = props.parentRoom.roomId
  const targetTopicId = props.activeTopic.topicId
  const capturedScope = railScopeGen
  const opSeq = ++announcementSaveOpSeq
  savingAnnouncement.value = true
  announcementError.value = null
  const isCurrent = () =>
    !isUnmounted &&
    capturedScope === railScopeGen &&
    opSeq === announcementSaveOpSeq &&
    props.parentRoom.roomId === targetRoomId &&
    props.activeTopic?.topicId === targetTopicId
  try {
    await chatStore.updateTopicAnnouncement(targetTopicId, nextAnnouncement)
    if (!isCurrent()) return
    announcementCardRef.value?.closeEdit()
    showFeedback({
      message: nextAnnouncement ? '话题公告已更新' : '话题公告已清空',
      kind: 'info'
    })
  } catch (error) {
    if (!isCurrent()) return
    announcementError.value = formatTopicError(error)
  } finally {
    if (isCurrent()) {
      savingAnnouncement.value = false
    }
  }
}

const handleDesktopContextMenu = (event: MouseEvent, topic: V2TopicSummary) => {
  if (!props.desktopLayout) return
  if (getTopicMenuActions(topic).length === 0) return
  desktopContextMenu.value = {
    topic,
    x: event.clientX,
    y: event.clientY,
    triggerEl: event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  }
}

const openMobileTopicSheet = (topic: V2TopicSummary) => {
  if (getTopicMenuActions(topic).length === 0) return
  mobileActionTopic.value = topic
}

const openCreateTopicModal = () => {
  desktopContextMenu.value = null
  if (props.parentRoom.roomType === 'GROUP' && parentMembers.value.length === 0) {
    void chatStore.loadRoomMembers(props.parentRoom.roomId, { reset: true }).catch(() => {})
  }
  createModalOpen.value = true
}

const handleTopicCreated = (_topic: V2TopicSummary) => {
  if (!props.desktopLayout) {
    emit('close')
  }
}

const handleSelectMain = () => {
  desktopContextMenu.value = null
  emit('select-main')
}

const handleSelectTopic = (topicId: string) => {
  desktopContextMenu.value = null
  emit('select-topic', topicId)
}

const executeTopicMenuAction = (topic: V2TopicSummary, actionId: string) => {
  desktopContextMenu.value = null
  if (actionId === 'rename') {
    renamingTopic.value = topic
    renameInput.value = topic.name
    renameError.value = null
  } else if (actionId === 'leave') {
    pendingTopicAction.value = { kind: 'leave', topic }
    topicConfirmError.value = null
  } else if (actionId === 'delete') {
    pendingTopicAction.value = { kind: 'delete', topic }
    topicConfirmError.value = null
  }
}

const handleDesktopTopicMenuSelect = (actionId: string) => {
  const topic = desktopContextMenu.value?.topic
  desktopContextMenu.value = null
  if (!topic) return
  executeTopicMenuAction(topic, actionId)
}

const handleMobileTopicActionSelect = (actionId: string) => {
  const topic = mobileActionTopic.value
  mobileActionTopic.value = null
  if (!topic) return
  executeTopicMenuAction(topic, actionId)
}

const closeRenameDialog = () => {
  if (renameBusy.value) return
  renamingTopic.value = null
  renameError.value = null
}

const submitRenameTopic = async () => {
  const target = renamingTopic.value
  const trimmed = renameInput.value.trim()
  if (!target || !trimmed || renameBusy.value) return
  const targetParentId = props.parentRoom.roomId
  const targetTopicId = target.topicId
  const capturedScope = railScopeGen
  const opSeq = ++renameOpSeq
  renameBusy.value = true
  renameError.value = null
  const isCurrent = () =>
    !isUnmounted &&
    capturedScope === railScopeGen &&
    opSeq === renameOpSeq &&
    props.parentRoom.roomId === targetParentId
  try {
    await chatStore.renameTopic(targetTopicId, trimmed)
    if (!isCurrent()) return
    renamingTopic.value = null
    showFeedback({ message: '话题已重命名', kind: 'info' })
  } catch (error) {
    if (!isCurrent()) return
    renameError.value = formatTopicError(error)
  } finally {
    if (isCurrent()) {
      renameBusy.value = false
    }
  }
}

const closeTopicConfirmDialog = () => {
  if (topicConfirmBusy.value) return
  pendingTopicAction.value = null
  topicConfirmError.value = null
}

const executePendingTopicAction = async () => {
  const pending = pendingTopicAction.value
  if (!pending || topicConfirmBusy.value) return
  const targetParentId = props.parentRoom.roomId
  const targetTopicId = pending.topic.topicId
  const capturedScope = railScopeGen
  const opSeq = ++topicConfirmOpSeq
  topicConfirmBusy.value = true
  topicConfirmError.value = null
  const isCurrent = () =>
    !isUnmounted &&
    capturedScope === railScopeGen &&
    opSeq === topicConfirmOpSeq &&
    props.parentRoom.roomId === targetParentId
  try {
    if (pending.kind === 'delete') {
      await chatStore.deleteTopic(targetTopicId)
      if (!isCurrent()) return
      pendingTopicAction.value = null
      showFeedback({ message: '话题已删除（本机工作目录文件不受影响）', kind: 'info' })
    } else {
      await chatStore.leaveTopic(targetTopicId)
      if (!isCurrent()) return
      pendingTopicAction.value = null
      showFeedback({ message: '已退出话题', kind: 'info' })
    }
  } catch (error) {
    if (!isCurrent()) return
    topicConfirmError.value = formatTopicError(error)
  } finally {
    if (isCurrent()) {
      topicConfirmBusy.value = false
    }
  }
}

const toggleAddMemberPicker = () => {
  showAddMemberPicker.value = !showAddMemberPicker.value
  if (showAddMemberPicker.value && parentMembers.value.length === 0) {
    void chatStore.loadRoomMembers(props.parentRoom.roomId, { reset: true }).catch(() => {})
  }
}

const handleAddTopicMember = async (userId: string) => {
  if (!props.activeTopic || addingMemberId.value) return
  const targetTopicId = props.activeTopic.topicId
  const capturedScope = railScopeGen
  const opSeq = ++topicMemberOpSeq
  addingMemberId.value = userId
  const isCurrent = () =>
    !isUnmounted &&
    capturedScope === railScopeGen &&
    opSeq === topicMemberOpSeq &&
    props.activeTopic?.topicId === targetTopicId
  try {
    await chatStore.addTopicMembers(targetTopicId, [userId])
    if (!isCurrent()) return
    showFeedback({ message: '已邀请加入话题', kind: 'info' })
  } catch (error) {
    if (!isCurrent()) return
    showFeedback({ message: formatTopicError(error), kind: 'error' })
  } finally {
    if (isCurrent()) {
      addingMemberId.value = null
    }
  }
}

const handleRemoveTopicMember = async (userId: string) => {
  if (!props.activeTopic) return
  const targetTopicId = props.activeTopic.topicId
  const capturedScope = railScopeGen
  try {
    await chatStore.removeTopicMember(targetTopicId, userId)
    if (isUnmounted || capturedScope !== railScopeGen || props.activeTopic?.topicId !== targetTopicId) return
    if (configuringTopicBot.value?.botId === userId) {
      configuringTopicBot.value = null
    }
    showFeedback({ message: '已将该成员移出话题', kind: 'info' })
  } catch (error) {
    if (isUnmounted || capturedScope !== railScopeGen || props.activeTopic?.topicId !== targetTopicId) return
    showFeedback({ message: formatTopicError(error), kind: 'error' })
  }
}

// === 群子话题本人 Bot 4 项覆写配置 ===

const loadGroupTopicBotConfigs = async () => {
  const seq = ++topicBotConfigLoadSeq
  const topic = props.activeTopic
  if (props.parentRoom.roomType !== 'GROUP' || !topic || !topic.joined || ownedEnabledBotIds.value.length === 0) {
    topicBotConfigsByBotId.value = {}
    return
  }
  const capturedTopicId = topic.topicId
  const capturedParentId = props.parentRoom.roomId
  try {
    const [topicItems, parentItems] = await Promise.all([
      chatStore.loadRoomBotConfigs(capturedTopicId).catch(() => []),
      chatStore.loadRoomBotConfigs(capturedParentId).catch(() => [])
    ])
    if (seq !== topicBotConfigLoadSeq || props.activeTopic?.topicId !== capturedTopicId) return
    const tMap: Record<string, RoomBotConfigItemDto> = {}
    for (const item of topicItems) tMap[item.botId] = item
    topicBotConfigsByBotId.value = tMap

    const pMap: Record<string, RoomBotConfigItemDto> = {}
    for (const item of parentItems) pMap[item.botId] = item
    parentGroupBotConfigsByBotId.value = pMap
  } catch {
    // ignore
  }
}

const openGroupTopicBotConfigModal = (botId: string) => {
  const bot = botAdminStore.bots.find((b) => b.botId === botId)
  if (!bot) return
  configuringTopicBot.value = bot
  void loadGroupTopicBotConfigs()
}

const handleTopicBotConfigSaved = (updated: UpdateRoomBotConfigResponseDto) => {
  const prev = topicBotConfigsByBotId.value[updated.botId]
  topicBotConfigsByBotId.value = {
    ...topicBotConfigsByBotId.value,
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
  showFeedback({ message: '本话题 Bot 配置已保存', kind: 'info' })
}

// === 主群偏好与主群成员确认 ===

const togglePin = async () => {
  try {
    await chatStore.updateRoomPreferences(props.parentRoom.roomId, { pinned: !props.parentRoom.pinned })
  } catch (error) {
    showFeedback({ message: formatRoomSettingsError(error), kind: 'error' })
  }
}

const toggleMute = async () => {
  try {
    await chatStore.updateRoomPreferences(props.parentRoom.roomId, { muted: !props.parentRoom.muted })
  } catch (error) {
    showFeedback({ message: formatRoomSettingsError(error), kind: 'error' })
  }
}

const requestGroupRemoveMember = (member: RoomMemberDto) => {
  groupConfirmError.value = null
  pendingGroupConfirm.value = {
    kind: 'remove-member',
    targetUserId: member.userId,
    targetName: resolveRoomDisplayName(member.nicknameInRoom, member.user.displayName)
  }
}

const requestGroupTransferOwner = (member: RoomMemberDto) => {
  groupConfirmError.value = null
  pendingGroupConfirm.value = {
    kind: 'transfer-owner',
    targetUserId: member.userId,
    targetName: resolveRoomDisplayName(member.nicknameInRoom, member.user.displayName)
  }
}

const closeGroupConfirm = () => {
  if (groupConfirmBusy.value) return
  pendingGroupConfirm.value = null
  groupConfirmError.value = null
}

const executeGroupConfirm = async () => {
  const action = pendingGroupConfirm.value
  if (!action || groupConfirmBusy.value) return
  const targetRoomId = props.parentRoom.roomId
  const capturedScope = railScopeGen
  const opSeq = ++groupConfirmOpSeq
  groupConfirmError.value = null
  groupConfirmBusy.value = true
  const isCurrent = () =>
    !isUnmounted &&
    capturedScope === railScopeGen &&
    opSeq === groupConfirmOpSeq &&
    props.parentRoom.roomId === targetRoomId
  try {
    if (action.kind === 'remove-member') {
      await chatStore.removeMember(targetRoomId, action.targetUserId)
      if (!isCurrent()) return
      pendingGroupConfirm.value = null
      showFeedback({ message: '已移出该成员', kind: 'info' })
    } else {
      await chatStore.transferGroupOwner(targetRoomId, action.targetUserId)
      if (!isCurrent()) return
      pendingGroupConfirm.value = null
      showFeedback({ message: `已将群主转让给「${action.targetName}」`, kind: 'info' })
    }
  } catch (error) {
    if (!isCurrent()) return
    const errMsg = formatRoomSettingsError(error)
    groupConfirmError.value = errMsg
    showFeedback({ message: errMsg, kind: 'error' })
  } finally {
    if (isCurrent()) {
      groupConfirmBusy.value = false
    }
  }
}

// === 系统返回键栈集成（移动端抽屉内各子弹层按 LIFO 逐层退回） ===

useMobileBackEntry(
  () => mobileActionTopic.value !== null,
  () => {
    mobileActionTopic.value = null
  }
)

useMobileBackEntry(
  () => renamingTopic.value !== null,
  () => {
    if (renameBusy.value) return false
    closeRenameDialog()
  }
)

useMobileBackEntry(
  () => pendingTopicAction.value !== null,
  () => {
    if (topicConfirmBusy.value) return false
    closeTopicConfirmDialog()
  }
)

useMobileBackEntry(
  () => pendingGroupConfirm.value !== null,
  () => {
    if (groupConfirmBusy.value) return false
    closeGroupConfirm()
  }
)

const resetTopicDialogStates = () => {
  railScopeGen += 1
  announcementSaveOpSeq += 1
  renameOpSeq += 1
  topicConfirmOpSeq += 1
  groupConfirmOpSeq += 1
  topicMemberOpSeq += 1
  desktopContextMenu.value = null
  mobileActionTopic.value = null
  createModalOpen.value = false
  configuringTopicBot.value = null
  renamingTopic.value = null
  renameInput.value = ''
  renameBusy.value = false
  renameError.value = null
  pendingTopicAction.value = null
  topicConfirmBusy.value = false
  topicConfirmError.value = null
  pendingGroupConfirm.value = null
  groupConfirmBusy.value = false
  groupConfirmError.value = null
  showAddMemberPicker.value = false
  addingMemberId.value = null
  savingAnnouncement.value = false
  announcementError.value = null
  announcementCardRef.value?.closeEdit()
}

watch(
  [() => props.parentRoom.roomId, () => sessionStore.sessionEpoch, () => currentUserId.value],
  ([nextParentId]) => {
    activeGroupTab.value = 'topics'
    clearFeedback()
    resetTopicDialogStates()
    topicBotConfigsByBotId.value = {}
    parentGroupBotConfigsByBotId.value = {}
    if (nextParentId) {
      void chatStore.loadTopics(nextParentId).catch(() => {})
      if (props.parentRoom.roomType === 'GROUP' && !chatStore.membersByRoom[nextParentId]) {
        void chatStore.loadRoomMembers(nextParentId, { reset: true }).catch(() => {})
      }
    }
  },
  { immediate: true }
)

watch(
  [
    () => props.parentRoom.roomId,
    () => props.activeTopic?.topicId ?? null,
    () => props.activeTopic?.joined ?? false,
    () => ownedEnabledBotIds.value.join(','),
    () => sessionStore.sessionEpoch,
    () => currentUserId.value
  ],
  () => {
    announcementSaveOpSeq += 1
    topicMemberOpSeq += 1
    desktopContextMenu.value = null
    mobileActionTopic.value = null
    showAddMemberPicker.value = false
    addingMemberId.value = null
    configuringTopicBot.value = null
    savingAnnouncement.value = false
    announcementError.value = null
    announcementCardRef.value?.closeEdit()
    void loadGroupTopicBotConfigs()
  },
  { immediate: true }
)

const handleGlobalKeydown = (event: KeyboardEvent) => {
  if (event.key !== 'Escape') return
  if (renamingTopic.value && !renameBusy.value) {
    event.preventDefault()
    closeRenameDialog()
  } else if (pendingTopicAction.value && !topicConfirmBusy.value) {
    event.preventDefault()
    closeTopicConfirmDialog()
  } else if (pendingGroupConfirm.value && !groupConfirmBusy.value) {
    event.preventDefault()
    closeGroupConfirm()
  }
}

onMounted(() => {
  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', handleGlobalKeydown)
  }
})

onBeforeUnmount(() => {
  isUnmounted = true
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', handleGlobalKeydown)
  }
})
</script>
