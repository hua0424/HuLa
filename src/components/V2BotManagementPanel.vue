<template>
  <section
    class="relative flex flex-col h-full min-h-0 bg-v2-canvas box-border overflow-hidden"
    data-testid="v2-bot-panel"
    @click="closeOverflowMenus">
    <!-- 顶部一次性 Host 密钥琥珀色横幅与全局反馈 -->
    <div
      v-if="feedback || actionError || botStore.hostsError || botStore.botsError || botStore.lastIssuedHostSecret"
      class="shrink-0 flex flex-col">
      <!-- 一次性 Host 密钥横幅（关闭/刷新/切号即清除，不再明文回显） -->
      <div
        v-if="botStore.lastIssuedHostSecret"
        class="px-16px py-10px border-b border-solid border-v2-warn-border bg-v2-warn-bg flex items-center justify-between gap-12px flex-wrap"
        data-testid="v2-host-secret-banner">
        <div class="flex items-center gap-10px flex-wrap min-w-0">
          <span class="inline-flex items-center gap-6px text-12px font-600 text-#92400e">
            <AlertTriangle :size="15" class="text-v2-warn shrink-0" />
            <span>
              一次性 Host 密钥（{{ botStore.lastIssuedHostSecret.displayName }} /
              {{ botStore.lastIssuedHostSecret.hostId }}
              <template v-if="botStore.lastIssuedHostSecret.secretVersion != null">
                · v{{ botStore.lastIssuedHostSecret.secretVersion }}
              </template>
              ）
            </span>
          </span>
          <span class="text-11px text-#b45309">关闭后无法再次查看明文，如遗失请轮换密钥。</span>
          <div
            class="inline-flex items-center gap-6px px-8px py-4px rounded-6px bg-v2-canvas border border-solid border-v2-warn-border">
            <code class="font-v2-mono text-11px text-v2-ink break-all select-all" data-testid="v2-host-secret-value">
              {{ botStore.lastIssuedHostSecret.hostSecret }}
            </code>
            <button
              type="button"
              class="inline-flex items-center gap-4px px-7px py-2px rounded-4px bg-v2-warn text-white border-0 text-11px font-500 cursor-pointer shrink-0"
              data-testid="v2-host-secret-copy"
              aria-label="复制 Host 密钥"
              @click="copyIssuedHostSecret">
              <Copy :size="11" />
              <span>复制密钥</span>
            </button>
          </div>
        </div>
        <button
          type="button"
          class="px-10px py-5px rounded-6px border border-solid border-v2-warn-border bg-v2-canvas text-12px text-#92400e hover:bg-v2-warn-bg cursor-pointer shrink-0"
          data-testid="v2-host-secret-dismiss"
          aria-label="关闭 Host 密钥提示"
          @click="dismissIssuedHostSecret">
          我已保存，关闭
        </button>
      </div>

      <div
        v-if="feedback"
        class="mx-16px mt-10px px-12px py-8px rounded-8px bg-v2-ai-bg border border-solid border-v2-ai-border text-v2-ai-ink text-12px"
        data-testid="v2-bot-feedback">
        {{ feedback }}
      </div>

      <div
        v-if="actionError || botStore.hostsError || botStore.botsError"
        class="mx-16px mt-10px px-12px py-8px rounded-8px bg-#fef2f2 border border-solid border-#fecaca text-v2-danger text-12px"
        data-testid="v2-bot-error">
        {{ actionError || botStore.hostsError || botStore.botsError }}
      </div>
    </div>

    <!-- 桌面两级主布局：288px #F7F9FC Host 侧栏 | 1fr #FFFFFF Bot 卡片列表 -->
    <div class="flex-1 min-h-0 flex overflow-hidden">
      <!-- 左栏：Host 列表 (288px) -->
      <aside
        class="v2-scroll w-288px box-border shrink-0 border-r border-solid border-v2-border h-full overflow-y-auto p-14px flex flex-col gap-12px bg-v2-sidebar"
        data-testid="v2-host-list-column">
        <header class="flex items-center justify-between gap-6px shrink-0">
          <h2 class="text-15px font-600 m-0 text-v2-ink">Host 列表</h2>
          <div class="flex items-center gap-6px">
            <button
              type="button"
              class="w-30px h-30px rounded-8px border border-solid border-v2-border bg-v2-canvas text-v2-muted hover:text-v2-ink flex items-center justify-center cursor-pointer disabled:opacity-50"
              data-testid="v2-hosts-refresh"
              aria-label="刷新 Host 与 Bot 列表"
              title="刷新"
              :disabled="botStore.loadingHosts || botStore.loadingBots"
              @click="refreshAll">
              <RefreshCw :size="14" />
            </button>
            <button
              type="button"
              class="inline-flex items-center gap-4px px-10px py-6px rounded-8px bg-v2-accent hover:bg-v2-accent-hover text-white border-0 text-12px font-600 cursor-pointer transition-colors"
              data-testid="v2-host-open-create"
              aria-label="新建 Host"
              @click="openCreateHostForm">
              <Plus :size="14" />
              <span>新建 Host</span>
            </button>
          </div>
        </header>

        <!-- 新建 Host 表单 -->
        <form
          v-if="showCreateHostForm"
          class="border border-solid border-v2-ai-border rounded-10px bg-v2-canvas p-12px flex flex-col gap-8px"
          data-testid="v2-host-create-form"
          @submit.prevent="submitCreateHost">
          <div class="text-12px font-600 text-v2-ink">新建 Host</div>
          <input
            v-model="createHostName"
            type="text"
            maxlength="100"
            class="v2-search-input rounded-8px border border-solid border-v2-border bg-v2-canvas px-10px py-7px text-12px text-v2-ink outline-none"
            placeholder="例如：我的 Windows 工作站"
            data-testid="v2-host-create-name"
            aria-label="Host 名称" />
          <div class="flex items-center gap-6px">
            <button
              type="submit"
              class="px-12px py-5px rounded-8px bg-v2-accent hover:bg-v2-accent-hover text-white border-0 text-12px font-600 cursor-pointer disabled:opacity-50"
              data-testid="v2-host-create-submit"
              aria-label="确认创建 Host"
              :disabled="creatingHost || !createHostName.trim()">
              {{ creatingHost ? '创建中...' : '创建' }}
            </button>
            <button
              type="button"
              class="px-10px py-5px rounded-8px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-muted hover:text-v2-ink cursor-pointer"
              data-testid="v2-host-create-cancel"
              aria-label="取消创建 Host"
              :disabled="creatingHost"
              @click="showCreateHostForm = false">
              取消
            </button>
          </div>
        </form>

        <div
          v-if="botStore.loadingHosts && botStore.hosts.length === 0"
          class="py-24px text-center text-12px text-v2-muted"
          data-testid="v2-hosts-loading">
          正在加载 Host 列表...
        </div>

        <div
          v-else-if="botStore.hosts.length === 0"
          class="py-24px px-12px text-center text-12px text-v2-muted border border-dashed border-v2-border rounded-10px bg-v2-canvas"
          data-testid="v2-hosts-empty">
          暂无 Host，请点击「新建 Host」并配置宿主机插件接入。
        </div>

        <div v-else class="flex flex-col gap-10px" data-testid="v2-host-list">
          <article
            v-for="host in botStore.hosts"
            :key="host.hostId"
            class="relative border border-solid rounded-12px p-12px flex flex-col gap-8px cursor-pointer bg-v2-canvas transition-colors"
            :class="
              botStore.selectedHostId === host.hostId
                ? 'border-v2-accent shadow-[0_0_0_1px_var(--v2-accent)]'
                : 'border-v2-border hover:border-v2-ai-bar'
            "
            :data-testid="`v2-host-item-${host.hostId}`"
            @click="handleSelectHost(host.hostId)">
            <div class="flex items-center justify-between gap-6px">
              <span class="text-14px font-600 text-v2-ink truncate" :data-testid="`v2-host-name-${host.hostId}`">
                {{ host.displayName }}
              </span>
              <div class="flex items-center gap-4px shrink-0">
                <span
                  class="inline-flex items-center gap-4px px-7px py-2px rounded-full text-11px font-500"
                  :class="host.online ? 'bg-#ecfdf5 text-#047857' : 'bg-v2-rail text-v2-muted'"
                  :data-testid="`v2-host-online-${host.hostId}`">
                  <span v-if="host.online" class="w-6px h-6px rounded-full bg-v2-online shrink-0" aria-hidden="true" />
                  <span>{{ host.online ? '在线' : '离线' }}</span>
                </span>
                <span
                  v-if="!host.enabled"
                  class="px-6px py-2px rounded-full bg-#fef2f2 text-v2-danger text-10px font-600"
                  :data-testid="`v2-host-enabled-${host.hostId}`">
                  已停用
                </span>
              </div>
            </div>

            <div class="flex items-center gap-6px text-12px text-v2-muted font-v2-mono">
              <span :data-testid="`v2-host-os-${host.hostId}`">
                {{ formatHostOsArch(host.osPlatform, host.osArch) }}
              </span>
              <span>·</span>
              <span :data-testid="`v2-host-bot-count-${host.hostId}`">{{ resolveHostBotCount(host) }} 个 Bot</span>
            </div>

            <div class="flex items-center gap-5px flex-wrap" :data-testid="`v2-host-frameworks-${host.hostId}`">
              <span class="text-10px text-v2-muted">已装框架 ({{ getInstalledFrameworks(host).length }})</span>
              <span
                v-for="fw in getInstalledFrameworks(host)"
                :key="fw.id"
                class="px-6px py-2px rounded-6px bg-v2-sidebar border border-solid border-v2-border text-v2-ink text-11px">
                {{ fw.displayName }}
              </span>
            </div>

            <!-- 重命名内联表单 -->
            <div v-if="renamingHostId === host.hostId" class="flex items-center gap-5px pt-4px" @click.stop>
              <input
                v-model="renameHostInput"
                type="text"
                maxlength="100"
                class="v2-search-input flex-1 min-w-0 rounded-6px border border-solid border-v2-border bg-v2-canvas px-8px py-4px text-12px text-v2-ink outline-none"
                :data-testid="`v2-host-rename-input-${host.hostId}`"
                aria-label="重命名 Host" />
              <button
                type="button"
                class="px-8px py-4px rounded-6px bg-v2-accent text-white border-0 text-11px cursor-pointer"
                :data-testid="`v2-host-rename-save-${host.hostId}`"
                :disabled="busyHostId === host.hostId || !renameHostInput.trim()"
                @click="submitRenameHost(host.hostId)">
                保存
              </button>
              <button
                type="button"
                class="px-7px py-4px rounded-6px border border-solid border-v2-border bg-v2-canvas text-11px text-v2-muted cursor-pointer"
                @click="renamingHostId = null">
                取消
              </button>
            </div>

            <!-- Host 底部精简操作栏：刷新扫描 + ··· 溢出菜单 -->
            <div
              class="flex items-center justify-between gap-6px pt-6px border-t border-solid border-v2-border/70"
              @click.stop>
              <button
                type="button"
                class="inline-flex items-center gap-5px px-8px py-4px rounded-6px border-0 bg-transparent text-12px text-v2-muted hover:text-v2-accent hover:bg-v2-ai-bg cursor-pointer disabled:opacity-50 transition-colors"
                :data-testid="`v2-host-scan-${host.hostId}`"
                aria-label="刷新扫描 Host 环境"
                :disabled="Boolean(botStore.scanningHostIds[host.hostId])"
                @click="handleScanHost(host)">
                <RefreshCw :size="12" />
                <span>{{ botStore.scanningHostIds[host.hostId] ? '扫描中...' : '刷新扫描' }}</span>
              </button>

              <div class="relative">
                <button
                  type="button"
                  class="w-28px h-28px rounded-6px border-0 bg-transparent text-v2-muted hover:bg-v2-sidebar hover:text-v2-ink flex items-center justify-center cursor-pointer"
                  :data-testid="`v2-host-more-${host.hostId}`"
                  aria-label="更多 Host 操作"
                  title="更多操作"
                  @click.stop="toggleHostMenu(host.hostId)">
                  <MoreHorizontal :size="16" />
                </button>
                <div
                  v-if="openHostMenuId === host.hostId"
                  class="absolute right-0 top-full mt-4px z-20 min-w-132px rounded-10px bg-v2-canvas border border-solid border-v2-border shadow-[0_12px_32px_rgba(15,23,42,0.08)] p-4px flex flex-col gap-2px"
                  :data-testid="`v2-host-menu-${host.hostId}`">
                  <button
                    type="button"
                    class="w-full text-left flex items-center gap-7px px-9px py-6px rounded-6px border-0 bg-transparent hover:bg-v2-sidebar text-12px text-v2-ink cursor-pointer"
                    :data-testid="`v2-host-rename-${host.hostId}`"
                    aria-label="重命名 Host"
                    @click="startRenameHost(host)">
                    <Pencil :size="13" class="text-v2-muted" />
                    <span>重命名</span>
                  </button>
                  <button
                    type="button"
                    class="w-full text-left flex items-center gap-7px px-9px py-6px rounded-6px border-0 bg-transparent hover:bg-v2-sidebar text-12px text-v2-ink cursor-pointer disabled:opacity-50"
                    :data-testid="`v2-host-toggle-${host.hostId}`"
                    :aria-label="host.enabled ? '停用 Host' : '启用 Host'"
                    :disabled="busyHostId === host.hostId"
                    @click="handleToggleHostEnabled(host)">
                    <Power :size="13" class="text-v2-muted" />
                    <span>{{ host.enabled ? '停用 Host' : '启用 Host' }}</span>
                  </button>
                  <button
                    type="button"
                    class="w-full text-left flex items-center gap-7px px-9px py-6px rounded-6px border-0 bg-transparent hover:bg-v2-warn-bg text-12px text-v2-warn cursor-pointer disabled:opacity-50"
                    :data-testid="`v2-host-rotate-${host.hostId}`"
                    aria-label="轮换 Host 密钥"
                    :disabled="busyHostId === host.hostId"
                    @click="handleRotateHostSecret(host)">
                    <KeyRound :size="13" />
                    <span>轮换密钥</span>
                  </button>
                  <div class="h-1px bg-v2-border my-2px" />
                  <button
                    type="button"
                    class="w-full text-left flex items-center gap-7px px-9px py-6px rounded-6px border-0 bg-transparent hover:bg-#fef2f2 text-12px text-v2-danger cursor-pointer"
                    :data-testid="`v2-host-delete-${host.hostId}`"
                    aria-label="删除 Host"
                    @click="requestDeleteHost(host.hostId)">
                    <Trash2 :size="13" />
                    <span>删除 Host</span>
                  </button>
                </div>
              </div>
            </div>

            <!-- 删除 Host 二次确认 -->
            <div
              v-if="confirmDeleteHostId === host.hostId"
              class="p-10px rounded-8px bg-#fef2f2 border border-solid border-#fecaca flex flex-col gap-8px"
              :data-testid="`v2-host-delete-box-${host.hostId}`"
              @click.stop>
              <div class="text-11px text-#991b1b leading-normal">
                确认删除 Host「{{ host.displayName }}」？该 Host 下所有 Bot
                将被级联软删除，但宿主机上的本地工作目录文件会保留。
              </div>
              <div class="flex items-center gap-6px">
                <button
                  type="button"
                  class="px-10px py-4px rounded-6px bg-v2-danger text-white border-0 text-11px font-500 cursor-pointer"
                  :data-testid="`v2-host-delete-confirm-${host.hostId}`"
                  aria-label="确认删除 Host"
                  :disabled="busyHostId === host.hostId"
                  @click="handleConfirmDeleteHost(host.hostId)">
                  确认删除
                </button>
                <button
                  type="button"
                  class="px-10px py-4px rounded-6px border border-solid border-v2-border bg-v2-canvas text-11px text-v2-ink cursor-pointer"
                  :data-testid="`v2-host-delete-cancel-${host.hostId}`"
                  aria-label="取消删除 Host"
                  @click="confirmDeleteHostId = null">
                  取消
                </button>
              </div>
            </div>
          </article>
        </div>
      </aside>

      <!-- 右栏：选中 Host 的 Bot 卡片列表（永不被右侧 500px 浮层抽屉挤压） -->
      <section
        class="v2-scroll flex-1 min-w-0 h-full overflow-y-auto p-20px flex flex-col gap-16px box-border bg-v2-canvas"
        data-testid="v2-bot-column">
        <div
          v-if="!selectedHost"
          class="flex-1 flex flex-col items-center justify-center gap-10px text-13px text-v2-muted"
          data-testid="v2-bot-no-host-selected">
          <Server :size="26" class="text-v2-muted/60" />
          <span>请在左侧选择或新建一个 Host 以管理其下的 Bot。</span>
        </div>

        <template v-else>
          <!-- 选中 Host 顶部标题与主操作栏 -->
          <header
            class="flex items-center justify-between gap-12px flex-wrap border-b border-solid border-v2-border pb-14px">
            <div class="min-w-0">
              <div class="flex items-center gap-10px flex-wrap">
                <h2 class="text-18px font-700 m-0 text-v2-ink truncate" data-testid="v2-selected-host-title">
                  {{ selectedHost.displayName }}
                </h2>
                <span
                  class="inline-flex items-center gap-4px px-8px py-2px rounded-full text-11px font-600"
                  :class="selectedHost.online ? 'bg-#ecfdf5 text-#047857' : 'bg-v2-rail text-v2-muted'">
                  <span v-if="selectedHost.online" class="w-6px h-6px rounded-full bg-v2-online" />
                  <span>{{ selectedHost.online ? '在线' : '离线' }}</span>
                </span>
                <span class="text-12px text-v2-muted font-v2-mono">
                  {{ formatHostOsArch(selectedHost.osPlatform, selectedHost.osArch) }} · 已安装
                  {{ getInstalledFrameworks(selectedHost).length }} 个框架
                </span>
              </div>
              <div
                v-if="!selectedHost.online"
                class="text-12px text-v2-warn mt-6px"
                data-testid="v2-bot-create-disabled-reason">
                请先启动并连接 Host 后再创建 Bot（已有 Bot 仍可在离线时编辑或删除）。
              </div>
            </div>
            <div class="flex items-center gap-8px shrink-0">
              <button
                type="button"
                class="inline-flex items-center gap-5px px-12px py-7px rounded-8px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-ink hover:border-v2-accent cursor-pointer disabled:opacity-50 transition-colors"
                data-testid="v2-selected-host-scan"
                aria-label="刷新扫描当前 Host"
                :disabled="Boolean(botStore.scanningHostIds[selectedHost.hostId])"
                @click="handleScanHost(selectedHost)">
                <RefreshCw :size="13" />
                <span>{{ botStore.scanningHostIds[selectedHost.hostId] ? '扫描中...' : '刷新扫描' }}</span>
              </button>
              <button
                type="button"
                class="inline-flex items-center gap-5px px-14px py-7px rounded-8px bg-v2-accent hover:bg-v2-accent-hover text-white border-0 text-12px font-600 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
                data-testid="v2-bot-open-create"
                aria-label="新建 Bot"
                :disabled="!selectedHost.online"
                @click="openCreateBotForm">
                <Plus :size="14" />
                <span>新建 Bot</span>
              </button>
            </div>
          </header>

          <!-- 选中 Host 下的 Bot 列表 -->
          <div
            v-if="botStore.loadingBots && selectedHostBots.length === 0"
            class="py-32px text-center text-13px text-v2-muted"
            data-testid="v2-bot-loading">
            正在加载 Bot 列表...
          </div>

          <div
            v-else-if="selectedHostBots.length === 0"
            class="py-36px text-center text-13px text-v2-muted border border-dashed border-v2-border rounded-12px bg-v2-sidebar/60"
            data-testid="v2-bot-empty">
            该 Host 下暂无 Bot，点击右上角「新建 Bot」创建。
          </div>

          <div v-else class="flex flex-col gap-12px" data-testid="v2-bot-list">
            <article
              v-for="bot in selectedHostBots"
              :key="bot.botId"
              class="relative border border-solid border-v2-border rounded-12px p-16px flex flex-col gap-10px bg-v2-canvas hover:border-v2-ai-bar transition-colors"
              :data-testid="`v2-bot-item-${bot.botId}`">
              <div class="flex items-start justify-between gap-14px flex-wrap">
                <div class="flex items-start gap-12px min-w-0 flex-1">
                  <div
                    class="w-40px h-40px rounded-10px flex items-center justify-center overflow-hidden text-15px font-600 shrink-0"
                    :class="
                      bot.enabled
                        ? 'bg-v2-ai-bg text-v2-accent border border-solid border-v2-ai-border'
                        : 'bg-v2-rail text-v2-muted'
                    ">
                    <img
                      v-if="resolveBotAvatar(bot.avatarUrl)"
                      :src="resolveBotAvatar(bot.avatarUrl)!"
                      :alt="bot.displayName"
                      class="w-full h-full object-cover"
                      :data-testid="`v2-bot-avatar-${bot.botId}`" />
                    <Bot v-else :size="20" />
                  </div>

                  <div class="min-w-0 flex-1">
                    <div class="flex items-center gap-6px flex-wrap">
                      <span class="text-15px font-600 text-v2-ink truncate" :data-testid="`v2-bot-name-${bot.botId}`">
                        {{ bot.displayName }}
                      </span>
                      <span
                        class="px-7px py-2px rounded-6px text-11px font-500"
                        :class="bot.enabled ? 'bg-v2-active text-v2-ai-ink' : 'bg-v2-rail text-v2-muted'"
                        :data-testid="`v2-bot-status-${bot.botId}`">
                        {{ bot.enabled ? '已启用' : '已停用' }}
                      </span>
                      <span
                        class="px-6px py-2px rounded-6px bg-v2-sidebar border border-solid border-v2-border font-v2-mono text-11px text-v2-muted"
                        :data-testid="`v2-bot-version-${bot.botId}`">
                        v{{ bot.configVersion }}
                      </span>
                      <span
                        v-if="!bot.frameworkId"
                        class="px-7px py-2px rounded-6px bg-v2-warn-bg border border-solid border-v2-warn-border text-v2-warn text-11px font-500"
                        :data-testid="`v2-bot-framework-tag-${bot.botId}`">
                        未配置框架
                      </span>
                    </div>

                    <!-- 框架 · 模型 · 思考强度 + 账号 ID -->
                    <div class="flex items-center gap-8px flex-wrap mt-6px font-v2-mono text-12px text-v2-muted">
                      <span v-if="bot.frameworkId" :data-testid="`v2-bot-framework-tag-${bot.botId}`">
                        {{ bot.frameworkId }}
                      </span>
                      <template v-if="bot.modelId">
                        <span v-if="bot.frameworkId">·</span>
                        <span :data-testid="`v2-bot-model-tag-${bot.botId}`">{{ bot.modelId }}</span>
                      </template>
                      <template v-if="bot.reasoningEffort">
                        <span>·</span>
                        <span :data-testid="`v2-bot-effort-tag-${bot.botId}`">{{ bot.reasoningEffort }}</span>
                      </template>

                      <span
                        class="inline-flex items-center gap-4px px-7px py-2px rounded-6px bg-v2-sidebar border border-solid border-v2-border text-11px">
                        <code class="break-all select-all" :data-testid="`v2-bot-account-id-${bot.botId}`">
                          {{ bot.botId }}
                        </code>
                        <button
                          type="button"
                          class="border-0 bg-transparent p-0 text-v2-muted hover:text-v2-accent inline-flex items-center cursor-pointer"
                          :data-testid="`v2-bot-copy-id-${bot.botId}`"
                          aria-label="复制 Bot 账号 ID"
                          title="复制 ID"
                          @click="copyBotId(bot.botId)">
                          <Copy :size="11" />
                        </button>
                      </span>
                    </div>

                    <div
                      v-if="bot.description?.trim()"
                      class="text-13px text-v2-muted mt-8px leading-relaxed line-clamp-2 break-words"
                      :data-testid="`v2-bot-description-${bot.botId}`">
                      {{ bot.description.trim() }}
                    </div>

                    <!-- 3 档共享策略（卡片直选，单击立即 PATCH，无确认框） -->
                    <div class="flex items-center gap-8px flex-wrap mt-10px" @click.stop>
                      <span class="text-11px text-v2-muted">共享策略</span>
                      <div
                        class="inline-flex items-center rounded-8px border border-solid border-v2-border bg-v2-sidebar p-2px gap-2px"
                        role="group"
                        :aria-label="`${bot.displayName} 共享策略`"
                        :data-testid="`v2-bot-share-policy-${bot.botId}`">
                        <button
                          v-for="opt in sharePolicyOptions"
                          :key="opt.value"
                          type="button"
                          class="px-8px py-3px rounded-6px border-0 text-11px cursor-pointer transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                          :class="
                            normalizeBotSharePolicy(bot.sharePolicy) === opt.value
                              ? 'bg-v2-canvas text-v2-accent font-600 shadow-[0_1px_2px_rgba(15,23,42,0.06)]'
                              : 'bg-transparent text-v2-muted hover:text-v2-ink'
                          "
                          :aria-pressed="normalizeBotSharePolicy(bot.sharePolicy) === opt.value"
                          :data-testid="`v2-bot-share-policy-${bot.botId}-${opt.value}`"
                          :disabled="Boolean(updatingSharePolicyByBotId[bot.botId])"
                          @click="handleSelectSharePolicy(bot, opt.value)">
                          {{ opt.label }}
                        </button>
                      </div>
                      <span
                        v-if="sharePolicyErrorByBotId[bot.botId]"
                        class="text-11px text-v2-danger break-words"
                        :data-testid="`v2-bot-share-policy-error-${bot.botId}`">
                        {{ sharePolicyErrorByBotId[bot.botId] }}
                      </span>
                    </div>
                  </div>
                </div>

                <!-- Bot 卡片右侧清晰主操作 + ··· 溢出菜单 -->
                <div class="flex items-center gap-6px shrink-0 flex-wrap" @click.stop>
                  <button
                    v-if="bot.enabled && !isBotFriend(bot.botId)"
                    type="button"
                    class="px-11px py-6px rounded-8px bg-v2-active hover:bg-v2-ai-border text-v2-ai-ink border-0 text-12px font-500 cursor-pointer disabled:opacity-50 transition-colors"
                    :data-testid="`v2-bot-add-friend-${bot.botId}`"
                    aria-label="添加为好友"
                    :disabled="busyBotId === bot.botId"
                    @click="handleAddFriend(bot)">
                    {{ addingFriendId === bot.botId ? '添加中...' : '加好友' }}
                  </button>
                  <template v-else-if="isBotFriend(bot.botId)">
                    <span
                      class="px-8px py-5px rounded-8px border border-solid border-#a7f3d0 bg-#ecfdf5 text-11px text-#047857 font-600"
                      :data-testid="`v2-bot-friend-badge-${bot.botId}`">
                      已是好友
                    </span>
                    <button
                      type="button"
                      class="px-11px py-6px rounded-8px bg-v2-active hover:bg-v2-ai-border text-v2-ai-ink border-0 text-12px font-500 cursor-pointer transition-colors"
                      :data-testid="`v2-bot-chat-${bot.botId}`"
                      aria-label="与该 Bot 发起私聊"
                      @click="$emit('start-direct', bot.botId)">
                      发起私聊
                    </button>
                  </template>

                  <button
                    type="button"
                    class="px-11px py-6px rounded-8px border border-solid border-v2-border bg-v2-canvas hover:border-v2-accent text-12px text-v2-ink cursor-pointer transition-colors"
                    :data-testid="`v2-bot-access-${bot.botId}`"
                    aria-label="共享管理"
                    @click="openBotAccess(bot)">
                    共享管理
                  </button>
                  <button
                    type="button"
                    class="px-11px py-6px rounded-8px border border-solid border-v2-border bg-v2-canvas hover:border-v2-accent text-12px text-v2-ink cursor-pointer transition-colors"
                    :data-testid="`v2-bot-edit-${bot.botId}`"
                    aria-label="编辑 Bot 配置"
                    @click="openEditBotForm(bot)">
                    配置
                  </button>
                  <button
                    type="button"
                    class="px-10px py-6px rounded-8px border-0 bg-transparent hover:bg-v2-sidebar text-12px text-v2-muted hover:text-v2-ink cursor-pointer transition-colors"
                    :data-testid="`v2-bot-history-${bot.botId}`"
                    aria-label="查看执行历史"
                    @click="openHistory(bot)">
                    执行历史
                  </button>

                  <div class="relative">
                    <button
                      type="button"
                      class="w-30px h-30px rounded-8px border-0 bg-transparent text-v2-muted hover:bg-v2-sidebar hover:text-v2-ink flex items-center justify-center cursor-pointer"
                      :data-testid="`v2-bot-more-${bot.botId}`"
                      aria-label="更多 Bot 操作"
                      title="更多操作"
                      @click.stop="toggleBotMenu(bot.botId)">
                      <MoreHorizontal :size="16" />
                    </button>
                    <div
                      v-if="openBotMenuId === bot.botId"
                      class="absolute right-0 top-34px z-20 min-w-128px rounded-10px bg-v2-canvas border border-solid border-v2-border shadow-[0_12px_32px_rgba(15,23,42,0.08)] p-4px flex flex-col gap-2px"
                      :data-testid="`v2-bot-menu-${bot.botId}`">
                      <button
                        type="button"
                        class="w-full text-left flex items-center gap-7px px-9px py-6px rounded-6px border-0 bg-transparent hover:bg-v2-sidebar text-12px text-v2-ink cursor-pointer disabled:opacity-50"
                        :data-testid="`v2-bot-toggle-${bot.botId}`"
                        :aria-label="bot.enabled ? '停用 Bot' : '启用 Bot'"
                        :disabled="busyBotId === bot.botId"
                        @click="handleToggleBotEnabled(bot)">
                        <Power :size="13" class="text-v2-muted" />
                        <span>{{ bot.enabled ? '停用' : '启用' }}</span>
                      </button>
                      <button
                        type="button"
                        class="w-full text-left flex items-center gap-7px px-9px py-6px rounded-6px border-0 bg-transparent hover:bg-#fef2f2 text-12px text-v2-danger cursor-pointer"
                        :data-testid="`v2-bot-delete-${bot.botId}`"
                        aria-label="删除 Bot"
                        @click="requestDeleteBot(bot.botId)">
                        <Trash2 :size="13" />
                        <span>删除 Bot</span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              <!-- 删除 Bot 二次确认 -->
              <div
                v-if="confirmDeleteBotId === bot.botId"
                class="p-10px rounded-8px bg-#fef2f2 border border-solid border-#fecaca flex flex-col gap-8px"
                :data-testid="`v2-bot-delete-box-${bot.botId}`">
                <div class="text-12px text-#991b1b">
                  确认软删除 Bot「{{ bot.displayName }}」？删除后将无法再触发（宿主机工作目录文件会保留）。
                </div>
                <div class="flex items-center gap-8px">
                  <button
                    type="button"
                    class="px-10px py-5px rounded-6px bg-v2-danger text-white border-0 text-12px font-500 cursor-pointer"
                    :data-testid="`v2-bot-delete-confirm-${bot.botId}`"
                    aria-label="确认删除 Bot"
                    :disabled="busyBotId === bot.botId"
                    @click="handleConfirmDeleteBot(bot.botId)">
                    确认删除
                  </button>
                  <button
                    type="button"
                    class="px-10px py-5px rounded-6px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-ink cursor-pointer"
                    :data-testid="`v2-bot-delete-cancel-${bot.botId}`"
                    aria-label="取消删除 Bot"
                    @click="confirmDeleteBotId = null">
                    取消
                  </button>
                </div>
              </div>
            </article>
          </div>
        </template>
      </section>
    </div>

    <!-- 500px 右侧浮层抽屉：新建 / 编辑 Bot 3 级联动配置（绝不挤压下方 Bot 列表） -->
    <div
      v-if="formMode !== null"
      class="absolute inset-0 z-30 bg-[rgba(15,23,42,0.20)] flex justify-end"
      data-testid="v2-bot-config-drawer-backdrop"
      @click.self="closeBotForm">
      <form
        class="w-500px max-w-full h-full bg-v2-canvas border-l border-solid border-v2-border shadow-[0_12px_32px_rgba(15,23,42,0.08)] flex flex-col box-border"
        data-testid="v2-bot-form"
        @submit.prevent="requestSubmitBotForm">
        <!-- 抽屉顶栏 -->
        <header
          class="px-20px py-16px border-b border-solid border-v2-border flex items-start justify-between gap-10px shrink-0">
          <div class="min-w-0">
            <div class="flex items-center gap-8px">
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
            <div v-if="selectedHost" class="text-12px text-v2-muted mt-3px">
              所属 Host: {{ selectedHost.displayName }}（{{ selectedHost.online ? '在线' : '离线' }}）
            </div>
          </div>
          <button
            type="button"
            class="w-30px h-30px rounded-8px border-0 bg-transparent text-v2-muted hover:bg-v2-sidebar hover:text-v2-ink flex items-center justify-center cursor-pointer shrink-0"
            aria-label="关闭配置抽屉"
            @click="closeBotForm">
            <X :size="16" />
          </button>
        </header>

        <!-- 抽屉滚动表单区 -->
        <div class="v2-scroll flex-1 overflow-y-auto px-20px py-18px flex flex-col gap-16px">
          <!-- 头像与启用开关行 -->
          <div class="flex items-center justify-between gap-10px flex-wrap">
            <div class="flex items-center gap-10px">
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
                  未登录{{
                    selectedInstalledFramework.authDetail ? `（${selectedInstalledFramework.authDetail}）` : ''
                  }}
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
              <div class="flex items-center gap-8px">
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

        <!-- 抽屉底部操作栏 -->
        <footer
          class="px-20px py-14px border-t border-solid border-v2-border bg-v2-canvas flex items-center justify-end gap-8px shrink-0">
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

    <!-- 500px 右侧浮层抽屉：Bot 共享管理（停用 Bot 亦可查看并撤权，无确认弹窗） -->
    <div
      v-if="botStore.accessBotId"
      class="absolute inset-0 z-30 bg-[rgba(15,23,42,0.20)] flex justify-end"
      data-testid="v2-bot-access-backdrop"
      @click.self="closeBotAccess">
      <aside
        class="w-500px max-w-full h-full bg-v2-canvas border-l border-solid border-v2-border shadow-[0_12px_32px_rgba(15,23,42,0.08)] flex flex-col box-border"
        data-testid="v2-bot-access-panel">
        <header
          class="px-20px py-16px border-b border-solid border-v2-border flex items-start justify-between gap-10px shrink-0">
          <div class="min-w-0">
            <h3 class="text-16px font-700 m-0 text-v2-ink truncate">共享管理（{{ accessBotLabel }}）</h3>
            <div class="text-11px text-v2-muted mt-3px">
              查看并即时撤销该 Bot 的外部好友与已加入群聊权限（停用状态亦可操作）。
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
              type="button"
              class="w-30px h-30px rounded-8px border-0 bg-transparent text-v2-muted hover:bg-v2-sidebar hover:text-v2-ink flex items-center justify-center cursor-pointer"
              data-testid="v2-bot-access-close"
              aria-label="关闭共享管理"
              @click="closeBotAccess">
              <X :size="16" />
            </button>
          </div>
        </header>

        <div class="v2-scroll flex-1 overflow-y-auto px-20px py-16px flex flex-col gap-16px">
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
                  class="flex items-start justify-between gap-10px p-10px rounded-10px bg-v2-sidebar border border-solid border-v2-border"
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
                  class="flex items-start justify-between gap-10px p-10px rounded-10px bg-v2-sidebar border border-solid border-v2-border"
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

    <!-- 500px 右侧浮层抽屉：主人在线只读执行历史（纯内存，不落盘，绝不挤压列表） -->
    <div
      v-if="botStore.historyBotId"
      class="absolute inset-0 z-30 bg-[rgba(15,23,42,0.20)] flex justify-end"
      data-testid="v2-bot-history-backdrop"
      @click.self="botStore.clearHistory()">
      <aside
        class="w-500px max-w-full h-full bg-v2-canvas border-l border-solid border-v2-border shadow-[0_12px_32px_rgba(15,23,42,0.08)] flex flex-col box-border"
        data-testid="v2-bot-history-panel">
        <header
          class="px-20px py-16px border-b border-solid border-v2-border flex items-start justify-between gap-10px shrink-0">
          <div class="min-w-0">
            <h3 class="text-16px font-700 m-0 text-v2-ink truncate">执行历史（{{ historyBotLabel }}）</h3>
            <div class="text-11px text-v2-muted mt-3px">
              仅当前主人内存态只读浏览，切换账号或退出即刻清空，不落本地磁盘。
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
              type="button"
              class="w-30px h-30px rounded-8px border-0 bg-transparent text-v2-muted hover:bg-v2-sidebar hover:text-v2-ink flex items-center justify-center cursor-pointer"
              data-testid="v2-bot-history-close"
              aria-label="关闭执行历史浏览"
              @click="botStore.clearHistory()">
              <X :size="16" />
            </button>
          </div>
        </header>

        <div class="v2-scroll flex-1 overflow-y-auto px-20px py-16px flex flex-col gap-16px">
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
                <div v-if="sess.roomId" class="font-v2-mono text-11px text-v2-muted mt-2px">
                  房间：{{ sess.roomId }}
                </div>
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
            <div class="text-12px font-600 text-v2-muted break-all">
              轮次记录：{{ botStore.selectedHistoryRoomKey }}
            </div>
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
                <div v-if="turn.text" class="text-13px text-v2-ink leading-normal whitespace-pre-wrap break-words">
                  {{ turn.text }}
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
  </section>
