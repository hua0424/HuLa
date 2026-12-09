import type { AuthPort, FilePort, HttpPort, StoragePort, WindowPort, WsPort } from '@/v2/platform/contracts'
import {
  createMockPlatform,
  type MockPlatformControls,
  type MockPlatformOptions
} from '@/v2/platform/mock/mockPlatform'
import {
  createPlatformContext,
  getPlatformContext,
  type PlatformContext,
  type RuntimePlatform
} from '@/v2/platform/runtime'
import { SessionEpochController } from '@/v2/platform/sessionEpoch'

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

function createUnimplementedPort<T extends object>(portName: string, runtimePlatform: RuntimePlatform): T {
  const stepHint = runtimePlatform === 'web' ? 'Step D (H5 Web ports)' : 'Step C (Tauri native ports)'
  return new Proxy({} as T, {
    get(_target, prop) {
      if (typeof prop === 'symbol' || prop === 'then') {
        return undefined
      }
      return () => {
        throw new Error(
          `[v2/platform] ${portName}.${String(prop)} is not wired yet for ${runtimePlatform}; pending ${stepHint}. Set VITE_V2_PLATFORM_MODE=mock to use in-memory ports.`
        )
      }
    }
  })
}

function createNoopWindowPort(): WindowPort {
  return {
    async openHomeAndCloseLogin(): Promise<void> {},
    async openLoginAndCloseHome(): Promise<void> {}
  }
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
  return {
    mode: 'real',
    runtime,
    sessionEpoch,
    auth: createUnimplementedPort<AuthPort>('AuthPort', runtime.runtimePlatform),
    http: createUnimplementedPort<HttpPort>('HttpPort', runtime.runtimePlatform),
    ws: createUnimplementedPort<WsPort>('WsPort', runtime.runtimePlatform),
    storage: createUnimplementedPort<StoragePort>('StoragePort', runtime.runtimePlatform),
    file: createUnimplementedPort<FilePort>('FilePort', runtime.runtimePlatform),
    window: options.windowPort ?? createNoopWindowPort()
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
