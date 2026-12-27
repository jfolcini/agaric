/**
 * Selecting blocks by dragging a mouse over them. A drag that starts on a
 * block's text selects that text, and once it leaves the block, the blocks it
 * crosses, growing and shrinking with the pointer and scrolling at the edges;
 * back in the first block it selects text again. One that starts beside the
 * text selects blocks from the start. The page never holds a text selection
 * over several blocks, which a copy would take with the app's own markup.
 *
 * Touch keeps its own gestures. A press on a control, the drag handle or a
 * link the browser drags is theirs.
 */

import { useEffect } from 'react'
import type { StoreApi } from 'zustand'

import { caretAt } from '@/editor/click-caret'
import { edgeSpeedY } from '@/hooks/useAutoScrollOnDrag'
import { shouldReduceMotion } from '@/lib/preferences'
import { scrollParentY } from '@/lib/scroll-parent'
import { MOUSE_DRAG_ACTIVATION_DISTANCE } from '@/lib/touch-press'
import type { MountedIds } from '@/lib/zoom-scope'
import { useBlockStore } from '@/stores/blocks'
import type { PageBlockState } from '@/stores/page-blocks'
import { forEachPageStore, storeOwnsBlock } from '@/stores/page-blocks'

const ROW = 'li[data-block-id]'
const TEXT = '.block-static, .block-editor'
const CONTROL =
  'button, input, select, textarea, video, audio, iframe, [role="button"], [role="checkbox"]'

/** On the root element while blocks are being selected: no text is (`index.css`). */
const SELECTING = 'block-drag-selecting'

const idOf = (row: Element): string => row.getAttribute('data-block-id') ?? ''

/** The row `element` is in, an embed's rows being part of the block that shows it. */
function rowOf(element: Element): HTMLElement | null {
  let row = element.closest<HTMLElement>(ROW)
  for (let outer = row; outer; outer = outer.parentElement?.closest<HTMLElement>(ROW) ?? null)
    row = outer
  return row
}

/** Every page's blocks shown in `area`, in order: a drag can cross the journal's days. */
function rowsIn(area: ParentNode): HTMLElement[] {
  const owned = new Set<string>()
  forEachPageStore((_pageId, store) => {
    for (const { id } of store.getState().blocks) owned.add(id)
  })
  return [...area.querySelectorAll<HTMLElement>(ROW)].filter(
    (row) => owned.has(idOf(row)) && rowOf(row) === row,
  )
}

/** The last of `rows` that starts above `y`, else the first. */
function rowAtY(rows: readonly HTMLElement[], y: number): HTMLElement | undefined {
  let low = 0
  let high = rows.length - 1
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if ((rows[middle] as HTMLElement).getBoundingClientRect().top <= y) low = middle
    else high = middle - 1
  }
  return rows[low]
}

/** The row a press at `y` starts on: the one pressed, or the one beside a press in the margin. */
function pressedRow(target: Element, y: number): HTMLElement | null {
  const row = rowOf(target)
  if (row !== null) return row
  for (const list of target.querySelectorAll('ul.block-tree')) {
    const { top, bottom } = list.getBoundingClientRect()
    if (y >= top && y < bottom) return rowAtY(rowsIn(list), y) ?? null
  }
  return null
}

function swallowClick(event: MouseEvent): void {
  event.preventDefault()
  event.stopPropagation()
}

const dropTextSelection = (): void => getSelection()?.removeAllRanges()

