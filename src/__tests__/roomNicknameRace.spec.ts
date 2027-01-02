import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import V2RoomRightRail from '@/components/V2RoomRightRail.vue'
import { resetV2CoreContextForTest } from '@/core/context'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2SessionStore } from '@/core/stores/session'
import type { RoomMemberDto, RoomSummaryDto } from '@/core/types'
import { createPlatformContainer, type PlatformContainer } from '@/platform'
import { createWebHttpPort } from '@/platform/web/webHttpPort'

const ROOM_A_ID = 'r_361647a3-d2a2-4d33-80d9-6105ab3ed688'
const ROOM_B_ID = 'r_782941b4-e3b3-4e44-91ea-7216bc4fe799'
const MEMBER_ID = 'usr_541_member'
const MEMBER_USERNAME = '541-3db62ac6-member'
const OWNER_ID = 'usr_541_owner'

function jsonResponse(status: number, body: unknown, requestId = 'req_mock'): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'X-Request-Id': requestId
    }
  })
}

function createDeferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

interface RecordedFetch {
  method: string
  url: string
  rawBody: string | null
  parsedBody: unknown
  responseStatus: number
  responseBody: unknown
}

interface HarnessOptions {
  initialNicknames?: Record<string, string | null>
  extraRoomIds?: string[]
  patchNicknameTransform?: (roomId: string, submitted: string) => string | null
}

