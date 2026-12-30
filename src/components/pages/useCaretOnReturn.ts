import { useEffect, useEffectEvent, useState } from 'react'

import type { TextSpan } from '@/editor/click-caret'
import { editedSpan } from '@/editor/held-caret'
import { placeOf } from '@/editor/page-mode/page-mode-switch'
import { useIsTouch } from '@/hooks/useIsTouch'
import { isOverlayOpen } from '@/stores/back-handlers'
import { useBlockStore } from '@/stores/blocks'
import { useNavigationStore } from '@/stores/navigation'
import { arrivedByStep } from '@/stores/navigation-history'

interface Written {
  blockId: string
  span: TextSpan
}

/** By page, the line being written as it was left, with its caret. */
const left = new Map<string, Written>()

/**
 * Back and Forward open the line that was being written when the page was left, at its caret, once
 * `hasBlock` finds it on the page, and only where the page comes back to it: someone who had read
 * on wants the place, not the line. Not on touch, where that would bring the keyboard up. `active`
 * is false while something else than the outline shows the page.
 */
export function useCaretOnReturn(
  pageId: string,
  active: boolean,
  hasBlock: (blockId: string) => boolean,
): void {
  const isTouch = useIsTouch()
  // Read once as the page comes up: what is written on it from then on is for the next return.
  const [arrival, setArrival] = useState(() => ({ pageId, at: left.get(pageId) }))
  if (arrival.pageId !== pageId) setArrival({ pageId, at: left.get(pageId) })
  const settle = () => {
    if (arrival.at !== undefined) setArrival({ pageId, at: undefined })
  }

  // The caret is read before each press and key, since the one that leaves may blur the text first.
  // One made elsewhere on the page forgets it: the line was done with. In a menu or a dialog, as
  // the palette the page is left through, it does not.
  const note = useEffectEvent((e: Event) => {
    settle()
    if (!active || isOverlayOpen()) return
    const at = editedSpan()
    if (at && !(e instanceof KeyboardEvent && e.key === 'Escape')) left.set(pageId, at)
    else left.delete(pageId)
  })
  useEffect(() => {
    document.addEventListener('pointerdown', note, true)
    document.addEventListener('keydown', note, true)
    return () => {
      document.removeEventListener('pointerdown', note, true)
      document.removeEventListener('keydown', note, true)
    }
  }, [])

  const isLoaded = arrival.at !== undefined && hasBlock(arrival.at.blockId)
  const open = useEffectEvent(() => {
    const { at } = arrival
    settle()
    if (!active || isTouch || !at || !arrivedByStep() || isOverlayOpen()) return
    // A block the page was opened at comes first.
    if (useNavigationStore.getState().selectedBlockId !== null) return
    if (placeOf(at.blockId) === null) return
    const { focusedBlockId, selectedBlockIds, setFocused } = useBlockStore.getState()
    if (focusedBlockId === null && selectedBlockIds.length === 0) setFocused(at.blockId, at.span)
  })
  useEffect(() => {
    if (!isLoaded) return undefined
    // After the frame in which the app gives a new view the focus.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(open)
    })
    return () => cancelAnimationFrame(frame)
  }, [pageId, isLoaded])
}
