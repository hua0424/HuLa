<template>
  <!-- 桌面左栏 / 移动端 L1：完整 Host 列表与增删改扫 -->
  <aside
    v-if="mode === 'list'"
    class="v2-scroll w-full min-w-0 box-border flex-1 h-full overflow-y-auto px-14px pt-14px pb-164px flex flex-col gap-12px bg-v2-sidebar"
    :class="desktopLayout ? 'border-r border-solid border-v2-border' : ''"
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
          :disabled="botAdminStore.loadingHosts || botAdminStore.loadingBots"
          @click="emit('refresh-all')">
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
      v-if="botAdminStore.loadingHosts && botAdminStore.hosts.length === 0"
      class="py-24px text-center text-12px text-v2-muted"
      data-testid="v2-hosts-loading">
      正在加载 Host 列表...
    </div>

    <div
      v-else-if="botAdminStore.hosts.length === 0"
      class="py-24px px-12px text-center text-12px text-v2-muted border border-dashed border-v2-border rounded-10px bg-v2-canvas"
      data-testid="v2-hosts-empty">
      暂无 Host，请点击「新建 Host」并配置宿主机插件接入。
    </div>

    <div v-else class="flex flex-col gap-10px" data-testid="v2-host-list">
      <article
        v-for="item in botAdminStore.hosts"
        :key="item.hostId"
        class="relative border border-solid rounded-12px p-12px flex flex-col gap-8px cursor-pointer bg-v2-canvas transition-colors"
        :class="
          desktopLayout && botAdminStore.selectedHostId === item.hostId
            ? 'border-v2-accent shadow-[0_0_0_1px_var(--v2-accent)]'
            : 'border-v2-border hover:border-v2-ai-bar'
        "
        :data-testid="`v2-host-item-${item.hostId}`"
        @click="emit('select-host', item.hostId)">
        <div class="flex items-center justify-between gap-6px">
          <span class="text-14px font-600 text-v2-ink truncate" :data-testid="`v2-host-name-${item.hostId}`">
            {{ item.displayName }}
          </span>
          <div class="flex items-center gap-4px shrink-0">
            <span
              class="inline-flex items-center gap-4px px-7px py-2px rounded-full text-11px font-500"
              :class="item.online ? 'bg-#ecfdf5 text-#047857' : 'bg-v2-rail text-v2-muted'"
              :data-testid="`v2-host-online-${item.hostId}`">
              <span v-if="item.online" class="w-6px h-6px rounded-full bg-v2-online shrink-0" aria-hidden="true" />
              <span>{{ item.online ? '在线' : '离线' }}</span>
            </span>
            <span
              v-if="!item.enabled"
              class="px-6px py-2px rounded-full bg-#fef2f2 text-v2-danger text-10px font-600"
              :data-testid="`v2-host-enabled-${item.hostId}`">
              已停用
            </span>
            <ChevronRight v-if="!desktopLayout" :size="15" class="text-v2-muted shrink-0" aria-hidden="true" />
          </div>
        </div>

        <div class="flex items-center gap-6px flex-wrap text-12px text-v2-muted font-v2-mono">
          <span :data-testid="`v2-host-os-${item.hostId}`">
            {{ formatHostOsArch(item.osPlatform, item.osArch) }}
          </span>
          <span>·</span>
          <span :data-testid="`v2-host-bot-count-${item.hostId}`">{{ resolveHostBotCount(item) }} 个 Bot</span>
        </div>

        <div class="flex items-center gap-5px flex-wrap" :data-testid="`v2-host-frameworks-${item.hostId}`">
          <span class="text-10px text-v2-muted">已装框架 ({{ getInstalledFrameworks(item).length }})</span>
          <span
            v-for="fw in getInstalledFrameworks(item)"
            :key="fw.id"
            class="px-6px py-2px rounded-6px bg-v2-sidebar border border-solid border-v2-border text-v2-ink text-11px">
            {{ fw.displayName }}
          </span>
        </div>

        <!-- 重命名内联表单 -->
        <div v-if="renamingHostId === item.hostId" class="flex items-center gap-5px pt-4px" @click.stop>
          <input
            v-model="renameHostInput"
            type="text"
            maxlength="100"
            class="v2-search-input flex-1 min-w-0 rounded-6px border border-solid border-v2-border bg-v2-canvas px-8px py-4px text-12px text-v2-ink outline-none"
            :data-testid="`v2-host-rename-input-${item.hostId}`"
            aria-label="重命名 Host" />
          <button
            type="button"
            class="px-8px py-4px rounded-6px bg-v2-accent text-white border-0 text-11px cursor-pointer"
            :data-testid="`v2-host-rename-save-${item.hostId}`"
            :disabled="busyHostId === item.hostId || !renameHostInput.trim()"
            @click="submitRenameHost(item.hostId)">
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
            :data-testid="`v2-host-scan-${item.hostId}`"
            aria-label="刷新扫描 Host 环境"
            :disabled="Boolean(botAdminStore.scanningHostIds[item.hostId])"
            @click="emit('scan-host', item)">
            <RefreshCw :size="12" />
            <span>{{ botAdminStore.scanningHostIds[item.hostId] ? '扫描中...' : '刷新扫描' }}</span>
          </button>

          <div class="relative">
            <button
              type="button"
              class="w-28px h-28px rounded-6px border-0 bg-transparent text-v2-muted hover:bg-v2-sidebar hover:text-v2-ink flex items-center justify-center cursor-pointer"
              :data-testid="`v2-host-more-${item.hostId}`"
              aria-label="更多 Host 操作"
              title="更多操作"
              @click.stop="emit('toggle-host-menu', item.hostId)">
              <MoreHorizontal :size="16" />
            </button>
            <div
              v-if="openHostMenuId === item.hostId"
              class="absolute right-0 top-full mt-4px z-20 min-w-132px rounded-10px bg-v2-canvas border border-solid border-v2-border shadow-[0_12px_32px_rgba(15,23,42,0.08)] p-4px flex flex-col gap-2px"
              :data-testid="`v2-host-menu-${item.hostId}`">
              <button
                type="button"
                class="w-full text-left flex items-center gap-7px px-9px py-6px rounded-6px border-0 bg-transparent hover:bg-v2-sidebar text-12px text-v2-ink cursor-pointer"
                :data-testid="`v2-host-rename-${item.hostId}`"
                aria-label="重命名 Host"
                @click="startRenameHost(item)">
                <Pencil :size="13" class="text-v2-muted" />
                <span>重命名</span>
              </button>
              <button
                type="button"
                class="w-full text-left flex items-center gap-7px px-9px py-6px rounded-6px border-0 bg-transparent hover:bg-v2-sidebar text-12px text-v2-ink cursor-pointer disabled:opacity-50"
                :data-testid="`v2-host-toggle-${item.hostId}`"
                :aria-label="item.enabled ? '停用 Host' : '启用 Host'"
                :disabled="busyHostId === item.hostId"
                @click="handleToggleHostEnabled(item)">
                <Power :size="13" class="text-v2-muted" />
                <span>{{ item.enabled ? '停用 Host' : '启用 Host' }}</span>
              </button>
              <button
                type="button"
                class="w-full text-left flex items-center gap-7px px-9px py-6px rounded-6px border-0 bg-transparent hover:bg-v2-warn-bg text-12px text-v2-warn cursor-pointer disabled:opacity-50"
                :data-testid="`v2-host-rotate-${item.hostId}`"
                aria-label="轮换 Host 密钥"
                :disabled="busyHostId === item.hostId"
                @click="handleRotateHostSecret(item)">
                <KeyRound :size="13" />
                <span>轮换密钥</span>
              </button>
              <div class="h-1px bg-v2-border my-2px" />
              <button
                type="button"
                class="w-full text-left flex items-center gap-7px px-9px py-6px rounded-6px border-0 bg-transparent hover:bg-#fef2f2 text-12px text-v2-danger cursor-pointer"
                :data-testid="`v2-host-delete-${item.hostId}`"
                aria-label="删除 Host"
                @click="requestDeleteHost(item.hostId)">
                <Trash2 :size="13" />
                <span>删除 Host</span>
              </button>
            </div>
          </div>
        </div>

        <!-- 删除 Host 二次确认 -->
        <div
          v-if="confirmDeleteHostId === item.hostId"
          class="p-10px rounded-8px bg-#fef2f2 border border-solid border-#fecaca flex flex-col gap-8px"
          :data-testid="`v2-host-delete-box-${item.hostId}`"
          @click.stop>
          <div class="text-11px text-#991b1b leading-normal">
            确认删除 Host「{{ item.displayName }}」？该 Host 下所有 Bot
            将被级联软删除，但宿主机上的本地工作目录文件会保留。
          </div>
          <div class="flex items-center gap-6px">
            <button
              type="button"
              class="px-10px py-4px rounded-6px bg-v2-danger text-white border-0 text-11px font-500 cursor-pointer"
              :data-testid="`v2-host-delete-confirm-${item.hostId}`"
              aria-label="确认删除 Host"
              :disabled="busyHostId === item.hostId"
              @click="handleConfirmDeleteHost(item.hostId)">
              确认删除
            </button>
            <button
              type="button"
              class="px-10px py-4px rounded-6px border border-solid border-v2-border bg-v2-canvas text-11px text-v2-ink cursor-pointer"
              :data-testid="`v2-host-delete-cancel-${item.hostId}`"
              aria-label="取消删除 Host"
              @click="confirmDeleteHostId = null">
              取消
            </button>
          </div>
        </div>
      </article>
    </div>
  </aside>

  <!-- 移动端 L2 复用模式（桌面仅透传头部插槽）：返回 Host 列表 + 单 Host 溢出操作 + 头部插槽 + 重命名/删除确认 -->
  <template v-else-if="host">
    <div v-if="!desktopLayout" class="flex items-center justify-between gap-8px shrink-0" @click.stop>
      <button
        type="button"
        class="inline-flex items-center gap-5px px-10px py-6px rounded-8px border border-solid border-v2-border bg-v2-canvas text-12px font-500 text-v2-ink cursor-pointer"
        data-testid="v2-mobile-back-to-hosts"
        aria-label="返回 Host 列表"
        @click="emit('back-to-hosts')">
        <ArrowLeft :size="14" />
        <span>返回 Host 列表</span>
      </button>

      <div class="relative">
        <button
          type="button"
          class="w-30px h-30px rounded-8px border border-solid border-v2-border bg-v2-canvas text-v2-muted hover:text-v2-ink flex items-center justify-center cursor-pointer"
          :data-testid="`v2-host-more-${host.hostId}`"
          aria-label="更多 Host 操作"
          title="更多操作"
          @click.stop="emit('toggle-host-menu', host.hostId)">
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

    <slot />

    <div v-if="!desktopLayout && renamingHostId === host.hostId" class="flex items-center gap-6px" @click.stop>
      <input
        v-model="renameHostInput"
        type="text"
        maxlength="100"
        class="v2-search-input flex-1 min-w-0 rounded-6px border border-solid border-v2-border bg-v2-canvas px-8px py-5px text-12px text-v2-ink outline-none"
        :data-testid="`v2-host-rename-input-${host.hostId}`"
        aria-label="重命名 Host" />
      <button
        type="button"
        class="px-10px py-5px rounded-6px bg-v2-accent text-white border-0 text-12px cursor-pointer"
        :data-testid="`v2-host-rename-save-${host.hostId}`"
        :disabled="busyHostId === host.hostId || !renameHostInput.trim()"
        @click="submitRenameHost(host.hostId)">
        保存
      </button>
      <button
        type="button"
        class="px-8px py-5px rounded-6px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-muted cursor-pointer"
        @click="renamingHostId = null">
        取消
      </button>
    </div>

    <div
      v-if="!desktopLayout && confirmDeleteHostId === host.hostId"
      class="p-10px rounded-8px bg-#fef2f2 border border-solid border-#fecaca flex flex-col gap-8px"
      :data-testid="`v2-host-delete-box-${host.hostId}`"
      @click.stop>
      <div class="text-12px text-#991b1b leading-normal">
        确认删除 Host「{{ host.displayName }}」？该 Host 下所有 Bot 将被级联软删除，但宿主机上的本地工作目录文件会保留。
      </div>
      <div class="flex items-center gap-8px">
        <button
          type="button"
          class="px-10px py-5px rounded-6px bg-v2-danger text-white border-0 text-12px font-500 cursor-pointer"
          :data-testid="`v2-host-delete-confirm-${host.hostId}`"
          aria-label="确认删除 Host"
          :disabled="busyHostId === host.hostId"
          @click="handleConfirmDeleteHost(host.hostId)">
          确认删除
        </button>
        <button
          type="button"
          class="px-10px py-5px rounded-6px border border-solid border-v2-border bg-v2-canvas text-12px text-v2-ink cursor-pointer"
          :data-testid="`v2-host-delete-cancel-${host.hostId}`"
          aria-label="取消删除 Host"
          @click="confirmDeleteHostId = null">
          取消
        </button>
      </div>
    </div>
  </template>
