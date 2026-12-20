import { flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetV2CoreContextForTest } from '@/v2/core/context'
import { renderSafeAiclawMarkdown } from '@/v2/core/markdown'
import { AICLAW_STATUS_POLL_INTERVAL_MS, describeAiclawTaskState, useV2AiclawStore } from '@/v2/core/stores/aiclaw'
import { useV2ChatStore } from '@/v2/core/stores/chat'
import { useV2SessionStore } from '@/v2/core/stores/session'
import {
  type AiclawTaskViewDto,
  isAiclawRefreshableTask,
  type RoomSummaryDto,
  type ServerMessageDto
} from '@/v2/core/types'
import { createPlatformContainer } from '@/v2/platform'
import { V2HttpError } from '@/v2/platform/contracts/http'

function makeRoom(overrides: Partial<RoomSummaryDto> = {}): RoomSummaryDto {
  return {
    roomId: 'grp_r2',
    roomType: 'GROUP',
    peerUserId: null,
    name: 'R2 回归群',
    avatarUrl: null,
    ownerId: 'usr_alice_01',
    updatedAt: '2026-12-13T08:00:00.000Z',
    memberEpoch: '1',
    membershipVersion: '1',
    roomLastSeq: '10',
    readSeq: '10',
    pinned: false,
    muted: false,
    remark: null,
    previewMessage: null,
    visibleUnreadCount: 0,
    ...overrides
  }
}

