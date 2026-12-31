/**
 * GroupedResults — renders the GROUPED-mode advanced-query response.
 *
 * Each `QueryGroup` becomes a section: a header (group key label + full bucket
 * count + per-group aggregate chips) over its previewed member rows, or over the
 * groups inside it when the query groups twice. Members are
 * a bounded preview from the engine (`QueryGroup.members`), rendered with the
 * shared `QueryResultList` so a member row looks identical to a flat result row.
 * A group with more than its preview runs its own flat query for the rest.
 */

import type { TFunction } from 'i18next'
import type React from 'react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { AggregateSummary } from '@/components/AdvancedQuery/AggregateSummary'
import { LoadMoreButton } from '@/components/common/LoadMoreButton'
import { PageIcon } from '@/components/common/PageIcon'
import { QueryResultList } from '@/components/query/QueryResultList'
import { listCardVariants } from '@/components/ui/list-item'
import { groupKeys, useAdvancedQuery } from '@/hooks/useAdvancedQuery'
import { useToday } from '@/hooks/useToday'
import type {
  AggregateSpec,
  BlockRow,
  FilterExpr,
  GroupKey,
  GroupSpec,
  InGroup,
  QueryGroup,
  SortKey,
} from '@/lib/bindings'
import { displayPageTitle, formatMonthOf, formatNearDay, formatWeekOf } from '@/lib/date-utils'
import { formatCompactDatetime } from '@/lib/datetime-value'

/** The query the groups are of, which a group runs for all of its rows. */
export interface GroupedQuery {
  filterExpr: FilterExpr
  fulltext: string
  sort: SortKey[]
}

export interface GroupedResultsProps {
  query: GroupedQuery
  /** The summaries asked for, in the order of each group's results. */
  aggregates: AggregateSpec[]
  /** The group buckets to render. */
  groups: QueryGroup[]
  /**
   * The active grouping dimension (mirrors the request). Used to label the
   * bucket headers: Tag/Page keys are raw block ids resolved via `pageTitles`;
   * BlockType/Priority keys are raw enum codes mapped to display labels;
   * a DateBucket's key is its first day or its month, and a date property's its
   * date; State keys are rendered verbatim. `null` should
   * not occur in grouped mode but is tolerated (keys render verbatim).
   */
  groupBy?: GroupSpec | null
  /**
   * Map of block IDs to their resolved titles. Shared across members AND used to
   * resolve Tag/Page group-key headers (the hook folds those keys into the same
   * `batchResolve`).
   */
  pageTitles: Map<string, string>
  /** Navigate to a member block's parent page. */
  onNavigate?: ((pageId: string) => void) | undefined
}

/** One bucket's raw `QueryGroup.key` as its header label. */
function headerLabel(
  key: string,
  groupedBy: GroupKey | undefined,
  pageTitles: Map<string, string>,
  today: string,
  t: TFunction,
): string {
  const keyType = groupedBy?.type
  // The blocks without a value: no value is empty, and one can be spelled `none`.
  if (key === '') return t('advancedQuery.board.noValue')
  // Tag/Page: render the resolved title, falling back to the raw id when it
  // could not be resolved (e.g. a foreign-space or deleted target).
  if (keyType === 'Tag' || keyType === 'Page') return displayPageTitle(pageTitles.get(key) ?? key)
  // BlockType keys are the raw `block_type` enum codes (`content`/`page`/`tag`)
  // — map to their human label, matching the rest of the app. Unknown
  // codes (e.g. future enum values) fall back to the raw key.
  if (keyType === 'BlockType') {
    const blockTypeLabels: Record<string, string> = {
      content: t('pageBrowser.filter.blockType.content'),
      page: t('pageBrowser.filter.blockType.page'),
      tag: t('pageBrowser.filter.blockType.tag'),
    }
    return blockTypeLabels[key] ?? key
  }
  // Priority keys are stored as bare levels (`1`/`2`/`3`); the app shows them
  // as `P1`–`P3` badges (see FormattingToolbar MetadataGroup) — match that.
  if (keyType === 'Priority') return `P${key}`
  if (groupedBy?.type === 'DateBucket') {
    if (groupedBy.unit === 'week') return formatWeekOf(key, today)
    return groupedBy.unit === 'month' ? formatMonthOf(key) : formatNearDay(key, today)
  }
  if (keyType === 'Property') return formatCompactDatetime(key)
  // State keys (`TODO`/`DOING`/`DONE`/`CANCELLED`) are the canonical display
  // tokens used throughout the app.
  return key
}

