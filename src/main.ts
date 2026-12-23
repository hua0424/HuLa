import '@unocss/reset/eric-meyer.css'
import 'uno.css'
import { createApp } from 'vue'
import App from '@/App.vue'
import { loadRuntimeConfig } from '@/config/runtimeConfig'
import router from '@/router'
import { pinia } from '@/stores'

void loadRuntimeConfig()

const app = createApp(App)
app.use(router).use(pinia).mount('#app')
