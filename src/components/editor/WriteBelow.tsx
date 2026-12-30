/**
 * WriteBelow — the end of a page's notes (its Add block row), which also takes a click on the
 * empty part of the view beside or below it, so writing can start there. Mouse and touch only:
 * the keyboard has the row's own button.
 */

import type React from 'react'
import { useEffect, useEffectEvent, useRef } from 'react'

import { getActiveEditor } from '@/editor/active-editor'
import { isPopupOpen } from '@/lib/overlay-events'
import { useBlockStore } from '@/stores/blocks'

/** How far a press may move, in px, and still be a click and not a sweep over text. */
const SWEEP = 8

/** Whether `e` is on nothing: a box around `row`, and no higher than it. */
function onEmptyBelow(e: MouseEvent, row: HTMLElement): boolean {
  const target = e.target as Element
  return (
    target.contains(row) &&
    target.closest('#main-content') !== null &&
    e.clientY >= row.getBoundingClientRect().top
  )
}

/** Whether the caret is in block mode's last line and that line is empty. */
function onEmptyLastLine(): boolean {
  const editor = getActiveEditor()
  if (editor === null || !editor.isFocused || !editor.isEmpty) return false
  const row = editor.view.dom.closest('li[data-block-id]')
  return row !== null && row.nextElementSibling?.hasAttribute('data-block-id') !== true
}

export function WriteBelow({
  onWrite,
  className,
  children,
}: {
  /** `null` while a click there writes nothing: zoomed into a block, the page's end is hidden. */
  onWrite: (() => void) | null
  className?: string
  children?: React.ReactNode
}): React.ReactElement {
  const rowRef = useRef<HTMLDivElement>(null)
  // A click with several blocks selected only ends the selection (`useBlockMultiSelect`); one is
  // what Escape leaves of the line just written.
  const takesPress = useEffectEvent(
    () => onWrite !== null && useBlockStore.getState().selectedBlockIds.length < 2,
  )
  const write = useEffectEvent(() => onWrite?.())

  useEffect(() => {
    let press: PointerEvent | null = null
    let clicked = false
    const onPointerDown = (e: PointerEvent): void => {
      const row = rowRef.current
      // A press that closes an open menu, list or popover does only that.
      const taken =
        e.button === 0 && row !== null && !isPopupOpen() && takesPress() && onEmptyBelow(e, row)
      press = taken ? e : null
    }
    // The line being edited keeps the focus where a blur would close its editor: on an empty last
    // line, which is the one to write in, and on a tap, whose blur comes before its click.
    const onMouseDown = (e: MouseEvent): void => {
      if (press !== null && (press.pointerType === 'touch' || onEmptyLastLine())) e.preventDefault()
    }
    const onClick = (e: MouseEvent): void => {
      const from = press
      press = null
      // The second click of a double one was meant for what the first one opened this page from.
      clicked ||= e.detail < 2
      if (!clicked) return
      if (from === null || rowRef.current === null || !onEmptyBelow(e, rowRef.current)) return
      if (Math.hypot(e.clientX - from.clientX, e.clientY - from.clientY) > SWEEP) return
      if (!onEmptyLastLine()) write()
    }
    // Before what is open closes on this same press.
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('mousedown', onMouseDown)
    document.addEventListener('click', onClick)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('mousedown', onMouseDown)
      document.removeEventListener('click', onClick)
    }
  }, [])

  return (
    <div ref={rowRef} data-slot="under-lines" className={className}>
      {children}
    </div>
  )
}