</template>

<script setup lang="ts">
import {
  ArrowLeft,
  ChevronRight,
  KeyRound,
  MoreHorizontal,
  Pencil,
  Plus,
  Power,
  RefreshCw,
  Trash2
} from 'lucide-vue-next'
import { ref, watch } from 'vue'
import { formatHostOsArch, getInstalledFrameworks } from '@/components/useV2BotManagement'
import { formatHostRpcError } from '@/core/errorMessages'
import { useV2BotAdminStore } from '@/core/stores/botAdmin'
import { useV2SessionStore } from '@/core/stores/session'
import type { HostSummary } from '@/core/types'

withDefaults(
  defineProps<{
    mode?: 'list' | 'mobile-header'
    desktopLayout?: boolean
    openHostMenuId?: string | null
    host?: HostSummary | null
  }>(),
  {
    mode: 'list',
    desktopLayout: true,
    openHostMenuId: null,
    host: null
  }
)

const emit = defineEmits<{
  (e: 'select-host', hostId: string): void
  (e: 'toggle-host-menu', hostId: string): void
  (e: 'close-menus'): void
  (e: 'refresh-all'): void
  (e: 'scan-host', host: HostSummary): void
  (e: 'back-to-hosts'): void
  (e: 'feedback', message: string | null): void
  (e: 'error', message: string | null): void
  (e: 'host-created'): void
  (e: 'host-deleted', hostId: string): void
}>()

