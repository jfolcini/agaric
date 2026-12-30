/** What the editing toolbars cover of the page, and the room the caret keeps from them. */

import { scrollParentY } from '@/lib/scroll-parent'

/** The height of the chips under the block the cursor is in; 0 without any. */
function editedChipsHeight(): number {
  const cursor = window.getSelection()?.focusNode
  const el = cursor instanceof Element ? cursor : cursor?.parentElement
  const block = el?.closest('li[data-block-id], [data-page-block-id]')
  return block?.querySelector('.block-metadata-row')?.getBoundingClientRect().height ?? 0
}

/** The top edge of the message shown at the window's foot, where it comes to rest; `below` without one. */
function messageTop(below: number): number {
  const toaster = document.querySelector('[data-sonner-toaster][data-y-position="bottom"]')
  const message = toaster?.querySelector<HTMLElement>('[data-sonner-toast][data-front="true"]')
  return toaster && message ? toaster.getBoundingClientRect().bottom - message.offsetHeight : below
}

/**
 * How far up from the window's foot the cursor must stay for the toolbar pinned on touch, and a
 * message above it, to cover neither it nor its block's chips; 0 without a toolbar. ProseMirror
 * scrolls the cursor into the window, under the bar, unless its scroll margins add this.
 */
export function pinnedToolbarCover(): number {
  const bar = document.querySelector('.formatting-toolbar[data-pinned]')
  if (!bar) return 0
  const top = messageTop(bar.getBoundingClientRect().top)
  return Math.max(0, window.innerHeight - top) + editedChipsHeight()
}

/** How far down from the top of what scrolls the toolbar pinned there covers; 0 without one. */
export function viewToolbarCover(): number {
  const bar = document.querySelector<HTMLElement>('.formatting-toolbar:not([data-pinned])')
  const scroller = bar && scrollParentY(bar)
  if (!scroller) return 0
  return Math.max(0, bar.getBoundingClientRect().bottom - scroller.getBoundingClientRect().top)
}

/** Half of what the toolbars leave of the scroller's height, less a line of text. */
function halfTheRoom(): number {
  const bar = document.querySelector<HTMLElement>('.formatting-toolbar')
  const scroller = bar && scrollParentY(bar)
  if (!scroller) return Infinity
  const shown = window.innerHeight - scroller.getBoundingClientRect().top
  return Math.max(0, (shown - viewToolbarCover() - pinnedToolbarCover() - 28) / 2)
}

/**
 * The room the caret keeps from an edge of the view, or from the toolbar covering it: nearer than
 * `threshold` the view scrolls until `margin` is left. After a press only a caret out of sight
 * scrolls, so the line pressed stays under the pointer. In a window too low for both margins (a
 * phone on its side, its keyboard open) they share the height, or each key would scroll it back
 * and forth.
 */
export function caretRoom(): { threshold: number; margin: number } {
  if (document.documentElement.hasAttribute('data-pointer')) return { threshold: 0, margin: 5 }
  const most = halfTheRoom()
  return { threshold: Math.min(24, most), margin: Math.min(48, most) }
}

/** `caretRoom` at the foot: in Focus mode a third of the window, so what is written stands clear of the edge. */
export function caretRoomBelow(): { threshold: number; margin: number } {
  const { threshold, margin } = caretRoom()
  const { documentElement: root } = document
  if (root.hasAttribute('data-pointer') || root.querySelector('[data-focus-mode]') === null) {
    return { threshold, margin }
  }
  const third = Math.min(window.innerHeight / 3, halfTheRoom())
  return { threshold: Math.max(threshold, third), margin: Math.max(margin, third) }
}
