<template>
  <!-- 新建 / 编辑 Bot 3 级联动配置（桌面 500px 右侧抽屉；移动端容器内全屏覆盖层） -->
  <div
    v-if="formMode !== null"
    :class="
      desktopLayout
        ? 'absolute inset-0 z-30 bg-[rgba(15,23,42,0.20)] flex justify-end'
        : 'absolute inset-0 z-30 flex flex-col bg-v2-canvas'
    "
    data-testid="v2-bot-config-drawer-backdrop"
    @click.self="desktopLayout && closeBotForm()">
    <form
      :class="
        desktopLayout
          ? 'w-500px max-w-full h-full bg-v2-canvas border-l border-solid border-v2-border shadow-[0_12px_32px_rgba(15,23,42,0.08)] flex flex-col box-border'
          : 'w-full flex-1 min-h-0 flex flex-col bg-v2-canvas box-border'
      "
      data-testid="v2-bot-form"
      @submit.prevent="requestSubmitBotForm">
      <!-- 顶栏 -->
      <header
        class="border-b border-solid border-v2-border flex items-start justify-between gap-10px shrink-0"
        :class="desktopLayout ? 'px-20px py-16px' : 'px-14px py-12px'">
        <div class="flex items-start gap-8px min-w-0 flex-1">
          <button
            v-if="!desktopLayout"
            type="button"
            class="inline-flex items-center gap-4px px-8px py-5px rounded-8px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-ink cursor-pointer shrink-0"
            data-testid="v2-bot-form-back"
            aria-label="关闭配置抽屉"
            @click="closeBotForm">
            <ArrowLeft :size="14" />
            <span>返回</span>
          </button>
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-8px flex-wrap">
              <h3 class="text-16px font-700 m-0 text-v2-ink">
                {{ formMode === 'create' ? '新建 Bot' : '编辑 Bot 配置' }}
              </h3>
              <span
                v-if="formMode === 'edit' && editingConfigVersion !== null"
                class="px-6px py-2px rounded-6px bg-v2-sidebar border border-solid border-v2-border font-v2-mono text-11px text-v2-muted"
                data-testid="v2-bot-form-config-version">
                v{{ editingConfigVersion }}
              </span>
            </div>
            <div v-if="selectedHost" class="text-12px text-v2-muted mt-3px truncate">
              所属 Host: {{ selectedHost.displayName }}（{{ selectedHost.online ? '在线' : '离线' }}）
            </div>
          </div>
        </div>
        <button
          v-if="desktopLayout"
          type="button"
          class="w-30px h-30px rounded-8px border-0 bg-transparent text-v2-muted hover:bg-v2-sidebar hover:text-v2-ink flex items-center justify-center cursor-pointer shrink-0"
          aria-label="关闭配置抽屉"
          @click="closeBotForm">
          <X :size="16" />
        </button>
      </header>

      <!-- 滚动表单区 -->
      <div
        class="v2-scroll flex-1 min-h-0 overflow-y-auto flex flex-col gap-16px"
        :class="desktopLayout ? 'px-20px py-18px' : 'px-14px py-14px'">
        <div
          v-if="actionError"
          class="px-10px py-8px rounded-8px bg-#fef2f2 border border-solid border-#fecaca text-v2-danger text-12px break-words"
          data-testid="v2-bot-form-error">
          {{ actionError }}
        </div>

        <!-- 头像与启用开关行 -->
        <div class="flex items-center justify-between gap-10px flex-wrap">
          <div class="flex items-center gap-10px flex-wrap">
            <div
              class="w-40px h-40px rounded-10px bg-v2-ai-bg border border-solid border-v2-ai-border text-v2-accent flex items-center justify-center overflow-hidden text-15px font-600 shrink-0">
              <img
                v-if="formAvatarPreviewUrl"
                :src="formAvatarPreviewUrl"
                alt="Bot 头像预览"
                class="w-full h-full object-cover"
                data-testid="v2-bot-form-avatar-img" />
              <Bot v-else :size="20" />
            </div>
            <button
              type="button"
              class="px-10px py-6px rounded-8px border border-solid border-v2-border bg-v2-canvas hover:border-v2-accent text-12px text-v2-ink cursor-pointer"
              data-testid="v2-bot-form-avatar-upload"
              aria-label="选择 Bot 头像图片"
              :disabled="submitting"
              @click="pickBotAvatar">
              {{ pendingAvatarFile ? `已选：${pendingAvatarFile.name}` : '上传头像' }}
            </button>
            <button
              v-if="formAvatarUrl || pendingAvatarFile"
              type="button"
              class="px-8px py-6px rounded-8px border-0 bg-transparent text-12px text-v2-muted hover:text-v2-ink cursor-pointer"
              data-testid="v2-bot-form-avatar-clear"
              aria-label="清除 Bot 头像"
              :disabled="submitting"
              @click="clearFormAvatar">
              清除头像
            </button>
          </div>

          <label
            v-if="formMode === 'edit'"
            class="inline-flex items-center gap-6px text-12px text-v2-ink cursor-pointer">
            <input v-model="formEnabled" type="checkbox" data-testid="v2-bot-form-enabled" aria-label="启用该 Bot" />
            <span>启用该 Bot</span>
          </label>
        </div>

        <label class="flex flex-col gap-6px text-12px font-600 text-v2-ink">
          <span>Bot 名称（必填，≤100字）</span>
          <input
            v-model="formDisplayName"
            type="text"
            maxlength="100"
            class="v2-search-input rounded-8px border border-solid border-v2-border bg-v2-canvas px-12px py-8px text-13px text-v2-ink outline-none"
            placeholder="例如：代码评审助手"
            data-testid="v2-bot-form-name"
            aria-label="Bot 名称" />
        </label>

        <!-- 3 级联动配置卡片：Agent 框架 -> 默认模型 -> 思考强度 -->
        <div class="border border-solid border-v2-border rounded-12px bg-v2-sidebar p-14px flex flex-col gap-12px">
          <div class="text-13px font-600 text-v2-ink">模型与能力配置（三级联动）</div>

          <!-- 1. Agent 框架选择器 -->
          <div class="flex flex-col gap-6px text-12px text-v2-ink">
            <div class="flex items-center justify-between gap-6px flex-wrap">
              <span class="font-500">Agent 框架</span>
              <span
                v-if="isSavedFrameworkUnavailable"
                class="px-6px py-2px rounded-6px bg-#fef2f2 text-v2-danger text-10px font-600"
                data-testid="v2-bot-framework-unavailable">
                当前不可用
              </span>
              <span
                v-else-if="selectedInstalledFramework?.authStatus === 'logged_out'"
                class="px-6px py-2px rounded-6px bg-v2-warn-bg border border-solid border-v2-warn-border text-v2-warn text-10px font-600"
                data-testid="v2-bot-framework-auth-warning">
                未登录{{ selectedInstalledFramework.authDetail ? `（${selectedInstalledFramework.authDetail}）` : '' }}
              </span>
            </div>
            <select
              :value="formFrameworkId"
              class="v2-search-input rounded-8px border border-solid border-v2-border bg-v2-canvas px-10px py-8px text-13px text-v2-ink outline-none"
              data-testid="v2-bot-form-framework"
              aria-label="选择 Agent 框架"
              @change="handleFrameworkChange(($event.target as HTMLSelectElement).value)">
              <option value="">暂不指定框架</option>
              <option v-if="isSavedFrameworkUnavailable" :value="formFrameworkId">
                {{ formFrameworkId }}（当前不可用）
              </option>
              <option v-for="fw in installedFrameworksForSelectedHost" :key="fw.id" :value="fw.id">
                {{ formatFrameworkOptionLabel(fw) }}
              </option>
            </select>
            <div
              v-if="formMode === 'create' && installedFrameworksForSelectedHost.length > 0 && !formFrameworkId"
              class="text-11px text-v2-muted">
              提示：可现在选择一个已安装的框架，也可以先留空创建并在稍后配置。
            </div>
          </div>

          <!-- 切换框架确认框（仅编辑态 frameworkId 相对已保存值发生变化时弹出） -->
          <div
            v-if="showFrameworkSwitchConfirm"
            class="p-12px rounded-10px bg-v2-warn-bg border border-solid border-v2-warn-border flex flex-col gap-10px"
            data-testid="v2-bot-framework-switch-confirm">
            <div class="flex items-start gap-8px text-12px text-#92400e leading-normal">
              <AlertTriangle :size="15" class="text-v2-warn shrink-0 mt-2px" />
              <span>切换框架将清空该 Bot 的上下文历史并重新开始（不会删除工作目录文件或聊天记录），是否继续？</span>
            </div>
            <div class="flex items-center gap-8px flex-wrap">
              <button
                type="button"
                class="px-12px py-6px rounded-8px bg-v2-warn text-white border-0 text-12px font-600 cursor-pointer"
                data-testid="v2-bot-framework-switch-confirm-ok"
                aria-label="确认切换框架并保存"
                :disabled="submitting"
                @click="confirmFrameworkSwitchAndSave">
                确认切换并保存
              </button>
              <button
                type="button"
                class="px-10px py-6px rounded-8px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-ink cursor-pointer"
                data-testid="v2-bot-framework-switch-confirm-cancel"
                aria-label="取消切换框架"
                :disabled="submitting"
                @click="showFrameworkSwitchConfirm = false">
                取消
              </button>
            </div>
          </div>

          <!-- 2. 默认模型选择器 -->
          <div v-if="formFrameworkId" class="flex flex-col gap-6px text-12px text-v2-ink">
            <div class="flex items-center justify-between gap-6px">
              <span class="font-500">默认模型</span>
              <button
                type="button"
                class="inline-flex items-center gap-4px px-8px py-3px rounded-6px border-0 bg-transparent text-11px text-v2-accent hover:bg-v2-active cursor-pointer disabled:opacity-50"
                data-testid="v2-bot-models-refresh"
                aria-label="刷新模型列表"
                :disabled="loadingCurrentModels || isSavedFrameworkUnavailable"
                @click="refreshModelsForCurrentFramework">
                <RefreshCw :size="11" />
                <span>{{ loadingCurrentModels ? '刷新中...' : '刷新模型' }}</span>
              </button>
            </div>

            <div v-if="loadingCurrentModels" class="text-11px text-v2-muted" data-testid="v2-bot-models-loading">
              正在从 Host 获取可用模型列表...
            </div>
            <div v-if="currentModelsError" class="text-11px text-v2-danger" data-testid="v2-bot-models-error">
              {{ currentModelsError }}
            </div>

            <select
              :value="formModelId"
              class="v2-search-input rounded-8px border border-solid border-v2-border bg-v2-canvas px-10px py-8px text-13px text-v2-ink outline-none"
              data-testid="v2-bot-form-model"
              aria-label="选择默认模型"
              :disabled="loadingCurrentModels"
              @change="handleModelChange(($event.target as HTMLSelectElement).value)">
              <option value="">使用框架默认模型</option>
              <option v-if="formModelId && !currentModels.some((m) => m.id === formModelId)" :value="formModelId">
                {{ formModelId }}
              </option>
              <option
                v-for="model in ungroupedCurrentModels"
                :key="model.id"
                :value="model.id"
                :disabled="Boolean(model.disabledReason)">
                {{ formatModelOptionLabel(model) }}
              </option>
              <optgroup v-for="group in groupedCurrentModels" :key="group.provider" :label="group.provider">
                <option
                  v-for="model in group.models"
                  :key="model.id"
                  :value="model.id"
                  :disabled="Boolean(model.disabledReason)">
                  {{ formatModelOptionLabel(model) }}
                </option>
              </optgroup>
            </select>
          </div>

          <!-- 3. 思考强度选择器（仅当选中模型存在 effortLevels 时显示） -->
          <div v-if="availableEffortLevels.length > 0" class="flex flex-col gap-6px text-12px text-v2-ink">
            <span class="font-500">思考强度（Reasoning Effort）</span>
            <select
              v-model="formReasoningEffort"
              class="v2-search-input rounded-8px border border-solid border-v2-border bg-v2-canvas px-10px py-8px text-13px text-v2-ink outline-none"
              data-testid="v2-bot-form-effort"
              aria-label="选择思考强度">
              <option value="">默认</option>
              <option v-for="level in availableEffortLevels" :key="level" :value="level">
                {{ level }}
              </option>
            </select>
          </div>

          <div class="text-11px text-v2-muted" data-testid="v2-bot-cwd-note">
            Bot 工作目录由所属 Host 按聊天作用域自动隔离
          </div>
        </div>

        <label class="flex flex-col gap-6px text-12px font-600 text-v2-ink">
          <span>共享策略（Share Policy）</span>
          <select
            v-model="formSharePolicy"
            class="v2-search-input rounded-8px border border-solid border-v2-border bg-v2-canvas px-10px py-8px text-13px text-v2-ink outline-none"
            data-testid="v2-bot-form-share-policy"
            aria-label="Bot 共享策略">
            <option value="PRIVATE">私有（仅主人可用）</option>
            <option value="APPROVAL">需审批（外部好友与入群需主人审批）</option>
            <option value="PUBLIC">公开（外部可直接加好友与拉群）</option>
          </select>
        </label>

        <label class="flex flex-col gap-6px text-12px font-600 text-v2-ink">
          <div class="flex items-center justify-between gap-8px">
            <span>公开简介（对外展示，最多 256 字）</span>
            <span class="font-v2-mono text-11px font-400 text-v2-muted">
              {{ Array.from(formDescription).length }}/256
            </span>
          </div>
          <textarea
            v-model="formDescription"
            rows="2"
            maxlength="256"
            class="v2-search-input rounded-8px border border-solid border-v2-border bg-v2-canvas p-10px text-13px leading-normal text-v2-ink resize-y box-border outline-none"
            placeholder="对外展示的能力摘要（搜索结果、名片、群成员可见；留空不展示）"
            data-testid="v2-bot-form-description"
            aria-label="Bot 公开简介" />
        </label>

        <label class="flex flex-col gap-6px text-12px font-600 text-v2-ink">
          <span>私密人设与系统提示词（Persona，仅主人可见）</span>
          <textarea
            v-model="formPersona"
            rows="4"
            class="v2-search-input rounded-8px border border-solid border-v2-border bg-v2-canvas p-10px text-13px leading-normal text-v2-ink resize-y box-border outline-none"
            placeholder="输入角色设定、回复风格或约束（绝不对外展示）..."
            data-testid="v2-bot-form-persona"
            aria-label="Bot 人设配置" />
        </label>
      </div>

      <!-- 底部操作栏 -->
      <footer
        class="border-t border-solid border-v2-border bg-v2-canvas flex items-center justify-end gap-8px shrink-0"
        :class="desktopLayout ? 'px-20px py-14px' : 'px-14px py-12px'">
        <button
          type="button"
          class="px-14px py-7px rounded-8px border border-solid border-v2-border bg-v2-canvas text-13px text-v2-ink hover:bg-v2-sidebar cursor-pointer"
          data-testid="v2-bot-form-cancel"
          aria-label="取消编辑 Bot"
          :disabled="submitting"
          @click="closeBotForm">
          取消
        </button>
        <button
          type="submit"
          class="px-16px py-7px rounded-8px bg-v2-accent hover:bg-v2-accent-hover text-white border-0 text-13px font-600 cursor-pointer disabled:opacity-50 transition-colors"
          data-testid="v2-bot-form-submit"
          aria-label="保存 Bot 配置"
          :disabled="submitting || !formDisplayName.trim()">
          {{ submitting ? '保存中...' : '保存配置' }}
        </button>
      </footer>
    </form>
  </div>

  <!-- Bot 共享管理（停用 Bot 亦可查看并撤权，无确认弹窗） -->
  <div
    v-if="botStore.accessBotId"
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
            :disabled="botStore.loadingBotAccess"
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
          v-if="accessActionError || botStore.botAccessError"
          class="px-10px py-8px rounded-8px bg-#fef2f2 border border-solid border-#fecaca text-v2-danger text-12px"
          data-testid="v2-bot-access-error">
          {{ accessActionError || botStore.botAccessError }}
        </div>

        <div
          v-if="botStore.loadingBotAccess && !botStore.botAccess"
          class="py-24px text-center text-12px text-v2-muted"
          data-testid="v2-bot-access-loading">
          正在加载共享权限清单...
        </div>

        <template v-else-if="botStore.botAccess">
          <!-- 外部好友区 -->
          <div class="flex flex-col gap-8px" data-testid="v2-bot-access-friends">
            <div class="text-12px font-600 text-v2-muted">外部好友（{{ botStore.botAccess.friends.length }}）</div>
            <div
              v-if="botStore.botAccess.friends.length === 0"
              class="text-12px text-v2-muted px-10px py-10px rounded-8px bg-v2-sidebar border border-solid border-v2-border"
              data-testid="v2-bot-access-friends-empty">
              暂无外部好友
            </div>
            <ul v-else class="m-0 p-0 list-none flex flex-col gap-8px">
              <li
                v-for="friend in botStore.botAccess.friends"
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
                  :disabled="isRevokingFriend(botStore.accessBotId, friend.user.id)"
                  @click="handleRemoveBotFriend(botStore.accessBotId, friend.user.id)">
                  {{ isRevokingFriend(botStore.accessBotId, friend.user.id) ? '处理中...' : '解除好友' }}
                </button>
              </li>
            </ul>
          </div>

          <!-- 已加入群聊区 -->
          <div
            class="border-t border-solid border-v2-border pt-14px flex flex-col gap-8px"
            data-testid="v2-bot-access-groups">
            <div class="text-12px font-600 text-v2-muted">已加入群聊（{{ botStore.botAccess.groups.length }}）</div>
            <div
              v-if="botStore.botAccess.groups.length === 0"
              class="text-12px text-v2-muted px-10px py-10px rounded-8px bg-v2-sidebar border border-solid border-v2-border"
              data-testid="v2-bot-access-groups-empty">
              暂未加入任何群聊
            </div>
            <ul v-else class="m-0 p-0 list-none flex flex-col gap-8px">
              <li
                v-for="group in botStore.botAccess.groups"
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
                  :disabled="isRevokingGroup(botStore.accessBotId, group.roomId)"
                  @click="handleRemoveBotFromGroup(botStore.accessBotId, group.roomId)">
                  {{ isRevokingGroup(botStore.accessBotId, group.roomId) ? '处理中...' : '移出群' }}
                </button>
              </li>
            </ul>
          </div>
        </template>
      </div>
    </aside>
  </div>

  <!-- 主人在线只读执行历史（纯内存，不落盘） -->
  <div
    v-if="botStore.historyBotId"
    :class="
      desktopLayout
        ? 'absolute inset-0 z-30 bg-[rgba(15,23,42,0.20)] flex justify-end'
        : 'absolute inset-0 z-30 flex flex-col bg-v2-canvas'
    "
    data-testid="v2-bot-history-backdrop"
    @click.self="desktopLayout && botStore.clearHistory()">
    <aside
      :class="
        desktopLayout
          ? 'w-500px max-w-full h-full bg-v2-canvas border-l border-solid border-v2-border shadow-[0_12px_32px_rgba(15,23,42,0.08)] flex flex-col box-border'
          : 'w-full flex-1 min-h-0 flex flex-col bg-v2-canvas box-border'
      "
      data-testid="v2-bot-history-panel">
      <header
        class="border-b border-solid border-v2-border flex items-start justify-between gap-10px shrink-0"
        :class="desktopLayout ? 'px-20px py-16px' : 'px-14px py-12px'">
        <div class="flex items-start gap-8px min-w-0 flex-1">
          <button
            v-if="!desktopLayout"
            type="button"
            class="inline-flex items-center gap-4px px-8px py-5px rounded-8px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-ink cursor-pointer shrink-0"
            data-testid="v2-bot-history-close"
            aria-label="关闭执行历史浏览"
            @click="botStore.clearHistory()">
            <ArrowLeft :size="14" />
            <span>返回</span>
          </button>
          <div class="min-w-0 flex-1">
            <h3 class="text-16px font-700 m-0 text-v2-ink truncate">执行历史（{{ historyBotLabel }}）</h3>
            <div class="text-11px text-v2-muted mt-3px">
              仅当前主人内存态只读浏览，切换账号或退出即刻清空，不落本地磁盘。
            </div>
          </div>
        </div>
        <div class="flex items-center gap-6px shrink-0">
          <button
            type="button"
            class="inline-flex items-center gap-4px px-9px py-5px rounded-8px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-muted hover:text-v2-ink cursor-pointer disabled:opacity-50"
            data-testid="v2-bot-history-sessions-refresh"
            aria-label="刷新执行历史会话列表"
            :disabled="botStore.loadingHistorySessions"
            @click="reloadHistorySessions">
            <RefreshCw :size="12" />
            <span>刷新</span>
          </button>
          <button
            v-if="desktopLayout"
            type="button"
            class="w-30px h-30px rounded-8px border-0 bg-transparent text-v2-muted hover:bg-v2-sidebar hover:text-v2-ink flex items-center justify-center cursor-pointer"
            data-testid="v2-bot-history-close"
            aria-label="关闭执行历史浏览"
            @click="botStore.clearHistory()">
            <X :size="16" />
          </button>
        </div>
      </header>

      <div
        class="v2-scroll flex-1 min-h-0 overflow-y-auto flex flex-col gap-16px"
        :class="desktopLayout ? 'px-20px py-16px' : 'px-14px py-14px'">
        <!-- 会话列表区 -->
        <div class="flex flex-col gap-8px">
          <div class="text-12px font-600 text-v2-muted">会话列表</div>
          <div
            v-if="botStore.historySessionsError"
            class="px-10px py-8px rounded-8px bg-#fef2f2 border border-solid border-#fecaca text-v2-danger text-12px"
            data-testid="v2-bot-history-sessions-error">
            {{ botStore.historySessionsError.message }}
          </div>
          <div
            v-else-if="botStore.loadingHistorySessions && botStore.historySessions.length === 0"
            class="text-12px text-v2-muted"
            data-testid="v2-bot-history-sessions-loading">
            正在拉取在线执行历史会话...
          </div>
          <div
            v-else-if="botStore.historySessions.length === 0"
            class="text-12px text-v2-muted"
            data-testid="v2-bot-history-sessions-empty">
            暂无执行历史会话
          </div>
          <div v-else class="flex flex-col gap-6px">
            <button
              v-for="sess in botStore.historySessions"
              :key="resolveHistorySessionRoomKey(sess)"
              type="button"
              class="text-left px-12px py-9px rounded-10px border border-solid text-12px cursor-pointer break-all transition-colors"
              :class="
                botStore.selectedHistoryRoomKey === resolveHistorySessionRoomKey(sess)
                  ? 'border-v2-accent bg-v2-active text-v2-ai-ink font-600'
                  : 'border-v2-border bg-v2-sidebar text-v2-ink hover:border-v2-ai-bar'
              "
              :data-testid="`v2-bot-history-session-${resolveHistorySessionRoomKey(sess)}`"
              @click="selectHistorySession(resolveHistorySessionRoomKey(sess))">
              <div>{{ sess.title || resolveHistorySessionRoomKey(sess) }}</div>
              <div v-if="sess.roomId" class="font-v2-mono text-11px text-v2-muted mt-2px">房间：{{ sess.roomId }}</div>
            </button>
            <button
              v-if="botStore.historySessionsNextCursor"
              type="button"
              class="self-start px-10px py-5px rounded-8px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-accent cursor-pointer"
              data-testid="v2-bot-history-sessions-more"
              aria-label="加载更多执行历史会话"
              :disabled="botStore.loadingHistorySessions"
              @click="loadMoreHistorySessions">
              {{ botStore.loadingHistorySessions ? '加载中...' : '加载更多会话' }}
            </button>
          </div>
        </div>

        <!-- 轮次记录详情区 -->
        <div
          v-if="botStore.selectedHistoryRoomKey"
          class="border-t border-solid border-v2-border pt-14px flex flex-col gap-8px"
          data-testid="v2-bot-history-turns-section">
          <div class="text-12px font-600 text-v2-muted break-all">轮次记录：{{ botStore.selectedHistoryRoomKey }}</div>
          <div
            v-if="botStore.historyTurnsError"
            class="px-10px py-8px rounded-8px bg-#fef2f2 border border-solid border-#fecaca text-v2-danger text-12px"
            data-testid="v2-bot-history-turns-error">
            {{ botStore.historyTurnsError.message }}
          </div>
          <div
            v-else-if="botStore.loadingHistoryTurns && botStore.historyTurns.length === 0"
            class="text-12px text-v2-muted"
            data-testid="v2-bot-history-turns-loading">
            正在加载执行轮次...
          </div>
          <div
            v-else-if="botStore.historyTurns.length === 0"
            class="text-12px text-v2-muted"
            data-testid="v2-bot-history-turns-empty">
            该会话暂无轮次记录
          </div>
          <div v-else class="flex flex-col gap-8px">
            <div
              v-for="(turn, idx) in botStore.historyTurns"
              :key="`${turn.turnId ?? turn.runId ?? 'turn'}-${turn.at ?? turn.createdAt ?? idx}-${idx}`"
              class="p-10px rounded-10px bg-v2-sidebar border border-solid border-v2-border text-12px flex flex-col gap-4px"
              :data-testid="`v2-bot-history-turn-${idx}`">
              <div class="flex items-center justify-between gap-6px font-v2-mono text-11px text-v2-muted flex-wrap">
                <span class="font-600 text-v2-ink">{{ turn.state || turn.role || 'TURN' }}</span>
                <span v-if="turn.runId" class="truncate">run: {{ turn.runId }}</span>
                <span v-if="turn.at || turn.createdAt">{{ turn.at || turn.createdAt }}</span>
              </div>
              <div
                v-if="turn.resultText || turn.text"
                class="text-13px text-v2-ink leading-normal whitespace-pre-wrap break-words">
                {{ turn.resultText || turn.text }}
              </div>
              <div v-if="turn.inChatWindow === false" class="text-11px text-v2-warn">
                已超出聊天室窗口，仅执行历史侧只读可见
              </div>
            </div>
            <button
              v-if="botStore.historyTurnsNextCursor"
              type="button"
              class="self-start px-10px py-5px rounded-8px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-accent cursor-pointer"
              data-testid="v2-bot-history-turns-more"
              aria-label="加载更多轮次记录"
              :disabled="botStore.loadingHistoryTurns"
              @click="loadMoreHistoryTurns">
              {{ botStore.loadingHistoryTurns ? '加载中...' : '加载更多轮次' }}
            </button>
          </div>
        </div>
      </div>
    </aside>
  </div>
