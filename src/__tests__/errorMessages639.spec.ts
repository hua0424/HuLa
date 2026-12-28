import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, ref } from 'vue'
import { makeBotDetail, makeHostSummary } from '@/__tests__/helpers/v2Fixtures'
import type { V2BotConfigTarget } from '@/components/useV2BotManagement'
import V2BotConfigDrawer from '@/components/V2BotConfigDrawer.vue'
import { resetV2CoreContextForTest } from '@/core/context'
import * as errorMessages from '@/core/errorMessages'
import * as botFacade from '@/core/stores/bot'
import * as botAdminModule from '@/core/stores/botAdmin'
import * as botRuntimeModule from '@/core/stores/botRuntime'
import { useV2SessionStore } from '@/core/stores/session'
import * as coreTypes from '@/core/types'
import { createPlatformContainer } from '@/platform'
import { SessionEpochStaleError, V2HttpError } from '@/platform/contracts/http'

describe('v2/#639 unified errorMessages SSOT & V2BotConfigDrawer unmount-reset lifecycle', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetV2CoreContextForTest()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    resetV2CoreContextForTest()
  })

  describe('Group 1: Zero store imports & in-place re-export equivalence', () => {
    it('enforces zero store imports in src/core/errorMessages.ts', () => {
      const source = readFileSync(resolve(process.cwd(), 'src/core/errorMessages.ts'), 'utf8')
      expect(source).not.toMatch(/@\/core\/stores\//)
      expect(source).not.toMatch(/['"]\.\/stores\//)
    })

    it('re-exports exact same references from @/core/types, botAdmin, botRuntime, and bot facade', () => {
      // @/core/types in-place re-exports
      expect(coreTypes.BOT_POLICY_DENIED_FALLBACK).toBe(errorMessages.BOT_POLICY_DENIED_FALLBACK)
      expect(coreTypes.BOT_PRIVATE_ERROR_MESSAGE).toBe(errorMessages.BOT_PRIVATE_ERROR_MESSAGE)
      expect(coreTypes.BOT_NOT_FRIEND_ERROR_MESSAGE).toBe(errorMessages.BOT_NOT_FRIEND_ERROR_MESSAGE)
      expect(coreTypes.ROOM_MUTED_ERROR_MESSAGE).toBe(errorMessages.ROOM_MUTED_ERROR_MESSAGE)
      expect(coreTypes.MEMBER_MUTED_ERROR_MESSAGE).toBe(errorMessages.MEMBER_MUTED_ERROR_MESSAGE)
      expect(coreTypes.BOT_MUTED_ERROR_MESSAGE).toBe(errorMessages.BOT_MUTED_ERROR_MESSAGE)
      expect(coreTypes.GROUP_PERMISSION_DENIED_ERROR_MESSAGE).toBe(errorMessages.GROUP_PERMISSION_DENIED_ERROR_MESSAGE)
      expect(coreTypes.formatBotPolicyDeniedError).toBe(errorMessages.formatBotPolicyDeniedError)
      expect(coreTypes.formatBotShareAuthError).toBe(errorMessages.formatBotShareAuthError)
      expect(coreTypes.isNonRetryableBotAuthErrorCode).toBe(errorMessages.isNonRetryableBotAuthErrorCode)
      expect(coreTypes.formatGroupMuteOrPermissionError).toBe(errorMessages.formatGroupMuteOrPermissionError)
      expect(coreTypes.isNonRetryableGroupMuteErrorCode).toBe(errorMessages.isNonRetryableGroupMuteErrorCode)

      // @/core/stores/botAdmin, botRuntime & bot facade in-place re-exports
      expect(botAdminModule.formatHostRpcError).toBe(errorMessages.formatHostRpcError)
      expect(botAdminModule.classifyBotHistoryError).toBe(errorMessages.classifyBotHistoryError)
      expect(botRuntimeModule.formatBotRefreshError).toBe(errorMessages.formatBotRefreshError)
      expect(botFacade.formatHostRpcError).toBe(errorMessages.formatHostRpcError)
      expect(botFacade.classifyBotHistoryError).toBe(errorMessages.classifyBotHistoryError)
      expect(botFacade.formatBotRefreshError).toBe(errorMessages.formatBotRefreshError)
    })
  })

  describe('Group 2: All named error formatters preserve exact context copy & suffixes', () => {
    it('formats 403 bot policy/share and group mute/permission constants accurately', () => {
      expect(errorMessages.formatBotPolicyDeniedError(null)).toBe(errorMessages.BOT_POLICY_DENIED_FALLBACK)
      expect(errorMessages.formatBotPolicyDeniedError('HTTP 403')).toBe(errorMessages.BOT_POLICY_DENIED_FALLBACK)
      expect(errorMessages.formatBotPolicyDeniedError('策略禁止')).toBe('策略禁止（BOT_POLICY_DENIED）')
      expect(errorMessages.formatBotPolicyDeniedError('已禁止 BOT_POLICY_DENIED')).toBe('已禁止 BOT_POLICY_DENIED')

      expect(errorMessages.formatBotShareAuthError('AICLAW_POLICY_DENIED')).toBe(
        errorMessages.BOT_POLICY_DENIED_FALLBACK
      )
      expect(errorMessages.formatBotShareAuthError('BOT_PRIVATE')).toBe(errorMessages.BOT_PRIVATE_ERROR_MESSAGE)
      expect(errorMessages.formatBotShareAuthError('BOT_NOT_FRIEND')).toBe(errorMessages.BOT_NOT_FRIEND_ERROR_MESSAGE)
      expect(errorMessages.formatBotShareAuthError('OTHER')).toBeNull()

      expect(errorMessages.isNonRetryableBotAuthErrorCode('BOT_POLICY_DENIED')).toBe(true)
      expect(errorMessages.isNonRetryableBotAuthErrorCode('AICLAW_POLICY_DENIED')).toBe(true)
      expect(errorMessages.isNonRetryableBotAuthErrorCode('BOT_PRIVATE')).toBe(true)
      expect(errorMessages.isNonRetryableBotAuthErrorCode('BOT_NOT_FRIEND')).toBe(true)
      expect(errorMessages.isNonRetryableBotAuthErrorCode('OTHER')).toBe(false)

      expect(errorMessages.formatGroupMuteOrPermissionError('ROOM_MUTED')).toBe(errorMessages.ROOM_MUTED_ERROR_MESSAGE)
      expect(errorMessages.formatGroupMuteOrPermissionError('MEMBER_MUTED')).toBe(
        errorMessages.MEMBER_MUTED_ERROR_MESSAGE
      )
      expect(errorMessages.formatGroupMuteOrPermissionError('BOT_MUTED')).toBe(errorMessages.BOT_MUTED_ERROR_MESSAGE)
      expect(errorMessages.formatGroupMuteOrPermissionError('GROUP_PERMISSION_DENIED')).toBe(
        errorMessages.GROUP_PERMISSION_DENIED_ERROR_MESSAGE
      )
      expect(errorMessages.formatGroupMuteOrPermissionError('OTHER')).toBeNull()

      expect(errorMessages.isNonRetryableGroupMuteErrorCode('ROOM_MUTED')).toBe(true)
      expect(errorMessages.isNonRetryableGroupMuteErrorCode('MEMBER_MUTED')).toBe(true)
      expect(errorMessages.isNonRetryableGroupMuteErrorCode('BOT_MUTED')).toBe(true)
      expect(errorMessages.isNonRetryableGroupMuteErrorCode('GROUP_PERMISSION_DENIED')).toBe(false)
    })

    it('formats chat send errors across 403, 404 USER_NOT_FOUND, 503, and generic errors', () => {
      expect(errorMessages.formatChatSendError(new V2HttpError(403, 'ROOM_MUTED', 'muted', 'r1'))).toBe(
        errorMessages.ROOM_MUTED_ERROR_MESSAGE
      )
      expect(errorMessages.formatChatSendError(new V2HttpError(403, 'BOT_PRIVATE', 'private', 'r2'))).toBe(
        errorMessages.BOT_PRIVATE_ERROR_MESSAGE
      )
      expect(errorMessages.formatChatSendError(new V2HttpError(404, 'USER_NOT_FOUND', 'gone', 'r3'))).toBe(
        '该 Bot 已停用或已删除，无法发送消息 (404 USER_NOT_FOUND)'
      )
      expect(errorMessages.formatChatSendError(new V2HttpError(503, 'MQ_SEND_FAILED', 'down', 'r4'))).toBe(
        '消息发送暂不可用，请点击重试 (503 MQ_SEND_FAILED)'
      )
      expect(errorMessages.formatChatSendError(new V2HttpError(503, '', 'down', 'r5'))).toBe(
        '消息发送暂不可用，请点击重试 (503 SERVICE_UNAVAILABLE)'
      )
      expect(errorMessages.formatChatSendError(new Error('文件过大'))).toBe('文件过大')
      expect(errorMessages.formatChatSendError('raw-error')).toBe('raw-error')
    })

    it('formats cancel bot task errors cleanly', () => {
      expect(errorMessages.formatCancelBotTaskError(new V2HttpError(403, 'FORBIDDEN', 'denied', 'r1'))).toBe(
        '无权停止该 Bot 任务 (403)'
      )
      expect(errorMessages.formatCancelBotTaskError(new V2HttpError(500, 'INTERNAL', 'boom', 'r2'))).toBe(
        '停止 Bot 任务失败 (500 INTERNAL): boom'
      )
      expect(errorMessages.formatCancelBotTaskError(new V2HttpError(502, '', 'bad gateway', 'r3'))).toBe(
        '停止 Bot 任务失败 (502 HTTP_ERROR): bad gateway'
      )
      expect(errorMessages.formatCancelBotTaskError(new Error('network reset'))).toBe(
        '停止 Bot 任务失败：network reset'
      )
    })

    it('formats outbox error codes without wording drift', () => {
      expect(errorMessages.formatOutboxError('ROOM_MUTED')).toBe(errorMessages.ROOM_MUTED_ERROR_MESSAGE)
      expect(errorMessages.formatOutboxError('BOT_POLICY_DENIED')).toBe(errorMessages.BOT_POLICY_DENIED_FALLBACK)
      expect(errorMessages.formatOutboxError('AICLAW_POLICY_DENIED')).toBe(errorMessages.BOT_POLICY_DENIED_FALLBACK)
      expect(errorMessages.formatOutboxError('BOT_PRIVATE')).toBe(errorMessages.BOT_PRIVATE_ERROR_MESSAGE)
      expect(errorMessages.formatOutboxError('BOT_NOT_FRIEND')).toBe(errorMessages.BOT_NOT_FRIEND_ERROR_MESSAGE)
      expect(errorMessages.formatOutboxError('SEND_KEY_CONFLICT')).toBe('发送键冲突 (409 SEND_KEY_CONFLICT)')
      expect(errorMessages.formatOutboxError('SEND_IN_PROGRESS')).toBe(
        '消息正在处理中，请稍后重试 (503 SEND_IN_PROGRESS)'
      )
      expect(errorMessages.formatOutboxError('MESSAGE_CACHE_UNAVAILABLE')).toBe(
        '消息缓存暂不可用，请稍后重试 (503 MESSAGE_CACHE_UNAVAILABLE)'
      )
      for (const code of [
        'MESSAGE_DELIVERY_UNAVAILABLE',
        'SERVICE_UNAVAILABLE',
        'MQ_SEND_FAILED',
        'MESSAGE_PUBLISH_FAILED',
        'HTTP_503'
      ]) {
        expect(errorMessages.formatOutboxError(code)).toBe(`消息发送暂不可用，请点击重试 (503 ${code})`)
      }
      expect(errorMessages.formatOutboxError('INVALID_ARGUMENT')).toBe(
        '消息参数或附件校验失败，请重新上传发送 (400 INVALID_ARGUMENT)'
      )
      expect(errorMessages.formatOutboxError('ATTACHMENT_ALREADY_BOUND')).toBe(
        '附件已被绑定 (409 ATTACHMENT_ALREADY_BOUND)'
      )
      expect(errorMessages.formatOutboxError('ATTACHMENT_EXPIRED')).toBe(
        '附件已过期，请重新上传 (410 ATTACHMENT_EXPIRED)'
      )
      expect(errorMessages.formatOutboxError('ATTACHMENT_NOT_FOUND')).toBe(
        '附件不存在或无权绑定 (404 ATTACHMENT_NOT_FOUND)'
      )
      expect(errorMessages.formatOutboxError('MEMBER_EPOCH_STALE')).toBe(
        '成员代次已变更，请刷新后重发 (409 MEMBER_EPOCH_STALE)'
      )
      expect(errorMessages.formatOutboxError('USER_BLOCKED')).toBe('因屏蔽关系无法发送 (403 USER_BLOCKED)')
      expect(errorMessages.formatOutboxError('USER_NOT_FOUND')).toBe('该 Bot 已停用或已删除 (404 USER_NOT_FOUND)')
      expect(errorMessages.formatOutboxError('ROOM_FORBIDDEN')).toBe('无权访问该房间 (404 ROOM_FORBIDDEN)')
      expect(errorMessages.formatOutboxError(null)).toBe('发送失败 (NETWORK_ERROR)')
      expect(errorMessages.formatOutboxError('CUSTOM_ERR')).toBe('发送失败 (CUSTOM_ERR)')
    })

    it('formats room settings errors accurately', () => {
      expect(errorMessages.formatRoomSettingsError(new V2HttpError(409, 'GROUP_OWNER_CANNOT_LEAVE', 'x', 'r1'))).toBe(
        '群主无法退出或移出自己（409 GROUP_OWNER_CANNOT_LEAVE）'
      )
      expect(errorMessages.formatRoomSettingsError(new V2HttpError(409, 'MEMBER_EPOCH_STALE', 'x', 'r2'))).toBe(
        '成员代次已过期，已自动刷新会话状态'
      )
      expect(errorMessages.formatRoomSettingsError(new V2HttpError(404, 'MEMBER_NOT_FOUND', 'x', 'r3'))).toBe(
        '该用户不是群成员（404 MEMBER_NOT_FOUND）'
      )
      expect(errorMessages.formatRoomSettingsError(new V2HttpError(404, 'ROOM_FORBIDDEN', 'x', 'r4'))).toBe(
        '无权访问该群聊或群聊已解散 (404 ROOM_FORBIDDEN)'
      )
      expect(errorMessages.formatRoomSettingsError(new V2HttpError(400, 'INVALID_ARGUMENT', '昵称过长', 'r5'))).toBe(
        '参数无效：昵称过长 (400 INVALID_ARGUMENT)'
      )
      expect(errorMessages.formatRoomSettingsError(new V2HttpError(400, 'INVALID_ARGUMENT', '', 'r6'))).toBe(
        '参数无效：请检查输入 (400 INVALID_ARGUMENT)'
      )
      expect(errorMessages.formatRoomSettingsError(new V2HttpError(403, 'GROUP_PERMISSION_DENIED', 'x', 'r7'))).toBe(
        errorMessages.GROUP_PERMISSION_DENIED_ERROR_MESSAGE
      )
      expect(errorMessages.formatRoomSettingsError(new V2HttpError(403, 'BOT_PRIVATE', 'x', 'r8'))).toBe(
        errorMessages.BOT_PRIVATE_ERROR_MESSAGE
      )
      expect(errorMessages.formatRoomSettingsError(new V2HttpError(403, 'USER_BLOCKED', 'x', 'r9'))).toBe(
        '存在屏蔽关系，无法执行此操作（403 USER_BLOCKED）'
      )
      expect(errorMessages.formatRoomSettingsError(new V2HttpError(500, 'SERVER_ERR', 'oops', 'r10'))).toBe(
        'SERVER_ERR: oops'
      )
      expect(errorMessages.formatRoomSettingsError(new Error('local fail'))).toBe('local fail')
    })

    it('classifies attachment errors across all 3 variants with exact wording and status suffixes', () => {
      const err410 = new V2HttpError(410, 'ATTACHMENT_EXPIRED', 'expired', 'r1')
      const err404 = new V2HttpError(404, 'ATTACHMENT_NOT_FOUND', 'missing', 'r2')
      const err503 = new V2HttpError(503, 'ATTACHMENT_UNAVAILABLE', 'down', 'r3')
      const err500 = new V2HttpError(500, 'STORAGE_ERR', 'boom', 'r4')
      const plainErr = new Error('network failed')

      // 1. attachment variant
      expect(errorMessages.classifyAttachmentError(err410, 'attachment')).toEqual({
        code: 'ATTACHMENT_EXPIRED',
        message: '附件已过期，未缓存到本地',
        retryable: false
      })
      expect(errorMessages.classifyAttachmentError(err404, 'attachment')).toEqual({
        code: 'ATTACHMENT_NOT_FOUND',
        message: '附件不存在或当前无权访问',
        retryable: false
      })
      expect(errorMessages.classifyAttachmentError(err503, 'attachment')).toEqual({
        code: 'ATTACHMENT_UNAVAILABLE',
        message: '附件存储暂不可用，请稍后重试',
        retryable: true
      })
      expect(errorMessages.classifyAttachmentError(err500, 'attachment')).toEqual({
        code: 'STORAGE_ERR',
        message: 'STORAGE_ERR: boom',
        retryable: true
      })
      expect(errorMessages.classifyAttachmentError(plainErr, 'attachment')).toEqual({
        code: 'DOWNLOAD_ERROR',
        message: 'network failed',
        retryable: true
      })

      // 2. fullText variant
      expect(errorMessages.classifyAttachmentError(err410, 'fullText')).toEqual({
        code: 'ATTACHMENT_EXPIRED',
        message: '完整回复已过期，无法展开，请查看上方预览',
        retryable: false
      })
      expect(errorMessages.classifyAttachmentError(err404, 'fullText')).toEqual({
        code: 'ATTACHMENT_NOT_FOUND',
        message: '完整回复不存在或当前无权访问',
        retryable: false
      })
      expect(errorMessages.classifyAttachmentError(err503, 'fullText')).toEqual({
        code: 'ATTACHMENT_UNAVAILABLE',
        message: '完整回复加载暂不可用，请稍后重试',
        retryable: true
      })
      expect(errorMessages.classifyAttachmentError(plainErr, 'fullText')).toEqual({
        code: 'FULL_TEXT_LOAD_ERROR',
        message: 'network failed',
        retryable: true
      })

      // 3. preview variant (retains exact (410)/(404)/(503) suffixes)
      expect(errorMessages.classifyAttachmentError(err410, 'preview')).toEqual({
        code: 'ATTACHMENT_EXPIRED',
        message: '附件已过期，无法预览 (410)',
        retryable: false
      })
      expect(errorMessages.classifyAttachmentError(err404, 'preview')).toEqual({
        code: 'ATTACHMENT_NOT_FOUND',
        message: '附件不存在或当前无权访问 (404)',
        retryable: false
      })
      expect(errorMessages.classifyAttachmentError(err503, 'preview')).toEqual({
        code: 'ATTACHMENT_UNAVAILABLE',
        message: '附件服务暂不可用，请稍后重试 (503)',
        retryable: true
      })
      expect(errorMessages.classifyAttachmentError(plainErr, 'preview')).toEqual({
        code: 'PREVIEW_LOAD_ERROR',
        message: 'network failed',
        retryable: true
      })
    })

    it('formats Host RPC, Bot history, and Bot task refresh errors identically', () => {
      expect(
        errorMessages.formatHostRpcError(new V2HttpError(503, 'FRAMEWORK_UNAVAILABLE', 'codex missing', 'r1'))
      ).toBe('目标框架当前不可用 (FRAMEWORK_UNAVAILABLE): codex missing')
      expect(errorMessages.formatHostRpcError(new V2HttpError(400, 'FRAMEWORK_NOT_CONFIGURED', 'no fw', 'r2'))).toBe(
        '尚未配置执行框架 (FRAMEWORK_NOT_CONFIGURED): no fw'
      )
      expect(errorMessages.formatHostRpcError(new V2HttpError(400, 'INVALID_RUNTIME_OPTION', 'bad effort', 'r3'))).toBe(
        '模型或思考强度配置无效 (INVALID_RUNTIME_OPTION): bad effort'
      )
      expect(errorMessages.formatHostRpcError(new V2HttpError(503, 'HOST_OFFLINE', 'offline', 'r4'))).toBe(
        'Host 当前离线，请先启动并连接 Host (503 HOST_OFFLINE)'
      )
      expect(errorMessages.formatHostRpcError(new V2HttpError(504, 'HOST_SCAN_TIMEOUT', 'timeout', 'r5'))).toBe(
        'Host 扫描或模型拉取超时 (504 HOST_SCAN_TIMEOUT)，请稍后重试'
      )
      const abortErr = new Error('aborted')
      abortErr.name = 'AbortError'
      expect(errorMessages.formatHostRpcError(abortErr)).toBe('请求超时，请检查 Host 连接状态后重试')

      expect(errorMessages.classifyBotHistoryError(new V2HttpError(403, 'FORBIDDEN', 'no', 'h1'))).toEqual({
        code: 'FORBIDDEN',
        status: 403,
        message: '仅 Bot 主人可查看执行历史，当前账号无权访问或 Bot 已删除'
      })
      expect(errorMessages.classifyBotHistoryError(new V2HttpError(503, 'HOST_OFFLINE', 'off', 'h2'))).toEqual({
        code: 'HOST_OFFLINE',
        status: 503,
        message: 'Host 当前未连接或已离线，无法读取执行历史 (503 HOST_OFFLINE)'
      })
      expect(errorMessages.classifyBotHistoryError(new V2HttpError(504, 'HISTORY_QUERY_TIMEOUT', 'to', 'h3'))).toEqual({
        code: 'HISTORY_QUERY_TIMEOUT',
        status: 504,
        message: '查询执行历史超时 (504)，请稍后重试'
      })
      expect(errorMessages.classifyBotHistoryError(new Error('raw'))).toEqual({
        code: 'UNKNOWN_ERROR',
        message: 'raw'
      })

      expect(errorMessages.formatBotRefreshError(new V2HttpError(404, 'RUN_NOT_FOUND', 'nf', 't1'))).toBe(
        '状态暂无法确认，正在向服务端核验最新任务状态'
      )
      expect(errorMessages.formatBotRefreshError(new V2HttpError(404, 'ROOM_FORBIDDEN', 'rf', 't2'))).toBe(
        '当前已无权访问该房间 (404 ROOM_FORBIDDEN)'
      )
      expect(errorMessages.formatBotRefreshError(new V2HttpError(409, 'RUN_RESULT_CONFLICT', 'cf', 't3'))).toBe(
        '任务结果冲突，请保留已有终态 (409 RUN_RESULT_CONFLICT)'
      )
      expect(errorMessages.formatBotRefreshError(new V2HttpError(503, 'HOST_OFFLINE', 'off', 't4'))).toBe(
        'Host 离线或连接中断，暂无法刷新 (503 HOST_OFFLINE)'
      )
      expect(errorMessages.formatBotRefreshError(new V2HttpError(504, 'RUN_QUERY_TIMEOUT', 'to', 't5'))).toBe(
        '刷新任务超时 (504)，请稍后重试'
      )
    })
  })

  describe('Group 3: V2BotConfigDrawer unmount-reset lifecycle contract', () => {
    it('discards all unsaved dirty form edits cleanly when unmounted (configTarget = null) and remounted', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const botAdminStore = botAdminModule.useV2BotAdminStore()
      sessionStore.bindPlatform(platform)

      const host = makeHostSummary({
        hostId: 'h_639_cfg',
        online: true,
        frameworks: [
          {
            id: 'claude-code',
            displayName: 'Claude Code',
            installed: true,
            version: '1.0.0',
            authStatus: 'logged_in',
            supportsEffort: true
          },
          {
            id: 'codex',
            displayName: 'Codex CLI',
            installed: true,
            version: '0.9.0',
            authStatus: 'logged_in',
            supportsEffort: true
          }
        ]
      })
      const bot = makeBotDetail({
        botId: 'bot_639_cfg',
        hostId: 'h_639_cfg',
        displayName: '原始助手',
        description: '原始公开简介',
        persona: '原始私密人设',
        sharePolicy: 'APPROVAL',
        enabled: true,
        avatarUrl: '/api/v2/assets/avatars/bot_orig.png',
        frameworkId: 'claude-code',
        modelId: 'claude-sonnet-4',
        reasoningEffort: 'medium',
        configVersion: '3'
      })

      platform.mockControls!.setHttpHandler((req) => {
        if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/blocks') return { items: [] }
        if (req.method === 'GET' && req.path === '/api/v2/hosts/h_639_cfg/frameworks/claude-code/models') {
          return {
            hostId: 'h_639_cfg',
            frameworkId: 'claude-code',
            models: [
              {
                id: 'claude-sonnet-4',
                label: 'Claude Sonnet 4',
                effortLevels: ['low', 'medium', 'high'],
                defaultEffort: 'medium'
              }
            ],
            cached: true,
            fetchedAt: null
          }
        }
        if (req.method === 'GET' && req.path === '/api/v2/hosts/h_639_cfg/frameworks/codex/models') {
          return {
            hostId: 'h_639_cfg',
            frameworkId: 'codex',
            models: [{ id: 'gpt-5-codex', label: 'GPT-5 Codex', effortLevels: ['low', 'high'], defaultEffort: 'high' }],
            cached: true,
            fetchedAt: null
          }
        }
        return {}
      })

      await sessionStore.login({ username: 'alice', password: 'password123' })
      botAdminStore.hosts = [host]
      botAdminStore.selectedHostId = host.hostId
      botAdminStore.bots = [bot]

      const configTarget = ref<V2BotConfigTarget | null>({ mode: 'edit', bot })
      const Harness = defineComponent({
        setup() {
          return () =>
            configTarget.value
              ? h(V2BotConfigDrawer, {
                  target: configTarget.value,
                  desktopLayout: true,
                  onClose: () => {
                    configTarget.value = null
                  }
                })
              : null
        }
      })

      const wrapper = mount(Harness)
      await flushPromises()

      // Verify initial values
      expect((wrapper.get('[data-testid="v2-bot-form-name"]').element as HTMLInputElement).value).toBe('原始助手')
      expect((wrapper.get('[data-testid="v2-bot-form-description"]').element as HTMLTextAreaElement).value).toBe(
        '原始公开简介'
      )
      expect((wrapper.get('[data-testid="v2-bot-form-persona"]').element as HTMLTextAreaElement).value).toBe(
        '原始私密人设'
      )
      expect((wrapper.get('[data-testid="v2-bot-form-share-policy"]').element as HTMLSelectElement).value).toBe(
        'APPROVAL'
      )
      expect((wrapper.get('[data-testid="v2-bot-form-enabled"]').element as HTMLInputElement).checked).toBe(true)
      expect(wrapper.find('[data-testid="v2-bot-form-avatar-img"]').exists()).toBe(true)

      // Mutate all unsaved form fields + clear avatar + trigger framework-switch confirmation
      await wrapper.get('[data-testid="v2-bot-form-name"]').setValue('脏草稿名称')
      await wrapper.get('[data-testid="v2-bot-form-description"]').setValue('脏草稿简介')
      await wrapper.get('[data-testid="v2-bot-form-persona"]').setValue('脏草稿人设')
      await wrapper.get('[data-testid="v2-bot-form-share-policy"]').setValue('PUBLIC')
      await wrapper.get('[data-testid="v2-bot-form-enabled"]').setValue(false)
      await wrapper.get('[data-testid="v2-bot-form-avatar-clear"]').trigger('click')
      await wrapper.get('[data-testid="v2-bot-form-framework"]').setValue('codex')
      await flushPromises()
      await wrapper.get('[data-testid="v2-bot-form"]').trigger('submit')
      await flushPromises()

      expect(wrapper.find('[data-testid="v2-bot-framework-switch-confirm"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="v2-bot-form-avatar-img"]').exists()).toBe(false)

      // Close (unmount drawer via configTarget = null)
      await wrapper.get('[data-testid="v2-bot-form-cancel"]').trigger('click')
      await flushPromises()
      expect(wrapper.find('[data-testid="v2-bot-form"]').exists()).toBe(false)

      // Remount in edit mode -> zero stale dirty values remain
      configTarget.value = { mode: 'edit', bot }
      await flushPromises()

      expect((wrapper.get('[data-testid="v2-bot-form-name"]').element as HTMLInputElement).value).toBe('原始助手')
      expect((wrapper.get('[data-testid="v2-bot-form-description"]').element as HTMLTextAreaElement).value).toBe(
        '原始公开简介'
      )
      expect((wrapper.get('[data-testid="v2-bot-form-persona"]').element as HTMLTextAreaElement).value).toBe(
        '原始私密人设'
      )
      expect((wrapper.get('[data-testid="v2-bot-form-share-policy"]').element as HTMLSelectElement).value).toBe(
        'APPROVAL'
      )
      expect((wrapper.get('[data-testid="v2-bot-form-enabled"]').element as HTMLInputElement).checked).toBe(true)
      expect((wrapper.get('[data-testid="v2-bot-form-framework"]').element as HTMLSelectElement).value).toBe(
        'claude-code'
      )
      expect((wrapper.get('[data-testid="v2-bot-form-model"]').element as HTMLSelectElement).value).toBe(
        'claude-sonnet-4'
      )
      expect((wrapper.get('[data-testid="v2-bot-form-effort"]').element as HTMLSelectElement).value).toBe('medium')
      expect(wrapper.find('[data-testid="v2-bot-form-avatar-img"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="v2-bot-framework-switch-confirm"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="v2-bot-form-error"]').exists()).toBe(false)

      wrapper.unmount()
    })

    it('suppresses saved emit and error mutations when unmounted during an in-flight save or on SessionEpochStaleError', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const botAdminStore = botAdminModule.useV2BotAdminStore()
      sessionStore.bindPlatform(platform)

      const host = makeHostSummary({ hostId: 'h_639_race', online: true })
      const bot = makeBotDetail({
        botId: 'bot_639_race',
        hostId: 'h_639_race',
        displayName: '竞态测试助手',
        configVersion: '1'
      })
      botAdminStore.hosts = [host]
      botAdminStore.selectedHostId = host.hostId
      botAdminStore.bots = [bot]

      // 1) In-flight save resolves after drawer unmounts -> must NOT emit 'saved'
      let resolveSave!: (value: coreTypes.BotDetail) => void
      const updateSpy = vi.spyOn(botAdminStore, 'updateBot').mockImplementationOnce(
        () =>
          new Promise<coreTypes.BotDetail>((resolve) => {
            resolveSave = resolve
          })
      )

      const savedEvents: string[] = []
      const configTarget = ref<V2BotConfigTarget | null>({ mode: 'edit', bot })
      const Harness = defineComponent({
        setup() {
          return () =>
            configTarget.value
              ? h(V2BotConfigDrawer, {
                  target: configTarget.value,
                  desktopLayout: true,
                  onClose: () => {
                    configTarget.value = null
                  },
                  onSaved: (msg: string) => {
                    savedEvents.push(msg)
                  }
                })
              : null
        }
      })

      const wrapper = mount(Harness)
      await flushPromises()
      await wrapper.get('[data-testid="v2-bot-form-name"]').setValue('新名称')
      await wrapper.get('[data-testid="v2-bot-form"]').trigger('submit')
      expect(updateSpy).toHaveBeenCalledTimes(1)

      // Unmount drawer while request is still in flight
      configTarget.value = null
      await flushPromises()
      expect(wrapper.find('[data-testid="v2-bot-form"]').exists()).toBe(false)

      // Settle save after unmount
      resolveSave({ ...bot, displayName: '新名称', configVersion: '2' })
      await flushPromises()
      expect(savedEvents).toEqual([])

      // 2) SessionEpochStaleError while mounted -> silently ignored (no error banner)
      updateSpy.mockRejectedValueOnce(new SessionEpochStaleError(1, 2, 'v2Bot.updateBot'))
      configTarget.value = { mode: 'edit', bot }
      await flushPromises()
      await wrapper.get('[data-testid="v2-bot-form"]').trigger('submit')
      await flushPromises()
      expect(wrapper.find('[data-testid="v2-bot-form-error"]').exists()).toBe(false)
      expect(savedEvents).toEqual([])

      // 3) Rejection after unmount -> silently ignored (no unhandled rejection or state error)
      let rejectSave!: (reason: unknown) => void
      updateSpy.mockImplementationOnce(
        () =>
          new Promise<coreTypes.BotDetail>((_, reject) => {
            rejectSave = reject
          })
      )
      await wrapper.get('[data-testid="v2-bot-form"]').trigger('submit')
      configTarget.value = null
      await flushPromises()
      rejectSave(new V2HttpError(500, 'SAVE_FAILED', 'boom after unmount', 'r_unmount'))
      await flushPromises()
      expect(savedEvents).toEqual([])

      wrapper.unmount()
    })
  })
})
