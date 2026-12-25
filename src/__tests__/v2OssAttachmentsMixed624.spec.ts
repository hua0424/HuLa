import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import V2ChatPane from '@/components/V2ChatPane.vue'
import V2MessageBody from '@/components/V2MessageBody.vue'
import { resetV2CoreContextForTest } from '@/core/context'
import {
  assertHumanTextLimit,
  buildSendMessagePayload,
  countUnicodeCodePoints,
  countUtf8Bytes,
  formatMessagePreviewText,
  isAttachmentMessageBody,
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_HUMAN_TEXT_CODE_POINTS,
  MAX_HUMAN_TEXT_UTF8_BYTES,
  normalizeMessageBody,
  validateHumanTextLimit
} from '@/core/messageBody'
import { generateClientMessageId } from '@/core/seq'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2SessionStore } from '@/core/stores/session'
import type { RoomSummaryDto, V2RoomView, V2TimelineItem } from '@/core/types'
import { createPlatformContainer } from '@/platform'
import { V2HttpError } from '@/platform/contracts/http'
import V2DesktopShellView from '@/views/V2DesktopShellView.vue'

function makeRoomSummary(overrides: Partial<RoomSummaryDto> = {}): RoomSummaryDto {
  return {
    roomId: 'grp_624',
    roomType: 'GROUP',
    peerUserId: null,
    name: '624 多附件测试群',
    avatarUrl: null,
    ownerId: 'usr_alice_01',
    myRole: 'OWNER',
    allMuted: false,
    mySpeakMutedUntil: null,
    updatedAt: '2026-12-25T10:00:00.000Z',
    memberEpoch: '1',
    membershipVersion: '1',
    roomLastSeq: '1',
    readSeq: '1',
    pinned: false,
    muted: false,
    remark: null,
    previewMessage: null,
    visibleUnreadCount: 0,
    ...overrides
  }
}

function makeRoomView(overrides: Partial<V2RoomView> = {}): V2RoomView {
  return {
    roomId: 'grp_624',
    roomType: 'GROUP',
    name: '624 多附件测试群',
    avatarUrl: null,
    peerUserId: null,
    ownerId: 'usr_alice_01',
    myRole: 'OWNER',
    allMuted: false,
    mySpeakMutedUntil: null,
    memberEpoch: '1',
    membershipVersion: '1',
    pinned: false,
    muted: false,
    roomLastSeq: '2',
    serverUnreadCount: 0,
    previewJson: null,
    updatedAt: '2026-12-25T10:00:00.000Z',
    readSeq: '2',
    remark: null,
    peerUser: null,
    displayName: '624 多附件测试群',
    displayAvatarUrl: null,
    previewText: '',
    unreadCount: 0,
    ...overrides
  }
}

