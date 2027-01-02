<template>
  <section
    class="h-full min-h-0 flex box-border overflow-hidden"
    :class="desktopLayout ? 'flex-row bg-v2-canvas' : 'flex-col bg-v2-sidebar'"
    data-testid="v2-contacts-pane">
    <!-- 桌面端左侧通讯录目录（268px #F7F9FC） -->
    <aside
      v-if="desktopLayout"
      class="v2-scroll w-268px box-border shrink-0 h-full overflow-y-auto bg-v2-sidebar border-r border-solid border-v2-border p-12px flex flex-col gap-14px select-none">
      <div class="flex items-center justify-between gap-6px">
        <h2 class="text-15px font-600 m-0 text-v2-ink">联系人</h2>
        <button
          type="button"
          class="inline-flex items-center gap-4px px-8px py-4px rounded-8px border border-solid border-v2-border bg-v2-canvas text-11px text-v2-muted hover:text-v2-ink cursor-pointer"
          data-testid="v2-contacts-sidebar-refresh"
          aria-label="刷新联系人"
          @click="contactsStore.syncContacts()">
          <RefreshCw :size="12" />
          <span>刷新</span>
        </button>
      </div>

      <!-- D1：新的朋友（仅绑定待处理好友申请计数，0 时隐藏角标） -->
      <div
        class="flex items-center justify-between px-10px py-9px rounded-10px bg-v2-canvas border border-solid border-v2-border"
        data-testid="v2-contacts-new-friends-entry">
        <span class="inline-flex items-center gap-8px text-13px font-500 text-v2-ink">
          <UserPlus :size="16" class="text-v2-accent" />
          <span>新的朋友</span>
        </span>
        <span
          v-if="contactsStore.pendingContactRequestCount > 0"
          class="px-6px py-1px min-w-18px text-center rounded-full bg-v2-accent text-white font-v2-mono text-11px font-600"
          data-testid="v2-contacts-pending-badge">
          {{ contactsStore.pendingContactRequestCount }}
        </span>
      </div>

      <!-- 我的 AI 助手分组 -->
      <div v-if="botContacts.length > 0" class="flex flex-col gap-4px">
        <div class="px-6px text-11px font-600 text-v2-muted">我的 AI 助手 ({{ botContacts.length }})</div>
        <button
          v-for="contact in botContacts"
          :key="contact.user.id"
          type="button"
          class="w-full text-left flex items-center justify-between gap-8px px-8px py-7px rounded-8px border-0 cursor-pointer transition-colors"
          :class="
            selectedContactId === contact.user.id
              ? 'bg-v2-active text-v2-ai-ink font-600'
              : 'bg-transparent text-v2-ink hover:bg-v2-rail'
          "
          :data-testid="`v2-contacts-sidebar-item-${contact.user.id}`"
          @click="selectedContactId = contact.user.id">
          <span class="flex items-center gap-8px min-w-0">
            <span
              class="w-26px h-26px rounded-6px bg-v2-ai-bg border border-solid border-v2-ai-border text-v2-accent flex items-center justify-center shrink-0">
              <Bot :size="14" />
            </span>
            <span class="truncate text-13px">{{ contact.remark || contact.user.displayName }}</span>
          </span>
          <span class="px-5px py-1px rounded-4px bg-v2-active text-v2-ai-ink font-v2-mono text-10px font-600 shrink-0">
            Bot
          </span>
        </button>
      </div>

      <!-- 我的好友分组（列表行保持无简介省略） -->
      <div class="flex flex-col gap-4px">
        <div class="px-6px text-11px font-600 text-v2-muted">我的好友 ({{ humanContacts.length }})</div>
        <div v-if="humanContacts.length === 0" class="px-8px py-6px text-12px text-v2-muted">暂无真人好友</div>
        <button
          v-for="contact in humanContacts"
          :key="contact.user.id"
          type="button"
          class="w-full text-left flex items-center gap-8px px-8px py-7px rounded-8px border-0 cursor-pointer transition-colors"
          :class="
            selectedContactId === contact.user.id
              ? 'bg-v2-active text-v2-ai-ink font-600'
              : 'bg-transparent text-v2-ink hover:bg-v2-rail'
          "
          :data-testid="`v2-contacts-sidebar-item-${contact.user.id}`"
          @click="selectedContactId = contact.user.id">
          <span
            class="w-26px h-26px rounded-6px bg-v2-rail text-v2-ink flex items-center justify-center text-12px font-600 shrink-0">
            {{ (contact.remark || contact.user.displayName).slice(0, 1).toUpperCase() }}
          </span>
          <span class="truncate text-13px">{{ contact.remark || contact.user.displayName }}</span>
        </button>
      </div>

      <!-- 黑名单数量摘要 -->
      <div
        class="mt-auto pt-10px border-t border-solid border-v2-border flex items-center justify-between px-6px text-12px text-v2-muted">
        <span class="inline-flex items-center gap-6px">
          <Shield :size="13" />
          <span>黑名单</span>
        </span>
        <span class="font-v2-mono">{{ contactsStore.blockedUserIds.length }}</span>
      </div>
    </aside>

    <!-- 主内容滚动区（移动单列 / 桌面右侧宽画布） -->
    <div
      class="v2-scroll flex-1 min-w-0 h-full overflow-y-auto box-border flex flex-col gap-16px"
      :class="desktopLayout ? 'p-24px bg-v2-canvas' : 'p-12px bg-v2-sidebar'">
      <div :class="desktopLayout ? 'w-full max-w-820px mx-auto flex flex-col gap-16px' : 'flex flex-col gap-14px'">
        <div
          v-if="feedback"
          class="px-12px py-9px rounded-8px text-12px border border-solid flex items-center justify-between gap-8px"
          :class="
            feedbackKind === 'error'
              ? 'bg-#fef2f2 text-#b91c1c border-#fecaca'
              : 'bg-v2-ai-bg text-v2-ai-ink border-v2-ai-border'
          "
          :role="feedbackKind === 'error' ? 'alert' : 'status'"
          :aria-live="feedbackKind === 'error' ? 'assertive' : 'polite'"
          data-testid="v2-contacts-feedback">
          <span>{{ feedback }}</span>
          <button
            type="button"
            class="border-0 bg-transparent text-current opacity-70 hover:opacity-100 cursor-pointer p-0 flex items-center"
            aria-label="关闭提示"
            @click="clearFeedback">
            <X :size="13" />
          </button>
        </div>

        <!-- D2：桌面端选中联系人详情卡（展示简介，空值仅此处显示「暂无简介」，严禁回退 bot.persona） -->
        <section
          v-if="desktopLayout && selectedContact"
          class="border border-solid border-v2-ai-border rounded-12px bg-v2-canvas p-16px flex flex-col gap-12px"
          data-testid="v2-contact-detail-card">
          <div class="flex items-start justify-between gap-12px flex-wrap">
            <div class="flex items-start gap-12px min-w-0 flex-1">
              <div
                class="w-44px h-44px rounded-10px flex items-center justify-center shrink-0 text-16px font-600"
                :class="
                  isBotAccount(selectedContact.user)
                    ? 'bg-v2-ai-bg text-v2-accent border border-solid border-v2-ai-border'
                    : 'bg-v2-active text-v2-ai-ink'
                ">
                <Bot v-if="isBotAccount(selectedContact.user)" :size="20" />
                <span v-else>
                  {{ (selectedContact.remark || selectedContact.user.displayName).slice(0, 1).toUpperCase() }}
                </span>
              </div>
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-6px flex-wrap">
                  <span class="text-15px font-600 text-v2-ink truncate">
                    {{ selectedContact.remark || selectedContact.user.displayName }}
                  </span>
                  <span
                    v-if="isBotAccount(selectedContact.user)"
                    class="px-5px py-1px rounded-4px bg-v2-active text-v2-ai-ink font-v2-mono text-10px font-600 leading-none">
                    Bot
                  </span>
                </div>
                <div class="text-12px text-v2-muted truncate mt-2px">
                  <template v-if="isBotAccount(selectedContact.user)">{{ selectedContact.user.displayName }}</template>
                  <template v-else>
                    {{ selectedContact.user.displayName }} (@{{ selectedContact.user.username }})
                  </template>
                </div>
                <div class="flex items-center gap-6px flex-wrap mt-4px">
                  <code
                    class="px-6px py-2px rounded-6px bg-v2-sidebar border border-solid border-v2-border font-v2-mono text-11px text-v2-muted break-all select-all">
                    {{ selectedContact.user.id }}
                  </code>
                  <button
                    type="button"
                    class="inline-flex items-center gap-3px px-6px py-2px rounded-6px border border-solid border-v2-border bg-v2-canvas text-10px text-v2-muted hover:text-v2-accent cursor-pointer shrink-0"
                    aria-label="复制账号 ID"
                    @click="copyAccountId(selectedContact.user.id)">
                    <Copy :size="10" />
                    <span>复制 ID</span>
                  </button>
                </div>
              </div>
            </div>

            <div class="flex items-center gap-6px shrink-0">
              <button
                type="button"
                class="inline-flex items-center gap-5px px-12px py-6px rounded-8px bg-v2-accent hover:bg-v2-accent-hover text-white border-0 text-12px font-500 cursor-pointer transition-colors"
                aria-label="发起私聊"
                @click="$emit('start-direct', selectedContact.user.id)">
                <MessageSquare :size="13" />
                <span>发消息</span>
              </button>
            </div>
          </div>

          <div
            class="pt-10px border-t border-solid border-v2-border flex flex-col gap-4px"
            data-testid="v2-contact-detail-description">
            <span class="text-11px font-600 text-v2-muted">简介</span>
            <div
              v-if="selectedContact.user.description?.trim()"
              class="v2-scroll max-h-120px overflow-y-auto text-13px leading-relaxed text-v2-ink whitespace-pre-wrap break-words">
              {{ selectedContact.user.description.trim() }}
            </div>
            <div v-else class="text-12px text-v2-muted">暂无简介</div>
          </div>
        </section>

        <!-- 用户搜索与加好友 -->
        <div class="border border-solid border-v2-border rounded-12px bg-v2-canvas p-14px flex flex-col gap-10px">
          <div class="flex items-center gap-6px">
            <Search :size="15" class="text-v2-accent" />
            <h3 class="text-14px font-600 m-0 text-v2-ink">搜索用户并添加好友</h3>
          </div>
          <div class="flex gap-8px">
            <input
              v-model="searchQuery"
              type="text"
              class="v2-search-input flex-1 min-w-0 rounded-8px border border-solid border-v2-border bg-v2-canvas px-10px py-7px text-13px text-v2-ink placeholder:text-v2-muted outline-none"
              placeholder="输入账号 ID（u_ / bot_）、昵称或用户名"
              data-testid="v2-user-search-input"
              aria-label="搜索用户"
              @keydown.enter="runSearch" />
            <button
              type="button"
              class="px-14px py-7px rounded-8px bg-v2-accent hover:bg-v2-accent-hover text-white border-0 text-12px font-600 cursor-pointer shrink-0 disabled:opacity-50 transition-colors"
              data-testid="v2-user-search-submit"
              aria-label="执行搜索"
              :disabled="contactsStore.searchingUsers"
              @click="runSearch">
              搜索
            </button>
          </div>
          <input
            v-model="greeting"
            type="text"
            class="v2-search-input rounded-8px border border-solid border-v2-border bg-v2-sidebar px-10px py-6px text-12px text-v2-ink placeholder:text-v2-muted outline-none"
            placeholder="可选：好友验证附言"
            data-testid="v2-contact-request-greeting"
            aria-label="好友申请附言" />

          <ul
            v-if="contactsStore.searchResults.length > 0"
            class="m-0 p-0 list-none flex flex-col gap-8px pt-4px"
            data-testid="v2-user-search-results">
            <li
              v-for="user in contactsStore.searchResults"
              :key="user.id"
              class="flex items-center justify-between gap-10px p-10px rounded-10px bg-v2-sidebar border border-solid border-v2-border"
              :data-testid="`v2-search-result-${user.id}`">
              <div class="flex items-center gap-10px min-w-0 flex-1">
                <div
                  class="w-34px h-34px rounded-8px flex items-center justify-center shrink-0 text-13px font-600"
                  :class="
                    isBotAccount(user)
                      ? 'bg-v2-ai-bg text-v2-accent border border-solid border-v2-ai-border'
                      : 'bg-v2-active text-v2-ai-ink'
                  ">
                  <Bot v-if="isBotAccount(user)" :size="16" />
                  <span v-else>{{ (user.displayName || '?').slice(0, 1).toUpperCase() }}</span>
                </div>
                <div class="min-w-0 flex-1">
                  <div class="flex items-center gap-6px flex-wrap">
                    <span class="text-13px font-600 text-v2-ink truncate">{{ user.displayName }}</span>
                    <span
                      v-if="isBotAccount(user)"
                      class="px-5px py-1px rounded-4px bg-v2-active text-v2-ai-ink font-v2-mono text-10px font-600 leading-none"
                      :data-testid="`v2-search-bot-badge-${user.id}`">
                      Bot
                    </span>
                  </div>
                  <div v-if="!isBotAccount(user) && user.username" class="text-11px text-v2-muted truncate">
                    @{{ user.username }}
                  </div>
                  <div
                    v-if="user.description?.trim()"
                    class="text-12px text-v2-muted mt-2px break-words"
                    :data-testid="`v2-search-result-desc-${user.id}`">
                    {{ user.description.trim() }}
                  </div>
                  <div class="flex items-center gap-6px flex-wrap mt-2px">
                    <code
                      class="font-v2-mono text-11px text-v2-muted break-all select-all"
                      :data-testid="`v2-search-account-id-${user.id}`">
                      {{ user.id }}
                    </code>
                    <button
                      type="button"
                      class="inline-flex items-center gap-3px px-6px py-1px rounded-4px border border-solid border-v2-border bg-v2-canvas text-10px text-v2-muted hover:text-v2-accent cursor-pointer shrink-0"
                      :data-testid="`v2-search-copy-id-${user.id}`"
                      aria-label="复制账号 ID"
                      @click="copyAccountId(user.id)">
                      <Copy :size="10" />
                      <span>复制 ID</span>
                    </button>
                  </div>
                </div>
              </div>
              <button
                type="button"
                class="inline-flex items-center gap-4px px-12px py-6px rounded-8px bg-v2-accent hover:bg-v2-accent-hover text-white border-0 text-12px font-500 cursor-pointer shrink-0 transition-colors"
                :data-testid="`v2-send-request-${user.id}`"
                aria-label="发送好友申请"
                @click="sendRequest(user.id)">
                <UserPlus :size="13" />
                <span>加好友</span>
              </button>
            </li>
          </ul>
        </div>

        <!-- D1：待处理好友通知（严格仅消费 contactsStore.pendingContactRequests：CONTACT_REQUEST && PENDING） -->
        <div class="border border-solid border-v2-border rounded-12px bg-v2-canvas p-14px flex flex-col gap-10px">
          <div class="flex items-center justify-between gap-8px">
            <div class="flex items-center gap-8px">
              <h3 class="text-14px font-600 m-0 text-v2-ink">待处理好友通知</h3>
              <span
                v-if="contactsStore.pendingContactRequestCount > 0"
                class="px-6px py-1px rounded-full bg-v2-active text-v2-accent font-v2-mono text-11px font-600"
                data-testid="v2-contacts-pending-count">
                {{ contactsStore.pendingContactRequestCount }}
              </span>
            </div>
            <button
              type="button"
              class="inline-flex items-center gap-4px px-9px py-4px rounded-8px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-muted hover:text-v2-ink cursor-pointer disabled:opacity-50"
              data-testid="v2-notifications-refresh"
              aria-label="刷新待处理好友通知"
              :disabled="contactsStore.loadingPendingContactRequests"
              @click="contactsStore.refreshPendingContactRequests()">
              <RefreshCw :size="12" />
              <span>刷新</span>
            </button>
          </div>

          <div
            v-if="formattedPendingContactRequests.length === 0"
            class="py-12px px-8px flex items-center justify-between gap-10px flex-wrap text-12px text-v2-muted"
            data-testid="v2-contacts-pending-empty">
            <span class="inline-flex items-center gap-6px">
              <CheckCircle2 :size="15" class="text-v2-online shrink-0" />
              <span>暂无待处理的好友通知</span>
            </span>
            <button
              type="button"
              class="border-0 bg-transparent p-0 text-12px text-v2-accent hover:underline cursor-pointer"
              data-testid="v2-contacts-open-all-notifications"
              @click="$emit('open-notifications')">
              查看全部历史通知 →
            </button>
          </div>

          <ul v-else class="m-0 p-0 list-none flex flex-col gap-8px" data-testid="v2-notifications-list">
            <li
              v-for="entry in formattedPendingContactRequests"
              :key="entry.item.notificationId"
              class="p-10px rounded-10px border border-solid border-v2-ai-border bg-v2-ai-bg/60 flex items-center justify-between gap-10px flex-wrap"
              :data-testid="`v2-notification-${entry.item.notificationId}`">
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-8px text-13px flex-wrap">
                  <span
                    class="px-6px py-1px rounded-4px text-10px shrink-0"
                    :class="
                      entry.card.isBotApproval
                        ? 'bg-v2-active text-v2-ai-ink font-600'
                        : 'bg-v2-canvas border border-solid border-v2-border text-v2-muted'
                    "
                    :data-testid="`v2-notification-kind-${entry.item.notificationId}`">
                    {{ entry.card.kindLabel }}
                  </span>
                  <span
                    class="font-600 text-v2-ink truncate"
                    :data-testid="`v2-notification-title-${entry.item.notificationId}`">
                    {{ entry.card.title }}
                  </span>
                </div>
                <div
                  v-if="entry.card.greeting"
                  class="text-12px text-v2-ink/90 mt-3px break-words"
                  :data-testid="`v2-notification-greeting-${entry.item.notificationId}`">
                  附言：{{ entry.card.greeting }}
                </div>
              </div>
              <div class="flex flex-wrap items-center gap-6px shrink-0">
                <button
                  type="button"
                  class="px-10px py-5px rounded-8px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-muted hover:text-v2-danger hover:border-#fecaca cursor-pointer"
                  :data-testid="`v2-request-decline-${entry.item.subjectId}`"
                  aria-label="拒绝好友申请"
                  @click="decide(entry.item.subjectId, 'decline')">
                  {{ entry.card.declineLabel }}
                </button>
                <button
                  type="button"
                  class="px-12px py-5px rounded-8px bg-v2-accent hover:bg-v2-accent-hover text-white border-0 text-12px font-500 cursor-pointer"
                  :data-testid="`v2-request-accept-${entry.item.subjectId}`"
                  aria-label="同意好友申请"
                  @click="decide(entry.item.subjectId, 'accept')">
                  {{ entry.card.acceptLabel }}
                </button>
              </div>
            </li>
          </ul>
        </div>

        <!-- 联系人列表（列表行与移动端平铺卡保持无简介时省略） -->
        <div class="border border-solid border-v2-border rounded-12px bg-v2-canvas p-14px flex flex-col gap-10px">
          <div class="flex items-center justify-between gap-8px">
            <h3 class="text-14px font-600 m-0 text-v2-ink">好友列表（{{ contactsStore.contacts.length }}）</h3>
            <button
              type="button"
              class="inline-flex items-center gap-4px px-9px py-4px rounded-8px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-muted hover:text-v2-ink cursor-pointer"
              data-testid="v2-contacts-refresh"
              aria-label="刷新好友列表"
              @click="contactsStore.syncContacts()">
              <RefreshCw :size="12" />
              <span>刷新</span>
            </button>
          </div>

          <div v-if="contactsStore.contacts.length === 0" class="text-12px text-v2-muted">暂无好友</div>
          <ul v-else class="m-0 p-0 list-none flex flex-col gap-10px" data-testid="v2-contacts-list">
            <li
              v-for="contact in orderedContacts"
              :key="contact.user.id"
              class="p-12px rounded-10px border border-solid flex flex-col gap-10px transition-colors"
              :class="
                desktopLayout && selectedContactId === contact.user.id
                  ? 'border-v2-accent bg-v2-ai-bg/35'
                  : 'border-v2-border bg-v2-canvas'
              "
              :data-testid="`v2-contact-${contact.user.id}`"
              @click="desktopLayout && (selectedContactId = contact.user.id)">
              <div class="flex items-start justify-between gap-10px flex-wrap">
                <div class="flex items-start gap-10px min-w-0 flex-1">
                  <div
                    class="w-38px h-38px rounded-8px flex items-center justify-center shrink-0 text-14px font-600"
                    :class="
                      isBotAccount(contact.user)
                        ? 'bg-v2-ai-bg text-v2-accent border border-solid border-v2-ai-border'
                        : 'bg-v2-active text-v2-ai-ink'
                    ">
                    <Bot v-if="isBotAccount(contact.user)" :size="18" />
                    <span v-else>{{ (contact.remark || contact.user.displayName).slice(0, 1).toUpperCase() }}</span>
                  </div>
                  <div class="min-w-0 flex-1">
                    <div class="flex items-center gap-6px flex-wrap">
                      <span class="text-14px font-600 text-v2-ink truncate">
                        {{ contact.remark || contact.user.displayName }}
                      </span>
                      <span
                        v-if="isBotAccount(contact.user)"
                        class="px-5px py-1px rounded-4px bg-v2-active text-v2-ai-ink font-v2-mono text-10px font-600 leading-none"
                        :data-testid="`v2-contact-bot-badge-${contact.user.id}`">
                        Bot
                      </span>
                    </div>
                    <div class="text-12px text-v2-muted truncate mt-1px">
                      <template v-if="isBotAccount(contact.user)">{{ contact.user.displayName }}</template>
                      <template v-else>{{ contact.user.displayName }} (@{{ contact.user.username }})</template>
                    </div>
                    <div
                      v-if="contact.user.description?.trim()"
                      class="text-12px text-v2-muted mt-3px break-words"
                      :data-testid="`v2-contact-desc-${contact.user.id}`">
                      {{ contact.user.description.trim() }}
                    </div>
                    <div class="flex items-center gap-6px flex-wrap mt-4px">
                      <code
                        class="px-6px py-2px rounded-6px bg-v2-sidebar border border-solid border-v2-border font-v2-mono text-11px text-v2-muted break-all select-all"
                        :data-testid="`v2-contact-account-id-${contact.user.id}`">
                        {{ contact.user.id }}
                      </code>
                      <button
                        type="button"
                        class="inline-flex items-center gap-3px px-6px py-2px rounded-6px border border-solid border-v2-border bg-v2-canvas text-10px text-v2-muted hover:text-v2-accent cursor-pointer shrink-0"
                        :data-testid="`v2-contact-copy-id-${contact.user.id}`"
                        aria-label="复制账号 ID"
                        @click.stop="copyAccountId(contact.user.id)">
                        <Copy :size="10" />
                        <span>复制 ID</span>
                      </button>
                    </div>
                  </div>
                </div>

                <div class="flex items-center gap-6px shrink-0">
                  <button
                    type="button"
                    class="inline-flex items-center gap-5px px-12px py-6px rounded-8px bg-v2-accent hover:bg-v2-accent-hover text-white border-0 text-12px font-500 cursor-pointer transition-colors"
                    :data-testid="`v2-contact-chat-${contact.user.id}`"
                    aria-label="发起私聊"
                    @click.stop="$emit('start-direct', contact.user.id)">
                    <MessageSquare :size="13" />
                    <span>发消息</span>
                  </button>
                  <button
                    type="button"
                    class="px-10px py-6px rounded-8px border border-solid border-#fecaca bg-v2-canvas hover:bg-#fef2f2 text-v2-danger text-12px cursor-pointer transition-colors"
                    :data-testid="`v2-contact-delete-${contact.user.id}`"
                    aria-label="删除好友"
                    @click.stop="removeContact(contact.user.id)">
                    删除
                  </button>
                </div>
              </div>

              <!-- 备注编辑与红绿行内反馈 -->
              <div class="flex items-center gap-8px" @click.stop>
                <input
                  :value="remarkDrafts[contact.user.id] ?? contact.remark ?? ''"
                  type="text"
                  maxlength="64"
                  class="v2-search-input flex-1 min-w-0 rounded-8px border border-solid border-v2-border bg-v2-canvas px-10px py-5px text-12px text-v2-ink outline-none"
                  placeholder="单向好友备注（留空保存即清空）"
                  :data-testid="`v2-contact-remark-input-${contact.user.id}`"
                  aria-label="编辑好友备注"
                  :disabled="Boolean(savingRemarkByUserId[contact.user.id])"
                  @input="onRemarkInput(contact.user.id, ($event.target as HTMLInputElement).value)" />
                <button
                  type="button"
                  class="px-10px py-5px rounded-8px border border-solid border-v2-border bg-v2-canvas text-v2-ink hover:border-v2-accent text-11px cursor-pointer shrink-0 disabled:opacity-60 disabled:cursor-not-allowed"
                  :data-testid="`v2-contact-remark-save-${contact.user.id}`"
                  aria-label="保存好友备注"
                  :disabled="Boolean(savingRemarkByUserId[contact.user.id])"
                  @click="saveRemark(contact.user.id)">
                  {{ savingRemarkByUserId[contact.user.id] ? '保存中...' : '保存备注' }}
                </button>
              </div>
              <div
                v-if="remarkFeedbackByUserId[contact.user.id]"
                class="px-9px py-5px rounded-6px text-11px border border-solid"
                :class="
                  remarkFeedbackByUserId[contact.user.id].kind === 'error'
                    ? 'bg-#fef2f2 text-#b91c1c border-#fecaca'
                    : 'bg-#f0fdf4 text-#15803d border-#bbf7d0'
                "
                :data-testid="`v2-contact-remark-feedback-${contact.user.id}`"
                :data-status="remarkFeedbackByUserId[contact.user.id].kind">
                {{ remarkFeedbackByUserId[contact.user.id].message }}
              </div>

              <!-- 好友详情直连私聊房间偏好与拉黑映射 -->
              <div class="flex flex-wrap items-center gap-6px" @click.stop>
                <template v-if="findDirectRoom(contact.user.id)">
                  <button
                    type="button"
                    class="px-8px py-3px rounded-6px border border-solid border-v2-border bg-v2-sidebar text-11px text-v2-muted hover:text-v2-ink cursor-pointer"
                    :data-testid="`v2-contact-direct-pin-${contact.user.id}`"
                    @click="toggleDirectPin(contact.user.id)">
                    {{ findDirectRoom(contact.user.id)?.pinned ? '取消置顶私聊' : '置顶私聊' }}
                  </button>
                  <button
                    type="button"
                    class="px-8px py-3px rounded-6px border border-solid border-v2-border bg-v2-sidebar text-11px text-v2-muted hover:text-v2-ink cursor-pointer"
                    :data-testid="`v2-contact-direct-mute-${contact.user.id}`"
                    @click="toggleDirectMute(contact.user.id)">
                    {{ findDirectRoom(contact.user.id)?.muted ? '取消免打扰' : '私聊免打扰' }}
                  </button>
                </template>
                <button
                  type="button"
                  class="px-8px py-3px rounded-6px border border-solid text-11px cursor-pointer"
                  :class="
                    contactsStore.isUserBlocked(contact.user.id)
                      ? 'border-v2-accent bg-v2-active text-v2-ai-ink'
                      : 'border-v2-border bg-v2-sidebar text-v2-muted hover:text-v2-ink'
                  "
                  :data-testid="`v2-contact-block-${contact.user.id}`"
                  @click="toggleBlock(contact.user.id)">
                  {{ contactsStore.isUserBlocked(contact.user.id) ? '取消拉黑' : '拉黑' }}
                </button>
              </div>
            </li>
          </ul>
        </div>

        <!-- 黑名单管理 -->
        <div
          class="border border-solid border-v2-border rounded-12px bg-v2-canvas p-14px flex flex-col gap-10px"
          data-testid="v2-blocks-section">
          <div class="flex items-center justify-between gap-8px">
            <h3 class="text-14px font-600 m-0 text-v2-ink">黑名单（{{ contactsStore.blockedUserIds.length }}）</h3>
            <button
              type="button"
              class="inline-flex items-center gap-4px px-9px py-4px rounded-8px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-muted hover:text-v2-ink cursor-pointer"
              data-testid="v2-blocks-refresh"
              aria-label="刷新黑名单"
              @click="contactsStore.syncBlocks()">
              <RefreshCw :size="12" />
              <span>刷新</span>
            </button>
          </div>

          <div v-if="contactsStore.blockedUserIds.length === 0" class="text-12px text-v2-muted">黑名单为空</div>
          <ul v-else class="m-0 p-0 list-none flex flex-col gap-6px" data-testid="v2-blocks-list">
            <li
              v-for="uid in contactsStore.blockedUserIds"
              :key="uid"
              class="flex items-center justify-between gap-8px p-8px rounded-8px bg-v2-sidebar border border-solid border-v2-border"
              :data-testid="`v2-blocked-user-${uid}`">
              <span class="text-12px text-v2-ink truncate">{{ resolveActorLabel(uid) }}</span>
              <button
                type="button"
                class="px-9px py-4px rounded-6px border border-solid border-v2-border bg-v2-canvas text-v2-ink hover:border-v2-accent text-11px cursor-pointer shrink-0"
                :data-testid="`v2-unblock-${uid}`"
                aria-label="解除拉黑"
                @click="unblockUser(uid)">
                解除拉黑
              </button>
            </li>
          </ul>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { Bot, CheckCircle2, Copy, MessageSquare, RefreshCw, Search, Shield, UserPlus, X } from 'lucide-vue-next'
