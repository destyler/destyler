// @vitest-environment happy-dom
import type { UserDefinedContext, ValueChangeDetails } from '../src/types'
import { createNormalizer } from '@destyler/types'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { connect } from '../src/connect'
import { machine } from '../src/machine'
import { props } from '../src/props'

const normalize = createNormalizer<any>(props => props)
const cleanups: Array<() => void> = []
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const officialTiming = { spinDelay: 600, spinInterval: 100, stopSpinOnPointerLeave: false }

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse())
    cleanup()
  vi.useRealTimers()
})

function mount(options: Partial<UserDefinedContext> = {}, accept = false) {
  let service: ReturnType<typeof machine>
  const onValueChange = vi.fn(({ value }: ValueChangeDetails) => {
    if (accept)
      service.setContext({ value })
  })
  service = machine({
    id: 'spin-number-input',
    min: 0,
    max: 10,
    ...(options.value === undefined ? { defaultValue: '2' } : {}),
    focusInputOnChange: false,
    onValueChange,
    ...options,
  })
  const api = () => connect(service.getState(), service.send, normalize)
  const form = document.createElement('form')
  const input = document.createElement('input')
  input.id = api().getInputProps().id
  input.value = api().getInputProps().defaultValue
  const outside = document.createElement('button')
  outside.type = 'button'

  function trigger(kind: 'increment' | 'decrement') {
    const getter = kind === 'increment' ? () => api().getIncrementTriggerProps() : () => api().getDecrementTriggerProps()
    const element = document.createElement('button')
    element.type = 'button'
    element.id = getter().id
    element.disabled = getter().disabled
    for (const [event, handler] of [
      ['pointerdown', 'onPointerDown'],
      ['pointerup', 'onPointerUp'],
      ['pointerleave', 'onPointerLeave'],
      ['pointercancel', 'onPointerCancel'],
    ] as const)
      element.addEventListener(event, event => getter()[handler](event))
    return element
  }
  const inc = trigger('increment')
  const dec = trigger('decrement')
  form.append(input, inc, dec, outside)
  document.body.append(form)
  service.start()
  const unmount = () => {
    service.stop()
    form.remove()
  }
  cleanups.push(unmount)
  const value = () => service.state.context.value
  const events = () => onValueChange.mock.calls.map(([details]) => details.value)
  return { service, inc, dec, outside, onValueChange, value, events, unmount }
}

function pointer(target: EventTarget, type: string, options: PointerEventInit = {}) {
  const event = new PointerEvent(type, {
    button: 0,
    pointerType: 'mouse',
    pointerId: 1,
    isPrimary: true,
    bubbles: type !== 'pointerleave',
    cancelable: true,
    ...options,
  })
  target.dispatchEvent(event)
  return event
}

