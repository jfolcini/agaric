/** What the editing toolbars cover of the page, and the room the caret keeps from them. */

import { scrollParentY } from '@/lib/scroll-parent'

/** What the row of the block the cursor is in has under its words: its padding, and its chips. */
function roomUnderWords(): number {
  const cursor = window.getSelection()?.focusNode
  const el = cursor instanceof Element ? cursor : cursor?.parentElement
  const block = el?.closest('li[data-block-id], [data-page-block-id]')
  if (!block) return 0
  const padded = block.querySelector('.ProseMirror') ?? block
  const chips = block.querySelector('.block-metadata-row')?.getBoundingClientRect().height ?? 0
  return (Number.parseFloat(getComputedStyle(padded).paddingBottom) || 0) + chips
}

/** The top edge of the message shown at the window's foot, where it comes to rest; `below` without one. */
export function messageTop(below: number): number {
  const toaster = document.querySelector('[data-sonner-toaster][data-y-position="bottom"]')
  const message = toaster?.querySelector<HTMLElement>('[data-sonner-toast][data-front="true"]')
  return toaster && message ? toaster.getBoundingClientRect().bottom - message.offsetHeight : below
}

/**
 * How far up from the window's foot the cursor must stay for the toolbar pinned on touch, and a
 * message above it, to cover neither its row nor its block's chips; 0 without a toolbar. ProseMirror
 * scrolls the cursor into the window, under the bar, unless its scroll margins add this.
 */
export function pinnedToolbarCover(): number {
  const bar = document.querySelector('.formatting-toolbar[data-pinned]')
  if (!bar) return 0
  const top = messageTop(bar.getBoundingClientRect().top)
  return Math.max(0, window.innerHeight - top) + roomUnderWords()
}

/** How far down from the top of what scrolls the toolbar pinned there covers; 0 without one. */
export function viewToolbarCover(): number {
  const bar = document.querySelector<HTMLElement>('.formatting-toolbar:not([data-pinned])')
  const scroller = bar && scrollParentY(bar)
  if (!scroller) return 0
  return Math.max(0, bar.getBoundingClientRect().bottom - scroller.getBoundingClientRect().top)
}

/** Half of what the toolbars leave of the scroller's height, `covered` px of it theirs, less a line. */
function halfTheRoom(covered: number): number {
  const bar = document.querySelector<HTMLElement>('.formatting-toolbar')
  const scroller = bar && scrollParentY(bar)
  if (!scroller) return Infinity
  const shown = window.innerHeight - scroller.getBoundingClientRect().top
  return Math.max(0, (shown - covered - 28) / 2)
}

interface Room {
  top: number
  bottom: number
}

/**
 * The room the caret keeps from an edge of the view, with what the toolbar covers there: nearer
 * than `threshold` the view scrolls until `margin` is left. After a press only a caret out of sight
 * scrolls, so the line pressed stays under the pointer. In a window too low for both margins (a
 * phone on its side, its keyboard open) they share the height, or each key would scroll it back
 * and forth. In Focus mode a third of the window is kept below, so what is written stands clear of
 * the edge.
 */
export function caretRoom(): { threshold: Room; margin: Room } {
  const top = viewToolbarCover()
  const bottom = pinnedToolbarCover()
  const past = (room: number): Room => ({ top: top + room, bottom: bottom + room })
  if (document.documentElement.hasAttribute('data-pointer'))
    return { threshold: past(0), margin: past(5) }
  const most = halfTheRoom(top + bottom)
  const [threshold, margin] = [past(Math.min(24, most)), past(Math.min(48, most))]
  if (document.querySelector('[data-focus-mode]') !== null) {
    const third = bottom + Math.min(window.innerHeight / 3, most)
    threshold.bottom = Math.max(threshold.bottom, third)
    margin.bottom = Math.max(margin.bottom, third)
  }
  return { threshold, margin }
}
