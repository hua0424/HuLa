import { onBeforeUnmount, onMounted, type Ref, ref } from 'vue'
import type { LightboxItem, LightboxState } from '@/components/chat-render/lightboxTypes'
import { getV2CoreContext } from '@/core/context'
import { BOT_FULL_TEXT_EXPAND_MAX_BYTES } from '@/core/markdown'
import {
  FULL_TEXT_ATTACHMENT_ROLE,
  type FullTextViewState,
  type MixedAttachmentItem,
  normalizeMessageBody
} from '@/core/messageBody'
import type { V2TimelineItem } from '@/core/types'
import { SessionEpochStaleError, V2HttpError } from '@/platform/contracts/http'

export interface AttachmentPreviewEntry {
  url: string
  localCached: boolean
}

export interface AttachmentErrorEntry {
  code: string
  message: string
  retryable: boolean
}

export interface MessageAttachmentSlice {
  previews: Record<string, AttachmentPreviewEntry>
  errors: Record<string, AttachmentErrorEntry>
  loading: Record<string, boolean>
  fullText: Record<string, FullTextViewState>
}

const EMPTY_PREVIEWS: Record<string, AttachmentPreviewEntry> = Object.freeze({})
const EMPTY_ERRORS: Record<string, AttachmentErrorEntry> = Object.freeze({})
const EMPTY_LOADING: Record<string, boolean> = Object.freeze({})
const EMPTY_FULL_TEXT: Record<string, FullTextViewState> = Object.freeze({})

const EMPTY_MESSAGE_SLICE: MessageAttachmentSlice = Object.freeze({
  previews: EMPTY_PREVIEWS,
  errors: EMPTY_ERRORS,
  loading: EMPTY_LOADING,
  fullText: EMPTY_FULL_TEXT
})

