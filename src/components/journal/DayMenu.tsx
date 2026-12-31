/** The ⋮ of a saved day in the Week and Stream views: *Bookmark* and *Move to Trash*. */

import { Bookmark, MoreVertical, Trash2 } from 'lucide-react'
import type React from 'react'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { MenuPopoverContent } from '@/components/ui/menu-popover-content'
import { MenuSheet } from '@/components/ui/menu-sheet'
import { Popover, PopoverTrigger } from '@/components/ui/popover'
import { PopoverMenuItem } from '@/components/ui/popover-menu-item'
import { Separator } from '@/components/ui/separator'
import { SheetTrigger } from '@/components/ui/sheet'
import { useCloseOnScroll } from '@/hooks/useCloseOnScroll'
import { useIsTouch } from '@/hooks/useIsTouch'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { useStarredPages } from '@/hooks/useStarredPages'

interface DayMenuProps {
  pageId: string
  /** The day, as its heading says it. */
  displayDate: string
  /** The day is on its way to the Trash. */
  deleting: boolean
  /** For the ⋮. */
  className?: string
  /** The host confirms. */
  onDeleteRequest: () => void
}

export function DayMenu({
  pageId,
  displayDate,
  deleting,
  className,
  onDeleteRequest,
}: DayMenuProps): React.ReactElement {
  const { t } = useTranslation()
  const isTouch = useIsTouch()
  const phoneLayout = usePhoneLayout()
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  useCloseOnScroll(triggerRef, open && !(isTouch && phoneLayout), () => setOpen(false))
  const { isStarred, toggle } = useStarredPages()
  const starred = isStarred(pageId)
  // The confirm dialog waits for the menu to close and hand the focus back to
  // the ⋮: a dialog returns it to what held it as the dialog opened.
  const deleteOnClose = useRef(false)
  const onCloseAutoFocus = (event: Event) => {
    // Back to the ⋮ only when closing left the focus nowhere: a click into a line keeps it there.
    // It can be out of view, where a scroll closed the menu, and does not take the day back there.
    event.preventDefault()
    if (document.activeElement === document.body) triggerRef.current?.focus({ preventScroll: true })
    if (!deleteOnClose.current) return
    deleteOnClose.current = false
    onDeleteRequest()
  }

  const label = t('journal.dayActions', { date: displayDate })
  const trigger = (
    <Button
      ref={triggerRef}
      variant="ghost"
      size="icon-sm"
      className={className}
      aria-label={label}
      disabled={deleting}
    >
      <MoreVertical />
    </Button>
  )
  const rows = (
    <div role="menu" tabIndex={-1} aria-label={label} className="flex flex-col gap-0.5">
      <PopoverMenuItem
        role="menuitem"
        onClick={() => {
          toggle(pageId)
          setOpen(false)
        }}
      >
        <Bookmark aria-hidden="true" fill={starred ? 'currentColor' : 'none'} />
        {t(starred ? 'journal.dayRemoveBookmark' : 'journal.dayBookmark')}
      </PopoverMenuItem>
      <Separator className="my-1" />
      <PopoverMenuItem
        role="menuitem"
        tone="destructive"
        onClick={() => {
          deleteOnClose.current = true
          setOpen(false)
        }}
      >
        <Trash2 aria-hidden="true" />
        {t('journal.dayMoveToTrash')}
      </PopoverMenuItem>
    </div>
  )

  if (isTouch && phoneLayout) {
    return (
      <MenuSheet
        open={open}
        onOpenChange={setOpen}
        title={label}
        trigger={<SheetTrigger asChild>{trigger}</SheetTrigger>}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        {rows}
      </MenuSheet>
    )
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <MenuPopoverContent
        align="end"
        className="w-48"
        aria-label={label}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        {rows}
      </MenuPopoverContent>
    </Popover>
  )
}
