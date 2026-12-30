<template>
  <aside
    class="v2-scroll box-border max-w-full h-full overflow-y-auto bg-v2-canvas flex flex-col shrink-0 select-none"
    :class="desktopLayout ? 'w-320px border-l border-solid border-v2-border' : 'w-full border-l-0'"
    data-testid="v2-room-right-rail"
    @click="closeDesktopMenu">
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
      class="h-44px shrink-0 border-b border-solid border-v2-border bg-v2-canvas flex items-stretch sticky z-10"
      :class="desktopLayout ? 'top-0' : 'top-56px'"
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

    <div
      class="p-16px flex flex-col gap-16px flex-1"
      :style="!desktopLayout ? { paddingBottom: 'max(16px, env(safe-area-inset-bottom))' } : undefined">
      <div
        v-if="feedback"
        class="px-10px py-8px rounded-8px text-12px border border-solid break-words"
        :class="
          feedbackKind === 'error'
            ? 'bg-#fef2f2 text-v2-danger border-#fecaca'
            : 'bg-v2-ai-bg text-v2-ai-ink border-v2-ai-border'
        "
        data-testid="v2-settings-feedback">
        {{ feedback }}
      </div>

      <!-- ================= 群聊态：Tab 1 话题与成员 ================= -->
      <template v-if="parentRoom.roomType === 'GROUP' && activeGroupTab === 'topics'">
        <!-- 上半区：话题列表 -->
        <section class="flex flex-col gap-8px" data-testid="v2-topic-list-section">
          <div class="flex items-center justify-between gap-8px">
            <span class="text-12px font-600 text-v2-muted">话题列表</span>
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

          <ul class="m-0 p-0 list-none flex flex-col gap-3px" data-testid="v2-topic-list">
            <!-- 首项固定：主群聊 -->
            <li>
              <button
                type="button"
                class="w-full text-left flex items-center gap-8px px-10px py-8px rounded-8px border-0 cursor-pointer transition-colors text-13px"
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

            <!-- 群话题列表（按最近活跃时间倒序；桌面右键菜单，移动行操作菜单，严禁底部操作栏） -->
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
                class="flex-1 min-w-0 text-left flex items-center gap-7px px-10px py-8px rounded-8px border-0 bg-transparent cursor-pointer text-13px"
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
          @request-transfer-owner="requestGroupTransferOwner"
          @request-remove-member="requestGroupRemoveMember" />

        <!-- 已加入群话题：话题成员 + 邀请父群成员 + 移出 + 本人 Bot 工作目录入口 -->
        <section
          v-else-if="activeTopic.joined"
          class="flex flex-col gap-10px pt-12px border-t border-solid border-v2-border"
          data-testid="v2-topic-members-section">
          <div class="flex items-center justify-between gap-8px">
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
            class="p-10px rounded-8px bg-v2-sidebar border border-solid border-v2-border flex flex-col gap-6px"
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

          <ul class="m-0 p-0 list-none flex flex-col gap-6px" data-testid="v2-topic-members-list">
            <li
              v-for="member in sortedTopicMembers"
              :key="member.userId"
              class="flex flex-col gap-8px p-8px rounded-8px bg-v2-sidebar/70 border border-solid border-v2-border/70"
              :data-testid="`v2-topic-member-${member.userId}`">
              <div class="flex items-center gap-8px">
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
                    class="px-7px py-3px rounded-6px border border-solid border-v2-ai-border bg-v2-canvas text-v2-accent text-11px cursor-pointer"
                    :data-testid="`v2-topic-bot-cwd-toggle-${member.userId}`"
                    aria-label="配置 Bot 工作目录"
                    @click="toggleGroupBotWorkspace(member.userId)">
                    工作目录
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
              </div>

              <!-- 群话题中本人 Bot 工作目录展开配置卡（仅主人可见可改） -->
              <div
                v-if="ownedEnabledBotSet.has(member.userId) && expandedGroupBotId === member.userId"
                class="p-10px rounded-8px bg-v2-canvas border border-solid border-v2-ai-border flex flex-col gap-8px"
                data-testid="v2-topic-bot-workspace-card">
                <div class="flex items-center justify-between gap-6px">
                  <span class="text-12px font-600 text-v2-ink">本话题 Bot 工作目录</span>
                  <span
                    class="px-5px py-1px rounded-4px bg-v2-sidebar border border-solid border-v2-border text-10px text-v2-muted">
                    仅主人可见可改
                  </span>
                </div>
                <input
                  v-model="botCwdDraft"
                  type="text"
                  maxlength="1024"
                  class="v2-search-input w-full rounded-8px border border-solid border-v2-border bg-v2-canvas px-10px py-6px text-12px font-v2-mono text-v2-ink outline-none box-border"
                  placeholder="留空使用系统默认隔离目录"
                  data-testid="v2-topic-bot-cwd-input"
                  aria-label="本话题 Bot 自定义工作目录"
                  :disabled="savingBotCwd" />
                <div class="flex items-center gap-6px">
                  <button
                    type="button"
                    class="flex-1 py-5px rounded-8px border-0 bg-v2-accent hover:bg-v2-accent-hover text-white text-12px font-500 cursor-pointer disabled:opacity-50"
                    data-testid="v2-topic-bot-cwd-save"
                    :disabled="savingBotCwd"
                    @click="requestSaveBotWorkspace(member.userId, botCwdDraft)">
                    {{ savingBotCwd ? '保存中...' : '保存' }}
                  </button>
                  <button
                    type="button"
                    class="flex-1 py-5px rounded-8px border border-solid border-v2-border bg-v2-canvas text-v2-ink hover:border-v2-accent text-12px cursor-pointer disabled:opacity-50"
                    data-testid="v2-topic-bot-cwd-reset"
                    :disabled="savingBotCwd"
                    @click="requestSaveBotWorkspace(member.userId, null)">
                    恢复默认
                  </button>
                </div>
                <div
                  v-if="botCwdError"
                  class="px-8px py-6px rounded-6px bg-#fef2f2 border border-solid border-#fecaca text-11px text-v2-danger break-words"
                  data-testid="v2-topic-bot-cwd-error">
                  {{ botCwdError }}
                </div>
                <p class="text-11px text-v2-muted m-0 leading-normal">
                  留空即使用系统默认隔离目录；已有对话记录时更改路径将弹窗确认并重置本话题上下文；删除话题不删本机文件。
                </p>
              </div>
            </li>
          </ul>
        </section>

        <!-- 未加入群话题：只读成员预览，无管理操作栏 -->
        <section
          v-else
          class="flex flex-col gap-8px pt-12px border-t border-solid border-v2-border"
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
                  {{ resolveRoomDisplayName(member.nicknameInRoom, member.user.displayName).slice(0, 1).toUpperCase() }}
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
      </template>

      <!-- ================= 群聊态：Tab 2 设置 ================= -->
      <V2GroupRoomSettings
        v-else-if="parentRoom.roomType === 'GROUP' && activeGroupTab === 'settings'"
        :room="parentRoom"
        :bot-mode="botMode"
        :desktop-layout="desktopLayout"
        :hide-member-list="true"
        @feedback="handleFeedback"
        @left-room="$emit('left-room')">
        <template #preferences>
          <div class="flex items-center justify-between text-13px text-v2-ink">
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

          <div class="flex items-center justify-between text-13px text-v2-ink">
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

      <!-- ================= 私聊态：无双 Tab，单栏直挂话题列表 -> 本人 Bot 工作目录卡 -> 原私聊设置 ================= -->
      <template v-else>
        <section
          class="flex flex-col gap-8px pb-14px border-b border-solid border-v2-border"
          data-testid="v2-topic-list-section">
          <div class="flex items-center justify-between gap-8px">
            <span class="text-12px font-600 text-v2-muted">话题列表</span>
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

          <ul class="m-0 p-0 list-none flex flex-col gap-3px" data-testid="v2-topic-list">
            <!-- 首项固定：主对话 -->
            <li>
              <button
                type="button"
                class="w-full text-left flex items-center gap-8px px-10px py-8px rounded-8px border-0 cursor-pointer transition-colors text-13px"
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
                class="flex-1 min-w-0 text-left flex items-center gap-7px px-10px py-8px rounded-8px border-0 bg-transparent cursor-pointer text-13px"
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

        <!-- 私聊话题且对端为本人 Bot 时：展示「本话题 Bot 工作目录」配置卡（他人 Bot 严禁展示） -->
        <section
          v-if="activeTopic && isDirectPeerOwnedEnabledBot && parentRoom.peerUserId"
          class="pb-14px border-b border-solid border-v2-border flex flex-col gap-10px"
          data-testid="v2-topic-bot-workspace-card">
          <div class="flex items-center justify-between gap-8px">
            <span class="text-13px font-600 text-v2-ink">本话题 Bot 工作目录</span>
            <span
              class="px-6px py-2px rounded-4px bg-v2-sidebar border border-solid border-v2-border text-10px text-v2-muted shrink-0">
              仅主人可见可改
            </span>
          </div>

          <div class="flex flex-col gap-6px">
            <label class="text-12px text-v2-muted" for="v2-dm-topic-cwd-input">自定义本机工作目录</label>
            <input
              id="v2-dm-topic-cwd-input"
              v-model="botCwdDraft"
              type="text"
              maxlength="1024"
              class="v2-search-input w-full rounded-8px border border-solid border-v2-border bg-v2-canvas px-10px py-7px text-12px font-v2-mono text-v2-ink outline-none box-border"
              placeholder="留空使用系统默认隔离目录"
              data-testid="v2-topic-bot-cwd-input"
              aria-label="本话题 Bot 自定义工作目录"
              :disabled="savingBotCwd" />
          </div>

          <div class="flex items-center gap-8px">
            <button
              type="button"
              class="flex-1 py-7px rounded-8px border-0 bg-v2-accent hover:bg-v2-accent-hover text-white text-12px font-500 cursor-pointer disabled:opacity-50"
              data-testid="v2-topic-bot-cwd-save"
              :disabled="savingBotCwd"
              @click="requestSaveBotWorkspace(parentRoom.peerUserId, botCwdDraft)">
              {{ savingBotCwd ? '保存中...' : '保存' }}
            </button>
            <button
              type="button"
              class="flex-1 py-7px rounded-8px border border-solid border-v2-border bg-v2-canvas text-v2-ink hover:border-v2-accent text-12px cursor-pointer disabled:opacity-50"
              data-testid="v2-topic-bot-cwd-reset"
              :disabled="savingBotCwd"
              @click="requestSaveBotWorkspace(parentRoom.peerUserId, null)">
              恢复默认
            </button>
          </div>

          <div
            v-if="botCwdError"
            class="px-10px py-7px rounded-8px bg-#fef2f2 border border-solid border-#fecaca text-12px text-v2-danger break-words"
            data-testid="v2-topic-bot-cwd-error">
            {{ botCwdError }}
          </div>

          <p class="text-11px text-v2-muted m-0 leading-relaxed">
            留空即使用系统默认隔离目录；已有对话记录时更改路径将弹窗确认并重置本话题上下文；删除话题不删本机文件。
          </p>
        </section>

        <!-- 下方直挂原私聊设置（始终绑定父私聊房） -->
        <V2DirectRoomSettings v-if="parentRoom.peerUserId" :room="parentRoom" @feedback="handleFeedback" />

        <div class="mt-auto pt-14px border-t border-solid border-v2-border flex flex-col gap-10px">
          <div class="flex items-center justify-between text-13px text-v2-ink">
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

          <div class="flex items-center justify-between text-13px text-v2-ink">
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
      </template>
    </div>

    <!-- 桌面端话题行右键上下文菜单 -->
    <div
      v-if="desktopLayout && desktopContextMenu"
      class="fixed z-50 min-w-148px rounded-10px bg-v2-canvas border border-solid border-v2-border shadow-[0_12px_32px_rgba(15,23,42,0.12)] p-4px flex flex-col gap-2px"
      :style="{ left: `${desktopContextMenu.x}px`, top: `${desktopContextMenu.y}px` }"
      role="menu"
      data-testid="v2-topic-context-menu"
      @click.stop>
      <button
        v-for="action in getTopicMenuActions(desktopContextMenu.topic)"
        :key="action.id"
        type="button"
        role="menuitem"
        class="w-full text-left flex items-center gap-8px px-10px py-7px rounded-6px border-0 bg-transparent text-12px cursor-pointer transition-colors"
        :class="action.danger ? 'text-v2-danger hover:bg-#fef2f2' : 'text-v2-ink hover:bg-v2-sidebar'"
        :data-testid="action.testId"
        @click="executeTopicMenuAction(desktopContextMenu.topic, action.id)">
        <Pencil v-if="action.id === 'rename'" :size="13" />
        <LogOut v-else-if="action.id === 'leave'" :size="13" />
        <Trash2 v-else :size="13" />
        <span>{{ action.label }}</span>
      </button>
    </div>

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

    <!-- 已有对话记录时更改 Bot 工作目录确认弹窗（重置本话题上下文，不删磁盘文件） -->
    <div
      v-if="pendingCwdConfirm"
      class="fixed inset-0 z-50 bg-[rgba(15,23,42,0.35)] flex items-center justify-center p-16px box-border"
      role="dialog"
      aria-modal="true"
      aria-label="确认更改工作目录并重置上下文"
      data-testid="v2-topic-cwd-confirm-dialog"
      @click.self="closeCwdConfirmDialog">
      <div
        class="w-full max-w-380px rounded-12px bg-v2-canvas border border-solid border-v2-border shadow-[0_12px_32px_rgba(15,23,42,0.14)] p-16px flex flex-col gap-12px box-border">
        <div class="text-14px font-600 text-v2-ink">确认更改工作目录并重置上下文</div>
        <p class="text-13px text-v2-ink m-0 leading-relaxed">
          该 Bot 在本话题已有对话记录。{{
            pendingCwdConfirm.nextCwd === null
              ? '恢复系统默认隔离目录'
              : `将工作目录更改为「${pendingCwdConfirm.nextCwd}」`
          }}后，将重置该 Bot 在本话题的会话上下文，不会删除本机磁盘文件。确认继续？
        </p>
        <div class="flex items-center justify-end gap-8px">
          <button
            type="button"
            class="rounded-8px border border-solid border-v2-border bg-v2-canvas text-v2-muted hover:text-v2-ink cursor-pointer disabled:opacity-50"
            :class="desktopLayout ? 'px-12px py-6px text-12px' : 'min-h-40px px-14px text-13px'"
            data-testid="v2-topic-cwd-confirm-cancel"
            :disabled="savingBotCwd"
            @click="closeCwdConfirmDialog">
            取消
          </button>
          <button
            type="button"
            class="rounded-8px border-0 bg-v2-accent hover:bg-v2-accent-hover text-white font-500 cursor-pointer disabled:opacity-50"
            :class="desktopLayout ? 'px-12px py-6px text-12px' : 'min-h-40px px-14px text-13px'"
            data-testid="v2-topic-cwd-confirm-ok"
            :disabled="savingBotCwd"
            @click="confirmSaveBotWorkspace">
            {{ savingBotCwd ? '保存中...' : '确认重置并保存' }}
          </button>
        </div>
      </div>
    </div>

    <!-- 主群聊成员移出/转让群主二次确认弹窗（复用 v2-group-confirm-* 契约） -->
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
  LogOut,
  MoreHorizontal,
  Pencil,
  Pin,
  Plus,
  Trash2,
  UserPlus
} from 'lucide-vue-next'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useMobileBackEntry } from '@/components/useMobileBackStack'
import V2DirectRoomSettings from '@/components/V2DirectRoomSettings.vue'
import V2GroupMemberList from '@/components/V2GroupMemberList.vue'
import V2GroupRoomSettings from '@/components/V2GroupRoomSettings.vue'
import V2MessageActionSheet, { type V2MessageActionItem } from '@/components/V2MessageActionSheet.vue'
import V2TopicCreateModal from '@/components/V2TopicCreateModal.vue'
import { formatRoomSettingsError, formatTopicError } from '@/core/errorMessages'
import { deriveGroupPermissions, resolveMyGroupRole, sortGroupMembersForDisplay } from '@/core/groupPermissions'
import { useV2BotAdminStore } from '@/core/stores/botAdmin'
import { useV2BotRuntimeStore } from '@/core/stores/botRuntime'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2SessionStore } from '@/core/stores/session'
import {
  type BotMode,
  isBotAccount,
  normalizeTopicCustomCwd,
  type RoomMemberDto,
  resolveRoomDisplayName,
  type TopicBotWorkspaceItemDto,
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
}>()

