/**
 * JournalPage — daily/weekly/monthly/agenda journal view backed by BlockTree.
 *
 * Four viewing modes:
 * - **Daily** (default): One day with prev/next navigation and today button.
 * - **Weekly**: Mon-Sun of one week, each day as a section with BlockTree.
 * - **Monthly**: Calendar grid showing content indicators; click to go to daily.
 * - **Agenda**: Task panels (TODO / DOING / DONE) with collapsible sections
 *   that load blocks matching the `todo` property on demand (paginated).
 *
 * A floating calendar date picker (react-day-picker in a positioned dropdown)
 * lets the user jump to any date. Days with content are highlighted.
 */

import { addMonths } from 'date-fns'
import type React from 'react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'

import { TasksBesideContext } from '@/components/agenda/ColumnScrollArea'
import { ListErrorState } from '@/components/common/ListViewState'
import { AgendaView } from '@/components/journal/AgendaView'
import { DailyView } from '@/components/journal/DailyView'
import { DayHeader } from '@/components/journal/DayPageEditor'
import { journalPanelId, journalTabId } from '@/components/journal/JournalControls'
import { JournalModeTitle } from '@/components/journal/JournalHeader'
import { MonthlyView } from '@/components/journal/MonthlyView'
import { RescheduleDragSourceProvider } from '@/components/journal/RescheduleDragSourceProvider'
import { StreamView } from '@/components/journal/StreamView'
import { WeeklyView } from '@/components/journal/WeeklyView'
import { LinkPreviewTooltip } from '@/components/LinkPreviewTooltip'
import { LoadingSkeleton } from '@/components/rendering/LoadingSkeleton'
import { useCalendarPageDates } from '@/hooks/useCalendarPageDates'
import { useFocusMode } from '@/hooks/useFocusMode'
import { useJournalAutoCreate } from '@/hooks/useJournalAutoCreate'
import { useJournalBlockCreation } from '@/hooks/useJournalBlockCreation'
import { useJournalDateFormat } from '@/hooks/useJournalDateFormat'
import { useJournalTemplatePreview } from '@/hooks/useJournalTemplatePreview'
import { usePaneAtLeast } from '@/hooks/usePaneAtLeast'
import { usePrefetchNeighbourDays } from '@/hooks/usePrefetchNeighbourDays'
import { useRegisterPrimaryFocus } from '@/hooks/usePrimaryFocus'
import { useScrollToFocus } from '@/hooks/useScrollToFocus'
import type { NavigateToPageFn } from '@/lib/block-events'
import { fetchPageMap } from '@/lib/calendar-page-dates-cache'
import type { DayEntry } from '@/lib/date-utils'
import { formatDate, formatJournalTitle, getCalendarMonthRange } from '@/lib/date-utils'
import { logger } from '@/lib/logger'
import { marksSideTasks } from '@/lib/mark-above'
import { scrollViewToTop } from '@/lib/scroll-view-to-top'
import { cn } from '@/lib/utils'
import { type JournalMode, useJournalStore } from '@/stores/journal'
import { useSpaceStore } from '@/stores/space'
import { useInPageFindStore } from '@/stores/useInPageFindStore'

/**
 * @public Re-exported from `date-utils` for backward compatibility; no
 * in-repo caller uses this specific `JournalPage` specifier today
 * (consumers import `DayEntry` straight from `date-utils`), but removing it
 * would silently narrow the facade.
 */
export type { DayEntry } from '@/lib/date-utils'
// Re-export for backward compatibility
export { getMaxJournalDate, MIN_JOURNAL_DATE } from '@/lib/date-utils'
// Re-export sibling components so existing imports
// (`import { GlobalDateControls, JournalControls } from '@/JournalPage'`)
// continue to work.
export { GlobalDateControls } from '@/components/agenda/GlobalDateControls'
export { JournalControls } from '@/components/journal/JournalControls'

interface JournalPageProps {
  /** Called when a block is clicked -- navigates to block editor. */
  onBlockClick?: ((blockId: string) => void) | undefined
  /** Called to navigate to a page for editing. */
  onNavigateToPage?: NavigateToPageFn | undefined
}

