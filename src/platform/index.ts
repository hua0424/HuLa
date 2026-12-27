import { resolveV2Endpoints } from '@/config/deployment'
import type { AuthPort, FilePort, HttpPort, StoragePort, WindowPort, WsPort } from '@/platform/contracts'
import { createMockPlatform, type MockPlatformControls, type MockPlatformOptions } from '@/platform/mock/mockPlatform'
import { createTauriAuthPort } from '@/platform/native/tauriAuthPort'
import { createTauriFilePort } from '@/platform/native/tauriFilePort'
import { createTauriHttpPort } from '@/platform/native/tauriHttpPort'
import { createTauriStoragePort } from '@/platform/native/tauriStoragePort'
import { createTauriWindowPort } from '@/platform/native/tauriWindowPort'
import { createTauriWsPort } from '@/platform/native/tauriWsPort'
import {
  createPlatformContext,
  getPlatformContext,
  type PlatformContext,
  type RuntimePlatform
} from '@/platform/runtime'
import { SessionEpochController } from '@/platform/sessionEpoch'
import { createObjectUrlRegistry } from '@/platform/web/objectUrlRegistry'
import { createWebAuthPort, type WebAuthPortHandle } from '@/platform/web/webAuthPort'
import { createWebFilePort } from '@/platform/web/webFilePort'
import { createWebHttpPort } from '@/platform/web/webHttpPort'
import { createWebStoragePort } from '@/platform/web/webStoragePort'
import { createWebWindowPort } from '@/platform/web/webWindowPort'
import { createWebWsPort } from '@/platform/web/webWsPort'

export type PlatformMode = 'real' | 'mock'

export interface PlatformContainer {
  readonly mode: PlatformMode
  readonly runtime: PlatformContext
  readonly sessionEpoch: SessionEpochController
  readonly auth: AuthPort
  readonly http: HttpPort
  readonly ws: WsPort
  readonly storage: StoragePort
  readonly file: FilePort
  readonly window: WindowPort
  readonly mockControls?: MockPlatformControls
}

export interface CreatePlatformContainerOptions {
  mode?: PlatformMode
  runtimePlatform?: RuntimePlatform
  mockOptions?: MockPlatformOptions
  windowPort?: WindowPort
}

export function resolvePlatformMode(explicitMode?: PlatformMode): PlatformMode {
  if (explicitMode === 'mock' || explicitMode === 'real') {
    return explicitMode
  }
  const envMode = (import.meta.env?.VITE_V2_PLATFORM_MODE as string | undefined)?.trim().toLowerCase()
  return envMode === 'mock' ? 'mock' : 'real'
}

export function createPlatformContainer(options: CreatePlatformContainerOptions = {}): PlatformContainer {
  const mode = resolvePlatformMode(options.mode)
  const runtime = options.runtimePlatform ? createPlatformContext(options.runtimePlatform) : getPlatformContext()

  if (mode === 'mock') {
    const mock = createMockPlatform({
      ...options.mockOptions,
      runtimePlatform: options.mockOptions?.runtimePlatform ?? runtime.runtimePlatform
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

  const sessionEpoch = new SessionEpochController()
  const windowPort = options.windowPort ?? (runtime.isNative ? createTauriWindowPort(runtime) : createWebWindowPort())
  const endpoints = resolveV2Endpoints({ runtimePlatform: runtime.runtimePlatform })

  if (runtime.isNative) {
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
      runtime,
      sessionEpoch,
      http,
      ws,
      window: windowPort
    })
    authRef = auth
    const file = createTauriFilePort({
      apiBaseUrl: endpoints.apiBaseUrl,
      runtime,
      sessionEpoch,
      storage
    })
    return {
      mode: 'real',
      runtime,
      sessionEpoch,
      auth,
      http,
      ws,
      storage,
      file,
      window: windowPort
    }
  }

  // H5 真实五端口装配
  const objectUrlRegistry = createObjectUrlRegistry({ sessionEpoch })
  const storage = createWebStoragePort({ sessionEpoch })
  let authHandle: WebAuthPortHandle | null = null

  const http = createWebHttpPort({
    apiBaseUrl: endpoints.apiBaseUrl,
    sessionEpoch,
    getSessionSnapshot: () => authHandle?.getCsrfSessionSnapshot() ?? null,
    refreshCsrfSession: (capturedEpoch, signal) =>
      authHandle?.refreshCsrfSession(capturedEpoch, signal) ?? Promise.resolve(null),
    onCsrfRecoveryMismatch: (reason, epoch) => {
      void authHandle?.handleSessionInvalidated(reason === 'mismatch' ? 'switch' : 'expired', epoch)
    }
  })

  const ws = createWebWsPort({
    http,
    sessionEpoch,
    onSessionRevoked: (_reason, epoch) => {
      void authHandle?.handleSessionInvalidated('kicked', epoch)
    }
  })

  authHandle = createWebAuthPort({
    deploymentKey: endpoints.deploymentKey,
    sessionEpoch,
    http,
    ws,
    storage,
    objectUrlRegistry
  })

  const file = createWebFilePort({
    apiBaseUrl: endpoints.apiBaseUrl,
    sessionEpoch,
    storage,
    objectUrlRegistry,
    getCsrfToken: () => authHandle?.auth.getCsrfToken() ?? null,
    getSessionSnapshot: () => authHandle?.getCsrfSessionSnapshot() ?? null,
    refreshCsrfSession: (capturedEpoch, signal) =>
      authHandle?.refreshCsrfSession(capturedEpoch, signal) ?? Promise.resolve(null),
    onCsrfRecoveryMismatch: (reason, epoch) => {
      void authHandle?.handleSessionInvalidated(reason === 'mismatch' ? 'switch' : 'expired', epoch)
    },
    onUnauthorized: (_err, epoch) => {
      void authHandle?.handleSessionInvalidated('expired', epoch)
    }
  })

  return {
    mode: 'real',
    runtime,
    sessionEpoch,
    auth: authHandle.auth,
    http,
    ws,
    storage,
    file,
    window: windowPort
  }
}

let singletonPlatform: PlatformContainer | null = null

export function getPlatform(): PlatformContainer {
  if (!singletonPlatform) {
    singletonPlatform = createPlatformContainer()
  }
  return singletonPlatform
}

export function resetPlatformForTest(): void {
  singletonPlatform = null
}
