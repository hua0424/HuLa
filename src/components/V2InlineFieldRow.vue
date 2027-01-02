<template>
  <div class="flex flex-col gap-4px" :data-testid="rowTestId">
    <div class="min-h-36px flex items-center justify-between gap-8px">
      <span class="text-13px text-v2-ink shrink-0">{{ label }}</span>

      <template v-if="!editing">
        <div class="flex items-center justify-end gap-4px min-w-0 flex-1">
          <button
            v-if="editable"
            type="button"
            class="min-w-0 max-w-full border-0 bg-transparent p-0 text-right truncate text-12px cursor-pointer hover:text-v2-accent transition-colors"
            :class="hasValue ? 'text-v2-ink font-500' : 'text-v2-muted'"
            :title="hasValue ? modelValue : emptyText"
            @click="startEdit">
            {{ hasValue ? modelValue : emptyText }}
          </button>
          <span
            v-else
            class="truncate text-12px"
            :class="hasValue ? 'text-v2-ink font-500' : 'text-v2-muted'"
            :title="hasValue ? modelValue : emptyText">
            {{ hasValue ? modelValue : emptyText }}
          </span>
          <button
            v-if="editable"
            type="button"
            class="w-24px h-24px rounded-6px border border-solid border-transparent bg-transparent text-v2-muted hover:text-v2-accent hover:bg-v2-sidebar flex items-center justify-center cursor-pointer shrink-0 transition-colors"
            :data-testid="editTriggerTestId"
            :aria-label="editAriaLabel || `编辑${label}`"
            :disabled="disabled || saving"
            @click="startEdit">
            <Pencil :size="12" />
          </button>
        </div>
      </template>

      <template v-else>
        <div class="flex items-center gap-4px min-w-0 flex-1">
          <input
            ref="inputRef"
            v-model="draft"
            type="text"
            :maxlength="maxlength"
            class="v2-search-input h-28px flex-1 min-w-0 rounded-6px border border-solid bg-v2-canvas px-8px text-12px text-v2-ink outline-none box-border"
            :class="error ? 'border-v2-danger' : 'border-v2-border'"
            :placeholder="placeholder"
            :data-testid="inputTestId"
            :aria-label="inputAriaLabel || label"
            :aria-invalid="error ? 'true' : undefined"
            :aria-describedby="error ? errorElementId : undefined"
            :disabled="saving || disabled"
            @input="handleInput"
            @keydown.enter.prevent="submitEdit"
            @keydown.escape.prevent="cancelEdit" />
          <button
            type="button"
            class="w-26px h-26px rounded-6px border-0 bg-v2-accent hover:bg-v2-accent-hover text-white flex items-center justify-center cursor-pointer shrink-0 disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
            :data-testid="saveTestId"
            :aria-label="saveAriaLabel || `保存${label}`"
            :disabled="saving || disabled || (!allowEmpty && !draft.trim())"
            @click="submitEdit">
            <Check :size="13" />
          </button>
          <button
            type="button"
            class="w-26px h-26px rounded-6px border border-solid border-v2-border bg-v2-canvas text-v2-muted hover:text-v2-ink flex items-center justify-center cursor-pointer shrink-0 disabled:opacity-45 transition-colors"
            :data-testid="cancelTestId"
            :aria-label="cancelAriaLabel || `取消编辑${label}`"
            :disabled="saving"
            @click="cancelEdit">
            <X :size="13" />
          </button>
        </div>
      </template>
    </div>

    <div v-if="editing && hint" class="text-11px text-v2-warn leading-normal" :data-testid="hintTestId">
      {{ hint }}
    </div>

    <div
      v-if="error"
      :id="errorElementId"
      role="alert"
      class="text-11px text-v2-danger leading-normal break-words"
      :data-testid="errorTestId">
      {{ error }}
    </div>
  </div>
</template>

<script setup lang="ts">
import { Check, Pencil, X } from 'lucide-vue-next'
import { computed, nextTick, ref, useId, watch } from 'vue'

const props = withDefaults(
  defineProps<{
    label: string
    modelValue: string
    placeholder?: string
    emptyText?: string
    maxlength?: number
    editable?: boolean
    disabled?: boolean
    saving?: boolean
    allowEmpty?: boolean
    hint?: string | null
    error?: string | null
    rowTestId?: string
    editTriggerTestId?: string
    inputTestId?: string
    saveTestId?: string
    cancelTestId?: string
    hintTestId?: string
    errorTestId?: string
    inputAriaLabel?: string
    editAriaLabel?: string
    saveAriaLabel?: string
    cancelAriaLabel?: string
  }>(),
  {
    placeholder: '',
    emptyText: '未设置',
    maxlength: 64,
    editable: true,
    disabled: false,
    saving: false,
    allowEmpty: true,
    hint: null,
    error: null
  }
)

const emit = defineEmits<{
  (e: 'save', value: string): void
  (e: 'cancel'): void
  (e: 'edit-start'): void
  (e: 'draft-change', value: string): void
}>()

const errorElementId = `v2-inline-err-${useId()}`
const editing = ref(false)
const draft = ref(props.modelValue)
const dirty = ref(false)
const inputRef = ref<HTMLInputElement | null>(null)

const hasValue = computed(() => props.modelValue.trim().length > 0)

watch(
  () => props.modelValue,
  (nextVal) => {
    if (!editing.value || (!dirty.value && !props.saving)) {
      draft.value = nextVal
    }
  }
)

const startEdit = () => {
  if (!props.editable || props.disabled || props.saving) return
  draft.value = props.modelValue
  dirty.value = false
  editing.value = true
  emit('edit-start')
  void nextTick(() => {
    inputRef.value?.focus()
    inputRef.value?.select()
  })
}

const handleInput = () => {
  dirty.value = true
  emit('draft-change', draft.value)
}

const cancelEdit = () => {
  if (props.saving) return
  draft.value = props.modelValue
  dirty.value = false
  editing.value = false
  emit('cancel')
}

const submitEdit = () => {
  if (props.saving || props.disabled) return
  if (!props.allowEmpty && !draft.value.trim()) return
  emit('save', draft.value)
}

const closeEdit = (syncValue?: string) => {
  if (syncValue !== undefined) {
    draft.value = syncValue
  } else {
    draft.value = props.modelValue
  }
  dirty.value = false
  editing.value = false
}

defineExpose({
  editing,
  draft,
  startEdit,
  cancelEdit,
  closeEdit
})
</script>
