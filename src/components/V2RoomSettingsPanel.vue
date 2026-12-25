<template>
  <aside
    class="v2-scroll w-320px box-border max-w-full h-full overflow-y-auto bg-v2-canvas border-l border-solid border-v2-border flex flex-col shrink-0"
    data-testid="v2-room-settings-panel">
    <!-- 顶部标题栏（56px，与主画布顶栏对齐） -->
    <header
      class="h-56px shrink-0 px-16px border-b border-solid border-v2-border flex items-center justify-between bg-v2-canvas sticky top-0 z-10">
      <h3 class="text-15px font-600 m-0 text-v2-ink">
        {{ room.roomType === 'GROUP' ? '群聊设置' : '私聊设置' }}
      </h3>
      <button
        type="button"
        class="w-30px h-30px rounded-8px border-0 bg-transparent text-v2-muted hover:bg-v2-sidebar hover:text-v2-ink flex items-center justify-center cursor-pointer transition-colors"
        data-testid="v2-settings-close"
        aria-label="关闭会话设置"
        title="关闭"
        @click="$emit('close')">
        <X :size="16" />
      </button>
    </header>

    <div class="p-16px flex flex-col gap-16px flex-1">
      <div
        v-if="feedback"
        class="px-10px py-8px rounded-8px text-12px border border-solid"
        :class="
          feedbackKind === 'error'
            ? 'bg-#fef2f2 text-v2-danger border-#fecaca'
            : 'bg-v2-ai-bg text-v2-ai-ink border-v2-ai-border'
        "
        data-testid="v2-settings-feedback">
        {{ feedback }}
      </div>

      <!-- 群聊专属头部与群资料 -->
      <template v-if="room.roomType === 'GROUP'">
        <div class="flex flex-col gap-10px pb-14px border-b border-solid border-v2-border">
          <div class="flex items-center gap-12px">
            <div
              class="w-42px h-42px rounded-10px bg-v2-active text-v2-accent border border-solid border-v2-ai-border flex items-center justify-center overflow-hidden text-16px font-600 shrink-0">
              <img
                v-if="room.displayAvatarUrl"
                :src="room.displayAvatarUrl"
                :alt="room.displayName"
                class="w-full h-full object-cover" />
              <Hash v-else :size="20" />
            </div>
            <div class="min-w-0 flex-1">
              <div class="text-15px font-600 text-v2-ink truncate"># {{ room.displayName }}</div>
              <div class="flex items-center gap-6px mt-4px">
                <code
                  class="px-6px py-2px rounded-6px bg-v2-sidebar border border-solid border-v2-border font-v2-mono text-11px text-v2-muted truncate">
                  {{ room.roomId }}
                </code>
                <button
                  type="button"
                  class="w-24px h-24px rounded-6px border border-solid border-v2-border bg-v2-canvas text-v2-muted hover:text-v2-accent flex items-center justify-center cursor-pointer shrink-0"
                  aria-label="复制群聊 ID"
                  title="复制群聊 ID"
                  @click="copyMemberAccountId(room.roomId)">
                  <Copy :size="12" />
                </button>
              </div>
            </div>
          </div>

          <!-- 群主/管理员群资料与全员禁言管控 -->
          <template v-if="perms.canEditGroupInfo || perms.canToggleAllMuted">
            <div v-if="perms.canEditGroupInfo" class="flex gap-6px">
              <input
                v-model="groupNameInput"
                type="text"
                maxlength="64"
                class="v2-search-input flex-1 min-w-0 rounded-8px border border-solid border-v2-border bg-v2-canvas px-10px py-6px text-12px text-v2-ink outline-none"
                placeholder="修改群名称"
                data-testid="v2-group-name-input"
                aria-label="群名称" />
              <button
                type="button"
                class="px-10px py-6px rounded-8px bg-v2-accent hover:bg-v2-accent-hover text-white border-0 text-12px font-500 cursor-pointer shrink-0 transition-colors"
                data-testid="v2-group-name-save"
                aria-label="保存群名称"
                @click="saveGroupName">
                改名
              </button>
            </div>
            <div v-if="perms.canEditGroupInfo" class="flex flex-wrap gap-6px">
              <button
                type="button"
                class="inline-flex items-center gap-4px px-9px py-5px rounded-8px border border-solid border-v2-border bg-v2-canvas text-11px text-v2-ink hover:border-v2-accent cursor-pointer disabled:opacity-50 transition-colors"
                data-testid="v2-group-avatar-upload"
                aria-label="上传群头像"
                :disabled="avatarBusy"
                @click="uploadGroupAvatar">
                <Upload :size="12" />
                <span>{{ avatarBusy ? '上传中...' : '上传群头像 (≤2 MiB)' }}</span>
              </button>
              <button
                type="button"
                class="px-9px py-5px rounded-8px border border-solid border-v2-border bg-v2-canvas text-11px text-v2-muted hover:text-v2-ink cursor-pointer transition-colors"
                data-testid="v2-group-avatar-clear"
                aria-label="清除群头像"
                @click="clearGroupAvatar">
                清除头像
              </button>
            </div>
            <div
              v-if="perms.canToggleAllMuted"
              class="mt-4px p-10px rounded-8px bg-v2-sidebar border border-solid border-v2-border flex flex-col gap-6px"
              data-testid="v2-group-management-section">
              <div class="flex items-center justify-between gap-8px text-12px font-600 text-v2-ink">
                <span class="flex items-center gap-6px">
                  <VolumeX :size="14" class="text-v2-warn" />
                  <span>全员禁言</span>
                </span>
                <button
                  type="button"
                  class="px-10px py-4px rounded-full border border-solid text-11px font-500 cursor-pointer disabled:opacity-50 transition-colors"
                  :class="
                    room.allMuted
                      ? 'border-v2-warn-border bg-v2-warn-bg text-v2-warn'
                      : 'border-v2-border bg-v2-canvas text-v2-muted hover:text-v2-ink'
                  "
                  data-testid="v2-group-all-muted-toggle"
                  aria-label="切换全员禁言"
                  :disabled="togglingAllMuted"
                  @click="toggleAllMuted">
                  {{ room.allMuted ? '已开启' : '未开启' }}
                </button>
              </div>
              <p class="text-11px text-v2-muted m-0 leading-normal">
                开启后仅群主和管理员可发言或上传文件；此为群级发言管控，区别于底部个人「消息免打扰」。
              </p>
            </div>
          </template>
        </div>

        <!-- 群内 AI 助手与快捷拉人 -->
        <div class="flex flex-col gap-10px">
          <div class="text-12px font-600 text-v2-muted">群内 AI 助手与成员邀请</div>

          <div
            v-for="botMember in groupBotMembers"
            :key="botMember.userId"
            class="flex items-center gap-10px p-10px rounded-10px bg-v2-ai-bg border border-solid border-v2-ai-border">
            <div
              class="w-34px h-34px rounded-8px bg-v2-canvas border border-solid border-v2-ai-border text-v2-accent flex items-center justify-center shrink-0">
              <Bot :size="17" />
            </div>
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-6px">
                <span class="text-13px font-600 text-v2-ink truncate">
                  {{ resolveRoomDisplayName(botMember.nicknameInRoom, botMember.user.displayName) }}
                </span>
                <span
                  class="px-5px py-1px rounded-4px bg-v2-active text-v2-ai-ink font-v2-mono text-10px font-600 leading-none">
                  Bot
                </span>
              </div>
              <div class="text-11px text-v2-muted mt-2px truncate">已接入 · 支持 @ 触发回复</div>
            </div>
          </div>

          <div class="flex gap-6px">
            <input
              v-model="inviteUserIdInput"
              type="text"
              class="v2-search-input flex-1 min-w-0 rounded-8px border border-solid border-v2-border bg-v2-canvas px-10px py-6px text-12px text-v2-ink outline-none"
              :placeholder="effectiveBotMode === 'ALL' ? '输入目标账号 ID（真人或 Bot）' : '输入目标真人账号 ID'"
              data-testid="v2-group-invite-input"
              aria-label="输入被邀请账号 ID" />
            <button
              type="button"
              class="inline-flex items-center gap-4px px-10px py-6px rounded-8px bg-v2-accent hover:bg-v2-accent-hover text-white border-0 text-12px font-500 cursor-pointer shrink-0 transition-colors"
              data-testid="v2-group-invite-submit"
              aria-label="发送入群邀请"
              @click="submitInvite(inviteUserIdInput)">
              <UserPlus :size="13" />
              <span>邀请</span>
            </button>
          </div>

          <div v-if="quickInviteCandidates.length > 0" class="flex flex-wrap gap-6px">
            <button
              v-for="candidate in quickInviteCandidates"
              :key="candidate.id"
              type="button"
              class="px-8px py-4px rounded-8px border border-solid text-11px cursor-pointer inline-flex items-center gap-5px transition-colors"
              :class="
                candidate.isBot
                  ? 'border-v2-ai-border bg-v2-ai-bg text-v2-ai-ink hover:border-v2-accent'
                  : 'border-v2-border bg-v2-sidebar text-v2-ink hover:border-v2-accent'
              "
              :data-testid="`v2-group-quick-invite-${candidate.id}`"
              @click="submitInvite(candidate.id)">
              <Plus :size="12" />
              <span>{{ candidate.label }}</span>
              <span
                v-if="candidate.isBot"
                class="px-4px py-1px rounded-4px bg-v2-active text-v2-ai-ink font-v2-mono text-9px font-600 leading-none">
                Bot
              </span>
            </button>
          </div>
        </div>

        <!-- 我的群昵称 -->
        <div class="flex flex-col gap-6px pt-12px border-t border-solid border-v2-border">
          <label class="text-12px font-600 text-v2-muted">我的群昵称</label>
          <div class="flex gap-6px">
            <input
              v-model="myNicknameInput"
              type="text"
              maxlength="64"
              class="v2-search-input flex-1 min-w-0 rounded-8px border border-solid border-v2-border bg-v2-canvas px-10px py-6px text-12px text-v2-ink outline-none"
              placeholder="留空保存即回退个人昵称"
              data-testid="v2-group-my-nickname-input"
              aria-label="我在本群的昵称"
              @input="myNicknameDirty = true" />
            <button
              type="button"
              class="px-10px py-6px rounded-8px border border-solid border-v2-border bg-v2-canvas text-v2-ink hover:border-v2-accent text-12px cursor-pointer shrink-0 disabled:opacity-50 transition-colors"
              data-testid="v2-group-my-nickname-save"
              aria-label="保存群昵称"
              :disabled="savingNickname"
              @click="saveMyNickname">
              保存
            </button>
          </div>
        </div>

        <!-- 群成员列表 -->
        <div class="flex flex-col gap-10px pt-12px border-t border-solid border-v2-border">
          <div class="flex items-center justify-between">
            <span class="text-12px font-600 text-v2-muted">群成员 ({{ members.length }})</span>
            <button
              type="button"
              class="inline-flex items-center gap-4px px-7px py-3px rounded-6px border border-solid border-v2-border bg-v2-canvas text-11px text-v2-muted hover:text-v2-ink cursor-pointer disabled:opacity-50"
              data-testid="v2-group-members-refresh"
              aria-label="刷新群成员"
              :disabled="loadingMembers"
              @click="refreshMembers">
              <RefreshCw :size="11" />
              <span>刷新</span>
            </button>
          </div>

          <ul class="m-0 p-0 list-none flex flex-col gap-8px" data-testid="v2-group-members-list">
            <li
              v-for="member in sortedMembers"
              :key="member.userId"
              class="flex items-start gap-10px p-8px rounded-8px bg-v2-sidebar/70 border border-solid border-v2-border/70"
              :data-testid="`v2-group-member-${member.userId}`">
              <div
                class="w-30px h-30px rounded-8px flex items-center justify-center shrink-0 text-12px font-600 overflow-hidden mt-1px"
                :class="
                  isBotAccount(member.user)
                    ? 'bg-v2-ai-bg text-v2-accent border border-solid border-v2-ai-border'
                    : member.userId === currentUserId
                      ? 'bg-v2-active text-v2-ai-ink'
                      : 'bg-v2-rail text-v2-ink'
                ">
                <Bot v-if="isBotAccount(member.user)" :size="15" />
                <span v-else>
                  {{ resolveRoomDisplayName(member.nicknameInRoom, member.user.displayName).slice(0, 1).toUpperCase() }}
                </span>
              </div>

              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-5px flex-wrap">
                  <span class="text-13px font-600 text-v2-ink truncate">
                    {{ resolveRoomDisplayName(member.nicknameInRoom, member.user.displayName) }}
                  </span>
                  <span
                    v-if="member.role === 'OWNER'"
                    class="px-5px py-1px rounded-4px bg-v2-active text-v2-ai-ink text-10px font-500">
                    群主
                  </span>
                  <span
                    v-else-if="member.role === 'ADMIN'"
                    class="px-5px py-1px rounded-4px bg-v2-ai-bg text-v2-ai-ink border border-solid border-v2-ai-border text-10px font-500"
                    :data-testid="`v2-member-role-admin-${member.userId}`">
                    管理员
                  </span>
                  <span
                    v-if="isBotAccount(member.user)"
                    class="px-5px py-1px rounded-4px bg-v2-active text-v2-ai-ink font-v2-mono text-10px font-600"
                    :data-testid="`v2-group-member-bot-badge-${member.userId}`">
                    Bot
                  </span>
                  <span
                    v-else-if="member.userId === currentUserId"
                    class="px-5px py-1px rounded-4px bg-v2-rail text-v2-muted text-10px">
                    我
                  </span>
                  <span
                    v-if="isMemberMuted(member)"
                    class="px-5px py-1px rounded-4px bg-v2-warn-bg text-v2-warn border border-solid border-v2-warn-border text-10px font-500"
                    :data-testid="`v2-member-muted-badge-${member.userId}`">
                    {{ formatMemberMutedBadge(member) }}
                  </span>
                </div>

                <div
                  v-if="!isBotAccount(member.user) || member.nicknameInRoom"
                  class="text-11px text-v2-muted truncate mt-1px">
                  <template v-if="!isBotAccount(member.user)">@{{ member.user.username }}</template>
                  <span v-if="member.nicknameInRoom">
                    {{
                      isBotAccount(member.user)
                        ? `原名 ${member.user.displayName}`
                        : ` · 原名 ${member.user.displayName}`
                    }}
                  </span>
                </div>

                <div
                  v-if="member.user.description?.trim()"
                  class="text-11px text-v2-muted mt-2px break-words"
                  :data-testid="`v2-group-member-desc-${member.userId}`">
                  {{ member.user.description.trim() }}
                </div>

                <div class="flex items-center gap-4px flex-wrap mt-4px">
                  <code
                    class="font-v2-mono text-10px text-v2-muted break-all select-all"
                    :data-testid="`v2-group-member-account-id-${member.userId}`">
                    {{ member.userId }}
                  </code>
                  <button
                    type="button"
                    class="inline-flex items-center gap-3px px-5px py-1px rounded-4px border border-solid border-v2-border bg-v2-canvas text-10px text-v2-muted hover:text-v2-accent cursor-pointer shrink-0"
                    :data-testid="`v2-group-member-copy-id-${member.userId}`"
                    aria-label="复制群成员账号 ID"
                    @click="copyMemberAccountId(member.userId)">
                    <Copy :size="10" />
                    <span>复制</span>
                  </button>
                </div>

                <div v-if="hasAnyMemberAction(member)" class="flex flex-wrap items-center gap-6px mt-6px">
                  <button
                    v-if="memberPermsById[member.userId]?.canSetAdmin"
                    type="button"
                    class="px-7px py-2px rounded-6px border border-solid border-v2-border bg-v2-canvas text-10px text-v2-ink hover:border-v2-accent cursor-pointer"
                    :data-testid="`v2-group-set-admin-${member.userId}`"
                    aria-label="设为管理员"
                    @click="handleSetAdmin(member.userId)">
                    设为管理员
                  </button>
                  <button
                    v-if="memberPermsById[member.userId]?.canRemoveAdmin"
                    type="button"
                    class="px-7px py-2px rounded-6px border border-solid border-v2-border bg-v2-canvas text-10px text-v2-muted hover:text-v2-ink cursor-pointer"
                    :data-testid="`v2-group-remove-admin-${member.userId}`"
                    aria-label="取消管理员"
                    @click="handleRemoveAdmin(member.userId)">
                    取消管理员
                  </button>
                  <button
                    v-if="memberPermsById[member.userId]?.canTransferOwnerTo"
                    type="button"
                    class="px-7px py-2px rounded-6px border border-solid border-v2-ai-border bg-v2-ai-bg text-10px text-v2-ai-ink hover:border-v2-accent cursor-pointer"
                    :data-testid="`v2-group-transfer-owner-${member.userId}`"
                    aria-label="转让群主"
                    @click="requestTransferOwner(member)">
                    转让群主
                  </button>
                  <button
                    v-if="memberPermsById[member.userId]?.canMuteOrUnmute"
                    type="button"
                    class="px-7px py-2px rounded-6px border border-solid border-v2-warn-border bg-v2-warn-bg text-10px text-v2-warn cursor-pointer"
                    :data-testid="`v2-group-mute-trigger-${member.userId}`"
                    aria-label="禁言群成员"
                    @click="toggleMuteMenu(member.userId)">
                    禁言
                  </button>
                  <button
                    v-if="memberPermsById[member.userId]?.canMuteOrUnmute && isMemberMuted(member)"
                    type="button"
                    class="px-7px py-2px rounded-6px border border-solid border-v2-border bg-v2-canvas text-10px text-v2-ink hover:border-v2-accent cursor-pointer"
                    :data-testid="`v2-group-unmute-${member.userId}`"
                    aria-label="解除群成员禁言"
                    @click="handleUnmuteMember(member.userId)">
                    解禁
                  </button>
                  <button
                    v-if="memberPermsById[member.userId]?.canKick"
                    type="button"
                    class="px-7px py-2px rounded-6px border border-solid border-#fecaca bg-v2-canvas text-10px text-v2-danger hover:bg-#fef2f2 cursor-pointer"
                    :data-testid="`v2-group-remove-${member.userId}`"
                    aria-label="移出群成员"
                    @click="kickMember(member.userId)">
                    移出
                  </button>
                </div>

                <div
                  v-if="openMutePickerUserId === member.userId && memberPermsById[member.userId]?.canMuteOrUnmute"
                  class="flex flex-wrap items-center gap-4px mt-6px p-6px rounded-6px bg-v2-canvas border border-solid border-v2-warn-border"
                  :data-testid="`v2-group-mute-picker-${member.userId}`">
                  <span class="text-10px text-v2-muted mr-2px">禁言时长：</span>
                  <button
                    v-for="preset in GROUP_MUTE_DURATION_PRESETS"
                    :key="preset.key"
                    type="button"
                    class="px-6px py-2px rounded-4px border border-solid border-v2-warn-border bg-v2-warn-bg text-10px text-v2-warn hover:opacity-85 cursor-pointer"
                    :data-testid="`v2-group-mute-opt-${member.userId}-${preset.key}`"
                    @click="handleMuteMember(member.userId, preset.durationSeconds)">
                    {{ preset.label }}
                  </button>
                </div>
              </div>
            </li>
          </ul>

          <button
            v-if="membersNextCursor"
            type="button"
            class="self-center px-10px py-4px rounded-8px border border-solid border-v2-border bg-v2-canvas text-11px text-v2-accent hover:border-v2-accent cursor-pointer"
            data-testid="v2-group-members-load-more"
            aria-label="加载更多群成员"
            :disabled="loadingMembers"
            @click="loadMoreMembers">
            加载更多成员
          </button>
        </div>
      </template>

      <!-- 私聊专属设置：对方信息、单向备注与拉黑 -->
      <template v-else-if="room.roomType === 'DIRECT' && room.peerUserId">
        <div class="flex flex-col gap-12px pb-14px border-b border-solid border-v2-border">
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
              <div
                v-if="room.peerUser?.username && !isBotAccount(room.peerUser)"
                class="text-12px text-v2-muted mt-1px">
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
                  @click="copyMemberAccountId(room.peerUserId)">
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

      <!-- 底部会话偏好与退出操作 -->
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
              room.pinned
                ? 'border-v2-accent bg-v2-accent text-white'
                : 'border-v2-border bg-v2-sidebar text-v2-muted hover:text-v2-ink'
            "
            data-testid="v2-settings-pin-toggle"
            aria-label="切换置顶会话"
            @click="togglePin">
            {{ room.pinned ? '已置顶' : '未置顶' }}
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
              room.muted
                ? 'border-v2-accent bg-v2-accent text-white'
                : 'border-v2-border bg-v2-sidebar text-v2-muted hover:text-v2-ink'
            "
            data-testid="v2-settings-mute-toggle"
            aria-label="切换消息免打扰"
            @click="toggleMute">
            {{ room.muted ? '已免打扰' : '正常提醒' }}
          </button>
        </div>

        <p class="text-11px text-v2-muted m-0 leading-normal">免打扰仅抑制提醒提示，未读数与消息收发不受影响。</p>

        <div
          v-if="pendingConfirm"
          class="p-10px rounded-8px bg-#fef2f2 border border-solid border-#fecaca flex flex-col gap-8px"
          data-testid="v2-group-confirm-dialog">
          <div class="text-12px font-600 text-v2-danger">{{ pendingConfirmTitle }}</div>
          <p class="text-11px text-v2-ink m-0 leading-normal">{{ pendingConfirmMessage }}</p>
          <div class="flex items-center justify-end gap-6px">
            <button
              type="button"
              class="px-10px py-4px rounded-6px border border-solid border-v2-border bg-v2-canvas text-11px text-v2-muted hover:text-v2-ink cursor-pointer"
              data-testid="v2-group-confirm-cancel"
              :disabled="confirmBusy"
              @click="pendingConfirm = null">
              取消
            </button>
            <button
              type="button"
              class="px-10px py-4px rounded-6px border-0 bg-v2-danger text-white text-11px font-500 cursor-pointer disabled:opacity-50"
              data-testid="v2-group-confirm-ok"
              :disabled="confirmBusy"
              @click="executePendingConfirm">
              {{ confirmBusy ? '处理中...' : '确认' }}
            </button>
          </div>
        </div>

        <button
          v-if="room.roomType === 'GROUP' && perms.canLeaveGroup"
          type="button"
          class="mt-4px w-full inline-flex items-center justify-center gap-6px px-12px py-8px rounded-8px bg-v2-canvas hover:bg-#fef2f2 text-v2-danger border border-solid border-#fecaca text-13px font-500 cursor-pointer transition-colors"
          data-testid="v2-group-leave"
          aria-label="退出群聊"
          @click="requestLeaveGroup">
          <LogOut :size="14" />
          <span>退出该群聊</span>
        </button>

        <button
          v-else-if="room.roomType === 'GROUP' && perms.canDissolveGroup"
          type="button"
          class="mt-4px w-full inline-flex items-center justify-center gap-6px px-12px py-8px rounded-8px bg-v2-canvas hover:bg-#fef2f2 text-v2-danger border border-solid border-#fecaca text-13px font-500 cursor-pointer transition-colors"
          data-testid="v2-group-dissolve"
          aria-label="解散群聊"
          @click="requestDissolveGroup">
          <Trash2 :size="14" />
          <span>解散该群聊</span>
        </button>
      </div>
    </div>
  </aside>
