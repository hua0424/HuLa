import { mount, flushPromises } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { useAgentCommands } from '@/hooks/useAgentCommands'
import { useMitt } from '@/hooks/useMitt'
import { clearCommandApprovalLocks } from '@/hooks/useAgentApproval'
import { WsResponseMessageType } from '@/services/wsType'
import zhEditor from '../../../../locales/zh-CN/editor.json'

const commandApi = vi.hoisted(() => ({ postAgentCommand: vi.fn(), getAgentCommand: vi.fn() }))
const platform = vi.hoisted(() => ({ mobile: false, web: false }))
vi.mock('@/services/agentCommands', () => commandApi)

/**
 * #45 空消息内联错误 的单元/组件测试。
 *
 * （#44 桌面上传按钮已回退：ChatFooter.vue 工具栏早有同功能文件按钮，#44 冗余——见 aichatoverview#44。）
 *
 * 被测实现位于 components/rightBox/MsgInput.vue（桌面发送行 + composer）：
 *   #45 桌面 handleDesktopSend 在空消息时不再弹全局 toast，而是把 composerError 置为
 *       「不能发送空消息」并在输入框下方内联显示（data-testid="composer-error"）；非空发送前清空、
 *       用户输入恢复时清空。空消息时 send-button 不被 disabledSend 禁用（非 AI），使内联错误可达。
 *
 * MsgInput.vue 依赖极重（useMsgInput / useCommon / 多个 store / tauri / router 经自动导入传递引入），
 * 这里沿用 retry.spec.ts 的「断链」手法：mock 这些汇聚点，只保留被测的模板与组件内逻辑（
 * getInputContent / handleDesktopSend / composerError 清除时机）为真。
 * getInputContent 读取 messageInputDom.textContent（组件内实现，未 mock），因此用真实 DOM 的
 * textContent 控制「空 / 非空」，断言真实分支。
 */

// @/stores/chat 在模块加载期 new Worker(timer.worker)（happy-dom 无 Worker），经传递导入被拉进来，
// 与被测逻辑无关；vi.mock 被提升到导入之前，断链该 store 即可避免模块加载期崩溃。
vi.mock('@/stores/chat', () => ({
  useChatStore: () => ({
    updateMsg: vi.fn(),
    isMessageStreaming: vi.fn().mockReturnValue(false)
  })
}))

// --- 平台：固定桌面端（isMobile=false 才渲染桌面发送行 + send-button + composer-error） ---
vi.mock('@/utils/PlatformConstants', () => ({
  isMobile: () => platform.mobile,
  isMac: () => false,
  isWeb: () => platform.web
}))

// --- 路由汇聚点（经自动导入子组件传递引入真实 router -> 大量副作用），与被测逻辑无关 ---
vi.mock('@/router', () => ({
  default: { push: vi.fn(), currentRoute: { value: { name: '/message' } } }
}))
vi.mock('colorthief', () => ({
  default: class {
    getColor() {
      return [0, 0, 0]
    }
  }
}))

// --- tauri 事件 / 窗口：组件 setup / onMounted 会触碰，测试环境无 tauri runtime ---
vi.mock('@tauri-apps/api/event', () => ({ emit: vi.fn() }))
vi.mock('@tauri-apps/api/webviewWindow', () => ({
  WebviewWindow: { getCurrent: () => ({ listen: vi.fn().mockResolvedValue(() => {}) }) }
}))
vi.mock('@tauri-apps/plugin-os', () => ({ type: () => 'windows', version: () => '10.0' }))

// --- useCommon：组件 setup 解构 handlePaste/processFiles（拖拽/粘贴共享路径用），安全空实现即可 ---
vi.mock('@/hooks/useCommon.ts', () => ({
  useCommon: () => ({
    handlePaste: vi.fn().mockResolvedValue(undefined),
    processFiles: vi.fn().mockResolvedValue(undefined)
  })
}))

