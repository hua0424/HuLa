import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import {
  makeRoomSummary as baseMakeRoomSummary,
  makeRoomView as baseMakeRoomView
} from '@/__tests__/helpers/v2Fixtures'
import V2ChatPane from '@/components/V2ChatPane.vue'
import { resetV2CoreContextForTest } from '@/core/context'
import { useV2ChatStore } from '@/core/stores/chat'
import { useV2SessionStore } from '@/core/stores/session'
import type { RoomSummaryDto, V2RoomView } from '@/core/types'
import { createPlatformContainer } from '@/platform'
import { MAX_ATTACHMENT_BYTES } from '@/platform/contracts/file'
import { V2HttpError } from '@/platform/contracts/http'
import type { NativeFileDropEvent } from '@/platform/contracts/window'
import { createTauriFilePort, type TauriFsAdapter } from '@/platform/native/tauriFilePort'
import type { NativeBridge } from '@/platform/native/tauriInvoke'
import { createTauriStoragePort } from '@/platform/native/tauriStoragePort'
import { createTauriWindowPort, type TauriWindowAdapter } from '@/platform/native/tauriWindowPort'
import { createPlatformContext } from '@/platform/runtime'
import { SessionEpochController } from '@/platform/sessionEpoch'
import { extractClipboardFiles, filesToPickedFiles } from '@/platform/shared/fileUtils'
import { createWebWindowPort } from '@/platform/web/webWindowPort'
import V2DesktopShellView from '@/views/V2DesktopShellView.vue'

const makeRoomSummary = (overrides: Partial<RoomSummaryDto> = {}) =>
  baseMakeRoomSummary({
    roomId: 'grp_win_dnd',
    name: 'Windows 粘贴拖放测试群',
    myRole: 'OWNER',
    allMuted: false,
    mySpeakMutedUntil: null,
    updatedAt: '2026-12-29T01:00:00.000Z',
    roomLastSeq: '1',
    readSeq: '1',
    ...overrides
  })

const makeRoomView = (overrides: Partial<V2RoomView> = {}) =>
  baseMakeRoomView({
    roomId: 'grp_win_dnd',
    name: 'Windows 粘贴拖放测试群',
    displayName: 'Windows 粘贴拖放测试群',
    myRole: 'OWNER',
    allMuted: false,
    mySpeakMutedUntil: null,
    roomLastSeq: '1',
    readSeq: '1',
    updatedAt: '2026-12-29T01:00:00.000Z',
    ...overrides
  })

function createFakeBridge() {
  const invoke = vi.fn()
  const bridge: NativeBridge = {
    invoke: invoke as NativeBridge['invoke'],
    listen: vi.fn(async () => () => {})
  }
  return { bridge, invoke }
}

function makeFakeStatInfo(
  overrides: Partial<{ size: number; isFile: boolean; isDirectory: boolean; isSymlink: boolean }>
) {
  return {
    isFile: true,
    isDirectory: false,
    isSymlink: false,
    size: 128,
    mtime: null,
    atime: null,
    birthtime: null,
    readonly: false,
    fileAttributes: null,
    dev: null,
    ino: null,
    mode: null,
    nlink: null,
    uid: null,
    gid: null,
    rdev: null,
    blksize: null,
    blocks: null,
    ...overrides
  }
}

function makeFakeFsAdapter(): {
  fs: TauriFsAdapter
  statSpy: ReturnType<typeof vi.fn>
  copyFileSpy: ReturnType<typeof vi.fn>
  writeFileSpy: ReturnType<typeof vi.fn>
} {
  const statSpy = vi.fn()
  const copyFileSpy = vi.fn()
  const writeFileSpy = vi.fn()
  return {
    fs: {
      stat: statSpy as unknown as TauriFsAdapter['stat'],
      copyFile: copyFileSpy as unknown as TauriFsAdapter['copyFile'],
      writeFile: writeFileSpy as unknown as TauriFsAdapter['writeFile']
    },
    statSpy,
    copyFileSpy,
    writeFileSpy
  }
}

function makeMockDataTransfer(options: {
  files?: File[]
  items?: Array<{ kind: 'file' | 'string'; type?: string; file?: File | null }>
}): DataTransfer {
  const files = options.files ?? []
  const items = (options.items ?? []).map((entry) => ({
    kind: entry.kind,
    type: entry.type ?? entry.file?.type ?? '',
    getAsFile: () => (entry.kind === 'file' ? (entry.file ?? null) : null)
  }))
  return {
    files,
    items
  } as unknown as DataTransfer
}

