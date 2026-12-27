import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { beforeEach, describe, expect, it } from 'vitest'
import V2BotManagementPanel from '@/components/V2BotManagementPanel.vue'
import V2ChatPane from '@/components/V2ChatPane.vue'
import V2ContactsPane from '@/components/V2ContactsPane.vue'
import { resetV2CoreContextForTest } from '@/core/context'
import { useV2BotStore } from '@/core/stores/bot'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2ContactsStore } from '@/core/stores/contacts'
import { useV2SessionStore } from '@/core/stores/session'
import type { BotDetail, ContactItemDto, HostSummary, RoomSummaryDto, V2RoomView, V2TimelineItem } from '@/core/types'
import { createPlatformContainer } from '@/platform'
import { V2HttpError } from '@/platform/contracts/http'
import V2DesktopShellView from '@/views/V2DesktopShellView.vue'

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeDirectRoomView(overrides: Partial<V2RoomView> = {}): V2RoomView {
  return {
    roomId: 'dir_bot_1',
    roomType: 'DIRECT',
    name: 'Code Bot',
    avatarUrl: null,
    peerUserId: 'bot_1',
    ownerId: null,
    memberEpoch: '1',
    membershipVersion: '1',
    pinned: false,
    muted: false,
    roomLastSeq: '2',
    serverUnreadCount: 0,
    previewJson: null,
    updatedAt: '2026-12-23T08:00:00.000Z',
    readSeq: '2',
    remark: null,
    peerUser: {
      id: 'bot_1',
      username: 'bot_1',
      displayName: 'Code Bot',
      avatarUrl: null,
      accountType: 'BOT'
    },
    displayName: 'Code Bot',
    displayAvatarUrl: null,
    previewText: '',
    unreadCount: 0,
    ...overrides
  }
}

function makeTimelineItem(overrides: Partial<V2TimelineItem> = {}): V2TimelineItem {
  return {
    key: 'msg:m_1',
    roomId: 'dir_bot_1',
    messageId: 'm_1',
    clientMessageId: null,
    seq: '1',
    senderId: 'u_self_uuid_001',
    senderType: 'HUMAN',
    kind: 'TEXT',
    body: { text: '你在线吗' },
    text: '你在线吗',
    mentions: [],
    inReplyTo: null,
    committedAt: '2026-12-23T08:00:00.000Z',
    createdAtMs: 1798012800000,
    isSelf: true,
    status: 'SENT',
    errorCode: null,
    ...overrides
  }
}