// --- useMsgInput：被测组件 setup 解构的核心 hook，提供安全默认 + 可观测的 send ---
const sendMock = vi.fn().mockResolvedValue(undefined)
// disabledSend 可控：模拟「真实 hook 在内容为空时 disabledSend=true」，以验证发送按钮在空消息下
// 仍可点（非 AI），从而 composer-error 可达——这是 #45 修复前假绿的根源（旧 spec 恒 false 且直调 handleDesktopSend）。
const disabledSendRef = ref(false)
const inputKeyDownMock = vi.fn()
vi.mock('@/hooks/useMsgInput.ts', () => ({
  useMsgInput: (editor: ReturnType<typeof ref<HTMLElement>>) => {
    const commands = useAgentCommands(
      editor,
      () => ({ roomId: 'room-1', aiclawUid: 'agent', group: false }),
      (uid) => uid === 'agent',
      () => '11'
    )
    const text = ref('')
    return {
      agentCommands: commands,
      inputKeyDown: inputKeyDownMock,
      handleAit: vi.fn(),
      handleInput: (event: InputEvent) => {
        text.value = editor.value?.innerHTML || ''
        return commands.input(event.isComposing)
      },
      msgInput: text,
      send: async () => {
        if (!(await commands.send())) await sendMock()
      },
      sendLocationDirect: vi.fn(),
      sendFilesDirect: vi.fn(),
      sendVoiceDirect: vi.fn(),
      sendEmojiDirect: vi.fn(),
      personList: ref([]),
      disabledSend: disabledSendRef,
      ait: ref(false),
      chatKey: ref('Enter'),
      menuList: ref([]),
      selectedAitKey: ref(-1),
      updateSelectionRange: vi.fn(),
      focusOn: vi.fn(),
      getCursorSelectionRange: vi.fn()
    }
  }
}))

// --- useAiclawSession：上传能力 seam；本测试只关心 composer 错误，给默认不限 ---
vi.mock('@/hooks/useAiclawSession', () => ({
  useAiclawSession: () => ({
    allowedUploadTypes: ref(null)
  })
}))

// --- hooks / 工具汇聚点：仅提供被测无关的安全默认 ---
vi.mock('@/views/moreWindow/settings/config.ts', () => ({ useSendOptions: () => ref([]) }))

// --- store mock：仅提供模板/setup 读到的安全默认值 ---
// storeToRefs 被透传（见下），组件对解构出的值会建立 watch，因此这里用 ref 包裹避免
// 「Invalid watch source」告警（真实 store 经 storeToRefs 得到的也是 ref）。
vi.mock('@/stores/global', () => ({
  useGlobalStore: () => ({ currentSession: ref({ roomId: 'room-1' }) })
}))
vi.mock('@/stores/setting.ts', () => ({
  useSettingStore: () => ({ themes: ref({ content: 'light' }) })
}))
vi.mock('@/stores/group', () => ({
  useGroupStore: () => ({
    getUserInfo: vi.fn(),
    getUserDisplayName: vi.fn().mockReturnValue('me'),
    isAdmin: vi.fn().mockReturnValue(false)
  })
}))
vi.mock('pinia', async (importOriginal) => {
  const actual = await importOriginal<typeof import('pinia')>()
  return { ...actual, storeToRefs: (store: Record<string, unknown>) => store }
})

import MsgInput from '../MsgInput.vue'

const i18n = createI18n({
  legacy: false,
  locale: 'zh-CN',
  messages: {
    'zh-CN': { editor: zhEditor }
  }
})

// 透传 slot 的轻量 stub：保留默认插槽渲染，但不加载真实子组件逻辑。
const slotStub = { template: '<div><slot /></div>' }
// n-button stub：保留 :disabled prop 与 fallthrough 属性（data-testid / @click），
// 渲染成真实 <button>，以便断言「空消息下 send-button 是否被禁用」并经真实点击触发 handleDesktopSend。
const nButtonStub = {
  props: ['disabled'],
  inheritAttrs: false,
  template: '<button :disabled="disabled" v-bind="$attrs"><slot /></button>'
}

const mountInput = () =>
  mount(MsgInput, {
    global: {
      plugins: [i18n],
      stubs: {
        VoiceRecorder: true,
        ContextMenu: slotStub,
        FileUploadModal: true,
        'n-scrollbar': slotStub,
        'n-button-group': slotStub,
        'n-button': nButtonStub,
        'n-popselect': slotStub,
        'n-flex': slotStub,
        'i18n-t': slotStub
      }
    }
  })

beforeEach(() => {
  platform.mobile = false
  platform.web = false
  commandApi.postAgentCommand.mockReset()
  sendMock.mockClear()
  inputKeyDownMock.mockClear()
  disabledSendRef.value = false
  // 组件用 window.$message.warning 弹全局 toast；用 spy 断言「不再被调用」
  ;(window as any).$message = { warning: vi.fn(), error: vi.fn(), success: vi.fn() }
})

