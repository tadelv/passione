<script setup>
import { ref, computed, watch, nextTick, onUnmounted } from 'vue'
import { useI18n } from 'vue-i18n'

const props = defineProps({
  modelValue: { type: Number, default: 0 },
  min: { type: Number, default: 0 },
  max: { type: Number, default: 100 },
  step: { type: Number, default: 1 },
  decimals: { type: Number, default: 0 },
  suffix: { type: String, default: '' },
  valueColor: { type: String, default: 'var(--color-text)' },
  /** Override default display text (e.g. for custom formatting) */
  displayText: { type: String, default: null },
  /** P6-4: Accessible label for screen readers */
  ariaLabel: { type: String, default: 'Value' },
})

const emit = defineEmits(['update:modelValue'])
const { t } = useI18n()

const root = ref(null)
const textInput = ref(null)
const isEditing = ref(false)
const draft = ref('')
const internalValue = ref(props.modelValue)

watch(() => props.modelValue, (v) => { internalValue.value = v })

const formattedText = computed(() =>
  props.displayText != null
    ? props.displayText
    : internalValue.value.toFixed(props.decimals) + props.suffix
)

const isOutOfRange = computed(() =>
  internalValue.value < props.min || internalValue.value > props.max
)

// Keep partial text out of v-model: consumers live-apply values to the machine.
const draftValue = computed(() => {
  const text = draft.value.trim()
  if (!/^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)$/.test(text)) return null
  const value = Number(text.replace(',', '.'))
  if (!Number.isFinite(value)) return null
  // Merely opening an authored out-of-range value must not change it.
  if (value === internalValue.value) return value
  if (value < props.min || value > props.max) return null
  const stepped = Number((Math.round(value / props.step) * props.step).toFixed(props.decimals))
  return stepped >= props.min && stepped <= props.max ? stepped : null
})

const validationMessage = computed(() =>
  draftValue.value == null ? t('common.numberRange', { min: props.min, max: props.max }) : ''
)

function keepEditorVisible() {
  const viewport = window.visualViewport
  const input = textInput.value
  if (!isEditing.value || !viewport || document.activeElement !== input) return
  const rect = input.getBoundingClientRect()
  if (rect.top < viewport.offsetTop || rect.bottom > viewport.offsetTop + viewport.height) {
    // Android can resize only the visual viewport after focus, leaving the
    // input behind the IME unless scrolling is repeated on that resize event.
    input.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
  }
}

async function beginEdit(initial = null) {
  stopHold()
  draft.value = initial ?? String(internalValue.value)
  isEditing.value = true
  await nextTick()
  if (!isEditing.value || !textInput.value) return
  window.visualViewport?.addEventListener('resize', keepEditorVisible)
  window.visualViewport?.addEventListener('scroll', keepEditorVisible)
  textInput.value.focus()
  if (initial == null) textInput.value.select()
  else textInput.value.setSelectionRange(draft.value.length, draft.value.length)
  keepEditorVisible()
}

function finishEdit(restoreFocus = true) {
  if (!isEditing.value) return true
  if (draftValue.value == null) {
    textInput.value.setCustomValidity(validationMessage.value)
    textInput.value.reportValidity()
    return false
  }
  const value = draftValue.value
  isEditing.value = false
  window.visualViewport?.removeEventListener('resize', keepEditorVisible)
  window.visualViewport?.removeEventListener('scroll', keepEditorVisible)
  if (value !== internalValue.value) {
    internalValue.value = value
    emit('update:modelValue', value)
  }
  if (restoreFocus) root.value.focus({ preventScroll: true })
  return true
}

function cancelEdit(restoreFocus = true) {
  isEditing.value = false
  window.visualViewport?.removeEventListener('resize', keepEditorVisible)
  window.visualViewport?.removeEventListener('scroll', keepEditorVisible)
  if (restoreFocus) root.value.focus({ preventScroll: true })
}

function onInput(e) {
  draft.value = e.target.value
  e.target.setCustomValidity(validationMessage.value)
}

function onInputBlur() {
  if (!isEditing.value) return
  // Invalid text reverts on leaving the field, rather than trapping focus.
  if (draftValue.value == null) cancelEdit(false)
  else finishEdit(false)
}

