import { useEffect, useEffectEvent, useRef } from 'react'

import { holdScroll, type ScrollPlace, scrollPlace } from '@/editor/page-mode/page-mode-switch'
import { PREFERENCES, readPreference, writePreference } from '@/lib/preferences'
import type { JournalMode } from '@/stores/journal'
import { arrivedByStep, periodStart } from '@/stores/navigation-history'

/** How long the scroller rests before its place is read: that takes every row, too much for each frame of a scroll. */
const REST_MS = 100

/** A journal mode, and its period where it has one. The Agenda is a list apart. */
export function journalPlaceKey(mode: JournalMode, date: Date): string {
  return mode === 'agenda' ? mode : `journal:${mode}:${periodStart(mode, date)}`
}

const isJournal = (viewKey: string): boolean => viewKey.startsWith('journal:')

/** Where a view was left: the block at its top, and the offset for a view that shows none. */
interface Left {
  place: ScrollPlace | null
  top: number
}

/**
 * Saves and restores scroll position per view key on the app's scroller (`#main-content`).
 *
 * Continuously tracks the place via a passive scroll listener, brings a view
 * back to the one it was left at when the view key changes, and holds it there
 * while the view's content loads (`holdScroll`).
 *
 * Accepts the container *element* (state, not a ref) so the effects re-run
 * when the scroll viewport mounts late — the App shell's viewport only
 * attaches after the boot gate resolves, and a ref's `.current` mutation
 * never re-fires an effect, which previously left the very first view
 * without a scroll listener until the first navigation.
 *
 * The place of the view on screen when the app was last hidden is kept for one restart, the
 * journal's aside.
 *
 * `landing`: the view opens on a place of its own (a block, a day), so it starts at the top and
 * scrolls there itself. A place already on screen scrolls nothing, so it could not be told apart
 * from a view still loading.
 *
 * From one week, day or stream of the journal to another, only Back and Forward go to the place
 * left there: the arrows and the mode tabs open it at its top, or Week on today (`openMode`).
 *
 * Respects `prefers-reduced-motion` automatically — the global CSS rule
 * in `index.css` sets `scroll-behavior: auto` when reduced motion is
 * preferred.
 */
export function useScrollRestore(
  container: HTMLElement | null,
  viewKey: string,
  landing = false,
): void {
  const places = useRef<Map<string, Left>>(new Map())
  const prevViewRef = useRef(viewKey)
  const started = useRef(false)
  // What a view scrolls through on its way back to its place is not where it was left.
  const holding = useRef(false)

  // The app may be closed for good while it is hidden, and only this outlives it.
  // The journal starts at its top, or on today.
  const save = useEffectEvent((top: number) => {
    if (!holding.current && !isJournal(viewKey))
      writePreference(PREFERENCES.lastPlace, { viewKey, place: scrollPlace(), top })
  })
  useEffect(() => {
    if (!container) return undefined
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') save(container.scrollTop)
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [container])

  // Continuously save the current view's place
  useEffect(() => {
    if (!container) return undefined

    let rest: ReturnType<typeof setTimeout> | undefined
    function handleScroll() {
      if (!container || holding.current) return
      const top = container.scrollTop
      places.current.set(viewKey, { place: null, top })
      clearTimeout(rest)
      rest = setTimeout(() => places.current.set(viewKey, { place: scrollPlace(), top }), REST_MS)
    }

    container.addEventListener('scroll', handleScroll, { passive: true })
    return () => {
      clearTimeout(rest)
      container.removeEventListener('scroll', handleScroll)
    }
  }, [viewKey, container])

  // On view change: restore the incoming view's place, at once: a frame later the view may have
  // scrolled itself (to a block opened from a link), which then is no longer told apart.
  useEffect(() => {
    if (!container) return undefined
    if (!started.current) {
      started.current = true
      prevViewRef.current = viewKey
      const last = readPreference(PREFERENCES.lastPlace)
      if (last?.viewKey !== viewKey) return undefined
      places.current.set(viewKey, last)
    } else if (prevViewRef.current === viewKey) return undefined
    const anew = isJournal(prevViewRef.current) && isJournal(viewKey) && !arrivedByStep()
    prevViewRef.current = viewKey
    // Kept too: a view that then scrolls nothing is left at the top.
    if (landing || anew) places.current.delete(viewKey)
    const left = places.current.get(viewKey)
    if (left === undefined || left.top === 0) {
      // oxlint-disable-next-line react/immutability -- a DOM element, which only this scrolls back
      container.scrollTop = 0
      return undefined
    }
    holding.current = true
    let shown = true
    const stop = holdScroll(left.place, left.top, () => {
      holding.current = false
      // The scroll that ended it was not saved.
      if (shown) places.current.set(viewKey, { place: scrollPlace(), top: container.scrollTop })
    })
    return () => {
      shown = false
      stop()
    }
  }, [viewKey, container, landing])
}
