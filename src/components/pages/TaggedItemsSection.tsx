/**
 * TaggedItemsSection — the pages and the blocks a tag is on, shown on the
 * tag's own page, which every tag click (Tags view, tag chips) opens and which
 * holds no blocks of its own.
 *
 * A tag with fields (its own and those of the tags it nests under) shows its
 * pages, and the blocks with a value in a field, as a table (`TaggedTable`),
 * and the other blocks below it; a tag without shows two lists. The table's
 * *Include nested tags* adds what carries a tag nested under it to both.
 *
 * Only direct tags count: the tag attached to the row itself or written in it
 * as `#tag` (`TagOrRef`, the union the Tags list counts). A block under a
 * tagged page or block only inherits the tag and is not listed. Each panel is
 * one cursor-paginated `run_advanced_query`, newest first; the blocks panel
 * groups the loaded rows by page and renders them the way Linked references
 * does, each row expandable to its children, and is left out without rows. A tag
 * without fields that is on nothing says in one line how to use it.
 *
 * "Search everything under #tag" opens Search on `under:#tag`, which also
 * matches the blocks that only inherit the tag.
 */

import { Search } from 'lucide-react'
import type React from 'react'
import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  BacklinkGroupRenderer,
  type BlockChildren,
} from '@/components/backlinks/BacklinkGroupRenderer'
import { ListErrorState, ListViewState } from '@/components/common/ListViewState'
import { LoadMoreButton } from '@/components/common/LoadMoreButton'
import { BlockListItem } from '@/components/editor/BlockListItem'
import { NewTaggedPage } from '@/components/pages/NewTaggedPage'
import { TaggedBlockChildren } from '@/components/pages/TaggedBlockChildren'
import { TaggedTable } from '@/components/pages/TaggedTable'
import { TAG_FIELDS_KEY, useParentTagKeys, useTagKeys } from '@/components/pages/use-tag-fields'
import { useTagTable } from '@/components/pages/use-tag-table'
import {
  TAGGED_ITEMS_KEY,
  type TaggedPart,
  useTaggedRows,
} from '@/components/pages/use-tagged-rows'
import { LoadingSkeleton } from '@/components/rendering/LoadingSkeleton'
import { Button } from '@/components/ui/button'
import { SectionHeading } from '@/components/ui/section-heading'
import { useBacklinkResolution } from '@/hooks/useBacklinkResolution'
import { useBlockNavigation } from '@/hooks/useBlockNavigation'
import { useBlockPropertyEvents } from '@/hooks/useBlockPropertyEvents'
import { useFocusedRowEffect } from '@/hooks/useFocusedRowEffect'
import { useInvalidateOnCounter } from '@/hooks/useInvalidateOnCounter'
import { useInvalidateOnGraphStructure } from '@/hooks/useInvalidateOnGraphStructure'
import { useKeyboardNavigableList } from '@/hooks/useKeyboardNavigableList'
import { useListKeyboardNavigation } from '@/hooks/useListKeyboardNavigation'
import { SPACE_TAGS_KEY } from '@/hooks/useSpaceTags'
import type { BacklinkGroup, BlockRow, QueryResultRow } from '@/lib/bindings'
import type { NavigateToPageFn } from '@/lib/block-events'
import { subscribeToNameChanges } from '@/lib/name-change-bus'
import { tagText } from '@/lib/name-tokens'
import { queryClient } from '@/lib/query-client'
import { tokenSource } from '@/lib/search-query'
import { useNavigationStore } from '@/stores/navigation'
import { useCommandPaletteStore } from '@/stores/useCommandPaletteStore'

const FOCUS_CLASSES = ['list-cursor'] as const

function blockRowDomId(blockId: string): string {
  return `tagged-block-${blockId}`
}

export interface TaggedItemsSectionProps {
  tagId: string
  /** The tag's name, which the search link writes into the query. */
  tagName: string
  onNavigateToPage?: NavigateToPageFn | undefined
}