describe('v2 #589 web desktop fixes', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetV2CoreContextForTest()
    if (typeof localStorage !== 'undefined') {
      localStorage.clear()
    }
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.clear()
    }
  })

  describe('Fix 1: Bot reply typography, CSS reset order, and quote sender label', () => {
    it('loads @unocss/reset/eric-meyer.css before uno.css in src/main.ts', () => {
      const mainSource = readFileSync(resolve(process.cwd(), 'src/main.ts'), 'utf8')
      const resetIdx = mainSource.indexOf("import '@unocss/reset/eric-meyer.css'")
      const unoIdx = mainSource.indexOf("import 'uno.css'")
      expect(resetIdx).toBeGreaterThanOrEqual(0)
      expect(unoIdx).toBeGreaterThan(resetIdx)
    })

    it('uses normal bubble line-height and restores .v2-bot-markdown base rules in chat-render/markdown.css', () => {
      const chatPaneSource = readFileSync(resolve(process.cwd(), 'src/components/V2ChatPane.vue'), 'utf8')
      const messageBodySource = readFileSync(resolve(process.cwd(), 'src/components/V2MessageBody.vue'), 'utf8')
      const markdownCss = readFileSync(resolve(process.cwd(), 'src/components/chat-render/markdown.css'), 'utf8')
      expect(chatPaneSource).not.toContain('leading-1.5')
      expect(messageBodySource).not.toContain('leading-1.5')
      expect(messageBodySource).toMatch(/leading-normal|leading-\[1\.5\]/)

      expect(markdownCss).toMatch(/\.v2-bot-markdown\s*\{[^}]*line-height:\s*1\.6/)
      expect(markdownCss).toMatch(/\.v2-bot-markdown\s+ul\s*\{[^}]*list-style-type:\s*disc/)
      expect(markdownCss).toMatch(/\.v2-bot-markdown\s+ol\s*\{[^}]*list-style-type:\s*decimal/)
      expect(markdownCss).toMatch(/\.v2-bot-markdown\s+strong\s*\{[^}]*font-weight:\s*600/)
      expect(markdownCss).toMatch(/\.v2-bot-markdown\s+em\s*\{[^}]*font-style:\s*italic/)
      for (const heading of ['h1', 'h2', 'h3', 'h4', 'h5', 'h6']) {
        expect(markdownCss).toMatch(new RegExp(`\\.v2-bot-markdown\\s+${heading}\\s*\\{[^}]*font-size:`))
      }
      expect(markdownCss).toMatch(/\.v2-bot-markdown\s+pre\.v2-md-pre\s*\{[^}]*font-family:[^}]*monospace/)
      expect(markdownCss).toMatch(/\.v2-bot-markdown\s+pre\.v2-md-pre\s*\{[^}]*line-height:\s*1\.5/)
      expect(markdownCss).toMatch(/\.v2-bot-markdown\s+table\s*\{[^}]*overflow-x:\s*auto/)
      expect(markdownCss).toMatch(/\.v2-bot-markdown\s+table\s*\{[^}]*max-width:\s*100%/)
    })

    it('resolves self-quote sender in V2ChatPane to displayName or 我 instead of raw u_... UUID', () => {
      const selfId = 'u_a508f286-4085-48be-8e3c-132e6a566350'
      const timeline: V2TimelineItem[] = [
        makeTimelineItem({
          key: 'msg:m_1',
          messageId: 'm_1',
          seq: '1',
          senderId: selfId,
          text: '你在线吗',
          isSelf: true
        }),
        makeTimelineItem({
          key: 'msg:m_2',
          messageId: 'm_2',
          seq: '2',
          senderId: 'bot_1',
          senderType: 'BOT',
          text: '在线，请讲。',
          inReplyTo: 'm_1',
          isSelf: false
        })
      ]

      // 1) 传入含当前用户的 usersById（与 V2DesktopShellView 的 usersByIdWithSelf 一致）-> 展示 displayName
      const withSelfUser = mount(V2ChatPane, {
        props: {
          room: makeDirectRoomView(),
          timeline,
          hasMore: false,
          loadingHistory: false,
          currentUserId: selfId,
          usersById: {
            [selfId]: {
              id: selfId,
              username: 'test1',
              displayName: '测试用户一',
              avatarUrl: null,
              accountType: 'HUMAN'
            }
          }
        }
      })
      const quoteWithName = withSelfUser.get('[data-testid="v2-msg-quote-m_2"]').text()
      expect(quoteWithName).toContain('回复 测试用户一: 你在线吗')
      expect(quoteWithName).not.toContain(selfId)

      // 2) 未在 usersById 传入当前用户（兼容旧调用方）-> 回退「我」，绝不暴露原始 u_... UUID
      const withoutSelfUser = mount(V2ChatPane, {
        props: {
          room: makeDirectRoomView(),
          timeline,
          hasMore: false,
          loadingHistory: false,
          currentUserId: selfId,
          usersById: {}
        }
      })
      const quoteFallback = withoutSelfUser.get('[data-testid="v2-msg-quote-m_2"]').text()
      expect(quoteFallback).toContain('回复 我: 你在线吗')
      expect(quoteFallback).not.toContain(selfId)
    })

    it('passes currentAccount displayName from V2DesktopShellView to V2ChatPane for self-quote preview', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const chatStore = useV2ChatStore()
      sessionStore.bindPlatform(platform)

      const selfIdRef = { value: '' }
      platform.mockControls!.setHttpHandler((req) => {
        if (req.method === 'GET' && req.path === '/api/v2/rooms') {
          return {
            items: [
              {
                roomId: 'dir_bot_1',
                roomType: 'DIRECT',
                peerUserId: 'bot_1',
                name: '',
                avatarUrl: null,
                ownerId: null,
                updatedAt: '2026-12-23T08:00:00.000Z',
                memberEpoch: '1',
                membershipVersion: '1',
                roomLastSeq: '2',
                readSeq: '2',
                pinned: false,
                muted: false,
                remark: null,
                previewMessage: null,
                visibleUnreadCount: 0
              } satisfies RoomSummaryDto
            ],
            nextCursor: null
          }
        }
        if (req.method === 'GET' && req.path === '/api/v2/contacts') {
          return {
            items: [
              {
                user: {
                  id: 'bot_1',
                  username: 'bot_1',
                  displayName: 'Code Bot',
                  avatarUrl: null,
                  accountType: 'BOT'
                },
                remark: null
              } satisfies ContactItemDto
            ],
            nextCursor: null
          }
        }
        if (req.method === 'GET' && req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
        if (req.method === 'GET' && req.path === '/api/v2/blocks') return { items: [] }
        if (req.method === 'GET' && req.path === '/api/v2/hosts') return { items: [] }
        if (req.method === 'GET' && req.path === '/api/v2/bots') return { items: [] }
        if (req.method === 'GET' && req.path === '/api/v2/rooms/dir_bot_1/messages') {
          return {
            roomId: 'dir_bot_1',
            memberEpoch: '1',
            membershipVersion: '1',
            roomLastSeq: '2',
            readSeq: '2',
            messages: [
              {
                messageId: 'm_1',
                roomId: 'dir_bot_1',
                seq: '1',
                senderId: selfIdRef.value,
                senderType: 'HUMAN',
                clientMessageId: '11111111-1111-4111-8111-111111111111',
                kind: 'TEXT',
                body: { text: '你好助手' },
                mentions: [],
                inReplyTo: null,
                committedAt: '2026-12-23T08:00:00.000Z'
              },
              {
                messageId: 'm_2',
                roomId: 'dir_bot_1',
                seq: '2',
                senderId: 'bot_1',
                senderType: 'BOT',
                clientMessageId: '22222222-2222-4222-8222-222222222222',
                kind: 'TEXT',
                body: { text: '你好！' },
                mentions: [],
                inReplyTo: 'm_1',
                committedAt: '2026-12-23T08:00:05.000Z'
              }
            ],
            activeRuns: [],
            hasMore: false
          }
        }
        if (req.method === 'GET' && req.path === '/api/v2/rooms/dir_bot_1/members') {
          return { roomId: 'dir_bot_1', membershipVersion: '1', items: [], nextCursor: null }
        }
        if (req.method === 'PUT' && req.path === '/api/v2/rooms/dir_bot_1/read-position') {
          return { roomId: 'dir_bot_1', readSeq: '2' }
        }
        return {}
      })

      await sessionStore.login({ username: 'alice', password: 'password123' })
      const selfAccount = sessionStore.currentAccount!
      selfIdRef.value = selfAccount.id
      await chatStore.selectRoom('dir_bot_1')

      const router = createRouter({
        history: createMemoryHistory(),
        routes: [{ path: '/v2/desktop/chat', component: V2DesktopShellView }]
      })
      await router.push('/v2/desktop/chat')
      await router.isReady()

      const wrapper = mount(V2DesktopShellView, { global: { plugins: [router] } })
      await flushPromises()

      const quoteText = wrapper.get('[data-testid="v2-msg-quote-m_2"]').text()
      expect(quoteText).toContain(`回复 ${selfAccount.displayName}: 你好助手`)
      expect(quoteText).not.toContain(selfAccount.id)
    })
  })

  describe('Fix 2: Contacts remark inline feedback & direct room cache sync on clear', () => {
    it('shows per-contact saving state, red inline error on failure, green inline success on 200, and clears stale direct room previewMeta.remark', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const contactsStore = useV2ContactsStore()
      const chatStore = useV2ChatStore()
      sessionStore.bindPlatform(platform)

      const peerId = 'bot_peer_1'
      let remarkGate: ReturnType<typeof deferred<{ peerUserId: string; remark: string }>> | null = null
      let mode: 'pending-fail' | 'succeed-set' | 'succeed-clear' = 'pending-fail'

      platform.mockControls!.setHttpHandler(async (req) => {
        if (req.method === 'GET' && req.path === '/api/v2/rooms') {
          return {
            items: [
              {
                roomId: 'dir_peer_1',
                roomType: 'DIRECT',
                peerUserId: peerId,
                name: '',
                avatarUrl: null,
                ownerId: null,
                updatedAt: '2026-12-23T08:00:00.000Z',
                memberEpoch: '1',
                membershipVersion: '1',
                roomLastSeq: '1',
                readSeq: '1',
                pinned: false,
                muted: false,
                remark: '旧缓存备注',
                previewMessage: null,
                visibleUnreadCount: 0
              } satisfies RoomSummaryDto
            ],
            nextCursor: null
          }
        }
        if (req.method === 'GET' && req.path === '/api/v2/contacts') {
          return {
            items: [
              {
                user: {
                  id: peerId,
                  username: 'peer_bot',
                  displayName: '原始助手名',
                  avatarUrl: null,
                  accountType: 'BOT'
                },
                remark: '旧缓存备注'
              } satisfies ContactItemDto
            ],
            nextCursor: null
          }
        }
        if (req.method === 'GET' && req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
        if (req.method === 'GET' && req.path === '/api/v2/blocks') return { items: [] }
        if (req.method === 'GET' && req.path === '/api/v2/hosts') return { items: [] }
        if (req.method === 'GET' && req.path === '/api/v2/bots') return { items: [] }
        if (req.method === 'PATCH' && req.path === `/api/v2/contacts/${peerId}/remark`) {
          const body = req.body as { remark: string }
          if (mode === 'pending-fail') {
            remarkGate = deferred<{ peerUserId: string; remark: string }>()
            return await remarkGate.promise
          }
          return { peerUserId: peerId, remark: body.remark }
        }
        return {}
      })

      await sessionStore.login({ username: 'alice', password: 'password123' })

      expect(chatStore.sortedRooms[0].displayName).toBe('旧缓存备注')

      const wrapper = mount(V2ContactsPane)
      const card = wrapper.get(`[data-testid="v2-contact-${peerId}"]`)
      const input = card.get(`[data-testid="v2-contact-remark-input-${peerId}"]`)
      const saveBtn = card.get(`[data-testid="v2-contact-remark-save-${peerId}"]`)

      // 1) 请求进行中展示 saving 状态（disabled + 保存中...），失败后卡片内展示红色错误提示
      await input.setValue('新备注A')
      await saveBtn.trigger('click')
      await flushPromises()

      expect((saveBtn.element as HTMLButtonElement).disabled).toBe(true)
      expect(saveBtn.text()).toContain('保存中...')

      remarkGate!.reject(new V2HttpError(500, 'INTERNAL_SERVER_ERROR', 'Internal Server Error', 'req_500'))
      await flushPromises()

      expect((saveBtn.element as HTMLButtonElement).disabled).toBe(false)
      expect(saveBtn.text()).toBe('保存备注')
      const errFeedback = card.get(`[data-testid="v2-contact-remark-feedback-${peerId}"]`)
      expect(errFeedback.attributes('data-status')).toBe('error')
      expect(errFeedback.classes()).toContain('text-#b91c1c')
      expect(errFeedback.text()).toContain('Internal Server Error')

      // 2) 保存成功返回 200 -> 卡片内展示绿色成功提示，会话标题实时更新
      mode = 'succeed-set'
      await saveBtn.trigger('click')
      await flushPromises()

      const okFeedback = card.get(`[data-testid="v2-contact-remark-feedback-${peerId}"]`)
      expect(okFeedback.attributes('data-status')).toBe('success')
      expect(okFeedback.classes()).toContain('text-#15803d')
      expect(okFeedback.text()).toContain('备注已更新')
      expect(chatStore.sortedRooms[0].displayName).toBe('新备注A')

      // 3) 清空备注返回 200 -> 无需等待 syncRooms()，同步清除 direct room 缓存的旧 previewMeta.remark
      mode = 'succeed-clear'
      await input.setValue('')
      await saveBtn.trigger('click')
      await flushPromises()

      const clearFeedback = card.get(`[data-testid="v2-contact-remark-feedback-${peerId}"]`)
      expect(clearFeedback.attributes('data-status')).toBe('success')
      expect(clearFeedback.text()).toContain('备注已清空')
      expect(contactsStore.contactByUserId[peerId]?.remark).toBeNull()
      expect(chatStore.sortedRooms[0].remark).toBeNull()
      expect(chatStore.sortedRooms[0].displayName).toBe('原始助手名')
      expect(chatStore.roomsById.dir_peer_1.previewJson).toBeNull()
    })
  })

  describe('Fix 3: Bot edit form omits unchanged persona in PATCH payload', () => {
    it('omits persona when original persona is null and only displayName changes, and includes persona when edited', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const botStore = useV2BotStore()
      sessionStore.bindPlatform(platform)

      const hostState: HostSummary = {
        hostId: 'h_edit_1',
        ownerId: 'usr_alice_01',
        displayName: '开发机',
        secretVersion: 1,
        online: true,
        osPlatform: 'win32',
        osArch: 'x64',
        frameworks: [],
        catalogVersion: '1',
        botCount: 1,
        enabled: true,
        lastSeenAt: '2026-12-23T08:00:00.000Z',
        createdAt: '2026-12-23T08:00:00.000Z',
        updatedAt: '2026-12-23T08:00:00.000Z'
      }
      let botState: BotDetail = {
        botId: 'bot_edit_1',
        hostId: 'h_edit_1',
        ownerId: 'usr_alice_01',
        displayName: '初始名称',
        avatarUrl: null,
        persona: null,
        frameworkId: null,
        modelId: null,
        reasoningEffort: null,
        configVersion: '1',
        contextGeneration: '1',
        enabled: true,
        createdAt: '2026-12-23T08:00:00.000Z',
        updatedAt: '2026-12-23T08:00:00.000Z'
      }
      const patchPayloads: Array<Record<string, unknown>> = []

      platform.mockControls!.setHttpHandler((req) => {
        if (req.method === 'GET' && req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
        if (req.method === 'GET' && req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
        if (req.method === 'GET' && req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
        if (req.method === 'GET' && req.path === '/api/v2/blocks') return { items: [] }
        if (req.method === 'GET' && req.path === '/api/v2/hosts') return { items: [hostState] }
        if (req.method === 'GET' && req.path === '/api/v2/bots') return { items: [botState] }
        if (req.method === 'PATCH' && req.path === '/api/v2/bots/bot_edit_1') {
          const body = (req.body ?? {}) as Record<string, unknown>
          patchPayloads.push(body)
          botState = {
            ...botState,
            displayName: typeof body.displayName === 'string' ? body.displayName : botState.displayName,
            persona: 'persona' in body ? (body.persona as string) : botState.persona,
            enabled: typeof body.enabled === 'boolean' ? body.enabled : botState.enabled,
            configVersion: String(Number(botState.configVersion) + 1)
          }
          return { bot: botState }
        }
        return {}
      })

      await sessionStore.login({ username: 'alice', password: 'password123' })
      await botStore.loadHostsAndBots()

      const wrapper = mount(V2BotManagementPanel)
      await flushPromises()

      // 1) persona 为 null 时仅修改 displayName -> PATCH 省略 persona 字段
      await wrapper.get('[data-testid="v2-bot-edit-bot_edit_1"]').trigger('click')
      await wrapper.get('[data-testid="v2-bot-form-name"]').setValue('更新后名称')
      await wrapper.get('[data-testid="v2-bot-form"]').trigger('submit')
      await flushPromises()

      expect(patchPayloads).toHaveLength(1)
      expect(patchPayloads[0]).toEqual({
        displayName: '更新后名称',
        enabled: true
      })
      expect('persona' in patchPayloads[0]).toBe(false)

      // 2) 用户实际修改 persona -> PATCH 携带新 persona
      await wrapper.get('[data-testid="v2-bot-edit-bot_edit_1"]').trigger('click')
      await wrapper.get('[data-testid="v2-bot-form-persona"]').setValue('专业严谨的助手')
      await wrapper.get('[data-testid="v2-bot-form"]').trigger('submit')
      await flushPromises()

      expect(patchPayloads).toHaveLength(2)
      expect(patchPayloads[1]).toEqual({
        displayName: '更新后名称',
        persona: '专业严谨的助手',
        enabled: true
      })
    })
  })
})