import { computed, ref, watch } from 'vue'
import { useTimedFeedback } from '@/components/useTimedFeedback'
import { copyTextToClipboard } from '@/core/clipboard'
import {
  formatNotificationActionError,
  formatNotificationCard,
  resolveNotificationActorLabel
} from '@/core/notificationFormat'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2ContactsStore } from '@/core/stores/contacts'
import { useV2SessionStore } from '@/core/stores/session'
import { type ContactRequestDecision, formatBotShareAuthError, isBotAccount } from '@/core/types'
import { V2HttpError } from '@/platform/contracts/http'

const props = defineProps<{
  desktopLayout?: boolean
}>()

defineEmits<{
  (e: 'start-direct', peerUserId: string): void
  (e: 'open-notifications'): void
}>()

const sessionStore = useV2SessionStore()
const chatStore = useV2ChatStore()
const contactsStore = useV2ContactsStore()
const searchQuery = ref('')
const greeting = ref('')
const remarkDrafts = ref<Record<string, string>>({})
const savingRemarkByUserId = ref<Record<string, boolean>>({})
const remarkFeedbackByUserId = ref<Record<string, { kind: 'success' | 'error'; message: string }>>({})
const selectedContactId = ref<string | null>(null)

const { feedback, feedbackKind, showFeedback, clearFeedback } = useTimedFeedback({
  durationMs: 5000,
  resetOn: () => sessionStore.sessionEpoch
})

