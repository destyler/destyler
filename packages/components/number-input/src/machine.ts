import type { MachineContext, MachineState, UserDefinedContext } from './types'
import {
  addDomEvent,
  isSafari,
  observeAttributes,
  raf,
  requestPointerLock,
  setElementValue,
  trackFormControl,
} from '@destyler/dom'
import { callAll, clampValue, compact, decrementValue, incrementValue, isControlled, isEqual, isPropUserProvided, isValueAtMax, isValueAtMin, isValueWithinRange, resolveControllableProp, withControllableProvided } from '@destyler/utils'
import { choose, createMachine, guards } from '@destyler/xstate'
import { dom } from './dom'
import { createFormatter, createParser, formatValue, parseValue } from './utils'
import { recordCursor, restoreCursor } from './utils/cursor'
import { scheduleInputSync } from './utils/input-sync'

const { not, and } = guards

const sync = {
  input(ctx: MachineContext, value: string) {
    const inputEl = dom.getInputEl(ctx)
    if (!inputEl)
      return

    // record cursor position before updating input value
    const sel = recordCursor(inputEl)

    // restore cursor position after updating input value
    raf(() => {
      setElementValue(inputEl, value)
      restoreCursor(inputEl, sel)
    })
  },
}

const invoke = {
  onChange: (ctx: MachineContext) => {
    ctx.onValueChange?.({
      value: ctx.value,
      valueAsNumber: ctx.valueAsNumber,
    })
  },
}

const set = {
  value: (ctx: MachineContext, value: string) => {
    if (isEqual(ctx.value, value))
      return
    // Phase 2 dual-track: flag or stamped prop presence (#103)
    if (isControlled(ctx, 'value')) {
      ctx.onValueChange?.({
        value,
        valueAsNumber: parseValue(ctx, value),
      })
      return
    }
    ctx.value = value
    invoke.onChange(ctx)
  },
}