describe('number-input shared spin cadence and lifecycle', () => {
  it('publishes explicit policy props to framework splitters', () => {
    expect(props).toContain('spinDelay')
    expect(props).toContain('spinInterval')
    expect(props).toContain('stopSpinOnPointerLeave')
  })

  it('preserves immediate tick and existing 300+50ms first-repeat defaults', async () => {
    const view = mount()
    pointer(view.inc, 'pointerdown')
    expect(view.events()).toEqual(['3'])
    await advance(349)
    expect(view.events()).toEqual(['3'])
    await advance(1)
    expect(view.events()).toEqual(['3', '4'])
    await advance(100)
    expect(view.events()).toEqual(['3', '4', '5', '6'])
    pointer(view.inc, 'pointerleave')
    await advance(1000)
    expect(view.events()).toEqual(['3', '4', '5', '6'])
    expect(view.service.state.value).toBe('focused')
  })

  it.each([
    { spinDelay: -1, spinInterval: 0 },
    { spinDelay: Number.NaN, spinInterval: Number.POSITIVE_INFINITY },
  ])('falls back to the default cadence for invalid policy %j', async (policy) => {
    const view = mount(policy)
    pointer(view.inc, 'pointerdown')
    await advance(349)
    expect(view.events()).toEqual(['3'])
    await advance(1)
    expect(view.events()).toEqual(['3', '4'])
  })

  it('supports zero delay with a positive interval', async () => {
    const view = mount({ spinDelay: 0, spinInterval: 100 })
    pointer(view.inc, 'pointerdown')
    await advance(99)
    expect(view.events()).toEqual(['3'])
    await advance(1)
    expect(view.events()).toEqual(['3', '4'])
  })

  it('supports the official 600+100ms first repeat and release outside', async () => {
    const view = mount(officialTiming)
    pointer(view.inc, 'pointerdown')
    expect(view.events()).toEqual(['3'])
    pointer(view.inc, 'pointerleave')
    // An unrelated pointer cannot cancel the held trigger.
    pointer(view.outside, 'pointerup', { pointerId: 99 })
    await advance(699)
    expect(view.events()).toEqual(['3'])
    await advance(1)
    expect(view.events()).toEqual(['3', '4'])
    await advance(150)
    expect(view.events()).toEqual(['3', '4', '5'])
    pointer(view.outside, 'pointerup')
    await advance(1000)
    expect(view.value()).toBe('5')
    expect(view.events()).toHaveLength(3)
    expect(view.service.state.value).toBe('focused')
  })

  it.each([
    ['0', 'inc', '1'],
    ['10', 'dec', '9'],
  ] as const)('repeats a controlled veto from boundary %s in the valid direction', async (value, direction, request) => {
    const view = mount({ ...officialTiming, value })
    pointer(view[direction], 'pointerdown')
    await advance(850)
    expect(view.events()).toEqual([request, request, request])
    expect(view.value()).toBe(value)
    pointer(view.outside, 'pointerup')
    await advance(1000)
    expect(view.events()).toHaveLength(3)
    expect(view.value()).toBe(value)
  })

  it.each([
    ['8', 'inc', '9', '10'],
    ['2', 'dec', '1', '0'],
  ] as const)('stops at the direction-specific bound for uncontrolled %s', async (value, direction, first, bound) => {
    const view = mount({ ...officialTiming, defaultValue: value })
    pointer(view[direction], 'pointerdown')
    await advance(2000)
    expect(view.events()).toEqual([first, bound])
    expect(view.value()).toBe(bound)
    expect(view.service.state.value).toBe('focused')
  })

  it('stops when an accepting controlled parent reaches the requested bound', async () => {
    const view = mount({ ...officialTiming, value: '8' }, true)
    pointer(view.inc, 'pointerdown')
    await advance(2000)
    expect(view.value()).toBe('10')
    expect(view.events()).toEqual(['9', '10'])
    expect(view.service.state.value).toBe('focused')
  })

  it.each(['disabled', 'readOnly'] as const)('ignores initially %s controls', async (key) => {
    const view = mount({ [key]: true })
    pointer(view.inc, 'pointerdown')
    await advance(2000)
    expect(view.events()).toEqual([])
    expect(view.value()).toBe('2')
    expect(view.service.state.value).toBe('idle')
  })

  it.each(['disabled', 'readOnly'] as const)('cancels an active press as soon as %s changes, before DOM updates', async (key) => {
    const view = mount(officialTiming)
    pointer(view.inc, 'pointerdown')
    await advance(750)
    expect(view.events()).toEqual(['3', '4'])
    view.service.setContext({ [key]: true })
    await advance(1000)
    expect(view.value()).toBe('4')
    expect(view.events()).toEqual(['3', '4'])
    expect(view.service.state.value).toBe('focused')
    view.service.setContext({ [key]: false })
    await advance(1000)
    expect(view.events()).toEqual(['3', '4'])
    pointer(view.inc, 'pointerdown')
    pointer(view.outside, 'pointerup')
    await advance(1000)
    expect(view.events()).toEqual(['3', '4', '5'])
  })

  it('cancels a touch pointer and ignores competing pointers', async () => {
    const view = mount(officialTiming)
    pointer(view.inc, 'pointerdown', { pointerType: 'touch', pointerId: 7 })
    pointer(view.outside, 'pointercancel', { pointerType: 'touch', pointerId: 8 })
    await advance(750)
    expect(view.events()).toEqual(['3', '4'])
    pointer(view.outside, 'pointercancel', { pointerType: 'touch', pointerId: 7 })
    await advance(1000)
    expect(view.events()).toEqual(['3', '4'])
    expect(view.service.state.value).toBe('focused')
  })

  it('cancels on window blur and allows rapid subsequent holds', async () => {
    const view = mount(officialTiming)
    pointer(view.inc, 'pointerdown')
    window.dispatchEvent(new Event('blur'))
    await advance(1000)
    expect(view.events()).toEqual(['3'])
    pointer(view.dec, 'pointerdown', { pointerId: 2 })
    await advance(99)
    pointer(view.outside, 'pointerup', { pointerId: 2 })
    pointer(view.inc, 'pointerdown', { pointerId: 3 })
    await advance(850)
    pointer(view.outside, 'pointerup', { pointerId: 3 })
    await advance(500)
    expect(view.events()).toEqual(['3', '2', '3', '4', '5'])
  })

  it('unmount stops repeating and a new owner starts a fresh hold', async () => {
    const first = mount(officialTiming)
    pointer(first.inc, 'pointerdown')
    await advance(750)
    first.unmount()
    const next = mount(officialTiming)
    pointer(next.inc, 'pointerdown', { pointerId: 2 })
    pointer(next.outside, 'pointerup', { pointerId: 1 })
    await advance(850)
    pointer(next.outside, 'pointerup', { pointerId: 2 })
    await advance(1000)
    expect(first.events()).toEqual(['3', '4'])
    expect(next.events()).toEqual(['3', '4', '5'])
  })

  it('ignores right and secondary pointer presses', async () => {
    const view = mount()
    pointer(view.inc, 'pointerdown', { button: 2 })
    pointer(view.inc, 'pointerdown', { isPrimary: false })
    await advance(1500)
    expect(view.events()).toEqual([])
  })

  it('spinOnPress=false remains a single immediate tick', async () => {
    const view = mount({ ...officialTiming, spinOnPress: false })
    pointer(view.inc, 'pointerdown')
    await advance(2000)
    expect(view.events()).toEqual(['3'])
    pointer(view.outside, 'pointerup')
    expect(view.service.state.value).toBe('focused')
  })

  it('preserves decimal step arithmetic while repeating', async () => {
    const view = mount({ ...officialTiming, defaultValue: '2.5', step: 0.5 })
    pointer(view.inc, 'pointerdown')
    await advance(850)
    pointer(view.outside, 'pointerup')
    expect(view.value()).toBe('4')
    expect(view.events()).toEqual(['3', '3.5', '4'])
  })
})
