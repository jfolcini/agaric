/**
 * LinkedReferences -- the page's Incoming links: the blocks that link to it,
 * grouped by source page.
 *
 * Renders at the bottom of PageEditor, first of its references. Groups
 * backlinks by the page they originate from, with collapsible headers for both
 * the section and individual groups. Uses cursor-based pagination with a
 * `t('references.loadMore')` button.
 */

import type React from 'react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { BacklinkFilterBuilder } from '@/components/BacklinkFilterBuilder'
import { BacklinkGroupRenderer } from '@/components/backlinks/BacklinkGroupRenderer'
import { CollapsiblePanelHeader } from '@/components/common/CollapsiblePanelHeader'
import { ListViewState } from '@/components/common/ListViewState'
import { LoadMoreButton } from '@/components/common/LoadMoreButton'
import { SourcePageFilter } from '@/components/filters/SourcePageFilter'
import { LoadingSkeleton } from '@/components/rendering/LoadingSkeleton'
import { SectionCount } from '@/components/ui/section-count'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useBacklinkGroups } from '@/hooks/useBacklinkGroups'
import { useBacklinkResolution } from '@/hooks/useBacklinkResolution'
import { useBlockNavigation } from '@/hooks/useBlockNavigation'
import { useBlockPropertyEvents } from '@/hooks/useBlockPropertyEvents'
import { useFocusedRowEffect } from '@/hooks/useFocusedRowEffect'
import { useListKeyboardNavigation } from '@/hooks/useListKeyboardNavigation'
import { usePropertyKeysCache } from '@/hooks/usePropertyKeysCache'
import type { BacklinkFilter, BacklinkSort, LinkKind } from '@/lib/bindings'
import type { NavigateToPageFn } from '@/lib/block-events'
import { notify } from '@/lib/notify'
import { cn } from '@/lib/utils'
import { useSpaceStore } from '@/stores/space'

const BACKLINK_FOCUS_CLASSES = ['list-cursor'] as const

/** Stable, unique DOM id for a linked-reference row (aria-activedescendant target). */
function linkedRowDomId(blockId: string): string {
  return `linked-ref-row-${blockId}`
}

export interface LinkedReferencesProps {
  /**
   * The block backlinks point AT: the page id at the page root, or the zoomed
   * block's id while a block is zoomed (#4551). `list_backlinks_grouped` takes
   * any block id, so the panel needs no second query path.
   */
  targetId: string
  onNavigateToPage?: NavigateToPageFn | undefined
}

/**
 * A reference section's controls (the kind toggle, the filter row) start under
 * its header's title, past the chevron (`CollapsiblePanelHeader`), and end where
 * its groups' counts do. A touch screen spaces the rows a 44 px target apart.
 */
export const REFERENCE_CONTROLS_CLASS = 'mt-1 pl-6 pr-3 coarse:mt-2'

/**
 * A reference section's groups, inset so each group's chevron sits under the
 * section header's title (`GROUP_HEADER_CLASS` pads the chevron by `px-3`).
 */
export const REFERENCE_CONTENT_CLASS = 'mt-1 space-y-2 pl-3'

/** The ToggleGroup value standing in for "every kind" (`null`). */
const ALL_KINDS = 'all'

/** The three states of the link-kind segmented control, in render order. */
const KIND_OPTIONS: ReadonlyArray<{ value: LinkKind | null; labelKey: string }> = [
  { value: null, labelKey: 'references.kindAll' },
  { value: 'page_link', labelKey: 'references.kindPageLinks' },
  { value: 'block_ref', labelKey: 'references.kindBlockRefs' },
]