const sessionStore = useV2SessionStore()
const botAdminStore = useV2BotAdminStore()

const showCreateHostForm = ref(false)
const createHostName = ref('')
const creatingHost = ref(false)
const busyHostId = ref<string | null>(null)
const renamingHostId = ref<string | null>(null)
const renameHostInput = ref('')
const confirmDeleteHostId = ref<string | null>(null)

watch(
  () => sessionStore.sessionEpoch,
  () => {
    showCreateHostForm.value = false
    createHostName.value = ''
    creatingHost.value = false
    busyHostId.value = null
    renamingHostId.value = null
    renameHostInput.value = ''
    confirmDeleteHostId.value = null
  }
)

const resolveHostBotCount = (host: HostSummary): number => {
  if (botAdminStore.botsLoaded) {
    return (botAdminStore.botsByHostId[host.hostId] ?? []).length
  }
  return host.botCount
}

const openCreateHostForm = () => {
  emit('close-menus')
  emit('feedback', null)
  emit('error', null)
  createHostName.value = ''
  showCreateHostForm.value = true
}

const submitCreateHost = async () => {
  if (creatingHost.value || !createHostName.value.trim()) return
  creatingHost.value = true
  emit('feedback', null)
  emit('error', null)
  try {
    const created = await botAdminStore.createHost({ displayName: createHostName.value })
    showCreateHostForm.value = false
    createHostName.value = ''
    emit('host-created')
    emit('feedback', `已创建 Host「${created.host.displayName}」，请妥善保存一次性密钥`)
  } catch (error) {
    emit('error', formatHostRpcError(error))
  } finally {
    creatingHost.value = false
  }
}