const chatStore = useV2ChatStore()
const sessionStore = useV2SessionStore()
const botAdminStore = useV2BotAdminStore()
const botRuntimeStore = useV2BotRuntimeStore()

const activeGroupTab = ref<'topics' | 'settings'>('topics')
const feedback = ref<string | null>(null)
const feedbackKind = ref<'info' | 'error'>('info')

// 新建/右键菜单/移动动作表/重命名/删除退出确认状态
const createModalOpen = ref(false)
const desktopContextMenu = ref<{ topic: V2TopicSummary; x: number; y: number } | null>(null)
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

// 本人 Bot 自定义工作目录状态
const botWorkspacesByBotId = ref<Record<string, TopicBotWorkspaceItemDto>>({})
const botWorkspacesLoaded = ref(false)
const expandedGroupBotId = ref<string | null>(null)
const botCwdDraft = ref('')
const savingBotCwd = ref(false)
const botCwdError = ref<string | null>(null)
const pendingCwdConfirm = ref<{ botId: string; nextCwd: string | null } | null>(null)
let workspaceLoadSeq = 0
let workspaceSaveSeq = 0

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

const isDirectPeerOwnedEnabledBot = computed(() => {
  if (props.parentRoom.roomType !== 'DIRECT' || !props.parentRoom.peerUserId) return false
  return ownedEnabledBotSet.value.has(props.parentRoom.peerUserId)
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

const handleFeedback = (payload: { message: string; kind?: 'info' | 'error' } | null) => {
  if (!payload) {
    feedback.value = null
    return
  }
  feedbackKind.value = payload.kind ?? 'info'
  feedback.value = payload.message
}

const closeDesktopMenu = () => {
  desktopContextMenu.value = null
}

const handleDesktopContextMenu = (event: MouseEvent, topic: V2TopicSummary) => {
  if (!props.desktopLayout) return
  if (getTopicMenuActions(topic).length === 0) return
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800
  const x = Math.max(8, Math.min(event.clientX, vw - 168))
  const y = Math.max(8, Math.min(event.clientY, vh - 160))
  desktopContextMenu.value = { topic, x, y }
}

const openMobileTopicSheet = (topic: V2TopicSummary) => {
  if (getTopicMenuActions(topic).length === 0) return
  mobileActionTopic.value = topic
}

const openCreateTopicModal = () => {
  closeDesktopMenu()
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
  closeDesktopMenu()
  emit('select-main')
}

const handleSelectTopic = (topicId: string) => {
  closeDesktopMenu()
  emit('select-topic', topicId)
}

const executeTopicMenuAction = (topic: V2TopicSummary, actionId: string) => {
  closeDesktopMenu()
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
  renameBusy.value = true
  renameError.value = null
  try {
    await chatStore.renameTopic(target.topicId, trimmed)
    renamingTopic.value = null
    handleFeedback({ message: '话题已重命名', kind: 'info' })
  } catch (error) {
    renameError.value = formatTopicError(error)
  } finally {
    renameBusy.value = false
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
  topicConfirmBusy.value = true
  topicConfirmError.value = null
  try {
    if (pending.kind === 'delete') {
      await chatStore.deleteTopic(pending.topic.topicId)
      pendingTopicAction.value = null
      handleFeedback({ message: '话题已删除（本机工作目录文件不受影响）', kind: 'info' })
    } else {
      await chatStore.leaveTopic(pending.topic.topicId)
      pendingTopicAction.value = null
      handleFeedback({ message: '已退出话题', kind: 'info' })
    }
  } catch (error) {
    topicConfirmError.value = formatTopicError(error)
  } finally {
    topicConfirmBusy.value = false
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
  addingMemberId.value = userId
  handleFeedback(null)
  try {
    await chatStore.addTopicMembers(props.activeTopic.topicId, [userId])
    handleFeedback({ message: '已邀请加入话题', kind: 'info' })
  } catch (error) {
    handleFeedback({ message: formatTopicError(error), kind: 'error' })
  } finally {
    addingMemberId.value = null
  }
}

const handleRemoveTopicMember = async (userId: string) => {
  if (!props.activeTopic) return
  handleFeedback(null)
  try {
    await chatStore.removeTopicMember(props.activeTopic.topicId, userId)
    if (expandedGroupBotId.value === userId) {
      expandedGroupBotId.value = null
    }
    handleFeedback({ message: '已将该成员移出话题', kind: 'info' })
  } catch (error) {
    handleFeedback({ message: formatTopicError(error), kind: 'error' })
  }
}

// === 本人 Bot 工作目录加载、确认与保存 ===

const mentionsIncludeBot = (mentionsJson: string | null | undefined, botId: string): boolean => {
  if (!mentionsJson) return false
  try {
    const parsed = JSON.parse(mentionsJson)
    return Array.isArray(parsed) && parsed.includes(botId)
  } catch {
    return false
  }
}

const hasLocalBotConversation = (topicId: string, botId: string): boolean => {
  const msgs = chatStore.messagesByRoom[topicId] ?? []
  const outbox = chatStore.outboxByRoom[topicId] ?? []
  if (props.parentRoom.roomType === 'DIRECT' && props.parentRoom.peerUserId === botId) {
    if (msgs.length > 0 || outbox.length > 0) return true
  } else {
    if (msgs.some((m) => m.senderId === botId || mentionsIncludeBot(m.mentionsJson, botId))) return true
    if (outbox.some((item) => mentionsIncludeBot(item.mentionsJson, botId))) return true
  }
  if (botRuntimeStore.getBusyRunsForRoom(topicId).some((run) => run.targetBotId === botId)) return true
  const tasksByMsg = botRuntimeStore.getTasksByMessageForRoom(topicId)
  for (const tasks of Object.values(tasksByMsg)) {
    if (tasks.some((task) => task.targetBotId === botId)) return true
  }
  return false
}

const isWorkspaceContextCurrent = (
  seq: number,
  expectedSeq: () => number,
  capturedEpoch: number,
  capturedTopicId: string | null,
  capturedParentId: string
): boolean =>
  seq === expectedSeq() &&
  sessionStore.sessionEpoch === capturedEpoch &&
  (props.activeTopic?.topicId ?? null) === capturedTopicId &&
  props.parentRoom.roomId === capturedParentId

const loadBotWorkspacesForActiveTopic = async () => {
  const reqSeq = ++workspaceLoadSeq
  const topic = props.activeTopic
  const capturedTopicId = topic?.topicId ?? null
  const capturedParentId = props.parentRoom.roomId
  const capturedEpoch = sessionStore.sessionEpoch
  botCwdError.value = null
  if (!topic || !topic.joined) {
    botWorkspacesByBotId.value = {}
    botCwdDraft.value = ''
    return
  }
  const shouldLoad =
    props.parentRoom.roomType === 'DIRECT' ? isDirectPeerOwnedEnabledBot.value : ownedEnabledBotIds.value.length > 0
  if (!shouldLoad) {
    botWorkspacesByBotId.value = {}
    botCwdDraft.value = ''
    return
  }
  try {
    const items = await chatStore.loadTopicBotWorkspaces(topic.topicId)
    if (!isWorkspaceContextCurrent(reqSeq, () => workspaceLoadSeq, capturedEpoch, capturedTopicId, capturedParentId)) {
      return
    }
    const map: Record<string, TopicBotWorkspaceItemDto> = {}
    for (const item of items) {
      map[item.botId] = item
    }
    botWorkspacesByBotId.value = map
    botWorkspacesLoaded.value = true
    const activeBotId = props.parentRoom.roomType === 'DIRECT' ? props.parentRoom.peerUserId : expandedGroupBotId.value
    if (activeBotId && map[activeBotId]) {
      botCwdDraft.value = map[activeBotId].customCwd ?? ''
    } else if (activeBotId) {
      botCwdDraft.value = ''
    }
  } catch {
    // 非本人 Bot 或临时失败时不阻断页面展示
  }
}

const toggleGroupBotWorkspace = (botId: string) => {
  botCwdError.value = null
  if (expandedGroupBotId.value === botId) {
    expandedGroupBotId.value = null
    return
  }
  expandedGroupBotId.value = botId
  botCwdDraft.value = botWorkspacesByBotId.value[botId]?.customCwd ?? ''
  if (!botWorkspacesByBotId.value[botId]) {
    void loadBotWorkspacesForActiveTopic()
  }
}

const performSaveBotWorkspace = async (
  botId: string,
  nextCwd: string | null,
  existingGuard?: {
    reqSeq: number
    capturedEpoch: number
    capturedTopicId: string
    capturedParentId: string
  }
) => {
  const topic = props.activeTopic
  if (!topic) return
  if (!existingGuard && savingBotCwd.value) return
  const reqSeq = existingGuard ? existingGuard.reqSeq : ++workspaceSaveSeq
  const capturedEpoch = existingGuard ? existingGuard.capturedEpoch : sessionStore.sessionEpoch
  const capturedTopicId = existingGuard ? existingGuard.capturedTopicId : topic.topicId
  const capturedParentId = existingGuard ? existingGuard.capturedParentId : props.parentRoom.roomId
  savingBotCwd.value = true
  botCwdError.value = null
  handleFeedback(null)
  const stillCurrent = () =>
    isWorkspaceContextCurrent(reqSeq, () => workspaceSaveSeq, capturedEpoch, capturedTopicId, capturedParentId)
  try {
    const updated = await chatStore.updateTopicBotWorkspace(capturedTopicId, botId, nextCwd)
    if (!stillCurrent()) return
    const existing = botWorkspacesByBotId.value[botId]
    botWorkspacesByBotId.value = {
      ...botWorkspacesByBotId.value,
      [botId]: {
        botId,
        customCwd: updated.customCwd,
        workspaceGeneration: updated.workspaceGeneration,
        hasConversation: existing?.hasConversation ?? false,
        updatedAt: updated.updatedAt ?? null
      }
    }
    botCwdDraft.value = updated.customCwd ?? ''
    handleFeedback({
      message: updated.customCwd ? '本话题 Bot 工作目录已保存' : '已恢复系统默认工作目录',
      kind: 'info'
    })
  } catch (error) {
    if (!stillCurrent()) return
    botCwdError.value = formatTopicError(error)
  } finally {
    if (stillCurrent()) {
      savingBotCwd.value = false
    }
  }
}

const requestSaveBotWorkspace = async (botId: string, rawInput: string | null) => {
  const topic = props.activeTopic
  if (!topic || savingBotCwd.value) return
  botCwdError.value = null
  let normalized: string | null
  try {
    normalized = normalizeTopicCustomCwd(rawInput)
  } catch (error) {
    botCwdError.value = error instanceof Error ? error.message : String(error)
    return
  }
  const hasKnownCurrent = botWorkspacesLoaded.value || Object.hasOwn(botWorkspacesByBotId.value, botId)
  const current = botWorkspacesByBotId.value[botId]
  const currentCwd = current?.customCwd ?? null
  if (hasKnownCurrent && currentCwd === normalized) {
    await performSaveBotWorkspace(botId, normalized)
    return
  }

  const reqSeq = ++workspaceSaveSeq
  const capturedEpoch = sessionStore.sessionEpoch
  const capturedTopicId = topic.topicId
  const capturedParentId = props.parentRoom.roomId
  savingBotCwd.value = true
  const stillCurrent = () =>
    isWorkspaceContextCurrent(reqSeq, () => workspaceSaveSeq, capturedEpoch, capturedTopicId, capturedParentId)

  let freshCurrent: TopicBotWorkspaceItemDto | undefined
  try {
    const items = await chatStore.loadTopicBotWorkspaces(capturedTopicId)
    if (!stillCurrent()) return
    const map: Record<string, TopicBotWorkspaceItemDto> = {}
    for (const item of items) {
      map[item.botId] = item
    }
    botWorkspacesByBotId.value = map
    botWorkspacesLoaded.value = true
    freshCurrent = map[botId]
  } catch (error) {
    if (!stillCurrent()) return
    botCwdError.value = formatTopicError(error)
    savingBotCwd.value = false
    return
  }

  const authoritativeCwd = freshCurrent?.customCwd ?? null
  const hasConversation = Boolean(freshCurrent?.hasConversation) || hasLocalBotConversation(capturedTopicId, botId)
  if (authoritativeCwd !== normalized && hasConversation) {
    savingBotCwd.value = false
    pendingCwdConfirm.value = { botId, nextCwd: normalized }
    return
  }

  await performSaveBotWorkspace(botId, normalized, {
    reqSeq,
    capturedEpoch,
    capturedTopicId,
    capturedParentId
  })
}

const closeCwdConfirmDialog = () => {
  if (savingBotCwd.value) return
  pendingCwdConfirm.value = null
}

const confirmSaveBotWorkspace = async () => {
  const pending = pendingCwdConfirm.value
  if (!pending || savingBotCwd.value) return
  pendingCwdConfirm.value = null
  await performSaveBotWorkspace(pending.botId, pending.nextCwd)
}

// === 主群偏好与主群成员确认 ===

const togglePin = async () => {
  handleFeedback(null)
  try {
    await chatStore.updateRoomPreferences(props.parentRoom.roomId, { pinned: !props.parentRoom.pinned })
  } catch (error) {
    handleFeedback({ message: formatRoomSettingsError(error), kind: 'error' })
  }
}

const toggleMute = async () => {
  handleFeedback(null)
  try {
    await chatStore.updateRoomPreferences(props.parentRoom.roomId, { muted: !props.parentRoom.muted })
  } catch (error) {
    handleFeedback({ message: formatRoomSettingsError(error), kind: 'error' })
  }
}

const requestGroupRemoveMember = (member: RoomMemberDto) => {
  handleFeedback(null)
  groupConfirmError.value = null
  pendingGroupConfirm.value = {
    kind: 'remove-member',
    targetUserId: member.userId,
    targetName: resolveRoomDisplayName(member.nicknameInRoom, member.user.displayName)
  }
}

const requestGroupTransferOwner = (member: RoomMemberDto) => {
  handleFeedback(null)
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
  handleFeedback(null)
  groupConfirmError.value = null
  groupConfirmBusy.value = true
  try {
    if (action.kind === 'remove-member') {
      await chatStore.removeMember(props.parentRoom.roomId, action.targetUserId)
      pendingGroupConfirm.value = null
      handleFeedback({ message: '已移出该成员', kind: 'info' })
    } else {
      await chatStore.transferGroupOwner(props.parentRoom.roomId, action.targetUserId)
      pendingGroupConfirm.value = null
      handleFeedback({ message: `已将群主转让给「${action.targetName}」`, kind: 'info' })
    }
  } catch (error) {
    const errMsg = formatRoomSettingsError(error)
    groupConfirmError.value = errMsg
    handleFeedback({ message: errMsg, kind: 'error' })
  } finally {
    groupConfirmBusy.value = false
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
  () => pendingCwdConfirm.value !== null,
  () => {
    if (savingBotCwd.value) return false
    closeCwdConfirmDialog()
  }
)

useMobileBackEntry(
  () => pendingGroupConfirm.value !== null,
  () => {
    if (groupConfirmBusy.value) return false
    closeGroupConfirm()
  }
)

// === 监听父房 / 账号 / 当前话题变化 ===

const resetTopicDialogStates = () => {
  closeDesktopMenu()
  mobileActionTopic.value = null
  createModalOpen.value = false
  renamingTopic.value = null
  renameInput.value = ''
  renameBusy.value = false
  renameError.value = null
  pendingTopicAction.value = null
  topicConfirmBusy.value = false
  topicConfirmError.value = null
  pendingCwdConfirm.value = null
  pendingGroupConfirm.value = null
  groupConfirmBusy.value = false
  groupConfirmError.value = null
  showAddMemberPicker.value = false
  expandedGroupBotId.value = null
}

const resetBotWorkspaceState = () => {
  workspaceLoadSeq += 1
  workspaceSaveSeq += 1
  botWorkspacesByBotId.value = {}
  botWorkspacesLoaded.value = false
  botCwdDraft.value = ''
  botCwdError.value = null
  pendingCwdConfirm.value = null
  savingBotCwd.value = false
}

watch(
  [() => props.parentRoom.roomId, () => sessionStore.sessionEpoch, () => currentUserId.value],
  ([nextParentId]) => {
    activeGroupTab.value = 'topics'
    feedback.value = null
    resetTopicDialogStates()
    resetBotWorkspaceState()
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
  () =>
    [
      props.parentRoom.roomId,
      props.activeTopic?.topicId ?? null,
      props.activeTopic?.joined ?? false,
      ownedEnabledBotIds.value.join(','),
      sessionStore.sessionEpoch,
      currentUserId.value
    ] as const,
  () => {
    showAddMemberPicker.value = false
    expandedGroupBotId.value = null
    resetBotWorkspaceState()
    void loadBotWorkspacesForActiveTopic()
  },
  { immediate: true }
)

const handleGlobalKeydown = (event: KeyboardEvent) => {
  if (event.key !== 'Escape') return
  if (desktopContextMenu.value) {
    event.preventDefault()
    closeDesktopMenu()
  } else if (renamingTopic.value && !renameBusy.value) {
    event.preventDefault()
    closeRenameDialog()
  } else if (pendingTopicAction.value && !topicConfirmBusy.value) {
    event.preventDefault()
    closeTopicConfirmDialog()
  } else if (pendingCwdConfirm.value && !savingBotCwd.value) {
    event.preventDefault()
    closeCwdConfirmDialog()
  } else if (pendingGroupConfirm.value && !groupConfirmBusy.value) {
    event.preventDefault()
    closeGroupConfirm()
  }
}

onMounted(() => {
  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', handleGlobalKeydown)
    window.addEventListener('click', closeDesktopMenu)
  }
})

onBeforeUnmount(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', handleGlobalKeydown)
    window.removeEventListener('click', closeDesktopMenu)
  }
})
</script>
