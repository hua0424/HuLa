<template>
  <section
    class="relative flex flex-col h-full min-h-0 bg-v2-canvas box-border overflow-hidden"
    data-testid="v2-bot-panel"
    :data-layout-mode="desktopLayout ? 'desktop' : 'mobile'"
    @click="closeOverflowMenus">
    <!-- 顶部一次性 Host 密钥琥珀色横幅与全局反馈（桌面与移动端 L1/L2 共享顶栏） -->
    <div
      v-if="
        feedback ||
        actionError ||
        botAdminStore.hostsError ||
        botAdminStore.botsError ||
        botAdminStore.lastIssuedHostSecret
      "
      class="shrink-0 flex flex-col">
      <!-- 一次性 Host 密钥横幅（关闭/刷新/切号即清除，不再明文回显） -->
      <div
        v-if="botAdminStore.lastIssuedHostSecret"
        class="px-14px py-10px border-b border-solid border-v2-warn-border bg-v2-warn-bg flex items-center justify-between gap-10px flex-wrap"
        data-testid="v2-host-secret-banner">
        <div class="flex items-center gap-8px flex-wrap min-w-0 flex-1">
          <span class="inline-flex items-center gap-6px text-12px font-600 text-#92400e break-words">
            <AlertTriangle :size="15" class="text-v2-warn shrink-0" />
            <span>
              一次性 Host 密钥（{{ botAdminStore.lastIssuedHostSecret.displayName }} /
              {{ botAdminStore.lastIssuedHostSecret.hostId }}
              <template v-if="botAdminStore.lastIssuedHostSecret.secretVersion != null">
                · v{{ botAdminStore.lastIssuedHostSecret.secretVersion }}
              </template>
              ）
            </span>
          </span>
          <span class="text-11px text-#b45309">关闭后无法再次查看明文，如遗失请轮换密钥。</span>
          <div
            class="inline-flex items-center gap-6px px-8px py-4px rounded-6px bg-v2-canvas border border-solid border-v2-warn-border max-w-full min-w-0 flex-wrap">
            <code class="font-v2-mono text-11px text-v2-ink break-all select-all" data-testid="v2-host-secret-value">
              {{ botAdminStore.lastIssuedHostSecret.hostSecret }}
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
        class="mx-14px mt-10px px-12px py-8px rounded-8px bg-v2-ai-bg border border-solid border-v2-ai-border text-v2-ai-ink text-12px break-words"
        data-testid="v2-bot-feedback">
        {{ feedback }}
      </div>

      <div
        v-if="actionError || botAdminStore.hostsError || botAdminStore.botsError"
        class="mx-14px mt-10px px-12px py-8px rounded-8px bg-#fef2f2 border border-solid border-#fecaca text-v2-danger text-12px break-words"
        data-testid="v2-bot-error">
        {{ actionError || botAdminStore.hostsError || botAdminStore.botsError }}
      </div>
    </div>

    <!-- 主内容区：桌面双栏（288px Host | 1fr Bot）；移动端纯内存两级钻取（L1 Host -> L2 Bot） -->
    <div class="flex-1 min-h-0 flex overflow-hidden">
      <!-- Host 列表（桌面左栏 / 移动端 L1） -->
      <div
        v-if="desktopLayout || mobileStage === 'hosts'"
        :class="desktopLayout ? 'w-288px shrink-0 h-full flex flex-col' : 'flex-1 min-w-0 h-full flex flex-col'"
        :data-testid="desktopLayout ? undefined : 'v2-mobile-host-stage'">
        <V2BotHostColumn
          mode="list"
          :desktop-layout="desktopLayout"
          :open-host-menu-id="openHostMenuId"
          @select-host="handleSelectHost"
          @toggle-host-menu="toggleHostMenu"
          @close-menus="closeOverflowMenus"
          @refresh-all="refreshAll"
          @scan-host="handleScanHost"
          @feedback="feedback = $event"
          @error="actionError = $event"
          @host-created="closeBotConfig"
          @host-deleted="handleHostDeleted" />
      </div>

      <!-- 选中 Host 的 Bot 卡片列表（桌面右栏 / 移动端 L2） -->
      <div
        v-if="desktopLayout || mobileStage === 'bots'"
        class="flex-1 min-w-0 h-full flex flex-col"
        :data-testid="desktopLayout ? undefined : 'v2-mobile-bot-stage'">
        <section
          class="v2-scroll flex-1 min-w-0 h-full overflow-y-auto flex flex-col gap-16px box-border bg-v2-canvas pb-96px"
          :class="desktopLayout ? 'px-20px pt-20px' : 'px-14px pt-14px'"
          data-testid="v2-bot-column">
          <div
            v-if="!selectedHost"
            class="flex-1 flex flex-col items-center justify-center gap-10px text-13px text-v2-muted"
            data-testid="v2-bot-no-host-selected">
            <Server :size="26" class="text-v2-muted/60" />
            <span>请在左侧选择或新建一个 Host 以管理其下的 Bot。</span>
          </div>

          <template v-else>
            <!-- 移动端 L2 复用单 Host 顶栏/溢出菜单/内联重命名与删除确认；桌面端仅透传头部插槽 -->
            <V2BotHostColumn
              mode="mobile-header"
              :desktop-layout="desktopLayout"
              :open-host-menu-id="openHostMenuId"
              :host="selectedHost"
              @toggle-host-menu="toggleHostMenu"
              @close-menus="closeOverflowMenus"
              @back-to-hosts="returnToMobileHosts"
              @feedback="feedback = $event"
              @error="actionError = $event"
              @host-deleted="handleHostDeleted">
              <header
                class="flex items-center justify-between gap-12px flex-wrap border-b border-solid border-v2-border pb-14px">
                <div class="min-w-0 flex-1">
                  <div class="flex items-center gap-8px flex-wrap">
                    <h2
                      class="font-700 m-0 text-v2-ink truncate"
                      :class="desktopLayout ? 'text-18px' : 'text-16px'"
                      data-testid="v2-selected-host-title">
                      {{ selectedHost.displayName }}
                    </h2>
                    <span
                      class="inline-flex items-center gap-4px px-8px py-2px rounded-full text-11px font-600"
                      :class="selectedHost.online ? 'bg-#ecfdf5 text-#047857' : 'bg-v2-rail text-v2-muted'">
                      <span v-if="selectedHost.online" class="w-6px h-6px rounded-full bg-v2-online" />
                      <span>{{ selectedHost.online ? '在线' : '离线' }}</span>
                    </span>
                    <span
                      v-if="!selectedHost.enabled"
                      class="px-6px py-2px rounded-full bg-#fef2f2 text-v2-danger text-10px font-600">
                      已停用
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
                <div class="flex items-center gap-8px flex-wrap shrink-0">
                  <button
                    type="button"
                    class="inline-flex items-center gap-5px px-12px py-7px rounded-8px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-ink hover:border-v2-accent cursor-pointer disabled:opacity-50 transition-colors"
                    data-testid="v2-selected-host-scan"
                    aria-label="刷新扫描当前 Host"
                    :disabled="Boolean(botAdminStore.scanningHostIds[selectedHost.hostId])"
                    @click="handleScanHost(selectedHost)">
                    <RefreshCw :size="13" />
                    <span>{{ botAdminStore.scanningHostIds[selectedHost.hostId] ? '扫描中...' : '刷新扫描' }}</span>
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
            </V2BotHostColumn>

            <!-- 选中 Host 下的 Bot 列表 -->
            <div
              v-if="botAdminStore.loadingBots && selectedHostBots.length === 0"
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
                class="relative border border-solid border-v2-border rounded-12px flex flex-col gap-10px bg-v2-canvas hover:border-v2-ai-bar transition-colors"
                :class="desktopLayout ? 'p-16px' : 'p-12px'"
                :data-testid="`v2-bot-item-${bot.botId}`">
                <div class="flex items-start justify-between gap-12px flex-wrap">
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
                          class="inline-flex items-center gap-4px px-7px py-2px rounded-6px bg-v2-sidebar border border-solid border-v2-border text-11px max-w-full">
                          <code class="break-all select-all" :data-testid="`v2-bot-account-id-${bot.botId}`">
                            {{ bot.botId }}
                          </code>
                          <button
                            type="button"
                            class="border-0 bg-transparent p-0 text-v2-muted hover:text-v2-accent inline-flex items-center cursor-pointer shrink-0"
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

                  <!-- Bot 卡片操作栏 + ··· 溢出菜单 -->
                  <div
                    class="flex gap-6px"
                    :class="
                      desktopLayout
                        ? 'items-center flex-wrap shrink-0'
                        : 'w-full items-start pt-4px border-t border-solid border-v2-border/60'
                    "
                    @click.stop>
                    <div class="flex items-center gap-6px flex-wrap" :class="desktopLayout ? '' : 'flex-1 min-w-0'">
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
                    </div>

                    <div class="relative" :class="desktopLayout ? '' : 'shrink-0 self-start'">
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
    </div>

    <!-- 3 个独立条件挂载（v-if）抽屉：配置（卸载自动重置）、共享管理、只读执行历史 -->
    <V2BotConfigDrawer
      v-if="configTarget !== null"
      :key="configTarget.mode === 'create' ? 'create' : configTarget.bot.botId"
      :target="configTarget"
      :desktop-layout="desktopLayout"
      @close="closeBotConfig"
      @saved="handleBotConfigSaved" />

    <V2BotAccessDrawer v-if="botAdminStore.accessBotId" :desktop-layout="desktopLayout" />

    <V2BotHistoryDrawer v-if="botAdminStore.historyBotId" :desktop-layout="desktopLayout" />
  </section>
