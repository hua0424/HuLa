<template>
  <div class="min-h-screen bg-#f7f8fa text-#1f2329 p-16px box-border" data-testid="v2-diagnostics-page">
    <div class="max-w-720px mx-auto flex flex-col gap-16px">
      <header class="bg-#ffffff rounded-12px p-16px border border-solid border-#e5e7eb">
        <h1 class="text-18px font-600 m-0">aichat V2 三端底座诊断页（#538 测试构建专用）</h1>
        <p class="text-12px text-#64748b mt-6px mb-0">
          仅在测试构建（VITE_ENABLE_V2_DIAGNOSTICS=true）下启用。所有隔离自检均运行于独立夹具，零触碰真实会话与真实账号数据。
        </p>
      </header>

      <section
        class="bg-#ffffff rounded-12px p-16px border border-solid border-#e5e7eb flex flex-col gap-8px"
        data-testid="v2-runtime-card">
        <h2 class="text-15px font-600 m-0">运行态与端点基址</h2>
        <div class="grid grid-cols-2 gap-8px text-13px">
          <div>
            runtimePlatform:
            <strong data-testid="v2-runtime-platform">{{ platform.runtime.runtimePlatform }}</strong>
          </div>
          <div>
            layoutMode:
            <strong data-testid="v2-layout-mode">{{ effectiveLayoutMode }}</strong>
          </div>
          <div>
            clientType:
            <strong data-testid="v2-client-type">{{ platform.runtime.clientType }}</strong>
          </div>
          <div>
            platformMode:
            <strong data-testid="v2-platform-mode">{{ platform.mode }}</strong>
          </div>
          <div>
            sessionEpoch:
            <strong data-testid="v2-session-epoch">{{ currentEpoch }}</strong>
          </div>
          <div>
            apiBaseUrl:
            <strong data-testid="v2-api-base">{{ endpoints.apiBaseUrl }}</strong>
          </div>
          <div class="col-span-2 break-all">
            wsUrl:
            <strong data-testid="v2-ws-url">{{ endpoints.wsUrl }}</strong>
          </div>
          <div class="col-span-2 break-all">
            deploymentKey:
            <strong data-testid="v2-deployment-key">{{ endpoints.deploymentKey }}</strong>
          </div>
          <div class="col-span-2 break-all text-12px text-#64748b">
            routePath:
            <span data-testid="v2-route-path">{{ sanitizedRoutePath }}</span>
          </div>
        </div>
      </section>

      <section
        class="bg-#ffffff rounded-12px p-16px border border-solid border-#e5e7eb flex flex-col gap-12px"
        data-testid="v2-smoke-actions">
        <h2 class="text-15px font-600 m-0">独立夹具隔离自检（不影响真实会话）</h2>
        <div class="flex flex-wrap gap-8px">
          <button
            type="button"
            class="px-14px py-8px rounded-8px bg-#2563eb text-#ffffff border-0 cursor-pointer text-13px"
            data-testid="v2-run-isolation-smoke"
            aria-label="运行切号与存储隔离自检"
            :disabled="running"
            @click="runIsolationSelfCheck">
            {{ running ? '自检执行中...' : '执行 A → B → A 隔离自检' }}
          </button>

          <button
            v-if="diagnosticsEnabled && platform.runtime.isWindows"
            type="button"
            class="px-14px py-8px rounded-8px bg-#0f766e text-#ffffff border-0 cursor-pointer text-13px"
            data-testid="v2-window-open-home"
            aria-label="切换到主窗口"
            @click="switchToHomeWindow">
            Windows: 打开 home 并关闭 login
          </button>

          <button
            v-if="diagnosticsEnabled && platform.runtime.isWindows"
            type="button"
            class="px-14px py-8px rounded-8px bg-#b45309 text-#ffffff border-0 cursor-pointer text-13px"
            data-testid="v2-window-open-login"
            aria-label="切回登录窗口"
            @click="switchToLoginWindow">
            Windows: 打开 login 并销毁 home
          </button>
        </div>

        <div
          v-if="smokeStatus"
          class="text-13px font-600"
          :class="smokeStatus === 'PASS' ? 'text-#15803d' : 'text-#b91c1c'"
          data-testid="v2-smoke-status">
          结果：{{ smokeStatus }}
        </div>

        <ul class="m-0 pl-18px text-12px flex flex-col gap-4px" data-testid="v2-smoke-log">
          <li v-for="(line, idx) in logs" :key="idx" class="break-all">{{ line }}</li>
        </ul>
      </section>

      <section
        class="bg-#ffffff rounded-12px p-16px border border-solid border-#e5e7eb flex flex-col gap-10px"
        data-testid="v2-m1-evidence-panel">
        <div class="flex items-center justify-between gap-8px">
          <h2 class="text-15px font-600 m-0">M1 脱敏证据追踪（零凭据）</h2>
          <div class="flex gap-8px">
            <button
              type="button"
              class="px-10px py-5px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-12px cursor-pointer"
              data-testid="v2-m1-evidence-refresh"
              aria-label="刷新 M1 证据列表"
              @click="refreshEvidence">
              刷新 ({{ evidenceEntries.length }})
            </button>
            <button
              type="button"
              class="px-10px py-5px rounded-6px border border-solid border-#d1d5db bg-#ffffff text-12px cursor-pointer"
              data-testid="v2-m1-evidence-clear"
              aria-label="清空 M1 证据列表"
              @click="clearEvidence">
              清空
            </button>
          </div>
        </div>
        <pre
          class="m-0 p-10px rounded-8px bg-#0f172a text-#e2e8f0 text-11px max-h-240px overflow-auto"
          data-testid="v2-m1-evidence-json"
          >{{ evidenceJson }}</pre
        >
      </section>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { resolveV2Endpoints } from '@/config/deployment'