</template>

<script setup lang="ts">
import {
  BellOff,
  Bot,
  Copy,
  Hash,
  LogOut,
  Pin,
  Plus,
  RefreshCw,
  Shield,
  ShieldOff,
  Trash2,
  Upload,
  UserPlus,
  VolumeX,
  X
} from 'lucide-vue-next'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { copyTextToClipboard } from '@/core/clipboard'
import { getV2CoreContext } from '@/core/context'
import {
  deriveGroupPermissions,
  deriveMemberManagePermissions,
  formatMuteUntilLabel,
  GROUP_MUTE_DURATION_PRESETS,
  isMemberCurrentlyMuted,
  isPermanentMuteUntil,
  type MemberManagePermissions,
  resolveMyGroupRole,
  sortGroupMembersForDisplay
} from '@/core/groupPermissions'
import { useV2BotStore } from '@/core/stores/bot'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2ContactsStore } from '@/core/stores/contacts'
import { useV2SessionStore } from '@/core/stores/session'
import {
  type BotMode,
  formatBotShareAuthError,
  formatGroupMuteOrPermissionError,
  isBotAccount,
  type RoomMemberDto,
  resolveRoomDisplayName,
  type V2RoomView
} from '@/core/types'
import { MAX_AVATAR_BYTES } from '@/platform/contracts/file'
import { V2HttpError } from '@/platform/contracts/http'

