import type * as React from 'react'
import { useState } from 'react'

import { ScrollArea } from '@/components/ui/scroll-area'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { moveMenuFocus } from '@/hooks/useListKeyboardNavigation'
import { keepFocusThatMovedOn } from '@/lib/keep-focus-that-moved-on'
import { cn } from '@/lib/utils'

/**
 * MenuSheet — a phone's form of a long action menu: a bottom sheet holding
 * the menu's rows, in thumb reach, instead of a dropdown that covers most of
 * the screen. The caller renders its own `role="menu"` list as the
 * children, so the desktop dropdown and this sheet share every row.
 *
 * No close button: the overlay, Escape and the back gesture dismiss it, as
 * they dismiss the dropdown. A row that opens a question or a dialog keeps the
 * focus there: the sheet gives it back to its trigger only if nothing else took
 * it (`keepFocusThatMovedOn`). The title is for screen readers; the rows are
 * the visible content, below the `subject` in a sheet that opens by holding a
 * row, which has no button to say what it is for.
 */
interface MenuSheetProps extends Omit<React.ComponentProps<typeof SheetContent>, 'title'> {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Accessible name of the sheet; matches the menu's own label. */
  title: string
  /** The name of what was held, in one muted line above the rows. */
  subject?: string | undefined
  /** Below the rows, outside what scrolls. */
  footer?: React.ReactNode
  /** A `SheetTrigger`, when the sheet has one. */
  trigger?: React.ReactNode
}

export function MenuSheet({
  open,
  onOpenChange,
  title,
  subject,
  footer,
  trigger,
  className,
  children,
  onKeyDown,
  ...contentProps
}: MenuSheetProps): React.ReactElement {
  // A closing sheet keeps the rows it showed while open. The row a user picks
  // can change what the menu renders (Edit as Markdown drops the edit-mode
  // rows), and a sheet that re-laid out while sliding away moved another row
  // under the finger still on the screen.
  const [rowsWhileOpen, setRowsWhileOpen] = useState(children)
  if (open && rowsWhileOpen !== children) setRowsWhileOpen(children)
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      {trigger}
      <SheetContent
        side="bottom"
        showCloseButton={false}
        aria-describedby={undefined}
        className={cn('gap-0 px-2 pb-[calc(0.5rem+var(--safe-area-bottom))]', className)}
        onCloseAutoFocus={keepFocusThatMovedOn}
        {...contentProps}
        onKeyDown={(e) => {
          onKeyDown?.(e)
          moveMenuFocus(e)
        }}
      >
        <SheetTitle className="sr-only">{title}</SheetTitle>
        {subject && <p className="truncate px-2 pb-1 text-xs text-muted-foreground">{subject}</p>}
        <ScrollArea className="min-h-0 flex-1" viewportClassName="[&>div]:!block overflow-y-auto!">
          {open ? children : rowsWhileOpen}
        </ScrollArea>
        {footer}
      </SheetContent>
    </Sheet>
  )
}
