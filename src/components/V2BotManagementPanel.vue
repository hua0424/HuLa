<template>
  <section class="flex flex-col h-full min-h-0 bg-#ffffff box-border overflow-hidden" data-testid="v2-bot-panel">
    <!-- 顶部全局反馈与一次性 Host 密钥横幅 -->
    <div
      v-if="feedback || actionError || botStore.hostsError || botStore.botsError || botStore.lastIssuedHostSecret"
      class="px-14px pt-10px flex flex-col gap-8px shrink-0">
      <div
        v-if="feedback"
        class="px-10px py-8px rounded-8px bg-#eff6ff text-#1d4ed8 text-12px"
        data-testid="v2-bot-feedback">
        {{ feedback }}
      </div>

      <div
        v-if="actionError || botStore.hostsError || botStore.botsError"
        class="px-10px py-8px rounded-8px bg-#fef2f2 text-#b91c1c text-12px"
        data-testid="v2-bot-error">
        {{ actionError || botStore.hostsError || botStore.botsError }}
      </div>

      <!-- 一次性 Host 密钥横幅（关闭/刷新/切号即清除，不再明文回显） -->
      <div
        v-if="botStore.lastIssuedHostSecret"
        class="border border-solid border-#f59e0b rounded-10px bg-#fffbeb p-10px flex flex-col gap-6px"
        data-testid="v2-host-secret-banner">
        <div class="text-12px font-600 text-#92400e">
          Host 一次性密钥（{{ botStore.lastIssuedHostSecret.displayName }} / {{ botStore.lastIssuedHostSecret.hostId }}
          <template v-if="botStore.lastIssuedHostSecret.secretVersion != null">
            · v{{ botStore.lastIssuedHostSecret.secretVersion }}
          </template>
          ）
        </div>
        <div class="text-11px text-#b45309">关闭后无法再次查看明文，如遗失请轮换密钥。</div>
        <code
          class="px-8px py-6px rounded-6px bg-#ffffff border border-solid border-#fcd34d text-11px text-#111827 break-all select-all"
          data-testid="v2-host-secret-value">
          {{ botStore.lastIssuedHostSecret.hostSecret }}
        </code>
        <div class="flex items-center gap-6px">
          <button
            type="button"
            class="px-10px py-4px rounded-6px bg-#d97706 text-#ffffff border-0 text-12px cursor-pointer"
            data-testid="v2-host-secret-copy"
            aria-label="复制 Host 密钥"
            @click="copyIssuedHostSecret">
            复制密钥
          </button>
          <button
            type="button"
            class="px-10px py-4px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-12px text-#374151 cursor-pointer"
            data-testid="v2-host-secret-dismiss"
            aria-label="关闭 Host 密钥提示"
            @click="dismissIssuedHostSecret">
            我已保存，关闭
          </button>
        </div>
      </div>
    </div>

    <!-- 桌面两级主布局：左栏 Host 列表 | 右栏选中 Host 的 Bot 列表与统一保存配置面板 -->
    <div class="flex-1 min-h-0 flex overflow-hidden">
      <!-- 左栏：Host 列表 -->
      <aside
        class="w-320px shrink-0 border-r border-solid border-#e5e7eb h-full overflow-y-auto p-12px flex flex-col gap-10px box-border bg-#f8fafc"
        data-testid="v2-host-list-column">
        <header class="flex items-center justify-between gap-6px shrink-0">
          <h2 class="text-14px font-600 m-0 text-#111827">Host 列表</h2>
          <div class="flex items-center gap-6px">
            <button
              type="button"
              class="px-8px py-4px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-11px text-#374151 cursor-pointer"
              data-testid="v2-hosts-refresh"
              aria-label="刷新 Host 与 Bot 列表"
              :disabled="botStore.loadingHosts || botStore.loadingBots"
              @click="refreshAll">
              {{ botStore.loadingHosts ? '加载中...' : '刷新' }}
            </button>
            <button
              type="button"
              class="px-10px py-4px rounded-6px bg-#2563eb text-#ffffff border-0 text-11px font-600 cursor-pointer"
              data-testid="v2-host-open-create"
              aria-label="新建 Host"
              @click="openCreateHostForm">
              新建 Host
            </button>
          </div>
        </header>

        <!-- 新建 Host 表单 -->
        <form
          v-if="showCreateHostForm"
          class="border border-solid border-#bfdbfe rounded-8px bg-#ffffff p-10px flex flex-col gap-8px"
          data-testid="v2-host-create-form"
          @submit.prevent="submitCreateHost">
          <div class="text-12px font-600 text-#111827">新建 Host</div>
          <input
            v-model="createHostName"
            type="text"
            maxlength="100"
            class="rounded-6px border border-solid border-#d1d5db bg-#ffffff px-8px py-6px text-12px text-#111827"
            placeholder="例如：我的 Windows 工作站"
            data-testid="v2-host-create-name"
            aria-label="Host 名称" />
          <div class="flex items-center gap-6px">
            <button
              type="submit"
              class="px-10px py-4px rounded-6px bg-#2563eb text-#ffffff border-0 text-12px font-600 cursor-pointer disabled:opacity-50"
              data-testid="v2-host-create-submit"
              aria-label="确认创建 Host"
              :disabled="creatingHost || !createHostName.trim()">
              {{ creatingHost ? '创建中...' : '创建' }}
            </button>
            <button
              type="button"
              class="px-8px py-4px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-12px text-#374151 cursor-pointer"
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
          class="py-20px text-center text-12px text-#6b7280"
          data-testid="v2-hosts-loading">
          正在加载 Host 列表...
        </div>

        <div
          v-else-if="botStore.hosts.length === 0"
          class="py-20px px-10px text-center text-12px text-#6b7280 border border-dashed border-#cbd5e1 rounded-10px bg-#ffffff"
          data-testid="v2-hosts-empty">
          暂无 Host，请点击「新建 Host」并配置宿主机插件接入。
        </div>

        <div v-else class="flex flex-col gap-8px" data-testid="v2-host-list">
          <article
            v-for="host in botStore.hosts"
            :key="host.hostId"
            class="border border-solid rounded-10px p-10px flex flex-col gap-6px cursor-pointer bg-#ffffff"
            :class="botStore.selectedHostId === host.hostId ? 'border-#2563eb bg-#eff6ff/40' : 'border-#e5e7eb'"
            :data-testid="`v2-host-item-${host.hostId}`"
            @click="handleSelectHost(host.hostId)">
            <div class="flex items-center justify-between gap-6px">
              <span class="text-13px font-600 text-#111827 truncate" :data-testid="`v2-host-name-${host.hostId}`">
                {{ host.displayName }}
              </span>
              <div class="flex items-center gap-4px shrink-0">
                <span
                  class="px-5px py-1px rounded-4px text-10px font-600"
                  :class="host.online ? 'bg-#dcfce7 text-#166534' : 'bg-#f3f4f6 text-#6b7280'"
                  :data-testid="`v2-host-online-${host.hostId}`">
                  {{ host.online ? '在线' : '离线' }}
                </span>
                <span
                  v-if="!host.enabled"
                  class="px-5px py-1px rounded-4px bg-#fee2e2 text-#991b1b text-10px font-600"
                  :data-testid="`v2-host-enabled-${host.hostId}`">
                  已停用
                </span>
              </div>
            </div>

            <div class="flex items-center justify-between gap-6px text-11px text-#4b5563">
              <span :data-testid="`v2-host-os-${host.hostId}`">
                {{ formatHostOsArch(host.osPlatform, host.osArch) }}
              </span>
              <span :data-testid="`v2-host-bot-count-${host.hostId}`">{{ resolveHostBotCount(host) }} 个 Bot</span>
            </div>

            <div class="flex items-center gap-4px flex-wrap" :data-testid="`v2-host-frameworks-${host.hostId}`">
              <span class="text-10px text-#64748b">已装框架 ({{ getInstalledFrameworks(host).length }})</span>
              <span
                v-for="fw in getInstalledFrameworks(host)"
                :key="fw.id"
                class="px-5px py-1px rounded-4px bg-#eef2ff text-#3730a3 text-10px">
                {{ fw.displayName }}
              </span>
            </div>

            <!-- 重命名内联表单 -->
            <div v-if="renamingHostId === host.hostId" class="flex items-center gap-4px pt-4px" @click.stop>
              <input
                v-model="renameHostInput"
                type="text"
                maxlength="100"
                class="flex-1 min-w-0 rounded-4px border border-solid border-#d1d5db px-6px py-3px text-11px"
                :data-testid="`v2-host-rename-input-${host.hostId}`"
                aria-label="重命名 Host" />
              <button
                type="button"
                class="px-6px py-3px rounded-4px bg-#2563eb text-#ffffff border-0 text-10px cursor-pointer"
                :data-testid="`v2-host-rename-save-${host.hostId}`"
                :disabled="busyHostId === host.hostId || !renameHostInput.trim()"
                @click="submitRenameHost(host.hostId)">
                保存
              </button>
              <button
                type="button"
                class="px-6px py-3px rounded-4px border border-solid border-#d1d5db bg-#ffffff text-10px text-#374151 cursor-pointer"
                @click="renamingHostId = null">
                取消
              </button>
            </div>

            <!-- Host 操作栏 -->
            <div class="flex flex-wrap items-center gap-4px pt-2px" @click.stop>
              <button
                type="button"
                class="px-6px py-2px rounded-4px border border-solid border-#93c5fd bg-#eff6ff text-10px text-#1d4ed8 cursor-pointer disabled:opacity-50"
                :data-testid="`v2-host-scan-${host.hostId}`"
                aria-label="刷新扫描 Host 环境"
                :disabled="Boolean(botStore.scanningHostIds[host.hostId])"
                @click="handleScanHost(host)">
                {{ botStore.scanningHostIds[host.hostId] ? '扫描中...' : '刷新扫描' }}
              </button>
              <button
                type="button"
                class="px-6px py-2px rounded-4px border border-solid border-#d1d5db bg-#ffffff text-10px text-#374151 cursor-pointer"
                :data-testid="`v2-host-rename-${host.hostId}`"
                aria-label="重命名 Host"
                @click="startRenameHost(host)">
                重命名
              </button>
              <button
                type="button"
                class="px-6px py-2px rounded-4px border border-solid border-#d1d5db bg-#ffffff text-10px text-#374151 cursor-pointer"
                :data-testid="`v2-host-toggle-${host.hostId}`"
                :aria-label="host.enabled ? '停用 Host' : '启用 Host'"
                :disabled="busyHostId === host.hostId"
                @click="handleToggleHostEnabled(host)">
                {{ host.enabled ? '停用' : '启用' }}
              </button>
              <button
                type="button"
                class="px-6px py-2px rounded-4px border border-solid border-#f59e0b bg-#fffbeb text-10px text-#b45309 cursor-pointer"
                :data-testid="`v2-host-rotate-${host.hostId}`"
                aria-label="轮换 Host 密钥"
                :disabled="busyHostId === host.hostId"
                @click="handleRotateHostSecret(host)">
                轮换密钥
              </button>
              <button
                type="button"
                class="px-6px py-2px rounded-4px border border-solid border-#fca5a5 bg-#ffffff text-10px text-#dc2626 cursor-pointer"
                :data-testid="`v2-host-delete-${host.hostId}`"
                aria-label="删除 Host"
                @click="confirmDeleteHostId = host.hostId">
                删除
              </button>
            </div>

            <!-- 删除 Host 二次确认 -->
            <div
              v-if="confirmDeleteHostId === host.hostId"
              class="p-8px rounded-6px bg-#fef2f2 border border-solid border-#fca5a5 flex flex-col gap-6px"
              :data-testid="`v2-host-delete-box-${host.hostId}`"
              @click.stop>
              <div class="text-11px text-#991b1b">
                确认删除 Host「{{ host.displayName }}」？该 Host 下所有 Bot
                将被级联软删除，但宿主机上的本地工作目录文件会保留。
              </div>
              <div class="flex items-center gap-6px">
                <button
                  type="button"
                  class="px-8px py-3px rounded-4px bg-#dc2626 text-#ffffff border-0 text-11px cursor-pointer"
                  :data-testid="`v2-host-delete-confirm-${host.hostId}`"
                  aria-label="确认删除 Host"
                  :disabled="busyHostId === host.hostId"
                  @click="handleConfirmDeleteHost(host.hostId)">
                  确认删除
                </button>
                <button
                  type="button"
                  class="px-8px py-3px rounded-4px border border-solid border-#d1d5db bg-#ffffff text-11px text-#374151 cursor-pointer"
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

      <!-- 右栏：选中 Host 的 Bot 列表与统一保存配置面板 -->
      <section
        class="flex-1 min-w-0 h-full overflow-y-auto p-14px flex flex-col gap-12px box-border"
        data-testid="v2-bot-column">
        <div
          v-if="!selectedHost"
          class="flex-1 flex items-center justify-center text-13px text-#6b7280"
          data-testid="v2-bot-no-host-selected">
          请在左侧选择或新建一个 Host 以管理其下的 Bot。
        </div>

        <template v-else>
          <!-- 选中 Host 顶部操作条 -->
          <header
            class="flex items-center justify-between gap-10px flex-wrap border-b border-solid border-#e5e7eb pb-10px">
            <div class="min-w-0">
              <div class="flex items-center gap-8px flex-wrap">
                <h2 class="text-15px font-600 m-0 text-#111827 truncate" data-testid="v2-selected-host-title">
                  {{ selectedHost.displayName }}
                </h2>
                <span
                  class="px-6px py-1px rounded-4px text-11px font-600"
                  :class="selectedHost.online ? 'bg-#dcfce7 text-#166534' : 'bg-#f3f4f6 text-#6b7280'">
                  {{ selectedHost.online ? '在线' : '离线' }}
                </span>
                <span class="text-11px text-#64748b">
                  {{ formatHostOsArch(selectedHost.osPlatform, selectedHost.osArch) }}
                </span>
              </div>
              <div
                v-if="!selectedHost.online"
                class="text-11px text-#b45309 mt-4px"
                data-testid="v2-bot-create-disabled-reason">
                请先启动并连接 Host 后再创建 Bot（已有 Bot 仍可在离线时编辑或删除）。
              </div>
            </div>
            <div class="flex items-center gap-6px shrink-0">
              <button
                type="button"
                class="px-10px py-5px rounded-6px border border-solid border-#93c5fd bg-#eff6ff text-12px text-#1d4ed8 cursor-pointer disabled:opacity-50"
                data-testid="v2-selected-host-scan"
                aria-label="刷新扫描当前 Host"
                :disabled="Boolean(botStore.scanningHostIds[selectedHost.hostId])"
                @click="handleScanHost(selectedHost)">
                {{ botStore.scanningHostIds[selectedHost.hostId] ? '扫描中...' : '刷新扫描' }}
              </button>
              <button
                type="button"
                class="px-12px py-5px rounded-6px bg-#2563eb text-#ffffff border-0 text-12px font-600 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                data-testid="v2-bot-open-create"
                aria-label="新建 Bot"
                :disabled="!selectedHost.online"
                @click="openCreateBotForm">
                新建 Bot
              </button>
            </div>
          </header>

          <!-- 新建 / 编辑 Bot 统一保存配置表单 -->
          <form
            v-if="formMode !== null"
            class="border border-solid border-#dbeafe rounded-10px bg-#f8fafc p-12px flex flex-col gap-10px"
            data-testid="v2-bot-form"
            @submit.prevent="requestSubmitBotForm">
            <div class="flex items-center justify-between gap-8px">
              <h3 class="text-13px font-600 m-0 text-#111827">
                {{ formMode === 'create' ? '新建 Bot' : '编辑 Bot 配置' }}
              </h3>
              <span
                v-if="formMode === 'edit' && editingConfigVersion !== null"
                class="text-11px text-#475569"
                data-testid="v2-bot-form-config-version">
                配置版本 v{{ editingConfigVersion }}
              </span>
            </div>

            <div class="grid grid-cols-1 md:grid-cols-2 gap-10px">
              <label class="flex flex-col gap-4px text-12px text-#374151">
                <span>Bot 名称（必填，≤100字）</span>
                <input
                  v-model="formDisplayName"
                  type="text"
                  maxlength="100"
                  class="rounded-6px border border-solid border-#d1d5db bg-#ffffff px-8px py-6px text-13px text-#111827"
                  placeholder="例如：代码评审助手"
                  data-testid="v2-bot-form-name"
                  aria-label="Bot 名称" />
              </label>

              <div class="flex flex-col gap-4px text-12px text-#374151">
                <span>持久头像（≤2 MiB 图片）</span>
                <div class="flex items-center gap-8px flex-wrap">
                  <div
                    class="w-34px h-34px rounded-full bg-#dbeafe text-#1d4ed8 flex items-center justify-center overflow-hidden text-13px font-600 shrink-0">
                    <img
                      v-if="formAvatarPreviewUrl"
                      :src="formAvatarPreviewUrl"
                      alt="Bot 头像预览"
                      class="w-full h-full object-cover"
                      data-testid="v2-bot-form-avatar-img" />
                    <span v-else>{{ (formDisplayName || 'B').slice(0, 1).toUpperCase() }}</span>
                  </div>
                  <button
                    type="button"
                    class="px-8px py-4px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-12px text-#374151 cursor-pointer"
                    data-testid="v2-bot-form-avatar-upload"
                    aria-label="选择 Bot 头像图片"
                    :disabled="submitting"
                    @click="pickBotAvatar">
                    {{ pendingAvatarFile ? `已选：${pendingAvatarFile.name}` : '上传头像' }}
                  </button>
                  <button
                    v-if="formAvatarUrl || pendingAvatarFile"
                    type="button"
                    class="px-8px py-4px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-12px text-#6b7280 cursor-pointer"
                    data-testid="v2-bot-form-avatar-clear"
                    aria-label="清除 Bot 头像"
                    :disabled="submitting"
                    @click="clearFormAvatar">
                    清除头像
                  </button>
                </div>
              </div>
            </div>

            <!-- 3 级联动配置：Agent 框架 -> 默认模型 -> 思考强度 -->
            <div class="border border-solid border-#e2e8f0 rounded-8px bg-#ffffff p-10px flex flex-col gap-10px">
              <div class="text-12px font-600 text-#111827">运行框架与模型配置</div>

              <!-- 1. Agent 框架选择器 -->
              <div class="flex flex-col gap-4px text-12px text-#374151">
                <div class="flex items-center gap-6px flex-wrap">
                  <span>Agent 框架</span>
                  <span
                    v-if="isSavedFrameworkUnavailable"
                    class="px-5px py-1px rounded-4px bg-#fee2e2 text-#991b1b text-10px font-600"
                    data-testid="v2-bot-framework-unavailable">
                    当前不可用
                  </span>
                  <span
                    v-else-if="selectedInstalledFramework?.authStatus === 'logged_out'"
                    class="px-5px py-1px rounded-4px bg-#fef3c7 text-#92400e text-10px font-600"
                    data-testid="v2-bot-framework-auth-warning">
                    未登录{{
                      selectedInstalledFramework.authDetail ? `（${selectedInstalledFramework.authDetail}）` : ''
                    }}
                  </span>
                </div>
                <select
                  :value="formFrameworkId"
                  class="rounded-6px border border-solid border-#d1d5db bg-#ffffff px-8px py-6px text-12px text-#111827"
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
                  class="text-11px text-#64748b">
                  提示：可现在选择一个已安装的框架，也可以先留空创建并在稍后配置。
                </div>
              </div>

              <!-- 2. 默认模型选择器 -->
              <div v-if="formFrameworkId" class="flex flex-col gap-4px text-12px text-#374151">
                <div class="flex items-center justify-between gap-6px">
                  <span>默认模型</span>
                  <button
                    type="button"
                    class="px-8px py-2px rounded-4px border border-solid border-#d1d5db bg-#ffffff text-11px text-#2563eb cursor-pointer disabled:opacity-50"
                    data-testid="v2-bot-models-refresh"
                    aria-label="刷新模型列表"
                    :disabled="loadingCurrentModels || isSavedFrameworkUnavailable"
                    @click="refreshModelsForCurrentFramework">
                    {{ loadingCurrentModels ? '刷新中...' : '刷新模型' }}
                  </button>
                </div>

                <div v-if="loadingCurrentModels" class="text-11px text-#64748b" data-testid="v2-bot-models-loading">
                  正在从 Host 获取可用模型列表...
                </div>
                <div v-if="currentModelsError" class="text-11px text-#b91c1c" data-testid="v2-bot-models-error">
                  {{ currentModelsError }}
                </div>

                <select
                  :value="formModelId"
                  class="rounded-6px border border-solid border-#d1d5db bg-#ffffff px-8px py-6px text-12px text-#111827"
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
              <div v-if="availableEffortLevels.length > 0" class="flex flex-col gap-4px text-12px text-#374151">
                <span>思考强度</span>
                <select
                  v-model="formReasoningEffort"
                  class="rounded-6px border border-solid border-#d1d5db bg-#ffffff px-8px py-6px text-12px text-#111827"
                  data-testid="v2-bot-form-effort"
                  aria-label="选择思考强度">
                  <option value="">默认</option>
                  <option v-for="level in availableEffortLevels" :key="level" :value="level">
                    {{ level }}
                  </option>
                </select>
              </div>

              <div class="text-11px text-#64748b" data-testid="v2-bot-cwd-note">
                Bot 工作目录由所属 Host 按聊天作用域自动隔离
              </div>
            </div>

            <label class="flex flex-col gap-4px text-12px text-#374151">
              <span>人设 Persona</span>
              <textarea
                v-model="formPersona"
                rows="3"
                class="rounded-6px border border-solid border-#d1d5db bg-#ffffff p-8px text-12px text-#111827 resize-y box-border"
                placeholder="输入角色设定、回复风格或约束..."
                data-testid="v2-bot-form-persona"
                aria-label="Bot 人设配置" />
            </label>

            <label
              v-if="formMode === 'edit'"
              class="inline-flex items-center gap-6px text-12px text-#374151 cursor-pointer">
              <input v-model="formEnabled" type="checkbox" data-testid="v2-bot-form-enabled" aria-label="启用该 Bot" />
              <span>启用 Bot</span>
            </label>

            <!-- 切换框架确认框（仅编辑态 frameworkId 相对已保存值发生变化时弹出） -->
            <div
              v-if="showFrameworkSwitchConfirm"
              class="p-10px rounded-8px bg-#fffbeb border border-solid border-#f59e0b flex flex-col gap-8px"
              data-testid="v2-bot-framework-switch-confirm">
              <div class="text-12px text-#92400e">
                切换框架将清空该 Bot 的上下文历史并重新开始（不会删除工作目录文件或聊天记录），是否继续？
              </div>
              <div class="flex items-center gap-8px">
                <button
                  type="button"
                  class="px-10px py-4px rounded-6px bg-#d97706 text-#ffffff border-0 text-12px font-600 cursor-pointer"
                  data-testid="v2-bot-framework-switch-confirm-ok"
                  aria-label="确认切换框架并保存"
                  :disabled="submitting"
                  @click="confirmFrameworkSwitchAndSave">
                  确认切换并保存
                </button>
                <button
                  type="button"
                  class="px-10px py-4px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-12px text-#374151 cursor-pointer"
                  data-testid="v2-bot-framework-switch-confirm-cancel"
                  aria-label="取消切换框架"
                  :disabled="submitting"
                  @click="showFrameworkSwitchConfirm = false">
                  取消
                </button>
              </div>
            </div>

            <div class="flex items-center gap-8px">
              <button
                type="submit"
                class="px-14px py-6px rounded-6px bg-#2563eb text-#ffffff border-0 text-12px font-600 cursor-pointer disabled:opacity-50"
                data-testid="v2-bot-form-submit"
                aria-label="保存 Bot 配置"
                :disabled="submitting || !formDisplayName.trim()">
                {{ submitting ? '保存中...' : '保存' }}
              </button>
              <button
                type="button"
                class="px-10px py-6px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-12px text-#374151 cursor-pointer"
                data-testid="v2-bot-form-cancel"
                aria-label="取消编辑 Bot"
                :disabled="submitting"
                @click="closeBotForm">
                取消
              </button>
            </div>
          </form>

          <!-- 选中 Host 下的 Bot 列表 -->
          <div
            v-if="botStore.loadingBots && selectedHostBots.length === 0"
            class="py-20px text-center text-12px text-#6b7280"
            data-testid="v2-bot-loading">
            正在加载 Bot 列表...
          </div>

          <div
            v-else-if="selectedHostBots.length === 0"
            class="py-20px text-center text-12px text-#6b7280 border border-dashed border-#cbd5e1 rounded-10px"
            data-testid="v2-bot-empty">
            该 Host 下暂无 Bot，点击右上角「新建 Bot」创建。
          </div>

          <div v-else class="flex flex-col gap-10px" data-testid="v2-bot-list">
            <article
              v-for="bot in selectedHostBots"
              :key="bot.botId"
              class="border border-solid border-#e5e7eb rounded-10px p-10px flex flex-col gap-8px bg-#ffffff"
              :data-testid="`v2-bot-item-${bot.botId}`">
              <div class="flex items-start gap-10px">
                <div
                  class="w-36px h-36px rounded-full bg-#dbeafe text-#1d4ed8 flex items-center justify-center overflow-hidden text-14px font-600 shrink-0">
                  <img
                    v-if="resolveBotAvatar(bot.avatarUrl)"
                    :src="resolveBotAvatar(bot.avatarUrl)!"
                    :alt="bot.displayName"
                    class="w-full h-full object-cover"
                    :data-testid="`v2-bot-avatar-${bot.botId}`" />
                  <span v-else>{{ (bot.displayName || 'B').slice(0, 1).toUpperCase() }}</span>
                </div>
                <div class="min-w-0 flex-1">
                  <div class="flex items-center gap-6px flex-wrap">
                    <span class="text-13px font-600 text-#111827 truncate" :data-testid="`v2-bot-name-${bot.botId}`">
                      {{ bot.displayName }}
                    </span>
                    <span
                      class="px-5px py-1px rounded-4px text-10px font-600"
                      :class="bot.enabled ? 'bg-#dcfce7 text-#166534' : 'bg-#f3f4f6 text-#6b7280'"
                      :data-testid="`v2-bot-status-${bot.botId}`">
                      {{ bot.enabled ? '已启用' : '已停用' }}
                    </span>
                    <span
                      class="px-5px py-1px rounded-4px bg-#eff6ff text-#1d4ed8 text-10px"
                      :data-testid="`v2-bot-version-${bot.botId}`">
                      v{{ bot.configVersion }}
                    </span>
                    <span
                      v-if="bot.frameworkId"
                      class="px-5px py-1px rounded-4px bg-#f3e8ff text-#6b21a8 text-10px"
                      :data-testid="`v2-bot-framework-tag-${bot.botId}`">
                      {{ bot.frameworkId }}
                    </span>
                    <span
                      v-else
                      class="px-5px py-1px rounded-4px bg-#fef3c7 text-#92400e text-10px"
                      :data-testid="`v2-bot-framework-tag-${bot.botId}`">
                      未配置框架
                    </span>
                    <span
                      v-if="bot.modelId"
                      class="px-5px py-1px rounded-4px bg-#f1f5f9 text-#334155 text-10px"
                      :data-testid="`v2-bot-model-tag-${bot.botId}`">
                      {{ bot.modelId }}
                    </span>
                    <span
                      v-if="bot.reasoningEffort"
                      class="px-5px py-1px rounded-4px bg-#ecfeff text-#155e75 text-10px"
                      :data-testid="`v2-bot-effort-tag-${bot.botId}`">
                      {{ bot.reasoningEffort }}
                    </span>
                  </div>

                  <div class="flex items-center gap-6px flex-wrap mt-2px">
                    <code
                      class="text-11px text-#6b7280 break-all select-all"
                      :data-testid="`v2-bot-account-id-${bot.botId}`">
                      {{ bot.botId }}
                    </code>
                    <button
                      type="button"
                      class="px-6px py-1px rounded-4px border border-solid border-#d1d5db bg-#ffffff text-10px text-#374151 cursor-pointer shrink-0"
                      :data-testid="`v2-bot-copy-id-${bot.botId}`"
                      aria-label="复制 Bot 账号 ID"
                      @click="copyBotId(bot.botId)">
                      复制 ID
                    </button>
                  </div>

                  <div
                    v-if="bot.persona"
                    class="text-11px text-#4b5563 mt-4px line-clamp-2 break-words"
                    :data-testid="`v2-bot-persona-${bot.botId}`">
                    {{ bot.persona }}
                  </div>
                </div>
              </div>

              <div class="flex flex-wrap items-center gap-6px">
                <button
                  v-if="bot.enabled && !isBotFriend(bot.botId)"
                  type="button"
                  class="px-8px py-3px rounded-6px border border-solid border-#0f766e bg-#0f766e text-11px text-#ffffff cursor-pointer disabled:opacity-50"
                  :data-testid="`v2-bot-add-friend-${bot.botId}`"
                  aria-label="添加为好友"
                  :disabled="busyBotId === bot.botId"
                  @click="handleAddFriend(bot)">
                  {{ addingFriendId === bot.botId ? '添加中...' : '加好友' }}
                </button>
                <template v-else-if="isBotFriend(bot.botId)">
                  <span
                    class="px-8px py-3px rounded-6px border border-solid border-#a7f3d0 bg-#ecfdf5 text-11px text-#047857 font-600"
                    :data-testid="`v2-bot-friend-badge-${bot.botId}`">
                    已是好友
                  </span>
                  <button
                    type="button"
                    class="px-8px py-3px rounded-6px bg-#2563eb text-#ffffff border-0 text-11px cursor-pointer"
                    :data-testid="`v2-bot-chat-${bot.botId}`"
                    aria-label="与该 Bot 发起私聊"
                    @click="$emit('start-direct', bot.botId)">
                    发起私聊
                  </button>
                </template>
                <button
                  type="button"
                  class="px-8px py-3px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-11px text-#374151 cursor-pointer"
                  :data-testid="`v2-bot-edit-${bot.botId}`"
                  aria-label="编辑 Bot 配置"
                  @click="openEditBotForm(bot)">
                  配置 / 编辑
                </button>
                <button
                  type="button"
                  class="px-8px py-3px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-11px text-#374151 cursor-pointer"
                  :data-testid="`v2-bot-toggle-${bot.botId}`"
                  :aria-label="bot.enabled ? '停用 Bot' : '启用 Bot'"
                  :disabled="busyBotId === bot.botId"
                  @click="handleToggleBotEnabled(bot)">
                  {{ bot.enabled ? '停用' : '启用' }}
                </button>
                <button
                  type="button"
                  class="px-8px py-3px rounded-6px border border-solid border-#93c5fd bg-#eff6ff text-11px text-#1d4ed8 cursor-pointer"
                  :data-testid="`v2-bot-history-${bot.botId}`"
                  aria-label="查看执行历史"
                  @click="openHistory(bot)">
                  执行历史
                </button>
                <button
                  type="button"
                  class="px-8px py-3px rounded-6px border border-solid border-#fca5a5 bg-#ffffff text-11px text-#dc2626 cursor-pointer"
                  :data-testid="`v2-bot-delete-${bot.botId}`"
                  aria-label="删除 Bot"
                  @click="confirmDeleteBotId = bot.botId">
                  删除
                </button>
              </div>

              <!-- 删除 Bot 二次确认 -->
              <div
                v-if="confirmDeleteBotId === bot.botId"
                class="p-8px rounded-6px bg-#fef2f2 border border-solid border-#fca5a5 flex flex-col gap-6px"
                :data-testid="`v2-bot-delete-box-${bot.botId}`">
                <div class="text-11px text-#991b1b">
                  确认软删除 Bot「{{ bot.displayName }}」？删除后将无法再触发（宿主机工作目录文件会保留）。
                </div>
                <div class="flex items-center gap-6px">
                  <button
                    type="button"
                    class="px-8px py-3px rounded-4px bg-#dc2626 text-#ffffff border-0 text-11px cursor-pointer"
                    :data-testid="`v2-bot-delete-confirm-${bot.botId}`"
                    aria-label="确认删除 Bot"
                    :disabled="busyBotId === bot.botId"
                    @click="handleConfirmDeleteBot(bot.botId)">
                    确认删除
                  </button>
                  <button
                    type="button"
                    class="px-8px py-3px rounded-4px border border-solid border-#d1d5db bg-#ffffff text-11px text-#374151 cursor-pointer"
                    :data-testid="`v2-bot-delete-cancel-${bot.botId}`"
                    aria-label="取消删除 Bot"
                    @click="confirmDeleteBotId = null">
                    取消
                  </button>
                </div>
              </div>
            </article>
          </div>

          <!-- 主人在线只读执行历史抽屉（严格纯内存，不落盘） -->
          <div
            v-if="botStore.historyBotId"
            class="border border-solid border-#cbd5e1 rounded-10px bg-#f8fafc p-10px flex flex-col gap-8px"
            data-testid="v2-bot-history-panel">
            <div class="flex items-center justify-between gap-6px">
              <div class="min-w-0">
                <h3 class="text-13px font-600 m-0 text-#111827 truncate">执行历史（{{ historyBotLabel }}）</h3>
                <div class="text-10px text-#64748b mt-2px">
                  仅当前主人内存态只读浏览，切换账号或退出即刻清空，不落本地磁盘。
                </div>
              </div>
              <div class="flex items-center gap-4px shrink-0">
                <button
                  type="button"
                  class="px-6px py-3px rounded-4px border border-solid border-#d1d5db bg-#ffffff text-11px text-#374151 cursor-pointer"
                  data-testid="v2-bot-history-sessions-refresh"
                  aria-label="刷新执行历史会话列表"
                  :disabled="botStore.loadingHistorySessions"
                  @click="reloadHistorySessions">
                  刷新
                </button>
                <button
                  type="button"
                  class="px-6px py-3px rounded-4px border border-solid border-#d1d5db bg-#ffffff text-11px text-#374151 cursor-pointer"
                  data-testid="v2-bot-history-close"
                  aria-label="关闭执行历史浏览"
                  @click="botStore.clearHistory()">
                  关闭
                </button>
              </div>
            </div>

            <!-- 会话列表区 -->
            <div class="flex flex-col gap-6px">
              <div class="text-11px font-600 text-#475569">会话列表</div>
              <div
                v-if="botStore.historySessionsError"
                class="px-8px py-6px rounded-6px bg-#fef2f2 text-#b91c1c text-11px"
                data-testid="v2-bot-history-sessions-error">
                {{ botStore.historySessionsError.message }}
              </div>
              <div
                v-else-if="botStore.loadingHistorySessions && botStore.historySessions.length === 0"
                class="text-11px text-#6b7280"
                data-testid="v2-bot-history-sessions-loading">
                正在拉取在线执行历史会话...
              </div>
              <div
                v-else-if="botStore.historySessions.length === 0"
                class="text-11px text-#6b7280"
                data-testid="v2-bot-history-sessions-empty">
                暂无执行历史会话
              </div>
              <div v-else class="flex flex-col gap-4px">
                <button
                  v-for="sess in botStore.historySessions"
                  :key="resolveHistorySessionRoomKey(sess)"
                  type="button"
                  class="text-left px-8px py-6px rounded-6px border border-solid text-11px cursor-pointer break-all"
                  :class="
                    botStore.selectedHistoryRoomKey === resolveHistorySessionRoomKey(sess)
                      ? 'border-#2563eb bg-#eff6ff text-#1d4ed8 font-600'
                      : 'border-#e5e7eb bg-#ffffff text-#111827'
                  "
                  :data-testid="`v2-bot-history-session-${resolveHistorySessionRoomKey(sess)}`"
                  @click="selectHistorySession(resolveHistorySessionRoomKey(sess))">
                  <div>{{ sess.title || resolveHistorySessionRoomKey(sess) }}</div>
                  <div v-if="sess.roomId" class="text-10px text-#64748b">房间：{{ sess.roomId }}</div>
                </button>
                <button
                  v-if="botStore.historySessionsNextCursor"
                  type="button"
                  class="self-start px-8px py-3px rounded-4px border border-solid border-#d1d5db bg-#ffffff text-11px text-#2563eb cursor-pointer"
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
              class="border-t border-solid border-#e2e8f0 pt-8px flex flex-col gap-6px"
              data-testid="v2-bot-history-turns-section">
              <div class="text-11px font-600 text-#475569 break-all">
                轮次记录：{{ botStore.selectedHistoryRoomKey }}
              </div>
              <div
                v-if="botStore.historyTurnsError"
                class="px-8px py-6px rounded-6px bg-#fef2f2 text-#b91c1c text-11px"
                data-testid="v2-bot-history-turns-error">
                {{ botStore.historyTurnsError.message }}
              </div>
              <div
                v-else-if="botStore.loadingHistoryTurns && botStore.historyTurns.length === 0"
                class="text-11px text-#6b7280"
                data-testid="v2-bot-history-turns-loading">
                正在加载执行轮次...
              </div>
              <div
                v-else-if="botStore.historyTurns.length === 0"
                class="text-11px text-#6b7280"
                data-testid="v2-bot-history-turns-empty">
                该会话暂无轮次记录
              </div>
              <div v-else class="flex flex-col gap-6px">
                <div
                  v-for="(turn, idx) in botStore.historyTurns"
                  :key="`${turn.turnId ?? turn.runId ?? 'turn'}-${turn.at ?? turn.createdAt ?? idx}-${idx}`"
                  class="p-8px rounded-6px bg-#ffffff border border-solid border-#e5e7eb text-11px flex flex-col gap-3px"
                  :data-testid="`v2-bot-history-turn-${idx}`">
                  <div class="flex items-center justify-between gap-6px text-10px text-#64748b flex-wrap">
                    <span>{{ turn.state || turn.role || 'TURN' }}</span>
                    <span v-if="turn.runId" class="truncate">run: {{ turn.runId }}</span>
                    <span v-if="turn.at || turn.createdAt">{{ turn.at || turn.createdAt }}</span>
                  </div>
                  <div v-if="turn.text" class="text-12px text-#111827 whitespace-pre-wrap break-words">
                    {{ turn.text }}
                  </div>
                  <div v-if="turn.inChatWindow === false" class="text-10px text-#b45309">
                    已超出聊天室窗口，仅执行历史侧只读可见
                  </div>
                </div>
                <button
                  v-if="botStore.historyTurnsNextCursor"
                  type="button"
                  class="self-start px-8px py-3px rounded-4px border border-solid border-#d1d5db bg-#ffffff text-11px text-#2563eb cursor-pointer"
                  data-testid="v2-bot-history-turns-more"
                  aria-label="加载更多轮次记录"
                  :disabled="botStore.loadingHistoryTurns"
                  @click="loadMoreHistoryTurns">
                  {{ botStore.loadingHistoryTurns ? '加载中...' : '加载更多轮次' }}
                </button>
              </div>
            </div>
          </div>
        </template>
      </section>
    </div>
  </section>
