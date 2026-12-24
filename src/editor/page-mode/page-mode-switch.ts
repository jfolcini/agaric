/**
 * What a switch between block mode and page mode carries over: the
 * caret, as a block and a position in that block's own document (block mode's
 * editor holds one block's content as its document, page mode's `pageBlock`
 * holds the same nodes), and the place the page is scrolled to, as the block
 * at the top of the app's scroller. A block is the place, not the scroll
 * offset: the two modes draw a block at different heights. No TipTap here:
 * `usePageMode` imports it statically.
 */

export interface BlockCaret {
  blockId: string
  /** The caret's position in the block's own document. */
  pos: number
}

export interface ScrollPlace {
  blockId: string
  /** How far below the scroller's top the block starts. */
  top: number
}

/** What page mode opens on after a switch: block mode's caret and the block at the top. */
export interface PageModeOpening {
  cursor: BlockCaret | null
  place: ScrollPlace | null
}

/** Each mode's rows of the notes, a page's or a journal day's: page mode's blocks, block mode's tree rows. */
const ROWS = {
  page: '#main-content [data-page-block-id]:not([data-slot="below-notes"] *)',
  blocks: '#main-content li[data-block-id]:not([data-slot="below-notes"] *)',
} as const

function rowId(row: Element): string | null {
  return row.getAttribute('data-page-block-id') ?? row.getAttribute('data-block-id')
}

/** Where a row's block starts: past the room a heading keeps above itself, which page mode's row leaves out. */
function blockTop(row: Element): number {
  return (row.querySelector('.sortable-block') ?? row).getBoundingClientRect().top
}

const scroller = (): HTMLElement | null => document.getElementById('main-content')

/** The first block of the page not scrolled above the scroller's top; none without one. */
export function scrollPlace(): ScrollPlace | null {
  const at = scroller()?.getBoundingClientRect().top
  if (at === undefined) return null
  for (const row of document.querySelectorAll(`${ROWS.page}, ${ROWS.blocks}`)) {
    const blockId = rowId(row)
    if (row.getBoundingClientRect().bottom > at && blockId !== null)
      return { blockId, top: blockTop(row) - at }
  }
  return null
}

/**
 * Scroll the page so `place`'s block, as `mode` draws it, starts where it did; nothing if it is
 * not drawn. Block mode's tree may still be on screen as page mode opens (`ModeSwap`); without a
 * switch between them the one mode on screen needs no naming.
 *
 * Block mode draws a row it has not shown yet as a bare box, a few frames before its block, which
 * tells the room a heading keeps above itself: the place is restored again once it is there,
 * whole, as rows above it drawn in the same frames can have grown too. `placed` runs after each,
 * or at once without the block: what a caller scrolls to from there would be undone by the second.
 */
export function restoreScrollPlace(
  place: ScrollPlace,
  mode?: keyof typeof ROWS,
  placed?: () => void,
): void {
  const box = scroller()
  const rows = document.querySelectorAll(mode ? ROWS[mode] : `${ROWS.page}, ${ROWS.blocks}`)
  const row = [...rows].find((el) => rowId(el) === place.blockId)
  if (box === null || row === undefined) {
    placed?.()
    return
  }
  const restore = (): void => {
    box.scrollTop += blockTop(row) - box.getBoundingClientRect().top - place.top
    placed?.()
  }
  restore()
  if (!row.hasAttribute('data-placeholder')) return
  new MutationObserver((_, observer) => {
    observer.disconnect()
    restore()
  }).observe(row, { childList: true })
}
