import { Pencil, Search } from 'lucide-react'
import type React from 'react'
import { Fragment, lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/common/EmptyState'
import { LoadMoreButton } from '@/components/common/LoadMoreButton'
import { ColumnFilterChips } from '@/components/query/ColumnFilterChips'
import {
  QueryColumnPicker,
  type QueryColumnPickerProps,
} from '@/components/query/QueryColumnPicker'
import { QueryResultList } from '@/components/query/QueryResultList'
import { QueryResultTable, type QueryResultTableProps } from '@/components/query/QueryResultTable'
import { useHeldWhileEditing } from '@/components/query/use-held-while-editing'
import { useQueryTableColumns } from '@/components/query/use-query-table-columns'
import { LoadingSkeleton } from '@/components/rendering/LoadingSkeleton'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ChevronToggle } from '@/components/ui/chevron-toggle'
import { useQueryExecution } from '@/hooks/useQueryExecution'
import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import type { PropertyRow, SortKey } from '@/lib/bindings'
import { addColumnFilter, type ColumnFilter } from '@/lib/column-filter'
import { countFilterLeaves, decodeInlineQueryPayload } from '@/lib/inline-query-spec'
import {
  buildCustomPropsMap,
  readQueryFilters,
  readQuerySort,
  writeQueryFilters,
  writeQuerySort,
} from '@/lib/query-result-columns'
import { chipTagId, isLegacyQueryText, readQueryText } from '@/lib/query-text'
import { OPERATOR_SYMBOLS, parseQueryExpression } from '@/lib/query-utils'
import { reportIpcError } from '@/lib/report-ipc-error'
import {
  type FilterNode,
  type FilterToken,
  type SearchQueryAST,
  tokenKey,
  tokenSource,
} from '@/lib/search-query'
import { chipPageId } from '@/lib/search-query/compile-filter'
import { usePageBlockStoreOptional } from '@/stores/page-blocks'
import { useResolveStore } from '@/stores/resolve'

// Lazy: the builder loads when "edit query" is first used, not with every query block.
const QueryBuilderModal = lazy(() =>
  import('@/components/dialogs/QueryBuilderModal').then((m) => ({ default: m.QueryBuilderModal })),
)

/** The result blocks' properties: as stored, and as the display values the columns show. */
interface ResultProperties {
  rows: Record<string, PropertyRow[]>
  customProps: Map<string, Map<string, string>>
}

const NO_PROPERTIES: ResultProperties = { rows: {}, customProps: new Map() }

/** `source`, which names a tag or a page by the `id` of its chip, with its name instead. */
function ChipPill({ source, id }: { source: string; id: string }): React.ReactElement {
  const name = useResolveStore((s) => {
    const title = s.resolveTitle(id)
    return title.startsWith('[[') ? id : title
  })
  return <Badge tone="secondary">{source.replace(id, () => name)}</Badge>
}

function QueryTokenPill({ token }: { token: FilterToken }): React.ReactElement {
  if (token.kind === 'related') {
    return (
      <>
        <span className="text-xs text-muted-foreground">{token.by}:</span>({queryPills(token.query)}
        )
      </>
    )
  }
  const tag = token.kind === 'tag' ? chipTagId(token.value) : null
  if (tag !== null) return <ChipPill source={`tag:#${tag}`} id={tag} />
  const page = chipPageId(token)
  if (page !== null) return <ChipPill source={tokenSource(token)} id={page} />
  return (
    <Badge tone={token.kind === 'invalid' ? 'destructive' : 'secondary'}>
      {tokenSource(token)}
    </Badge>
  )
}

/** The index of a node's first filter, unique among its siblings. */
function firstIndex(node: FilterNode): number {
  if (node.kind === 'token') return node.index
  return firstIndex((node.kind === 'not' ? node.child : node.children[0]) ?? NO_FILTER)
}

const NO_FILTER: FilterNode = { kind: 'token', index: -1 }