const botContacts = computed(() => contactsStore.contacts.filter((c) => isBotAccount(c.user)))
const humanContacts = computed(() => contactsStore.contacts.filter((c) => !isBotAccount(c.user)))

const formattedPendingContactRequests = computed(() =>
  contactsStore.pendingContactRequests
    .filter((item) => item.kind === 'CONTACT_REQUEST' && item.status === 'PENDING')
    .map((item) => ({
      item,
      card: formatNotificationCard(item, contactsStore.usersById)
    }))
)

const selectedContact = computed(() => {
  if (!selectedContactId.value) return null
  return contactsStore.contacts.find((c) => c.user.id === selectedContactId.value) ?? null
})

const orderedContacts = computed(() => {
  if (!props.desktopLayout || !selectedContactId.value) return contactsStore.contacts
  const selected = contactsStore.contacts.find((c) => c.user.id === selectedContactId.value)
  if (!selected) return contactsStore.contacts
  return [selected, ...contactsStore.contacts.filter((c) => c.user.id !== selectedContactId.value)]
})

watch(
  () => contactsStore.contacts,
  (list) => {
    if (list.length > 0 && (!selectedContactId.value || !list.some((c) => c.user.id === selectedContactId.value))) {
      selectedContactId.value = list[0].user.id
    } else if (list.length === 0) {
      selectedContactId.value = null
    }
  },
  { immediate: true }
)

