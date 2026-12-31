/**
 * SearchResultGroups — page-grouped result list for SearchPanel.
 *
 * Wraps `CollapsibleGroupList` (reused unchanged for the row/header
 * markup) with the search-specific a11y model:
 *
 *  - The outer container carries `role="region"` and
 *    `aria-label={t('search.resultsRegionLabel')}` so screen readers
 *    announce the area entry.
 *  - Each group's row list is a `role="listbox"` with its own
 *    `aria-activedescendant`. We deliberately render per-group listboxes
 * Rather than a single tree (a11y rationale): trees
 *    require `aria-posinset` / `aria-setsize` / typeahead accounting,
 *    whereas per-group listboxes preserve the existing
 *    `useListKeyboardNavigation` roving model.
 *  - The block row component (`SearchResultBlockRow`) renders the
 *    `role="option"` `<li>` and the `<mark>`-highlighted snippet.
 *
 * Keyboard nav across groups: the parent (`SearchPanel`) drives a single
 * `focusedIndex` over the flattened result array, then this component
 * maps `focusedIndex` → `{ groupIdx, rowIdx }` to highlight the right
 * row and surface the right `aria-activedescendant` per group. Arrow
 * keys forwarded to each group's listbox call back into the parent's
 * `onKeyDown` so navigation stays continuous across collapsed/expanded
 * groups (collapsed groups contribute zero rows to the flat index).
 *
 * The component is intentionally read-only with regard to expand/collapse
 * state — the parent owns `expandedGroups` so it can reset on query
 * change and persist across re-renders.
 */

import type React from 'react'
import { useTranslation } from 'react-i18next'

import { CollapsibleGroupList } from '@/components/common/CollapsibleGroupList'
import { ReplacePreviewRow } from '@/components/search/ReplacePreviewRow'
import { ResultCountSummary } from '@/components/search/ResultCountSummary'
import { SearchResultBlockRow } from '@/components/search/SearchResultBlockRow'
import { VirtualizedResultListbox } from '@/components/search/VirtualizedResultListbox'
import type { ReplacePreview } from '@/components/SearchPanel/useSearchReplace'
import { Checkbox } from '@/components/ui/checkbox'
import { listCardVariants, listHeaderVariants } from '@/components/ui/list-item'
import type { SearchBlockRow } from '@/lib/bindings'
import { cn } from '@/lib/utils'

/** A page-bucketed group of matching block rows. */
export interface SearchResultGroup {
  /** Empty for the tags, which are on no page. */
  page_id: string
  page_title: string | null
  /**
   * True when the page itself matched (e.g. title-only hit) and at
   * least one of `blocks` represents that page.
   */
  has_page_name_match: boolean
  blocks: SearchBlockRow[]
}

/** A page found by its name alone is its one row, which would only repeat the header. */
function hasNoHeader(group: SearchResultGroup): boolean {
  return group.has_page_name_match && group.blocks.length === 1
}

/** Whether the rows of `group` show: one without a header cannot be folded. */
export function showsRows(
  group: SearchResultGroup,
  expandedGroups: Readonly<Record<string, boolean>>,
): boolean {
  return hasNoHeader(group) || (expandedGroups[group.page_id] ?? true)
}

export interface SearchResultGroupsProps {
  groups: SearchResultGroup[]
  hasMore: boolean
  /** Flat block list in render order — used to resolve `focusedIndex`. */
  flatRows: SearchBlockRow[]
  /** Index into `flatRows` of the currently roving-focused row. */
  focusedIndex: number
  expandedGroups: Record<string, boolean>
  onToggleGroup: (pageId: string) => void
  onResultClick: (block: SearchBlockRow) => void
  loadingResultId: string | null
  /** Forwarded from `useListKeyboardNavigation.handleKeyDown`. */
  onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => boolean
  /** The replace preview (#6608): rows show their change and are ticked, not opened. */
  replacePreview?: ReplacePreview | undefined
}