</template>

<script setup lang="ts">
import {
  AlertTriangle,
  Bot,
  Copy,
  KeyRound,
  MoreHorizontal,
  Pencil,
  Plus,
  Power,
  RefreshCw,
  Server,
  Trash2,
  X
} from 'lucide-vue-next'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { resolveV2Endpoints } from '@/config/deployment'
import { resolveAvatarDisplayUrl } from '@/core/api'
import { copyTextToClipboard } from '@/core/clipboard'
import { getV2CoreContext } from '@/core/context'
import {
  formatHostRpcError,
  makeHostFrameworkKey,
  resolveHistorySessionRoomKey,
  useV2BotStore
} from '@/core/stores/bot'
import { useV2ContactsStore } from '@/core/stores/contacts'
import { useV2SessionStore } from '@/core/stores/session'
import {
  type BotDetail,
  type BotSharePolicy,
  type FrameworkModelDto,
  type HostFrameworkDto,
  type HostSummary,
  normalizeBotSharePolicy
} from '@/core/types'
import { MAX_AVATAR_BYTES, type PickedFile } from '@/platform/contracts/file'
import { SessionEpochStaleError } from '@/platform/contracts/http'

defineEmits<(e: 'start-direct', botId: string) => void>()

const sessionStore = useV2SessionStore()
const botStore = useV2BotStore()
const contactsStore = useV2ContactsStore()