watch(
  () => sessionStore.sessionEpoch,
  () => {
    searchQuery.value = ''
    greeting.value = ''
    clearFeedback()
    remarkDrafts.value = {}
    savingRemarkByUserId.value = {}
    remarkFeedbackByUserId.value = {}
    selectedContactId.value = null
  }
)

const resolveActorLabel = (actorId: string): string => {
  return resolveNotificationActorLabel(actorId, contactsStore.usersById)
}

const copyAccountId = async (accountId: string) => {
  const copied = await copyTextToClipboard(accountId)
  showFeedback({
    message: copied ? `账号 ID（${accountId}）已复制` : '复制失败，请手动选中复制',
    kind: copied ? 'info' : 'error'
  })
}

const findDirectRoom = (peerUserId: string) => chatStore.findDirectRoomByPeer(peerUserId)

const runSearch = async () => {
  clearFeedback()
  try {
    await contactsStore.searchUsers(searchQuery.value)
  } catch (error) {
    showFeedback({ message: error instanceof Error ? error.message : String(error), kind: 'error' })
  }
}

const sendRequest = async (targetUserId: string) => {
  clearFeedback()
  try {
    const matchedUser =
      contactsStore.searchResults.find((u) => u.id === targetUserId) ?? contactsStore.usersById[targetUserId]
    const isTargetBot = isBotAccount(matchedUser) || isBotAccount({ id: targetUserId })
    const res = await contactsStore.sendFriendRequest(targetUserId, greeting.value)
    showFeedback({
      message: res.autoAccepted
        ? '已直接添加为联系人（Bot 自动通过）'
        : isTargetBot
          ? '好友申请已发送，等待 Bot 主人审批'
          : '好友申请已发送',
      kind: 'info'
    })
    greeting.value = ''
  } catch (error) {
    if (error instanceof V2HttpError && error.status === 403) {
      const authError = formatBotShareAuthError(error.code, error.message)
      if (authError) {
        showFeedback({ message: authError, kind: 'error' })
        return
      }
    }
    showFeedback({ message: error instanceof Error ? error.message : String(error), kind: 'error' })
  }
}