export function SearchResultGroups({
  groups,
  hasMore,
  flatRows,
  focusedIndex,
  expandedGroups,
  onToggleGroup,
  onResultClick,
  loadingResultId,
  onKeyDown,
  replacePreview,
}: SearchResultGroupsProps): React.ReactElement | null {
  const { t } = useTranslation()
  if (groups.length === 0) return null

  const focusedRow = flatRows[focusedIndex]
  const focusedGroupId = focusedRow && groupKeyOf(focusedRow)
  // Every loaded row, collapsed groups included: `flatRows` drops collapsed rows.
  const totalMatches = groups.reduce((n, g) => n + g.blocks.length, 0)
  // The tags' group is no page.
  const pageCount = groups.filter((g) => g.page_id !== '').length

  // Resolve, per group, the id of the row that should drive
  // `aria-activedescendant`. Only the group containing the currently-
  // focused row sets a non-undefined value — the others stay quiet so
  // screen readers don't announce stale active descendants.
  function activeDescendantFor(group: SearchResultGroup): string | undefined {
    if (!focusedRow) return undefined
    if (group.page_id !== focusedGroupId) return undefined
    return `search-result-${focusedRow.id}`
  }

  // Index of the focused row WITHIN a group's own `blocks` array, or `-1`
  // When the focused row is not in this group. the
  // virtualizer needs this to `scrollToIndex` the active row so it is
  // mounted and `aria-activedescendant` resolves to a real DOM node.
  function activeRowIndexFor(group: SearchResultGroup): number {
    if (!focusedRow) return -1
    if (group.page_id !== focusedGroupId) return -1
    return group.blocks.findIndex((b) => b.id === focusedRow.id)
  }

  // Roving `tabIndex`. Exactly one group must be in the tab order so
  // the results region is reachable with Tab. Normally that is the group
  // owning the focused row. But immediately after a collapse `focusedRow`
  // can be `undefined` (the focused flat index now points past the shrunk
  // list); without a fallback NO group would be tabbable and the whole
  // region would drop out of the tab order. Fall back to the first EXPANDED
  // group (collapsed groups render no listbox, so they cannot host tabIndex).
  const firstExpandedGroupId = groups.find(
    (g) => showsRows(g, expandedGroups) && g.blocks.length > 0,
  )?.page_id
  function tabIndexFor(group: SearchResultGroup): 0 | -1 {
    if (focusedRow) return group.page_id === focusedGroupId ? 0 : -1
    return group.page_id === firstExpandedGroupId ? 0 : -1
  }

  return (
    <section
      aria-label={t('search.resultsRegionLabel')}
      data-testid="search-result-region"
      className="search-result-region space-y-2"
    >
      <ResultCountSummary matchCount={totalMatches} pageCount={pageCount} hasMore={hasMore} />
      <CollapsibleGroupList<SearchResultGroup>
        groups={groups}
        expandedGroups={expandedGroups}
        onToggleGroup={onToggleGroup}
        untitledLabel={t('common.untitled') as string}
        defaultExpanded
        groupClassName={listCardVariants({ className: 'search-result-group' })}
        // The page title is the group's name, not a section label: it keeps
        // the foreground colour and the row text size inside the header row.
        headerClassName={cn(
          listHeaderVariants(),
          'w-full text-sm text-foreground hover:bg-accent/50 transition-colors',
        )}
        withoutHeader={hasNoHeader}
        formatCount={(g) => {
          if (g.blocks.length === 1) return t('search.matchCountInGroupSingular') as string
          return t('search.matchCountInGroupPlural', { count: g.blocks.length }) as string
        }}
        // `renderBlock` is unused once `renderGroupList` is supplied (the
        // override owns the `<ul>` + rows), but the prop is required by
        // CollapsibleGroupList's type, so provide the same row markup the
        // virtualized path uses for the (unreachable) default branch.
        renderBlock={(block) => (
          <SearchResultBlockRow
            key={block.id}
            row={block}
            id={`search-result-${block.id}`}
            isFocused={!!focusedRow && focusedRow.id === block.id}
            onClick={() => onResultClick(block)}
            loading={loadingResultId === block.id}
          />
        )}
        // Replace the eager per-group `<ul>` with a
        // virtualized listbox so a group with up to the 5000-item cap of
        // rows mounts only its visible window. The roving a11y model is
        // preserved unchanged: per-group `role="listbox"`, per-group
        // `aria-activedescendant`, and the focused row scrolled into view.
        {...(replacePreview
          ? {
              renderHeaderExtra: (group: SearchResultGroup, title: string) => {
                const ticked = group.blocks.filter((b) => replacePreview.isTicked(b.id)).length
                return (
                  <Checkbox
                    checked={
                      ticked === group.blocks.length ? true : ticked === 0 ? false : 'indeterminate'
                    }
                    onCheckedChange={(checked) =>
                      replacePreview.onSetTicked(
                        group.blocks.map((b) => b.id),
                        checked === true,
                      )
                    }
                    aria-label={t('search.replace.tickPage', { pageTitle: title })}
                    data-testid={`search-replace-page-${group.page_id}`}
                  />
                )
              },
            }
          : {})}
        renderGroupList={(group, title) => (
          <VirtualizedResultListbox
            multiselectable={replacePreview !== undefined}
            blocks={group.blocks}
            activeRowId={activeDescendantFor(group)}
            activeRowIndex={activeRowIndexFor(group)}
            ariaLabel={t('palette.groupMatchesLabel', { pageTitle: title })}
            tabIndex={tabIndexFor(group)}
            dataTestId={`search-result-group-${group.page_id}`}
            onKeyDown={(e) => {
              if (onKeyDown(e)) e.preventDefault()
            }}
            renderRow={(block, style, measureRef, index) =>
              replacePreview ? (
                <ReplacePreviewRow
                  key={block.id}
                  blockId={block.id}
                  id={`search-result-${block.id}`}
                  matches={replacePreview.matchesOf(block)}
                  replacement={replacePreview.replacement}
                  ticked={replacePreview.isTicked(block.id)}
                  isFocused={!!focusedRow && focusedRow.id === block.id}
                  onToggle={() => replacePreview.onToggleRow(block.id)}
                  style={style}
                  measureRef={measureRef}
                  dataIndex={index}
                />
              ) : (
                <SearchResultBlockRow
                  key={block.id}
                  row={block}
                  id={`search-result-${block.id}`}
                  isFocused={!!focusedRow && focusedRow.id === block.id}
                  onClick={() => onResultClick(block)}
                  page={
                    block.block_type === 'tag'
                      ? { id: block.id, title: block.content ?? title }
                      : { id: group.page_id, title }
                  }
                  loading={loadingResultId === block.id}
                  style={style}
                  measureRef={measureRef}
                  dataIndex={index}
                />
              )
            }
          />
        )}
      />
    </section>
  )
}