describe('v2 #545 PR #142 P0/P1 & Authoritative R2 Regressions', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetV2CoreContextForTest()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  // === Markdown P0 + P1 回归 ===

  it('P0: never enters an infinite loop on malformed fences, info-strings with spaces/backticks, or abnormal EOF', () => {
    const traps = [
      '```foo bar\nhello\n```',
      '```a.b.c\nline',
      '```a`b\nnot a fence',
      '~~~a`b\ntilde allows backtick\n~~~',
      '```\n',
      '   ```ts title="demo"\nconst a = 1\n   ```   ',
      '    ```not-a-fence-4-spaces',
      '***___~~~`[[((',
      '>>>\n---',
      '| a | b |\n| --- |'
    ]
    for (const input of traps) {
      const html = renderSafeAiclawMarkdown(input)
      expect(typeof html).toBe('string')
      expect(html.length).toBeGreaterThan(0)
    }
  })

  it('P1: enforces CommonMark fenced code block boundaries (```, ~~~, 0-3 spaces, >= opening length, inner shorter/different fences, unclosed EOF)', () => {
    // 4-backtick block containing literal ``` and ~~~ inside without premature closing
    const nestedBackticks = ['````markdown', '```ts', 'const x = 1', '```', '~~~', '````   '].join('\n')
    const html1 = renderSafeAiclawMarkdown(nestedBackticks)
    const div1 = document.createElement('div')
    div1.innerHTML = html1
    const pre1 = div1.querySelectorAll('pre')
    expect(pre1).toHaveLength(1)
    expect(pre1[0].textContent).toBe('```ts\nconst x = 1\n```\n~~~')

    // Tilde fence ~~~ containing ``` and shorter ~~ inside, closed by ~~~~
    const tildeFence = ['  ~~~js', '  ```', '  ~~', '  const y = 2', '  ~~~~  '].join('\n')
    const html2 = renderSafeAiclawMarkdown(tildeFence)
    const div2 = document.createElement('div')
    div2.innerHTML = html2
    const pre2 = div2.querySelectorAll('pre')
    expect(pre2).toHaveLength(1)
    expect(pre2[0].textContent).toBe('```\n~~\nconst y = 2')

    // Backtick info-string with backtick is NOT a fenced code block
    const invalidInfo = '```a`b\nplain line'
    const div3 = document.createElement('div')
    div3.innerHTML = renderSafeAiclawMarkdown(invalidInfo)
    expect(div3.querySelectorAll('pre')).toHaveLength(0)

    // 4 leading spaces is NOT a fenced code block
    const fourSpaces = '    ```ts\n    code\n    ```'
    const div4 = document.createElement('div')
    div4.innerHTML = renderSafeAiclawMarkdown(fourSpaces)
    expect(div4.querySelectorAll('pre')).toHaveLength(0)

    // Unclosed fence safely converges to EOF
    const unclosed = '~~~py\nprint("eof")'
    const div5 = document.createElement('div')
    div5.innerHTML = renderSafeAiclawMarkdown(unclosed)
    expect(div5.querySelectorAll('pre')).toHaveLength(1)
    expect(div5.querySelector('pre')?.textContent).toBe('print("eof")')
  })

  it('P1: tokenizes inline code and inline links first so underscores/stars/tildes/parens in URLs and attributes are never corrupted', () => {
    const md = [
      'Check [docs_v2](https://example.com/foo_bar_baz/a*b*c/~tilde~/(paren)_end?x=1&y=2) and _italic_!',
      'Angle: [angle](<https://example.com/a_(b)_c>) and [`code_with_*_~`](https://example.com/path_1_2)',
      'Escaped: \\*not italic\\* \\_not italic\\_ \\<script\\>alert(1)\\</script\\>',
      'Bad: [js](javascript:alert(1)) [ent](&#x6a;avascript:alert(1)) [data](data:text/html,<script>1</script>)'
    ].join('\n\n')

    const html = renderSafeAiclawMarkdown(md)
    const div = document.createElement('div')
    div.innerHTML = html

    const links = Array.from(div.querySelectorAll('a'))
    expect(links).toHaveLength(3)
    expect(links[0].getAttribute('href')).toBe('https://example.com/foo_bar_baz/a*b*c/~tilde~/(paren)_end?x=1&y=2')
    expect(links[0].getAttribute('target')).toBe('_blank')
    expect(links[0].getAttribute('rel')).toBe('noopener noreferrer')
    expect(links[1].getAttribute('href')).toBe('https://example.com/a_(b)_c')
    expect(links[2].getAttribute('href')).toBe('https://example.com/path_1_2')
    expect(links[2].querySelector('code')?.textContent).toBe('code_with_*_~')

    // Ensure emphasis worked outside links without touching href/target
    const ems = Array.from(div.querySelectorAll('em')).map((e) => e.textContent)
    expect(ems).toEqual(['italic'])

    // Zero dangerous elements or event handlers
    expect(div.querySelectorAll('script, img, iframe, svg')).toHaveLength(0)
    expect(html).not.toContain('javascript:')
    expect(html).not.toContain('data:text/html')
  })

  it('P1: renders 64 KiB - 256 KiB adversarial malformed inputs in strict linear time O(n)', () => {
    const payloads = [
      '['.repeat(262_144),
      '('.repeat(262_144),
      '`'.repeat(262_144),
      '*'.repeat(262_144),
      '_'.repeat(262_144),
      '~'.repeat(262_144),
      '|'.repeat(262_144),
      '[a]('.repeat(65_000),
      '[a](('.repeat(50_000),
      `${'[a](https://x('.repeat(8_000)}${')'.repeat(8_000)}`,
      '```foo bar\n'.repeat(15_000),
      '```a`b\n'.repeat(15_000)
    ]

    for (const payload of payloads) {
      const t0 = performance.now()
      const html = renderSafeAiclawMarkdown(payload)
      const elapsedMs = performance.now() - t0
      expect(typeof html).toBe('string')
      expect(elapsedMs).toBeLessThan(1500)
    }
  })

  // === 阿杰权威 R2 回归矩阵（10 项全覆盖） ===

  it('R2-1,2,3,4: same-version 4h heartbeats update lastHeartbeatAt/awaitingConfirmation, zero-heartbeat obeys =180s/false vs >180s/true, recovery clears warning, immune to extreme client clock skew', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const chatStore = useV2ChatStore()
    const aiclawStore = useV2AiclawStore()
    sessionStore.bindPlatform(platform)

    let serverTask: AiclawTaskViewDto = {
      deliveryId: 'd_hb',
      messageId: 'm_hb',
      targetAiclawId: 'ac_1',
      state: 'RUNNING',
      version: '2',
      runId: 'run_hb',
      lastHeartbeatAt: null,
      awaitingConfirmation: false
    }

    platform.mockControls!.setHttpHandler((req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') return { items: [makeRoom()], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/blocks') return { items: [] }
      if (req.method === 'POST' && req.path === '/api/v2/rooms/grp_r2/aiclaw-tasks/status') {
        return { items: [{ ...serverTask }] }
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    await flushPromises()

    // R2-2: 零心跳 =180s（服务端 awaitingConfirmation=false）-> 正常运行中；哪怕端侧时钟快了 10 小时也不误报
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse('2026-12-13T18:00:00.000Z')) // +10h skew
    await aiclawStore.syncRoomTaskStatuses('grp_r2', ['m_hb'])
    expect(aiclawStore.tasksByRoom.grp_r2['m_hb::ac_1'].lastHeartbeatAt).toBeNull()
    expect(aiclawStore.tasksByRoom.grp_r2['m_hb::ac_1'].awaitingConfirmation).toBe(false)
    expect(describeAiclawTaskState(aiclawStore.tasksByRoom.grp_r2['m_hb::ac_1']).label).toBe('运行中')

    // R2-2 + R2-4: 零心跳 >180s（服务端 awaitingConfirmation=true），即便端侧时钟倒退 10 小时也必须展示待确认（不压制服务端 true）
    vi.setSystemTime(Date.parse('2026-12-12T22:00:00.000Z')) // -10h skew
    serverTask = { ...serverTask, lastHeartbeatAt: null, awaitingConfirmation: true }
    await aiclawStore.syncRoomTaskStatuses('grp_r2', ['m_hb'])
    expect(aiclawStore.tasksByRoom.grp_r2['m_hb::ac_1'].awaitingConfirmation).toBe(true)
    expect(describeAiclawTaskState(aiclawStore.tasksByRoom.grp_r2['m_hb::ac_1']).label).toContain('180s 无心跳')

    // R2-1 + R2-3: 4 小时运行期间同 version="2" 连续心跳更新 lastHeartbeatAt，显式 false 立即清警告
    for (let hour = 1; hour <= 4; hour += 1) {
      const hh = String(8 + hour).padStart(2, '0')
      const iso = `2026-12-13T${hh}:00:00.000Z`
      serverTask = { ...serverTask, version: '2', lastHeartbeatAt: iso, awaitingConfirmation: false }
      await aiclawStore.syncRoomTaskStatuses('grp_r2', ['m_hb'])
      const entry = aiclawStore.tasksByRoom.grp_r2['m_hb::ac_1']
      expect(entry.version).toBe('2')
      expect(entry.lastHeartbeatAt).toBe(iso)
      expect(entry.awaitingConfirmation).toBe(false)
      expect(describeAiclawTaskState(entry).label).toBe('运行中')
    }

    // R2-3: 中途停跳 -> awaitingConfirmation=true -> 恢复心跳 -> awaitingConfirmation=false 自动清警告（同 version）
    serverTask = {
      ...serverTask,
      version: '2',
      lastHeartbeatAt: '2026-12-13T12:00:00.000Z',
      awaitingConfirmation: true
    }
    await aiclawStore.syncRoomTaskStatuses('grp_r2', ['m_hb'])
    expect(describeAiclawTaskState(aiclawStore.tasksByRoom.grp_r2['m_hb::ac_1']).label).toContain('180s 无心跳')

    serverTask = {
      ...serverTask,
      version: '2',
      lastHeartbeatAt: '2026-12-13T12:05:00.000Z',
      awaitingConfirmation: false
    }
    await aiclawStore.syncRoomTaskStatuses('grp_r2', ['m_hb'])
    expect(aiclawStore.tasksByRoom.grp_r2['m_hb::ac_1'].lastHeartbeatAt).toBe('2026-12-13T12:05:00.000Z')
    expect(aiclawStore.tasksByRoom.grp_r2['m_hb::ac_1'].awaitingConfirmation).toBe(false)
    expect(describeAiclawTaskState(aiclawStore.tasksByRoom.grp_r2['m_hb::ac_1']).label).toBe('运行中')
    expect(chatStore.roomsById.grp_r2).toBeDefined()
  })

  it('R2-5: non-terminal manual refresh preserves awaitingConfirmation: true until follow-up status writes back (both still-true and recovered-false)', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const aiclawStore = useV2AiclawStore()
    sessionStore.bindPlatform(platform)

    let resolveFollowupStatus!: (val: unknown) => void
    let followupStatusPromise: Promise<unknown> = new Promise((r) => {
      resolveFollowupStatus = r
    })
    let statusCalls = 0

    platform.mockControls!.setHttpHandler((req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') return { items: [makeRoom()], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/blocks') return { items: [] }
      if (req.method === 'POST' && req.path === '/api/v2/rooms/grp_r2/runs/run_r5/refresh') {
        return { runId: 'run_r5', state: 'RUNNING', roomId: 'grp_r2', inReplyTo: 'm_r5', terminal: false }
      }
      if (req.method === 'POST' && req.path === '/api/v2/rooms/grp_r2/aiclaw-tasks/status') {
        statusCalls += 1
        return followupStatusPromise
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    await flushPromises()

    // 初始已触发 awaitingConfirmation: true，且随时开放手动刷新
    aiclawStore.handleTaskUpdatedFrame(
      {
        roomId: 'grp_r2',
        memberEpoch: '1',
        messageId: 'm_r5',
        task: {
          deliveryId: 'd_r5',
          messageId: 'm_r5',
          targetAiclawId: 'ac_1',
          state: 'RUNNING',
          version: '2',
          runId: 'run_r5',
          lastHeartbeatAt: '2026-12-13T08:00:00.000Z',
          awaitingConfirmation: true
        }
      },
      sessionStore.sessionEpoch
    )
    expect(isAiclawRefreshableTask(aiclawStore.tasksByRoom.grp_r2['m_r5::ac_1'])).toBe(true)

    // 1) 手动 refresh 返回非终态后、随后的 status 尚未返回前：严禁强行清除 awaitingConfirmation: true
    const refreshP1 = aiclawStore.refreshTaskRun('grp_r2', 'run_r5', { messageId: 'm_r5', targetAiclawId: 'ac_1' })
    await flushPromises()
    expect(statusCalls).toBe(1)
    expect(aiclawStore.tasksByRoom.grp_r2['m_r5::ac_1'].awaitingConfirmation).toBe(true)
    expect(aiclawStore.tasksByRoom.grp_r2['m_r5::ac_1'].lastHeartbeatAt).toBe('2026-12-13T08:00:00.000Z')

    // 补查仍旧返回 awaitingConfirmation: true
    resolveFollowupStatus({
      items: [
        {
          deliveryId: 'd_r5',
          messageId: 'm_r5',
          targetAiclawId: 'ac_1',
          state: 'RUNNING',
          version: '2',
          runId: 'run_r5',
          lastHeartbeatAt: '2026-12-13T08:00:00.000Z',
          awaitingConfirmation: true
        }
      ]
    })
    await refreshP1
    expect(aiclawStore.tasksByRoom.grp_r2['m_r5::ac_1'].awaitingConfirmation).toBe(true)

    // 2) 再次手动 refresh -> 补查返回恢复为 awaitingConfirmation: false 与新心跳 -> 清除警告
    followupStatusPromise = Promise.resolve({
      items: [
        {
          deliveryId: 'd_r5',
          messageId: 'm_r5',
          targetAiclawId: 'ac_1',
          state: 'RUNNING',
          version: '2',
          runId: 'run_r5',
          lastHeartbeatAt: '2026-12-13T08:04:00.000Z',
          awaitingConfirmation: false
        }
      ]
    })
    await aiclawStore.refreshTaskRun('grp_r2', 'run_r5', { messageId: 'm_r5', targetAiclawId: 'ac_1' })
    expect(statusCalls).toBe(2)
    expect(aiclawStore.tasksByRoom.grp_r2['m_r5::ac_1'].awaitingConfirmation).toBe(false)
    expect(aiclawStore.tasksByRoom.grp_r2['m_r5::ac_1'].lastHeartbeatAt).toBe('2026-12-13T08:04:00.000Z')
    expect(describeAiclawTaskState(aiclawStore.tasksByRoom.grp_r2['m_r5::ac_1']).label).toBe('运行中')
  })

  it('R2-6 & R2-8: chunks >50 messageIds (<=50/batch), never prunes unqueried 51+ items, precisely prunes only omitted target without synthesizing REJECTED_PERMISSION or DONE', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const aiclawStore = useV2AiclawStore()
    sessionStore.bindPlatform(platform)

    const statusBatches: string[][] = []
    let failSecondBatch = true

    platform.mockControls!.setHttpHandler((req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') return { items: [makeRoom()], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/blocks') return { items: [] }
      if (req.method === 'POST' && req.path === '/api/v2/rooms/grp_r2/aiclaw-tasks/status') {
        const ids = (req.body as { messageIds: string[] }).messageIds
        statusBatches.push([...ids])
        if (statusBatches.length === 2 && failSecondBatch) {
          throw new V2HttpError(503, 'TEMP_UNAVAILABLE', 'temp', 'req_503')
        }
        // 第一批：对 m_1 有 ac_1 与 ac_2 两个目标，仅返回 ac_2（精准省略 ac_1）；m_2..m_50 正常返回
        const items: AiclawTaskViewDto[] = []
        for (const id of ids) {
          if (id === 'm_1') {
            items.push({
              deliveryId: 'd_1_ac2',
              messageId: 'm_1',
              targetAiclawId: 'ac_2',
              state: 'RUNNING',
              version: '2',
              runId: 'run_1_ac2',
              awaitingConfirmation: false
            })
          } else {
            items.push({
              deliveryId: `d_${id}`,
              messageId: id,
              targetAiclawId: 'ac_1',
              state: 'RUNNING',
              version: '1',
              runId: `run_${id}`,
              awaitingConfirmation: false
            })
          }
        }
        return { items }
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    await flushPromises()

    // 预置 55 条消息任务，其中 m_1 有 ac_1 + ac_2 双目标，m_1 另有一条已终态 ac_done 不得被改写
    const all55Ids: string[] = []
    for (let idx = 1; idx <= 55; idx += 1) {
      const msgId = `m_${idx}`
      all55Ids.push(msgId)
      aiclawStore.ingestMessageDeliveries('grp_r2', '1', msgId, [
        {
          deliveryId: `d_${msgId}`,
          messageId: msgId,
          targetAiclawId: 'ac_1',
          state: 'RUNNING',
          version: '1',
          runId: `run_${msgId}`
        }
      ])
    }
    aiclawStore.ingestMessageDeliveries('grp_r2', '1', 'm_1', [
      {
        deliveryId: 'd_1_ac2',
        messageId: 'm_1',
        targetAiclawId: 'ac_2',
        state: 'RUNNING',
        version: '1',
        runId: 'run_1_ac2'
      },
      {
        deliveryId: 'd_1_done',
        messageId: 'm_1',
        targetAiclawId: 'ac_done',
        state: 'COMPLETED',
        version: '4',
        runId: 'run_1_done',
        replyMessageId: 'm_reply'
      }
    ])

    // 第 1 批（50 条）成功、第 2 批（5 条）503 失败：验证严格 <=50 分批
    await expect(aiclawStore.syncRoomTaskStatuses('grp_r2', all55Ids)).rejects.toMatchObject({ status: 503 })
    expect(statusBatches).toHaveLength(2)
    expect(statusBatches[0]).toHaveLength(50)
    expect(statusBatches[1]).toHaveLength(5)

    // R2-6 + R2-8：m_1 仅缺 ac_1 -> 精准移除 m_1::ac_1 与其条目 BUSY，绝不合成 REJECTED_PERMISSION，保留 ac_2 与已终态 ac_done
    expect(aiclawStore.tasksByRoom.grp_r2['m_1::ac_1']).toBeUndefined()
    expect(aiclawStore.busyByRoom.grp_r2?.['m_1::ac_1']).toBeUndefined()
    expect(aiclawStore.tasksByRoom.grp_r2['m_1::ac_2']?.state).toBe('RUNNING')
    expect(aiclawStore.tasksByRoom.grp_r2['m_1::ac_done']?.state).toBe('COMPLETED')

    // 未成功提交/第 51-55 条绝不被误删！
    for (let idx = 51; idx <= 55; idx += 1) {
      expect(aiclawStore.tasksByRoom.grp_r2[`m_${idx}::ac_1`]?.state).toBe('RUNNING')
    }

    // R2-8: 同代后续权威行重新返回（因为没有伪造 DONE 或永久封禁），可干净恢复展示！
    failSecondBatch = false
    aiclawStore.handleTaskUpdatedFrame(
      {
        roomId: 'grp_r2',
        memberEpoch: '1',
        messageId: 'm_1',
        task: {
          deliveryId: 'd_m_1',
          messageId: 'm_1',
          targetAiclawId: 'ac_1',
          state: 'RUNNING',
          version: '2',
          runId: 'run_m_1',
          awaitingConfirmation: false
        }
      },
      sessionStore.sessionEpoch
    )
    expect(aiclawStore.tasksByRoom.grp_r2['m_1::ac_1']?.state).toBe('RUNNING')
    expect(aiclawStore.busyByRoom.grp_r2?.['m_1::ac_1']?.state).toBe('BUSY')
  })

  it('R2-7 & R2-10: refresh 404 RUN_NOT_FOUND pauses without evicting room, recovers via targeted status; transient status failure shows unconfirmed & allows subsequent retry', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const chatStore = useV2ChatStore()
    const aiclawStore = useV2AiclawStore()
    sessionStore.bindPlatform(platform)

    let statusMode: 'recover' | 'fail503' = 'recover'
    let resolveTargetedStatus!: (v: unknown) => void
    let holdStatus = true

    platform.mockControls!.setHttpHandler((req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') return { items: [makeRoom()], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/blocks') return { items: [] }
      if (req.method === 'POST' && req.path === '/api/v2/rooms/grp_r2/runs/run_swap/refresh') {
        throw new V2HttpError(404, 'RUN_NOT_FOUND', 'plugin epoch swapped during rpc', 'req_404')
      }
      if (req.method === 'POST' && req.path === '/api/v2/rooms/grp_r2/aiclaw-tasks/status') {
        if (statusMode === 'fail503') {
          throw new V2HttpError(503, 'TEMP_ERR', 'status down', 'req_503')
        }
        const payload = {
          items: [
            {
              deliveryId: 'd_swap',
              messageId: 'm_swap',
              targetAiclawId: 'ac_1',
              state: 'RUNNING',
              version: '3',
              runId: 'run_swap',
              lastHeartbeatAt: '2026-12-13T08:05:00.000Z',
              awaitingConfirmation: false
            }
          ]
        }
        if (holdStatus) {
          return new Promise((resolve) => {
            resolveTargetedStatus = () => resolve(payload)
          })
        }
        return payload
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    await flushPromises()

    aiclawStore.handleTaskUpdatedFrame(
      {
        roomId: 'grp_r2',
        memberEpoch: '1',
        messageId: 'm_swap',
        task: {
          deliveryId: 'd_swap',
          messageId: 'm_swap',
          targetAiclawId: 'ac_1',
          state: 'RUNNING',
          version: '2',
          runId: 'run_swap',
          awaitingConfirmation: false
        }
      },
      sessionStore.sessionEpoch
    )
    expect(aiclawStore.busyByRoom.grp_r2?.['m_swap::ac_1']?.state).toBe('BUSY')

    // R2-7: refresh 404 RUN_NOT_FOUND -> 暂停旧运行态、隐藏刷新按钮、清条目 BUSY，但不删整房也不合成 REJECTED_PERMISSION
    const refreshReq = aiclawStore
      .refreshTaskRun('grp_r2', 'run_swap', { messageId: 'm_swap', targetAiclawId: 'ac_1' })
      .catch((e) => e)
    await flushPromises()

    expect(chatStore.roomsById.grp_r2).toBeDefined()
    expect(aiclawStore.tasksByRoom.grp_r2['m_swap::ac_1'].temporarilyPaused).toBe(true)
    expect(aiclawStore.tasksByRoom.grp_r2['m_swap::ac_1'].state).toBe('RUNNING')
    expect(isAiclawRefreshableTask(aiclawStore.tasksByRoom.grp_r2['m_swap::ac_1'])).toBe(false)
    expect(aiclawStore.busyByRoom.grp_r2?.['m_swap::ac_1']).toBeUndefined()

    // 定向 status 查回权威行 -> 恢复运行态、恢复刷新按钮与 BUSY
    resolveTargetedStatus(undefined)
    const err = await refreshReq
    expect(err).toMatchObject({ status: 404, code: 'RUN_NOT_FOUND' })
    expect(aiclawStore.tasksByRoom.grp_r2['m_swap::ac_1'].temporarilyPaused).toBe(false)
    expect(aiclawStore.tasksByRoom.grp_r2['m_swap::ac_1'].version).toBe('3')
    expect(isAiclawRefreshableTask(aiclawStore.tasksByRoom.grp_r2['m_swap::ac_1'])).toBe(true)
    expect(aiclawStore.busyByRoom.grp_r2?.['m_swap::ac_1']?.state).toBe('BUSY')

    // R2-10: 定向 status 临时失败 (503) -> 展示「状态暂无法确认」并保留可重试入口，随后重试成功恢复
    statusMode = 'fail503'
    holdStatus = false
    await expect(
      aiclawStore.refreshTaskRun('grp_r2', 'run_swap', { messageId: 'm_swap', targetAiclawId: 'ac_1' })
    ).rejects.toMatchObject({ status: 404, code: 'RUN_NOT_FOUND' })

    const unconfirmed = aiclawStore.tasksByRoom.grp_r2['m_swap::ac_1']
    expect(unconfirmed.temporarilyPaused).toBe(false)
    expect(unconfirmed.statusUnconfirmed).toBe(true)
    expect(describeAiclawTaskState(unconfirmed).label).toBe('状态暂无法确认')
    expect(unconfirmed.refreshNotice).toContain('状态暂无法确认')
    expect(isAiclawRefreshableTask(unconfirmed)).toBe(true)

    // 后续重试补查成功恢复
    statusMode = 'recover'
    await aiclawStore.syncRoomTaskStatuses('grp_r2', ['m_swap'])
    expect(aiclawStore.tasksByRoom.grp_r2['m_swap::ac_1'].statusUnconfirmed).toBe(false)
    expect(describeAiclawTaskState(aiclawStore.tasksByRoom.grp_r2['m_swap::ac_1']).label).toBe('运行中')
  })

  it('R2-9: stale sessionEpoch/memberEpoch/roomFenceGen/request-seq late status responses never pollute new state or prune WS-updated tasks, and 60s single-flight polling stops on leave/logout', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const chatStore = useV2ChatStore()
    const aiclawStore = useV2AiclawStore()
    sessionStore.bindPlatform(platform)

    let resolveSlowStatus1!: (v: unknown) => void
    let statusCallIdx = 0
    let pollHits = 0

    platform.mockControls!.setHttpHandler((req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') return { items: [makeRoom()], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/blocks') return { items: [] }
      if (req.method === 'POST' && req.path === '/api/v2/rooms/grp_r2/aiclaw-tasks/status') {
        statusCallIdx += 1
        pollHits += 1
        if (statusCallIdx === 1) {
          return new Promise((resolve) => {
            resolveSlowStatus1 = resolve
          })
        }
        return {
          items: [
            {
              deliveryId: 'd_race',
              messageId: 'm_race',
              targetAiclawId: 'ac_1',
              state: 'RUNNING',
              version: '4',
              runId: 'run_race',
              awaitingConfirmation: false
            }
          ]
        }
      }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    await flushPromises()

    // 未就绪房间（不在 roomsById 中）绝不以默认 memberEpoch="1" 发起破坏性查询
    expect(await aiclawStore.syncRoomTaskStatuses('room_not_ready', ['m_x'])).toEqual([])
    expect(statusCallIdx).toBe(0)

    aiclawStore.handleTaskUpdatedFrame(
      {
        roomId: 'grp_r2',
        memberEpoch: '1',
        messageId: 'm_race',
        task: {
          deliveryId: 'd_race',
          messageId: 'm_race',
          targetAiclawId: 'ac_1',
          state: 'QUEUED',
          version: '1',
          runId: 'run_race'
        }
      },
      sessionStore.sessionEpoch
    )

    // 发起慢 status 请求 #1，在途期间 WS 更新该项且新请求 #2 先完成
    const slow1 = aiclawStore.syncRoomTaskStatuses('grp_r2', ['m_race'])
    aiclawStore.handleTaskUpdatedFrame(
      {
        roomId: 'grp_r2',
        memberEpoch: '1',
        messageId: 'm_race',
        task: {
          deliveryId: 'd_race',
          messageId: 'm_race',
          targetAiclawId: 'ac_1',
          state: 'RUNNING',
          version: '3',
          runId: 'run_race',
          awaitingConfirmation: false
        }
      },
      sessionStore.sessionEpoch
    )
    await aiclawStore.syncRoomTaskStatuses('grp_r2', ['m_race'])
    expect(aiclawStore.tasksByRoom.grp_r2['m_race::ac_1'].version).toBe('4')

    // 慢请求 #1 迟到返回空 items：因序号落后且该项在途已更新，绝不能删掉或回退新态！
    resolveSlowStatus1({ items: [] })
    await slow1
    expect(aiclawStore.tasksByRoom.grp_r2['m_race::ac_1'].version).toBe('4')
    expect(aiclawStore.tasksByRoom.grp_r2['m_race::ac_1'].state).toBe('RUNNING')

    // 60s 单飞补查：进入房间启动 60s 定时器，离开房间或登出立即停止
    vi.useFakeTimers()
    pollHits = 0
    aiclawStore.startRoomTaskPolling('grp_r2')
    vi.advanceTimersByTime(AICLAW_STATUS_POLL_INTERVAL_MS)
    await flushPromises()
    expect(pollHits).toBe(1)

    // 离开房间停止轮询
    aiclawStore.startRoomTaskPolling(null)
    vi.advanceTimersByTime(AICLAW_STATUS_POLL_INTERVAL_MS * 2)
    await flushPromises()
    expect(pollHits).toBe(1)
    expect(chatStore.roomsById.grp_r2).toBeDefined()
  })
})

function makeDirectRoom(overrides: Partial<RoomSummaryDto> = {}): RoomSummaryDto {
  return makeRoom({
    roomId: 'dm_576',
    roomType: 'DIRECT',
    peerUserId: 'ac_dm_1',
    name: '',
    ownerId: null,
    roomLastSeq: '1',
    readSeq: '1',
    ...overrides
  })
}

function makeServerMessage(overrides: Partial<ServerMessageDto> = {}): ServerMessageDto {
  return {
    messageId: 'm_1',
    seq: '1',
    senderId: 'usr_alice_01',
    senderType: 'HUMAN',
    kind: 'TEXT',
    body: { text: '你好' },
    mentions: [],
    inReplyTo: null,
    committedAt: '2026-12-13T08:00:00.000Z',
    ...overrides
  }
}

function makeTaskFrame(roomId: string, task: AiclawTaskViewDto, memberEpoch = '1') {
  return {
    v: 2 as const,
    type: 'chat.task.updated' as const,
    payload: {
      roomId,
      memberEpoch,
      messageId: task.messageId,
      task
    }
  }
}

function makeCompletedTask(overrides: Partial<AiclawTaskViewDto> = {}): AiclawTaskViewDto {
  return {
    deliveryId: 'd_1',
    messageId: 'm_1',
    targetAiclawId: 'ac_dm_1',
    state: 'COMPLETED',
    version: '3',
    runId: 'run_1',
    replyMessageId: 'm_2',
    ...overrides
  }
}

describe('v2 #576 bounded active-room reply catch-up on COMPLETED task', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetV2CoreContextForTest()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function setupDirectHarness(options?: {
    rooms?: RoomSummaryDto[]
    onGetMessages?: (roomId: string, query?: Record<string, string | number | boolean | undefined>) => unknown
    onStatus?: (roomId: string) => unknown
    onRefresh?: (roomId: string, runId: string) => unknown
  }) {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const chatStore = useV2ChatStore()
    const aiclawStore = useV2AiclawStore()
    sessionStore.bindPlatform(platform)

    const rooms = options?.rooms ?? [makeDirectRoom()]
    const userMsg = makeServerMessage({ messageId: 'm_1', seq: '1' })
    const replyMsg = makeServerMessage({
      messageId: 'm_2',
      seq: '2',
      senderId: 'ac_dm_1',
      senderType: 'AICLAW',
      body: { text: '已入库回复' },
      inReplyTo: 'm_1'
    })

    platform.mockControls!.setHttpHandler((req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') return { items: rooms, nextCursor: null }
      if (req.method === 'POST' && req.path === '/api/v2/users/batch') {
        const users: Record<string, unknown> = {}
        for (const r of rooms) {
          if (r.peerUserId) {
            users[r.peerUserId] = {
              id: r.peerUserId,
              username: r.peerUserId,
              displayName: `小爪-${r.peerUserId}`,
              avatarUrl: null,
              accountType: 'AICLAW'
            }
          }
        }
        return { users }
      }
      if (req.method === 'GET' && req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/blocks') return { items: [] }
      const msgMatch = req.method === 'GET' ? /^\/api\/v2\/rooms\/([^/]+)\/messages$/.exec(req.path) : null
      if (msgMatch) {
        if (options?.onGetMessages) return options.onGetMessages(msgMatch[1], req.query)
        return {
          roomId: msgMatch[1],
          memberEpoch: '1',
          membershipVersion: '1',
          roomLastSeq: '1',
          readSeq: '1',
          messages: [userMsg],
          activeRuns: [],
          hasMore: false
        }
      }
      const statusMatch =
        req.method === 'POST' ? /^\/api\/v2\/rooms\/([^/]+)\/aiclaw-tasks\/status$/.exec(req.path) : null
      if (statusMatch) {
        return options?.onStatus ? options.onStatus(statusMatch[1]) : { items: [] }
      }
      const refreshMatch =
        req.method === 'POST' ? /^\/api\/v2\/rooms\/([^/]+)\/runs\/([^/]+)\/refresh$/.exec(req.path) : null
      if (refreshMatch && options?.onRefresh) {
        return options.onRefresh(refreshMatch[1], refreshMatch[2])
      }
      return {}
    })

    return { platform, sessionStore, chatStore, aiclawStore, userMsg, replyMsg }
  }

  it('case 1: message frame arrives first -> 0 GET /messages pulls and reply rendered once across task.updated & polling', async () => {
    let taskCompleted = false
    let getMessagesCalls = 0
    const userMsg = makeServerMessage({ messageId: 'm_1', seq: '1' })
    const { platform, sessionStore, chatStore, aiclawStore, replyMsg } = setupDirectHarness({
      onGetMessages: () => {
        getMessagesCalls += 1
        return {
          roomId: 'dm_576',
          memberEpoch: '1',
          membershipVersion: '1',
          roomLastSeq: '1',
          readSeq: '1',
          messages: [userMsg],
          activeRuns: [],
          hasMore: false
        }
      },
      onStatus: () => ({
        items: [
          taskCompleted
            ? makeCompletedTask()
            : makeCompletedTask({ state: 'RUNNING', version: '2', replyMessageId: null })
        ]
      })
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    await chatStore.selectRoom('dm_576')
    await flushPromises()
    getMessagesCalls = 0

    // chat.message arrives first
    taskCompleted = true
    platform.mockControls!.simulateIncomingFrame({
      v: 2,
      type: 'chat.message',
      payload: { roomId: 'dm_576', memberEpoch: '1', message: replyMsg }
    })
    await flushPromises()

    // Then chat.task.updated(COMPLETED) and status polling both arrive
    platform.mockControls!.simulateIncomingFrame(makeTaskFrame('dm_576', makeCompletedTask()))
    await aiclawStore.syncRoomTaskStatuses('dm_576', ['m_1'])
    await flushPromises()

    expect(getMessagesCalls).toBe(0)
    expect((chatStore.messagesByRoom.dm_576 ?? []).filter((m) => m.messageId === 'm_2')).toHaveLength(1)
    expect(aiclawStore.tasksByRoom.dm_576['m_1::ac_dm_1'].refreshNotice).toBeNull()
  })

  it('case 2: task frame arrives first in active DIRECT room with missing reply -> 1 GET /messages?limit=50, merges seq 2 once, follow-up syncRoomTaskStatuses causes 0 extra pulls', async () => {
    let serverHasReply = false
    let statusCalls = 0
    const messageQueries: Array<Record<string, string | number | boolean | undefined> | undefined> = []
    const userMsg = makeServerMessage({ messageId: 'm_1', seq: '1' })
    const replyMsg = makeServerMessage({
      messageId: 'm_2',
      seq: '2',
      senderId: 'ac_dm_1',
      senderType: 'AICLAW',
      body: { text: '补读回来的回复' },
      inReplyTo: 'm_1'
    })
    const { platform, sessionStore, chatStore, aiclawStore } = setupDirectHarness({
      onGetMessages: (_roomId, query) => {
        messageQueries.push(query)
        return {
          roomId: 'dm_576',
          memberEpoch: '1',
          membershipVersion: '1',
          roomLastSeq: serverHasReply ? '2' : '1',
          readSeq: '1',
          messages: serverHasReply ? [userMsg, replyMsg] : [userMsg],
          activeRuns: [],
          hasMore: false
        }
      },
      onStatus: () => {
        statusCalls += 1
        return {
          items: [
            serverHasReply
              ? makeCompletedTask()
              : makeCompletedTask({ state: 'RUNNING', version: '2', replyMessageId: null })
          ]
        }
      }
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    await chatStore.selectRoom('dm_576')
    await flushPromises()
    messageQueries.length = 0
    statusCalls = 0

    serverHasReply = true
    platform.mockControls!.simulateIncomingFrame(makeTaskFrame('dm_576', makeCompletedTask()))
    await flushPromises()

    expect(messageQueries).toHaveLength(1)
    expect(messageQueries[0]).toMatchObject({ limit: 50 })
    expect(statusCalls).toBeGreaterThanOrEqual(1)
    const replies = (chatStore.messagesByRoom.dm_576 ?? []).filter((m) => m.messageId === 'm_2')
    expect(replies).toHaveLength(1)
    expect(replies[0].seq).toBe('2')
    expect(aiclawStore.tasksByRoom.dm_576['m_1::ac_dm_1'].refreshNotice).toBeNull()
  })

  it('case 3: only HTTP polling returns COMPLETED + replyMessageId -> 1 GET /messages?limit=50; duplicate frames & late chat.message keep reply unique with 0 extra pulls', async () => {
    let serverCompleted = false
    const messageQueries: Array<Record<string, string | number | boolean | undefined> | undefined> = []
    const userMsg = makeServerMessage({ messageId: 'm_1', seq: '1' })
    const replyMsg = makeServerMessage({
      messageId: 'm_2',
      seq: '2',
      senderId: 'ac_dm_1',
      senderType: 'AICLAW',
      body: { text: '轮询触发补读' },
      inReplyTo: 'm_1'
    })
    const { platform, sessionStore, chatStore, aiclawStore } = setupDirectHarness({
      onGetMessages: (_roomId, query) => {
        messageQueries.push(query)
        return {
          roomId: 'dm_576',
          memberEpoch: '1',
          membershipVersion: '1',
          roomLastSeq: serverCompleted ? '2' : '1',
          readSeq: '1',
          messages: serverCompleted ? [userMsg, replyMsg] : [userMsg],
          activeRuns: [],
          hasMore: false
        }
      },
      onStatus: () => ({
        items: [
          serverCompleted
            ? makeCompletedTask()
            : makeCompletedTask({ state: 'RUNNING', version: '2', replyMessageId: null })
        ]
      })
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    await chatStore.selectRoom('dm_576')
    await flushPromises()
    expect(aiclawStore.tasksByRoom.dm_576['m_1::ac_dm_1']?.state).toBe('RUNNING')
    messageQueries.length = 0

    serverCompleted = true
    await aiclawStore.calibrateRoomPendingTasks('dm_576')
    await flushPromises()

    expect(messageQueries).toHaveLength(1)
    expect(messageQueries[0]).toMatchObject({ limit: 50 })
    expect((chatStore.messagesByRoom.dm_576 ?? []).filter((m) => m.messageId === 'm_2')).toHaveLength(1)

    platform.mockControls!.simulateIncomingFrame(makeTaskFrame('dm_576', makeCompletedTask()))
    platform.mockControls!.simulateIncomingFrame({
      v: 2,
      type: 'chat.message',
      payload: { roomId: 'dm_576', memberEpoch: '1', message: replyMsg }
    })
    await flushPromises()

    expect(messageQueries).toHaveLength(1)
    expect((chatStore.messagesByRoom.dm_576 ?? []).filter((m) => m.messageId === 'm_2')).toHaveLength(1)
  })

  it('case 4: concurrent chat.task.updated + syncRoomTaskStatuses for same missing reply coalesces into 1 single-flight GET /messages', async () => {
    let serverCompleted = false
    let holdMessages = false
    let resolveMessages!: (val: unknown) => void
    let getMessagesCalls = 0
    const userMsg = makeServerMessage({ messageId: 'm_1', seq: '1' })
    const replyMsg = makeServerMessage({
      messageId: 'm_2',
      seq: '2',
      senderId: 'ac_dm_1',
      senderType: 'AICLAW',
      body: { text: '并发单飞' },
      inReplyTo: 'm_1'
    })
    const { platform, sessionStore, chatStore, aiclawStore } = setupDirectHarness({
      onGetMessages: () => {
        getMessagesCalls += 1
        if (holdMessages) {
          return new Promise((resolve) => {
            resolveMessages = resolve
          })
        }
        return {
          roomId: 'dm_576',
          memberEpoch: '1',
          membershipVersion: '1',
          roomLastSeq: '1',
          readSeq: '1',
          messages: [userMsg],
          activeRuns: [],
          hasMore: false
        }
      },
      onStatus: () => ({
        items: [
          serverCompleted
            ? makeCompletedTask()
            : makeCompletedTask({ state: 'RUNNING', version: '2', replyMessageId: null })
        ]
      })
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    await chatStore.selectRoom('dm_576')
    await flushPromises()
    getMessagesCalls = 0
    serverCompleted = true
    holdMessages = true

    platform.mockControls!.simulateIncomingFrame(makeTaskFrame('dm_576', makeCompletedTask()))
    const pollP = aiclawStore.syncRoomTaskStatuses('dm_576', ['m_1'])
    await flushPromises()

    expect(getMessagesCalls).toBe(1)

    resolveMessages({
      roomId: 'dm_576',
      memberEpoch: '1',
      membershipVersion: '1',
      roomLastSeq: '2',
      readSeq: '1',
      messages: [userMsg, replyMsg],
      activeRuns: [],
      hasMore: false
    })
    await pollP
    await flushPromises()

    expect(getMessagesCalls).toBe(1)
    expect((chatStore.messagesByRoom.dm_576 ?? []).filter((m) => m.messageId === 'm_2')).toHaveLength(1)
  })

  it('case 5: inactive room does not auto-pull; switching room mid-flight discards post-await UI updates with zero cross-room leakage', async () => {
    const roomA = makeDirectRoom({ roomId: 'dm_a', peerUserId: 'ac_a' })
    const roomB = makeDirectRoom({ roomId: 'dm_b', peerUserId: 'ac_b' })
    let dmAMessageCalls = 0
    let holdDmA = false
    let rejectDmA!: (err: unknown) => void

    const { platform, sessionStore, chatStore, aiclawStore } = setupDirectHarness({
      rooms: [roomA, roomB],
      onGetMessages: (roomId) => {
        if (roomId === 'dm_a') {
          dmAMessageCalls += 1
          if (holdDmA) {
            return new Promise((_resolve, reject) => {
              rejectDmA = reject
            })
          }
          return {
            roomId: 'dm_a',
            memberEpoch: '1',
            membershipVersion: '1',
            roomLastSeq: '1',
            readSeq: '1',
            messages: [makeServerMessage({ messageId: 'm_a1', seq: '1' })],
            activeRuns: [],
            hasMore: false
          }
        }
        return {
          roomId: 'dm_b',
          memberEpoch: '1',
          membershipVersion: '1',
          roomLastSeq: '1',
          readSeq: '1',
          messages: [makeServerMessage({ messageId: 'm_b1', seq: '1' })],
          activeRuns: [],
          hasMore: false
        }
      },
      onStatus: (roomId) =>
        roomId === 'dm_a'
          ? {
              items: [
                makeCompletedTask({
                  deliveryId: 'd_a1',
                  messageId: 'm_a1',
                  targetAiclawId: 'ac_a',
                  runId: 'run_a1',
                  replyMessageId: 'm_a_reply_inactive'
                })
              ]
            }
          : { items: [] }
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    await chatStore.selectRoom('dm_b')
    await flushPromises()
    dmAMessageCalls = 0

    // Inactive room dm_a must NOT auto-pull
    platform.mockControls!.simulateIncomingFrame(
      makeTaskFrame(
        'dm_a',
        makeCompletedTask({
          deliveryId: 'd_a1',
          messageId: 'm_a1',
          targetAiclawId: 'ac_a',
          runId: 'run_a1',
          replyMessageId: 'm_a_reply_inactive'
        })
      )
    )
    await aiclawStore.syncRoomTaskStatuses('dm_a', ['m_a1'])
    await flushPromises()
    expect(dmAMessageCalls).toBe(0)
    expect(aiclawStore.tasksByRoom.dm_a['m_a1::ac_a'].refreshNotice).toBeNull()

    // Switch to dm_a, trigger in-flight auto-pull for a second task, then switch to dm_b mid-flight
    await chatStore.selectRoom('dm_a')
    await flushPromises()
    dmAMessageCalls = 0
    holdDmA = true

    platform.mockControls!.simulateIncomingFrame(
      makeTaskFrame(
        'dm_a',
        makeCompletedTask({
          deliveryId: 'd_a2',
          messageId: 'm_a2',
          targetAiclawId: 'ac_a',
          runId: 'run_a2',
          replyMessageId: 'm_a_reply_midflight'
        })
      )
    )
    await flushPromises()
    expect(dmAMessageCalls).toBe(1)

    await chatStore.selectRoom('dm_b')
    rejectDmA(new V2HttpError(500, 'INTERNAL', 'boom', 'req_500'))
    await flushPromises()

    expect(chatStore.activeRoomId).toBe('dm_b')
    expect(aiclawStore.tasksByRoom.dm_a['m_a2::ac_a'].refreshNotice).toBeNull()
    expect(aiclawStore.tasksByRoom.dm_b).toBeUndefined()
  })

  it('case 6: account switch / sessionEpoch bump or memberEpoch change mid-flight discards stale writes with zero leakage', async () => {
    let holdMessages = false
    let resolveInFlight!: (val: unknown) => void
    let rejectInFlight!: (err: unknown) => void
    const userMsg = makeServerMessage({ messageId: 'm_1', seq: '1' })

    const { platform, sessionStore, chatStore, aiclawStore } = setupDirectHarness({
      onGetMessages: () => {
        if (holdMessages) {
          return new Promise((resolve, reject) => {
            resolveInFlight = resolve
            rejectInFlight = reject
          })
        }
        return {
          roomId: 'dm_576',
          memberEpoch: '1',
          membershipVersion: '1',
          roomLastSeq: '1',
          readSeq: '1',
          messages: [userMsg],
          activeRuns: [],
          hasMore: false
        }
      }
    })

    // Part A: Account switch (sessionEpoch bump) mid-flight
    await sessionStore.login({ username: 'alice', password: 'password123' })
    await chatStore.selectRoom('dm_576')
    await flushPromises()
    holdMessages = true

    platform.mockControls!.simulateIncomingFrame(
      makeTaskFrame('dm_576', makeCompletedTask({ replyMessageId: 'm_alice_reply' }))
    )
    await flushPromises()

    holdMessages = false
    await sessionStore.login({ username: 'bob', password: 'password123' })
    resolveInFlight({
      roomId: 'dm_576',
      memberEpoch: '1',
      membershipVersion: '1',
      roomLastSeq: '2',
      readSeq: '1',
      messages: [
        userMsg,
        makeServerMessage({
          messageId: 'm_alice_reply',
          seq: '2',
          senderId: 'ac_dm_1',
          senderType: 'AICLAW',
          body: { text: 'alice private' }
        })
      ],
      activeRuns: [],
      hasMore: false
    })
    await flushPromises()
    expect(chatStore.messagesByRoom.dm_576 ?? []).toEqual([])
    expect(aiclawStore.tasksByRoom.dm_576).toBeUndefined()

    // Part B: memberEpoch change mid-flight
    await chatStore.selectRoom('dm_576')
    await flushPromises()
    holdMessages = true

    platform.mockControls!.simulateIncomingFrame(
      makeTaskFrame('dm_576', makeCompletedTask({ replyMessageId: 'm_old_epoch_reply' }))
    )
    await flushPromises()

    aiclawStore.clearRoomState('dm_576', { nextMemberEpoch: '2' })
    chatStore.roomsById.dm_576 = { ...chatStore.roomsById.dm_576, memberEpoch: '2' }
    aiclawStore.ingestMessageDeliveries('dm_576', '2', 'm_1', [
      {
        deliveryId: 'd_ep2',
        messageId: 'm_1',
        targetAiclawId: 'ac_dm_1',
        state: 'RUNNING',
        version: '1',
        runId: 'run_ep2'
      }
    ])

    rejectInFlight(new V2HttpError(500, 'INTERNAL', 'stale failure', 'req_500'))
    await flushPromises()

    expect(aiclawStore.tasksByRoom.dm_576['m_1::ac_dm_1'].memberEpoch).toBe('2')
    expect(aiclawStore.tasksByRoom.dm_576['m_1::ac_dm_1'].refreshNotice).toBeNull()
  })

  it('case 7: GET /messages HTTP 500 failure shows failure notice (not trimmed notice), does not loop, and preserves manual refreshTaskRun distinguishing failure vs trimmed vs recovered', async () => {
    const userMsg = makeServerMessage({ messageId: 'm_1', seq: '1' })
    const replyMsg = makeServerMessage({
      messageId: 'm_2',
      seq: '2',
      senderId: 'ac_dm_1',
      senderType: 'AICLAW',
      body: { text: '恢复后的回复' },
      inReplyTo: 'm_1'
    })
    let serverCompleted = false
    let messagesBehavior: 'initial' | 'fail500' | 'withReply' | 'trimmed200' = 'initial'
    let getMessagesCalls = 0

    const { platform, sessionStore, chatStore, aiclawStore } = setupDirectHarness({
      onGetMessages: () => {
        getMessagesCalls += 1
        if (messagesBehavior === 'fail500') {
          throw new V2HttpError(500, 'INTERNAL', 'db unavailable', 'req_500')
        }
        return {
          roomId: 'dm_576',
          memberEpoch: '1',
          membershipVersion: '1',
          roomLastSeq: messagesBehavior === 'withReply' ? '2' : '1',
          readSeq: '1',
          messages: messagesBehavior === 'withReply' ? [userMsg, replyMsg] : [userMsg],
          activeRuns: [],
          hasMore: false
        }
      },
      onStatus: () => ({
        items: [
          serverCompleted
            ? makeCompletedTask()
            : makeCompletedTask({ state: 'RUNNING', version: '2', replyMessageId: null })
        ]
      }),
      onRefresh: () => ({
        runId: 'run_1',
        state: 'COMPLETED',
        roomId: 'dm_576',
        inReplyTo: 'm_1',
        terminal: true,
        replyMessageId: 'm_2'
      })
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    await chatStore.selectRoom('dm_576')
    await flushPromises()
    getMessagesCalls = 0
    serverCompleted = true
    messagesBehavior = 'fail500'

    // Auto-pull hits HTTP 500 -> shows fetch-failure notice, NOT trimmed notice
    platform.mockControls!.simulateIncomingFrame(makeTaskFrame('dm_576', makeCompletedTask()))
    await flushPromises()

    expect(getMessagesCalls).toBe(1)
    expect(aiclawStore.tasksByRoom.dm_576['m_1::ac_dm_1'].refreshNotice).toBe(
      '拉取回复历史失败，请重新进入会话或重试刷新'
    )
    expect(aiclawStore.tasksByRoom.dm_576['m_1::ac_dm_1'].refreshNotice).not.toBe(
      '该回复已发布，请从本机历史或主人框架历史查看'
    )

    // Duplicate polling must NOT loop
    await aiclawStore.syncRoomTaskStatuses('dm_576', ['m_1'])
    await flushPromises()
    expect(getMessagesCalls).toBe(1)

    // Manual refreshTaskRun still retries and distinguishes HTTP 500 from trimmed 200
    await aiclawStore.refreshTaskRun('dm_576', 'run_1', { messageId: 'm_1', targetAiclawId: 'ac_dm_1' })
    expect(getMessagesCalls).toBe(2)
    expect(aiclawStore.tasksByRoom.dm_576['m_1::ac_dm_1'].refreshing).toBe(false)
    expect(aiclawStore.tasksByRoom.dm_576['m_1::ac_dm_1'].refreshNotice).toBe(
      '拉取回复历史失败，请重新进入会话或重试刷新'
    )

    // Manual refreshTaskRun on HTTP 200 without reply -> trimmed notice
    messagesBehavior = 'trimmed200'
    await aiclawStore.refreshTaskRun('dm_576', 'run_1', { messageId: 'm_1', targetAiclawId: 'ac_dm_1' })
    expect(getMessagesCalls).toBe(3)
    expect(aiclawStore.tasksByRoom.dm_576['m_1::ac_dm_1'].refreshNotice).toBe(
      '该回复已发布，请从本机历史或主人框架历史查看'
    )

    // Manual refreshTaskRun succeeds with reply -> merges reply & clears stale notice
    messagesBehavior = 'withReply'
    await aiclawStore.refreshTaskRun('dm_576', 'run_1', { messageId: 'm_1', targetAiclawId: 'ac_dm_1' })
    await flushPromises()
    expect(getMessagesCalls).toBe(4)
    expect((chatStore.messagesByRoom.dm_576 ?? []).filter((m) => m.messageId === 'm_2')).toHaveLength(1)
    expect(aiclawStore.tasksByRoom.dm_576['m_1::ac_dm_1'].refreshNotice).toBeNull()
    expect(aiclawStore.tasksByRoom.dm_576['m_1::ac_dm_1'].refreshing).toBe(false)
  })

  it('case 8: GET /messages HTTP 200 without replyMessageId (trimmed out of window) shows exact V1 boundary notice and performs only 1 pull (zero loop)', async () => {
    let serverCompleted = false
    let getMessagesCalls = 0
    let statusCalls = 0
    const userMsg = makeServerMessage({ messageId: 'm_1', seq: '1' })

    const { platform, sessionStore, chatStore, aiclawStore } = setupDirectHarness({
      onGetMessages: () => {
        getMessagesCalls += 1
        return {
          roomId: 'dm_576',
          memberEpoch: '1',
          membershipVersion: '1',
          roomLastSeq: '1',
          readSeq: '1',
          messages: [userMsg],
          activeRuns: [],
          hasMore: false
        }
      },
      onStatus: () => {
        statusCalls += 1
        return {
          items: [
            serverCompleted
              ? makeCompletedTask({ replyMessageId: 'm_trimmed_out' })
              : makeCompletedTask({ state: 'RUNNING', version: '2', replyMessageId: null })
          ]
        }
      }
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    await chatStore.selectRoom('dm_576')
    await flushPromises()
    getMessagesCalls = 0
    statusCalls = 0
    serverCompleted = true

    platform.mockControls!.simulateIncomingFrame(
      makeTaskFrame('dm_576', makeCompletedTask({ replyMessageId: 'm_trimmed_out' }))
    )
    await flushPromises()

    expect(getMessagesCalls).toBe(1)
    expect(statusCalls).toBeGreaterThanOrEqual(1)
    expect(aiclawStore.tasksByRoom.dm_576['m_1::ac_dm_1'].refreshNotice).toBe(
      '该回复已发布，请从本机历史或主人框架历史查看'
    )

    // Duplicate terminal frame + extra status poll must NOT trigger another pull
    platform.mockControls!.simulateIncomingFrame(
      makeTaskFrame('dm_576', makeCompletedTask({ replyMessageId: 'm_trimmed_out' }))
    )
    await aiclawStore.syncRoomTaskStatuses('dm_576', ['m_1'])
    await flushPromises()
    expect(getMessagesCalls).toBe(1)
  })
})