const decide = async (requestId: string, decision: ContactRequestDecision) => {
  clearFeedback()
  try {
    await contactsStore.decideFriendRequest(requestId, decision)
    showFeedback({
      message: decision === 'accept' ? '已同意好友申请' : '已拒绝好友申请',
      kind: 'info'
    })
  } catch (error) {
    showFeedback({ message: formatNotificationActionError(error), kind: 'error' })
  }
}

const onRemarkInput = (peerUserId: string, val: string) => {
  remarkDrafts.value = {
    ...remarkDrafts.value,
    [peerUserId]: val
  }
}

const saveRemark = async (peerUserId: string) => {
  if (savingRemarkByUserId.value[peerUserId]) return
  clearFeedback()
  savingRemarkByUserId.value = {
    ...savingRemarkByUserId.value,
    [peerUserId]: true
  }
  const clearedFeedback = { ...remarkFeedbackByUserId.value }
  delete clearedFeedback[peerUserId]
  remarkFeedbackByUserId.value = clearedFeedback

  const draft = remarkDrafts.value[peerUserId] ?? contactsStore.contactByUserId[peerUserId]?.remark ?? ''
  try {
    await contactsStore.updateRemark(peerUserId, draft)
    const msg = draft.trim() ? '备注已更新' : '备注已清空'
    remarkFeedbackByUserId.value = {
      ...remarkFeedbackByUserId.value,
      [peerUserId]: { kind: 'success', message: msg }
    }
    showFeedback({ message: msg, kind: 'info' })
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    remarkFeedbackByUserId.value = {
      ...remarkFeedbackByUserId.value,
      [peerUserId]: { kind: 'error', message: msg }
    }
    showFeedback({ message: msg, kind: 'error' })
  } finally {
    const nextSaving = { ...savingRemarkByUserId.value }
    delete nextSaving[peerUserId]
    savingRemarkByUserId.value = nextSaving
  }
}

