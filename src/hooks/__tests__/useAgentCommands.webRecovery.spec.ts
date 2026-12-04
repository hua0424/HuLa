import { webcrypto } from 'node:crypto'
import { effectScope, reactive, ref } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentCommandRequest } from '@/services/agentCommands'

const state = vi.hoisted(() => ({ user: undefined as unknown as { userInfo?: { uid: string; token: string } } }))
vi.mock('@/stores/user', () => ({ useUserStore: () => state.user }))
vi.mock('@/stores/chat', () => ({ useChatStore: vi.fn() }))
vi.mock('@/utils/PlatformConstants', async (original) => ({
  ...(await original<typeof import('@/utils/PlatformConstants')>()),
  isWeb: () => true
}))

const fetchMock = vi.fn<typeof fetch>()
const scopes: ReturnType<typeof effectScope>[] = []
const api = '/test-api'
const originalToken = 'original-test-credential'
let expiresAt: number
let submitted: AgentCommandRequest
const profile = (uid = '11') => reply({ uid })
const reply = (data: unknown) => new Response(JSON.stringify({ code: 200, data }))
const pending = () => ({ ...submitted, status: 'pending', approvalStatus: 'pending', expiresAt })
const received = (method: string) => fetchMock.mock.calls.filter(([, init]) => init?.method === method)

async function mount(draft = '', group = false) {
  const { useAgentCommands } = await import('../useAgentCommands')
  const scope = effectScope()
  scopes.push(scope)
  const editor = ref(document.createElement('div'))
  editor.value.textContent = draft
  const commands = scope.run(() =>
    useAgentCommands(
      editor,
      () => ({ roomId: 'r1', aiclawUid: 'agent', group }),
      (uid) => uid === 'agent',
      () => state.user.userInfo?.uid ?? '',
      { webCredentials: () => state.user.userInfo }
    )
  )!
  return { commands, scope, editor }
}

async function submit(group = false) {
  const mounted = await mount('/', group)
  if (group) {
    const mention = document.createElement('span')
    mention.id = 'aitSpan'
    mention.textContent = '@Agent '
    mounted.editor.value.prepend(mention)
    mounted.commands.registerMention(mention, 'agent')
  }
  await mounted.commands.input()
  mounted.commands.select(mounted.commands.capabilities.value[0])
  mounted.commands.arguments.value = 'PRIVATE-ARGUMENT'
  await mounted.commands.send()
  expect(mounted.commands.approvalLocked.value).toBe(true)
  mounted.scope.stop()
  return mounted
}

beforeEach(() => {
  vi.resetModules()
  expiresAt = Date.now() + 60_000
  vi.stubEnv('VITE_WEB_API_URL', api)
  vi.stubGlobal('crypto', webcrypto)
  vi.stubGlobal('fetch', fetchMock)
  state.user = reactive({ userInfo: { uid: '11', token: originalToken } })
  localStorage.clear()
  sessionStorage.clear()
  fetchMock.mockImplementation(async (input, init) => {
    const url = String(input)
    if (url.endsWith('/im/user/userInfo')) return profile()
    if (url.endsWith('/im/aiclaw/commands') && init?.body) {
      const body: AgentCommandRequest = JSON.parse(String(init.body))
      if (body.operation === 'discover')
        return reply({
          ...body,
          status: 'completed',
          catalog: {
            version: 'v1',
            capabilities: [
              {
                id: 'skill:example',
                kind: 'skill',
                source: 'skill',
                name: 'Example',
                supported: true,
                executable: true,
                defaultVisibility: 'public',
                parameters: [{ name: 'arguments', type: 'string' }]
              }
            ]
          }
        })
      submitted = body
      return reply(pending())
    }
    if (submitted && url.endsWith(`/im/aiclaw/commands/${submitted.requestId}`)) return reply(pending())
    throw new Error(`unexpected request ${url}`)
  })
})

afterEach(async () => {
  scopes.splice(0).forEach((scope) => scope.stop())
  const { clearCommandApprovalLocks } = await import('../useAgentApproval')
  clearCommandApprovalLocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  fetchMock.mockReset()
})

it('cold Web mount verifies the active bearer, reads the original ID and preserves deadline and draft without replay', async () => {
  await submit()
  const saved = JSON.stringify([localStorage, sessionStorage])
  expect(saved).not.toContain(originalToken)
  expect(saved).not.toContain('PRIVATE-ARGUMENT')
  expect(saved).not.toContain('parameters')
  const { clearCommandApprovalLocks } = await import('../useAgentApproval')
  clearCommandApprovalLocks()
  vi.resetModules()
  fetchMock.mockClear()

  let verify!: (response: Response) => void
  fetchMock.mockImplementationOnce(() => new Promise((resolve) => (verify = resolve)))
  const { commands, editor } = await mount('new ordinary draft')
  await vi.waitFor(() => expect(received('GET')[0]?.[0]).toBe(`${api}/im/user/userInfo`))
  expect(commands.requestId.value).toBe('')
  expect(commands.approvalLocked.value).toBe(false)
  verify(profile())

  await vi.waitFor(() => expect(commands.approvalExpiresAt.value).toBe(expiresAt))
  expect(commands.requestId.value).toBe(submitted.requestId)
  expect(received('GET')[1]?.[0]).toBe(`${api}/im/aiclaw/commands/${submitted.requestId}`)
  expect(new Headers(received('GET')[1]?.[1]?.headers).get('Token')).toBe(originalToken)
  expect(received('POST')).toHaveLength(0)
  expect(editor.value.textContent).toBe('new ordinary draft')
  expect(commands.selected.value).toBeUndefined()
})