describe('aichat V2 #624: messageBody, V2MessageBody & multi-attachment composer staging', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetV2CoreContextForTest()
  })

  // =========================================================================
  // Group 1 — messageBody (16K/64KiB limits, MIXED normalization, previews, sha256 removal)
  // =========================================================================
  describe('Group 1: messageBody limits, MIXED protocol normalization, previews, and sha256 removal', () => {
    it('enforces 16,384 Unicode code points AND 65,536 UTF-8 bytes across ASCII, CJK, and 4-byte emoji', () => {
      expect(MAX_HUMAN_TEXT_CODE_POINTS).toBe(16_384)
      expect(MAX_HUMAN_TEXT_UTF8_BYTES).toBe(65_536)
      expect(MAX_ATTACHMENTS_PER_MESSAGE).toBe(5)

      // ASCII: 16,384 ok, 16,385 rejected
      const asciiOk = 'a'.repeat(16_384)
      expect(validateHumanTextLimit(asciiOk)).toEqual({ ok: true, codePoints: 16_384, utf8Bytes: 16_384 })
      expect(() => assertHumanTextLimit(asciiOk)).not.toThrow()
      const asciiOver = 'a'.repeat(16_385)
      expect(validateHumanTextLimit(asciiOver)).toMatchObject({ ok: false, reason: 'CODE_POINTS' })
      expect(() => assertHumanTextLimit(asciiOver)).toThrow(/16384/)

      // 3-byte CJK: 16,384 chars = 49,152 UTF-8 bytes ok; 16,385 rejected
      const cjkOk = '中'.repeat(16_384)
      expect(countUnicodeCodePoints(cjkOk)).toBe(16_384)
      expect(countUtf8Bytes(cjkOk)).toBe(49_152)
      expect(validateHumanTextLimit(cjkOk)).toEqual({ ok: true, codePoints: 16_384, utf8Bytes: 49_152 })
      expect(validateHumanTextLimit('中'.repeat(16_385))).toMatchObject({ ok: false, reason: 'CODE_POINTS' })

      // 4-byte emoji: 16,384 code points = 65,536 UTF-8 bytes (exact boundary ok); 16,385 rejected
      const emojiOk = '😀'.repeat(16_384)
      expect(emojiOk.length).toBe(32_768) // UTF-16 length is 32,768, but code points = 16,384!
      expect(countUnicodeCodePoints(emojiOk)).toBe(16_384)
      expect(countUtf8Bytes(emojiOk)).toBe(65_536)
      expect(validateHumanTextLimit(emojiOk)).toEqual({ ok: true, codePoints: 16_384, utf8Bytes: 65_536 })
      expect(validateHumanTextLimit('😀'.repeat(16_385))).toMatchObject({ ok: false, reason: 'CODE_POINTS' })

      // buildSendMessagePayload enforces 16K limit for both TEXT and MIXED
      const cid = generateClientMessageId()
      expect(() =>
        buildSendMessagePayload({
          clientMessageId: cid,
          memberEpoch: '1',
          kind: 'TEXT',
          body: { text: 'x'.repeat(16_385) }
        })
      ).toThrow(/16384/)
      expect(() =>
        buildSendMessagePayload({
          clientMessageId: cid,
          memberEpoch: '1',
          body: { text: '中'.repeat(16_385), attachmentIds: ['att_1'] }
        })
      ).toThrow(/16384/)
    })

    it('normalizes TEXT/IMAGE/FILE/MIXED backward-compatibly, strips whitespace-only text + attachments, and omits kind when attachmentIds present', () => {
      const cid = generateClientMessageId()

      // Whitespace-only text + attachments -> pure attachment payload (no text, kind omitted, no error)
      const pureAttPayload = buildSendMessagePayload({
        clientMessageId: cid,
        memberEpoch: '2',
        body: { text: '   \n\t  ', attachmentIds: ['att_1', 'att_2'] }
      })
      expect(pureAttPayload).toEqual({
        clientMessageId: cid,
        memberEpoch: '2',
        body: { attachmentIds: ['att_1', 'att_2'] }
      })
      expect('kind' in pureAttPayload).toBe(false)
      expect('text' in pureAttPayload.body).toBe(false)

      // Non-empty text + attachments -> kind omitted, text preserved
      const mixedPayload = buildSendMessagePayload({
        clientMessageId: cid,
        memberEpoch: '2',
        body: { text: '请查看附件', attachmentIds: ['att_1'] }
      })
      expect(mixedPayload).toEqual({
        clientMessageId: cid,
        memberEpoch: '2',
        body: { text: '请查看附件', attachmentIds: ['att_1'] }
      })
      expect('kind' in mixedPayload).toBe(false)

      // Duplicate or >5 attachmentIds rejected
      expect(() =>
        buildSendMessagePayload({
          clientMessageId: cid,
          memberEpoch: '2',
          body: { attachmentIds: ['att_1', 'att_1'] }
        })
      ).toThrow(/重复/)
      expect(() =>
        buildSendMessagePayload({
          clientMessageId: cid,
          memberEpoch: '2',
          body: { attachmentIds: ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'] }
        })
      ).toThrow(/最多 5 个附件/)

      // normalizeMessageBody backward compatibility across all 4 kinds
      expect(normalizeMessageBody('TEXT', { text: 'hello' })).toEqual({
        text: 'hello',
        images: [],
        files: [],
        attachments: []
      })

      const singleImg = normalizeMessageBody('IMAGE', {
        attachmentId: 'att_img_1',
        fileName: 'a.png',
        contentType: 'image/png',
        byteSize: 120
      })
      expect(singleImg.text).toBe('')
      expect(singleImg.images).toHaveLength(1)
      expect(singleImg.files).toHaveLength(0)

      const singleFile = normalizeMessageBody('FILE', {
        attachmentId: 'att_file_1',
        fileName: 'b.pdf',
        contentType: 'application/pdf',
        byteSize: 4096
      })
      expect(singleFile.text).toBe('')
      expect(singleFile.images).toHaveLength(0)
      expect(singleFile.files).toHaveLength(1)

      // MIXED with whitespace-only text treats text as '' and separates images vs files
      const mixedBlankText = normalizeMessageBody('MIXED', {
        text: '   \r\n\t ',
        attachments: [
          { kind: 'FILE', attachmentId: 'f1', fileName: 'spec.pdf', contentType: 'application/pdf', byteSize: 500 },
          { kind: 'IMAGE', attachmentId: 'i1', fileName: 'shot.png', contentType: 'image/png', byteSize: 300 }
        ]
      })
      expect(mixedBlankText.text).toBe('')
      expect(mixedBlankText.images.map((i) => i.attachmentId)).toEqual(['i1'])
      expect(mixedBlankText.files.map((f) => f.attachmentId)).toEqual(['f1'])
    })

    it('formats previews accurately for TEXT, single IMAGE/FILE, and MIXED combinations', () => {
      expect(formatMessagePreviewText('TEXT', { text: '普通正文' })).toBe('普通正文')
      expect(
        formatMessagePreviewText('IMAGE', {
          attachmentId: 'i1',
          fileName: 'cat.png',
          contentType: 'image/png',
          byteSize: 100
        })
      ).toBe('[图片] cat.png')
      expect(
        formatMessagePreviewText('FILE', {
          attachmentId: 'f1',
          fileName: 'notes.md',
          contentType: 'text/markdown',
          byteSize: 200
        })
      ).toBe('[文件] notes.md')

      expect(
        formatMessagePreviewText('MIXED', {
          text: '正文摘要',
          attachments: [
            { kind: 'IMAGE', attachmentId: 'i1', fileName: '1.png', contentType: 'image/png', byteSize: 10 },
            { kind: 'IMAGE', attachmentId: 'i2', fileName: '2.png', contentType: 'image/png', byteSize: 20 }
          ]
        })
      ).toBe('[图片×2] 正文摘要')

      expect(
        formatMessagePreviewText('MIXED', {
          attachments: [
            { kind: 'IMAGE', attachmentId: 'i1', fileName: '1.png', contentType: 'image/png', byteSize: 10 },
            { kind: 'FILE', attachmentId: 'f1', fileName: 'a.pdf', contentType: 'application/pdf', byteSize: 20 }
          ]
        })
      ).toBe('[图片×1, 文件×1]')

      expect(
        formatMessagePreviewText('MIXED', {
          text: '两份文档',
          attachments: [
            { kind: 'FILE', attachmentId: 'f1', fileName: 'a.pdf', contentType: 'application/pdf', byteSize: 20 },
            { kind: 'FILE', attachmentId: 'f2', fileName: 'b.pdf', contentType: 'application/pdf', byteSize: 30 }
          ]
        })
      ).toBe('[文件×2] 两份文档')
    })

    it('removes sha256 requirement from isAttachmentMessageBody while remaining read-tolerant of legacy JSON with sha256', () => {
      // New #624 payload without sha256 / expiresAt
      expect(
        isAttachmentMessageBody({
          attachmentId: 'att_new_1',
          fileName: 'doc.pdf',
          contentType: 'application/pdf',
          byteSize: 1024
        })
      ).toBe(true)

      // Legacy historical JSON containing sha256 & expiresAt
      expect(
        isAttachmentMessageBody({
          attachmentId: 'att_legacy_1',
          fileName: 'old.png',
          contentType: 'image/png',
          byteSize: 2048,
          sha256: 'a'.repeat(64),
          expiresAt: '2026-12-15T00:00:00.000Z'
        })
      ).toBe(true)

      // Invalid shape still rejected
      expect(isAttachmentMessageBody({ attachmentId: 'att_only' })).toBe(false)
    })
  })

  // =========================================================================
  // Group 2 — V2MessageBody & Multi-Attachment Composer Staging
  // =========================================================================
  describe('Group 2: V2MessageBody fixed layout & composer multi-attachment staging', () => {
    it('renders BOTH Human and Bot messages via V2MessageBody in fixed order (text -> image grid -> file list) and renders no empty paragraph for whitespace-only text + attachments', () => {
      const room = makeRoomView()
      const mixedAttachments = [
        // 故意打乱顺序：FILE 在前、IMAGE 在后，验证渲染严格固定「正文 -> 图片 -> 文件」
        {
          kind: 'FILE' as const,
          attachmentId: 'att_f_1',
          fileName: 'design.pdf',
          contentType: 'application/pdf',
          byteSize: 4096
        },
        {
          kind: 'IMAGE' as const,
          attachmentId: 'att_i_1',
          fileName: 'preview.png',
          contentType: 'image/png',
          byteSize: 1024
        },
        {
          kind: 'FILE' as const,
          attachmentId: 'att_f_2',
          fileName: 'notes.txt',
          contentType: 'text/plain',
          byteSize: 512
        }
      ]

      const humanMixed: V2TimelineItem = {
        key: 'msg:m_human_mixed',
        roomId: room.roomId,
        messageId: 'm_human_mixed',
        clientMessageId: null,
        seq: '1',
        senderId: 'usr_alice_01',
        senderType: 'HUMAN',
        kind: 'MIXED',
        body: { text: '真人说明正文', attachments: mixedAttachments },
        text: formatMessagePreviewText('MIXED', { text: '真人说明正文', attachments: mixedAttachments }),
        mentions: [],
        inReplyTo: null,
        committedAt: '2026-12-25T10:00:00.000Z',
        createdAtMs: 1,
        isSelf: true,
        status: 'SENT',
        errorCode: null
      }

      const botMixed: V2TimelineItem = {
        key: 'msg:m_bot_mixed',
        roomId: room.roomId,
        messageId: 'm_bot_mixed',
        clientMessageId: null,
        seq: '2',
        senderId: 'bot_1',
        senderType: 'BOT',
        kind: 'MIXED',
        body: { text: '**Bot 总结**', attachments: mixedAttachments },
        text: formatMessagePreviewText('MIXED', { text: '**Bot 总结**', attachments: mixedAttachments }),
        mentions: [],
        inReplyTo: null,
        committedAt: '2026-12-25T10:01:00.000Z',
        createdAtMs: 2,
        isSelf: false,
        status: 'SENT',
        errorCode: null
      }

      const blankTextMixed: V2TimelineItem = {
        key: 'msg:m_blank_mixed',
        roomId: room.roomId,
        messageId: 'm_blank_mixed',
        clientMessageId: null,
        seq: '3',
        senderId: 'usr_bob_02',
        senderType: 'HUMAN',
        kind: 'MIXED',
        body: { text: '   \n\t  ', attachments: mixedAttachments },
        text: formatMessagePreviewText('MIXED', { text: '   \n\t  ', attachments: mixedAttachments }),
        mentions: [],
        inReplyTo: null,
        committedAt: '2026-12-25T10:02:00.000Z',
        createdAtMs: 3,
        isSelf: false,
        status: 'SENT',
        errorCode: null
      }

      const wrapper = mount(V2ChatPane, {
        props: {
          room,
          timeline: [humanMixed, botMixed, blankTextMixed],
          hasMore: false,
          loadingHistory: false,
          currentUserId: 'usr_alice_01'
        }
      })

      // 真人与 Bot 全部通过共用 V2MessageBody 组件渲染
      const bodies = wrapper.findAllComponents(V2MessageBody)
      expect(bodies).toHaveLength(3)

      // 1) 真人 MIXED 固定顺序：正文 -> 图片网格 -> 文件列表
      const humanBubble = wrapper.get('[data-testid="v2-msg-bubble-m_human_mixed"]')
      const humanTextEl = humanBubble.get('[data-testid="v2-msg-text-m_human_mixed"]').element
      const humanImagesEl = humanBubble.get('[data-testid="v2-msg-images-m_human_mixed"]').element
      const humanFilesEl = humanBubble.get('[data-testid="v2-msg-files-m_human_mixed"]').element
      expect(Boolean(humanTextEl.compareDocumentPosition(humanImagesEl) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)
      expect(Boolean(humanImagesEl.compareDocumentPosition(humanFilesEl) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)

      // 2) Bot MIXED 同样固定顺序：Markdown 正文 -> 图片网格 -> 文件列表
      const botBubble = wrapper.get('[data-testid="v2-msg-bubble-m_bot_mixed"]')
      const botMdEl = botBubble.get('[data-testid="v2-msg-bot-markdown-m_bot_mixed"]').element
      const botImagesEl = botBubble.get('[data-testid="v2-msg-images-m_bot_mixed"]').element
      const botFilesEl = botBubble.get('[data-testid="v2-msg-files-m_bot_mixed"]').element
      expect(botMdEl.innerHTML).toContain('<strong>Bot 总结</strong>')
      expect(Boolean(botMdEl.compareDocumentPosition(botImagesEl) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)
      expect(Boolean(botImagesEl.compareDocumentPosition(botFilesEl) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)

      // 3) 纯空白文本 + 附件绝不渲染空正文段落
      const blankBubble = wrapper.get('[data-testid="v2-msg-bubble-m_blank_mixed"]')
      expect(blankBubble.find('[data-testid="v2-msg-text-m_blank_mixed"]').exists()).toBe(false)
      expect(blankBubble.find('[data-testid="v2-msg-bot-markdown-m_blank_mixed"]').exists()).toBe(false)
      expect(blankBubble.find('[data-testid="v2-msg-images-m_blank_mixed"]').exists()).toBe(true)
      expect(blankBubble.find('[data-testid="v2-msg-files-m_blank_mixed"]').exists()).toBe(true)

      wrapper.unmount()
    })

    it('rejects >5 files as a whole batch (single drop or cumulative), performs zero upload before Send, retries full presign->PUT->POST without caching partial attachmentId, and never writes raw files to IDB Outbox', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const chatStore = useV2ChatStore()
      sessionStore.bindPlatform(platform)

      const presignCalls: Array<{ fileName: string; contentType: string; byteSize: number }> = []
      const sendMessageCalls: unknown[] = []
      let presignSeq = 0

      platform.mockControls!.setHttpHandler((req) => {
        if (req.method === 'GET' && req.path === '/api/v2/rooms') {
          return { items: [makeRoomSummary()], nextCursor: null, botMode: 'ALL' }
        }
        if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_624/messages') {
          return {
            roomId: 'grp_624',
            memberEpoch: '1',
            membershipVersion: '1',
            roomLastSeq: '1',
            readSeq: '1',
            messages: [],
            activeRuns: [],
            hasMore: false
          }
        }
        if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_624/members') {
          return { roomId: 'grp_624', membershipVersion: '1', items: [], nextCursor: null }
        }
        if (req.method === 'POST' && req.path === '/api/v2/rooms/grp_624/attachments/presign') {
          presignSeq += 1
          const body = req.body as { fileName: string; contentType: string; byteSize: number }
          presignCalls.push(body)
          return {
            attachmentId: `att_fresh_${presignSeq}`,
            uploadUrl: `https://oss.example.test/staging/att_fresh_${presignSeq}`,
            uploadHeaders: { 'Content-Type': body.contentType },
            uploadBy: '2026-12-25T10:15:00.000Z'
          }
        }
        if (req.method === 'POST' && req.path === '/api/v2/rooms/grp_624/messages') {
          sendMessageCalls.push(req.body)
          const body = req.body as {
            clientMessageId: string
            body: { text?: string; attachmentIds: string[] }
          }
          return {
            receipt: {
              messageId: 'm_mixed_ok',
              seq: '2',
              clientMessageId: body.clientMessageId,
              committedAt: '2026-12-25T10:05:00.000Z'
            },
            message: {
              messageId: 'm_mixed_ok',
              seq: '2',
              senderId: 'usr_alice_01',
              senderType: 'HUMAN',
              kind: 'MIXED',
              body: {
                ...(body.body.text ? { text: body.body.text } : {}),
                attachments: body.body.attachmentIds.map((id, idx) => ({
                  kind: idx === 0 ? 'IMAGE' : 'FILE',
                  attachmentId: id,
                  fileName: idx === 0 ? 'a.png' : 'b.pdf',
                  contentType: idx === 0 ? 'image/png' : 'application/pdf',
                  byteSize: 128
                }))
              },
              mentions: [],
              inReplyTo: null,
              committedAt: '2026-12-25T10:05:00.000Z',
              clientMessageId: body.clientMessageId
            },
            deliveries: []
          }
        }
        if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/blocks') return { items: [] }
        if (req.path === '/api/v2/users/batch') return { users: {} }
        if (req.path === '/api/v2/hosts') return { items: [] }
        if (req.path === '/api/v2/bots') return { items: [] }
        return {}
      })

      const putOutboxSpy = vi.spyOn(platform.storage, 'putOutboxItem')
      let putAttempt = 0
      const putUrls: string[] = []
      const putSpy = vi.spyOn(platform.file, 'uploadPresignedAttachment').mockImplementation(async (params) => {
        putAttempt += 1
        putUrls.push(params.uploadUrl)
        // 首次发送第 2 个文件 PUT 失败，模拟中途失败
        if (putAttempt === 2) {
          throw new Error('OSS_PUT_NETWORK_FAILURE')
        }
      })

      const router = createRouter({
        history: createMemoryHistory(),
        routes: [
          { path: '/v2/login', component: { template: '<div>login</div>' } },
          { path: '/v2/home', component: V2DesktopShellView }
        ]
      })
      await router.push('/v2/home')
      await router.isReady()

      await sessionStore.login({ username: 'alice', password: 'password123' })
      await flushPromises()

      const shell = mount(V2DesktopShellView, { global: { plugins: [router] } })
      await flushPromises()
      await chatStore.selectRoom('grp_624')
      await flushPromises()

      const makeFiles = (count: number, prefix: string) =>
        Array.from(
          { length: count },
          (_, idx) => new File(['data'], `${prefix}_${idx + 1}.txt`, { type: 'text/plain' })
        )

      // 1) 单次拖入 6 个文件 -> 整批拒绝（0 个进入暂存队列）+ 精准错误提示
      await shell.get('[data-testid="v2-chat-pane"]').trigger('drop', {
        dataTransfer: { files: makeFiles(6, 'six') }
      })
      expect(shell.find('[data-testid="v2-composer-staged-files"]').exists()).toBe(false)
      expect(shell.get('[data-testid="v2-chat-send-error"]').text()).toContain('单条消息最多 5 个附件')

      // 2) 先暂存 3 个文件，再累加 3 个文件（3+3=6 > 5）-> 整批拒绝后 3 个，保留原 3 个，零上传
      await shell.get('[data-testid="v2-chat-pane"]').trigger('drop', {
        dataTransfer: { files: makeFiles(3, 'first') }
      })
      expect(
        shell
          .findAll('[data-testid^="v2-staged-file-"]')
          .filter((el) => !el.attributes('data-testid')?.includes('remove'))
      ).toHaveLength(3)

      await shell.get('[data-testid="v2-chat-pane"]').trigger('drop', {
        dataTransfer: { files: makeFiles(3, 'second') }
      })
      expect(shell.get('[data-testid="v2-chat-send-error"]').text()).toContain('单条消息最多 5 个附件')
      expect(
        shell
          .findAll('[data-testid^="v2-staged-file-"]')
          .filter((el) => !el.attributes('data-testid')?.includes('remove'))
      ).toHaveLength(3)
      // 选/拖入文件期间：0 presign、0 PUT、0 POST /messages、0 IDB Outbox 写入
      expect(presignCalls).toHaveLength(0)
      expect(putSpy).not.toHaveBeenCalled()
      expect(sendMessageCalls).toHaveLength(0)
      expect(putOutboxSpy).not.toHaveBeenCalled()

      // 清空后加入 2 个文件（a.png + b.pdf）并输入纯空白文本，测试失败重试与纯空白剥离
      await shell.get('[data-testid="v2-staged-clear"]').trigger('click')
      const imgFile = new File([new Uint8Array(64)], 'a.png', { type: 'image/png' })
      const pdfFile = new File([new Uint8Array(128)], 'b.pdf', { type: 'application/pdf' })
      await shell.get('[data-testid="v2-chat-pane"]').trigger('drop', {
        dataTransfer: { files: [imgFile, pdfFile] }
      })
      await shell.get('[data-testid="v2-composer-input"]').setValue('   \n  ')

      // 3) 点击发送：文件 1 presign(att_fresh_1)+PUT 成功，文件 2 presign(att_fresh_2)+PUT 失败
      await shell.get('[data-testid="v2-composer-send"]').trigger('click')
      await flushPromises()

      expect(presignCalls).toHaveLength(2)
      expect(putSpy).toHaveBeenCalledTimes(2)
      expect(sendMessageCalls).toHaveLength(0)
      // 严禁把原始待上传 File/Blob 写入 IndexedDB Outbox
      expect(putOutboxSpy).not.toHaveBeenCalled()
      // 失败后 2 个文件仍留在输入区，出现重试按钮
      expect(shell.find('[data-testid="v2-staged-retry"]').exists()).toBe(true)
      expect(
        shell
          .findAll('[data-testid^="v2-staged-file-"]')
          .filter((el) => !el.attributes('data-testid')?.includes('remove'))
      ).toHaveLength(2)

      // 4) 点击重试：重走完整 presign -> PUT -> POST /messages，绝不复用旧 att_fresh_1 / att_fresh_2
      await shell.get('[data-testid="v2-staged-retry"]').trigger('click')
      await flushPromises()

      expect(presignCalls).toHaveLength(4)
      expect(putSpy).toHaveBeenCalledTimes(4)
      expect(putUrls).toEqual([
        'https://oss.example.test/staging/att_fresh_1',
        'https://oss.example.test/staging/att_fresh_2',
        'https://oss.example.test/staging/att_fresh_3',
        'https://oss.example.test/staging/att_fresh_4'
      ])
      expect(sendMessageCalls).toHaveLength(1)
      // 纯空白文本已自动剥离，仅发 { attachmentIds: ['att_fresh_3', 'att_fresh_4'] } 且省略 kind
      expect(sendMessageCalls[0]).toMatchObject({
        body: { attachmentIds: ['att_fresh_3', 'att_fresh_4'] }
      })
      expect('kind' in (sendMessageCalls[0] as Record<string, unknown>)).toBe(false)
      expect('text' in (sendMessageCalls[0] as { body: Record<string, unknown> }).body).toBe(false)

      // Outbox 仅存轻量 JSON（仅 attachmentIds），绝无 File / Blob 原始二进制
      expect(putOutboxSpy).toHaveBeenCalledTimes(1)
      const persistedOutbox = putOutboxSpy.mock.calls[0][0]
      expect(JSON.parse(persistedOutbox.bodyJson)).toEqual({ attachmentIds: ['att_fresh_3', 'att_fresh_4'] })
      // 成功后输入区暂存队列清空
      expect(shell.find('[data-testid="v2-composer-staged-files"]').exists()).toBe(false)

      // 5) 真人正文超 16,384 码点在输入区本地拦截，不触发 POST /messages
      await shell.get('[data-testid="v2-composer-input"]').setValue('字'.repeat(16_385))
      await shell.get('[data-testid="v2-composer-send"]').trigger('click')
      await flushPromises()
      expect(shell.get('[data-testid="v2-chat-send-error"]').text()).toContain('16384')
      expect(sendMessageCalls).toHaveLength(1)

      shell.unmount()
    })

    it('guards room-switch race during in-flight upload and clears composer on Phase A -> Phase B Outbox handoff when POST /messages fails', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const chatStore = useV2ChatStore()
      sessionStore.bindPlatform(platform)

      const roomA = makeRoomSummary({ roomId: 'grp_a', name: '房间 A' })
      const roomB = makeRoomSummary({ roomId: 'grp_b', name: '房间 B' })
      let presignSeq = 0
      let failNextPostMessages = false

      platform.mockControls!.setHttpHandler((req) => {
        if (req.method === 'GET' && req.path === '/api/v2/rooms') {
          return { items: [roomA, roomB], nextCursor: null, botMode: 'ALL' }
        }
        if (
          req.method === 'GET' &&
          (req.path === '/api/v2/rooms/grp_a/messages' || req.path === '/api/v2/rooms/grp_b/messages')
        ) {
          const rid = req.path.includes('grp_a') ? 'grp_a' : 'grp_b'
          return {
            roomId: rid,
            memberEpoch: '1',
            membershipVersion: '1',
            roomLastSeq: '1',
            readSeq: '1',
            messages: [],
            activeRuns: [],
            hasMore: false
          }
        }
        if (
          req.method === 'GET' &&
          (req.path === '/api/v2/rooms/grp_a/members' || req.path === '/api/v2/rooms/grp_b/members')
        ) {
          const rid = req.path.includes('grp_a') ? 'grp_a' : 'grp_b'
          return { roomId: rid, membershipVersion: '1', items: [], nextCursor: null }
        }
        if (
          req.method === 'POST' &&
          (req.path === '/api/v2/rooms/grp_a/attachments/presign' ||
            req.path === '/api/v2/rooms/grp_b/attachments/presign')
        ) {
          presignSeq += 1
          const body = req.body as { contentType: string }
          return {
            attachmentId: `att_handoff_${presignSeq}`,
            uploadUrl: `https://oss.example.test/staging/att_handoff_${presignSeq}`,
            uploadHeaders: { 'Content-Type': body.contentType },
            uploadBy: '2026-12-25T10:15:00.000Z'
          }
        }
        if (
          req.method === 'POST' &&
          (req.path === '/api/v2/rooms/grp_a/messages' || req.path === '/api/v2/rooms/grp_b/messages')
        ) {
          if (failNextPostMessages) {
            throw new V2HttpError(503, 'MESSAGE_CACHE_UNAVAILABLE', 'cache down', 'req_503')
          }
          const body = req.body as { clientMessageId: string; body: { attachmentIds: string[] } }
          return {
            receipt: {
              messageId: 'm_a_ok',
              seq: '2',
              clientMessageId: body.clientMessageId,
              committedAt: '2026-12-25T10:06:00.000Z'
            },
            message: {
              messageId: 'm_a_ok',
              seq: '2',
              senderId: 'usr_alice_01',
              senderType: 'HUMAN',
              kind: 'FILE',
              body: {
                attachmentId: body.body.attachmentIds[0],
                fileName: 'a.txt',
                contentType: 'text/plain',
                byteSize: 4
              },
              mentions: [],
              inReplyTo: null,
              committedAt: '2026-12-25T10:06:00.000Z',
              clientMessageId: body.clientMessageId
            },
            deliveries: []
          }
        }
        if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/blocks') return { items: [] }
        if (req.path === '/api/v2/users/batch') return { users: {} }
        if (req.path === '/api/v2/hosts') return { items: [] }
        if (req.path === '/api/v2/bots') return { items: [] }
        return {}
      })

      let resolvePendingPut!: () => void
      let rejectPendingPut!: (err: Error) => void
      let putMode: 'pending_resolve' | 'pending_reject' | 'immediate' = 'pending_resolve'
      vi.spyOn(platform.file, 'uploadPresignedAttachment').mockImplementation(() => {
        if (putMode === 'pending_resolve') {
          return new Promise<void>((resolve) => {
            resolvePendingPut = resolve
          })
        }
        if (putMode === 'pending_reject') {
          return new Promise<void>((_resolve, reject) => {
            rejectPendingPut = reject
          })
        }
        return Promise.resolve()
      })

      const router = createRouter({
        history: createMemoryHistory(),
        routes: [
          { path: '/v2/login', component: { template: '<div>login</div>' } },
          { path: '/v2/home', component: V2DesktopShellView }
        ]
      })
      await router.push('/v2/home')
      await router.isReady()

      await sessionStore.login({ username: 'alice', password: 'password123' })
      await flushPromises()

      const shell = mount(V2DesktopShellView, { global: { plugins: [router] } })
      await flushPromises()

      // (a-1) 在房间 A 发起带附件发送，上传在途时切换到房间 B 并输入草稿与暂存文件
      await chatStore.selectRoom('grp_a')
      await flushPromises()
      await shell.get('[data-testid="v2-chat-pane"]').trigger('drop', {
        dataTransfer: { files: [new File(['aaaa'], 'a.txt', { type: 'text/plain' })] }
      })
      await shell.get('[data-testid="v2-composer-send"]').trigger('click')
      await flushPromises()

      // 上传仍在途 -> 切到房间 B，在 B 中输入草稿并暂存新文件
      await chatStore.selectRoom('grp_b')
      await flushPromises()
      await shell.get('[data-testid="v2-composer-input"]').setValue('房间 B 草稿不可被清空')
      await shell.get('[data-testid="v2-chat-pane"]').trigger('drop', {
        dataTransfer: { files: [new File(['bbbb'], 'b.txt', { type: 'text/plain' })] }
      })

      // 房间 A 的在途上传随后完成 -> 绝不能清空房间 B 的草稿或暂存队列
      resolvePendingPut()
      await flushPromises()
      expect((shell.get('[data-testid="v2-composer-input"]').element as HTMLTextAreaElement).value).toBe(
        '房间 B 草稿不可被清空'
      )
      expect(
        shell
          .findAll('[data-testid^="v2-staged-file-"]')
          .filter((el) => !el.attributes('data-testid')?.includes('remove'))
      ).toHaveLength(1)
      expect(shell.find('[data-testid="v2-chat-send-error"]').exists()).toBe(false)

      // (a-2) 在房间 A 发起会失败的上传，在途切回房间 B -> 房间 A 失败绝不污染房间 B 的错误提示或重试按钮
      putMode = 'pending_reject'
      await chatStore.selectRoom('grp_a')
      await flushPromises()
      await shell.get('[data-testid="v2-chat-pane"]').trigger('drop', {
        dataTransfer: { files: [new File(['fail'], 'fail.txt', { type: 'text/plain' })] }
      })
      await shell.get('[data-testid="v2-composer-send"]').trigger('click')
      await flushPromises()

      await chatStore.selectRoom('grp_b')
      await flushPromises()
      await shell.get('[data-testid="v2-composer-input"]').setValue('房间 B 保持干净')

      rejectPendingPut(new Error('ROOM_A_PUT_FAILED'))
      await flushPromises()
      expect((shell.get('[data-testid="v2-composer-input"]').element as HTMLTextAreaElement).value).toBe(
        '房间 B 保持干净'
      )
      expect(shell.find('[data-testid="v2-chat-send-error"]').exists()).toBe(false)
      expect(shell.find('[data-testid="v2-staged-retry"]').exists()).toBe(false)

      // (b) Phase A (presign + PUT) 成功但 Phase B (POST /messages) 返回 503 失败：
      //     输入区在移交 Outbox 时立即清空、不残留重复 v2-staged-retry，由轻量 Outbox（仅存 attachmentIds）接管失败态
      putMode = 'immediate'
      failNextPostMessages = true
      await shell.get('[data-testid="v2-composer-input"]').setValue('   ')
      await shell.get('[data-testid="v2-chat-pane"]').trigger('drop', {
        dataTransfer: { files: [new File(['body'], 'phase_b.pdf', { type: 'application/pdf' })] }
      })
      await shell.get('[data-testid="v2-composer-send"]').trigger('click')
      await flushPromises()

      expect(shell.find('[data-testid="v2-composer-staged-files"]').exists()).toBe(false)
      expect(shell.find('[data-testid="v2-staged-retry"]').exists()).toBe(false)
      expect((shell.get('[data-testid="v2-composer-input"]').element as HTMLTextAreaElement).value).toBe('')
      expect(chatStore.outboxByRoom.grp_b).toHaveLength(1)
      expect(chatStore.outboxByRoom.grp_b[0].status).toBe('FAILED')
      expect(chatStore.outboxByRoom.grp_b[0].errorCode).toBe('MESSAGE_CACHE_UNAVAILABLE')
      expect(JSON.parse(chatStore.outboxByRoom.grp_b[0].bodyJson)).toEqual({
        attachmentIds: [`att_handoff_${presignSeq}`]
      })

      shell.unmount()
    })

    it('MF-1..MF-3: surfaces new localError over stale sendError, hides retry for INVALID_ARGUMENT/ATTACHMENT_NOT_FOUND, and guards pickAndStage after room switch', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const chatStore = useV2ChatStore()
      sessionStore.bindPlatform(platform)

      const roomA = makeRoomView({ roomId: 'grp_mf_a', name: '房间 A', displayName: '房间 A' })
      const roomB = makeRoomView({ roomId: 'grp_mf_b', name: '房间 B', displayName: '房间 B' })

      // MF-2: 构造 INVALID_ARGUMENT / ATTACHMENT_NOT_FOUND（不可重试）与 MESSAGE_CACHE_UNAVAILABLE（可重试对照）的失败 Outbox 项
      const timeline: V2TimelineItem[] = [
        {
          key: 'outbox:cmid_invalid_arg',
          roomId: 'grp_mf_a',
          messageId: null,
          clientMessageId: 'cmid_invalid_arg',
          seq: null,
          senderId: 'usr_alice_01',
          senderType: 'HUMAN',
          isSelf: true,
          kind: 'MIXED',
          body: { attachmentIds: ['att_bad_size'] },
          text: '',
          mentions: [],
          inReplyTo: null,
          status: 'FAILED',
          errorCode: 'INVALID_ARGUMENT',
          committedAt: null,
          createdAtMs: 1_700_000_000_001
        },
        {
          key: 'outbox:cmid_att_not_found',
          roomId: 'grp_mf_a',
          messageId: null,
          clientMessageId: 'cmid_att_not_found',
          seq: null,
          senderId: 'usr_alice_01',
          senderType: 'HUMAN',
          isSelf: true,
          kind: 'MIXED',
          body: { attachmentIds: ['att_missing_1'] },
          text: '',
          mentions: [],
          inReplyTo: null,
          status: 'FAILED',
          errorCode: 'ATTACHMENT_NOT_FOUND',
          committedAt: null,
          createdAtMs: 1_700_000_000_002
        },
        {
          key: 'outbox:cmid_retryable_503',
          roomId: 'grp_mf_a',
          messageId: null,
          clientMessageId: 'cmid_retryable_503',
          seq: null,
          senderId: 'usr_alice_01',
          senderType: 'HUMAN',
          isSelf: true,
          kind: 'TEXT',
          body: { text: 'retryable' },
          text: 'retryable',
          mentions: [],
          inReplyTo: null,
          status: 'FAILED',
          errorCode: 'MESSAGE_CACHE_UNAVAILABLE',
          committedAt: null,
          createdAtMs: 1_700_000_000_003
        }
      ]

      const wrapper = mount(V2ChatPane, {
        props: {
          room: roomA,
          timeline,
          currentUserId: 'usr_alice_01',
          hasMore: false,
          loadingHistory: false,
          sending: false,
          sendError: '旧发送失败错误 (503)'
        }
      })
      await flushPromises()

      // MF-2 UI 断言：INVALID_ARGUMENT 与 ATTACHMENT_NOT_FOUND 不展示重试按钮且给出清晰中文提示；503 对照项仍可重试
      expect(wrapper.find('[data-testid="v2-msg-retry-cmid_invalid_arg"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="v2-msg-retry-cmid_att_not_found"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="v2-msg-retry-cmid_retryable_503"]').exists()).toBe(true)
      const failedLabels = wrapper.findAll('[data-testid="v2-msg-status-failed"]').map((n) => n.text())
      expect(failedLabels[0]).toContain('400 INVALID_ARGUMENT')
      expect(failedLabels[0]).toContain('校验失败')
      expect(failedLabels[1]).toContain('404 ATTACHMENT_NOT_FOUND')
      expect(failedLabels[1]).toContain('附件不存在')

      // MF-2 Store 断言：chatStore.retryOutboxMessage 与 UI 一致，本地直接拒绝重试
      chatStore.outboxByRoom.grp_mf_a = [
        {
          clientMessageId: 'cmid_invalid_arg',
          roomId: 'grp_mf_a',
          memberEpoch: '1',
          kind: 'MIXED',
          bodyJson: JSON.stringify({ attachmentIds: ['att_bad_size'] }),
          mentionsJson: '[]',
          inReplyTo: null,
          status: 'FAILED',
          errorCode: 'INVALID_ARGUMENT',
          createdAt: 1
        },
        {
          clientMessageId: 'cmid_att_not_found',
          roomId: 'grp_mf_a',
          memberEpoch: '1',
          kind: 'MIXED',
          bodyJson: JSON.stringify({ attachmentIds: ['att_missing_1'] }),
          mentionsJson: '[]',
          inReplyTo: null,
          status: 'FAILED',
          errorCode: 'ATTACHMENT_NOT_FOUND',
          createdAt: 2
        }
      ]
      await expect(chatStore.retryOutboxMessage('grp_mf_a', 'cmid_invalid_arg')).rejects.toMatchObject({
        status: 400,
        code: 'INVALID_ARGUMENT'
      })
      await expect(chatStore.retryOutboxMessage('grp_mf_a', 'cmid_att_not_found')).rejects.toMatchObject({
        status: 404,
        code: 'ATTACHMENT_NOT_FOUND'
      })

      // MF-1 断言：已有陈旧 sendError 时，新的本地校验错误（>5 文件与 >16K 字符）必须优先展示而非被吞掉；
      // 且随后有新的非空 sendError 到达时，自动清理旧 localError 并展示新的服务端错误
      expect(wrapper.get('[data-testid="v2-chat-send-error"]').text()).toContain('旧发送失败错误 (503)')

      const sixFiles = Array.from({ length: 6 }, (_, i) => new File(['x'], `f${i}.txt`, { type: 'text/plain' }))
      await wrapper.get('[data-testid="v2-chat-pane"]').trigger('drop', {
        dataTransfer: { files: sixFiles }
      })
      expect(wrapper.get('[data-testid="v2-chat-send-error"]').text()).toContain('单条消息最多 5 个附件')

      await wrapper.get('[data-testid="v2-composer-input"]').setValue('字'.repeat(16_385))
      await wrapper.get('[data-testid="v2-composer-send"]').trigger('click')
      expect(wrapper.get('[data-testid="v2-chat-send-error"]').text()).toContain('16384')

      await wrapper.setProps({ sendError: '新服务端发送失败 (500)' })
      await flushPromises()
      expect(wrapper.get('[data-testid="v2-chat-send-error"]').text()).toContain('新服务端发送失败 (500)')

      // MF-3 断言：pickAndStage 在 await pickFiles 期间若切换房间，resolve 不得写入新房间暂存队列，reject 不得污染新房间 localError
      let resolvePick!: (
        files: Array<{ id: string; name: string; mimeType: string; byteSize: number; webFile: File }>
      ) => void
      let rejectPick!: (err: Error) => void
      const pickSpy = vi
        .spyOn(platform.file, 'pickFiles')
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolvePick = resolve
            })
        )
        .mockImplementationOnce(
          () =>
            new Promise((_resolve, reject) => {
              rejectPick = reject
            })
        )

      await wrapper.setProps({ sendError: null })
      await wrapper.get('[data-testid="v2-composer-pick-file"]').trigger('click')
      await wrapper.setProps({ room: roomB })
      await flushPromises()

      resolvePick([
        {
          id: 'picked_stale_1',
          name: 'stale.txt',
          mimeType: 'text/plain',
          byteSize: 4,
          webFile: new File(['data'], 'stale.txt', { type: 'text/plain' })
        }
      ])
      await flushPromises()
      expect(wrapper.find('[data-testid="v2-composer-staged-files"]').exists()).toBe(false)

      await wrapper.get('[data-testid="v2-composer-pick-file"]').trigger('click')
      await wrapper.setProps({ room: roomA })
      await flushPromises()

      rejectPick(new Error('STALE_PICK_ERROR'))
      await flushPromises()
      expect(wrapper.find('[data-testid="v2-chat-send-error"]').exists()).toBe(false)
      expect(pickSpy).toHaveBeenCalledTimes(2)

      wrapper.unmount()
    })
  })
})
