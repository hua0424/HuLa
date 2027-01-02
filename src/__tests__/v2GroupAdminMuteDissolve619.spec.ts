import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import V2ChatPane from '@/components/V2ChatPane.vue'
import V2RoomRightRail from '@/components/V2RoomRightRail.vue'
import { resetV2CoreContextForTest } from '@/core/context'
import {
  deriveCurrentUserMuteState,
  deriveGroupPermissions,
  deriveMemberManagePermissions,
  formatMuteUntilLabel,
  GROUP_MUTE_DURATION_PRESETS,
  isMemberCurrentlyMuted,
  isPermanentMuteUntil,
  resolveMyGroupRole,
  sortGroupMembersForDisplay
} from '@/core/groupPermissions'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2SessionStore } from '@/core/stores/session'
import {
  BOT_MUTED_ERROR_MESSAGE,
  buildUpdateRoomPayload,
  MEMBER_MUTED_ERROR_MESSAGE,
  ROOM_MUTED_ERROR_MESSAGE,
  type RoomMemberDto,
  type RoomSummaryDto,
  type V2RoomView,
  type V2TimelineItem
} from '@/core/types'
import { createPlatformContainer } from '@/platform'
import {
  makeRoomMember as baseMakeRoomMember,
  makeRoomSummary as baseMakeRoomSummary,
  makeRoomView as baseMakeRoomView
} from '@/__tests__/helpers/v2Fixtures'
import { V2HttpError } from '@/platform/contracts/http'

const makeMember = (
  overrides: Partial<RoomMemberDto> & {
    userId: string
    role?: RoomMemberDto['role']
    accountType?: 'HUMAN' | 'BOT'
    displayName?: string
  }
): RoomMemberDto => {
  const accountType =
    overrides.accountType ?? (overrides.role === 'BOT' || overrides.userId.startsWith('bot_') ? 'BOT' : 'HUMAN')
  return baseMakeRoomMember({
    userId: overrides.userId,
    role: overrides.role ?? (accountType === 'BOT' ? 'BOT' : 'MEMBER'),
    memberEpoch: overrides.memberEpoch ?? '1',
    nicknameInRoom: overrides.nicknameInRoom ?? null,
    speakMutedUntil: overrides.speakMutedUntil ?? null,
    user: overrides.user ?? {
      id: overrides.userId,
      username: overrides.userId,
      displayName: overrides.displayName ?? overrides.userId,
      avatarUrl: null,
      accountType
    }
  })
}

const makeGroupRoomView = (overrides: Partial<V2RoomView> = {}) =>
  baseMakeRoomView({
    roomId: 'grp_619',
    name: '项目群',
    displayName: '项目群',
    myRole: 'OWNER',
    allMuted: false,
    mySpeakMutedUntil: null,
    roomLastSeq: '2',
    readSeq: '2',
    updatedAt: '2026-12-25T10:00:00.000Z',
    ...overrides
  })

const makeRoomSummary = (overrides: Partial<RoomSummaryDto> = {}) =>
  baseMakeRoomSummary({
    roomId: 'grp_619',
    name: '项目群',
    myRole: 'OWNER',
    allMuted: false,
    mySpeakMutedUntil: null,
    updatedAt: '2026-12-25T10:00:00.000Z',
    roomLastSeq: '2',
    readSeq: '2',
    ...overrides
  })