function createH5Harness(options: HarnessOptions = {}) {
  const base = createPlatformContainer({
    mode: 'mock',
    runtimePlatform: 'web',
    mockOptions: {
      accounts: [
        {
          id: MEMBER_ID,
          username: MEMBER_USERNAME,
          password: 'password123',
          displayName: 'T02 Member',
          avatarUrl: null
        }
      ]
    }
  })

  const roomIds = [ROOM_A_ID, ...(options.extraRoomIds ?? [])]
  const serverNicknames: Record<string, string | null> = {}
  for (const id of roomIds) {
    serverNicknames[id] = options.initialNicknames?.[id] ?? null
  }

  let deferMembersForRoom: string | null = null
  const pendingMembersFetches: Array<{ roomId: string; release: () => void }> = []
  let deferPatchForRoom: string | null = null
  const pendingPatchFetches: Array<{ roomId: string; resolve: () => void }> = []
  const recordedFetches: RecordedFetch[] = []

  const buildRoomSummary = (roomId: string): RoomSummaryDto => ({
    roomId,
    roomType: 'GROUP',
    peerUserId: null,
    name: roomId === ROOM_A_ID ? 'T02 Group A' : 'T02 Group B',
    avatarUrl: null,
    ownerId: OWNER_ID,
    updatedAt: '2026-12-12T10:00:00.000Z',
    memberEpoch: '1',
    membershipVersion: '2',
    roomLastSeq: '5',
    readSeq: '5',
    pinned: false,
    muted: false,
    remark: null,
    previewMessage: null,
    visibleUnreadCount: 0
  })

  const buildMembers = (roomId: string): RoomMemberDto[] => [
    {
      userId: OWNER_ID,
      role: 'OWNER',
      memberEpoch: '1',
      nicknameInRoom: null,
      user: {
        id: OWNER_ID,
        username: '541-owner',
        displayName: 'T02 Owner',
        avatarUrl: null,
        accountType: 'HUMAN'
      }
    },
    {
      userId: MEMBER_ID,
      role: 'MEMBER',
      memberEpoch: '1',
      nicknameInRoom: serverNicknames[roomId] ?? null,
      user: {
        id: MEMBER_ID,
        username: MEMBER_USERNAME,
        displayName: 'T02 Member',
        avatarUrl: null,
        accountType: 'HUMAN'
      }
    }
  ]

  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input)
    const method = (init?.method ?? 'GET').toUpperCase()
    const rawBody = typeof init?.body === 'string' ? init.body : null
    const parsedBody = rawBody ? JSON.parse(rawBody) : undefined
    const reqId = ((init?.headers as Record<string, string> | undefined)?.['X-Request-Id'] ?? 'req_mock') as string

    if (method === 'GET' && url.startsWith('/api/v2/rooms?')) {
      const payload = { items: roomIds.map(buildRoomSummary), nextCursor: null }
      recordedFetches.push({ method, url, rawBody, parsedBody, responseStatus: 200, responseBody: payload })
      return jsonResponse(200, payload, reqId)
    }

    const membersMatch = url.match(/^\/api\/v2\/rooms\/([^/?]+)\/members(?:\?.*)?$/)
    if (method === 'GET' && membersMatch) {
      const targetRoomId = decodeURIComponent(membersMatch[1])
      if (deferMembersForRoom === targetRoomId || deferMembersForRoom === '*') {
        deferMembersForRoom = null
        const gate = createDeferred<void>()
        pendingMembersFetches.push({ roomId: targetRoomId, release: () => gate.resolve() })
        await gate.promise
      }
      const payload = {
        roomId: targetRoomId,
        membershipVersion: '2',
        items: buildMembers(targetRoomId),
        nextCursor: null
      }
      recordedFetches.push({ method, url, rawBody, parsedBody, responseStatus: 200, responseBody: payload })
      return jsonResponse(200, payload, reqId)
    }

    const patchMatch = url.match(/^\/api\/v2\/rooms\/([^/?]+)\/members\/me$/)
    if (method === 'PATCH' && patchMatch) {
      const targetRoomId = decodeURIComponent(patchMatch[1])
      if (deferPatchForRoom === targetRoomId || deferPatchForRoom === '*') {
        deferPatchForRoom = null
        const gate = createDeferred<void>()
        pendingPatchFetches.push({
          roomId: targetRoomId,
          resolve: () => gate.resolve()
        })
        await gate.promise
      }
      const body = parsedBody as { memberEpoch: string; nicknameInRoom: string }
      const nextNickname = options.patchNicknameTransform
        ? options.patchNicknameTransform(targetRoomId, body.nicknameInRoom)
        : body.nicknameInRoom.trim() === ''
          ? null
          : body.nicknameInRoom.trim()
      serverNicknames[targetRoomId] = nextNickname
      const payload = {
        roomId: targetRoomId,
        memberEpoch: body.memberEpoch,
        nicknameInRoom: nextNickname
      }
      recordedFetches.push({ method, url, rawBody, parsedBody, responseStatus: 200, responseBody: payload })
      return jsonResponse(200, payload, reqId)
    }

    if (url.startsWith('/api/v2/contacts')) return jsonResponse(200, { items: [], nextCursor: null }, reqId)
    if (url.startsWith('/api/v2/notifications')) return jsonResponse(200, { items: [], nextCursor: null }, reqId)
    if (url.startsWith('/api/v2/blocks')) return jsonResponse(200, { items: [] }, reqId)
    return jsonResponse(200, {}, reqId)
  })

  const webHttp = createWebHttpPort({
    apiBaseUrl: '/api/v2',
    sessionEpoch: base.sessionEpoch,
    getSessionSnapshot: () => ({
      accountId: MEMBER_ID,
      sessionId: 'sess_h5_541',
      csrfToken: 'csrf_h5_541'
    }),
    refreshCsrfSession: async () => ({
      accountId: MEMBER_ID,
      sessionId: 'sess_h5_541',
      csrfToken: 'csrf_h5_541'
    }),
    fetchImpl: fetchImpl as unknown as typeof fetch
  })

  const platform: PlatformContainer = {
    ...base,
    http: webHttp
  }

  return {
    platform,
    recordedFetches,
    getServerNickname: (roomId = ROOM_A_ID) => serverNicknames[roomId] ?? null,
    deferNextMembersFetch: (roomId = '*') => {
      deferMembersForRoom = roomId
    },
    releasePendingMembersFetches: (roomId?: string) => {
      for (let i = pendingMembersFetches.length - 1; i >= 0; i -= 1) {
        if (!roomId || pendingMembersFetches[i].roomId === roomId) {
          const [entry] = pendingMembersFetches.splice(i, 1)
          entry.release()
        }
      }
    },
    deferNextPatchFetch: (roomId = '*') => {
      deferPatchForRoom = roomId
    },
    resolvePendingPatchFetches: (roomId?: string) => {
      for (let i = pendingPatchFetches.length - 1; i >= 0; i -= 1) {
        if (!roomId || pendingPatchFetches[i].roomId === roomId) {
          const [entry] = pendingPatchFetches.splice(i, 1)
          entry.resolve()
        }
      }
    }
  }
}

