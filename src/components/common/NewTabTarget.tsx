/**
 * NewTabTarget — wraps one element that opens a page, so a middle click on it,
 * or "Open in new tab" in its right-click (on touch, long-press) menu, opens
 * the page in a background tab. With `dragsPage`, dragging it into the editor
 * links the page there (`page-drag.ts`); only where asked, since a draggable
 * element takes the press that would select its text. `items` stand above
 * "Open in new tab", or below it with `newTabFirst`; a phone shows them in a
 * bottom sheet. On a touch phone, which shows no tabs, an element without
 * `items` renders untouched.
 */

import { Slot } from 'radix-ui'
import type React from 'react'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { MenuSheet } from '@/components/ui/menu-sheet'
import { PopoverMenuItem } from '@/components/ui/popover-menu-item'
import { delegatedMiddleClickProps, useOpenInBackgroundTab } from '@/hooks/useOpenInBackgroundTab'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { keepFocusThatMovedOn } from '@/lib/keep-focus-that-moved-on'
import { setPageDragData } from '@/lib/page-drag'

export interface TargetMenuItem {
  label: string
  /** Runs once the menu has closed and given the focus back, so it can open something that takes it. */
  onSelect: () => void
}

export interface NewTabTargetProps {
  pageId: string
  title: string
  /** Dragging the element carries the page (`page-drag.ts`). */
  dragsPage?: boolean
  /** What else the element's menu offers. */
  items?: readonly TargetMenuItem[]
  /** Puts "Open in new tab" above `items` instead. */
  newTabFirst?: boolean
  /** The heading of the menu's bottom sheet on a phone. */
  menuTitle?: string
  /** One element that takes a ref and event props. */
  children: React.ReactElement
}

const NO_ITEMS: readonly TargetMenuItem[] = []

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

export function NewTabTarget({
  pageId,
  title,
  dragsPage = false,
  items = NO_ITEMS,
  newTabFirst = false,
  menuTitle,
  children,
}: NewTabTargetProps): React.ReactElement {
  const { t } = useTranslation()
  const open = useOpenInBackgroundTab()
  const phoneLayout = usePhoneLayout()
  const [pick, runPicked] = usePickedItem()
  const openPage = open && (() => open(pageId, title))
  const newTab = openPage ? [{ label: t('tabs.openInNewTab'), onSelect: openPage }] : NO_ITEMS
  const rows = newTabFirst ? [...newTab, ...items] : [...items, ...newTab]
  if (phoneLayout && items.length > 0) {
    return (
      <SheetTarget rows={rows} openPage={openPage} heading={menuTitle}>
        {children}
      </SheetTarget>
    )
  }
  if (openPage === undefined) return children
  // A long-press opened the menu, so the release is no tap, and an enclosing
  // block must not open its own menu as well.
  const claimRelease = (e: React.TouchEvent) => {
    if (e.currentTarget.getAttribute('data-state') === 'open') e.preventDefault()
  }
  return (
    <ContextMenu>
      <ContextMenuTrigger
        asChild
        {...delegatedMiddleClickProps(() => openPage)}
        onTouchEnd={claimRelease}
        {...(dragsPage && {
          draggable: true,
          onDragStart: (e: React.DragEvent) => setPageDragData(e.dataTransfer, pageId),
        })}
      >
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent onKeyDown={stopKeys} onCloseAutoFocus={runPicked}>
        {rows.map((row) => (
          <ContextMenuItem key={row.label} onSelect={() => pick(row)}>
            {row.label}
          </ContextMenuItem>
        ))}
      </ContextMenuContent>
    </ContextMenu>
  )
}

/** A phone's form of the menu: a hold on the element opens it as a bottom sheet. */
function SheetTarget({
  rows,
  openPage,
  heading,
  children,
}: {
  rows: readonly TargetMenuItem[]
  openPage: (() => void) | undefined
  heading: string | undefined
  children: React.ReactElement
}): React.ReactElement {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [pick, runPicked] = usePickedItem()
  return (
    <>
      <Slot.Root
        {...(openPage && delegatedMiddleClickProps(() => openPage))}
        // Android sends this event for a hold, and a mouse for a right-click. One from a
        // popover of the element's own arrives here through the React tree.
        onContextMenu={(e) => {
          if (e.defaultPrevented || !e.currentTarget.contains(e.target as Node)) return
          e.preventDefault()
          // The hold has selected the word under it.
          window.getSelection()?.removeAllRanges()
          setOpen(true)
        }}
        // The release of the hold is no tap.
        onTouchEnd={(e) => {
          if (open && e.cancelable) e.preventDefault()
        }}
      >
        {children}
      </Slot.Root>
      <MenuSheet
        open={open}
        onOpenChange={setOpen}
        title={heading ?? t('contextMenu.blockActions')}
        onKeyDown={stopKeys}
        onCloseAutoFocus={(e) => {
          keepFocusThatMovedOn(e)
          runPicked()
        }}
      >
        {rows.map((row) => (
          <PopoverMenuItem
            key={row.label}
            onClick={() => {
              pick(row)
              setOpen(false)
            }}
          >
            {row.label}
          </PopoverMenuItem>
        ))}
      </MenuSheet>
    </>
  )
}
