import { describe, expect, it } from 'vitest'
import { clampMonotonicReadSeq, compareSeq, generateClientMessageId } from '@/v2/core/seq'
import {
  type AttachmentMessageBody,
  buildNicknameInRoomPatchPayload,
  buildProfilePatchPayload,
  buildRemarkPatchPayload,
  buildRoomPreferencesPayload,
  buildSendMessagePayload,
  isAttachmentMessageBody,
  resolveRoomDisplayName
} from '@/v2/core/types'

describe('v2/core contract serialization (contract-decisions-20261211-v1.md & P1-6)', () => {
  it('handles PATCH /api/v2/me/profile omit vs explicit avatarUrl:null clear and forbids empty string', () => {
    const nameOnly = buildProfilePatchPayload({ displayName: 'Alice New' })
    expect(nameOnly).toEqual({ displayName: 'Alice New' })
    expect('avatarUrl' in nameOnly).toBe(false)

    const clearAvatar = buildProfilePatchPayload({ avatarUrl: null })
    expect(clearAvatar).toEqual({ avatarUrl: null })
    expect(JSON.stringify(clearAvatar)).toBe('{"avatarUrl":null}')

    const setAvatar = buildProfilePatchPayload({ avatarUrl: '/api/v2/assets/avatars/av_1_png' })
    expect(setAvatar).toEqual({ avatarUrl: '/api/v2/assets/avatars/av_1_png' })

    expect(() => buildProfilePatchPayload({ avatarUrl: '' })).toThrow()
    expect(() => buildProfilePatchPayload({ avatarUrl: '   ' })).toThrow()
    expect(() => buildProfilePatchPayload({ displayName: '' })).toThrow()
    expect(() => buildProfilePatchPayload({ displayName: '   ' })).toThrow()
    expect(() => buildProfilePatchPayload({})).toThrow()
  })

  it('clears remark and nicknameInRoom via empty string "" and forbids null', () => {
    expect(buildRemarkPatchPayload('')).toEqual({ remark: '' })
    expect(buildRemarkPatchPayload('老朋友')).toEqual({ remark: '老朋友' })
    expect(() => buildRemarkPatchPayload(null as unknown as string)).toThrow()

    expect(buildNicknameInRoomPatchPayload('1', '')).toEqual({ memberEpoch: '1', nicknameInRoom: '' })
    expect(buildNicknameInRoomPatchPayload('2', '群主阿杰')).toEqual({
      memberEpoch: '2',
      nicknameInRoom: '群主阿杰'
    })
    expect(() => buildNicknameInRoomPatchPayload('1', null as unknown as string)).toThrow()

    expect(resolveRoomDisplayName(null, 'Alice')).toBe('Alice')
    expect(resolveRoomDisplayName('', 'Alice')).toBe('Alice')
    expect(resolveRoomDisplayName('小艾', 'Alice')).toBe('小艾')
  })

  it('omits empty mentions and absent inReplyTo (never null) and preserves #537 TEXT retry byte compatibility', () => {
    const cid = generateClientMessageId()
    const payload = buildSendMessagePayload({
      clientMessageId: cid.toUpperCase(),
      memberEpoch: '1',
      kind: 'TEXT',
      body: { text: 'hello v2' },
      mentions: [],
      inReplyTo: null
    })

    expect(payload).toEqual({
      clientMessageId: cid.toLowerCase(),
      memberEpoch: '1',
      kind: 'TEXT',
      body: { text: 'hello v2' }
    })
    expect('mentions' in payload).toBe(false)
    expect('inReplyTo' in payload).toBe(false)
    // 与 #537 服务端 TEXT 无 @ 请求体逐字节一致，保障跨版本 24h 幂等重试命中 200
    expect(JSON.stringify(payload)).toBe(
      `{"clientMessageId":"${cid.toLowerCase()}","memberEpoch":"1","kind":"TEXT","body":{"text":"hello v2"}}`
    )

    const withReply = buildSendMessagePayload({
      clientMessageId: cid,
      memberEpoch: '1',
      kind: 'TEXT',
      body: { text: 'reply' },
      inReplyTo: 'm_123'
    })
    expect(withReply.inReplyTo).toBe('m_123')
    expect('mentions' in withReply).toBe(false)
  })

  it('serializes shared IMAGE / FILE outgoing attachmentId body and validates 6-field read body DTO', () => {
    const cid = generateClientMessageId()
    const imgReq = buildSendMessagePayload({
      clientMessageId: cid,
      memberEpoch: '3',
      kind: 'IMAGE',
      body: { attachmentId: 'att_img_1' }
    })
    expect(imgReq).toEqual({
      clientMessageId: cid,
      memberEpoch: '3',
      kind: 'IMAGE',
      body: { attachmentId: 'att_img_1' }
    })

    const fileReq = buildSendMessagePayload({
      clientMessageId: cid,
      memberEpoch: '3',
      kind: 'FILE',
      body: { attachmentId: 'att_file_1' }
    })
    expect(fileReq.body).toEqual({ attachmentId: 'att_file_1' })

    const readBody: AttachmentMessageBody = {
      attachmentId: 'att_file_1',
      fileName: 'report.pdf',
      contentType: 'application/pdf',
      byteSize: 20480,
      sha256: 'a'.repeat(64),
      expiresAt: '2026-12-14T00:00:00.000Z'
    }
    expect(isAttachmentMessageBody(readBody)).toBe(true)
    expect(Object.keys(readBody).sort()).toEqual([
      'attachmentId',
      'byteSize',
      'contentType',
      'expiresAt',
      'fileName',
      'sha256'
    ])
    expect(isAttachmentMessageBody({ attachmentId: 'att_1' })).toBe(false)
  })

  it('enforces strict boolean room preferences and P1-6 BigInt monotonic readSeq clamping', () => {
    expect(buildRoomPreferencesPayload({ memberEpoch: '1', pinned: true })).toEqual({
      memberEpoch: '1',
      pinned: true
    })
    expect(() => buildRoomPreferencesPayload({ memberEpoch: '1' })).toThrow()

    // 严格数值比较而非字典序（"9" < "10"，大 64-bit 整数精确比较）
    expect(compareSeq('9', '10')).toBe(-1)
    expect(compareSeq('9007199254740993', '9007199254740992')).toBe(1)

    // 单调不降且钳位到 [joinAfterSeq, roomLastSeq]
    expect(
      clampMonotonicReadSeq({
        currentReadSeq: '10',
        candidateReadSeq: '9',
        joinAfterSeq: '0',
        roomLastSeq: '20'
      })
    ).toBe('10')
    expect(
      clampMonotonicReadSeq({
        currentReadSeq: '10',
        candidateReadSeq: '99',
        joinAfterSeq: '0',
        roomLastSeq: '20'
      })
    ).toBe('20')
    expect(
      clampMonotonicReadSeq({
        currentReadSeq: '0',
        candidateReadSeq: '3',
        joinAfterSeq: '5',
        roomLastSeq: '20'
      })
    ).toBe('5')
  })
})
