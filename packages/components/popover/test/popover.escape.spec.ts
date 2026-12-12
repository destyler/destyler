import type { UserDefinedContext } from '../src/types'
import { trackDismissableElement } from '@destyler/dismissable'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { machine } from '../src/machine'

const cleanups: VoidFunction[] = []

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
})

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse())
    cleanup()
  vi.useRealTimers()
})

function element<T extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: T, id: string) {
  const node = document.createElement(tag)
  node.id = id
  parent.appendChild(node)
  return node
}

function mount(options: Partial<UserDefinedContext> = {}, parent = document.body, lazy = false) {
  const id = options.id ?? 'escape-test'
  const wrapper = element(parent, 'section', `wrapper:${id}`)
  const trigger = element(wrapper, 'button', `popover:${id}:trigger`)
  const positioner = element(wrapper, 'div', `popover:${id}:popper`)
  const content = element(positioner, 'div', `popover:${id}:content`)
  const inside = element(content, 'button', `inside:${id}`)
  inside.textContent = 'Inside'
  trigger.textContent = 'Open'
  content.hidden = true
  if (lazy)
    content.remove()
  const service = machine({ id, modal: false, portalled: false, autoFocus: false, ...options }).start()
  const subscription = service.subscribe((state) => {
    content.hidden = !state.matches('open')
    if (lazy && !content.hidden && !content.isConnected)
      positioner.appendChild(content)
  })
  cleanups.push(() => {
    service.stop()
    subscription()
    wrapper.remove()
  })
  return {
    content,
    trigger,
    inside,
    async open() {
      service.send('OPEN')
      await Promise.resolve()
    },
    isOpen: () => service.state.matches('open'),
  }
}

const escape = () => userEvent.keyboard('{Escape}')

describe('popover Escape while its outside frame is pending', () => {
  it('closes already mounted content before the first frame', async () => {
    const view = mount()
    view.trigger.focus()
    await view.open()
    view.inside.focus()
    expect(document.activeElement).toBe(view.inside)
    await escape()
    expect(view.isOpen()).toBe(false)
    expect(view.content.style.getPropertyValue('--layer-index')).toBe('')
    vi.advanceTimersToNextFrame()
    expect(document.activeElement).toBe(view.trigger)
  })

  it('closes the child Popover instead of a registered enclosing layer', async () => {
    const outer = element(document.body, 'div', 'parent-layer')
    const dismiss = vi.fn()
    const stop = trackDismissableElement(outer, { onDismiss: dismiss })
    cleanups.push(() => {
      stop()
      outer.remove()
    })
    const view = mount({}, outer)
    view.trigger.focus()
    await view.open()
    view.inside.focus()
    expect(document.activeElement).toBe(view.inside)
    await escape()
    expect(dismiss).not.toHaveBeenCalled()
    expect(view.isOpen()).toBe(false)
    expect(outer.style.getPropertyValue('--layer-index')).toBe('1')
  })

  it('honors closeOnEscape=false before the first frame', async () => {
    const onEscapeKeyDown = vi.fn()
    const view = mount({ closeOnEscape: false, onEscapeKeyDown })
    await view.open()
    view.inside.focus()
    await escape()
    expect(onEscapeKeyDown).toHaveBeenCalledTimes(1)
    expect(view.isOpen()).toBe(true)
  })

  it('honors onEscapeKeyDown preventDefault before the first frame', async () => {
    const onEscapeKeyDown = vi.fn((event: KeyboardEvent) => event.preventDefault())
    const view = mount({ onEscapeKeyDown })
    await view.open()
    view.inside.focus()
    await escape()
    expect(onEscapeKeyDown).toHaveBeenCalledTimes(1)
    expect(view.isOpen()).toBe(true)
  })

  it('falls back to deferred registration when the content mounts with the open state', async () => {
    const view = mount({}, document.body, true)
    await view.open()
    expect(view.content.style.getPropertyValue('--layer-index')).toBe('')
    vi.advanceTimersToNextFrame()
    view.inside.focus()
    await escape()
    expect(view.isOpen()).toBe(false)
  })

  it('preserves the two frame boundaries before observing outside focus', async () => {
    const outside = element(document.body, 'button', 'outside-focus')
    cleanups.push(() => outside.remove())
    const onFocusOutside = vi.fn()
    const view = mount({ onFocusOutside })
    await view.open()
    view.inside.focus()
    vi.advanceTimersToNextFrame()
    outside.focus()
    vi.advanceTimersToNextFrame()
    expect(onFocusOutside).not.toHaveBeenCalled()
    expect(view.isOpen()).toBe(true)
    await Promise.resolve()
    view.inside.focus()
    outside.focus()
    vi.advanceTimersToNextFrame()
    vi.advanceTimersToNextFrame()
    expect(onFocusOutside).toHaveBeenCalledTimes(1)
    expect(view.isOpen()).toBe(false)
    vi.advanceTimersToNextFrame()
    expect(document.activeElement).toBe(outside)
  })

  it('closes on a settled outside pointer without taking focus back', async () => {
    const outside = element(document.body, 'button', 'outside-pointer')
    outside.textContent = 'Outside pointer'
    cleanups.push(() => outside.remove())
    const onPointerDownOutside = vi.fn()
    const view = mount({ onPointerDownOutside })
    await view.open()
    vi.advanceTimersToNextFrame()
    vi.advanceTimersToNextFrame()
    // The pointerdown listener itself is attached on a timer after those frames.
    await new Promise(resolve => setTimeout(resolve, 0))
    await page.getByRole('button', { name: 'Outside pointer' }).click()
    vi.advanceTimersToNextFrame()
    expect(onPointerDownOutside).toHaveBeenCalledTimes(1)
    expect(view.isOpen()).toBe(false)
    vi.advanceTimersToNextFrame()
    expect(document.activeElement).toBe(outside)
  })

  it('does not restore the prior opening focus over rapidly reopened content', async () => {
    const view = mount()
    view.trigger.focus()
    await view.open()
    view.inside.focus()
    await escape()
    expect(view.isOpen()).toBe(false)
    await view.open()
    view.inside.focus()
    expect(document.activeElement).toBe(view.inside)
    vi.advanceTimersToNextFrame()
    expect(view.isOpen()).toBe(true)
    expect(document.activeElement).toBe(view.inside)
  })

  it('gives the most recently opened mounted sibling Escape', async () => {
    const older = mount({ id: 'older' })
    const newer = mount({ id: 'newer' })
    await older.open()
    await newer.open()
    newer.inside.focus()
    await escape()
    expect(older.isOpen()).toBe(true)
    expect(newer.isOpen()).toBe(false)
  })

  it('preserves activation order when the older sibling mounts on a frame', async () => {
    const onOlderEscape = vi.fn()
    const older = mount({ id: 'older', onEscapeKeyDown: onOlderEscape }, document.body, true)
    const newer = mount({ id: 'newer' })
    await older.open()
    await newer.open()
    vi.advanceTimersToNextFrame()
    expect(older.content.style.getPropertyValue('--layer-index')).toBe('1')
    expect(newer.content.style.getPropertyValue('--layer-index')).toBe('2')
    newer.inside.focus()
    await escape()
    expect(older.isOpen()).toBe(true)
    expect(newer.isOpen()).toBe(false)
    expect(onOlderEscape).not.toHaveBeenCalled()
    older.inside.focus()
    await escape()
    expect(onOlderEscape).toHaveBeenCalledTimes(1)
    expect(older.isOpen()).toBe(false)
  })
})