export function TaggedItemsSection({
  tagId,
  tagName,
  onNavigateToPage,
}: TaggedItemsSectionProps): React.ReactElement {
  const { t } = useTranslation()
  // A sync or MCP write can tag or untag anything while this page is open, and
  // any write can make the first tag nested under this one.
  useEffect(
    () =>
      subscribeToNameChanges((change) => {
        if (change.kind === 'invalidated') {
          for (const queryKey of [TAGGED_ITEMS_KEY, SPACE_TAGS_KEY]) {
            void queryClient.invalidateQueries({ queryKey })
          }
        }
      }),
    [],
  )
  // A value written or removed moves a block into the table or out of it.
  const { invalidationKey } = useBlockPropertyEvents()
  useInvalidateOnCounter(invalidationKey, TAGGED_ITEMS_KEY)
  // The rows show their text, which an edit beside this page changes.
  useInvalidateOnGraphStructure(TAGGED_ITEMS_KEY)
  // The tag's own list of fields is a property too, which a sync can change.
  useInvalidateOnCounter(invalidationKey, TAG_FIELDS_KEY)

  const { data: own, isLoadingError, refetch } = useTagKeys(tagId)
  const parents = useParentTagKeys(tagId, tagName)
  const keys = useMemo(() => own && parents && [...new Set([...own, ...parents])], [own, parents])

  return (
    <div className="space-y-6" data-testid="tagged-items">
      {isLoadingError ? (
        <ListErrorState error={t('taggedItems.loadFailed')} onRetry={() => void refetch()} />
      ) : keys === undefined ? (
        <LoadingSkeleton count={3} height="h-10" />
      ) : keys.length > 0 ? (
        <Fragment key={tagId}>
          <TaggedTable
            tagId={tagId}
            tagName={tagName}
            keys={keys}
            onNavigateToPage={onNavigateToPage}
          />
          <AlsoTagged tagId={tagId} keys={keys} onNavigateToPage={onNavigateToPage} />
        </Fragment>
      ) : (
        <TaggedLists
          key={tagId}
          tagId={tagId}
          tagName={tagName}
          onNavigateToPage={onNavigateToPage}
        />
      )}
      <Button variant="link" size="sm" className="px-0" onClick={() => searchUnder(tagName)}>
        <Search aria-hidden="true" />
        {t('taggedItems.searchUnder', { name: tagName })}
      </Button>
    </div>
  )
}

/** What a tag without fields is on: its pages, then its blocks. */
function TaggedLists({
  tagId,
  tagName,
  onNavigateToPage,
}: TaggedItemsSectionProps): React.ReactElement {
  const { t } = useTranslation()
  const pages = useTaggedRows(tagId, { kind: 'page' })
  const blocks = useTaggedRows(tagId, { kind: 'content' })
  const lists = [
    <TaggedPages
      key="pages"
      tagId={tagId}
      tagName={tagName}
      query={pages}
      onNavigateToPage={onNavigateToPage}
    />,
    <TaggedBlocks
      key="blocks"
      tagId={tagId}
      kind="content"
      query={blocks}
      onNavigateToPage={onNavigateToPage}
    />,
  ]
  return (
    <>
      {isEmpty(pages) && isEmpty(blocks) && (
        <p className="text-sm text-muted-foreground">
          {t('taggedItems.nothing', { tag: tagText(tagName, '', ' ') })}
        </p>
      )}
      {/* Without pages, only New stands there, and what the tag is on comes first. */}
      {isEmpty(pages) ? lists.toReversed() : lists}
    </>
  )
}

/** The tagged blocks without a value in one of the fields. */
function AlsoTagged({
  tagId,
  keys,
  onNavigateToPage,
}: Omit<PanelProps, 'query'> & { keys: readonly string[] }): React.ReactElement {
  const [{ nested }] = useTagTable(tagId)
  const query = useTaggedRows(tagId, { kind: 'rest', keys, nested })
  return (
    <TaggedBlocks tagId={tagId} kind="rest" query={query} onNavigateToPage={onNavigateToPage} />
  )
}