const feedback = ref<string | null>(null)
const actionError = ref<string | null>(null)

// 溢出菜单状态
const openHostMenuId = ref<string | null>(null)
const openBotMenuId = ref<string | null>(null)

const closeOverflowMenus = () => {
  openHostMenuId.value = null
  openBotMenuId.value = null
}

const toggleHostMenu = (hostId: string) => {
  openBotMenuId.value = null
  openHostMenuId.value = openHostMenuId.value === hostId ? null : hostId
}

const toggleBotMenu = (botId: string) => {
  openHostMenuId.value = null
  openBotMenuId.value = openBotMenuId.value === botId ? null : botId
}

// Host 操作态
const showCreateHostForm = ref(false)
const createHostName = ref('')
const creatingHost = ref(false)
const busyHostId = ref<string | null>(null)
const renamingHostId = ref<string | null>(null)
const renameHostInput = ref('')
const confirmDeleteHostId = ref<string | null>(null)

// Bot 操作态与统一保存表单态
const submitting = ref(false)
const busyBotId = ref<string | null>(null)
const addingFriendId = ref<string | null>(null)
const confirmDeleteBotId = ref<string | null>(null)
const updatingSharePolicyByBotId = ref<Record<string, boolean>>({})
const sharePolicyErrorByBotId = ref<Record<string, string>>({})
const accessActionError = ref<string | null>(null)

