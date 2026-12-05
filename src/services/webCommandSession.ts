import { onScopeDispose, shallowRef, watch } from 'vue'
import { ImUrlEnum } from '@/enums'
import type { SessionIdentity } from '@/services/sessionBinding'
import { webCommandAuth, webCommandSaltKey as saltKey } from '@/services/webCommandAuth'
import { handleWebSessionExpired } from '@/utils/sessionExpired'
import { webImRequest, type WebImRequestOrigin } from '@/utils/webImRequest'

export { isCurrentWebCommandAuth, resumeWebCommandSession, suspendWebCommandSession } from '@/services/webCommandAuth'

function backendKey() {
  try {
    const base = import.meta.env.VITE_WEB_API_URL
    if (!base) return ''
    const url = new URL(base, document.baseURI)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return ''
    return JSON.stringify([url.href, import.meta.env.VITE_WEB_COMMAND_BACKEND_KEY || ''])
  } catch {
    return ''
  }
}

async function sessionKey(backend: string, token: string) {
  try {
    let salt = sessionStorage.getItem(saltKey)
    if (!salt) {
      salt = crypto.randomUUID()
      sessionStorage.setItem(saltKey, salt)
    }
    const input = new TextEncoder().encode(JSON.stringify([saltKey, salt, backend, token]))
    const digest = await crypto.subtle.digest('SHA-256', input)
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
  } catch {
    return undefined
  }
}

type Verified = { binding: SessionIdentity; origin: WebImRequestOrigin; persistent: boolean }

/** Web composer only. Neither Pinia's cached profile nor an online event proves identity. */
export function useWebCommandSession(credentials: () => { uid?: string | number; token?: string } | undefined) {
  const verified = shallowRef<Verified>()
  let pending: Promise<Verified | undefined> | undefined
  let generation = 0
  const token = () => credentials()?.token
  const uid = () => String(credentials()?.uid ?? '')
  function invalidate() {
    generation++
    pending = undefined
    verified.value = undefined
  }
  watch([token, uid, webCommandAuth], invalidate, { flush: 'sync' })
  onScopeDispose(invalidate)

  function ensure() {
    if (verified.value?.origin.isCurrent()) return Promise.resolve(verified.value)
    if (pending) return pending
    const bearer = token()
    const caller = uid()
    const backend = backendKey()
    if (webCommandAuth().suspended || !bearer || !caller || !backend) return Promise.resolve(undefined)
    const start = generation
    const origin: WebImRequestOrigin = {
      token: bearer,
      isCurrent: () => generation === start && token() === bearer && uid() === caller && backendKey() === backend,
      onExpired: () => {
        void handleWebSessionExpired(origin.isCurrent)
      }
    }
    pending = (async () => {
      try {
        const profile = await webImRequest<{ uid?: string | number }>(
          ImUrlEnum.GET_USER_INFO_DETAIL,
          undefined,
          undefined,
          origin
        )
        if (!origin.isCurrent() || String(profile?.uid ?? '') !== caller) return
        const key = await sessionKey(backend, bearer)
        if (!origin.isCurrent()) return
        const result: Verified = {
          binding: { backendKey: `web:${key ?? crypto.randomUUID()}`, uid: caller, sessionEpoch: 0 },
          origin,
          persistent: !!key
        }
        verified.value = result
        return result
      } catch {
        // Offline or unproven identity: wait for next connection / user action, not a saved UID.
        return undefined
      } finally {
        if (generation === start) pending = undefined
      }
    })()
    return pending
  }

  return { verified, ensure }
}
