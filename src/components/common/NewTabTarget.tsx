/**
 * NewTabTarget — wraps one element that opens a page, so a middle click on it,
 * or "Open in new tab" in its right-click (on touch, long-press) menu, opens
 * the page in a background tab. With `dragsPage`, dragging it into the editor
 * links the page there (`page-drag.ts`); only where asked, since a draggable
 * element takes the press that would select its text. `items` stand above
 * "Open in new tab", or below it with `newTabFirst`; a phone shows them in a
 * bottom sheet. Given `items`, even none, the release of a hold on touch opens
 * the menu, as in the notes, since moving on may drag the element. On a touch
 * phone, which shows no tabs, an element without `items` renders untouched.
 */

import { ExternalLink } from 'lucide-react'
import { Slot } from 'radix-ui'
import type React from 'react'
import { Fragment, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { useBlockTouchLongPress } from '@/components/block-tree/use-block-touch-long-press'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { MenuRowNote, menuRowVariants } from '@/components/ui/menu-row'
import { MenuSheet } from '@/components/ui/menu-sheet'
import { PopoverMenuItem } from '@/components/ui/popover-menu-item'
import { Separator } from '@/components/ui/separator'
import { useIsTouch } from '@/hooks/useIsTouch'
import { delegatedMiddleClickProps, useOpenInBackgroundTab } from '@/hooks/useOpenInBackgroundTab'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { keepFocusThatMovedOn } from '@/lib/keep-focus-that-moved-on'
import { setPageDragData } from '@/lib/page-drag'
import { cn } from '@/lib/utils'

export interface TargetMenuItem {
  /** Where two rows of the menu can have one label. */
  id?: string
  icon: React.ReactNode
  label: string
  /** What the choice comes to, muted at the row's end. */
  note?: string
  /** The row that deletes: red, below a line. */
  destructive?: boolean
  /** Runs once the menu has closed and given the focus back, so it can open something that takes it. */
  onSelect: () => void
}

export interface NewTabTargetProps {
  /** `null` for what is no page: its menu offers `items` alone. */
  pageId: string | null
  title: string
  /** The block of the page the element stands for, which its tab opens on. */
  blockId?: string | undefined
  /** Dragging the element carries the page (`page-drag.ts`). */
  dragsPage?: boolean
  /** What else the element's menu offers; an element that varies in it passes none as `[]`. */
  items?: readonly TargetMenuItem[]
  /** Puts "Open in new tab" above `items` instead. */
  newTabFirst?: boolean
  /** The accessible name of the menu's bottom sheet on a phone. */
  menuTitle?: string
  /** What the menu is for, shown at the top of that sheet; the page's title unless given. */
  menuSubject?: string
  /** One element that takes a ref and event props. */
  children: React.ReactElement
}

const NO_ITEMS: readonly TargetMenuItem[] = []

const toneOf = (row: TargetMenuItem) => (row.destructive ? 'destructive' : 'default')

/** The keys pressed in a menu reach the list the element is in through the React tree, and are not the list's. */
const stopKeys = (e: React.KeyboardEvent) => e.stopPropagation()

/** The item picked in a menu, run when the menu has closed. */
function usePickedItem(): [pick: (item: TargetMenuItem) => void, run: () => void] {
  const picked = useRef<TargetMenuItem | null>(null)
  return [
    (item) => {
      picked.current = item
    },
    () => {
      picked.current?.onSelect()
      picked.current = null
    },
  ]
}

/**
 * Props that hold back an element's `contextmenu` while a finger is on it, and
 * send it one when the finger lets go of a hold where it was. The hold is the
 * element's on a link in it too, whose own menu holds the same page.
 */
function useMenuOnRelease() {
  const el = useRef<Element | null>(null)
  const sending = useRef(false)
  const press = useBlockTouchLongPress({
    openContextMenu: (clientX, clientY) => {
      sending.current = true
      el.current?.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX, clientY }),
      )
      sending.current = false
    },
  })
  // Not in a sheet or a popover of the element's own, which React bubbles here.
  const isInside = (e: React.SyntheticEvent) => e.currentTarget.contains(e.target as Node)
  /** Nor on the checkbox, whose hold opens a menu of its own. */
  const isHeld = (e: React.SyntheticEvent) =>
    isInside(e) && !(e.target as Element).closest('.task-marker')
  return {
    onTouchStart: (e: React.TouchEvent) => {
      el.current = e.currentTarget
      if (isHeld(e)) press.handleTouchStart(e)
    },
    onTouchMove: press.handleTouchMove,
    onTouchEnd: press.handleTouchEnd,
    onTouchCancel: press.handleTouchCancel,
    onContextMenuCapture: (e: React.MouseEvent) => {
      el.current = e.currentTarget
      if (!sending.current && isHeld(e)) press.handleContextMenu(e)
    },
    // Radix counts a hold of its own from here.
    onPointerDownCapture: (e: React.PointerEvent) => {
      if (e.pointerType === 'touch' && isInside(e)) e.preventDefault()
    },
  }
}

