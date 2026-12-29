import type React from 'react'

/** What takes its own click in a block: a chip, a link, a field of a query's table. */
const CONTROL = 'button, a, input, textarea, select, [role="link"], [role="button"]'

/**
 * A Shift+press on a block that `Shift+click` ticks: the browser would highlight
 * the text from the caret or the last press to here, and scroll back to it. The
 * default this prevents would also have taken the focus out of the block being
 * edited, which saves it.
 */
export function pressForRange(e: React.MouseEvent): void {
  const target = e.target as Element
  if (e.button !== 0 || !e.shiftKey || !e.currentTarget.contains(target)) return
  if (target.closest(CONTROL) !== null) return
  e.preventDefault()
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  getSelection()?.removeAllRanges()
}
