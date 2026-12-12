import type { UserDefinedContext } from '../src/types'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { machine } from '../src/machine'

const cleanups: (() => void)[] = []

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout'] })
})

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse())
    cleanup()
  await vi.runOnlyPendingTimersAsync()
  vi.useRealTimers()
})

function button(root: ParentNode, label: string) {
  const el = document.createElement('button')
  el.textContent = label
  root.appendChild(el)
  return el
}

function mount(options: Partial<UserDefinedContext> = {}, root: Document | ShadowRoot = document) {
  const parent = root === document ? document.body : root
  const host = document.createElement('section')
  parent.appendChild(host)
  const id = options.id ?? 'focus-test'
  const opener = button(host, 'External opener')
  const neighbor = button(host, 'Neighbor')
  const content = document.createElement('div')
  content.id = `dialog:${id}:content`
  content.tabIndex = -1
  content.hidden = !options.defaultOpen
  host.appendChild(content)
  const inside = button(content, 'Inside')
  const service = machine({ id, getRootNode: () => root, ...options })
  service.start()
  cleanups.push(() => {
    service.stop()
    host.remove()
  })
  function open() {
    content.hidden = false
    service.send('OPEN')
  }
  function close() {
    service.send('CLOSE')
    content.hidden = true
  }
  return { service, opener, neighbor, inside, content, open, close }
}

async function activateTrap() {
  vi.advanceTimersToNextFrame()
  await Promise.resolve()
}

describe('dialog restores the element focused at open, not at deferred activation', () => {
  it('closes on Escape and restores the opener before the first animation frame', async () => {
    const view = mount()
    view.opener.focus()
    view.open()
    expect(view.content.style.getPropertyValue('--layer-index')).toBe('1')
    expect(document.body.hasAttribute('data-inert')).toBe(false)
    view.inside.focus()
    await userEvent.keyboard('{Escape}')
    expect(view.service.state.matches('closed')).toBe(true)
    view.content.hidden = true
    await vi.advanceTimersByTimeAsync(1)
    expect(document.activeElement).toBe(view.opener)
    await activateTrap()
    expect(document.body.hasAttribute('data-inert')).toBe(false)
  })

  it('returns focus after the user already reached content before activation', async () => {
    const view = mount()
    view.opener.focus()
    view.open()
    view.inside.focus()
    await activateTrap()
    expect(document.activeElement).toBe(view.inside)
    view.close()
    await vi.advanceTimersByTimeAsync(1)
    expect(document.activeElement).toBe(view.opener)
  })

  it('uses the real controlled external opener, not a neighbor reached by early Tab', async () => {
    const view = mount({ open: false })
    view.opener.focus()
    view.content.hidden = false
    view.service.setContext({ open: true })
    await Promise.resolve()
    expect(view.service.state.matches('open')).toBe(true)
    view.neighbor.focus()
    await activateTrap()
    view.service.setContext({ open: false })
    await Promise.resolve()
    view.content.hidden = true
    await vi.advanceTimersByTimeAsync(1)
    expect(document.activeElement).toBe(view.opener)
  })

  it('preserves an explicit final target and resolves it at close', async () => {
    const getFinalFocus = vi.fn((): HTMLElement | null => null)
    const view = mount({ finalFocusEl: getFinalFocus })
    view.opener.focus()
    view.open()
    view.inside.focus()
    await activateTrap()
    expect(getFinalFocus).not.toHaveBeenCalled()
    getFinalFocus.mockReturnValue(view.neighbor)
    view.close()
    await vi.advanceTimersByTimeAsync(1)
    expect(document.activeElement).toBe(view.neighbor)
  })

  it('does not redirect focus with restoreFocus disabled', async () => {
    const getFinalFocus = vi.fn(() => null)
    const view = mount({ restoreFocus: false, finalFocusEl: getFinalFocus })
    view.opener.focus()
    view.open()
    await activateTrap()
    view.close()
    view.neighbor.focus()
    await vi.advanceTimersByTimeAsync(1)
    expect(document.activeElement).toBe(view.neighbor)
    expect(getFinalFocus).not.toHaveBeenCalled()
  })

  it('does not return focus into initially open content when there is no opener', async () => {
    const view = mount({ defaultOpen: true })
    view.inside.focus()
    await activateTrap()
    const leakedFocus = vi.fn()
    view.inside.addEventListener('focus', leakedFocus)
    view.close()
    await vi.advanceTimersByTimeAsync(1)
    expect(leakedFocus).not.toHaveBeenCalled()
  })

  it.each(['removed', 'disabled'] as const)('does not focus a %s opener or an incidental activation target', async (condition) => {
    const view = mount()
    view.opener.focus()
    view.open()
    view.neighbor.focus()
    await activateTrap()
    if (condition === 'disabled')
      view.opener.disabled = true
    else
      view.opener.remove()
    const accidentalReturn = vi.fn()
    view.neighbor.addEventListener('focus', accidentalReturn)
    view.close()
    await vi.advanceTimersByTimeAsync(1)
    expect(accidentalReturn).not.toHaveBeenCalled()
  })

  it('does not steal focus when the same dialog reopens before pending restoration', async () => {
    const view = mount()
    view.opener.focus()
    view.open()
    await activateTrap()
    const staleReturn = vi.fn()
    view.opener.addEventListener('focus', staleReturn)
    view.close()
    view.open()
    view.inside.focus()
    await vi.advanceTimersByTimeAsync(1)
    expect(staleReturn).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(view.inside)
    await activateTrap()
    expect(document.activeElement).toBe(view.inside)
  })

  it('restores a nested dialog to its launcher in the outer dialog', async () => {
    const outer = mount({ id: 'outer' })
    const inner = mount({ id: 'inner' })
    outer.content.appendChild(inner.opener)
    outer.opener.focus()
    outer.open()
    await activateTrap()
    inner.opener.focus()
    inner.open()
    inner.inside.focus()
    await activateTrap()
    inner.close()
    await vi.advanceTimersByTimeAsync(1)
    expect(document.activeElement).toBe(inner.opener)
    outer.close()
    await vi.advanceTimersByTimeAsync(1)
    expect(document.activeElement).toBe(outer.opener)
  })

  it('captures the opener from the dialog shadow root', async () => {
    const shadowHost = document.createElement('div')
    document.body.appendChild(shadowHost)
    cleanups.push(() => shadowHost.remove())
    const root = shadowHost.attachShadow({ mode: 'open' })
    const view = mount({}, root)
    view.opener.focus()
    view.open()
    view.inside.focus()
    await activateTrap()
    view.close()
    await vi.advanceTimersByTimeAsync(1)
    expect(root.activeElement).toBe(view.opener)
  })
})
