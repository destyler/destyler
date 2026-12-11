import type { EventKeyMap, NormalizeProps, PropTypes } from '@destyler/types'
import type { MachineApi, Send, State } from './types'
import {
  ariaAttr,
  dataAttr,
  getEventPoint,
  getEventStep,
  getWindow,
  isComposingEvent,
  isLeftClick,
  isModifierKey,
} from '@destyler/dom'
import { roundToDpr } from '@destyler/utils'
import { parts } from './anatomy'
import { dom } from './dom'
import { isInputComposing, setInputComposing } from './utils/input-sync'

export function connect<T extends PropTypes>(state: State, send: Send, normalize: NormalizeProps<T>): MachineApi<T> {
  const focused = state.hasTag('focus')
  const disabled = state.context.isDisabled
  const readOnly = state.context.readOnly

  const empty = state.context.isValueEmpty
  const invalid = state.context.isOutOfRange || !!state.context.invalid

  const isIncrementDisabled = disabled || !state.context.canIncrement || readOnly
  const isDecrementDisabled = disabled || !state.context.canDecrement || readOnly

  const translations = state.context.translations

  return {
    focused,
    invalid,
    empty,
    value: state.context.formattedValue,
    valueAsNumber: state.context.valueAsNumber,
    setValue(value) {
      send({ type: 'VALUE.SET', value })
    },
    clearValue() {
      send('VALUE.CLEAR')
    },
    increment() {
      send('VALUE.INCREMENT')
    },
    decrement() {
      send('VALUE.DECREMENT')
    },
    setToMax() {
      send({ type: 'VALUE.SET', value: state.context.max })
    },
    setToMin() {
      send({ type: 'VALUE.SET', value: state.context.min })
    },
    focus() {
      dom.getInputEl(state.context)?.focus()
    },

    getRootProps() {
      return normalize.element({
        'id': dom.getRootId(state.context),
        ...parts.root.attrs,
        'dir': state.context.dir,
        'data-disabled': dataAttr(disabled),
        'data-focus': dataAttr(focused),
        'data-invalid': dataAttr(invalid),
      })
    },

    getLabelProps() {
      return normalize.label({
        ...parts.label.attrs,
        'dir': state.context.dir,
        'data-disabled': dataAttr(disabled),
        'data-focus': dataAttr(focused),
        'data-invalid': dataAttr(invalid),
        'id': dom.getLabelId(state.context),
        'htmlFor': dom.getInputId(state.context),
      })
    },

    getControlProps() {
      return normalize.element({
        ...parts.control.attrs,
        'dir': state.context.dir,
        'role': 'group',
        'aria-disabled': disabled,
        'data-focus': dataAttr(focused),
        'data-disabled': dataAttr(disabled),
        'data-invalid': dataAttr(invalid),
        'aria-invalid': ariaAttr(state.context.invalid),
      })
    },

    getValueTextProps() {
      return normalize.element({
        ...parts.valueText.attrs,
        'dir': state.context.dir,
        'data-disabled': dataAttr(disabled),
        'data-invalid': dataAttr(invalid),
        'data-focus': dataAttr(focused),
      })
    },

    getInputProps() {
      const input = state.event.type === 'INPUT.CHANGE' ? state.event.target as HTMLInputElement | undefined : undefined
      // A composing input owns its native draft until composition ends, even
      // when the parent rejects it. Solid applies defaultValue as a live value.
      const value = input?.isConnected && isInputComposing(input)
        ? input.value
        : state.event.type === 'INPUT.CHANGE' ? state.context.value : state.context.formattedValue

      return normalize.input({
        ...parts.input.attrs,
        'dir': state.context.dir,
        'name': state.context.name,
        'form': state.context.form,
        'id': dom.getInputId(state.context),
        'role': 'spinbutton',
        'defaultValue': value,
        'pattern': state.context.pattern,
        'inputMode': state.context.inputMode,
        'aria-invalid': ariaAttr(invalid),
        'data-invalid': dataAttr(invalid),
        disabled,
        'data-disabled': dataAttr(disabled),
        ...(state.context.readOnly ? { readOnly: state.context.readOnly } : {}),
        'required': state.context.required,
        'autoComplete': 'off',
        'autoCorrect': 'off',
        'spellCheck': 'false',
        'type': 'text',
        'aria-roledescription': 'numberfield',
        'aria-valuemin': state.context.min,
        'aria-valuemax': state.context.max,
        'aria-valuenow': Number.isNaN(state.context.valueAsNumber) ? undefined : state.context.valueAsNumber,
        'aria-valuetext': state.context.valueText,
        onFocus() {
          send('INPUT.FOCUS')
        },
        onBlur(event) {
          send('INPUT.BLUR')
          setInputComposing(event.currentTarget, false)
        },
        onCompositionStart(event) {
          setInputComposing(event.currentTarget, true)
        },
        onCompositionEnd(event) {
          setInputComposing(event.currentTarget, false)
        },
        onInput(event) {
          if (isComposingEvent(event))
            setInputComposing(event.currentTarget, true)
          send({ type: 'INPUT.CHANGE', target: event.currentTarget, hint: 'set' })
        },
        onBeforeInput(event) {
          try {
            const { selectionStart, selectionEnd, value } = event.currentTarget

            const nextValue = value.slice(0, selectionStart!) + ((event as any).data ?? '') + value.slice(selectionEnd!)
            const isValid = state.context.parser.isValidPartialNumber(nextValue)

            if (!isValid) {
              event.preventDefault()
            }
          }
          catch {
            // noop
          }
        },
        onKeyDown(event) {
          if (event.defaultPrevented)
            return
          if (readOnly)
            return
          if (isComposingEvent(event))
            return

          const step = getEventStep(event) * state.context.step

          const keyMap: EventKeyMap = {
            ArrowUp() {
              send({ type: 'INPUT.ARROW_UP', step })
              event.preventDefault()
            },
            ArrowDown() {
              send({ type: 'INPUT.ARROW_DOWN', step })
              event.preventDefault()
            },
            Home() {
              if (isModifierKey(event))
                return
              send('INPUT.HOME')
              event.preventDefault()
            },
            End() {
              if (isModifierKey(event))
                return
              send('INPUT.END')
              event.preventDefault()
            },
            Enter() {
              send('INPUT.ENTER')
            },
          }

          const exec = keyMap[event.key]
          exec?.(event)
        },
      })
    },

    getDecrementTriggerProps() {
      return normalize.button({
        ...parts.decrementTrigger.attrs,
        'dir': state.context.dir,
        'id': dom.getDecrementTriggerId(state.context),
        'disabled': isDecrementDisabled,
        'data-disabled': dataAttr(isDecrementDisabled),
        'aria-label': translations.decrementLabel,
        'type': 'button',
        'tabIndex': -1,
        'aria-controls': dom.getInputId(state.context),
        onPointerDown(event) {
          if (event.defaultPrevented || isDecrementDisabled || !isLeftClick(event) || event.isPrimary === false)
            return
          send({ type: 'TRIGGER.PRESS_DOWN', hint: 'decrement', pointerType: event.pointerType, pointerId: event.pointerId })
          if (event.pointerType === 'mouse') {
            event.preventDefault()
          }
          if (event.pointerType === 'touch') {
            event.currentTarget?.focus({ preventScroll: true })
          }
        },
        onPointerUp(event) {
          send({ type: 'TRIGGER.PRESS_UP', hint: 'decrement', pointerType: event.pointerType, pointerId: event.pointerId })
        },
        onPointerLeave(event) {
          if (state.context.stopSpinOnPointerLeave === false || isDecrementDisabled)
            return
          send({ type: 'TRIGGER.PRESS_UP', hint: 'decrement', pointerType: event.pointerType, pointerId: event.pointerId })
        },
        onPointerCancel(event) {
          send({ type: 'TRIGGER.PRESS_CANCEL', pointerId: event.pointerId })
        },
      })
    },

    getIncrementTriggerProps() {
      return normalize.button({
        ...parts.incrementTrigger.attrs,
        'dir': state.context.dir,
        'id': dom.getIncrementTriggerId(state.context),
        'disabled': isIncrementDisabled,
        'data-disabled': dataAttr(isIncrementDisabled),
        'aria-label': translations.incrementLabel,
        'type': 'button',
        'tabIndex': -1,
        'aria-controls': dom.getInputId(state.context),
        onPointerDown(event) {
          if (event.defaultPrevented || isIncrementDisabled || !isLeftClick(event) || event.isPrimary === false)
            return
          send({ type: 'TRIGGER.PRESS_DOWN', hint: 'increment', pointerType: event.pointerType, pointerId: event.pointerId })
          if (event.pointerType === 'mouse') {
            event.preventDefault()
          }
          if (event.pointerType === 'touch') {
            event.currentTarget?.focus({ preventScroll: true })
          }
        },
        onPointerUp(event) {
          send({ type: 'TRIGGER.PRESS_UP', hint: 'increment', pointerType: event.pointerType, pointerId: event.pointerId })
        },
        onPointerLeave(event) {
          if (state.context.stopSpinOnPointerLeave === false || isIncrementDisabled)
            return
          send({ type: 'TRIGGER.PRESS_UP', hint: 'increment', pointerType: event.pointerType, pointerId: event.pointerId })
        },
        onPointerCancel(event) {
          send({ type: 'TRIGGER.PRESS_CANCEL', pointerId: event.pointerId })
        },
      })
    },

    getScrubberProps() {
      return normalize.element({
        ...parts.scrubber.attrs,
        'dir': state.context.dir,
        'data-disabled': dataAttr(disabled),
        'id': dom.getScrubberId(state.context),
        'role': 'presentation',
        onMouseDown(event) {
          if (disabled || readOnly)
            return

          const point = getEventPoint(event)
          const win = getWindow(event.currentTarget)

          const dpr = win.devicePixelRatio
          point.x = point.x - roundToDpr(7.5, dpr)
          point.y = point.y - roundToDpr(7.5, dpr)

          send({ type: 'SCRUBBER.PRESS_DOWN', point })
          event.preventDefault()
        },
        'style': {
          cursor: disabled ? undefined : 'ew-resize',
        },
      })
    },
  }
}
