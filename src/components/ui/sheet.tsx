'use client'

import { Dialog as SheetPrimitive } from 'radix-ui'
import type * as React from 'react'
import { createContext, use, useCallback, useEffect, useState, useSyncExternalStore } from 'react'

import { CloseButtonIcon, closeButtonClassName } from '@/components/ui/close-button'
import {
  DIALOG_BODY_VIEWPORT_CLASS,
  keepFocusFromBehind,
  keepOpenOnToast,
  ModalOpenContext,
  OVERLAY_SCRIM_CLASS,
  useSecondPressGuard,
} from '@/components/ui/dialog-shared'
import { ScrollArea } from '@/components/ui/scroll-area'
import { useSheetPull } from '@/components/ui/use-sheet-pull'
import { useReturnFocus } from '@/hooks/useReturnFocus'
import { cn } from '@/lib/utils'

// PERF: hoisted from an inline string in render — twMerge then only re-parses
// the caller's `className` rather than this whole base on every render.
//
// `flex flex-col overflow-hidden` and the padding are baked into the base so
// consumers can drop a `<SheetBody>` slot and get a properly height-constrained
// scrollable region without re-stating padding / overflow at every call
// site — mirrors the DialogContent shape in `./dialog-shared.ts`. The padding
// is the view's gutter (`--pane-gutter`), so a sheet's text starts where the
// view's does.
//
// A closed sheet takes no taps: until it unmounts it can still sit where it
// was open (a busy main thread starts its exit late, and it springs back once
// the exit ends), and a row there took the tap meant for the view below.
const SHEET_CONTENT_BASE =
  'fixed z-50 flex flex-col overflow-hidden gap-4 bg-popover text-popover-foreground outline-none p-(--pane-gutter) shadow-(--shadow-overlay) transition ease-in-out data-[state=closed]:pointer-events-none data-[state=closed]:animate-out data-[state=closed]:duration-moderate data-[state=open]:animate-in data-[state=open]:duration-moderate'

const SHEET_GROUND =
  '[data-slot="sheet-content"], [data-slot="sheet-header"], [data-slot="sheet-footer"], [data-slot="scroll-area-viewport"]'

// What closes the sheet.
const SheetCloseContext = createContext<() => void>(() => {})

function Sheet({ onOpenChange, ...props }: React.ComponentProps<typeof SheetPrimitive.Root>) {
  // An uncontrolled sheet's state, kept here; a controlled sheet's `open` wins.
  const [uncontrolledOpen, setUncontrolledOpen] = useState(props.defaultOpen ?? false)
  const open = props.open ?? uncontrolledOpen
  const change = useCallback(
    (next: boolean) => {
      setUncontrolledOpen(next)
      onOpenChange?.(next)
    },
    [onOpenChange],
  )
  const close = useCallback(() => change(false), [change])
  return (
    <ModalOpenContext value={open}>
      <SheetCloseContext value={close}>
        <SheetPrimitive.Root data-slot="sheet" {...props} open={open} onOpenChange={change} />
      </SheetCloseContext>
    </ModalOpenContext>
  )
}
Sheet.displayName = 'Sheet'

function SheetTrigger({ ...props }: React.ComponentProps<typeof SheetPrimitive.Trigger>) {
  return <SheetPrimitive.Trigger data-slot="sheet-trigger" {...props} />
}
SheetTrigger.displayName = 'SheetTrigger'

function SheetPortal({ ...props }: React.ComponentProps<typeof SheetPrimitive.Portal>) {
  return <SheetPrimitive.Portal data-slot="sheet-portal" {...props} />
}
SheetPortal.displayName = 'SheetPortal'

