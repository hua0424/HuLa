import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { convertFileSrcSpy } = vi.hoisted(() => ({
  convertFileSrcSpy: vi.fn((filePath: string) => `asset://localhost/${encodeURIComponent(filePath)}`)
}))

vi.mock('@tauri-apps/api/core', () => ({
  convertFileSrc: convertFileSrcSpy
}))

import V2ChatPane from '@/components/V2ChatPane.vue'
import V2MessageBody from '@/components/V2MessageBody.vue'
import { bindV2CoreContext, resetV2CoreContextForTest } from '@/core/context'
import { BOT_FULL_TEXT_EXPAND_MAX_BYTES, BOT_MAX_INLINE_TEXT_BYTES, renderSafeBotMarkdown } from '@/core/markdown'
import { formatMessagePreviewText, FULL_TEXT_ATTACHMENT_ROLE } from '@/core/messageBody'
import type { V2RoomView, V2TimelineItem } from '@/core/types'
import { createPlatformContainer } from '@/platform'
import { SessionEpochStaleError, V2HttpError } from '@/platform/contracts/http'
import { createTauriFilePort } from '@/platform/native/tauriFilePort'
import type { NativeBridge } from '@/platform/native/tauriInvoke'
import { createTauriStoragePort } from '@/platform/native/tauriStoragePort'
import { createPlatformContext } from '@/platform/runtime'
import { SessionEpochController } from '@/platform/sessionEpoch'
import { createObjectUrlRegistry } from '@/platform/web/objectUrlRegistry'
import { createWebFilePort } from '@/platform/web/webFilePort'
import type { WebStoragePort } from '@/platform/web/webStoragePort'

function createStubWebStorage() {
  const putBlob = vi.fn(async () => ({ cached: true, evictedIds: [] }))
  const upsertAttachmentMeta = vi.fn(async () => {})
  const getBlob = vi.fn(async () => null)
  const getAttachmentMeta = vi.fn(async () => null)
  const deleteBlob = vi.fn(async () => {})
  const storage = {
    getBlob,
    putBlob,
    deleteBlob,
    upsertAttachmentMeta,
    getAttachmentMeta
  } as unknown as WebStoragePort
  return { storage, putBlob, upsertAttachmentMeta, getBlob, getAttachmentMeta, deleteBlob }
}

function makeRoomView(overrides: Partial<V2RoomView> = {}): V2RoomView {
  return {
    roomId: 'room_bot_625',
    roomType: 'DIRECT',
    name: 'AI 助手',
    avatarUrl: null,
    peerUserId: 'bot_625',
    ownerId: null,
    myRole: null,
    allMuted: false,
    mySpeakMutedUntil: null,
    memberEpoch: '1',
    membershipVersion: '1',
    pinned: false,
    muted: false,
    roomLastSeq: '10',
    serverUnreadCount: 0,
    previewJson: null,
    updatedAt: '2026-12-26T10:00:00.000Z',
    readSeq: '10',
    remark: null,
    peerUser: {
      id: 'bot_625',
      username: 'bot_625',
      displayName: 'AI 助手',
      avatarUrl: null,
      accountType: 'BOT'
    },
    displayName: 'AI 助手',
    displayAvatarUrl: null,
    previewText: '',
    unreadCount: 0,
    ...overrides
  }
}

function makeBotFullTextItem(params: {
  roomId?: string
  messageId?: string
  previewText?: string
  attachmentId?: string
  fileName?: string
  byteSize?: number
  extraAttachments?: Array<{
    kind: 'IMAGE' | 'FILE'
    attachmentId: string
    fileName: string
    contentType: string
    byteSize: number
    role?: string
  }>
}): V2TimelineItem {
  const attachmentId = params.attachmentId ?? 'att_ft_1'
  const attachments = [
    {
      kind: 'FILE' as const,
      attachmentId,
      fileName: params.fileName ?? 'reply-full.md',
      contentType: 'text/markdown',
      byteSize: params.byteSize ?? 4096,
      role: FULL_TEXT_ATTACHMENT_ROLE
    },
    ...(params.extraAttachments ?? [])
  ]
  const body = {
    ...(params.previewText !== undefined ? { text: params.previewText } : {}),
    attachments
  }
  const messageId = params.messageId ?? 'm_bot_ft_1'
  return {
    key: `msg:${messageId}`,
    roomId: params.roomId ?? 'room_bot_625',
    messageId,
    clientMessageId: null,
    seq: '10',
    senderId: 'bot_625',
    senderType: 'BOT',
    kind: 'MIXED',
    body,
    text: formatMessagePreviewText('MIXED', body),
    mentions: [],
    inReplyTo: null,
    committedAt: '2026-12-26T10:00:00.000Z',
    createdAtMs: 1_798_279_200_000,
    isSelf: false,
    status: 'SENT',
    errorCode: null
  }
}

