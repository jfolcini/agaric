/**
 * A page carried by a native drag: a recent page drags it
 * (`NewTabTarget`'s `dragsPage`), and the editor takes it as a `[[link]]` where
 * it is dropped. Its plain text is that link as stored, so Edit as Markdown,
 * or an app outside, reads it as the link.
 */

import { blockLinkToken } from '@/editor/markdown-common'

/** The drag type carrying a page's id. */
export const PAGE_DRAG_TYPE = 'application/x-agaric-page'

export function setPageDragData(data: DataTransfer, pageId: string): void {
  data.setData(PAGE_DRAG_TYPE, pageId)
  data.setData('text/plain', blockLinkToken(pageId))
}

/** Whether a drag carries a page: all a `dragover` may read of it. */
export function carriesPage(data: DataTransfer | null): boolean {
  return data?.types.includes(PAGE_DRAG_TYPE) ?? false
}

/** The page a drop carries, or null. */
export function droppedPageId(data: DataTransfer | null): string | null {
  return data?.getData(PAGE_DRAG_TYPE) || null
}

/** What a drag that is no native one was last over. */
let over: Element | null = null

function dispatchDrag(type: string, target: Element, pageId: string, x: number, y: number): void {
  const dataTransfer = new DataTransfer()
  setPageDragData(dataTransfer, pageId)
  target.dispatchEvent(
    new DragEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer }),
  )
}

/**
 * Tells what is at `(x, y)` that `pageId` is dragged over it, as a native drag would, for a drag
 * that is none: dnd-kit's pointer sensor, which the bookmarks reorder with, cancels the native one.
 */
export function dragPageOver(pageId: string, x: number, y: number): void {
  const target = document.elementFromPoint(x, y)
  if (target !== over) leavePageDrag(pageId, x, y)
  over = target
  if (target !== null) dispatchDrag('dragover', target, pageId, x, y)
}

/** That drag has left what it was over, or has ended. */
export function leavePageDrag(pageId: string, x = 0, y = 0): void {
  if (over !== null) dispatchDrag('dragleave', over, pageId, x, y)
  over = null
}

/** Drop `pageId` on whatever is at `(x, y)`, as a native drop there would land, for such a drag. */
export function dropPageAt(pageId: string, x: number, y: number): void {
  const target = document.elementFromPoint(x, y)
  if (target !== null) dispatchDrag('drop', target, pageId, x, y)
}