</template>

<script setup lang="ts">
import { AlertTriangle, Bot, Copy, MoreHorizontal, Plus, Power, RefreshCw, Server, Trash2 } from 'lucide-vue-next'
import { toRef } from 'vue'
import { formatHostOsArch, getInstalledFrameworks, useV2BotManagement } from '@/components/useV2BotManagement'
import V2BotAccessDrawer from '@/components/V2BotAccessDrawer.vue'
import V2BotConfigDrawer from '@/components/V2BotConfigDrawer.vue'
import V2BotHistoryDrawer from '@/components/V2BotHistoryDrawer.vue'
import V2BotHostColumn from '@/components/V2BotHostColumn.vue'
import { normalizeBotSharePolicy } from '@/core/types'

const props = withDefaults(
  defineProps<{
    desktopLayout?: boolean
  }>(),
  {
    desktopLayout: true
  }
)

defineEmits<(e: 'start-direct', botId: string) => void>()

const desktopLayoutRef = toRef(props, 'desktopLayout')
const {
  botAdminStore,
  mobileStage,
  configTarget,
  feedback,
  actionError,
  openHostMenuId,
  openBotMenuId,
  busyBotId,
  addingFriendId,
  confirmDeleteBotId,
  updatingSharePolicyByBotId,
  sharePolicyErrorByBotId,
  sharePolicyOptions,
  selectedHost,
  selectedHostBots,
  closeOverflowMenus,
  toggleHostMenu,
  toggleBotMenu,
  closeBotConfig,
  resolveBotAvatar,
  isBotFriend,
  returnToMobileHosts,
  refreshAll,
  handleSelectHost,
  handleHostDeleted,
  handleScanHost,
  copyIssuedHostSecret,
  dismissIssuedHostSecret,
  openCreateBotForm,
  openEditBotForm,
  handleBotConfigSaved,
  handleAddFriend,
  handleToggleBotEnabled,
  requestDeleteBot,
  handleConfirmDeleteBot,
  copyBotId,
  handleSelectSharePolicy,
  openBotAccess,
  openHistory
} = useV2BotManagement(desktopLayoutRef)
</script>
