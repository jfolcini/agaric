/**
 * DaySection — renders a single day within the journal.
 *
 * Shared by DailyView, WeeklyView, and StreamView. MonthlyView does NOT use
 * it — it renders a `MonthlyDayCell` calendar grid and mounts no BlockTree.
 * Daily mode's day page goes through `DayPageEditor`, which may open it in
 * page mode; the multi-day views mount a `BlockTree` per day.
 */

import { Calendar as CalendarIcon, Plus } from 'lucide-react'
import type React from 'react'
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { DonePanel } from '@/components/agenda/DonePanel'
import { DuePanel } from '@/components/agenda/DuePanel'
import { COLUMN_FILL_CLASS } from '@/components/agenda/outline-row'
import { LinkedReferences } from '@/components/backlinks/LinkedReferences'
import { OutgoingLinks } from '@/components/backlinks/OutgoingLinks'
import { BlockRefPeek } from '@/components/BlockRefPeek'
import { EmptyState } from '@/components/common/EmptyState'
import { ConfirmDialog } from '@/components/dialogs/ConfirmDialog'
import { AddBlockButton } from '@/components/editor/AddBlockButton'
import { BlockTree } from '@/components/editor/BlockTree'
import { PageLoadGate } from '@/components/editor/PageLoadGate'
import { RestingDayContext } from '@/components/editor/resting-day'
import { WriteBelow } from '@/components/editor/WriteBelow'
import { DayMenu } from '@/components/journal/DayMenu'
import { DayHeader, DayPageEditor } from '@/components/journal/DayPageEditor'
import { ReferencingSections } from '@/components/pages/ReferencingSections'
import { renderRichContent } from '@/components/RichContentRenderer'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { Separator } from '@/components/ui/separator'
import { typeAheadOf } from '@/editor/type-ahead'
import { useEnteredViewport } from '@/hooks/useEnteredViewport'
import { useJournalDateFormat } from '@/hooks/useJournalDateFormat'
import { useOpenDayOnClick } from '@/hooks/useOpenDayOnClick'
import { usePageDeleteAction } from '@/hooks/usePageDeleteAction'
import { usePrefersReducedMotion } from '@/hooks/usePrefersReducedMotion'
import { useToday } from '@/hooks/useToday'
import { getSourceColor, getSourceLabel } from '@/lib/date-property-colors'
import { type DayEntry, dateFormatter } from '@/lib/date-utils'
import type { JournalTemplatePreviewBlock } from '@/lib/template-utils'
import { cn } from '@/lib/utils'
import type { JournalMode } from '@/stores/journal'
import { useJournalStore } from '@/stores/journal'
import { isFirstLoad, PageBlockStoreProvider, usePageBlockStore } from '@/stores/page-blocks'
import { useUndoStore } from '@/stores/undo'

/** The agenda sources the week lists as tasks under each day, so counts none of. */
const LISTED_SOURCES = new Set(['column:due_date', 'column:scheduled_date'])

/** Stable empty-map defaults so optional count props don't re-create `{}` each render. */
const EMPTY_COUNTS: Record<string, number> = {}
const EMPTY_COUNTS_BY_SOURCE: Record<string, Record<string, number>> = {}

