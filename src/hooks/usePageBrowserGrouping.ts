/**
 * usePageBrowserGrouping — produces the unified `Starred` + `Pages` row
 * model consumed by the `PageBrowser` virtualizer. Owns the two branch
 * helpers (`buildSinglePageBranch`, `buildMultiPageBranch`), plus a thin
 * `useMemo` wrapper that picks the right branch based on the current vault
 * shape.
 *
 * The pages arrive in the server's sort order and every section keeps
 * it: a folder sits where its first page arrived.
 *
 * Extracted from `PageBrowser.tsx`.
 */

import { useMemo } from 'react'

import type { BlockRow } from '@/lib/bindings'
import { buildPageTree, type PageTreeNode, pathParts } from '@/lib/page-tree'

/**
 * Unified `Starred` + `Pages` row model: one ordered list of rows, each one
 * virtual row of the list. Three kinds:
 *
 *  - `header`: section header (`starred` or `pages`).
 *  - `page`:   a page. Under `Pages` it stands at its `depth` among the
 *              folders, with the last part of its title as its `name`; one that
 *              has pages under it carries the `folder` it opens.
 *  - `folder`: the first parts of its pages' titles, where no page has that title.
 *
 * A starred page that also has `/` in its title appears twice: once in
 * `Starred` (full `work/foo` title) and once in its folder inside `Pages`.
 */
export type PageBrowserRow =
  | { kind: 'header'; section: 'starred' | 'pages'; count: number }
  | {
      kind: 'page'
      page: BlockRow
      pageIndex: number
      depth: number
      /** The last part of the title, on a page in a folder. */
      name?: string
      /** On a page with pages under it. */
      folder?: PageBrowserFolder
      /**
       * This page's title is shared with another page at the
       * same tree level, so the row gets a creation-date cue (page ids
       * are unique; titles are not). Only ever set on `Pages`-section
       * rows: `Starred` renders the full path and is a short, manually
       * curated list, so the cue would be noise there.
       */
      duplicateTitle?: boolean
    }
  | { kind: 'folder'; name: string; folder: PageBrowserFolder; pageIndex: number; depth: number }

export interface PageBrowserFolder {
  /** The titles of the pages in it start with this and a slash. */
  path: string
  expanded: boolean
}

/**
 * The row's virtualizer key: what it shows, not where, so a re-sort (a
 * bookmark toggle moves a page between sections) moves each row's DOM, focus
 * and state with its page. A page in a folder can have a second row in
 * `Starred`, so its row in the folder has a key of its own.
 */
export function pageBrowserRowKey(row: PageBrowserRow): string {
  if (row.kind === 'header') return `header:${row.section}`
  if (row.kind === 'folder') return `folder:${row.folder.path}`
  return row.depth > 0 ? `nested:${row.page.id}` : row.page.id
}

/** Which folders show their pages. */
export interface FolderState {
  /** The paths of the folders the user folded. */
  folded: ReadonlySet<string>
  /** Shows every folder's pages, folded or not: a filter must not hide its matches. */
  expandAll: boolean
}

/**
 * Return value of the row-grouping computation. Pulled to a named
 * type so the two branch helpers below share a stable shape.
 */
export interface GroupedRowsResult {
  /** The page of each row the cursor stops on; `null` for a folder that is no page. */
  filteredPages: Array<BlockRow | null>
  groupedRows: PageBrowserRow[]
  pageIndexToRowIndex: number[]
  hasStarred: boolean
  hasPages: boolean
  /**
   * The count of DISTINCT matched pages. `filteredPages` is the
   * grouped-row array, not a flat page list: a folded folder hides its
   * pages (under-count) and a starred+namespaced page appears once under
   * `Starred` and again nested under `Pages` (double-count). Drive the "X of Y matching"
   * count chip and the SR result count from THIS number, never
   * `filteredPages.length`.
   */
  matchedPageCount: number
}

/**
 * Single-page (or empty) flat-vault branch — preserved,
 * avoids visual noise on a brand-new vault. Only kicks in when the
 * lone page is non-namespaced; a single namespaced page falls
 * through to the multi-page branch so the tree shape renders
 * consistently with the multi-namespaced-page case. Extracted from
 * the grouping memo so each helper stays under oxlint's eslint/complexity
 * threshold.
 */
export function buildSinglePageBranch(filteredPages: BlockRow[]): GroupedRowsResult {
  const rows: PageBrowserRow[] = filteredPages.map((page, pageIndex) => ({
    kind: 'page',
    page,
    pageIndex,
    depth: 0,
  }))
  const idMap = filteredPages.map((_, i) => i)
  return {
    filteredPages,
    groupedRows: rows,
    pageIndexToRowIndex: idMap,
    hasStarred: false,
    hasPages: filteredPages.length > 0,
    // Single-page branch: every input row is a distinct flat page.
    matchedPageCount: filteredPages.length,
  }
}

/**
 * Multi-page branch — produces the unified `Starred` + `Pages` row
 * Model described in the doc-comment on `PageBrowserRow`.
 * Extracted from the grouping memo to keep oxlint's eslint/complexity
 * below 25 per function.
 */