/** The `page_id` of the group `row` is in. */
function groupKeyOf(row: SearchBlockRow): string {
  if (row.block_type === 'tag') return ''
  return row.block_type === 'page' ? row.id : (row.page_id ?? row.id)
}

/**
 * Group a flat search result list by `page_id`, preserving the original
 * relevance ordering at both the group and the row level (the first
 * appearance of a page seeds the group, subsequent rows in that page
 * append to the same group). Rows with `page_id == null` (root blocks,
 * page-on-page hits without a parent) are bucketed under the block's own
 * id so they each render as their own group; the `page_title` for those
 * groups falls back to the block's own content.
 * Tags share one group, titled `tagsTitle`.
 *
 * Pure — exported for the integration tests to assert grouping
 * semantics in isolation.
 */
export function groupResultsByPage(
  rows: SearchBlockRow[],
  pageTitles: Map<string, string>,
  tagsTitle: string,
): SearchResultGroup[] {
  const seen = new Map<string, SearchResultGroup>()
  const order: string[] = []
  for (const row of rows) {
    // Pages (block_type === 'page') match on their own title — they
    // seed a group keyed by the block's own id, titled by the block's
    // content (the page name). Other rows bucket under their owning
    // page (`page_id`); rows with no page_id (defensive — shouldn't
    // appear in normal use) get a single-row bucket under their id,
    // titled `null` so the renderer falls back to the `untitledLabel`.
    const isPageRow = row.block_type === 'page'
    const groupKey = groupKeyOf(row)
    let group = seen.get(groupKey)
    if (!group) {
      let title: string | null
      if (isPageRow) {
        title = row.content ?? null
      } else if (row.block_type === 'tag') {
        title = tagsTitle
      } else if (row.page_id) {
        title = pageTitles.get(row.page_id) ?? null
      } else {
        // Avoid surfacing the same text twice (as group header and as
        // row body) for orphan rows: keep the title null so the
        // renderer uses `untitledLabel`.
        title = null
      }
      group = {
        page_id: groupKey,
        page_title: title,
        has_page_name_match: isPageRow,
        blocks: [],
      }
      seen.set(groupKey, group)
      order.push(groupKey)
    } else if (isPageRow) {
      group.has_page_name_match = true
      // The page row carries the page name in-band as its content. When a
      // content row for this page was seen first, the group was seeded with
      // `pageTitles.get(P) ?? null`, which is null until the async title map
      // resolves. Adopt the in-band name now so the group header shows the real
      // title instead of falling back to the untitled label.
      if (group.page_title == null) group.page_title = row.content ?? null
    }
    group.blocks.push(row)
  }
  // `order` mirrors `seen.keys()` insertion order, so every key
  // resolves; the `?? null` keeps oxlint happy without `!` non-null.
  const out: SearchResultGroup[] = []
  for (const k of order) {
    const g = seen.get(k)
    if (g) out.push(g)
  }
  return out
}
