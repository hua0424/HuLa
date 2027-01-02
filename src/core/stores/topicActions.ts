import { getV2CoreContext } from '@/core/context'
import { maxSeq } from '@/core/seq'
import type {
  AddTopicMembersResponseDto,
  DeleteTopicResponseDto,
  JoinTopicResponseDto,
  LeaveTopicResponseDto,
  RemoveTopicMemberResponseDto,
  RenameTopicResponseDto,
  RoomMemberDto,
  TopicBotWorkspaceItemDto,
  TopicCreateBotWorkspaceInput,
  UpdateTopicBotWorkspaceResponseDto,
  UpdateTopicResponseDto,
  V2TopicSummary
} from '@/core/types'
import { SessionEpochStaleError, V2HttpError } from '@/platform/contracts/http'
import type { LocalRoomRecord } from '@/platform/contracts/storage'

export function sortTopics(items: readonly V2TopicSummary[]): V2TopicSummary[] {
  return [...items].sort((a, b) => {
    if (a.updatedAt !== b.updatedAt) {
      return a.updatedAt > b.updatedAt ? -1 : 1
    }
    if (a.topicId === b.topicId) return 0
    return a.topicId > b.topicId ? -1 : 1
  })
}

export interface ChatTopicHost {
  getRoomLifecycleGen: (roomId: string) => number
  getRoom: (roomId: string) => LocalRoomRecord | undefined
  getLocalTopicIdsForParent: (parentRoomId: string) => string[]
  getActiveRoomId: () => string | null
  getTopicsForParent: (parentRoomId: string) => V2TopicSummary[]
  setTopicsForParent: (parentRoomId: string, topics: V2TopicSummary[]) => void
  setLoadingTopicsForParent: (parentRoomId: string, loading: boolean) => void
  findTopicById: (topicId: string) => V2TopicSummary | null
  ensureJoinedTopicRoom: (topic: V2TopicSummary, epoch: number, memberEpoch?: string) => Promise<LocalRoomRecord>
  patchRoom: (roomId: string, room: LocalRoomRecord) => void
  patchMembers: (roomId: string, updater: (current: RoomMemberDto[]) => RoomMemberDto[]) => void
  applyReadPositionMonotonic: (
    roomId: string,
    candidateReadSeq: string,
    memberEpoch: string,
    epoch: number,
    roomLastSeq?: string | null
  ) => Promise<string>
  evictRoomLocalState: (
    roomId: string,
    epoch: number,
    revokedMemberEpoch?: string,
    options?: { skipActiveFallback?: boolean }
  ) => Promise<void>
  selectRoom: (roomId: string) => Promise<void>
  selectTopic: (parentRoomId: string, topicId: string) => Promise<void>
  setTopicNotice: (message: string | null) => void
  loadRoomMessagesPage: (
    roomId: string,
    options?: { beforeSeq?: string; limit?: number; expectedEpoch?: number }
  ) => Promise<unknown>
  loadRoomMembers: (
    roomId: string,
    options?: { cursor?: string; reset?: boolean; expectedEpoch?: number; skipEvictOnForbidden?: boolean }
  ) => Promise<RoomMemberDto[]>
}

function isTopicNotFoundOrForbidden(error: unknown): boolean {
  return (
    error instanceof V2HttpError &&
    error.status === 404 &&
    (error.code === 'TOPIC_NOT_FOUND' || error.code === 'ROOM_FORBIDDEN')
  )
}