const props = defineProps<{
  room: V2RoomView
  botMode?: BotMode
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'left-room'): void
}>()

const sessionStore = useV2SessionStore()
const chatStore = useV2ChatStore()
const contactsStore = useV2ContactsStore()
const botStore = useV2BotStore()

interface QuickInviteCandidate {
  id: string
  label: string
  isBot: boolean
}

const effectiveBotMode = computed<BotMode>(() => props.botMode ?? chatStore.botMode)
const ownedBotIdSet = computed(() => new Set(botStore.ownedBotIds))

const feedback = ref<string | null>(null)
const feedbackKind = ref<'info' | 'error'>('info')
const directRemarkFeedback = ref<{ kind: 'success' | 'error'; message: string } | null>(null)
const groupNameInput = ref(props.room.name)
const inviteUserIdInput = ref('')
const directRemarkInput = ref(props.room.remark ?? '')
const avatarBusy = ref(false)
const myNicknameDirty = ref(false)
const savingNickname = ref(false)
let nicknameSaveSeq = 0
let isUnmounted = false

const currentUserId = computed(() => sessionStore.currentAccount?.id ?? '')
const members = computed(() => chatStore.membersByRoom[props.room.roomId] ?? [])
const myRole = computed(() => resolveMyGroupRole(props.room, currentUserId.value, members.value))
const perms = computed(() => deriveGroupPermissions(myRole.value))
const sortedMembers = computed(() => sortGroupMembersForDisplay(members.value))
const memberPermsById = computed<Record<string, MemberManagePermissions>>(() => {
  const map: Record<string, MemberManagePermissions> = {}
  for (const member of sortedMembers.value) {
    map[member.userId] = deriveMemberManagePermissions(myRole.value, currentUserId.value, member)
  }
  return map
})
const togglingAllMuted = ref(false)
const openMutePickerUserId = ref<string | null>(null)