afterEach(() => {
  clearCommandApprovalLocks()
  vi.clearAllMocks()
})

// 取到组件内部输入框 DOM（getInputContent 读它的 textContent）
const getInputDom = (wrapper: ReturnType<typeof mountInput>) =>
  wrapper.get('[data-testid="message-input"]').element as HTMLElement

describe('#503 native command controls', () => {
  it.each(['desktop', 'android'])('%s sends the selected Claude skill for receipt only', async (surface) => {
    platform.mobile = surface === 'android'
    const skill = {
      id: 'skill:real-project-skill',
      kind: 'skill',
      source: 'skill',
      name: 'real-project-skill',
      supported: true,
      executable: false,
      reason: 'submission_only',
      defaultVisibility: 'public',
      scope: 'conversation',
      parameters: [{ name: 'arguments', type: 'string', required: false }]
    }
    commandApi.postAgentCommand.mockImplementation(async (body) =>
      body.operation === 'discover'
        ? {
            ...body,
            status: 'completed',
            catalog: {
              version: 'v1',
              framework: 'cc',
              runtimeVersion: '2.1.195',
              capabilities: [skill, { ...skill, id: 'skill:shadowed', source: 'mcp' }]
            }
          }
        : { ...body, status: 'noop', phase: 'outcome' }
    )
    const wrapper = mountInput()
    getInputDom(wrapper).textContent = '/'
    await wrapper.get('[data-testid="message-input"]').trigger('input')
    await flushPromises()
    const button = wrapper.get('[data-testid="agent-command-skill-real-project-skill"]')
    expect(button.attributes('disabled')).toBeUndefined()
    expect(button.text()).toContain('仅发送给插件，不执行。')
    expect(wrapper.get('[data-testid="agent-command-skill-shadowed"]').attributes('disabled')).toBeDefined()
    await button.trigger('click')
    expect(commandApi.postAgentCommand).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="agent-command-skill-real-project-skill"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="agent-command-menu"]').text()).toContain('仅发送给插件，不执行。')
    await wrapper.get('[data-testid="agent-command-arguments"] textarea').setValue('  original\narguments  ')
    await wrapper.get(`[data-testid="${platform.mobile ? 'mobile-send-button' : 'send-button'}"]`).trigger('click')
    await flushPromises()
    expect(commandApi.postAgentCommand).toHaveBeenCalledTimes(2)
    expect(commandApi.postAgentCommand.mock.calls[1][0]).toMatchObject({
      operation: 'invoke',
      roomId: 'room-1',
      aiclawUid: 'agent',
      capabilityId: 'skill:real-project-skill',
      catalogVersion: 'v1',
      parameters: { arguments: '  original\narguments  ' }
    })
    expect(wrapper.get('[data-testid="agent-command-status"]').text()).toBe(
      '本次请求未产生原生效果；详情见当前会话回执。'
    )
    expect(sendMock).not.toHaveBeenCalled()
    wrapper.unmount()
  })
  it.each([undefined, 'command', 'mcp'])(
    'keeps skill source %s metadata-only even when execution flags are true',
    async (source) => {
      commandApi.postAgentCommand.mockImplementation(async (body) => ({
        ...body,
        status: 'completed',
        catalog: {
          version: 'v1',
          capabilities: [
            {
              id: 'skill:shadowed',
              name: 'Shadowed',
              kind: 'skill',
              source,
              supported: true,
              executable: true,
              defaultVisibility: 'public',
              parameters: []
            }
          ]
        }
      }))
      const wrapper = mountInput()
      getInputDom(wrapper).textContent = '/'
      await wrapper.get('[data-testid="message-input"]').trigger('input')
      await flushPromises()
      const button = wrapper.get('[data-testid="agent-command-skill-shadowed"]')
      expect(button.attributes('disabled')).toBeDefined()
      expect(button.text()).toContain('仅供发现')
      await button.trigger('click')
      expect(commandApi.postAgentCommand).toHaveBeenCalledTimes(1)
      expect(sendMock).not.toHaveBeenCalled()
      expect(wrapper.find('[data-testid="agent-command-arguments"]').exists()).toBe(false)
      wrapper.unmount()
    }
  )
  it.each(['unknown', 'approved'])('reconciles a %s command through the public GET-only control', async (state) => {
    commandApi.postAgentCommand.mockImplementation(async (body) => {
      if (body.operation === 'invoke') {
        if (state === 'unknown') throw new Error('lost response')
        return { ...body, status: 'pending', approvalStatus: 'pending', expiresAt: Date.now() + 60_000 }
      }
      return {
        ...body,
        status: 'completed',
        catalog: {
          version: 'v1',
          capabilities: [
            {
              id: 'session.reset',
              name: 'Reset',
              kind: 'command',
              supported: true,
              executable: true,
              defaultVisibility: 'public',
              parameters: []
            }
          ]
        }
      }
    })
    const wrapper = mountInput()
    getInputDom(wrapper).textContent = '/'
    await wrapper.get('[data-testid="message-input"]').trigger('input')
    await flushPromises()
    await wrapper.get('[data-testid="agent-command-session-reset"]').trigger('click')
    await wrapper.get('[data-testid="send-button"]').trigger('click')
    await flushPromises()
    const body = commandApi.postAgentCommand.mock.calls[1][0]
    if (state === 'approved') {
      useMitt.emit(WsResponseMessageType.COMMAND_APPROVAL_RESULT, {
        ...body,
        callerUid: '11',
        approvalStatus: 'approved'
      })
      await nextTick()
      expect(wrapper.text()).toContain(body.requestId)
    }
    commandApi.getAgentCommand.mockResolvedValue({
      ...body,
      status: 'completed',
      phase: 'outcome',
      approvalStatus: state === 'approved' ? 'approved' : undefined,
      receiptRevision: 2,
      reconciled: true,
      effect: { kind: 'reset', sessionId: 'new-session', generation: '2' }
    })
    await wrapper.get('[data-testid="agent-command-reconcile"]').trigger('click')
    await flushPromises()
    expect(commandApi.getAgentCommand).toHaveBeenCalledExactlyOnceWith(body.requestId)
    expect(commandApi.postAgentCommand).toHaveBeenCalledTimes(2)
    expect(wrapper.get('[data-testid="agent-command-status"]').text()).toContain('完成')
    expect(wrapper.get('[data-testid="agent-command-cancel"]').text()).toContain('不停止')
    wrapper.unmount()
  })
  it.each(['first terminal GET', 'reconciliation'])('shows Codex compact detail on %s', async (source) => {
    commandApi.postAgentCommand.mockImplementation(async (body) =>
      body.operation === 'invoke'
        ? { ...body, status: 'accepted', phase: 'accepted' }
        : {
            ...body,
            status: 'completed',
            catalog: {
              version: 'v1',
              framework: 'codex',
              capabilities: [
                {
                  id: 'session.compact',
                  name: 'Compact',
                  kind: 'command',
                  supported: true,
                  executable: true,
                  defaultVisibility: 'public',
                  parameters: []
                }
              ]
            }
          }
    )
    const wrapper = mountInput()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      getInputDom(wrapper).textContent = '/'
      await wrapper.get('[data-testid="message-input"]').trigger('input')
      await flushPromises()
      await wrapper.get('[data-testid="agent-command-session-compact"]').trigger('click')
      await wrapper.get('[data-testid="send-button"]').trigger('click')
      await flushPromises()

      const body = commandApi.postAgentCommand.mock.calls[1][0]
      expect(body).toMatchObject({ operation: 'invoke', capabilityId: 'session.compact' })
      const late = source === 'reconciliation'
      const unknown = { ...body, status: 'unknown', phase: 'outcome', receiptRevision: 1 }
      const receipt = {
        ...unknown,
        receiptRevision: late ? 2 : 1,
        error: 'native_compact_submitted_outcome_unconfirmed',
        text: '已提交；压缩结果未确认，不会自动重发。'
      }
      commandApi.getAgentCommand
        .mockResolvedValueOnce(late ? { ...unknown, error: 'native_request_failed' } : receipt)
        .mockResolvedValueOnce(receipt)
      const expectUnknownReceipt = (detail: string) => {
        expect(wrapper.get('[data-testid="agent-command-status"]').text()).toBe(zhEditor.commands.unknown)
        const menu = wrapper.get('[data-testid="agent-command-menu"]')
        expect(menu.text()).toContain(body.requestId)
        expect(menu.text()).toContain(detail)
        expect(menu.text()).not.toContain(receipt.error)
      }

      await vi.advanceTimersByTimeAsync(1000)
      expect(commandApi.getAgentCommand).toHaveBeenCalledExactlyOnceWith(body.requestId)
      expectUnknownReceipt(late ? 'native_request_failed' : receipt.text)

      await wrapper.get('[data-testid="agent-command-reconcile"]').trigger('click')
      await flushPromises()
      await vi.advanceTimersByTimeAsync(10_000)
      expect(commandApi.getAgentCommand.mock.calls).toEqual([[body.requestId], [body.requestId]])
      expectUnknownReceipt(receipt.text)
      expect(commandApi.postAgentCommand).toHaveBeenCalledTimes(2)
      expect(sendMock).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
      vi.useRealTimers()
      commandApi.getAgentCommand.mockReset()
    }
  })
  it.each(['desktop', 'web', 'android'])(
    '%s searches native models, validates and explicitly selects disconnected entries',
    async (surface) => {
      platform.mobile = surface === 'android'
      platform.web = surface === 'web'
      const capability = {
        id: 'model.set',
        name: 'Switch model',
        kind: 'model',
        supported: true,
        executable: true,
        defaultVisibility: 'public',
        parameters: [
          { name: 'providerId', type: 'string', required: true },
          { name: 'modelId', type: 'string', required: true }
        ]
      }
      commandApi.postAgentCommand.mockImplementation(async (body) => ({
        ...body,
        status: 'completed',
        catalog: {
          version: 'v1',
          capabilities: [capability],
          models: {
            items: [{ providerId: 'p/a', modelId: 'm/b', label: 'Native disconnected', connected: false }],
            total: 8944,
            offset: 0,
            nextOffset: 100
          }
        }
      }))
      const wrapper = mountInput()
      getInputDom(wrapper).textContent = '/'
      await wrapper.get('[data-testid="message-input"]').trigger('input')
      await flushPromises()
      await wrapper.get('[data-testid="agent-command-model-set"]').trigger('click')
      const send = wrapper.get(`[data-testid="${platform.mobile ? 'mobile-send-button' : 'send-button'}"]`)
      await send.trigger('click')
      await flushPromises()
      expect(commandApi.postAgentCommand).toHaveBeenCalledTimes(1)
      expect(sendMock).not.toHaveBeenCalled()
      expect(wrapper.get('[data-testid="agent-command-status"]').text()).toContain('参数')
      const search = wrapper.get('[data-testid="agent-command-model-query"] input')
      await search.setValue('native')
      await search.trigger('keydown.enter')
      expect(commandApi.postAgentCommand).toHaveBeenCalledTimes(1)
      await wrapper.get('[data-testid="agent-command-model-search"]').trigger('click')
      await flushPromises()
      expect(commandApi.postAgentCommand.mock.calls[1][0]).toMatchObject({
        operation: 'discover',
        capabilityId: 'model.set',
        parameters: { query: 'native', offset: 0 }
      })
      expect(wrapper.get('[data-testid="agent-command-model-total"]').text()).toContain('8944')
      const option = wrapper.get('[data-testid="agent-command-model-option"]')
      expect(option.attributes('disabled')).toBeUndefined()
      await option.trigger('click')
      expect(wrapper.get('[data-testid="agent-command-model-selected"]').text()).toContain('p/a')
      await send.trigger('click')
      await flushPromises()
      expect(commandApi.postAgentCommand.mock.calls[2][0]).toMatchObject({
        operation: 'invoke',
        parameters: { providerId: 'p/a', modelId: 'm/b' }
      })
      expect(sendMock).not.toHaveBeenCalled()
      wrapper.unmount()
    }
  )
  it.each(['desktop', 'web', 'android'])(
    '%s edits native skill arguments without invoking on Enter or selection',
    async (surface) => {
      platform.mobile = surface === 'android'
      platform.web = surface === 'web'
      commandApi.postAgentCommand.mockImplementation(async (body) => ({
        ...body,
        status: 'completed',
        catalog: {
          version: 'v1',
          capabilities: [
            {
              id: 'skill:fixture',
              name: 'Fixture',
              kind: 'skill',
              source: 'skill',
              supported: true,
              executable: true,
              defaultVisibility: 'public',
              parameters: [{ name: 'arguments', type: 'string', required: false }]
            }
          ]
        }
      }))
      const wrapper = mountInput()
      getInputDom(wrapper).textContent = '/'
      await wrapper.get('[data-testid="message-input"]').trigger('input')
      await flushPromises()
      expect(wrapper.get('[data-testid="agent-command-source"]').text()).toContain('skill')
      await wrapper.get('[data-testid="agent-command-skill-fixture"]').trigger('click')
      const field = wrapper.get('[data-testid="agent-command-arguments"] textarea')
      await field.setValue('  literal <url>\n argument  ')
      await field.trigger('keydown.enter')
      expect(commandApi.postAgentCommand).toHaveBeenCalledTimes(1)
      expect(sendMock).not.toHaveBeenCalled()
      await wrapper.get(`[data-testid="${platform.mobile ? 'mobile-send-button' : 'send-button'}"]`).trigger('click')
      await flushPromises()
      expect(commandApi.postAgentCommand.mock.calls[1][0]).toMatchObject({
        capabilityId: 'skill:fixture',
        parameters: { arguments: '  literal <url>\n argument  ' }
      })
      expect(sendMock).not.toHaveBeenCalled()
      wrapper.unmount()
    }
  )
})

