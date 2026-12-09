import { afterEach, describe, expect, it } from 'vitest'
import {
  createPlatformContext,
  getPlatformContext,
  resetPlatformContextForTest,
  resolvePlatformContext,
  setPlatformContextOverride
} from '@/v2/platform/runtime'

describe('v2/platform/runtime dual-axis detection', () => {
  afterEach(() => {
    resetPlatformContextForTest()
  })

  it('maps three-platform matrix orthogonally (runtimePlatform x layoutMode x clientType)', () => {
    const win = resolvePlatformContext({ isTauri: () => true, getOsType: () => 'windows' })
    expect(win).toEqual({
      runtimePlatform: 'tauri-windows',
      layoutMode: 'desktop',
      clientType: 'WINDOWS',
      isNative: true,
      isWindows: true,
      isAndroid: false,
      isWeb: false
    })

    const android = resolvePlatformContext({ isTauri: () => true, getOsType: () => 'android' })
    expect(android).toEqual({
      runtimePlatform: 'tauri-android',
      layoutMode: 'mobile',
      clientType: 'ANDROID',
      isNative: true,
      isWindows: false,
      isAndroid: true,
      isWeb: false
    })

    const web = resolvePlatformContext({ isTauri: () => false, getOsType: () => 'windows' })
    expect(web).toEqual({
      runtimePlatform: 'web',
      layoutMode: 'mobile',
      clientType: 'H5',
      isNative: false,
      isWindows: false,
      isAndroid: false,
      isWeb: true
    })
  })

  it('freezes PlatformContext and supports test override injection', () => {
    const ctx = createPlatformContext('tauri-android')
    expect(Object.isFrozen(ctx)).toBe(true)

    setPlatformContextOverride('tauri-windows')
    expect(getPlatformContext().runtimePlatform).toBe('tauri-windows')
    expect(getPlatformContext().clientType).toBe('WINDOWS')

    setPlatformContextOverride('web')
    expect(getPlatformContext().runtimePlatform).toBe('web')
    expect(getPlatformContext().layoutMode).toBe('mobile')
    expect(getPlatformContext().clientType).toBe('H5')

    setPlatformContextOverride(null)
    expect(getPlatformContext().runtimePlatform).toBe('web')
  })
})
