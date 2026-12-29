import { buildAccountScopeSegment, normalizeDeploymentKey, resolveV2Endpoints } from '@/config/deployment'
import type {
  AuthPort,
  FilePort,
  HttpPort,
  HttpRequestOptions,
  HttpResponse,
  ListRoomMessagesParams,
  LocalAttachmentRecord,
  LocalContactRecord,
  LocalMessageRecord,
  LocalOutboxRecord,
  LocalReadPositionRecord,
  LocalRoomRecord,
  LoginInput,
  LogoutReason,
  NativeFileDropEvent,
  PickedFile,
  RegisterInput,
  StoragePort,
  StorageScope,
  V2Account,
  V2Session,
  V2WsFrame,
  V2WsFrameType,
  WindowNotice,
  WindowPort,
  WsPort,
  WsReconnectPayload,
  WsState
} from '@/platform/contracts'
import {
  MAX_ATTACHMENT_BYTES,
  MAX_AVATAR_BYTES,
  MIN_ATTACHMENT_BYTES,
  sanitizeExternalUrl,
  SessionEpochStaleError,
  V2HttpError,
  WS_DEFAULT_HEARTBEAT_INTERVAL_MS,
  shouldAutoReconnect
} from '@/platform/contracts'
import { createPlatformContext, type PlatformContext, type RuntimePlatform } from '@/platform/runtime'
import { SessionEpochController } from '@/platform/sessionEpoch'

export interface MockAccountSeed {
  id: string
  username: string
  password: string
  displayName: string
  avatarUrl?: string | null
}

export interface MockPlatformOptions {
  runtimePlatform?: RuntimePlatform
  deploymentKey?: string
  accounts?: MockAccountSeed[]
}

export type MockHttpHandler = (
  options: HttpRequestOptions,
  context: {
    session: V2Session | null
    capturedEpoch: number
    requestId: string
    headers: Record<string, string>
  }
) => Promise<unknown> | unknown

interface AccountPartition {
  deploymentKey: string
  accountId: string
  rooms: Map<string, LocalRoomRecord>
  messages: Map<string, Map<string, LocalMessageRecord>>
  outbox: Map<string, LocalOutboxRecord>
  contacts: Map<string, LocalContactRecord>
  readPositions: Map<string, LocalReadPositionRecord>
  attachments: Map<string, LocalAttachmentRecord>
  meta: Map<string, string>
}

export interface MockPlatformControls {
  setHttpHandler(handler: MockHttpHandler | null): void
  queuePickedFiles(files: PickedFile[]): void
  setNativePathResolver(
    resolver: ((paths: string[], options?: { maxBytes?: number }) => Promise<PickedFile[]>) | null
  ): void
  simulateNativeFileDrop(event: NativeFileDropEvent): void
  simulateUnauthorized(code?: string, message?: string): void
  simulateIncomingFrame(frame: V2WsFrame, targetEpoch?: number): boolean
  getSentWsFrames(): Array<{ frame: V2WsFrame; epoch: number }>
  getWindowEvents(): Array<{ action: 'openHomeAndCloseLogin' | 'openLoginAndCloseHome'; notice?: WindowNotice }>
  getOpenedExternalUrls(): string[]
  getOpenedAttachments(): string[]
  isObjectUrlActive(url: string): boolean
  getActiveObjectUrlCount(): number
}

export interface MockPlatformBundle {
  readonly mode: 'mock'
  readonly runtime: PlatformContext
  readonly sessionEpoch: SessionEpochController
  readonly auth: AuthPort
  readonly http: HttpPort
  readonly ws: WsPort
  readonly storage: StoragePort
  readonly file: FilePort
  readonly window: WindowPort
  readonly controls: MockPlatformControls
}

const DEFAULT_ACCOUNTS: MockAccountSeed[] = [
  {
    id: 'usr_alice_01',
    username: 'alice',
    password: 'password123',
    displayName: 'Alice',
    avatarUrl: null
  },
  {
    id: 'usr_bob_02',
    username: 'bob',
    password: 'password123',
    displayName: 'Bob',
    avatarUrl: null
  }
]

