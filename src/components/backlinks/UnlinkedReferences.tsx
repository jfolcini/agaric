/**
 * UnlinkedReferences — the page's Incoming mentions: blocks that mention the
 * page title text without a [[link]], grouped by source page.
 *
 * Collapsed by default. Each block result has a `t('unlinkedRefs.linkIt')` button that
 * converts the first plain-text mention into a link that reads as the mention did.
 */

import type { InfiniteData } from '@tanstack/react-query'
import { Link2 } from 'lucide-react'
import type React from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { BacklinkFilterBuilder } from '@/components/BacklinkFilterBuilder'
import {
  REFERENCE_CONTENT_CLASS,
  REFERENCE_CONTROLS_CLASS,
} from '@/components/backlinks/LinkedReferences'
import {
  CollapsibleGroupList,
  GROUP_HEADER_CLASS,
  GROUP_LIST_CLASS,
} from '@/components/common/CollapsibleGroupList'
import { CollapsiblePanelHeader } from '@/components/common/CollapsiblePanelHeader'
import { EmptyState } from '@/components/common/EmptyState'
import { ListViewState } from '@/components/common/ListViewState'
import { LoadMoreButton } from '@/components/common/LoadMoreButton'
import { renderRichContent } from '@/components/RichContentRenderer'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { SectionCount } from '@/components/ui/section-count'
import { Spinner } from '@/components/ui/spinner'
import { blockLinkToken, storableLinkLabel } from '@/editor/markdown-common'
import { offerUndo, recordOffPage, takeBack } from '@/hooks/undo-message'
import { useBacklinkResolution } from '@/hooks/useBacklinkResolution'
import { useBlockNavigation } from '@/hooks/useBlockNavigation'
import { useEnteredViewport } from '@/hooks/useEnteredViewport'
import { useFocusedRowEffect } from '@/hooks/useFocusedRowEffect'
import { useListKeyboardNavigation } from '@/hooks/useListKeyboardNavigation'
import { useReferenceControls } from '@/hooks/useReferenceControls'
import { shownText } from '@/hooks/useUndoShortcuts'
import { useUnlinkedReferences } from '@/hooks/useUnlinkedReferences'
import { unwrap } from '@/lib/app-error'
import type {
  BacklinkFilter,
  BacklinkGroup,
  BacklinkSort,
  GroupedBacklinkResponse,
} from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import type { NavigateToPageFn } from '@/lib/block-events'
import { resolveStoreTitle } from '@/lib/block-title'
import { editBlock } from '@/lib/edit-block'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { queryClient } from '@/lib/query-client'
import { cn } from '@/lib/utils'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { holdUndo } from '@/stores/undo-holds'

/** Stable, unique DOM id for an unlinked-reference row (aria-activedescendant target). */
function unlinkedRowDomId(blockId: string): string {
  return `unlinked-ref-row-${blockId}`
}

export interface UnlinkedReferencesProps {
  pageId: string
  pageTitle: string
  onNavigateToPage?: NavigateToPageFn | undefined
}

/** Escape special regex characters so a literal string can be used in `new RegExp`. */
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * `s` with the accents taken off its composed ASCII letters, as the search
 * index reads them. Every character keeps its length, so a match's place holds
 * in `s` too; a combining mark of its own stays.
 */
function plainLetters(s: string): string {
  return s.replace(/[\u00C0-\u1EFF]/g, (c) => {
    const base = c.normalize('NFD').charAt(0)
    return /[a-z]/i.test(base) ? base : c
  })
}

/** `term` as a pattern for {@link plainLetters} text, accents ignored. */
function termPattern(term: string): string {
  const plain = plainLetters(term).replace(/([a-z])[\u0300-\u036F]+/gi, '$1')
  return escapeRegExp(plain).replace(/[a-z]/gi, '$&[\\u0300-\\u036F]*')
}

