/**
 * useSheetPull — a finger that pulls a bottom sheet down, or the drawer to the left, moves it, and
 * closes it when let go past a third of its size or with a flick. No handle is drawn.
 *
 * A pull starts on the sheet's head, or on its content while that is scrolled to its top; what the
 * finger is on keeps a drag of its own (a scroller, a slider), and `overscroll-y-none` keeps one past
 * a scroller's top too, where that is reading. A finger that rested first is a hold,
 * as on a block row: it lifts a bookmark or selects a word.
 *
 * It sets `translate`, which adds to the `transform` the exit slides, so a sheet let go leaves from
 * where the finger left it. A sheet that stays open, because its close waits or asks, goes back.
 */

import type React from 'react'
import { useEffect, useRef } from 'react'

import { exceedsThreshold, LONG_PRESS_DELAY, takesSidewaysDrag } from '@/lib/touch-press'

/** Speed (px/ms) and travel (px) of a flick; under that travel it is a tap that slipped. */
const FLICK_SPEED = 0.5
const FLICK_TRAVEL = 40

interface Pull {
  x: number
  y: number
  time: number
  /** Set once the finger moved the sheet's way before any other. */
  pulling: boolean
  /** How far along that way it is, never less than nothing. */
  travel: number
}

type SheetTouch = React.TouchEvent<HTMLElement>

interface SheetPullHandlers {
  onTouchStart: (e: SheetTouch) => void
  onTouchMove: (e: SheetTouch) => void
  onTouchEnd: (e: SheetTouch) => void
  onTouchCancel: () => void
}

/** Whether something from the touched element up to the sheet takes this drag itself. */
function isTaken(e: SheetTouch, down: boolean): boolean {
  let el: Element | null = e.target as Element
  while (el !== null && el !== e.currentTarget.parentElement) {
    if (down) {
      const { touchAction, overscrollBehaviorY } = getComputedStyle(el)
      if (el.scrollTop > 0 || touchAction === 'none' || overscrollBehaviorY === 'none') return true
    } else if (takesSidewaysDrag(el)) return true
    el = el.parentElement
  }
  return false
}

/** The touch handlers of a sheet on `side`; none where it is not pulled. */
export function useSheetPull(
  side: 'top' | 'right' | 'bottom' | 'left',
  open: boolean,
  close: () => void,
): SheetPullHandlers | undefined {
  const pullRef = useRef<Pull | null>(null)
  const sheetRef = useRef<HTMLElement | null>(null)

  const letGo = () => {
    pullRef.current = null
    sheetRef.current?.style.removeProperty('transition')
    sheetRef.current?.style.removeProperty('translate')
  }
  // A sheet opened again before its exit ended is the same element.
  useEffect(() => {
    if (open) sheetRef.current?.style.removeProperty('translate')
  }, [open])

  if (side !== 'bottom' && side !== 'left') return undefined
  const down = side === 'bottom'

  return {
    onTouchStart: (e) => {
      if (pullRef.current?.pulling) return
      pullRef.current = null
      const touch = e.touches[0]
      // The touches in an overlay the sheet opened arrive here through the React tree.
      if (e.touches.length !== 1 || !touch || !e.currentTarget.contains(e.target as Element)) return
      if (isTaken(e, down)) return
      sheetRef.current = e.currentTarget
      pullRef.current = {
        x: touch.clientX,
        y: touch.clientY,
        time: e.timeStamp,
        pulling: false,
        travel: 0,
      }
    },
    onTouchMove: (e) => {
      const pull = pullRef.current
      const touch = e.touches[0]
      if (pull === null || !touch) return
      const dx = touch.clientX - pull.x
      const dy = touch.clientY - pull.y
      const along = down ? dy : -dx
      if (!pull.pulling) {
        if (!exceedsThreshold(dx, dy)) return
        const across = Math.abs(down ? dx : dy)
        if (along <= across || e.timeStamp - pull.time > LONG_PRESS_DELAY) {
          pullRef.current = null
          return
        }
        pull.pulling = true
        e.currentTarget.style.transition = 'none'
      }
      pull.travel = Math.max(0, along)
      e.currentTarget.style.translate = down ? `0 ${pull.travel}px` : `${-pull.travel}px`
    },
    onTouchEnd: (e) => {
      const pull = pullRef.current
      if (!pull?.pulling) {
        pullRef.current = null
        return
      }
      const sheet = e.currentTarget
      const { width, height } = sheet.getBoundingClientRect()
      const flicked =
        pull.travel > FLICK_TRAVEL && pull.travel / (e.timeStamp - pull.time) > FLICK_SPEED
      if (!flicked && pull.travel <= (down ? height : width) / 3) {
        letGo()
        return
      }
      pullRef.current = null
      sheet.style.removeProperty('transition')
      close()
      // By then the close has rendered, or was refused.
      requestAnimationFrame(() => {
        if (sheet.dataset['state'] === 'open') letGo()
      })
    },
    onTouchCancel: letGo,
  }
}
