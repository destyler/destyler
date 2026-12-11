import { afterEach, describe, expect, it, vi } from 'vitest'
import { geometryFixture } from './scroll-area-geometry.fixture'

let fixture: ReturnType<typeof geometryFixture> | undefined
afterEach(() => {
  fixture?.destroy()
  fixture = undefined
  vi.restoreAllMocks()
})

async function mount(options?: Parameters<typeof geometryFixture>[0]) {
  fixture = geometryFixture(options)
  await vi.waitFor(() => {
    expect(fixture!.measure('horizontal').hidden).toBe(false)
    expect(fixture!.measure('vertical').hidden).toBe(false)
  })
  return fixture
}

describe('scroll-area geometry', () => {
  it.each([
    ['horizontal', 1],
    ['vertical', 1],
    ['horizontal', 0.75],
    ['vertical', 0.75],
  ] as const)('maps rendered %s thumb travel to native scroll endpoints at scale %s', async (orientation, scale) => {
    const { viewport, thumbs, measure, service } = await mount({ scale })
    expect(viewport.clientWidth).toBe(200)
    expect(viewport.clientHeight).toBe(200)
    const thumb = thumbs[orientation]
    // Coordinates are simulated; browser layout and native scroll offsets are real.
    // The existing drag-lifetime spec covers actual trusted pointer capture.
    const captured = new Set<number>()
    vi.spyOn(thumb, 'setPointerCapture').mockImplementation((id) => {
      captured.add(id)
    })
    vi.spyOn(thumb, 'hasPointerCapture').mockImplementation(id => captured.has(id))
    vi.spyOn(thumb, 'releasePointerCapture').mockImplementation((id) => {
      captured.delete(id)
    })
    const start = measure(orientation)
    expect(start.max).toBe(200)
    expect(start.travel).toBeCloseTo(95 * scale, 3)
    const rect = thumb.getBoundingClientRect()
    const x = rect.x + rect.width / 2
    const y = rect.y + rect.height / 2
    const pointer = (type: string, distance = 0) => new PointerEvent(type, {
      pointerId: 1,
      clientX: x + (orientation === 'horizontal' ? distance : 0),
      clientY: y + (orientation === 'vertical' ? distance : 0),
      bubbles: true,
      cancelable: true,
    })
    thumb.dispatchEvent(pointer('pointerdown'))
    expect(service.getState().context.isDragging).toBe(true)
    document.dispatchEvent(pointer('pointermove', start.travel))
    await vi.waitFor(() => {
      const result = measure(orientation)
      expect(result.position).toBe(result.max)
      expect(result.endGap).toBeCloseTo(0, 1)
      expect(result.otherPosition).toBe(0)
    })
    document.dispatchEvent(pointer('pointermove', 0))
    await vi.waitFor(() => {
      const result = measure(orientation)
      expect(result.position).toBe(0)
      expect(result.startGap).toBeCloseTo(0, 1)
    })
    document.dispatchEvent(pointer('pointerup'))
    expect(captured.size).toBe(0)
    expect(service.getState().context.isDragging).toBe(false)
  })

  it('updates width-only child overflow, observes replacement children and releases observers on stop', async () => {
    const unobserve = vi.spyOn(ResizeObserver.prototype, 'unobserve')
    const disconnect = vi.spyOn(ResizeObserver.prototype, 'disconnect')
    const mutationDisconnect = vi.spyOn(MutationObserver.prototype, 'disconnect')
    const { child, content, measure, stop } = await mount()
    const remove = vi.spyOn(content, 'removeEventListener')
    child.style.width = '120px'
    child.style.height = '120px'
    await vi.waitFor(() => {
      expect(measure('horizontal').hidden).toBe(true)
      expect(measure('vertical').hidden).toBe(true)
    })
    child.style.width = '400px'
    await vi.waitFor(() => {
      expect(measure('horizontal').max).toBe(200)
      expect(measure('horizontal').ariaMax).toBe(200)
      expect(measure('horizontal').hidden).toBe(false)
      expect(measure('vertical').hidden).toBe(true)
    })
    const replacement = document.createElement('div')
    replacement.style.cssText = 'width:120px;height:120px'
    child.replaceWith(replacement)
    await vi.waitFor(() => {
      expect(unobserve).toHaveBeenCalledWith(child)
      expect(measure('horizontal').hidden).toBe(true)
    })
    replacement.style.width = '360px'
    await vi.waitFor(() => {
      expect(measure('horizontal').ariaMax).toBe(160)
      expect(measure('horizontal').hidden).toBe(false)
    })
    stop()
    expect(disconnect).toHaveBeenCalledTimes(1)
    expect(mutationDisconnect).toHaveBeenCalledTimes(1)
    for (const type of ['transitionend', 'transitioncancel', 'animationend', 'animationcancel'])
      expect(remove).toHaveBeenCalledWith(type, expect.any(Function), true)
  })

  it('refreshes transformed overflow at a real CSS transition end without a box resize', async () => {
    const { child, measure } = await mount()
    child.style.width = '120px'
    child.style.height = '120px'
    await vi.waitFor(() => expect(measure('horizontal').hidden).toBe(true))
    const startWidth = child.offsetWidth
    child.style.transition = 'transform 100ms linear'
    const ended = vi.fn()
    child.addEventListener('transitionend', ended)
    // Force the untransformed start value to participate in this transition.
    expect(getComputedStyle(child).transform).toBe('none')
    child.style.transform = 'scale(3)'
    await vi.waitFor(() => {
      expect(ended).toHaveBeenCalledTimes(1)
      expect(child.offsetWidth).toBe(startWidth)
      expect(measure('horizontal').max).toBe(160)
      expect(measure('horizontal').ariaMax).toBe(160)
      expect(measure('horizontal').hidden).toBe(false)
    })
  })

  it('does not create per-child resize observers for a virtual collection', async () => {
    const observe = vi.spyOn(ResizeObserver.prototype, 'observe')
    fixture = geometryFixture({ virtual: { count: 1000, itemSize: 50 } })
    await vi.waitFor(() => expect(observe).toHaveBeenCalledWith(fixture!.content))
    expect(observe).toHaveBeenCalledWith(fixture.viewport)
    expect(observe).not.toHaveBeenCalledWith(fixture.child)
  })
})