/**
 * Build a case-insensitive, Unicode-aware "whole word/run" matcher for `term`.
 *
 * The unanchored `new RegExp(escapeRegExp(term), 'i')` this replaces
 * matched ANY substring occurrence, so a page titled `Note` corrupted
 * `Notebook shopping list` into `[[pageId]]book shopping list`. The
 * lookarounds require a non-letter/non-digit/non-underscore/non-combining-mark
 * (or string boundary) on each side, so `term` must stand alone —
 * punctuation-adjacent matches (`Note.`, `(Note)`, `Note's`) still work since
 * `.`, `(`, `)`, `'` are not in `\p{L}\p{N}\p{M}_`.
 *
 * `\p{M}` (combining marks) is included in the boundary class alongside
 * `\p{L}\p{N}_`, or a term could end between a letter and the mark on it and
 * splice mid-grapheme.
 *
 * Deliberate consequence: script-based word boundaries do not exist for
 * CJK, so a CJK title that is a substring of a longer CJK run will no
 * longer match here — the caller falls through to the existing
 * `unlinkedRefs.linkFailed` toast instead of splicing. That is correct: a
 * visible no-op beats silent corruption.
 */
function buildBoundaryRegex(term: string): RegExp {
  return new RegExp(
    `(?<![\\p{L}\\p{N}\\p{M}_])${termPattern(term)}(?![\\p{L}\\p{N}\\p{M}_])`,
    'giu',
  )
}

/**
 * A stored `[[ULID]]` or `[[ULID|label]]` token, or a table cell's
 * `[[ULID\|label]]`.
 */
const STORED_LINK_RE = /\[\[[0-9A-Z]{26}(?:\\?\|[^\]\n]*)?\]\]/g

/** A table row starts with `|`, after a quote's marks or a list item's indent. */
const TABLE_ROW_START_RE = /^[\s>]*\|/

interface Mention {
  words: string
  index: number
}

/** `s` to compare by its letters and their accents. */
function spelling(s: string): string {
  return s.normalize('NFC').toLowerCase()
}

/**
 * The first whole-word mention of `term` in `content` that is not inside a
 * stored link, one with the term's own accents before any other (*papa* and
 * *papá* are two words): a title inside another link's label is FTS text, so
 * the block surfaces here, but splicing `[[id]]` into that label breaks the
 * token.
 */
function firstMentionOutsideLinks(content: string, term: string): Mention | null {
  const outsideLinks = content.replace(STORED_LINK_RE, (link) => ' '.repeat(link.length))
  const mentions = [...plainLetters(outsideLinks).matchAll(buildBoundaryRegex(term))].map((m) => ({
    words: content.slice(m.index, m.index + m[0].length),
    index: m.index,
  }))
  return mentions.find((m) => spelling(m.words) === spelling(term)) ?? mentions[0] ?? null
}

/**
 * `content` with `mention` a link to page `id`. Words that differ from the
 * page's title (its case, its accents, an alias) stay as the link's text; a table cell
 * takes that link's `|` escaped, or it would end the cell.
 */
function linkMention(content: string, mention: Mention, id: string, title: string): string {
  const { words } = mention
  const link = blockLinkToken(id, words === title ? undefined : storableLinkLabel(words))
  const before = content.slice(0, mention.index)
  const line = before.slice(before.lastIndexOf('\n') + 1)
  return (
    before +
    (TABLE_ROW_START_RE.test(line) ? link.replaceAll('|', '\\|') : link) +
    content.slice(mention.index + words.length)
  )
}

/** Reports once it nears the viewport. */
function ViewportSentinel({ onEnter }: { onEnter: () => void }): React.ReactElement {
  const [entered, ref] = useEnteredViewport<HTMLDivElement>()
  useEffect(() => {
    if (entered) onEnter()
  }, [entered, onEnter])
  return <div ref={ref} />
}

