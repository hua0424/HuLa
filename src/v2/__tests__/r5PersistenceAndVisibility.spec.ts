import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import V2ChatPane from '@/v2/components/V2ChatPane.vue'
import { resetV2CoreContextForTest } from '@/v2/core/context'
import { MASKED_QUOTED_MESSAGE_PLACEHOLDER, resolveQuotedMessagePreview } from '@/v2/core/seq'
import { useV2ChatStore } from '@/v2/core/stores/chat'
import { useV2ContactsStore } from '@/v2/core/stores/contacts'
import { useV2SessionStore } from '@/v2/core/stores/session'
import type { ContactItemDto, RoomSummaryDto, ServerMessageDto, V2TimelineItem } from '@/v2/core/types'
import { V2HttpError } from '@/v2/platform/contracts/http'
import { createMockPlatform } from '@/v2/platform/mock/mockPlatform'

function makeDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeContact(userId: string, username: string, remark: string | null = null): ContactItemDto {
  return {
    user: {
      id: userId,
      username,
      displayName: username.toUpperCase(),
      avatarUrl: null,
      accountType: 'HUMAN'
    },
    remark
  }
}

function makeMessage(
  roomId: string,
  seq: number,
  senderId: string,
  text: string,
  overrides: Partial<ServerMessageDto> = {}
): ServerMessageDto {
  return {
    messageId: `m_${roomId}_seq${seq}`,
    seq: String(seq),
    senderId,
    senderType: 'HUMAN',
    kind: 'TEXT',
    body: { text },
    mentions: [],
    inReplyTo: null,
    committedAt: `2026-12-12T10:00:${String(seq % 60).padStart(2, '0')}.000Z`,
    ...overrides
  }
}

function makeRoom(overrides: Partial<RoomSummaryDto> = {}): RoomSummaryDto {
  return {
    roomId: 'r_synth_epoch4',
    roomType: 'GROUP',
    name: 'Synth Epoch Room',
    avatarUrl: null,
    peerUserId: null,
    ownerId: 'usr_owner',
    memberEpoch: '3',
    membershipVersion: '3',
    joinAfterSeq: '0',
    pinned: false,
    muted: false,
    roomLastSeq: '2',
    readSeq: '2',
    visibleUnreadCount: 0,
    previewMessage: makeMessage('r_synth_epoch4', 2, 'u_synth_other', 'SYNTH-PRE-REJOIN-SEQ2-CONTENT', {
      messageId: 'm_synth_seq2'
    }),
    updatedAt: '2026-12-12T10:00:02.000Z',
    remark: null,
    ...overrides
  }
}

