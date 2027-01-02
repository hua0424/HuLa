<template>
  <div
    v-if="open"
    ref="menuRef"
    class="fixed z-40 min-w-184px max-w-236px rounded-10px bg-v2-canvas border border-solid border-v2-border shadow-[0_12px_32px_rgba(15,23,42,0.14)] p-4px flex flex-col gap-2px select-none box-border"
    :style="{ left: `${posX}px`, top: `${posY}px` }"
    role="menu"
    :aria-label="ariaLabel"
    :data-testid="menuTestId"
    @click.stop
    @keydown="handleMenuKeydown">
    <!-- 可选只读身份摘要头 -->
    <div
      v-if="header"
      class="px-8px py-6px mb-2px border-b border-solid border-v2-border/80 flex flex-col gap-2px"
      data-testid="v2-context-menu-header">
      <div class="flex items-center gap-5px min-w-0">
        <span class="text-12px font-600 text-v2-ink truncate">{{ header.title }}</span>
        <span
          v-if="header.badge"
          class="px-4px py-1px rounded-4px bg-v2-active text-v2-ai-ink font-v2-mono text-9px font-600 leading-none shrink-0">
          {{ header.badge }}
        </span>
      </div>
      <div v-if="header.subtitle" class="text-11px text-v2-muted truncate">{{ header.subtitle }}</div>
      <code v-if="header.code" class="font-v2-mono text-10px text-v2-muted truncate">{{ header.code }}</code>
      <div v-if="header.extra" class="text-10px text-v2-warn leading-snug break-words">{{ header.extra }}</div>
    </div>

    <template v-for="(section, sIdx) in nonEmptySections" :key="section.id">
      <div v-if="sIdx > 0" class="my-2px h-1px bg-v2-border/80" role="separator" />
      <div
        v-for="item in section.items"
        :key="item.id"
        class="relative"
        @mouseenter="handleItemMouseEnter(item)"
        @mouseleave="handleItemMouseLeave(item)">
        <button
          :ref="(el) => setItemRef(item.id, el as HTMLButtonElement | null)"
          type="button"
          role="menuitem"
          :aria-haspopup="item.children && item.children.length > 0 ? 'menu' : undefined"
          :aria-expanded="item.children && item.children.length > 0 ? openSubmenuId === item.id : undefined"
          :disabled="item.disabled"
          class="w-full text-left flex items-center justify-between gap-8px px-10px py-7px rounded-6px border-0 bg-transparent text-12px cursor-pointer transition-colors disabled:opacity-45 disabled:cursor-not-allowed outline-none focus-visible:ring-2 focus-visible:ring-v2-accent/40"
          :class="
            item.danger
              ? 'text-v2-danger hover:bg-#fef2f2 focus-visible:bg-#fef2f2'
              : 'text-v2-ink hover:bg-v2-sidebar focus-visible:bg-v2-sidebar'
          "
          :data-testid="item.testId"
          @click="handleItemClick(item)">
          <span class="truncate">{{ item.label }}</span>
          <ChevronRight v-if="item.children && item.children.length > 0" :size="13" class="text-v2-muted shrink-0" />
        </button>

        <!-- 二级子菜单（自动根据右侧视口空间向左翻转） -->
        <div
          v-if="item.children && item.children.length > 0 && openSubmenuId === item.id"
          class="absolute top-0 z-40 min-w-128px rounded-10px bg-v2-canvas border border-solid border-v2-border shadow-[0_12px_32px_rgba(15,23,42,0.14)] p-4px flex flex-col gap-2px"
          :class="flipSubmenuLeft ? 'right-full mr-4px' : 'left-full ml-4px'"
          role="menu"
          :data-testid="item.submenuTestId || `${item.testId || item.id}-submenu`"
          @click.stop>
          <button
            v-for="sub in item.children"
            :key="sub.id"
            :ref="(el) => setSubItemRef(item.id, sub.id, el as HTMLButtonElement | null)"
            type="button"
            role="menuitem"
            :disabled="sub.disabled"
            class="w-full text-left px-10px py-6px rounded-6px border-0 bg-transparent text-12px text-v2-ink hover:bg-v2-sidebar focus-visible:bg-v2-sidebar cursor-pointer transition-colors outline-none disabled:opacity-45"
            :data-testid="sub.testId"
            @click="selectSubItem(item.id, sub.id)">
            {{ sub.label }}
          </button>
        </div>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { ChevronRight } from 'lucide-vue-next'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

