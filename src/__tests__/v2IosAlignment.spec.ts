import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'

const { openFileDialogSpy, convertFileSrcSpy } = vi.hoisted(() => ({
  openFileDialogSpy: vi.fn(),
  convertFileSrcSpy: vi.fn((filePath: string) => `asset://localhost/${encodeURIComponent(filePath)}`)
}))

vi.mock('@tauri-apps/api/core', () => ({
  convertFileSrc: convertFileSrcSpy
}))

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: openFileDialogSpy
}))

import App from '@/App.vue'
import { V2_VIEWPORT_HEIGHT_VAR } from '@/components/useMobileViewportHeight'
import { bindV2CoreContext, resetV2CoreContextForTest } from '@/core/context'
import { createPlatformContainer, resetPlatformForTest } from '@/platform'
import { MAX_ATTACHMENT_BYTES } from '@/platform/contracts/file'
import { createTauriFilePort, type TauriFsAdapter } from '@/platform/native/tauriFilePort'
import type { NativeBridge } from '@/platform/native/tauriInvoke'
import { createTauriStoragePort } from '@/platform/native/tauriStoragePort'
import { createPlatformContext, resetPlatformContextForTest } from '@/platform/runtime'
import { SessionEpochController } from '@/platform/sessionEpoch'
import V2AuthView from '@/views/V2AuthView.vue'

function createFakeBridge() {
  const invoke = vi.fn()
  const bridge: NativeBridge = {
    invoke: invoke as NativeBridge['invoke'],
    listen: vi.fn(async () => () => {})
  }
  return { bridge, invoke }
}

function createFakeFs(size = 1024): TauriFsAdapter {
  return {
    stat: vi.fn(async () => ({
      isFile: true,
      isDirectory: false,
      isSymlink: false,
      size,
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
      blocks: null
    })),
    copyFile: vi.fn(async () => {}),
    writeFile: vi.fn(async () => {})
  }
}

function collectFilesRecursive(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...collectFilesRecursive(full))
    } else if (entry.isFile()) {
      out.push(full)
    }
  }
  return out
}

class FakeVisualViewport extends EventTarget {
  height: number
  offsetTop: number

  constructor(height: number, offsetTop = 0) {
    super()
    this.height = height
    this.offsetTop = offsetTop
  }
}