it.each(['connection loss', 'wrong room'])(
  'retries only the original GET after cold recovery sees %s while approval is still pending',
  async (failure) => {
    await submit()
    const { clearCommandApprovalLocks } = await import('../useAgentApproval')
    clearCommandApprovalLocks()
    vi.resetModules()
    fetchMock.mockClear()
    fetchMock.mockResolvedValueOnce(profile())
    if (failure === 'connection loss') fetchMock.mockRejectedValueOnce(new Error('temporary connection loss'))
    else fetchMock.mockResolvedValueOnce(reply({ ...pending(), roomId: 'wrong-room' }))
    fetchMock.mockResolvedValueOnce(
      reply({ ...submitted, status: 'noop', phase: 'approval', approvalStatus: 'rejected' })
    )

    const { commands, editor } = await mount('intact draft')
    await vi.waitFor(() => expect(commands.approvalLocked.value).toBe(true))
    await vi.waitFor(() => expect(commands.status.value).toBe('rejected'), { timeout: 3500 })
    expect(commands.approvalLocked.value).toBe(false)
    expect(
      received('GET')
        .slice(1)
        .map(([url]) => url)
    ).toEqual([`${api}/im/aiclaw/commands/${submitted.requestId}`, `${api}/im/aiclaw/commands/${submitted.requestId}`])
    expect(received('POST')).toHaveLength(0)
    expect(editor.value.textContent).toBe('intact draft')
  }
)

it('only the original authenticated GET may unlock a pending request after group invalidation', async () => {
  await submit(true)
  const { clearCommandApprovalLocks } = await import('../useAgentApproval')
  clearCommandApprovalLocks()
  vi.resetModules()
  fetchMock.mockClear()
  const { commands, editor } = await mount('new draft after admission changed', true)
  const commandUrl = `${api}/im/aiclaw/commands/${submitted.requestId}`
  await vi.waitFor(() => {
    expect(received('GET').at(-1)?.[0]).toBe(commandUrl)
    expect(commands.approvalLocked.value).toBe(true)
  })
  const { useMitt } = await import('../useMitt')
  const { WsResponseMessageType } = await import('@/services/wsType')
  let complete!: (response: Response) => void
  const reads = received('GET').length
  fetchMock.mockImplementationOnce(() => new Promise((resolve) => (complete = resolve)))
  useMitt.emit(WsResponseMessageType.COMMAND_APPROVAL_RESULT, {
    requestId: submitted.requestId,
    callerUid: '11',
    roomId: submitted.roomId,
    aiclawUid: submitted.aiclawUid,
    approvalStatus: 'invalidated'
  })
  await vi.waitFor(() => expect(received('GET')).toHaveLength(reads + 1))
  expect(commands.approvalLocked.value).toBe(true)
  expect(received('GET').at(-1)?.[0]).toBe(commandUrl)
  expect(new Headers(received('GET').at(-1)?.[1]?.headers).get('Token')).toBe(originalToken)
  complete(
    reply({
      requestId: submitted.requestId,
      roomId: submitted.roomId,
      aiclawUid: submitted.aiclawUid,
      operation: 'invoke',
      phase: 'approval',
      status: 'noop',
      approvalStatus: 'invalidated',
      expiresAt
    })
  )
  await vi.waitFor(() => expect(commands.status.value).toBe('invalidated'))
  expect(commands.approvalLocked.value).toBe(false)
  expect(received('POST')).toHaveLength(0)
  expect(editor.value.textContent).toBe('new draft after admission changed')
})

it('same UID with a new bearer cannot recover the previous request after reload', async () => {
  await submit()
  const { clearCommandApprovalLocks } = await import('../useAgentApproval')
  clearCommandApprovalLocks()
  vi.resetModules()
  fetchMock.mockClear()
  state.user.userInfo = { uid: '11', token: 'second-test-credential' }

  const { commands } = await mount('another draft')
  await vi.waitFor(() => expect(received('GET')).toHaveLength(1))
  expect(received('GET').map(([url]) => url)).toEqual([`${api}/im/user/userInfo`])
  expect(new Headers(received('GET')[0]?.[1]?.headers).get('Token')).toBe('second-test-credential')
  expect(commands.requestId.value).not.toBe(submitted.requestId)
  expect(commands.approvalLocked.value).toBe(false)
})

it('does not dispatch under a cached UID inconsistent with the authenticated profile', async () => {
  fetchMock.mockResolvedValueOnce(profile('99'))
  const { commands } = await mount('/')
  await commands.input()
  expect(received('GET')).toHaveLength(1)
  expect(received('POST')).toHaveLength(0)
  expect(commands.requestId.value).toBe('')
})
