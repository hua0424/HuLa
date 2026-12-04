import { computed, onScopeDispose, ref, shallowRef, watch, type Ref } from 'vue'
import {
  getAgentCommand,
  postAgentCommand,
  type AgentCapability,
  type AgentCatalog,
  type AgentCommandRequest,
  type AgentCommandResult,
  type AgentModel,
  type ModelPage
} from '@/services/agentCommands'
import {
  commandApprovalLock,
  commandRecovery,
  lockCommandApproval,
  normalizeCommandReceipt,
  saveCommandRecovery,
  unlockCommandApproval
} from '@/hooks/useAgentApproval'
import { eventSession, sameSession, sessionBinding } from '@/services/sessionBinding'
import { useWebCommandSession } from '@/services/webCommandSession'
import { useMitt } from '@/hooks/useMitt'
import { WsResponseMessageType, type CommandApprovalPayload } from '@/services/wsType'

type Target = { roomId: string; aiclawUid: string; group: boolean }
type Intent = { html: string; roomId: string; aiclawUid: string; mention?: Element; version: string }

/** Composer/API seam. Mention provenance is local node identity, never serialized HTML. */
export function useAgentCommands(
  editor: Ref<HTMLElement | undefined>,
  session: () => Target,
  isAgent: (uid: string) => boolean,
  userId: () => string = () => '',
  scope?: { webCredentials?: () => { uid?: string | number; token?: string } | undefined }
) {
  const webSession = scope?.webCredentials && useWebCommandSession(scope.webCredentials)
  const bindingFor = () => (webSession ? (webSession.verified.value?.binding ?? null) : sessionBinding.value)
  const approvalLock = (roomId = session().roomId) => {
    const binding = bindingFor()
    if (webSession && !binding) return
    return commandApprovalLock(userId(), roomId, binding)
  }
  const webStorage = () => {
    if (!webSession?.verified.value?.persistent) return
    try {
      return window.sessionStorage
    } catch {
      // A browser can disable storage while a chat is mounted.
    }
  }
  const remember = (
    binding: ReturnType<typeof bindingFor>,
    uid: string,
    group: boolean,
    body: AgentCommandRequest,
    result?: AgentCommandResult
  ) => {
    const storage = webStorage()
    if (!webSession || storage) saveCommandRecovery(binding, uid, group, body, result, storage)
  }
  const mentions = new WeakMap<Element, string>()
  const catalog = shallowRef<AgentCatalog>()
  const selected = shallowRef<Intent & { capability: AgentCapability }>()
  const argumentsText = ref('')
  const modelQuery = ref('')
  const models = shallowRef<ModelPage>()
  const selectedModel = shallowRef<AgentModel>()
  const modelsBusy = ref(false)
  const modelStatus = ref('')
  let modelEpoch = 0
  let pageQuery = ''
  const status = ref('')
  const requestId = ref('')
  const receipt = shallowRef<AgentCommandResult>()
  let trackedRequest: AgentCommandRequest | undefined
  let trackedIntent: Omit<Intent, 'version'> | undefined
  const busy = ref(false)
  const submitted = ref(false)
  let epoch = 0
  let blocked = false
  let consumed: Intent | undefined
  let discovered: Intent | undefined
  let approvalPollTimer: ReturnType<typeof setTimeout> | undefined
  function stopApprovalPoll() {
    if (approvalPollTimer === undefined) return
    clearTimeout(approvalPollTimer)
    approvalPollTimer = undefined
  }

  function target(): Omit<Intent, 'version'> | undefined {
    const el = editor.value
    const s = session()
    if (!el || !s.roomId || el.querySelector('#replyDiv,img,video,audio,[data-type]')) return
    const nodes = Array.from(el.querySelectorAll('[id="aitSpan"]'))
    let uid = s.aiclawUid
    let mention: Element | undefined
    if (s.group) {
      if (nodes.length !== 1) return
      mention = nodes[0]
      uid = mentions.get(mention) || ''
      // Only a leading selected mention followed by slash; no quoted or surrounding prose.
      const before = document.createRange()
      before.selectNodeContents(el)
      before.setEndBefore(mention)
      if (before.toString().trim()) return
    } else if (nodes.length) return
    if (!isAgent(uid)) return
    const clone = el.cloneNode(true) as HTMLElement
    clone.querySelectorAll('[id="aitSpan"]').forEach((node) => node.remove())
    if (!/^\/[\w.-]*$/.test((clone.textContent || '').trim())) return
    return { html: el.innerHTML, roomId: s.roomId, aiclawUid: uid, mention }
  }
  const same = (a: Omit<Intent, 'version'> | undefined, b: Omit<Intent, 'version'> | undefined) =>
    !!a && !!b && a.html === b.html && a.roomId === b.roomId && a.aiclawUid === b.aiclawUid && a.mention === b.mention

  function forgetRequest() {
    stopApprovalPoll()
    receipt.value = undefined
    trackedRequest = undefined
    trackedIntent = undefined
    requestId.value = ''
  }
  function invalidate() {
    epoch++
    // Editing invalidates menu intent, not ownership of an already submitted invocation.
    if (trackedRequest?.operation !== 'invoke') forgetRequest()
    trackedIntent = undefined
    if (consumed && consumed.html !== editor.value?.innerHTML) {
      // Submitted-draft dedup must not trap a genuinely new ordinary message.
      consumed = undefined
      blocked = false
    } else if (selected.value || consumed) blocked = true
    submitted.value = !!consumed
    selected.value = undefined
    argumentsText.value = ''
    selectedModel.value = undefined
    models.value = undefined
    modelQuery.value = ''
    modelsBusy.value = false
    modelStatus.value = ''
    modelEpoch++
    discovered = undefined
    catalog.value = undefined
    busy.value = false
    status.value = blocked ? 'changed' : ''
    if (receipt.value && ['pending', 'accepted', 'unknown'].includes(receipt.value.status)) {
      status.value = receiptStatus(receipt.value)
    }
  }
  function cancel() {
    blocked = false
    consumed = undefined
    selected.value = undefined
    invalidate()
    status.value = ''
  }
  const approvalLocked = computed(() => !!approvalLock())
  const approvalExpiresAt = computed(() => approvalLock()?.expiresAt)
  watch(approvalExpiresAt, (value, previous) => {
    if (value === undefined && previous !== undefined && previous <= Date.now() && status.value === 'pending') {
      status.value = 'unknown'
    }
  })
  function restoreApprovalLock() {
    const s = session()
    const binding = bindingFor()
    const storage = webStorage()
    if (webSession && !storage) return
    const saved = commandRecovery(userId(), s.roomId, binding, storage)
    // Recovery is a read of a submitted request, not authority to invoke a cached member.
    if (saved && saved.group === s.group && (s.group || s.aiclawUid === saved.receipt.aiclawUid)) {
      const result = saved.receipt
      trackedRequest = {
        requestId: result.requestId,
        roomId: result.roomId,
        aiclawUid: result.aiclawUid,
        operation: result.operation
      }
      requestId.value = result.requestId
      receipt.value = saved.observed ? result : undefined
      status.value = saved.observed ? receiptStatus(result) : 'unknown'
      if (result.status === 'pending' && result.approvalStatus === 'pending') {
        if (result.expiresAt && result.expiresAt > Date.now()) {
          lockCommandApproval(userId(), result.roomId, result.requestId, result.expiresAt, binding)
        } else status.value = 'unknown'
      }
      // Never restore a selection/parameters, replay POST, or replace a draft.
      void reconcile()
      return
    }
    // Older mounted locks have no persisted execution metadata.
    if (!binding) {
      const lock = approvalLock(s.roomId)
      if (lock) {
        requestId.value = lock.requestId
        status.value = 'pending'
      }
    }
  }
  let reconnectRequest: AgentCommandRequest | undefined
  const refreshTracked = () => {
    if (!trackedRequest) return
    if (busy.value) reconnectRequest = trackedRequest
    else void reconcile()
  }
  const approvalResult = (data: CommandApprovalPayload) => {
    if (!data?.requestId || data.approvalStatus === 'pending') return
    if (sessionBinding.value && !sameSession(eventSession(data) ?? null, sessionBinding.value)) return
    const uid = userId()
    if (!uid || (data.callerUid && String(data.callerUid) !== uid)) return
    const roomId = String(data.roomId ?? '')
    if (
      data.requestId !== requestId.value ||
      roomId !== session().roomId ||
      (trackedRequest && String(data.aiclawUid) !== trackedRequest.aiclawUid)
    )
      return
    if (webSession) {
      // Web WS events are hints only; the authenticated GET decides whether to unlock.
      refreshTracked()
      return
    }
    // Only this identity/room/agent/request can release the current input lock.
    unlockCommandApproval(uid, roomId, data.requestId)
    // Approval events cannot erase verified delivery, native ACK or execution outcome.
    const phase = receipt.value?.phase
    if (phase === 'delivered' || phase === 'accepted' || phase === 'outcome') return
    // The bound decision may precede the original pending POST response. Keep that approval-only evidence.
    const previous =
      receipt.value ??
      (trackedRequest?.operation === 'invoke'
        ? {
            requestId: data.requestId,
            roomId,
            aiclawUid: trackedRequest.aiclawUid,
            operation: trackedRequest.operation
          }
        : undefined)
    if (previous) {
      receipt.value =
        data.approvalStatus === 'approved'
          ? { ...previous, approvalStatus: 'approved', status: 'accepted', phase: 'dispatch', error: undefined }
          : {
              ...previous,
              approvalStatus: data.approvalStatus,
              status: 'noop',
              phase: 'approval',
              error: data.error || `approval_${data.approvalStatus}`
            }
    }
    status.value =
      data.approvalStatus === 'approved'
        ? 'approved'
        : data.approvalStatus === 'rejected'
          ? 'rejected'
          : data.approvalStatus === 'expired'
            ? 'expired'
            : 'invalidated'
    if (trackedRequest && receipt.value) {
      saveCommandRecovery(sessionBinding.value, uid, session().group, trackedRequest, receipt.value)
    }
  }
  const reconnected = (data: unknown) => {
    if (webSession) {
      if (!webSession.verified.value) {
        void webSession.ensure()
        return
      }
    } else if (!sessionBinding.value || !sameSession(eventSession(data) ?? null, sessionBinding.value)) return
    if (!trackedRequest) restoreApprovalLock()
    else refreshTracked()
  }
  watch(busy, (waiting) => {
    if (waiting) return
    const pending = reconnectRequest
    reconnectRequest = undefined
    if (pending && pending === trackedRequest) void reconcile()
  })
  useMitt.on(WsResponseMessageType.COMMAND_APPROVAL_RESULT, approvalResult)
  useMitt.on(WsResponseMessageType.COMMAND_TRANSPORT_RECONNECTED, reconnected)
  if (webSession) window.addEventListener('online', reconnected)
  onScopeDispose(() => {
    if (webSession) window.removeEventListener('online', reconnected)
    forgetRequest()
    epoch++
    useMitt.off(WsResponseMessageType.COMMAND_APPROVAL_RESULT, approvalResult)
    useMitt.off(WsResponseMessageType.COMMAND_TRANSPORT_RECONNECTED, reconnected)
  })

  const receiptStatus = (result?: AgentCommandResult) => {
    if (result?.status === 'pending' && result.expiresAt && result.expiresAt <= Date.now()) return 'unknown'
    if (result?.status === 'accepted') {
      if (result.phase === 'accepted') return 'accepted'
      if (result.phase === 'delivered') return 'delivered'
      if (result.approvalStatus === 'approved') return 'approved'
      return result.phase === 'dispatch' ? 'dispatching' : 'unknown'
    }
    if (result?.status === 'noop' && result.approvalStatus && result.approvalStatus !== 'approved') {
      return result.approvalStatus
    }
    return result?.status || 'unknown'
  }

  async function request(
    body: AgentCommandRequest,
    generation: number,
    intent: Omit<Intent, 'version'> | undefined,
    options: { page?: number; reconcile?: boolean } = {}
  ): Promise<AgentCommandResult | undefined> {
    // A new menu lookup must not take ownership away from the submitted invocation.
    const primary =
      options.page === undefined && (body.operation === 'invoke' || trackedRequest?.operation !== 'invoke')
    const binding = bindingFor()
    const webOrigin = webSession?.verified.value?.origin
    const origin = webOrigin ?? binding
    const uid = userId()
    if ((scope || binding) && (!uid || binding?.uid !== uid || (webSession && !webOrigin?.isCurrent()))) return
    const queryResult = () => (origin ? getAgentCommand(body.requestId, origin) : getAgentCommand(body.requestId))
    const s = { ...session() }
    const current = () => {
      if (uid !== userId() || !sameSession(binding, bindingFor()) || (webOrigin && !webOrigin.isCurrent())) return false
      // A submitted invocation owns both its POST receipt and same-ID GET, not the editor.
      if (primary && body.operation === 'invoke')
        return (
          trackedRequest === body &&
          requestId.value === body.requestId &&
          s.roomId === session().roomId &&
          s.aiclawUid === session().aiclawUid &&
          s.group === session().group
        )
      if (generation !== epoch || (options.page !== undefined && options.page !== modelEpoch)) return false
      if (!same(intent, target())) {
        invalidate()
        return false
      }
      return true
    }
    let confirmed = primary && options.reconcile ? receipt.value : undefined
    if (primary && !options.reconcile) {
      requestId.value = body.requestId
      trackedRequest = body
      trackedIntent = intent
      receipt.value = undefined
      remember(binding, uid, s.group, body)
    }
    const consume = (incoming: AgentCommandResult | undefined) => {
      if (!current()) return false
      let result = incoming && normalizeCommandReceipt(incoming)
      if (
        !result ||
        result.requestId !== body.requestId ||
        String(result.roomId) !== body.roomId ||
        String(result.aiclawUid) !== body.aiclawUid ||
        result.operation !== body.operation
      )
        return false
      // Concurrent GETs and approval WS events share this request's latest evidence.
      if (primary && receipt.value?.requestId === body.requestId) confirmed = receipt.value
      // A pending observation cannot renew the server's original approval deadline.
      if (confirmed?.expiresAt !== undefined && result.status === 'pending' && result.expiresAt !== confirmed.expiresAt)
        return false
      if (confirmed && confirmed.status !== 'pending') {
        if (result.status === 'pending' || result.approvalStatus === 'pending') return false
        if (confirmed.generation && result.generation !== confirmed.generation) return false
        for (const key of ['sessionId', 'inputId', 'messageId', 'parentId', 'turnId'] as const) {
          if (confirmed.nativeRef?.[key] && result.nativeRef?.[key] !== confirmed.nativeRef[key]) return false
        }
        if (
          confirmed.receiptRevision !== undefined &&
          (result.receiptRevision === undefined || result.receiptRevision < confirmed.receiptRevision)
        )
          return false
        if (confirmed.status === 'unknown' && result.status === 'accepted') return false
        if (!['accepted', 'unknown'].includes(confirmed.status)) {
          if (
            !options.reconcile ||
            confirmed.status !== result.status ||
            confirmed.phase !== result.phase ||
            confirmed.approvalStatus !== result.approvalStatus ||
            confirmed.receiptRevision !== result.receiptRevision
          )
            return false
        }
        // Same-state GET may restore details not stored locally; absent details cannot erase evidence.
        if (confirmed.status === result.status && confirmed.phase === result.phase) {
          result = {
            ...result,
            error: result.error ?? confirmed.error,
            text: result.text ?? confirmed.text,
            effect: result.effect ?? confirmed.effect
          }
        }
        // Neither delayed dispatch nor delivery can erase stronger evidence for the same ID.
        if (result.status === 'accepted') {
          if (confirmed.phase === 'accepted' && result.phase !== 'accepted') return false
          if (confirmed.phase === 'delivered' && result.phase !== 'delivered' && result.phase !== 'accepted')
            return false
        }
      }
      confirmed = result
      if (primary) {
        receipt.value = result
        status.value = receiptStatus(result)
        remember(binding, uid, s.group, body, result)
        if (result.status === 'pending' && result.approvalStatus === 'pending' && result.expiresAt) {
          lockCommandApproval(uid, body.roomId, result.requestId, result.expiresAt, binding)
        } else if (result.approvalStatus && result.approvalStatus !== 'pending') {
          unlockCommandApproval(uid, body.roomId, result.requestId, binding)
        }
      }
      return true
    }
    const pendingHere = () => current() && approvalLock(body.roomId)?.requestId === body.requestId
    const pollPending = () => {
      if (!pendingHere()) return
      stopApprovalPoll()
      approvalPollTimer = setTimeout(async () => {
        approvalPollTimer = undefined
        if (!pendingHere()) return
        try {
          consume(await queryResult())
        } catch {
          // A transport failure does not decide the outcome or extend the server deadline.
        }
        pollPending()
      }, 2_000)
    }
    try {
      let result = options.reconcile
        ? await queryResult()
        : await (origin ? postAgentCommand(body, origin) : postAgentCommand(body))
      if (!consume(result)) {
        if (primary && options.reconcile) pollPending()
        return
      }
      // WS 可能丢失；pending 期间用有界 GET 兜底，批准/拒绝/过期后立即解锁。
      if (primary && result?.status === 'pending' && result.approvalStatus === 'pending') pollPending()
      // Bounded GET only; native work continues after the UI stops waiting.
      for (let attempt = 0; !options.reconcile && result?.status === 'accepted' && attempt < 10; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 1000))
        if (!current()) return
        result = await queryResult()
        if (!consume(result)) return
      }
      return confirmed
    } catch (error) {
      // Preserve the last verified receipt, not the transport failure's guess —
      // except authoritative server denials, which the caller maps to explicit states.
      // #504 P1-2：字面量 'command_policy_denied_*' 必须与服务端
      // AiclawCommandPolicyService.DENIED_CLOSED/DENIED_APPROVAL 同一常量源（含后缀 :capabilityId），改动需两侧同步。
      const denied = error instanceof Error ? error.message : String(error ?? '')
      if (denied.includes('command_policy_denied_')) throw error
      if (primary && options.reconcile) pollPending()
      return undefined
    } finally {
      if (current() && primary && requestId.value === body.requestId) status.value = receiptStatus(receipt.value)
    }
  }

  async function reconcile() {
    if (
      !trackedRequest ||
      busy.value ||
      (trackedRequest.operation !== 'invoke' &&
        ![
          'pending',
          'approved',
          'accepted',
          'unknown',
          'completed',
          'failed',
          'noop',
          'unsupported',
          'offline',
          'rejected',
          'expired',
          'invalidated'
        ].includes(status.value))
    )
      return
    const generation = epoch
    const body = trackedRequest
    busy.value = true
    try {
      const intent = trackedIntent
      const result = await request(body, generation, intent, { reconcile: true })
      if (
        generation === epoch &&
        body.operation === 'discover' &&
        intent &&
        same(intent, target()) &&
        result?.status === 'completed' &&
        result.catalog &&
        Array.isArray(result.catalog.capabilities)
      ) {
        catalog.value = result.catalog
        discovered = { ...intent, version: result.catalog.version }
        status.value = blocked ? 'changed' : ''
      }
    } finally {
      if (generation === epoch || (body.operation === 'invoke' && trackedRequest === body)) busy.value = false
    }
  }

  async function input(composing = false) {
    invalidate()
    if (composing) return
    const current = target()
    if (!current) return
    const generation = epoch
    if (webSession) {
      const verified = await webSession.ensure()
      if (generation !== epoch || !same(current, target())) return
      if (!verified?.origin.isCurrent()) {
        status.value = 'unknown'
        return
      }
    }
    busy.value = true
    status.value = 'loading'
    try {
      const result = await request(
        { requestId: crypto.randomUUID(), roomId: current.roomId, aiclawUid: current.aiclawUid, operation: 'discover' },
        generation,
        current
      )
      if (generation !== epoch || !same(current, target())) return
      if (result?.status === 'completed' && result.catalog && Array.isArray(result.catalog.capabilities)) {
        catalog.value = result.catalog
        discovered = { ...current, version: result.catalog.version }
        status.value = blocked ? 'changed' : ''
      }
    } catch (error) {
      // aichatoverview#504：服务端门控拒绝（菜单过期/权限变更）用明确状态，不冒充 unknown。
      if (generation === epoch) {
        const message = error instanceof Error ? error.message : String(error ?? '')
        if (message.includes('command_policy_denied_approval')) status.value = 'needs_approval'
        else if (message.includes('command_policy_denied_closed')) status.value = 'not_permitted'
        else status.value = 'unknown'
      }
    } finally {
      if (generation === epoch) busy.value = false
    }
  }
  const capabilities = computed(() => catalog.value?.capabilities.filter((c) => c.defaultVisibility === 'public') || [])
  /** aichatoverview#504：服务端标注需主人审批的能力（closed 项已被服务端移除）。 */
  const needsApproval = (capability: AgentCapability) => capability.permission === 'approval_required'
  const typedSkill = (capability: AgentCapability) =>
    capability.id.startsWith('skill:') && capability.kind === 'skill' && capability.source === 'skill'
  const submissionOnly = (capability: AgentCapability) =>
    catalog.value?.framework === 'cc' &&
    typedSkill(capability) &&
    !capability.executable &&
    capability.reason === 'submission_only'
  const canSubmit = (capability: AgentCapability) => {
    const names =
      capability.id === 'model.set'
        ? ['providerId', 'modelId']
        : capability.id.startsWith('skill:')
          ? ['arguments']
          : []
    return (
      capability.supported &&
      (capability.executable || submissionOnly(capability)) &&
      (['model.list', 'model.set', 'session.reset', 'session.compact'].includes(capability.id) ||
        typedSkill(capability)) &&
      !capability.parameters?.some((p) => p.type !== 'string' || !names.includes(p.name))
    )
  }
  function select(capability: AgentCapability) {
    if (busy.value || consumed || !capabilities.value.includes(capability) || !same(discovered, target())) return
    if (!canSubmit(capability)) {
      // A rejected explicit intent must not become an ordinary chat submission.
      selected.value = undefined
      blocked = true
      status.value = 'changed'
      return
    }
    selected.value = { ...discovered!, capability }
    argumentsText.value = ''
    selectedModel.value = undefined
    models.value = undefined
    modelQuery.value = ''
    modelStatus.value = ''
    modelEpoch++
    consumed = undefined
    blocked = false
    status.value = 'selected'
  }
  async function searchModels(offset = 0) {
    const intent = selected.value
    if (!intent || intent.capability.id !== 'model.set' || consumed || !same(intent, target())) return
    const query = modelQuery.value
    if (query.length > 256 || !Number.isSafeInteger(offset) || offset < 0) {
      modelStatus.value = 'parameters_invalid'
      return
    }
    if (query !== pageQuery) offset = 0
    const generation = epoch
    const pageGeneration = ++modelEpoch
    const body: AgentCommandRequest = {
      requestId: crypto.randomUUID(),
      roomId: intent.roomId,
      aiclawUid: intent.aiclawUid,
      operation: 'discover',
      capabilityId: 'model.set',
      parameters: { query, offset }
    }
    modelsBusy.value = true
    modelStatus.value = ''
    try {
      const result = await request(body, generation, intent, { page: pageGeneration })
      if (
        generation !== epoch ||
        pageGeneration !== modelEpoch ||
        query !== modelQuery.value ||
        !same(intent, target())
      )
        return
      if (result?.status !== 'completed') {
        modelStatus.value = 'unknown'
        return
      }
      const modelCatalog = result.catalog
      const menuCatalog = catalog.value
      // OpenClaw can advertise the command without fetching models. Only the first page
      // of the same connection/conversation may replace the menu version.
      const openClaw = menuCatalog?.framework === 'openclaw'
      const menuScope = openClaw ? /^openclaw-menu:([a-f0-9]{64}):[a-f0-9]{64}$/.exec(intent.version)?.[1] : undefined
      const pageScope = openClaw
        ? /^openclaw-models:([a-f0-9]{64}):[a-f0-9]{64}$/.exec(modelCatalog?.version ?? '')?.[1]
        : undefined
      const firstSnapshot = offset === 0 && !!menuScope && menuScope === pageScope
      if (
        !modelCatalog ||
        modelCatalog.framework !== menuCatalog?.framework ||
        modelCatalog.runtimeVersion !== menuCatalog.runtimeVersion ||
        (!firstSnapshot && modelCatalog.version !== intent.version) ||
        (openClaw &&
          (!pageScope ||
            intent.capability.scope !== 'conversation' ||
            !modelCatalog.capabilities?.some(
              (entry) =>
                entry.id === 'model.set' &&
                entry.kind === 'model' &&
                entry.source === 'model' &&
                entry.scope === 'conversation' &&
                entry.defaultVisibility === 'public' &&
                entry.permission === intent.capability.permission &&
                canSubmit(entry)
            )))
      ) {
        modelStatus.value = 'catalog_stale'
        selectedModel.value = undefined
        models.value = undefined
        return
      }
      const page = modelCatalog.models
      if (!page || page.items.length > 100 || page.offset !== offset) {
        modelStatus.value = 'unknown'
        return
      }
      if (firstSnapshot) selected.value = { ...intent, version: modelCatalog.version }
      models.value = page
      pageQuery = query
    } catch {
      if (generation === epoch && pageGeneration === modelEpoch) modelStatus.value = 'unknown'
    } finally {
      if (generation === epoch && pageGeneration === modelEpoch) modelsBusy.value = false
    }
  }
  function chooseModel(model: AgentModel) {
    if (!consumed && models.value?.items.includes(model) && !modelsBusy.value) selectedModel.value = model
  }
  async function send(): Promise<boolean> {
    // 真实发送入口也必须被锁；不能只把按钮画成 disabled。
    if (approvalLocked.value) {
      status.value = 'pending'
      return true
    }
    if (consumed && consumed.html !== editor.value?.innerHTML) invalidate()
    if (consumed || blocked) {
      if (blocked) status.value = 'changed'
      return true
    }
    const intent = selected.value
    if (!intent) return false
    if (!same(intent, target())) {
      invalidate()
      return true
    }
    const id = intent.capability.id
    const parameters: AgentCommandRequest['parameters'] = {}
    const validId = (value: string) =>
      value.length > 0 &&
      value.length <= 256 &&
      Array.from(value).every((char) => char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127)
    if (id === 'model.set') {
      const model = selectedModel.value
      if (!model || !validId(model.providerId) || !validId(model.modelId) || modelStatus.value === 'catalog_stale') {
        status.value = 'parameters_invalid'
        return true
      }
      parameters.providerId = model.providerId
      parameters.modelId = model.modelId
    } else if (id.startsWith('skill:')) {
      if (
        argumentsText.value.length > 4096 ||
        (intent.capability.parameters.some((p) => p.name === 'arguments' && p.required) && !argumentsText.value)
      ) {
        status.value = 'parameters_invalid'
        return true
      }
      parameters.arguments = argumentsText.value
    }
    consumed = intent
    submitted.value = true
    busy.value = true
    status.value = 'loading'
    const generation = ++epoch
    try {
      await request(
        {
          requestId: crypto.randomUUID(),
          roomId: intent.roomId,
          aiclawUid: intent.aiclawUid,
          operation: 'invoke',
          capabilityId: id,
          parameters,
          catalogVersion: intent.version
        },
        generation,
        intent
      )
    } catch (error) {
      // aichatoverview#504：服务端门控拒绝（菜单过期/权限变更）用明确状态，不冒充 unknown。
      if (generation === epoch) {
        const message = error instanceof Error ? error.message : String(error ?? '')
        if (message.includes('command_policy_denied_approval')) status.value = 'needs_approval'
        else if (message.includes('command_policy_denied_closed')) status.value = 'not_permitted'
        else status.value = 'unknown'
      }
    } finally {
      if (generation === epoch) busy.value = false
    }
    return true
  }
  watch(
    [
      () => session().roomId,
      () => session().aiclawUid,
      () => session().group,
      userId,
      () => sessionBinding.value?.backendKey,
      () => sessionBinding.value?.uid,
      () => sessionBinding.value?.sessionEpoch
    ],
    () => {
      forgetRequest()
      cancel()
      restoreApprovalLock()
    },
    { flush: 'sync' }
  )
  if (webSession) {
    watch(
      webSession.verified,
      (next, previous) => {
        if (previous) {
          forgetRequest()
          cancel()
        }
        if (next) restoreApprovalLock()
      },
      { flush: 'sync' }
    )
    void webSession.ensure()
  } else restoreApprovalLock()
  return {
    capabilities,
    selected,
    arguments: argumentsText,
    modelQuery,
    models,
    selectedModel,
    modelsBusy,
    modelStatus,
    searchModels,
    chooseModel,
    status,
    requestId,
    receipt,
    approvalLocked,
    approvalExpiresAt,
    reconcile,
    busy,
    submitted,
    canSubmit,
    submissionOnly,
    needsApproval,
    select,
    send,
    input,
    invalidate,
    cancel,
    registerMention: (node: Element, uid: string) => {
      mentions.set(node, uid)
    }
  }
}