/** A tree's pills in order: `OR` between branches, `NOT` before what it negates, a group inside another in parentheses. */
function treePills(filters: FilterToken[], node: FilterNode, nested = false): React.ReactNode[] {
  if (node.kind === 'token') {
    const token = filters[node.index]
    return token ? [<QueryTokenPill key={tokenKey(token)} token={token} />] : []
  }
  if (node.kind === 'not') {
    const { child } = node
    const pills = treePills(filters, child, true)
    return [
      <Fragment key={`not-${firstIndex(child)}`}>
        <span className="text-xs text-muted-foreground">NOT</span>
        {child.kind === 'and' ? <>({pills})</> : pills}
      </Fragment>,
    ]
  }
  const parts = node.children.flatMap((child, i) => {
    const pills = treePills(filters, child, node.kind === 'and')
    if (node.kind === 'and' || i === 0) return pills
    return [
      <span key={`or-${firstIndex(child)}`} className="text-xs text-muted-foreground">
        OR
      </span>,
      ...pills,
    ]
  })
  if (node.kind === 'and' || !nested) return parts
  return [<Fragment key={`group-${firstIndex(node)}`}>({parts})</Fragment>]
}

/** The pills of a query's filters. */
const queryPills = ({ filters, expr }: SearchQueryAST): React.ReactNode[] =>
  expr
    ? treePills(filters, expr)
    : filters.map((token) => <QueryTokenPill key={tokenKey(token)} token={token} />)

/** A search-syntax query as the search box's chips: one per token, then the free text. */
function QueryTextPills({ expression }: { expression: string }): React.ReactElement {
  const { ast } = readQueryText(expression)
  return (
    <span className="flex flex-1 flex-wrap items-center gap-1">
      {queryPills(ast)}
      {ast.freeText !== '' && <Badge tone="secondary">{ast.freeText}</Badge>}
    </span>
  )
}

/** Render query expression as styled filter pills. */
function QueryExpressionPills({ expression }: { expression: string }): React.ReactElement {
  const { t } = useTranslation()

  // A structured (`v2:`) query has an opaque base64 payload, so the legacy text
  // pills don't apply — show a single labelled badge with the condition count.
  const structured = decodeInlineQueryPayload(expression)
  if (structured) {
    return (
      <span className="flex flex-1 flex-wrap items-center gap-1">
        <Badge tone="default">
          {t('query.advancedQueryLabel', { count: countFilterLeaves(structured.filter) })}
        </Badge>
      </span>
    )
  }
  if (!isLegacyQueryText(expression)) return <QueryTextPills expression={expression} />

  const parsed = parseQueryExpression(expression)
  const pills: React.ReactNode[] = []

  if (parsed.type !== 'unknown') {
    pills.push(
      <Badge key="type" tone="default">
        {parsed.type}
      </Badge>,
    )
  }

  for (const [key, value] of Object.entries(parsed.params)) {
    // The table's layout, and its headings' filters, which stand above it.
    if (key === 'type' || key === 'columns' || key === 'sort' || key === 'filters') continue
    pills.push(
      <Badge key={`param-${key}`} tone="secondary">
        {key}: {value}
      </Badge>,
    )
  }

  // Derive each key from the filter's own data (key + operator + value)
  // and disambiguate true duplicates with a per-key occurrence counter, so
  // repeated property filters on the same key (e.g. a range `due>=X due<=Y`) or
  // identical filters do not collapse to the same React key — which triggers a
  // duplicate-key warning and risks mis-reconciliation. A data-derived counter
  // (rather than the bare array index) also satisfies react/no-array-index-key.
  const keySeen = new Map<string, number>()
  const uniqueKey = (base: string): string => {
    const seen = keySeen.get(base) ?? 0
    keySeen.set(base, seen + 1)
    return seen === 0 ? base : `${base}#${seen}`
  }

  for (const pf of parsed.propertyFilters) {
    const op = pf.operator ?? 'eq'
    const opSymbol = OPERATOR_SYMBOLS[op] ?? '='
    pills.push(
      <Badge key={uniqueKey(`prop-${pf.key}-${op}-${pf.value}`)} tone="secondary">
        {pf.key} {opSymbol} {pf.value}
      </Badge>,
    )
  }

  for (const tag of parsed.tagFilters) {
    pills.push(
      <Badge key={uniqueKey(`tag-${tag}`)} tone="secondary">
        tag: {tag}
      </Badge>,
    )
  }

  if (pills.length === 0) {
    return <span className="flex-1 text-xs">{expression}</span>
  }

  return <span className="flex flex-1 flex-wrap items-center gap-1">{pills}</span>
}