export function machine(userContext: UserDefinedContext) {
  const ctx = compact(withControllableProvided(userContext as Record<string, unknown>, ['value'])) as typeof userContext
  const { initial: initialValue } = resolveControllableProp({
    value: ctx.value,
    defaultValue: ctx.defaultValue,
    valueProvided: isPropUserProvided(ctx as Record<string, unknown>, 'value'),
    fallback: '',
  })
  return createMachine<MachineContext, MachineState>(
    {
      id: 'number-input',
      initial: 'idle',
      context: {
        dir: 'ltr',
        locale: 'en-US',
        focusInputOnChange: true,
        clampValueOnBlur: true,
        allowOverflow: false,
        inputMode: 'decimal',
        pattern: '[0-9]*(.[0-9]+)?',
        value: '',
        step: 1,
        min: Number.MIN_SAFE_INTEGER,
        max: Number.MAX_SAFE_INTEGER,
        invalid: false,
        spinOnPress: true,
        spinDelay: 300,
        spinInterval: 50,
        stopSpinOnPointerLeave: true,
        disabled: false,
        readOnly: false,
        ...ctx,
        // Resolve after spread so defaultValue / legacy value seed win consistently
        value: initialValue,
        hint: null,
        spinPointerId: null,
        scrubberCursorPoint: null,
        fieldsetDisabled: false,
        formatter: createFormatter(ctx.locale || 'en-US', ctx.formatOptions),
        parser: createParser(ctx.locale || 'en-US', ctx.formatOptions),
        translations: {
          incrementLabel: 'increment value',
          decrementLabel: 'decrease value',
          ...ctx.translations,
        },
      },

      computed: {
        isRtl: ctx => ctx.dir === 'rtl',
        valueAsNumber: ctx => parseValue(ctx, ctx.value),
        formattedValue: ctx => formatValue(ctx, ctx.valueAsNumber),
        isAtMin: ctx => isValueAtMin(ctx.valueAsNumber, ctx.min),
        isAtMax: ctx => isValueAtMax(ctx.valueAsNumber, ctx.max),
        isOutOfRange: ctx => !isValueWithinRange(ctx.valueAsNumber, ctx.min, ctx.max),
        isValueEmpty: ctx => ctx.value === '',
        isDisabled: ctx => !!ctx.disabled || ctx.fieldsetDisabled,
        canIncrement: ctx => ctx.allowOverflow || !ctx.isAtMax,
        canDecrement: ctx => ctx.allowOverflow || !ctx.isAtMin,
        valueText: ctx => ctx.translations.valueText?.(ctx.value),
      },

      watch: {
        formatOptions: ['setFormatterAndParser', 'syncInputElement'],
        locale: ['setFormatterAndParser', 'syncInputElement'],
        value: ['syncInputElement'],
        isDisabled: ['cancelUnavailableSpin'],
        readOnly: ['cancelUnavailableSpin'],
        canIncrement: ['cancelUnavailableSpin'],
        canDecrement: ['cancelUnavailableSpin'],
        spinOnPress: ['cancelUnavailableSpin'],
        isOutOfRange: ['invokeOnInvalid'],
        scrubberCursorPoint: ['setVirtualCursorPosition'],
      },

      activities: ['trackFormControl'],

      on: {
        'VALUE.SET': {
          actions: ['setRawValue', 'setHintToSet'],
        },
        'VALUE.CLEAR': {
          actions: ['clearValue'],
        },
        'VALUE.INCREMENT': {
          actions: ['increment'],
        },
        'VALUE.DECREMENT': {
          actions: ['decrement'],
        },
      },

      states: {
        'idle': {
          on: {
            'TRIGGER.PRESS_DOWN': [
              { guard: and('canPress', 'isTouchPointer'), target: 'before:spin', actions: ['setHint', 'setSpinPointer'] },
              {
                guard: 'canPress',
                target: 'before:spin',
                actions: ['focusInput', 'invokeOnFocus', 'setHint', 'setSpinPointer'],
              },
            ],
            'SCRUBBER.PRESS_DOWN': {
              target: 'scrubbing',
              actions: ['focusInput', 'invokeOnFocus', 'setHint', 'setCursorPoint'],
            },
            'INPUT.FOCUS': {
              target: 'focused',
              actions: ['focusInput', 'invokeOnFocus'],
            },
          },
        },

        'focused': {
          tags: 'focus',
          activities: 'attachWheelListener',
          on: {
            'TRIGGER.PRESS_DOWN': [
              { guard: and('canPress', 'isTouchPointer'), target: 'before:spin', actions: ['setHint', 'setSpinPointer'] },
              { guard: 'canPress', target: 'before:spin', actions: ['focusInput', 'setHint', 'setSpinPointer'] },
            ],
            'SCRUBBER.PRESS_DOWN': {
              target: 'scrubbing',
              actions: ['focusInput', 'setHint', 'setCursorPoint'],
            },
            'INPUT.ARROW_UP': {
              actions: 'increment',
            },
            'INPUT.ARROW_DOWN': {
              actions: 'decrement',
            },
            'INPUT.HOME': {
              actions: 'decrementToMin',
            },
            'INPUT.END': {
              actions: 'incrementToMax',
            },
            'INPUT.CHANGE': {
              actions: ['setValue', 'setHint'],
            },
            'INPUT.BLUR': [
              {
                guard: and('clampValueOnBlur', not('isInRange')),
                target: 'idle',
                actions: ['setClampedValue', 'clearHint', 'invokeOnBlur'],
              },
              {
                target: 'idle',
                actions: ['setFormattedValue', 'clearHint', 'invokeOnBlur'],
              },
            ],
            'INPUT.ENTER': {
              actions: ['setFormattedValue', 'clearHint', 'invokeOnBlur'],
            },
          },
        },

        'before:spin': {
          tags: 'focus',
          activities: ['trackButtonDisabled', 'trackTriggerPress'],
          entry: choose([
            { guard: 'canSpinIncrement', actions: 'increment' },
            { guard: 'canSpinDecrement', actions: 'decrement' },
          ]),
          after: {
            CHANGE_DELAY: {
              target: 'spinning',
              guard: and('isInRange', 'spinOnPress', 'canPress'),
            },
          },
          on: {
            'TRIGGER.PRESS_UP': [
              { guard: and('matchesSpinPointer', 'isTouchPointer'), target: 'focused', actions: 'clearSpin' },
              { guard: 'matchesSpinPointer', target: 'focused', actions: ['focusInput', 'clearSpin'] },
            ],
            'TRIGGER.PRESS_CANCEL': { guard: 'matchesSpinPointer', target: 'focused', actions: 'clearSpin' },
          },
        },

        'spinning': {
          tags: 'focus',
          activities: ['trackButtonDisabled', 'trackTriggerPress'],
          every: [
            {
              delay: 'CHANGE_INTERVAL',
              guard: and('spinOnPress', 'canSpinIncrement'),
              actions: 'increment',
            },
            {
              delay: 'CHANGE_INTERVAL',
              guard: and('spinOnPress', 'canSpinDecrement'),
              actions: 'decrement',
            },
          ],
          on: {
            'TRIGGER.PRESS_UP': [
              { guard: and('matchesSpinPointer', 'isTouchPointer'), target: 'focused', actions: 'clearSpin' },
              { guard: 'matchesSpinPointer', target: 'focused', actions: ['focusInput', 'clearSpin'] },
            ],
            'TRIGGER.PRESS_CANCEL': { guard: 'matchesSpinPointer', target: 'focused', actions: 'clearSpin' },
          },
        },

        'scrubbing': {
          tags: 'focus',
          activities: ['activatePointerLock', 'trackMousemove', 'setupVirtualCursor', 'preventTextSelection'],
          on: {
            'SCRUBBER.POINTER_UP': {
              target: 'focused',
              actions: ['focusInput', 'clearCursorPoint'],
            },
            'SCRUBBER.POINTER_MOVE': [
              {
                guard: 'isIncrementHint',
                actions: ['increment', 'setCursorPoint'],
              },
              {
                guard: 'isDecrementHint',
                actions: ['decrement', 'setCursorPoint'],
              },
            ],
          },
        },
      },
    },
    {
      delays: {
        CHANGE_INTERVAL: ctx => Number.isFinite(ctx.spinInterval) && ctx.spinInterval! > 0 ? ctx.spinInterval! : 50,
        CHANGE_DELAY: ctx => Number.isFinite(ctx.spinDelay) && ctx.spinDelay! >= 0 ? ctx.spinDelay! : 300,
      },

      guards: {
        clampValueOnBlur: ctx => ctx.clampValueOnBlur,
        spinOnPress: ctx => !!ctx.spinOnPress,
        isInRange: ctx => !ctx.isOutOfRange,
        canPress: (ctx, evt) => {
          const hint = evt.hint ?? ctx.hint
          return !ctx.isDisabled && !ctx.readOnly
            && ((hint === 'increment' && ctx.canIncrement) || (hint === 'decrement' && ctx.canDecrement))
        },
        canSpinIncrement: ctx => !ctx.isDisabled && !ctx.readOnly && ctx.hint === 'increment' && ctx.canIncrement,
        canSpinDecrement: ctx => !ctx.isDisabled && !ctx.readOnly && ctx.hint === 'decrement' && ctx.canDecrement,
        matchesSpinPointer: (ctx, evt) => ctx.spinPointerId === null || evt.pointerId == null || evt.pointerId === ctx.spinPointerId,
        isDecrementHint: (ctx, evt) => (evt.hint ?? ctx.hint) === 'decrement',
        isIncrementHint: (ctx, evt) => (evt.hint ?? ctx.hint) === 'increment',
        isTouchPointer: (_ctx, evt) => evt.pointerType === 'touch',
      },

      activities: {
        trackFormControl(ctx, _evt, { initialContext }) {
          const inputEl = dom.getInputEl(ctx)
          return trackFormControl(inputEl, {
            onFieldsetDisabledChange(disabled) {
              ctx.fieldsetDisabled = disabled
            },
            onFormReset() {
              set.value(ctx, initialContext.value)
            },
          })
        },
        setupVirtualCursor(ctx) {
          return dom.setupVirtualCursor(ctx)
        },
        preventTextSelection(ctx) {
          return dom.preventTextSelection(ctx)
        },
        trackButtonDisabled(ctx, _evt, { send }) {
          const btn = dom.getPressedTriggerEl(ctx, ctx.hint)
          return observeAttributes(btn, {
            attributes: ['disabled'],
            callback() {
              if (btn?.disabled)
                send({ type: 'TRIGGER.PRESS_CANCEL', src: 'attr' })
            },
          })
        },
        trackTriggerPress(ctx, _evt, { send }) {
          const doc = dom.getDoc(ctx)
          const win = dom.getWin(ctx)
          const matches = (event: PointerEvent) => ctx.spinPointerId === null || event.pointerId === ctx.spinPointerId
          const release = (event: PointerEvent) => {
            if (matches(event))
              send({ type: 'TRIGGER.PRESS_UP', pointerType: event.pointerType, pointerId: event.pointerId })
          }
          const cancel = (event: PointerEvent) => {
            if (matches(event))
              send({ type: 'TRIGGER.PRESS_CANCEL', pointerId: event.pointerId })
          }
          const cancelAll = () => send('TRIGGER.PRESS_CANCEL')
          return callAll(
            addDomEvent(doc, 'pointerup', release, true),
            addDomEvent(doc, 'pointercancel', cancel, true),
            addDomEvent(win, 'blur', cancelAll),
            addDomEvent(doc, 'visibilitychange', () => {
              if (doc.hidden)
                cancelAll()
            }),
          )
        },
        attachWheelListener(ctx, _evt, { send }) {
          const inputEl = dom.getInputEl(ctx)
          if (!inputEl || !dom.isActiveElement(ctx, inputEl) || !ctx.allowMouseWheel)
            return

          function onWheel(event: WheelEvent) {
            if (ctx.readOnly || ctx.isDisabled)
              return
            event.preventDefault()
            const dir = Math.sign(event.deltaY) * -1
            if (dir === 1) {
              send('VALUE.INCREMENT')
            }
            else if (dir === -1) {
              send('VALUE.DECREMENT')
            }
          }

          return addDomEvent(inputEl, 'wheel', onWheel, { passive: false })
        },
        activatePointerLock(ctx) {
          if (isSafari())
            return
          return requestPointerLock(dom.getDoc(ctx))
        },
        trackMousemove(ctx, _evt, { send }) {
          const doc = dom.getDoc(ctx)

          function onMousemove(event: MouseEvent) {
            if (!ctx.scrubberCursorPoint || ctx.readOnly || ctx.isDisabled)
              return
            const value = dom.getMousemoveValue(ctx, event)
            if (!value.hint)
              return
            send({
              type: 'SCRUBBER.POINTER_MOVE',
              hint: value.hint,
              point: value.point,
            })
          }

          function onMouseup() {
            send('SCRUBBER.POINTER_UP')
          }

          return callAll(
            addDomEvent(doc, 'mousemove', onMousemove, false),
            addDomEvent(doc, 'mouseup', onMouseup, false),
          )
        },
      },

      actions: {
        focusInput(ctx) {
          if (!ctx.focusInputOnChange)
            return
          const inputEl = dom.getInputEl(ctx)
          if (dom.isActiveElement(ctx, inputEl))
            return
          raf(() => inputEl?.focus({ preventScroll: true }))
        },
        increment(ctx, evt) {
          const nextValue = incrementValue(ctx.valueAsNumber, evt.step ?? ctx.step)
          const value = formatValue(ctx, clampValue(nextValue, ctx.min, ctx.max))
          set.value(ctx, value)
        },
        decrement(ctx, evt) {
          const nextValue = decrementValue(ctx.valueAsNumber, evt.step ?? ctx.step)
          const value = formatValue(ctx, clampValue(nextValue, ctx.min, ctx.max))
          set.value(ctx, value)
        },
        setClampedValue(ctx) {
          const nextValue = clampValue(ctx.valueAsNumber, ctx.min, ctx.max)
          set.value(ctx, formatValue(ctx, nextValue))
        },
        setRawValue(ctx, evt) {
          const parsedValue = parseValue(ctx, evt.value)
          const value = formatValue(ctx, clampValue(parsedValue, ctx.min, ctx.max))
          set.value(ctx, value)
        },
        setValue(ctx, evt, { getState }) {
          const value = evt.target?.value ?? evt.value
          set.value(ctx, value)
          if (!isControlled(ctx as unknown as Record<string, unknown>, 'value') || !evt.target)
            return

          const inputEl: HTMLInputElement = evt.target
          // A veto leaves context.value unchanged, so its watcher cannot repair
          // the native edit. Read after the parent has had a chance to sync.
          scheduleInputSync(inputEl, () => {
            const state = getState()
            if (!state.value || !inputEl.isConnected || dom.getInputEl(ctx) !== inputEl)
              return
            const value = (state.event.type.endsWith('CHANGE') ? ctx.value : ctx.formattedValue) ?? ''
            if (inputEl.value === value)
              return
            const selection = recordCursor(inputEl)
            setElementValue(inputEl, value)
            restoreCursor(inputEl, selection)
          })
        },
        clearValue(ctx) {
          set.value(ctx, '')
        },
        incrementToMax(ctx) {
          const value = formatValue(ctx, ctx.max)
          set.value(ctx, value)
        },
        decrementToMin(ctx) {
          const value = formatValue(ctx, ctx.min)
          set.value(ctx, value)
        },
        setHint(ctx, evt) {
          ctx.hint = evt.hint
        },
        clearHint(ctx) {
          ctx.hint = null
        },
        setSpinPointer(ctx, evt) {
          ctx.spinPointerId = evt.pointerId ?? null
        },
        clearSpin(ctx) {
          ctx.hint = null
          ctx.spinPointerId = null
        },
        cancelUnavailableSpin(ctx, _evt, { getState, send }) {
          if (!getState().matches('before:spin', 'spinning'))
            return
          if (ctx.isDisabled || ctx.readOnly || !ctx.spinOnPress
            || (ctx.hint === 'increment' ? !ctx.canIncrement : !ctx.canDecrement)) {
            send('TRIGGER.PRESS_CANCEL')
          }
        },
        setHintToSet(ctx) {
          ctx.hint = 'set'
        },
        invokeOnFocus(ctx) {
          ctx.onFocusChange?.({
            focused: true,
            value: ctx.formattedValue,
            valueAsNumber: ctx.valueAsNumber,
          })
        },
        invokeOnBlur(ctx) {
          ctx.onFocusChange?.({
            focused: false,
            value: ctx.formattedValue,
            valueAsNumber: ctx.valueAsNumber,
          })
        },
        invokeOnInvalid(ctx) {
          if (!ctx.isOutOfRange)
            return
          const reason = ctx.valueAsNumber > ctx.max ? 'rangeOverflow' : 'rangeUnderflow'
          ctx.onValueInvalid?.({
            reason,
            value: ctx.formattedValue,
            valueAsNumber: ctx.valueAsNumber,
          })
        },
        syncInputElement(ctx, evt) {
          const value = evt.type.endsWith('CHANGE') ? ctx.value : ctx.formattedValue
          sync.input(ctx, value)
        },
        setFormattedValue(ctx) {
          set.value(ctx, ctx.formattedValue)
        },
        setCursorPoint(ctx, evt) {
          ctx.scrubberCursorPoint = evt.point
        },
        clearCursorPoint(ctx) {
          ctx.scrubberCursorPoint = null
        },
        setVirtualCursorPosition(ctx) {
          const cursorEl = dom.getCursorEl(ctx)
          if (!cursorEl || !ctx.scrubberCursorPoint)
            return
          const { x, y } = ctx.scrubberCursorPoint
          cursorEl.style.transform = `translate3d(${x}px, ${y}px, 0px)`
        },
        setFormatterAndParser(ctx) {
          if (!ctx.locale)
            return
          ctx.formatter = createFormatter(ctx.locale, ctx.formatOptions)
          ctx.parser = createParser(ctx.locale, ctx.formatOptions)
        },
      },
      compareFns: {
        formatOptions: (a, b) => isEqual(a, b),
        scrubberCursorPoint: (a, b) => isEqual(a, b),
      },
    },
  )
}
