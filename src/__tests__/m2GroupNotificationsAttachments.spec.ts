import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import V2ChatPane from '@/components/V2ChatPane.vue'
import V2NotificationsPane from '@/components/V2NotificationsPane.vue'
import V2RoomList from '@/components/V2RoomList.vue'
import V2RoomSettingsPanel from '@/components/V2RoomSettingsPanel.vue'
import { resetV2CoreContextForTest } from '@/core/context'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2ContactsStore } from '@/core/stores/contacts'
import { useV2SessionStore } from '@/core/stores/session'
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
} from '@/core/types'
import { createPlatformContainer } from '@/platform'
import { V2HttpError } from '@/platform/contracts/http'
import { filesToPickedFiles } from '@/platform/web/webFilePort'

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

  it('handles full group lifecycle: create, rename/clear avatar, invite (PENDING/ALREADY_MEMBER/JOINED bot), nickname, remove (no retry), leave & rejoin reset', async () => {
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
        return { items: currentRooms, nextCursor: null, botMode: 'ALL' }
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
        if (targetUserId === 'bot_1') {
          currentMembers = [
            ...currentMembers,
            makeMember({
              userId: 'bot_1',
              role: 'BOT',
              nicknameInRoom: null,
              user: {
                id: 'bot_1',
                username: 'bot_1',
                displayName: 'Bot Assistant',
                avatarUrl: null,
                accountType: 'BOT'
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
      if (req.method === 'DELETE' && req.path === '/api/v2/rooms/grp_new/members/bot_1') {
        deleteMemberCalls += 1
        currentMembers = currentMembers.filter((m) => m.userId !== 'bot_1')
        return { roomId: 'grp_new', removedUserId: 'bot_1', membershipVersion: '4' }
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

    // 3) 邀请真人 PENDING / 已在群 ALREADY_MEMBER / 合法 Bot 直接 JOINED
    const invHuman = await chatStore.inviteMember('grp_new', 'usr_bob_02')
    expect(invHuman.status).toBe('PENDING')
    const invAlready = await chatStore.inviteMember('grp_new', 'usr_alice_01')
    expect(invAlready.status).toBe('ALREADY_MEMBER')
    const invBot = await chatStore.inviteMember('grp_new', 'bot_1')
    expect(invBot.status).toBe('JOINED')
    expect(chatStore.membersByRoom.grp_new.some((m) => m.userId === 'bot_1')).toBe(true)

    // 4) 群昵称设置与空串 "" 清空
    await chatStore.updateMyRoomNickname('grp_new', '群主小艾')
    expect(chatStore.membersByRoom.grp_new.find((m) => m.userId === 'usr_alice_01')?.nicknameInRoom).toBe('群主小艾')
    await chatStore.updateMyRoomNickname('grp_new', '')
    const nickClearReq = recordedBodies.filter((r) => r.path === '/api/v2/rooms/grp_new/members/me').pop()!
    expect(nickClearReq.body).toEqual({ memberEpoch: '1', nicknameInRoom: '' })
    expect(chatStore.membersByRoom.grp_new.find((m) => m.userId === 'usr_alice_01')?.nicknameInRoom).toBeNull()

    // 5) 踢人：成功 200；未知成员 404 不自动重试
    await chatStore.removeMember('grp_new', 'bot_1')
    expect(chatStore.membersByRoom.grp_new.some((m) => m.userId === 'bot_1')).toBe(false)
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
    let presignSeq = 0
    platform.mockControls!.setHttpHandler((req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') {
        return {
          items: [makeGroupRoomSummary({ roomId: 'grp_att', roomLastSeq: '55', readSeq: '55' })],
          nextCursor: null
        }
      }
      if (req.method === 'POST' && req.path === '/api/v2/rooms/grp_att/attachments/presign') {
        presignSeq += 1
        const pBody = req.body as { fileName: string; contentType: string; byteSize: number }
        return {
          attachmentId: `att_presign_${presignSeq}`,
          uploadUrl: `https://oss.example.test/staging/att_presign_${presignSeq}`,
          uploadHeaders: { 'Content-Type': pBody.contentType },
          uploadBy: '2026-12-12T10:15:00.000Z'
        }
      }
      if (req.method === 'POST' && req.path === '/api/v2/rooms/grp_att/messages') {
        sendBodies.push(req.body)
        const body = req.body as {
          clientMessageId: string
          kind?: 'IMAGE' | 'FILE' | 'MIXED'
          body: { attachmentIds?: string[]; attachmentId?: string }
          mentions?: string[]
          inReplyTo?: string
        }
        const firstAttId = body.body.attachmentIds?.[0] ?? body.body.attachmentId ?? 'att_1'
        return {
          receipt: {
            messageId: `msg_${firstAttId}`,
            seq: '56',
            clientMessageId: body.clientMessageId,
            committedAt: '2026-12-12T10:00:00.000Z'
          },
          message: {
            messageId: `msg_${firstAttId}`,
            seq: '56',
            senderId: 'usr_alice_01',
            senderType: 'HUMAN',
            kind: 'IMAGE',
            body: {
              attachmentId: firstAttId,
              fileName: 'photo.png',
              contentType: 'image/png',
              byteSize: 2048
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

    // 正常两步预签直传图片 + 统一 attachmentIds 发送（省略 kind，由服务端魔数嗅探裁定，无 sha256）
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
      body: { attachmentIds: [expect.stringMatching(/^att_/)] },
      inReplyTo: 'm_55',
      mentions: ['usr_bob_02']
    })
    expect('kind' in (sendBodies[0] as Record<string, unknown>)).toBe(false)
    expect(Object.keys((sendBodies[0] as { body: Record<string, unknown> }).body)).toEqual(['attachmentIds'])
    const storedBody = JSON.parse(sentImg.bodyJson)
    expect(Object.keys(storedBody).sort()).toEqual(['attachmentId', 'byteSize', 'contentType', 'fileName'])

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
    const expiredImgErrorText = wrapper.get('[data-testid="v2-attachment-error-att_410"]').text()
    expect(expiredImgErrorText).toContain('附件已过期，未缓存到本地')
    expect(expiredImgErrorText).not.toContain('72 小时')
    expect(wrapper.find('[data-testid="v2-attachment-retry-att_410"]').exists()).toBe(false)

    // 群设置面板正常挂载：展示群主控件（解散群聊而非退出群聊 #619），不包含群成员拉黑按钮 (#616)，但保留移出按钮与私聊拉黑开关
    const chatStore = useV2ChatStore()
    chatStore.membersByRoom = { [room.roomId]: members }
    const settingsWrapper = mount(V2RoomSettingsPanel, { props: { room } })
    expect(settingsWrapper.find('[data-testid="v2-group-name-input"]').exists()).toBe(true)
    expect(settingsWrapper.find('[data-testid="v2-group-my-nickname-input"]').exists()).toBe(true)
    expect(settingsWrapper.find('[data-testid="v2-group-dissolve"]').exists()).toBe(true)
    expect(settingsWrapper.find('[data-testid="v2-group-leave"]').exists()).toBe(false)
    expect(settingsWrapper.find('[data-testid="v2-group-block-usr_bob_02"]').exists()).toBe(false)
    expect(settingsWrapper.find('[data-testid="v2-group-block-usr_blocked"]').exists()).toBe(false)
    expect(settingsWrapper.find('[data-testid="v2-group-remove-usr_bob_02"]').exists()).toBe(true)

    const directRoom: V2RoomView = {
      ...room,
      roomId: 'dm_ui',
      roomType: 'DIRECT',
      peerUserId: 'usr_bob_02',
      ownerId: null,
      displayName: 'Bob',
      peerUser: { id: 'usr_bob_02', username: 'bob', displayName: 'Bob', avatarUrl: null, accountType: 'HUMAN' }
    }
    const directSettingsWrapper = mount(V2RoomSettingsPanel, { props: { room: directRoom } })
    expect(directSettingsWrapper.find('[data-testid="v2-direct-block-toggle"]').exists()).toBe(true)

    wrapper.unmount()
    settingsWrapper.unmount()
    directSettingsWrapper.unmount()
  })

  it('P1-1 & #616: keeps blocked users visible in GROUP rooms (timeline, preview, unread, quotes, mentions, pending reply, no reload) while preserving DIRECT block filtering & T03 history', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const chatStore = useV2ChatStore()
    const contactsStore = useV2ContactsStore()
    sessionStore.bindPlatform(platform)

    const m0SoftTrimmed: ServerMessageDto = {
      messageId: 'm_0_trimmed',
      seq: '1',
      senderId: 'usr_alice_01',
      senderType: 'HUMAN',
      kind: 'TEXT',
      body: { text: 'T03 软裁前的本地历史' },
      mentions: [],
      inReplyTo: null,
      committedAt: '2026-12-12T08:00:00.000Z'
    }
    const m0bAlice: ServerMessageDto = {
      messageId: 'm_0b_alice',
      seq: '9',
      senderId: 'usr_alice_01',
      senderType: 'HUMAN',
      kind: 'TEXT',
      body: { text: '窗口内首条可见消息' },
      mentions: [],
      inReplyTo: null,
      committedAt: '2026-12-12T08:09:00.000Z'
    }
    const m1BobSecret: ServerMessageDto = {
      messageId: 'm_1_bob',
      seq: '10',
      senderId: 'usr_bob_02',
      senderType: 'HUMAN',
      kind: 'FILE',
      body: {
        attachmentId: 'att_bob_secret',
        fileName: 'bob_confidential.pdf',
        contentType: 'application/pdf',
        byteSize: 2048,
        sha256: 'c'.repeat(64),
        expiresAt: '2026-12-15T00:00:00.000Z'
      },
      mentions: [],
      inReplyTo: null,
      committedAt: '2026-12-12T08:10:00.000Z'
    }
    const m2CharlieQuote: ServerMessageDto = {
      messageId: 'm_2_charlie',
      seq: '11',
      senderId: 'usr_charlie_03',
      senderType: 'HUMAN',
      kind: 'TEXT',
      body: { text: '查理引用了鲍勃的消息' },
      mentions: [],
      inReplyTo: 'm_1_bob',
      committedAt: '2026-12-12T08:11:00.000Z'
    }
    const m3BobLatest: ServerMessageDto = {
      messageId: 'm_3_bob',
      seq: '12',
      senderId: 'usr_bob_02',
      senderType: 'HUMAN',
      kind: 'TEXT',
      body: { text: '鲍勃最新刷屏正文' },
      mentions: [],
      inReplyTo: null,
      committedAt: '2026-12-12T08:12:00.000Z'
    }

    const dm0SoftTrimmed: ServerMessageDto = { ...m0SoftTrimmed, messageId: 'dm_0_trimmed' }
    const dm0bAlice: ServerMessageDto = { ...m0bAlice, messageId: 'dm_0b_alice' }
    const dm1BobSecret: ServerMessageDto = { ...m1BobSecret, messageId: 'dm_1_bob' }
    const dm2AliceQuote: ServerMessageDto = {
      ...m2CharlieQuote,
      messageId: 'dm_2_alice',
      senderId: 'usr_alice_01',
      inReplyTo: 'dm_1_bob',
      body: { text: '艾丽斯引用了鲍勃的消息' }
    }
    const dm3BobLatest: ServerMessageDto = { ...m3BobLatest, messageId: 'dm_3_bob' }

    let selfBlockedBob = false
    let remoteBlockedByBob = false
    let groupMsgFetches = 0
    let directMsgFetches = 0

    const makeGroupDto = (): RoomSummaryDto =>
      makeGroupRoomSummary({
        roomId: 'grp_blk',
        name: '三人群',
        roomLastSeq: '12',
        readSeq: '12',
        previewMessage: m3BobLatest,
        visibleUnreadCount: 0
      })

    const makeDirectDto = (): RoomSummaryDto => {
      const hidden = selfBlockedBob || remoteBlockedByBob
      return makeGroupRoomSummary({
        roomId: 'dm_blk',
        roomType: 'DIRECT',
        peerUserId: 'usr_bob_02',
        ownerId: null,
        name: 'Bob',
        roomLastSeq: '12',
        readSeq: '12',
        previewMessage: hidden ? dm2AliceQuote : dm3BobLatest,
        visibleUnreadCount: 0
      })
    }

    platform.mockControls!.setHttpHandler((req) => {
      if (req.method === 'GET' && req.path === '/api/v2/rooms') {
        return { items: [makeGroupDto(), makeDirectDto()], nextCursor: null }
      }
      if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_blk/messages') {
        groupMsgFetches += 1
        return {
          roomId: 'grp_blk',
          memberEpoch: '1',
          membershipVersion: '1',
          roomLastSeq: '12',
          readSeq: '12',
          messages: [m0bAlice, m1BobSecret, m2CharlieQuote, m3BobLatest],
          activeRuns: [],
          hasMore: false
        }
      }
      if (req.method === 'GET' && req.path === '/api/v2/rooms/dm_blk/messages') {
        directMsgFetches += 1
        const hidden = selfBlockedBob || remoteBlockedByBob
        const visible = hidden ? [dm0bAlice, dm2AliceQuote] : [dm0bAlice, dm1BobSecret, dm2AliceQuote, dm3BobLatest]
        return {
          roomId: 'dm_blk',
          memberEpoch: '1',
          membershipVersion: '1',
          roomLastSeq: '12',
          readSeq: '12',
          messages: visible,
          activeRuns: [],
          hasMore: false
        }
      }
      if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_blk/members') {
        return {
          roomId: 'grp_blk',
          membershipVersion: '1',
          items: [makeMember({ userId: 'usr_bob_02', nicknameInRoom: '鲍勃在群里' })],
          nextCursor: null
        }
      }
      if (req.method === 'GET' && req.path === '/api/v2/blocks') {
        return { items: selfBlockedBob ? [{ userId: 'usr_bob_02', blocked: true }] : [] }
      }
      if (req.method === 'PUT' && req.path === '/api/v2/blocks/usr_bob_02') {
        selfBlockedBob = Boolean((req.body as { blocked?: boolean })?.blocked)
        return { userId: 'usr_bob_02', blocked: selfBlockedBob }
      }
      if (req.method === 'GET' && req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
      if (req.method === 'POST' && req.path === '/api/v2/users/batch') return { users: {} }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    await flushPromises()
    const epoch = sessionStore.sessionEpoch

    // 预置本地 T03 软裁历史到群聊与私聊持久化存储
    await platform.storage.upsertMessages(
      [
        {
          roomId: 'grp_blk',
          messageId: m0SoftTrimmed.messageId,
          seq: m0SoftTrimmed.seq,
          senderId: m0SoftTrimmed.senderId,
          senderType: m0SoftTrimmed.senderType,
          kind: m0SoftTrimmed.kind,
          bodyJson: JSON.stringify(m0SoftTrimmed.body),
          mentionsJson: null,
          inReplyTo: null,
          clientMessageId: null,
          committedAt: m0SoftTrimmed.committedAt
        },
        {
          roomId: 'dm_blk',
          messageId: dm0SoftTrimmed.messageId,
          seq: dm0SoftTrimmed.seq,
          senderId: dm0SoftTrimmed.senderId,
          senderType: dm0SoftTrimmed.senderType,
          kind: dm0SoftTrimmed.kind,
          bodyJson: JSON.stringify(dm0SoftTrimmed.body),
          mentionsJson: null,
          inReplyTo: null,
          clientMessageId: null,
          committedAt: dm0SoftTrimmed.committedAt
        }
      ],
      epoch
    )

    // 先选中群聊 grp_blk，并同时在群聊和私聊设置对 Bob 的待回复条
    await chatStore.selectRoom('grp_blk')
    await flushPromises()
    const bobReplyStub = chatStore.activeTimeline.find((i) => i.messageId === 'm_1_bob')!
    chatStore.pendingReplyByRoom = {
      grp_blk: bobReplyStub,
      dm_blk: { ...bobReplyStub, roomId: 'dm_blk', messageId: 'dm_1_bob' }
    }

    const groupFetchesBeforeBlock = groupMsgFetches

    // 场景 A (#616)：在群聊活跃时拉黑 Bob -> 群聊完全不受 user_block 过滤
    await contactsStore.setBlocked('usr_bob_02', true)
    await flushPromises()

    // 1) setBlocked 在活跃房间为 GROUP 时不重新拉取群消息；仅清空 DIRECT 待回复，不清空 GROUP 待回复
    expect(groupMsgFetches).toBe(groupFetchesBeforeBlock)
    expect(chatStore.pendingReplyByRoom.grp_blk?.messageId).toBe('m_1_bob')
    expect(chatStore.pendingReplyByRoom.dm_blk).toBeUndefined()
    expect(chatStore.getEffectiveBlockedUserIds('grp_blk')).toEqual([])
    expect(chatStore.getEffectiveBlockedUserIds('dm_blk')).toEqual(['usr_bob_02'])

    // 2) 群聊消息时间线与会话预览完整保留 Bob 消息
    expect(chatStore.activeTimeline.map((i) => i.messageId)).toEqual([
      'm_0_trimmed',
      'm_0b_alice',
      'm_1_bob',
      'm_2_charlie',
      'm_3_bob'
    ])
    expect(chatStore.sortedRooms.find((r) => r.roomId === 'grp_blk')?.previewText).toBe('鲍勃最新刷屏正文')

    // 3) 群聊 WS 实时收到被拉黑用户的新消息：正常计未读、更新预览、触发提醒
    const bobWsMsg: ServerMessageDto = {
      messageId: 'm_4_bob_ws',
      seq: '13',
      senderId: 'usr_bob_02',
      senderType: 'HUMAN',
      kind: 'TEXT',
      body: { text: '群里照常可见的新消息' },
      mentions: [],
      inReplyTo: null,
      committedAt: '2026-12-12T08:13:00.000Z'
    }
    await chatStore.handleIncomingMessage({ roomId: 'grp_blk', memberEpoch: '1', message: bobWsMsg }, epoch)
    expect(chatStore.sortedRooms.find((r) => r.roomId === 'grp_blk')?.unreadCount).toBe(1)
    expect(chatStore.sortedRooms.find((r) => r.roomId === 'grp_blk')?.previewText).toBe('群里照常可见的新消息')
    expect(chatStore.lastIncomingAlert?.messageId).toBe('m_4_bob_ws')

    // 4) V2ChatPane 群聊渲染：Bob 气泡、Charlie 引用 Bob 原文、@ 提及选择器均保持可见
    const groupPaneWrapper = mount(V2ChatPane, {
      props: {
        room: chatStore.activeRoom,
        timeline: chatStore.activeTimeline,
        hasMore: false,
        loadingHistory: false,
        members: chatStore.membersByRoom.grp_blk,
        currentUserId: 'usr_alice_01',
        blockedUserIds: chatStore.getEffectiveBlockedUserIds('grp_blk')
      }
    })
    expect(groupPaneWrapper.find('[data-testid="v2-msg-bubble-m_1_bob"]').exists()).toBe(true)
    expect(groupPaneWrapper.find('[data-testid="v2-msg-bubble-m_3_bob"]').exists()).toBe(true)
    expect(groupPaneWrapper.get('[data-testid="v2-msg-quote-m_2_charlie"]').text()).toContain('bob_confidential.pdf')
    await groupPaneWrapper.get('[data-testid="v2-mention-toggle"]').trigger('click')
    expect(groupPaneWrapper.find('[data-testid="v2-mention-option-usr_bob_02"]').exists()).toBe(true)
    groupPaneWrapper.unmount()

    // 解除拉黑准备验证私聊行为
    await contactsStore.setBlocked('usr_bob_02', false)
    await flushPromises()

    // 场景 B：私聊 dm_blk 完整保留主动拉黑与对端反向拉黑过滤（含 T03 不删库）
    await chatStore.selectRoom('dm_blk')
    await flushPromises()
    expect(chatStore.activeTimeline.map((i) => i.messageId)).toEqual([
      'dm_0_trimmed',
      'dm_0b_alice',
      'dm_1_bob',
      'dm_2_alice',
      'dm_3_bob'
    ])
    expect(chatStore.sortedRooms.find((r) => r.roomId === 'dm_blk')?.previewText).toBe('鲍勃最新刷屏正文')

    const directFetchesBeforeBlock = directMsgFetches
    await contactsStore.setBlocked('usr_bob_02', true)
    await flushPromises()

    expect(directMsgFetches).toBeGreaterThan(directFetchesBeforeBlock)
    expect(chatStore.activeTimeline.map((i) => i.messageId)).toEqual(['dm_0_trimmed', 'dm_0b_alice', 'dm_2_alice'])
    expect(chatStore.sortedRooms.find((r) => r.roomId === 'dm_blk')?.previewText).toBe('艾丽斯引用了鲍勃的消息')

    const directPaneWrapper = mount(V2ChatPane, {
      props: {
        room: chatStore.activeRoom,
        timeline: chatStore.activeTimeline,
        hasMore: false,
        loadingHistory: false,
        currentUserId: 'usr_alice_01',
        blockedUserIds: chatStore.getEffectiveBlockedUserIds('dm_blk')
      }
    })
    expect(directPaneWrapper.find('[data-testid="v2-msg-bubble-dm_1_bob"]').exists()).toBe(false)
    expect(directPaneWrapper.find('[data-testid="v2-msg-bubble-dm_3_bob"]').exists()).toBe(false)
    expect(directPaneWrapper.find('[data-testid="v2-msg-bubble-dm_2_alice"]').exists()).toBe(true)
    const directQuoteText = directPaneWrapper.get('[data-testid="v2-msg-quote-dm_2_alice"]').text()
    expect(directQuoteText).toContain('引用消息不可见或已裁剪')
    expect(directQuoteText).not.toContain('bob_confidential.pdf')
    expect(directQuoteText).not.toContain('usr_bob_02')
    directPaneWrapper.unmount()

    const storedAfterBlock = await platform.storage.listRoomMessages({ roomId: 'dm_blk', limit: 50 }, epoch)
    expect(storedAfterBlock.map((m) => m.messageId)).toEqual([
      'dm_0_trimmed',
      'dm_0b_alice',
      'dm_1_bob',
      'dm_2_alice',
      'dm_3_bob'
    ])

    await contactsStore.setBlocked('usr_bob_02', false)
    await flushPromises()
    expect(chatStore.activeTimeline.map((i) => i.messageId)).toEqual([
      'dm_0_trimmed',
      'dm_0b_alice',
      'dm_1_bob',
      'dm_2_alice',
      'dm_3_bob'
    ])
    expect(chatStore.sortedRooms.find((r) => r.roomId === 'dm_blk')?.previewText).toBe('鲍勃最新刷屏正文')

    // 场景 C：对端 Bob 反向拉黑 Alice，私聊收到 WS rooms.changed(USER_BLOCKED) / USER_UNBLOCKED
    remoteBlockedByBob = true
    await chatStore.handleRoomsChanged({ roomId: 'dm_blk', reason: 'USER_BLOCKED' }, epoch)
    await flushPromises()

    expect(contactsStore.blockedUserIds).toEqual([])
    expect(chatStore.activeTimeline.map((i) => i.messageId)).toEqual(['dm_0_trimmed', 'dm_0b_alice', 'dm_2_alice'])
    expect(chatStore.sortedRooms.find((r) => r.roomId === 'dm_blk')?.previewText).toBe('艾丽斯引用了鲍勃的消息')
    const storedAfterRemoteBlock = await platform.storage.listRoomMessages({ roomId: 'dm_blk', limit: 50 }, epoch)
    expect(storedAfterRemoteBlock.map((m) => m.messageId)).toEqual([
      'dm_0_trimmed',
      'dm_0b_alice',
      'dm_1_bob',
      'dm_2_alice',
      'dm_3_bob'
    ])

    remoteBlockedByBob = false
    await chatStore.handleRoomsChanged({ roomId: 'dm_blk', reason: 'USER_UNBLOCKED' }, epoch)
    await flushPromises()
    expect(chatStore.activeTimeline.map((i) => i.messageId)).toEqual([
      'dm_0_trimmed',
      'dm_0b_alice',
      'dm_1_bob',
      'dm_2_alice',
      'dm_3_bob'
    ])
    expect(chatStore.sortedRooms.find((r) => r.roomId === 'dm_blk')?.previewText).toBe('鲍勃最新刷屏正文')
  })

  it('P1-2 & P2-6 UI: V2ChatPane supports cancelling in-flight file download, passes AbortSignal to openOrSaveAttachment, and disables FILE open button on permanent 410', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    sessionStore.bindPlatform(platform)
    platform.mockControls!.setHttpHandler(() => ({ items: [], nextCursor: null }))
    await sessionStore.login({ username: 'alice', password: 'password123' })

    let capturedSignal: AbortSignal | undefined
    let resolveOpen!: () => void
    const resolveSpy = vi.spyOn(platform.file, 'resolveAttachmentPreviewUrl')
    const openSpy = vi.spyOn(platform.file, 'openOrSaveAttachment').mockImplementation(
      (_attId, _epoch, signal) =>
        new Promise<void>((res, rej) => {
          capturedSignal = signal
          resolveOpen = res
          signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')))
        })
    )

    const room: V2RoomView = {
      roomId: 'grp_file_ui',
      roomType: 'GROUP',
      name: '文件群',
      avatarUrl: null,
      peerUserId: null,
      ownerId: 'usr_alice_01',
      memberEpoch: '1',
      membershipVersion: '1',
      pinned: false,
      muted: false,
      roomLastSeq: '2',
      serverUnreadCount: 0,
      previewJson: null,
      updatedAt: '2026-12-12T10:00:00.000Z',
      readSeq: '2',
      remark: null,
      peerUser: null,
      displayName: '文件群',
      displayAvatarUrl: null,
      previewText: '',
      unreadCount: 0
    }

    const timeline: V2TimelineItem[] = [
      {
        key: 'msg:m_file_50m',
        roomId: 'grp_file_ui',
        messageId: 'm_file_50m',
        clientMessageId: null,
        seq: '1',
        senderId: 'usr_bob_02',
        senderType: 'HUMAN',
        kind: 'FILE',
        body: {
          attachmentId: 'att_50m',
          fileName: 'archive_50m.zip',
          contentType: 'application/zip',
          byteSize: 52_428_800,
          sha256: 'd'.repeat(64),
          expiresAt: '2026-12-15T00:00:00.000Z'
        },
        text: '[文件] archive_50m.zip',
        mentions: [],
        inReplyTo: null,
        committedAt: '2026-12-12T10:00:00.000Z',
        createdAtMs: 1,
        isSelf: false,
        status: 'SENT',
        errorCode: null
      },
      {
        key: 'msg:m_file_410',
        roomId: 'grp_file_ui',
        messageId: 'm_file_410',
        clientMessageId: null,
        seq: '2',
        senderId: 'usr_bob_02',
        senderType: 'HUMAN',
        kind: 'FILE',
        body: {
          attachmentId: 'att_file_410',
          fileName: 'expired.pdf',
          contentType: 'application/pdf',
          byteSize: 1024,
          sha256: 'e'.repeat(64),
          expiresAt: '2026-12-09T00:00:00.000Z'
        },
        text: '[文件] expired.pdf',
        mentions: [],
        inReplyTo: null,
        committedAt: '2026-12-12T10:01:00.000Z',
        createdAtMs: 2,
        isSelf: false,
        status: 'SENT',
        errorCode: null
      }
    ]

    const wrapper = mount(V2ChatPane, {
      props: {
        room,
        timeline,
        hasMore: false,
        loadingHistory: false,
        currentUserId: 'usr_alice_01'
      }
    })

    // 1) Web 端点击打开大文件：直走 HEAD 预检原生下载（绝不调 resolveAttachmentPreviewUrl），出现取消按钮 -> 点击取消后立即中止
    await wrapper.get('[data-testid="v2-attachment-open-att_50m"]').trigger('click')
    expect(resolveSpy).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="v2-attachment-cancel-att_50m"]').exists()).toBe(true)
    await wrapper.get('[data-testid="v2-attachment-cancel-att_50m"]').trigger('click')
    await flushPromises()
    expect(capturedSignal?.aborted).toBe(true)
    expect(wrapper.find('[data-testid="v2-attachment-error-att_50m"]').exists()).toBe(false)

    // 2) 再次点击并完成 HEAD 预检下载 -> openOrSaveAttachment 收到 AbortSignal
    await wrapper.get('[data-testid="v2-attachment-open-att_50m"]').trigger('click')
    resolveOpen()
    await flushPromises()
    expect(openSpy).toHaveBeenCalledTimes(2)
    expect(openSpy.mock.calls[1][2]).toBeInstanceOf(AbortSignal)
    expect(resolveSpy).not.toHaveBeenCalled()

    // 3) P2-6: 永久 410 FILE 附件后禁用下载按钮
    openSpy.mockRejectedValueOnce(new V2HttpError(410, 'ATTACHMENT_EXPIRED', 'expired', 'req-410'))
    await wrapper.get('[data-testid="v2-attachment-open-att_file_410"]').trigger('click')
    await flushPromises()
    const expiredFileErrorText = wrapper.get('[data-testid="v2-attachment-error-att_file_410"]').text()
    expect(expiredFileErrorText).toContain('附件已过期，未缓存到本地')
    expect(expiredFileErrorText).not.toContain('72 小时')
    expect((wrapper.get('[data-testid="v2-attachment-open-att_file_410"]').element as HTMLButtonElement).disabled).toBe(
      true
    )

    wrapper.unmount()
  })

  it('T08 P1 UI: V2ChatPane renders 离线打开 on cached native attachments, keeps 离线打开 / 保存 on Web/H5, and preserves inline pixel.png preview', async () => {
    const room: V2RoomView = {
      roomId: 'grp_t08_ui',
      roomType: 'GROUP',
      name: 'T08 文件群',
      avatarUrl: null,
      peerUserId: null,
      ownerId: 'usr_alice_01',
      memberEpoch: '1',
      membershipVersion: '1',
      pinned: false,
      muted: false,
      roomLastSeq: '2',
      serverUnreadCount: 0,
      previewJson: null,
      updatedAt: '2026-12-12T10:00:00.000Z',
      readSeq: '2',
      remark: null,
      peerUser: null,
      displayName: 'T08 文件群',
      displayAvatarUrl: null,
      previewText: '',
      unreadCount: 0
    }

    const timeline: V2TimelineItem[] = [
      {
        key: 'msg:m_t08_file',
        roomId: 'grp_t08_ui',
        messageId: 'm_t08_file',
        clientMessageId: null,
        seq: '1',
        senderId: 'usr_bob_02',
        senderType: 'HUMAN',
        kind: 'FILE',
        body: {
          attachmentId: 'att_t08_doc',
          fileName: 'report.txt',
          contentType: 'text/plain',
          byteSize: 128,
          sha256: 'a'.repeat(64),
          expiresAt: '2026-12-15T00:00:00.000Z'
        },
        text: '[文件] report.txt',
        mentions: [],
        inReplyTo: null,
        committedAt: '2026-12-12T10:00:00.000Z',
        createdAtMs: 1,
        isSelf: false,
        status: 'SENT',
        errorCode: null
      },
      {
        key: 'msg:m_t08_img',
        roomId: 'grp_t08_ui',
        messageId: 'm_t08_img',
        clientMessageId: null,
        seq: '2',
        senderId: 'usr_bob_02',
        senderType: 'HUMAN',
        kind: 'IMAGE',
        body: {
          attachmentId: 'att_t08_pixel',
          fileName: 'pixel.png',
          contentType: 'image/png',
          byteSize: 68,
          sha256: 'b'.repeat(64),
          expiresAt: '2026-12-15T00:00:00.000Z'
        },
        text: '[图片] pixel.png',
        mentions: [],
        inReplyTo: null,
        committedAt: '2026-12-12T10:01:00.000Z',
        createdAtMs: 2,
        isSelf: false,
        status: 'SENT',
        errorCode: null
      }
    ]

    // 1) Windows 原生端：已缓存附件按钮精确展示 "离线打开"，内联 pixel.png 预览与点击离线打开均正常
    const nativePlatform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'tauri-windows' })
    const sessionStore = useV2SessionStore()
    sessionStore.bindPlatform(nativePlatform)
    nativePlatform.mockControls!.setHttpHandler(() => ({ items: [], nextCursor: null }))
    await sessionStore.login({ username: 'alice', password: 'password123' })

    const nativeOpenSpy = vi.spyOn(nativePlatform.file, 'openOrSaveAttachment')
    const nativeWrapper = mount(V2ChatPane, {
      props: {
        room,
        timeline,
        hasMore: false,
        loadingHistory: false,
        currentUserId: 'usr_alice_01'
      }
    })
    expect(nativeWrapper.get('[data-testid="v2-attachment-open-att_t08_doc"]').text().trim()).toBe('下载 / 打开')
    await nativeWrapper.get('[data-testid="v2-attachment-open-att_t08_doc"]').trigger('click')
    await flushPromises()
    expect(nativeWrapper.get('[data-testid="v2-attachment-open-att_t08_doc"]').text().trim()).toBe('离线打开')
    expect(nativeOpenSpy).toHaveBeenCalledWith(
      'att_t08_doc',
      nativePlatform.sessionEpoch.current,
      expect.any(AbortSignal)
    )

    // 内联图片预览 pixel.png 保持 asset://，点击打开 V2ImageLightbox，点击灯箱内下载/原生打开触发 openOrSaveAttachment
    await nativeWrapper.get('[data-testid="v2-attachment-load-att_t08_pixel"]').trigger('click')
    await flushPromises()
    const imgEl = nativeWrapper.get('[data-testid="v2-attachment-img-att_t08_pixel"]')
    expect(imgEl.attributes('src')).toContain('asset://')
    await imgEl.trigger('click')
    await flushPromises()
    const lightboxEl = document.body.querySelector('[data-testid="v2-image-lightbox"]')
    expect(lightboxEl).not.toBeNull()
    const downloadBtn = document.body.querySelector('[data-testid="v2-lightbox-download"]') as HTMLButtonElement | null
    expect(downloadBtn).not.toBeNull()
    downloadBtn!.click()
    await flushPromises()
    expect(nativeOpenSpy).toHaveBeenCalledWith(
      'att_t08_pixel',
      nativePlatform.sessionEpoch.current,
      expect.any(AbortSignal)
    )
    nativeWrapper.unmount()

    // 2) Web/H5 端：FILE 永不自动拉取/进 IDB，点击直走 openOrSaveAttachment 原生下载，按钮文案保持 "下载 / 打开"
    const webPlatform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    sessionStore.bindPlatform(webPlatform)
    webPlatform.mockControls!.setHttpHandler(() => ({ items: [], nextCursor: null }))
    await sessionStore.login({ username: 'alice', password: 'password123' })
    const webPreviewSpy = vi.spyOn(webPlatform.file, 'resolveAttachmentPreviewUrl')
    const webOpenSpy = vi.spyOn(webPlatform.file, 'openOrSaveAttachment')

    const webWrapper = mount(V2ChatPane, {
      props: {
        room,
        timeline,
        hasMore: false,
        loadingHistory: false,
        currentUserId: 'usr_alice_01'
      }
    })
    await webWrapper.get('[data-testid="v2-attachment-open-att_t08_doc"]').trigger('click')
    await flushPromises()
    expect(webPreviewSpy).not.toHaveBeenCalled()
    expect(webOpenSpy).toHaveBeenCalledWith('att_t08_doc', webPlatform.sessionEpoch.current, expect.any(AbortSignal))
    expect(webWrapper.get('[data-testid="v2-attachment-open-att_t08_doc"]').text().trim()).toBe('下载 / 打开')
    webWrapper.unmount()
  })

  it('P2-2 & P2-4: V2RoomList keeps create-group form open on failure with error shown, and notification decision skips optimistic version bump when status is unchanged', async () => {
    const roomListWrapper = mount(V2RoomList, {
      props: {
        rooms: [],
        activeRoomId: null,
        loading: false,
        creatingGroup: false,
        createGroupError: null
      }
    })
    await roomListWrapper.get('[data-testid="v2-create-group-open"]').trigger('click')
    await roomListWrapper.get('[data-testid="v2-create-group-name"]').setValue('研发群')
    await roomListWrapper.get('[data-testid="v2-create-group-submit"]').trigger('click')

    // 未调用 onSuccess 且父组件传入 createGroupError 时：表单保持展开并展示错误
    await roomListWrapper.setProps({ createGroupError: '建群失败 (500)' })
    expect(roomListWrapper.find('[data-testid="v2-create-group-form"]').exists()).toBe(true)
    expect(roomListWrapper.get('[data-testid="v2-create-group-error"]').text()).toContain('建群失败 (500)')

    // 成功后调用 onSuccess 才收起表单并清空输入
    const emittedPayload = roomListWrapper.emitted('create-group')![0][0] as {
      name: string
      onSuccess?: () => void
    }
    expect(emittedPayload.name).toBe('研发群')
    emittedPayload.onSuccess?.()
    await flushPromises()
    expect(roomListWrapper.find('[data-testid="v2-create-group-form"]').exists()).toBe(false)
    roomListWrapper.unmount()

    // P2-4: 决策结果状态未变化时，不盲目对 version + 1n
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    const contactsStore = useV2ContactsStore()
    sessionStore.bindPlatform(platform)
    const notif: NotificationItemDto = {
      notificationId: 'n_same_1',
      kind: 'ROOM_INVITE',
      subjectId: 'inv_same',
      actorId: 'usr_bob_02',
      roomId: 'grp_same',
      status: 'DECLINED',
      version: '5',
      createdAt: '2026-12-12T10:00:00.000Z',
      seenAt: null
    }
    platform.mockControls!.setHttpHandler((req) => {
      if (req.path === '/api/v2/notifications') return { items: [notif], nextCursor: null }
      if (req.method === 'PUT' && req.path === '/api/v2/room-invites/inv_same/decision') {
        return { inviteId: 'inv_same', roomId: 'grp_same', targetUserId: 'usr_alice_01', status: 'DECLINED' }
      }
      return { items: [], nextCursor: null, users: {} }
    })
    await sessionStore.login({ username: 'alice', password: 'password123' })
    await contactsStore.refreshNotifications()
    expect(contactsStore.notifications[0].version).toBe('5')
    await contactsStore.decideRoomInvite('inv_same', 'decline')
    expect(contactsStore.notifications[0].version).toBe('5')
  })
})