const startRenameHost = (host: HostSummary) => {
  emit('close-menus')
  renamingHostId.value = host.hostId
  renameHostInput.value = host.displayName
}

const submitRenameHost = async (hostId: string) => {
  if (busyHostId.value || !renameHostInput.value.trim()) return
  busyHostId.value = hostId
  emit('feedback', null)
  emit('error', null)
  try {
    const updated = await botAdminStore.updateHost(hostId, { displayName: renameHostInput.value })
    renamingHostId.value = null
    emit('feedback', `已将 Host 重命名为「${updated.displayName}」`)
  } catch (error) {
    emit('error', formatHostRpcError(error))
  } finally {
    busyHostId.value = null
  }
}

const handleToggleHostEnabled = async (host: HostSummary) => {
  if (busyHostId.value) return
  emit('close-menus')
  busyHostId.value = host.hostId
  emit('feedback', null)
  emit('error', null)
  try {
    const updated = await botAdminStore.updateHost(host.hostId, { enabled: !host.enabled })
    emit(
      'feedback',
      updated.enabled ? `已启用 Host「${updated.displayName}」` : `已停用 Host「${updated.displayName}」`
    )
  } catch (error) {
    emit('error', formatHostRpcError(error))
  } finally {
    busyHostId.value = null
  }
}

const handleRotateHostSecret = async (host: HostSummary) => {
  if (busyHostId.value) return
  emit('close-menus')
  busyHostId.value = host.hostId
  emit('feedback', null)
  emit('error', null)
  try {
    await botAdminStore.rotateHostSecret(host.hostId)
    emit('feedback', `已轮换 Host「${host.displayName}」密钥，请立即保存新密钥`)
  } catch (error) {
    emit('error', formatHostRpcError(error))
  } finally {
    busyHostId.value = null
  }
}

const requestDeleteHost = (hostId: string) => {
  emit('close-menus')
  confirmDeleteHostId.value = hostId
}

const handleConfirmDeleteHost = async (hostId: string) => {
  if (busyHostId.value) return
  busyHostId.value = hostId
  emit('feedback', null)
  emit('error', null)
  try {
    await botAdminStore.deleteHost(hostId)
    confirmDeleteHostId.value = null
    emit('host-deleted', hostId)
    emit('feedback', 'Host 及所属 Bot 已软删除（宿主机本地工作目录保留）')
  } catch (error) {
    emit('error', formatHostRpcError(error))
  } finally {
    busyHostId.value = null
  }
}
</script>