type GroupConfirmAction =
  | { kind: 'transfer-owner'; targetUserId: string; targetName: string }
  | { kind: 'leave' }
  | { kind: 'dissolve' }

const pendingConfirm = ref<GroupConfirmAction | null>(null)
const confirmBusy = ref(false)

const pendingConfirmTitle = computed(() => {
  if (!pendingConfirm.value) return ''
  if (pendingConfirm.value.kind === 'transfer-owner') return '确认转让群主'
  if (pendingConfirm.value.kind === 'dissolve') return '确认解散群聊'
  return '确认退出群聊'
})

const pendingConfirmMessage = computed(() => {
  if (!pendingConfirm.value) return ''
  if (pendingConfirm.value.kind === 'transfer-owner') {
    return `确认将群主转让给「${pendingConfirm.value.targetName}」？转让后你将变为普通成员。`
  }
  if (pendingConfirm.value.kind === 'dissolve') {
    return `确认解散群聊「${props.room.displayName}」？解散后所有成员都将无法继续访问该群聊。`
  }
  return `确认退出群聊「${props.room.displayName}」？退出后将清空本地会话状态。`
})

const isMemberMuted = (member: RoomMemberDto): boolean => isMemberCurrentlyMuted(member.speakMutedUntil)

const formatMemberMutedBadge = (member: RoomMemberDto): string => {
  if (isPermanentMuteUntil(member.speakMutedUntil)) {
    return '禁言中 · 永久'
  }
  return `禁言中 · 至 ${formatMuteUntilLabel(member.speakMutedUntil ?? null, false)}`
}

