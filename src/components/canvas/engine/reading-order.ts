/**
 * reading-order — the order Tab walks a canvas's cards in (#7214): rows, top to bottom, then left
 * to right within a row, never DOM order. A row is the topmost card left and every card whose
 * vertical centre lies within half that card's height below its centre.
 */

import type { CanvasStore } from '@/components/canvas/engine/store'
import type { CanvasRect } from '@/lib/canvas-props'
import { isTabKey } from '@/lib/keyboard-config/keys'

/** A card as drawn, by id. */
export type PlacedCard = { id: string } & CanvasRect

const centreY = (c: PlacedCard): number => c.y + c.h / 2

/** Ids break every tie, so the order never depends on the order the cards came in. */
const byId = (a: PlacedCard, b: PlacedCard): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

export function readingOrder(cards: Iterable<PlacedCard>): string[] {
  const down = [...cards].toSorted((a, b) => centreY(a) - centreY(b) || a.x - b.x || byId(a, b))
  const rows: PlacedCard[][] = []
  for (const card of down) {
    const row = rows.at(-1)
    const first = row?.[0]
    if (row && first && centreY(card) - centreY(first) <= first.h / 2) row.push(card)
    else rows.push([card])
  }
  return rows.flatMap((row) =>
    row.toSorted((a, b) => a.x - b.x || centreY(a) - centreY(b) || byId(a, b)).map((c) => c.id),
  )
}

/** The ids of `store`'s cards in reading order, by their drawn boxes. */
export function cardsInReadingOrder(store: CanvasStore): string[] {
  return readingOrder(
    store.order.flatMap((id) => {
      const rect = store.drawnRect(id)
      return rect ? [{ id, ...rect }] : []
    }),
  )
}

/**
 * The card Tab (or, `back`, Shift+Tab) selects in `order`: the one after the last selected card,
 * or before the first; from a selected connector, after or before its source card; with nothing
 * selected, the first or the last. Null past either end.
 */
export function tabStop(
  order: readonly string[],
  selection: ReadonlySet<string>,
  edgeSource: string | null,
  back: boolean,
): string | null {
  const at = order.flatMap((id, i) => (id === edgeSource || selection.has(id) ? [i] : []))
  if (at.length === 0) return (back ? order.at(-1) : order[0]) ?? null
  const from = back ? Math.min(...at) : Math.max(...at)
  return order[from + (back ? -1 : 1)] ?? null
}

/**
 * Hand `go` the card Tab or Shift+Tab (`e`) reaches in `store`'s reading order. False when `e` is
 * neither, or reaches past either end: the browser then moves the focus out of the canvas, so the
 * canvas is no keyboard trap (WCAG 2.1.2).
 */
export function tabToCard(
  e: Pick<KeyboardEvent, 'key' | 'code' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'altKey'>,
  store: CanvasStore,
  go: (id: string) => void,
): boolean {
  if (!isTabKey(e) || e.ctrlKey || e.metaKey || e.altKey) return false
  const next = tabStop(
    cardsInReadingOrder(store),
    store.selection,
    store.selectedEdge?.source ?? null,
    e.shiftKey,
  )
  if (next === null) return false
  go(next)
  return true
}