export function NewTabTarget({
  pageId,
  title,
  blockId,
  dragsPage = false,
  items: own,
  newTabFirst = false,
  menuTitle,
  menuSubject = title,
  children,
}: NewTabTargetProps): React.ReactElement {
  const { t } = useTranslation()
  const items = own ?? NO_ITEMS
  const open = useOpenInBackgroundTab()
  const phoneLayout = usePhoneLayout()
  const openPage = open && pageId !== null ? () => open(pageId, title, blockId) : undefined
  const newTab: readonly TargetMenuItem[] = openPage
    ? [{ icon: <ExternalLink />, label: t('tabs.openInNewTab'), onSelect: openPage }]
    : NO_ITEMS
  const rows = newTabFirst ? [...newTab, ...items] : [...items, ...newTab]
  if (phoneLayout && items.length > 0) {
    return (
      <SheetTarget rows={rows} openPage={openPage} heading={menuTitle} subject={menuSubject}>
        {children}
      </SheetTarget>
    )
  }
  if (rows.length === 0) return children
  return (
    <MenuTarget
      rows={rows}
      onRelease={own !== undefined}
      {...(openPage && delegatedMiddleClickProps(() => openPage))}
      {...(dragsPage &&
        pageId !== null && {
          draggable: true,
          onDragStart: (e: React.DragEvent) => setPageDragData(e.dataTransfer, pageId),
        })}
    >
      {children}
    </MenuTarget>
  )
}

/** `children`, whose hold on touch opens its menu as the finger lets go, where `onRelease` asks. */
function useMenuOnReleaseOf(children: React.ReactElement, onRelease: boolean): React.ReactElement {
  const isTouch = useIsTouch()
  const menuOnRelease = useMenuOnRelease()
  return isTouch && onRelease ? <Slot.Root {...menuOnRelease}>{children}</Slot.Root> : children
}

export interface MenuTargetProps extends Omit<
  React.ComponentProps<typeof ContextMenuTrigger>,
  'asChild' | 'children' | 'onTouchEnd'
> {
  rows: readonly TargetMenuItem[]
  /** On touch, the release of a hold opens the menu: for an element that moving on would drag. */
  onRelease?: boolean
  /** One element that takes a ref and event props. */
  children: React.ReactElement
}

/** One element with a right-click (on touch, long-press) menu of `rows`. */
export function MenuTarget({
  rows,
  onRelease = false,
  children,
  ...trigger
}: MenuTargetProps): React.ReactElement {
  const [pick, runPicked] = usePickedItem()
  const target = useMenuOnReleaseOf(children, onRelease)
  // A long-press opened the menu, so the release is no tap, and an enclosing
  // block must not open its own menu as well.
  const claimRelease = (e: React.TouchEvent) => {
    if (e.currentTarget.getAttribute('data-state') === 'open') e.preventDefault()
  }
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild {...trigger} onTouchEnd={claimRelease}>
        {target}
      </ContextMenuTrigger>
      <ContextMenuContent onKeyDown={stopKeys} onCloseAutoFocus={runPicked}>
        {rows.map((row) => (
          <Fragment key={row.id ?? row.label}>
            {row.destructive && <Separator className="my-1" />}
            <ContextMenuItem
              className={cn(menuRowVariants({ tone: toneOf(row) }))}
              onSelect={() => pick(row)}
            >
              {row.icon}
              {row.label}
              {row.note && <MenuRowNote>{row.note}</MenuRowNote>}
            </ContextMenuItem>
          </Fragment>
        ))}
      </ContextMenuContent>
    </ContextMenu>
  )
}

/** A phone's form of the menu, a bottom sheet. */
function SheetTarget({
  rows,
  openPage,
  heading,
  subject,
  children,
}: {
  rows: readonly TargetMenuItem[]
  openPage: (() => void) | undefined
  heading: string | undefined
  subject: string
  children: React.ReactElement
}): React.ReactElement {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [pick, runPicked] = usePickedItem()
  const target = useMenuOnReleaseOf(children, true)
  return (
    <>
      <Slot.Root
        {...(openPage && delegatedMiddleClickProps(() => openPage))}
        // One from a popover of the element's own arrives here through the React tree.
        onContextMenu={(e) => {
          if (e.defaultPrevented || !e.currentTarget.contains(e.target as Node)) return
          e.preventDefault()
          // The hold has selected the word under it.
          window.getSelection()?.removeAllRanges()
          setOpen(true)
        }}
      >
        {target}
      </Slot.Root>
      <MenuSheet
        open={open}
        onOpenChange={setOpen}
        title={heading ?? t('contextMenu.blockActions')}
        subject={subject}
        onKeyDown={stopKeys}
        onCloseAutoFocus={(e) => {
          keepFocusThatMovedOn(e)
          runPicked()
        }}
      >
        {rows.map((row) => (
          <Fragment key={row.id ?? row.label}>
            {row.destructive && <Separator className="my-1" />}
            <PopoverMenuItem
              tone={toneOf(row)}
              onClick={() => {
                pick(row)
                setOpen(false)
              }}
            >
              {row.icon}
              {row.label}
              {row.note && <MenuRowNote>{row.note}</MenuRowNote>}
            </PopoverMenuItem>
          </Fragment>
        ))}
      </MenuSheet>
    </>
  )
}