</template>

<script setup lang="ts">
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
import type { BotDetail, FrameworkModelDto, HostFrameworkDto, HostSummary } from '@/core/types'
import { MAX_AVATAR_BYTES, type PickedFile } from '@/platform/contracts/file'
import { SessionEpochStaleError } from '@/platform/contracts/http'

defineEmits<(e: 'start-direct', botId: string) => void>()

const sessionStore = useV2SessionStore()
const botStore = useV2BotStore()
const contactsStore = useV2ContactsStore()

const feedback = ref<string | null>(null)
const actionError = ref<string | null>(null)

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

const formMode = ref<'create' | 'edit' | null>(null)
const editingBotId = ref<string | null>(null)
const editingConfigVersion = ref<string | null>(null)
const editingOriginalPersona = ref('')
const editingOriginalFrameworkId = ref<string | null>(null)
const editingOriginalModelId = ref<string | null>(null)
const editingOriginalEffort = ref<string | null>(null)

const formDisplayName = ref('')
const formPersona = ref('')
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
  closeBotForm()
}

const closeBotForm = () => {
  formMode.value = null
  editingBotId.value = null
  editingConfigVersion.value = null
  editingOriginalPersona.value = ''
  editingOriginalFrameworkId.value = null
  editingOriginalModelId.value = null
  editingOriginalEffort.value = null
  formDisplayName.value = ''
  formPersona.value = ''
  formEnabled.value = true
  formAvatarUrl.value = null
  formAvatarCleared.value = false
  pendingAvatarFile.value = null
  formFrameworkId.value = ''
  formModelId.value = ''
  formReasoningEffort.value = ''
  showFrameworkSwitchConfirm.value = false
}

