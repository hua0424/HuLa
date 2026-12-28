import type { WindowPort } from '@/platform/contracts'
import type { PlatformContainer } from '@/platform/index'
import type { PlatformContext } from '@/platform/runtime'

export function assembleMockPlatformContainer(_options: {
  runtime: PlatformContext
  mockOptions?: unknown
  windowPort?: WindowPort
}): PlatformContainer {
  throw new Error('Mock platform is excluded from production web builds')
}

export function assembleNativePlatformContainer(_options: {
  runtime: PlatformContext
  windowPort?: WindowPort
}): PlatformContainer {
  throw new Error('Native Tauri platform is excluded from web builds')
}
