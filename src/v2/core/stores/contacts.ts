import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { getV2CoreContext } from '@/v2/core/context'
import { mergeNotificationsByVersion } from '@/v2/core/seq'
import { V2_STORE_OPTIONS } from '@/v2/core/storeOptions'
import type {
  ContactItemDto,
  ContactRequestDecision,
  NotificationItemDto,
  NotificationsChangedFramePayload
} from '@/v2/core/types'
import type { PublicUser } from '@/v2/platform/contracts/auth'
import { SessionEpochStaleError, V2HttpError } from '@/v2/platform/contracts/http'
import type { LocalContactRecord } from '@/v2/platform/contracts/storage'

const MAX_REFRESH_GAP_PAGES = 20

export const useV2ContactsStore = defineStore(
  'v2-contacts',
  () => {
    const contacts = ref<ContactItemDto[]>([])
    const usersById = ref<Record<string, PublicUser>>({})
    const searchResults = ref<PublicUser[]>([])
    const searchNextCursor = ref<string | null>(null)
    const notifications = ref<NotificationItemDto[]>([])
    const notificationsNextCursor = ref<string | null>(null)
    const notificationsHasMore = ref(false)
    const blockedUserIds = ref<string[]>([])
    const loadingContacts = ref(false)
    const loadingNotifications = ref(false)
    const searchingUsers = ref(false)

    const unreadNotificationCount = computed(
      () => notifications.value.filter((item) => item.seenAt === null || item.status === 'PENDING').length
    )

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
      try {
        const stored = await ctx.platform.storage.listContacts(epoch)
        if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return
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
      } catch (error) {
        if (error instanceof SessionEpochStaleError) return
        throw error
      }
    }

    const syncContacts = async (expectedEpoch?: number): Promise<ContactItemDto[]> => {
      const ctx = getV2CoreContext()
      const epoch = expectedEpoch ?? ctx.platform.sessionEpoch.current
      if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return []
      loadingContacts.value = true
      try {
        const collected: ContactItemDto[] = []
        let cursor: string | undefined
        for (let page = 0; page < 20; page += 1) {
          const resp = await ctx.api.listContacts({ cursor, limit: 50 }, epoch)
          ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Contacts.syncContacts')
          collected.push(...resp.data.items)
          if (!resp.data.nextCursor) {
            break
          }
          cursor = resp.data.nextCursor
        }
        contacts.value = collected
        cacheUsers(collected.map((item) => item.user))
        const blockedSet = new Set(blockedUserIds.value)
        await ctx.platform.storage.upsertContacts(toLocalContacts(collected, blockedSet), epoch).catch(() => {})
        return collected
      } catch (error) {
        if (error instanceof SessionEpochStaleError) return []
        throw error
      } finally {
        loadingContacts.value = false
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
      searchingUsers.value = true
      try {
        const resp = await ctx.api.searchUsers({ q: trimmed, cursor, limit: 20 }, epoch)
        ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Contacts.searchUsers')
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
        searchingUsers.value = false
      }
    }

    const sendFriendRequest = async (targetUserId: string, greeting?: string) => {
      const ctx = getV2CoreContext()
      const epoch = ctx.platform.sessionEpoch.current
      const resp = await ctx.api.sendContactRequest({ targetUserId, greeting }, epoch)
      ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Contacts.sendFriendRequest')
      if (resp.data.autoAccepted && resp.data.contact) {
        await syncContacts(epoch)
      }
      return resp.data
    }

    const decideFriendRequest = async (requestId: string, decision: ContactRequestDecision) => {
      const ctx = getV2CoreContext()
      const epoch = ctx.platform.sessionEpoch.current
      const resp = await ctx.api.decideContactRequest(requestId, decision, epoch)
      ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Contacts.decideFriendRequest')

      const nextStatus = resp.data.contactRequest.status
      notifications.value = notifications.value.map((item) =>
        item.kind === 'CONTACT_REQUEST' && item.subjectId === requestId ? { ...item, status: nextStatus } : item
      )

      if (decision === 'accept') {
        await syncContacts(epoch)
      }
      await refreshNotifications(epoch)
      return resp.data.contactRequest
    }

    const updateRemark = async (peerUserId: string, remark: string) => {
      const ctx = getV2CoreContext()
      const epoch = ctx.platform.sessionEpoch.current
      const resp = await ctx.api.updateContactRemark(peerUserId, remark, epoch)
      ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Contacts.updateRemark')
      const normalized = resp.data.remark === '' ? null : resp.data.remark
      contacts.value = contacts.value.map((item) =>
        item.user.id === peerUserId ? { ...item, remark: normalized } : item
      )
      const blockedSet = new Set(blockedUserIds.value)
      await ctx.platform.storage.upsertContacts(toLocalContacts(contacts.value, blockedSet), epoch).catch(() => {})
      return resp.data
    }

    const deleteContact = async (peerUserId: string) => {
      const ctx = getV2CoreContext()
      const epoch = ctx.platform.sessionEpoch.current
      await ctx.api.deleteContact(peerUserId, epoch)
      ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Contacts.deleteContact')
      contacts.value = contacts.value.filter((item) => item.user.id !== peerUserId)
    }

    /**
     * 刷新通知列表（严格遵循 notification-cursor-addendum-20261211.md）：
     * - 丢弃进行中的分页游标，始终从首页（省略 cursor）重拉
     * - 若已有本地通知边界且新到达超过一页，持续按服务端返回的不透明 nextCursor 翻页补齐直到命中已知本地边界
     * - 按 (notificationId, version) 归并，保留更高版本，seen 与 decision 状态永不互相覆盖
     */
    const refreshNotifications = async (expectedEpoch?: number, limit = 30): Promise<NotificationItemDto[]> => {
      const ctx = getV2CoreContext()
      const epoch = expectedEpoch ?? ctx.platform.sessionEpoch.current
      if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return []

      loadingNotifications.value = true
      const knownIds = new Set(notifications.value.map((item) => item.notificationId))
      const hadExisting = knownIds.size > 0
      // 刷新前丢弃旧分页游标
      notificationsNextCursor.value = null
      notificationsHasMore.value = false

      try {
        let merged = [...notifications.value]
        let cursor: string | undefined
        let lastNextCursor: string | null = null

        for (let pageIndex = 0; pageIndex < MAX_REFRESH_GAP_PAGES; pageIndex += 1) {
          let resp: Awaited<ReturnType<typeof ctx.api.listNotifications>>
          try {
            resp = await ctx.api.listNotifications({ cursor, limit }, epoch)
          } catch (error) {
            if (cursor && error instanceof V2HttpError && error.status === 400 && error.code === 'INVALID_ARGUMENT') {
              // 回滚兼容：旧服务端拒绝 n2.* 游标时，丢弃游标并仅重建一次首页
              const rebuilt = await ctx.api.listNotifications({ limit }, epoch)
              ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Contacts.refreshNotifications.rebuild')
              merged = mergeNotificationsByVersion(merged, rebuilt.data.items)
              lastNextCursor = rebuilt.data.nextCursor
              break
            }
            throw error
          }

          ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Contacts.refreshNotifications')
          const items = resp.data.items
          merged = mergeNotificationsByVersion(merged, items)
          lastNextCursor = resp.data.nextCursor

          const actorIds = items.map((item) => item.actorId).filter(Boolean)
          if (actorIds.length > 0) {
            void resolveUsers(actorIds, epoch).catch(() => {})
          }

          if (!lastNextCursor || items.length === 0) {
            break
          }
          // 首次冷加载仅拉第一页（后续由用户加载更多按不透明 nextCursor 翻页）；
          // 若是刷新，持续翻页直到命中任意已知本地 notificationId 边界
          if (!hadExisting) {
            break
          }
          const hitKnownBoundary = items.some((item) => knownIds.has(item.notificationId))
          if (hitKnownBoundary) {
            break
          }
          cursor = lastNextCursor
        }

        notifications.value = merged
        notificationsNextCursor.value = lastNextCursor
        notificationsHasMore.value = lastNextCursor !== null
        return notifications.value
      } catch (error) {
        if (error instanceof SessionEpochStaleError) return []
        throw error
      } finally {
        loadingNotifications.value = false
      }
    }

    /**
     * 通知翻页加载更多：
     * - 原样回传服务端返回的 opaque `notificationsNextCursor`（支持 n2.* 与旧 bare ID，绝不自行拼装）
     * - 若遇服务端回滚返回 400 INVALID_ARGUMENT，丢弃游标并单次从首页重建
     */
    const loadMoreNotifications = async (limit = 30): Promise<NotificationItemDto[]> => {
      const ctx = getV2CoreContext()
      const epoch = ctx.platform.sessionEpoch.current
      const cursor = notificationsNextCursor.value
      if (!cursor || loadingNotifications.value) {
        return notifications.value
      }

      loadingNotifications.value = true
      try {
        let resp: Awaited<ReturnType<typeof ctx.api.listNotifications>>
        try {
          resp = await ctx.api.listNotifications({ cursor, limit }, epoch)
        } catch (error) {
          if (error instanceof V2HttpError && error.status === 400 && error.code === 'INVALID_ARGUMENT') {
            // 丢弃失效游标并单次从首页重建（省略 cursor）
            notificationsNextCursor.value = null
            notificationsHasMore.value = false
            const rebuilt = await ctx.api.listNotifications({ limit }, epoch)
            ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Contacts.loadMoreNotifications.rebuild')
            notifications.value = mergeNotificationsByVersion(notifications.value, rebuilt.data.items)
            notificationsNextCursor.value = rebuilt.data.nextCursor
            notificationsHasMore.value = rebuilt.data.nextCursor !== null
            return notifications.value
          }
          throw error
        }

        ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Contacts.loadMoreNotifications')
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
        loadingNotifications.value = false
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

    const handleNotificationsChanged = async (payload: NotificationsChangedFramePayload, epoch: number) => {
      const ctx = getV2CoreContext()
      if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return
      await refreshNotifications(epoch)
      if (payload.status === 'ACCEPTED') {
        await syncContacts(epoch)
      }
    }

    const syncBlocks = async (expectedEpoch?: number): Promise<string[]> => {
      const ctx = getV2CoreContext()
      const epoch = expectedEpoch ?? ctx.platform.sessionEpoch.current
      if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return []
      try {
        const resp = await ctx.api.listBlocks(epoch)
        ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Contacts.syncBlocks')
        blockedUserIds.value = resp.data.items.filter((item) => item.blocked).map((item) => item.userId)
        return blockedUserIds.value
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
      blockedUserIds.value = Array.from(next)
    }

    const reset = () => {
      contacts.value = []
      usersById.value = {}
      searchResults.value = []
      searchNextCursor.value = null
      notifications.value = []
      notificationsNextCursor.value = null
      notificationsHasMore.value = false
      blockedUserIds.value = []
      loadingContacts.value = false
      loadingNotifications.value = false
      searchingUsers.value = false
    }

    return {
      contacts,
      usersById,
      searchResults,
      searchNextCursor,
      notifications,
      notificationsNextCursor,
      notificationsHasMore,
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
      updateRemark,
      deleteContact,
      refreshNotifications,
      loadMoreNotifications,
      markNotificationSeen,
      handleNotificationsChanged,
      syncBlocks,
      setBlocked,
      reset
    }
  },
  V2_STORE_OPTIONS
)