describe('#502 shared command menu', () => {
  it.each(['desktop', 'web', 'android'])('%s selects explicitly then uses ordinary Send', async (surface) => {
    platform.mobile = surface === 'android'
    platform.web = surface === 'web'
    const model = {
      id: 'model.list',
      name: 'Models',
      kind: 'model',
      description: 'Native models',
      supported: true,
      executable: true,
      defaultVisibility: 'public',
      scope: 'instance',
      parameters: []
    }
    commandApi.postAgentCommand.mockImplementation(async (body) => ({
      ...body,
      status: 'completed',
      catalog: {
        version: 'v1',
        framework: 'opencode',
        runtimeVersion: '1',
        capabilities: [
          model,
          { ...model, id: 'skill.list', name: 'Skills', executable: false },
          { ...model, id: 'hidden', defaultVisibility: 'hidden' }
        ]
      }
    }))
    const wrapper = mountInput()
    getInputDom(wrapper).textContent = '/'
    await wrapper.get('[data-testid="message-input"]').trigger('input')
    await flushPromises()
    // Happy DOM cannot measure layout; the real-browser check verifies viewport bounds and unchanged composer height.
    expect(wrapper.get('[data-testid="agent-command-menu"]').classes()).toEqual(
      expect.arrayContaining([
        'absolute',
        'bottom-full',
        'left-0',
        'right-0',
        'z-996',
        'overflow-auto',
        'bg-[--center-bg-color]',
        'max-h-[min(180px,30dvh)]'
      ])
    )
    expect(wrapper.get('[data-testid="agent-command-skill-list"]').attributes('disabled')).toBeDefined()
    expect(wrapper.find('[data-testid="agent-command-hidden"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="agent-command-cancel"]').attributes('aria-label')).toBeTruthy()
    await wrapper.get('[data-testid="agent-command-model-list"]').trigger('click')
    expect(commandApi.postAgentCommand).toHaveBeenCalledTimes(1)
    expect(wrapper.get('[data-testid="agent-command-status"]').text()).toContain('请点击发送')
    await wrapper.get(`[data-testid="${platform.mobile ? 'mobile-send-button' : 'send-button'}"]`).trigger('click')
    await flushPromises()
    expect(commandApi.postAgentCommand).toHaveBeenCalledTimes(2)
    expect(commandApi.postAgentCommand.mock.calls[1][0]).toMatchObject({
      operation: 'invoke',
      capabilityId: 'model.list',
      roomId: 'room-1',
      aiclawUid: 'agent'
    })
    expect(sendMock).not.toHaveBeenCalled()
    wrapper.unmount()
  })
  it('typed slash without explicit selection remains ordinary text', async () => {
    commandApi.postAgentCommand.mockImplementation(async (body) => ({ ...body, status: 'unsupported' }))
    const wrapper = mountInput()
    getInputDom(wrapper).textContent = '/models'
    await wrapper.get('[data-testid="message-input"]').trigger('input')
    await flushPromises()
    await wrapper.get('[data-testid="send-button"]').trigger('click')
    await flushPromises()
    expect(sendMock).toHaveBeenCalledTimes(1)
    expect(commandApi.postAgentCommand.mock.calls.every(([body]) => body.operation === 'discover')).toBe(true)
    wrapper.unmount()
  })
})

