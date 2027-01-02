<template>
  <section
    class="shrink-0 px-14px py-10px border-b border-solid border-v2-border bg-v2-sidebar/55 flex flex-col gap-6px"
    :data-testid="testIdPrefix">
    <div class="flex items-center justify-between gap-8px">
      <span class="inline-flex items-center gap-6px text-12px font-600 text-v2-ink">
        <Megaphone :size="13" class="text-v2-accent shrink-0" />
        <span>{{ title }}</span>
      </span>
      <button
        v-if="canEdit && !editing"
        type="button"
        class="w-24px h-24px rounded-6px border border-solid border-transparent bg-transparent text-v2-muted hover:text-v2-accent hover:bg-v2-canvas flex items-center justify-center cursor-pointer shrink-0 transition-colors"
        :data-testid="`${testIdPrefix}-edit`"
        :aria-label="`编辑${title}`"
        :title="`编辑${title}`"
        @click="startEdit">
        <Pencil :size="12" />
      </button>
    </div>

    <template v-if="!editing">
      <div
        v-if="!normalizedAnnouncement"
        class="text-12px text-v2-muted leading-normal"
        :data-testid="`${testIdPrefix}-empty`">
        {{ canEdit ? `暂无${title}，点击右上角发布` : `暂无${title}` }}
      </div>

      <div v-else class="flex flex-col gap-4px">
        <div
          class="text-12px text-v2-ink leading-relaxed whitespace-pre-wrap break-words"
          :class="
            expanded
              ? 'v2-scroll max-h-140px overflow-y-auto pr-4px'
              : 'overflow-hidden [display:-webkit-box] [-webkit-line-clamp:3] [-webkit-box-orient:vertical]'
          "
          :data-testid="`${testIdPrefix}-content`">
          {{ normalizedAnnouncement }}
        </div>
        <button
          v-if="canToggleExpand"
          type="button"
          class="self-end border-0 bg-transparent p-0 text-11px text-v2-accent hover:underline cursor-pointer"
          :data-testid="`${testIdPrefix}-toggle-expand`"
          :aria-expanded="expanded"
          @click="expanded = !expanded">
          {{ expanded ? '收起' : '展开' }}
        </button>
      </div>
    </template>

    <template v-else>
      <textarea
        ref="textareaRef"
        v-model="draft"
        rows="3"
        :maxlength="MAX_ROOM_ANNOUNCEMENT_LENGTH"
        class="v2-search-input w-full rounded-8px border border-solid bg-v2-canvas p-8px text-12px leading-relaxed text-v2-ink resize-none outline-none box-border"
        :class="displayError ? 'border-v2-danger' : 'border-v2-border'"
        :placeholder="`输入${title}（纯文本，最多 ${MAX_ROOM_ANNOUNCEMENT_LENGTH} 字，留空保存可清空）`"
        :data-testid="`${testIdPrefix}-input`"
        :aria-label="`${title}内容`"
        :aria-invalid="displayError ? 'true' : undefined"
        :aria-describedby="displayError ? errorElementId : undefined"
        :disabled="saving"
        @keydown.escape.prevent="cancelEdit"
        @keydown.meta.enter.prevent="submitEdit"
        @keydown.ctrl.enter.prevent="submitEdit" />

      <div
        v-if="displayError"
        :id="errorElementId"
        role="alert"
        class="text-11px text-v2-danger break-words"
        :data-testid="`${testIdPrefix}-error`">
        {{ displayError }}
      </div>

      <div class="flex items-center justify-between gap-8px">
        <span
          class="font-v2-mono text-11px tabular-nums"
          :class="draftLength > MAX_ROOM_ANNOUNCEMENT_LENGTH ? 'text-v2-danger' : 'text-v2-muted'"
          :data-testid="`${testIdPrefix}-count`">
          {{ draftLength }}/{{ MAX_ROOM_ANNOUNCEMENT_LENGTH }}
        </span>
        <div class="flex items-center gap-6px">
          <button
            type="button"
            class="px-9px py-4px rounded-6px border border-solid border-v2-border bg-v2-canvas text-11px text-v2-muted hover:text-v2-ink cursor-pointer disabled:opacity-50"
            :data-testid="`${testIdPrefix}-cancel`"
            :disabled="saving"
            @click="cancelEdit">
            取消
          </button>
          <button
            type="button"
            class="px-10px py-4px rounded-6px border-0 bg-v2-accent hover:bg-v2-accent-hover text-white text-11px font-500 cursor-pointer disabled:opacity-50"
            :data-testid="`${testIdPrefix}-save`"
            :disabled="saving || draftLength > MAX_ROOM_ANNOUNCEMENT_LENGTH"
            @click="submitEdit">
            {{ saving ? '保存中...' : '保存' }}
          </button>
        </div>
      </div>
    </template>
  </section>
</template>

<script setup lang="ts">
import { Megaphone, Pencil } from 'lucide-vue-next'
import { computed, nextTick, ref, useId, watch } from 'vue'
import { MAX_ROOM_ANNOUNCEMENT_LENGTH } from '@/core/types'

const props = withDefaults(
  defineProps<{
    scopeKey?: string
    title?: string
    announcement?: string | null
    canEdit?: boolean
    saving?: boolean
    error?: string | null
    testIdPrefix?: string
  }>(),
  {
    scopeKey: '',
    title: '群公告',
    announcement: null,
    canEdit: false,
    saving: false,
    error: null,
    testIdPrefix: 'v2-group-announcement'
  }
)

const emit = defineEmits<{
  (e: 'save', nextAnnouncement: string | null): void
  (e: 'cancel'): void
}>()

const errorElementId = `v2-announcement-err-${useId()}`
const editing = ref(false)
const expanded = ref(false)
const draft = ref('')
const localError = ref<string | null>(null)
const textareaRef = ref<HTMLTextAreaElement | null>(null)

const normalizedAnnouncement = computed(() => {
  const raw = props.announcement?.trim() ?? ''
  return raw.length > 0 ? raw : ''
})

const draftLength = computed(() => Array.from(draft.value).length)
const displayError = computed(() => localError.value || props.error)

const canToggleExpand = computed(() => {
  const text = normalizedAnnouncement.value
  if (!text) return false
  const lineBreaks = (text.match(/\n/g) ?? []).length
  return lineBreaks >= 2 || Array.from(text).length > 68
})

watch(
  () => props.scopeKey,
  () => {
    editing.value = false
    expanded.value = false
    draft.value = ''
    localError.value = null
  }
)

watch(
  () => [props.title, props.announcement] as const,
  () => {
    expanded.value = false
  }
)

const startEdit = () => {
  if (!props.canEdit || props.saving) return
  draft.value = normalizedAnnouncement.value
  localError.value = null
  editing.value = true
  void nextTick(() => {
    textareaRef.value?.focus()
  })
}

const cancelEdit = () => {
  if (props.saving) return
  editing.value = false
  localError.value = null
  emit('cancel')
}

const submitEdit = () => {
  if (props.saving) return
  const trimmed = draft.value.trim()
  if (Array.from(trimmed).length > MAX_ROOM_ANNOUNCEMENT_LENGTH) {
    localError.value = `公告长度不能超过 ${MAX_ROOM_ANNOUNCEMENT_LENGTH} 个字符`
    return
  }
  localError.value = null
  emit('save', trimmed.length > 0 ? trimmed : null)
}

const closeEdit = () => {
  editing.value = false
  localError.value = null
}

defineExpose({
  editing,
  expanded,
  startEdit,
  cancelEdit,
  closeEdit
})
</script>