/**
 * The column picker, for a table a block holds. A component of its own
 * so its guard adds no decision point to `QueryResult`.
 */
function ColumnPickerSlot({
  blockId,
  tableMode,
  ...picker
}: QueryColumnPickerProps & {
  blockId: string | undefined
  tableMode: boolean
}): React.ReactElement | null {
  if (!blockId || !tableMode) return null
  return <QueryColumnPicker {...picker} />
}

/**
 * The sort and the filters a query's headings set, and, when the engine can run
 * them (`canChange`), their change written into the block.
 */
function useTableView(
  expression: string,
  canChange: boolean,
  write: (next: string) => Promise<boolean>,
): {
  headings: Pick<QueryResultTableProps, 'sort' | 'onSort' | 'onFilter'>
  filters: ColumnFilter[]
  setFilters: (next: ColumnFilter[]) => void
} {
  const sort = useMemo(() => readQuerySort(expression), [expression])
  const filters = useMemo(() => readQueryFilters(expression), [expression])
  const setFilters = (next: ColumnFilter[]) => void write(writeQueryFilters(expression, next))
  const onSort = (next: SortKey[]) => void write(writeQuerySort(expression, next))
  const onFilter = (added: ColumnFilter) => setFilters(addColumnFilter(filters, added))
  // A query the engine cannot run is not filtered either, so no chip says it is.
  return canChange
    ? { headings: { sort, onSort, onFilter }, filters, setFilters }
    : { headings: { sort }, filters: [], setFilters }
}

export interface QueryResultProps {
  /** The raw query expression, e.g. "type:tag expr:project" */
  expression: string
  /** When provided, enables the "Edit Query" button that opens the visual builder. */
  blockId?: string | undefined
  /** Navigate to a block's parent page */
  onNavigate?: ((pageId: string) => void) | undefined
  /** Resolve block title by ID */
  resolveBlockTitle?: ((id: string) => string) | undefined
  /**
   * Write the expression the builder saved; resolves whether it did. The page
   * store's `edit` of `blockId` when absent. Page mode writes it in turn with
   * its saves.
   */
  onSave?: ((expression: string) => Promise<boolean>) | undefined
}