const hasAnyMemberAction = (member: RoomMemberDto): boolean => {
  const mp = memberPermsById.value[member.userId]
  if (!mp) return false
  return mp.canSetAdmin || mp.canRemoveAdmin || mp.canTransferOwnerTo || mp.canMuteOrUnmute || mp.canKick
}

const groupBotMembers = computed(() => members.value.filter((member) => isBotAccount(member.user)))
const memberIdSet = computed(() => new Set(members.value.map((member) => member.userId)))

const quickInviteCandidates = computed<QuickInviteCandidate[]>(() => {
  const allowBot = effectiveBotMode.value === 'ALL'
  const seen = new Set<string>()
  const result: QuickInviteCandidate[] = []

  for (const contact of contactsStore.contacts) {
    const id = contact.user.id
    if (!id || seen.has(id) || memberIdSet.value.has(id)) continue
    const isBot = isBotAccount(contact.user) || ownedBotIdSet.value.has(id)
    if (!allowBot && isBot) continue
    seen.add(id)
    result.push({
      id,
      label: contact.remark || contact.user.displayName,
      isBot
    })
  }

  if (allowBot) {
    for (const bot of botStore.enabledBots) {
      const id = bot.botId
      if (!id || seen.has(id) || memberIdSet.value.has(id)) continue
      seen.add(id)
      result.push({
        id,
        label: bot.displayName,
        isBot: true
      })
    }
  }

  return result
})

const ensureOwnBotsLoaded = () => {
  if (
    props.room.roomType === 'GROUP' &&
    sessionStore.isAuthenticated &&
    !botStore.botsLoaded &&
    botStore.bots.length === 0 &&
    !botStore.loadingBots
  ) {
    void botStore.loadBots().catch(() => {})
  }
}

const serverMyNickname = computed(
  () => members.value.find((m) => m.userId === currentUserId.value)?.nicknameInRoom ?? ''
)
const myNicknameInput = ref(serverMyNickname.value)
const membersNextCursor = computed(() => chatStore.membersNextCursorByRoom[props.room.roomId] ?? null)
const loadingMembers = computed(() => Boolean(chatStore.loadingMembersByRoom[props.room.roomId]))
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
    nicknameSaveSeq += 1
    savingNickname.value = false
    myNicknameDirty.value = false
    myNicknameInput.value = serverMyNickname.value
    feedback.value = null
    feedbackKind.value = 'info'
    directRemarkFeedback.value = null
    groupNameInput.value = props.room.name
    directRemarkInput.value = props.room.remark ?? ''
    inviteUserIdInput.value = ''
    openMutePickerUserId.value = null
    pendingConfirm.value = null
    if (props.room.roomType === 'GROUP') {
      void chatStore.loadRoomMembers(props.room.roomId, { reset: true }).catch(() => {})
      ensureOwnBotsLoaded()
    }
  }
)

watch(
  () => props.room.name,
  (val) => {
    groupNameInput.value = val
  }
)

watch(
  () => props.room.remark,
  (val) => {
    directRemarkInput.value = val ?? ''
  }
)

watch(serverMyNickname, (nextVal) => {
  if (!myNicknameDirty.value && !savingNickname.value) {
    myNicknameInput.value = nextVal
  }
})

onMounted(() => {
  if (props.room.roomType === 'GROUP') {
    void chatStore.loadRoomMembers(props.room.roomId, { reset: true }).catch(() => {})
    ensureOwnBotsLoaded()
  }
})

