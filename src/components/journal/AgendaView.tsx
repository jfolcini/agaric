/**
 * AgendaView — filtered task panels (AgendaResults, AgendaFilterBuilder).
 */

import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query'
import type React from 'react'
import { Suspense, useCallback, useEffect, useMemo, useState } from 'react'

import type { AgendaFilter } from '@/components/agenda/AgendaFilterBuilder'
import { AgendaResults } from '@/components/agenda/AgendaResults'
import { AgendaSortGroupControls } from '@/components/agenda/AgendaSortGroupControls'
import {
  appendUniqueBlocks,
  collectUniquePageIds,
  processFilterResult,
  type AgendaFetchOutcome,
} from '@/components/journal/AgendaView.helpers'
import { ViewHeader } from '@/components/layout/ViewHeader'
import { LoadingSkeleton } from '@/components/rendering/LoadingSkeleton'
import { FeaturePageHeader } from '@/components/ui/feature-page-header'
import { useRowsInPlace } from '@/hooks/pressed-rows'
import { DEFAULT_AGENDA_FILTERS, useAgendaPreferences } from '@/hooks/useAgendaPreferences'
import { useAgendaProjectedEntries } from '@/hooks/useAgendaProjectedEntries'
import { useBlockPropertyEvents } from '@/hooks/useBlockPropertyEvents'
import { readAgain, useInvalidateOnCounter } from '@/hooks/useInvalidateOnCounter'
import { useInvalidateOnGraphStructure } from '@/hooks/useInvalidateOnGraphStructure'
import { useLoadMore } from '@/hooks/useLoadMore'
import { useToday } from '@/hooks/useToday'
import {
  executeAgendaFilters,
  loadMoreAgendaFilters,
  loadMoreUnfilteredAgenda,
} from '@/lib/agenda-filters'
import type { BlockRow } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { lazyPart } from '@/lib/lazy-with-preload'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { queryClient } from '@/lib/query-client'
import { resolveTitles } from '@/stores/resolve-titles'
import { useSpaceStore } from '@/stores/space'

