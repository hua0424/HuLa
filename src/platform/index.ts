import { resolveV2Endpoints } from '@/config/deployment'
import type { AuthPort, FilePort, HttpPort, StoragePort, WindowPort, WsPort } from '@/platform/contracts'
import type { MockPlatformControls, MockPlatformOptions } from '@/platform/mock/mockPlatform'
import { assembleMockPlatformContainer, assembleNativePlatformContainer } from '@/platform/nativeAssembly'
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
    return assembleMockPlatformContainer({
      runtime,
      mockOptions: options.mockOptions,
      windowPort: options.windowPort
    })
  }

  if (runtime.isNative) {
    return assembleNativePlatformContainer({
      runtime,
      windowPort: options.windowPort
    })
  }

  const sessionEpoch = new SessionEpochController()
  const windowPort = options.windowPort ?? createWebWindowPort()
  const endpoints = resolveV2Endpoints({ runtimePlatform: runtime.runtimePlatform })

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
