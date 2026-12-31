/**
 * AdvancedQueryView — the dedicated advanced-query surface.
 *
 * A builder pane — the recursive nested-boolean {@link FilterGroup}
 * tree (arbitrary And/Or/Not over filter leaves) — plus the D2 controls bar
 * (full-text / sort / group-by / aggregates), over a results pane that renders
 * the live `run_advanced_query` matches. The builder tree compiles to a wire
 * `FilterExpr` via `builderTreeToFilterExpr`, which the IPC boundary (in
 * `useAdvancedQuery`) sends verbatim alongside the D2 controls.
 *
 * Four render modes:
 *   - FLAT (no group-by): the result list plus a global aggregate summary bar
 *     when aggregates are set.
 *   - GROUPED: group headers (key label + count + per-group aggregate chips)
 *     over each bucket's previewed member rows.
 *   - TABLE: `ResultTable`, a property a column; it has no groups.
 *   - BOARD: `QueryBoard`, one column per value of a group key that
 *     has one (`boardColumns`); each column runs its own query, so the view's
 *     own is off.
 *
 * Results first: above the results sits a one-line summary of the
 * query (`querySummary`), the `SavedViews` menu and an *Edit query* button that
 * folds the builder and controls away under it. The form starts open only for
 * an empty query; loading a saved view folds it.
 */

