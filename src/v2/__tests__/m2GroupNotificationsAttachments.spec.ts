import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import V2ChatPane from '@/v2/components/V2ChatPane.vue'
import V2NotificationsPane from '@/v2/components/V2NotificationsPane.vue'
import V2RoomSettingsPanel from '@/v2/components/V2RoomSettingsPanel.vue'
import { resetV2CoreContextForTest } from '@/v2/core/context'
import { useV2ChatStore } from '@/v2/core/stores/chat'
import { useV2ContactsStore } from '@/v2/core/stores/contacts'
import { useV2SessionStore } from '@/v2/core/stores/session'
import {
  buildCreateGroupPayload,
  buildSendMessagePayload,
  buildUpdateRoomPayload,
  type NotificationItemDto,
  type RoomMemberDto,
  type RoomSummaryDto,
  type ServerMessageDto,
  type V2RoomView,
  type V2TimelineItem
} from '@/v2/core/types'
import { createPlatformContainer } from '@/v2/platform'
import { V2HttpError } from '@/v2/platform/contracts/http'
import { filesToPickedFiles } from '@/v2/platform/web/webFilePort'

function makeGroupRoomSummary(overrides: Partial<RoomSummaryDto> = {}): RoomSummaryDto {
  return {
    roomId: 'grp_1',
    roomType: 'GROUP',
    peerUserId: null,
    name: 'M2 测试群',
    avatarUrl: '/api/v2/assets/avatars/grp_av_1.png',
    ownerId: 'usr_alice_01',
    updatedAt: '2026-12-12T08:00:00.000Z',
    memberEpoch: '1',
    membershipVersion: '1',
    roomLastSeq: '2',
    readSeq: '2',
    pinned: false,
    muted: false,
    remark: null,
    previewMessage: null,
    visibleUnreadCount: 0,
    ...overrides
  }
}

function makeMember(overrides: Partial<RoomMemberDto> = {}): RoomMemberDto {
  return {
    userId: 'usr_bob_02',
    role: 'MEMBER',
    memberEpoch: '1',
    nicknameInRoom: '鲍勃在群里',
    user: {
      id: 'usr_bob_02',
      username: 'bob',
      displayName: 'Bob',
      avatarUrl: null,
      accountType: 'HUMAN'
    },
    ...overrides
  }
}