const removeContact = async (peerUserId: string) => {
  clearFeedback()
  try {
    await contactsStore.deleteContact(peerUserId)
    showFeedback({ message: '已删除好友', kind: 'info' })
  } catch (error) {
    showFeedback({ message: error instanceof Error ? error.message : String(error), kind: 'error' })
  }
}

const toggleDirectPin = async (peerUserId: string) => {
  const room = findDirectRoom(peerUserId)
  if (!room) return
  clearFeedback()
  try {
    await chatStore.updateRoomPreferences(room.roomId, { pinned: !room.pinned })
  } catch (error) {
    showFeedback({ message: error instanceof Error ? error.message : String(error), kind: 'error' })
  }
}

const toggleDirectMute = async (peerUserId: string) => {
  const room = findDirectRoom(peerUserId)
  if (!room) return
  clearFeedback()
  try {
    await chatStore.updateRoomPreferences(room.roomId, { muted: !room.muted })
  } catch (error) {
    showFeedback({ message: error instanceof Error ? error.message : String(error), kind: 'error' })
  }
}

const toggleBlock = async (userId: string) => {
  clearFeedback()
  const nextBlocked = !contactsStore.isUserBlocked(userId)
  try {
    await contactsStore.setBlocked(userId, nextBlocked)
    showFeedback({ message: nextBlocked ? '已拉黑该用户' : '已取消拉黑', kind: 'info' })
  } catch (error) {
    showFeedback({ message: error instanceof Error ? error.message : String(error), kind: 'error' })
  }
}

const unblockUser = async (userId: string) => {
  clearFeedback()
  try {
    await contactsStore.setBlocked(userId, false)
    showFeedback({ message: '已解除拉黑', kind: 'info' })
  } catch (error) {
    showFeedback({ message: error instanceof Error ? error.message : String(error), kind: 'error' })
  }
}
</script>