describe('aichat V2 #619: group admin, mute, owner transfer & soft dissolve', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetV2CoreContextForTest()
  })

  afterEach(() => {
    resetV2CoreContextForTest()
    vi.restoreAllMocks()
  })

  // =========================================================================
  // Group 1 — groupPermissions.ts pure unit tests
  // =========================================================================
  describe('Group 1: groupPermissions pure logic & payload builders', () => {
    it('resolves role with room.myRole priority, ownerId fallback, then member list fallback', () => {
      const members = [
        makeMember({ userId: 'usr_owner', role: 'OWNER' }),
        makeMember({ userId: 'usr_admin', role: 'ADMIN' }),
        makeMember({ userId: 'usr_member', role: 'MEMBER' })
      ]

      expect(resolveMyGroupRole({ ownerId: 'usr_owner', myRole: 'ADMIN' }, 'usr_owner', members)).toBe('ADMIN')
      expect(resolveMyGroupRole({ ownerId: 'usr_owner', myRole: null }, 'usr_owner', members)).toBe('OWNER')
      expect(resolveMyGroupRole({ ownerId: 'usr_owner' }, 'usr_admin', members)).toBe('ADMIN')
      expect(resolveMyGroupRole({ ownerId: 'usr_owner' }, 'usr_unknown', members)).toBe('MEMBER')
    })

    it('derives complete group-level permission matrix with strict leave vs dissolve mutual exclusion', () => {
      const ownerPerms = deriveGroupPermissions('OWNER')
      expect(ownerPerms).toEqual({
        isOwner: true,
        isAdmin: false,
        isManager: true,
        canEditGroupInfo: true,
        canToggleAllMuted: true,
        canManageAdmins: true,
        canTransferOwner: true,
        canDissolveGroup: true,
        canLeaveGroup: false
      })

      const adminPerms = deriveGroupPermissions('ADMIN')
      expect(adminPerms).toEqual({
        isOwner: false,
        isAdmin: true,
        isManager: true,
        canEditGroupInfo: true,
        canToggleAllMuted: true,
        canManageAdmins: false,
        canTransferOwner: false,
        canDissolveGroup: false,
        canLeaveGroup: true
      })

      const memberPerms = deriveGroupPermissions('MEMBER')
      expect(memberPerms).toEqual({
        isOwner: false,
        isAdmin: false,
        isManager: false,
        canEditGroupInfo: false,
        canToggleAllMuted: false,
        canManageAdmins: false,
        canTransferOwner: false,
        canDissolveGroup: false,
        canLeaveGroup: true
      })

      const botPerms = deriveGroupPermissions('BOT')
      expect(botPerms.canDissolveGroup).toBe(false)
      expect(botPerms.canLeaveGroup).toBe(true)
      expect(botPerms.isManager).toBe(false)
    })

    it('derives member-level management matrix and blocks Bot from becoming ADMIN or OWNER', () => {
      const owner = makeMember({ userId: 'usr_owner', role: 'OWNER' })
      const admin = makeMember({ userId: 'usr_admin', role: 'ADMIN' })
      const member = makeMember({ userId: 'usr_member', role: 'MEMBER' })
      const bot = makeMember({ userId: 'bot_helper', role: 'BOT', accountType: 'BOT' })
      const botWithMemberRole = makeMember({ userId: 'bot_legacy', role: 'MEMBER', accountType: 'BOT' })

      // OWNER -> self: all false
      expect(deriveMemberManagePermissions('OWNER', 'usr_owner', owner)).toEqual({
        canSetAdmin: false,
        canRemoveAdmin: false,
        canTransferOwnerTo: false,
        canMuteOrUnmute: false,
        canKick: false
      })
      // OWNER -> ADMIN
      expect(deriveMemberManagePermissions('OWNER', 'usr_owner', admin)).toEqual({
        canSetAdmin: false,
        canRemoveAdmin: true,
        canTransferOwnerTo: true,
        canMuteOrUnmute: true,
        canKick: true
      })
      // OWNER -> MEMBER
      expect(deriveMemberManagePermissions('OWNER', 'usr_owner', member)).toEqual({
        canSetAdmin: true,
        canRemoveAdmin: false,
        canTransferOwnerTo: true,
        canMuteOrUnmute: true,
        canKick: true
      })
      // OWNER -> BOT: can mute/kick, NEVER set admin or transfer owner
      expect(deriveMemberManagePermissions('OWNER', 'usr_owner', bot)).toEqual({
        canSetAdmin: false,
        canRemoveAdmin: false,
        canTransferOwnerTo: false,
        canMuteOrUnmute: true,
        canKick: true
      })
      expect(deriveMemberManagePermissions('OWNER', 'usr_owner', botWithMemberRole)).toEqual({
        canSetAdmin: false,
        canRemoveAdmin: false,
        canTransferOwnerTo: false,
        canMuteOrUnmute: true,
        canKick: true
      })

      // ADMIN -> OWNER / another ADMIN / self: all false
      expect(deriveMemberManagePermissions('ADMIN', 'usr_admin', owner)).toEqual({
        canSetAdmin: false,
        canRemoveAdmin: false,
        canTransferOwnerTo: false,
        canMuteOrUnmute: false,
        canKick: false
      })
      expect(
        deriveMemberManagePermissions('ADMIN', 'usr_admin', makeMember({ userId: 'usr_admin_2', role: 'ADMIN' }))
      ).toEqual({
        canSetAdmin: false,
        canRemoveAdmin: false,
        canTransferOwnerTo: false,
        canMuteOrUnmute: false,
        canKick: false
      })
      expect(deriveMemberManagePermissions('ADMIN', 'usr_admin', admin)).toEqual({
        canSetAdmin: false,
        canRemoveAdmin: false,
        canTransferOwnerTo: false,
        canMuteOrUnmute: false,
        canKick: false
      })

      // ADMIN -> MEMBER & BOT: only mute/unmute & kick
      expect(deriveMemberManagePermissions('ADMIN', 'usr_admin', member)).toEqual({
        canSetAdmin: false,
        canRemoveAdmin: false,
        canTransferOwnerTo: false,
        canMuteOrUnmute: true,
        canKick: true
      })
      expect(deriveMemberManagePermissions('ADMIN', 'usr_admin', bot)).toEqual({
        canSetAdmin: false,
        canRemoveAdmin: false,
        canTransferOwnerTo: false,
        canMuteOrUnmute: true,
        canKick: true
      })

      // MEMBER -> anyone: all false
      expect(deriveMemberManagePermissions('MEMBER', 'usr_member', bot)).toEqual({
        canSetAdmin: false,
        canRemoveAdmin: false,
        canTransferOwnerTo: false,
        canMuteOrUnmute: false,
        canKick: false
      })
    })

    it('stably sorts group members as OWNER -> ADMIN -> MEMBER -> BOT preserving intra-tier order', () => {
      const input = [
        makeMember({ userId: 'bot_1', role: 'BOT', accountType: 'BOT' }),
        makeMember({ userId: 'usr_m1', role: 'MEMBER' }),
        makeMember({ userId: 'usr_a1', role: 'ADMIN' }),
        makeMember({ userId: 'bot_2', role: 'MEMBER', accountType: 'BOT' }),
        makeMember({ userId: 'usr_owner', role: 'OWNER' }),
        makeMember({ userId: 'usr_m2', role: 'MEMBER' }),
        makeMember({ userId: 'usr_a2', role: 'ADMIN' })
      ]

      const sorted = sortGroupMembersForDisplay(input)
      expect(sorted.map((m) => m.userId)).toEqual([
        'usr_owner',
        'usr_a1',
        'usr_a2',
        'usr_m1',
        'usr_m2',
        'bot_1',
        'bot_2'
      ])
      // does not mutate original array
      expect(input[0].userId).toBe('bot_1')
    })

    it('derives mute state with individual > allMuted priority, permanent sentinel, and timer-free expiry', () => {
      const nowMs = Date.parse('2026-12-25T12:00:00.000Z')
      const futureUntil = '2026-12-25T13:00:00.000Z'
      const pastUntil = '2026-12-25T11:59:59.000Z'
      const permanentUntil = '9999-12-31T00:00:00Z'

      expect(GROUP_MUTE_DURATION_PRESETS.map((p) => p.durationSeconds)).toEqual([600, 3600, 86400, null])
      expect(isPermanentMuteUntil(permanentUntil)).toBe(true)
      expect(isPermanentMuteUntil(futureUntil)).toBe(false)
      expect(formatMuteUntilLabel(permanentUntil)).toBe('永久')
      expect(isMemberCurrentlyMuted(futureUntil, nowMs)).toBe(true)
      expect(isMemberCurrentlyMuted(pastUntil, nowMs)).toBe(false)

      // Individual mute takes precedence over allMuted, even for ADMIN
      const mutedAdmin = deriveCurrentUserMuteState(
        { roomType: 'GROUP', allMuted: true, mySpeakMutedUntil: futureUntil },
        'ADMIN',
        nowMs
      )
      expect(mutedAdmin).toEqual({
        blocked: true,
        reason: 'MEMBER_MUTED',
        until: futureUntil,
        isPermanent: false
      })

      // Permanent individual mute
      const permMutedMember = deriveCurrentUserMuteState(
        { roomType: 'GROUP', allMuted: true, mySpeakMutedUntil: permanentUntil },
        'MEMBER',
        nowMs
      )
      expect(permMutedMember).toEqual({
        blocked: true,
        reason: 'MEMBER_MUTED',
        until: permanentUntil,
        isPermanent: true
      })

      // Expired individual mute auto-unblocks on recomputation without timers
      const expiredAdmin = deriveCurrentUserMuteState(
        { roomType: 'GROUP', allMuted: true, mySpeakMutedUntil: pastUntil },
        'ADMIN',
        nowMs
      )
      expect(expiredAdmin).toEqual({ blocked: false, reason: null, until: null, isPermanent: false })

      // All-muted blocks MEMBER but not OWNER/ADMIN
      expect(
        deriveCurrentUserMuteState({ roomType: 'GROUP', allMuted: true, mySpeakMutedUntil: null }, 'MEMBER', nowMs)
      ).toEqual({
        blocked: true,
        reason: 'ROOM_MUTED',
        until: null,
        isPermanent: false
      })
      expect(
        deriveCurrentUserMuteState({ roomType: 'GROUP', allMuted: true, mySpeakMutedUntil: null }, 'OWNER', nowMs)
      ).toEqual({
        blocked: false,
        reason: null,
        until: null,
        isPermanent: false
      })

      // Partial PATCH payload builder allows { allMuted } without name/avatarUrl
      const patchAllMuted = buildUpdateRoomPayload({ allMuted: true })
      expect(patchAllMuted).toEqual({ allMuted: true })
      expect('name' in patchAllMuted).toBe(false)
      expect('avatarUrl' in patchAllMuted).toBe(false)
    })
  })

  // =========================================================================
  // Group 2 — Component tests (V2RoomRightRail & V2ChatPane)
  // =========================================================================
  describe('Group 2: V2RoomRightRail & V2ChatPane components', () => {
    it('renders role-gated controls, sorted badges, partial allMuted PATCH, context menu mute presets/unmute, transfer & dissolve confirmation in V2RoomRightRail', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const chatStore = useV2ChatStore()
      sessionStore.bindPlatform(platform)

      const requests: Array<{ method: string; path: string; body?: unknown }> = []
      const futureUntil = '2099-01-01T12:00:00.000Z'
      const permanentUntil = '9999-12-31T00:00:00Z'

      let roomState = makeRoomSummary({
        roomId: 'grp_619',
        ownerId: 'usr_alice_01',
        myRole: 'OWNER',
        allMuted: false
      })
      let memberState: RoomMemberDto[] = [
        makeMember({
          userId: 'bot_alpha',
          role: 'BOT',
          accountType: 'BOT',
          displayName: 'AlphaBot',
          speakMutedUntil: permanentUntil
        }),
        makeMember({ userId: 'usr_member_03', role: 'MEMBER', displayName: 'Charlie', speakMutedUntil: futureUntil }),
        makeMember({ userId: 'usr_bob_02', role: 'ADMIN', displayName: 'Bob' }),
        makeMember({ userId: 'usr_alice_01', role: 'OWNER', displayName: 'Alice' })
      ]

      platform.mockControls!.setHttpHandler((req) => {
        requests.push({ method: req.method, path: req.path, body: req.body })
        if (req.method === 'GET' && req.path === '/api/v2/rooms') {
          return { items: [roomState], nextCursor: null }
        }
        if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_619/members') {
          return { roomId: 'grp_619', membershipVersion: '2', items: memberState, nextCursor: null }
        }
        if (req.method === 'PATCH' && req.path === '/api/v2/rooms/grp_619') {
          const body = req.body as { allMuted?: boolean }
          roomState = { ...roomState, allMuted: Boolean(body.allMuted) }
          return {
            roomId: 'grp_619',
            name: roomState.name,
            avatarUrl: null,
            allMuted: roomState.allMuted,
            membershipVersion: '3'
          }
        }
        if (req.method === 'PUT' && req.path === '/api/v2/rooms/grp_619/admins/usr_member_03') {
          memberState = memberState.map((m) => (m.userId === 'usr_member_03' ? { ...m, role: 'ADMIN' } : m))
          return { roomId: 'grp_619', userId: 'usr_member_03', role: 'ADMIN', membershipVersion: '4' }
        }
        if (req.method === 'DELETE' && req.path === '/api/v2/rooms/grp_619/admins/usr_bob_02') {
          memberState = memberState.map((m) => (m.userId === 'usr_bob_02' ? { ...m, role: 'MEMBER' } : m))
          return { roomId: 'grp_619', userId: 'usr_bob_02', role: 'MEMBER', membershipVersion: '5' }
        }
        if (req.method === 'PUT' && req.path === '/api/v2/rooms/grp_619/members/usr_bob_02/mute') {
          const body = req.body as { durationSeconds: number | null }
          const until = body.durationSeconds === null ? permanentUntil : futureUntil
          memberState = memberState.map((m) => (m.userId === 'usr_bob_02' ? { ...m, speakMutedUntil: until } : m))
          return { roomId: 'grp_619', userId: 'usr_bob_02', speakMutedUntil: until, membershipVersion: '6' }
        }
        if (req.method === 'DELETE' && req.path === '/api/v2/rooms/grp_619/members/usr_member_03/mute') {
          memberState = memberState.map((m) => (m.userId === 'usr_member_03' ? { ...m, speakMutedUntil: null } : m))
          return { roomId: 'grp_619', userId: 'usr_member_03', speakMutedUntil: null, membershipVersion: '7' }
        }
        if (req.method === 'PUT' && req.path === '/api/v2/rooms/grp_619/owner') {
          return { roomId: 'grp_619', ownerId: 'usr_bob_02', membershipVersion: '8' }
        }
        if (req.method === 'DELETE' && req.path === '/api/v2/rooms/grp_619') {
          return { roomId: 'grp_619', dissolved: true, membershipVersion: '9' }
        }
        if (req.method === 'POST' && req.path === '/api/v2/rooms/grp_619/leave') {
          return { roomId: 'grp_619', active: false, memberEpoch: '1', membershipVersion: '10' }
        }
        return { items: [], nextCursor: null }
      })

      await sessionStore.login({ username: 'alice', password: 'password123' })
      await chatStore.syncRooms()
      chatStore.membersByRoom = { grp_619: memberState }

      // 1) OWNER view
      const ownerRoom = makeGroupRoomView({ ownerId: 'usr_alice_01', myRole: 'OWNER', allMuted: false })
      const ownerWrapper = mount(V2RoomRightRail, { props: { parentRoom: ownerRoom } })
      await flushPromises()

      // Sorted display order: OWNER -> ADMIN -> MEMBER -> BOT
      const orderedIds = ownerWrapper
        .findAll('[data-testid^="v2-group-member-usr_"], [data-testid^="v2-group-member-bot_"]')
        .filter(
          (el) =>
            /^v2-group-member-(usr_|bot_)[^-]+$/.test(el.attributes('data-testid') ?? '') || el.element.tagName === 'LI'
        )
        .map((el) => el.attributes('data-testid'))
      expect(orderedIds).toEqual([
        'v2-group-member-usr_alice_01',
        'v2-group-member-usr_bob_02',
        'v2-group-member-usr_member_03',
        'v2-group-member-bot_alpha'
      ])

      // Admin & compact muted icon badges with tooltip title
      expect(ownerWrapper.find('[data-testid="v2-member-role-admin-usr_bob_02"]').text()).toContain('管理员')
      expect(ownerWrapper.get('[data-testid="v2-member-muted-badge-usr_member_03"]').attributes('title')).toContain(
        '禁言中 · 至'
      )
      expect(ownerWrapper.get('[data-testid="v2-member-muted-badge-bot_alpha"]').attributes('title')).toContain(
        '禁言中 · 永久'
      )

      // Bot context menu: NO set-admin or transfer-owner, CAN be muted/kicked
      await ownerWrapper.get('[data-testid="v2-group-member-bot_alpha"]').trigger('contextmenu')
      expect(ownerWrapper.find('[data-testid="v2-group-set-admin-bot_alpha"]').exists()).toBe(false)
      expect(ownerWrapper.find('[data-testid="v2-group-transfer-owner-bot_alpha"]').exists()).toBe(false)
      expect(ownerWrapper.find('[data-testid="v2-group-mute-trigger-bot_alpha"]').exists()).toBe(true)
      expect(ownerWrapper.find('[data-testid="v2-group-remove-bot_alpha"]').exists()).toBe(true)

      // Set admin (MEMBER -> ADMIN) & remove admin (ADMIN -> MEMBER) via context menu
      await ownerWrapper.get('[data-testid="v2-group-member-usr_member_03"]').trigger('contextmenu')
      await ownerWrapper.get('[data-testid="v2-group-set-admin-usr_member_03"]').trigger('click')
      await flushPromises()
      expect(requests.some((r) => r.method === 'PUT' && r.path === '/api/v2/rooms/grp_619/admins/usr_member_03')).toBe(
        true
      )
      await ownerWrapper.get('[data-testid="v2-group-member-usr_bob_02"]').trigger('contextmenu')
      await ownerWrapper.get('[data-testid="v2-group-remove-admin-usr_bob_02"]').trigger('click')
      await flushPromises()
      expect(requests.some((r) => r.method === 'DELETE' && r.path === '/api/v2/rooms/grp_619/admins/usr_bob_02')).toBe(
        true
      )

      // 4 mute duration presets (600, 3600, 86400, null) + unmute via context menu submenu
      await ownerWrapper.get('[data-testid="v2-group-member-usr_bob_02"]').trigger('contextmenu')
      await ownerWrapper.get('[data-testid="v2-group-mute-trigger-usr_bob_02"]').trigger('click')
      expect(ownerWrapper.find('[data-testid="v2-group-mute-opt-usr_bob_02-10m"]').exists()).toBe(true)
      expect(ownerWrapper.find('[data-testid="v2-group-mute-opt-usr_bob_02-1h"]').exists()).toBe(true)
      expect(ownerWrapper.find('[data-testid="v2-group-mute-opt-usr_bob_02-1d"]').exists()).toBe(true)
      expect(ownerWrapper.find('[data-testid="v2-group-mute-opt-usr_bob_02-permanent"]').exists()).toBe(true)
      await ownerWrapper.get('[data-testid="v2-group-mute-opt-usr_bob_02-1h"]').trigger('click')
      await flushPromises()
      expect(
        requests.some(
          (r) =>
            r.method === 'PUT' &&
            r.path === '/api/v2/rooms/grp_619/members/usr_bob_02/mute' &&
            JSON.stringify(r.body) === JSON.stringify({ durationSeconds: 3600 })
        )
      ).toBe(true)

      // Re-mute with permanent (null) directly overwrites without needing unmute first
      await ownerWrapper.get('[data-testid="v2-group-member-usr_bob_02"]').trigger('contextmenu')
      await ownerWrapper.get('[data-testid="v2-group-mute-trigger-usr_bob_02"]').trigger('click')
      await ownerWrapper.get('[data-testid="v2-group-mute-opt-usr_bob_02-permanent"]').trigger('click')
      await flushPromises()
      expect(
        requests.some(
          (r) =>
            r.method === 'PUT' &&
            r.path === '/api/v2/rooms/grp_619/members/usr_bob_02/mute' &&
            JSON.stringify(r.body) === JSON.stringify({ durationSeconds: null })
        )
      ).toBe(true)

      // Unmute muted member
      await ownerWrapper.get('[data-testid="v2-group-member-usr_member_03"]').trigger('contextmenu')
      await ownerWrapper.get('[data-testid="v2-group-unmute-usr_member_03"]').trigger('click')
      await flushPromises()
      expect(
        requests.some((r) => r.method === 'DELETE' && r.path === '/api/v2/rooms/grp_619/members/usr_member_03/mute')
      ).toBe(true)

      // Transfer owner confirmation dialog -> PUT /owner
      await ownerWrapper.get('[data-testid="v2-group-member-usr_bob_02"]').trigger('contextmenu')
      await ownerWrapper.get('[data-testid="v2-group-transfer-owner-usr_bob_02"]').trigger('click')
      expect(ownerWrapper.find('[data-testid="v2-group-confirm-dialog"]').exists()).toBe(true)
      await ownerWrapper.get('[data-testid="v2-group-confirm-ok"]').trigger('click')
      await flushPromises()
      expect(
        requests.some(
          (r) =>
            r.method === 'PUT' &&
            r.path === '/api/v2/rooms/grp_619/owner' &&
            JSON.stringify(r.body) === JSON.stringify({ targetUserId: 'usr_bob_02' })
        )
      ).toBe(true)

      // Switch to Tab 2 Settings: OWNER sees dissolve ONLY + partial PATCH { allMuted: true }
      await ownerWrapper.get('[data-testid="v2-rail-tab-settings"]').trigger('click')
      expect(ownerWrapper.find('[data-testid="v2-group-dissolve"]').exists()).toBe(true)
      expect(ownerWrapper.find('[data-testid="v2-group-leave"]').exists()).toBe(false)

      await ownerWrapper.get('[data-testid="v2-group-all-muted-toggle"]').trigger('click')
      await flushPromises()
      const patchReq = requests.find((r) => r.method === 'PATCH' && r.path === '/api/v2/rooms/grp_619')
      expect(patchReq?.body).toEqual({ allMuted: true })

      // Dissolve group confirmation dialog -> DELETE /rooms/grp_619 + emits left-room
      await ownerWrapper.get('[data-testid="v2-group-dissolve"]').trigger('click')
      expect(ownerWrapper.find('[data-testid="v2-group-confirm-dialog"]').exists()).toBe(true)
      await ownerWrapper.get('[data-testid="v2-group-confirm-ok"]').trigger('click')
      await flushPromises()
      expect(requests.some((r) => r.method === 'DELETE' && r.path === '/api/v2/rooms/grp_619')).toBe(true)
      expect(ownerWrapper.emitted('left-room')).toHaveLength(1)
      ownerWrapper.unmount()

      // 2) ADMIN view: can edit info & allMuted, can mute/kick MEMBER & BOT, CANNOT manage OWNER/ADMIN, sees leave ONLY
      chatStore.membersByRoom = {
        grp_619: [
          makeMember({ userId: 'usr_bob_02', role: 'OWNER', displayName: 'Bob' }),
          makeMember({ userId: 'usr_alice_01', role: 'ADMIN', displayName: 'Alice' }),
          makeMember({ userId: 'usr_admin_2', role: 'ADMIN', displayName: 'Admin2' }),
          makeMember({ userId: 'usr_member_03', role: 'MEMBER', displayName: 'Charlie' }),
          makeMember({ userId: 'bot_alpha', role: 'BOT', accountType: 'BOT', displayName: 'AlphaBot' })
        ]
      }
      const adminWrapper = mount(V2RoomRightRail, {
        props: { parentRoom: makeGroupRoomView({ ownerId: 'usr_bob_02', myRole: 'ADMIN' }) }
      })
      await adminWrapper.get('[data-testid="v2-group-member-usr_bob_02"]').trigger('contextmenu')
      expect(adminWrapper.find('[data-testid="v2-group-mute-trigger-usr_bob_02"]').exists()).toBe(false)
      await adminWrapper.get('[data-testid="v2-group-member-usr_admin_2"]').trigger('contextmenu')
      expect(adminWrapper.find('[data-testid="v2-group-mute-trigger-usr_admin_2"]').exists()).toBe(false)
      await adminWrapper.get('[data-testid="v2-group-member-usr_member_03"]').trigger('contextmenu')
      expect(adminWrapper.find('[data-testid="v2-group-mute-trigger-usr_member_03"]').exists()).toBe(true)
      expect(adminWrapper.find('[data-testid="v2-group-remove-usr_member_03"]').exists()).toBe(true)
      expect(adminWrapper.find('[data-testid="v2-group-set-admin-usr_member_03"]').exists()).toBe(false)
      expect(adminWrapper.find('[data-testid="v2-group-transfer-owner-usr_member_03"]').exists()).toBe(false)
      await adminWrapper.get('[data-testid="v2-group-member-bot_alpha"]').trigger('contextmenu')
      expect(adminWrapper.find('[data-testid="v2-group-mute-trigger-bot_alpha"]').exists()).toBe(true)

      await adminWrapper.get('[data-testid="v2-rail-tab-settings"]').trigger('click')
      expect(adminWrapper.find('[data-testid="v2-group-name-edit-trigger"]').exists()).toBe(true)
      expect(adminWrapper.find('[data-testid="v2-group-all-muted-toggle"]').exists()).toBe(true)
      expect(adminWrapper.find('[data-testid="v2-group-leave"]').exists()).toBe(true)
      expect(adminWrapper.find('[data-testid="v2-group-dissolve"]').exists()).toBe(false)
      adminWrapper.unmount()

      // 3) MEMBER view (even when individually muted): NO management controls, sees leave ONLY, can still edit nickname
      const memberWrapper = mount(V2RoomRightRail, {
        props: {
          parentRoom: makeGroupRoomView({
            ownerId: 'usr_bob_02',
            myRole: 'MEMBER',
            mySpeakMutedUntil: permanentUntil
          })
        }
      })
      await memberWrapper.get('[data-testid="v2-rail-tab-settings"]').trigger('click')
      expect(memberWrapper.find('[data-testid="v2-group-name-edit-trigger"]').exists()).toBe(false)
      expect(memberWrapper.find('[data-testid="v2-group-all-muted-toggle"]').exists()).toBe(false)
      expect(memberWrapper.find('[data-testid="v2-group-leave"]').exists()).toBe(true)
      expect(memberWrapper.find('[data-testid="v2-group-dissolve"]').exists()).toBe(false)
      await memberWrapper.get('[data-testid="v2-group-my-nickname-edit"]').trigger('click')
      expect(memberWrapper.find('[data-testid="v2-group-my-nickname-input"]').attributes('disabled')).toBeUndefined()

      // Non-owner leave requires confirmation dialog -> POST /leave + emits left-room
      await memberWrapper.get('[data-testid="v2-group-leave"]').trigger('click')
      expect(memberWrapper.find('[data-testid="v2-group-confirm-dialog"]').exists()).toBe(true)
      await memberWrapper.get('[data-testid="v2-group-confirm-ok"]').trigger('click')
      await flushPromises()
      expect(requests.some((r) => r.method === 'POST' && r.path === '/api/v2/rooms/grp_619/leave')).toBe(true)
      expect(memberWrapper.emitted('left-room')).toHaveLength(1)
      memberWrapper.unmount()
    })

    it('disables composer/upload/drop/paste with amber mute banner, respects individual > allMuted without setTimeout, and distinguishes ROOM_MUTED/MEMBER_MUTED/BOT_MUTED in V2ChatPane', async () => {
      const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
      const nowMs = Date.parse('2026-12-25T12:00:00.000Z')
      const futureUntil = '2026-12-25T13:30:00.000Z'

      // 1) Individually muted ADMIN while allMuted=true: individual mute wins, disables all input/upload/drop/paste
      const mutedAdminRoom = makeGroupRoomView({
        ownerId: 'usr_bob_02',
        myRole: 'ADMIN',
        allMuted: true,
        mySpeakMutedUntil: futureUntil
      })
      const timelineWith403s: V2TimelineItem[] = [
        {
          key: 'outbox:c1',
          roomId: 'grp_619',
          messageId: null,
          clientMessageId: 'c1',
          seq: null,
          senderId: 'usr_alice_01',
          senderType: 'HUMAN',
          kind: 'TEXT',
          body: { text: 'msg1' },
          text: 'msg1',
          mentions: [],
          inReplyTo: null,
          committedAt: null,
          createdAtMs: 1,
          isSelf: true,
          status: 'FAILED',
          errorCode: 'ROOM_MUTED'
        },
        {
          key: 'outbox:c2',
          roomId: 'grp_619',
          messageId: null,
          clientMessageId: 'c2',
          seq: null,
          senderId: 'usr_alice_01',
          senderType: 'HUMAN',
          kind: 'TEXT',
          body: { text: 'msg2' },
          text: 'msg2',
          mentions: [],
          inReplyTo: null,
          committedAt: null,
          createdAtMs: 2,
          isSelf: true,
          status: 'FAILED',
          errorCode: 'MEMBER_MUTED'
        },
        {
          key: 'outbox:c3',
          roomId: 'grp_619',
          messageId: null,
          clientMessageId: 'c3',
          seq: null,
          senderId: 'usr_alice_01',
          senderType: 'HUMAN',
          kind: 'TEXT',
          body: { text: '@bot hi' },
          text: '@bot hi',
          mentions: ['bot_alpha'],
          inReplyTo: null,
          committedAt: null,
          createdAtMs: 3,
          isSelf: true,
          status: 'FAILED',
          errorCode: 'BOT_MUTED'
        }
      ]

      const wrapper = mount(V2ChatPane, {
        props: {
          room: mutedAdminRoom,
          timeline: timelineWith403s,
          hasMore: false,
          loadingHistory: false,
          currentUserId: 'usr_alice_01',
          nowMs
        }
      })

      // No auto-unmute setTimeout scheduled
      expect(setTimeoutSpy).not.toHaveBeenCalled()

      const banner = wrapper.get('[data-testid="v2-chat-mute-banner"]')
      expect(banner.text()).toContain('你已被禁言')
      expect(banner.text()).not.toContain('全员禁言')

      expect(wrapper.get('[data-testid="v2-composer-input"]').attributes('disabled')).toBeDefined()
      expect(wrapper.get('[data-testid="v2-composer-send"]').attributes('disabled')).toBeDefined()
      expect(wrapper.get('[data-testid="v2-composer-pick-image"]').attributes('disabled')).toBeDefined()
      expect(wrapper.get('[data-testid="v2-composer-pick-file"]').attributes('disabled')).toBeDefined()

      // Drop & paste blocked
      const dummyFile = new File(['hello'], 'doc.txt', { type: 'text/plain' })
      await wrapper.get('[data-testid="v2-chat-pane"]').trigger('drop', {
        dataTransfer: { files: [dummyFile] }
      })
      await wrapper.get('[data-testid="v2-composer-input"]').trigger('paste', {
        clipboardData: { files: [dummyFile] }
      })
      expect(wrapper.emitted('upload-file')).toBeUndefined()

      // Non-retryable 403 error distinction across ROOM_MUTED, MEMBER_MUTED, BOT_MUTED
      const failedLabels = wrapper.findAll('[data-testid="v2-msg-status-failed"]').map((el) => el.text())
      expect(failedLabels).toEqual([ROOM_MUTED_ERROR_MESSAGE, MEMBER_MUTED_ERROR_MESSAGE, BOT_MUTED_ERROR_MESSAGE])
      expect(failedLabels[2]).toContain('该 Bot 已被禁言')
      expect(failedLabels[2]).not.toContain('你已被')
      expect(wrapper.find('[data-testid="v2-msg-retry-c1"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="v2-msg-retry-c2"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="v2-msg-retry-c3"]').exists()).toBe(false)

      // 2) Recompute after expiry (no timer): ADMIN is unblocked even though allMuted=true
      await wrapper.setProps({ nowMs: Date.parse('2026-12-25T14:00:00.000Z') })
      expect(wrapper.find('[data-testid="v2-chat-mute-banner"]').exists()).toBe(false)
      expect(wrapper.get('[data-testid="v2-composer-input"]').attributes('disabled')).toBeUndefined()

      // 3) Regular MEMBER under allMuted=true: blocked with ROOM_MUTED banner
      await wrapper.setProps({
        room: makeGroupRoomView({ ownerId: 'usr_bob_02', myRole: 'MEMBER', allMuted: true, mySpeakMutedUntil: null })
      })
      expect(wrapper.get('[data-testid="v2-chat-mute-banner"]').text()).toContain('当前已开启全员禁言')
      expect(wrapper.get('[data-testid="v2-composer-input"]').attributes('disabled')).toBeDefined()

      // 4) Permanent individual mute banner
      await wrapper.setProps({
        room: makeGroupRoomView({
          ownerId: 'usr_bob_02',
          myRole: 'MEMBER',
          allMuted: true,
          mySpeakMutedUntil: '9999-12-31T00:00:00Z'
        })
      })
      expect(wrapper.get('[data-testid="v2-chat-mute-banner"]').text()).toContain('永久禁言')

      wrapper.unmount()
    })
  })

  // =========================================================================
  // Group 3 — Store tests (chat.ts)
  // =========================================================================
  describe('Group 3: chatStore WS events (ROOM_DISSOLVED, ROOM_UPDATED) & 403 mute handling', () => {
    it('immediately evicts local room/messages/pendingReply and clears activeRoomId on ROOM_DISSOLVED', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const chatStore = useV2ChatStore()
      sessionStore.bindPlatform(platform)

      platform.mockControls!.setHttpHandler((req) => {
        if (req.method === 'GET' && req.path === '/api/v2/rooms') {
          return { items: [makeRoomSummary({ roomId: 'grp_dissolve' })], nextCursor: null }
        }
        if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_dissolve/messages') {
          return {
            roomId: 'grp_dissolve',
            memberEpoch: '1',
            membershipVersion: '1',
            roomLastSeq: '1',
            readSeq: '1',
            messages: [
              {
                messageId: 'm_1',
                seq: '1',
                senderId: 'usr_alice_01',
                senderType: 'HUMAN',
                kind: 'TEXT',
                body: { text: 'hello' },
                mentions: [],
                inReplyTo: null,
                committedAt: '2026-12-25T10:00:00.000Z'
              }
            ],
            activeRuns: [],
            hasMore: false
          }
        }
        if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_dissolve/members') {
          return {
            roomId: 'grp_dissolve',
            membershipVersion: '1',
            items: [makeMember({ userId: 'usr_alice_01', role: 'OWNER' })],
            nextCursor: null
          }
        }
        return { items: [], nextCursor: null }
      })

      await sessionStore.login({ username: 'alice', password: 'password123' })
      await chatStore.syncRooms()
      await chatStore.selectRoom('grp_dissolve')
      chatStore.setPendingReply('grp_dissolve', {
        key: 'msg:m_1',
        roomId: 'grp_dissolve',
        messageId: 'm_1',
        clientMessageId: null,
        seq: '1',
        senderId: 'usr_alice_01',
        senderType: 'HUMAN',
        kind: 'TEXT',
        body: { text: 'hello' },
        text: 'hello',
        mentions: [],
        inReplyTo: null,
        committedAt: '2026-12-25T10:00:00.000Z',
        createdAtMs: 1,
        isSelf: true,
        status: 'SENT',
        errorCode: null
      })

      expect(chatStore.activeRoomId).toBe('grp_dissolve')
      expect(chatStore.roomsById.grp_dissolve).toBeDefined()
      expect(chatStore.messagesByRoom.grp_dissolve?.length).toBe(1)
      expect(chatStore.pendingReplyByRoom.grp_dissolve).toBeDefined()

      // Simulate WS rooms.changed with reason: ROOM_DISSOLVED
      const epoch = platform.sessionEpoch.current
      await chatStore.handleRoomsChanged(
        { roomId: 'grp_dissolve', reason: 'ROOM_DISSOLVED', membershipVersion: '2' },
        epoch
      )

      expect(chatStore.activeRoomId).toBeNull()
      expect(chatStore.roomsById.grp_dissolve).toBeUndefined()
      expect(chatStore.messagesByRoom.grp_dissolve).toBeUndefined()
      expect(chatStore.membersByRoom.grp_dissolve).toBeUndefined()
      expect(chatStore.pendingReplyByRoom.grp_dissolve).toBeUndefined()
      const storedRooms = await platform.storage.listRooms(epoch)
      expect(storedRooms.find((r) => r.roomId === 'grp_dissolve')).toBeUndefined()
    })

    it('refreshes rooms and active room members on ROOM_UPDATED to pick up role, allMuted, speakMutedUntil, and ownerId', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const chatStore = useV2ChatStore()
      sessionStore.bindPlatform(platform)

      let serverRoom = makeRoomSummary({
        roomId: 'grp_live',
        ownerId: 'usr_alice_01',
        myRole: 'OWNER',
        allMuted: false,
        mySpeakMutedUntil: null
      })
      let serverMembers: RoomMemberDto[] = [
        makeMember({ userId: 'usr_alice_01', role: 'OWNER' }),
        makeMember({ userId: 'usr_bob_02', role: 'MEMBER', speakMutedUntil: null })
      ]

      platform.mockControls!.setHttpHandler((req) => {
        if (req.method === 'GET' && req.path === '/api/v2/rooms') {
          return { items: [serverRoom], nextCursor: null }
        }
        if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_live/messages') {
          return {
            roomId: 'grp_live',
            memberEpoch: '1',
            membershipVersion: '1',
            roomLastSeq: '0',
            readSeq: '0',
            messages: [],
            activeRuns: [],
            hasMore: false
          }
        }
        if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_live/members') {
          return { roomId: 'grp_live', membershipVersion: '2', items: serverMembers, nextCursor: null }
        }
        return { items: [], nextCursor: null }
      })

      await sessionStore.login({ username: 'alice', password: 'password123' })
      await chatStore.syncRooms()
      await chatStore.selectRoom('grp_live')
      await flushPromises()

      // Backend updates room state (owner transferred, allMuted enabled, member muted)
      const mutedUntil = '2099-05-01T00:00:00.000Z'
      serverRoom = makeRoomSummary({
        roomId: 'grp_live',
        ownerId: 'usr_bob_02',
        myRole: 'ADMIN',
        allMuted: true,
        mySpeakMutedUntil: mutedUntil,
        membershipVersion: '5'
      })
      serverMembers = [
        makeMember({ userId: 'usr_bob_02', role: 'OWNER' }),
        makeMember({ userId: 'usr_alice_01', role: 'ADMIN', speakMutedUntil: mutedUntil })
      ]

      await chatStore.handleRoomsChanged(
        { roomId: 'grp_live', reason: 'ROOM_UPDATED', membershipVersion: '5' },
        platform.sessionEpoch.current
      )

      expect(chatStore.roomsById.grp_live.ownerId).toBe('usr_bob_02')
      expect(chatStore.roomsById.grp_live.myRole).toBe('ADMIN')
      expect(chatStore.roomsById.grp_live.allMuted).toBe(true)
      expect(chatStore.roomsById.grp_live.mySpeakMutedUntil).toBe(mutedUntil)
      expect(chatStore.membersByRoom.grp_live.find((m) => m.userId === 'usr_alice_01')?.role).toBe('ADMIN')
      expect(chatStore.membersByRoom.grp_live.find((m) => m.userId === 'usr_alice_01')?.speakMutedUntil).toBe(
        mutedUntil
      )
    })

    it('marks 403 ROOM_MUTED/MEMBER_MUTED non-retryable and triggers syncRooms, while 403 BOT_MUTED stays non-retryable without marking user muted', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      const chatStore = useV2ChatStore()
      sessionStore.bindPlatform(platform)

      let listRoomsCalls = 0
      let sendFailCode: 'ROOM_MUTED' | 'MEMBER_MUTED' | 'BOT_MUTED' = 'ROOM_MUTED'
      let sendPostCalls = 0

      platform.mockControls!.setHttpHandler((req) => {
        if (req.method === 'GET' && req.path === '/api/v2/rooms') {
          listRoomsCalls += 1
          return {
            items: [
              makeRoomSummary({
                roomId: 'grp_mute_403',
                ownerId: 'usr_bob_02',
                myRole: 'MEMBER',
                allMuted: sendFailCode === 'ROOM_MUTED',
                mySpeakMutedUntil: sendFailCode === 'MEMBER_MUTED' ? '2099-01-01T00:00:00.000Z' : null
              })
            ],
            nextCursor: null
          }
        }
        if (req.method === 'POST' && req.path === '/api/v2/rooms/grp_mute_403/attachments/presign') {
          throw new V2HttpError(403, sendFailCode, sendFailCode, 'req_presign_muted')
        }
        if (req.method === 'POST' && req.path === '/api/v2/rooms/grp_mute_403/messages') {
          sendPostCalls += 1
          throw new V2HttpError(403, sendFailCode, sendFailCode, `req_${sendPostCalls}`)
        }
        return { items: [], nextCursor: null }
      })

      await sessionStore.login({ username: 'alice', password: 'password123' })
      await chatStore.syncRooms()
      const baseListRoomsCalls = listRoomsCalls

      // 1) ROOM_MUTED -> triggers syncRooms, retry blocked without hitting HTTP
      const cid1 = '11111111-1111-4111-8111-111111111111'
      await expect(chatStore.sendTextMessage('grp_mute_403', 'hi', { clientMessageId: cid1 })).rejects.toMatchObject({
        status: 403,
        code: 'ROOM_MUTED'
      })
      await flushPromises()
      expect(listRoomsCalls).toBe(baseListRoomsCalls + 1)
      const postsBeforeRetry1 = sendPostCalls
      await expect(chatStore.retryOutboxMessage('grp_mute_403', cid1)).rejects.toMatchObject({
        status: 403,
        code: 'ROOM_MUTED'
      })
      expect(sendPostCalls).toBe(postsBeforeRetry1)

      // 2) Attachment presign 403 MEMBER_MUTED -> triggers syncRooms
      sendFailCode = 'MEMBER_MUTED'
      const callsBeforeUpload = listRoomsCalls
      await expect(
        chatStore.sendAttachmentMessage('grp_mute_403', {
          id: 'picked_a',
          name: 'a.txt',
          mimeType: 'text/plain',
          byteSize: 5,
          webFile: new File(['hello'], 'a.txt', { type: 'text/plain' })
        })
      ).rejects.toMatchObject({ status: 403, code: 'MEMBER_MUTED' })
      await flushPromises()
      expect(listRoomsCalls).toBe(callsBeforeUpload + 1)

      // 3) BOT_MUTED -> stays non-retryable, does NOT trigger syncRooms, does NOT falsely mark current user muted
      sendFailCode = 'BOT_MUTED'
      // Reset local room to unmuted first
      chatStore.roomsById = {
        ...chatStore.roomsById,
        grp_mute_403: {
          ...chatStore.roomsById.grp_mute_403,
          allMuted: false,
          mySpeakMutedUntil: null
        }
      }
      const callsBeforeBotMuted = listRoomsCalls
      const cid3 = '33333333-3333-4333-8333-333333333333'
      await expect(
        chatStore.sendTextMessage('grp_mute_403', '@bot hello', {
          clientMessageId: cid3,
          mentions: ['bot_alpha']
        })
      ).rejects.toMatchObject({ status: 403, code: 'BOT_MUTED' })
      await flushPromises()
      expect(listRoomsCalls).toBe(callsBeforeBotMuted)
      expect(chatStore.roomsById.grp_mute_403.mySpeakMutedUntil).toBeNull()
      expect(chatStore.roomsById.grp_mute_403.allMuted).toBe(false)
      const postsBeforeRetry3 = sendPostCalls
      await expect(chatStore.retryOutboxMessage('grp_mute_403', cid3)).rejects.toMatchObject({
        status: 403,
        code: 'BOT_MUTED'
      })
      expect(sendPostCalls).toBe(postsBeforeRetry3)
    })
  })
})
