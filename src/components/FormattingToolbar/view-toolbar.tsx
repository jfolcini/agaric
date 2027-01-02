/**
 * The view's one formatting toolbar. The focused block's editor surface,
 * or page mode's document while it is edited, publishes its bar here, and
 * `ViewToolbarSlot`, which the view owns, renders it pinned under the view
 * header, in room the view keeps for it. The bar does not live in the block's
 * row or the document's frame, so focusing a block, moving between blocks and
 * leaving the editor move no text. It stays
 * one mounted bar while the focus moves between blocks, as the slot renders
 * the same component in the same place, and it goes once nothing is edited.
 *
 * This module imports no TipTap: the bar arrives as an element.
 */

import type React from 'react'
import { useLayoutEffect, useState, useSyncExternalStore } from 'react'

import { useIsTouch } from '@/hooks/useIsTouch'
import { cn } from '@/lib/utils'

/** A `FormattingToolbar`'s classes in the slot: its buttons over the reading column. */
export const VIEW_TOOLBAR_CLASS =
  'mx-auto h-full max-w-reading rounded-none border-b-0 bg-transparent px-0'

interface ViewBar {
  bar: React.ReactElement
  /** Focus left the bar (or a menu it opened) for `related`. */
  onBlur: (related: Element | null) => void
  /** Its surface is gone: it shows, and does nothing, until the next one's bar (`keepViewToolbar`). */
  left?: boolean
}

let current: ViewBar | null = null
let owner: object | null = null
let keeping: ReturnType<typeof setTimeout> | undefined
/** The longest a bar stays once its surface is gone, if no other takes over. */
const KEEP_MS = 3000
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function stopKeeping(): void {
  clearTimeout(keeping)
  keeping = undefined
  document.removeEventListener('focusin', onFocusElsewhere)
}

/** End `keepViewToolbar`: a bar whose surface is gone goes too. */
export function dropKeptViewToolbar(): void {
  if (keeping === undefined) return
  stopKeeping()
  if (owner !== null) return
  current = null
  emit()
}

/** The next surface's editor publishes its bar once it has the focus. Anything else, a view opened
 * in the middle of the switch among them, takes the focus and has no bar. */
function onFocusElsewhere({ target }: FocusEvent): void {
  if (!(target as Element).closest('.ProseMirror')) dropKeptViewToolbar()
}

/**
 * Keep the bar drawn from one surface to the next: a switch of editing mode takes the focus out of
 * the one it leaves before the one it opens can have it.
 */
export function keepViewToolbar(): void {
  if (current === null) return
  stopKeeping()
  keeping = setTimeout(dropKeptViewToolbar, KEEP_MS)
  document.addEventListener('focusin', onFocusElsewhere)
}

/**
 * Show `bar` as the view's toolbar while the calling surface is mounted. The bar
 * is outside the editor, so its blur does not reach the editor's: `onBlur` takes it.
 */
export function useViewToolbar(
  bar: React.ReactElement,
  onBlur: (related: Element | null) => void,
): void {
  const [token] = useState(() => ({}))
  useLayoutEffect(() => {
    if (owner !== token) stopKeeping()
    current = { bar, onBlur }
    owner = token
    emit()
  })
  useLayoutEffect(
    () => () => {
      // A surface that mounted in the meantime owns the bar now.
      if (owner !== token) return
      current = keeping === undefined ? null : current && { ...current, left: true }
      owner = null
      emit()
    },
    [token],
  )
}

/**
 * `room`: the view edits blocks, so the slot keeps the bar's room under the header
 * at all times (with the scroller's top padding, the bar's `h-7`, and a gap that
 * keeps the edited block's box off the bar's rule), and showing the bar moves
 * nothing. The bar's buttons line up with the blocks' reading column.
 */
export function ViewToolbarSlot({ room }: { room: boolean }): React.ReactElement | null {
  const shown = useSyncExternalStore(subscribe, () => current)
  const isTouch = useIsTouch()
  const onBlur = (e: React.FocusEvent): void => shown?.onBlur(e.relatedTarget as Element | null)
  // The bar is outside the block: Tab goes back into the editor it heads, as when it was inside.
  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key !== 'Tab' || e.shiftKey) return
    const id = (e.target as Element).closest('[role="toolbar"]')?.getAttribute('aria-controls')
    const text = id
      ? document.getElementById(id)?.querySelector<HTMLElement>('[contenteditable="true"]')
      : null
    if (!text) return
    e.preventDefault()
    text.focus()
  }
  // `data-view-toolbar`: the bar showing is no overlay holding the editor (`focusStaysInEditor`).
  // On touch the bar pins above the keyboard (`ToolbarFrame`) and needs no room here.
  if (isTouch) {
    return (
      shown && (
        // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- the toolbar's focus and keys bubble here; the bar inside is the role="toolbar"
        <div data-view-toolbar="" inert={shown.left} onBlur={onBlur} onKeyDown={onKeyDown}>
          {shown.bar}
        </div>
      )
    )
  }
  return (
    // Sticky offsets count from inside the scroller's padding, which the bar covers.
    <div
      className={cn(
        'pointer-events-none sticky top-(--recents-foot) z-20',
        room && 'h-[calc(2.25rem-var(--pane-gutter))]',
      )}
      data-view-toolbar=""
    >
      {shown && (
        // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- the toolbar's focus and keys bubble here; the bar inside is the role="toolbar"
        <div
          inert={shown.left}
          onBlur={onBlur}
          onKeyDown={onKeyDown}
          className="pointer-events-auto absolute -left-(--pane-gutter) -right-(--pane-end) -top-(--pane-gutter) h-7 border-b border-border/40 bg-background pl-(--pane-gutter) pr-[calc(var(--pane-end)+var(--side-room))]"
        >
          {shown.bar}
        </div>
      )}
    </div>
  )
}
