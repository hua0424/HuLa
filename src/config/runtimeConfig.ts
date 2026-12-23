import { readonly, ref } from 'vue'

const showMessageSeqState = ref(false)

export const showMessageSeq = readonly(showMessageSeqState)

export async function loadRuntimeConfig(): Promise<boolean> {
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}config.json`, { cache: 'no-store' })
    if (!res.ok) {
      showMessageSeqState.value = false
      return false
    }
    const data = (await res.json()) as { debug?: { showMessageSeq?: unknown } } | null
    const enabled = data?.debug?.showMessageSeq === true
    showMessageSeqState.value = enabled
    return enabled
  } catch {
    showMessageSeqState.value = false
    return false
  }
}
