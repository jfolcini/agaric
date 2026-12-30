/**
 * PageBrowserRowRenderer — renders a single row inside the `PageBrowser`
 * virtualizer. Dispatches on `row.kind` to one of the three internal
 * sub-renderers (header / page / folder). All state is passed in as
 * props — this sibling is presentational and stateless.
 *
 * Extracted from `PageBrowser.tsx`.
 */

import type { VirtualItem } from '@tanstack/react-virtual'
import { Bookmark, FileText } from 'lucide-react'
import type React from 'react'
import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'

import type { TargetMenuItem } from '@/components/common/NewTabTarget'
import { virtualRowStyle } from '@/components/PageBrowser/folder-parts'
import { FolderRow } from '@/components/PageBrowser/FolderRow'
import { PageRow } from '@/components/PageBrowser/PageRow'
import type { PageRowMenuPage } from '@/components/PageBrowser/usePageRowMenu'
import { listHeaderVariants } from '@/components/ui/list-item'
import { type PageBrowserRow, pageBrowserRowKey } from '@/hooks/usePageBrowserGrouping'
import type { ViewportObserver } from '@/hooks/useViewportObserver'
import type { PageWithMetadataRow } from '@/lib/bindings'
import { matchesSearchFolded } from '@/lib/fold-for-search'

export interface PageBrowserRowRendererProps {
  virtualRow: VirtualItem
  row: PageBrowserRow
  measureElement: (el: Element | null) => void
  focusedIndex: number
  sectionLabelId: string
  filterText: string
  isFiltering: boolean
  sortedByCreation: boolean
  aliasMatchId: string | null
  isStarred: (pageId: string) => boolean
  toggleStar: (pageId: string) => void
  onPageSelect: ((pageId: string, title?: string) => void) | undefined
  /** How many pages each folder holds, by its path; empty until known. */
  folderCounts: ReadonlyMap<string, number>
  onToggleFolder: (path: string) => void
  onCreateUnder: (path: string) => void
  /** What a page row's menu offers beside *Open in new tab*. */
  menuItems: (page: PageRowMenuPage) => TargetMenuItem[]
  folderMenuItems: (path: string) => TargetMenuItem[]
  /**
   * #81 / batch multi-select. `selectedIds` carries the ids of
   * every page currently in the selection; `onToggleMultiSelect` flips
   * one row. Header and folder rows ignore these.
   */
  selectedIds: ReadonlySet<string>
  onToggleMultiSelect: (pageId: string, rowId: string, e?: React.MouseEvent) => void
  /**
   * Shared viewport-intersection observer (mobile/no-hover
   * prefetch fallback). Header and folder rows ignore it.
   */
  viewport: ViewportObserver
}

/** The DOM id of a row, which the grid's `aria-activedescendant` names. */
export const pageBrowserRowId = (row: PageBrowserRow): string =>
  `page-row-${pageBrowserRowKey(row)}`

export function PageBrowserRowRenderer(
  props: PageBrowserRowRendererProps,
): React.ReactElement | null {
  const { row } = props
  if (row.kind === 'header') return <HeaderRow {...props} row={row} />
  if (row.kind === 'folder') return <PureFolderRow {...props} row={row} />
  // `page` rows render via `<PageRow>`, which reads its metadata
  // via a cast through `PageWithMetadataRow` (the IPC payload is a
  // structural superset).
  return <FlatPageRow {...props} row={row} />
}

interface HeaderRowProps extends PageBrowserRowRendererProps {
  row: Extract<PageBrowserRow, { kind: 'header' }>
}

function HeaderRow({
  virtualRow,
  row,
  measureElement,
  sectionLabelId,
}: HeaderRowProps): React.ReactElement {
  const { t } = useTranslation()
  const isStarredHeader = row.section === 'starred'
  const visibleLabel = isStarredHeader
    ? t('pageBrowser.bookmarksSection')
    : t('pageBrowser.pagesSection')
  const accessibleLabel = isStarredHeader
    ? t('pageBrowser.bookmarksSectionLabel', { count: row.count })
    : t('pageBrowser.pagesSectionLabel', { count: row.count })
  const labelId = `${sectionLabelId}-${row.section}`
  return (
    <div
      key={virtualRow.key}
      data-index={virtualRow.index}
      ref={measureElement}
      data-page-section={row.section}
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- CSS-grid row inside role="grid"; a real <tr> needs a <table> and breaks the flex/grid layout
      role="row"
      aria-labelledby={labelId}
      // The row above already draws the section break (`list-row`); a top
      // border here would stack a second line on it.
      className={listHeaderVariants({ className: 'page-browser-section' })}
      style={virtualRowStyle(virtualRow.start)}
    >
      <div
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- CSS-grid cell inside role="row"; a real <td> needs a <table> and breaks the flex layout
        role="gridcell"
        className="flex items-center gap-2"
      >
        {isStarredHeader ? (
          <Bookmark className="h-3.5 w-3.5 text-star" aria-hidden="true" fill="currentColor" />
        ) : (
          <FileText className="h-3.5 w-3.5" aria-hidden="true" />
        )}
        <span id={labelId} className="sr-only">
          {accessibleLabel}
        </span>
        <span aria-hidden="true">{visibleLabel}</span>
        <span aria-hidden="true" className="ml-1 font-normal text-muted-foreground">
          {row.count}
        </span>
      </div>
    </div>
  )
}