export function useV2RoomAttachments(options: { roomId: Ref<string | null>; visibleTimeline: Ref<V2TimelineItem[]> }) {
  const isNativePlatform = ref(false)
  const lightboxState = ref<LightboxState | null>(null)
  const previewAttachment = ref<MixedAttachmentItem | null>(null)
  const attachmentPreviewById = ref<Record<string, AttachmentPreviewEntry>>({})
  const attachmentErrorById = ref<Record<string, AttachmentErrorEntry>>({})
  const loadingAttachments = ref<Record<string, boolean>>({})
  const attachmentAbortControllers = new Map<string, AbortController>()
  const inFlightPreviewPromises = new Map<string, Promise<void>>()

  // #625：FULL_TEXT 展开全文严格仅存在当前房间组件内存中，切房/卸载/切号即中止并清空
  const fullTextStateById = ref<Record<string, FullTextViewState>>({})
  const fullTextAbortControllers = new Map<string, AbortController>()
  const inFlightFullTextPromises = new Map<string, Promise<void>>()

  // 当前房已加载预览持有的 ObjectURL 租约集合，切房/卸载统一 release
  const roomRetainedUrls = new Set<string>()
  // 按消息 key 缓存的切片对象，确保某条消息的附件状态变化绝不导致其他消息 V2MessageBody 重渲染
  const messageSliceCache = new Map<
    string,
    {
      attachmentIds: string[]
      slice: MessageAttachmentSlice
    }
  >()

  let unsubEpochChange: (() => void) | null = null

  const getCoreContextOrNull = (): ReturnType<typeof getV2CoreContext> | null => {
    try {
      return getV2CoreContext()
    } catch {
      return null
    }
  }

  const releaseAllRoomPreviewUrls = () => {
    if (roomRetainedUrls.size === 0) return
    const ctx = getCoreContextOrNull()
    for (const url of Array.from(roomRetainedUrls)) {
      roomRetainedUrls.delete(url)
      ctx?.platform.file.releaseObjectUrl?.(url)
    }
  }

  const classifyAttachmentLoadError = (error: unknown): AttachmentErrorEntry => {
    if (error instanceof V2HttpError) {
      if (error.status === 410 || error.code === 'ATTACHMENT_EXPIRED') {
        return { code: 'ATTACHMENT_EXPIRED', message: '附件已过期，未缓存到本地', retryable: false }
      }
      if (error.status === 404 || error.code === 'ATTACHMENT_NOT_FOUND') {
        return { code: 'ATTACHMENT_NOT_FOUND', message: '附件不存在或当前无权访问', retryable: false }
      }
      if (error.status === 503 || error.code === 'ATTACHMENT_UNAVAILABLE') {
        return { code: 'ATTACHMENT_UNAVAILABLE', message: '附件存储暂不可用，请稍后重试', retryable: true }
      }
      return { code: error.code, message: `${error.code}: ${error.message}`, retryable: true }
    }
    return {
      code: 'DOWNLOAD_ERROR',
      message: error instanceof Error ? error.message : String(error),
      retryable: true
    }
  }

  const ensureAttachmentAbortController = (attachmentId: string): AbortController => {
    const existing = attachmentAbortControllers.get(attachmentId)
    if (existing && !existing.signal.aborted) {
      return existing
    }
    const next = new AbortController()
    attachmentAbortControllers.set(attachmentId, next)
    return next
  }

  const cancelAttachmentDownload = (attachmentId: string) => {
    const ctrl = attachmentAbortControllers.get(attachmentId)
    if (ctrl) {
      attachmentAbortControllers.delete(attachmentId)
      ctrl.abort()
    }
    inFlightPreviewPromises.delete(attachmentId)
    if (loadingAttachments.value[attachmentId]) {
      const nextLoading = { ...loadingAttachments.value }
      delete nextLoading[attachmentId]
      loadingAttachments.value = nextLoading
    }
  }

  const loadAttachmentPreview = async (body: MixedAttachmentItem): Promise<void> => {
    const currentRoomId = options.roomId.value
    if (!currentRoomId) return
    const existingPromise = inFlightPreviewPromises.get(body.attachmentId)
    if (existingPromise) {
      await existingPromise
      return
    }

    const ctx = getCoreContextOrNull()
    if (!ctx) return
    const epoch = ctx.platform.sessionEpoch.current
    const ctrl = ensureAttachmentAbortController(body.attachmentId)
    const signal = ctrl.signal

    loadingAttachments.value = { ...loadingAttachments.value, [body.attachmentId]: true }
    if (attachmentErrorById.value[body.attachmentId]) {
      const nextErr = { ...attachmentErrorById.value }
      delete nextErr[body.attachmentId]
      attachmentErrorById.value = nextErr
    }

    let registered = false
    let settled = false
    let run!: Promise<void>
    run = (async () => {
      try {
        const res = await ctx.platform.file.resolveAttachmentPreviewUrl({
          attachmentId: body.attachmentId,
          roomId: currentRoomId,
          fileName: body.fileName,
          contentType: body.contentType,
          expiresAt: body.expiresAt,
          sessionEpoch: epoch,
          signal,
          retainLease: true
        })
        if (signal.aborted || !ctx.platform.sessionEpoch.isCurrent(epoch) || options.roomId.value !== currentRoomId) {
          ctx.platform.file.releaseObjectUrl?.(res.url)
          return
        }
        if (res.url) {
          if (roomRetainedUrls.has(res.url)) {
            // resolveAttachmentPreviewUrl(retainLease: true) 已原子持有 1 份新租约，去重释放多余份以保持每 URL 严格 1 份房间租约
            ctx.platform.file.releaseObjectUrl?.(res.url)
          } else {
            roomRetainedUrls.add(res.url)
          }
        }
        attachmentPreviewById.value = {
          ...attachmentPreviewById.value,
          [body.attachmentId]: res
        }
      } catch (error) {
        if (
          signal.aborted ||
          error instanceof SessionEpochStaleError ||
          (error instanceof Error && error.name === 'AbortError')
        ) {
          return
        }
        if (!ctx.platform.sessionEpoch.isCurrent(epoch) || options.roomId.value !== currentRoomId) return
        attachmentErrorById.value = {
          ...attachmentErrorById.value,
          [body.attachmentId]: classifyAttachmentLoadError(error)
        }
      } finally {
        settled = true
        // 仅允许当前仍持有该 attachmentId 令牌的本次任务清理 loading，避免旧账号迟到回调误删新账号进行中状态
        const isCurrentRun = registered
          ? inFlightPreviewPromises.get(body.attachmentId) === run
          : attachmentAbortControllers.get(body.attachmentId) === ctrl
        if (inFlightPreviewPromises.get(body.attachmentId) === run) {
          inFlightPreviewPromises.delete(body.attachmentId)
        }
        if (attachmentAbortControllers.get(body.attachmentId) === ctrl) {
          attachmentAbortControllers.delete(body.attachmentId)
        }
        if (isCurrentRun && loadingAttachments.value[body.attachmentId]) {
          const nextLoading = { ...loadingAttachments.value }
          delete nextLoading[body.attachmentId]
          loadingAttachments.value = nextLoading
        }
      }
    })()

    if (!settled) {
      registered = true
      inFlightPreviewPromises.set(body.attachmentId, run)
    }
    await run
  }

  const openImageLightbox = (clickedImg: MixedAttachmentItem, item: V2TimelineItem) => {
    const normalized = normalizeMessageBody(item.kind, item.body)
    const loadedItems: LightboxItem[] = []
    let initialIndex = 0
    for (const img of normalized.images) {
      const preview = attachmentPreviewById.value[img.attachmentId]
      if (!preview) continue
      if (img.attachmentId === clickedImg.attachmentId) {
        initialIndex = loadedItems.length
      }
      loadedItems.push({
        kind: 'image',
        src: preview.url,
        title: img.fileName,
        attachmentId: img.attachmentId
      })
    }
    if (loadedItems.length === 0) return
    lightboxState.value = { items: loadedItems, initialIndex }
  }

  const openSvgLightbox = (svgItem: LightboxItem) => {
    lightboxState.value = { items: [svgItem], initialIndex: 0 }
  }

  const openFilePreview = (file: MixedAttachmentItem) => {
    previewAttachment.value = file
  }

  const openImageAttachment = async (body: MixedAttachmentItem) => {
    const currentRoomId = options.roomId.value
    if (!currentRoomId) return
    const ctx = getCoreContextOrNull()
    if (!ctx) return
    const epoch = ctx.platform.sessionEpoch.current
    const ctrl = ensureAttachmentAbortController(body.attachmentId)
    const signal = ctrl.signal

    if (ctx.platform.file.requiresLocalCacheBeforeOpen && !attachmentPreviewById.value[body.attachmentId]) {
      await loadAttachmentPreview(body)
      if (
        signal.aborted ||
        !ctx.platform.sessionEpoch.isCurrent(epoch) ||
        options.roomId.value !== currentRoomId ||
        !attachmentPreviewById.value[body.attachmentId]
      ) {
        return
      }
    }
    try {
      await ctx.platform.file.openOrSaveAttachment(body.attachmentId, epoch, signal)
    } catch (error) {
      if (
        signal.aborted ||
        error instanceof SessionEpochStaleError ||
        (error instanceof Error && error.name === 'AbortError')
      ) {
        return
      }
      if (!ctx.platform.sessionEpoch.isCurrent(epoch) || options.roomId.value !== currentRoomId) return
      attachmentErrorById.value = {
        ...attachmentErrorById.value,
        [body.attachmentId]: classifyAttachmentLoadError(error)
      }
    } finally {
      if (attachmentAbortControllers.get(body.attachmentId) === ctrl) {
        attachmentAbortControllers.delete(body.attachmentId)
      }
    }
  }

  const downloadImageByAttachmentId = async (attachmentId: string) => {
    for (const item of options.visibleTimeline.value) {
      const normalized = normalizeMessageBody(item.kind, item.body)
      const found = normalized.images.find((img) => img.attachmentId === attachmentId)
      if (found) {
        await openImageAttachment(found)
        return
      }
    }
  }

  const downloadFileAttachment = async (body: MixedAttachmentItem) => {
    const currentRoomId = options.roomId.value
    if (!currentRoomId) return
    const ctx = getCoreContextOrNull()
    if (!ctx) return
    const epoch = ctx.platform.sessionEpoch.current

    // 平台能力由 FilePort.requiresLocalCacheBeforeOpen 声明：
    // 原生端先经 resolveAttachmentPreviewUrl 落盘缓存再打开；Web 端严禁走 IDB，直接 HEAD 预检 + 原生下载流
    if (ctx.platform.file.requiresLocalCacheBeforeOpen) {
      if (!attachmentPreviewById.value[body.attachmentId]) {
        await loadAttachmentPreview(body)
      }
      if (
        !ctx.platform.sessionEpoch.isCurrent(epoch) ||
        options.roomId.value !== currentRoomId ||
        !attachmentPreviewById.value[body.attachmentId]
      ) {
        return
      }
      const ctrl = ensureAttachmentAbortController(body.attachmentId)
      try {
        await ctx.platform.file.openOrSaveAttachment(body.attachmentId, epoch, ctrl.signal)
      } catch (error) {
        if (
          ctrl.signal.aborted ||
          error instanceof SessionEpochStaleError ||
          (error instanceof Error && error.name === 'AbortError')
        ) {
          return
        }
        if (!ctx.platform.sessionEpoch.isCurrent(epoch) || options.roomId.value !== currentRoomId) return
        attachmentErrorById.value = {
          ...attachmentErrorById.value,
          [body.attachmentId]: classifyAttachmentLoadError(error)
        }
      } finally {
        if (attachmentAbortControllers.get(body.attachmentId) === ctrl) {
          attachmentAbortControllers.delete(body.attachmentId)
        }
      }
      return
    }

    if (loadingAttachments.value[body.attachmentId]) return
    const ctrl = ensureAttachmentAbortController(body.attachmentId)
    const signal = ctrl.signal
    loadingAttachments.value = { ...loadingAttachments.value, [body.attachmentId]: true }
    if (attachmentErrorById.value[body.attachmentId]) {
      const nextErr = { ...attachmentErrorById.value }
      delete nextErr[body.attachmentId]
      attachmentErrorById.value = nextErr
    }

    try {
      await ctx.platform.file.openOrSaveAttachment(body.attachmentId, epoch, signal)
    } catch (error) {
      if (
        signal.aborted ||
        error instanceof SessionEpochStaleError ||
        (error instanceof Error && error.name === 'AbortError')
      ) {
        return
      }
      if (!ctx.platform.sessionEpoch.isCurrent(epoch) || options.roomId.value !== currentRoomId) return
      attachmentErrorById.value = {
        ...attachmentErrorById.value,
        [body.attachmentId]: classifyAttachmentLoadError(error)
      }
    } finally {
      const isCurrentCtrl = attachmentAbortControllers.get(body.attachmentId) === ctrl
      if (isCurrentCtrl) {
        attachmentAbortControllers.delete(body.attachmentId)
      }
      if (isCurrentCtrl && loadingAttachments.value[body.attachmentId]) {
        const nextLoading = { ...loadingAttachments.value }
        delete nextLoading[body.attachmentId]
        loadingAttachments.value = nextLoading
      }
    }
  }

  const classifyFullTextLoadError = (error: unknown): AttachmentErrorEntry => {
    if (error instanceof V2HttpError) {
      if (error.status === 410 || error.code === 'ATTACHMENT_EXPIRED') {
        return { code: 'ATTACHMENT_EXPIRED', message: '完整回复已过期，无法展开，请查看上方预览', retryable: false }
      }
      if (error.status === 404 || error.code === 'ATTACHMENT_NOT_FOUND') {
        return { code: 'ATTACHMENT_NOT_FOUND', message: '完整回复不存在或当前无权访问', retryable: false }
      }
      if (error.status === 503 || error.code === 'ATTACHMENT_UNAVAILABLE') {
        return { code: 'ATTACHMENT_UNAVAILABLE', message: '完整回复加载暂不可用，请稍后重试', retryable: true }
      }
      return { code: error.code, message: `${error.code}: ${error.message}`, retryable: true }
    }
    return {
      code: 'FULL_TEXT_LOAD_ERROR',
      message: error instanceof Error ? error.message : String(error),
      retryable: true
    }
  }

  const cancelFullTextLoad = (attachmentId: string) => {
    const ctrl = fullTextAbortControllers.get(attachmentId)
    if (ctrl) {
      fullTextAbortControllers.delete(attachmentId)
      ctrl.abort()
    }
    inFlightFullTextPromises.delete(attachmentId)
    const existing = fullTextStateById.value[attachmentId]
    if (existing?.loading) {
      if (existing.text !== null) {
        fullTextStateById.value = {
          ...fullTextStateById.value,
          [attachmentId]: { ...existing, loading: false }
        }
      } else {
        const next = { ...fullTextStateById.value }
        delete next[attachmentId]
        fullTextStateById.value = next
      }
    }
  }

  const collapseFullText = (attachmentId: string) => {
    const existing = fullTextStateById.value[attachmentId]
    if (!existing) return
    fullTextStateById.value = {
      ...fullTextStateById.value,
      [attachmentId]: { ...existing, expanded: false }
    }
  }

  const expandFullText = async (body: MixedAttachmentItem): Promise<void> => {
    const currentRoomId = options.roomId.value
    if (!currentRoomId) return
    // #625：> 2 MiB 展开前即拦截，绝不发起网络请求
    if (body.byteSize > BOT_FULL_TEXT_EXPAND_MAX_BYTES) {
      return
    }

    const existingState = fullTextStateById.value[body.attachmentId]
    if (existingState?.text !== null && existingState?.text !== undefined) {
      fullTextStateById.value = {
        ...fullTextStateById.value,
        [body.attachmentId]: {
          expanded: true,
          loading: false,
          text: existingState.text,
          error: null
        }
      }
      return
    }

    const existingPromise = inFlightFullTextPromises.get(body.attachmentId)
    if (existingPromise) {
      await existingPromise
      return
    }

    const ctx = getCoreContextOrNull()
    if (!ctx) return
    const epoch = ctx.platform.sessionEpoch.current
    const ctrl = new AbortController()
    fullTextAbortControllers.set(body.attachmentId, ctrl)
    const signal = ctrl.signal

    fullTextStateById.value = {
      ...fullTextStateById.value,
      [body.attachmentId]: {
        expanded: false,
        loading: true,
        text: null,
        error: null
      }
    }

    let registered = false
    let settled = false
    let run!: Promise<void>
    run = (async () => {
      try {
        const text = await ctx.platform.file.readAttachmentText({
          attachmentId: body.attachmentId,
          roomId: currentRoomId,
          fileName: body.fileName,
          contentType: body.contentType,
          expiresAt: body.expiresAt,
          sessionEpoch: epoch,
          signal
        })
        if (signal.aborted || !ctx.platform.sessionEpoch.isCurrent(epoch) || options.roomId.value !== currentRoomId) {
          return
        }
        fullTextStateById.value = {
          ...fullTextStateById.value,
          [body.attachmentId]: {
            expanded: true,
            loading: false,
            text,
            error: null
          }
        }
      } catch (error) {
        if (
          signal.aborted ||
          error instanceof SessionEpochStaleError ||
          (error instanceof Error && error.name === 'AbortError')
        ) {
          return
        }
        if (!ctx.platform.sessionEpoch.isCurrent(epoch) || options.roomId.value !== currentRoomId) return
        fullTextStateById.value = {
          ...fullTextStateById.value,
          [body.attachmentId]: {
            expanded: false,
            loading: false,
            text: null,
            error: classifyFullTextLoadError(error)
          }
        }
      } finally {
        settled = true
        const isCurrentRun = registered
          ? inFlightFullTextPromises.get(body.attachmentId) === run
          : fullTextAbortControllers.get(body.attachmentId) === ctrl
        if (inFlightFullTextPromises.get(body.attachmentId) === run) {
          inFlightFullTextPromises.delete(body.attachmentId)
        }
        if (fullTextAbortControllers.get(body.attachmentId) === ctrl) {
          fullTextAbortControllers.delete(body.attachmentId)
        }
        if (isCurrentRun && fullTextStateById.value[body.attachmentId]?.loading) {
          const next = { ...fullTextStateById.value }
          delete next[body.attachmentId]
          fullTextStateById.value = next
        }
      }
    })()

    if (!settled) {
      registered = true
      inFlightFullTextPromises.set(body.attachmentId, run)
    }
    await run
  }

  const getCopyableText = (item: V2TimelineItem): string => {
    const normalized = normalizeMessageBody(item.kind, item.body)
    if (item.senderType === 'BOT') {
      const fullTextAtt = normalized.files.find((file) => file.role === FULL_TEXT_ATTACHMENT_ROLE)
      if (fullTextAtt) {
        const state = fullTextStateById.value[fullTextAtt.attachmentId]
        if (state?.expanded && state.text !== null && state.text.trim().length > 0) {
          return state.text
        }
      }
    }
    const text = item.kind === 'TEXT' && item.text ? item.text : normalized.text
    return text.trim().length > 0 ? text : ''
  }

  const getMessageAttachmentSlice = (item: V2TimelineItem): MessageAttachmentSlice => {
    const normalized = normalizeMessageBody(item.kind, item.body)
    if (normalized.attachments.length === 0) {
      return EMPTY_MESSAGE_SLICE
    }
    const ids = normalized.attachments.map((att) => att.attachmentId)
    const previewMap = attachmentPreviewById.value
    const errorMap = attachmentErrorById.value
    const loadingMap = loadingAttachments.value
    const fullTextMap = fullTextStateById.value

    const cached = messageSliceCache.get(item.key)
    if (cached && cached.attachmentIds.length === ids.length) {
      let unchanged = true
      for (let i = 0; i < ids.length; i += 1) {
        const id = ids[i]
        if (
          cached.attachmentIds[i] !== id ||
          cached.slice.previews[id] !== previewMap[id] ||
          cached.slice.errors[id] !== errorMap[id] ||
          cached.slice.loading[id] !== loadingMap[id] ||
          cached.slice.fullText[id] !== fullTextMap[id]
        ) {
          unchanged = false
          break
        }
      }
      if (unchanged) {
        return cached.slice
      }
    }

    let previews: Record<string, AttachmentPreviewEntry> = EMPTY_PREVIEWS
    let errors: Record<string, AttachmentErrorEntry> = EMPTY_ERRORS
    let loading: Record<string, boolean> = EMPTY_LOADING
    let fullText: Record<string, FullTextViewState> = EMPTY_FULL_TEXT

    for (const id of ids) {
      if (previewMap[id] !== undefined) {
        if (previews === EMPTY_PREVIEWS) previews = {}
        previews[id] = previewMap[id]
      }
      if (errorMap[id] !== undefined) {
        if (errors === EMPTY_ERRORS) errors = {}
        errors[id] = errorMap[id]
      }
      if (loadingMap[id] !== undefined) {
        if (loading === EMPTY_LOADING) loading = {}
        loading[id] = loadingMap[id]
      }
      if (fullTextMap[id] !== undefined) {
        if (fullText === EMPTY_FULL_TEXT) fullText = {}
        fullText[id] = fullTextMap[id]
      }
    }

    // 尽量复用未变化的子字典引用
    if (cached) {
      const sameDict = <T>(a: Record<string, T>, b: Record<string, T>) => {
        if (a === b) return true
        const keysA = Object.keys(a)
        const keysB = Object.keys(b)
        if (keysA.length !== keysB.length) return false
        return keysA.every((k) => Object.is(a[k], b[k]))
      }
      if (sameDict(cached.slice.previews, previews)) previews = cached.slice.previews
      if (sameDict(cached.slice.errors, errors)) errors = cached.slice.errors
      if (sameDict(cached.slice.loading, loading)) loading = cached.slice.loading
      if (sameDict(cached.slice.fullText, fullText)) fullText = cached.slice.fullText
    }

    const nextSlice: MessageAttachmentSlice = { previews, errors, loading, fullText }
    messageSliceCache.set(item.key, { attachmentIds: ids, slice: nextSlice })
    return nextSlice
  }

  const abortAndResetPreviews = () => {
    lightboxState.value = null
    previewAttachment.value = null
    releaseAllRoomPreviewUrls()
    for (const ctrl of attachmentAbortControllers.values()) {
      ctrl.abort()
    }
    attachmentAbortControllers.clear()
    inFlightPreviewPromises.clear()
    attachmentPreviewById.value = {}
    attachmentErrorById.value = {}
    loadingAttachments.value = {}
    for (const ctrl of fullTextAbortControllers.values()) {
      ctrl.abort()
    }
    fullTextAbortControllers.clear()
    inFlightFullTextPromises.clear()
    fullTextStateById.value = {}
    messageSliceCache.clear()
  }

  onMounted(() => {
    const ctx = getCoreContextOrNull()
    if (!ctx) return
    isNativePlatform.value = ctx.platform.runtime.isNative
    unsubEpochChange = ctx.platform.sessionEpoch.onChange(() => {
      abortAndResetPreviews()
    })
  })

  onBeforeUnmount(() => {
    unsubEpochChange?.()
    unsubEpochChange = null
    abortAndResetPreviews()
  })

  return {
    isNativePlatform,
    lightboxState,
    previewAttachment,
    attachmentPreviewById,
    attachmentErrorById,
    loadingAttachments,
    fullTextStateById,
    getCopyableText,
    getMessageAttachmentSlice,
    loadAttachmentPreview,
    cancelAttachmentDownload,
    openImageLightbox,
    openSvgLightbox,
    openFilePreview,
    downloadImageByAttachmentId,
    downloadFileAttachment,
    expandFullText,
    collapseFullText,
    cancelFullTextLoad,
    abortAndResetPreviews
  }
}