describe('v2/ios alignment (#647 / ADR-0021)', () => {
  const originalVisualViewport = Object.getOwnPropertyDescriptor(window, 'visualViewport')

  afterEach(() => {
    openFileDialogSpy.mockReset()
    convertFileSrcSpy.mockClear()
    resetV2CoreContextForTest()
    resetPlatformForTest()
    resetPlatformContextForTest()
    document.documentElement.style.removeProperty(V2_VIEWPORT_HEIGHT_VAR)
    if (originalVisualViewport) {
      Object.defineProperty(window, 'visualViewport', originalVisualViewport)
    } else {
      Reflect.deleteProperty(window, 'visualViewport')
    }
    vi.restoreAllMocks()
  })

  it('routes FilePort iOS seam via plugin:hula and filterless dialog.open while keeping Android/Windows unchanged', async () => {
    const { bridge: iosBridge, invoke: iosInvoke } = createFakeBridge()
    const iosEpoch = new SessionEpochController()
    const epoch1 = iosEpoch.bump('login')
    const iosFs = createFakeFs(2048)
    const iosPort = createTauriFilePort({
      apiBaseUrl: 'http://192.168.8.83:18080/api',
      runtime: createPlatformContext('tauri-ios'),
      sessionEpoch: iosEpoch,
      storage: createTauriStoragePort({ sessionEpoch: iosEpoch, bridge: iosBridge }),
      bridge: iosBridge,
      fs: iosFs
    })

    // 1) iOS pick image -> plugin:hula|pick_images (never dialog.open)
    iosInvoke.mockResolvedValueOnce({ paths: ['/var/mobile/tmp/uuid-photo.jpg'] })
    const pickedImages = await iosPort.pickFiles({
      accept: 'image',
      multiple: true,
      maxBytes: MAX_ATTACHMENT_BYTES
    })
    expect(iosInvoke).toHaveBeenCalledWith('plugin:hula|pick_images', { multiple: true })
    expect(openFileDialogSpy).not.toHaveBeenCalled()
    expect(pickedImages).toHaveLength(1)
    expect(pickedImages[0]).toMatchObject({
      name: 'uuid-photo.jpg',
      mimeType: 'image/jpeg',
      byteSize: 2048,
      nativePath: '/var/mobile/tmp/uuid-photo.jpg'
    })

    // 2) iOS pick general file -> dialog.open without filters property; file:// URL name decoded
    openFileDialogSpy.mockResolvedValueOnce('file:///var/mobile/Inbox/my%20report%20%E6%B5%8B%E8%AF%95.pdf')
    const pickedDocs = await iosPort.pickFiles({
      accept: 'file',
      multiple: false,
      maxBytes: MAX_ATTACHMENT_BYTES
    })
    expect(openFileDialogSpy).toHaveBeenCalledTimes(1)
    const dialogArg = openFileDialogSpy.mock.calls[0][0] as Record<string, unknown>
    expect(dialogArg).toEqual({ multiple: false, directory: false })
    expect('filters' in dialogArg).toBe(false)
    expect(pickedDocs[0]).toMatchObject({
      name: 'my report 测试.pdf',
      mimeType: 'application/pdf',
      nativePath: 'file:///var/mobile/Inbox/my%20report%20%E6%B5%8B%E8%AF%95.pdf'
    })

    // 3) iOS openOrSaveAttachment -> resolve verified local path then plugin:hula|open_local_file
    iosInvoke.mockClear()
    iosInvoke.mockResolvedValueOnce('/var/mobile/Library/Application Support/attachments/att_ios_1.pdf')
    iosInvoke.mockResolvedValueOnce(undefined)
    await iosPort.openOrSaveAttachment('att_ios_1', epoch1)
    expect(iosInvoke).toHaveBeenNthCalledWith(1, 'v2_resolve_local_attachment_path', {
      attachmentId: 'att_ios_1',
      sessionEpoch: epoch1
    })
    expect(iosInvoke).toHaveBeenNthCalledWith(2, 'plugin:hula|open_local_file', {
      path: '/var/mobile/Library/Application Support/attachments/att_ios_1.pdf'
    })
    expect(iosInvoke.mock.calls.some(([cmd]) => cmd === 'v2_open_local_attachment')).toBe(false)

    // 4) Android & Windows zero regression: image pick uses dialog.open with filters; open uses v2_open_local_attachment
    for (const runtimePlatform of ['tauri-android', 'tauri-windows'] as const) {
      openFileDialogSpy.mockReset()
      const { bridge, invoke } = createFakeBridge()
      const sessionEpoch = new SessionEpochController()
      const epoch = sessionEpoch.bump('login')
      const port = createTauriFilePort({
        apiBaseUrl: 'http://192.168.8.83:18080/api',
        runtime: createPlatformContext(runtimePlatform),
        sessionEpoch,
        storage: createTauriStoragePort({ sessionEpoch, bridge }),
        bridge,
        fs: createFakeFs(512)
      })

      openFileDialogSpy.mockResolvedValueOnce('/tmp/pic.png')
      await port.pickFiles({ accept: 'image', multiple: false, maxBytes: MAX_ATTACHMENT_BYTES })
      expect(openFileDialogSpy).toHaveBeenCalledWith({
        multiple: false,
        directory: false,
        filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }]
      })
      expect(invoke.mock.calls.some(([cmd]) => cmd === 'plugin:hula|pick_images')).toBe(false)

      invoke.mockResolvedValueOnce(undefined)
      await port.openOrSaveAttachment('att_legacy_1', epoch)
      expect(invoke).toHaveBeenCalledWith('v2_open_local_attachment', {
        attachmentId: 'att_legacy_1',
        sessionEpoch: epoch
      })
      expect(invoke.mock.calls.some(([cmd]) => cmd === 'plugin:hula|open_local_file')).toBe(false)
    }
  })

  it('mounts useMobileViewportHeight only on iOS in App.vue, syncs visualViewport resize/offsetTop, and cleans up on unmount', async () => {
    const fakeViewport = new FakeVisualViewport(844, 0)
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: fakeViewport
    })
    const scrollToSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})

    // 1) Non-iOS (web / android / windows) never writes --v2-viewport-height
    for (const runtimePlatform of ['web', 'tauri-android', 'tauri-windows'] as const) {
      resetV2CoreContextForTest()
      bindV2CoreContext(createPlatformContainer({ mode: 'mock', runtimePlatform }))
      const router = createRouter({
        history: createMemoryHistory(),
        routes: [{ path: '/', component: { template: '<div />' } }]
      })
      await router.push('/')
      await router.isReady()
      const wrapper = mount(App, { global: { plugins: [router] } })
      fakeViewport.height = 500
      fakeViewport.offsetTop = 32
      fakeViewport.dispatchEvent(new Event('resize'))
      expect(document.documentElement.style.getPropertyValue(V2_VIEWPORT_HEIGHT_VAR)).toBe('')
      expect(scrollToSpy).not.toHaveBeenCalled()
      wrapper.unmount()
    }

    // 2) iOS activates single root mount in App.vue
    fakeViewport.height = 844
    fakeViewport.offsetTop = 0
    resetV2CoreContextForTest()
    const iosPlatform = createPlatformContainer({ mode: 'mock', runtimePlatform: 'tauri-ios' })
    bindV2CoreContext(iosPlatform)
    const iosRouter = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { template: '<div />' } },
        { path: '/v2/login', component: V2AuthView }
      ]
    })
    await iosRouter.push('/v2/login')
    await iosRouter.isReady()
    const pinia = createPinia()
    setActivePinia(pinia)
    const iosWrapper = mount(App, { global: { plugins: [iosRouter, pinia] } })
    expect(document.documentElement.style.getPropertyValue(V2_VIEWPORT_HEIGHT_VAR)).toBe('844px')
    expect(scrollToSpy).not.toHaveBeenCalled()
    expect(iosWrapper.text()).toContain('tauri-ios · mobile · IOS')

    // Soft keyboard opens -> height shrinks & offsetTop > 0 triggers window.scrollTo(0, 0)
    fakeViewport.height = 512
    fakeViewport.offsetTop = 44
    fakeViewport.dispatchEvent(new Event('resize'))
    expect(document.documentElement.style.getPropertyValue(V2_VIEWPORT_HEIGHT_VAR)).toBe('512px')
    expect(scrollToSpy).toHaveBeenCalledWith(0, 0)

    // Unmount cleans up CSS var and stops listening
    scrollToSpy.mockClear()
    iosWrapper.unmount()
    expect(document.documentElement.style.getPropertyValue(V2_VIEWPORT_HEIGHT_VAR)).toBe('')
    fakeViewport.height = 400
    fakeViewport.offsetTop = 20
    fakeViewport.dispatchEvent(new Event('resize'))
    expect(document.documentElement.style.getPropertyValue(V2_VIEWPORT_HEIGHT_VAR)).toBe('')
    expect(scrollToSpy).not.toHaveBeenCalled()
  })

  it('enforces the 3 high-risk iOS anti-regression static guards', () => {
    const root = process.cwd()

    // Guard 1: minimum iOS version >= 14.0 in tauri.ios.conf.json & project.yml, and no hardcoded A9KV47CC3V team ID
    const baseConf = JSON.parse(readFileSync(resolve(root, 'src-tauri/tauri.conf.json'), 'utf8')) as {
      app?: { security?: { capabilities?: string[] } }
    }
    const iosConf = JSON.parse(readFileSync(resolve(root, 'src-tauri/tauri.ios.conf.json'), 'utf8')) as {
      bundle?: { iOS?: { minimumSystemVersion?: string } }
      app?: { security?: { capabilities?: string[] } }
    }
    expect(Number.parseFloat(iosConf.bundle?.iOS?.minimumSystemVersion ?? '0')).toBeGreaterThanOrEqual(14)
    const projectYml = readFileSync(resolve(root, 'src-tauri/gen/apple/project.yml'), 'utf8')
    const ymlIosVer = projectYml.match(/deploymentTarget:\s*\r?\n\s*iOS:\s*([0-9.]+)/)?.[1] ?? '0'
    expect(Number.parseFloat(ymlIosVer)).toBeGreaterThanOrEqual(14)
    const pbxproj = readFileSync(resolve(root, 'src-tauri/gen/apple/hula.xcodeproj/project.pbxproj'), 'utf8')
    expect(pbxproj).not.toContain('A9KV47CC3V')

    // Guard 2: zero UIWebView in src-tauri/src/ and zero UIBackgroundModes in both Info.plist files
    for (const filePath of collectFilesRecursive(resolve(root, 'src-tauri/src'))) {
      expect(readFileSync(filePath, 'utf8')).not.toContain('UIWebView')
    }
    for (const plistRel of ['src-tauri/Info.plist', 'src-tauri/gen/apple/hula_iOS/Info.plist']) {
      expect(readFileSync(resolve(root, plistRel), 'utf8')).not.toContain('UIBackgroundModes')
    }

    // Guard 3 (approved Option 1 split + effective iOS capability activation list):
    // mobile.json keeps iOS+android without safe-area-insets/hula:default;
    // ios.json targets iOS only with narrow hula:allow-pick-images & hula:allow-open-local-file;
    // merged tauri.conf.json + tauri.ios.conf.json activates both mobile-capability & ios-capability on iOS
    const mobileCap = JSON.parse(readFileSync(resolve(root, 'src-tauri/capabilities/mobile.json'), 'utf8')) as {
      identifier: string
      platforms: string[]
      permissions: Array<string | { identifier: string }>
    }
    expect(mobileCap.identifier).toBe('mobile-capability')
    expect(mobileCap.platforms).toEqual(expect.arrayContaining(['iOS', 'android']))
    const mobilePermIds = mobileCap.permissions.map((p) => (typeof p === 'string' ? p : p.identifier))
    expect(mobilePermIds.some((id) => id.includes('safe-area-insets') || id === 'hula:default')).toBe(false)

    const iosCap = JSON.parse(readFileSync(resolve(root, 'src-tauri/capabilities/ios.json'), 'utf8')) as {
      identifier: string
      platforms: string[]
      windows: string[]
      permissions: string[]
    }
    expect(iosCap.identifier).toBe('ios-capability')
    expect(iosCap.platforms).toEqual(['iOS'])
    expect(iosCap.windows).toContain('*')
    expect(iosCap.permissions).toEqual(['hula:allow-pick-images', 'hula:allow-open-local-file'])

    const effectiveIosCapabilities = iosConf.app?.security?.capabilities ?? baseConf.app?.security?.capabilities ?? []
    expect(iosConf.app?.security?.capabilities).toEqual([mobileCap.identifier, iosCap.identifier])
    expect(effectiveIosCapabilities).toEqual(['mobile-capability', 'ios-capability'])
  })
})
