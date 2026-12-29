/**
 * Whether a toolbar is pinned to the bottom of the screen: an editing toolbar
 * on touch (`ToolbarFrame`), a selection's on a phone (`BatchActionToolbar`).
 * The phone's bottom bar gives way while one is, since both claim that edge.
 * A count, because a toolbar can mount before the one it replaces unmounts.
 */

import { useEffect, useSyncExternalStore } from 'react'

import { getActiveEditor } from '@/editor/active-editor'

let pinned = 0
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Count this toolbar as pinned while `active`. */
export function usePinToolbar(active: boolean): void {
  useEffect(() => {
    if (!active) return
    pinned += 1
    emit()
    return () => {
      pinned -= 1
      emit()
    }
  }, [active])
}

export function usePinnedToolbarShown(): boolean {
  return useSyncExternalStore(subscribe, () => pinned > 0)
}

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

/** Scroll the cursor out from under what `pinnedToolbarCover` counts; one scrolled away stays there. */
export function uncoverCursor(): void {
  const cover = pinnedToolbarCover()
  const view = getActiveEditor()?.view
  if (cover === 0 || view?.hasFocus() !== true) return
  const { top, bottom } = view.coordsAtPos(view.state.selection.head)
  if (top >= window.innerHeight || bottom <= window.innerHeight - cover) return
  view.dispatch(view.state.tr.scrollIntoView())
}
