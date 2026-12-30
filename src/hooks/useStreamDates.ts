/**
 * useStreamDates — windowed date list + page map for the continuous
 * infinite-scroll journal stream (Logseq-style).
 *
 * The stream renders a single chronological column of daily date pages,
 * today anchored at the top, older days appended below as the user scrolls
 * toward the bottom. Unlike the daily/weekly/monthly surfaces — which fetch
 * a single fixed range via `useCalendarPageDates` — the stream's visible
 * window GROWS over a session: each `loadOlder()` call extends the oldest
 * loaded date further into the past (and refetches the page map for the
 * newly-revealed span).
 *
 * Design notes:
 *  - Dates descend from `today` (index 0) to `oldest` (last). Rendering
 *    today first keeps it pinned at the top with no scroll-anchoring math.
 *  - `pageMap` (`dateStr → pageId`): a window growth fetches only the newly
 *    revealed days and merges them in (refetching from today made
 *    the work grow quadratically with scroll depth). The first fetch, a
 *    space switch and a calendar invalidation fetch the full window and
 *    replace the map; a page created mid-window renders from the caller's
 *    `createdPages`.
 *  - With empty days hidden, a growth that finds no page shows nothing, so the
 *    next one is twice as long: a journal of a few old days is walked in a
 *    handful of fetches, not one per fortnight.
 *  - `MIN_JOURNAL_DATE` caps how far back the stream can load, matching the
 *    navigable horizon of the other journal surfaces.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { samePageMap, useCalendarPageDatesEpoch } from '@/hooks/useCalendarPageDates'
import { useToday } from '@/hooks/useToday'
import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { journalPageMap } from '@/lib/calendar-page-dates-cache'
import { formatDate, MIN_JOURNAL_DATE } from '@/lib/date-utils'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { useJournalStore } from '@/stores/journal'
import { useSpaceStore } from '@/stores/space'

/** Number of days revealed per `loadOlder()` call (one "batch"), at the least. */
export const STREAM_BATCH_DAYS = 14

/** Number of days shown on the first visit (today + the preceding span); a later one shows as many as were loaded. */
export const STREAM_INITIAL_DAYS = 14

/** Subtract `n` whole days from a date (local time, DST-safe via setDate). */
function subtractDays(d: Date, n: number): Date {
  const next = new Date(d)
  next.setDate(next.getDate() - n)
  next.setHours(0, 0, 0, 0)
  return next
}

export interface UseStreamDatesResult {
  /** Descending list of dates: today first, oldest last. */
  dates: Date[]
  /** Map from `YYYY-MM-DD` to the page block ULID for loaded days. */
  pageMap: Map<string, string>
  /** True until the initial page-map fetch settles. */
  loading: boolean
  /** True while an older batch's page map is being fetched. */
  loadingOlder: boolean
  /** True once the oldest loaded day reaches `MIN_JOURNAL_DATE`. */
  reachedEnd: boolean
  /** Reveal another batch of older days. */
  loadOlder: () => void
  /** The days past `dates` could not be read. `dates` then ends where the read ones do. */
  failed: boolean
  /** Ask for them again. */
  retry: () => void
}

/**
 * React hook backing the continuous journal stream. Owns the windowed
 * date list (today → oldest), the page-id lookup for that window, and the
 * `loadOlder` extension that drives infinite scroll.
 */