function onInputKeyDown(e) {
  if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return
  if (e.key === 'Enter') {
    e.preventDefault()
    finishEdit()
  } else if (e.key === 'Escape') {
    e.preventDefault()
    cancelEdit()
  }
}

/**
 * One-sided clamp: allows out-of-range values to move toward the valid
 * range without snapping. When decreasing, only floor at min (don't
 * ceiling at max). When increasing, only ceiling at max (don't floor at
 * min). This preserves authored profile values that exceed editor limits
 * (e.g. baseline_hc.json has flow=12) — the user can decrement naturally
 * until the value enters range, instead of jumping to max on first touch.
 */
function clampOneSided(val, direction) {
  const stepped = Number((Math.round(val / props.step) * props.step).toFixed(props.decimals))
  if (direction < 0) return Math.max(props.min, stepped)
  return Math.min(props.max, stepped)
}

function adjust(steps) {
  if (!finishEdit()) return
  const v = clampOneSided(internalValue.value + steps * props.step, steps)
  if (v !== internalValue.value) {
    internalValue.value = v
    emit('update:modelValue', v)
  }
}

// Press-and-hold repeat (matches QML 80ms interval)
let holdTimer = null
let holdDelay = null

function startHold(direction) {
  if (!finishEdit()) return
  stopHold()
  holdDelay = setTimeout(() => {
    holdTimer = setInterval(() => adjust(direction), 80)
  }, 300)
}

function stopHold() {
  clearTimeout(holdDelay)
  clearInterval(holdTimer)
  holdDelay = null
  holdTimer = null
}

// Drag-to-adjust: horizontal pointer movement changes value (20px = 1 step)
const isDragging = ref(false)
let activePointerId = null
let dragStartX = 0
let dragStartY = 0
let dragStartValue = 0
const DRAG_PX_PER_STEP = 20

function onDisplayPointerDown(e) {
  if (e.button !== 0 || activePointerId != null) return
  root.value.focus({ preventScroll: true })
  activePointerId = e.pointerId
  isDragging.value = false
  dragStartX = e.clientX
  dragStartY = e.clientY
  dragStartValue = internalValue.value
  e.currentTarget.setPointerCapture(e.pointerId)
}

function onDisplayPointerMove(e) {
  if (e.pointerId !== activePointerId) return
  const dx = e.clientX - dragStartX
  if (Math.hypot(dx, e.clientY - dragStartY) > 6) isDragging.value = true
  if (!isDragging.value) return
  const stepsDelta = Math.round(dx / DRAG_PX_PER_STEP)
  const target = dragStartValue + stepsDelta * props.step
  // Returning to the start restores even an authored out-of-range value.
  const dir = target < dragStartValue ? -1 : 1
  const v = stepsDelta === 0 ? dragStartValue : clampOneSided(target, dir)
  if (v !== internalValue.value) {
    internalValue.value = v
    emit('update:modelValue', v)
  }
}

function onDisplayPointerUp(e) {
  if (e.pointerId !== activePointerId) return
  const tapped = !isDragging.value && e.type === 'pointerup'
  activePointerId = null
  isDragging.value = false
  if (tapped) beginEdit()
}