function createEmptyPartition(deploymentKey: string, accountId: string): AccountPartition {
  return {
    deploymentKey,
    accountId,
    rooms: new Map(),
    messages: new Map(),
    outbox: new Map(),
    contacts: new Map(),
    readPositions: new Map(),
    attachments: new Map(),
    meta: new Map()
  }
}

function nextId(prefix: string, counter: { value: number }): string {
  counter.value += 1
  return `${prefix}_${counter.value}`
}

export function createMockPlatform(options: MockPlatformOptions = {}): MockPlatformBundle {
  const runtime = createPlatformContext(options.runtimePlatform ?? 'tauri-windows')
  const deploymentKey = options.deploymentKey
    ? normalizeDeploymentKey(options.deploymentKey)
    : resolveV2Endpoints({ runtimePlatform: runtime.runtimePlatform }).deploymentKey

  const sessionEpoch = new SessionEpochController()
  const idCounter = { value: 0 }

  const accountSeeds = new Map<string, MockAccountSeed>()
  for (const seed of options.accounts ?? DEFAULT_ACCOUNTS) {
    accountSeeds.set(seed.username, { ...seed })
  }

  let currentSession: V2Session | null = null
  let currentAccessToken: string | null = null
  let currentCsrfToken: string | null = null
  const sessionListeners = new Set<(session: V2Session | null, epoch: number) => void>()

  // 内存隔离分区表：按 deploymentHash + safeAccountKey 独立存储，切号后数据保留不串号
  const partitions = new Map<string, AccountPartition>()
  let activeScopeKey: string | null = null
  let activeScopeEpoch: number | null = null

  const requirePartition = (epoch: number): AccountPartition => {
    sessionEpoch.assertCurrent(epoch, 'storage')
    if (activeScopeKey === null || activeScopeEpoch !== epoch) {
      throw new SessionEpochStaleError(epoch, sessionEpoch.current, 'storage_scope_closed')
    }
    const partition = partitions.get(activeScopeKey)
    if (!partition) {
      throw new SessionEpochStaleError(epoch, sessionEpoch.current, 'storage_partition_missing')
    }
    return partition
  }

  const storage: StoragePort = {
    async openScope(scope: StorageScope): Promise<void> {
      sessionEpoch.assertCurrent(scope.sessionEpoch, 'storage.openScope')
      const normalizedDeployment = normalizeDeploymentKey(scope.deploymentKey)
      const scopeKey = buildAccountScopeSegment(normalizedDeployment, scope.accountId)
      const existing = partitions.get(scopeKey)
      if (existing) {
        if (existing.deploymentKey !== normalizedDeployment || existing.accountId !== scope.accountId) {
          throw new Error(`Storage scope collision for key ${scopeKey}`)
        }
      } else {
        partitions.set(scopeKey, createEmptyPartition(normalizedDeployment, scope.accountId))
      }
      activeScopeKey = scopeKey
      activeScopeEpoch = scope.sessionEpoch
    },

    async closeScope(epoch: number): Promise<void> {
      if (activeScopeEpoch === null || epoch >= activeScopeEpoch) {
        activeScopeKey = null
        activeScopeEpoch = null
      }
    },

    async upsertRooms(rooms: LocalRoomRecord[], epoch: number): Promise<void> {
      const partition = requirePartition(epoch)
      for (const room of rooms) {
        partition.rooms.set(room.roomId, { ...room })
      }
    },

    async listRooms(epoch: number): Promise<LocalRoomRecord[]> {
      const partition = requirePartition(epoch)
      return Array.from(partition.rooms.values())
        .map((room) => ({ ...room }))
        .sort((a, b) => {
          if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
          if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt ? -1 : 1
          if (a.roomId === b.roomId) return 0
          return a.roomId < b.roomId ? -1 : 1
        })
    },

    async deleteRoom(roomId: string, epoch: number): Promise<void> {
      const partition = requirePartition(epoch)
      partition.rooms.delete(roomId)
      partition.messages.delete(roomId)
      partition.readPositions.delete(roomId)
      for (const [cid, item] of partition.outbox.entries()) {
        if (item.roomId === roomId) {
          partition.outbox.delete(cid)
        }
      }
      for (const [aid, att] of partition.attachments.entries()) {
        if (att.roomId === roomId) {
          partition.attachments.delete(aid)
        }
      }
    },

    async upsertMessages(messages: LocalMessageRecord[], epoch: number): Promise<void> {
      const partition = requirePartition(epoch)
      for (const message of messages) {
        let roomMap = partition.messages.get(message.roomId)
        if (!roomMap) {
          roomMap = new Map()
          partition.messages.set(message.roomId, roomMap)
        }
        roomMap.set(message.messageId, { ...message })
      }
    },

    async listRoomMessages(params: ListRoomMessagesParams, epoch: number): Promise<LocalMessageRecord[]> {
      const partition = requirePartition(epoch)
      const roomMap = partition.messages.get(params.roomId)
      if (!roomMap) return []

      const before = params.beforeSeq !== undefined ? BigInt(params.beforeSeq) : null
      const sorted = Array.from(roomMap.values())
        .filter((item) => (before === null ? true : BigInt(item.seq) < before))
        .sort((a, b) => {
          const diff = BigInt(a.seq) - BigInt(b.seq)
          if (diff < 0n) return -1
          if (diff > 0n) return 1
          return a.messageId.localeCompare(b.messageId)
        })

      const slice = params.limit > 0 ? sorted.slice(-params.limit) : []
      return slice.map((item) => ({ ...item }))
    },

    async deleteRoomMessagesUpToSeq(roomId: string, maxSeqInclusive: string, epoch: number): Promise<void> {
      const partition = requirePartition(epoch)
      const roomMap = partition.messages.get(roomId)
      if (!roomMap) return
      const boundary = BigInt(maxSeqInclusive.trim())
      for (const [messageId, msg] of roomMap.entries()) {
        if (BigInt(msg.seq) <= boundary) {
          roomMap.delete(messageId)
        }
      }
    },

    async putOutboxItem(item: LocalOutboxRecord, epoch: number): Promise<void> {
      const partition = requirePartition(epoch)
      partition.outbox.set(item.clientMessageId, { ...item })
    },

    async removeOutboxItem(clientMessageId: string, epoch: number): Promise<void> {
      const partition = requirePartition(epoch)
      partition.outbox.delete(clientMessageId)
    },

    async listOutboxItems(roomId: string | undefined, epoch: number): Promise<LocalOutboxRecord[]> {
      const partition = requirePartition(epoch)
      return Array.from(partition.outbox.values())
        .filter((item) => (roomId ? item.roomId === roomId : true))
        .sort((a, b) => a.createdAt - b.createdAt)
        .map((item) => ({ ...item }))
    },

    async upsertContacts(contacts: LocalContactRecord[], epoch: number): Promise<void> {
      const partition = requirePartition(epoch)
      for (const contact of contacts) {
        partition.contacts.set(contact.userId, { ...contact })
      }
    },

    async listContacts(epoch: number): Promise<LocalContactRecord[]> {
      const partition = requirePartition(epoch)
      return Array.from(partition.contacts.values()).map((item) => ({ ...item }))
    },

    async deleteContact(userId: string, epoch: number): Promise<void> {
      const partition = requirePartition(epoch)
      partition.contacts.delete(userId)
    },

    async replaceContacts(contacts: LocalContactRecord[], epoch: number): Promise<void> {
      const partition = requirePartition(epoch)
      partition.contacts.clear()
      for (const contact of contacts) {
        partition.contacts.set(contact.userId, { ...contact })
      }
    },

    async upsertReadPosition(roomId: string, readSeq: string, memberEpoch: string, epoch: number): Promise<void> {
      const partition = requirePartition(epoch)
      const nextRead = BigInt(readSeq)
      const nextEpoch = BigInt(memberEpoch)
      const existing = partition.readPositions.get(roomId)
      if (existing) {
        const existingEpoch = BigInt(existing.memberEpoch)
        const existingRead = BigInt(existing.readSeq)
        if (nextEpoch < existingEpoch || (nextEpoch === existingEpoch && nextRead <= existingRead)) {
          return
        }
      }
      partition.readPositions.set(roomId, {
        roomId,
        readSeq: nextRead.toString(),
        memberEpoch: nextEpoch.toString()
      })
    },

    async getReadPosition(roomId: string, epoch: number): Promise<LocalReadPositionRecord | null> {
      const partition = requirePartition(epoch)
      const record = partition.readPositions.get(roomId)
      return record ? { ...record } : null
    },

    async listReadPositions(epoch: number): Promise<LocalReadPositionRecord[]> {
      const partition = requirePartition(epoch)
      return Array.from(partition.readPositions.values()).map((record) => ({ ...record }))
    },

    async upsertAttachmentMeta(meta: LocalAttachmentRecord, epoch: number): Promise<void> {
      const partition = requirePartition(epoch)
      partition.attachments.set(meta.attachmentId, { ...meta })
    },

    async getAttachmentMeta(attachmentId: string, epoch: number): Promise<LocalAttachmentRecord | null> {
      const partition = requirePartition(epoch)
      const record = partition.attachments.get(attachmentId)
      return record ? { ...record } : null
    },

    async getMeta(key: string, epoch: number): Promise<string | null> {
      const partition = requirePartition(epoch)
      return partition.meta.get(key) ?? null
    },

    async setMeta(key: string, value: string, epoch: number): Promise<void> {
      const partition = requirePartition(epoch)
      partition.meta.set(key, value)
    },

    async deleteMeta(key: string, epoch: number): Promise<void> {
      const partition = requirePartition(epoch)
      partition.meta.delete(key)
    }
  }

  // Mock FilePort + 受管 ObjectURL 表
  const activeObjectUrls = new Map<string, number>()
  const openedAttachments: string[] = []
  let pickedFilesQueue: PickedFile[] = []
  let nativePathResolver: ((paths: string[], options?: { maxBytes?: number }) => Promise<PickedFile[]>) | null = null

  const file: FilePort = {
    requiresLocalCacheBeforeOpen: runtime.isNative,

    async pickFiles(pickOptions): Promise<PickedFile[]> {
      const selected = pickedFilesQueue.splice(0, pickOptions.multiple ? pickedFilesQueue.length : 1)
      for (const item of selected) {
        if (item.byteSize > pickOptions.maxBytes) {
          throw new Error(`文件超出上限 (${item.byteSize} > ${pickOptions.maxBytes})`)
        }
      }
      return selected
    },

    ...(runtime.isWindows
      ? {
          async resolveNativePaths(paths: string[], resolveOptions?: { maxBytes?: number }): Promise<PickedFile[]> {
            if (nativePathResolver) {
              return await nativePathResolver(paths, resolveOptions)
            }
            const maxBytes = resolveOptions?.maxBytes ?? MAX_ATTACHMENT_BYTES
            return paths.map((nativePath) => {
              const name = nativePath.replace(/\\/g, '/').split('/').pop() || 'attachment.bin'
              const lower = name.toLowerCase()
              const mimeType = lower.endsWith('.png')
                ? 'image/png'
                : lower.endsWith('.jpg') || lower.endsWith('.jpeg')
                  ? 'image/jpeg'
                  : lower.endsWith('.txt')
                    ? 'text/plain'
                    : 'application/octet-stream'
              const byteSize = Math.min(128, maxBytes)
              return {
                id: nextId('native_file', idCounter),
                name,
                mimeType,
                byteSize,
                nativePath
              }
            })
          }
        }
      : {}),

    async uploadPresignedAttachment(params): Promise<void> {
      sessionEpoch.assertCurrent(params.sessionEpoch, 'file.uploadPresignedAttachment')
      if (params.signal?.aborted) {
        const err = new Error('上传已取消')
        err.name = 'AbortError'
        throw err
      }
      if (params.file.byteSize < MIN_ATTACHMENT_BYTES) {
        throw new V2HttpError(400, 'INVALID_ARGUMENT', '空文件 (0 B) 不允许上传', nextId('req', idCounter))
      }
      if (params.file.byteSize > MAX_ATTACHMENT_BYTES) {
        throw new V2HttpError(413, 'ATTACHMENT_TOO_LARGE', '单附件超过 50 MiB 上限', nextId('req', idCounter))
      }
      params.onProgress?.(Math.floor(params.file.byteSize / 2), params.file.byteSize)
      params.onProgress?.(params.file.byteSize, params.file.byteSize)
      sessionEpoch.assertCurrent(params.sessionEpoch, 'file.uploadPresignedAttachment.after')
    },

    async uploadAvatar(params): Promise<{ avatarUrl: string }> {
      sessionEpoch.assertCurrent(params.sessionEpoch, 'file.uploadAvatar')
      if (params.file.byteSize > MAX_AVATAR_BYTES) {
        throw new V2HttpError(400, 'INVALID_ARGUMENT', '头像超过 2 MiB 上限', nextId('req', idCounter))
      }
      const avatarId = nextId('avatar', idCounter)
      return { avatarUrl: `/api/v2/assets/avatars/${avatarId}` }
    },

    async resolveAttachmentPreviewUrl(params) {
      sessionEpoch.assertCurrent(params.sessionEpoch, 'file.resolveAttachmentPreviewUrl')
      const url = runtime.isWeb
        ? `blob:mock-v2/${params.sessionEpoch}/${params.attachmentId}/${nextId('url', idCounter)}`
        : `asset://localhost/aichat_v2/${activeScopeKey ?? 'none'}/attachments/${params.attachmentId}`
      if (runtime.isWeb) {
        activeObjectUrls.set(url, params.sessionEpoch)
      }
      return { url, localCached: true }
    },

    async readAttachmentText(params): Promise<string> {
      sessionEpoch.assertCurrent(params.sessionEpoch, 'file.readAttachmentText')
      if (params.signal?.aborted) {
        const err = new Error('加载已取消')
        err.name = 'AbortError'
        throw err
      }
      return `# ${params.fileName}\n\nMock full text for ${params.attachmentId}`
    },

    async openOrSaveAttachment(attachmentId: string, epoch: number): Promise<void> {
      sessionEpoch.assertCurrent(epoch, 'file.openOrSaveAttachment')
      openedAttachments.push(attachmentId)
    },

    retainObjectUrl(): void {},

    releaseObjectUrl(): void {},

    revokeAllObjectUrls(): void {
      activeObjectUrls.clear()
    }
  }

  // Mock WsPort
  let wsState: WsState = 'DISCONNECTED'
  let wsEpoch: number | null = null
  const wsFrameListeners = new Set<(frame: V2WsFrame, epoch: number) => void>()
  const wsStateListeners = new Set<(state: WsState, epoch: number) => void>()
  const sentWsFrames: Array<{ frame: V2WsFrame; epoch: number }> = []

  const setWsState = (next: WsState, epoch: number) => {
    wsState = next
    for (const listener of wsStateListeners) {
      listener(next, epoch)
    }
  }

  const ws: WsPort = {
    getState(): WsState {
      return wsState
    },

    async connect(epoch: number): Promise<void> {
      sessionEpoch.assertCurrent(epoch, 'ws.connect')
      if (!currentSession) {
        throw new V2HttpError(401, 'AUTH_EXPIRED', '未登录无法建立 WS 连接', nextId('req', idCounter))
      }
      wsEpoch = epoch
      setWsState('CONNECTING', epoch)
      setWsState('AUTHENTICATING', epoch)
      setWsState('READY', epoch)

      const readyFrame: V2WsFrame = {
        v: 2,
        type: 'ws.ready',
        payload: {
          actorId: currentSession.account.id,
          actorType: 'HUMAN',
          connectionEpoch: String(epoch),
          serverTime: new Date().toISOString(),
          heartbeatIntervalMs: WS_DEFAULT_HEARTBEAT_INTERVAL_MS
        }
      }
      for (const listener of wsFrameListeners) {
        listener(readyFrame, epoch)
      }
    },

    async disconnect(): Promise<void> {
      const epoch = wsEpoch ?? sessionEpoch.current
      wsEpoch = null
      if (wsState !== 'DISCONNECTED') {
        setWsState('DISCONNECTED', epoch)
      }
    },

    async send(type: V2WsFrameType, payload: unknown, requestId?: string): Promise<void> {
      const epoch = wsEpoch ?? sessionEpoch.current
      sessionEpoch.assertCurrent(epoch, 'ws.send')
      if (wsState !== 'READY') {
        throw new Error(`WS 未就绪，当前状态: ${wsState}`)
      }
      sentWsFrames.push({
        frame: { v: 2, type, ...(requestId ? { requestId } : {}), payload },
        epoch
      })
    },

    onFrame(listener): () => void {
      wsFrameListeners.add(listener)
      return () => {
        wsFrameListeners.delete(listener)
      }
    },

    onStateChange(listener): () => void {
      wsStateListeners.add(listener)
      return () => {
        wsStateListeners.delete(listener)
      }
    }
  }

  // Mock HttpPort
  let customHttpHandler: MockHttpHandler | null = null
  const unauthorizedListeners = new Set<(err: V2HttpError, epoch: number) => void>()

  const notifyUnauthorized = (err: V2HttpError, epoch: number) => {
    if (!sessionEpoch.isCurrent(epoch)) {
      return
    }
    for (const listener of unauthorizedListeners) {
      listener(err, epoch)
    }
  }

  const http: HttpPort = {
    async request<T>(reqOptions: HttpRequestOptions): Promise<HttpResponse<T>> {
      const requireAuth = reqOptions.requireAuth !== false
      const capturedEpoch = reqOptions.sessionEpoch ?? sessionEpoch.current
      const requestId = nextId('req', idCounter)

      if (requireAuth) {
        sessionEpoch.assertCurrent(capturedEpoch, 'http.request.before')
      }

      const headers: Record<string, string> = {
        'X-Request-Id': requestId,
        ...(reqOptions.headers ?? {})
      }

      if (requireAuth) {
        if (!currentSession) {
          const err = new V2HttpError(401, 'AUTH_EXPIRED', '当前会话未登录或已失效', requestId)
          notifyUnauthorized(err, capturedEpoch)
          throw err
        }
        if (runtime.isNative && currentAccessToken) {
          headers.Authorization = `Bearer ${currentAccessToken}`
        }
        if (runtime.isWeb && reqOptions.method !== 'GET') {
          if (!headers['X-CSRF-Token'] && currentCsrfToken) {
            headers['X-CSRF-Token'] = currentCsrfToken
          }
          if (!currentCsrfToken || headers['X-CSRF-Token'] !== currentCsrfToken) {
            throw new V2HttpError(403, 'CSRF_INVALID', '缺少或无效的 X-CSRF-Token', requestId)
          }
        }
      }

      try {
        const data = customHttpHandler
          ? await customHttpHandler(reqOptions, {
              session: currentSession,
              capturedEpoch,
              requestId,
              headers
            })
          : ({} as T)

        if (requireAuth) {
          sessionEpoch.assertCurrent(capturedEpoch, 'http.request.after')
        }
        return { data: data as T, requestId, status: 200 }
      } catch (error) {
        if (requireAuth && !sessionEpoch.isCurrent(capturedEpoch)) {
          throw new SessionEpochStaleError(capturedEpoch, sessionEpoch.current, 'http.request.error_discarded')
        }
        if (error instanceof V2HttpError && error.status === 401 && requireAuth) {
          notifyUnauthorized(error, capturedEpoch)
        }
        throw error
      }
    },

    onUnauthorized(listener): () => void {
      unauthorizedListeners.add(listener)
      return () => {
        unauthorizedListeners.delete(listener)
      }
    }
  }

  // Mock WindowPort
  const windowEvents: Array<{ action: 'openHomeAndCloseLogin' | 'openLoginAndCloseHome'; notice?: WindowNotice }> = []
  const openedExternalUrls: string[] = []
  const fileDropListeners = new Set<(event: NativeFileDropEvent) => void>()
  const windowPort: WindowPort = {
    async openHomeAndCloseLogin(): Promise<void> {
      windowEvents.push({ action: 'openHomeAndCloseLogin' })
    },
    async openLoginAndCloseHome(notice?: WindowNotice): Promise<void> {
      windowEvents.push({ action: 'openLoginAndCloseHome', notice })
    },
    async showCurrentWindow(): Promise<void> {},
    async openExternalUrl(rawUrl: string): Promise<boolean> {
      const safeUrl = sanitizeExternalUrl(rawUrl)
      if (!safeUrl) return false
      openedExternalUrls.push(safeUrl)
      return true
    },
    onFileDrop(listener: (event: NativeFileDropEvent) => void): () => void {
      if (!runtime.isWindows) {
        return () => {}
      }
      fileDropListeners.add(listener)
      return () => {
        fileDropListeners.delete(listener)
      }
    }
  }

  const notifySessionChanged = (session: V2Session | null, epoch: number) => {
    for (const listener of sessionListeners) {
      listener(session, epoch)
    }
  }

  // Mock AuthPort
  const auth: AuthPort = {
    getSession(): V2Session | null {
      return currentSession ? { ...currentSession, account: { ...currentSession.account } } : null
    },

    getSessionEpoch(): number {
      return sessionEpoch.current
    },

    async restoreSession(): Promise<V2Session | null> {
      if (!currentSession) {
        return null
      }
      return {
        ...currentSession,
        account: { ...currentSession.account },
        ...(runtime.isWeb ? { csrfToken: currentCsrfToken } : {})
      }
    },

    async login(input: LoginInput): Promise<V2Session> {
      const seed = accountSeeds.get(input.username)
      if (!seed || seed.password !== input.password) {
        throw new V2HttpError(401, 'INVALID_CREDENTIALS', '用户名或密码错误', nextId('req', idCounter))
      }

      const nextEpoch = sessionEpoch.bump(currentSession ? 'switch' : 'login')
      await ws.disconnect('login_switch')
      file.revokeAllObjectUrls()
      await storage.closeScope(nextEpoch - 1)

      const account: V2Account = {
        id: seed.id,
        username: seed.username,
        displayName: seed.displayName,
        avatarUrl: seed.avatarUrl ?? null,
        accountType: 'HUMAN'
      }

      const sessionId = nextId('sess', idCounter)
      currentAccessToken = runtime.isNative ? `mock_bearer_${sessionId}_${nextEpoch}` : null
      currentCsrfToken = runtime.isWeb ? `mock_csrf_${sessionId}` : null

      currentSession = {
        deploymentKey,
        account,
        sessionId,
        expiresAt: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
        sessionEpoch: nextEpoch,
        clientType: runtime.clientType,
        csrfToken: currentCsrfToken
      }

      await storage.openScope({
        deploymentKey,
        accountId: account.id,
        sessionEpoch: nextEpoch
      })
      notifySessionChanged(auth.getSession(), nextEpoch)
      return auth.getSession()!
    },

    async register(input: RegisterInput): Promise<V2Account> {
      if (accountSeeds.has(input.username)) {
        throw new V2HttpError(409, 'USERNAME_TAKEN', '用户名已存在', nextId('req', idCounter))
      }
      const id = nextId('usr', idCounter)
      const seed: MockAccountSeed = {
        id,
        username: input.username,
        password: input.password,
        displayName: input.displayName,
        avatarUrl: null
      }
      accountSeeds.set(seed.username, seed)
      return {
        id,
        username: seed.username,
        displayName: seed.displayName,
        avatarUrl: null,
        accountType: 'HUMAN'
      }
    },

    async logout(reason: LogoutReason = 'user', notice?: WindowNotice): Promise<void> {
      const nextEpoch = sessionEpoch.bump(`logout:${reason}`)
      await ws.disconnect(`logout:${reason}`)
      file.revokeAllObjectUrls()
      await storage.closeScope(nextEpoch)
      currentSession = null
      currentAccessToken = null
      currentCsrfToken = null
      notifySessionChanged(null, nextEpoch)
      if (runtime.isWindows) {
        const effectiveNotice =
          notice ??
          (reason === 'expired' || reason === 'kicked'
            ? {
                code: reason === 'kicked' ? 'SESSION_REVOKED' : 'AUTH_EXPIRED',
                message: reason === 'kicked' ? '会话已在其他设备注销或失效' : '登录状态已过期，请重新登录',
                level: 'warning' as const
              }
            : undefined)
        await windowPort.openLoginAndCloseHome(effectiveNotice)
      }
    },

    onSessionChanged(listener): () => void {
      sessionListeners.add(listener)
      return () => {
        sessionListeners.delete(listener)
      }
    },

    async getAccessToken(): Promise<string | null> {
      return runtime.isNative ? currentAccessToken : null
    },

    getCsrfToken(): string | null {
      return runtime.isWeb ? currentCsrfToken : null
    }
  }

  const controls: MockPlatformControls = {
    setHttpHandler(handler) {
      customHttpHandler = handler
    },
    queuePickedFiles(files) {
      pickedFilesQueue = [...files]
    },
    setNativePathResolver(resolver) {
      nativePathResolver = resolver
    },
    simulateNativeFileDrop(event) {
      for (const listener of Array.from(fileDropListeners)) {
        listener(event)
      }
    },
    simulateUnauthorized(code = 'AUTH_EXPIRED', message = '会话已失效') {
      const epoch = sessionEpoch.current
      const err = new V2HttpError(401, code, message, nextId('req', idCounter))
      notifyUnauthorized(err, epoch)
    },
    simulateIncomingFrame(frame: V2WsFrame, targetEpoch?: number): boolean {
      const epoch = targetEpoch ?? wsEpoch ?? sessionEpoch.current
      if (wsState === 'DISCONNECTED' || wsEpoch === null || epoch !== wsEpoch || !sessionEpoch.isCurrent(epoch)) {
        return false
      }
      if (frame.type === 'ws.reconnect') {
        const payload = frame.payload as WsReconnectPayload
        if (shouldAutoReconnect(payload.reason)) {
          setWsState('RECONNECTING', epoch)
        } else {
          wsEpoch = null
          setWsState('DISCONNECTED', epoch)
        }
      }
      for (const listener of wsFrameListeners) {
        listener(frame, epoch)
      }
      return true
    },
    getSentWsFrames() {
      return sentWsFrames.map((item) => ({ ...item }))
    },
    getWindowEvents() {
      return [...windowEvents]
    },
    getOpenedExternalUrls() {
      return [...openedExternalUrls]
    },
    getOpenedAttachments() {
      return [...openedAttachments]
    },
    isObjectUrlActive(url: string): boolean {
      return activeObjectUrls.has(url)
    },
    getActiveObjectUrlCount(): number {
      return activeObjectUrls.size
    }
  }

  return {
    mode: 'mock',
    runtime,
    sessionEpoch,
    auth,
    http,
    ws,
    storage,
    file,
    window: windowPort,
    controls
  }
}