const sharePolicyOptions: Array<{ value: BotSharePolicy; label: string }> = [
  { value: 'PRIVATE', label: '私有' },
  { value: 'APPROVAL', label: '需审批' },
  { value: 'PUBLIC', label: '公开' }
]

const formMode = ref<'create' | 'edit' | null>(null)
const editingBotId = ref<string | null>(null)
const editingConfigVersion = ref<string | null>(null)
const editingOriginalDescription = ref<string | null>(null)
const editingOriginalPersona = ref('')
const editingOriginalSharePolicy = ref<BotSharePolicy>('PRIVATE')
const editingOriginalFrameworkId = ref<string | null>(null)
const editingOriginalModelId = ref<string | null>(null)
const editingOriginalEffort = ref<string | null>(null)

const formDisplayName = ref('')
const formDescription = ref('')
const formPersona = ref('')
const formSharePolicy = ref<BotSharePolicy>('PRIVATE')
const formEnabled = ref(true)
const formAvatarUrl = ref<string | null>(null)
const formAvatarCleared = ref(false)
const pendingAvatarFile = ref<PickedFile | null>(null)
const formFrameworkId = ref('')
const formModelId = ref('')
const formReasoningEffort = ref('')
const showFrameworkSwitchConfirm = ref(false)

const selectedHost = computed(() => botStore.selectedHost)
const selectedHostBots = computed(() => botStore.selectedHostBots)

