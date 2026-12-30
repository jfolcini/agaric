import { useEffect, useEffectEvent } from 'react'

import type { TextSpan } from '@/editor/click-caret'
import { editedSpan } from '@/editor/held-caret'
import { useIsTouch } from '@/hooks/useIsTouch'
import { isOverlayOpen } from '@/stores/back-handlers'
import { useBlockStore } from '@/stores/blocks'
import { useNavigationStore } from '@/stores/navigation'
import { arrivedByStep } from '@/stores/navigation-history'

/** By page, the line being written as it was left, with its caret. */
const left = new Map<string, { blockId: string; span: TextSpan }>()

/**
 * Back and Forward open the line that was being written when the page was left, at its caret, once
 * `hasBlock` finds it on the page. Not on touch, where that would bring the keyboard up. `active`
 * is false while something else than the outline shows the page.
 */
export function useCaretOnReturn(
  pageId: string,
  active: boolean,
  hasBlock: (blockId: string) => boolean,
): void {
  const isTouch = useIsTouch()

  // The caret is read before each press and key, since the one that leaves may blur the text first.
  // One made elsewhere on the page forgets it: the line was done with. In a menu or a dialog, as
  // the palette the page is left through, it does not.
  const note = useEffectEvent((e: Event) => {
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

  const at = left.get(pageId)
  const isLoaded = at !== undefined && hasBlock(at.blockId)
  const open = useEffectEvent(() => {
    if (!active || isTouch || !at || !arrivedByStep() || isOverlayOpen()) return
    // A block the page was opened at comes first.
    if (useNavigationStore.getState().selectedBlockId !== null) return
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
