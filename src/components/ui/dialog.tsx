import { Dialog as DialogPrimitive } from 'radix-ui'
import type * as React from 'react'
import { use } from 'react'

import { CloseButtonIcon, closeButtonClassName } from '@/components/ui/close-button'
import {
  DIALOG_BODY_VIEWPORT_CLASS,
  DIALOG_CONTENT_BASE,
  keepFocusFromBehind,
  keepOpenOnToast,
  ModalOpenContext,
  OVERLAY_SCRIM_CLASS,
  useSecondPressGuard,
} from '@/components/ui/dialog-shared'
import { ScrollArea } from '@/components/ui/scroll-area'
import { useReturnFocus } from '@/hooks/useReturnFocus'
import { cn } from '@/lib/utils'

function Dialog({ ...props }: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return (
    <ModalOpenContext value={props.open ?? false}>
      <DialogPrimitive.Root data-slot="dialog" {...props} />
    </ModalOpenContext>
  )
}
Dialog.displayName = 'Dialog'

function DialogTrigger({ ...props }: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}
DialogTrigger.displayName = 'DialogTrigger'

function DialogPortal({ ...props }: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}
DialogPortal.displayName = 'DialogPortal'

const DialogOverlay = ({
  ref,
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) => (
  <DialogPrimitive.Overlay
    ref={ref}
    data-slot="dialog-overlay"
    className={cn(OVERLAY_SCRIM_CLASS, className)}
    {...props}
  />
)

DialogOverlay.displayName = 'DialogOverlay'

const DialogContent = ({
  ref,
  className,
  children,
  onInteractOutside,
  onCloseAutoFocus,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content>) => {
  const { onMouseDown, keepOpen } = useSecondPressGuard()
  const returnFocus = useReturnFocus(use(ModalOpenContext), onCloseAutoFocus, ref)
  return (
    <DialogPortal>
      <DialogOverlay onMouseDown={onMouseDown} />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        className={cn(DIALOG_CONTENT_BASE, className)}
        onBlur={keepFocusFromBehind}
        onInteractOutside={(event) => {
          keepOpenOnToast(event)
          keepOpen(event)
          onInteractOutside?.(event)
        }}
        {...returnFocus}
        {...props}
      >
        {children}
        <DialogPrimitive.Close data-slot="dialog-close" className={closeButtonClassName}>
          <CloseButtonIcon />
        </DialogPrimitive.Close>
      </DialogPrimitive.Content>
    </DialogPortal>
  )
}

DialogContent.displayName = 'DialogContent'

// Extends the full `<div>` prop surface (like DialogHeader/DialogFooter) so
// callers can forward `aria-*` / `role` / `data-*` onto the scroll container —
// the body is the scrollable region and a frequent target for a11y attributes.
interface DialogBodyProps extends Omit<React.ComponentProps<'div'>, 'children'> {
  children?: React.ReactNode
  ref?: React.Ref<HTMLDivElement>
}

const DialogBody = ({ ref, className, children, dir, ...props }: DialogBodyProps) => (
  <ScrollArea
    ref={ref}
    data-slot="dialog-body"
    // `dir` on a `<div>` is `string`; ScrollArea's Radix Root narrows it to
    // 'ltr' | 'rtl' (no `undefined` under exactOptionalPropertyTypes), so
    // forward it only when it's a valid direction.
    {...(dir === 'ltr' || dir === 'rtl' ? { dir } : {})}
    className={cn('flex-1 min-h-0 -mx-6 -my-1', className)}
    viewportClassName={DIALOG_BODY_VIEWPORT_CLASS}
    {...props}
  >
    <div className="space-y-4 min-w-0">{children}</div>
  </ScrollArea>
)

DialogBody.displayName = 'DialogBody'

const DialogHeader = ({ ref, className, ...props }: React.ComponentProps<'div'>) => (
  <div
    ref={ref}
    data-slot="dialog-header"
    className={cn('flex flex-col gap-2 text-left', className)}
    {...props}
  />
)

DialogHeader.displayName = 'DialogHeader'

const DialogFooter = ({ ref, className, ...props }: React.ComponentProps<'div'>) => (
  <div
    ref={ref}
    data-slot="dialog-footer"
    className={cn('flex flex-col gap-2 sm:flex-row sm:justify-end', className)}
    {...props}
  />
)

DialogFooter.displayName = 'DialogFooter'

const DialogTitle = ({
  ref,
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title>) => (
  <DialogPrimitive.Title
    ref={ref}
    data-slot="dialog-title"
    className={cn('text-lg font-semibold leading-none tracking-tight', className)}
    {...props}
  />
)

DialogTitle.displayName = 'DialogTitle'

const DialogDescription = ({
  ref,
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) => (
  <DialogPrimitive.Description
    ref={ref}
    data-slot="dialog-description"
    className={cn('text-muted-foreground text-sm', className)}
    {...props}
  />
)

DialogDescription.displayName = 'DialogDescription'

export {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
}