const apiBaseUrl = computed(() => {
  try {
    const ctx = getV2CoreContext()
    return resolveV2Endpoints({ runtimePlatform: ctx.platform.runtime.runtimePlatform }).apiBaseUrl
  } catch {
    return '/api'
  }
})

const resolveBotAvatar = (avatarUrl: string | null | undefined): string | null => {
  return resolveAvatarDisplayUrl(avatarUrl, apiBaseUrl.value)
}

const formAvatarPreviewUrl = computed<string | null>(() => {
  if (formAvatarCleared.value) return null
  return resolveBotAvatar(formAvatarUrl.value)
})

const getInstalledFrameworks = (host: HostSummary): HostFrameworkDto[] => {
  return (host.frameworks ?? []).filter((fw) => fw.installed === true)
}

const installedFrameworksForSelectedHost = computed<HostFrameworkDto[]>(() => {
  if (!selectedHost.value) return []
  return getInstalledFrameworks(selectedHost.value)
})

const selectedInstalledFramework = computed<HostFrameworkDto | null>(() => {
  if (!formFrameworkId.value) return null
  return installedFrameworksForSelectedHost.value.find((fw) => fw.id === formFrameworkId.value) ?? null
})

const isSavedFrameworkUnavailable = computed(() => {
  return Boolean(formFrameworkId.value && !selectedInstalledFramework.value)
})