</template>

<script setup lang="ts">
import { AlertTriangle, ArrowLeft, Bot, RefreshCw, X } from 'lucide-vue-next'
import type { V2BotManagementController } from '@/components/useV2BotManagement'
import { resolveHistorySessionRoomKey } from '@/core/stores/bot'

const props = withDefaults(
  defineProps<{
    controller: V2BotManagementController
    desktopLayout?: boolean
  }>(),
  {
    desktopLayout: true
  }
)

const {
  botStore,
  actionError,
  submitting,
  accessActionError,
  formMode,
  editingConfigVersion,
  formDisplayName,
  formDescription,
  formPersona,
  formSharePolicy,
  formEnabled,
  formAvatarUrl,
  pendingAvatarFile,
  formFrameworkId,
  formModelId,
  formReasoningEffort,
  showFrameworkSwitchConfirm,
  selectedHost,
  formAvatarPreviewUrl,
  installedFrameworksForSelectedHost,
  selectedInstalledFramework,
  isSavedFrameworkUnavailable,
  currentModels,
  loadingCurrentModels,
  currentModelsError,
  ungroupedCurrentModels,
  groupedCurrentModels,
  availableEffortLevels,
  historyBotLabel,
  accessBotLabel,
  resolveBotAvatar,
  formatFrameworkOptionLabel,
  formatModelOptionLabel,
  closeBotForm,
  handleFrameworkChange,
  handleModelChange,
  refreshModelsForCurrentFramework,
  pickBotAvatar,
  clearFormAvatar,
  requestSubmitBotForm,
  confirmFrameworkSwitchAndSave,
  closeBotAccess,
  refreshBotAccess,
  isRevokingFriend,
  isRevokingGroup,
  handleRemoveBotFriend,
  handleRemoveBotFromGroup,
  reloadHistorySessions,
  loadMoreHistorySessions,
  selectHistorySession,
  loadMoreHistoryTurns
} = props.controller
</script>
