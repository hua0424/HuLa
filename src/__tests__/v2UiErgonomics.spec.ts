import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  makeRoomView as baseMakeRoomView,
  makeTimelineItem as baseMakeTimelineItem
} from '@/__tests__/helpers/v2Fixtures'
import V2ChatPane from '@/components/V2ChatPane.vue'
import type { V2RoomView, V2TimelineItem } from '@/core/types'

const makeRoom = (overrides: Partial<V2RoomView> = {}) =>
  baseMakeRoomView({
    roomId: 'r_ui_1',
    roomType: 'DIRECT',
    name: 'Bob',
    displayName: 'Bob Remark',
    peerUserId: 'usr_bob_02',
    ownerId: null,
    roomLastSeq: '2',
    readSeq: '2',
    remark: 'Bob Remark',
    updatedAt: '2026-12-11T10:00:00.000Z',
    previewText: 'hello',
    ...overrides
  })

const makeTimelineItem = (overrides: Partial<V2TimelineItem> = {}) =>
  baseMakeTimelineItem({
    roomId: 'r_ui_1',
    senderId: 'usr_bob_02',
    body: { text: '你好' },
    text: '你好',
    committedAt: '2026-12-11T10:00:00.000Z',
    createdAtMs: 1765447200000,
    isSelf: false,
    ...overrides
  })

describe('v2/components/V2ChatPane UI ergonomics (IME Enter guard & optimistic retry)', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('prevents Enter submission during CJK IME composition and submits on clean Enter', async () => {
    vi.useFakeTimers()
    try {
      const wrapper = mount(V2ChatPane, {
        props: {
          room: makeRoom(),
          timeline: [makeTimelineItem()],
          hasMore: true,
          loadingHistory: false
        }
      })

      const input = wrapper.get('[data-testid="v2-composer-input"]')
      await input.setValue('中文输入')

      // 1) IME 组合态中按 Enter 绝不触发发送
      await input.trigger('compositionstart')
      await input.trigger('keydown', { key: 'Enter', isComposing: true, keyCode: 229 })
      expect(wrapper.emitted('send')).toBeUndefined()

      // 2) compositionend 后同帧（10ms 内）确认 Enter 绝不误发
      await input.trigger('compositionend')
      vi.advanceTimersByTime(10)
      await input.trigger('keydown', { key: 'Enter' })
      expect(wrapper.emitted('send')).toBeUndefined()

      // 3) Shift+Enter 仅换行不触发发送
      vi.advanceTimersByTime(100)
      await input.trigger('keydown', { key: 'Enter', shiftKey: true })
      expect(wrapper.emitted('send')).toBeUndefined()

      // 4) 正常 Enter 触发发送并清空输入框
      await input.trigger('keydown', { key: 'Enter' })
      expect(wrapper.emitted('send')).toEqual([['中文输入']])
      expect((input.element as HTMLTextAreaElement).value).toBe('')
    } finally {
      vi.useRealTimers()
    }
  })

  it('renders retry/discard actions for failed optimistic message and hides retry on 409 SEND_KEY_CONFLICT', async () => {
    const cidNet = '11111111-1111-4111-8111-111111111111'
    const cidConflict = '22222222-2222-4222-8222-222222222222'
    const wrapper = mount(V2ChatPane, {
      props: {
        room: makeRoom(),
        timeline: [
          makeTimelineItem({
            key: `client:${cidNet}`,
            messageId: null,
            clientMessageId: cidNet,
            seq: null,
            isSelf: true,
            text: 'network failed',
            status: 'FAILED',
            errorCode: 'NETWORK_ERROR'
          }),
          makeTimelineItem({
            key: `client:${cidConflict}`,
            messageId: null,
            clientMessageId: cidConflict,
            seq: null,
            isSelf: true,
            text: 'conflict msg',
            status: 'FAILED',
            errorCode: 'SEND_KEY_CONFLICT'
          })
        ],
        hasMore: false,
        loadingHistory: false
      }
    })

    await wrapper.get(`[data-testid="v2-msg-retry-${cidNet}"]`).trigger('click')
    expect(wrapper.emitted('retry')).toEqual([[cidNet]])

    expect(wrapper.find(`[data-testid="v2-msg-retry-${cidConflict}"]`).exists()).toBe(false)
    await wrapper.get(`[data-testid="v2-msg-discard-${cidConflict}"]`).trigger('click')
    expect(wrapper.emitted('discard')).toEqual([[cidConflict]])
  })
})
