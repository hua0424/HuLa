import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildAccountScopeSegment,
  computeDeploymentHash,
  DEFAULT_NATIVE_V2_API_BASE_URL,
  encodeSafeAccountKey,
  normalizeDeploymentKey,
  resolveV2ApiUrl,
  resolveV2Endpoints
} from '@/config/deployment'

describe('v2/config/deployment', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })
  describe('normalizeDeploymentKey', () => {
    it('normalizes scheme, host, default port, and trailing slash consistently with Rust', () => {
      expect(normalizeDeploymentKey('HTTP://EXAMPLE.COM:80/api/v2/')).toBe('http://example.com/api/v2')
      expect(normalizeDeploymentKey('HTTPS://Chat.Example.COM:443///')).toBe('https://chat.example.com')
      expect(normalizeDeploymentKey('http://192.168.8.83:8088/api/v2/')).toBe('http://192.168.8.83:8088/api/v2')
      expect(normalizeDeploymentKey('http://example.com/api')).not.toBe(
        normalizeDeploymentKey('http://example.com/api/v2')
      )
    })

    it('rejects userinfo, query, fragment, empty string, and non-http protocols', () => {
      expect(() => normalizeDeploymentKey('')).toThrow()
      expect(() => normalizeDeploymentKey('   ')).toThrow()
      expect(() => normalizeDeploymentKey('http://user:pass@example.com/api/v2')).toThrow()
      expect(() => normalizeDeploymentKey('http://user@example.com/api/v2')).toThrow()
      expect(() => normalizeDeploymentKey('http://example.com/api/v2?foo=1')).toThrow()
      expect(() => normalizeDeploymentKey('http://example.com/api/v2?')).toThrow()
      expect(() => normalizeDeploymentKey('http://example.com/api/v2#sec')).toThrow()
      expect(() => normalizeDeploymentKey('http://example.com/api/v2#')).toThrow()
      expect(() => normalizeDeploymentKey('file:///tmp/db')).toThrow()
      expect(() => normalizeDeploymentKey('ws://example.com/ws/chat')).toThrow()
    })
  })

  describe('encodeSafeAccountKey', () => {
    it('adds case-sensitive hash suffix to safe IDs and hashes special/traversal/overlong IDs safely', () => {
      const aliceLower = encodeSafeAccountKey('alice')
      const aliceUpper = encodeSafeAccountKey('Alice')
      expect(aliceLower).not.toBe(aliceUpper)
      expect(aliceLower).toMatch(/^alice_[0-9a-f]{12}$/)
      expect(aliceUpper).toMatch(/^alice_[0-9a-f]{12}$/)

      expect(encodeSafeAccountKey('usr_alice-01')).toMatch(/^usr_alice-01_[0-9a-f]{12}$/)
      expect(encodeSafeAccountKey('10001')).toMatch(/^10001_[0-9a-f]{12}$/)

      const traversal = encodeSafeAccountKey('../../../etc/passwd')
      expect(traversal).toMatch(/^_h_[0-9a-f]{24}$/)
      expect(traversal).not.toContain('..')
      expect(traversal).not.toContain('/')

      const winTraversal = encodeSafeAccountKey('..\\..\\system32')
      expect(winTraversal).toMatch(/^_h_[0-9a-f]{24}$/)
      expect(winTraversal).not.toContain('\\')

      const email = encodeSafeAccountKey('alice+v2@example.com')
      expect(email).toMatch(/^_h_[0-9a-f]{24}$/)

      const overlong = encodeSafeAccountKey('a'.repeat(128))
      expect(overlong).toMatch(/^_h_[0-9a-f]{24}$/)
      expect(overlong.length).toBeLessThanOrEqual(64)

      // 防止人工构造 _h_ 前缀与哈希分支碰撞
      const prefixed = encodeSafeAccountKey('_h_deadbeef')
      expect(prefixed).toMatch(/^_h_[0-9a-f]{24}$/)
      expect(prefixed).not.toBe('_h_deadbeef')

      expect(() => encodeSafeAccountKey('')).toThrow()
      expect(() => encodeSafeAccountKey('   ')).toThrow()
    })

    it('produces distinct scope segments for different deployments or accounts', () => {
      const a1 = buildAccountScopeSegment('http://a.example.com:8088/api/v2', 'usr_alice')
      const a2 = buildAccountScopeSegment('http://b.example.com:8088/api/v2', 'usr_alice')
      const b1 = buildAccountScopeSegment('http://a.example.com:8088/api/v2', 'usr_bob')
      expect(a1).not.toBe(a2)
      expect(a1).not.toBe(b1)
      expect(computeDeploymentHash('HTTP://A.EXAMPLE.COM:8088/api/v2/')).toBe(
        computeDeploymentHash('http://a.example.com:8088/api/v2')
      )
    })
  })

  describe('resolveV2Endpoints & resolveV2ApiUrl', () => {
    it('resolves root-relative /api/v2 and dynamic ws(s) /ws/chat for H5 even under subpaths', () => {
      const httpSubpath = resolveV2Endpoints({
        runtimePlatform: 'web',
        location: { origin: 'http://192.168.8.83:8088', protocol: 'http:', host: '192.168.8.83:8088' }
      })
      expect(httpSubpath.apiBaseUrl).toBe('/api/v2')
      expect(httpSubpath.wsUrl).toBe('ws://192.168.8.83:8088/ws/chat')
      expect(httpSubpath.deploymentKey).toBe('http://192.168.8.83:8088/api/v2')

      const httpsHost = resolveV2Endpoints({
        runtimePlatform: 'web',
        location: { origin: 'https://chat.example.com', protocol: 'https:', host: 'chat.example.com' }
      })
      expect(httpsHost.apiBaseUrl).toBe('/api/v2')
      expect(httpsHost.wsUrl).toBe('wss://chat.example.com/ws/chat')
      expect(httpsHost.deploymentKey).toBe('https://chat.example.com/api/v2')
    })

    it('defaults native platforms to http://huahome.top:18760/api/v2 and derived ws://huahome.top:18760/ws/chat', () => {
      expect(DEFAULT_NATIVE_V2_API_BASE_URL).toBe('http://huahome.top:18760/api/v2')

      for (const runtimePlatform of ['tauri-windows', 'tauri-android'] as const) {
        const endpoints = resolveV2Endpoints({ runtimePlatform })
        expect(endpoints.deploymentKey).toBe('http://huahome.top:18760/api/v2')
        expect(endpoints.apiBaseUrl).toBe('http://huahome.top:18760/api/v2')
        expect(endpoints.wsUrl).toBe('ws://huahome.top:18760/ws/chat')
        expect(endpoints.deploymentHash).toBe(computeDeploymentHash('http://huahome.top:18760/api/v2'))
      }
    })

    it('resolves native HTTP and WS endpoints cleanly', () => {
      const native = resolveV2Endpoints({
        runtimePlatform: 'tauri-windows',
        apiBaseUrl: 'https://im.example.com:443/api/v2/'
      })
      expect(native.deploymentKey).toBe('https://im.example.com/api/v2')
      expect(native.apiBaseUrl).toBe('https://im.example.com/api/v2')
      expect(native.wsUrl).toBe('wss://im.example.com/ws/chat')
    })

    it('joins API base URL and request paths without duplicating /api/v2', () => {
      expect(resolveV2ApiUrl('/api/v2', '/api/v2/rooms')).toBe('/api/v2/rooms')
      expect(resolveV2ApiUrl('/api/v2', '/rooms')).toBe('/api/v2/rooms')
      expect(resolveV2ApiUrl('http://localhost:8088/api/v2', '/api/v2/auth/login')).toBe(
        'http://localhost:8088/api/v2/auth/login'
      )
    })

    it('supports Windows 15400 build-time env overrides with isolated deploymentHash', () => {
      vi.stubEnv('VITE_V2_API_BASE_URL', 'http://127.0.0.1:15400/api/v2')
      vi.stubEnv('VITE_V2_WS_URL', 'ws://127.0.0.1:15400/ws/chat')

      const win15400 = resolveV2Endpoints({ runtimePlatform: 'tauri-windows' })
      expect(win15400.apiBaseUrl).toBe('http://127.0.0.1:15400/api/v2')
      expect(win15400.wsUrl).toBe('ws://127.0.0.1:15400/ws/chat')
      expect(win15400.deploymentKey).toBe('http://127.0.0.1:15400/api/v2')
      expect(win15400.deploymentHash).toBe(computeDeploymentHash('http://127.0.0.1:15400/api/v2'))
      expect(win15400.deploymentHash).not.toBe(computeDeploymentHash(DEFAULT_NATIVE_V2_API_BASE_URL))
      expect(buildAccountScopeSegment(win15400.deploymentKey, 'usr_alice')).not.toBe(
        buildAccountScopeSegment(DEFAULT_NATIVE_V2_API_BASE_URL, 'usr_alice')
      )
    })

    it('resolves H5 same-origin on http://127.0.0.1:15400 to root-relative /api/v2 and ws://127.0.0.1:15400/ws/chat', () => {
      vi.stubEnv('VITE_V2_API_BASE_URL', '')
      vi.stubEnv('VITE_V2_WS_URL', '')

      const h5SameOrigin = resolveV2Endpoints({
        runtimePlatform: 'web',
        location: { origin: 'http://127.0.0.1:15400', protocol: 'http:', host: '127.0.0.1:15400' }
      })
      expect(h5SameOrigin.apiBaseUrl).toBe('/api/v2')
      expect(h5SameOrigin.wsUrl).toBe('ws://127.0.0.1:15400/ws/chat')
      expect(h5SameOrigin.deploymentKey).toBe('http://127.0.0.1:15400/api/v2')
      expect(h5SameOrigin.deploymentHash).toBe(computeDeploymentHash('http://127.0.0.1:15400/api/v2'))
      expect(resolveV2ApiUrl(h5SameOrigin.apiBaseUrl, '/api/v2/auth/session')).toBe('/api/v2/auth/session')
    })

    it('supports locked ci15400 build-time env overrides (192.168.8.83:15400) for Windows and same-origin for H5', () => {
      vi.stubEnv('VITE_V2_API_BASE_URL', 'http://192.168.8.83:15400/api/v2')
      vi.stubEnv('VITE_V2_WS_URL', 'ws://192.168.8.83:15400/ws/chat')

      const winCi15400 = resolveV2Endpoints({ runtimePlatform: 'tauri-windows' })
      expect(winCi15400.apiBaseUrl).toBe('http://192.168.8.83:15400/api/v2')
      expect(winCi15400.wsUrl).toBe('ws://192.168.8.83:15400/ws/chat')
      expect(winCi15400.deploymentKey).toBe('http://192.168.8.83:15400/api/v2')
      expect(winCi15400.deploymentHash).toBe(computeDeploymentHash('http://192.168.8.83:15400/api/v2'))
      expect(winCi15400.deploymentHash).not.toBe(computeDeploymentHash(DEFAULT_NATIVE_V2_API_BASE_URL))
      expect(winCi15400.deploymentHash).not.toBe(computeDeploymentHash('http://127.0.0.1:15400/api/v2'))

      vi.stubEnv('VITE_V2_API_BASE_URL', '')
      vi.stubEnv('VITE_V2_WS_URL', '')

      const h5Ci15400 = resolveV2Endpoints({
        runtimePlatform: 'web',
        location: { origin: 'http://192.168.8.83:15400', protocol: 'http:', host: '192.168.8.83:15400' }
      })
      expect(h5Ci15400.apiBaseUrl).toBe('/api/v2')
      expect(h5Ci15400.wsUrl).toBe('ws://192.168.8.83:15400/ws/chat')
      expect(h5Ci15400.deploymentKey).toBe('http://192.168.8.83:15400/api/v2')
      expect(h5Ci15400.deploymentHash).toBe(winCi15400.deploymentHash)
    })
  })
})
