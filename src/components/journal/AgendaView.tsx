/**
 * AgendaView — filtered task panels (AgendaResults, AgendaFilterBuilder).
 */

import type React from 'react'
import { lazy, Suspense, useCallback, useEffect, useState } from 'react'

import type { AgendaFilter } from '@/components/agenda/AgendaFilterBuilder'
import { AgendaResults } from '@/components/agenda/AgendaResults'
import { AgendaSortGroupControls } from '@/components/agenda/AgendaSortGroupControls'
import {
  appendUniqueBlocks,
  collectUniquePageIds,
  processFilterResult,
} from '@/components/journal/AgendaView.helpers'
import { ViewHeader } from '@/components/layout/ViewHeader'
import { LoadingSkeleton } from '@/components/rendering/LoadingSkeleton'
import { FeaturePageHeader } from '@/components/ui/feature-page-header'
import { DEFAULT_AGENDA_FILTERS, useAgendaPreferences } from '@/hooks/useAgendaPreferences'
import { useAgendaProjectedEntries } from '@/hooks/useAgendaProjectedEntries'
import { useBlockPropertyEvents } from '@/hooks/useBlockPropertyEvents'
import { useToday } from '@/hooks/useToday'
import {
  executeAgendaFilters,
  loadMoreAgendaFilters,
  loadMoreUnfilteredAgenda,
} from '@/lib/agenda-filters'
import type { BlockRow } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { resolveTitles } from '@/stores/resolve-titles'
import { useSpaceStore } from '@/stores/space'

// Lazy: only agenda mode renders this view, so the filter builder and its
// value pickers stay off the boot path of every other journal mode.
const AgendaFilterBuilder = lazy(() =>
  import('@/components/agenda/AgendaFilterBuilder').then((m) => ({
    default: m.AgendaFilterBuilder,
  })),
)

interface AgendaViewProps {
  onNavigateToPage?: ((pageId: string, title?: string) => void) | undefined
}

// Whether the current filters differ from the default view. Drives the
// "Clear filters" affordance and the empty-state copy ("No matches" +
// Clear vs. "No tasks"): a user sitting on the untouched default with no
// results should see "No tasks", not be offered a Clear that does nothing
// new.
const isNonDefaultAgendaFilters = (filters: AgendaFilter[]): boolean => {
  const def = DEFAULT_AGENDA_FILTERS
  if (filters.length !== def.length) return true
  return filters.some((f, i) => {
    const d = def[i]
    return (
      d === undefined ||
      f.dimension !== d.dimension ||
      f.values.length !== d.values.length ||
      f.values.some((v, j) => v !== d.values[j])
    )
  })
}

/** The titles of the pages `blocks` are on; none when they cannot be read. */
async function titlesOf(blocks: BlockRow[], spaceId: string | null): Promise<Map<string, string>> {
  if (spaceId == null || blocks.length === 0) return new Map()
  try {
    return await resolveTitles(spaceId, collectUniquePageIds(blocks))
  } catch (err) {
    logger.warn('AgendaView', 'Failed to resolve agenda page titles', undefined, err)
    return new Map()
  }
}