/** The All / Page links / Block refs segmented control; the Outgoing links section's too. */
export function KindToggle({
  kind,
  onKindChange,
}: {
  kind: LinkKind | null
  onKindChange: (kind: LinkKind | null) => void
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <ToggleGroup
      type="single"
      // As tall as the Add filter, sort and source-page controls around it.
      size="sm"
      aria-label={t('references.kindFilterLabel')}
      className="linked-references-kind-filter"
      value={kind ?? ALL_KINDS}
      onValueChange={(next) => {
        // Pressing the checked segment again reports '', which matches none.
        const option = KIND_OPTIONS.find((o) => (o.value ?? ALL_KINDS) === next)
        if (option) onKindChange(option.value)
      }}
    >
      {KIND_OPTIONS.map((opt) => (
        <ToggleGroupItem key={opt.labelKey} value={opt.value ?? ALL_KINDS}>
          {t(opt.labelKey)}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}

export function LinkedReferences({
  targetId,
  onNavigateToPage,
}: LinkedReferencesProps): React.ReactElement | null {
  const { t } = useTranslation()
  const { invalidationKey } = useBlockPropertyEvents()
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId)
  const [expanded, setExpanded] = useState(true)
  const [groupExpanded, setGroupExpanded] = useState<Record<string, boolean>>({})
  const [filters, setFilters] = useState<BacklinkFilter[]>([])
  const [sort, setSort] = useState<BacklinkSort | null>(null)
  const [sourcePageIncluded, setSourcePageIncluded] = useState<string[]>([])
  const [sourcePageExcluded, setSourcePageExcluded] = useState<string[]>([])
  const [kind, setKind] = useState<LinkKind | null>(null)
  // The keys only feed the filter builder's add-filter row and sort menu, so they
  // load on the first touch of the builder instead of at every page open.
  const [filterBuilderTouched, setFilterBuilderTouched] = useState(false)
  const propertyKeys = usePropertyKeysCache(currentSpaceId, filterBuilderTouched)

  // Page-scoped filter/sort/source-page, reset by a render-phase adjust rather
  // than an effect (#4407). Comparing the PREVIOUS pageId forgets; storing the
  // current one would remember, and A → B → A would bring A's filters back.
  const [filtersForPage, setFiltersForPage] = useState(targetId)
  if (filtersForPage !== targetId) {
    setFiltersForPage(targetId)
    setFilters([])
    setSort(null)
    setSourcePageIncluded([])
    setSourcePageExcluded([])
    setKind(null)
  }

  // #2597 — the hand-rolled `fetchGroups` cursor state machine is now a
  // TanStack `useInfiniteQuery` (see `useBacklinkGroups`). TanStack owns the
  // page list, cursor, loading and error state; `invalidationKey` drives an
  // invalidate, not a re-key (F-39, #4962).
  const {
    groups,
    totalCount,
    filteredCount,
    loading,
    hasMore,
    isFetchingMore,
    loadMore,
    isError,
    refetch,
  } = useBacklinkGroups({
    targetId,
    filters,
    sort,
    sourcePageIncluded,
    sourcePageExcluded,
    spaceId: currentSpaceId,
    invalidationKey,
    kind,
  })

  // The open panel shows a failed read in its alert; the shut one has only its
  // neutral name, so it toasts, as the unlinked panel does. The `{ id }`
  // coalesces repeats.
  useEffect(() => {
    if (isError && !expanded) {
      notify.error(t('references.loadFailed'), { id: 'linked-refs-load-failed' })
    }
  }, [isError, expanded, t])

  // Resolve [[ULID]] and #[ULID] tokens in block content
  const { resolveBlockTitle, resolveBlockStatus, resolveTagName, clearCache } =
    useBacklinkResolution(groups)

  // Expand-state seeding parity. The old first-page branch REPLACED
  // `groupExpanded` with `page_id => groups.length <= 5 || i < 3` (first 3 groups
  // expanded, or ALL if ≤5); the append branch defaulted only newly-appearing
  // `page_id`s to expanded without clobbering existing (user) toggles. A ref
  // tracks the current query's identity: when it changes, the next non-empty
  // `groups` is a fresh first page and re-seeds; growth within the same query is
  // an append. `invalidationKey` is deliberately absent (#4962): a property write
  // refetches the SAME query, so what comes back is the user's expanded groups,
  // not a fresh first page.
  const queryIdentity = useMemo(
    () =>
      JSON.stringify([
        currentSpaceId,
        targetId,
        filters,
        sort,
        sourcePageIncluded,
        sourcePageExcluded,
        kind,
      ]),
    [currentSpaceId, targetId, filters, sort, sourcePageIncluded, sourcePageExcluded, kind],
  )
  const seededIdentityRef = useRef<string | null>(null)
  // useLayoutEffect (not useEffect) so the seed is applied after the DOM commit
  // but BEFORE the browser paints — the pre-migration component set `groups` and
  // `groupExpanded` in one synchronous `setState` batch, so groups never painted
  // in their unseeded (collapsed) state. Running post-paint would flash
  // collapsed→expanded on first load; useLayoutEffect keeps that atomic.
  useLayoutEffect(() => {
    if (groups.length === 0) return
    if (seededIdentityRef.current !== queryIdentity) {
      // Fresh first page: replace expand state with the ≤5 || i<3 rule.
      const expandState: Record<string, boolean> = {}
      for (let i = 0; i < groups.length; i++) {
        expandState[groups[i]?.page_id as string] = groups.length <= 5 || i < 3
      }
      setGroupExpanded(expandState)
      seededIdentityRef.current = queryIdentity
    } else {
      // Load-more append: default newly-appearing groups to expanded, never
      // overwriting an already-present `page_id` (preserves user toggles).
      setGroupExpanded((prev) => {
        let changed = false
        const next = { ...prev }
        for (const g of groups) {
          if (!(g.page_id in next)) {
            next[g.page_id] = true
            changed = true
          }
        }
        return changed ? next : prev
      })
    }
  }, [groups, queryIdentity])

  // Clear the resolution cache on every fetch-identity change so stale resolved
  // `[[ULID]]`/`#[ULID]` titles don't leak across pages, and on every property
  // change, which can flip a resolved target's TODO status inside the 5-minute
  // resolution TTL. `invalidationKey` stays a dep HERE after leaving
  // `queryIdentity` (#4962): re-resolving titles is cheap, re-seeding the
  // expanded groups is not. `clearCache` is stable (useCallback []).
  useEffect(() => {
    clearCache()
  }, [queryIdentity, invalidationKey, clearCache])

  const toggleExpanded = useCallback(() => {
    setExpanded((prev) => !prev)
  }, [])

  const toggleGroup = useCallback((groupPageId: string) => {
    setGroupExpanded((prev) => ({
      ...prev,
      [groupPageId]: !prev[groupPageId],
    }))
  }, [])

  const pageTitles = useMemo(() => {
    const map = new Map<string, string>()
    for (const g of groups) {
      if (g.page_title) map.set(g.page_id, g.page_title)
    }
    return map
  }, [groups])

  const { handleBlockClick, handleBlockKeyDown } = useBlockNavigation({
    onNavigateToPage,
    pageTitles,
  })

  // Flatten visible blocks for keyboard navigation
  const flatVisibleBlocks = useMemo(() => {
    const flat: { id: string; pageId: string }[] = []
    for (const g of groups) {
      if (groupExpanded[g.page_id]) {
        for (const b of g.blocks) {
          flat.push({ id: b.id, pageId: g.page_id })
        }
      }
    }
    return flat
  }, [groups, groupExpanded])

  const listRef = useRef<HTMLDivElement>(null)
  const {
    focusedIndex,
    setFocusedIndex,
    handleKeyDown: handleListKeyDown,
  } = useListKeyboardNavigation({
    itemCount: flatVisibleBlocks.length,
    // Keys also bubble up from the group-header buttons and rows inside.
    listRef,
    onSelect: (idx) => {
      const entry = flatVisibleBlocks[idx]
      if (!entry) return
      const group = groups.find((g) => g.page_id === entry.pageId)
      const block = group?.blocks.find((b) => b.id === entry.id)
      if (block) handleBlockClick(block)
    },
  })

  const focusedBlockId = flatVisibleBlocks[focusedIndex]?.id ?? null

  useFocusedRowEffect({
    containerRef: listRef,
    focusedRowId: focusedBlockId,
    rowAttr: 'data-backlink-item',
    focusClasses: BACKLINK_FOCUS_CLASSES,
    setFocusedIndex,
    resetDeps: [groups, groupExpanded, setFocusedIndex],
  })

  const handleContainerKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (handleListKeyDown(e)) e.preventDefault()
    },
    [handleListKeyDown],
  )

  // Derive sourcePages from groups for SourcePageFilter.
  // Memoized on [groups] (matching pageTitles above) so its identity is stable
  // across focus-driven re-renders (focusedIndex is state; useFocusedRowEffect
  // fires on keyboard navigation) -- avoids rebuilding this array each focus move.
  const sourcePages = useMemo(
    () =>
      groups.map((g) => ({
        pageId: g.page_id,
        pageTitle: g.page_title,
        blockCount: g.blocks.length,
      })),
    [groups],
  )

  // #4968 — while a read is pending or failed `totalCount` is 0, and a count of
  // 0 over the skeleton or the retry card is the "nothing links here" claim
  // neither is making yet.
  const headerLabel =
    (isError || loading) && groups.length === 0 ? (
      t('references.incomingLinks')
    ) : (
      <span>
        <SectionCount label={t('references.incomingLinks')} count={totalCount} />
      </span>
    )

  // Hidden until the first read for this target lands: before it the panel
  // cannot know whether anything links here, and a header shown only to vanish
  // flashes under the page. A later read keeps it (a filter re-keys the query).
  const [settledFor, setSettledFor] = useState<string | null>(null)
  if (!loading && settledFor !== targetId) setSettledFor(targetId)

  // Render nothing when there are no backlinks (and not loading): an empty
  // "no backlinks yet" panel is clutter at the bottom of every page. This
  // Intentionally overrides the older empty-state mandate for this
  // panel (user decision, live UX review). When filters are active, keep the
  // full panel visible so the user can clear/adjust filters — otherwise the
  // filter controls vanish. A load after the first keeps the panel so nothing
  // flashes mid-fetch, and `isError` keeps the panel so a failed read shows the
  // retry card instead of reading as "nothing links here" (#4962).
  const hasActiveFilters =
    filters.length > 0 ||
    sourcePageIncluded.length > 0 ||
    sourcePageExcluded.length > 0 ||
    kind !== null
  if (settledFor !== targetId) return null
  if (!loading && !isError && totalCount === 0 && groups.length === 0 && !hasActiveFilters) {
    return null
  }

  return (
    <section
      className="linked-references"
      data-testid="linked-references"
      aria-label={t('references.incomingLinks')}
    >
      {/* Main header -- always visible, outside ListViewState */}
      <CollapsiblePanelHeader
        isCollapsed={!expanded}
        onToggle={toggleExpanded}
        className="linked-references-header"
      >
        {headerLabel}
      </CollapsiblePanelHeader>

      {/* The kind toggle sits OUTSIDE `ListViewState`, beside the header: that
          machine swaps its children for a skeleton on every key change and for
          `empty` when a kind matches nothing, either of which would unmount the
          segment just checked — dropping keyboard focus to <body>, and leaving
          no way back to "All" from an empty result. */}
      {expanded && (
        <div className={REFERENCE_CONTROLS_CLASS}>
          <KindToggle kind={kind} onKindChange={setKind} />
        </div>
      )}

      {/* Outside `ListViewState` for the kind toggle's reason: a sort or filter
          change re-keys the query, and the skeleton would unmount the control
          just used and drop focus. */}
      {expanded && (
        <div
          className={cn('linked-references-advanced-filters', REFERENCE_CONTROLS_CLASS)}
          onFocusCapture={() => setFilterBuilderTouched(true)}
          // Safari does not focus a button on click, so focus alone misses a mouse press.
          onPointerDownCapture={() => setFilterBuilderTouched(true)}
        >
          <BacklinkFilterBuilder
            filters={filters}
            sort={sort}
            onFiltersChange={setFilters}
            onSortChange={setSort}
            totalCount={totalCount}
            filteredCount={filteredCount}
            propertyKeys={propertyKeys}
            loadSortProperties={filterBuilderTouched}
            tagResolver={resolveTagName}
            afterAddFilter={
              (totalCount > 0 || hasActiveFilters) && (
                <SourcePageFilter
                  sourcePages={sourcePages}
                  included={sourcePageIncluded}
                  excluded={sourcePageExcluded}
                  onChange={(inc, exc) => {
                    setSourcePageIncluded(inc)
                    setSourcePageExcluded(exc)
                  }}
                />
              )
            }
          />
        </div>
      )}

      {expanded && (
        <ListViewState
          loading={loading}
          items={groups}
          skeleton={
            <LoadingSkeleton
              count={3}
              height="h-12"
              className="linked-references-loading"
              aria-busy="true"
              // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- role is a prop forwarded to the <LoadingSkeleton> component, not a DOM element; no native tag applies here
              role="status"
            />
          }
          empty={null}
          error={isError && t('references.loadFailed')}
          onRetry={refetch}
        >
          {() => (
            <div className={cn('linked-references-content', REFERENCE_CONTENT_CLASS)}>
              {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- focusable group implements roving keyboard navigation over reference rows; keydown delegation belongs on the container */}
              <div
                ref={listRef}
                // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- the focusable roving-focus container of the reference rows, a composite widget rather than a group of form controls, so <fieldset> does not fit
                role="group"
                // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- keyboard nav requires focusable container
                tabIndex={0}
                onKeyDown={handleContainerKeyDown}
                aria-label={t('linkedRefs.listLabel')}
                // #2263 — expose the roving keyboard position to AT. The
                // grouped, collapsible structure (interleaved group-header
                // buttons) rules out the listbox/option model, so we use the
                // APG composite alternative: aria-activedescendant on the
                // focusable container + aria-current on the active row.
                aria-activedescendant={focusedBlockId ? linkedRowDomId(focusedBlockId) : undefined}
                className="linked-references-list focus-ring-visible"
              >
                <BacklinkGroupRenderer
                  groups={groups}
                  expandedGroups={groupExpanded}
                  onToggleGroup={toggleGroup}
                  handleBlockClick={handleBlockClick}
                  handleBlockKeyDown={handleBlockKeyDown}
                  resolveBlockTitle={resolveBlockTitle}
                  resolveBlockStatus={resolveBlockStatus}
                  resolveTagName={resolveTagName}
                  focusedBlockId={focusedBlockId}
                  rowDomId={linkedRowDomId}
                  anchorRefId={targetId}
                />
              </div>

              <LoadMoreButton
                hasMore={hasMore}
                loading={isFetchingMore}
                onLoadMore={loadMore}
                className="linked-references-load-more"
                label={t('references.loadMore')}
                loadingLabel={t('references.loading')}
                ariaLabel={t('references.loadMoreLabel')}
                ariaLoadingLabel={t('references.loadingMore')}
                loadedCount={groups.reduce((sum, g) => sum + g.blocks.length, 0)}
                totalCount={totalCount}
              />
            </div>
          )}
        </ListViewState>
      )}
    </section>
  )
}
