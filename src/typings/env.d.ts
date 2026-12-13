/// <reference types="vite/client" />
interface ImportMetaEnv {
  readonly VITE_V2_API_BASE_URL?: string
  readonly VITE_V2_WS_URL?: string
  readonly VITE_V2_PLATFORM_MODE?: string
  readonly VITE_ENABLE_V2_DIAGNOSTICS?: string
  readonly VITE_WEB_API_URL?: string
  readonly VITE_WEB_WS_URL?: string
  readonly VITE_APP_NAME?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

declare module '*.vue' {
  import { defineComponent } from 'vue'
  const component: ReturnType<typeof defineComponent>
  export default component
}