// ── Component ─────────────────────────────────────────────────────────

/** The narrowest pane that holds the notes at about 700 px beside the 408 px of `--side-room`. */
const TASKS_BESIDE_MIN_WIDTH = 1200
/** The pane of a 1366 px laptop with the sidebar folded, where a week's day is about 143 px wide. */
const WEEK_COLUMNS_MIN_WIDTH = 1312

/**
 * What a view has beside its narrow layout, by the width of the pane. Focus mode keeps the narrow
 * one: the day without its tasks, and the week as the list that holds the notes.
 */
function usePaneLayout(mode: JournalMode) {
  const { on } = useFocusMode()
  const tasksBeside = usePaneAtLeast(TASKS_BESIDE_MIN_WIDTH) && mode === 'daily' && !on
  const weekColumns = usePaneAtLeast(WEEK_COLUMNS_MIN_WIDTH) && mode === 'weekly' && !on
  // The month grid and the week's columns take the pane's width and height.
  return { tasksBeside, weekColumns, fillsPane: mode === 'monthly' || weekColumns }
}

/** Scrolls to the day or the panel the store asks for (Today, a badge), and clears the request. */
function useJournalScrollTargets(weekColumns: boolean): void {
  const { scrollToDate, scrollToPanel, clearScrollTarget } = useJournalStore(
    useShallow((s) => ({
      scrollToDate: s.scrollToDate,
      scrollToPanel: s.scrollToPanel,
      clearScrollTarget: s.clearScrollTarget,
    })),
  )
  const options = { behavior: 'smooth', block: 'start', onComplete: clearScrollTarget } as const
  useScrollToFocus(scrollToDate && !weekColumns ? `journal-${scrollToDate}` : null, options)
  useScrollToFocus(scrollToPanel ? `journal-${scrollToPanel}-panel` : null, options)
  // In columns every day starts at the top.
  useEffect(() => {
    if (scrollToDate === null || !weekColumns) return
    scrollViewToTop()
    clearScrollTarget()
  }, [scrollToDate, weekColumns, clearScrollTarget])
}

/** Whether `mode` reads its days itself, or has none. */
const readsOwnDays = (mode: JournalMode) => mode === 'agenda' || mode === 'stream'

/**
 * The view's `<h1>`, in the header outlet. The Agenda's sits above its filter bar (`AgendaView`),
 * and once loaded the day's has its actions beside it (`DayPageEditor`); until then it holds the
 * same place without them.
 */
function JournalHeading({
  day,
  dayPending,
  mode,
  date,
  fullWidth,
}: {
  day: DayEntry | null
  dayPending: boolean
  mode: JournalMode
  date: Date
  fullWidth: boolean
}): React.ReactElement | null {
  if (day !== null) return dayPending ? <DayHeader date={day.date} /> : null
  if (mode === 'daily' || mode === 'agenda') return null
  return <JournalModeTitle mode={mode} date={date} fullWidth={fullWidth} />
}