watch(
  () => sessionStore.sessionEpoch,
  () => {
    resetLocalUiState()
  }
)

onMounted(() => {
  if (sessionStore.isAuthenticated) {
    void botStore.loadHostsAndBots().catch(() => {})
  }
})

onBeforeUnmount(() => {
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
  if (botStore.selectedHostId !== hostId) {
    closeBotForm()
    confirmDeleteBotId.value = null
  }
  botStore.selectHost(hostId)
}

// === Host 操作 ===

const openCreateHostForm = () => {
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

const handleScanHost = async (host: HostSummary) => {
  if (botStore.scanningHostIds[host.hostId]) return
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
  feedback.value = null
  actionError.value = null
  formMode.value = 'create'
  editingBotId.value = null
  editingConfigVersion.value = null
  editingOriginalPersona.value = ''
  editingOriginalFrameworkId.value = null
  editingOriginalModelId.value = null
  editingOriginalEffort.value = null
  formDisplayName.value = ''
  formPersona.value = ''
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
  feedback.value = null
  actionError.value = null
  formMode.value = 'edit'
  editingBotId.value = bot.botId
  editingConfigVersion.value = bot.configVersion
  formDisplayName.value = bot.displayName
  const initialPersona = bot.persona ?? ''
  editingOriginalPersona.value = initialPersona
  formPersona.value = initialPersona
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
      const created = await botStore.createBot({
        hostId: selectedHost.value.hostId,
        displayName: formDisplayName.value,
        persona: formPersona.value,
        frameworkId: nextFrameworkId,
        modelId: nextModelId,
        reasoningEffort: nextEffort,
        enabled: formEnabled.value,
        avatarFile: pendingAvatarFile.value
      })
      feedback.value = `已创建 Bot「${created.bot.displayName}」(v${created.bot.configVersion})`
      closeBotForm()
    } else if (formMode.value === 'edit' && editingBotId.value) {
      const personaChanged = formPersona.value !== editingOriginalPersona.value
      const frameworkChanged = nextFrameworkId !== editingOriginalFrameworkId.value
      const modelChanged = nextModelId !== editingOriginalModelId.value
      const effortChanged = nextEffort !== editingOriginalEffort.value

      const updated = await botStore.updateBot(editingBotId.value, {
        displayName: formDisplayName.value,
        ...(personaChanged ? { persona: formPersona.value } : {}),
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

// === 执行历史 ===

const openHistory = async (bot: BotDetail) => {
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