export function AgendaView({ onNavigateToPage }: AgendaViewProps): React.ReactElement {
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId)
  // ── Agenda filter, sort and group state (persisted in localStorage) ──
  const {
    filters: agendaFilters,
    setFilters: setAgendaFilters,
    groupBy: agendaGroupBy,
    sortBy: agendaSortBy,
    setGroupBy: setAgendaGroupBy,
    setSortBy: setAgendaSortBy,
  } = useAgendaPreferences(currentSpaceId)
  const [filteredBlocks, setFilteredBlocks] = useState<BlockRow[]>([])
  const [agendaLoading, setAgendaLoading] = useState(false)
  // A swallowed initial-query failure (logged + empty results) would look
  // identical to a genuinely empty
  // agenda. Track the error so AgendaResults can render a distinct,
  // retryable error card instead of the benign "No tasks found" state.
  const [agendaError, setAgendaError] = useState(false)
  const [agendaHasMore, setAgendaHasMore] = useState(false)
  const [agendaCursor, setAgendaCursor] = useState<string | null>(null)
  // The `today` page 1's date-preset translation used. Threaded
  // back into loadMoreAgendaFilters so a page fetched after midnight
  // continues page 1's predicate instead of recomputing a new one.
  const [agendaToday, setAgendaToday] = useState<Date | undefined>(undefined)
  // Aborted once the query page 1 came from runs again: its cursor and any
  // page still on its way belong to a list no longer on screen.
  const [agendaSignal, setAgendaSignal] = useState<AbortSignal | null>(null)
  const [agendaPageTitles, setAgendaPageTitles] = useState<Map<string, string>>(new Map())
  // Counter to force re-fetch after inline date edits
  const [refreshKey, setRefreshKey] = useState(0)
  // And after a task changes anywhere else, a synced peer included.
  const { invalidationKey } = useBlockPropertyEvents()
  const today = useToday()
  const projected = useAgendaProjectedEntries(agendaFilters)

  // ── Agenda filter execution ────────────────────────────────────────
  useEffect(() => {
    const run = new AbortController()
    // oxlint-disable-next-line react/set-state-in-effect -- arms the spinner for the agenda filter query this effect runs; loading tracks that async request, not props or other state; see #4407
    setAgendaLoading(true)
    // Clear any prior failure at the start of a fresh run so a successful
    // retry drops the error card.
    setAgendaError(false)

    async function runFilters() {
      try {
        const result = await executeAgendaFilters(agendaFilters, currentSpaceId, run.signal)
        const outcome = processFilterResult(result)
        // Before the rows are drawn: an open task without a date is under the
        // day its page is titled by, and would jump there from *No date*.
        const titles = await titlesOf(outcome.blocks, currentSpaceId)
        if (run.signal.aborted) return

        setAgendaPageTitles((prev) => new Map([...prev, ...titles]))
        setFilteredBlocks(outcome.blocks)
        setAgendaHasMore(outcome.hasMore)
        setAgendaCursor(outcome.cursor)
        setAgendaToday(result.today)
        setAgendaSignal(run.signal)
        setAgendaLoading(false)
      } catch (err) {
        logger.warn(
          'AgendaView',
          'Agenda filter query failed, showing empty results',
          undefined,
          err,
        )
        if (run.signal.aborted) return
        setFilteredBlocks([])
        setAgendaError(true)
        setAgendaLoading(false)
      }
    }

    void runFilters()
    return () => run.abort()
    // `today` is a trigger: the date filters' presets count from the clock.
  }, [agendaFilters, refreshKey, invalidationKey, currentSpaceId, today])

  // ── Page-title resolution ──────────────────────────────────
  // The first page of rows brings its own (above); this is for the pages Load
  // more appends and for the projected entries.
  // Keyed on `filteredBlocks` and the projected entries' pages, NOT on the
  // initial-query identity. The fetch effect's deps (`agendaFilters` /
  // `refreshKey` / `currentSpaceId`) do not change when `loadMoreAgenda`
  // appends a page, so resolving titles there would render every appended
  // row's breadcrumb as "Untitled" and, because `groupBy` defaults to 'page',
  // label its group with the raw page ULID.
  //
  // Titles are MERGED, never rebuilt (mirrors DonePanel): a later partial or
  // failed resolve must not drop a title already resolved for a page that is
  // still visible from an earlier cursor page. A resolve failure is logged and
  // degrades to the "Untitled" fallback rather than failing the whole view —
  // the blocks themselves loaded fine.
  //
  // The projected pages ride as an id string: every refetch replaces
  // `projected.entries` with an equal array.
  const projectedPageIds = collectUniquePageIds(projected.entries.map((e) => e.block)).join(',')
  useEffect(() => {
    if (currentSpaceId == null) return
    const pageIds = collectUniquePageIds(filteredBlocks)
    for (const id of projectedPageIds === '' ? [] : projectedPageIds.split(',')) {
      if (!pageIds.includes(id)) pageIds.push(id)
    }
    if (pageIds.length === 0) return
    let cancelled = false
    resolveTitles(currentSpaceId, pageIds)
      .then((titles) => {
        if (cancelled) return
        setAgendaPageTitles((prev) => new Map([...prev, ...titles]))
      })
      .catch((err: unknown) => {
        logger.warn('AgendaView', 'Failed to resolve agenda page titles', undefined, err)
      })
    return () => {
      cancelled = true
    }
  }, [filteredBlocks, projectedPageIds, currentSpaceId])

  /**
   * Load the next page of agenda results.
   *
   * Two cursor namespaces are in play here — they cannot be mixed:
   * - Active filters → page 1 came from `filteredBlocksQuery`; page 2
   *   must continue that AND-intersection by routing back through the
   *   same IPC with the same filter payload AND the same `today`
   *   reference date. Done via `loadMoreAgendaFilters`.
   * - No filters → page 1 came from the merged due/scheduled/undated
   *   window in `executeAgendaFilters`; the cursor is the composite
   *   `agenda-unfiltered:` cursor consumed by `loadMoreUnfilteredAgenda`.
   */
  const loadMoreAgenda = useCallback(
    async function loadMoreAgenda() {
      if (!agendaCursor || agendaSignal?.aborted) return
      setAgendaLoading(true)
      try {
        const result =
          agendaFilters.length > 0
            ? await loadMoreAgendaFilters(agendaFilters, agendaCursor, currentSpaceId, agendaToday)
            : await loadMoreUnfilteredAgenda(agendaCursor, currentSpaceId)
        if (agendaSignal?.aborted) return
        setFilteredBlocks((prev) => appendUniqueBlocks(prev, result.blocks))
        setAgendaHasMore(result.hasMore)
        setAgendaCursor(result.cursor)
      } catch (err) {
        logger.warn('AgendaView', 'Failed to load more agenda items', undefined, err)
        if (agendaSignal?.aborted) return
        // A load-more failure must not silently return the button to idle with no
        // feedback or retry path. Surface a retryable toast so
        // the user can re-attempt the same page fetch.
        notify.retry(t('agenda.loadMoreFailed'), () => void loadMoreAgenda())
      }
      setAgendaLoading(false)
    },
    [agendaCursor, agendaFilters, currentSpaceId, agendaToday, agendaSignal],
  )

  // Re-run the initial filter query after a failure. Reuses the
  // `refreshKey` bump (which also re-triggers the fetch effect) so the
  // error card's Retry action and inline date-edit refreshes share one
  // path.
  const retryFilters = useCallback(() => {
    setRefreshKey((k) => k + 1)
  }, [])

  return (
    // One boundary for the filter bar's chunk and the rows: the bar wraps to a
    // second row on a phone, and rows painted before it would jump under a tap.
    <Suspense fallback={<LoadingSkeleton count={3} height="h-10" />}>
      <div className="agenda-view space-y-4" data-testid="agenda-view">
        <ViewHeader>
          {/* Capped and centred like the journal column below the outlet. */}
          <div className="max-w-reading mx-auto space-y-2">
            {/* In agenda mode JournalPage renders no heading of its own: the title
              lives here so it sits above the filter/sort bar in the outlet. */}
            <FeaturePageHeader title={t('journal.agendaTab')} large />
            <AgendaFilterBuilder
              filters={agendaFilters}
              onFiltersChange={setAgendaFilters}
              trailing={
                <AgendaSortGroupControls
                  groupBy={agendaGroupBy}
                  onGroupByChange={setAgendaGroupBy}
                  sortBy={agendaSortBy}
                  onSortByChange={setAgendaSortBy}
                />
              }
            />
          </div>
        </ViewHeader>
        <AgendaResults
          blocks={filteredBlocks}
          loading={agendaLoading}
          error={agendaError}
          onRetry={retryFilters}
          hasMore={agendaHasMore}
          onLoadMore={() => void loadMoreAgenda()}
          onNavigateToPage={onNavigateToPage}
          hasActiveFilters={isNonDefaultAgendaFilters(agendaFilters)}
          filters={agendaFilters}
          onClearFilters={() => setAgendaFilters(DEFAULT_AGENDA_FILTERS)}
          pageTitles={agendaPageTitles}
          groupBy={agendaGroupBy}
          sortBy={agendaSortBy}
          onDateChanged={() => setRefreshKey((k) => k + 1)}
          projected={projected}
        />
      </div>
    </Suspense>
  )
}
