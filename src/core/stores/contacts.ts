import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { getV2CoreContext, registerV2EpochResetHandler } from '@/core/context'
import { mergeNotificationsByVersion, parseSeqBigInt } from '@/core/seq'
import { emitStoreEventAsync, emitStoreEventSync } from '@/core/stores/storeEvents'
import {
  type ContactItemDto,
  type ContactRequestDecision,
  isBotAccount,
  type NotificationItemDto,
  type NotificationsChangedFramePayload,
  type RoomInviteDecision
} from '@/core/types'
import type { PublicUser } from '@/platform/contracts/auth'
import { SessionEpochStaleError, V2HttpError } from '@/platform/contracts/http'
import type { LocalContactRecord } from '@/platform/contracts/storage'

const MAX_REFRESH_GAP_PAGES = 20
const BLOCKED_USERS_META_KEY = 'v2_blocked_user_ids'

export const useV2ContactsStore = defineStore('v2-contacts', () => {
  const contacts = ref<ContactItemDto[]>([])
  const usersById = ref<Record<string, PublicUser>>({})
  const searchResults = ref<PublicUser[]>([])
  const searchNextCursor = ref<string | null>(null)
  const notifications = ref<NotificationItemDto[]>([])
  const notificationsNextCursor = ref<string | null>(null)
  const notificationsHasMore = ref(false)
  // #651 D1：独立待处理好友通知状态，与全量 notifications 严格隔离（严禁覆盖系统通知中心）
  const pendingContactRequests = ref<NotificationItemDto[]>([])
  const loadingPendingContactRequests = ref(false)
  const blockedUserIds = ref<string[]>([])
  const loadingContacts = ref(false)
  const loadingNotifications = ref(false)
  const searchingUsers = ref(false)

  let contactsSyncGen = 0
  let contactsMutationSeq = 0
  let searchGen = 0
  let notificationsGen = 0
  let notificationsLoadSeq = 0
  let pendingContactRequestsGen = 0

  const unreadNotificationCount = computed(
    () => notifications.value.filter((item) => item.seenAt === null || item.status === 'PENDING').length
  )

  const pendingContactRequestCount = computed(() => pendingContactRequests.value.length)

  const contactByUserId = computed<Record<string, ContactItemDto>>(() => {
    const map: Record<string, ContactItemDto> = {}
    for (const item of contacts.value) {
      map[item.user.id] = item
    }
    return map
  })

  const cacheUsers = (users: PublicUser[]) => {
    if (users.length === 0) return
    const next = { ...usersById.value }
    for (const user of users) {
      next[user.id] = user
    }
    usersById.value = next
  }

  const toLocalContacts = (items: ContactItemDto[], blockedSet: Set<string>): LocalContactRecord[] => {
    const now = Date.now()
    return items.map((item) => ({
      userId: item.user.id,
      username: item.user.username,
      displayName: item.user.displayName,
      avatarUrl: item.user.avatarUrl,
      accountType: item.user.accountType,
      remark: item.remark ?? null,
      blocked: blockedSet.has(item.user.id),
      updatedAt: now
    }))
  }

  const hydrateFromStorage = async (expectedEpoch?: number): Promise<void> => {
    const ctx = getV2CoreContext()
    const epoch = expectedEpoch ?? ctx.platform.sessionEpoch.current
    if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return
    const startMutationSeq = contactsMutationSeq
    try {
      const [stored, rawBlocked] = await Promise.all([
        ctx.platform.storage.listContacts(epoch),
        ctx.platform.storage.getMeta(BLOCKED_USERS_META_KEY, epoch).catch(() => null)
      ])
      if (!ctx.platform.sessionEpoch.isCurrent(epoch) || contactsMutationSeq !== startMutationSeq) return
      const restored: ContactItemDto[] = stored.map((row) => ({
        user: {
          id: row.userId,
          username: row.username,
          displayName: row.displayName,
          avatarUrl: row.avatarUrl,
          accountType: row.accountType
        },
        remark: row.remark
      }))
      contacts.value = restored
      cacheUsers(restored.map((item) => item.user))

      let restoredBlocked: string[] = []
      let hasValidBlockedMeta = false
      if (rawBlocked !== null) {
        try {
          const parsed = JSON.parse(rawBlocked)
          if (Array.isArray(parsed)) {
            restoredBlocked = parsed.filter((id): id is string => typeof id === 'string' && id.length > 0)
            hasValidBlockedMeta = true
          }
        } catch {
          // ignore corrupted meta and fall back to contact rows
        }
      }
      if (!hasValidBlockedMeta) {
        restoredBlocked = stored.filter((row) => row.blocked).map((row) => row.userId)
      }
      blockedUserIds.value = Array.from(new Set(restoredBlocked))
    } catch (error) {
      if (error instanceof SessionEpochStaleError) return
      throw error
    }
  }

  const syncContacts = async (expectedEpoch?: number): Promise<ContactItemDto[]> => {
    const ctx = getV2CoreContext()
    const epoch = expectedEpoch ?? ctx.platform.sessionEpoch.current
    if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return []
    const gen = ++contactsSyncGen
    const startMutationSeq = contactsMutationSeq
    loadingContacts.value = true
    try {
      const collected: ContactItemDto[] = []
      const seenCursors = new Set<string>()
      let cursor: string | undefined
      let completedAuthoritatively = false
      for (let page = 0; page < 20; page += 1) {
        const resp = await ctx.api.listContacts({ cursor, limit: 50 }, epoch)
        ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Contacts.syncContacts')
        collected.push(...resp.data.items)
        const nextCursor = resp.data.nextCursor
        const pageHasMore = (resp.data as { hasMore?: boolean }).hasMore
        if (!nextCursor && pageHasMore !== true) {
          completedAuthoritatively = true
          break
        }
        if (!nextCursor || seenCursors.has(nextCursor)) {
          break
        }
        seenCursors.add(nextCursor)
        cursor = nextCursor
      }
      if (
        !completedAuthoritatively ||
        gen !== contactsSyncGen ||
        contactsMutationSeq !== startMutationSeq ||
        !ctx.platform.sessionEpoch.isCurrent(epoch)
      ) {
        return contacts.value
      }
      contacts.value = collected
      cacheUsers(collected.map((item) => item.user))
      const blockedSet = new Set(blockedUserIds.value)
      await ctx.platform.storage.replaceContacts(toLocalContacts(collected, blockedSet), epoch).catch(() => {})
      return collected
    } catch (error) {
      if (error instanceof SessionEpochStaleError) return []
      throw error
    } finally {
      if (gen === contactsSyncGen && ctx.platform.sessionEpoch.isCurrent(epoch)) {
        loadingContacts.value = false
      }
    }
  }

  const resolveUsers = async (userIds: string[], expectedEpoch?: number): Promise<Record<string, PublicUser>> => {
    const ctx = getV2CoreContext()
    const epoch = expectedEpoch ?? ctx.platform.sessionEpoch.current
    if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return {}

    const missing = Array.from(new Set(userIds.filter((id) => Boolean(id) && !usersById.value[id])))
    if (missing.length === 0) {
      return usersById.value
    }

    for (let i = 0; i < missing.length; i += 100) {
      const chunk = missing.slice(i, i + 100)
      const resp = await ctx.api.batchUsers(chunk, epoch)
      ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Contacts.resolveUsers')
      cacheUsers(Object.values(resp.data.users))
    }
    return usersById.value
  }

  const searchUsers = async (q: string, cursor?: string): Promise<PublicUser[]> => {
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    const trimmed = q.trim()
    if (!trimmed) {
      searchResults.value = []
      searchNextCursor.value = null
      return []
    }
    const gen = ++searchGen
    searchingUsers.value = true
    try {
      const resp = await ctx.api.searchUsers({ q: trimmed, cursor, limit: 20 }, epoch)
      ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Contacts.searchUsers')
      if (gen !== searchGen) return searchResults.value
      cacheUsers(resp.data.items)
      if (cursor) {
        const existingIds = new Set(searchResults.value.map((u) => u.id))
        searchResults.value = [...searchResults.value, ...resp.data.items.filter((u) => !existingIds.has(u.id))]
      } else {
        searchResults.value = resp.data.items
      }
      searchNextCursor.value = resp.data.nextCursor
      return searchResults.value
    } catch (error) {
      if (error instanceof SessionEpochStaleError) return []
      throw error
    } finally {
      if (gen === searchGen && ctx.platform.sessionEpoch.isCurrent(epoch)) {
        searchingUsers.value = false
      }
    }
  }

  const sendFriendRequest = async (targetUserId: string, greeting?: string) => {
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    const resp = await ctx.api.sendContactRequest({ targetUserId, greeting }, epoch)
    ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Contacts.sendFriendRequest')
    if (resp.data.autoAccepted) {
      contactsMutationSeq += 1
      await syncContacts(epoch)
    }
    return resp.data
  }

  const decideFriendRequest = async (requestId: string, decision: ContactRequestDecision) => {
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    let resp: Awaited<ReturnType<typeof ctx.api.decideContactRequest>>
    try {
      resp = await ctx.api.decideContactRequest(requestId, decision, epoch)
    } catch (error) {
      if (
        error instanceof V2HttpError &&
        (error.status === 409 || error.status === 404) &&
        ctx.platform.sessionEpoch.isCurrent(epoch)
      ) {
        await Promise.allSettled([refreshNotifications(epoch), refreshPendingContactRequests(epoch)])
      }
      throw error
    }
    ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Contacts.decideFriendRequest')

    // 乐观移除待处理好友列表项，同步递增代次拦截在途旧拉取回包并干净复位加载态
    pendingContactRequestsGen += 1
    loadingPendingContactRequests.value = false
    pendingContactRequests.value = pendingContactRequests.value.filter((item) => item.subjectId !== requestId)

    const nextStatus = resp.data.contactRequest.status
    const matching = notifications.value.filter(
      (item) => item.kind === 'CONTACT_REQUEST' && item.subjectId === requestId
    )
    if (matching.length > 0) {
      // 仅在状态实际变化时以 +1 乐观版本归并（保留既有 seenAt），避免同决定重放导致本地版本超前
      const patched = matching.map((item) => ({
        ...item,
        status: nextStatus,
        version: item.status !== nextStatus ? (parseSeqBigInt(item.version || '0') + 1n).toString() : item.version
      }))
      notifications.value = mergeNotificationsByVersion(notifications.value, patched)
    }

    const currentAccountId = ctx.platform.auth.getSession()?.account.id ?? null
    const targetUserId = resp.data.contactRequest.targetUserId
    const isBotApproval =
      matching.some((item) => Boolean(item.payload?.targetBotId?.trim())) ||
      isBotAccount({ id: targetUserId }) ||
      Boolean(currentAccountId && targetUserId && targetUserId !== currentAccountId)

    if (decision === 'accept' && !isBotApproval) {
      contactsMutationSeq += 1
      await syncContacts(epoch)
      ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Contacts.decideFriendRequest.afterContacts')
    }
    await Promise.allSettled([refreshNotifications(epoch), refreshPendingContactRequests(epoch)])
    return resp.data.contactRequest
  }

  const decideRoomInvite = async (inviteId: string, decision: RoomInviteDecision) => {
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    let resp: Awaited<ReturnType<typeof ctx.api.decideRoomInvite>>
    try {
      resp = await ctx.api.decideRoomInvite(inviteId, decision, epoch)
    } catch (error) {
      if (
        error instanceof V2HttpError &&
        (error.status === 409 || error.status === 404) &&
        ctx.platform.sessionEpoch.isCurrent(epoch)
      ) {
        // 跨端幂等收敛：409 INVITE_ALREADY_DECIDED / 409 INVITE_EXPIRED / 404 INVITE_NOT_FOUND 后重拉通知收敛状态
        await refreshNotifications(epoch).catch(() => {})
      }
      throw error
    }
    ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Contacts.decideRoomInvite')

    const nextStatus = resp.data.status
    const matching = notifications.value.filter((item) => item.kind === 'ROOM_INVITE' && item.subjectId === inviteId)
    if (matching.length > 0) {
      const patched = matching.map((item) => ({
        ...item,
        status: nextStatus,
        version: item.status !== nextStatus ? (parseSeqBigInt(item.version || '0') + 1n).toString() : item.version
      }))
      notifications.value = mergeNotificationsByVersion(notifications.value, patched)
    }

    const currentAccountId = ctx.platform.auth.getSession()?.account.id ?? null
    const targetUserId = resp.data.targetUserId
    const isBotApproval =
      matching.some((item) => Boolean(item.payload?.targetBotId?.trim())) ||
      isBotAccount({ id: targetUserId }) ||
      Boolean(currentAccountId && targetUserId && targetUserId !== currentAccountId)

    if (decision === 'accept' && nextStatus === 'ACCEPTED' && !isBotApproval) {
      await emitStoreEventAsync('contact:room-invite-accepted', { epoch })
      ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Contacts.decideRoomInvite.afterRooms')
    }
    await refreshNotifications(epoch)
    return resp.data
  }

  const updateRemark = async (peerUserId: string, remark: string) => {
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    const resp = await ctx.api.updateContactRemark(peerUserId, remark, epoch)
    ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Contacts.updateRemark')
    const normalized = resp.data.remark === '' ? null : resp.data.remark
    let updatedContact: ContactItemDto | null = null
    contacts.value = contacts.value.map((item) => {
      if (item.user.id !== peerUserId) return item
      updatedContact = { ...item, remark: normalized }
      return updatedContact
    })
    if (updatedContact) {
      contactsMutationSeq += 1
      const blockedSet = new Set(blockedUserIds.value)
      await ctx.platform.storage.upsertContacts(toLocalContacts([updatedContact], blockedSet), epoch).catch(() => {})
    }
    await emitStoreEventAsync('contact:remark-updated', {
      peerUserId,
      remark: normalized,
      epoch
    })
    return resp.data
  }

  const deleteContact = async (peerUserId: string) => {
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    await ctx.api.deleteContact(peerUserId, epoch)
    ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Contacts.deleteContact')
    contactsMutationSeq += 1
    contacts.value = contacts.value.filter((item) => item.user.id !== peerUserId)
    await ctx.platform.storage.deleteContact(peerUserId, epoch).catch(() => {})
  }

  /**
   * 刷新通知列表（notification-cursor-addendum-20261211.md + Must-fix 5 并发代次守卫）：
   * - 每次刷新递增 notificationsGen 并立即丢弃进行中的分页游标，始终从首页（省略 cursor）重拉
   * - 每页实时按 (notificationId, version) 归并到最新 notifications.value，绝不以 await 前快照覆盖并发 seen/decision 更新
   * - 若已有本地边界且新到达超过一页，持续按服务端返回的不透明 nextCursor 翻页补齐直到命中已知本地边界
   */
  const refreshNotifications = async (expectedEpoch?: number, limit = 30): Promise<NotificationItemDto[]> => {
    const ctx = getV2CoreContext()
    const epoch = expectedEpoch ?? ctx.platform.sessionEpoch.current
    if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return []

    const myGen = ++notificationsGen
    const myLoadSeq = ++notificationsLoadSeq
    loadingNotifications.value = true

    const knownIds = new Set(notifications.value.map((item) => item.notificationId))
    const hadExisting = knownIds.size > 0
    notificationsNextCursor.value = null
    notificationsHasMore.value = false

    try {
      let cursor: string | undefined
      let lastNextCursor: string | null = null

      for (let pageIndex = 0; pageIndex < MAX_REFRESH_GAP_PAGES; pageIndex += 1) {
        if (myGen !== notificationsGen || !ctx.platform.sessionEpoch.isCurrent(epoch)) {
          return notifications.value
        }
        let resp: Awaited<ReturnType<typeof ctx.api.listNotifications>>
        try {
          resp = await ctx.api.listNotifications({ cursor, limit }, epoch)
        } catch (error) {
          if (myGen !== notificationsGen || !ctx.platform.sessionEpoch.isCurrent(epoch)) {
            return notifications.value
          }
          if (cursor && error instanceof V2HttpError && error.status === 400 && error.code === 'INVALID_ARGUMENT') {
            // 回滚兼容：旧服务端拒绝 n2.* 游标时，丢弃游标并仅重建一次首页
            const rebuilt = await ctx.api.listNotifications({ limit }, epoch)
            ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Contacts.refreshNotifications.rebuild')
            if (myGen !== notificationsGen) {
              return notifications.value
            }
            notifications.value = mergeNotificationsByVersion(notifications.value, rebuilt.data.items)
            lastNextCursor = rebuilt.data.nextCursor
            const rebuildActorIds = rebuilt.data.items.map((item) => item.actorId).filter(Boolean)
            if (rebuildActorIds.length > 0) {
              void resolveUsers(rebuildActorIds, epoch).catch(() => {})
            }
            break
          }
          throw error
        }

        ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Contacts.refreshNotifications')
        if (myGen !== notificationsGen) {
          return notifications.value
        }

        const items = resp.data.items
        // 合并到当前实时 notifications.value，保留并发 seen/decision 的更高版本写入
        notifications.value = mergeNotificationsByVersion(notifications.value, items)
        lastNextCursor = resp.data.nextCursor

        const actorIds = items.map((item) => item.actorId).filter(Boolean)
        if (actorIds.length > 0) {
          void resolveUsers(actorIds, epoch).catch(() => {})
        }

        if (!lastNextCursor || items.length === 0) {
          break
        }
        if (!hadExisting) {
          break
        }
        const hitKnownBoundary = items.some((item) => knownIds.has(item.notificationId))
        if (hitKnownBoundary) {
          break
        }
        cursor = lastNextCursor
      }

      if (myGen === notificationsGen && ctx.platform.sessionEpoch.isCurrent(epoch)) {
        notificationsNextCursor.value = lastNextCursor
        notificationsHasMore.value = lastNextCursor !== null
      }
      return notifications.value
    } catch (error) {
      if (error instanceof SessionEpochStaleError) return []
      throw error
    } finally {
      if (myLoadSeq === notificationsLoadSeq && ctx.platform.sessionEpoch.isCurrent(epoch)) {
        loadingNotifications.value = false
      }
    }
  }

  /**
   * 通知翻页加载更多：
   * - 绑定当前 notificationsGen；若在途期间发生刷新 / 切号 / notifications.changed，丢弃过期游标绝不覆盖新游标
   * - 若遇服务端回滚返回 400 INVALID_ARGUMENT，丢弃游标并单次从首页重建
   */
  const loadMoreNotifications = async (limit = 30): Promise<NotificationItemDto[]> => {
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    const cursor = notificationsNextCursor.value
    if (!cursor || loadingNotifications.value) {
      return notifications.value
    }

    const myGen = notificationsGen
    const myLoadSeq = ++notificationsLoadSeq
    loadingNotifications.value = true
    try {
      let resp: Awaited<ReturnType<typeof ctx.api.listNotifications>>
      try {
        resp = await ctx.api.listNotifications({ cursor, limit }, epoch)
      } catch (error) {
        if (myGen !== notificationsGen || !ctx.platform.sessionEpoch.isCurrent(epoch)) {
          return notifications.value
        }
        if (error instanceof V2HttpError && error.status === 400 && error.code === 'INVALID_ARGUMENT') {
          // 丢弃失效游标并单次从首页重建（省略 cursor）
          const rebuildGen = ++notificationsGen
          notificationsNextCursor.value = null
          notificationsHasMore.value = false
          const rebuilt = await ctx.api.listNotifications({ limit }, epoch)
          ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Contacts.loadMoreNotifications.rebuild')
          if (rebuildGen !== notificationsGen) {
            return notifications.value
          }
          notifications.value = mergeNotificationsByVersion(notifications.value, rebuilt.data.items)
          notificationsNextCursor.value = rebuilt.data.nextCursor
          notificationsHasMore.value = rebuilt.data.nextCursor !== null
          const rebuildActorIds = rebuilt.data.items.map((item) => item.actorId).filter(Boolean)
          if (rebuildActorIds.length > 0) {
            void resolveUsers(rebuildActorIds, epoch).catch(() => {})
          }
          return notifications.value
        }
        throw error
      }

      ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Contacts.loadMoreNotifications')
      // 并发 refreshNotifications 已接管分页代次：丢弃过期分页响应与游标
      if (myGen !== notificationsGen) {
        return notifications.value
      }

      notifications.value = mergeNotificationsByVersion(notifications.value, resp.data.items)
      notificationsNextCursor.value = resp.data.nextCursor
      notificationsHasMore.value = resp.data.nextCursor !== null

      const actorIds = resp.data.items.map((item) => item.actorId).filter(Boolean)
      if (actorIds.length > 0) {
        void resolveUsers(actorIds, epoch).catch(() => {})
      }
      return notifications.value
    } catch (error) {
      if (error instanceof SessionEpochStaleError) return []
      throw error
    } finally {
      if (myLoadSeq === notificationsLoadSeq && ctx.platform.sessionEpoch.isCurrent(epoch)) {
        loadingNotifications.value = false
      }
    }
  }

  const markNotificationSeen = async (notificationId: string) => {
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    const resp = await ctx.api.markNotificationSeen(notificationId, epoch)
    ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Contacts.markNotificationSeen')

    const target = notifications.value.find((item) => item.notificationId === notificationId)
    if (target) {
      notifications.value = mergeNotificationsByVersion(notifications.value, [
        {
          ...target,
          seenAt: resp.data.seenAt,
          version: resp.data.version
        }
      ])
    }
    return resp.data
  }

  /**
   * 仅拉取待处理好友申请通知（kind=CONTACT_REQUEST & status=PENDING，limit=100），
   * 专供联系人页「新的朋友」使用，严禁写入或覆盖全量 notifications。
   */
  const refreshPendingContactRequests = async (expectedEpoch?: number): Promise<NotificationItemDto[]> => {
    const ctx = getV2CoreContext()
    const epoch = expectedEpoch ?? ctx.platform.sessionEpoch.current
    if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return []

    const myGen = ++pendingContactRequestsGen
    loadingPendingContactRequests.value = true
    try {
      const resp = await ctx.api.listNotifications({ kind: 'CONTACT_REQUEST', status: 'PENDING', limit: 100 }, epoch)
      ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Contacts.refreshPendingContactRequests')
      if (myGen !== pendingContactRequestsGen) {
        return pendingContactRequests.value
      }
      const filtered = (resp.data.items ?? []).filter(
        (item) => item.kind === 'CONTACT_REQUEST' && item.status === 'PENDING'
      )
      pendingContactRequests.value = filtered
      const actorIds = filtered.map((item) => item.actorId).filter(Boolean)
      if (actorIds.length > 0) {
        void resolveUsers(actorIds, epoch).catch(() => {})
      }
      return pendingContactRequests.value
    } catch (error) {
      if (error instanceof SessionEpochStaleError) return []
      throw error
    } finally {
      if (myGen === pendingContactRequestsGen && ctx.platform.sessionEpoch.isCurrent(epoch)) {
        loadingPendingContactRequests.value = false
      }
    }
  }

  const handleNotificationsChanged = async (payload: NotificationsChangedFramePayload, epoch: number) => {
    const ctx = getV2CoreContext()
    if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return
    const tasks: Array<Promise<unknown>> = [refreshNotifications(epoch)]
    if (payload.kind === 'CONTACT_REQUEST') {
      tasks.push(refreshPendingContactRequests(epoch))
    }
    await Promise.allSettled(tasks)
    if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return
    if (payload.status === 'ACCEPTED') {
      const matched = notifications.value.find((item) => item.notificationId === payload.notificationId)
      if (matched?.payload?.targetBotId?.trim()) {
        return
      }
      if (payload.kind === 'ROOM_INVITE') {
        await emitStoreEventAsync('contact:room-invite-accepted', { epoch })
      } else {
        await syncContacts(epoch)
      }
    }
  }

  const syncBlocks = async (expectedEpoch?: number): Promise<string[]> => {
    const ctx = getV2CoreContext()
    const epoch = expectedEpoch ?? ctx.platform.sessionEpoch.current
    if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return []
    try {
      const resp = await ctx.api.listBlocks(epoch)
      ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Contacts.syncBlocks')
      const ids = resp.data.items.filter((item) => item.blocked).map((item) => item.userId)
      blockedUserIds.value = ids
      await ctx.platform.storage.setMeta(BLOCKED_USERS_META_KEY, JSON.stringify(ids), epoch).catch(() => {})
      if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return []
      if (ids.length > 0) {
        void resolveUsers(ids, epoch).catch(() => {})
      }
      return ids
    } catch (error) {
      if (error instanceof SessionEpochStaleError) return []
      throw error
    }
  }

  const setBlocked = async (userId: string, blocked: boolean): Promise<void> => {
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    await ctx.api.setUserBlocked(userId, blocked, epoch)
    ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Contacts.setBlocked')
    const next = new Set(blockedUserIds.value)
    if (blocked) {
      next.add(userId)
    } else {
      next.delete(userId)
    }
    contactsMutationSeq += 1
    blockedUserIds.value = Array.from(next)
    const targetContact = contacts.value.find((item) => item.user.id === userId)
    const persistTasks: Array<Promise<unknown>> = [
      ctx.platform.storage.setMeta(BLOCKED_USERS_META_KEY, JSON.stringify(blockedUserIds.value), epoch)
    ]
    if (targetContact) {
      persistTasks.push(ctx.platform.storage.upsertContacts(toLocalContacts([targetContact], next), epoch))
    }
    await Promise.allSettled(persistTasks)
    if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return
    emitStoreEventSync('contact:block-changed', { userId, blocked, epoch })
    void refreshNotifications(epoch).catch(() => {})
  }

  const isUserBlocked = (userId: string): boolean => blockedUserIds.value.includes(userId)

  const reset = () => {
    contactsSyncGen += 1
    contactsMutationSeq += 1
    searchGen += 1
    notificationsGen += 1
    notificationsLoadSeq += 1
    pendingContactRequestsGen += 1
    contacts.value = []
    usersById.value = {}
    searchResults.value = []
    searchNextCursor.value = null
    notifications.value = []
    notificationsNextCursor.value = null
    notificationsHasMore.value = false
    pendingContactRequests.value = []
    loadingPendingContactRequests.value = false
    blockedUserIds.value = []
    loadingContacts.value = false
    loadingNotifications.value = false
    searchingUsers.value = false
  }

  registerV2EpochResetHandler(reset)

  return {
    contacts,
    usersById,
    searchResults,
    searchNextCursor,
    notifications,
    notificationsNextCursor,
    notificationsHasMore,
    pendingContactRequests,
    loadingPendingContactRequests,
    pendingContactRequestCount,
    blockedUserIds,
    loadingContacts,
    loadingNotifications,
    searchingUsers,
    unreadNotificationCount,
    contactByUserId,
    cacheUsers,
    hydrateFromStorage,
    syncContacts,
    resolveUsers,
    searchUsers,
    sendFriendRequest,
    decideFriendRequest,
    decideRoomInvite,
    updateRemark,
    deleteContact,
    refreshNotifications,
    refreshPendingContactRequests,
    loadMoreNotifications,
    markNotificationSeen,
    handleNotificationsChanged,
    syncBlocks,
    setBlocked,
    isUserBlocked,
    reset
  }
})