describe('#45 空消息内联错误', () => {
  // 关键：测「可达触发」——不直调 handleDesktopSend，而是经真实 send-button 点击 / 回车，
  // 且让 disabledSend=true（模拟真实空内容），验证按钮在空内容下仍可点、composer-error 可达。
  it('门：空输入时 send-button 不被 disabledSend 禁用（修复前因被禁用→composer-error 不可达）', () => {
    disabledSendRef.value = true // 真实空内容时 disabledSend=true
    const wrapper = mountInput()
    const btn = wrapper.get('[data-testid="send-button"]')
    expect(btn.attributes('disabled')).toBeUndefined()
  })

  it('空输入点 send-button -> 显示 composer-error、不弹全局 toast、不发送（经真实按钮触发）', async () => {
    disabledSendRef.value = true
    const wrapper = mountInput()
    getInputDom(wrapper).textContent = '   ' // 纯空白
    await wrapper.get('[data-testid="send-button"]').trigger('click')
    await nextTick()
    const err = wrapper.find('[data-testid="composer-error"]')
    expect(err.exists()).toBe(true)
    expect(err.text()).toContain('不能发送空消息')
    expect((window as any).$message.warning).not.toHaveBeenCalled()
    expect(sendMock).not.toHaveBeenCalled()
  })

  it('非空点 send-button -> 先清 composer-error 且真正发送', async () => {
    const wrapper = mountInput()
    const vm = wrapper.vm as any
    vm.composerError = '不能发送空消息'
    await nextTick()
    getInputDom(wrapper).textContent = 'hello'
    await wrapper.get('[data-testid="send-button"]').trigger('click')
    await flushPromises()
    expect(vm.composerError).toBe('')
    expect(sendMock).toHaveBeenCalledTimes(1)
  })

  it('空输入回车 -> 显示 composer-error、不发送（与按钮一致、不再静默早返回）', async () => {
    const wrapper = mountInput()
    getInputDom(wrapper).textContent = ''
    await wrapper.get('[data-testid="message-input"]').trigger('keydown.enter')
    await nextTick()
    const err = wrapper.find('[data-testid="composer-error"]')
    expect(err.exists()).toBe(true)
    expect(err.text()).toContain('不能发送空消息')
    expect(inputKeyDownMock).not.toHaveBeenCalled()
  })

  it('非空回车 -> 清 composer-error 且走原 inputKeyDown 发送链路', async () => {
    const wrapper = mountInput()
    const vm = wrapper.vm as any
    vm.composerError = '不能发送空消息'
    await nextTick()
    getInputDom(wrapper).textContent = 'hello'
    await wrapper.get('[data-testid="message-input"]').trigger('keydown.enter')
    await nextTick()
    expect(vm.composerError).toBe('')
    expect(inputKeyDownMock).toHaveBeenCalledTimes(1)
  })

  it('用户输入恢复（有内容的 input 事件）时清空 composer-error', async () => {
    const wrapper = mountInput()
    const vm = wrapper.vm as any
    vm.composerError = '不能发送空消息'
    await nextTick()
    getInputDom(wrapper).textContent = 'typed'
    await wrapper.get('[data-testid="message-input"]').trigger('input')
    await nextTick()
    expect(vm.composerError).toBe('')
  })
})

describe('#445 AI 模式退役（桌面发送恒走 IM）', () => {
  it('发送按钮恒为发送，不再有停止思考分支', () => {
    const wrapper = mountInput()
    const label = wrapper.get('[data-testid="send-button"]').text()
    expect(label).toContain('发送')
    expect(label).not.toContain('停止思考')
  })

  it('非空发送走 IM send，不触发 send-ai/stop-ai 事件', async () => {
    const wrapper = mountInput()
    getInputDom(wrapper).textContent = 'hello'
    await wrapper.get('[data-testid="send-button"]').trigger('click')
    await flushPromises()
    expect(sendMock).toHaveBeenCalled()
    expect(wrapper.emitted('send-ai')).toBeUndefined()
    expect(wrapper.emitted('stop-ai')).toBeUndefined()
  })
})
