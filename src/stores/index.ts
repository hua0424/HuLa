import { createPersistedState } from 'pinia-plugin-persistedstate'

export const pinia = createPinia()
// 保留默认持久化仅供暂未退役的 v1 store 过渡；所有 src/v2/ store 必须通过 V2_STORE_OPTIONS 显式关闭 persist: false
pinia.use(
  createPersistedState({
    auto: true
  })
)
