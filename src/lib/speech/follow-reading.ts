/** Keeps the block *Read aloud* speaks on the screen. */

import { messageTop } from '@/lib/toolbar-cover'

function rowOf(blockId: string): HTMLElement | null {
  return document.querySelector(`[data-block-id="${blockId}"], [data-page-block-id="${blockId}"]`)
}

function isOnScreen(row: HTMLElement): boolean {
  const { top, bottom } = row.getBoundingClientRect()
  return bottom > 0 && top < window.innerHeight
}

/**
 * Brings the row of `blockId` into view as it starts, above the message that says it is read.
 * A reader who scrolled away from `previousId`, the block before, is left where they are.
 */
export function followReading(blockId: string, previousId: string | null): void {
  const row = blockId === previousId ? null : rowOf(blockId)
  const previous = previousId === null ? null : rowOf(previousId)
  if (row === null || (previous !== null && !isOnScreen(previous))) return
  row.style.scrollMarginBottom = `${window.innerHeight - messageTop(window.innerHeight)}px`
  row.scrollIntoView({ block: 'nearest' })
}