function searchUnder(tagName: string): void {
  useCommandPaletteStore
    .getState()
    .setPendingViewQuery(tokenSource({ kind: 'under', value: tagName, span: [0, 0] }))
  useNavigationStore.getState().setView('search')
}

function renderChildren(block: BlockRow): React.ReactNode {
  return block.page_id ? <TaggedBlockChildren blockId={block.id} pageId={block.page_id} /> : null
}

const isEmpty = (query: ReturnType<typeof useTaggedRows>): boolean =>
  query.isSuccess && query.rows.length === 0

interface PanelProps {
  tagId: string
  query: ReturnType<typeof useTaggedRows>
  onNavigateToPage: NavigateToPageFn | undefined
}

/** A titled panel with the list states every panel shares; nothing once it is read and empty. */
function Panel({
  kind,
  heading,
  query,
  footer,
  children,
}: {
  kind: TaggedPart['kind']
  heading: string
  query: ReturnType<typeof useTaggedRows>
  /** Stands below the rows; a panel with one stays when it has no rows. */
  footer?: React.ReactNode
  children: (headingId: string) => React.ReactNode
}): React.ReactElement | null {
  const { t } = useTranslation()
  const headingId = useId()
  if (isEmpty(query) && footer === undefined) return null
  return (
    <section aria-labelledby={headingId} data-testid={`tagged-${kind}`}>
      <SectionHeading level={2} size="sub" id={headingId} className="mb-2">
        {heading}
      </SectionHeading>
      <ListViewState
        loading={query.isFetching}
        items={query.rows}
        skeleton={<LoadingSkeleton count={2} height="h-10" />}
        error={query.isError && t('taggedItems.loadFailed')}
        onRetry={() => void query.refetch()}
        empty={null}
      >
        {() => children(headingId)}
      </ListViewState>
      {footer}
      <LoadMoreButton
        hasMore={query.hasNextPage}
        loading={query.isFetchingNextPage}
        onLoadMore={query.loadMore}
        className="mt-2"
      />
    </section>
  )
}

function TaggedPages({
  tagId,
  tagName,
  query,
  onNavigateToPage,
}: PanelProps & { tagName: string }): React.ReactElement {
  const { t } = useTranslation()
  const { rows } = query
  const untitled = t('common.untitled')
  const open = useCallback(
    (row: QueryResultRow) => onNavigateToPage?.(row.id, row.content || untitled),
    [onNavigateToPage, untitled],
  )
  const { focusedIndex, handleKeyDown, listRef } = useKeyboardNavigableList<HTMLUListElement>(
    rows.length,
    (index) => {
      const row = rows[index]
      if (row) open(row)
    },
    { homeEnd: true, pageUpDown: true, resetKey: tagId },
  )

  return (
    <Panel
      kind="page"
      heading={t('taggedItems.pages')}
      query={query}
      footer={<NewTaggedPage tagId={tagId} tagName={tagName} />}
    >
      {(headingId) => (
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- arrow keys bubble here from the roving row, the list's single tab stop
        <ul
          ref={listRef}
          aria-labelledby={headingId}
          className="m-0 list-none p-0"
          onKeyDown={(e) => {
            if (handleKeyDown(e)) e.preventDefault()
          }}
        >
          {rows.map((row, index) => (
            <BlockListItem
              key={row.id}
              content={row.content}
              className="py-1.5"
              contentClassName="truncate"
              onClick={() => open(row)}
              isFocused={focusedIndex === index}
              rowIndex={index}
            />
          ))}
        </ul>
      )}
    </Panel>
  )
}