// Lazy: only agenda mode renders this view, so the filter builder and its
// value pickers stay off the boot path of every other journal mode.
const AgendaFilterBuilder = lazyPart(() =>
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

type AgendaPage = AgendaFetchOutcome & {
  /** The `today` page 1's date presets counted from, which a page read after midnight keeps. */
  today: Date | undefined
  titles: Map<string, string>
}

/**
 * Two cursor namespaces are in play here — they cannot be mixed:
 * - Active filters → page 1 came from `filteredBlocksQuery`; page 2 must
 *   continue that AND-intersection through the same IPC with the same filter
 *   payload AND the same `today`.
 * - No filters → page 1 came from the merged due/scheduled/undated window; the
 *   cursor is the composite `agenda-unfiltered:` one.
 */
async function readAgendaPage(
  filters: AgendaFilter[],
  after: { cursor: string; today: Date | undefined } | undefined,
  spaceId: string | null,
  signal: AbortSignal,
): Promise<AgendaPage> {
  const first = async () => {
    const result = await executeAgendaFilters(filters, spaceId, signal)
    return { ...processFilterResult(result), today: result.today }
  }
  const next = async ({ cursor, today }: NonNullable<typeof after>) => {
    const result =
      filters.length > 0
        ? await loadMoreAgendaFilters(filters, cursor, spaceId, today)
        : await loadMoreUnfilteredAgenda(cursor, spaceId)
    return { ...result, today }
  }
  const page = await (after === undefined ? first() : next(after))
  // With the rows: an open task without a date is under the day its page is
  // titled by, and would jump there from *No date*.
  return { ...page, titles: await titlesOf(page.blocks, spaceId) }
}

export function AgendaView({ onNavigateToPage }: AgendaViewProps): React.ReactElement {
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId)
  // ── Agenda filter, sort and group state (persisted in localStorage) ──
  const {
    filters: chosenFilters,
    setFilters: setAgendaFilters,
    groupBy: agendaGroupBy,
    sortBy: agendaSortBy,
    setGroupBy: setAgendaGroupBy,
    setSortBy: setAgendaSortBy,
  } = useAgendaPreferences(currentSpaceId)
  // One whose last value was just cleared asks nothing: its chip goes when its choices close.
  const agendaFilters = useMemo(
    () => chosenFilters.filter((f) => f.values.length > 0),
    [chosenFilters],
  )
  const { invalidationKey } = useBlockPropertyEvents()
  const today = useToday()
  const projected = useAgendaProjectedEntries(agendaFilters)

  // ── Agenda filter execution ────────────────────────────────────────
  // A change to a task or a text, here or from a peer, reads every loaded page
  // again in place. `today` is in the key because the date filters' presets
  // count from the clock.
  const queryKey = useMemo(
    () => ['agendaFiltered', currentSpaceId, agendaFilters, today],
    [currentSpaceId, agendaFilters, today],
  )
  useInvalidateOnCounter(invalidationKey, queryKey)
  useInvalidateOnGraphStructure(queryKey)
  const {
    data,
    isPending,
    isPlaceholderData,
    isFetching,
    isError,
    isFetchNextPageError,
    errorUpdatedAt,
    hasNextPage,
    fetchNextPage,
    isFetchingNextPage,
  } = useInfiniteQuery(
    {
      queryKey,
      queryFn: ({ pageParam, signal }) =>
        readAgendaPage(agendaFilters, pageParam, currentSpaceId, signal),
      initialPageParam: undefined as { cursor: string; today: Date | undefined } | undefined,
      getNextPageParam: ({ hasMore, cursor, today: from }) =>
        hasMore && cursor !== null ? { cursor, today: from } : undefined,
      // Re-keys while mounted: filters it returns to are read again.
      staleTime: 0,
      placeholderData: keepPreviousData,
    },
    queryClient,
  )
  // A failed read would look like an empty agenda, so it shows its own card.
  const agendaError = isError && !isFetchNextPageError && !isFetching
  const filteredBlocks = useMemo(
    () =>
      agendaError
        ? []
        : (data?.pages ?? []).reduce<BlockRow[]>(
            (rows, page) => appendUniqueBlocks(rows, page.blocks),
            [],
          ),
    [data, agendaError],
  )
  const shownBlocks = useRowsInPlace(
    filteredBlocks,
    JSON.stringify([currentSpaceId, agendaFilters]),
  )
  const loadMore = useLoadMore({ data, fetchNextPage }, queryKey)
  useEffect(() => {
    if (!isFetchNextPageError) return
    notify.retry(t('agenda.loadMoreFailed'), loadMore)
    // `errorUpdatedAt`: a second failure in a row says so too.
  }, [isFetchNextPageError, errorUpdatedAt, loadMore])
  const readRowsAgain = useCallback(() => readAgain(queryKey), [queryKey])

  // ── Page-title resolution ──────────────────────────────────
  // Each page of rows brings its own (`titlesOf`); this is for the projected
  // entries. Those titles are MERGED, never rebuilt (mirrors DonePanel): a later
  // partial or failed resolve must not drop one already resolved for a page that
  // is still visible from an earlier cursor page.
  //
  // The projected pages ride as an id string: every refetch replaces
  // `projected.entries` with an equal array.
  const [projectedTitles, setProjectedTitles] = useState<Map<string, string>>(new Map())
  const projectedPageIds = collectUniquePageIds(projected.entries.map((e) => e.block)).join(',')
  useEffect(() => {
    if (currentSpaceId == null || projectedPageIds === '') return
    let cancelled = false
    resolveTitles(currentSpaceId, projectedPageIds.split(','))
      .then((titles) => {
        if (cancelled) return
        setProjectedTitles((prev) => new Map([...prev, ...titles]))
      })
      .catch((err: unknown) => {
        logger.warn('AgendaView', 'Failed to resolve agenda page titles', undefined, err)
      })
    return () => {
      cancelled = true
    }
  }, [projectedPageIds, currentSpaceId])

  const pageTitles = useMemo(
    () => new Map([...projectedTitles, ...(data?.pages.flatMap((p) => [...p.titles]) ?? [])]),
    [projectedTitles, data],
  )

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
            <FeaturePageHeader title={t('journal.agendaTab')} large className="mb-4" />
            <AgendaFilterBuilder
              filters={chosenFilters}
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
          blocks={shownBlocks}
          loading={isPending || isPlaceholderData || isFetchingNextPage}
          error={agendaError}
          onRetry={readRowsAgain}
          hasMore={hasNextPage}
          onLoadMore={loadMore}
          onNavigateToPage={onNavigateToPage}
          hasActiveFilters={isNonDefaultAgendaFilters(agendaFilters)}
          filters={agendaFilters}
          onClearFilters={() => setAgendaFilters(DEFAULT_AGENDA_FILTERS)}
          pageTitles={pageTitles}
          groupBy={agendaGroupBy}
          sortBy={agendaSortBy}
          onDateChanged={readRowsAgain}
          projected={projected}
        />
      </div>
    </Suspense>
  )
}