interface DaySectionProps {
  entry: DayEntry
  headingLevel?: ('h2' | 'h3') | undefined
  hideHeading?: boolean | undefined
  compact?: boolean | undefined
  /** The stream's day header: a title-sized date over a separator. */
  dayHeader?: boolean | undefined
  mode: JournalMode
  agendaCountsBySource?: Record<string, Record<string, number>> | undefined
  backlinkCounts?: Record<string, number> | undefined
  onNavigateToPage?: ((pageId: string, title?: string) => void) | undefined
  onAddBlock: (dateStr: string) => Promise<boolean>
  onPageDeleted?: ((dateStr: string) => void) | undefined
  /**
   * When `true`, defer mounting the heavy `BlockTree` (and its
   * `PageBlockStoreProvider`) until the section enters the viewport.
   * Used by `WeeklyView` to avoid mounting 7 BlockTrees up-front when
   * only 2-3 are visible (perf-review Tier 2 item 7). Once mounted, the
   * tree stays mounted to avoid re-spawn churn on quick scroll. Honours
   * `prefers-reduced-motion: reduce` by eagerly mounting (avoids the
   * one-frame placeholder swap for motion-sensitive users). Defaults to
   * `false` — `DailyView` (single day) and tests render eagerly.
   */
  lazyMount?: boolean | undefined
  /**
   * External LRU mount-window entry reporter (`useDayMountWindow.markVisible`).
   * When provided, this REPLACES the self-managed one-shot
   * `hasEntered` state below: mount state comes from the `mounted` prop, and
   * the section reports EVERY viewport entry (not just the first) through this
   * callback so the caller's LRU can track recency and evict the farthest days
   * back to this same placeholder — bounding the TipTap-editor +
   * document-listener count an unbounded infinite scroll would otherwise
   * accumulate. Used by `StreamView`; `WeeklyView` and `DailyView` leave this
   * `undefined` and keep the original mount-forever-once-entered behavior
   * (their day count is already fixed, see file header). Only meaningful when
   * `lazyMount` is also `true`.
   *
   * `mounted`/`onVisible` are two scalar props rather than the whole
   * `DayMountWindow` object because the object's identity changes on every
   * mount-set mutation, which defeated `memo(DaySectionInner)` for EVERY day
   * whenever ANY day was mounted. A boolean only changes for the one
   * day whose mount state actually flipped, and `markVisible` is already a
   * stable `useCallback`.
   */
  onVisible?: ((key: string) => void) | undefined
  /** Whether the caller's mount window currently holds this day. See `onVisible`. */
  mounted?: boolean | undefined
  /**
   * What the journal template would put on this day while it has no page: a
   * daily day shows it in place of the empty state, and creates the day only
   * when the user starts writing in it.
   */
  templatePreview?: readonly JournalTemplatePreviewBlock[] | null | undefined
  /** The week's list of this day's tasks from other pages, under its notes. */
  otherTasks?: React.ReactElement | undefined
}

/** A panel of the day; one that lists nothing (yet) takes no gap. */
const PANEL_CLASS = cn('not-has-[>section]:hidden', COLUMN_FILL_CLASS)

/** A day's ⋮ or "+": its icon, not its box, ends at the column's right edge. */
const DAY_BUTTON_CLASS = 'shrink-0 -mr-2 coarse:-mr-3'

/** Says once the notes are read, or could not be. Inside their store's provider. */
function NotesRead({ onRead }: { onRead: (read: true) => void }) {
  const loading = usePageBlockStore(isFirstLoad)
  useLayoutEffect(() => {
    if (!loading) onRead(true)
  }, [loading, onRead])
  return null
}

/** Placeholder min-height while a lazy day waits to enter the viewport. */
const LAZY_PLACEHOLDER_MIN_HEIGHT = 200

/**
 * Same one-shot-while-not-entered observer shape as `useEnteredViewport`,
 * but reports every transition into view via `onEnter` instead of
 * owning local state. Used by the `mountWindow`-controlled path,
 * where "entered" comes from the caller's LRU (`mountWindow.isMounted`), not
 * local state — so a day that scrolls back into view AFTER being evicted can
 * re-trigger a remount. Only observes while `!hasEntered` (mirrors the
 * self-managed hook: no need to keep watching an already-mounted day — a day
 * can only be evicted after `windowSize` OTHER distinct days have been
 * visited, which requires it to already be well outside the viewport, so a
 * single "entered" report per unmounted phase is enough — see
 * `useDayMountWindow`'s doc comment). Re-arms (creates a fresh observer)
 * whenever `hasEntered` flips back to `false`, i.e. right after eviction.
 */
function useControlledViewportEntry(
  enabled: boolean,
  hasEntered: boolean,
  onEnter: () => void,
  rootMargin = '200px 0px',
): React.RefCallback<HTMLDivElement> {
  // The latest `onEnter`, so a fresh closure from the caller does not tear the
  // observer down and rebuild it.
  const onEnterRef = useRef(onEnter)
  useEffect(() => {
    onEnterRef.current = onEnter
  })

  // A ref callback, not an effect, so a placeholder that mounts after the day
  // did (its page restored from the Trash) is still observed.
  return useCallback(
    (el: HTMLDivElement | null) => {
      if (!enabled || hasEntered || !el) return
      if (typeof IntersectionObserver === 'undefined') {
        // Defensive: jsdom/older runtimes — report entered immediately.
        onEnterRef.current()
        return
      }
      const observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) {
              onEnterRef.current()
              return
            }
          }
        },
        { rootMargin },
      )
      observer.observe(el)
      return () => {
        observer.disconnect()
      }
    },
    [enabled, hasEntered, rootMargin],
  )
}

