export const V2_DIAGNOSTICS_ROUTE_PATH = '/v2/diagnostics'

/**
 * V2 诊断页与诊断窗体动作的唯一构建门控：
 * - 默认严格关闭（普通生产构建返回 false），保留生产登录门禁且不注册诊断路由；
 * - 仅在约定测试/冒烟构建中显式开启 `VITE_ENABLE_V2_DIAGNOSTICS=true` 时生效。
 */
export function isV2DiagnosticsEnabled(envOverride?: Record<string, unknown>): boolean {
  const env = envOverride ?? ((import.meta.env ?? {}) as Record<string, unknown>)
  return env.VITE_ENABLE_V2_DIAGNOSTICS === 'true'
}

export function isV2DiagnosticsRouteAllowed(path: string, envOverride?: Record<string, unknown>): boolean {
  return path === V2_DIAGNOSTICS_ROUTE_PATH && isV2DiagnosticsEnabled(envOverride)
}
