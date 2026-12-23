/**
 * Boot state machine: `booting → ready | error`. `boot()` awaits the space
 * store's first `refreshAvailableSpaces()`, so space-scoped views see a
 * non-null `currentSpaceId` on first mount instead of fetching empty and
 * refetching. That refresh never rejects; a hard failure (no space list to
 * keep using) is read from `lastRefreshOutcome` and shows BootGate's retry screen
 * instead of an app whose every page load no-ops.
 */

import { create } from 'zustand'

import { fetchPageMap } from '@/lib/calendar-page-dates-cache'
import { formatDate, getCalendarMonthRange } from '@/lib/date-utils'
import { formatErrorForDisplay } from '@/lib/error-display'
import { i18n } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { getLogBackendSink } from '@/lib/logger-transport'
import { PREFERENCES, readPreference } from '@/lib/preferences'
import { prefetchPageSubtree } from '@/lib/prefetch-page-subtree'
import { useJournalStore } from '@/stores/journal'
import { useNavigationStore } from '@/stores/navigation'
import { useSpaceStore } from '@/stores/space'

type BootState = 'booting' | 'ready' | 'error'

/**
 * Settings › General › *Open on startup*: anything but `last` replaces the
 * restored view with the journal on today in the chosen mode. Runs before the
 * journal prefetch, so the prefetch reads the view the app will show.
 */
function applyStartupView(): void {
  const startup = readPreference(PREFERENCES.startupView)
  if (startup === 'last') return
  useJournalStore.getState().navigateToDate(new Date(), startup === 'today' ? 'daily' : startup)
  useNavigationStore.getState().setView('journal')
}

/**
 * Start the first journal view's fetches alongside `list_spaces` instead of a
 * render later: the month's page map, then today's subtree. The
 * persisted space id is only a hint; if the app lands elsewhere the prefetch
 * goes unread. `useCalendarPageDates` and `load()` consume it.
 */
function prefetchBootJournal(): void {
  const spaceId = useSpaceStore.getState().currentSpaceId
  if (spaceId == null) return
  if (useNavigationStore.getState().currentView !== 'journal') return
  const { mode, currentDate } = useJournalStore.getState()
  if (mode !== 'daily') return
  const { startDate, endDate } = getCalendarMonthRange(currentDate)
  fetchPageMap(spaceId, startDate, endDate)
    .then((map) => {
      const pageId = map.get(formatDate(currentDate))
      if (pageId) prefetchPageSubtree(spaceId, pageId)
    })
    .catch((err: unknown) => {
      logger.warn(
        'stores/boot',
        'journal prefetch failed; the view fetches fresh',
        { spaceId },
        err,
      )
    })
}

/**
 * The boot milestone `scripts/measure-boot.mjs` reads from the Rust log.
 * Production drops `logger.info`, so it goes to the backend sink.
 */
function logBootResolved(outcome: 'ready' | 'error'): void {
  const sink = getLogBackendSink()
  if (!sink) return
  sink('info', 'stores/boot', 'boot resolved', null, null, JSON.stringify({ outcome })).catch(
    (err: unknown) => {
      logger.warn('stores/boot', 'boot resolved milestone did not reach the log', undefined, err)
    },
  )
}

/**
 * A vault the backend refuses to open, in words written for the reader: they say
 * that uninstalling would delete the notes, where the general advice cannot help.
 */
const REFUSAL = /^Error: Invalid operation: /

interface BootStore {
  state: BootState
  error: string | null
  /** What the error screen says in place of its general advice, when the failure has better. */
  advice: string | null
  /**
   * Hydrate the space store and move to `ready`, or to `error` with a
   * display-ready message on a hard failure. Awaitable, so BootGate's retry
   * can disable itself meanwhile; a retry that succeeds clears `error`.
   */
  boot: () => Promise<void>
}

export const useBootStore = create<BootStore>((set) => ({
  state: 'booting',
  error: null,
  advice: null,
  boot: async () => {
    // `refreshAvailableSpaces` never rejects; it records a hard failure instead.
    applyStartupView()
    prefetchBootJournal()
    await useSpaceStore.getState().refreshAvailableSpaces()
    const outcome = useSpaceStore.getState().lastRefreshOutcome
    if (outcome.kind === 'hard-error') {
      const spacesUnread = i18n.t('boot.spacesLoadFailed')
      const error = formatErrorForDisplay(outcome.error, { fallback: spacesUnread })
      const written = error === spacesUnread || REFUSAL.test(String(outcome.error))
      set({ state: 'error', error, advice: written ? error : null })
      logBootResolved('error')
      return
    }
    set({ state: 'ready', error: null })
    logBootResolved('ready')
  },
}))