const currentModelsKey = computed(() => {
  if (!selectedHost.value || !formFrameworkId.value) return null
  return makeHostFrameworkKey(selectedHost.value.hostId, formFrameworkId.value)
})

const currentModels = computed<FrameworkModelDto[]>(() => {
  if (!currentModelsKey.value) return []
  return botStore.modelsCacheByHostFramework[currentModelsKey.value]?.models ?? []
})

const loadingCurrentModels = computed(() => {
  if (!currentModelsKey.value) return false
  return Boolean(botStore.loadingModelsByKey[currentModelsKey.value])
})

const currentModelsError = computed(() => {
  if (!currentModelsKey.value) return null
  return botStore.modelsErrorByKey[currentModelsKey.value] ?? null
})

const ungroupedCurrentModels = computed(() => currentModels.value.filter((m) => !m.provider?.trim()))

const groupedCurrentModels = computed<Array<{ provider: string; models: FrameworkModelDto[] }>>(() => {
  const byProvider = new Map<string, FrameworkModelDto[]>()
  for (const model of currentModels.value) {
    const provider = model.provider?.trim()
    if (!provider) continue
    const list = byProvider.get(provider) ?? []
    list.push(model)
    byProvider.set(provider, list)
  }
  return Array.from(byProvider.entries()).map(([provider, models]) => ({ provider, models }))
})

const selectedModelDto = computed<FrameworkModelDto | null>(() => {
  if (!formModelId.value) return null
  return currentModels.value.find((m) => m.id === formModelId.value) ?? null
})

const availableEffortLevels = computed<string[]>(() => {
  const levels = selectedModelDto.value?.effortLevels
  if (!Array.isArray(levels) || levels.length === 0) return []
  return levels.filter((lvl) => typeof lvl === 'string' && lvl.trim().length > 0)
})

const historyBotLabel = computed(() => {
  const id = botStore.historyBotId
  if (!id) return ''
  return botStore.bots.find((b) => b.botId === id)?.displayName || id
})

const accessBotLabel = computed(() => {
  const id = botStore.accessBotId
  if (!id) return ''
  return botStore.bots.find((b) => b.botId === id)?.displayName || id
})

const isBotFriend = (botId: string) => Boolean(contactsStore.contactByUserId[botId])

const resolveHostBotCount = (host: HostSummary): number => {
  if (botStore.botsLoaded) {
    return (botStore.botsByHostId[host.hostId] ?? []).length
  }
  return host.botCount
}

const formatHostOsArch = (osPlatform: string | null | undefined, osArch: string | null | undefined): string => {
  const rawOs = (osPlatform || '').trim().toLowerCase()
  const osLabel =
    rawOs === 'win32' || rawOs === 'windows'
      ? 'Windows'
      : rawOs === 'darwin' || rawOs === 'macos'
        ? 'macOS'
        : rawOs === 'linux'
          ? 'Linux'
          : (osPlatform || '').trim()
  const archLabel = (osArch || '').trim()
  const combined = [osLabel, archLabel].filter(Boolean).join(' ')
  return combined || '待连接上报'
}

const formatFrameworkOptionLabel = (fw: HostFrameworkDto): string => {
  const parts = [fw.displayName]
  if (fw.version) parts.push(`v${fw.version}`)
  if (fw.authStatus === 'logged_out') parts.push('(未登录)')
  return parts.join(' ')
}

const formatModelOptionLabel = (model: FrameworkModelDto): string => {
  if (model.disabledReason) {
    return `${model.label}（不可用：${model.disabledReason}）`
  }
  return model.label
}

const resetLocalUiState = () => {
  feedback.value = null
  actionError.value = null
  closeOverflowMenus()
  showCreateHostForm.value = false
  createHostName.value = ''
  creatingHost.value = false
  busyHostId.value = null
  renamingHostId.value = null
  renameHostInput.value = ''
  confirmDeleteHostId.value = null
  submitting.value = false
  busyBotId.value = null
  addingFriendId.value = null
  confirmDeleteBotId.value = null
  updatingSharePolicyByBotId.value = {}
  sharePolicyErrorByBotId.value = {}
  accessActionError.value = null
  closeBotForm()
}

const closeBotForm = () => {
  formMode.value = null
  editingBotId.value = null
  editingConfigVersion.value = null
  editingOriginalDescription.value = null
  editingOriginalPersona.value = ''
  editingOriginalSharePolicy.value = 'PRIVATE'
  editingOriginalFrameworkId.value = null
  editingOriginalModelId.value = null
  editingOriginalEffort.value = null
  formDisplayName.value = ''
  formDescription.value = ''
  formPersona.value = ''
  formSharePolicy.value = 'PRIVATE'
  formEnabled.value = true
  formAvatarUrl.value = null
  formAvatarCleared.value = false
  pendingAvatarFile.value = null
  formFrameworkId.value = ''
  formModelId.value = ''
  formReasoningEffort.value = ''
  showFrameworkSwitchConfirm.value = false
}

const handleGlobalKeydown = (event: KeyboardEvent) => {
  if (event.key !== 'Escape') return
  if (openHostMenuId.value || openBotMenuId.value) {
    closeOverflowMenus()
    return
  }
  if (formMode.value !== null) {
    closeBotForm()
    return
  }
  if (botStore.accessBotId) {
    closeBotAccess()
    return
  }
  if (botStore.historyBotId) {
    botStore.clearHistory()
  }
}

watch(
  () => sessionStore.sessionEpoch,
  () => {
    resetLocalUiState()
  }
)

onMounted(() => {
  window.addEventListener('keydown', handleGlobalKeydown)
  if (sessionStore.isAuthenticated) {
    void botStore.loadHostsAndBots().catch(() => {})
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleGlobalKeydown)
  botStore.clearIssuedHostSecret()
})

const refreshAll = async () => {
  feedback.value = null
  actionError.value = null
  try {
    await botStore.loadHostsAndBots()
  } catch (error) {
    actionError.value = formatHostRpcError(error)
  }
}

const handleSelectHost = (hostId: string) => {
  closeOverflowMenus()
  if (botStore.selectedHostId !== hostId) {
    closeBotForm()
    confirmDeleteBotId.value = null
  }
  botStore.selectHost(hostId)
}

// === Host 操作 ===

const openCreateHostForm = () => {
  closeOverflowMenus()
  feedback.value = null
  actionError.value = null
  createHostName.value = ''
  showCreateHostForm.value = true
}

const submitCreateHost = async () => {
  if (creatingHost.value || !createHostName.value.trim()) return
  creatingHost.value = true
  feedback.value = null
  actionError.value = null
  try {
    const created = await botStore.createHost({ displayName: createHostName.value })
    showCreateHostForm.value = false
    createHostName.value = ''
    closeBotForm()
    feedback.value = `已创建 Host「${created.host.displayName}」，请妥善保存一次性密钥`
  } catch (error) {
    actionError.value = formatHostRpcError(error)
  } finally {
    creatingHost.value = false
  }
}

const startRenameHost = (host: HostSummary) => {
  closeOverflowMenus()
  renamingHostId.value = host.hostId
  renameHostInput.value = host.displayName
}

const submitRenameHost = async (hostId: string) => {
  if (busyHostId.value || !renameHostInput.value.trim()) return
  busyHostId.value = hostId
  feedback.value = null
  actionError.value = null
  try {
    const updated = await botStore.updateHost(hostId, { displayName: renameHostInput.value })
    renamingHostId.value = null
    feedback.value = `已将 Host 重命名为「${updated.displayName}」`
  } catch (error) {
    actionError.value = formatHostRpcError(error)
  } finally {
    busyHostId.value = null
  }
}

const handleToggleHostEnabled = async (host: HostSummary) => {
  if (busyHostId.value) return
  closeOverflowMenus()
  busyHostId.value = host.hostId
  feedback.value = null
  actionError.value = null
  try {
    const updated = await botStore.updateHost(host.hostId, { enabled: !host.enabled })
    feedback.value = updated.enabled ? `已启用 Host「${updated.displayName}」` : `已停用 Host「${updated.displayName}」`
  } catch (error) {
    actionError.value = formatHostRpcError(error)
  } finally {
    busyHostId.value = null
  }
}