interface PureFolderRowProps extends PageBrowserRowRendererProps {
  row: Extract<PageBrowserRow, { kind: 'folder' }>
}

function PureFolderRow({
  virtualRow,
  row,
  measureElement,
  focusedIndex,
  filterText,
  isFiltering,
  folderCounts,
  onToggleFolder,
  onCreateUnder,
  folderMenuItems,
}: PureFolderRowProps): React.ReactElement {
  const { path, expanded } = row.folder
  return (
    <FolderRow
      rowId={pageBrowserRowId(row)}
      virtualRowIndex={virtualRow.index}
      virtualRowStart={virtualRow.start}
      measureElement={measureElement}
      focused={focusedIndex === row.pageIndex}
      name={row.name}
      path={path}
      depth={row.depth}
      expanded={expanded}
      count={folderCounts.get(path)}
      foldDisabled={isFiltering}
      filterText={filterText.trim()}
      onToggleFolder={onToggleFolder}
      onCreateUnder={onCreateUnder}
      menuItems={folderMenuItems}
    />
  )
}

/**
 * Adapter from the row-renderer's props plus the
 * `PageBrowserRow` discriminated union member to the typed primitive
 * props that `<PageRow>` expects.
 *
 * The `page` field is typed as `BlockRow` (the grouping hook normalises
 * to it) but the underlying payload is actually a `PageWithMetadataRow`
 * (from `listPagesWithMetadata`). The two share the `id` / `content`
 * columns by structural overlap, and the metadata
 * fields (`lastModifiedAt`, `inboundLinkCount`, `childBlockCount`) live alongside on the same row object — we read them through
 * a typed cast and fall back to safe zero defaults when the cast misses.
 */
interface FlatPageRowProps extends PageBrowserRowRendererProps {
  row: Extract<PageBrowserRow, { kind: 'page' }>
}

function FlatPageRow({
  virtualRow,
  row,
  measureElement,
  focusedIndex,
  filterText,
  isFiltering,
  sortedByCreation,
  aliasMatchId,
  folderCounts,
  isStarred,
  toggleStar,
  onPageSelect,
  onToggleFolder,
  menuItems,
  selectedIds,
  onToggleMultiSelect,
  viewport,
}: FlatPageRowProps): React.ReactElement {
  const { page, pageIndex } = row
  const trimmedFilter = filterText.trim()
  const showAliasBadge =
    aliasMatchId === page.id &&
    trimmedFilter !== '' &&
    !matchesSearchFolded(page.content ?? '', trimmedFilter)

  // The grouping hook normalises the payload to `BlockRow`; the row
  // object is actually a `PageWithMetadataRow` with the metadata columns
  // set; `?? 0` / `?? false` keep a row without them safe.
  const meta = page as unknown as Partial<PageWithMetadataRow>
  const lastModifiedAt = meta.lastModifiedAt ?? null
  const inboundLinkCount = meta.inboundLinkCount ?? 0
  const childBlockCount = meta.childBlockCount ?? 0

  // Stabilise the bridging callback so `React.memo`'s
  // shallow compare on `<PageRow>` hits across parent re-renders.
  // Without the `useCallback` the inline arrow allocated a fresh
  // function identity per render of every row, defeating the memo for
  // the entire visible list on any keystroke / star toggle. The signature
  // bridge is necessary because `PageRowProps.onSelect` requires a
  // non-optional title while `PageBrowserRowRenderer`'s `onPageSelect`
  // is optional.
  const handleSelect = useCallback(
    (pageId: string, title: string) => onPageSelect?.(pageId, title),
    [onPageSelect],
  )

  return (
    <PageRow
      pageId={page.id}
      rowId={pageBrowserRowId(row)}
      title={page.content}
      filterText={trimmedFilter}
      name={row.name}
      depth={row.depth}
      expanded={row.folder?.expanded}
      folderCount={row.folder && folderCounts.get(row.folder.path)}
      foldDisabled={isFiltering}
      virtualRowIndex={virtualRow.index}
      virtualRowStart={virtualRow.start}
      measureElement={measureElement}
      pageIndex={pageIndex}
      focusedIndex={focusedIndex}
      starred={isStarred(page.id)}
      showAliasBadge={showAliasBadge}
      lastModifiedAt={lastModifiedAt}
      sortedByCreation={sortedByCreation}
      inboundLinkCount={inboundLinkCount}
      childBlockCount={childBlockCount}
      duplicateTitle={row.duplicateTitle ?? false}
      multiSelected={selectedIds.has(page.id)}
      selectionActive={selectedIds.size > 0}
      onToggleMultiSelect={onToggleMultiSelect}
      onSelect={handleSelect}
      onToggleStar={toggleStar}
      onToggleFolder={onToggleFolder}
      menuItems={menuItems}
      viewport={viewport}
    />
  )
}
