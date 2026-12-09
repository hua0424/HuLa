/**
 * V2 Pinia Store 统一选项约束：
 * 现有 src/stores/index.ts 为兼容未退役的 v1 store 保留了
 * `createPersistedState({ auto: true })`，因此所有 V2 store 必须显式声明
 * `{ persist: false }`，防止账号状态写入无隔离前缀的全局 localStorage 导致串号。
 */
export const V2_STORE_OPTIONS = Object.freeze({
  persist: false as const
})

export function createV2StoreOptions<T extends Record<string, unknown> = Record<string, never>>(
  extraOptions?: Omit<T, 'persist' | 'share'>
): Omit<T, 'persist' | 'share'> & { readonly persist: false } {
  const safeExtra = extraOptions ? { ...extraOptions } : ({} as Omit<T, 'persist' | 'share'>)
  delete (safeExtra as Record<string, unknown>).share
  return {
    ...safeExtra,
    persist: false as const
  }
}
