/**
 * DayPicture — the look's picture of a journal day, behind the Day view: at the
 * pane's top right corner beside the notes, fading out behind the head of the tasks
 * column where that stands there, and small behind the day's first row on a phone,
 * where it scrolls away with it. Decoration: no clicks, not read aloud, not printed.
 */

import type React from 'react'
import { useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'

import { scheduleIdle } from '@/components/editor/useLazyRovingEditor'
import { useIsTouch } from '@/hooks/useIsTouch'
import { usePaneAtLeast } from '@/hooks/usePaneAtLeast'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { useTheme } from '@/hooks/useTheme'
import { type DrawDay, LOOKS } from '@/lib/looks'

/** The picture's box, and the print's centre, radius and strength in light and dark. */
const PLACES = {
  notes: { width: 240, height: 420, x: 178, y: 184, radius: 164, light: 0.95, dark: 0.86 },
  tasks: { width: 264, height: 230, x: 176, y: 26, radius: 150, light: 0.92, dark: 0.86 },
  phone: { width: 150, height: 104, x: 100, y: 18, radius: 76, light: 0.92, dark: 0.9 },
} as const

type Place = keyof typeof PLACES

/** The narrowest pane with 140 px free right of the notes' 736 px column. */
const BESIDE_NOTES_MIN_WIDTH = 1016

/** Sharp on a screen of two pixels to a CSS pixel. */
const SCALE = 2

const KEPT = 6
/** The pictures drawn last, newest last, so stepping back to a day does not draw it again. */
const drawn = new Map<string, HTMLCanvasElement>()

function paint(draw: DrawDay, date: string, dark: boolean, place: Place): HTMLCanvasElement {
  const { width, height, x, y, radius, light: inLight, dark: inDark } = PLACES[place]
  const canvas = document.createElement('canvas')
  canvas.width = width * SCALE
  canvas.height = height * SCALE
  canvas.style.width = `${width}px`
  canvas.style.height = `${height}px`
  const context = canvas.getContext('2d')
  if (context) {
    context.scale(SCALE, SCALE)
    draw(context, { date, dark, x, y, radius, strength: dark ? inDark : inLight })
  }
  return canvas
}

// Read again after each commit, so it is found when it mounts with the day.
const findPane = () => document.querySelector<HTMLElement>('[data-slot="sidebar-inset"]')
const noSubscription = () => () => {}

export function DayPicture({
  date,
  previewsTemplate,
  tasksBeside,
}: {
  /** `YYYY-MM-DD`. */
  date: string
  /** The template's preview fills the day: on a phone its text starts where the picture stands. */
  previewsTemplate: boolean
  tasksBeside: boolean
}): React.ReactElement | null {
  const { look, isDark } = useTheme()
  const isTouch = useIsTouch()
  const phoneLayout = usePhoneLayout()
  const besideNotes = usePaneAtLeast(BESIDE_NOTES_MIN_WIDTH)
  const draw = LOOKS[look].drawDay
  let place: Place | null = null
  if (isTouch && phoneLayout) place = previewsTemplate ? null : 'phone'
  else if (tasksBeside) place = 'tasks'
  else if (besideNotes) place = 'notes'

  // The pane itself, over the bars and the scroller: beside the notes the picture
  // starts above both and stays as the notes scroll.
  const pane = useSyncExternalStore(noSubscription, findPane)

  const boxRef = useRef<HTMLDivElement>(null)
  const inPlace = place === 'phone' || pane != null
  useLayoutEffect(() => {
    const box = boxRef.current
    if (!inPlace || box == null || draw == null || place == null) return
    const key = `${look} ${date} ${isDark} ${place}`
    const show = (canvas: HTMLCanvasElement) => {
      drawn.delete(key)
      drawn.set(key, canvas)
      for (const oldest of drawn.keys()) {
        if (drawn.size <= KEPT) break
        drawn.delete(oldest)
      }
      box.replaceChildren(canvas)
    }
    const kept = drawn.get(key)
    if (kept) {
      show(kept)
      return
    }
    // The notes paint first.
    return scheduleIdle(() => show(paint(draw, date, isDark, place)))
  }, [inPlace, draw, look, date, isDark, place])

  // The fade follows the head of the tasks column, which moves with the bars above
  // the notes. It is stuck where it starts, so a scroll does not move it.
  useLayoutEffect(() => {
    const box = boxRef.current
    const head = document.querySelector('[data-testid="day-tasks"]')
    const scroller = document.getElementById('main-content')
    if (!inPlace || place !== 'tasks' || !box || !head || !scroller) return
    const follow = () => {
      const top = head.getBoundingClientRect().top - box.getBoundingClientRect().top
      box.style.setProperty('--tasks-head', `${top}px`)
    }
    follow()
    const observer = new ResizeObserver(follow)
    observer.observe(scroller)
    return () => observer.disconnect()
  }, [inPlace, place, date])

  if (draw == null || place == null || !inPlace) return null
  const box = (
    <div
      key={date}
      ref={boxRef}
      aria-hidden="true"
      data-day-picture={place}
      className="pointer-events-none absolute -z-1 animate-in fade-in-0 duration-slow print:hidden"
    />
  )
  return place === 'phone' || pane == null ? box : createPortal(box, pane)
}