export function useStreamDates(hideEmptyDays: boolean): UseStreamDatesResult {
  const { t } = useTranslation()
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId)

  const todayStr = useToday()
  const today = useMemo(() => new Date(`${todayStr}T00:00`), [todayStr])

  // `oldestOffset` = how many days before today the window currently
  // extends. Grows by STREAM_BATCH_DAYS per `loadOlder`, clamped so the
  // oldest day never precedes MIN_JOURNAL_DATE.
  const maxOffset = useMemo(() => {
    const ms = today.getTime() - MIN_JOURNAL_DATE.getTime()
    return Math.max(0, Math.floor(ms / 86_400_000))
  }, [today])

  const spaceKey = currentSpaceId ?? ''
  const daysLoaded = useJournalStore((s) => s.streamDaysBySpace[spaceKey] ?? 0)
  const oldestOffset = Math.min(Math.max(STREAM_INITIAL_DAYS, daysLoaded) - 1, maxOffset)

  const dates = useMemo(() => {
    const out: Date[] = []
    for (let i = 0; i <= oldestOffset; i++) out.push(subtractDays(today, i))
    return out
  }, [today, oldestOffset])

  const reachedEnd = oldestOffset >= maxOffset

  const batchDaysRef = useRef(STREAM_BATCH_DAYS)
  const loadOlder = useCallback(() => {
    const days = hideEmptyDays ? batchDaysRef.current : STREAM_BATCH_DAYS
    useJournalStore.setState(({ streamDaysBySpace }) => {
      const loaded = Math.max(STREAM_INITIAL_DAYS, streamDaysBySpace[spaceKey] ?? 0)
      const next = Math.min(loaded + days, maxOffset + 1)
      return { streamDaysBySpace: { ...streamDaysBySpace, [spaceKey]: next } }
    })
  }, [maxOffset, hideEmptyDays, spaceKey])

  const [pageMap, setPageMap] = useState<Map<string, string>>(new Map())
  const [loading, setLoading] = useState(true)
  const [loadingOlder, setLoadingOlder] = useState(false)
  // How many days had been read when the ones past them could not be: such a day may have a page.
  const [readBeforeFailure, setReadBeforeFailure] = useState<number | null>(null)
  const [attempt, setAttempt] = useState(0)
  const retry = useCallback(() => setAttempt((n) => n + 1), [])
  const mountedRef = useRef(true)
  // Distinguish the first fetch (full-screen skeleton) from a grow fetch
  // (older-batch spinner) without re-running the effect on the flag.
  const firstFetchRef = useRef(true)
  // A sync or MCP write can add a day's page; the calendar
  // invalidation re-fetches the window in place, with neither spinner.
  const epoch = useCalendarPageDatesEpoch()
  const fetchedWindowRef = useRef<string | null>(null)
  // The basis and oldest offset whose page map last landed, so a growth on
  // the same basis fetches only the days past it.
  const loadedRef = useRef<{ basis: string; oldestOffset: number } | null>(null)
  const shownSpaceRef = useRef(currentSpaceId)

  const startDate = formatDate(subtractDays(today, oldestOffset))
  const endDate = formatDate(today)

  useEffect(() => {
    mountedRef.current = true
    let cancelled = false
    // Another space's days would open that space's pages: they leave the
    // screen now, whether or not this space's fetch succeeds.
    if (shownSpaceRef.current !== currentSpaceId) {
      shownSpaceRef.current = currentSpaceId
      firstFetchRef.current = true
      loadedRef.current = null
      setPageMap(new Map())
      setReadBeforeFailure(null)
    }
    const isFirst = firstFetchRef.current
    const windowKey = `${currentSpaceId}|${startDate}|${endDate}`
    if (isFirst) setLoading(true)
    else if (fetchedWindowRef.current !== windowKey) setLoadingOlder(true)
    fetchedWindowRef.current = windowKey

    // b1 — `listJournalPagesInRange` is required-active: with no active
    // space there are no journal pages to show, so short-circuit locally
    // to an empty page map instead of dispatching (a Global scope is
    // rejected by the backend).
    if (currentSpaceId == null) {
      // oxlint-disable-next-line react/set-state-in-effect -- empties the journal page map when no space is active, since `listJournalPagesInRange` is required-active and never runs; see #4407
      setPageMap(new Map())
      loadedRef.current = null
      setReadBeforeFailure(null)
      setLoading(false)
      setLoadingOlder(false)
      firstFetchRef.current = false
      return () => {
        cancelled = true
      }
    }

    const basis = `${currentSpaceId}|${endDate}|${epoch}`
    const loaded = loadedRef.current
    const growOnly = loaded?.basis === basis && oldestOffset > loaded.oldestOffset
    const fetchEnd = growOnly ? formatDate(subtractDays(today, loaded.oldestOffset + 1)) : endDate

    commands
      .listJournalPagesInRange(startDate, fetchEnd, {
        kind: 'active',
        space_id: currentSpaceId,
      })
      .then(unwrap)
      .then((rows) => {
        if (cancelled || !mountedRef.current) return
        const map = journalPageMap(rows)
        loadedRef.current = { basis, oldestOffset }
        setReadBeforeFailure(null)
        batchDaysRef.current =
          growOnly && map.size === 0 ? batchDaysRef.current * 2 : STREAM_BATCH_DAYS
        if (growOnly) {
          if (map.size > 0) setPageMap((prev) => new Map([...prev, ...map]))
        } else {
          setPageMap((prev) => (samePageMap(prev, map) ? prev : map))
        }
      })
      .catch((err) => {
        if (cancelled || !mountedRef.current) return
        logger.warn('useStreamDates', 'stream page-dates fetch failed', undefined, err)
        fetchedWindowRef.current = null
        const daysRead = loaded == null ? 0 : loaded.oldestOffset + 1
        if (daysRead <= oldestOffset) setReadBeforeFailure(daysRead)
        // Every day shown was read once, so they stay, and only a message says that they may be old.
        else notify.error(t('journal.loadCalendarFailed'), { id: 'journal-load-calendar-failed' })
      })
      .finally(() => {
        if (cancelled || !mountedRef.current) return
        setLoading(false)
        setLoadingOlder(false)
        firstFetchRef.current = false
      })

    return () => {
      cancelled = true
      mountedRef.current = false
    }
  }, [t, currentSpaceId, startDate, endDate, epoch, today, oldestOffset, attempt])

  const failed = readBeforeFailure !== null
  const shown = useMemo(
    () => (readBeforeFailure === null ? dates : dates.slice(0, readBeforeFailure)),
    [dates, readBeforeFailure],
  )
  return { dates: shown, pageMap, loading, loadingOlder, reachedEnd, loadOlder, failed, retry }
}
