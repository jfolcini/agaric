/**
 * useCalendarPageDates — fetch the dateStr→pageId map of journal pages in
 * a bounded date range, dedup'd across multiple subscribers.
 *
 * The JournalPage component, JournalControls, and GlobalDateControls each
 * need the journal pages of a range, and render together. This hook
 * shares the fetch behind a module-level in-flight promise so concurrent
 * subscribers reuse a single IPC round-trip, keyed by
 * `(spaceId, startDate, endDate)`.
 *
 * The fetch is `list_journal_pages_in_range`, scoped to the date range the
 * caller is actually rendering, like the per-month
 * `count_agenda_batch_by_source` fetch `JournalCalendarDropdown` uses.
 *
 * The dedupe is no longer in-flight-ONLY. `JournalCalendarDropdown`
 * is conditionally mounted (`{calendarOpen && <JournalCalendarDropdown …>}`)
 * so that closing it unmounts the subscriber — which is load-bearing for
 * month-state correctness and must stay that way. With only an
 * in-flight map, every reopen was a fresh IPC round trip and a fresh blank →
 * repaint of the `hasContent` dots. The settled result is now retained per
 * range, merged on local page creation, dropped on page delete/restore, and
 * bounded by {@link PAGE_DATES_TTL_MS}.
 */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'

import {
  claimSettled,
  fetchPageMap,
  getCalendarPageDatesEpoch,
  makeKey,
  mergeIntoCache,
  samePageMap,
  settledEntry,
  subscribeToInvalidations,
} from '@/lib/calendar-page-dates-cache'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { useSpaceStore } from '@/stores/space'

export {
  __resetCalendarPageDatesForTests,
  invalidateCalendarPageDates,
  PAGE_DATES_TTL_MS,
  samePageMap,
} from '@/lib/calendar-page-dates-cache'

/** Moves on every {@link invalidateCalendarPageDates}; a mounted page map re-fetches on it. */
export function useCalendarPageDatesEpoch(): number {
  return useSyncExternalStore(subscribeToInvalidations, getCalendarPageDatesEpoch)
}

export interface UseCalendarPageDatesOptions {
  /** Inclusive start of the visible date range (`YYYY-MM-DD`). */
  startDate: string
  /** Inclusive end of the visible date range (`YYYY-MM-DD`). */
  endDate: string
  /** The caller shows a failed read itself, by `failed`. */
  showsFailure?: boolean
}

export interface UseCalendarPageDatesResult {
  /** Map from `YYYY-MM-DD` to the page block ULID. */
  pageMap: Map<string, string>
  /** `Date` objects derived from `pageMap` keys, used by react-day-picker. */
  highlightedDays: Date[]
  /** True until the initial fetch settles. */
  loading: boolean
  /**
   * True when `pageMap` is the result of a round trip no earlier
   * subscriber took: this mount's own fetch, or the boot prefetch. A map
   * served from the cache a previous mount filled may predate a journal page
   * created by another route (see {@link PAGE_DATES_TTL_MS}), so a caller
   * that creates on absence re-probes unless this is true.
   *
   * Tied to the space and range it was fetched for: in the render where
   * either changes it is already false, although `pageMap` and `loading`
   * still describe the previous key until the effect below catches up
   * (`JournalPage` stays mounted across a space switch).
   */
  fetchedThisMount: boolean
  /** The range on screen could not be read: a day `pageMap` lacks may have a page. */
  failed: boolean
  /** Read it again. */
  retry: () => void
  /** Merge a locally-created page into the map without re-fetching. */
  addPage: (dateStr: string, pageId: string) => void
}

/**
 * React hook that returns the journal-page date set + page-id lookup for the
 * provided `[startDate, endDate]` range, sharing one in-flight fetch across
 * all concurrent subscribers with the same range key.
 */