export interface V2ContextMenuSubItem {
  id: string
  label: string
  testId?: string
  disabled?: boolean
}

export interface V2ContextMenuItem {
  id: string
  label: string
  testId?: string
  submenuTestId?: string
  danger?: boolean
  disabled?: boolean
  children?: V2ContextMenuSubItem[]
}

export interface V2ContextMenuSection {
  id: string
  items: V2ContextMenuItem[]
}

export interface V2ContextMenuHeader {
  title: string
  subtitle?: string | null
  code?: string | null
  badge?: string | null
  extra?: string | null
}

const props = withDefaults(
  defineProps<{
    open: boolean
    x: number
    y: number
    header?: V2ContextMenuHeader | null
    sections: V2ContextMenuSection[]
    menuTestId?: string
    ariaLabel?: string
    returnFocusEl?: HTMLElement | null
  }>(),
  {
    header: null,
    menuTestId: 'v2-context-menu',
    ariaLabel: '上下文菜单',
    returnFocusEl: null
  }
)

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'select', itemId: string, subItemId?: string): void
}>()

const menuRef = ref<HTMLElement | null>(null)
const posX = ref(props.x)
const posY = ref(props.y)
const flipSubmenuLeft = ref(false)
const openSubmenuId = ref<string | null>(null)
const itemElMap = new Map<string, HTMLButtonElement>()
const subItemElMap = new Map<string, HTMLButtonElement>()

const nonEmptySections = computed(() => props.sections.filter((sec) => sec.items.length > 0))
const flatItems = computed(() => nonEmptySections.value.flatMap((sec) => sec.items))

const setItemRef = (id: string, el: HTMLButtonElement | null) => {
  if (el) {
    itemElMap.set(id, el)
  } else {
    itemElMap.delete(id)
  }
}

const makeSubItemKey = (parentId: string, subId: string) => `${parentId}::${subId}`

const setSubItemRef = (parentId: string, subId: string, el: HTMLButtonElement | null) => {
  const key = makeSubItemKey(parentId, subId)
  if (el) {
    subItemElMap.set(key, el)
  } else {
    subItemElMap.delete(key)
  }
}

const clampPosition = () => {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800
  const rect = menuRef.value?.getBoundingClientRect()
  const menuW = rect && rect.width > 0 ? rect.width : 204
  const menuH = rect && rect.height > 0 ? rect.height : 240
  const nextX = Math.max(8, Math.min(props.x, vw - menuW - 8))
  const nextY = Math.max(8, Math.min(props.y, vh - menuH - 8))
  posX.value = nextX
  posY.value = nextY
  flipSubmenuLeft.value = nextX + menuW + 148 + 8 > vw
}

const closeWithFocusReturn = (restoreFocus = false) => {
  const focusTarget = restoreFocus ? props.returnFocusEl : null
  openSubmenuId.value = null
  emit('close')
  if (focusTarget) {
    void nextTick(() => {
      focusTarget.focus()
    })
  }
}

const handleItemMouseEnter = (item: V2ContextMenuItem) => {
  if (item.children && item.children.length > 0 && !item.disabled) {
    openSubmenuId.value = item.id
  } else {
    openSubmenuId.value = null
  }
}

const handleItemMouseLeave = (item: V2ContextMenuItem) => {
  if (openSubmenuId.value === item.id) {
    openSubmenuId.value = null
  }
}

const handleItemClick = (item: V2ContextMenuItem) => {
  if (item.disabled) return
  if (item.children && item.children.length > 0) {
    openSubmenuId.value = openSubmenuId.value === item.id ? null : item.id
    return
  }
  openSubmenuId.value = null
  emit('select', item.id)
}

const selectSubItem = (itemId: string, subItemId: string) => {
  openSubmenuId.value = null
  emit('select', itemId, subItemId)
}

const focusItemAt = (index: number) => {
  const enabled = flatItems.value.filter((it) => !it.disabled)
  if (enabled.length === 0) return
  const wrapped = ((index % enabled.length) + enabled.length) % enabled.length
  const target = enabled[wrapped]
  itemElMap.get(target.id)?.focus()
}