describe('V2RoomRightRail / V2GroupRoomSettings group nickname clear & async refresh race regressions (#541)', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetV2CoreContextForTest()
  })

  it('Control: clearing a set nickname sends PATCH {"memberEpoch":"1","nicknameInRoom":""} and renders clear feedback', async () => {
    const harness = createH5Harness({ initialNicknames: { [ROOM_A_ID]: 'QA-T02-Ning' } })
    const sessionStore = useV2SessionStore()
    const chatStore = useV2ChatStore()
    sessionStore.bindPlatform(harness.platform)
    await sessionStore.login({ username: MEMBER_USERNAME, password: 'password123' })
    await flushPromises()

    const room = chatStore.sortedRooms.find((r) => r.roomId === ROOM_A_ID)!
    const wrapper = mount(V2RoomRightRail, { props: { parentRoom: room } })
    await flushPromises()
    await wrapper.get('[data-testid="v2-rail-tab-settings"]').trigger('click')
    await flushPromises()

    await wrapper.get('[data-testid="v2-group-my-nickname-edit"]').trigger('click')
    const input = wrapper.get<HTMLInputElement>('[data-testid="v2-group-my-nickname-input"]')
    expect(input.element.value).toBe('QA-T02-Ning')

    await input.setValue('')
    await wrapper.get('[data-testid="v2-group-my-nickname-save"]').trigger('click')
    await flushPromises()

    const patchCalls = harness.recordedFetches.filter((r) => r.method === 'PATCH' && r.url.endsWith('/members/me'))
    expect(patchCalls).toHaveLength(1)
    expect(patchCalls[0].rawBody).toBe('{"memberEpoch":"1","nicknameInRoom":""}')
    expect(harness.getServerNickname(ROOM_A_ID)).toBeNull()
    expect(wrapper.get('[data-testid="v2-settings-feedback"]').text()).toContain('群昵称已清空，恢复个人昵称展示')

    wrapper.unmount()
  })

  it('Race A: post-set WS rooms.changed (MEMBER_PROFILE_CHANGED) -> loadRoomMembers does not overwrite cleared input', async () => {
    const harness = createH5Harness({ initialNicknames: { [ROOM_A_ID]: null } })
    const sessionStore = useV2SessionStore()
    const chatStore = useV2ChatStore()
    sessionStore.bindPlatform(harness.platform)
    await sessionStore.login({ username: MEMBER_USERNAME, password: 'password123' })
    await flushPromises()

    const room = chatStore.sortedRooms.find((r) => r.roomId === ROOM_A_ID)!
    const wrapper = mount(V2RoomRightRail, { props: { parentRoom: room } })
    await flushPromises()
    await wrapper.get('[data-testid="v2-rail-tab-settings"]').trigger('click')
    await flushPromises()

    await wrapper.get('[data-testid="v2-group-my-nickname-edit"]').trigger('click')
    await wrapper.get<HTMLInputElement>('[data-testid="v2-group-my-nickname-input"]').setValue('QA-T02-Ning')
    await wrapper.get('[data-testid="v2-group-my-nickname-save"]').trigger('click')
    await flushPromises()
    expect(harness.getServerNickname(ROOM_A_ID)).toBe('QA-T02-Ning')
    expect(wrapper.get('[data-testid="v2-settings-feedback"]').text()).toContain('群昵称已更新')

    harness.deferNextMembersFetch(ROOM_A_ID)
    harness.platform.mockControls!.simulateIncomingFrame({
      v: 2,
      type: 'rooms.changed',
      payload: { roomId: ROOM_A_ID, reason: 'MEMBER_PROFILE_CHANGED' }
    })
    await flushPromises()

    await wrapper.get('[data-testid="v2-group-my-nickname-edit"]').trigger('click')
    const input = wrapper.get<HTMLInputElement>('[data-testid="v2-group-my-nickname-input"]')
    await input.setValue('')
    expect(input.element.value).toBe('')

    harness.releasePendingMembersFetches(ROOM_A_ID)
    await flushPromises()
    expect(input.element.value).toBe('')

    await wrapper.get('[data-testid="v2-group-my-nickname-save"]').trigger('click')
    await flushPromises()

    const patchCalls = harness.recordedFetches.filter((r) => r.method === 'PATCH' && r.url.endsWith('/members/me'))
    expect(patchCalls).toHaveLength(2)
    expect(patchCalls[1].responseStatus).toBe(200)
    expect(patchCalls[1].rawBody).toBe('{"memberEpoch":"1","nicknameInRoom":""}')
    expect(harness.getServerNickname(ROOM_A_ID)).toBeNull()
    expect(wrapper.get('[data-testid="v2-settings-feedback"]').text()).toContain('群昵称已清空，恢复个人昵称展示')

    wrapper.unmount()
  })

  it('Race B: H5 mobile-layout remount initializes synchronously and in-flight onMounted GET /members does not overwrite cleared input', async () => {
    const harness = createH5Harness({ initialNicknames: { [ROOM_A_ID]: 'QA-T02-Ning' } })
    const sessionStore = useV2SessionStore()
    const chatStore = useV2ChatStore()
    sessionStore.bindPlatform(harness.platform)
    await sessionStore.login({ username: MEMBER_USERNAME, password: 'password123' })
    await flushPromises()

    await chatStore.loadRoomMembers(ROOM_A_ID, { reset: true })
    expect(chatStore.membersByRoom[ROOM_A_ID].find((m) => m.userId === MEMBER_ID)?.nicknameInRoom).toBe('QA-T02-Ning')

    harness.deferNextMembersFetch(ROOM_A_ID)
    const room = chatStore.sortedRooms.find((r) => r.roomId === ROOM_A_ID)!
    const wrapper = mount(V2RoomRightRail, { props: { parentRoom: room, desktopLayout: false } })
    await wrapper.get('[data-testid="v2-rail-tab-settings"]').trigger('click')

    await wrapper.get('[data-testid="v2-group-my-nickname-edit"]').trigger('click')
    const input = wrapper.get<HTMLInputElement>('[data-testid="v2-group-my-nickname-input"]')
    expect(input.element.value).toBe('QA-T02-Ning')

    await input.setValue('')
    expect(input.element.value).toBe('')

    harness.releasePendingMembersFetches(ROOM_A_ID)
    await flushPromises()
    expect(input.element.value).toBe('')

    await wrapper.get('[data-testid="v2-group-my-nickname-save"]').trigger('click')
    await flushPromises()

    const patchCalls = harness.recordedFetches.filter((r) => r.method === 'PATCH' && r.url.endsWith('/members/me'))
    expect(patchCalls).toHaveLength(1)
    expect(patchCalls[0].responseStatus).toBe(200)
    expect(patchCalls[0].rawBody).toBe('{"memberEpoch":"1","nicknameInRoom":""}')
    expect(harness.getServerNickname(ROOM_A_ID)).toBeNull()
    expect(wrapper.get('[data-testid="v2-settings-feedback"]').text()).toContain('群昵称已清空，恢复个人昵称展示')

    wrapper.unmount()
  })

  it('Room-switch & stale-response isolation: switching Room A -> Room B while Room A PATCH is in flight isolates input, dirty flag, button state, and feedback', async () => {
    const harness = createH5Harness({
      initialNicknames: { [ROOM_A_ID]: 'NickA', [ROOM_B_ID]: 'NickB' },
      extraRoomIds: [ROOM_B_ID]
    })
    const sessionStore = useV2SessionStore()
    const chatStore = useV2ChatStore()
    sessionStore.bindPlatform(harness.platform)
    await sessionStore.login({ username: MEMBER_USERNAME, password: 'password123' })
    await flushPromises()

    await chatStore.loadRoomMembers(ROOM_A_ID, { reset: true })
    await chatStore.loadRoomMembers(ROOM_B_ID, { reset: true })

    const roomA = chatStore.sortedRooms.find((r) => r.roomId === ROOM_A_ID)!
    const roomB = chatStore.sortedRooms.find((r) => r.roomId === ROOM_B_ID)!
    const wrapper = mount(V2RoomRightRail, { props: { parentRoom: roomA } })
    await flushPromises()
    await wrapper.get('[data-testid="v2-rail-tab-settings"]').trigger('click')
    await flushPromises()

    await wrapper.get('[data-testid="v2-group-my-nickname-edit"]').trigger('click')
    const inputA = wrapper.get<HTMLInputElement>('[data-testid="v2-group-my-nickname-input"]')
    const saveBtnA = wrapper.get<HTMLButtonElement>('[data-testid="v2-group-my-nickname-save"]')
    expect(inputA.element.value).toBe('NickA')

    harness.deferNextPatchFetch(ROOM_A_ID)
    await inputA.setValue('DraftA')
    await saveBtnA.trigger('click')
    expect(saveBtnA.element.disabled).toBe(true)

    // Duplicate click while in-flight is ignored
    await saveBtnA.trigger('click')

    // Switch to Room B before Room A PATCH resolves; defer Room B's refresh to also verify dirty guard in Room B
    harness.deferNextMembersFetch(ROOM_B_ID)
    await wrapper.setProps({ parentRoom: roomB })
    await wrapper.get('[data-testid="v2-rail-tab-settings"]').trigger('click')
    await wrapper.get('[data-testid="v2-group-my-nickname-edit"]').trigger('click')

    const inputB = wrapper.get<HTMLInputElement>('[data-testid="v2-group-my-nickname-input"]')
    const saveBtnB = wrapper.get<HTMLButtonElement>('[data-testid="v2-group-my-nickname-save"]')
    expect(inputB.element.value).toBe('NickB')
    expect(saveBtnB.element.disabled).toBe(false)
    expect(wrapper.find('[data-testid="v2-settings-feedback"]').exists()).toBe(false)

    // User starts editing Room B nickname
    await inputB.setValue('DraftB')
    expect(inputB.element.value).toBe('DraftB')

    // Room A's stale PATCH now resolves
    harness.resolvePendingPatchFetches(ROOM_A_ID)
    await flushPromises()

    // Room B UI state must remain completely isolated from Room A's late response
    expect(inputB.element.value).toBe('DraftB')
    expect(saveBtnB.element.disabled).toBe(false)
    expect(wrapper.find('[data-testid="v2-settings-feedback"]').exists()).toBe(false)

    // Room B's dirty flag was NOT cleared by Room A's response, so Room B's pending GET /members does not overwrite DraftB
    harness.releasePendingMembersFetches(ROOM_B_ID)
    await flushPromises()
    expect(inputB.element.value).toBe('DraftB')

    // Store state updated ONLY Room A without mutating Room B
    expect(chatStore.membersByRoom[ROOM_A_ID].find((m) => m.userId === MEMBER_ID)?.nicknameInRoom).toBe('DraftA')
    expect(chatStore.membersByRoom[ROOM_B_ID].find((m) => m.userId === MEMBER_ID)?.nicknameInRoom).toBe('NickB')

    // Saving Room B now works independently
    await saveBtnB.trigger('click')
    await flushPromises()
    expect(harness.getServerNickname(ROOM_B_ID)).toBe('DraftB')
    expect(wrapper.get('[data-testid="v2-settings-feedback"]').text()).toContain('群昵称已更新')

    wrapper.unmount()
  })

  it('Authoritative response feedback: derives feedback and input strictly from server res.nicknameInRoom', async () => {
    const harness = createH5Harness({
      initialNicknames: { [ROOM_A_ID]: null },
      patchNicknameTransform: (_roomId, submitted) => {
        if (submitted === 'client-draft') return 'ServerCanonicalNick'
        if (submitted === 'server-returns-empty') return ''
        return submitted.trim() || null
      }
    })
    const sessionStore = useV2SessionStore()
    const chatStore = useV2ChatStore()
    sessionStore.bindPlatform(harness.platform)
    await sessionStore.login({ username: MEMBER_USERNAME, password: 'password123' })
    await flushPromises()

    const room = chatStore.sortedRooms.find((r) => r.roomId === ROOM_A_ID)!
    const wrapper = mount(V2RoomRightRail, { props: { parentRoom: room } })
    await flushPromises()
    await wrapper.get('[data-testid="v2-rail-tab-settings"]').trigger('click')
    await flushPromises()

    // Non-empty authoritative server response -> updates display/input to server value & shows updated toast
    await wrapper.get('[data-testid="v2-group-my-nickname-edit"]').trigger('click')
    await wrapper.get<HTMLInputElement>('[data-testid="v2-group-my-nickname-input"]').setValue('client-draft')
    await wrapper.get('[data-testid="v2-group-my-nickname-save"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="v2-settings-feedback"]').text()).toContain('群昵称已更新')
    await wrapper.get('[data-testid="v2-group-my-nickname-edit"]').trigger('click')
    expect(wrapper.get<HTMLInputElement>('[data-testid="v2-group-my-nickname-input"]').element.value).toBe(
      'ServerCanonicalNick'
    )

    // Empty-string authoritative server response -> clears value & shows cleared toast even when draft was non-empty
    await wrapper.get<HTMLInputElement>('[data-testid="v2-group-my-nickname-input"]').setValue('server-returns-empty')
    await wrapper.get('[data-testid="v2-group-my-nickname-save"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="v2-settings-feedback"]').text()).toContain('群昵称已清空，恢复个人昵称展示')
    await wrapper.get('[data-testid="v2-group-my-nickname-edit"]').trigger('click')
    expect(wrapper.get<HTMLInputElement>('[data-testid="v2-group-my-nickname-input"]').element.value).toBe('')

    // Null authoritative server response -> clears value & shows cleared toast
    await wrapper.get<HTMLInputElement>('[data-testid="v2-group-my-nickname-input"]').setValue('   ')
    await wrapper.get('[data-testid="v2-group-my-nickname-save"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="v2-settings-feedback"]').text()).toContain('群昵称已清空，恢复个人昵称展示')

    wrapper.unmount()
  })
})