describe('WIN-D06 clipboard image paste & WIN-D07/B16/B17 native file drag-drop', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetV2CoreContextForTest()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  // =========================================================================
  // Group 1 — D06 Clipboard extraction, deduplication & auto-naming
  // =========================================================================
  describe('D06: clipboardData.files + items fallback, deduplication, and nameless image naming', () => {
    it('extracts files from clipboardData.files, falls back to items (kind=file) when files is empty, and deduplicates overlap', () => {
      const screenshot = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], '', { type: 'image/png' })
      // 1) Windows WebView2 bitmap paste: files is empty, items contains kind='file'
      const dtItemsOnly = makeMockDataTransfer({
        files: [],
        items: [
          { kind: 'string', type: 'text/html' },
          { kind: 'file', type: 'image/png', file: screenshot }
        ]
      })
      expect(extractClipboardFiles(dtItemsOnly)).toEqual([screenshot])

      // 2) Standard clipboardData.files only
      const doc = new File(['hello'], 'note.txt', { type: 'text/plain' })
      const dtFilesOnly = makeMockDataTransfer({ files: [doc], items: [] })
      expect(extractClipboardFiles(dtFilesOnly)).toEqual([doc])

      // 3) Both files and items expose the same image (even with freshly synthesized File & different lastModified) -> deduplicated
      const fileCopyA = new File([new Uint8Array(64)], 'image.png', { type: 'image/png', lastModified: 1000 })
      const fileCopyB = new File([new Uint8Array(64)], 'image.png', { type: 'image/png', lastModified: 1005 })
      const dtBothSame = makeMockDataTransfer({
        files: [fileCopyA],
        items: [{ kind: 'file', type: 'image/png', file: fileCopyB }]
      })
      expect(extractClipboardFiles(dtBothSame)).toEqual([fileCopyA])

      // 4) Both files and items expose distinct files -> merges without duplicating overlap
      const extraImg = new File([new Uint8Array(32)], 'extra.webp', { type: 'image/webp' })
      const dtBothMerged = makeMockDataTransfer({
        files: [fileCopyA],
        items: [
          { kind: 'file', type: 'image/png', file: fileCopyA },
          { kind: 'file', type: 'image/webp', file: extraImg }
        ]
      })
      expect(extractClipboardFiles(dtBothMerged)).toEqual([fileCopyA, extraImg])

      // 5) Pure text paste returns empty list
      const dtTextOnly = makeMockDataTransfer({
        files: [],
        items: [{ kind: 'string', type: 'text/plain' }]
      })
      expect(extractClipboardFiles(dtTextOnly)).toEqual([])
    })

    it('auto-names nameless pasted images by MIME type and enforces 0B / >50MiB bounds', () => {
      const fixedNow = 1735430400000
      const pngNoName = new File([new Uint8Array(16)], '', { type: 'image/png' })
      const jpgNoName = new File([new Uint8Array(24)], '   ', { type: 'image/jpeg' })
      const webpNoName = new File([new Uint8Array(32)], '', { type: 'image/webp' })
      const extlessName = new File([new Uint8Array(20)], 'screenshot', { type: 'image/png' })

      const picked = filesToPickedFiles([pngNoName, jpgNoName, webpNoName, extlessName], MAX_ATTACHMENT_BYTES, fixedNow)
      expect(picked.map((p) => p.name)).toEqual([
        `pasted-image-${fixedNow}.png`,
        `pasted-image-${fixedNow}-2.jpg`,
        `pasted-image-${fixedNow}-3.webp`,
        'screenshot.png'
      ])

      // 0B rejected
      expect(() => filesToPickedFiles([new File([], '', { type: 'image/png' })])).toThrow('空文件 (0 B) 不允许上传')

      // >50MiB rejected
      const oversized = { name: '', type: 'image/png', size: MAX_ATTACHMENT_BYTES + 1 } as File
      expect(() => filesToPickedFiles([oversized])).toThrow(/文件大小超出限制/)
    })
  })

  // =========================================================================
  // Group 2 — D06 Native account-isolated temp file write + upload + finally cleanup
  // =========================================================================
  describe('D06: tauriFilePort account-isolated temp file staging and finally cleanup for pasted memory File', () => {
    it('writes pasted webFile into account-isolated tmp dir on upload and cleans up in finally on success, failure, and abort', async () => {
      const { bridge, invoke } = createFakeBridge()
      const { fs, writeFileSpy } = makeFakeFsAdapter()
      const sessionEpoch = new SessionEpochController()
      const epoch1 = sessionEpoch.bump('login')
      const storage = createTauriStoragePort({ sessionEpoch, bridge })

      const filePort = createTauriFilePort({
        apiBaseUrl: 'http://192.168.8.83:18080/api/v2',
        runtime: createPlatformContext('tauri-windows'),
        sessionEpoch,
        storage,
        bridge,
        fs
      })

      const isolatedTmpPath =
        'C:\\Users\\alice\\AppData\\Roaming\\HuLa\\aichat_v2\\accounts\\dep_alice_1\\tmp\\up_uuid_1.png.part'
      const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
      const pastedFile = new File([pngBytes], 'pasted-image-1735430400000.png', { type: 'image/png' })
      const picked = filesToPickedFiles([pastedFile])[0]
      expect(picked.nativePath).toBeUndefined()
      expect(picked.webFile).toBe(pastedFile)

      // 1) Success path: prepare -> writeFile -> upload_presigned_put -> cleanup
      const callOrder: string[] = []
      invoke.mockImplementation(async (cmd: string, args: any) => {
        callOrder.push(cmd)
        if (cmd === 'v2_prepare_tmp_file_path') {
          expect(args).toEqual({ fileName: picked.name, sessionEpoch: epoch1 })
          return isolatedTmpPath
        }
        if (cmd === 'v2_upload_presigned_put') {
          expect(args.input.filePath).toBe(isolatedTmpPath)
          expect(args.input.sessionEpoch).toBe(epoch1)
          return { status: 200, requestId: 'req-ok', bodyText: '', byteSize: pngBytes.byteLength }
        }
        if (cmd === 'v2_cleanup_tmp_file') {
          expect(args).toEqual({ tmpPath: isolatedTmpPath, sessionEpoch: epoch1 })
          return undefined
        }
        return null
      })
      writeFileSpy.mockImplementation(async (path: string, data: Uint8Array) => {
        callOrder.push('fs.writeFile')
        expect(path).toBe(isolatedTmpPath)
        expect(Array.from(data)).toEqual(Array.from(pngBytes))
      })

      await filePort.uploadPresignedAttachment({
        file: picked,
        uploadUrl: 'https://oss.example.test/staging/att_paste_1',
        uploadHeaders: { 'Content-Type': 'image/png' },
        sessionEpoch: epoch1
      })
      expect(callOrder).toEqual([
        'v2_prepare_tmp_file_path',
        'fs.writeFile',
        'v2_upload_presigned_put',
        'v2_cleanup_tmp_file'
      ])

      // 2) Upload failure path (HTTP 500 or network error): cleanup MUST still run in finally
      callOrder.length = 0
      invoke.mockImplementation(async (cmd: string, args: any) => {
        callOrder.push(cmd)
        if (cmd === 'v2_prepare_tmp_file_path') return isolatedTmpPath
        if (cmd === 'v2_upload_presigned_put') {
          throw new Error('UPLOAD_NETWORK_ERROR: connection reset')
        }
        if (cmd === 'v2_cleanup_tmp_file') {
          expect(args).toEqual({ tmpPath: isolatedTmpPath, sessionEpoch: epoch1 })
          return undefined
        }
        return null
      })

      await expect(
        filePort.uploadPresignedAttachment({
          file: picked,
          uploadUrl: 'https://oss.example.test/staging/att_paste_fail',
          uploadHeaders: { 'Content-Type': 'image/png' },
          sessionEpoch: epoch1
        })
      ).rejects.toThrow('UPLOAD_NETWORK_ERROR')
      expect(callOrder).toEqual([
        'v2_prepare_tmp_file_path',
        'fs.writeFile',
        'v2_upload_presigned_put',
        'v2_cleanup_tmp_file'
      ])

      // 3) writeFile failure path: cleanup MUST still run to delete partial file
      callOrder.length = 0
      writeFileSpy.mockRejectedValueOnce(new Error('ENOSPC: disk full'))
      await expect(
        filePort.uploadPresignedAttachment({
          file: picked,
          uploadUrl: 'https://oss.example.test/staging/att_paste_enospc',
          uploadHeaders: { 'Content-Type': 'image/png' },
          sessionEpoch: epoch1
        })
      ).rejects.toThrow('ENOSPC')
      expect(callOrder).toEqual(['v2_prepare_tmp_file_path', 'v2_cleanup_tmp_file'])

      // 4) Abort during upload: cleanup MUST still run in finally
      callOrder.length = 0
      const ctrl = new AbortController()
      let rejectPut!: (err: Error) => void
      invoke.mockImplementation((cmd: string) => {
        callOrder.push(cmd)
        if (cmd === 'v2_prepare_tmp_file_path') return Promise.resolve(isolatedTmpPath)
        if (cmd === 'v2_upload_presigned_put') {
          return new Promise((_res, rej) => {
            rejectPut = rej
          })
        }
        if (cmd === 'v2_cancel_transfer') {
          rejectPut?.(new Error('TRANSFER_CANCELLED'))
          return Promise.resolve(true)
        }
        if (cmd === 'v2_cleanup_tmp_file') return Promise.resolve(undefined)
        return Promise.resolve(null)
      })
      const abortUpload = filePort.uploadPresignedAttachment({
        file: picked,
        uploadUrl: 'https://oss.example.test/staging/att_paste_abort',
        uploadHeaders: { 'Content-Type': 'image/png' },
        sessionEpoch: epoch1,
        signal: ctrl.signal
      })
      await flushPromises()
      ctrl.abort()
      await expect(abortUpload).rejects.toMatchObject({ name: 'AbortError' })
      expect(callOrder).toContain('v2_cleanup_tmp_file')
    })

    it('creates and revokes Object URL previews on remove, room switch, logout, and unmount with zero disk write before Send', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'tauri-windows' })
      const sessionStore = useV2SessionStore()
      sessionStore.bindPlatform(platform)
      const uploadSpy = vi.spyOn(platform.file, 'uploadPresignedAttachment')

      let urlSeq = 0
      const createdUrls: string[] = []
      const revokedUrls: string[] = []
      vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
        urlSeq += 1
        const u = `blob:staged-preview-${urlSeq}`
        createdUrls.push(u)
        return u
      })
      vi.spyOn(URL, 'revokeObjectURL').mockImplementation((u: string) => {
        revokedUrls.push(u)
      })

      const roomA = makeRoomView({ roomId: 'grp_paste_a', name: '房间 A', displayName: '房间 A' })
      const roomB = makeRoomView({ roomId: 'grp_paste_b', name: '房间 B', displayName: '房间 B' })
      const wrapper = mount(V2ChatPane, {
        props: {
          room: roomA,
          timeline: [],
          hasMore: false,
          loadingHistory: false,
          currentUserId: 'usr_alice_01',
          botMode: 'ALL'
        }
      })

      // Paste screenshot via clipboardData.items fallback (files empty)
      const img1 = new File([new Uint8Array([1, 2, 3, 4])], '', { type: 'image/png' })
      const pasteEvent = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(pasteEvent, 'clipboardData', {
        value: makeMockDataTransfer({
          files: [],
          items: [{ kind: 'file', type: 'image/png', file: img1 }]
        })
      })
      wrapper.get('[data-testid="v2-composer-input"]').element.dispatchEvent(pasteEvent)
      await flushPromises()

      expect(pasteEvent.defaultPrevented).toBe(true)
      expect(uploadSpy).not.toHaveBeenCalled()
      expect(createdUrls).toEqual(['blob:staged-preview-1'])
      const previewImgs = wrapper.findAll('[data-testid^="v2-staged-preview-"]')
      expect(previewImgs).toHaveLength(1)
      expect(previewImgs[0].attributes('src')).toBe('blob:staged-preview-1')
      expect(wrapper.get('[data-testid="v2-composer-staged-files"]').text()).toMatch(/pasted-image-\d+\.png/)

      // Removing staged image revokes Object URL immediately and writes zero temp files
      const removeBtn = wrapper.get('[data-testid^="v2-staged-file-remove-"]')
      await removeBtn.trigger('click')
      expect(revokedUrls).toEqual(['blob:staged-preview-1'])
      expect(uploadSpy).not.toHaveBeenCalled()

      // Paste another image then switch room -> revokes Object URL and clears staged list
      const img2 = new File([new Uint8Array([5, 6, 7, 8])], '', { type: 'image/webp' })
      const pasteEvent2 = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(pasteEvent2, 'clipboardData', {
        value: makeMockDataTransfer({
          files: [],
          items: [{ kind: 'file', type: 'image/webp', file: img2 }]
        })
      })
      wrapper.get('[data-testid="v2-composer-input"]').element.dispatchEvent(pasteEvent2)
      await flushPromises()
      expect(createdUrls).toEqual(['blob:staged-preview-1', 'blob:staged-preview-2'])

      await wrapper.setProps({ room: roomB })
      await flushPromises()
      expect(revokedUrls).toEqual(['blob:staged-preview-1', 'blob:staged-preview-2'])

      // Paste another image then logout (sessionEpoch bump) -> revokes Object URL & clears staged list
      const imgLogout = new File([new Uint8Array([7, 8, 9])], '', { type: 'image/png' })
      const pasteEventLogout = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(pasteEventLogout, 'clipboardData', {
        value: makeMockDataTransfer({
          files: [],
          items: [{ kind: 'file', type: 'image/png', file: imgLogout }]
        })
      })
      wrapper.get('[data-testid="v2-composer-input"]').element.dispatchEvent(pasteEventLogout)
      await flushPromises()
      expect(createdUrls).toHaveLength(3)
      platform.sessionEpoch.bump('logout:user')
      await flushPromises()
      expect(revokedUrls).toEqual(['blob:staged-preview-1', 'blob:staged-preview-2', 'blob:staged-preview-3'])
      expect(wrapper.find('[data-testid="v2-composer-staged-files"]').exists()).toBe(false)

      // Paste another image then unmount -> revokes Object URL
      const img3 = new File([new Uint8Array([9, 10])], '', { type: 'image/jpeg' })
      const pasteEvent3 = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(pasteEvent3, 'clipboardData', {
        value: makeMockDataTransfer({
          files: [],
          items: [{ kind: 'file', type: 'image/jpeg', file: img3 }]
        })
      })
      wrapper.get('[data-testid="v2-composer-input"]').element.dispatchEvent(pasteEvent3)
      await flushPromises()
      expect(createdUrls).toHaveLength(4)

      wrapper.unmount()
      expect(revokedUrls).toEqual([
        'blob:staged-preview-1',
        'blob:staged-preview-2',
        'blob:staged-preview-3',
        'blob:staged-preview-4'
      ])
      expect(uploadSpy).not.toHaveBeenCalled()
    })
  })

  // =========================================================================
  // Group 3 — D07 / B16 / B17 Platform layer (tauriWindowPort.onFileDrop + tauriFilePort.resolveNativePaths)
  // =========================================================================
  describe('D07/B16/B17: tauriWindowPort.onFileDrop, webWindowPort no-op, and tauriFilePort.resolveNativePaths', () => {
    it('subscribes to native drag-drop events on Windows, cleans up immediately even if unsubscribed before async attach resolves, and is no-op on Web/Android', async () => {
      const handlerRef: { current: ((event: NativeFileDropEvent) => void) | null } = { current: null }
      let resolveAttach!: (unlisten: () => void) => void
      const unlistenSpy = vi.fn()

      const adapter: TauriWindowAdapter = {
        getByLabel: vi.fn(async () => null),
        create: vi.fn(async () => {
          throw new Error('unused')
        }),
        onFileDrop: vi.fn((handler) => {
          handlerRef.current = handler
          return new Promise<() => void>((resolve) => {
            resolveAttach = resolve
          })
        })
      }

      // 1) Normal lifecycle on Windows
      const winPort = createTauriWindowPort(createPlatformContext('tauri-windows'), adapter)
      const received: NativeFileDropEvent[] = []
      const unsub = winPort.onFileDrop!((evt) => received.push(evt))
      resolveAttach(unlistenSpy)
      await flushPromises()

      handlerRef.current?.({ type: 'enter', paths: ['C:\\a.png'] })
      handlerRef.current?.({ type: 'over' })
      handlerRef.current?.({ type: 'drop', paths: ['C:\\a.png'] })
      handlerRef.current?.({ type: 'leave' })
      expect(received).toEqual([
        { type: 'enter', paths: ['C:\\a.png'] },
        { type: 'over' },
        { type: 'drop', paths: ['C:\\a.png'] },
        { type: 'leave' }
      ])

      unsub()
      expect(unlistenSpy).toHaveBeenCalledTimes(1)
      handlerRef.current?.({ type: 'drop', paths: ['C:\\after.png'] })
      expect(received).toHaveLength(4)

      // 2) Early unsubscribe before async onFileDrop promise resolves -> immediately unlists upon resolution
      const earlyUnlistenSpy = vi.fn()
      let resolveEarly!: (unlisten: () => void) => void
      adapter.onFileDrop = vi.fn(
        (handler) =>
          new Promise<() => void>((resolve) => {
            handlerRef.current = handler
            resolveEarly = resolve
          })
      )
      const earlyEvents: NativeFileDropEvent[] = []
      const earlyUnsub = winPort.onFileDrop!((evt) => earlyEvents.push(evt))
      earlyUnsub()
      handlerRef.current?.({ type: 'drop', paths: ['C:\\ignored.png'] })
      resolveEarly(earlyUnlistenSpy)
      await flushPromises()
      expect(earlyEvents).toHaveLength(0)
      expect(earlyUnlistenSpy).toHaveBeenCalledTimes(1)

      // 3) Android & Web are safe no-ops
      const androidPort = createTauriWindowPort(createPlatformContext('tauri-android'), adapter)
      const webPort = createWebWindowPort()
      expect(() => androidPort.onFileDrop!(() => {})()).not.toThrow()
      expect(() => webPort.onFileDrop!(() => {})()).not.toThrow()
    })

    it('resolves valid single/multi native paths and rejects 0B, >50MiB, directories, non-regular files, and unreadable paths with clear Chinese errors', async () => {
      const { bridge } = createFakeBridge()
      const { fs, statSpy } = makeFakeFsAdapter()
      const sessionEpoch = new SessionEpochController()
      const storage = createTauriStoragePort({ sessionEpoch, bridge })

      const filePort = createTauriFilePort({
        apiBaseUrl: 'http://192.168.8.83:18080/api/v2',
        runtime: createPlatformContext('tauri-windows'),
        sessionEpoch,
        storage,
        bridge,
        fs
      })

      // Valid multi-file (including literal % in Windows filename!)
      statSpy.mockImplementation(async (p: string) => {
        if (p.endsWith('.png')) return makeFakeStatInfo({ size: 2048 })
        if (p.endsWith('.txt')) return makeFakeStatInfo({ size: 512 })
        if (p.includes('empty.bin')) return makeFakeStatInfo({ size: 0 })
        if (p.includes('huge.zip')) return makeFakeStatInfo({ size: MAX_ATTACHMENT_BYTES + 1 })
        if (p.includes('MyFolder')) return makeFakeStatInfo({ isFile: false, isDirectory: true, size: 0 })
        if (p.includes('special.pipe')) return makeFakeStatInfo({ isFile: false, isDirectory: false, size: 16 })
        throw new Error('ENOENT: no such file')
      })

      const ok = await filePort.resolveNativePaths!([
        'C:\\Users\\tester\\Pictures\\shot_100%.png',
        'C:\\Users\\tester\\Documents\\notes.txt'
      ])
      expect(ok).toHaveLength(2)
      expect(ok[0]).toMatchObject({
        name: 'shot_100%.png',
        mimeType: 'image/png',
        byteSize: 2048,
        nativePath: 'C:\\Users\\tester\\Pictures\\shot_100%.png'
      })
      expect(ok[1]).toMatchObject({
        name: 'notes.txt',
        mimeType: 'text/plain',
        byteSize: 512,
        nativePath: 'C:\\Users\\tester\\Documents\\notes.txt'
      })

      // 0B file
      await expect(filePort.resolveNativePaths!(['C:\\Users\\tester\\empty.bin'])).rejects.toMatchObject({
        status: 400,
        code: 'INVALID_ARGUMENT',
        message: '空文件 (0 B) 不允许上传'
      })

      // >50MiB file
      await expect(filePort.resolveNativePaths!(['C:\\Users\\tester\\huge.zip'])).rejects.toMatchObject({
        status: 413,
        code: 'ATTACHMENT_TOO_LARGE'
      })

      // Directory (with trailing backslash)
      await expect(filePort.resolveNativePaths!(['C:\\Users\\tester\\MyFolder\\'])).rejects.toMatchObject({
        status: 400,
        code: 'INVALID_ARGUMENT',
        message: expect.stringContaining('暂不支持发送文件夹「MyFolder」')
      })

      // Non-regular file
      await expect(filePort.resolveNativePaths!(['C:\\Users\\tester\\special.pipe'])).rejects.toMatchObject({
        status: 400,
        code: 'INVALID_ARGUMENT',
        message: expect.stringContaining('不是有效的常规文件')
      })

      // Missing / unreadable path
      await expect(filePort.resolveNativePaths!(['C:\\Users\\tester\\missing.pdf'])).rejects.toMatchObject({
        status: 400,
        code: 'INVALID_ARGUMENT',
        message: expect.stringContaining('无法读取文件「missing.pdf」')
      })

      // Empty path
      await expect(filePort.resolveNativePaths!(['   '])).rejects.toMatchObject({
        status: 400,
        code: 'INVALID_ARGUMENT'
      })
    })
  })

  // =========================================================================
  // Group 4 — D07 / B16 / B17 UI integration, guards, unmount cleanup & Web zero-regression
  // =========================================================================
  describe('D07/B16/B17: V2ChatPane native drag-drop UX, validation, guards, dedup, and Web zero-regression', () => {
    it('shows overlay on enter/over, clears cleanly on leave, stages & sends single/multi dropped files, rejects invalid drops without harming existing staged files, and prevents DOM double-trigger', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'tauri-windows' })
      const sessionStore = useV2SessionStore()
      const chatStore = useV2ChatStore()
      sessionStore.bindPlatform(platform)

      let presignSeq = 0
      const sentBodies: unknown[] = []
      const uploadedNativePaths: string[] = []

      platform.mockControls!.setHttpHandler((req) => {
        if (req.method === 'GET' && req.path === '/api/v2/rooms') {
          return { items: [makeRoomSummary()], nextCursor: null, botMode: 'ALL' }
        }
        if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_win_dnd/messages') {
          return {
            roomId: 'grp_win_dnd',
            memberEpoch: '1',
            membershipVersion: '1',
            roomLastSeq: '1',
            readSeq: '1',
            messages: [],
            activeRuns: [],
            hasMore: false
          }
        }
        if (req.method === 'GET' && req.path === '/api/v2/rooms/grp_win_dnd/members') {
          return { roomId: 'grp_win_dnd', membershipVersion: '1', items: [], nextCursor: null }
        }
        if (req.method === 'POST' && req.path === '/api/v2/rooms/grp_win_dnd/attachments/presign') {
          presignSeq += 1
          const body = req.body as { contentType: string }
          return {
            attachmentId: `att_dnd_${presignSeq}`,
            uploadUrl: `https://oss.example.test/staging/att_dnd_${presignSeq}`,
            uploadHeaders: { 'Content-Type': body.contentType },
            uploadBy: '2026-12-29T10:00:00.000Z'
          }
        }
        if (req.method === 'POST' && req.path === '/api/v2/rooms/grp_win_dnd/messages') {
          sentBodies.push(req.body)
          const body = req.body as { clientMessageId: string; body: { attachmentIds: string[] } }
          return {
            receipt: {
              messageId: 'm_dnd_1',
              seq: '2',
              clientMessageId: body.clientMessageId,
              committedAt: '2026-12-29T01:05:00.000Z'
            },
            message: {
              messageId: 'm_dnd_1',
              seq: '2',
              senderId: 'usr_alice_01',
              senderType: 'HUMAN',
              kind: 'MIXED',
              body: {
                attachments: body.body.attachmentIds.map((id, i) => ({
                  kind: i === 0 ? 'IMAGE' : 'FILE',
                  attachmentId: id,
                  fileName: i === 0 ? 'photo.png' : 'readme.txt',
                  contentType: i === 0 ? 'image/png' : 'text/plain',
                  byteSize: 256
                }))
              },
              mentions: [],
              inReplyTo: null,
              committedAt: '2026-12-29T01:05:00.000Z',
              clientMessageId: body.clientMessageId
            },
            deliveries: []
          }
        }
        if (req.path === '/api/v2/contacts') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/notifications') return { items: [], nextCursor: null }
        if (req.path === '/api/v2/blocks') return { items: [] }
        if (req.path === '/api/v2/users/batch') return { users: {} }
        if (req.path === '/api/v2/hosts') return { items: [] }
        if (req.path === '/api/v2/bots') return { items: [] }
        return {}
      })

      platform.mockControls!.setNativePathResolver(async (paths) => {
        return paths.map((p, idx) => {
          if (p.endsWith('zero.txt')) {
            throw new V2HttpError(400, 'INVALID_ARGUMENT', '空文件 (0 B) 不允许上传', 'req_0b')
          }
          if (p.endsWith('huge.bin')) {
            throw new V2HttpError(413, 'ATTACHMENT_TOO_LARGE', '文件大小超出限制', 'req_big')
          }
          if (p.endsWith('folder')) {
            throw new V2HttpError(400, 'INVALID_ARGUMENT', '暂不支持发送文件夹「folder」，请选择常规文件', 'req_dir')
          }
          const name = p.replace(/\\/g, '/').split('/').pop() || 'file.bin'
          return {
            id: `dnd_f_${idx}_${name}`,
            name,
            mimeType: name.endsWith('.png') ? 'image/png' : 'text/plain',
            byteSize: 256,
            nativePath: p
          }
        })
      })

      vi.spyOn(platform.file, 'uploadPresignedAttachment').mockImplementation(async (params) => {
        if (params.file.nativePath) {
          uploadedNativePaths.push(params.file.nativePath)
        }
      })

      const router = createRouter({
        history: createMemoryHistory(),
        routes: [
          { path: '/v2/login', component: { template: '<div>login</div>' } },
          { path: '/v2/home', component: V2DesktopShellView }
        ]
      })
      await router.push('/v2/home')
      await router.isReady()

      await sessionStore.login({ username: 'alice', password: 'password123' })
      await flushPromises()

      const shell = mount(V2DesktopShellView, { global: { plugins: [router] } })
      await flushPromises()
      await chatStore.selectRoom('grp_win_dnd')
      await flushPromises()

      // B16: enter/over shows overlay; leave clears cleanly with no residual state
      platform.mockControls!.simulateNativeFileDrop({ type: 'enter', paths: ['C:\\photo.png'] })
      await flushPromises()
      expect(shell.find('[data-testid="v2-chat-drop-overlay"]').exists()).toBe(true)

      platform.mockControls!.simulateNativeFileDrop({ type: 'over' })
      await flushPromises()
      expect(shell.find('[data-testid="v2-chat-drop-overlay"]').exists()).toBe(true)

      platform.mockControls!.simulateNativeFileDrop({ type: 'leave' })
      await flushPromises()
      expect(shell.find('[data-testid="v2-chat-drop-overlay"]').exists()).toBe(false)
      expect(shell.find('[data-testid="v2-composer-staged-files"]').exists()).toBe(false)

      // D07: drop multi-files (image + text) stages both and clears overlay
      platform.mockControls!.simulateNativeFileDrop({
        type: 'drop',
        paths: ['C:\\Users\\tester\\photo.png', 'C:\\Users\\tester\\readme.txt']
      })
      await flushPromises()
      expect(shell.find('[data-testid="v2-chat-drop-overlay"]').exists()).toBe(false)
      const countStaged = () =>
        shell
          .findAll('[data-testid^="v2-staged-file-"]')
          .filter((el) => !el.attributes('data-testid')?.includes('remove')).length
      expect(countStaged()).toBe(2)

      // Dual-trigger prevention: DOM drop on native Windows does NOT duplicate staged files
      await shell.get('[data-testid="v2-chat-pane"]').trigger('drop', {
        dataTransfer: { files: [new File(['dup'], 'dup.txt', { type: 'text/plain' })] }
      })
      await flushPromises()
      expect(countStaged()).toBe(2)

      // B17: invalid drops (0B, >50MiB, directory, >5 total) show clear error & keep existing 2 staged files intact
      platform.mockControls!.simulateNativeFileDrop({ type: 'drop', paths: ['C:\\zero.txt'] })
      await flushPromises()
      expect(shell.get('[data-testid="v2-chat-send-error"]').text()).toContain('空文件 (0 B) 不允许上传')
      expect(countStaged()).toBe(2)

      platform.mockControls!.simulateNativeFileDrop({ type: 'drop', paths: ['C:\\huge.bin'] })
      await flushPromises()
      expect(shell.get('[data-testid="v2-chat-send-error"]').text()).toContain('文件大小超出限制')
      expect(countStaged()).toBe(2)

      platform.mockControls!.simulateNativeFileDrop({ type: 'drop', paths: ['C:\\folder'] })
      await flushPromises()
      expect(shell.get('[data-testid="v2-chat-send-error"]').text()).toContain('暂不支持发送文件夹')
      expect(countStaged()).toBe(2)

      // 2 already staged + 4 incoming = 6 > 5 -> whole batch rejected, existing 2 preserved
      platform.mockControls!.simulateNativeFileDrop({
        type: 'drop',
        paths: ['C:\\1.txt', 'C:\\2.txt', 'C:\\3.txt', 'C:\\4.txt']
      })
      await flushPromises()
      expect(shell.get('[data-testid="v2-chat-send-error"]').text()).toContain('单条消息最多 5 个附件')
      expect(countStaged()).toBe(2)

      // Send the 2 valid staged native files through existing MIXED presign -> PUT -> POST /messages flow
      await shell.get('[data-testid="v2-composer-send"]').trigger('click')
      await flushPromises()
      expect(uploadedNativePaths).toEqual(['C:\\Users\\tester\\photo.png', 'C:\\Users\\tester\\readme.txt'])
      expect(sentBodies).toHaveLength(1)
      expect(sentBodies[0]).toMatchObject({
        body: { attachmentIds: ['att_dnd_1', 'att_dnd_2'] }
      })
      expect(shell.find('[data-testid="v2-composer-staged-files"]').exists()).toBe(false)

      shell.unmount()
    })

    it('guards non-sendable states (no room, muted, bot OFF, sending) and unsubscribes on unmount without leaking errors', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'tauri-windows' })
      const sessionStore = useV2SessionStore()
      sessionStore.bindPlatform(platform)

      const resolveSpy = vi.spyOn(platform.file, 'resolveNativePaths')

      // 1) No room selected (or dissolved room evicted to null)
      const wrapper = mount(V2ChatPane, {
        props: {
          room: null,
          timeline: [],
          hasMore: false,
          loadingHistory: false,
          currentUserId: 'usr_alice_01'
        }
      })
      platform.mockControls!.simulateNativeFileDrop({ type: 'enter', paths: ['C:\\a.png'] })
      await flushPromises()
      expect(wrapper.find('[data-testid="v2-chat-drop-overlay"]').exists()).toBe(false)
      platform.mockControls!.simulateNativeFileDrop({ type: 'drop', paths: ['C:\\a.png'] })
      await flushPromises()
      expect(resolveSpy).not.toHaveBeenCalled()

      // 2) Muted member room
      const mutedRoom = makeRoomView({
        roomId: 'grp_muted',
        myRole: 'MEMBER',
        allMuted: true
      })
      await wrapper.setProps({ room: mutedRoom })
      platform.mockControls!.simulateNativeFileDrop({ type: 'enter', paths: ['C:\\a.png'] })
      await flushPromises()
      expect(wrapper.find('[data-testid="v2-chat-drop-overlay"]').exists()).toBe(false)
      platform.mockControls!.simulateNativeFileDrop({ type: 'drop', paths: ['C:\\a.png'] })
      await flushPromises()
      expect(resolveSpy).not.toHaveBeenCalled()
      expect(wrapper.find('[data-testid="v2-chat-send-error"]').exists()).toBe(false)

      // 3) Bot direct room under OFF mode
      const botOffRoom = makeRoomView({
        roomId: 'dm_bot_off',
        roomType: 'DIRECT',
        peerUserId: 'bot_1',
        peerUser: {
          id: 'bot_1',
          username: 'bot_1',
          displayName: 'AI Bot',
          avatarUrl: null,
          accountType: 'BOT'
        }
      })
      await wrapper.setProps({ room: botOffRoom, botMode: 'OFF' })
      platform.mockControls!.simulateNativeFileDrop({ type: 'enter', paths: ['C:\\a.png'] })
      await flushPromises()
      expect(wrapper.find('[data-testid="v2-chat-drop-overlay"]').exists()).toBe(false)
      platform.mockControls!.simulateNativeFileDrop({ type: 'drop', paths: ['C:\\a.png'] })
      await flushPromises()
      expect(resolveSpy).not.toHaveBeenCalled()
      expect(wrapper.find('[data-testid="v2-chat-send-error"]').exists()).toBe(false)

      // 4) Sending in progress
      const normalRoom = makeRoomView({ roomId: 'grp_normal' })
      await wrapper.setProps({ room: normalRoom, botMode: 'ALL', sending: true })
      platform.mockControls!.simulateNativeFileDrop({ type: 'enter', paths: ['C:\\a.png'] })
      await flushPromises()
      expect(wrapper.find('[data-testid="v2-chat-drop-overlay"]').exists()).toBe(false)
      platform.mockControls!.simulateNativeFileDrop({ type: 'drop', paths: ['C:\\a.png'] })
      await flushPromises()
      expect(resolveSpy).not.toHaveBeenCalled()

      // 5) Room switch while resolveNativePaths is pending drops stale result cleanly
      let resolvePending!: (
        files: Array<{ id: string; name: string; mimeType: string; byteSize: number; nativePath: string }>
      ) => void
      platform.mockControls!.setNativePathResolver(
        () =>
          new Promise((resolve) => {
            resolvePending = resolve
          })
      )
      const roomOther = makeRoomView({ roomId: 'grp_other' })
      await wrapper.setProps({ room: normalRoom, sending: false })
      platform.mockControls!.simulateNativeFileDrop({ type: 'drop', paths: ['C:\\slow.png'] })
      await wrapper.setProps({ room: roomOther })
      resolvePending([
        { id: 'stale_dnd', name: 'slow.png', mimeType: 'image/png', byteSize: 64, nativePath: 'C:\\slow.png' }
      ])
      await flushPromises()
      expect(wrapper.find('[data-testid="v2-composer-staged-files"]').exists()).toBe(false)

      // 6) Unmount unsubscribes native file drop listener
      resolveSpy.mockClear()
      wrapper.unmount()
      platform.mockControls!.simulateNativeFileDrop({ type: 'drop', paths: ['C:\\after_unmount.png'] })
      await flushPromises()
      expect(resolveSpy).not.toHaveBeenCalled()
    })

    it('keeps Web DOM drag-drop and clipboard paste 100% regression-free', async () => {
      const platform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'web' })
      const sessionStore = useV2SessionStore()
      sessionStore.bindPlatform(platform)

      const wrapper = mount(V2ChatPane, {
        props: {
          room: makeRoomView({ roomId: 'grp_web_reg' }),
          timeline: [],
          hasMore: false,
          loadingHistory: false,
          currentUserId: 'usr_alice_01',
          botMode: 'ALL'
        }
      })

      await wrapper.get('[data-testid="v2-chat-pane"]').trigger('dragover')
      expect(wrapper.find('[data-testid="v2-chat-drop-overlay"]').exists()).toBe(true)

      await wrapper.get('[data-testid="v2-chat-pane"]').trigger('dragleave')
      expect(wrapper.find('[data-testid="v2-chat-drop-overlay"]').exists()).toBe(false)

      await wrapper.get('[data-testid="v2-chat-pane"]').trigger('drop', {
        dataTransfer: { files: [new File(['web'], 'web-drop.txt', { type: 'text/plain' })] }
      })
      expect(wrapper.get('[data-testid="v2-composer-staged-files"]').text()).toContain('web-drop.txt')

      const pasteImg = new File([new Uint8Array(12)], '', { type: 'image/png' })
      const pasteEvent = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(pasteEvent, 'clipboardData', {
        value: makeMockDataTransfer({
          files: [],
          items: [{ kind: 'file', type: 'image/png', file: pasteImg }]
        })
      })
      wrapper.get('[data-testid="v2-composer-input"]').element.dispatchEvent(pasteEvent)
      await flushPromises()
      expect(wrapper.get('[data-testid="v2-composer-staged-files"]').text()).toMatch(/pasted-image-\d+\.png/)

      wrapper.unmount()
    })
  })
})