onBeforeUnmount(() => {
  isUnmounted = true
})

const setFeedback = (msg: string, kind: 'info' | 'error' = 'info') => {
  feedbackKind.value = kind
  feedback.value = msg
}

const formatError = (error: unknown): string => {
  if (error instanceof V2HttpError) {
    if (error.code === 'GROUP_OWNER_CANNOT_LEAVE') return '群主无法退出或移出自己（409 GROUP_OWNER_CANNOT_LEAVE）'
    if (error.code === 'MEMBER_EPOCH_STALE') return '成员代次已过期，已自动刷新会话状态'
    if (error.code === 'MEMBER_NOT_FOUND') return '该用户不是群成员（404 MEMBER_NOT_FOUND）'
    if (error.code === 'ROOM_FORBIDDEN') return '无权访问该群聊或群聊已解散 (404 ROOM_FORBIDDEN)'
    if (error.code === 'INVALID_ARGUMENT') return `参数无效：${error.message || '请检查输入'} (400 INVALID_ARGUMENT)`
    const groupMuteErr = formatGroupMuteOrPermissionError(error.code)
    if (groupMuteErr) return groupMuteErr
    if (error.status === 403) {
      const authError = formatBotShareAuthError(error.code, error.message)
      if (authError) return authError
    }
    if (error.code === 'USER_BLOCKED') return '存在屏蔽关系，无法执行此操作（403 USER_BLOCKED）'
    return `${error.code}: ${error.message}`
  }
  return error instanceof Error ? error.message : String(error)
}

const togglePin = async () => {
  feedback.value = null
  try {
    await chatStore.updateRoomPreferences(props.room.roomId, { pinned: !props.room.pinned })
  } catch (error) {
    setFeedback(formatError(error), 'error')
  }
}

const toggleMute = async () => {
  feedback.value = null
  try {
    await chatStore.updateRoomPreferences(props.room.roomId, { muted: !props.room.muted })
  } catch (error) {
    setFeedback(formatError(error), 'error')
  }
}

const saveDirectRemark = async () => {
  if (!props.room.peerUserId) return
  feedback.value = null
  directRemarkFeedback.value = null
  try {
    await contactsStore.updateRemark(props.room.peerUserId, directRemarkInput.value)
    const msg = directRemarkInput.value.trim() ? '好友备注已更新' : '好友备注已清空'
    directRemarkFeedback.value = { kind: 'success', message: msg }
    setFeedback(msg, 'info')
  } catch (error) {
    const msg = formatError(error)
    directRemarkFeedback.value = { kind: 'error', message: msg }
    setFeedback(msg, 'error')
  }
}

const saveGroupName = async () => {
  feedback.value = null
  try {
    await chatStore.updateGroupInfo(props.room.roomId, { name: groupNameInput.value })
    setFeedback('群名称已更新', 'info')
  } catch (error) {
    setFeedback(formatError(error), 'error')
  }
}

const uploadGroupAvatar = async () => {
  if (avatarBusy.value) return
  feedback.value = null
  avatarBusy.value = true
  try {
    const ctx = getV2CoreContext()
    const files = await ctx.platform.file.pickFiles({
      accept: 'image',
      multiple: false,
      maxBytes: MAX_AVATAR_BYTES
    })
    if (files.length === 0) return
    await chatStore.updateGroupInfo(props.room.roomId, { avatarFile: files[0] })
    setFeedback('群头像已更新', 'info')
  } catch (error) {
    setFeedback(formatError(error), 'error')
  } finally {
    avatarBusy.value = false
  }
}

const clearGroupAvatar = async () => {
  feedback.value = null
  try {
    await chatStore.updateGroupInfo(props.room.roomId, { avatarUrl: null })
    setFeedback('群头像已清除', 'info')
  } catch (error) {
    setFeedback(formatError(error), 'error')
  }
}

const saveMyNickname = async () => {
  if (savingNickname.value) return
  feedback.value = null
  const targetRoomId = props.room.roomId
  const requestSeq = ++nicknameSaveSeq
  const draftValue = myNicknameInput.value
  savingNickname.value = true
  const isLatestForRoom = () => !isUnmounted && requestSeq === nicknameSaveSeq && props.room.roomId === targetRoomId
  try {
    const res = await chatStore.updateMyRoomNickname(targetRoomId, draftValue)
    if (isLatestForRoom()) {
      myNicknameDirty.value = false
      myNicknameInput.value = res.nicknameInRoom ?? ''
      setFeedback(res.nicknameInRoom ? '群昵称已更新' : '群昵称已清空，恢复个人昵称展示', 'info')
    }
  } catch (error) {
    if (isLatestForRoom()) {
      setFeedback(formatError(error), 'error')
    }
  } finally {
    if (isLatestForRoom()) {
      savingNickname.value = false
    }
  }
}

const submitInvite = async (rawUserId: string) => {
  const targetUserId = rawUserId.trim()
  if (!targetUserId) return
  feedback.value = null
  try {
    const res = await chatStore.inviteMember(props.room.roomId, targetUserId)
    inviteUserIdInput.value = ''
    if (res.status === 'JOINED') {
      setFeedback(`已直接拉入群聊（memberEpoch=${res.memberEpoch}）`, 'info')
    } else if (res.status === 'ALREADY_MEMBER') {
      setFeedback('对方已在群聊中', 'info')
    } else {
      const targetUser = contactsStore.usersById[targetUserId]
      const isTargetBot = isBotAccount(targetUser) || isBotAccount({ id: targetUserId })
      setFeedback(
        isTargetBot
          ? `入群邀请已发送，等待 Bot 主人审批（inviteId=${res.inviteId}）`
          : `入群邀请已发送（inviteId=${res.inviteId}）`,
        'info'
      )
    }
  } catch (error) {
    setFeedback(formatError(error), 'error')
  }
}