const handleRotateHostSecret = async (host: HostSummary) => {
  if (busyHostId.value) return
  closeOverflowMenus()
  busyHostId.value = host.hostId
  feedback.value = null
  actionError.value = null
  try {
    await botStore.rotateHostSecret(host.hostId)
    feedback.value = `已轮换 Host「${host.displayName}」密钥，请立即保存新密钥`
  } catch (error) {
    actionError.value = formatHostRpcError(error)
  } finally {
    busyHostId.value = null
  }
}

const requestDeleteHost = (hostId: string) => {
  closeOverflowMenus()
  confirmDeleteHostId.value = hostId
}

const handleScanHost = async (host: HostSummary) => {
  if (botStore.scanningHostIds[host.hostId]) return
  closeOverflowMenus()
  feedback.value = null
  actionError.value = null
  try {
    const scanned = await botStore.scanHost(host.hostId)
    const installedCount = (scanned.frameworks ?? []).filter((fw) => fw.installed).length
    feedback.value = `已完成 Host「${host.displayName}」环境扫描，发现 ${installedCount} 个已安装框架`
  } catch (error) {
    actionError.value = formatHostRpcError(error)
  }
}

const handleConfirmDeleteHost = async (hostId: string) => {
  if (busyHostId.value) return
  busyHostId.value = hostId
  feedback.value = null
  actionError.value = null
  try {
    await botStore.deleteHost(hostId)
    confirmDeleteHostId.value = null
    closeBotForm()
    feedback.value = 'Host 及所属 Bot 已软删除（宿主机本地工作目录保留）'
  } catch (error) {
    actionError.value = formatHostRpcError(error)
  } finally {
    busyHostId.value = null
  }
}

const copyIssuedHostSecret = async () => {
  const secret = botStore.lastIssuedHostSecret?.hostSecret
  if (!secret) return
  const copied = await copyTextToClipboard(secret)
  feedback.value = copied ? 'Host 密钥已复制到剪贴板' : '复制失败，请手动选中复制'
}

const dismissIssuedHostSecret = () => {
  botStore.clearIssuedHostSecret()
}

// === Bot 表单与 3 级联动 ===

const triggerLoadModels = (hostId: string, frameworkId: string, refresh = false) => {
  if (!hostId || !frameworkId) return
  void botStore.loadFrameworkModels(hostId, frameworkId, { refresh }).catch(() => {})
}

const openCreateBotForm = () => {
  if (!selectedHost.value || !selectedHost.value.online) return
  closeOverflowMenus()
  botStore.clearHistory()
  closeBotAccess()
  feedback.value = null
  actionError.value = null
  formMode.value = 'create'
  editingBotId.value = null
  editingConfigVersion.value = null
  editingOriginalDescription.value = null
  editingOriginalPersona.value = ''
  editingOriginalSharePolicy.value = 'PRIVATE'
  editingOriginalFrameworkId.value = null
  editingOriginalModelId.value = null
  editingOriginalEffort.value = null
  formDisplayName.value = ''
  formDescription.value = ''
  formPersona.value = ''
  formSharePolicy.value = 'PRIVATE'
  formEnabled.value = true
  formAvatarUrl.value = null
  formAvatarCleared.value = false
  pendingAvatarFile.value = null
  formFrameworkId.value = ''
  formModelId.value = ''
  formReasoningEffort.value = ''
  showFrameworkSwitchConfirm.value = false
}

const openEditBotForm = (bot: BotDetail) => {
  closeOverflowMenus()
  botStore.clearHistory()
  closeBotAccess()
  feedback.value = null
  actionError.value = null
  formMode.value = 'edit'
  editingBotId.value = bot.botId
  editingConfigVersion.value = bot.configVersion
  formDisplayName.value = bot.displayName
  const initialDescription = normalizeDraftNullable(bot.description ?? '')
  editingOriginalDescription.value = initialDescription
  formDescription.value = initialDescription ?? ''
  const initialPersona = bot.persona ?? ''
  editingOriginalPersona.value = initialPersona
  formPersona.value = initialPersona
  const initialSharePolicy = normalizeBotSharePolicy(bot.sharePolicy)
  editingOriginalSharePolicy.value = initialSharePolicy
  formSharePolicy.value = initialSharePolicy
  formEnabled.value = bot.enabled
  formAvatarUrl.value = bot.avatarUrl ?? null
  formAvatarCleared.value = false
  pendingAvatarFile.value = null
  editingOriginalFrameworkId.value = bot.frameworkId ?? null
  editingOriginalModelId.value = bot.modelId ?? null
  editingOriginalEffort.value = bot.reasoningEffort ?? null
  formFrameworkId.value = bot.frameworkId ?? ''
  formModelId.value = bot.modelId ?? ''
  formReasoningEffort.value = bot.reasoningEffort ?? ''
  showFrameworkSwitchConfirm.value = false

  if (
    selectedHost.value &&
    bot.frameworkId &&
    installedFrameworksForSelectedHost.value.some((fw) => fw.id === bot.frameworkId)
  ) {
    triggerLoadModels(selectedHost.value.hostId, bot.frameworkId, false)
  }
}

const handleFrameworkChange = (nextFrameworkId: string) => {
  formFrameworkId.value = nextFrameworkId
  formModelId.value = ''
  formReasoningEffort.value = ''
  showFrameworkSwitchConfirm.value = false
  if (
    selectedHost.value &&
    nextFrameworkId &&
    installedFrameworksForSelectedHost.value.some((fw) => fw.id === nextFrameworkId)
  ) {
    triggerLoadModels(selectedHost.value.hostId, nextFrameworkId, false)
  }
}

const handleModelChange = (nextModelId: string) => {
  formModelId.value = nextModelId
  const model = currentModels.value.find((m) => m.id === nextModelId)
  const levels = Array.isArray(model?.effortLevels)
    ? model.effortLevels.filter((lvl) => typeof lvl === 'string' && lvl.trim().length > 0)
    : []
  if (levels.length === 0) {
    formReasoningEffort.value = ''
    return
  }
  if (model?.defaultEffort && levels.includes(model.defaultEffort)) {
    formReasoningEffort.value = model.defaultEffort
  } else {
    formReasoningEffort.value = levels[0]
  }
}

const refreshModelsForCurrentFramework = () => {
  if (!selectedHost.value || !formFrameworkId.value || isSavedFrameworkUnavailable.value) return
  triggerLoadModels(selectedHost.value.hostId, formFrameworkId.value, true)
}