const getEnabledSubItems = (parentId: string): V2ContextMenuSubItem[] => {
  const parent = flatItems.value.find((it) => it.id === parentId)
  if (!parent?.children) return []
  return parent.children.filter((sub) => !sub.disabled)
}

const focusSubItemAt = (parentId: string, index: number) => {
  const enabledSubs = getEnabledSubItems(parentId)
  if (enabledSubs.length === 0) return
  const wrapped = ((index % enabledSubs.length) + enabledSubs.length) % enabledSubs.length
  const target = enabledSubs[wrapped]
  subItemElMap.get(makeSubItemKey(parentId, target.id))?.focus()
}

const handleMenuKeydown = (event: KeyboardEvent) => {
  if (!props.open) return
  const enabled = flatItems.value.filter((it) => !it.disabled)
  const activeEl = typeof document !== 'undefined' ? document.activeElement : null

  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    closeWithFocusReturn(true)
    return
  }

  // 若当前焦点位于展开的子菜单项内，优先处理子菜单键盘导航
  const activeSubParentId = openSubmenuId.value
  if (activeSubParentId) {
    const enabledSubs = getEnabledSubItems(activeSubParentId)
    const subIdx = enabledSubs.findIndex(
      (sub) => subItemElMap.get(makeSubItemKey(activeSubParentId, sub.id)) === activeEl
    )
    if (subIdx >= 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        focusSubItemAt(activeSubParentId, subIdx + 1)
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        focusSubItemAt(activeSubParentId, subIdx - 1)
        return
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault()
        openSubmenuId.value = null
        itemElMap.get(activeSubParentId)?.focus()
        return
      }
      if (event.key === 'Enter') {
        event.preventDefault()
        selectSubItem(activeSubParentId, enabledSubs[subIdx].id)
        return
      }
    }
  }

  const currentIdx = enabled.findIndex((it) => itemElMap.get(it.id) === activeEl)

  if (event.key === 'ArrowDown') {
    event.preventDefault()
    focusItemAt(currentIdx < 0 ? 0 : currentIdx + 1)
    return
  }
  if (event.key === 'ArrowUp') {
    event.preventDefault()
    focusItemAt(currentIdx < 0 ? enabled.length - 1 : currentIdx - 1)
    return
  }
  if ((event.key === 'ArrowRight' || event.key === 'Enter') && currentIdx >= 0) {
    const item = enabled[currentIdx]
    if (item?.children && item.children.length > 0) {
      event.preventDefault()
      openSubmenuId.value = item.id
      void nextTick(() => {
        focusSubItemAt(item.id, 0)
      })
    }
    return
  }
  if (event.key === 'ArrowLeft' && openSubmenuId.value) {
    event.preventDefault()
    const parentId = openSubmenuId.value
    openSubmenuId.value = null
    itemElMap.get(parentId)?.focus()
  }
}

const handleWindowPointerDown = (event: MouseEvent) => {
  if (!props.open) return
  if (menuRef.value && event.target instanceof Node && menuRef.value.contains(event.target)) {
    return
  }
  closeWithFocusReturn(false)
}

const handleWindowKeydown = (event: KeyboardEvent) => {
  if (!props.open) return
  if (event.key === 'Escape') {
    event.preventDefault()
    closeWithFocusReturn(true)
  }
}

const handleWindowDismiss = () => {
  if (!props.open) return
  closeWithFocusReturn(false)
}

watch(
  [() => props.open, () => props.x, () => props.y],
  ([isOpen]) => {
    openSubmenuId.value = null
    if (!isOpen) return
    posX.value = props.x
    posY.value = props.y
    void nextTick(() => {
      clampPosition()
      focusItemAt(0)
    })
  },
  { immediate: true }
)

onMounted(() => {
  if (typeof window !== 'undefined') {
    window.addEventListener('mousedown', handleWindowPointerDown)
    window.addEventListener('keydown', handleWindowKeydown)
    window.addEventListener('resize', handleWindowDismiss)
    window.addEventListener('blur', handleWindowDismiss)
    window.addEventListener('scroll', handleWindowDismiss, true)
  }
})

onBeforeUnmount(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('mousedown', handleWindowPointerDown)
    window.removeEventListener('keydown', handleWindowKeydown)
    window.removeEventListener('resize', handleWindowDismiss)
    window.removeEventListener('blur', handleWindowDismiss)
    window.removeEventListener('scroll', handleWindowDismiss, true)
  }
})
</script>