/** A group's rows: its preview, then all of them once asked for, paged as a board column is. */
function GroupMembers({
  group,
  path,
  query,
  pageTitles,
  onNavigate,
}: {
  group: QueryGroup
  path: InGroup[]
  query: GroupedQuery
  pageTitles: Map<string, string>
  onNavigate?: ((pageId: string) => void) | undefined
}): React.ReactElement {
  const { t } = useTranslation()
  const [showAll, setShowAll] = useState(false)
  const all = useAdvancedQuery({ filters: [], ...query, inGroups: path, enabled: showAll })
  const members = group.members as unknown as BlockRow[]
  const loaded = showAll && all.results.length > 0
  // The button goes with its press: the focus goes on to the first row it brought.
  const list = useRef<HTMLDivElement>(null)
  const pressed = useRef(false)
  useEffect(() => {
    if (!loaded || !pressed.current) return
    pressed.current = false
    // Unless it went elsewhere while the rows were read.
    if (document.activeElement !== document.body) return
    list.current?.querySelectorAll<HTMLElement>('[data-query-result]')[members.length]?.focus()
  }, [loaded, members.length])
  return (
    <div ref={list} className="contents">
      <QueryResultList
        results={loaded ? all.results : members}
        pageTitles={loaded ? all.pageTitles : pageTitles}
        onNavigate={onNavigate}
        className={listCardVariants()}
      />
      {all.error && (
        <p className="text-xs text-destructive" role="alert">
          {all.error}
        </p>
      )}
      {loaded ? (
        <LoadMoreButton
          hasMore={all.hasMore}
          loading={all.loadingMore}
          onLoadMore={all.handleLoadMore}
          loadedCount={all.results.length}
          totalCount={all.totalCount ?? undefined}
        />
      ) : (
        <LoadMoreButton
          hasMore={group.count > members.length}
          loading={all.loading}
          onLoadMore={() => {
            pressed.current = true
            if (showAll) all.fetchResults()
            else setShowAll(true)
          }}
          label={t('advancedQuery.group.showAll', { total: group.count })}
        />
      )}
    </div>
  )
}

function GroupSection({
  group,
  keys: [key, ...inner],
  within,
  query,
  aggregates,
  pageTitles,
  today,
  onNavigate,
}: {
  group: QueryGroup
  /** What `group` and the groups inside it are grouped by, from the outside in. */
  keys: readonly GroupKey[]
  /** The groups `group` is inside of, from the outside in. */
  within: InGroup[]
  query: GroupedQuery
  aggregates: AggregateSpec[]
  pageTitles: Map<string, string>
  today: string
  onNavigate?: ((pageId: string) => void) | undefined
}): React.ReactElement {
  const { t } = useTranslation()
  const label = headerLabel(group.key, key, pageTitles, today, t)
  const path = key ? [...within, { by: key, key: group.key }] : within
  const groups = group.groups ?? []
  const hidden = (group.groupCount ?? 0) - groups.length
  return (
    <section
      className="advanced-query-group flex flex-col gap-1.5"
      data-testid="advanced-query-group-section"
    >
      <header className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium" data-testid="advanced-query-group-key">
          <PageIcon pageId={group.key} className="me-1 align-[-1px]" />
          {label}
        </span>
        <span className="text-xs text-muted-foreground">
          {t('advancedQuery.group.countLabel', { count: group.count })}
        </span>
        {group.aggregates != null && group.aggregates.length > 0 && (
          <AggregateSummary
            results={group.aggregates}
            specs={aggregates}
            counted
            label={t('advancedQuery.aggregate.summaryLabel')}
            testId="advanced-query-group-aggregates"
          />
        )}
      </header>
      {group.members.length > 0 && (
        <GroupMembers
          group={group}
          path={path}
          query={query}
          pageTitles={pageTitles}
          onNavigate={onNavigate}
        />
      )}
      {groups.length > 0 && (
        <ul aria-label={label} className="ms-1 flex flex-col gap-3 border-s border-border ps-3">
          {groups.map((subgroup) => (
            <li key={subgroup.key}>
              <GroupSection
                group={subgroup}
                keys={inner}
                within={path}
                query={query}
                aggregates={aggregates}
                pageTitles={pageTitles}
                today={today}
                onNavigate={onNavigate}
              />
            </li>
          ))}
        </ul>
      )}
      {hidden > 0 && (
        <p className="text-xs text-muted-foreground">
          {t('advancedQuery.group.more', { count: hidden })}
        </p>
      )}
    </section>
  )
}

export function GroupedResults({
  query,
  aggregates,
  groups,
  groupBy,
  pageTitles,
  onNavigate,
}: GroupedResultsProps): React.ReactElement {
  const { t } = useTranslation()
  const today = useToday()
  const keys = groupKeys(groupBy)
  return (
    <div
      // Another grouping's groups are not these, though a key, the empty one for one, can be in both.
      key={JSON.stringify(keys)}
      className="advanced-query-groups flex flex-col gap-4"
      data-testid="advanced-query-groups"
      aria-label={t('advancedQuery.group.summaryLabel')}
    >
      {groups.map((group) => (
        // `group.key` is unique within a grouped response.
        <GroupSection
          key={group.key}
          group={group}
          keys={keys}
          within={[]}
          query={query}
          aggregates={aggregates}
          pageTitles={pageTitles}
          today={today}
          onNavigate={onNavigate}
        />
      ))}
    </div>
  )
}
