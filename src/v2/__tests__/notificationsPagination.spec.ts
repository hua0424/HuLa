import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import { resetV2CoreContextForTest } from '@/v2/core/context'
import { useV2ContactsStore } from '@/v2/core/stores/contacts'
import { useV2SessionStore } from '@/v2/core/stores/session'
import type { NotificationItemDto } from '@/v2/core/types'
import { createPlatformContainer } from '@/v2/platform'
import { V2HttpError } from '@/v2/platform/contracts/http'

function makeNotif(id: string, createdAt: string, opts: Partial<NotificationItemDto> = {}): NotificationItemDto {
  return {
    notificationId: id,
    kind: 'CONTACT_REQUEST',
    subjectId: `cr_${id}`,
    actorId: 'usr_bob_02',
    status: 'PENDING',
    version: '1',
    createdAt,
    seenAt: null,
    ...opts
  }
}

describe('v2/core notifications pagination (notification-cursor-addendum-20261211.md)', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetV2CoreContextForTest()
  })

  it('omits cursor on first page and echoes opaque nextCursor verbatim for both n2.* tokens and legacy bare IDs', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    sessionStore.bindPlatform(platform)

    const seenCursors: Array<string | undefined> = []
    platform.mockControls!.setHttpHandler((req) => {
      if (req.method === 'GET' && req.path === '/api/v2/notifications') {
        const cursor = req.query?.cursor as string | undefined
        seenCursors.push(cursor)
        if (!cursor) {
          return {
            items: [makeNotif('n_30', '2026-12-11T10:30:00.000Z')],
            nextCursor: 'n2.eyJjcmVhdGVkQXQiOiIyMDI2LTEyLTExVDEwOjMwOjAwLjAwMFoiLCJpZCI6Im5fMzAifQ'
          }
        }
        if (cursor === 'n2.eyJjcmVhdGVkQXQiOiIyMDI2LTEyLTExVDEwOjMwOjAwLjAwMFoiLCJpZCI6Im5fMzAifQ') {
          return {
            items: [makeNotif('n_20', '2026-12-11T10:20:00.000Z')],
            nextCursor: 'n_20' // 混布期间的旧 bare ID 游标
          }
        }
        if (cursor === 'n_20') {
          return {
            items: [makeNotif('n_10', '2026-12-11T10:10:00.000Z')],
            nextCursor: null
          }
        }
      }
      if (req.method === 'GET' && req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/blocks') return { items: [] }
      if (req.method === 'POST' && req.path === '/api/v2/users/batch') return { users: {} }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    const contactsStore = useV2ContactsStore()
    // 清理登录自动触发记录后显式走三页翻页测试
    contactsStore.reset()
    seenCursors.length = 0

    await contactsStore.refreshNotifications()
    await contactsStore.loadMoreNotifications()
    await contactsStore.loadMoreNotifications()

    expect(seenCursors).toEqual([
      undefined,
      'n2.eyJjcmVhdGVkQXQiOiIyMDI2LTEyLTExVDEwOjMwOjAwLjAwMFoiLCJpZCI6Im5fMzAifQ',
      'n_20'
    ])
    expect(contactsStore.notifications.map((n) => n.notificationId)).toEqual(['n_30', 'n_20', 'n_10'])
    expect(contactsStore.notificationsHasMore).toBe(false)
  })

  it('discards cursor on refresh/reconnect, fills multi-page gap to known boundary, and merges by (notificationId, version)', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    sessionStore.bindPlatform(platform)

    let phase: 'initial' | 'after-gap' = 'initial'
    const refreshCursors: Array<string | undefined> = []

    platform.mockControls!.setHttpHandler((req) => {
      if (req.method === 'GET' && req.path === '/api/v2/notifications') {
        const cursor = req.query?.cursor as string | undefined
        refreshCursors.push(cursor)
        if (phase === 'initial') {
          return {
            items: [
              makeNotif('n_old', '2026-12-11T09:00:00.000Z', {
                status: 'PENDING',
                version: '2',
                seenAt: '2026-12-11T09:05:00.000Z'
              })
            ],
            nextCursor: 'n2.stale_in_progress_cursor'
          }
        }
        // 新到达超过 1 页通知（page 1 为 n_new_2，page 2 为 n_new_1 + 已知边界 n_old）
        if (!cursor) {
          return {
            items: [makeNotif('n_new_2', '2026-12-11T10:02:00.000Z')],
            nextCursor: 'n2.page2_gap'
          }
        }
        if (cursor === 'n2.page2_gap') {
          return {
            items: [
              makeNotif('n_new_1', '2026-12-11T10:01:00.000Z'),
              // 服务端返回更高版本 ACCEPTED，但没有擦除原 seenAt；且同时发一个过期旧版本验证不回退
              makeNotif('n_old', '2026-12-11T09:00:00.000Z', {
                status: 'ACCEPTED',
                version: '3',
                seenAt: null
              })
            ],
            nextCursor: 'n2.older_unreached'
          }
        }
      }
      if (req.method === 'GET' && req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/blocks') return { items: [] }
      if (req.method === 'POST' && req.path === '/api/v2/users/batch') return { users: {} }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    const contactsStore = useV2ContactsStore()
    contactsStore.reset()
    refreshCursors.length = 0

    await contactsStore.refreshNotifications()
    expect(contactsStore.notificationsNextCursor).toBe('n2.stale_in_progress_cursor')

    // 刷新：丢弃旧游标 -> 首页省略 cursor -> 自动翻页补齐多页缺口直到命中 n_old
    phase = 'after-gap'
    refreshCursors.length = 0
    await contactsStore.refreshNotifications()

    expect(refreshCursors).toEqual([undefined, 'n2.page2_gap'])
    expect(contactsStore.notifications.map((n) => n.notificationId)).toEqual(['n_new_2', 'n_new_1', 'n_old'])
    const mergedOld = contactsStore.notifications.find((n) => n.notificationId === 'n_old')!
    expect(mergedOld.status).toBe('ACCEPTED')
    expect(mergedOld.version).toBe('3')
    // 原 seenAt 不会被更高版本的 null 覆盖丢失
    expect(mergedOld.seenAt).toBe('2026-12-11T09:05:00.000Z')
  })

  it('rebuilds once from first page (omitting cursor) when rollback server rejects n2.* cursor with 400 INVALID_ARGUMENT', async () => {
    const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
    const sessionStore = useV2SessionStore()
    sessionStore.bindPlatform(platform)

    const cursors: Array<string | undefined> = []
    let rolledBack = false

    platform.mockControls!.setHttpHandler((req) => {
      if (req.method === 'GET' && req.path === '/api/v2/notifications') {
        const cursor = req.query?.cursor as string | undefined
        cursors.push(cursor)
        if (cursor?.startsWith('n2.') && rolledBack) {
          throw new V2HttpError(400, 'INVALID_ARGUMENT', 'unknown n2 cursor after rollback', 'req-400')
        }
        if (!cursor && !rolledBack) {
          return {
            items: [makeNotif('n_100', '2026-12-11T10:00:00.000Z')],
            nextCursor: 'n2.v2_cursor_token'
          }
        }
        return {
          items: [makeNotif('n_100', '2026-12-11T10:00:00.000Z'), makeNotif('n_099', '2026-12-11T09:59:00.000Z')],
          nextCursor: null
        }
      }
      if (req.method === 'GET' && req.path === '/api/v2/rooms') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
      if (req.method === 'GET' && req.path === '/api/v2/blocks') return { items: [] }
      if (req.method === 'POST' && req.path === '/api/v2/users/batch') return { users: {} }
      return {}
    })

    await sessionStore.login({ username: 'alice', password: 'password123' })
    const contactsStore = useV2ContactsStore()
    contactsStore.reset()
    cursors.length = 0

    await contactsStore.refreshNotifications()
    expect(contactsStore.notificationsNextCursor).toBe('n2.v2_cursor_token')

    // 模拟回滚：旧服务端以 400 INVALID_ARGUMENT 拒绝 n2.* 游标 -> 自动丢弃并单次从首页重建
    rolledBack = true
    cursors.length = 0
    await contactsStore.loadMoreNotifications()

    expect(cursors).toEqual(['n2.v2_cursor_token', undefined])
    expect(contactsStore.notifications.map((n) => n.notificationId)).toEqual(['n_100', 'n_099'])
    expect(contactsStore.notificationsNextCursor).toBeNull()
  })
})