const SheetOverlay = ({
  ref,
  className,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Overlay>) => (
  <SheetPrimitive.Overlay
    ref={ref}
    data-slot="sheet-overlay"
    className={cn(OVERLAY_SCRIM_CLASS, className)}
    {...props}
  />
)

SheetOverlay.displayName = 'SheetOverlay'

// A count, not a flag: one sheet stacked on another must not clear the other's mark.
let openBottomSheets = 0
const bottomSheetListeners = new Set<() => void>()

function subscribeBottomSheets(listener: () => void): () => void {
  bottomSheetListeners.add(listener)
  return () => bottomSheetListeners.delete(listener)
}

function changeOpenBottomSheets(delta: number): void {
  openBottomSheets += delta
  for (const listener of bottomSheetListeners) listener()
}

/**
 * Whether a bottom sheet is open. Not while one plays its exit: its scrim takes
 * no taps then, and a toast raised over the header would take the tap meant
 * for it.
 */
function useBottomSheetOpen(): boolean {
  return useSyncExternalStore(subscribeBottomSheets, () => openBottomSheets > 0)
}

// Rendered inside the Content, which Radix keeps mounted through its exit, so it
// marks the sheet while it is open, not for its whole time on screen.
function BottomSheetMark(): null {
  const open = use(ModalOpenContext)
  useEffect(() => {
    if (!open) return
    changeOpenBottomSheets(1)
    return () => changeOpenBottomSheets(-1)
  }, [open])
  return null
}

/**
 * No grab handle on a bottom sheet: a finger pulls it down by its head or its
 * content (`useSheetPull`), the scrim, Escape, Back and the close button close
 * it, and a bar for one of these was chrome the maintainer does not want.
 */
const SheetContent = ({
  ref,
  className,
  children,
  side = 'right',
  showCloseButton = true,
  onInteractOutside,
  onCloseAutoFocus,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Content> & {
  side?: 'top' | 'right' | 'bottom' | 'left'
  showCloseButton?: boolean
}) => {
  const close = use(SheetCloseContext)
  const { onMouseDown, keepOpen } = useSecondPressGuard()
  const open = use(ModalOpenContext)
  const returnFocus = useReturnFocus(open, onCloseAutoFocus, ref)
  const pull = useSheetPull(side, open, () => {
    // What keeps a tap outside from closing it (a recording) keeps a pull from it too.
    const event = new CustomEvent('sheet.pull', {
      cancelable: true,
      detail: { originalEvent: new PointerEvent('pointerdown') },
    })
    onInteractOutside?.(event)
    if (!event.defaultPrevented) close()
  })
  return (
    <SheetPortal>
      <SheetOverlay onMouseDown={onMouseDown} />
      <SheetPrimitive.Content
        data-slot="sheet-content"
        className={cn(
          SHEET_CONTENT_BASE,
          side === 'right' &&
            'inset-y-0 right-0 h-full w-3/4 border-l data-[state=closed]:slide-out-to-right data-[state=open]:slide-in-from-right sm:max-w-sm',
          side === 'left' &&
            'inset-y-0 left-0 h-full w-3/4 border-r data-[state=closed]:slide-out-to-left data-[state=open]:slide-in-from-left sm:max-w-sm',
          side === 'top' &&
            'inset-x-0 top-0 h-auto max-h-[calc(100dvh-2rem)] border-b data-[state=closed]:slide-out-to-top data-[state=open]:slide-in-from-top',
          // A tall bottom sheet stops at the phone header's edge
          // (`--phone-header-h`) rather than slicing through the view title. With the
          // keyboard up both edges move with the layout viewport, which on
          // Android ends at the keyboard's top (`MainActivity.kt`).
          // In a `short` window it takes the header's room too, for the field typed in.
          // Square: it spans the screen edge to edge (docs/UX.md).
          side === 'bottom' &&
            'inset-x-0 bottom-0 h-auto max-h-[calc(100dvh-var(--phone-header-h)-var(--safe-area-top))] short:max-h-[calc(100dvh-var(--safe-area-top))] short:gap-2 short:py-2 border-t data-[state=closed]:slide-out-to-bottom data-[state=open]:slide-in-from-bottom',
          className,
        )}
        onBlur={keepFocusFromBehind}
        // Between its parts a press is for nothing, and would take the keyboard from a field:
        // the second tap of a double one lands there, where the button was that opened the sheet.
        onMouseDown={(event) => {
          if ((event.target as Element).matches(SHEET_GROUND)) event.preventDefault()
        }}
        onInteractOutside={(event) => {
          keepOpenOnToast(event)
          keepOpen(event)
          onInteractOutside?.(event)
        }}
        {...returnFocus}
        {...pull}
        {...props}
      >
        {side === 'bottom' && <BottomSheetMark />}
        {children}
        {showCloseButton && (
          <SheetPrimitive.Close
            data-slot="sheet-close"
            className={cn(
              closeButtonClassName,
              'top-(--pane-gutter) right-(--pane-gutter) data-[state=open]:bg-secondary',
              side === 'bottom' && 'short:top-0',
            )}
          >
            <CloseButtonIcon />
          </SheetPrimitive.Close>
        )}
      </SheetPrimitive.Content>
    </SheetPortal>
  )
}
SheetContent.displayName = 'SheetContent'

// Header/Footer carry no padding of their own (mirrors DialogHeader/
// DialogFooter, which also rely on DialogContent's padding frame), so the
// title sits on the same gutter as the SheetBody contents below.
const SheetHeader = ({ ref, className, ...props }: React.ComponentProps<'div'>) => (
  <div
    ref={ref}
    data-slot="sheet-header"
    className={cn('flex flex-col gap-2', className)}
    {...props}
  />
)

SheetHeader.displayName = 'SheetHeader'

const SheetFooter = ({ ref, className, ...props }: React.ComponentProps<'div'>) => (
  <div
    ref={ref}
    data-slot="sheet-footer"
    className={cn('mt-auto flex flex-col gap-2 short:flex-row short:*:flex-1', className)}
    {...props}
  />
)

SheetFooter.displayName = 'SheetFooter'

const SheetTitle = ({
  ref,
  className,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Title>) => (
  <SheetPrimitive.Title
    ref={ref}
    data-slot="sheet-title"
    className={cn('text-lg font-semibold leading-none tracking-tight text-foreground', className)}
    {...props}
  />
)

SheetTitle.displayName = 'SheetTitle'

const SheetDescription = ({
  ref,
  className,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Description>) => (
  <SheetPrimitive.Description
    ref={ref}
    data-slot="sheet-description"
    className={cn(
      'text-sm text-muted-foreground',
      // Gives a field its room; a sheet that only asks keeps the words it asks with.
      'short:in-[[data-slot=sheet-content]:has(textarea,input)]:hidden',
      className,
    )}
    {...props}
  />
)

SheetDescription.displayName = 'SheetDescription'

/**
 * SheetBody — scrollable content slot for `<SheetContent>`.
 *
 * Wraps children in a `ScrollArea` constrained to `flex-1 min-h-0` so it
 * shares the SheetContent's available height (everything not consumed by
 * the header/footer) instead of overflowing past the viewport. The
 * negative margin + the viewport's matching padding lets the scrollbar sit in
 * the SheetContent's padding gutter while keeping the inner content
 * indented by the same gutter the header uses — so left edges align.
 *
 * Optional: pre-existing consumers that render their own ad-hoc body
 * wrappers continue to work since SheetContent's base padding/overflow
 * was added defensively. Prefer SheetBody for new code.
 */
// Extends the full `<div>` prop surface (like SheetHeader/SheetFooter) so
// callers can forward `aria-*` / `role` / `data-*` onto the scroll container —
// the body is the scrollable region and a frequent target for a11y attributes.
interface SheetBodyProps extends Omit<React.ComponentProps<'div'>, 'children'> {
  children?: React.ReactNode
  ref?: React.Ref<HTMLDivElement>
}

const SheetBody = ({ ref, className, children, dir, ...props }: SheetBodyProps) => (
  <ScrollArea
    ref={ref}
    data-slot="sheet-body"
    // `dir` on a `<div>` is `string`; ScrollArea's Radix Root narrows it to
    // 'ltr' | 'rtl' (no `undefined` under exactOptionalPropertyTypes), so
    // forward it only when it's a valid direction.
    {...(dir === 'ltr' || dir === 'rtl' ? { dir } : {})}
    className={cn('flex-1 min-h-0 -mx-(--pane-gutter) -my-1', className)}
    viewportClassName={cn(DIALOG_BODY_VIEWPORT_CLASS, 'px-(--pane-gutter)')}
    {...props}
  >
    <div className="space-y-4 min-w-0">{children}</div>
  </ScrollArea>
)
SheetBody.displayName = 'SheetBody'

export {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
  useBottomSheetOpen,
}