const refreshMembers = async () => {
  feedback.value = null
  try {
    await chatStore.loadRoomMembers(props.room.roomId, { reset: true })
  } catch (error) {
    setFeedback(formatError(error), 'error')
  }
}

const loadMoreMembers = async () => {
  if (!membersNextCursor.value) return
  feedback.value = null
  try {
    await chatStore.loadRoomMembers(props.room.roomId, { cursor: membersNextCursor.value })
  } catch (error) {
    setFeedback(formatError(error), 'error')
  }
}

const kickMember = async (userId: string) => {
  feedback.value = null
  try {
    await chatStore.removeMember(props.room.roomId, userId)
    setFeedback('已移出该成员', 'info')
  } catch (error) {
    setFeedback(formatError(error), 'error')
  }
}

const toggleBlockUser = async (userId: string) => {
  feedback.value = null
  const nextBlocked = !contactsStore.isUserBlocked(userId)
  try {
    await contactsStore.setBlocked(userId, nextBlocked)
    setFeedback(nextBlocked ? '已拉黑该用户' : '已取消拉黑', 'info')
  } catch (error) {
    setFeedback(formatError(error), 'error')
  }
}

const copyMemberAccountId = async (accountId: string) => {
  feedback.value = null
  const copied = await copyTextToClipboard(accountId)
  setFeedback(copied ? `账号 ID（${accountId}）已复制` : '复制失败，请手动选中复制', copied ? 'info' : 'error')
}

const toggleAllMuted = async () => {
  if (togglingAllMuted.value) return
  feedback.value = null
  togglingAllMuted.value = true
  try {
    const nextVal = !props.room.allMuted
    await chatStore.setGroupAllMuted(props.room.roomId, nextVal)
    setFeedback(nextVal ? '已开启全员禁言' : '已关闭全员禁言', 'info')
  } catch (error) {
    setFeedback(formatError(error), 'error')
  } finally {
    togglingAllMuted.value = false
  }
}

const handleSetAdmin = async (userId: string) => {
  feedback.value = null
  try {
    await chatStore.setGroupAdmin(props.room.roomId, userId)
    setFeedback('已设为管理员', 'info')
  } catch (error) {
    setFeedback(formatError(error), 'error')
  }
}

const handleRemoveAdmin = async (userId: string) => {
  feedback.value = null
  try {
    await chatStore.removeGroupAdmin(props.room.roomId, userId)
    setFeedback('已取消管理员', 'info')
  } catch (error) {
    setFeedback(formatError(error), 'error')
  }
}

const toggleMuteMenu = (userId: string) => {
  openMutePickerUserId.value = openMutePickerUserId.value === userId ? null : userId
}

const handleMuteMember = async (userId: string, durationSeconds: number | null) => {
  feedback.value = null
  try {
    await chatStore.muteGroupMember(props.room.roomId, userId, durationSeconds)
    openMutePickerUserId.value = null
    setFeedback(durationSeconds === null ? '已永久禁言该成员' : '已禁言该成员', 'info')
  } catch (error) {
    setFeedback(formatError(error), 'error')
  }
}

const handleUnmuteMember = async (userId: string) => {
  feedback.value = null
  try {
    await chatStore.unmuteGroupMember(props.room.roomId, userId)
    if (openMutePickerUserId.value === userId) {
      openMutePickerUserId.value = null
    }
    setFeedback('已解除该成员禁言', 'info')
  } catch (error) {
    setFeedback(formatError(error), 'error')
  }
}

const requestTransferOwner = (member: RoomMemberDto) => {
  feedback.value = null
  pendingConfirm.value = {
    kind: 'transfer-owner',
    targetUserId: member.userId,
    targetName: resolveRoomDisplayName(member.nicknameInRoom, member.user.displayName)
  }
}

const requestLeaveGroup = () => {
  feedback.value = null
  pendingConfirm.value = { kind: 'leave' }
}

const requestDissolveGroup = () => {
  feedback.value = null
  pendingConfirm.value = { kind: 'dissolve' }
}

const executePendingConfirm = async () => {
  const action = pendingConfirm.value
  if (!action || confirmBusy.value) return
  feedback.value = null
  confirmBusy.value = true
  try {
    if (action.kind === 'transfer-owner') {
      await chatStore.transferGroupOwner(props.room.roomId, action.targetUserId)
      pendingConfirm.value = null
      setFeedback(`已将群主转让给「${action.targetName}」`, 'info')
    } else if (action.kind === 'leave') {
      await chatStore.leaveGroup(props.room.roomId)
      pendingConfirm.value = null
      emit('left-room')
    } else {
      await chatStore.dissolveGroup(props.room.roomId)
      pendingConfirm.value = null
      emit('left-room')
    }
  } catch (error) {
    setFeedback(formatError(error), 'error')
  } finally {
    confirmBusy.value = false
  }
}
</script>