export function UnlinkedReferences({
  pageId,
  pageTitle,
  onNavigateToPage,
}: UnlinkedReferencesProps): React.ReactElement | null {
  const { t } = useTranslation()
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId)
  const [collapsed, setCollapsed] = useState(true)
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({})
  const [filters, setFilters] = useState<BacklinkFilter[]>([])
  const [sort, setSort] = useState<BacklinkSort | null>(null)
  // The sort's property definitions load on the first touch of the builder,
  // not on expand.
  const [filterBuilderTouched, setFilterBuilderTouched] = useState(false)
  // The page whose panel has neared the viewport. The count is fetched only
  // then, so a page open does not pay for a panel below the fold.
  const [countRequestedFor, setCountRequestedFor] = useState<string | null>(null)
  const countRequested = countRequestedFor === pageId
  // The page whose count has landed. Until it has, the panel cannot know
  // whether anything mentions the page, and a header shown only to vanish
  // flashes under the page; an expand or a filter re-keys the query and keeps it.
  const [settledFor, setSettledFor] = useState<string | null>(null)

  // Page-scoped panel state, reset by a render-phase adjust rather than an
  // effect, whose late commit would fire the 20-group fetch `collapsed` gates.
  // Comparing the PREVIOUS pageId forgets; storing the
  // current one would remember, and A → B → A would reopen the panel.
  const [panelForPage, setPanelForPage] = useState(pageId)
  if (panelForPage !== pageId) {
    setPanelForPage(pageId)
    setCollapsed(true)
  }

  // The hand-rolled `fetchGroups` cursor state machine is now a
  // TanStack `useInfiniteQuery` (see `useUnlinkedReferences`). TanStack owns the
  // page list, cursor, loading and error state; this is a read-only surface whose
  // refresh axis is the graph-structure counter (see the hook).
  const {
    groups,
    totalCount,
    filteredCount,
    truncated,
    loading,
    hasMore,
    isFetchingMore,
    loadMore,
    isError,
    refetch,
    queryKeyPrefix,
    // `collapsed` gates the fetch: while the panel is shut it
    // asks for the count only (one group when filters are set), which is
    // all the header needs. Expanding re-keys the query and pulls the full page.
  } = useUnlinkedReferences({
    pageId,
    filters,
    sort,
    spaceId: currentSpaceId,
    collapsed,
    enabled: countRequested,
  })
  const showControls = useReferenceControls(pageId, totalCount, filters.length > 0 || sort !== null)

  // Resolve the `[[ULID]]` / `((ULID))` / `#[ULID]` tokens INSIDE the matched
  // block content, so a mention that also carries a link shows the person's
  // name rather than the raw 26-character id. This panel reads from the same
  // shared store as the linked-references panel, so the two agree.
  const { resolveBlockTitle, resolveBlockStatus, resolveTagName } = useBacklinkResolution(groups)

  // Bug 2 — pre-warm the resolve cache for source-page IDs. Without this,
  // `useBlockResolve.resolveTitle` falls back to the `[[ULID-prefix...]]`
  // placeholder for any source page that hasn't been visited yet (e.g. a deeply
  // nested child created in another session). The matched-block content path is
  // covered by the `useBacklinkResolution` call above; this one is the
  // source-page HEADER, which surfaces its ids directly and is not part of any
  // block's content. Keyed on the derived `groups` — re-warms whenever a fetch
  // (initial or load-more) changes the merged group list, mirroring the old
  // per-fetch `batchSet` in `fetchGroups`.
  useEffect(() => {
    // These are PAGE ids, so they share the resolve store's
    // `${spaceId}::${ulid}` key space with `preload`'s page half and with the
    // `[[ULID]]` seeders. Route through the shared gate so a blank or
    // whitespace-only source-page title lands as the same "Untitled"
    // placeholder they write, rather than being dropped here (a dropped row
    // is not neutral: it leaves the header on `resolveTitle`'s `[[ULID…]]`
    // fallback, which is a THIRD value for the same key).
    const resolveEntries = groups
      .filter((g) => g.page_title != null)
      .map((g) => ({
        id: g.page_id,
        title: resolveStoreTitle('page', g.page_title),
        deleted: false,
      }))
    if (resolveEntries.length > 0) {
      useResolveStore.getState().batchSet(resolveEntries)
    }
  }, [groups])

  // A failed fetch is reported once: the open panel shows its alert, so only
  // the shut panel's count fetch, which has nowhere to show one, toasts.
  // The `{ id }` coalesces repeats. The `logger.error` lives in the
  // hook's queryFn.
  useEffect(() => {
    if (isError && collapsed) {
      notify.error(t('unlinkedRefs.loadFailed'), { id: 'unlinked-refs-load-failed' })
    }
  }, [isError, collapsed, t])

  // Groups default to expanded (`expandedGroups[page_id] ?? true` +
  // `CollapsibleGroupList defaultExpanded`), so a reset clears overrides rather
  // than seeding them.
  const queryIdentity = useMemo(
    () => JSON.stringify([currentSpaceId, pageId, filters, sort]),
    [currentSpaceId, pageId, filters, sort],
  )
  // Query-scoped, same adjust as `collapsed` above: an effect would clear these
  // a commit after the new query's groups had rendered under the old query's
  // overrides.
  const [overridesForIdentity, setOverridesForIdentity] = useState(queryIdentity)
  if (overridesForIdentity !== queryIdentity) {
    setOverridesForIdentity(queryIdentity)
    setExpandedGroups({})
  }

  const handleLinkIt = useCallback(
    async (blockId: string, content: string) => {
      // Aliases read live at the click: a stale set fails "Link it" on
      // alias-only rows.
      let aliases: string[]
      try {
        aliases = unwrap(await commands.getPageAliases(pageId)) ?? []
      } catch (err) {
        logger.error('UnlinkedReferences', 'Failed to load aliases', { pageId }, err)
        notify.error(t('unlinkedRefs.linkFailed'))
        return
      }
      // Try the canonical title first, then each alias in
      // declared order. The backend OR-joins title+aliases into the
      // FTS query so an alias-only mention surfaces here; without the
      // fallback, `replace(regex(pageTitle), …)` silently no-ops and
      // the optimistic UI tells the user "linked" while the block
      // re-appears on the next fetch. Empty/whitespace candidates are
      // skipped — `escapeRegExp('')` would compile to a regex that
      // matches at every position and rewrite the first character of
      // the content into the link.
      const candidates = [pageTitle, ...aliases].filter((s) => s.trim().length > 0)
      let newContent = content
      let replaced = false
      for (const term of candidates) {
        const mention = firstMentionOutsideLinks(content, term)
        if (mention) {
          newContent = linkMention(content, mention, pageId, pageTitle)
          replaced = true
          break
        }
      }
      if (!replaced) {
        // Reachable when the backend FTS5 match succeeds on a token the
        // regex literal-matcher can't see (e.g. trigram-tokenized CJK
        // aliases, or aliases added between the search and the click) —
        // OR when `term` only occurs as a substring of a larger
        // word/run (no `\p{L}\p{N}_` boundary on both sides), which is
        // exactly the corrupting-splice case `buildBoundaryRegex` now
        // refuses to rewrite, or only inside another link's
        // label. CJK titles have no script-based word
        // boundary, so a CJK substring match lands here too — that is
        // intentional; do not special-case it. Reuse the existing toast
        // so the user sees something other than a silent removal —
        // keeping the failure mode visible was the whole point of it.
        logger.warn('UnlinkedReferences', 'No title/alias match found for Link it', {
          blockId,
          pageId,
        })
        notify.error(t('unlinkedRefs.linkFailed'))
        return
      }
      // The edit can reach the view, and the row go, before its answer is here.
      const recorded = holdUndo(null)
      try {
        const { page_id, op_refs } = unwrap(await editBlock(blockId, newContent, { base: content }))
        const pageIds = page_id === null ? [] : [page_id]
        recordOffPage(pageIds, op_refs)
        offerUndo(
          t('unlinkedRefs.linked', { text: shownText(content) }),
          op_refs,
          () => void takeBack(pageIds, op_refs),
        )
        // Optimistic removal. `groups`/`totalCount` are derived from the query
        // cache, so rewrite the cached pages in place: strip the linked
        // block from every group, drop groups that become empty, and decrement
        // the count by exactly one. That makes the row disappear immediately;
        // the edit's change-feed event then invalidates this panel (and Linked
        // References above it), so the real fetched state lands right behind
        // the optimistic one.
        const dropLinkedBlock = (
          old: InfiniteData<GroupedBacklinkResponse> | undefined,
        ): InfiniteData<GroupedBacklinkResponse> | undefined => {
          if (!old) return old
          const lastIdx = old.pages.length - 1
          const pages: GroupedBacklinkResponse[] = []
          old.pages.forEach((page, idx) => {
            const pageGroups = Array.isArray(page.groups) ? page.groups : []
            // Fresh group objects, dropping the linked block; groups that become
            // empty are removed. `forEach`/`push` (not `.map(...spread)`) keeps
            // the objects fresh without tripping `no-map-spread`.
            const nextGroups: BacklinkGroup[] = []
            for (const g of pageGroups) {
              const blocks = g.blocks.filter((b) => b.id !== blockId)
              if (blocks.length > 0) nextGroups.push({ ...g, blocks })
            }
            // `totalCount`/`filteredCount` both derive from the LAST page (see
            // `useUnlinkedReferences`), so decrement there so the counts drop by
            // exactly one. `filtered_count` drops too, or with a filter active
            // the "Showing {filtered} of {total}" line would keep counting the
            // row this update had just removed until the next refetch. The clamp is
            // belt-and-braces: a double-click can only ever remove a row once
            // (the second call finds no matching block), but a count must never
            // render negative.
            const isLastPage = idx === lastIdx
            pages.push({
              ...page,
              groups: nextGroups,
              total_count: isLastPage ? Math.max(0, page.total_count - 1) : page.total_count,
              filtered_count: isLastPage
                ? Math.max(0, page.filtered_count - 1)
                : page.filtered_count,
            })
          })
          return { ...old, pages }
        }
        // Apply the decrement to EVERY limit variant of this
        // panel's query, not just the currently-keyed one. `queryKeyPrefix` is
        // the key minus `groupLimit`, and `setQueriesData` prefix-matches, so
        // the collapsed (limit-1) entry is updated alongside the expanded
        // (limit-20) one; otherwise collapsing the panel would re-key onto a
        // pre-link count and the header would tick back up until the refetch
        // landed.
        queryClient.setQueriesData<InfiniteData<GroupedBacklinkResponse>>(
          { queryKey: queryKeyPrefix },
          dropLinkedBlock,
        )
      } catch (err) {
        logger.error('UnlinkedReferences', 'Failed to link block to page', { blockId, pageId }, err)
        notify.error(t('unlinkedRefs.linkFailed'))
      } finally {
        recorded()
      }
    },
    [pageId, pageTitle, t, queryKeyPrefix],
  )

  const toggleCollapsed = useCallback(() => {
    setCollapsed((prev) => !prev)
  }, [])

  const toggleGroup = useCallback((groupPageId: string) => {
    setExpandedGroups((prev) => ({
      ...prev,
      [groupPageId]: !(prev[groupPageId] ?? true),
    }))
  }, [])

  const pageTitles = useMemo(() => {
    const map = new Map<string, string>()
    // Defensive narrowing: some App-level tests resolve
    // `listUnlinkedReferences` with a stubbed response where `groups` is not an
    // array; the `for..of` below would throw inside render. Falling back to an
    // empty array keeps stderr clean while still exercising the error-boundary path.
    const safeGroups = Array.isArray(groups) ? groups : []
    for (const g of safeGroups) {
      if (g.page_title) map.set(g.page_id, g.page_title)
    }
    return map
  }, [groups])

  const { handleBlockClick } = useBlockNavigation({
    onNavigateToPage,
    pageTitles,
    untitledLabel: t('unlinkedRefs.untitled'),
  })

  // Flatten visible blocks for keyboard navigation
  const flatVisibleBlocks = useMemo(() => {
    const flat: { id: string; pageId: string }[] = []
    for (const g of groups) {
      if (expandedGroups[g.page_id] ?? true) {
        for (const b of g.blocks) {
          flat.push({ id: b.id, pageId: g.page_id })
        }
      }
    }
    return flat
  }, [groups, expandedGroups])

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
    setFocusedIndex,
    resetDeps: [groups, expandedGroups, setFocusedIndex],
  })

  const handleContainerKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (handleListKeyDown(e)) e.preventDefault()
    },
    [handleListKeyDown],
  )

  // A count of 0 over the spinner or the retry card would claim what neither knows.
  const headerLabel =
    (isError || loading) && totalCount === 0 ? (
      t('unlinkedRefs.panelLabel')
    ) : (
      <span>
        <SectionCount label={t('unlinkedRefs.panelLabel')} count={totalCount} />
      </span>
    )

  // Render nothing when there are no unlinked references (and not loading): an
  // empty panel is clutter at the bottom of every page. This intentionally
  // Overrides the older empty-state mandate for this panel (user
  // decision, live UX review). When filters are active, keep the full panel
  // visible so the user can clear/adjust filters — otherwise the filter
  // controls vanish. A load after the first keeps the panel so nothing flashes
  // mid-fetch.
  if (!countRequested) {
    return <ViewportSentinel onEnter={() => setCountRequestedFor(pageId)} />
  }
  if (!loading && settledFor !== pageId) setSettledFor(pageId)
  if (settledFor !== pageId) return null
  if (!loading && totalCount === 0 && groups.length === 0 && filters.length === 0) {
    return null
  }

  return (
    <section
      className="unlinked-references"
      aria-label={t('unlinkedRefs.panelLabel')}
      data-testid="unlinked-references"
    >
      {/* Main header — collapsible, collapsed by default */}
      <div className="flex flex-nowrap items-center gap-1 min-w-0">
        <CollapsiblePanelHeader
          isCollapsed={collapsed}
          onToggle={toggleCollapsed}
          className="unlinked-references-header"
        >
          {headerLabel}
        </CollapsiblePanelHeader>
        {!collapsed && filters.length > 0 && (
          <Badge
            tone="metadata"
            className="unlinked-references-filter-count"
            aria-label={t('references.filtersAppliedAriaLabel', { count: filters.length })}
          >
            {t('references.filtersAppliedBadge', { count: filters.length })}
          </Badge>
        )}
      </div>

      {!collapsed && showControls && (
        <div
          className={cn('unlinked-references-advanced-filters', REFERENCE_CONTROLS_CLASS)}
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
            loadSortProperties={filterBuilderTouched}
          />
        </div>
      )}

      {!collapsed && (
        <div className={cn('unlinked-references-content', REFERENCE_CONTENT_CLASS)}>
          <ListViewState
            loading={loading}
            items={groups}
            skeleton={
              <output
                className="unlinked-references-loading flex items-center gap-2 px-3 py-2 text-sm text-muted-foreground"
                aria-busy="true"
              >
                <Spinner /> {t('unlinkedRefs.loading')}
              </output>
            }
            // A FAILED fetch reaches the same "no items, not loading" branch as
            // a genuinely empty result, and the header keeps the carried count
            // across the re-key, so a failed expand would read "12 unlinked
            // references" directly above "No unlinked references found."
            // Keeping the panel is the deliberate choice
            // (making it vanish under the click that expanded it is worse), so
            // the body has to be honest instead: say the load failed and offer
            // the retry, rather than assert an emptiness nobody measured.
            error={isError && t('unlinkedRefs.loadFailed')}
            onRetry={refetch}
            empty={<EmptyState compact message={t('unlinkedRefs.noResults')} />}
          >
            {() => (
              <>
                {/* Group list */}
                {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- focusable group implements roving keyboard navigation over reference rows; keydown delegation belongs on the container */}
                <div
                  ref={listRef}
                  // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- the focusable roving-focus container of the reference rows, a composite widget rather than a group of form controls, so <fieldset> does not fit
                  role="group"
                  // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- keyboard nav requires focusable container
                  tabIndex={0}
                  onKeyDown={handleContainerKeyDown}
                  aria-label={t('unlinkedRefs.listLabel')}
                  // Expose the roving keyboard position to AT. Rows here
                  // contain interactive controls (block button + "Link it"), so
                  // the listbox/option model is out (nested-interactive); use
                  // the APG composite alternative: aria-activedescendant on the
                  // focusable container + aria-current on the active row.
                  aria-activedescendant={
                    focusedBlockId ? unlinkedRowDomId(focusedBlockId) : undefined
                  }
                  className="unlinked-references-list focus-ring-visible aria-[activedescendant]:focus-visible:outline-none"
                >
                  <CollapsibleGroupList
                    groups={groups}
                    expandedGroups={expandedGroups}
                    onToggleGroup={toggleGroup}
                    untitledLabel={t('unlinkedRefs.untitled')}
                    defaultExpanded
                    groupClassName="unlinked-references-group"
                    headerClassName={cn('unlinked-references-group-header', GROUP_HEADER_CLASS)}
                    listClassName={cn('unlinked-references-blocks', GROUP_LIST_CLASS)}
                    listAriaLabel={(title) => t('unlinkedRefs.mentionsFrom', { title })}
                    // Window each expanded group's rows. This
                    // panel default-expands EVERY group, so without windowing a
                    // hub page committed 20 groups x up to
                    // `MAX_BLOCKS_PER_GROUP` (200) rows in one synchronous
                    // render, directly above the page editor.
                    virtualizeRows
                    activeBlockId={focusedBlockId}
                    renderBlock={(block, _group, virtualRow) => (
                      <li
                        key={block.id}
                        id={unlinkedRowDomId(block.id)}
                        ref={virtualRow?.measureRef}
                        style={virtualRow?.style}
                        data-index={virtualRow?.index}
                        data-backlink-item={block.id}
                        // Roving position exposed to AT (container hosts
                        // aria-activedescendant → this row's id).
                        aria-current={block.id === focusedBlockId ? true : undefined}
                        className={cn(
                          'unlinked-reference-item flex items-center gap-3 border-b py-1.5 px-2',
                          // Note 4 — under windowing `last:border-b-0` matches
                          // the last MOUNTED row, so the divider vanishes from
                          // a row mid-list and the gap migrates as the window
                          // slides. `virtualRow.isLast` is the real end of the
                          // group; the unvirtualized path keeps the CSS variant.
                          virtualRow ? virtualRow.isLast && 'border-b-0' : 'last:border-b-0',
                          block.id === focusedBlockId && 'list-cursor',
                        )}
                      >
                        <button
                          type="button"
                          className="unlinked-reference-item-text text-block-sm flex-1 truncate cursor-pointer hover:bg-accent/50 active:bg-accent text-left bidi-plaintext rounded-sm focus-ring-visible"
                          onClick={() => handleBlockClick(block)}
                        >
                          {/* `inline` because the button is one truncating
                              line; no `interactive`, so no `role="link"` is
                              nested inside it. */}
                          {block.content
                            ? renderRichContent(block.content, {
                                inline: true,
                                resolveBlockTitle,
                                resolveTagName,
                                resolveBlockStatus,
                              })
                            : t('unlinkedRefs.empty')}
                        </button>
                        <Button
                          variant="ghost"
                          size="xs"
                          className="link-it-button shrink-0 text-muted-foreground hover:text-primary"
                          onClick={() => void handleLinkIt(block.id, block.content ?? '')}
                          aria-label={t('backlinks.linkMention', {
                            text: (block.content ?? '').slice(0, 40),
                          })}
                        >
                          <Link2 className="mr-1" />
                          {t('unlinkedRefs.linkIt')}
                        </Button>
                      </li>
                    )}
                  />
                </div>

                {/* Load more pagination */}
                <LoadMoreButton
                  hasMore={hasMore}
                  loading={isFetchingMore}
                  onLoadMore={loadMore}
                  className="unlinked-references-load-more"
                  label={t('unlinkedRefs.loadMore')}
                  ariaLabel={t('unlinkedRefs.loadMoreLabel')}
                  ariaLoadingLabel={t('unlinkedRefs.loadingMore')}
                  loadedCount={groups.reduce((sum, g) => sum + g.blocks.length, 0)}
                  totalCount={totalCount}
                />
                {truncated && (
                  <p className="px-3 py-1.5 text-xs text-muted-foreground italic">
                    {t('unlinkedRefs.truncated')}
                  </p>
                )}
              </>
            )}
          </ListViewState>
        </div>
      )}
    </section>
  )
}
