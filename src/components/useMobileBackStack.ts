import {
  type EffectScope,
  getCurrentInstance,
  getCurrentScope,
  type InjectionKey,
  inject,
  onBeforeUnmount,
  onScopeDispose,
  provide,
  ref,
  type WatchSource,
  watch
} from 'vue'

export interface MobileBackHistoryAdapter {
  getState: () => unknown
  getHref: () => string
  pushState: (state: unknown, url: string) => void
  go: (delta: number) => void
  onPopState: (listener: (event?: { state?: unknown }) => void) => () => void
}

export interface MobileBackStackHandle {
  readonly sessionId: string
  reset: () => void
  dispose: () => void
}

interface MobileBackEntry {
  id: number
  onBack: () => boolean | void
}

interface MobileBackStackController {
  readonly sessionId: string
  nextEntryId: () => number
  addEntry: (entry: MobileBackEntry) => void
  removeEntry: (id: number) => void
  dispose: () => void
}

const BACK_SESSION_KEY = '__v2BackSession'
const BACK_DEPTH_KEY = '__v2BackDepth'
const MOBILE_BACK_STACK_KEY: InjectionKey<MobileBackStackController> = Symbol('v2-mobile-back-stack')

const controllerByInstance = new WeakMap<object, MobileBackStackController>()
const controllerByScope = new WeakMap<EffectScope, MobileBackStackController>()

let sessionSeq = 0

function createBrowserHistoryAdapter(): MobileBackHistoryAdapter {
  return {
    getState: () => (typeof window !== 'undefined' ? window.history.state : null),
    getHref: () => (typeof window !== 'undefined' ? window.location.href : ''),
    pushState: (state, url) => {
      if (typeof window !== 'undefined') {
        window.history.pushState(state, '', url)
      }
    },
    go: (delta) => {
      if (typeof window !== 'undefined') {
        window.history.go(delta)
      }
    },
    onPopState: (listener) => {
      if (typeof window === 'undefined') return () => {}
      window.addEventListener('popstate', listener)
      return () => {
        window.removeEventListener('popstate', listener)
      }
    }
  }
}

function readHistoryStateRecord(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>
  }
  return {}
}

function readValidDepth(raw: unknown): number {
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 ? raw : 0
}

export function provideMobileBackStack(
  adapter: MobileBackHistoryAdapter = createBrowserHistoryAdapter()
): MobileBackStackHandle {
  const sessionId = `v2b_${Date.now().toString(36)}_${++sessionSeq}`
  const stack: MobileBackEntry[] = []
  const reconcileTick = ref(0)

  let entrySeq = 0
  let pushedDepth = 0
  let pendingProgrammaticDepth: number | null = null
  let disposed = false
  let unsubPopState: (() => void) | null = null

  const pushToDepth = (targetDepth: number) => {
    while (pushedDepth < targetDepth) {
      pushedDepth += 1
      const nextState = {
        ...readHistoryStateRecord(adapter.getState()),
        [BACK_SESSION_KEY]: sessionId,
        [BACK_DEPTH_KEY]: pushedDepth
      }
      adapter.pushState(nextState, adapter.getHref())
    }
  }

  const reconcile = () => {
    if (disposed || pendingProgrammaticDepth !== null) return
    const desiredDepth = stack.length
    if (desiredDepth > pushedDepth) {
      pushToDepth(desiredDepth)
    } else if (desiredDepth < pushedDepth) {
      const delta = desiredDepth - pushedDepth
      pushedDepth = desiredDepth
      pendingProgrammaticDepth = desiredDepth
      adapter.go(delta)
    }
  }

  const scheduleReconcile = () => {
    if (disposed) return
    reconcileTick.value += 1
  }

  const handlePopState = (event?: { state?: unknown }) => {
    if (disposed) return
    const rawState = event && 'state' in event && event.state !== undefined ? event.state : adapter.getState()
    const rec = readHistoryStateRecord(rawState)
    const hasOwnSession = rec[BACK_SESSION_KEY] === sessionId
    const poppedDepth = hasOwnSession ? readValidDepth(rec[BACK_DEPTH_KEY]) : 0

    if (pendingProgrammaticDepth !== null) {
      if (poppedDepth === pendingProgrammaticDepth) {
        pendingProgrammaticDepth = null
        pushedDepth = poppedDepth
        if (stack.length !== pushedDepth) {
          reconcile()
        }
        return
      }
      if (poppedDepth > pendingProgrammaticDepth) {
        return
      }
      pendingProgrammaticDepth = null
    }

    if (hasOwnSession && poppedDepth > stack.length) {
      const delta = stack.length - poppedDepth
      pushedDepth = stack.length
      pendingProgrammaticDepth = stack.length
      adapter.go(delta)
      return
    }

    if (poppedDepth < pushedDepth) {
      pushedDepth = poppedDepth
      while (stack.length > poppedDepth) {
        const top = stack[stack.length - 1]
        if (!top) break
        const result = top.onBack()
        if (result === false) {
          pushToDepth(stack.length)
          return
        }
        const idx = stack.indexOf(top)
        if (idx !== -1) {
          stack.splice(idx, 1)
        }
      }
      if (stack.length !== pushedDepth) {
        scheduleReconcile()
      }
      return
    }

    pushedDepth = Math.min(poppedDepth, stack.length)
  }

  const reset = () => {
    stack.length = 0
    pushedDepth = 0
    pendingProgrammaticDepth = null
  }

  const dispose = () => {
    if (disposed) return
    disposed = true
    unsubPopState?.()
    unsubPopState = null
    reset()
  }

  const controller: MobileBackStackController = {
    sessionId,
    nextEntryId: () => ++entrySeq,
    addEntry: (entry) => {
      if (disposed) return
      if (stack.some((item) => item.id === entry.id)) return
      stack.push(entry)
      scheduleReconcile()
    },
    removeEntry: (id) => {
      if (disposed) return
      const idx = stack.findIndex((item) => item.id === id)
      if (idx === -1) return
      stack.splice(idx, 1)
      scheduleReconcile()
    },
    dispose
  }

  watch(reconcileTick, reconcile, { flush: 'post' })
  unsubPopState = adapter.onPopState(handlePopState)

  const instance = getCurrentInstance()
  if (instance) {
    controllerByInstance.set(instance, controller)
    provide(MOBILE_BACK_STACK_KEY, controller)
    onBeforeUnmount(dispose)
  }
  const scope = getCurrentScope()
  if (scope) {
    controllerByScope.set(scope, controller)
    onScopeDispose(dispose)
  }

  return {
    sessionId,
    reset,
    dispose
  }
}

function resolveController(): MobileBackStackController | null {
  const instance = getCurrentInstance()
  if (instance) {
    return controllerByInstance.get(instance) ?? inject(MOBILE_BACK_STACK_KEY, null)
  }
  const scope = getCurrentScope()
  return scope ? (controllerByScope.get(scope) ?? null) : null
}

export function useMobileBackEntry(isOpen: WatchSource<boolean>, onBack: () => boolean | void): void {
  const controller = resolveController()
  if (!controller) return

  const entryId = controller.nextEntryId()
  const entry: MobileBackEntry = { id: entryId, onBack }

  watch(
    isOpen,
    (open) => {
      if (open) {
        controller.addEntry(entry)
      } else {
        controller.removeEntry(entryId)
      }
    },
    { immediate: true, flush: 'sync' }
  )

  onScopeDispose(() => {
    controller.removeEntry(entryId)
  })
}
