import type { NormalizeProps, PropTypes } from '@destyler/types'
import type { Orientation, VirtualScrollOptions } from '../src/types'
import { connect } from '../src/connect'
import { machine } from '../src/machine'

const normalize = { element: (value: unknown) => value } as NormalizeProps<PropTypes>

export function geometryFixture(options: { scale?: number, virtual?: VirtualScrollOptions } = {}) {
  const root = document.createElement('div')
  root.style.cssText = 'width: 200px; height: 200px; transform-origin: top left'
  if (options.scale)
    root.style.transform = `scale(${options.scale})`
  root.innerHTML = `
    <div data-fixture-viewport><div data-fixture-content><div data-fixture-child></div></div></div>
    <div data-fixture-track-y><div data-fixture-thumb-y></div></div>
    <div data-fixture-track-x><div data-fixture-thumb-x></div></div>
    <div data-fixture-corner></div>
  `
  document.body.append(root)
  const element = (name: string) => root.querySelector<HTMLElement>(`[data-fixture-${name}]`)!
  const viewport = element('viewport')
  const content = element('content')
  const child = element('child')
  const corner = element('corner')
  const tracks = { horizontal: element('track-x'), vertical: element('track-y') }
  const thumbs = { horizontal: element('thumb-x'), vertical: element('thumb-y') }
  child.style.cssText = 'width: 400px; height: 400px; transform-origin: top left'
  // A content wrapper auto-sizes its height but retains its parent width.
  // The actual browser layout, not fixture-overridden measurements, determines overflow.
  const service = machine({ id: 'geometry-test', type: 'always', virtual: options.virtual })
  const api = () => connect(service.getState(), service.send, normalize)
  const apply = (node: HTMLElement, props: ReturnType<ReturnType<typeof api>['getRootProps']>) => {
    const { style, ...attributes } = props
    if (style)
      Object.assign(node.style, style)
    for (const [name, value] of Object.entries(attributes)) {
      if (typeof value === 'function')
        continue
      if (value === undefined || value === null || value === false)
        node.removeAttribute(name)
      else
        node.setAttribute(name, value === true ? '' : String(value))
    }
  }
  const axes = ['horizontal', 'vertical'] as const
  const render = () => {
    const current = api()
    apply(root, current.getRootProps())
    apply(viewport, current.getViewportProps())
    apply(content, current.getContentProps())
    apply(corner, current.getCornerProps())
    for (const orientation of axes) {
      apply(tracks[orientation], current.getScrollbarProps({ orientation }))
      apply(thumbs[orientation], current.getThumbProps({ orientation }))
    }
  }
  service.start()
  render()
  const unsubscribe = service.subscribe(render)
  root.addEventListener('pointerenter', event => api().getRootProps().onPointerEnter!(event as any))
  root.addEventListener('pointerleave', event => api().getRootProps().onPointerLeave!(event as any))
  viewport.addEventListener('scroll', event => api().getViewportProps().onScroll!(event as any))
  for (const orientation of axes) {
    tracks[orientation].addEventListener('pointerdown', event => api().getScrollbarProps({ orientation }).onPointerDown!(event as any))
    thumbs[orientation].addEventListener('pointerdown', event => api().getThumbProps({ orientation }).onPointerDown!(event as any))
  }
  const measure = (orientation: Orientation) => {
    const vertical = orientation === 'vertical'
    const track = tracks[orientation].getBoundingClientRect()
    const thumb = thumbs[orientation].getBoundingClientRect()
    return {
      travel: vertical ? track.height - thumb.height : track.width - thumb.width,
      position: vertical ? viewport.scrollTop : viewport.scrollLeft,
      otherPosition: vertical ? viewport.scrollLeft : viewport.scrollTop,
      max: vertical ? viewport.scrollHeight - viewport.clientHeight : viewport.scrollWidth - viewport.clientWidth,
      endGap: vertical ? track.bottom - thumb.bottom : track.right - thumb.right,
      startGap: vertical ? thumb.top - track.top : thumb.left - track.left,
      hidden: tracks[orientation].hidden,
      ariaMax: Number(tracks[orientation].getAttribute('aria-valuemax')),
    }
  }
  const stop = () => {
    unsubscribe()
    service.stop()
  }
  const destroy = () => {
    stop()
    root.remove()
  }
  return { root, viewport, content, child, tracks, thumbs, corner, service, api, measure, stop, destroy }
}
