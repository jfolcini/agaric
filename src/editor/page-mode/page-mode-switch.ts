/**
 * What a switch between block mode and page mode carries over: the
 * caret, as a block and a position in that block's own document (block mode's
 * editor holds one block's content as its document, page mode's `pageBlock`
 * holds the same nodes), and the place the page is scrolled to, as the block
 * at the top of the app's scroller. A block is the place, not the scroll
 * offset: the two modes draw a block at different heights. Back, a closed zoom
 * and *Edit as Markdown* come back to a place the same way (`holdScroll`). No
 * TipTap here: `usePageMode` imports it statically.
 */

import { whileLoading } from '@/lib/while-loading'

export interface BlockCaret {
  blockId: string
  /** The caret's position in the block's own document. */
  pos: number
}

export interface ScrollPlace {
  /** Null among journal days without a block. */
  blockId: string | null
  /** How far below the scroller's top the block, else the day, starts. */
  top: number
  /** The journal day at the top: its tree mounts only once it is in view, and it may have none. */
  day?: { id: string; top: number }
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

const DAYS = '#main-content section[id^="journal-"]'

function rowId(row: Element): string | null {
  return row.getAttribute('data-page-block-id') ?? row.getAttribute('data-block-id')
}

/** The rows of the notes on screen: not those of a side pane or a panel. */
export const drawnRows = (): Element[] => [
  ...document.querySelectorAll(`${ROWS.page}, ${ROWS.blocks}`),
]

/** Where a row's block starts: past the room a heading keeps above itself, which page mode's row leaves out. */
function blockTop(row: Element): number {
  return (row.querySelector('.sortable-block') ?? row).getBoundingClientRect().top
}

const scroller = (): HTMLElement | null => document.getElementById('main-content')

/**
 * The first block of the page not scrolled above the scroller's top, of those `counts` is true for,
 * and the journal day there; none without either.
 */
export function scrollPlace(counts = (_id: string | null) => true): ScrollPlace | null {
  const at = scroller()?.getBoundingClientRect().top
  if (at === undefined) return null
  const shows = (el: Element): boolean => el.getBoundingClientRect().bottom > at
  const section = [...document.querySelectorAll(DAYS)].find(shows)
  const day = section && { id: section.id, top: section.getBoundingClientRect().top - at }
  const row = drawnRows().find((el) => shows(el) && counts(rowId(el)))
  if (row) return { blockId: rowId(row), top: blockTop(row) - at, ...(day && { day }) }
  return day ? { blockId: null, top: day.top, day } : null
}

/** `scrollPlace` for a change of the page's layout to keep; none at its top, where the title is to stay. */
export function placeToKeep(): ScrollPlace | null {
  return (scroller()?.scrollTop ?? 0) === 0 ? null : scrollPlace()
}

/** `placeToKeep` for page mode, which has no zoom: a zoomed block is a place too with nothing scrolled. */
export function placeForPage(): ScrollPlace | null {
  const zoomed = document.querySelector('#main-content [data-zoom-crumb]') !== null
  return zoomed ? scrollPlace() : placeToKeep()
}

/** Where page mode opens: where the tree it takes over from shows the page by now (`ModeSwap`), else `asked`. */
export function placeToOpen(asked: ScrollPlace | null): ScrollPlace | null {
  const outgoing = document.querySelector('[data-slot="mode-swap-outgoing"]')
  return outgoing === null ? asked : placeForPage()
}

/** Where block `blockId` starts in the view; null when it does not. */
export function placeOf(blockId: string): ScrollPlace | null {
  const box = scroller()
  const row = findRow(blockId)
  if (box === null || row === undefined) return null
  const top = blockTop(row) - box.getBoundingClientRect().top
  return top >= 0 && top < box.clientHeight ? { blockId, top } : null
}

function findRow(blockId: string | null, mode?: keyof typeof ROWS): Element | undefined {
  const rows = mode ? [...document.querySelectorAll(ROWS[mode])] : drawnRows()
  return rows.find((el) => rowId(el) === blockId)
}

export function scrollRowTo(box: HTMLElement, row: Element, top: number): void {
  box.scrollTop += blockTop(row) - box.getBoundingClientRect().top - top
}

/**
 * Scroll the page so `place`'s block, as `mode` draws it, starts where it did; nothing if it is
 * not drawn. Without a switch between them the one mode on screen needs no naming.
 *
 * Block mode draws a row it has not shown yet as a bare box, a few frames before its block, which
 * tells the room a heading keeps above itself: the place is restored again once it is there,
 * whole, as rows above it drawn in the same frames can have grown too. `again` runs after that.
 */
export function restoreScrollPlace(
  place: ScrollPlace,
  mode?: keyof typeof ROWS,
  again?: () => void,
): void {
  const box = scroller()
  const row = findRow(place.blockId, mode)
  if (box === null || row === undefined) return
  const restore = (): void => scrollRowTo(box, row, place.top)
  restore()
  if (!row.hasAttribute('data-placeholder')) return
  new MutationObserver((_, observer) => {
    observer.disconnect()
    restore()
    again?.()
  }).observe(row, { childList: true })
}

let stopHold = (): void => {}

/**
 * Bring a view that is still loading back to `place`, or to the offset `top` (null: stay) while its
 * block is not drawn, by `mode` if one is named (block mode's tree is still on screen as page mode
 * opens, `ModeSwap`), and keep it there: until the user acts, the view scrolls itself, or it has had
 * the time to load. The browser keeps what is on screen still as content grows above it, which here
 * is what loads first (a page's references, its blocks coming in above them), so it is told not to
 * meanwhile. A hold ends the one before it, whose end would turn that back on. Returns what stops
 * it; `onEnd` runs once it has.
 */
export function holdScroll(
  place: ScrollPlace | null,
  top: number | null,
  onEnd?: () => void,
  mode?: keyof typeof ROWS,
): () => void {
  stopHold()
  const box = scroller()
  let reached: number | null = null
  let reachedEnd = false
  const atEnd = (el: HTMLElement): boolean => el.scrollTop + el.clientHeight >= el.scrollHeight - 1
  // Content that shrinks leaves the scroller at its end, which nobody scrolled to, and may have
  // grown again by the next frame.
  const scrolledAway = (el: HTMLElement): boolean =>
    reached !== null &&
    (el.scrollTop > reached || (el.scrollTop < reached && !reachedEnd && !atEnd(el)))
  box?.style.setProperty('overflow-anchor', 'none')
  stopHold = whileLoading(
    () => {
      if (box === null || scrolledAway(box)) return false
      const row = place?.blockId != null && findRow(place.blockId, mode)
      const day = place?.day && document.getElementById(place.day.id)
      if (row) scrollRowTo(box, row, place.top)
      // Not yet as tall as it was, it could end above the view, where its tree never mounts.
      else if (day) scrollRowTo(box, day, Math.max(place.day?.top ?? 0, 1 - day.clientHeight))
      else if (top !== null) box.scrollTop = top
      reached = box.scrollTop
      reachedEnd = atEnd(box)
      return true
    },
    () => {
      box?.style.removeProperty('overflow-anchor')
      onEnd?.()
    },
  )
  return stopHold
}
