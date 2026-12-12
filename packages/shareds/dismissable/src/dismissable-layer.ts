import type { FocusOutsideEvent, InteractOutsideHandlers, PointerDownOutsideEvent } from '@destyler/interact-outside'
import type { MaybeFunction } from '@destyler/utils'
import type { Layer } from './layer-stack'
import { contains, getEventTarget, isHTMLElement, raf } from '@destyler/dom'
import { trackInteractOutside } from '@destyler/interact-outside'
import { isFunction } from '@destyler/utils'
import { trackEscapeKeydown } from './escape-keydown'
import { layerStack } from './layer-stack'
import { assignPointerEventToLayers, clearPointerEvent, disablePointerEventsOutside } from './pointer-event-outside'

type MaybeElement = HTMLElement | null
type Container = MaybeElement | Array<MaybeElement>
type NodeOrFn = MaybeFunction<MaybeElement>

const handledEscapeEvents = new WeakSet<KeyboardEvent>()

export interface DismissableElementHandlers extends InteractOutsideHandlers {
  /**
   * Function called when the escape key is pressed
   */
  onEscapeKeyDown?: ((event: KeyboardEvent) => void) | undefined
}

export interface PersistentElementOptions {
  /**
   * Returns the persistent elements that:
   * - should not have pointer-events disabled
   * - should not trigger the dismiss event
   */
  persistentElements?: Array<() => Element | null> | undefined
}

export interface DismissableElementOptions extends DismissableElementHandlers, PersistentElementOptions {
  /**
   * Whether to log debug information
   */
  debug?: boolean | undefined
  /**
   * Whether to block pointer events outside the dismissable element
   */
  pointerBlocking?: boolean | undefined
  /**
   * Function called when the dismissable element is dismissed
   */
  onDismiss: VoidFunction
  /**
   * Exclude containers from the interact outside event
   */
  exclude?: MaybeFunction<Container> | undefined
  /**
   * Defer the interact outside event to the next frame
   */
  defer?: boolean | undefined
  /** Register already-mounted content immediately without advancing deferred outside handlers or body pointer blocking. */
  registerImmediately?: boolean | undefined
}

function trackDismissableElementImpl(node: MaybeElement, options: DismissableElementOptions, order: number, deferSideEffects = false) {
  if (!node) {
    throw new Error('[@destyler/dismissable] node is `null` or `undefined`')
  }

  const { onDismiss, pointerBlocking, exclude: excludeContainers, debug } = options

  const layer: Layer = { dismiss: onDismiss, node, pointerBlocking }

  layerStack.add(layer, order)
  assignPointerEventToLayers()

  function onPointerDownOutside(event: PointerDownOutsideEvent) {
    const target = getEventTarget(event.detail.originalEvent)
    if (layerStack.isBelowPointerBlockingLayer(node!) || layerStack.isInBranch(target))
      return
    options.onPointerDownOutside?.(event)
    options.onInteractOutside?.(event)
    if (event.defaultPrevented)
      return
    if (debug) {
      // eslint-disable-next-line no-console
      console.log('onPointerDownOutside:', event.detail.originalEvent)
    }
    onDismiss?.()
  }

  function onFocusOutside(event: FocusOutsideEvent) {
    const target = getEventTarget(event.detail.originalEvent)
    if (layerStack.isInBranch(target))
      return
    options.onFocusOutside?.(event)
    options.onInteractOutside?.(event)
    if (event.defaultPrevented)
      return
    if (debug) {
      // eslint-disable-next-line no-console
      console.log('onFocusOutside:', event.detail.originalEvent)
    }
    onDismiss?.()
  }

  function onEscapeKeyDown(event: KeyboardEvent) {
    if (handledEscapeEvents.has(event) || !layerStack.isTopMost(node!))
      return
    // An external preventDefault vetoes dismissal, not the callback. Track
    // layer ownership separately so the same event cannot reach a newly exposed layer.
    handledEscapeEvents.add(event)
    options.onEscapeKeyDown?.(event)
    if (!event.defaultPrevented && onDismiss) {
      event.preventDefault()
      onDismiss()
    }
  }

  function exclude(target: Element) {
    if (!node)
      return false
    const containers = typeof excludeContainers === 'function' ? excludeContainers() : excludeContainers
    const _containers = Array.isArray(containers) ? containers : [containers]
    const persistentElements = options.persistentElements?.map(fn => fn()).filter(isHTMLElement)
    if (persistentElements)
      _containers.push(...persistentElements)
    return _containers.some(node => contains(node, target)) || layerStack.isInNestedLayer(node, target)
  }

  function watchOutside() {
    return trackInteractOutside(node, { exclude, onFocusOutside, onPointerDownOutside, defer: options.defer })
  }

  function atOriginalFrame(register: () => VoidFunction | undefined) {
    let cleanup: VoidFunction | undefined
    const cancel = raf(() => {
      cleanup = register()
    })
    return () => {
      cancel()
      cleanup?.()
    }
  }

  const blockPointerEvents = () => disablePointerEventsOutside(node, options.persistentElements)
  const cleanups = [
    pointerBlocking ? (deferSideEffects ? atOriginalFrame(blockPointerEvents) : blockPointerEvents()) : undefined,
    trackEscapeKeydown(node, onEscapeKeyDown),
    deferSideEffects ? atOriginalFrame(watchOutside) : watchOutside(),
  ]

  return () => {
    layerStack.remove(node!)
    // re-assign pointer event to remaining layers
    assignPointerEventToLayers()
    // remove pointer event from removed layer
    clearPointerEvent(node!)
    cleanups.forEach(fn => fn?.())
  }
}

export function trackDismissableElement(nodeOrFn: NodeOrFn, options: DismissableElementOptions) {
  const order = layerStack.reserveOrder()
  if (options.registerImmediately) {
    const node = isFunction(nodeOrFn) ? nodeOrFn() : nodeOrFn
    if (node?.isConnected)
      return trackDismissableElementImpl(node, options, order, options.defer)
  }
  const { defer } = options
  const func = defer ? raf : (v: any) => v()
  const cleanups: (VoidFunction | undefined)[] = []
  cleanups.push(
    func(() => {
      const node = isFunction(nodeOrFn) ? nodeOrFn() : nodeOrFn
      cleanups.push(trackDismissableElementImpl(node, options, order))
    }),
  )
  return () => {
    cleanups.forEach(fn => fn?.())
  }
}

export function trackDismissableBranch(nodeOrFn: NodeOrFn, options: { defer?: boolean } = {}) {
  const { defer } = options
  const func = defer ? raf : (v: any) => v()
  const cleanups: (VoidFunction | undefined)[] = []

  cleanups.push(
    func(() => {
      const node = isFunction(nodeOrFn) ? nodeOrFn() : nodeOrFn
      if (!node) {
        throw new Error('[@destyler/dismissable] branch node is `null` or `undefined`')
      }
      layerStack.addBranch(node)
      cleanups.push(() => {
        layerStack.removeBranch(node)
      })
    }),
  )

  return () => {
    cleanups.forEach(fn => fn?.())
  }
}