import { parseISO } from 'date-fns'
import { SearchX } from 'lucide-react'
import type React from 'react'
import { useId, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { AggregateSummary } from '@/components/AdvancedQuery/AggregateSummary'
import { boardColumns } from '@/components/AdvancedQuery/board-columns'
import { FilterGroup } from '@/components/AdvancedQuery/FilterGroup'
import { GroupedResults, type GroupedQuery } from '@/components/AdvancedQuery/GroupedResults'
import {
  builderLeafLabel,
  isEmptyQuery,
  querySummary,
} from '@/components/AdvancedQuery/query-summary'
import { QueryBoard } from '@/components/AdvancedQuery/QueryBoard'
import { QueryControlsBar } from '@/components/AdvancedQuery/QueryControlsBar'
import { ResultTable, type ResultTableProps } from '@/components/AdvancedQuery/ResultTable'
import { SavedViews } from '@/components/AdvancedQuery/SavedViews'
import { cardFieldKeys } from '@/components/AdvancedQuery/use-card-fields'
import { EmptyState } from '@/components/common/EmptyState'
import { LoadMoreButton } from '@/components/common/LoadMoreButton'
import { ColumnFilterChips, columnFilterText } from '@/components/query/ColumnFilterChips'
import { QueryResultList } from '@/components/query/QueryResultList'
import { LoadingSkeleton } from '@/components/rendering/LoadingSkeleton'
import { Button } from '@/components/ui/button'
import { ChevronToggle } from '@/components/ui/chevron-toggle'
import { FeaturePageHeader } from '@/components/ui/feature-page-header'
import { listCardVariants } from '@/components/ui/list-item'
import { useAdvancedQuery } from '@/hooks/useAdvancedQuery'
import { useSpacePropertyDefs } from '@/hooks/useSpacePropertyDefs'
import { useToday } from '@/hooks/useToday'
import type { AggregateSpec, FilterPrimitive, GroupSpec, QueryGroup, SortKey } from '@/lib/bindings'
import { addColumnFilter, type ColumnFilter, withColumnFilters } from '@/lib/column-filter'
import { withoutKeys } from '@/lib/column-sort'
import { cn } from '@/lib/utils'
import {
  type BuilderPath,
  builderTreeToFilterExpr,
  selectAdvancedQueryBuilderForSpace,
  selectAdvancedQueryControlsForSpace,
  type QueryViewMode,
  serializeQuerySpec,
  useAdvancedQueryStore,
} from '@/stores/advancedQuery'
import { useResolveStore } from '@/stores/resolve'
import { LEGACY_SPACE_KEY, useSpaceStore } from '@/stores/space'

export interface AdvancedQueryViewProps {
  /**
   * Open a block's page (wired through from the app shell), which shows it
   * under the title it is handed.
   */
  onNavigate?: ((pageId: string, title?: string) => void) | undefined
}

/** The layout on screen: a group key with no board shows the list. */
const shownLayout = (asked: QueryViewMode, boardAvailable: boolean): QueryViewMode =>
  asked === 'board' && !boardAvailable ? 'list' : asked

/** A table that found nothing keeps its headings, whose menus take back what they asked. */
const keepsHeadings = (layout: QueryViewMode, totalCount: number | null): boolean =>
  layout === 'table' && totalCount !== null

/**
 * The results while a changed query is read. A table's stay in reach: a press on a
 * heading starts a read, and the next press is on a heading too.
 */
const staleClass = (layout: QueryViewMode): string =>
  cn('opacity-60 transition-opacity', layout !== 'table' && 'pointer-events-none')

/** The results as the layout asked for has them; a board draws its own. */
function ResultRows({
  view,
  query,
  groups,
  groupBy,
  aggregates,
  ...table
}: ResultTableProps & {
  view: QueryViewMode
  query: GroupedQuery
  groups: QueryGroup[] | null
  groupBy: GroupSpec | null
  aggregates: AggregateSpec[]
  onNavigate: (pageId: string) => void
}): React.ReactElement {
  if (view === 'table') return <ResultTable {...table} />
  const { results, pageTitles, onNavigate } = table
  if (groups === null) {
    return (
      <QueryResultList
        results={results}
        pageTitles={pageTitles}
        onNavigate={onNavigate}
        className={listCardVariants()}
      />
    )
  }
  return (
    <GroupedResults
      query={query}
      aggregates={aggregates}
      groups={groups}
      groupBy={groupBy}
      pageTitles={pageTitles}
      onNavigate={onNavigate}
    />
  )
}

export function AdvancedQueryView({ onNavigate }: AdvancedQueryViewProps): React.ReactElement {
  const { t } = useTranslation()

  // Per-space working set (not persisted; see the store).
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId)
  const spaceKey = currentSpaceId ?? LEGACY_SPACE_KEY
  // The nested-boolean builder tree (root group) for this space.
  const builder = useAdvancedQueryStore((s) =>
    selectAdvancedQueryBuilderForSpace(s, currentSpaceId),
  )
  const controls = useAdvancedQueryStore((s) =>
    selectAdvancedQueryControlsForSpace(s, currentSpaceId),
  )
  const addLeaf = useAdvancedQueryStore((s) => s.addLeaf)
  const addGroup = useAdvancedQueryStore((s) => s.addGroup)
  const removeNode = useAdvancedQueryStore((s) => s.removeNode)
  const setGroupOp = useAdvancedQueryStore((s) => s.setGroupOp)
  const setLeaf = useAdvancedQueryStore((s) => s.setLeaf)
  const toggleNegate = useAdvancedQueryStore((s) => s.toggleNegate)
  const clearBuilder = useAdvancedQueryStore((s) => s.clearBuilder)
  const setFulltext = useAdvancedQueryStore((s) => s.setFulltext)
  const setSort = useAdvancedQueryStore((s) => s.setSort)
  const setGroupBy = useAdvancedQueryStore((s) => s.setGroupBy)
  const setAggregates = useAdvancedQueryStore((s) => s.setAggregates)
  const setView = useAdvancedQueryStore((s) => s.setView)
  const setColumns = useAdvancedQueryStore((s) => s.setColumns)
  const setColumnFilters = useAdvancedQueryStore((s) => s.setColumnFilters)

  // Compile the builder tree to the wire `FilterExpr` sent verbatim by the hook.
  // `builder` identity changes only when the tree changes, so the memo (and the
  // hook's `JSON.stringify` dep-key) recompute exactly when needed.
  const builderExpr = useMemo(() => builderTreeToFilterExpr(builder), [builder])
  const { columnFilters } = controls
  const today = useToday()
  const filterExpr = useMemo(
    // The day, for a filter such as *this week*.
    () => withColumnFilters(builderExpr, columnFilters, parseISO(today)),
    [builderExpr, columnFilters, today],
  )

  const propertyDefs = useSpacePropertyDefs()
  const columns = useMemo(
    () => boardColumns(controls.groupBy, propertyDefs),
    [controls.groupBy, propertyDefs],
  )
  const layout = shownLayout(controls.view, columns !== null)
  const board = layout === 'board' ? columns : null

  const {
    results,
    groups,
    groupedBy,
    aggregates: aggregateResults,
    loading,
    error,
    hasMore,
    loadingMore,
    totalCount,
    pageTitles,
    resultsUpdatedAt,
    handleLoadMore,
    fetchResults,
  } = useAdvancedQuery({
    filters: [],
    filterExpr,
    fulltext: controls.fulltext,
    sort: controls.sort,
    groupBy: layout === 'table' ? null : controls.groupBy,
    aggregates: controls.aggregates,
    enabled: board == null,
  })

  const handleAddLeaf = (path: BuilderPath, filter: FilterPrimitive): void =>
    addLeaf(spaceKey, path, filter)
  const handleAddGroup = (path: BuilderPath): void => addGroup(spaceKey, path)
  const handleRemoveNode = (path: BuilderPath): void => removeNode(spaceKey, path)
  const handleSetGroupOp = (path: BuilderPath, op: 'And' | 'Or'): void =>
    setGroupOp(spaceKey, path, op)
  const handleSetLeaf = (path: BuilderPath, primitive: FilterPrimitive): void =>
    setLeaf(spaceKey, path, primitive)
  const handleToggleNegate = (path: BuilderPath): void => toggleNegate(spaceKey, path)
  const handleClearConditions = (): void => clearBuilder(spaceKey)
  const handleFulltextChange = (value: string): void => setFulltext(spaceKey, value)
  const handleSortChange = (sort: SortKey[]): void => setSort(spaceKey, sort)
  const handleGroupByChange = (groupBy: GroupSpec | null): void => setGroupBy(spaceKey, groupBy)
  const handleAggregatesChange = (aggregates: AggregateSpec[]): void =>
    setAggregates(spaceKey, aggregates)
  const handleViewChange = (view: QueryViewMode): void => setView(spaceKey, view)
  const handleColumnFiltersChange = (next: ColumnFilter[]): void => setColumnFilters(spaceKey, next)

  // A query that has run opens on its results, its form folded under the summary.
  const [formOpen, setFormOpen] = useState(() => isEmptyQuery(builder, controls))
  const formId = useId()
  const cardFields = useMemo(
    () =>
      cardFieldKeys(
        controls.columns,
        controls.groupBy?.key.type === 'Property' ? controls.groupBy.key.key : undefined,
      ),
    [controls.columns, controls.groupBy],
  )
  const summary = useResolveStore((s) =>
    querySummary(
      builder,
      { ...controls, view: layout },
      t,
      (primitive) => builderLeafLabel(primitive, t, s.resolveTitle),
      (filter) => columnFilterText(filter, t, s.resolveTitle),
    ),
  )

  const spec = useMemo(() => serializeQuerySpec(builder, controls), [builder, controls])

  const openPage = (pageId: string): void => onNavigate?.(pageId, pageTitles.get(pageId))

  const isGrouped = groups != null
  // Rows in flat mode, groups in grouped mode; empty when there are none.
  const shownCount = isGrouped ? groups.length : results.length
  const isEmpty = shownCount === 0 && !keepsHeadings(layout, totalCount)

  return (
    <div
      // A list view is capped and centred; only a board spans the view.
      className={cn(
        'advanced-query-view mx-auto flex w-full flex-col gap-3',
        board == null && 'max-w-list',
      )}
      data-testid="advanced-query-view"
    >
      {/* Builder pane — the #1280 D3 recursive nested-boolean tree. */}
      <div className="advanced-query-builder flex w-full flex-col gap-3">
        <FeaturePageHeader title={t('sidebar.query')} className="mb-1" />
        {/* The buttons take a line of their own where the summary has no room beside them. */}
        <div className="flex flex-wrap items-center gap-2">
          <p className="min-w-48 flex-1 truncate text-sm" data-testid="advanced-query-summary">
            {summary}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <SavedViews
              spaceKey={spaceKey}
              spec={spec}
              onLoad={() => setFormOpen(false)}
              onNew={() => setFormOpen(true)}
            />
            <Button
              variant="outline"
              aria-expanded={formOpen}
              aria-controls={formId}
              onClick={() => setFormOpen((open) => !open)}
            >
              <ChevronToggle isExpanded={formOpen} size="md" />
              {t('advancedQuery.form.edit')}
            </Button>
          </div>
        </div>
        {/* Hidden, not unmounted: the full-text box commits its term on a
            debounce that an unmount would cancel. */}
        <div id={formId} hidden={!formOpen} className="flex max-w-list flex-col gap-3">
          <p className="text-sm text-muted-foreground">{t('advancedQuery.description')}</p>
          <div className="flex flex-col gap-2">
            <FilterGroup
              node={builder}
              path={[]}
              depth={0}
              onAddLeaf={handleAddLeaf}
              onAddGroup={handleAddGroup}
              onRemoveNode={handleRemoveNode}
              onSetGroupOp={handleSetGroupOp}
              onSetLeaf={handleSetLeaf}
              onToggleNegate={handleToggleNegate}
            />
            {builder.children.length > 0 && (
              <div>
                <Button variant="ghost" size="xs" onClick={handleClearConditions}>
                  {t('advancedQuery.builder.clear')}
                </Button>
              </div>
            )}
          </div>
          <QueryControlsBar
            fulltext={controls.fulltext}
            onFulltextChange={handleFulltextChange}
            sort={controls.sort}
            onSortChange={handleSortChange}
            groupBy={controls.groupBy}
            onGroupByChange={handleGroupByChange}
            aggregates={controls.aggregates}
            onAggregatesChange={handleAggregatesChange}
            view={layout}
            onViewChange={handleViewChange}
            boardAvailable={columns != null}
          />
        </div>
      </div>

      <div className="flex w-full flex-col gap-3" data-filtered-table>
        <ColumnFilterChips filters={columnFilters} onChange={handleColumnFiltersChange} />
        {board != null && (
          <QueryBoard
            columns={board}
            filter={filterExpr}
            fulltext={controls.fulltext}
            sort={controls.sort}
            aggregates={controls.aggregates}
            fields={cardFields}
            onNavigate={onNavigate}
          />
        )}

        {/* Results pane. */}
        {board == null && (
          <div className="advanced-query-results">
            {/* Polite live region — announces that a query is running so
            screen-reader users get more than silence while a changed one is read.
            Mirrors SearchStatusRegion. */}
            <output
              aria-live="polite"
              aria-atomic="true"
              className="sr-only"
              data-testid="advanced-query-status"
            >
              {loading ? t('advancedQuery.searching') : ''}
            </output>

            {/* Initial load only (no previous results to keep on screen):
            list-shaped skeleton mirroring QueryResultList rows. While a
            changed query is read the prior results stay mounted (dimmed + aria-busy) below instead
            of being replaced by this skeleton. */}
            {loading && isEmpty && (
              <div className="px-3 py-2">
                <LoadingSkeleton count={5} height="h-10" ariaLabel={t('advancedQuery.searching')} />
              </div>
            )}

            {!loading && error && (
              <div
                className="flex items-center justify-between gap-2 px-3 py-2 text-xs text-destructive"
                role="alert"
              >
                <span>{error}</span>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={fetchResults}
                  aria-label={t('action.retry')}
                  loading={loadingMore}
                >
                  {t('action.retry')}
                </Button>
              </div>
            )}

            {!loading && !error && isEmpty && (
              <EmptyState icon={SearchX} message={t('advancedQuery.noResults')} compact />
            )}

            {/* Results — kept visible (dimmed + aria-busy) while a changed query is
            read rather than unmounted and replaced by a spinner, so builder/sort/group edits
            don't blank the pane. */}
            {!error && !isEmpty && (
              <div aria-busy={loading} className={loading ? staleClass(layout) : undefined}>
                <p
                  className="px-1 pb-1 text-xs text-muted-foreground"
                  data-testid="advanced-query-total"
                >
                  {/* Grouped mode pages over groups and a block can sit in several
                  (tag groups), so the group count is the only honest total. */}
                  {t(isGrouped ? 'advancedQuery.groupCount' : 'advancedQuery.totalCount', {
                    count: totalCount ?? shownCount,
                  })}
                </p>

                {/* Global aggregate summary bar (shown in both flat and grouped mode
                when global aggregates are present). */}
                {aggregateResults != null && aggregateResults.length > 0 && (
                  <div className="px-1 pb-2">
                    <AggregateSummary
                      results={aggregateResults}
                      specs={controls.aggregates}
                      label={t('advancedQuery.aggregate.summaryLabel')}
                    />
                  </div>
                )}

                <ResultRows
                  view={layout}
                  query={{ filterExpr, fulltext: controls.fulltext, sort: controls.sort }}
                  results={results}
                  groups={groups}
                  groupBy={groupedBy}
                  aggregates={controls.aggregates}
                  updatedAt={resultsUpdatedAt}
                  matches={JSON.stringify([spaceKey, builderExpr, controls.fulltext])}
                  loading={loading}
                  pageTitles={pageTitles}
                  chosen={controls.columns}
                  filters={columnFilters}
                  sort={controls.sort}
                  onSort={handleSortChange}
                  onFilter={(added) =>
                    handleColumnFiltersChange(addColumnFilter(columnFilters, added))
                  }
                  onColumns={(keys, hidden) => {
                    setColumns(spaceKey, keys)
                    handleSortChange(withoutKeys(controls.sort, hidden))
                  }}
                  onNavigate={openPage}
                />

                <LoadMoreButton
                  hasMore={hasMore}
                  loading={loadingMore}
                  onLoadMore={handleLoadMore}
                  className="mx-3 my-2"
                  loadedCount={shownCount}
                  totalCount={totalCount}
                />
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