const pickBotAvatar = async () => {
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

const normalizeDraftNullable = (raw: string): string | null => {
  const trimmed = raw.trim()
  return trimmed.length > 0 ? trimmed : null
}

const requestSubmitBotForm = async () => {
  if (submitting.value || !formDisplayName.value.trim()) return
  if (formMode.value === 'edit' && editingBotId.value) {
    const nextFrameworkId = normalizeDraftNullable(formFrameworkId.value)
    if (nextFrameworkId !== editingOriginalFrameworkId.value) {
      showFrameworkSwitchConfirm.value = true
      return
    }
  }
  await executeSubmitBotForm()
}

const confirmFrameworkSwitchAndSave = async () => {
  showFrameworkSwitchConfirm.value = false
  await executeSubmitBotForm()
}

const executeSubmitBotForm = async () => {
  if (submitting.value) return
  submitting.value = true
  feedback.value = null
  actionError.value = null
  try {
    const nextFrameworkId = normalizeDraftNullable(formFrameworkId.value)
    const nextModelId = nextFrameworkId ? normalizeDraftNullable(formModelId.value) : null
    const nextEffort =
      nextFrameworkId && availableEffortLevels.value.length > 0
        ? normalizeDraftNullable(formReasoningEffort.value)
        : nextFrameworkId && formModelId.value === editingOriginalModelId.value
          ? normalizeDraftNullable(formReasoningEffort.value)
          : null

    if (formMode.value === 'create' && selectedHost.value) {
      const normalizedDescription = normalizeDraftNullable(formDescription.value)
      const created = await botStore.createBot({
        hostId: selectedHost.value.hostId,
        displayName: formDisplayName.value,
        description: normalizedDescription,
        persona: formPersona.value,
        sharePolicy: formSharePolicy.value,
        frameworkId: nextFrameworkId,
        modelId: nextModelId,
        reasoningEffort: nextEffort,
        enabled: formEnabled.value,
        avatarFile: pendingAvatarFile.value
      })
      feedback.value = `已创建 Bot「${created.bot.displayName}」(v${created.bot.configVersion})`
      closeBotForm()
    } else if (formMode.value === 'edit' && editingBotId.value) {
      const normalizedDescription = normalizeDraftNullable(formDescription.value)
      const descriptionChanged = normalizedDescription !== editingOriginalDescription.value
      const personaChanged = formPersona.value !== editingOriginalPersona.value
      const sharePolicyChanged = formSharePolicy.value !== editingOriginalSharePolicy.value
      const frameworkChanged = nextFrameworkId !== editingOriginalFrameworkId.value
      const modelChanged = nextModelId !== editingOriginalModelId.value
      const effortChanged = nextEffort !== editingOriginalEffort.value

      const updated = await botStore.updateBot(editingBotId.value, {
        displayName: formDisplayName.value,
        ...(descriptionChanged ? { description: normalizedDescription } : {}),
        ...(personaChanged ? { persona: formPersona.value } : {}),
        ...(sharePolicyChanged ? { sharePolicy: formSharePolicy.value } : {}),
        ...(frameworkChanged
          ? { frameworkId: nextFrameworkId, modelId: nextModelId, reasoningEffort: nextEffort }
          : {}),
        ...(!frameworkChanged && modelChanged ? { modelId: nextModelId } : {}),
        ...(!frameworkChanged && effortChanged ? { reasoningEffort: nextEffort } : {}),
        enabled: formEnabled.value,
        ...(pendingAvatarFile.value
          ? { avatarFile: pendingAvatarFile.value }
          : formAvatarCleared.value
            ? { avatarUrl: null }
            : {})
      })
      editingConfigVersion.value = updated.configVersion
      feedback.value = `已保存 Bot「${updated.displayName}」配置 (v${updated.configVersion})`
      closeBotForm()
    }
  } catch (error) {
    actionError.value = formatHostRpcError(error)
  } finally {
    submitting.value = false
  }
}

// === Bot 行操作 ===

const handleAddFriend = async (bot: BotDetail) => {
  if (!bot.enabled || isBotFriend(bot.botId) || busyBotId.value !== null) return
  closeOverflowMenus()
  const epoch = sessionStore.sessionEpoch
  busyBotId.value = bot.botId
  addingFriendId.value = bot.botId
  feedback.value = null
  actionError.value = null
  try {
    const res = await contactsStore.sendFriendRequest(bot.botId)
    if (sessionStore.sessionEpoch !== epoch) return
    feedback.value = res.autoAccepted
      ? `已将「${bot.displayName}」添加为好友，可在好友列表或此处发起私聊`
      : `已向「${bot.displayName}」发送好友申请`
  } catch (error) {
    if (error instanceof SessionEpochStaleError || sessionStore.sessionEpoch !== epoch) return
    actionError.value = error instanceof Error ? error.message : String(error)
  } finally {
    if (sessionStore.sessionEpoch === epoch) {
      busyBotId.value = null
      addingFriendId.value = null
    }
  }
}

const handleToggleBotEnabled = async (bot: BotDetail) => {
  if (busyBotId.value) return
  closeOverflowMenus()
  busyBotId.value = bot.botId
  feedback.value = null
  actionError.value = null
  try {
    const updated = await botStore.toggleBotEnabled(bot.botId, !bot.enabled)
    feedback.value = updated.enabled ? `已启用「${updated.displayName}」` : `已停用「${updated.displayName}」`
  } catch (error) {
    actionError.value = formatHostRpcError(error)
  } finally {
    busyBotId.value = null
  }
}

const requestDeleteBot = (botId: string) => {
  closeOverflowMenus()
  confirmDeleteBotId.value = botId
}

const handleConfirmDeleteBot = async (botId: string) => {
  if (busyBotId.value) return
  busyBotId.value = botId
  feedback.value = null
  actionError.value = null
  try {
    await botStore.deleteBot(botId)
    confirmDeleteBotId.value = null
    if (editingBotId.value === botId) {
      closeBotForm()
    }
    feedback.value = 'Bot 已软删除'
  } catch (error) {
    actionError.value = formatHostRpcError(error)
  } finally {
    busyBotId.value = null
  }
}

const copyBotId = async (botId: string) => {
  actionError.value = null
  const copied = await copyTextToClipboard(botId)
  feedback.value = copied ? `账号 ID（${botId}）已复制` : '复制失败，请手动选中复制'
}

const handleSelectSharePolicy = async (bot: BotDetail, nextPolicy: BotSharePolicy) => {
  if (updatingSharePolicyByBotId.value[bot.botId]) return
  if (normalizeBotSharePolicy(bot.sharePolicy) === nextPolicy) return
  const epoch = sessionStore.sessionEpoch
  updatingSharePolicyByBotId.value = { ...updatingSharePolicyByBotId.value, [bot.botId]: true }
  if (sharePolicyErrorByBotId.value[bot.botId]) {
    const nextErrors = { ...sharePolicyErrorByBotId.value }
    delete nextErrors[bot.botId]
    sharePolicyErrorByBotId.value = nextErrors
  }
  try {
    await botStore.updateBotSharePolicy(bot.botId, nextPolicy)
  } catch (error) {
    if (error instanceof SessionEpochStaleError || sessionStore.sessionEpoch !== epoch) return
    sharePolicyErrorByBotId.value = {
      ...sharePolicyErrorByBotId.value,
      [bot.botId]: formatHostRpcError(error)
    }
  } finally {
    if (sessionStore.sessionEpoch === epoch) {
      const next = { ...updatingSharePolicyByBotId.value }
      delete next[bot.botId]
      updatingSharePolicyByBotId.value = next
    }
  }
}

const openBotAccess = async (bot: BotDetail) => {
  closeOverflowMenus()
  closeBotForm()
  botStore.clearHistory()
  accessActionError.value = null
  await botStore.loadBotAccess(bot.botId).catch(() => {})
}

const closeBotAccess = () => {
  accessActionError.value = null
  botStore.clearBotAccess()
}

const refreshBotAccess = async () => {
  if (!botStore.accessBotId) return
  accessActionError.value = null
  await botStore.loadBotAccess(botStore.accessBotId).catch(() => {})
}

const isRevokingFriend = (botId: string | null, userId: string): boolean =>
  Boolean(botId && botStore.revokingAccessKeys[`friend:${botId}:${userId}`])

const isRevokingGroup = (botId: string | null, roomId: string): boolean =>
  Boolean(botId && botStore.revokingAccessKeys[`group:${botId}:${roomId}`])

const handleRemoveBotFriend = async (botId: string | null, userId: string) => {
  if (!botId || isRevokingFriend(botId, userId)) return
  accessActionError.value = null
  try {
    await botStore.removeBotFriend(botId, userId)
  } catch (error) {
    if (error instanceof SessionEpochStaleError) return
    accessActionError.value = formatHostRpcError(error)
  }
}

const handleRemoveBotFromGroup = async (botId: string | null, roomId: string) => {
  if (!botId || isRevokingGroup(botId, roomId)) return
  accessActionError.value = null
  try {
    await botStore.removeBotFromGroup(botId, roomId)
  } catch (error) {
    if (error instanceof SessionEpochStaleError) return
    accessActionError.value = formatHostRpcError(error)
  }
}

// === 执行历史 ===

const openHistory = async (bot: BotDetail) => {
  closeOverflowMenus()
  closeBotForm()
  closeBotAccess()
  feedback.value = null
  actionError.value = null
  await botStore.loadHistorySessions(bot.botId, { reset: true }).catch(() => {})
}

const reloadHistorySessions = async () => {
  if (!botStore.historyBotId) return
  await botStore.loadHistorySessions(botStore.historyBotId, { reset: true }).catch(() => {})
}

const loadMoreHistorySessions = async () => {
  if (!botStore.historyBotId || !botStore.historySessionsNextCursor) return
  await botStore
    .loadHistorySessions(botStore.historyBotId, { cursor: botStore.historySessionsNextCursor })
    .catch(() => {})
}

const selectHistorySession = async (roomKey: string) => {
  if (!botStore.historyBotId || !roomKey) return
  await botStore.loadHistoryTurns(botStore.historyBotId, roomKey, { reset: true }).catch(() => {})
}

const loadMoreHistoryTurns = async () => {
  if (!botStore.historyBotId || !botStore.selectedHistoryRoomKey || !botStore.historyTurnsNextCursor) return
  await botStore
    .loadHistoryTurns(botStore.historyBotId, botStore.selectedHistoryRoomKey, {
      cursor: botStore.historyTurnsNextCursor
    })
    .catch(() => {})
}
</script>