// Keyboard support
function onKeyDown(e) {
  if (isEditing.value || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return
  if (e.key === 'Enter' || /^[0-9.,+-]$/.test(e.key)) {
    e.preventDefault()
    beginEdit(e.key === 'Enter' ? null : e.key)
    return
  }
  switch (e.key) {
    case 'ArrowUp':
    case 'ArrowRight':
      e.preventDefault()
      adjust(1)
      return
    case 'ArrowDown':
    case 'ArrowLeft':
      e.preventDefault()
      adjust(-1)
      return
    case 'PageUp':
      e.preventDefault()
      adjust(10)
      return
    case 'PageDown':
      e.preventDefault()
      adjust(-10)
      return
    case 'Home':
      e.preventDefault()
      if (internalValue.value !== props.min) {
        internalValue.value = props.min
        emit('update:modelValue', props.min)
      }
      return
    case 'End':
      e.preventDefault()
      if (internalValue.value !== props.max) {
        internalValue.value = props.max
        emit('update:modelValue', props.max)
      }
      return
  }
}

onUnmounted(() => {
  stopHold()
  window.visualViewport?.removeEventListener('resize', keepEditorVisible)
  window.visualViewport?.removeEventListener('scroll', keepEditorVisible)
})
</script>

<template>
  <div
    ref="root"
    class="value-input"
    :class="{ 'value-input--out-of-range': isOutOfRange || (isEditing && draftValue == null) }"
    :tabindex="isEditing ? -1 : 0"
    :role="isEditing ? 'group' : 'spinbutton'"
    :aria-valuenow="isEditing ? undefined : internalValue"
    :aria-valuemin="isEditing ? undefined : min"
    :aria-valuemax="isEditing ? undefined : max"
    :aria-label="ariaLabel"
    :aria-valuetext="isEditing ? undefined : formattedText"
    @keydown="onKeyDown"
  >
    <button
      class="value-input__btn"
      tabindex="-1"
      :disabled="internalValue <= min"
      aria-label="Decrease value"
      @click="adjust(-1)"
      @pointerdown.prevent="startHold(-1)"
      @pointerup="stopHold"
      @pointerleave="stopHold"
      @pointercancel="stopHold"
    >
      &minus;
    </button>

    <input
      v-if="isEditing"
      ref="textInput"
      class="value-input__text"
      type="text"
      :inputmode="decimals > 0 ? 'decimal' : 'numeric'"
      enterkeyhint="done"
      autocomplete="off"
      :aria-label="ariaLabel"
      :aria-invalid="draftValue == null"
      :title="validationMessage"
      :style="{ color: valueColor }"
      :value="draft"
      @input="onInput"
      @keydown.stop="onInputKeyDown"
      @blur="onInputBlur"
    />
    <div
      v-else
      class="value-input__display"
      :class="{ 'value-input__display--dragging': isDragging }"
      :style="{ color: isOutOfRange ? 'var(--color-accent, #e94560)' : valueColor }"
      @pointerdown.prevent="onDisplayPointerDown"
      @pointermove="onDisplayPointerMove"
      @pointerup="onDisplayPointerUp"
      @pointercancel="onDisplayPointerUp"
      @lostpointercapture="onDisplayPointerUp"
    >
      {{ formattedText }}
    </div>

    <button
      class="value-input__btn"
      tabindex="-1"
      :disabled="internalValue >= max"
      aria-label="Increase value"
      @click="adjust(1)"
      @pointerdown.prevent="startHold(1)"
      @pointerup="stopHold"
      @pointerleave="stopHold"
      @pointercancel="stopHold"
    >
      +
    </button>
  </div>
</template>

<style scoped>
.value-input {
  display: flex;
  align-items: center;
  background: var(--color-surface);
  border: 1px solid var(--color-text-secondary);
  border-radius: 12px;
  overflow: hidden;
  height: 56px;
}

.value-input--out-of-range {
  border-color: var(--color-accent, #e94560);
}

.value-input__btn {
  width: 40px;
  height: 100%;
  border: none;
  background: transparent;
  color: var(--color-text);
  font-size: var(--font-title);
  font-weight: bold;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  -webkit-tap-highlight-color: transparent;
}

.value-input__btn:disabled {
  color: var(--color-text-secondary);
  cursor: default;
}

.value-input__btn:active:not(:disabled) {
  background: var(--color-surface-hover);
}

.value-input:focus-within {
  outline: 2px solid var(--color-primary);
  outline-offset: -2px;
}

.value-input__text {
  flex: 1;
  width: 0;
  min-width: 0;
  height: 100%;
  padding: 0 4px;
  border: none;
  outline: none;
  background: transparent;
  font: inherit;
  font-size: var(--font-title);
  font-weight: bold;
  text-align: center;
}

.value-input__display {
  flex: 1;
  text-align: center;
  font-size: var(--font-title);
  font-weight: bold;
  white-space: nowrap;
  min-width: 0;
  padding: 0 4px;
  cursor: ew-resize;
  user-select: none;
  touch-action: none;
  align-self: stretch;
  display: flex;
  align-items: center;
  justify-content: center;
}

.value-input__display--dragging {
  opacity: 0.7;
}
</style>