export function useCalendarPageDates(
  opts: UseCalendarPageDatesOptions,
): UseCalendarPageDatesResult {
  const { startDate, endDate, showsFailure = false } = opts
  const { t } = useTranslation()
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId)
  const rangeKey = `${currentSpaceId}|${startDate}|${endDate}`
  // A range the boot prefetch (or an earlier mount) already settled
  // renders on the first frame instead of behind the loading skeleton.
  const [seed] = useState(() =>
    currentSpaceId == null ? null : settledEntry(makeKey(currentSpaceId, startDate, endDate)),
  )
  const [pageMap, setPageMap] = useState<Map<string, string>>(seed?.map ?? new Map())
  const [loading, setLoading] = useState(seed == null)
  // The key whose round trip this mount owns; compared against `rangeKey` at
  // render time so a space or range change reads as not-fresh at once.
  const [fetchedKey, setFetchedKey] = useState<string | null>(
    seed != null && !seed.claimed ? rangeKey : null,
  )
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  // Track mount state so we don't setState after unmount.
  const mountedRef = useRef(true)
  const epoch = useCalendarPageDatesEpoch()
  // The range on screen. An invalidation re-fetches it in place: blanking it
  // would unmount the journal's day editors behind the loading skeleton.
  const shownRangeRef = useRef<string | null>(seed == null ? null : rangeKey)
  /** The range whose pages are known. */
  const readRangeRef = useRef<string | null>(seed == null ? null : rangeKey)
  const retry = useCallback(() => {
    shownRangeRef.current = null
    setAttempt((n) => n + 1)
  }, [])

  useEffect(() => {
    mountedRef.current = true
    let cancelled = false
    const start = performance.now()
    if (shownRangeRef.current !== rangeKey) {
      shownRangeRef.current = rangeKey
      // A range already settled (a neighbouring month `JournalPage` prefetched)
      // shows at once; any other blanks behind the loading skeleton.
      const settled =
        currentSpaceId == null ? null : settledEntry(makeKey(currentSpaceId, startDate, endDate))
      setLoading(settled == null)
      setPageMap(settled?.map ?? new Map())
      setFailed(false)
    }
    // b1 — `listJournalPagesInRange` is required-active: with no active
    // space there are no journal pages to show, so short-circuit locally
    // to an empty page map instead of dispatching (a Global scope is
    // rejected by the backend).
    if (currentSpaceId == null) {
      // oxlint-disable-next-line react/set-state-in-effect -- settles the loading flag when no space is active, since `listJournalPagesInRange` is required-active and never runs; see #4407
      setLoading(false)
      return () => {
        cancelled = true
      }
    }
    fetchPageMap(currentSpaceId, startDate, endDate)
      .then((map) => {
        if (cancelled || !mountedRef.current) return
        setFetchedKey(claimSettled(currentSpaceId, startDate, endDate) ? rangeKey : null)
        setPageMap((prev) => (samePageMap(prev, map) ? prev : map))
        readRangeRef.current = rangeKey
        setFailed(false)
        logger.debug('useCalendarPageDates', 'journal pages loaded', {
          pageCount: map.size,
          startDate,
          endDate,
          durationMs: Math.round(performance.now() - start),
        })
      })
      .catch((err) => {
        if (cancelled || !mountedRef.current) return
        logger.warn('useCalendarPageDates', 'page-dates fetch failed', undefined, err)
        // A later read of a range on screen leaves what the first one found.
        const unread = readRangeRef.current !== rangeKey
        setFailed(unread)
        if (unread && showsFailure) return
        notify.error(t('journal.loadCalendarFailed'), { id: 'journal-load-calendar-failed' })
      })
      .finally(() => {
        if (cancelled || !mountedRef.current) return
        setLoading(false)
      })
    return () => {
      cancelled = true
      mountedRef.current = false
    }
  }, [t, currentSpaceId, startDate, endDate, rangeKey, epoch, attempt, showsFailure])

  const addPage = useCallback(
    (dateStr: string, pageId: string) => {
      // Also merge into the module-level range cache, so a page this
      // app just created is reflected the next time the dropdown opens
      // instead of being masked by a cached pre-creation snapshot.
      if (currentSpaceId != null) mergeIntoCache(currentSpaceId, dateStr, pageId)
      // Created before a space switch: the map on screen is the new space's.
      if (useSpaceStore.getState().currentSpaceId !== currentSpaceId) return
      setPageMap((prev) => {
        if (prev.get(dateStr) === pageId) return prev
        const next = new Map(prev)
        next.set(dateStr, pageId)
        return next
      })
    },
    [currentSpaceId],
  )

  const highlightedDays = useMemo(() => {
    const days: Date[] = []
    for (const dateStr of pageMap.keys()) {
      const parts = dateStr.split('-')
      if (parts.length === 3) {
        days.push(new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2])))
      }
    }
    return days
  }, [pageMap])

  return {
    pageMap,
    highlightedDays,
    loading,
    fetchedThisMount: fetchedKey === rangeKey,
    failed,
    retry,
    addPage,
  }
}