export function QueryResult({
  expression,
  blockId,
  onNavigate,
  resolveBlockTitle,
  onSave,
}: QueryResultProps): React.ReactElement {
  const { t } = useTranslation()
  const [collapsed, setCollapsed] = useState(false)
  const [builderOpen, setBuilderOpen] = useState(false)

  const pageId = usePageBlockStoreOptional((s) => s.rootParentId)
  const {
    results: found,
    loading,
    error,
    hasMore,
    loadingMore,
    pageTitles,
    sortable,
    resultsUpdatedAt,
    handleLoadMore,
    fetchResults,
  } = useQueryExecution({ expression, pageId })

  // A structured (`v2:`) query carries its table flag in the decoded spec; a
  // text query, older or search syntax, carries `table:true` as a word.
  const structured = decodeInlineQueryPayload(expression)
  const tableMode = structured
    ? structured.table
    : parseQueryExpression(expression).params['table'] === 'true'

  const [results, setEditing] = useHeldWhileEditing(found)

  // Custom (non-reserved) properties are not carried on `BlockRow`; fetch them
  // for the result blocks only in table mode, where they become columns.
  const [{ rows: propertyRows, customProps }, setProperties] = useState(NO_PROPERTIES)
  useEffect(() => {
    // The found ones too: they show as soon as a cell's editor lets go of the held.
    const ids = new Set([...results, ...found].map((b) => b.id))
    if (!tableMode || ids.size === 0) {
      // oxlint-disable-next-line react/set-state-in-effect -- drops the property columns when the table view turns off or empties; they come from the `getBatchProperties` IPC this effect dispatches, not from render inputs; see #4407
      setProperties(NO_PROPERTIES)
      return
    }
    let cancelled = false
    void commands
      .getBatchProperties([...ids])
      .then(unwrap)
      .then((batch) => {
        if (cancelled) return
        setProperties({ rows: batch, customProps: buildCustomPropsMap(batch) })
      })
      .catch((err) => {
        // A property-fetch failure should not blank the table; fall back to
        // the fixed columns and surface the error to the IPC reporter.
        if (!cancelled) setProperties(NO_PROPERTIES)
        reportIpcError('QueryResult', 'queryBuilder.propertiesFailed', err, t, { blockId })
      })
    return () => {
      cancelled = true
    }
    // The `eslint-` spelling is load-bearing: the React Compiler skips a component only for
    // that spelling, so `oxlint-` here would switch the Compiler on for QueryResult.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on every fetch, not on `results`: a property-only change leaves the ids, and so `results`, alone
  }, [tableMode, resultsUpdatedAt, t, blockId])

  // The page store's `edit()` action (tolerant of no ambient
  // `PageBlockStoreProvider`, e.g. in isolated tests: falls back to a shared
  // empty store whose writes are inert). Selecting the action itself (not a
  // value) keeps this reference stable across renders.
  const editPageBlock = usePageBlockStoreOptional((s) => s.edit)
  const held = usePageBlockStoreOptional((s) =>
    blockId ? s.blocksById.get(blockId)?.content : undefined,
  )

  const writeExpression = useCallback(
    (next: string): Promise<boolean> =>
      blockId
        ? (onSave?.(next) ??
          editPageBlock(blockId, `{{query ${next}}}`, {
            baseText: held ?? undefined,
            revertOnFailure: true,
          }))
        : Promise.resolve(false),
    [blockId, editPageBlock, held, onSave],
  )

  const { columns, picker } = useQueryTableColumns({
    expression,
    results,
    customProps,
    writeExpression,
  })

  const { headings, filters, setFilters } = useTableView(expression, sortable, writeExpression)
  // The headings stay for the filters that leave no row, and the focus with them.
  const table = tableMode && (results.length > 0 || filters.length > 0)
  const ready = !loading && !error
  const noResults = <EmptyState message={t('query.noResults')} compact />

  const handleBuilderSave = useCallback(
    async (newExpression: string) => {
      if (!blockId) return
      // Route through the page store's `edit()` — the same call
      // BlockTree's own builder save (`handleQuerySave`) makes — instead of
      // a raw `editBlock` IPC write. `edit()` owns BOTH halves of the
      // contract this widget was missing:
      //   1. It resets the undo store's redo stack via
      // `notifyUndoNewAction` (as BlockTree's
      //      `handleTurnInto`), which a raw IPC call never touched.
      //   2. It writes the new content into the page store that this
      //      component's `expression` prop is derived from upstream
      //      (StaticBlock → StaticQueryBlock). A raw IPC write left that
      //      prop — and this widget's rendered pills/results — on the OLD
      //      expression until an unrelated page reload, and a later
      //      focus+blur on the block could re-persist the stale content.
      // `edit()` also surfaces its own save-failed toast and, asked to, rolls back
      // optimistic state on failure, so no separate try/catch is needed.
      // No unconditional manual `fetchResults()` call: `useQueryExecution`
      // embeds `expression` in its query key, so once the store's new
      // content flows back down as a fresh `expression` prop the query
      // refetches on its own — calling `fetchResults()` here would just
      // re-run the OLD expression from this closure before that prop
      // update lands.
      const ok = await writeExpression(newExpression)
      if (!ok) return
      setBuilderOpen(false)
      // Edge case the prop-driven refetch above can't cover: if the saved
      // expression is textually IDENTICAL to what's already rendered (e.g.
      // the user opened the builder and hit Save without changing any
      // criteria), the page store still writes the same string, so the
      // `expression` prop's VALUE never changes, the `useQueryExecution`
      // query key stays the same, and nothing refetches — a save that
      // should still refresh results silently does nothing. Force one
      // explicitly in that case only, using the CURRENT
      // `expression` (which by construction equals `newExpression` here),
      // so this can't reintroduce the stale-closure bug the unconditional
      // call above had.
      if (newExpression === expression) fetchResults()
    },
    [blockId, expression, fetchResults, writeExpression],
  )

  return (
    <div
      className="query-result my-1 rounded-lg border bg-muted/20 text-sm"
      data-testid="query-result"
    >
      {/* Header */}
      <div className="flex w-full items-center gap-0 text-xs font-medium text-muted-foreground">
        <button
          type="button"
          className="flex flex-1 items-center gap-2 px-3 py-2 text-left hover:bg-muted/40 transition-colors focus-ring-visible"
          onClick={(e) => {
            e.stopPropagation()
            setCollapsed(!collapsed)
          }}
        >
          <Search className="h-3 w-3 shrink-0" />
          <QueryExpressionPills expression={expression} />
          <span className="shrink-0 tabular-nums">
            {loading
              ? '...'
              : // #1743 — when more pages remain unloaded, the loaded-so-far
                // count is not the true total; label it as partial so it is not
                // mistaken for the final count (cf. AdvancedQueryView total).
                hasMore
                ? t('query.resultCountPartial', { count: results.length })
                : t('query.resultCount', { count: results.length })}
          </span>
          <ChevronToggle isExpanded={!collapsed} />
        </button>
        <ColumnPickerSlot blockId={blockId} tableMode={tableMode} {...picker} />
        {blockId && (
          <Button
            variant="ghost"
            size="sm"
            className="shrink-0 px-1.5"
            onClick={(e) => {
              e.stopPropagation()
              setBuilderOpen(true)
            }}
            aria-label={t('queryBuilder.editButton')}
          >
            <Pencil />
          </Button>
        )}
      </div>

      {/* Results */}
      {!collapsed && (
        <div className="border-t" data-filtered-table>
          <ColumnFilterChips filters={filters} onChange={setFilters} className="px-3 py-1.5" />
          {loading && (
            <div className="px-3 py-2">
              <LoadingSkeleton count={3} height="h-8" />
            </div>
          )}
          {error && (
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
                loading={loading || loadingMore}
              >
                {t('action.retry')}
              </Button>
            </div>
          )}
          {ready && !table && results.length === 0 && noResults}
          {ready && !table && results.length > 0 && (
            <QueryResultList
              results={results}
              pageTitles={pageTitles}
              onNavigate={onNavigate}
              resolveBlockTitle={resolveBlockTitle}
              density="compact"
            />
          )}
          {ready && table && (
            <QueryResultTable
              results={results}
              columns={columns}
              pageTitles={pageTitles}
              {...headings}
              onColumns={picker.onChange}
              onNavigate={onNavigate}
              resolveBlockTitle={resolveBlockTitle}
              customProps={customProps}
              propertyRows={propertyRows}
              onEditing={setEditing}
              lastRow={results.length === 0 && noResults}
            />
          )}
          {ready && (
            <LoadMoreButton
              hasMore={hasMore}
              loading={loadingMore}
              onLoadMore={handleLoadMore}
              className="mx-3 my-2"
            />
          )}
        </div>
      )}

      {blockId && builderOpen && (
        <Suspense fallback={null}>
          <QueryBuilderModal
            open={builderOpen}
            onOpenChange={setBuilderOpen}
            initialExpression={expression}
            onSave={(newExpression) => void handleBuilderSave(newExpression)}
          />
        </Suspense>
      )}
    </div>
  )
}
