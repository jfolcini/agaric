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
 * A reader who scrolled away from `lastId`, the last block read that has a row, is left where
 * they are. Returns what is that block now: one in a folded section has no row.
 */
export function followReading(blockId: string, lastId: string | null): string | null {
  const row = rowOf(blockId)
  if (row === null) return lastId
  const last = lastId === null ? null : rowOf(lastId)
  if (blockId !== lastId && (last === null || isOnScreen(last))) {
    // After the message of a reading that just started, which the Toaster puts up in a timer.
    setTimeout(() => {
      row.style.scrollMarginBottom = `${window.innerHeight - messageTop(window.innerHeight)}px`
      row.scrollIntoView({ block: 'nearest' })
      row.style.scrollMarginBottom = ''
    })
  }
  return blockId
}