export function JournalPage({
  onBlockClick: _onBlockClick,
  onNavigateToPage,
}: JournalPageProps): React.ReactElement {
  const { mode, currentDate } = useJournalStore(
    useShallow((s) => ({ mode: s.mode, currentDate: s.currentDate })),
  )
  const calendarRange = useMemo(() => getCalendarMonthRange(currentDate), [currentDate])
  const { pageMap, loading, fetchedThisMount, failed, retry, addPage } = useCalendarPageDates({
    ...calendarRange,
    showsFailure: true,
  })
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId)
  // The neighbouring months load in the background, so stepping into one shows
  // it at once instead of the loading skeleton.
  useEffect(() => {
    if (loading || currentSpaceId == null || readsOwnDays(mode)) return
    for (const step of [-1, 1]) {
      const { startDate, endDate } = getCalendarMonthRange(addMonths(currentDate, step))
      fetchPageMap(currentSpaceId, startDate, endDate).catch((err: unknown) => {
        logger.warn('JournalPage', 'neighbouring month prefetch failed', { startDate }, err)
      })
    }
  }, [loading, mode, currentDate, currentSpaceId])
  // DISPLAY-ONLY journal title format. The lookup/identity key stays
  // the ISO `dateStr` (see makeDayEntry); only the rendered `displayDate` honors
  // this preference.
  const { journalDateFormat } = useJournalDateFormat()
  const { createdPages, handleAddBlock, forgetCreatedPage } = useJournalBlockCreation({
    pageMap,
    onPageCreated: addPage,
  })

  const ready = !failed && !loading

  const { tasksBeside, weekColumns, fillsPane } = usePaneLayout(mode)

  useJournalScrollTargets(weekColumns)

  /** Build a DayEntry from a Date. */
  const makeDayEntry = useCallback(
    (d: Date): DayEntry => {
      // `dateStr` is the canonical ISO identity/lookup key — it is what
      // `pageMap`/`createdPages` are keyed on and what every range/index/parse
      // path consumes. It MUST stay ISO regardless of the display preference.
      const dateStr = formatDate(d)
      return {
        date: d,
        dateStr,
        // DISPLAY-ONLY: format the ISO key for the user-facing title. Changing
        // `journalDateFormat` never touches `dateStr`, so journals can't orphan.
        displayDate: formatJournalTitle(dateStr, journalDateFormat),
        pageId: pageMap.get(dateStr) ?? createdPages.get(dateStr) ?? null,
      }
    },
    [pageMap, createdPages, journalDateFormat],
  )

  const dailyEntry = mode === 'daily' ? makeDayEntry(currentDate) : null
  usePrefetchNeighbourDays(dailyEntry, loading ? null : pageMap)
  const template = useJournalTemplatePreview(currentSpaceId, dailyEntry)

  // Auto-create the displayed day's page on mount / date change in daily mode
  // + keyboard shortcuts (Enter, or the first letter) to create a page when none exists
  const { forgetAutoCreatedPage, addBlock } = useJournalAutoCreate({
    // Nor is a day started whose page could not be read.
    loading: !ready,
    failed,
    mode,
    currentDate,
    // b1 — pass the raw active space id (or null); the hook skips its
    // required-active probe when there is no active space.
    spaceId: currentSpaceId,
    createdPages,
    pageMap,
    pageMapFetchedThisMount: fetchedThisMount,
    hasJournalTemplate: template.hasTemplate,
    handleAddBlock,
  })
  const forgetDeletedPage = useCallback(
    (dateStr: string) => {
      forgetCreatedPage(dateStr)
      forgetAutoCreatedPage(dateStr)
    },
    [forgetCreatedPage, forgetAutoCreatedPage],
  )

  // ── Link preview tooltip — covers all blocks in the journal view ────
  // Same container element also doubles as the in-page-find
  // host so the Ctrl+F toolbar can walk every block in the active mode
  // (daily section, weekly grid, monthly cells, agenda panels).
  const setFindContainer = useInPageFindStore((s) => s.setContainer)
  const [journalContainerEl, setJournalContainerEl] = useState<HTMLDivElement | null>(null)
  // Stable DOM ref for usePrimaryFocus. Keeping this separate from the
  // callback-ref above (which powers LinkPreviewTooltip) avoids a rerender
  // loop from the registry re-running register() on every parent render.
  const journalDomRef = useRef<HTMLDivElement | null>(null)
  useRegisterPrimaryFocus(journalDomRef)
  useLayoutEffect(
    () => (tasksBeside ? marksSideTasks(journalDomRef.current) : undefined),
    [tasksBeside],
  )
  const journalRef = useCallback(
    (node: HTMLDivElement | null) => {
      setJournalContainerEl(node)
      journalDomRef.current = node
      setFindContainer(node)
    },
    [setFindContainer],
  )

  // The template is still loading for a today that would show it: keep the
  // skeleton rather than flash the empty state first.
  const dayPending = !ready || template.dailyPending

  // ── Main render ─────────────────────────────────────────────────────

  return (
    // `tabIndex={-1}` makes this a programmatic primary-focus / scroll target
    // (usePrimaryFocus, Ctrl+F host). It is NOT an interactive control, so it
    // must NOT paint a focus ring: `focus-ring-visible` drew a 3px `--ring`
    // outline around the ENTIRE journal whenever primary focus landed here.
    // A large panel taking keyboard focus shows no visible
    // ring — only the block the user actually edits gets a focus treatment.
    // `outline-none` is still needed: at app start no pointer has moved yet, so
    // the programmatic `.focus()` App.tsx fires matches `:focus-visible` and
    // the base-layer `:focus:not(:focus-visible)` rule does not cover it.
    // `w-full`: auto margins turn off the stretch.
    <div
      ref={journalRef}
      tabIndex={-1}
      data-tasks-beside={tasksBeside ? '' : undefined}
      className={cn(
        'space-y-4 outline-none',
        // Through the panel below too.
        fillsPane ? 'flex flex-1 flex-col' : 'w-full max-w-reading mx-auto',
        // The Agenda has no outline: its rows' edge is its filter bar's.
        !fillsPane && mode !== 'agenda' && 'outline-column',
      )}
    >
      <JournalHeading
        day={dailyEntry}
        dayPending={dayPending}
        mode={mode}
        date={currentDate}
        fullWidth={fillsPane}
      />

      {/* View content — the tabpanel for the active mode tab. `id` +
          `aria-labelledby` complete the WAI-ARIA tab↔panel relationship with
          the mode tabs rendered by `JournalControls` (App header). The panel
          wrapper stays mounted during the initial fetch (it hosts the loading
          skeleton) so the selected tab's `aria-controls` reference never
          dangles mid-load (axe aria-valid-attr-value). No `tabIndex` on the
          panel itself: it always contains focusable content, so a panel tab
          stop would be a redundant/confusing extra stop. */}
      <div
        role="tabpanel"
        id={journalPanelId(mode)}
        aria-labelledby={journalTabId(mode)}
        className={cn(fillsPane && 'flex flex-1 flex-col')}
      >
        {/* Loading indicator on initial fetch */}
        {!failed && dayPending && (
          <LoadingSkeleton count={3} height="h-10" loading data-testid="loading-skeleton" />
        )}
        {failed && !readsOwnDays(mode) && <ListErrorState onRetry={retry} />}
        <RescheduleDragSourceProvider>
          {!dayPending && dailyEntry != null && (
            <TasksBesideContext.Provider value={tasksBeside}>
              <DailyView
                entry={dailyEntry}
                onNavigateToPage={onNavigateToPage}
                onAddBlock={addBlock}
                onPageDeleted={forgetDeletedPage}
                templatePreview={template.dailyPreview}
              />
            </TasksBesideContext.Provider>
          )}
          {ready && mode === 'weekly' && (
            <WeeklyView
              columns={weekColumns}
              makeDayEntry={makeDayEntry}
              onNavigateToPage={onNavigateToPage}
              onAddBlock={handleAddBlock}
              onPageDeleted={forgetDeletedPage}
            />
          )}
          {ready && mode === 'monthly' && (
            <MonthlyView makeDayEntry={makeDayEntry} onNavigateToPage={onNavigateToPage} />
          )}
          {/* #1415 — the continuous stream owns its OWN windowed date list +
            page map (it grows past `currentDate`'s month range), so it does
            not consume JournalPage's `makeDayEntry`/`handleAddBlock`. */}
          {!loading && mode === 'stream' && (
            <StreamView onNavigateToPage={onNavigateToPage} onPageCreated={addPage} />
          )}
          {!loading && mode === 'agenda' && <AgendaView onNavigateToPage={onNavigateToPage} />}
        </RescheduleDragSourceProvider>
      </div>

      {/* Link preview tooltip — covers all external links in journal */}
      <LinkPreviewTooltip container={journalContainerEl} />
    </div>
  )
}