function TaggedBlocks({
  tagId,
  kind,
  query,
  onNavigateToPage,
}: PanelProps & { kind: 'content' | 'rest' }): React.ReactElement | null {
  const { t } = useTranslation()
  const { rows, pageTitles } = query
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const toggleChildren = useCallback((blockId: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (!next.delete(blockId)) next.add(blockId)
      return next
    })
  }, [])
  const blockChildren = useMemo<BlockChildren>(
    () => ({ expanded, onToggle: toggleChildren, render: renderChildren }),
    [expanded, toggleChildren],
  )

  // Rows arrive newest first, so a page's group sits where its newest block does.
  const groups = useMemo<BacklinkGroup[]>(() => {
    const byPage = new Map<string, BacklinkGroup>()
    for (const row of rows) {
      const pageId = row.page_id ?? row.id
      let group = byPage.get(pageId)
      if (!group) {
        group = { page_id: pageId, page_title: pageTitles.get(pageId) ?? null, blocks: [] }
        byPage.set(pageId, group)
      }
      group.blocks.push(row)
    }
    return [...byPage.values()]
  }, [rows, pageTitles])
  const expandedGroups = useMemo(
    () => Object.fromEntries(groups.map((g) => [g.page_id, !collapsed[g.page_id]])),
    [groups, collapsed],
  )
  const toggleGroup = useCallback((pageId: string) => {
    setCollapsed((prev) => ({ ...prev, [pageId]: !prev[pageId] }))
  }, [])

  const { resolveBlockTitle, resolveBlockStatus, resolveTagName } = useBacklinkResolution(groups)
  const { handleBlockClick, handleBlockKeyDown } = useBlockNavigation({
    onNavigateToPage,
    pageTitles,
    untitledLabel: t('common.untitled'),
  })

  const visibleBlocks = useMemo(
    () => groups.flatMap((g) => (collapsed[g.page_id] ? [] : g.blocks)),
    [groups, collapsed],
  )
  const listRef = useRef<HTMLDivElement>(null)
  const { focusedIndex, setFocusedIndex, handleKeyDown } = useListKeyboardNavigation({
    itemCount: visibleBlocks.length,
    listRef,
    homeEnd: true,
    pageUpDown: true,
    onSelect: (index) => {
      const block = visibleBlocks[index]
      if (block) handleBlockClick(block)
    },
  })
  const focusedBlockId = visibleBlocks[focusedIndex]?.id ?? null
  useFocusedRowEffect({
    containerRef: listRef,
    focusedRowId: focusedBlockId,
    rowAttr: 'data-backlink-item',
    focusClasses: FOCUS_CLASSES,
    setFocusedIndex,
    resetDeps: [groups, collapsed, setFocusedIndex],
  })

  // Below the table, a heading that comes and goes with the read is a flicker.
  const belowTable = kind === 'rest'
  if (belowTable && rows.length === 0 && !query.isLoadingError) return null
  return (
    <Panel
      kind={kind}
      heading={
        belowTable
          ? t('taggedItems.alsoTagged', { n: query.total ?? rows.length })
          : t('taggedItems.blocks')
      }
      query={query}
    >
      {(headingId) => (
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- focusable group implementing roving keyboard navigation over the rows, as Linked references does
        <div
          ref={listRef}
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- grouped rows with interleaved group-header buttons; see LinkedReferences
          role="group"
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- keyboard nav requires a focusable container
          tabIndex={0}
          aria-labelledby={headingId}
          aria-activedescendant={focusedBlockId ? blockRowDomId(focusedBlockId) : undefined}
          // Hung by a group header's `px-3`, so its chevron starts under the heading.
          className="-mx-3 focus-ring-visible"
          onKeyDown={(e) => {
            if (handleKeyDown(e)) e.preventDefault()
          }}
        >
          <BacklinkGroupRenderer
            groups={groups}
            expandedGroups={expandedGroups}
            onToggleGroup={toggleGroup}
            handleBlockClick={handleBlockClick}
            handleBlockKeyDown={handleBlockKeyDown}
            resolveBlockTitle={resolveBlockTitle}
            resolveBlockStatus={resolveBlockStatus}
            resolveTagName={resolveTagName}
            focusedBlockId={focusedBlockId}
            rowDomId={blockRowDomId}
            anchorRefId={tagId}
            listAriaLabel={(title) => t('taggedItems.blocksIn', { title })}
            blockChildren={blockChildren}
          />
        </div>
      )}
    </Panel>
  )
}
