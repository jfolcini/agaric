import { useCallback, useEffect, useRef } from 'react'

import { haptic } from '@/lib/haptics'
import { pageLinkIdAt } from '@/lib/link-chip'
import { exceedsThreshold, isInsideEditableText, LONG_PRESS_DELAY } from '@/lib/touch-press'

/**
 * One touch gesture on a block row, shared with the dnd-kit TouchSensor that
 * `SortableBlock` wires to the same row with the same delay and tolerance:
 *
 *   - Hold 400 ms without moving → the row lifts (the sensor activates; this
 *     hook ticks the haptic).
 *   - Then move → it is a drag; this hook opens nothing.
 *   - Then release without moving → the block menu opens at the press point.
 *   - Move past 5 px before the hold → scroll or swipe; both the drag and the
 *     menu are abandoned.
 *
 * The hold is recognised by two independent timers (the sensor's and this
 * one's) started by the same `touchstart`, so the menu never waits on dnd-kit
 * state. Inside the mounted editor's contenteditable the native long-press owns
 * the gesture (word selection, the touch route to the selection bubble), so
 * neither starts there, and the `contextmenu` it sends with the selected word
 * is left alone: `isInsideEditableText` gates all three. A double tap there
 * selects the word too, and Android sends its `contextmenu` as a mouse's: one
 * that follows a touch on the text at once is that touch's.
 *
 * Anywhere else the native long-press must not select: once a selection shows,
 * Android takes the touch from the page (`touchcancel`), and the hold ends with
 * neither a drag nor a menu. Clearing it afterwards loses that race now and
 * then, so no selection starts while a press is on.
 *
 * Android fires a native `contextmenu` at its own long-press timeout (400 ms
 * by default, racing both timers). `handleContextMenu` suppresses it and
 * opens nothing while a touch press on the row is pending or a drag is
 * active: the release decides, or the menu would pop under the finger and
 * stay open through a drag. A `contextmenu` or `touchend` a nested element
 * already prevented (`NewTabTarget` opened its own menu) ends the press
 * instead, so one gesture opens one menu.
 */

export function linkUrlAt(target: EventTarget | null): string | undefined {
  if (!(target instanceof Element)) return undefined
  const linkEl = target.closest('.external-link')
  return linkEl
    ? (linkEl.getAttribute('href') ?? linkEl.getAttribute('data-href') ?? undefined)
    : undefined
}

interface TouchPress {
  x: number
  y: number
  target: EventTarget | null
  held: boolean
  moved: boolean
}

const preventSelection = (e: Event) => e.preventDefault()

export interface UseBlockTouchLongPressOptions {
  /** `clicked` is what a right-click landed on; a hold gives none. */
  openContextMenu: (
    x: number,
    y: number,
    linkUrl?: string,
    pageLinkId?: string,
    clicked?: EventTarget,
  ) => void
  isDraggingRef?: React.RefObject<boolean>
}

export interface UseBlockTouchLongPressReturn {
  handleTouchStart: (e: React.TouchEvent) => void
  handleTouchEnd: (e: React.TouchEvent) => void
  handleTouchMove: (e: React.TouchEvent) => void
  handleTouchCancel: () => void
  handleContextMenu: (e: React.MouseEvent) => void
}

export function useBlockTouchLongPress({
  openContextMenu,
  isDraggingRef,
}: UseBlockTouchLongPressOptions): UseBlockTouchLongPressReturn {
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const press = useRef<TouchPress | null>(null)
  const textTouchedAt = useRef(-Infinity)

  const cancelPress = useCallback(() => {
    // The listener below is then another row's: a hold that lifts a block unmounts the rows under it.
    if (press.current === null) return
    if (holdTimer.current) {
      clearTimeout(holdTimer.current)
      holdTimer.current = null
    }
    press.current = null
    document.removeEventListener('selectstart', preventSelection)
  }, [])

  const handleTouchStart = useCallback(
    (e: React.TouchEvent) => {
      // A second finger (two-finger scroll / pinch) ends the press; cancel
      // FIRST so the pending timer is never orphaned by a new one.
      cancelPress()
      if (e.touches.length > 1) return
      const touch = e.touches[0]
      if (!touch) return
      if (isInsideEditableText(e.target)) return
      const current: TouchPress = {
        x: touch.clientX,
        y: touch.clientY,
        target: e.target,
        held: false,
        moved: false,
      }
      press.current = current
      document.addEventListener('selectstart', preventSelection)
      holdTimer.current = setTimeout(() => {
        if (press.current !== current) return
        holdTimer.current = null
        current.held = true
        haptic('tick')
      }, LONG_PRESS_DELAY)
    },
    [cancelPress],
  )

  const handleTouchMove = useCallback(
    (e: React.TouchEvent) => {
      const current = press.current
      if (!current) return
      const touch = e.touches[0]
      if (!touch) return
      // Against the touchstart point, so several small moves add up.
      if (exceedsThreshold(touch.clientX - current.x, touch.clientY - current.y)) {
        if (current.held) {
          current.moved = true
        } else {
          cancelPress()
        }
      }
    },
    [cancelPress],
  )

  const handleTouchEnd = useCallback(
    (e: React.TouchEvent) => {
      const current = press.current
      cancelPress()
      if (isInsideEditableText(e.target)) textTouchedAt.current = e.timeStamp
      if (e.defaultPrevented) return
      if (current?.held && !current.moved) {
        // No compat mouse events after this release: Chromium's `mousedown`
        // would move focus off the menu that opens here (and `click` would
        // focus the block under it). A plain tap keeps its click.
        e.preventDefault()
        openContextMenu(
          current.x,
          current.y,
          linkUrlAt(current.target),
          pageLinkIdAt(current.target),
        )
      }
    },
    [cancelPress, openContextMenu],
  )

  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      if (e.defaultPrevented) {
        cancelPress()
        return
      }
      const { pointerType } = e.nativeEvent as PointerEvent
      const byTouch =
        pointerType === 'touch' || e.timeStamp - textTouchedAt.current < LONG_PRESS_DELAY
      if (byTouch && isInsideEditableText(e.target)) return
      // Always suppress the browser's own menu — even mid-drag, where letting
      // the native menu through would be strictly worse than showing nothing.
      e.preventDefault()
      if (isDraggingRef?.current || press.current) return
      openContextMenu(e.clientX, e.clientY, linkUrlAt(e.target), pageLinkIdAt(e.target), e.target)
    },
    [cancelPress, openContextMenu, isDraggingRef],
  )

  useEffect(() => cancelPress, [cancelPress])

  return {
    handleTouchStart,
    handleTouchEnd,
    handleTouchMove,
    handleTouchCancel: cancelPress,
    handleContextMenu,
  }
}
