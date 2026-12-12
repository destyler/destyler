import type { MachineContext, MachineState, UserDefinedContext } from './types'
import { ariaHidden } from '@destyler/aria-hidden'
import { trackDismissableElement } from '@destyler/dismissable'
import { getInitialFocus, proxyTabFocus, raf } from '@destyler/dom'
import { trapFocus } from '@destyler/focus-trap'
import { getPlacement } from '@destyler/popper'
import { preventBodyScroll } from '@destyler/remove-scroll'
import { compact, isControlled, resolveControllableOpen, withControllableProvided } from '@destyler/utils'
import { ActionTypes, createMachine } from '@destyler/xstate'
import { dom } from './dom'

export function machine(userContext: UserDefinedContext) {
  const ctx = compact(withControllableProvided(userContext as Record<string, unknown>, ['open'])) as typeof userContext
  const { initialOpen } = resolveControllableOpen(ctx)
  const renderedElementChecks = new WeakMap<MachineContext, { cancel?: VoidFunction }>()
  const pendingFocus = new WeakMap<MachineContext, VoidFunction>()

  function clearPendingFocus(ctx: MachineContext) {
    pendingFocus.get(ctx)?.()
    pendingFocus.delete(ctx)
  }

  function scheduleFocus(ctx: MachineContext, focus: VoidFunction) {
    pendingFocus.set(ctx, raf(() => {
      pendingFocus.delete(ctx)
      focus()
    }))
  }
  return createMachine<MachineContext, MachineState>(
    {
      id: 'popover',
      initial: initialOpen ? 'open' : 'closed',
      context: {
        closeOnInteractOutside: true,
        closeOnEscape: true,
        autoFocus: true,
        modal: false,
        portalled: true,
        positioning: {
          placement: 'bottom',
          ...ctx.positioning,
        },
        currentPlacement: undefined,
        ...ctx,
        renderedElements: {
          title: true,
          description: true,
        },
      },

      computed: {
        currentPortalled: ctx => !!ctx.modal || !!ctx.portalled,
      },

      watch: {
        open: ['toggleVisibility'],
      },

      activities: ['trackRenderedElements'],
      entry: ['checkRenderedElements'],
      exit: ['clearPendingFocus'],

      states: {
        closed: {
          activities: ['trackRenderedElements'],
          on: {
            'CONTROLLED.OPEN': {
              target: 'open',
              actions: ['setInitialFocus'],
            },
            'TOGGLE': [
              {
                guard: 'isOpenControlled',
                actions: ['invokeOnOpen'],
              },
              {
                target: 'open',
                actions: ['invokeOnOpen', 'setInitialFocus'],
              },
            ],
            'OPEN': [
              {
                guard: 'isOpenControlled',
                actions: ['invokeOnOpen'],
              },
              {
                target: 'open',
                actions: ['invokeOnOpen', 'setInitialFocus'],
              },
            ],
          },
        },

        open: {
          activities: [
            'trackRenderedElements',
            'trapFocus',
            'preventScroll',
            'hideContentBelow',
            'trackPositioning',
            'trackDismissableElement',
            'proxyTabFocus',
          ],
          on: {
            'CONTROLLED.CLOSE': {
              target: 'closed',
              actions: ['setFinalFocus'],
            },
            'CLOSE': [
              {
                guard: 'isOpenControlled',
                actions: ['invokeOnClose'],
              },
              {
                target: 'closed',
                actions: ['invokeOnClose', 'setFinalFocus'],
              },
            ],
            'TOGGLE': [
              {
                guard: 'isOpenControlled',
                actions: ['invokeOnClose'],
              },
              {
                target: 'closed',
                actions: ['clearPendingFocus', 'invokeOnClose'],
              },
            ],
            'POSITIONING.SET': {
              actions: 'reposition',
            },
          },
        },
      },
    },
    {
      guards: {
        // Phase 3 HARD: stamped prop presence only (#103)
        isOpenControlled: ctx => isControlled(ctx, 'open'),
      },
      activities: {
        trackRenderedElements(ctx, evt, meta) {
          // Root ownership starts before startup actions and stays separate for
          // each run, including a restart inside an action override.
          if (evt.type === ActionTypes.Start)
            renderedElementChecks.set(ctx, {})
          const checks = renderedElementChecks.get(ctx)!
          // The root entry already checks once on startup. Only accepted opens
          // refresh the snapshot; closing can leave content mounted for an exit.
          if (meta.state.matches('open') && evt.type !== ActionTypes.Init)
            meta.getAction('checkRenderedElements')?.(ctx, evt, meta)
          return () => {
            checks.cancel?.()
            delete checks.cancel
          }
        },
        trackPositioning(ctx) {
          ctx.currentPlacement = ctx.positioning.placement
          const anchorEl = dom.getAnchorEl(ctx) ?? dom.getTriggerEl(ctx)
          const getPositionerEl = () => dom.getPositionerEl(ctx)
          return getPlacement(anchorEl, getPositionerEl, {
            ...ctx.positioning,
            defer: true,
            onComplete(data) {
              ctx.currentPlacement = data.placement
            },
          })
        },
        trackDismissableElement(ctx, _evt, { send }) {
          const getContentEl = () => dom.getContentEl(ctx)
          let restoreFocus = true
          return trackDismissableElement(getContentEl, {
            pointerBlocking: ctx.modal,
            exclude: dom.getTriggerEl(ctx),
            defer: true,
            // Let a mounted inline layer own Escape before its outside listeners are ready.
            registerImmediately: !ctx.modal && !ctx.portalled,
            onEscapeKeyDown(event) {
              ctx.onEscapeKeyDown?.(event)
              if (ctx.closeOnEscape)
                return
              event.preventDefault()
            },
            onInteractOutside(event) {
              ctx.onInteractOutside?.(event)
              if (event.defaultPrevented)
                return
              restoreFocus = !(event.detail.focusable || event.detail.contextmenu)
              if (!ctx.closeOnInteractOutside) {
                event.preventDefault()
              }
            },
            onPointerDownOutside: ctx.onPointerDownOutside,
            onFocusOutside: ctx.onFocusOutside,
            persistentElements: ctx.persistentElements,
            onDismiss() {
              send({ type: 'CLOSE', src: 'interact-outside', restoreFocus })
            },
          })
        },
        proxyTabFocus(ctx) {
          if (ctx.modal || !ctx.portalled)
            return
          const getContentEl = () => dom.getContentEl(ctx)
          return proxyTabFocus(getContentEl, {
            triggerElement: dom.getTriggerEl(ctx),
            defer: true,
            onFocus(el) {
              el.focus({ preventScroll: true })
            },
          })
        },
        hideContentBelow(ctx) {
          if (!ctx.modal)
            return
          const getElements = () => [dom.getContentEl(ctx), dom.getTriggerEl(ctx)]
          return ariaHidden(getElements, { defer: true })
        },
        preventScroll(ctx) {
          if (!ctx.modal)
            return
          return preventBodyScroll(dom.getDoc(ctx))
        },
        trapFocus(ctx) {
          if (!ctx.modal)
            return
          const contentEl = () => dom.getContentEl(ctx)
          return trapFocus(contentEl, {
            initialFocus: () =>
              getInitialFocus({
                root: dom.getContentEl(ctx),
                getInitialEl: ctx.initialFocusEl,
                enabled: ctx.autoFocus,
              }),
          })
        },
      },
      actions: {
        reposition(ctx, evt) {
          const anchorEl = dom.getAnchorEl(ctx) ?? dom.getTriggerEl(ctx)
          const getPositionerEl = () => dom.getPositionerEl(ctx)
          getPlacement(anchorEl, getPositionerEl, {
            ...ctx.positioning,
            ...evt.options,
            defer: true,
            listeners: false,
            onComplete(data) {
              ctx.currentPlacement = data.placement
            },
          })
        },
        checkRenderedElements(ctx) {
          const checks = renderedElementChecks.get(ctx) ?? {}
          renderedElementChecks.set(ctx, checks)
          checks.cancel?.()
          checks.cancel = raf(() => {
            delete checks.cancel
            Object.assign(ctx.renderedElements, {
              title: !!dom.getTitleEl(ctx),
              description: !!dom.getDescriptionEl(ctx),
            })
          })
        },
        clearPendingFocus,
        setInitialFocus(ctx) {
          clearPendingFocus(ctx)
          // handoff to `trapFocus` activity for initial focus
          if (ctx.modal)
            return
          scheduleFocus(ctx, () => {
            const element = getInitialFocus({
              root: dom.getContentEl(ctx),
              getInitialEl: ctx.initialFocusEl,
              enabled: ctx.autoFocus,
            })
            element?.focus({ preventScroll: true })
          })
        },
        setFinalFocus(ctx, evt) {
          clearPendingFocus(ctx)
          const restoreFocus = evt.restoreFocus ?? evt.previousEvent?.restoreFocus
          if (restoreFocus != null && !restoreFocus)
            return
          scheduleFocus(ctx, () => {
            const element = dom.getTriggerEl(ctx)
            element?.focus({ preventScroll: true })
          })
        },
        invokeOnOpen(ctx) {
          ctx.onOpenChange?.({ open: true })
        },
        invokeOnClose(ctx) {
          ctx.onOpenChange?.({ open: false })
        },
        toggleVisibility(ctx, evt, { send }) {
          send({ type: ctx.open ? 'CONTROLLED.OPEN' : 'CONTROLLED.CLOSE', previousEvent: evt })
        },
      },
    },
  )
}
