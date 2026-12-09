<template>
  <div class="min-h-screen bg-#f7f8fa text-#1f2329 p-16px box-border" data-testid="v2-diagnostics-page">
    <div class="max-w-720px mx-auto flex flex-col gap-16px">
      <header class="bg-#ffffff rounded-12px p-16px border border-solid border-#e5e7eb">
        <h1 class="text-18px font-600 m-0">aichat V2 三端底座诊断页（#538）</h1>
        <p class="text-12px text-#64748b mt-6px mb-0">
          用于验证双轴判定、根相对端点、A → B → A 切号存储隔离、H5 双库 LRU/ObjectURL 与 Windows 两窗切换。
        </p>
      </header>

      <section
        class="bg-#ffffff rounded-12px p-16px border border-solid border-#e5e7eb flex flex-col gap-8px"
        data-testid="v2-runtime-card">
        <h2 class="text-15px font-600 m-0">运行态与端点基址</h2>
        <div class="grid grid-cols-2 gap-8px text-13px">
          <div>
            runtimePlatform: <strong data-testid="v2-runtime-platform">{{ platform.runtime.runtimePlatform }}</strong>
          </div>
          <div>
            layoutMode: <strong data-testid="v2-layout-mode">{{ platform.runtime.layoutMode }}</strong>
          </div>
          <div>
            clientType: <strong data-testid="v2-client-type">{{ platform.runtime.clientType }}</strong>
          </div>
          <div>
            platformMode: <strong data-testid="v2-platform-mode">{{ platform.mode }}</strong>
          </div>
          <div>
            sessionEpoch: <strong data-testid="v2-session-epoch">{{ currentEpoch }}</strong>
          </div>
          <div>
            apiBaseUrl: <strong data-testid="v2-api-base">{{ endpoints.apiBaseUrl }}</strong>
          </div>
          <div class="col-span-2 break-all">
            wsUrl: <strong data-testid="v2-ws-url">{{ endpoints.wsUrl }}</strong>
          </div>
          <div class="col-span-2 break-all">
            deploymentKey: <strong data-testid="v2-deployment-key">{{ endpoints.deploymentKey }}</strong>
          </div>
          <div class="col-span-2 break-all text-12px text-#64748b">
            location: <span data-testid="v2-location-href">{{ locationHref }}</span>
          </div>
        </div>
      </section>

      <section
        class="bg-#ffffff rounded-12px p-16px border border-solid border-#e5e7eb flex flex-col gap-12px"
        data-testid="v2-smoke-actions">
        <h2 class="text-15px font-600 m-0">一键隔离自检</h2>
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
            v-if="platform.runtime.isWindows"
            type="button"
            class="px-14px py-8px rounded-8px bg-#0f766e text-#ffffff border-0 cursor-pointer text-13px"
            data-testid="v2-window-open-home"
            aria-label="切换到主窗口"
            @click="switchToHomeWindow">
            Windows: 打开 home 并关闭 login
          </button>

          <button
            v-if="platform.runtime.isWindows"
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
    </div>
  </div>
</template>

<script setup lang="ts">
import { resolveV2Endpoints } from '@/v2/config/deployment'
import { getPlatform } from '@/v2/platform'
import { SessionEpochStaleError } from '@/v2/platform/contracts/http'
import { defaultNativeBridge } from '@/v2/platform/native/tauriInvoke'
import { SessionEpochController } from '@/v2/platform/sessionEpoch'
import { createObjectUrlRegistry } from '@/v2/platform/web/objectUrlRegistry'
import { createWebStoragePort } from '@/v2/platform/web/webStoragePort'

const platform = getPlatform()
const endpoints = resolveV2Endpoints({ runtimePlatform: platform.runtime.runtimePlatform })
const locationHref = typeof window !== 'undefined' ? window.location.href : ''

