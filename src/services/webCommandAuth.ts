import { shallowRef } from 'vue'

export const webCommandSaltKey = 'agent-command-recovery-salt'
const auth = shallowRef({ epoch: 0, suspended: false })
export const webCommandAuth = () => auth.value
export const captureActiveWebCommandAuth = () => (auth.value.suspended ? undefined : auth.value.epoch)
export const isCurrentWebCommandAuth = (epoch: number) => auth.value.epoch === epoch

/** A login/logout transition invalidates pending work before the first await. */
export function suspendWebCommandSession() {
  const epoch = auth.value.epoch + 1
  auth.value = { epoch, suspended: true }
  try {
    sessionStorage.removeItem(webCommandSaltKey)
  } catch {
    // Storage is optional; in-memory commands still require an authenticated profile.
  }
  return epoch
}

export function resumeWebCommandSession(epoch: number) {
  if (isCurrentWebCommandAuth(epoch)) auth.value = { epoch, suspended: false }
}