export function createTopicActions(host: ChatTopicHost) {
  const topicsLoadGenByParent = new Map<string, number>()

  const resetLoadGens = () => {
    topicsLoadGenByParent.clear()
  }

  const loadTopics = async (
    parentRoomId: string,
    options: { expectedEpoch?: number; deferPruneTopicId?: string } = {}
  ): Promise<V2TopicSummary[]> => {
    const ctx = getV2CoreContext()
    const epoch = options.expectedEpoch ?? ctx.platform.sessionEpoch.current
    if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return []

    const capturedLifecycleGen = host.getRoomLifecycleGen(parentRoomId)
    const reqGen = (topicsLoadGenByParent.get(parentRoomId) ?? 0) + 1
    topicsLoadGenByParent.set(parentRoomId, reqGen)
    host.setLoadingTopicsForParent(parentRoomId, true)

    try {
      const resp = await ctx.api.listRoomTopics(parentRoomId, epoch)
      ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.loadTopics')
      if (
        topicsLoadGenByParent.get(parentRoomId) !== reqGen ||
        host.getRoomLifecycleGen(parentRoomId) !== capturedLifecycleGen
      ) {
        return host.getTopicsForParent(parentRoomId)
      }

      const sorted = sortTopics(resp.data.items ?? [])
      host.setTopicsForParent(parentRoomId, sorted)

      // 按服务端权威话题列表清理已消失或未加入的本地话题缓存
      const joinedServerTopicIds = new Set(sorted.filter((item) => item.joined).map((item) => item.topicId))
      for (const localTopicId of host.getLocalTopicIdsForParent(parentRoomId)) {
        if (localTopicId === options.deferPruneTopicId) continue
        if (!joinedServerTopicIds.has(localTopicId)) {
          await host.evictRoomLocalState(localTopicId, epoch)
          if (
            !ctx.platform.sessionEpoch.isCurrent(epoch) ||
            topicsLoadGenByParent.get(parentRoomId) !== reqGen ||
            host.getRoomLifecycleGen(parentRoomId) !== capturedLifecycleGen
          ) {
            return host.getTopicsForParent(parentRoomId)
          }
        }
      }

      // 同步已落本地的已加入话题元数据（名称、活跃时间、lastMentionSeq），未加入话题绝不落盘
      for (const item of sorted) {
        if (!item.joined) continue
        const existing = host.getRoom(item.topicId)
        if (existing) {
          const nextLastSeq = maxSeq(existing.roomLastSeq || '0', item.roomLastSeq || '0')
          const nextMentionSeq = maxSeq(existing.lastMentionSeq || '0', item.lastMentionSeq || '0')
          const updated: LocalRoomRecord = {
            ...existing,
            name: item.name,
            ...(item.announcement !== undefined ? { announcement: item.announcement } : {}),
            parentRoomId: item.parentRoomId,
            parentRoomType: item.parentRoomType,
            creatorId: item.creatorId,
            lastMentionSeq: nextMentionSeq,
            roomLastSeq: nextLastSeq,
            updatedAt: existing.updatedAt > item.updatedAt ? existing.updatedAt : item.updatedAt
          }
          host.patchRoom(item.topicId, updated)
          await ctx.platform.storage.upsertRooms([updated], epoch).catch(() => {})
          if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return []
        }
        if (item.readSeq) {
          await host.applyReadPositionMonotonic(
            item.topicId,
            item.readSeq,
            existing?.memberEpoch ?? '1',
            epoch,
            item.roomLastSeq
          )
          if (!ctx.platform.sessionEpoch.isCurrent(epoch)) return []
        }
      }

      return sorted
    } catch (error) {
      if (error instanceof SessionEpochStaleError) return []
      if (
        error instanceof V2HttpError &&
        error.status === 404 &&
        error.code === 'ROOM_FORBIDDEN' &&
        ctx.platform.sessionEpoch.isCurrent(epoch) &&
        host.getRoomLifecycleGen(parentRoomId) === capturedLifecycleGen
      ) {
        await host.evictRoomLocalState(parentRoomId, epoch)
      }
      throw error
    } finally {
      if (topicsLoadGenByParent.get(parentRoomId) === reqGen && ctx.platform.sessionEpoch.isCurrent(epoch)) {
        host.setLoadingTopicsForParent(parentRoomId, false)
      }
    }
  }

  const createTopic = async (
    parentRoomId: string,
    input: {
      name: string
      memberIds?: string[]
      botWorkspaces?: TopicCreateBotWorkspaceInput[]
    }
  ): Promise<V2TopicSummary> => {
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    const resp = await ctx.api.createRoomTopic(parentRoomId, input, epoch)
    ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.createTopic')
    const created = resp.data.topic

    const currentList = host.getTopicsForParent(parentRoomId)
    const nextList = sortTopics([created, ...currentList.filter((t) => t.topicId !== created.topicId)])
    host.setTopicsForParent(parentRoomId, nextList)
    await host.ensureJoinedTopicRoom(created, epoch, '1')
    ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.createTopic.afterEnsure')
    await host.selectTopic(parentRoomId, created.topicId)
    return created
  }

  const updateTopic = async (
    topicId: string,
    patch: { name?: string; announcement?: string | null }
  ): Promise<UpdateTopicResponseDto> => {
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    const resp = await ctx.api.updateTopic(topicId, patch, epoch)
    ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.updateTopic')

    const parentRoomId = resp.data.parentRoomId
    const currentList = host.getTopicsForParent(parentRoomId)
    if (currentList.length > 0) {
      const updatedList = sortTopics(
        currentList.map((t) =>
          t.topicId === topicId
            ? {
                ...t,
                name: resp.data.name,
                ...(resp.data.announcement !== undefined
                  ? { announcement: resp.data.announcement }
                  : patch.announcement !== undefined
                    ? { announcement: patch.announcement }
                    : {}),
                updatedAt: resp.data.updatedAt
              }
            : t
        )
      )
      host.setTopicsForParent(parentRoomId, updatedList)
    }

    const existing = host.getRoom(topicId)
    if (existing) {
      const nextAnnouncement =
        resp.data.announcement !== undefined
          ? resp.data.announcement
          : patch.announcement !== undefined
            ? patch.announcement
            : existing.announcement
      const updatedRoom: LocalRoomRecord = {
        ...existing,
        name: resp.data.name,
        ...(nextAnnouncement !== undefined ? { announcement: nextAnnouncement } : {}),
        updatedAt: resp.data.updatedAt
      }
      host.patchRoom(topicId, updatedRoom)
      await ctx.platform.storage.upsertRooms([updatedRoom], epoch).catch(() => {})
    }
    return resp.data
  }

  const renameTopic = async (topicId: string, name: string): Promise<RenameTopicResponseDto> => {
    return await updateTopic(topicId, { name })
  }

  const updateTopicAnnouncement = async (
    topicId: string,
    announcement: string | null
  ): Promise<UpdateTopicResponseDto> => {
    return await updateTopic(topicId, { announcement })
  }

  const deleteTopic = async (topicId: string): Promise<DeleteTopicResponseDto> => {
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    const cachedTopic = host.findTopicById(topicId)
    const knownParentId = cachedTopic?.parentRoomId ?? host.getRoom(topicId)?.parentRoomId ?? null
    const wasActive = host.getActiveRoomId() === topicId

    try {
      const resp = await ctx.api.deleteTopic(topicId, epoch)
      ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.deleteTopic')
      const parentRoomId = resp.data.parentRoomId || knownParentId
      if (parentRoomId) {
        const currentList = host.getTopicsForParent(parentRoomId)
        host.setTopicsForParent(
          parentRoomId,
          currentList.filter((t) => t.topicId !== topicId)
        )
      }
      await host.evictRoomLocalState(topicId, epoch, undefined, { skipActiveFallback: true })
      if (wasActive && parentRoomId && ctx.platform.sessionEpoch.isCurrent(epoch)) {
        host.setTopicNotice('话题已删除，已返回主对话')
        await host.selectRoom(parentRoomId)
      }
      return resp.data
    } catch (error) {
      if (isTopicNotFoundOrForbidden(error) && ctx.platform.sessionEpoch.isCurrent(epoch)) {
        if (knownParentId) {
          host.setTopicsForParent(
            knownParentId,
            host.getTopicsForParent(knownParentId).filter((t) => t.topicId !== topicId)
          )
        }
        await host.evictRoomLocalState(topicId, epoch, undefined, { skipActiveFallback: true })
        if (wasActive && knownParentId) {
          host.setTopicNotice('当前话题已不存在，已返回主对话')
          await host.selectRoom(knownParentId)
        }
      }
      throw error
    }
  }

  const joinTopic = async (topicId: string): Promise<JoinTopicResponseDto> => {
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    const resp = await ctx.api.joinTopic(topicId, epoch)
    ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.joinTopic')

    const parentRoomId = resp.data.parentRoomId
    const currentList = host.getTopicsForParent(parentRoomId)
    const existingSummary = currentList.find((t) => t.topicId === topicId)
    const joinedSummary: V2TopicSummary = existingSummary
      ? {
          ...existingSummary,
          joined: true,
          readSeq: resp.data.readSeq,
          hasUnreadMention: false
        }
      : {
          topicId,
          parentRoomId,
          parentRoomType: 'GROUP',
          name: topicId,
          creatorId: null,
          joined: true,
          roomLastSeq: resp.data.readSeq,
          readSeq: resp.data.readSeq,
          lastMentionSeq: '0',
          hasUnreadMention: false,
          updatedAt: new Date().toISOString(),
          createdAt: new Date().toISOString()
        }

    if (existingSummary) {
      host.setTopicsForParent(
        parentRoomId,
        currentList.map((t) => (t.topicId === topicId ? joinedSummary : t))
      )
    } else {
      host.setTopicsForParent(parentRoomId, sortTopics([joinedSummary, ...currentList]))
    }

    await host.ensureJoinedTopicRoom(joinedSummary, epoch, resp.data.memberEpoch)
    await host.applyReadPositionMonotonic(
      topicId,
      resp.data.readSeq,
      resp.data.memberEpoch,
      epoch,
      joinedSummary.roomLastSeq
    )
    ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.joinTopic.afterPersist')

    await Promise.allSettled([
      host.loadRoomMessagesPage(topicId, { limit: 50, expectedEpoch: epoch }),
      host.loadRoomMembers(topicId, { reset: true, expectedEpoch: epoch })
    ])
    return resp.data
  }

  const addTopicMembers = async (topicId: string, userIds: string[]): Promise<AddTopicMembersResponseDto> => {
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    const resp = await ctx.api.addTopicMembers(topicId, userIds, epoch)
    ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.addTopicMembers')
    await host.loadRoomMembers(topicId, { reset: true, expectedEpoch: epoch }).catch(() => {})
    return resp.data
  }

  const leaveTopic = async (topicId: string): Promise<LeaveTopicResponseDto> => {
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    const cachedTopic = host.findTopicById(topicId)
    const knownParentId = cachedTopic?.parentRoomId ?? host.getRoom(topicId)?.parentRoomId ?? null
    const wasActive = host.getActiveRoomId() === topicId

    const resp = await ctx.api.leaveTopic(topicId, epoch)
    ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.leaveTopic')
    const parentRoomId = resp.data.parentRoomId || knownParentId
    if (parentRoomId) {
      host.setTopicsForParent(
        parentRoomId,
        host
          .getTopicsForParent(parentRoomId)
          .map((t) => (t.topicId === topicId ? { ...t, joined: false, hasUnreadMention: false } : t))
      )
    }
    await host.evictRoomLocalState(topicId, epoch, undefined, { skipActiveFallback: true })
    if (wasActive && parentRoomId && ctx.platform.sessionEpoch.isCurrent(epoch)) {
      host.setTopicNotice('已退出话题，已返回主对话')
      await host.selectRoom(parentRoomId)
    }
    return resp.data
  }

  const removeTopicMember = async (topicId: string, userId: string): Promise<RemoveTopicMemberResponseDto> => {
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    const resp = await ctx.api.removeTopicMember(topicId, userId, epoch)
    ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.removeTopicMember')
    host.patchMembers(topicId, (members) => members.filter((m) => m.userId !== userId))
    await host.loadRoomMembers(topicId, { reset: true, expectedEpoch: epoch }).catch(() => {})
    return resp.data
  }

  const loadTopicBotWorkspaces = async (topicId: string): Promise<TopicBotWorkspaceItemDto[]> => {
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    const resp = await ctx.api.listTopicBotWorkspaces(topicId, epoch)
    ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.loadTopicBotWorkspaces')
    return resp.data.items ?? []
  }

  const updateTopicBotWorkspace = async (
    topicId: string,
    botId: string,
    customCwd: string | null
  ): Promise<UpdateTopicBotWorkspaceResponseDto> => {
    const ctx = getV2CoreContext()
    const epoch = ctx.platform.sessionEpoch.current
    const resp = await ctx.api.updateTopicBotWorkspace(topicId, botId, customCwd, epoch)
    ctx.platform.sessionEpoch.assertCurrent(epoch, 'v2Chat.updateTopicBotWorkspace')
    return resp.data
  }

  return {
    resetLoadGens,
    loadTopics,
    createTopic,
    updateTopic,
    renameTopic,
    updateTopicAnnouncement,
    deleteTopic,
    joinTopic,
    addTopicMembers,
    leaveTopic,
    removeTopicMember,
    loadTopicBotWorkspaces,
    updateTopicBotWorkspace
  }
}