/** Follow a press on block `id` at `press` until it ends. Returns what ends it early. */
function followDrag(id: string, press: PointerEvent, area: HTMLElement | null): () => void {
  const root = document.documentElement
  const rowOfStart = () => document.querySelector<HTMLElement>(`${ROW}[data-block-id="${id}"]`)
  const box = rowOfStart()?.getBoundingClientRect()
  /** Where in its row the drag starts, which scrolls with it. */
  const from = { x: press.clientX - (box?.left ?? 0), y: press.clientY - (box?.top ?? 0) }
  const onText = (press.target as Element).closest(TEXT) !== null
  let pointer = { x: press.clientX, y: press.clientY }
  let selecting = false
  /** Whether the drag has selected blocks: its first block's text is then its static render's. */
  let selected = false
  let frame: number | null = null

  const select = (rows: readonly HTMLElement[], over: string): void => {
    if (!selecting) {
      selecting = true
      root.classList.add(SELECTING)
      document.addEventListener('selectionchange', dropTextSelection)
      dropTextSelection()
    }
    if (!selected) {
      selected = true
      // The block being edited saves as it does when a press elsewhere leaves it.
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
      if (!shouldReduceMotion()) frame = requestAnimationFrame(scroll)
    }
    const state = useBlockStore.getState()
    if (state.selectionAnchorId === id && state.selectionFocusId === over) return
    if (state.selectionAnchorId !== id) {
      state.clearSelected()
      state.rangeSelect(id, [] as unknown as MountedIds)
    }
    // The rows shown, which is what `MountedIds` stands for, across every mounted page.
    if (over !== id) state.rangeSelect(over, rows.map(idOf) as unknown as MountedIds)
  }

  /** Back in the first block: its text from where the drag started to the pointer. */
  const selectText = (): void => {
    if (selecting) {
      selecting = false
      root.classList.remove(SELECTING)
      document.removeEventListener('selectionchange', dropTextSelection)
      useBlockStore.getState().clearSelected()
    }
    const at = rowOfStart()?.getBoundingClientRect()
    const start = at && caretAt(at.left + from.x, at.top + from.y)
    const end = caretAt(pointer.x, pointer.y)
    if (start && end)
      getSelection()?.setBaseAndExtent(start.node, start.offset, end.node, end.offset)
  }

  const track = (): void => {
    const rows = rowsIn(area ?? document)
    const over = rowAtY(rows, pointer.y)
    if (over === undefined) return
    if (!onText || idOf(over) !== id) select(rows, idOf(over))
    else if (selected) selectText()
  }

  /** Near the scroller's top or bottom edge, scroll it, faster the nearer. */
  const scroll = (): void => {
    frame = requestAnimationFrame(scroll)
    const speed = area === null ? 0 : edgeSpeedY(area, pointer.y)
    if (speed === 0 || !selecting) return
    area?.scrollBy(0, speed)
    track()
  }

  const move = (event: PointerEvent): void => {
    pointer = { x: event.clientX, y: event.clientY }
    const travel = Math.hypot(pointer.x - press.clientX, pointer.y - press.clientY)
    // From the margin a few pixels are a drag: there is no text there to select.
    if (selected || travel >= (onText ? MOUSE_DRAG_ACTIVATION_DISTANCE : 4)) track()
  }

  const end = (): void => {
    if (frame !== null) cancelAnimationFrame(frame)
    root.classList.remove(SELECTING)
    document.removeEventListener('selectionchange', dropTextSelection)
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', end)
    window.removeEventListener('pointercancel', end)
    window.removeEventListener('blur', end)
    if (!selected) return
    // The click the release makes is the drag's: it would clear the selection, or edit a block.
    window.addEventListener('click', swallowClick, { capture: true, once: true })
    setTimeout(() => window.removeEventListener('click', swallowClick, true))
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', end)
  // The browser took the press over (a link's own drag), or the window lost its release.
  window.addEventListener('pointercancel', end)
  window.addEventListener('blur', end)
  return end
}

/** Select blocks by a mouse drag that starts on, or beside, one of `pageStore`'s. */
export function useBlockDragSelect(pageStore: StoreApi<PageBlockState>): void {
  useEffect(() => {
    let end: (() => void) | null = null
    const down = (event: PointerEvent): void => {
      const { target } = event
      if (event.pointerType !== 'mouse' || event.button !== 0 || event.defaultPrevented) return
      if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return
      if (!(target instanceof Element) || target.closest(CONTROL) !== null) return
      const row = pressedRow(target, event.clientY)
      if (row === null || !storeOwnsBlock(pageStore, idOf(row))) return
      end?.()
      end = followDrag(idOf(row), event, scrollParentY(row))
    }
    document.addEventListener('pointerdown', down)
    return () => {
      document.removeEventListener('pointerdown', down)
      end?.()
    }
  }, [pageStore])
}