export function buildMultiPageBranch(
  filteredPages: BlockRow[],
  starredSet: ReadonlySet<string>,
  { folded, expandAll }: FolderState,
): GroupedRowsResult {
  // `Starred` section: flat list. Renders the FULL title (e.g. `work/foo`)
  // so a starred-and-namespaced page is recognizable at a glance.
  const starredFiltered: BlockRow[] = []
  // Pages section input. A page enters here when:
  //   - it is non-starred (always), OR
  //   - it is starred AND namespaced (the duplication case — also
  //     appears in `Starred` for direct access).
  // A starred non-namespaced page lives ONLY in `Starred`; including
  // it under `Pages` too would duplicate the row without value.
  const pagesSourcePages: BlockRow[] = []
  // `id → row` index built in the walk that already exists, so the
  // two lookups below are O(1) instead of a `filteredPages.find(...)`
  // scan per top-level unit (the Pages browser's infinite query accumulates
  // every fetched page, so that was O(P²) in the loaded-page count). First
  // writer wins, matching `.find`'s first-match semantics.
  const byId = new Map<string, BlockRow>()
  for (const p of filteredPages) {
    if (!byId.has(p.id)) byId.set(p.id, p)
    const starred = starredSet.has(p.id)
    const isNamespaced = pathParts(p.content ?? '').length > 1
    if (starred) starredFiltered.push(p)
    if (!starred || isNamespaced) pagesSourcePages.push(p)
  }

  const rows: PageBrowserRow[] = []
  const idMap: number[] = []
  const pageRows: Array<BlockRow | null> = []
  /** Adds a row the cursor stops on, and says at which index. */
  const nextPageIndex = (page: BlockRow | null): number => {
    idMap.push(rows.length)
    return pageRows.push(page) - 1
  }

  if (starredFiltered.length > 0) {
    rows.push({ kind: 'header', section: 'starred', count: starredFiltered.length })
    for (const page of starredFiltered) {
      rows.push({ kind: 'page', page, pageIndex: nextPageIndex(page), depth: 0 })
    }
  }

  // `Pages` section: a single tree from every input page, so a page named
  // `work` and the pages under `work/...` share one row. Siblings keep the
  // order their first page arrived in.
  const roots = buildPageTree(pagesSourcePages)
  const pushNodes = (nodes: PageTreeNode[], depth: number): void => {
    for (const node of nodes) {
      const page = node.pageId === undefined ? undefined : byId.get(node.pageId)
      const folder =
        node.children.length > 0
          ? { path: node.fullPath, expanded: expandAll || !folded.has(node.fullPath) }
          : undefined
      if (page) {
        rows.push({
          kind: 'page',
          page,
          pageIndex: nextPageIndex(page),
          depth,
          ...(depth > 0 && { name: node.name }),
          ...(folder && { folder }),
          ...(node.duplicateTitle && { duplicateTitle: true }),
        })
      } else if (folder) {
        const pageIndex = nextPageIndex(null)
        rows.push({ kind: 'folder', name: node.name, folder, pageIndex, depth })
      }
      if (folder?.expanded) pushNodes(node.children, depth + 1)
    }
  }
  if (roots.length > 0) {
    rows.push({ kind: 'header', section: 'pages', count: pagesSourcePages.length })
    pushNodes(roots, 0)
  }
  return {
    filteredPages: pageRows,
    groupedRows: rows,
    pageIndexToRowIndex: idMap,
    hasStarred: starredFiltered.length > 0,
    hasPages: roots.length > 0,
    // `filteredPages` is the distinct matched-page set the
    // grouping consumed: one entry per page, before namespace collapse
    // and before the starred+namespaced duplication. That is the
    // honest "matching pages" count. It stays the right basis
    // now that duplicate-title pages each get their own node: the count
    // is one per input page either way, whereas deriving it from the
    // tree would have silently dropped them along with their rows.
    matchedPageCount: filteredPages.length,
  }
}

export interface UsePageBrowserGroupingArgs {
  /** The matched pages, in the server's sort order. */
  filteredPages: BlockRow[]
  starredIds: ReadonlySet<string>
  isSinglePageVault: boolean
  folders: FolderState
}

/**
 * Hook wrapper that selects the appropriate branch (`buildSinglePageBranch`
 * for a brand-new vault, `buildMultiPageBranch` otherwise) and memoises the
 * resulting `GroupedRowsResult` against its inputs.
 */
export function usePageBrowserGrouping({
  filteredPages,
  starredIds,
  isSinglePageVault,
  folders,
}: UsePageBrowserGroupingArgs): GroupedRowsResult {
  return useMemo(
    () =>
      // `starredIds` is sourced from `useStarredPages()` and changes
      // whenever a star toggle happens (in this view or another mounted
      // hook instance), so pages move between sections immediately.
      isSinglePageVault
        ? buildSinglePageBranch(filteredPages)
        : buildMultiPageBranch(filteredPages, starredIds, folders),
    [isSinglePageVault, filteredPages, starredIds, folders],
  )
}