const currentEpoch = ref(platform.sessionEpoch.current)
const running = ref(false)
const smokeStatus = ref<'PASS' | 'FAIL' | ''>('')
const logs = ref<string[]>([])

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
  const dep = endpoints.deploymentKey
  const snapA = await defaultNativeBridge.invoke<{ sessionEpoch: number }>('v2_session_activate', {
    input: {
      deploymentKey: dep,
      accountId: 'smoke_alice_a',
      sessionId: 'smoke_sess_a',
      accessToken: 'smoke_tok_a',
      apiBaseUrl: endpoints.apiBaseUrl
    }
  })
  const pathsA = await defaultNativeBridge.invoke<{ dbPath: string }>('v2_get_account_paths', {
    sessionEpoch: snapA.sessionEpoch
  })
  await defaultNativeBridge.invoke('v2_storage_set_meta', {
    key: 'smoke_owner',
    value: 'alice',
    sessionEpoch: snapA.sessionEpoch
  })
  pushLog(`Native A activated epoch=${snapA.sessionEpoch}, db=${pathsA.dbPath}`)

  const snapB = await defaultNativeBridge.invoke<{ sessionEpoch: number }>('v2_session_activate', {
    input: {
      deploymentKey: dep,
      accountId: 'smoke_bob_b',
      sessionId: 'smoke_sess_b',
      accessToken: 'smoke_tok_b',
      apiBaseUrl: endpoints.apiBaseUrl
    }
  })
  const pathsB = await defaultNativeBridge.invoke<{ dbPath: string }>('v2_get_account_paths', {
    sessionEpoch: snapB.sessionEpoch
  })
  const seenInB = await defaultNativeBridge.invoke<string | null>('v2_storage_get_meta', {
    key: 'smoke_owner',
    sessionEpoch: snapB.sessionEpoch
  })
  if (pathsA.dbPath === pathsB.dbPath || seenInB !== null) {
    throw new Error(`账号隔离失败: dbA=${pathsA.dbPath}, dbB=${pathsB.dbPath}, seenInB=${String(seenInB)}`)
  }
  pushLog(`Native B isolated epoch=${snapB.sessionEpoch}, db=${pathsB.dbPath}, seenInB=null`)

  let staleRejected = false
  try {
    await defaultNativeBridge.invoke('v2_storage_set_meta', {
      key: 'poison',
      value: 'bad',
      sessionEpoch: snapA.sessionEpoch
    })
  } catch (error) {
    if (String(error).includes('SESSION_EPOCH_STALE')) {
      staleRejected = true
    }
  }
  if (!staleRejected) {
    throw new Error('旧 epoch A 写入未被 SESSION_EPOCH_STALE 拦截')
  }
  pushLog('Stale epoch A write rejected with SESSION_EPOCH_STALE')

  const snapA2 = await defaultNativeBridge.invoke<{ sessionEpoch: number }>('v2_session_activate', {
    input: {
      deploymentKey: dep,
      accountId: 'smoke_alice_a',
      sessionId: 'smoke_sess_a2',
      accessToken: 'smoke_tok_a2',
      apiBaseUrl: endpoints.apiBaseUrl
    }
  })
  const restoredA = await defaultNativeBridge.invoke<string | null>('v2_storage_get_meta', {
    key: 'smoke_owner',
    sessionEpoch: snapA2.sessionEpoch
  })
  if (restoredA !== 'alice') {
    throw new Error(`切回 A 恢复失败: restoredA=${String(restoredA)}`)
  }
  await defaultNativeBridge.invoke('v2_session_invalidate')
  pushLog(`Native A restored cleanly (smoke_owner=${restoredA}) and invalidated`)
}

