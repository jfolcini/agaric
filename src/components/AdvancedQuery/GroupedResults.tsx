/**
 * GroupedResults — renders the GROUPED-mode advanced-query response.
 *
 * Each `QueryGroup` becomes a section: a header (group key label + full bucket
 * count + per-group aggregate chips) over its previewed member rows, or over the
 * groups inside it when the query groups twice. Members are
 * a bounded preview from the engine (`QueryGroup.members`), rendered with the
 * shared `QueryResultList` so a member row looks identical to a flat result row.
 */

import type { TFunction } from 'i18next'
import type React from 'react'
import { useTranslation } from 'react-i18next'

import { AggregateSummary } from '@/components/AdvancedQuery/AggregateSummary'
import { PageIcon } from '@/components/common/PageIcon'
import { QueryResultList } from '@/components/query/QueryResultList'
import { listCardVariants } from '@/components/ui/list-item'
import { groupKeys } from '@/hooks/useAdvancedQuery'
import { useToday } from '@/hooks/useToday'
import type { BlockRow, GroupKey, GroupSpec, QueryGroup } from '@/lib/bindings'
import { displayPageTitle, formatWeekOf } from '@/lib/date-utils'

export interface GroupedResultsProps {
  /** The group buckets to render. */
  groups: QueryGroup[]
  /**
   * The active grouping dimension (mirrors the request). Used to label the
   * bucket headers: Tag/Page keys are raw block ids resolved via `pageTitles`;
   * BlockType/Priority keys are raw enum codes mapped to display labels;
   * a week's key is its Monday, named by its days; State/Property and the
   * other DateBucket keys are rendered verbatim. `null` should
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
  // The engine maps the NULL/absent bucket (via COALESCE) to the literal `"none"`.
  if (key === 'none') return t('advancedQuery.group.noneKey')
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
  if (groupedBy?.type === 'DateBucket' && groupedBy.unit === 'week') return formatWeekOf(key, today)
  // State keys (`TODO`/`DOING`/`DONE`/`CANCELLED`) are the canonical display
  // tokens used throughout the app; Property and the other DateBucket keys are likewise
  // already display strings emitted by the engine. Render verbatim.
  return key
}

function GroupSection({
  group,
  keys: [key, ...inner],
  pageTitles,
  onNavigate,
}: {
  group: QueryGroup
  /** What `group` and the groups inside it are grouped by, from the outside in. */
  keys: readonly GroupKey[]
  pageTitles: Map<string, string>
  onNavigate?: ((pageId: string) => void) | undefined
}): React.ReactElement {
  const { t } = useTranslation()
  const today = useToday()
  const label = headerLabel(group.key, key, pageTitles, today, t)
  const members = group.members as unknown as BlockRow[]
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
            label={t('advancedQuery.aggregate.summaryLabel')}
            testId="advanced-query-group-aggregates"
          />
        )}
      </header>
      {members.length > 0 && (
        <QueryResultList
          results={members}
          pageTitles={pageTitles}
          onNavigate={onNavigate}
          className={listCardVariants()}
        />
      )}
      {groups.length > 0 && (
        <ul aria-label={label} className="ms-1 flex flex-col gap-3 border-s border-border ps-3">
          {groups.map((subgroup) => (
            <li key={subgroup.key}>
              <GroupSection
                group={subgroup}
                keys={inner}
                pageTitles={pageTitles}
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
  groups,
  groupBy,
  pageTitles,
  onNavigate,
}: GroupedResultsProps): React.ReactElement {
  const { t } = useTranslation()
  const keys = groupKeys(groupBy)
  return (
    <div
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
          pageTitles={pageTitles}
          onNavigate={onNavigate}
        />
      ))}
    </div>
  )
}
