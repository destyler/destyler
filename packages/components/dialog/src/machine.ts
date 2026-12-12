import type { MachineContext, MachineState, UserDefinedContext } from './types'
import { ariaHidden } from '@destyler/aria-hidden'
import { trackDismissableElement } from '@destyler/dismissable'
import { contains, getComputedStyle, isRootElement, raf } from '@destyler/dom'
import { trapFocus } from '@destyler/focus-trap'
import { preventBodyScroll } from '@destyler/remove-scroll'
import { compact, isControlled, resolveControllableOpen, withControllableProvided } from '@destyler/utils'
import { createMachine } from '@destyler/xstate'
import { dom } from './dom'

export function machine(userContext: UserDefinedContext) {
  // Phase 2: record user-provided `open` before compact drops undefined keys
  const ctx = compact(withControllableProvided(userContext as Record<string, unknown>, ['open'])) as typeof userContext
  const { initialOpen } = resolveControllableOpen(ctx)
  let focusSession = 0
  return createMachine<MachineContext, MachineState>(
    {
      id: 'dialog',
      initial: initialOpen ? 'open' : 'closed',

      context: {
        role: 'dialog',
        renderedElements: {
          title: true,
          description: true,
        },
        modal: true,
        trapFocus: true,
        preventScroll: true,
        closeOnInteractOutside: true,
        closeOnEscape: true,
        restoreFocus: true,
        ...ctx,
      },

      created: ['setAlertDialogProps'],

      watch: {
        open: ['toggleVisibility'],
        // Re-apply when role flips via controls/context after init
        role: ['setAlertDialogProps'],
      },

      states: {
        open: {
          entry: ['checkRenderedElements', 'syncZIndex'],
          activities: ['trackDismissableElement', 'trapFocus', 'preventScroll', 'hideContentBelow'],
          on: {
            'CONTROLLED.CLOSE': {
              target: 'closed',
            },
            'CLOSE': [
              {
                guard: 'isOpenControlled',
                actions: ['invokeOnClose'],
              },
              {
                target: 'closed',
                actions: ['invokeOnClose'],
              },
            ],
            'TOGGLE': [
              {
                guard: 'isOpenControlled',
                actions: ['invokeOnClose'],
              },
              {
                target: 'closed',
                actions: ['invokeOnClose'],
              },
            ],
          },
        },
        closed: {
          on: {
            'CONTROLLED.OPEN': {
              target: 'open',
            },
            'OPEN': [
              {
                guard: 'isOpenControlled',
                actions: ['invokeOnOpen'],
              },
              {
                target: 'open',
                actions: ['invokeOnOpen'],
              },
            ],
            'TOGGLE': [
              {
                guard: 'isOpenControlled',
                actions: ['invokeOnOpen'],
              },
              {
                target: 'open',
                actions: ['invokeOnOpen'],
              },
            ],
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
        trackDismissableElement(ctx, _evt, { send }) {
          const getContentEl = () => dom.getContentEl(ctx)
          return trackDismissableElement(getContentEl, {
            defer: true,
            // Mounted content can receive keyboard input before focus setup.
            registerImmediately: true,
            pointerBlocking: ctx.modal,
            exclude: [dom.getTriggerEl(ctx)],
            onInteractOutside(event) {
              ctx.onInteractOutside?.(event)
              if (!ctx.closeOnInteractOutside) {
                event.preventDefault()
              }
            },
            persistentElements: ctx.persistentElements,
            onFocusOutside: ctx.onFocusOutside,
            onPointerDownOutside: ctx.onPointerDownOutside,
            onEscapeKeyDown(event) {
              ctx.onEscapeKeyDown?.(event)
              if (!ctx.closeOnEscape) {
                event.preventDefault()
              }
            },
            onDismiss() {
              send({ type: 'CLOSE', src: 'interact-outside' })
            },
          })
        },
        preventScroll(ctx) {
          if (!ctx.preventScroll)
            return
          return preventBodyScroll(dom.getDoc(ctx))
        },
        trapFocus(ctx) {
          const session = ++focusSession
          if (!ctx.trapFocus || !ctx.modal)
            return
          const contentEl = () => dom.getContentEl(ctx)
          // Activation is deferred until the content mounts. Capture the opener
          // now, before a fast Tab (or a framework's autofocus) moves focus.
          const active = dom.getActiveElement(ctx)
          const opener = active && !isRootElement(active) && !contains(contentEl(), active) ? active : null
          const restoreFocus = !!ctx.restoreFocus
          let activated = false
          function getReturnFocus(activeAtActivation: HTMLElement | null) {
            // A deferred restore from a previous opening must not steal focus
            // if this same dialog has already reopened.
            if (session !== focusSession)
              return false
            const explicit = ctx.finalFocusEl?.()
            if (explicit)
              return explicit
            const target = opener ?? activeAtActivation
            if (!target?.isConnected || isRootElement(target) || target.matches(':disabled') || contains(contentEl(), target))
              return false
            return target
          }
          const stopTrap = trapFocus(contentEl, {
            preventScroll: true,
            returnFocusOnDeactivate: restoreFocus,
            initialFocus: ctx.initialFocusEl,
            onActivate() {
              activated = true
            },
            setReturnFocus: getReturnFocus,
          })
          return () => {
            stopTrap()
            // A mounted dialog can now close on Escape before the trap activates.
            // In that case the trap has no restore to run.
            if (!activated && restoreFocus) {
              dom.getWin(ctx).setTimeout(() => {
                const target = getReturnFocus(null)
                if (target)
                  target.focus({ preventScroll: true })
              })
            }
          }
        },
        hideContentBelow(ctx) {
          if (!ctx.modal)
            return
          const getElements = () => [dom.getContentEl(ctx)]
          return ariaHidden(getElements, { defer: true })
        },
      },
      actions: {
        setAlertDialogProps(ctx) {
          if (ctx.role !== 'alertdialog')
            return
          ctx.initialFocusEl ||= () => dom.getCloseTriggerEl(ctx)
          ctx.closeOnInteractOutside = false
        },
        checkRenderedElements(ctx) {
          raf(() => {
            ctx.renderedElements.title = !!dom.getTitleEl(ctx)
            ctx.renderedElements.description = !!dom.getDescriptionEl(ctx)
          })
        },
        syncZIndex(ctx) {
          raf(() => {
            // sync z-index of positioner with content
            const contentEl = dom.getContentEl(ctx)
            if (!contentEl)
              return

            const styles = getComputedStyle(contentEl)
            const elems = [dom.getPositionerEl(ctx), dom.getBackdropEl(ctx)]
            elems.forEach((node) => {
              node?.style.setProperty('--z-index', styles.zIndex)
            })
          })
        },
        invokeOnClose(ctx) {
          ctx.onOpenChange?.({ open: false })
        },
        invokeOnOpen(ctx) {
          ctx.onOpenChange?.({ open: true })
        },
        toggleVisibility(ctx, evt, { send }) {
          send({ type: ctx.open ? 'CONTROLLED.OPEN' : 'CONTROLLED.CLOSE', previousEvent: evt })
        },
      },
    },
  )
}
