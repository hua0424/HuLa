import { defineStore } from 'pinia'
import { ref } from 'vue'
import { createV2StoreOptions } from '@/core/storeOptions'

export const useExampleStore = defineStore(
  'example',
  () => {
    const items = ref<string[]>([])

    const addItem = (value: string) => {
      items.value.push(value)
    }

    return { items, addItem }
  },
  createV2StoreOptions()
)