describe('aichat V2 #625: Bot FULL_TEXT .md attachment seams', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetV2CoreContextForTest()
    convertFileSrcSpy.mockClear()
  })

  // =========================================================================
  // Group 1 — FilePort.readAttachmentText (webFilePort & tauriFilePort)
  // =========================================================================
  describe('Group 1: FilePort.readAttachmentText (webFilePort & tauriFilePort)', () => {
    it('webFilePort.readAttachmentText uses GET credentials:same-origin cache:no-store with zero custom headers, zero IDB/ObjectURL writes, maps 410/404/503/401, and guards AbortSignal & sessionEpoch', async () => {
      const sessionEpoch = new SessionEpochController()
      const epoch1 = sessionEpoch.bump('login_a')
      const { storage, getBlob, putBlob, upsertAttachmentMeta, getAttachmentMeta } = createStubWebStorage()
      const createObjectURL = vi.fn(() => 'blob:forbidden-for-fulltext')
      const registry = createObjectUrlRegistry({
        sessionEpoch,
        attachBeforeUnload: false,
        urlApi: { createObjectURL, revokeObjectURL: () => {} }
      })

      const onUnauthorized = vi.fn()
      const calls: Array<{ url: string; init?: RequestInit }> = []
      let nextResponseFactory: (init?: RequestInit) => Promise<Response> = async () =>
        new Response('# 完整回复\n\n你好世界 🚀', {
          status: 200,
          headers: { 'content-type': 'text/markdown; charset=utf-8' }
        })

      const fetchImpl = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(input), init })
        return nextResponseFactory(init)
      })

      const filePort = createWebFilePort({
        apiBaseUrl: '/api/v2',
        sessionEpoch,
        storage,
        objectUrlRegistry: registry,
        getCsrfToken: () => 'csrf_must_not_be_sent',
        onUnauthorized,
        fetchImpl: fetchImpl as unknown as typeof fetch
      })

      // 1) 正常 GET -> UTF-8 文本解码，零非 safelisted 头，零 IDB / ObjectURL
      const text = await filePort.readAttachmentText({
        attachmentId: 'att_md_1',
        roomId: 'r1',
        fileName: 'reply.md',
        contentType: 'text/markdown',
        sessionEpoch: epoch1
      })
      expect(text).toBe('# 完整回复\n\n你好世界 🚀')
      expect(calls).toHaveLength(1)
      expect(calls[0].url).toBe('/api/v2/attachments/att_md_1/content')
      expect(calls[0].init?.method).toBe('GET')
      expect(calls[0].init?.credentials).toBe('same-origin')
      expect(calls[0].init?.cache).toBe('no-store')
      expect(calls[0].init?.headers).toBeUndefined()
      expect(getBlob).not.toHaveBeenCalled()
      expect(putBlob).not.toHaveBeenCalled()
      expect(upsertAttachmentMeta).not.toHaveBeenCalled()
      expect(getAttachmentMeta).not.toHaveBeenCalled()
      expect(createObjectURL).not.toHaveBeenCalled()

      // 2) HTTP 410 / 404 / 503 映射与 401 -> onUnauthorized
      for (const [status, expectedCode] of [
        [410, 'ATTACHMENT_EXPIRED'],
        [404, 'ATTACHMENT_NOT_FOUND'],
        [503, 'ATTACHMENT_UNAVAILABLE']
      ] as const) {
        nextResponseFactory = async () => new Response('plain error', { status })
        await expect(
          filePort.readAttachmentText({
            attachmentId: `att_${status}`,
            roomId: 'r1',
            fileName: 'reply.md',
            contentType: 'text/markdown',
            sessionEpoch: epoch1
          })
        ).rejects.toMatchObject({ status, code: expectedCode })
      }

      nextResponseFactory = async () =>
        new Response(JSON.stringify({ requestId: 'req-401', error: { code: 'AUTH_EXPIRED', message: 'expired' } }), {
          status: 401,
          headers: { 'x-request-id': 'req-401' }
        })
      await expect(
        filePort.readAttachmentText({
          attachmentId: 'att_401',
          roomId: 'r1',
          fileName: 'reply.md',
          contentType: 'text/markdown',
          sessionEpoch: epoch1
        })
      ).rejects.toBeInstanceOf(V2HttpError)
      expect(onUnauthorized).toHaveBeenCalledTimes(1)

      // 3) AbortSignal 中断在途请求 -> AbortError
      let capturedSignal: AbortSignal | undefined
      nextResponseFactory = (init) =>
        new Promise<Response>((_resolve, reject) => {
          capturedSignal = init?.signal ?? undefined
          capturedSignal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
        })
      const abortCtrl = new AbortController()
      const abortedPromise = filePort.readAttachmentText({
        attachmentId: 'att_abort',
        roomId: 'r1',
        fileName: 'reply.md',
        contentType: 'text/markdown',
        sessionEpoch: epoch1,
        signal: abortCtrl.signal
      })
      abortCtrl.abort()
      await expect(abortedPromise).rejects.toMatchObject({ name: 'AbortError' })
      expect(capturedSignal?.aborted).toBe(true)

      // 4) sessionEpoch 切换中断在途请求 -> SessionEpochStaleError
      const epochPromise = filePort.readAttachmentText({
        attachmentId: 'att_epoch',
        roomId: 'r1',
        fileName: 'reply.md',
        contentType: 'text/markdown',
        sessionEpoch: epoch1
      })
      sessionEpoch.bump('switch_b')
      await expect(epochPromise).rejects.toBeInstanceOf(SessionEpochStaleError)

      expect(getBlob).not.toHaveBeenCalled()
      expect(putBlob).not.toHaveBeenCalled()
      expect(upsertAttachmentMeta).not.toHaveBeenCalled()
      expect(createObjectURL).not.toHaveBeenCalled()
      registry.dispose()
    })

    it('tauriFilePort.readAttachmentText reuses v2_download_attachment + convertFileSrc fetch without any new Rust command, and guards cancel/410/sessionEpoch', async () => {
      const invoke = vi.fn()
      const bridge: NativeBridge = {
        invoke: invoke as NativeBridge['invoke'],
        listen: vi.fn(async () => () => {})
      }
      const sessionEpoch = new SessionEpochController()
      const epoch1 = sessionEpoch.bump('login_native')
      const storage = createTauriStoragePort({ sessionEpoch, bridge })

      const assetFetchUrls: string[] = []
      const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
        assetFetchUrls.push(String(input))
        return new Response('## Native Full Text\n\n来自本地缓存的完整正文', { status: 200 })
      })

      const filePort = createTauriFilePort({
        apiBaseUrl: 'http://192.168.8.83:8088/api/v2',
        runtime: createPlatformContext('tauri-windows'),
        sessionEpoch,
        storage,
        bridge,
        fetchImpl: fetchImpl as unknown as typeof fetch
      })

      // 1) 成功复用 v2_download_attachment + convertFileSrc -> 读取 UTF-8 全文
      invoke.mockResolvedValueOnce({
        status: 200,
        requestId: 'req-dl-1',
        localPath: 'C:\\Users\\alice\\HuLa\\attachments\\att_native_md.md',
        relPath: 'attachments/att_native_md.md',
        byteSize: 64,
        errorBody: null
      })

      const text = await filePort.readAttachmentText({
        attachmentId: 'att_native_md',
        roomId: 'r1',
        fileName: 'reply.md',
        contentType: 'text/markdown',
        sessionEpoch: epoch1
      })
      expect(text).toBe('## Native Full Text\n\n来自本地缓存的完整正文')
      expect(invoke).toHaveBeenCalledTimes(1)
      expect(invoke).toHaveBeenCalledWith(
        'v2_download_attachment',
        expect.objectContaining({
          input: expect.objectContaining({
            url: 'http://192.168.8.83:8088/api/v2/attachments/att_native_md/content',
            attachmentId: 'att_native_md',
            roomId: 'r1',
            fileName: 'reply.md',
            contentType: 'text/markdown',
            sessionEpoch: epoch1
          })
        })
      )
      expect(convertFileSrcSpy).toHaveBeenCalledWith('C:\\Users\\alice\\HuLa\\attachments\\att_native_md.md')
      expect(assetFetchUrls).toEqual([
        `asset://localhost/${encodeURIComponent('C:\\Users\\alice\\HuLa\\attachments\\att_native_md.md')}`
      ])

      // 2) 410 错误透传为 ATTACHMENT_EXPIRED
      invoke.mockResolvedValueOnce({
        status: 410,
        requestId: 'req-dl-410',
        localPath: null,
        relPath: null,
        byteSize: 0,
        errorBody: JSON.stringify({
          requestId: 'req-dl-410',
          error: { code: 'ATTACHMENT_EXPIRED', message: 'expired' }
        })
      })
      await expect(
        filePort.readAttachmentText({
          attachmentId: 'att_native_410',
          roomId: 'r1',
          fileName: 'reply.md',
          contentType: 'text/markdown',
          sessionEpoch: epoch1
        })
      ).rejects.toMatchObject({ status: 410, code: 'ATTACHMENT_EXPIRED' })

      // 3) AbortSignal 触发既有 v2_cancel_transfer（无新增 Rust 命令）
      const ctrl = new AbortController()
      let rejectDl!: (err: Error) => void
      invoke.mockImplementation((cmd: string) => {
        if (cmd === 'v2_download_attachment') {
          return new Promise((_res, rej) => {
            rejectDl = rej
          })
        }
        if (cmd === 'v2_cancel_transfer') {
          rejectDl?.(new Error('TRANSFER_CANCELLED'))
          return Promise.resolve(true)
        }
        return Promise.resolve(null)
      })
      const pending = filePort.readAttachmentText({
        attachmentId: 'att_native_cancel',
        roomId: 'r1',
        fileName: 'reply.md',
        contentType: 'text/markdown',
        sessionEpoch: epoch1,
        signal: ctrl.signal
      })
      ctrl.abort()
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
      expect(invoke.mock.calls.every(([cmd]) => cmd === 'v2_download_attachment' || cmd === 'v2_cancel_transfer')).toBe(
        true
      )

      // 4) 过期 sessionEpoch 拒绝为 SessionEpochStaleError
      sessionEpoch.bump('switch_native')
      await expect(
        filePort.readAttachmentText({
          attachmentId: 'att_stale',
          roomId: 'r1',
          fileName: 'reply.md',
          contentType: 'text/markdown',
          sessionEpoch: epoch1
        })
      ).rejects.toBeInstanceOf(SessionEpochStaleError)
    })
  })

  // =========================================================================
  // Group 2 — V2MessageBody / V2ChatPane / markdown.ts / formatMessagePreviewText
  // =========================================================================
  describe('Group 2: V2MessageBody, V2ChatPane, markdown.ts & formatMessagePreviewText', () => {
    it('renderSafeBotMarkdown keeps 256 KiB default inline cap while allowing explicit 2 MiB maxBytes with XSS defenses intact', () => {
      expect(BOT_MAX_INLINE_TEXT_BYTES).toBe(262_144)
      expect(BOT_FULL_TEXT_EXPAND_MAX_BYTES).toBe(2 * 1024 * 1024)

      const tailMarker = 'TAIL_MARKER_BEYOND_256K'
      const bodyOver256k = `${'a'.repeat(300_000)}\n\n**${tailMarker}**\n<script>alert(1)</script>[bad](javascript:alert(1))`

      // 默认内联渲染仍在 256 KiB 处截断
      const inlineHtml = renderSafeBotMarkdown(bodyOver256k)
      expect(inlineHtml).not.toContain(tailMarker)

      // 展开 FULL_TEXT 显式传入 2 MiB 上限：完整渲染且 XSS 净化规则保持生效
      const expandedHtml = renderSafeBotMarkdown(bodyOver256k, BOT_FULL_TEXT_EXPAND_MAX_BYTES)
      expect(expandedHtml).toContain(`<strong>${tailMarker}</strong>`)
      expect(expandedHtml).not.toContain('<script')
      expect(expandedHtml).not.toContain('javascript:')
    })

    it('formatMessagePreviewText removes [文件×1] prefix for FULL_TEXT MIXED messages while leaving regular previews untouched', () => {
      // 1) MIXED + role=FULL_TEXT + 预览正文 -> 直接返回预览正文（无 [文件×1] 前缀）
      expect(
        formatMessagePreviewText('MIXED', {
          text: '  这是一段超过阈值的回复预览摘要…  ',
          attachments: [
            {
              kind: 'FILE',
              attachmentId: 'att_ft_1',
              fileName: 'reply.md',
              contentType: 'text/markdown',
              byteSize: 12_345,
              role: FULL_TEXT_ATTACHMENT_ROLE
            }
          ]
        })
      ).toBe('这是一段超过阈值的回复预览摘要…')

      // 2) MIXED + role=FULL_TEXT + 空预览 -> 回退 [全文附件]
      expect(
        formatMessagePreviewText('MIXED', {
          text: '   ',
          attachments: [
            {
              kind: 'FILE',
              attachmentId: 'att_ft_2',
              fileName: 'full-reply.md',
              contentType: 'text/markdown',
              byteSize: 12_345,
              role: FULL_TEXT_ATTACHMENT_ROLE
            }
          ]
        })
      ).toBe('[全文附件] full-reply.md')

      expect(
        formatMessagePreviewText('MIXED', {
          attachments: [
            {
              kind: 'FILE',
              attachmentId: 'att_ft_3',
              fileName: '',
              contentType: 'text/markdown',
              byteSize: 12_345,
              role: FULL_TEXT_ATTACHMENT_ROLE
            }
          ]
        })
      ).toBe('[全文附件]')

      // 2b) 空预览 FULL_TEXT 以 kind='FILE' + 顶层 body.role='FULL_TEXT' 抵达 -> 同等回退 [全文附件]（无 [文件] 前缀）
      expect(
        formatMessagePreviewText('FILE', {
          attachmentId: 'att_ft_file_1',
          fileName: 'reply-empty-preview.md',
          contentType: 'text/markdown',
          byteSize: 12_345,
          role: FULL_TEXT_ATTACHMENT_ROLE
        })
      ).toBe('[全文附件] reply-empty-preview.md')

      expect(
        formatMessagePreviewText('FILE', {
          attachmentId: 'att_ft_file_2',
          fileName: '',
          contentType: 'text/markdown',
          byteSize: 12_345,
          role: FULL_TEXT_ATTACHMENT_ROLE
        })
      ).toBe('[全文附件]')

      // 3) MIXED + role=FULL_TEXT + 普通图片 -> 排除 FULL_TEXT，仅统计普通附件
      expect(
        formatMessagePreviewText('MIXED', {
          text: '带图长回复',
          attachments: [
            {
              kind: 'FILE',
              attachmentId: 'att_ft_4',
              fileName: 'reply.md',
              contentType: 'text/markdown',
              byteSize: 8000,
              role: FULL_TEXT_ATTACHMENT_ROLE
            },
            {
              kind: 'IMAGE',
              attachmentId: 'att_img_1',
              fileName: 'chart.png',
              contentType: 'image/png',
              byteSize: 1024
            }
          ]
        })
      ).toBe('[图片×1] 带图长回复')

      // 4) 常规 TEXT / IMAGE / FILE / MIXED 预览 100% 保持不变
      expect(formatMessagePreviewText('TEXT', { text: '普通文本' })).toBe('普通文本')
      expect(
        formatMessagePreviewText('IMAGE', {
          attachmentId: 'i1',
          fileName: 'a.png',
          contentType: 'image/png',
          byteSize: 100
        })
      ).toBe('[图片] a.png')
      expect(
        formatMessagePreviewText('FILE', {
          attachmentId: 'f1',
          fileName: 'doc.pdf',
          contentType: 'application/pdf',
          byteSize: 200
        })
      ).toBe('[文件] doc.pdf')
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

    it('renders compact FULL_TEXT bar instead of generic file card, expands >256KiB Markdown in-place, collapses/re-expands from room memory, clears on room switch, and surfaces 410 while keeping preview intact', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      bindV2CoreContext(platform)

      const tailMarker = 'FULL_MD_END_BEYOND_256K'
      const fullMd300KiB = `# 完整长文\n\n${'x'.repeat(280_000)}\n\n**${tailMarker}**`

      let resolveText!: (value: string) => void
      const readTextSpy = vi.spyOn(platform.file, 'readAttachmentText').mockImplementation(
        () =>
          new Promise<string>((resolve) => {
            resolveText = resolve
          })
      )

      const roomA = makeRoomView({ roomId: 'room_a' })
      const roomB = makeRoomView({ roomId: 'room_b', displayName: 'Room B' })
      const previewText = '这是前 2 KiB 的预览摘要...'
      const item = makeBotFullTextItem({
        roomId: 'room_a',
        messageId: 'm_ft_expand',
        previewText,
        attachmentId: 'att_ft_expand',
        byteSize: 300_000,
        extraAttachments: [
          {
            kind: 'FILE',
            attachmentId: 'att_regular_pdf',
            fileName: 'appendix.pdf',
            contentType: 'application/pdf',
            byteSize: 2048
          }
        ]
      })

      const wrapper = mount(V2ChatPane, {
        props: {
          room: roomA,
          timeline: [item],
          hasMore: false,
          loadingHistory: false,
          currentUserId: 'usr_alice_01'
        }
      })

      try {
        // FULL_TEXT 渲染为紧凑展开条，不出现在通用文件卡片中；同条消息的普通附件仍保留为文件卡片
        expect(wrapper.find('[data-testid="v2-fulltext-bar-att_ft_expand"]').exists()).toBe(true)
        expect(wrapper.find('[data-testid="v2-msg-file-att_ft_expand"]').exists()).toBe(false)
        expect(wrapper.find('[data-testid="v2-msg-file-att_regular_pdf"]').exists()).toBe(true)
        expect(wrapper.get('[data-testid="v2-msg-bot-markdown-m_ft_expand"]').text()).toContain(previewText)

        // 点击「展开完整回复」-> 进入加载态
        const expandBtn = wrapper.get('[data-testid="v2-fulltext-expand-att_ft_expand"]')
        await expandBtn.trigger('click')
        await flushPromises()
        expect(readTextSpy).toHaveBeenCalledTimes(1)
        expect(wrapper.get('[data-testid="v2-fulltext-expand-att_ft_expand"]').text()).toContain('正在加载完整回复...')
        expect(
          (wrapper.get('[data-testid="v2-fulltext-expand-att_ft_expand"]').element as HTMLButtonElement).disabled
        ).toBe(true)

        // 加载完成 -> 原地替换预览区域为完整 Markdown（>256 KiB 不截断），切换为「收起」+「下载 .md」
        resolveText(fullMd300KiB)
        await flushPromises()

        const mdContainer = wrapper.get('[data-testid="v2-msg-bot-markdown-m_ft_expand"]')
        expect(mdContainer.html()).toContain('<h1>完整长文</h1>')
        expect(mdContainer.html()).toContain(`<strong>${tailMarker}</strong>`)
        expect(wrapper.find('[data-testid="v2-fulltext-collapse-att_ft_expand"]').exists()).toBe(true)
        expect(wrapper.find('[data-testid="v2-fulltext-download-att_ft_expand"]').exists()).toBe(true)

        // 点击「收起」-> 恢复预览文本
        await wrapper.get('[data-testid="v2-fulltext-collapse-att_ft_expand"]').trigger('click')
        await flushPromises()
        expect(wrapper.get('[data-testid="v2-msg-bot-markdown-m_ft_expand"]').text()).toContain(previewText)
        expect(wrapper.get('[data-testid="v2-msg-bot-markdown-m_ft_expand"]').html()).not.toContain(tailMarker)

        // 同房间再次展开 -> 复用房间内存，0 次重复网络请求
        await wrapper.get('[data-testid="v2-fulltext-expand-att_ft_expand"]').trigger('click')
        await flushPromises()
        expect(readTextSpy).toHaveBeenCalledTimes(1)
        expect(wrapper.get('[data-testid="v2-msg-bot-markdown-m_ft_expand"]').html()).toContain(tailMarker)

        // 切房 A -> B -> A：房间内存清空，切回后回到收起预览态
        await wrapper.setProps({ room: roomB, timeline: [] })
        await flushPromises()
        await wrapper.setProps({ room: roomA, timeline: [item] })
        await flushPromises()
        expect(wrapper.find('[data-testid="v2-fulltext-expand-att_ft_expand"]').exists()).toBe(true)
        expect(wrapper.get('[data-testid="v2-msg-bot-markdown-m_ft_expand"]').text()).toContain(previewText)
        expect(wrapper.get('[data-testid="v2-msg-bot-markdown-m_ft_expand"]').html()).not.toContain(tailMarker)

        // 410 ATTACHMENT_EXPIRED：内联展示过期错误并保持预览文本完整
        readTextSpy.mockRejectedValueOnce(new V2HttpError(410, 'ATTACHMENT_EXPIRED', 'expired', 'req-410'))
        await wrapper.get('[data-testid="v2-fulltext-expand-att_ft_expand"]').trigger('click')
        await flushPromises()
        expect(readTextSpy).toHaveBeenCalledTimes(2)
        expect(wrapper.get('[data-testid="v2-fulltext-error-att_ft_expand"]').text()).toContain('已过期')
        expect(wrapper.get('[data-testid="v2-msg-bot-markdown-m_ft_expand"]').text()).toContain(previewText)
      } finally {
        wrapper.unmount()
      }
    })

    it('intercepts byteSize > 2 MiB before fetch (0 readAttachmentText calls), shows exact guidance text, and keeps download-file working', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      bindV2CoreContext(platform)

      const readTextSpy = vi.spyOn(platform.file, 'readAttachmentText')
      const openOrSaveSpy = vi.spyOn(platform.file, 'openOrSaveAttachment').mockResolvedValue(undefined)

      const oversizedItem = makeBotFullTextItem({
        messageId: 'm_ft_big',
        previewText: '超大回复预览...',
        attachmentId: 'att_ft_big',
        byteSize: BOT_FULL_TEXT_EXPAND_MAX_BYTES + 1
      })

      // 1) 在 V2ChatPane 集成下验证：零 readAttachmentText、精准文案、点击下载走 openOrSaveAttachment
      const paneWrapper = mount(V2ChatPane, {
        props: {
          room: makeRoomView(),
          timeline: [oversizedItem],
          hasMore: false,
          loadingHistory: false,
          currentUserId: 'usr_alice_01'
        }
      })

      try {
        expect(paneWrapper.find('[data-testid="v2-fulltext-expand-att_ft_big"]').exists()).toBe(false)
        expect(paneWrapper.get('[data-testid="v2-fulltext-oversized-att_ft_big"]').text().trim()).toBe(
          '正文超过 2 MiB，请下载 .md 查看'
        )
        await paneWrapper.get('[data-testid="v2-fulltext-download-att_ft_big"]').trigger('click')
        await flushPromises()
        expect(readTextSpy).not.toHaveBeenCalled()
        expect(openOrSaveSpy).toHaveBeenCalledTimes(1)
        expect(openOrSaveSpy).toHaveBeenCalledWith('att_ft_big', expect.any(Number), expect.any(AbortSignal))
      } finally {
        paneWrapper.unmount()
      }

      // 2) 直接挂载 V2MessageBody 验证 download-file 事件发射
      const bodyWrapper = mount(V2MessageBody, {
        props: {
          item: oversizedItem,
          isBot: true,
          attachmentPreviewById: {},
          attachmentErrorById: {},
          loadingAttachments: {}
        }
      })
      try {
        await bodyWrapper.get('[data-testid="v2-fulltext-download-att_ft_big"]').trigger('click')
        const emitted = bodyWrapper.emitted('download-file')
        expect(emitted).toHaveLength(1)
        expect(emitted?.[0]?.[0]).toMatchObject({
          attachmentId: 'att_ft_big',
          role: FULL_TEXT_ATTACHMENT_ROLE
        })
      } finally {
        bodyWrapper.unmount()
      }
    })

    it('WYSIWYG copy synchronously copies preview when collapsed (0 readAttachmentText calls) and copies full .md when expanded', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      bindV2CoreContext(platform)

      const previewText = '折叠态 2 KiB 预览文本'
      const fullMdText = '# 完整回复\n\n这是展开后的完整 Markdown 正文，包含所有细节。'
      const readTextSpy = vi.spyOn(platform.file, 'readAttachmentText').mockResolvedValue(fullMdText)

      const writeTextSpy = vi.fn(async (_text: string) => {})
      const origClipboard = navigator.clipboard
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: writeTextSpy }
      })

      const item = makeBotFullTextItem({
        messageId: 'm_ft_copy',
        previewText,
        attachmentId: 'att_ft_copy',
        byteSize: 8192
      })

      const wrapper = mount(V2ChatPane, {
        props: {
          room: makeRoomView(),
          timeline: [item],
          hasMore: false,
          loadingHistory: false,
          currentUserId: 'usr_alice_01'
        }
      })

      try {
        // 1) 收起态点击「复制全文」-> 同步复制预览文本，0 次 readAttachmentText
        await wrapper.get('[data-testid="v2-ai-copy-m_ft_copy"]').trigger('click')
        await flushPromises()
        expect(readTextSpy).not.toHaveBeenCalled()
        expect(writeTextSpy).toHaveBeenCalledTimes(1)
        expect(writeTextSpy).toHaveBeenLastCalledWith(previewText)

        // 2) 展开后点击「复制全文」-> 同步复制完整 .md 正文，不触发额外网络请求
        await wrapper.get('[data-testid="v2-fulltext-expand-att_ft_copy"]').trigger('click')
        await flushPromises()
        expect(readTextSpy).toHaveBeenCalledTimes(1)

        await wrapper.get('[data-testid="v2-ai-copy-m_ft_copy"]').trigger('click')
        await flushPromises()
        expect(readTextSpy).toHaveBeenCalledTimes(1)
        expect(writeTextSpy).toHaveBeenCalledTimes(2)
        expect(writeTextSpy).toHaveBeenLastCalledWith(fullMdText)

        // 3) 再次收起后点击「复制全文」-> 严格 WYSIWYG 回到复制预览文本
        await wrapper.get('[data-testid="v2-fulltext-collapse-att_ft_copy"]').trigger('click')
        await flushPromises()
        await wrapper.get('[data-testid="v2-ai-copy-m_ft_copy"]').trigger('click')
        await flushPromises()
        expect(readTextSpy).toHaveBeenCalledTimes(1)
        expect(writeTextSpy).toHaveBeenCalledTimes(3)
        expect(writeTextSpy).toHaveBeenLastCalledWith(previewText)
      } finally {
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: origClipboard
        })
        wrapper.unmount()
      }
    })

    it('handles empty-preview FULL_TEXT delivered as kind=FILE with top-level body.role=FULL_TEXT identically (compact bar, no copy button when collapsed, in-place expand + sync copy when expanded)', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      bindV2CoreContext(platform)

      const fullMdText = '# 空预览全文附件\n\n展开后可直接同步复制。'
      const readTextSpy = vi.spyOn(platform.file, 'readAttachmentText').mockResolvedValue(fullMdText)
      const writeTextSpy = vi.fn(async (_text: string) => {})
      const origClipboard = navigator.clipboard
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: writeTextSpy }
      })

      const fileFullTextBody = {
        attachmentId: 'att_ft_file_only',
        fileName: 'reply-only.md',
        contentType: 'text/markdown',
        byteSize: 4096,
        role: FULL_TEXT_ATTACHMENT_ROLE
      }
      const fileFullTextItem: V2TimelineItem = {
        key: 'msg:m_bot_ft_file',
        roomId: 'room_bot_625',
        messageId: 'm_bot_ft_file',
        clientMessageId: null,
        seq: '11',
        senderId: 'bot_625',
        senderType: 'BOT',
        kind: 'FILE',
        body: fileFullTextBody,
        text: formatMessagePreviewText('FILE', fileFullTextBody),
        mentions: [],
        inReplyTo: null,
        committedAt: '2026-12-26T10:05:00.000Z',
        createdAtMs: 1_798_279_500_000,
        isSelf: false,
        status: 'SENT',
        errorCode: null
      }

      const wrapper = mount(V2ChatPane, {
        props: {
          room: makeRoomView(),
          timeline: [fileFullTextItem],
          hasMore: false,
          loadingHistory: false,
          currentUserId: 'usr_alice_01'
        }
      })

      try {
        // 渲染紧凑 FULL_TEXT 条而非通用文件卡片，收起态空预览无复制按钮且 0 次 readAttachmentText
        expect(wrapper.find('[data-testid="v2-fulltext-bar-att_ft_file_only"]').exists()).toBe(true)
        expect(wrapper.find('[data-testid="v2-msg-file-att_ft_file_only"]').exists()).toBe(false)
        expect(wrapper.find('[data-testid="v2-ai-copy-m_bot_ft_file"]').exists()).toBe(false)
        expect(readTextSpy).not.toHaveBeenCalled()

        // 点击展开 -> 原地渲染完整 Markdown 并出现复制按钮，点击同步复制完整 .md 正文
        await wrapper.get('[data-testid="v2-fulltext-expand-att_ft_file_only"]').trigger('click')
        await flushPromises()
        expect(readTextSpy).toHaveBeenCalledTimes(1)
        expect(wrapper.get('[data-testid="v2-msg-bot-markdown-m_bot_ft_file"]').html()).toContain(
          '<h1>空预览全文附件</h1>'
        )
        await wrapper.get('[data-testid="v2-ai-copy-m_bot_ft_file"]').trigger('click')
        await flushPromises()
        expect(readTextSpy).toHaveBeenCalledTimes(1)
        expect(writeTextSpy).toHaveBeenCalledWith(fullMdText)
      } finally {
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: origClipboard
        })
        wrapper.unmount()
      }
    })
  })
})
