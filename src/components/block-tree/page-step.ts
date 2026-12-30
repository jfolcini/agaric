/** PageUp / PageDown while a block is edited: the scroll, and the row the caret goes to. */

import { scrollParentY } from '@/lib/scroll-parent'

/** What stays on the screen of the page left, so the eye finds its line again. */
const OVERLAP = 40

/**
 * Scroll what `editor` is in a page up or down. Returns the block at `caret`'s height after it,
 * or, past the text, the row nearest to it if any of `rowIds` still shows; null for none.
 */
export function scrollPage(
  editor: HTMLElement,
  caret: { x: number; y: number },
  direction: 1 | -1,
  rowIds: readonly string[],
): string | null {
  const scroller = scrollParentY(editor)
  if (scroller === null) return null
  const box = scroller.getBoundingClientRect()
  const from = scroller.scrollTop
  scroller.scrollTop = from + direction * Math.max(OVERLAP, box.height - 2 * OVERLAP)
  const end = direction === 1 ? rowIds.at(-1) : rowIds[0]
  if (end === undefined || scroller.scrollTop === from) return end ?? null
  const y = Math.min(Math.max(caret.y, box.top + 1), box.bottom - 1)
  const row = document
    .elementsFromPoint(caret.x, y)
    .map((el) => el.closest<HTMLElement>('li[data-block-id]')?.dataset['blockId'])
    .find((id) => id !== undefined)
  if (row !== undefined) return rowIds.includes(row) ? row : null
  const last = document.querySelector(`li[data-block-id="${end}"]`)?.getBoundingClientRect()
  return last && last.bottom > box.top && last.top < box.bottom ? end : null
}