// oxlint-disable-next-line eslint/complexity -- orchestrates lazy mount, navigation, focus restoration and agenda counts through effects that share state
function DaySectionInner({
  entry,
  headingLevel = 'h3',
  hideHeading = false,
  compact = false,
  dayHeader = false,
  mode,
  agendaCountsBySource = EMPTY_COUNTS_BY_SOURCE,
  backlinkCounts = EMPTY_COUNTS,
  onNavigateToPage,
  onAddBlock,
  onPageDeleted,
  lazyMount = false,
  onVisible,
  mounted = false,
  templatePreview,
  otherTasks,
}: DaySectionProps): React.ReactElement {
  const { t } = useTranslation()
  /** Delegation container for this day's block-reference peek. */
  const [sectionEl, setSectionEl] = useState<HTMLElement | null>(null)
  // The daily view's linked references follow the zoomed block, as a page's do: a block's
  // reference count zooms it to list its references.
  const [zoomedBlockId, setZoomedBlockId] = useState<string | null>(null)
  // What stands under the notes, and Completed under the tasks, would be pushed down by them.
  // The daily view mounts a section per day, so each is once.
  const [notesRead, setNotesRead] = useState(!entry.pageId)
  const [tasksRead, setTasksRead] = useState(false)
  const navigateToDate = useJournalStore((s) => s.navigateToDate)
  const goToDateAndPanel = useJournalStore((s) => s.goToDateAndPanel)
  const todayStr = useToday()
  const isToday = entry.dateStr === todayStr
  const { journalDateFormat } = useJournalDateFormat()
  // Among many days of this year the year says nothing; a format of the user's own keeps it.
  const headingDate =
    journalDateFormat === 'locale' && entry.dateStr.slice(0, 4) === todayStr.slice(0, 4)
      ? dateFormatter({ weekday: 'short', month: 'short', day: 'numeric' }).format(entry.date)
      : entry.displayDate
  const Heading = headingLevel === 'h2' ? 'h2' : 'h3'
  const isClickable = mode !== 'daily'
  const openDay = useOpenDayOnClick(entry, () => navigateToDate(entry.date, 'daily'))

  // Part A — page-delete flow (confirm dialog → IPC → success
  // toast with Undo).
  const {
    requestDelete,
    deletingId,
    confirmDialogProps: deleteConfirmDialogProps,
  } = usePageDeleteAction()
  const dayPageId = entry.pageId
  const isDeletingThisDay = dayPageId != null && deletingId === dayPageId

  const handleRequestDayDelete = useCallback(
    (pageId: string) => {
      // `dateStr` is the canonical journal page title/cache identity, so a cold
      // resolve cache cannot persist presentation copy as the page title.
      requestDelete(pageId, entry.dateStr, {
        onDeleted: () => onPageDeleted?.(entry.dateStr),
      })
    },
    [entry.dateStr, onPageDeleted, requestDelete],
  )

  // Lazy-mount the BlockTree only when (a) the caller opted in via
  // `lazyMount` and (b) reduced-motion is NOT requested. Reduced-motion
  // users get eager mount to avoid the one-frame placeholder→tree swap
  // that would otherwise be visible during scroll. `usePrefersReducedMotion`
  // reads matchMedia once on mount and subscribes to changes, so the value
  // is not re-evaluated in this render body on every WeeklyView re-render.
  const prefersReducedMotion = usePrefersReducedMotion()
  // "Add block" on a day with no page asks for a block right here: the tree
  // mounts as soon as the page exists and seeds its first block. Multi-day
  // views otherwise neither seed on mount (every empty day would get a block)
  // nor mount a page born after the lazy observer armed.
  const [firstBlockRequested, setFirstBlockRequested] = useState(false)
  const handleAddFirstBlock = () => {
    setFirstBlockRequested(true)
    const add = () => onAddBlock(entry.dateStr)
    // In Day the journal's keys do the same (`useJournalAutoCreate`).
    void (mode === 'daily' ? add() : typeAheadOf(add))
  }
  // A multi-day list shows an empty day as one row, the date plus "+", as
  // calendar and agenda lists do; a placeholder card per day made an empty week
  // a long scroll on phones. Daily mode's single day keeps EmptyState.
  const emptyRow = compact && !entry.pageId
  const shouldLazyMount = lazyMount && !prefersReducedMotion && !firstBlockRequested
  const isWindowControlled = shouldLazyMount && onVisible != null

  // Self-managed one-shot path (WeeklyView, no `onVisible`) —
  // unchanged.
  const [selfEntered, selfLazyRef] = useEnteredViewport<HTMLDivElement>(
    shouldLazyMount && !isWindowControlled,
  )

  // Externally-controlled LRU path (StreamView): mount state comes
  // from the caller's window, and every entry (not just the first) reports
  // back so a day evicted by the LRU can remount when scrolled back to.
  const controlledEntered = isWindowControlled && mounted
  const handleControlledEnter = useCallback(() => {
    onVisible?.(entry.dateStr)
  }, [onVisible, entry.dateStr])
  const controlledRef = useControlledViewportEntry(
    isWindowControlled,
    controlledEntered,
    handleControlledEnter,
  )

  const hasEntered = isWindowControlled ? controlledEntered : selfEntered
  const lazyRef = isWindowControlled ? controlledRef : selfLazyRef

  // As `PageEditor` does for its page: the visit ends when the day's tree leaves,
  // though a side pane or an embed may still hold the page's store.
  const shownPageId = shouldLazyMount && !hasEntered ? null : entry.pageId
  useEffect(() => {
    if (!shownPageId) return
    return () => useUndoStore.getState().clearPage(shownPageId)
  }, [shownPageId])

  // Last-measured rendered height of the mounted BlockTree content, kept in
  // a ref (not state — no re-render needed) so that when the mount-window
  // LRU evicts this day back to the placeholder, the placeholder reuses the
  // day's REAL height instead of the generic `LAZY_PLACEHOLDER_MIN_HEIGHT`
  // (the fixed-height placeholder suits the pre-entry state, with nothing
  // rendered yet, but a day that WAS rendered may be far taller than 200px,
  // and shrinking it shifts scroll position; `useStreamDates`'s append-only
  // design exists to avoid scroll-anchoring math, so height is preserved here
  // rather than left to browser scroll-anchoring heuristics). Only tracked on
  // the window-controlled path
  // — the self-managed path never unmounts once entered, so there is
  // nothing to preserve there.
  const measuredHeightRef = useRef<number | undefined>(undefined)
  const contentRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!isWindowControlled || !hasEntered) return
    const el = contentRef.current
    if (!el) return
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver((entries) => {
      const box = entries[0]?.contentRect
      if (box) measuredHeightRef.current = box.height
    })
    observer.observe(el)
    return () => {
      observer.disconnect()
    }
  }, [isWindowControlled, hasEntered])

  return (
    <section
      // The day is the peek's delegation container. `PageEditor`'s
      // host does not cover the journal: this section mounts its own
      // `BlockTree` and `LinkedReferences`, outside any page editor.
      ref={setSectionEl}
      id={`journal-${entry.dateStr}`}
      aria-label={t('journal.dayAriaLabel', { date: entry.displayDate })}
      // NO bare `group` here. Tailwind's `group-hover:` matches ANY ancestor
      // carrying the literal `group` class, not just the nearest one. Each
      // block row is itself `.sortable-block.group` and reveals its gutter
      // controls on `group-hover`; a `group` on this section (an ancestor of
      // every row) made hovering anywhere in the day reveal EVERY row's gutter
      // controls at once.
      className="relative"
    >
      {/* Among many days, a rule marks today, left of what its rows hang and on a phone
          at the screen's edge, where the column keeps no more room than that. */}
      {isToday && !hideHeading && (
        <span
          aria-hidden="true"
          data-testid="today-rule"
          className="absolute inset-y-0 left-[calc(-1*min(var(--block-hang)+0.25rem,var(--block-room)))] w-0.5 bg-primary"
        />
      )}
      {/* Day heading — hidden in daily mode since header shows the date */}
      {!hideHeading && (
        // The heading and its counts wrap; the day's button keeps the right edge.
        <div
          className={cn(
            'flex items-center gap-2',
            !dayHeader && (!emptyRow || otherTasks) && 'mb-2',
          )}
        >
          {/* On touch a wrapped line sits a hit area's overhang down, so the
            heading's and the chips' `touch-hit-area`s do not overlap. */}
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 coarse:gap-y-6">
            <Heading
              className={cn(
                'font-title',
                dayHeader
                  ? 'text-xl font-semibold tracking-tight'
                  : entry.pageId
                    ? 'text-base font-semibold'
                    : headingLevel === 'h2'
                      ? 'text-base font-medium'
                      : 'text-sm font-medium text-muted-foreground',
                isToday && headingLevel === 'h3' && 'text-foreground',
              )}
            >
              {isClickable ? (
                <button
                  type="button"
                  className="touch-hit-area hover:text-primary hover:underline underline-offset-2 cursor-pointer transition-colors focus-ring-visible"
                  {...openDay}
                  aria-label={t('journal.goToDailyView', { date: entry.displayDate })}
                >
                  {headingDate}
                </button>
              ) : (
                headingDate
              )}
              {isToday && (
                <span className="ml-2 text-xs text-muted-foreground font-normal">
                  ({t('journal.today')})
                </span>
              )}
            </Heading>
            {/* Count badges for weekly/monthly modes */}
            {mode !== 'daily' && mode !== 'agenda' && (
              <div data-slot="title-actions" className="contents">
                {Object.entries(agendaCountsBySource[entry.dateStr] ?? {})
                  .filter(([source]) => !LISTED_SOURCES.has(source))
                  .map(([source, count]) => {
                    const label = getSourceLabel(source, t)
                    return (
                      <button
                        key={source}
                        type="button"
                        className={cn(
                          'touch-hit-area inline-flex items-center rounded-sm px-1.5 py-0.5 text-xs font-medium leading-none focus-ring-visible hover:ring-1 hover:ring-ring',
                          getSourceColor(source).light,
                        )}
                        onClick={() => goToDateAndPanel(entry.date, 'due')}
                        aria-label={t('journal.agendaCountBadge', { count, label })}
                      >
                        {count > 99 ? '99+' : count} {label}
                      </button>
                    )
                  })}
                {entry.pageId && (backlinkCounts[entry.pageId] ?? 0) > 0 && (
                  <button
                    type="button"
                    className="touch-hit-area inline-flex items-center rounded-sm bg-primary/10 px-1.5 py-0.5 text-xs font-medium text-primary hover:bg-primary/20 active:bg-primary/30 focus-ring-visible"
                    onClick={() => goToDateAndPanel(entry.date, 'references')}
                    aria-label={t('journal.backlinkCountBadge', {
                      count: backlinkCounts[entry.pageId],
                    })}
                  >
                    {(backlinkCounts[entry.pageId] ?? 0) > 99
                      ? '99+'
                      : backlinkCounts[entry.pageId]}{' '}
                    {t('journal.refsBadge')}
                  </button>
                )}
              </div>
            )}
          </div>
          {dayPageId != null && (
            <div data-slot="title-actions" className="contents">
              <DayMenu
                pageId={dayPageId}
                displayDate={entry.displayDate}
                deleting={isDeletingThisDay}
                className={DAY_BUTTON_CLASS}
                onDeleteRequest={() => handleRequestDayDelete(dayPageId)}
              />
            </div>
          )}
          {emptyRow && (
            <>
              <p className="sr-only">{t('agenda.day.empty', { date: entry.displayDate })}</p>
              <IconButton
                variant="ghost"
                size="icon-sm"
                ariaLabel={t('agenda.day.addBlock')}
                tooltip={t('agenda.day.addBlock')}
                className={DAY_BUTTON_CLASS}
                onClick={handleAddFirstBlock}
              >
                <Plus />
              </IconButton>
            </>
          )}
        </div>
      )}
      {!hideHeading && dayHeader && (
        <Separator data-testid="day-header-separator" className={cn('mt-2', !emptyRow && 'mb-3')} />
      )}
      <div
        className={cn(
          mode === 'daily' &&
            'tasks-beside:mr-[calc(-1*var(--side-room))] tasks-beside:grid tasks-beside:grid-cols-[minmax(0,1fr)_calc(var(--side-room)-3rem)] tasks-beside:grid-rows-[auto_1fr] tasks-beside:gap-x-12',
        )}
      >
        <div>
          {/* A daily day with no page yet still names itself, with nothing to act on. */}
          {hideHeading && !entry.pageId && <DayHeader date={entry.date} />}
          {/* Single delete-confirm dialog (Part A) — the heading's and the daily
          menu's delete both route through `usePageDeleteAction.requestDelete`. */}
          <ConfirmDialog {...deleteConfirmDialogProps} />

          {entry.pageId &&
            (shouldLazyMount && !hasEntered ? (
              <div
                ref={lazyRef}
                data-testid="day-section-lazy-placeholder"
                data-date={entry.dateStr}
                data-day-page={entry.pageId}
                // oxlint-disable-next-line react/refs -- `measuredHeightRef` holds the last measured height purely to size the lazy placeholder; mirroring it into state would re-render every day section on every measurement, which is exactly what the lazy mount exists to avoid; see #4406
                style={{ minHeight: measuredHeightRef.current ?? LAZY_PLACEHOLDER_MIN_HEIGHT }}
                aria-hidden="true"
              />
            ) : (
              // The day is where its notes' tasks are lifted from (`useBlockDnD`).
              <div ref={contentRef} data-day={entry.dateStr} data-day-page={entry.pageId}>
                <RestingDayContext value={isToday ? entry.dateStr : null}>
                  {/* The trees are keyed: a sync can move the day to another page under an open
                  editor, which must then leave as on any page change, saving what was typed once.
                  Not the day itself, which stays in the mode chosen for it. */}
                  <PageBlockStoreProvider pageId={entry.pageId}>
                    <NotesRead onRead={setNotesRead} />
                    <PageLoadGate>
                      {mode === 'daily' ? (
                        <DayPageEditor
                          pageId={entry.pageId}
                          date={entry.date}
                          onDeleteRequest={
                            dayPageId != null ? () => handleRequestDayDelete(dayPageId) : undefined
                          }
                          onNavigateToPage={onNavigateToPage}
                          onAddBlock={() => void onAddBlock(entry.dateStr)}
                          onZoomChange={setZoomedBlockId}
                        />
                      ) : (
                        <>
                          <BlockTree
                            key={entry.pageId}
                            parentId={entry.pageId}
                            onNavigateToPage={onNavigateToPage}
                            autoCreateFirstBlock={firstBlockRequested}
                          />
                          {/* The daily view's day page has its own. */}
                          <div data-slot="under-lines" className="mt-1">
                            <AddBlockButton onClick={() => void onAddBlock(entry.dateStr)} />
                          </div>
                        </>
                      )}
                    </PageLoadGate>
                  </PageBlockStoreProvider>
                </RestingDayContext>
              </div>
            ))}

          {/* Daily mode's empty state sits right under the day's block tree, ahead of the agenda
          panels, so the CTA stays next to what it adds to. */}
          {!entry.pageId && !compact && templatePreview != null && (
            <WriteBelow onWrite={handleAddFirstBlock}>
              <button
                type="button"
                data-testid="journal-template-preview"
                className="flex w-full cursor-text flex-col gap-1 rounded-md text-left text-muted-foreground focus-ring-visible"
                onClick={handleAddFirstBlock}
              >
                {templatePreview.map((block) => (
                  <span
                    key={block.id}
                    className="block min-h-6 font-note text-sm"
                    style={{ paddingInlineStart: `${block.depth * 1.5}rem` }}
                  >
                    {renderRichContent(block.content, { inline: true })}
                  </span>
                ))}
                <span className="mt-2 block text-xs">{t('journal.templatePreviewHint')}</span>
              </button>
            </WriteBelow>
          )}
          {!entry.pageId && !compact && templatePreview == null && (
            <WriteBelow
              onWrite={handleAddFirstBlock}
              // A click on the message is one on the room around it.
              className="*:pointer-events-none [&_button]:pointer-events-auto"
            >
              <EmptyState
                icon={CalendarIcon}
                message={t('journal.noBlocks', { date: entry.displayDate })}
                compact
                action={
                  <>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={handleAddFirstBlock}
                      // The letters typed on go to the day's line, not to a button that took the focus.
                      onMouseDown={(e) => e.preventDefault()}
                    >
                      <Plus />
                      {t('journal.addFirstBlock')}
                    </Button>
                    <p className="basis-full text-xs text-muted-foreground">
                      {t('journal.emptyHint')}
                    </p>
                  </>
                }
              />
            </WriteBelow>
          )}

          {otherTasks && (
            <div data-slot="below-notes" data-find-skip>
              {entry.pageId && (
                <p className="mt-2 text-xs text-muted-foreground">{t('journal.fromOtherPages')}</p>
              )}
              {otherTasks}
            </div>
          )}
        </div>

        {/* DuePanel + DonePanel are date-keyed agenda queries — they
          render in daily mode for any day regardless of whether a
          journal page exists for that day (follow-up: the
          journal page is no longer auto-created for past navigation,
          so gating these on `entry.pageId` would silently hide overdue
          tasks for past days).

          ReferencingSections, LinkedReferences and OutgoingLinks are page-keyed
          (what holds this page, links into and out of it) so stay gated on
          `entry.pageId` — a page that doesn't exist links nowhere. A date page
          always opens here, never in `PageEditor`, so this is the only place
          these show for it.

          Under the notes the wrappers are `contents`, and one flex column spaces
          the panels. A panel with nothing to show would still take a gap of it, so
          it is hidden. Beside the notes the tasks take the day's second grid
          column, stuck below the formatting toolbar and as tall as the pane, and
          share that height: each its own, up to half when both are long. The links are only as
          tall as they are, or they would take the clicks on the empty room under the notes. */}
        {mode === 'daily' && (
          <div
            data-slot="below-notes"
            data-find-skip
            className={cn(
              'mt-6 flex flex-col gap-4 tasks-beside:contents',
              !notesRead && 'invisible',
            )}
          >
            <div className="contents tasks-beside:visible tasks-beside:col-start-2 tasks-beside:row-span-2 tasks-beside:row-start-1 tasks-beside:block">
              <div
                data-testid="day-tasks"
                className="contents tasks-beside:sticky tasks-beside:top-[calc(var(--recents-h)+2.25rem-var(--pane-gutter))] tasks-beside:grid tasks-beside:h-[calc(var(--pane-height)-var(--recents-h)-2.25rem-var(--pane-gutter))] tasks-beside:grid-cols-[minmax(0,1fr)] tasks-beside:grid-rows-[repeat(2,minmax(0,max-content))] tasks-beside:content-start tasks-beside:gap-4 tasks-beside:border-l tasks-beside:border-border tasks-beside:pl-6"
              >
                <div id="journal-due-panel" className={PANEL_CLASS}>
                  <DuePanel
                    date={entry.dateStr}
                    onNavigateToPage={onNavigateToPage}
                    excludePageId={entry.pageId ?? undefined}
                    onRead={setTasksRead}
                  />
                </div>
                <div id="journal-done-panel" className={cn(PANEL_CLASS, !tasksRead && 'invisible')}>
                  <DonePanel
                    date={entry.dateStr}
                    onNavigateToPage={onNavigateToPage}
                    excludePageId={entry.pageId ?? undefined}
                  />
                </div>
                {/* The column stays on a day with no tasks, so the notes keep their place. */}
                <p className="hidden pt-1.5 text-sm text-muted-foreground tasks-beside:[:empty+:empty+&]:block">
                  {t('duePanel.emptyTab')}
                </p>
              </div>
            </div>
            {entry.pageId && (
              <div className="contents tasks-beside:col-start-1 tasks-beside:mt-6 tasks-beside:flex tasks-beside:flex-col tasks-beside:gap-4 tasks-beside:self-start">
                <ReferencingSections pageId={entry.pageId} onNavigateToPage={onNavigateToPage} />
                <div id="journal-references-panel" className={PANEL_CLASS}>
                  <LinkedReferences
                    targetId={zoomedBlockId ?? entry.pageId}
                    onNavigateToPage={onNavigateToPage}
                  />
                </div>
                <OutgoingLinks
                  pageId={entry.pageId}
                  pageTitle={entry.dateStr}
                  onNavigateToPage={onNavigateToPage}
                />
              </div>
            )}
          </div>
        )}
      </div>

      {/* Block-reference peek — one delegated host per day. */}
      <BlockRefPeek container={sectionEl} />
    </section>
  )
}

export const DaySection = memo(DaySectionInner)
DaySection.displayName = 'DaySection'