import { isV2DiagnosticsEnabled } from '@/config/diagnostics'
import { runH5DiagnosticsFixtureSmoke } from '@/config/diagnosticsSmoke'
import { type M1EvidenceEntry, sharedM1EvidenceRecorder } from '@/core/m1Evidence'
import { getPlatform } from '@/platform'
import { defaultNativeBridge } from '@/platform/native/tauriInvoke'
import { resolveEffectiveLayoutMode } from '@/router/webLayout'

interface NativeIsolationSmokeReport {
  runId: string
  fixtureRootRel: string
  accountASegment: string
  accountBSegment: string
  accountADbRel: string
  accountBDbRel: string
  tablesCount: number
  walMode: boolean
  isolationVerified: boolean
  attachmentIsolationVerified: boolean
  staleEpochRejected: boolean
  staleErrorCode: string
  fixtureCleaned: boolean
}

const route = useRoute()
const diagnosticsEnabled = isV2DiagnosticsEnabled()
const platform = getPlatform()
const effectiveLayoutMode = computed(() => resolveEffectiveLayoutMode(route, platform.runtime))
const endpoints = resolveV2Endpoints({ runtimePlatform: platform.runtime.runtimePlatform })
const sanitizedRoutePath =
  typeof window !== 'undefined' ? `${window.location.pathname}${window.location.hash}` : '/v2/diagnostics'

const currentEpoch = ref(platform.sessionEpoch.current)
const running = ref(false)
const smokeStatus = ref<'PASS' | 'FAIL' | ''>('')
const logs = ref<string[]>([])
const evidenceEntries = ref<M1EvidenceEntry[]>(sharedM1EvidenceRecorder.list())
const evidenceJson = computed(() => JSON.stringify(evidenceEntries.value, null, 2))

const refreshEvidence = () => {
  evidenceEntries.value = sharedM1EvidenceRecorder.list()
}

const clearEvidence = () => {
  sharedM1EvidenceRecorder.clear()
  evidenceEntries.value = []
}

const unsubEpoch = platform.sessionEpoch.onChange((epoch) => {
  currentEpoch.value = epoch
})

onUnmounted(() => {
  unsubEpoch()
})

const pushLog = (message: string) => {
  logs.value.push(`[${new Date().toISOString().slice(11, 19)}] ${message}`)
}

const runNativeIsolationCheck = async () => {
  const report = await defaultNativeBridge.invoke<NativeIsolationSmokeReport>('v2_diagnostics_run_isolation_smoke')
  pushLog(`Native fixture runId=${report.runId}, tables=${report.tablesCount}, walMode=${String(report.walMode)}`)
  pushLog(`Native accountA db=${report.accountADbRel}`)
  pushLog(`Native accountB db=${report.accountBDbRel}`)
  pushLog(
    `Native isolationVerified=${String(report.isolationVerified)}, attachmentIsolationVerified=${String(report.attachmentIsolationVerified)}`
  )
  pushLog(
    `Native staleEpochRejected=${String(report.staleEpochRejected)} (code=${report.staleErrorCode}), fixtureCleaned=${String(report.fixtureCleaned)}`
  )
  if (
    report.tablesCount !== 8 ||
    !report.walMode ||
    !report.isolationVerified ||
    !report.attachmentIsolationVerified ||
    !report.staleEpochRejected ||
    !report.fixtureCleaned
  ) {
    throw new Error('Native isolated smoke assertions failed')
  }
}

const runWebIsolationCheck = async () => {
  await runH5DiagnosticsFixtureSmoke({
    onLog: (msg) => pushLog(msg)
  })
}

const runIsolationSelfCheck = async () => {
  running.value = true
  smokeStatus.value = ''
  logs.value = []
  try {
    if (platform.runtime.isNative) {
      await runNativeIsolationCheck()
    } else {
      await runWebIsolationCheck()
    }
    smokeStatus.value = 'PASS'
  } catch (error) {
    smokeStatus.value = 'FAIL'
    pushLog(`ERROR: ${error instanceof Error ? error.message : String(error)}`)
  } finally {
    running.value = false
  }
}

const switchToHomeWindow = async () => {
  if (!diagnosticsEnabled) return
  await platform.window.openHomeAndCloseLogin()
}

const switchToLoginWindow = async () => {
  if (!diagnosticsEnabled) return
  await platform.window.openLoginAndCloseHome({
    code: 'DIAGNOSTIC_LOGOUT',
    message: '诊断页触发切回登录窗',
    level: 'info'
  })
}
</script>
