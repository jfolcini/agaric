import type { VariantProps } from 'class-variance-authority'
import { ContextMenu as ContextMenuPrimitive } from 'radix-ui'
import type * as React from 'react'

import { menuRowVariants } from '@/components/ui/menu-row'
import { cn } from '@/lib/utils'

const ContextMenu = ContextMenuPrimitive.Root
const ContextMenuTrigger = ContextMenuPrimitive.Trigger

/** Styled and kept off the window's edge like the block context menu's shell. */
const ContextMenuContent = ({
  className,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Content>) => (
  <ContextMenuPrimitive.Portal>
    <ContextMenuPrimitive.Content
      data-slot="context-menu-content"
      collisionPadding={8}
      className={cn(
        'bg-popover text-popover-foreground z-50 min-w-44 max-w-[calc(100vw-2rem)] max-h-(--radix-context-menu-content-available-height) overflow-y-auto overscroll-contain rounded-md border p-1 shadow-(--shadow-floating) outline-hidden origin-(--radix-context-menu-content-transform-origin) data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95',
        className,
      )}
      {...props}
    />
  </ContextMenuPrimitive.Portal>
)

/** The shared menu row (`menuRowVariants`). */
const ContextMenuItem = ({
  className,
  tone,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Item> & {
  tone?: VariantProps<typeof menuRowVariants>['tone']
}) => (
  <ContextMenuPrimitive.Item
    data-slot="context-menu-item"
    className={cn(menuRowVariants({ tone }), className)}
    {...props}
  />
)

export { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger }
