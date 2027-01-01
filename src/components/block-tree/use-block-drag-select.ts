/**
 * What dragging a mouse over blocks selects. A drag that starts on text
 * highlights the words it crosses, over any number of blocks: the browser draws
 * that itself, but neither out of the block being edited nor from a press that
 * keeps another block's editor (`keepEditorUntilClick`), so those drags leave
 * the editor and highlight from here. One that starts beside the text selects
 * whole blocks, growing and shrinking with the pointer. Both scroll at the
 * edges. `highlight-copy.ts` copies a highlight. Text that is not a block's own,
 * such as an embed's, is the browser's to highlight.
 *
 * Touch keeps its own gestures. A press on a control, the drag handle or a
 * link the browser drags is theirs.
 */

import { useEffect } from 'react'
import { flushSync } from 'react-dom'
import type { StoreApi } from 'zustand'

import { caretAt } from '@/editor/click-caret'
import { edgeSpeedY } from '@/hooks/useAutoScrollOnDrag'
import { isEditableTarget } from '@/lib/keyboard-config'
import { shouldReduceMotion } from '@/lib/preferences'
import { scrollParentY } from '@/lib/scroll-parent'
import { MOUSE_DRAG_ACTIVATION_DISTANCE } from '@/lib/touch-press'
import type { MountedIds } from '@/lib/zoom-scope'
import { selectCursorBlockId, useBlockStore } from '@/stores/blocks'
import type { PageBlockState } from '@/stores/page-blocks'
import { forEachPageStore, storeOwnsBlock } from '@/stores/page-blocks'

const ROW = 'li[data-block-id]'
const TEXT = '.block-static, .block-editor'
const CONTROL =
  'button, input, select, textarea, video, audio, iframe, [role="button"], [role="checkbox"]'

/** On the root element while whole blocks are being selected: no text is (`layout.css`). */
const SELECTING = 'block-drag-selecting'

/** On the root element while text is being highlighted: only the notes' is (`layout.css`). */
const HIGHLIGHTING = 'block-drag-highlighting'

const idOf = (row: Element): string => row.getAttribute('data-block-id') ?? ''

/** The row `element` is in, an embed's rows being part of the block that shows it. */
function rowOf(element: Element): HTMLElement | null {
  let row = element.closest<HTMLElement>(ROW)
  for (let outer = row; outer; outer = outer.parentElement?.closest<HTMLElement>(ROW) ?? null)
    row = outer
  return row
}

/** The ids of `rows`: the rows shown, which `MountedIds` stands for, across every mounted page. */
function shownIds(rows: readonly HTMLElement[]): MountedIds {
  const ids: readonly string[] = rows.map(idOf)
  return ids as MountedIds
}

/** Every page's blocks shown in `area`, in order: a drag can cross the journal's days. */
export function rowsIn(area: ParentNode): HTMLElement[] {
  const owned = new Set<string>()
  forEachPageStore((_pageId, store) => {
    for (const { id } of store.getState().blocks) owned.add(id)
  })
  return [...area.querySelectorAll<HTMLElement>(ROW)].filter(
    (row) => owned.has(idOf(row)) && rowOf(row) === row,
  )
}

/**
 * The rows a range from or to block `id` goes through: all that are shown around it, those of a
 * journal view's other days and of a tag's notes included. `own`, its page's, where they are not
 * all among those.
 */
export function rowsAround(id: string | null, own: MountedIds): MountedIds {
  const row =
    id === null ? null : document.querySelector<HTMLElement>(`${ROW}[data-block-id="${id}"]`)
  if (row === null) return own
  const shown = shownIds(rowsIn(scrollParentY(row) ?? document))
  const among = new Set(shown)
  return own.every((other) => among.has(other)) ? shown : own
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

/** How far above the first row or below the last a press still starts on it. */
const NEAR = 40

/**
 * The row a press at `y` starts on: the one pressed, or the nearest one to a press beside the
 * rows, or just above or below them.
 */
function pressedRow(target: Element, y: number): HTMLElement | null {
  const row = rowOf(target)
  if (row !== null) return row
  let nearest: Element | null = null
  let least = NEAR
  for (const list of target.querySelectorAll('ul.block-tree')) {
    const { top, bottom } = list.getBoundingClientRect()
    const away = Math.max(top - y, y - bottom, 0)
    if (away >= least) continue
    least = away
    nearest = list
  }
  return nearest === null ? null : (rowAtY(rowsIn(nearest), y) ?? null)
}

function swallowClick(event: MouseEvent): void {
  event.preventDefault()
  event.stopPropagation()
}

/** Hand the click that the release now ending a press makes, if it makes one, to `handle` alone. */
function takeClick(handle: (event: MouseEvent) => void): void {
  window.addEventListener('click', handle, { capture: true, once: true })
  setTimeout(() => window.removeEventListener('click', handle, true))
}

const dropHighlight = (): void => getSelection()?.removeAllRanges()

/** Whether `range` is drawn at `x, y`. */
const drawnOver = (range: Range, x: number, y: number): boolean =>
  [...range.getClientRects()].some(
    (box) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom,
  )

/** Whether the highlight is at `x, y`. */
function isHighlightAt(x: number, y: number): boolean {
  const selection = getSelection()
  return selection?.isCollapsed === false && drawnOver(selection.getRangeAt(0), x, y)
}

/** Whether text is drawn at `x, y`. */
function isTextAt(x: number, y: number): boolean {
  const at = caretAt(x, y)
  if (!(at?.node instanceof Text)) return false
  const range = document.createRange()
  range.selectNodeContents(at.node)
  return drawnOver(range, x, y)
}

interface Drag {
  press: PointerEvent
  /** What scrolls at its edges. */
  area: HTMLElement | null
  /** How far the pointer goes before it is a drag. */
  distance: number
  /** The pointer is at `x, y`, or the area scrolled under it. Whether the drag is over blocks, not within its first one. */
  track: (x: number, y: number) => boolean
  /** Escape ends the drag, the press still held. */
  escapes: boolean
  /** The press ended; `within` is whether after a drag that ended in its first block. */
  end: (within: boolean) => void
}

/** Follow a drag until its press ends. Returns what ends it early. */
function follow({ press, area, distance, escapes, track, end }: Drag): () => void {
  let pointer = { x: press.clientX, y: press.clientY }
  let dragging = false
  let overBlocks = false
  let frame: number | null = null

  /** Near the scroller's top or bottom edge, scroll it, faster the nearer. */
  const scroll = (): void => {
    frame = requestAnimationFrame(scroll)
    const speed = area === null || !overBlocks ? 0 : edgeSpeedY(area, pointer.y)
    if (speed === 0) return
    area?.scrollBy(0, speed)
    overBlocks = track(pointer.x, pointer.y)
  }

  const move = (event: PointerEvent): void => {
    pointer = { x: event.clientX, y: event.clientY }
    const travel = Math.hypot(pointer.x - press.clientX, pointer.y - press.clientY)
    if (!dragging && travel < distance) return
    dragging = true
    if (!shouldReduceMotion()) frame ??= requestAnimationFrame(scroll)
    overBlocks = track(pointer.x, pointer.y)
  }

  /** The key goes on, and clears what the drag selected. */
  const escape = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || !dragging) return
    overBlocks = false
    stop()
    const held = new AbortController()
    const { signal } = held
    const release = (): void => {
      held.abort()
      takeClick(swallowClick)
    }
    window.addEventListener('pointerup', release, { signal })
    // The window lost the release: the next press, and its click, are not this drag's.
    window.addEventListener('pointerdown', () => held.abort(), { capture: true, signal })
  }

  const stop = (): void => {
    if (frame !== null) cancelAnimationFrame(frame)
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', stop)
    window.removeEventListener('pointercancel', stop)
    window.removeEventListener('blur', stop)
    window.removeEventListener('keydown', escape, true)
    end(dragging && !overBlocks)
    dragging = false
    if (!overBlocks) return
    overBlocks = false
    // The click the release makes is the drag's: it would clear the selection, or edit a block.
    takeClick(swallowClick)
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', stop)
  // The browser took the press over (a link's own drag), or the window lost its release.
  window.addEventListener('pointercancel', stop)
  window.addEventListener('blur', stop)
  if (escapes) window.addEventListener('keydown', escape, true)
  return stop
}

/** A drag from text in block `id`: highlight the words from there to the pointer. */
function highlightDrag(id: string, press: PointerEvent, area: HTMLElement | null): () => void {
  const target = press.target as Element
  const inEditor = target.closest('.block-editor') !== null
  const box = target.closest(ROW)?.getBoundingClientRect()
  /** Where in its row the drag starts. */
  const from = { x: press.clientX - (box?.left ?? 0), y: press.clientY - (box?.top ?? 0) }
  const onHighlight = isHighlightAt(press.clientX, press.clientY)
  /**
   * The browser asks at the first move whether the press drags the highlight's text, which it must
   * still find there. After a second click it drags none, and the moves go on as any others.
   */
  let leaveMove = onHighlight
  /** Whether the highlight is drawn from here, and where it starts. */
  let drawn = false
  let start: ReturnType<typeof caretAt> = null
  /** The pointer's height while it is over the sidebar. */
  let besideY: number | null = null
  let frame: number | null = null

  /** The start of the notes' line at the pointer's height. */
  const caretBeside = (): ReturnType<typeof caretAt> => {
    if (area === null || besideY === null) return null
    const over = rowAtY(rowsIn(area), besideY)
    if (over === undefined) return null
    const text = over.querySelector(TEXT) ?? over
    const { left, top, bottom } = text.getBoundingClientRect()
    const at = caretAt(left, Math.min(Math.max(besideY, top + 1), bottom - 1))
    // Text scrolled out of the pane has the top bar at its place.
    return at !== null && over.contains(at.node) ? at : { node: text, offset: 0 }
  }

  /**
   * WebKit takes a pointer over the sidebar for the next text it may select, the top bar's, and
   * does so again by itself as it scrolls the pane: put right before each frame is drawn.
   */
  const keepInNotes = (): void => {
    const at = caretBeside()
    if (at !== null && getSelection()?.rangeCount) getSelection()?.extend(at.node, at.offset)
  }
  const keepEachFrame = (): void => {
    keepInNotes()
    frame = besideY === null ? null : requestAnimationFrame(keepEachFrame)
  }

  const track = (x: number, y: number): boolean => {
    if (leaveMove) return (leaveMove = false)
    document.documentElement.classList.add(HIGHLIGHTING)
    besideY = area !== null && x < area.getBoundingClientRect().left ? y : null
    if (besideY !== null) frame ??= requestAnimationFrame(keepEachFrame)
    const over = rowAtY(rowsIn(area ?? document), y)
    if (over === undefined) return false
    const overBlocks = idOf(over) !== id
    const state = useBlockStore.getState()
    if (selectCursorBlockId(state) !== null) state.clearSelected()
    if (!drawn && state.focusedBlockId !== null && (overBlocks || !inEditor)) {
      drawn = true
      // The block being edited saves as it does when a press elsewhere leaves it, and shows its text.
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
      flushSync(() => state.setFocused(null))
    }
    // The browser follows the pointer and the scroll itself. Were its highlight set here too, it
    // would find the press inside it, and drag the text.
    if (!drawn) return overBlocks
    const end = caretBeside() ?? caretAt(x, y)
    if (end === null) return overBlocks
    if (start?.node.isConnected !== true) {
      const at = document.querySelector(`${ROW}[data-block-id="${id}"]`)?.getBoundingClientRect()
      start = at === undefined ? null : caretAt(at.left + from.x, at.top + from.y)
    }
    if (start) getSelection()?.setBaseAndExtent(start.node, start.offset, end.node, end.offset)
    return overBlocks
  }
  /**
   * Where the first move is already out of the block, the highlight drawn here is under the press
   * when the browser asks, and it would drag that text. A picture or a link is still dragged.
   */
  const keepHighlighting = (event: DragEvent): void => {
    const own = event.target instanceof HTMLElement && event.target.draggable
    if (drawn && !own) event.preventDefault()
  }
  window.addEventListener('dragstart', keepHighlighting, true)
  const end = (within: boolean): void => {
    window.removeEventListener('dragstart', keepHighlighting, true)
    document.documentElement.classList.remove(HIGHLIGHTING)
    keepInNotes()
    besideY = null
    if (!within || getSelection()?.isCollapsed !== false) return
    // Let go beside the words, the click is the block's all the same: it opens with them selected.
    takeClick((event) => {
      const text = document.querySelector<HTMLElement>(`.block-static[data-block-id="${id}"]`)
      if (text === null || text.contains(event.target as Node)) return
      swallowClick(event)
      text.click()
    })
  }
  // The browser goes on with its own highlight, whatever the key.
  return follow({
    press,
    area,
    distance: MOUSE_DRAG_ACTIVATION_DISTANCE,
    escapes: false,
    track,
    end,
  })
}

/** A drag from beside block `id`: select the blocks from it to the pointer. */
function blocksDrag(id: string, press: PointerEvent, area: HTMLElement | null): () => void {
  const root = document.documentElement
  let selecting = false
  const track = (_x: number, y: number): boolean => {
    const rows = rowsIn(area ?? document)
    const over = rowAtY(rows, y)
    if (over === undefined) return selecting
    if (!selecting) {
      selecting = true
      root.classList.add(SELECTING)
      document.addEventListener('selectionchange', dropHighlight)
      dropHighlight()
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    }
    const state = useBlockStore.getState()
    const overId = idOf(over)
    if (state.selectionAnchorId === id && state.selectionFocusId === overId) return true
    if (state.selectionAnchorId !== id) {
      state.clearSelected()
      state.rangeSelect(id, shownIds([]))
    }
    if (overId !== id) state.rangeSelect(overId, shownIds(rows))
    return true
  }
  const end = (): void => {
    root.classList.remove(SELECTING)
    document.removeEventListener('selectionchange', dropHighlight)
  }
  // There is no text to select there, so a few pixels are a drag.
  return follow({ press, area, distance: 4, escapes: true, track, end })
}

/** Highlight text, or select blocks, by a mouse drag that starts on, or beside, one of `pageStore`'s. */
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
      const onText = target.closest(TEXT) !== null
      if (!onText && isTextAt(event.clientX, event.clientY)) return
      // A press starts anew: on a highlight the browser would drag its text, or keep it at a click.
      if (!isEditableTarget(document.activeElement)) dropHighlight()
      end = (onText ? highlightDrag : blocksDrag)(idOf(row), event, scrollParentY(row))
    }
    document.addEventListener('pointerdown', down)
    return () => {
      document.removeEventListener('pointerdown', down)
      end?.()
    }
  }, [pageStore])
}