const runWebIsolationCheck = async () => {
  const epochCtrl = new SessionEpochController()
  const registry = createObjectUrlRegistry({ sessionEpoch: epochCtrl, attachBeforeUnload: false })
  const storage = createWebStoragePort({ sessionEpoch: epochCtrl, maxBlobCacheBytes: 1024 })
  const dep = endpoints.deploymentKey

  try {
    const epochA = epochCtrl.bump('smoke_a')
    await storage.openScope({ deploymentKey: dep, accountId: 'smoke_alice_a', sessionEpoch: epochA })
    const dbNamesA = storage.getActiveDbNames()
    await storage.setMeta('smoke_owner', 'alice', epochA)
    await storage.upsertMessages(
      [
        {
          roomId: 'r_smoke',
          messageId: 'm_1',
          seq: '1',
          senderId: 'smoke_alice_a',
          senderType: 'HUMAN',
          kind: 'TEXT',
          bodyJson: JSON.stringify({ text: 'keep history on LRU' }),
          mentionsJson: null,
          inReplyTo: null,
          clientMessageId: null,
          committedAt: new Date().toISOString()
        }
      ],
      epochA
    )
    const blobA = new Blob([new Uint8Array(400)], { type: 'application/octet-stream' })
    const urlA = registry.create(blobA, epochA)
    await storage.putBlob(
      { attachmentId: 'att_1', roomId: 'r_smoke', contentType: 'application/octet-stream', byteSize: 400, blob: blobA },
      epochA
    )
    await storage.putBlob(
      { attachmentId: 'att_2', roomId: 'r_smoke', contentType: 'application/octet-stream', byteSize: 400, blob: blobA },
      epochA
    )
    const lruRes = await storage.putBlob(
      { attachmentId: 'att_3', roomId: 'r_smoke', contentType: 'application/octet-stream', byteSize: 400, blob: blobA },
      epochA
    )
    const msgsAfterLru = await storage.listRoomMessages({ roomId: 'r_smoke', limit: 10 }, epochA)
    if (lruRes.evictedIds.length === 0 || msgsAfterLru.length !== 1) {
      throw new Error(`H5 双库 LRU 异常: evicted=${lruRes.evictedIds.join(',')}, msgs=${msgsAfterLru.length}`)
    }
    pushLog(
      `H5 A DBs=${dbNamesA?.historyDbName} + ${dbNamesA?.blobsDbName}; LRU evicted=${lruRes.evictedIds.join(',')}, history intact`
    )

    const epochB = epochCtrl.bump('smoke_b')
    if (registry.has(urlA) || registry.size() !== 0) {
      throw new Error('切号后 ObjectURL 未立即撤销')
    }
    pushLog('ObjectURL revoked synchronously on epoch bump')

    let staleRejected = false
    try {
      await storage.setMeta('poison', 'bad', epochA)
    } catch (err) {
      if (err instanceof SessionEpochStaleError) {
        staleRejected = true
      }
    }
    if (!staleRejected) {
      throw new Error('旧 epoch A 写入未被拦截')
    }

    await storage.openScope({ deploymentKey: dep, accountId: 'smoke_bob_b', sessionEpoch: epochB })
    const seenInB = await storage.getMeta('smoke_owner', epochB)
    if (seenInB !== null) {
      throw new Error(`H5 账号 B 串读到账号 A 数据: ${seenInB}`)
    }
    pushLog(`H5 B isolated cleanly (${storage.getActiveDbNames()?.historyDbName})`)

    const epochA2 = epochCtrl.bump('smoke_a2')
    await storage.openScope({ deploymentKey: dep, accountId: 'smoke_alice_a', sessionEpoch: epochA2 })
    const restoredA = await storage.getMeta('smoke_owner', epochA2)
    if (restoredA !== 'alice') {
      throw new Error(`H5 切回 A 恢复失败: ${String(restoredA)}`)
    }
    pushLog('H5 A restored intact with zero history loss')
    await storage.closeScope(epochA2)
  } finally {
    registry.dispose()
  }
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
  await platform.window.openHomeAndCloseLogin()
}

const switchToLoginWindow = async () => {
  await platform.window.openLoginAndCloseHome({
    code: 'DIAGNOSTIC_LOGOUT',
    message: '诊断页触发切回登录窗',
    level: 'info'
  })
}
</script>
