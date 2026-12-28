import { resolveV2Endpoints } from '@/config/deployment'
import type { AuthPort, WindowPort } from '@/platform/contracts'
import type { PlatformContainer } from '@/platform/index'
import { createMockPlatform, type MockPlatformOptions } from '@/platform/mock/mockPlatform'
import { createTauriAuthPort } from '@/platform/native/tauriAuthPort'
import { createTauriFilePort } from '@/platform/native/tauriFilePort'
import { createTauriHttpPort } from '@/platform/native/tauriHttpPort'
import { createTauriStoragePort } from '@/platform/native/tauriStoragePort'
import { createTauriWindowPort } from '@/platform/native/tauriWindowPort'
import { createTauriWsPort } from '@/platform/native/tauriWsPort'
import type { PlatformContext } from '@/platform/runtime'
import { SessionEpochController } from '@/platform/sessionEpoch'

export function assembleMockPlatformContainer(options: {
  runtime: PlatformContext
  mockOptions?: MockPlatformOptions
  windowPort?: WindowPort
}): PlatformContainer {
  const mock = createMockPlatform({
    ...options.mockOptions,
    runtimePlatform: options.mockOptions?.runtimePlatform ?? options.runtime.runtimePlatform
  })
  return {
    mode: 'mock',
    runtime: mock.runtime,
    sessionEpoch: mock.sessionEpoch,
    auth: mock.auth,
    http: mock.http,
    ws: mock.ws,
    storage: mock.storage,
    file: mock.file,
    window: options.windowPort ?? mock.window,
    mockControls: mock.controls
  }
}

export function assembleNativePlatformContainer(options: {
  runtime: PlatformContext
  windowPort?: WindowPort
}): PlatformContainer {
  const sessionEpoch = new SessionEpochController()
  const windowPort = options.windowPort ?? createTauriWindowPort(options.runtime)
  const endpoints = resolveV2Endpoints({ runtimePlatform: options.runtime.runtimePlatform })

  const http = createTauriHttpPort({
    apiBaseUrl: endpoints.apiBaseUrl,
    sessionEpoch
  })
  const storage = createTauriStoragePort({ sessionEpoch })
  let authRef: AuthPort | null = null
  const ws = createTauriWsPort({
    wsUrl: endpoints.wsUrl,
    http,
    sessionEpoch,
    onSessionRevoked: () => {
      void authRef?.logout('kicked')
    }
  })
  const auth = createTauriAuthPort({
    deploymentKey: endpoints.deploymentKey,
    apiBaseUrl: endpoints.apiBaseUrl,
    runtime: options.runtime,
    sessionEpoch,
    http,
    ws,
    window: windowPort
  })
  authRef = auth
  const file = createTauriFilePort({
    apiBaseUrl: endpoints.apiBaseUrl,
    runtime: options.runtime,
    sessionEpoch,
    storage
  })

  return {
    mode: 'real',
    runtime: options.runtime,
    sessionEpoch,
    auth,
    http,
    ws,
    storage,
    file,
    window: windowPort
  }
}