describe('v2 R5 persistence & visibility regressions (P1-1 contacts + P1-2 room eviction / memberEpoch / joinAfterSeq)', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetV2CoreContextForTest()
  })

  async function loginAlice() {
    const platform = createMockPlatform({ runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    sessionStore.bindPlatform(platform)
    platform.controls.setHttpHandler(async (req) => {
      if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/blocks') return { items: [] }
      return {}
    })
    await sessionStore.login({ username: 'alice', password: 'password123' })
    await flushPromises()
    return {
      platform,
      sessionStore,
      chatStore: useV2ChatStore(),
      contactsStore: useV2ContactsStore()
    }
  }

  it('P1-1: deleteContact persists deletion across reopen (both GET /contacts 200 [] and 503 failure)', async () => {
    const { platform, contactsStore } = await loginAlice()
    const bob = makeContact('usr_bob_02', 'bob', 'Bob Remark')
    let serverContacts: ContactItemDto[] = [bob]
    let contactsShouldFail503 = false

    platform.controls.setHttpHandler(async (req) => {
      if (req.method === 'GET' && req.path === '/api/v2/contacts') {
        if (contactsShouldFail503) {
          throw new V2HttpError(503, 'SERVICE_UNAVAILABLE', 'contacts unavailable', 'req-503')
        }
        return { items: serverContacts, nextCursor: null }
      }
      if (req.method === 'DELETE' && req.path === '/api/v2/contacts/usr_bob_02') {
        serverContacts = []
        return undefined
      }
      return {}
    })

    await contactsStore.syncContacts()
    expect(contactsStore.contacts).toHaveLength(1)
    expect(await platform.storage.listContacts(platform.sessionEpoch.current)).toHaveLength(1)

    // 删除好友：立即从 Pinia 和持久化存储移除
    await contactsStore.deleteContact('usr_bob_02')
    expect(contactsStore.contacts).toHaveLength(0)
    expect(await platform.storage.listContacts(platform.sessionEpoch.current)).toHaveLength(0)

    // 模拟重开且 GET /contacts 503 失败：hydration 不得复活已删除联系人
    contactsStore.reset()
    contactsShouldFail503 = true
    await contactsStore.hydrateFromStorage(platform.sessionEpoch.current)
    expect(contactsStore.contacts).toHaveLength(0)
    await expect(contactsStore.syncContacts()).rejects.toBeInstanceOf(V2HttpError)
    expect(contactsStore.contacts).toHaveLength(0)

    // 模拟跨端删除 + 重开 GET /contacts 200 []：replaceContacts 清空残留缓存
    await platform.storage.upsertContacts(
      [
        {
          userId: 'usr_stale_remote',
          username: 'stale',
          displayName: 'Stale',
          avatarUrl: null,
          accountType: 'HUMAN',
          remark: null,
          blocked: false,
          updatedAt: Date.now()
        }
      ],
      platform.sessionEpoch.current
    )
    contactsShouldFail503 = false
    await contactsStore.syncContacts()
    expect(contactsStore.contacts).toHaveLength(0)
    expect(await platform.storage.listContacts(platform.sessionEpoch.current)).toEqual([])
  })

  it('P1-1: guards in-flight syncContacts against concurrent deleteContact, truncated pagination, and 503 failures', async () => {
    const { platform, contactsStore } = await loginAlice()
    const bob = makeContact('usr_bob_02', 'bob', 'Bestie')
    const carol = makeContact('usr_carol_03', 'carol', null)
    const staleSyncDeferred = makeDeferred<{ items: ContactItemDto[]; nextCursor: string | null }>()
    let mode: 'initial' | 'deferred' | 'truncated' | 'error' = 'initial'

    platform.controls.setHttpHandler(async (req) => {
      if (req.method === 'GET' && req.path === '/api/v2/contacts') {
        if (mode === 'initial') return { items: [bob, carol], nextCursor: null }
        if (mode === 'deferred') return await staleSyncDeferred.promise
        if (mode === 'truncated') {
          // 永远返回非空新 cursor 导致达到 20 页上限截断
          const cur = String(req.query?.cursor ?? '0')
          return { items: [carol], nextCursor: `page_${Number(cur.replace('page_', '')) + 1}` }
        }
        throw new V2HttpError(503, 'SERVICE_UNAVAILABLE', 'transient failure', 'req-fail')
      }
      if (req.method === 'DELETE' && req.path === '/api/v2/contacts/usr_bob_02') {
        return undefined
      }
      if (req.method === 'PATCH' && req.path === '/api/v2/contacts/usr_bob_02/remark') {
        return { peerUserId: 'usr_bob_02', remark: 'Late Remark' }
      }
      if (req.method === 'PUT' && req.path === '/api/v2/blocks/usr_bob_02') {
        return { userId: 'usr_bob_02', blocked: true }
      }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
      return {}
    })

    await contactsStore.syncContacts()
    expect(contactsStore.contacts.map((c) => c.user.id)).toEqual(['usr_bob_02', 'usr_carol_03'])

    // 1) 在途 syncContacts 与 deleteContact 竞态：过期快照绝不复活已删除的 bob
    mode = 'deferred'
    const inFlightSync = contactsStore.syncContacts()
    await contactsStore.deleteContact('usr_bob_02')
    staleSyncDeferred.resolve({ items: [bob, carol], nextCursor: null })
    await inFlightSync

    expect(contactsStore.contacts.map((c) => c.user.id)).toEqual(['usr_carol_03'])
    expect((await platform.storage.listContacts(platform.sessionEpoch.current)).map((c) => c.userId)).toEqual([
      'usr_carol_03'
    ])

    // 2) updateRemark / setBlocked 对已不在 contacts.value 的用户绝不重新落库
    await contactsStore.updateRemark('usr_bob_02', 'Late Remark')
    await contactsStore.setBlocked('usr_bob_02', true)
    expect((await platform.storage.listContacts(platform.sessionEpoch.current)).map((c) => c.userId)).toEqual([
      'usr_carol_03'
    ])

    // 3) 分页截断与瞬态 503 绝不清空已持久化的联系人列表
    mode = 'truncated'
    await contactsStore.syncContacts()
    expect(contactsStore.contacts.map((c) => c.user.id)).toEqual(['usr_carol_03'])
    expect((await platform.storage.listContacts(platform.sessionEpoch.current)).map((c) => c.userId)).toEqual([
      'usr_carol_03'
    ])

    mode = 'error'
    await expect(contactsStore.syncContacts()).rejects.toBeInstanceOf(V2HttpError)
    expect(contactsStore.contacts.map((c) => c.user.id)).toEqual(['usr_carol_03'])
    expect((await platform.storage.listContacts(platform.sessionEpoch.current)).map((c) => c.userId)).toEqual([
      'usr_carol_03'
    ])
  })

  it('P1-1: hydrateFromStorage respects valid empty v2_blocked_user_ids="[]" without resurrecting stale contact blocked flag', async () => {
    const { platform, contactsStore } = await loginAlice()
    const epoch = platform.sessionEpoch.current

    await platform.storage.upsertContacts(
      [
        {
          userId: 'usr_stale_blocked',
          username: 'staleblocked',
          displayName: 'Stale Blocked',
          avatarUrl: null,
          accountType: 'HUMAN',
          remark: null,
          blocked: true,
          updatedAt: Date.now()
        }
      ],
      epoch
    )
    // 有效空数组 "[]" 表示当前没有任何屏蔽用户，不得回退到 contact.blocked=true
    await platform.storage.setMeta('v2_blocked_user_ids', '[]', epoch)
    await contactsStore.hydrateFromStorage(epoch)
    expect(contactsStore.blockedUserIds).toEqual([])

    // 元数据缺失或损坏 JSON 时才回退到 contact rows
    await platform.storage.deleteMeta('v2_blocked_user_ids', epoch)
    await contactsStore.hydrateFromStorage(epoch)
    expect(contactsStore.blockedUserIds).toEqual(['usr_stale_blocked'])

    await platform.storage.setMeta('v2_blocked_user_ids', '{bad-json', epoch)
    await contactsStore.hydrateFromStorage(epoch)
    expect(contactsStore.blockedUserIds).toEqual(['usr_stale_blocked'])
  })

  it('P1-2 Case 2A-empty: epoch=3 -> epoch=4 (joinAfterSeq=3) purges all prior-epoch room data, scrubs preview, prevents pre-boundary loadEarlier, and NEVER mis-mutates block state', async () => {
    const { platform, chatStore, contactsStore } = await loginAlice()
    const epoch = platform.sessionEpoch.current
    const roomId = 'r_synth_epoch4'
    const messageRequests: Array<Record<string, unknown>> = []

    let phase: 'epoch3' | 'epoch4_empty' = 'epoch3'
    platform.controls.setHttpHandler(async (req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') {
        if (phase === 'epoch3') {
          return {
            items: [makeRoom({ memberEpoch: '3', joinAfterSeq: '0', roomLastSeq: '2', readSeq: '2' })],
            nextCursor: null
          }
        }
        return {
          items: [
            makeRoom({
              memberEpoch: '4',
              membershipVersion: '4',
              joinAfterSeq: '3',
              roomLastSeq: '3',
              readSeq: '3',
              // 模拟服务端摘要若仍带 pre-rejoin seq=2 预览，客户端也必须过滤清洗
              previewMessage: makeMessage(roomId, 2, 'u_synth_other', 'SYNTH-PRE-REJOIN-SEQ2-CONTENT', {
                messageId: 'm_synth_seq2'
              })
            })
          ],
          nextCursor: null
        }
      }
      if (req.method === 'GET' && req.path === `/api/v2/rooms/${roomId}/messages`) {
        messageRequests.push({ ...(req.query ?? {}) })
        if (phase === 'epoch3') {
          return {
            roomId,
            memberEpoch: '3',
            membershipVersion: '3',
            joinAfterSeq: '0',
            roomLastSeq: '2',
            readSeq: '2',
            messages: [
              makeMessage(roomId, 2, 'u_synth_other', 'SYNTH-PRE-REJOIN-SEQ2-CONTENT', {
                messageId: 'm_synth_seq2'
              })
            ],
            activeRuns: [],
            hasMore: false
          }
        }
        return {
          roomId,
          memberEpoch: '4',
          membershipVersion: '4',
          joinAfterSeq: '3',
          roomLastSeq: '3',
          readSeq: '3',
          messages: [],
          activeRuns: [],
          hasMore: false
        }
      }
      if (req.method === 'GET' && req.path === `/api/v2/rooms/${roomId}/members`) {
        return { roomId, membershipVersion: '4', items: [], nextCursor: null }
      }
      return {}
    })

    // 预设一条无关的真实屏蔽用户，验证可见窗对齐绝不篡改用户已设置的 block state
    contactsStore.blockedUserIds = ['usr_real_blocked']
    await platform.storage.setMeta('v2_blocked_user_ids', JSON.stringify(['usr_real_blocked']), epoch)

    // Epoch 3 落盘：消息、已读、outbox、附件
    await chatStore.syncRooms()
    await chatStore.selectRoom(roomId)
    await platform.storage.putOutboxItem(
      {
        clientMessageId: '11111111-1111-4111-8111-111111111111',
        roomId,
        memberEpoch: '3',
        kind: 'TEXT',
        bodyJson: '{"text":"old-epoch-draft"}',
        mentionsJson: null,
        inReplyTo: null,
        status: 'FAILED',
        errorCode: 'NETWORK_ERROR',
        createdAt: 10
      },
      epoch
    )
    await platform.storage.upsertAttachmentMeta(
      {
        attachmentId: 'att_old_epoch3',
        roomId,
        fileName: 'old.bin',
        contentType: 'application/octet-stream',
        byteSize: 100,
        sha256: null,
        localPathOrKey: 'attachments/old.bin',
        cachedLocally: true,
        expiresAt: null,
        downloadedAt: 10
      },
      epoch
    )
    expect(chatStore.messagesByRoom[roomId]?.map((m) => m.messageId)).toEqual(['m_synth_seq2'])

    // 升级到 Epoch 4 (joinAfterSeq=3) 且 GET /messages 返回 []
    phase = 'epoch4_empty'
    messageRequests.length = 0
    await chatStore.syncRooms()
    await chatStore.loadRoomMessagesPage(roomId, { limit: 50 })

    // 1) 旧代次消息/outbox/附件全部清空，read_positions 推进到 epoch 4，joinAfterSeq="3" 持久化，preview_json 无旧明文
    expect(chatStore.messagesByRoom[roomId] ?? []).toEqual([])
    expect(await platform.storage.listRoomMessages({ roomId, limit: 50 }, epoch)).toEqual([])
    expect(await platform.storage.listOutboxItems(roomId, epoch)).toEqual([])
    expect(await platform.storage.getAttachmentMeta('att_old_epoch3', epoch)).toBeNull()
    expect(await platform.storage.getReadPosition(roomId, epoch)).toEqual({
      roomId,
      readSeq: '3',
      memberEpoch: '4'
    })
    const persistedRooms = await platform.storage.listRooms(epoch)
    expect(persistedRooms).toHaveLength(1)
    expect(persistedRooms[0].memberEpoch).toBe('4')
    expect(persistedRooms[0].joinAfterSeq).toBe('3')
    expect(persistedRooms[0].previewJson ?? '').not.toContain('SYNTH-PRE-REJOIN-SEQ2-CONTENT')
    expect(chatStore.sortedRooms[0].previewText).toBe('')

    // 2) 不得将 u_synth_other 误加入 effectiveBlockedUserIds 或篡改 blockedUserIds / v2_blocked_user_ids
    expect(chatStore.getEffectiveBlockedUserIds(roomId)).toEqual(['usr_real_blocked'])
    expect(contactsStore.blockedUserIds).toEqual(['usr_real_blocked'])
    expect(await platform.storage.getMeta('v2_blocked_user_ids', epoch)).toBe(JSON.stringify(['usr_real_blocked']))

    // 3) 即使手动触发 loadEarlierMessages，绝不发 beforeSeq <= joinAfterSeq (如 beforeSeq=2)
    expect(chatStore.hasMoreByRoom[roomId]).toBe(false)
    messageRequests.length = 0
    const earlier = await chatStore.loadEarlierMessages(roomId)
    expect(earlier.fetched).toBe(0)
    expect(earlier.hasMore).toBe(false)
    expect(messageRequests.every((q) => q.beforeSeq === undefined || Number(q.beforeSeq) > 3)).toBe(true)
  })

  it('P1-2 Case 2A-quote & Case 2B: enforces joinAfterSeq across hydration/UI/inReplyTo quote preview and renders exact MASKED_QUOTED_MESSAGE_PLACEHOLDER without leaking pre-rejoin plaintext', async () => {
    const { platform, chatStore } = await loginAlice()
    const epoch = platform.sessionEpoch.current
    const roomId = 'r_synth_epoch4'
    const seq4Requests: Array<Record<string, unknown>> = []

    // 模拟 Case 2B：本地存储中已经是 epoch=4, joinAfterSeq=3，但混入了 stray seq=2 消息、pre-rejoin previewJson、以及旧 epoch=3 read_positions
    await platform.storage.upsertRooms(
      [
        {
          roomId,
          roomType: 'GROUP',
          name: 'Synth Quote Room',
          avatarUrl: null,
          peerUserId: null,
          ownerId: 'usr_owner',
          memberEpoch: '4',
          membershipVersion: '4',
          joinAfterSeq: '3',
          pinned: false,
          muted: false,
          roomLastSeq: '4',
          serverUnreadCount: 1,
          previewJson: JSON.stringify({
            remark: null,
            previewMessage: makeMessage(roomId, 2, 'u_synth_other', 'SYNTH-PRE-REJOIN-SEQ2-CONTENT', {
              messageId: 'm_synth_seq2'
            })
          }),
          updatedAt: '2026-12-12T10:00:04.000Z'
        }
      ],
      epoch
    )
    await platform.storage.upsertMessages(
      [
        {
          roomId,
          messageId: 'm_synth_seq2',
          seq: '2',
          senderId: 'u_synth_other',
          senderType: 'HUMAN',
          kind: 'TEXT',
          bodyJson: JSON.stringify({ text: 'SYNTH-PRE-REJOIN-SEQ2-CONTENT' }),
          mentionsJson: null,
          inReplyTo: null,
          clientMessageId: null,
          committedAt: '2026-12-12T10:00:02.000Z'
        }
      ],
      epoch
    )
    await platform.storage.upsertReadPosition(roomId, '2', '3', epoch)

    platform.controls.setHttpHandler(async (req) => {
      if (req.method === 'GET' && req.path === `/api/v2/rooms/${roomId}/messages`) {
        seq4Requests.push({ ...(req.query ?? {}) })
        return {
          roomId,
          memberEpoch: '4',
          membershipVersion: '4',
          joinAfterSeq: '3',
          roomLastSeq: '4',
          readSeq: '4',
          messages: [
            makeMessage(roomId, 4, 'u_synth_other', 'Post-rejoin reply to seq2', {
              messageId: 'm_synth_seq4',
              inReplyTo: 'm_synth_seq2'
            })
          ],
          activeRuns: [],
          hasMore: false
        }
      }
      if (req.method === 'GET' && req.path === `/api/v2/rooms/${roomId}/members`) {
        return { roomId, membershipVersion: '4', items: [], nextCursor: null }
      }
      return {}
    })

    // Hydrate：必须自动清理 stray seq=2、清洗 pre-join previewJson、忽略旧 epoch=3 read_positions
    await chatStore.hydrateFromStorage(epoch)
    expect(await platform.storage.listRoomMessages({ roomId, limit: 50 }, epoch)).toEqual([])
    expect(chatStore.readPositionsByRoom[roomId]).toBeUndefined()
    expect((await platform.storage.listRooms(epoch))[0].previewJson).toBeNull()
    expect(chatStore.sortedRooms[0].previewText).toBe('')

    // SelectRoom 加载 seq=4（inReplyTo="m_synth_seq2"）
    await chatStore.selectRoom(roomId)
    expect(chatStore.activeTimeline.map((t) => t.messageId)).toEqual(['m_synth_seq4'])
    expect(chatStore.activeTimeline.map((t) => t.text).join('\n')).not.toContain('SYNTH-PRE-REJOIN-SEQ2-CONTENT')

    // WS 迟到投递一条 seq=2 的消息也必须被 joinAfterSeq=3 拦截丢弃
    await chatStore.handleIncomingMessage(
      {
        roomId,
        memberEpoch: '4',
        message: makeMessage(roomId, 2, 'u_synth_other', 'SYNTH-PRE-REJOIN-SEQ2-CONTENT', {
          messageId: 'm_synth_seq2'
        })
      },
      epoch
    )
    expect(chatStore.activeTimeline.map((t) => t.messageId)).toEqual(['m_synth_seq4'])

    // loadEarlierMessages 在最早可见消息 seq=4 且 joinAfterSeq=3 时不发任何额外历史分页请求
    seq4Requests.length = 0
    const earlierRes = await chatStore.loadEarlierMessages(roomId)
    expect(earlierRes).toEqual({ fetched: 0, hasMore: false })
    expect(seq4Requests).toHaveLength(0)

    // 挂载 V2ChatPane（即使恶意/异常传入包含 stray seq=2 的原始 timeline prop，组件层也二次阻断与遮蔽引用）
    const leakedSeq2Item: V2TimelineItem = {
      key: 'msg:m_synth_seq2',
      roomId,
      messageId: 'm_synth_seq2',
      clientMessageId: null,
      seq: '2',
      senderId: 'u_synth_other',
      senderType: 'HUMAN',
      kind: 'TEXT',
      body: { text: 'SYNTH-PRE-REJOIN-SEQ2-CONTENT' },
      text: 'SYNTH-PRE-REJOIN-SEQ2-CONTENT',
      mentions: [],
      inReplyTo: null,
      committedAt: '2026-12-12T10:00:02.000Z',
      createdAtMs: Date.parse('2026-12-12T10:00:02.000Z'),
      isSelf: false,
      status: 'SENT',
      errorCode: null
    }
    const wrapper = mount(V2ChatPane, {
      props: {
        room: chatStore.activeRoom,
        timeline: [leakedSeq2Item, ...chatStore.activeTimeline],
        hasMore: false,
        loadingHistory: false,
        currentUserId: 'usr_alice_01',
        usersById: {
          u_synth_other: {
            id: 'u_synth_other',
            username: 'synth_other',
            displayName: 'Synth Other Member',
            avatarUrl: null,
            accountType: 'HUMAN'
          }
        }
      }
    })

    // 精确断言：bubble DOM 与 quote DOM 零旧明文泄露，且 quote DOM 精确渲染 MASKED_QUOTED_MESSAGE_PLACEHOLDER
    expect(wrapper.find('[data-testid="v2-msg-bubble-m_synth_seq2"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="v2-msg-bubble-m_synth_seq4"]').exists()).toBe(true)
    const quoteEl = wrapper.find('[data-testid="v2-msg-quote-m_synth_seq4"]')
    expect(quoteEl.exists()).toBe(true)
    expect(quoteEl.text()).toBe(MASKED_QUOTED_MESSAGE_PLACEHOLDER)
    expect(quoteEl.text()).toBe('引用消息不可见或已裁剪')
    expect(wrapper.text()).not.toContain('SYNTH-PRE-REJOIN-SEQ2-CONTENT')

    // 单元测试直接调用 resolveQuotedMessagePreview 也必须按 joinAfterSeq 遮蔽
    const directQuote = resolveQuotedMessagePreview({
      replyToMessageId: 'm_synth_seq2',
      visibleTimelineById: { m_synth_seq2: leakedSeq2Item },
      joinAfterSeq: '3',
      resolveSenderLabel: () => 'Synth Other Member'
    })
    expect(directQuote).toBe(MASKED_QUOTED_MESSAGE_PLACEHOLDER)
    wrapper.unmount()
  })

  it('P1-2: evicts room atomically on 404 ROOM_FORBIDDEN, discards stale in-flight history response, and never evicts on truncated/failed syncRooms', async () => {
    const { platform, chatStore } = await loginAlice()
    const epoch = platform.sessionEpoch.current
    const roomId = 'r_revoke_race'
    const historyDeferred = makeDeferred<unknown>()
    let roomsMode: 'active' | 'truncated' | 'error' | 'empty' = 'active'
    let messagesMode: 'deferred' | 'forbidden' = 'deferred'

    platform.controls.setHttpHandler(async (req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') {
        if (roomsMode === 'active') {
          return {
            items: [makeRoom({ roomId, memberEpoch: '3', joinAfterSeq: '0', roomLastSeq: '2', readSeq: '1' })],
            nextCursor: null
          }
        }
        if (roomsMode === 'truncated') {
          const cur = String(req.query?.cursor ?? '0')
          return { items: [], nextCursor: `rpage_${Number(cur.replace('rpage_', '')) + 1}` }
        }
        if (roomsMode === 'error') {
          throw new V2HttpError(503, 'SERVICE_UNAVAILABLE', 'rooms unavailable', 'req-rooms-503')
        }
        return { items: [], nextCursor: null }
      }
      if (req.method === 'GET' && req.path === `/api/v2/rooms/${roomId}/messages`) {
        if (messagesMode === 'deferred') {
          return await historyDeferred.promise
        }
        throw new V2HttpError(404, 'ROOM_FORBIDDEN', 'no longer a member', 'req-404')
      }
      if (req.method === 'POST' && req.path === `/api/v2/rooms/${roomId}/messages`) {
        throw new V2HttpError(404, 'ROOM_FORBIDDEN', 'no longer a member', 'req-send-404')
      }
      return {}
    })

    await chatStore.syncRooms()
    expect(chatStore.roomsById[roomId]).toBeDefined()

    // 1) 截断分页与 503 失败绝不误删现有房间
    roomsMode = 'truncated'
    await chatStore.syncRooms()
    expect(chatStore.roomsById[roomId]).toBeDefined()
    expect(await platform.storage.listRooms(epoch)).toHaveLength(1)

    roomsMode = 'error'
    await expect(chatStore.syncRooms()).rejects.toBeInstanceOf(V2HttpError)
    expect(chatStore.roomsById[roomId]).toBeDefined()

    // 2) 在途历史请求期间房间被完整权威列表移除 -> 迟到历史响应必须彻底丢弃，不写回 Pinia 或 storage
    const staleHistoryPromise = chatStore.loadRoomMessagesPage(roomId, { limit: 50 })
    roomsMode = 'empty'
    await chatStore.syncRooms()
    expect(chatStore.roomsById[roomId]).toBeUndefined()
    expect(await platform.storage.listRooms(epoch)).toEqual([])

    historyDeferred.resolve({
      roomId,
      memberEpoch: '3',
      membershipVersion: '3',
      joinAfterSeq: '0',
      roomLastSeq: '2',
      readSeq: '1',
      messages: [makeMessage(roomId, 1, 'u_synth_other', 'STALE-IN-FLIGHT-MSG')],
      activeRuns: [],
      hasMore: false
    })
    await staleHistoryPromise
    expect(chatStore.roomsById[roomId]).toBeUndefined()
    expect(chatStore.messagesByRoom[roomId]).toBeUndefined()
    expect(await platform.storage.listRoomMessages({ roomId, limit: 50 }, epoch)).toEqual([])
    expect(await platform.storage.getReadPosition(roomId, epoch)).toBeNull()

    // 3) 404 ROOM_FORBIDDEN 触发原子驱逐（含 sendTextMessage 绝不残留 FAILED outbox）
    roomsMode = 'active'
    await chatStore.syncRooms()
    chatStore.activeRoomId = roomId
    await expect(chatStore.sendTextMessage(roomId, 'hello after kick')).rejects.toBeInstanceOf(V2HttpError)
    expect(chatStore.roomsById[roomId]).toBeUndefined()
    expect(chatStore.activeRoomId).toBeNull()
    expect(await platform.storage.listRooms(epoch)).toEqual([])
    expect(await platform.storage.listOutboxItems(roomId, epoch)).toEqual([])

    // 4) loadRoomMessagesPage 收到 404 ROOM_FORBIDDEN 也立即驱逐
    await chatStore.syncRooms()
    messagesMode = 'forbidden'
    await expect(chatStore.loadRoomMessagesPage(roomId, { limit: 50 })).rejects.toBeInstanceOf(V2HttpError)
    expect(chatStore.roomsById[roomId]).toBeUndefined()
    expect(await platform.storage.listRooms(epoch)).toEqual([])
  })

  it('Preserves T03 same-epoch soft-trim local history and block-hide-only semantics unchanged', async () => {
    const { platform, chatStore, contactsStore } = await loginAlice()
    const epoch = platform.sessionEpoch.current
    const roomId = 'r_t03_preserve'

    // 预置本地已持久化的 seq 1..10（模拟服务端软裁剪仅保留 11..12）
    const localOlder = Array.from({ length: 10 }, (_, idx) => {
      const seq = idx + 1
      return {
        roomId,
        messageId: `m_t03_${seq}`,
        seq: String(seq),
        senderId: 'usr_bob_02',
        senderType: 'HUMAN' as const,
        kind: 'TEXT' as const,
        bodyJson: JSON.stringify({ text: `older-${seq}` }),
        mentionsJson: null,
        inReplyTo: null,
        clientMessageId: null,
        committedAt: `2026-12-12T09:00:${String(seq).padStart(2, '0')}.000Z`
      }
    })
    await platform.storage.upsertMessages(localOlder, epoch)

    platform.controls.setHttpHandler(async (req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') {
        return {
          items: [
            makeRoom({
              roomId,
              roomType: 'DIRECT',
              peerUserId: 'usr_bob_02',
              memberEpoch: '1',
              membershipVersion: '1',
              joinAfterSeq: '0',
              roomLastSeq: '12',
              readSeq: '12',
              previewMessage: makeMessage(roomId, 12, 'usr_bob_02', 'latest-12', { messageId: 'm_t03_12' })
            })
          ],
          nextCursor: null
        }
      }
      if (req.method === 'GET' && req.path === `/api/v2/rooms/${roomId}/messages`) {
        if (req.query?.beforeSeq) {
          return {
            roomId,
            memberEpoch: '1',
            membershipVersion: '1',
            joinAfterSeq: '0',
            roomLastSeq: '12',
            readSeq: '12',
            messages: [],
            activeRuns: [],
            hasMore: false
          }
        }
        return {
          roomId,
          memberEpoch: '1',
          membershipVersion: '1',
          joinAfterSeq: '0',
          roomLastSeq: '12',
          readSeq: '12',
          messages: [
            makeMessage(roomId, 11, 'usr_bob_02', 'latest-11', { messageId: 'm_t03_11' }),
            makeMessage(roomId, 12, 'usr_bob_02', 'latest-12', { messageId: 'm_t03_12' })
          ],
          activeRuns: [],
          hasMore: false
        }
      }
      if (req.method === 'PUT' && req.path === '/api/v2/blocks/usr_bob_02') {
        return { userId: 'usr_bob_02', blocked: (req.body as { blocked: boolean }).blocked }
      }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      return {}
    })

    await chatStore.syncRooms()
    await chatStore.loadRoomMessagesPage(roomId, { limit: 2 })
    // T03：同 memberEpoch 软裁剪，本地 1..10 必须完整保留且可继续翻页
    expect(chatStore.hasMoreByRoom[roomId]).toBe(true)
    const earlier = await chatStore.loadEarlierMessages(roomId, 20)
    expect(earlier.fetched).toBe(8)
    const storedAll = await platform.storage.listRoomMessages({ roomId, limit: 50 }, epoch)
    expect(storedAll.map((m) => m.seq)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12'])

    // Block-hide-only：屏蔽仅在视图隐藏，不删本地历史；解除屏蔽立即恢复
    chatStore.activeRoomId = roomId
    await contactsStore.setBlocked('usr_bob_02', true)
    expect(chatStore.activeTimeline).toHaveLength(0)
    expect((await platform.storage.listRoomMessages({ roomId, limit: 50 }, epoch)).length).toBe(12)

    await contactsStore.setBlocked('usr_bob_02', false)
    expect(chatStore.activeTimeline.length).toBe(12)
  })
})