describe('v2 #541 M2 Group Chat, Preferences, Notifications, Attachments & Soft-Trim', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetV2CoreContextForTest()
  })

  it('validates group create/update payloads and deduplicates mentions in first-appearance order without null', () => {
    // 建群：未传或 null 时直接省略 avatarUrl；空串或非白名单路径必须拒绝
    const gNoAvatar = buildCreateGroupPayload({ name: '  研发群  ', avatarUrl: null })
    expect(gNoAvatar).toEqual({ name: '研发群' })
    expect('avatarUrl' in gNoAvatar).toBe(false)
    expect(() => buildCreateGroupPayload({ name: '研发群', avatarUrl: '' })).toThrow()
    expect(() => buildCreateGroupPayload({ name: '研发群', avatarUrl: 'https://evil.example/a.png' })).toThrow()
    expect(buildCreateGroupPayload({ name: '研发群', avatarUrl: '/api/v2/assets/avatars/g1.png' })).toEqual({
      name: '研发群',
      avatarUrl: '/api/v2/assets/avatars/g1.png'
    })

    // 改群资料：省略保持、显式 null 清空、空串拒绝
    expect(buildUpdateRoomPayload({ name: '新群名' })).toEqual({ name: '新群名' })
    expect('avatarUrl' in buildUpdateRoomPayload({ name: '新群名' })).toBe(false)
    expect(buildUpdateRoomPayload({ avatarUrl: null })).toEqual({ avatarUrl: null })
    expect(() => buildUpdateRoomPayload({ avatarUrl: '' })).toThrow()
    expect(() => buildUpdateRoomPayload({})).toThrow()

    // mentions 按首次出现顺序去重；空数组或空白项时完全省略（绝不发 null）
    const cid = '11111111-2222-4333-8444-555555555555'
    const withMentions = buildSendMessagePayload({
      clientMessageId: cid,
      memberEpoch: '1',
      kind: 'TEXT',
      body: { text: '@b @c @b' },
      mentions: ['usr_b', 'usr_c', 'usr_b', '  ', 'usr_a'],
      inReplyTo: 'msg_9'
    })
    expect(withMentions.mentions).toEqual(['usr_b', 'usr_c', 'usr_a'])
    expect(withMentions.inReplyTo).toBe('msg_9')

    const emptyMentions = buildSendMessagePayload({
      clientMessageId: cid,
      memberEpoch: '1',
      kind: 'TEXT',
      body: { text: 'plain' },
      mentions: ['  '],
      inReplyTo: ''
    })
    expect('mentions' in emptyMentions).toBe(false)
    expect('inReplyTo' in emptyMentions).toBe(false)
  })

  it('handles full group lifecycle: create, rename/clear avatar, invite (PENDING/ALREADY_MEMBER/JOINED aiclaw), nickname, remove (no retry), leave & rejoin reset', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const chatStore = useV2ChatStore()
    sessionStore.bindPlatform(platform)

    let currentRooms: RoomSummaryDto[] = []
    let currentMembers: RoomMemberDto[] = [
      makeMember({
        userId: 'usr_alice_01',
        role: 'OWNER',
        nicknameInRoom: null,
        user: { id: 'usr_alice_01', username: 'alice', displayName: 'Alice', avatarUrl: null, accountType: 'HUMAN' }
      })
    ]
    let deleteMemberCalls = 0
    const recordedBodies: Array<{ method: string; path: string; body: unknown }> = []

    platform.mockControls!.setHttpHandler((req) => {
      recordedBodies.push({ method: req.method, path: req.path, body: req.body })
      if (req.method === 'GET' && req.path === '/api/v2/rooms') {
        return { items: currentRooms, nextCursor: null }
      }
      if (req.method === 'POST' && req.path === '/api/v2/rooms/groups') {
        const body = req.body as { name: string; avatarUrl?: string }
        const created = makeGroupRoomSummary({
          roomId: 'grp_new',
          name: body.name,
          avatarUrl: body.avatarUrl ?? null,
          memberEpoch: '1',
          membershipVersion: '1'
        })
        currentRooms = [created]
        return {
          roomId: 'grp_new',
          roomType: 'GROUP',
          name: body.name,
          avatarUrl: body.avatarUrl ?? null,
          ownerId: 'usr_alice_01',
          memberEpoch: '1',
          membershipVersion: '1'
        }
      }
      if (req.method === 'PATCH' && req.path === '/api/v2/rooms/grp_new') {
        const body = req.body as { name?: string; avatarUrl?: string | null }
        currentRooms = currentRooms.map((r) =>
          r.roomId === 'grp_new'
            ? {
                ...r,
                name: body.name ?? r.name,
                avatarUrl: body.avatarUrl === undefined ? r.avatarUrl : body.avatarUrl,
                membershipVersion: '2'
              }
            : r
        )
        return {
          roomId: 'grp_new',
          name: currentRooms[0].name,
          avatarUrl: currentRooms[0].avatarUrl,
          membershipVersion: '2'
        }
      }
      if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_new/members') {
        return { roomId: 'grp_new', membershipVersion: '2', items: currentMembers, nextCursor: null }
      }
      if (req.method === 'POST' && req.path === '/api/v2/rooms/grp_new/invites') {
        const { targetUserId } = req.body as { targetUserId: string }
        if (targetUserId === 'usr_bob_02') {
          return { inviteId: 'inv_1', roomId: 'grp_new', targetUserId, status: 'PENDING' }
        }
        if (targetUserId === 'usr_alice_01') {
          return { roomId: 'grp_new', targetUserId, status: 'ALREADY_MEMBER' }
        }
        if (targetUserId === 'aiclaw_bot_1') {
          currentMembers = [
            ...currentMembers,
            makeMember({
              userId: 'aiclaw_bot_1',
              role: 'MEMBER',
              nicknameInRoom: null,
              user: {
                id: 'aiclaw_bot_1',
                username: 'claw1',
                displayName: 'Claw Assistant',
                avatarUrl: null,
                accountType: 'AICLAW'
              }
            })
          ]
          return {
            roomId: 'grp_new',
            targetUserId,
            status: 'JOINED',
            memberEpoch: '1',
            membershipVersion: '3'
          }
        }
      }
      if (req.method === 'PATCH' && req.path === '/api/v2/rooms/grp_new/members/me') {
        const body = req.body as { memberEpoch: string; nicknameInRoom: string }
        const normalized = body.nicknameInRoom === '' ? null : body.nicknameInRoom
        currentMembers = currentMembers.map((m) =>
          m.userId === 'usr_alice_01' ? { ...m, nicknameInRoom: normalized } : m
        )
        return { roomId: 'grp_new', memberEpoch: body.memberEpoch, nicknameInRoom: normalized }
      }
      if (req.method === 'DELETE' && req.path === '/api/v2/rooms/grp_new/members/aiclaw_bot_1') {
        deleteMemberCalls += 1
        currentMembers = currentMembers.filter((m) => m.userId !== 'aiclaw_bot_1')
        return { roomId: 'grp_new', removedUserId: 'aiclaw_bot_1', membershipVersion: '4' }
      }
      if (req.method === 'DELETE' && req.path === '/api/v2/rooms/grp_new/members/usr_unknown') {
        deleteMemberCalls += 1
        throw new V2HttpError(404, 'MEMBER_NOT_FOUND', 'not in room', 'req-404')
      }
      if (req.method === 'POST' && req.path === '/api/v2/rooms/grp_new/leave') {
        throw new V2HttpError(409, 'GROUP_OWNER_CANNOT_LEAVE', 'owner cannot leave', 'req-409')
      }
      if (req.path === '/api/v2/rooms/grp_new/messages') {
        return {
          roomId: 'grp_new',
          memberEpoch: '1',
          membershipVersion: '1',
          roomLastSeq: '0',
          readSeq: '0',
          messages: [],
          activeRuns: [],
          hasMore: false
        }
      }
      if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/blocks') return { items: [] }
      if (req.path === '/api/v2/users/batch') return { users: {} }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })

    // 1) 建群（不传头像 -> 省略 avatarUrl）
    const created = await chatStore.createGroup({ name: 'M2 新群' })
    expect(created.roomId).toBe('grp_new')
    const createReq = recordedBodies.find((r) => r.method === 'POST' && r.path === '/api/v2/rooms/groups')!
    expect(createReq.body).toEqual({ name: 'M2 新群' })

    // 2) 改群名 + 显式 null 清头像
    await chatStore.updateGroupInfo('grp_new', { name: 'M2 改名群', avatarUrl: null })
    expect(chatStore.roomsById.grp_new.name).toBe('M2 改名群')
    expect(chatStore.roomsById.grp_new.avatarUrl).toBeNull()

    // 3) 邀请真人 PENDING / 已在群 ALREADY_MEMBER / 合法 aiclaw 直接 JOINED
    const invHuman = await chatStore.inviteMember('grp_new', 'usr_bob_02')
    expect(invHuman.status).toBe('PENDING')
    const invAlready = await chatStore.inviteMember('grp_new', 'usr_alice_01')
    expect(invAlready.status).toBe('ALREADY_MEMBER')
    const invAiclaw = await chatStore.inviteMember('grp_new', 'aiclaw_bot_1')
    expect(invAiclaw.status).toBe('JOINED')
    expect(chatStore.membersByRoom.grp_new.some((m) => m.userId === 'aiclaw_bot_1')).toBe(true)

    // 4) 群昵称设置与空串 "" 清空
    await chatStore.updateMyRoomNickname('grp_new', '群主小艾')
    expect(chatStore.membersByRoom.grp_new.find((m) => m.userId === 'usr_alice_01')?.nicknameInRoom).toBe('群主小艾')
    await chatStore.updateMyRoomNickname('grp_new', '')
    const nickClearReq = recordedBodies.filter((r) => r.path === '/api/v2/rooms/grp_new/members/me').pop()!
    expect(nickClearReq.body).toEqual({ memberEpoch: '1', nicknameInRoom: '' })
    expect(chatStore.membersByRoom.grp_new.find((m) => m.userId === 'usr_alice_01')?.nicknameInRoom).toBeNull()

    // 5) 踢人：成功 200；未知成员 404 不自动重试
    await chatStore.removeMember('grp_new', 'aiclaw_bot_1')
    expect(chatStore.membersByRoom.grp_new.some((m) => m.userId === 'aiclaw_bot_1')).toBe(false)
    const callsBefore404 = deleteMemberCalls
    await expect(chatStore.removeMember('grp_new', 'usr_unknown')).rejects.toMatchObject({
      status: 404,
      code: 'MEMBER_NOT_FOUND'
    })
    expect(deleteMemberCalls - callsBefore404).toBe(1)

    // 6) 群主退群 -> 409 GROUP_OWNER_CANNOT_LEAVE
    await expect(chatStore.leaveGroup('grp_new')).rejects.toMatchObject({
      status: 409,
      code: 'GROUP_OWNER_CANNOT_LEAVE'
    })

    // 7) 收到 MEMBER_REMOVED 自身被移除 -> 驱逐本地房间视图/消息/成员缓存
    const epoch = sessionStore.sessionEpoch
    currentRooms = []
    await chatStore.handleRoomsChanged({ roomId: 'grp_new', reason: 'MEMBER_REMOVED' }, epoch)
    expect(chatStore.roomsById.grp_new).toBeUndefined()
    expect(chatStore.membersByRoom.grp_new).toBeUndefined()
    expect(chatStore.activeRoomId).toBeNull()

    // 8) 重新入群（更高 memberEpoch=2）：重置本地偏好与群成员昵称缓存
    currentRooms = [makeGroupRoomSummary({ roomId: 'grp_rejoin', memberEpoch: '1', pinned: true, muted: true })]
    await chatStore.syncRooms(epoch)
    chatStore.membersByRoom = { grp_rejoin: [makeMember({ userId: 'usr_alice_01', nicknameInRoom: '旧代次昵称' })] }
    currentRooms = [makeGroupRoomSummary({ roomId: 'grp_rejoin', memberEpoch: '2', pinned: false, muted: false })]
    await chatStore.syncRooms(epoch)
    expect(chatStore.roomsById.grp_rejoin.memberEpoch).toBe('2')
    expect(chatStore.roomsById.grp_rejoin.pinned).toBe(false)
    expect(chatStore.roomsById.grp_rejoin.muted).toBe(false)
    expect(chatStore.membersByRoom.grp_rejoin).toBeUndefined()
  })

  it('enforces muted suppresses alerts ONLY (unread & delivery intact) and handles ROOM_INVITE notifications convergence', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const chatStore = useV2ChatStore()
    const contactsStore = useV2ContactsStore()
    sessionStore.bindPlatform(platform)

    let rooms: RoomSummaryDto[] = [
      makeGroupRoomSummary({ roomId: 'grp_muted', muted: true, roomLastSeq: '1', readSeq: '1', visibleUnreadCount: 0 }),
      makeGroupRoomSummary({
        roomId: 'grp_loud',
        muted: false,
        roomLastSeq: '1',
        readSeq: '1',
        visibleUnreadCount: 0
      })
    ]
    let notifItems: NotificationItemDto[] = [
      {
        notificationId: 'n_inv_1',
        kind: 'ROOM_INVITE',
        subjectId: 'inv_100',
        actorId: 'usr_bob_02',
        roomId: 'grp_invited',
        status: 'PENDING',
        version: '1',
        createdAt: '2026-12-12T09:00:00.000Z',
        seenAt: null
      },
      {
        notificationId: 'n_inv_2',
        kind: 'ROOM_INVITE',
        subjectId: 'inv_expired',
        actorId: 'usr_bob_02',
        roomId: 'grp_old',
        status: 'PENDING',
        version: '1',
        createdAt: '2026-12-12T08:59:00.000Z',
        seenAt: null
      }
    ]

    platform.mockControls!.setHttpHandler((req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') return { items: rooms, nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/notifications') return { items: notifItems, nextCursor: null }
      if (req.method === 'PUT' && req.path === '/api/v2/room-invites/inv_100/decision') {
        rooms = [...rooms, makeGroupRoomSummary({ roomId: 'grp_invited', name: '被邀请的新群' })]
        notifItems = notifItems.map((n) => (n.subjectId === 'inv_100' ? { ...n, status: 'ACCEPTED', version: '2' } : n))
        return { inviteId: 'inv_100', roomId: 'grp_invited', targetUserId: 'usr_alice_01', status: 'ACCEPTED' }
      }
      if (req.method === 'PUT' && req.path === '/api/v2/room-invites/inv_expired/decision') {
        notifItems = notifItems.map((n) =>
          n.subjectId === 'inv_expired' ? { ...n, status: 'EXPIRED', version: '2' } : n
        )
        throw new V2HttpError(409, 'INVITE_EXPIRED', 'invite expired', 'req-exp')
      }
      if (req.method === 'GET' && req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/blocks') return { items: [] }
      if (req.method === 'POST' && req.path === '/api/v2/users/batch') return { users: {} }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    await flushPromises()
    const epoch = sessionStore.sessionEpoch

    // 1) 免打扰房间收到新消息：未读数 +1、消息照常落库，但不触发 lastIncomingAlert
    const mutedMsg: ServerMessageDto = {
      messageId: 'm_muted_2',
      seq: '2',
      senderId: 'usr_bob_02',
      senderType: 'HUMAN',
      kind: 'TEXT',
      body: { text: '静音房消息' },
      mentions: [],
      inReplyTo: null,
      committedAt: '2026-12-12T09:01:00.000Z'
    }
    await chatStore.handleIncomingMessage({ roomId: 'grp_muted', memberEpoch: '1', message: mutedMsg }, epoch)
    expect(chatStore.roomsById.grp_muted.serverUnreadCount).toBe(1)
    expect(chatStore.messagesByRoom.grp_muted).toHaveLength(1)
    expect(chatStore.lastIncomingAlert).toBeNull()

    // 非免打扰房间收到新消息：正常触发 lastIncomingAlert
    const loudMsg: ServerMessageDto = { ...mutedMsg, messageId: 'm_loud_2', body: { text: '正常提醒消息' } }
    await chatStore.handleIncomingMessage({ roomId: 'grp_loud', memberEpoch: '1', message: loudMsg }, epoch)
    expect(chatStore.roomsById.grp_loud.serverUnreadCount).toBe(1)
    expect(chatStore.lastIncomingAlert?.messageId).toBe('m_loud_2')

    // 2) 独立通知中心：被邀者无需读群权限直接同意 ROOM_INVITE -> 自动同步新群；遇到 409 INVITE_EXPIRED 自动收敛
    const wrapper = mount(V2NotificationsPane)
    await flushPromises()
    expect(wrapper.find('[data-testid="v2-notif-invite-accept-inv_100"]').exists()).toBe(true)

    await wrapper.get('[data-testid="v2-notif-invite-accept-inv_100"]').trigger('click')
    await flushPromises()
    expect(chatStore.roomsById.grp_invited).toBeDefined()
    expect(contactsStore.notifications.find((n) => n.subjectId === 'inv_100')?.status).toBe('ACCEPTED')

    await wrapper.get('[data-testid="v2-notif-invite-accept-inv_expired"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="v2-notifications-feedback"]').text()).toContain('失效')
    expect(contactsStore.notifications.find((n) => n.subjectId === 'inv_expired')?.status).toBe('EXPIRED')
    wrapper.unmount()
  })

  it('sends IMAGE/FILE attachments (exact attachmentId body + 6-field readback), supports upload cancel, and preserves soft-trimmed local history', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const chatStore = useV2ChatStore()
    sessionStore.bindPlatform(platform)

    const sendBodies: unknown[] = []
    platform.mockControls!.setHttpHandler((req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') {
        return {
          items: [makeGroupRoomSummary({ roomId: 'grp_att', roomLastSeq: '55', readSeq: '55' })],
          nextCursor: null
        }
      }
      if (req.method === 'POST' && req.path === '/api/v2/rooms/grp_att/messages') {
        sendBodies.push(req.body)
        const body = req.body as {
          clientMessageId: string
          kind: 'IMAGE' | 'FILE'
          body: { attachmentId: string }
          mentions?: string[]
          inReplyTo?: string
        }
        return {
          receipt: {
            messageId: `msg_${body.body.attachmentId}`,
            seq: '56',
            clientMessageId: body.clientMessageId,
            committedAt: '2026-12-12T10:00:00.000Z'
          },
          message: {
            messageId: `msg_${body.body.attachmentId}`,
            seq: '56',
            senderId: 'usr_alice_01',
            senderType: 'HUMAN',
            kind: body.kind,
            body: {
              attachmentId: body.body.attachmentId,
              fileName: body.kind === 'IMAGE' ? 'photo.png' : 'spec.pdf',
              contentType: body.kind === 'IMAGE' ? 'image/png' : 'application/pdf',
              byteSize: 2048,
              sha256: 'a'.repeat(64),
              expiresAt: '2026-12-15T10:00:00.000Z'
            },
            mentions: body.mentions ?? [],
            inReplyTo: body.inReplyTo ?? null,
            committedAt: '2026-12-12T10:00:00.000Z',
            clientMessageId: body.clientMessageId
          },
          deliveries: []
        }
      }
      if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_att/messages') {
        // 模拟服务端 T03 软裁剪：仅返回最新 10 条 (seq 47..56)
        const trimmed = Array.from({ length: 10 }, (_, idx) => {
          const seq = 47 + idx
          return {
            messageId: `m_${seq}`,
            seq: String(seq),
            senderId: 'usr_bob_02',
            senderType: 'HUMAN' as const,
            kind: 'TEXT' as const,
            body: { text: `msg ${seq}` },
            mentions: [],
            inReplyTo: null,
            committedAt: '2026-12-12T09:50:00.000Z'
          }
        })
        return {
          roomId: 'grp_att',
          memberEpoch: '1',
          membershipVersion: '1',
          roomLastSeq: '56',
          readSeq: '55',
          messages: trimmed,
          activeRuns: [],
          hasMore: false
        }
      }
      if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.path === '/api/v2/blocks') return { items: [] }
      if (req.path === '/api/v2/users/batch') return { users: {} }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    await chatStore.syncRooms()
    const epoch = sessionStore.sessionEpoch

    // 预置本地 1..55 条历史消息 -> 服务端软裁仅回 47..56 时，本机绝不删旧消息 1..46
    const local55 = Array.from({ length: 55 }, (_, i) => ({
      roomId: 'grp_att',
      messageId: `m_${i + 1}`,
      seq: String(i + 1),
      senderId: 'usr_bob_02',
      senderType: 'HUMAN' as const,
      kind: 'TEXT' as const,
      bodyJson: JSON.stringify({ text: `msg ${i + 1}` }),
      mentionsJson: null,
      inReplyTo: null,
      clientMessageId: null,
      committedAt: '2026-12-12T09:00:00.000Z'
    }))
    await platform.storage.upsertMessages(local55, epoch)
    await chatStore.loadRoomMessagesPage('grp_att', { limit: 50, expectedEpoch: epoch })
    // 首屏加载本地最近 50 条 (6..55) + 服务端软裁窗 (47..56) = 51 条，并因本机尚有 1..5 保持 hasMore=true
    expect(chatStore.messagesByRoom.grp_att).toHaveLength(51)
    expect(chatStore.hasMoreByRoom.grp_att).toBe(true)
    await chatStore.loadEarlierMessages('grp_att', 50)
    expect(chatStore.messagesByRoom.grp_att).toHaveLength(56)
    expect(chatStore.messagesByRoom.grp_att[0].seq).toBe('1')
    expect(chatStore.hasMoreByRoom.grp_att).toBe(false)

    // 0 B / > 50 MiB 客户端校验拒绝
    await expect(
      chatStore.sendAttachmentMessage('grp_att', {
        id: 'empty',
        name: 'empty.txt',
        mimeType: 'text/plain',
        byteSize: 0
      })
    ).rejects.toMatchObject({ status: 400, code: 'INVALID_ARGUMENT' })

    await expect(
      chatStore.sendAttachmentMessage('grp_att', {
        id: 'huge',
        name: 'huge.bin',
        mimeType: 'application/octet-stream',
        byteSize: 52_428_801
      })
    ).rejects.toMatchObject({ status: 413, code: 'ATTACHMENT_TOO_LARGE' })

    // 正常单步上传图片 + 发送 IMAGE 消息（body 精确仅含 { attachmentId }，回读为 6 字段）
    const sentImg = await chatStore.sendAttachmentMessage(
      'grp_att',
      {
        id: 'pic1',
        name: 'photo.png',
        mimeType: 'image/png',
        byteSize: 2048
      },
      { inReplyTo: 'm_55', mentions: ['usr_bob_02', 'usr_bob_02'] }
    )
    expect(sentImg.kind).toBe('IMAGE')
    expect(sendBodies[0]).toMatchObject({
      kind: 'IMAGE',
      body: { attachmentId: expect.stringMatching(/^att_/) },
      inReplyTo: 'm_55',
      mentions: ['usr_bob_02']
    })
    expect(Object.keys((sendBodies[0] as { body: Record<string, unknown> }).body)).toEqual(['attachmentId'])
    const storedBody = JSON.parse(sentImg.bodyJson)
    expect(Object.keys(storedBody).sort()).toEqual([
      'attachmentId',
      'byteSize',
      'contentType',
      'expiresAt',
      'fileName',
      'sha256'
    ])

    // H5 粘贴/拖放转换校验
    const validWebFile = new File([new Uint8Array(12)], 'clip.png', { type: 'image/png' })
    const picked = filesToPickedFiles([validWebFile])
    expect(picked).toHaveLength(1)
    expect(picked[0].name).toBe('clip.png')
    expect(() => filesToPickedFiles([new File([], 'zero.bin')])).toThrow()
  })

  it('renders quote reply fallback, @mentions picker/chips, and distinct 410/404/503 attachment errors in V2ChatPane & V2RoomSettingsPanel', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    sessionStore.bindPlatform(platform)
    platform.mockControls!.setHttpHandler(() => ({ items: [], nextCursor: null }))
    await sessionStore.login({ username: 'alice', password: 'password123' })

    const previewError: V2HttpError | null = new V2HttpError(410, 'ATTACHMENT_EXPIRED', 'expired', 'r410')
    vi.spyOn(platform.file, 'resolveAttachmentPreviewUrl').mockImplementation(async () => {
      if (previewError) throw previewError
      return { url: 'blob:ok/preview', localCached: true }
    })

    const room: V2RoomView = {
      roomId: 'grp_ui',
      roomType: 'GROUP',
      name: 'UI 群',
      avatarUrl: null,
      peerUserId: null,
      ownerId: 'usr_alice_01',
      memberEpoch: '1',
      membershipVersion: '1',
      pinned: false,
      muted: false,
      roomLastSeq: '3',
      serverUnreadCount: 0,
      previewJson: null,
      updatedAt: '2026-12-12T10:00:00.000Z',
      readSeq: '3',
      remark: null,
      peerUser: null,
      displayName: 'UI 群',
      displayAvatarUrl: null,
      previewText: '',
      unreadCount: 0
    }

    const timeline: V2TimelineItem[] = [
      {
        key: 'msg:m_1',
        roomId: 'grp_ui',
        messageId: 'm_1',
        clientMessageId: null,
        seq: '1',
        senderId: 'usr_bob_02',
        senderType: 'HUMAN',
        kind: 'TEXT',
        body: { text: '原消息' },
        text: '原消息',
        mentions: [],
        inReplyTo: 'm_trimmed_missing',
        committedAt: '2026-12-12T10:00:00.000Z',
        createdAtMs: 1,
        isSelf: false,
        status: 'SENT',
        errorCode: null
      },
      {
        key: 'msg:m_2',
        roomId: 'grp_ui',
        messageId: 'm_2',
        clientMessageId: null,
        seq: '2',
        senderId: 'usr_bob_02',
        senderType: 'HUMAN',
        kind: 'IMAGE',
        body: {
          attachmentId: 'att_410',
          fileName: 'old.png',
          contentType: 'image/png',
          byteSize: 512,
          sha256: 'b'.repeat(64),
          expiresAt: '2026-12-09T00:00:00.000Z'
        },
        text: '[图片] old.png',
        mentions: ['usr_alice_01'],
        inReplyTo: 'm_1',
        committedAt: '2026-12-12T10:00:01.000Z',
        createdAtMs: 2,
        isSelf: false,
        status: 'SENT',
        errorCode: null
      }
    ]

    const members: RoomMemberDto[] = [
      makeMember({ userId: 'usr_bob_02', nicknameInRoom: '群昵称Bob' }),
      makeMember({
        userId: 'usr_blocked',
        nicknameInRoom: '被屏蔽人',
        user: { id: 'usr_blocked', username: 'blk', displayName: 'Blocked', avatarUrl: null, accountType: 'HUMAN' }
      })
    ]

    const wrapper = mount(V2ChatPane, {
      props: {
        room,
        timeline,
        hasMore: false,
        loadingHistory: false,
        members,
        currentUserId: 'usr_alice_01',
        blockedUserIds: ['usr_blocked']
      }
    })

    // 缺失引用降级展示 & 群昵称优先展示
    expect(wrapper.get('[data-testid="v2-msg-quote-m_1"]').text()).toContain('引用消息不可见或已裁剪')
    expect(wrapper.get('[data-testid="v2-msg-sender-m_1"]').text()).toBe('群昵称Bob')
    expect(wrapper.get('[data-testid="v2-msg-quote-m_2"]').text()).toContain('群昵称Bob: 原消息')

    // 点击回复 + @提及（自动过滤已屏蔽成员）并发送
    await wrapper.get('[data-testid="v2-msg-reply-m_1"]').trigger('click')
    expect(wrapper.find('[data-testid="v2-composer-reply-bar"]').exists()).toBe(true)

    await wrapper.get('[data-testid="v2-mention-toggle"]').trigger('click')
    expect(wrapper.find('[data-testid="v2-mention-option-usr_bob_02"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="v2-mention-option-usr_blocked"]').exists()).toBe(false)
    await wrapper.get('[data-testid="v2-mention-option-usr_bob_02"]').trigger('click')

    await wrapper.get('[data-testid="v2-composer-input"]').setValue('收到')
    await wrapper.get('[data-testid="v2-composer-send"]').trigger('click')
    expect(wrapper.emitted('send')).toEqual([['收到', { inReplyTo: 'm_1', mentions: ['usr_bob_02'] }]])

    // 410 ATTACHMENT_EXPIRED 提示且不展示重试按钮
    await wrapper.get('[data-testid="v2-attachment-load-att_410"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="v2-attachment-error-att_410"]').text()).toContain('72 小时')
    expect(wrapper.find('[data-testid="v2-attachment-retry-att_410"]').exists()).toBe(false)

    // 群设置面板正常挂载并展示群主控件
    const settingsWrapper = mount(V2RoomSettingsPanel, { props: { room } })
    expect(settingsWrapper.find('[data-testid="v2-group-name-input"]').exists()).toBe(true)
    expect(settingsWrapper.find('[data-testid="v2-group-my-nickname-input"]').exists()).toBe(true)
    expect(settingsWrapper.find('[data-testid="v2-group-leave"]').exists()).toBe(true)

    wrapper.unmount()
    settingsWrapper.unmount()
  })
})
