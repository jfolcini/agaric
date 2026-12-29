import { AlertDialog as AlertDialogPrimitive } from 'radix-ui'
import type * as React from 'react'
import { use } from 'react'

import { Button, buttonVariants } from '@/components/ui/button'
import {
  DIALOG_BODY_VIEWPORT_CLASS,
  DIALOG_CONTENT_BASE,
  keepFocusFromBehind,
  ModalOpenContext,
  OVERLAY_SCRIM_CLASS,
} from '@/components/ui/dialog-shared'
import { ScrollArea } from '@/components/ui/scroll-area'
import { useReturnFocus } from '@/hooks/useReturnFocus'
import { cn } from '@/lib/utils'

function AlertDialog({ ...props }: React.ComponentProps<typeof AlertDialogPrimitive.Root>) {
  return (
    <ModalOpenContext value={props.open ?? false}>
      <AlertDialogPrimitive.Root data-slot="alert-dialog" {...props} />
    </ModalOpenContext>
  )
}
AlertDialog.displayName = 'AlertDialog'

function AlertDialogPortal({ ...props }: React.ComponentProps<typeof AlertDialogPrimitive.Portal>) {
  return <AlertDialogPrimitive.Portal data-slot="alert-dialog-portal" {...props} />
}
AlertDialogPortal.displayName = 'AlertDialogPortal'

const AlertDialogOverlay = ({
  ref,
  className,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Overlay>) => (
  <AlertDialogPrimitive.Overlay
    ref={ref}
    data-slot="alert-dialog-overlay"
    className={cn(OVERLAY_SCRIM_CLASS, className)}
    {...props}
  />
)

AlertDialogOverlay.displayName = 'AlertDialogOverlay'

const AlertDialogContent = ({
  ref,
  className,
  onCloseAutoFocus,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Content>) => {
  const returnFocus = useReturnFocus(use(ModalOpenContext), onCloseAutoFocus)
  return (
    <AlertDialogPortal>
      <AlertDialogOverlay />
      <AlertDialogPrimitive.Content
        ref={ref}
        data-slot="alert-dialog-content"
        className={cn(DIALOG_CONTENT_BASE, className)}
        onBlur={keepFocusFromBehind}
        onCloseAutoFocus={returnFocus}
        {...props}
      />
    </AlertDialogPortal>
  )
}

AlertDialogContent.displayName = 'AlertDialogContent'

// Extends the full `<div>` prop surface (like AlertDialogHeader/Footer) so
// callers can forward `aria-*` / `role` / `data-*` onto the scroll container —
// the body is the scrollable region and a frequent target for a11y attributes.
interface AlertDialogBodyProps extends Omit<React.ComponentProps<'div'>, 'children'> {
  children?: React.ReactNode
  ref?: React.Ref<HTMLDivElement>
}

const AlertDialogBody = ({ ref, className, children, dir, ...props }: AlertDialogBodyProps) => (
  <ScrollArea
    ref={ref}
    data-slot="alert-dialog-body"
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

AlertDialogBody.displayName = 'AlertDialogBody'

const AlertDialogHeader = ({ ref, className, ...props }: React.ComponentProps<'div'>) => (
  <div
    ref={ref}
    data-slot="alert-dialog-header"
    className={cn('flex flex-col gap-2 text-left', className)}
    {...props}
  />
)

AlertDialogHeader.displayName = 'AlertDialogHeader'

const AlertDialogFooter = ({ ref, className, ...props }: React.ComponentProps<'div'>) => (
  <div
    ref={ref}
    data-slot="alert-dialog-footer"
    className={cn('flex flex-col gap-2 sm:flex-row sm:justify-end', className)}
    {...props}
  />
)

AlertDialogFooter.displayName = 'AlertDialogFooter'

const AlertDialogTitle = ({
  ref,
  className,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Title>) => (
  <AlertDialogPrimitive.Title
    ref={ref}
    data-slot="alert-dialog-title"
    className={cn('text-lg font-semibold leading-none tracking-tight', className)}
    {...props}
  />
)

AlertDialogTitle.displayName = 'AlertDialogTitle'

const AlertDialogDescription = ({
  ref,
  className,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Description>) => (
  <AlertDialogPrimitive.Description
    ref={ref}
    data-slot="alert-dialog-description"
    className={cn('text-muted-foreground text-sm', className)}
    {...props}
  />
)

AlertDialogDescription.displayName = 'AlertDialogDescription'

const AlertDialogAction = (props: React.ComponentProps<typeof Button>) => (
  <AlertDialogPrimitive.Action asChild>
    <Button {...props} />
  </AlertDialogPrimitive.Action>
)

AlertDialogAction.displayName = 'AlertDialogAction'

const AlertDialogCancel = ({
  ref,
  className,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Cancel>) => (
  <AlertDialogPrimitive.Cancel
    ref={ref}
    className={cn(buttonVariants({ variant: 'outline' }), className)}
    {...props}
  />
)

AlertDialogCancel.displayName = 'AlertDialogCancel'

export {
  AlertDialog,
  AlertDialogAction,
  AlertDialogBody,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogOverlay,
  AlertDialogPortal,
  AlertDialogTitle,
}
