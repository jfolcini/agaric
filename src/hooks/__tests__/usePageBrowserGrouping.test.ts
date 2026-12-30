/**
 * Tests for usePageBrowserGrouping — covers the two branch helpers
 * (`buildSinglePageBranch`, `buildMultiPageBranch`) that drive
 * `PageBrowser`'s unified `Starred` + `Pages` row model.
 */

import { renderHook } from '@testing-library/react'
import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { makePage } from '@/__tests__/fixtures'
import {
  buildMultiPageBranch,
  buildSinglePageBranch,
  type FolderState,
  type PageBrowserRow,
  pageBrowserRowKey,
  usePageBrowserGrouping,
} from '@/hooks/usePageBrowserGrouping'

const ALL_OPEN: FolderState = { folded: new Set(), expandAll: false }

/** Each row, indented by its depth: a page's shown title and id, a folder's name. */
function outline(rows: readonly PageBrowserRow[]): string[] {
  return rows.map((row) => {
    if (row.kind === 'header') return `== ${row.section} ${row.count}`
    const arrow = row.folder ? (row.folder.expanded ? 'v ' : '> ') : ''
    const name = row.kind === 'page' ? `${row.name ?? row.page.content} ${row.page.id}` : row.name
    return `${'  '.repeat(row.depth)}${arrow}${name}`
  })
}

describe('buildSinglePageBranch', () => {
  it('returns hasPages=false for an empty input', () => {
    const result = buildSinglePageBranch([])
    expect(result.hasPages).toBe(false)
    expect(result.hasStarred).toBe(false)
    expect(result.groupedRows).toEqual([])
    expect(result.filteredPages).toEqual([])
    expect(result.pageIndexToRowIndex).toEqual([])
  })

  it('emits a single flat page row for a one-page vault — no headers', () => {
    const p = makePage({ id: 'P1', content: 'Solo' })
    const result = buildSinglePageBranch([p])
    expect(result.hasStarred).toBe(false)
    expect(result.hasPages).toBe(true)
    expect(result.groupedRows).toHaveLength(1)
    expect(result.groupedRows[0]).toMatchObject({ kind: 'page', pageIndex: 0 })
    // No header offset — pageIndex maps 1:1 to row index.
    expect(result.pageIndexToRowIndex).toEqual([0])
  })

  it('keeps the server order of its input', () => {
    const p1 = makePage({ id: 'P1', content: 'Bravo' })
    const p2 = makePage({ id: 'P2', content: 'Alpha' })
    const result = buildSinglePageBranch([p1, p2])
    expect(result.groupedRows[0]).toMatchObject({ kind: 'page', page: { id: 'P1' } })
    expect(result.groupedRows[1]).toMatchObject({ kind: 'page', page: { id: 'P2' } })
  })
})

describe('buildMultiPageBranch', () => {
  it('emits a Pages-only section when no pages are starred', () => {
    const a = makePage({ id: 'P1', content: 'Alpha' })
    const b = makePage({ id: 'P2', content: 'Bravo' })
    const result = buildMultiPageBranch([a, b], new Set(), ALL_OPEN)
    expect(result.hasStarred).toBe(false)
    expect(result.hasPages).toBe(true)
    // 1 header + 2 page rows.
    expect(result.groupedRows[0]).toMatchObject({ kind: 'header', section: 'pages', count: 2 })
    expect(result.groupedRows.filter((r) => r.kind === 'page')).toHaveLength(2)
  })

  it.each(['Alpha', 'https://example.com'])(
    'puts a starred %s, in no folder, ONLY in the Starred section',
    (title) => {
      const a = makePage({ id: 'P1', content: title })
      const b = makePage({ id: 'P2', content: 'Bravo' })
      const result = buildMultiPageBranch([a, b], new Set(['P1']) as ReadonlySet<string>, ALL_OPEN)
      expect(result.hasStarred).toBe(true)
      expect(result.hasPages).toBe(true)
      // First header is starred with count 1, then the starred page.
      expect(result.groupedRows[0]).toMatchObject({ kind: 'header', section: 'starred', count: 1 })
      expect(result.groupedRows[1]).toMatchObject({ kind: 'page', page: { id: 'P1' } })
      // The Pages header carries count 1 (only Bravo, not Alpha).
      expect(result.groupedRows[2]).toMatchObject({ kind: 'header', section: 'pages', count: 1 })
      expect(result.groupedRows[3]).toMatchObject({ kind: 'page', page: { id: 'P2' } })
    },
  )

  it('starred-and-namespaced pages render TWICE — once in Bookmarks, once nested in Pages', () => {
    const a = makePage({ id: 'P1', content: 'work/foo' })
    const b = makePage({ id: 'P2', content: 'home' })
    const starred: ReadonlySet<string> = new Set(['P1'])
    const result = buildMultiPageBranch([a, b], starred, ALL_OPEN)
    // Starred section count = 1 (only the namespaced starred page).
    const starredHeader = result.groupedRows.find(
      (r) => r.kind === 'header' && r.section === 'starred',
    )
    expect(starredHeader).toMatchObject({ count: 1 })
    expect(outline(result.groupedRows)).toEqual([
      '== starred 1',
      'work/foo P1',
      '== pages 2',
      'v work',
      '  foo P1',
      'home P2',
    ])
  })

  it('gives a page with pages under it one row, which folds them', () => {
    const root = makePage({ id: 'P1', content: 'work' })
    const child = makePage({ id: 'P2', content: 'work/foo' })
    const flat = makePage({ id: 'P3', content: 'home' })
    const result = buildMultiPageBranch([root, child, flat], new Set(), ALL_OPEN)
    expect(outline(result.groupedRows)).toEqual(['== pages 3', 'v work P1', '  foo P2', 'home P3'])
    // The cursor stops on each of them, and Enter there opens that page.
    expect(result.filteredPages).toEqual([root, child, flat])
  })

  it('leaves a page with no title for its row to name, in the user’s language', () => {
    const untitled = makePage({ id: 'P1', content: null })
    const { groupedRows } = buildMultiPageBranch([untitled], new Set(), ALL_OPEN)
    expect(groupedRows[1]).toStrictEqual({ kind: 'page', page: untitled, pageIndex: 0, depth: 0 })
  })

  it('stops the cursor on a folder that is no page, which has none to open', () => {
    const page = makePage({ id: 'P1', content: 'work/a/b' })
    const result = buildMultiPageBranch([page], new Set(), ALL_OPEN)
    expect(outline(result.groupedRows)).toEqual(['== pages 1', 'v work', '  v a', '    b P1'])
    expect(result.filteredPages).toEqual([null, null, page])
    expect(result.pageIndexToRowIndex).toEqual([1, 2, 3])
    expect(result.groupedRows.slice(1).map((r) => 'pageIndex' in r && r.pageIndex)).toEqual([
      0, 1, 2,
    ])
  })

  it('leaves out the pages of a folded folder, unless every folder is to show', () => {
    const pages = [
      makePage({ id: 'P1', content: 'work' }),
      makePage({ id: 'P2', content: 'work/a/b' }),
      makePage({ id: 'P3', content: 'home/c' }),
    ]
    const folded = new Set(['work', 'work/a'])
    const rows = (expandAll: boolean) =>
      outline(buildMultiPageBranch(pages, new Set(), { folded, expandAll }).groupedRows)
    expect(rows(false)).toEqual(['== pages 3', '> work P1', 'v home', '  c P3'])
    expect(rows(true)).toEqual(['== pages 3', 'v work P1', '  v a', '    b P2', 'v home', '  c P3'])
  })

  it('pageIndexToRowIndex skips header rows', () => {
    const a = makePage({ id: 'P1', content: 'Alpha' })
    const b = makePage({ id: 'P2', content: 'Bravo' })
    const result = buildMultiPageBranch([a, b], new Set(['P1']) as ReadonlySet<string>, ALL_OPEN)
    // 4 rows total: [starred header, P1, pages header, P2]
    // Page index 0 → row 1, page index 1 → row 3.
    expect(result.pageIndexToRowIndex).toEqual([1, 3])
  })

  it('returns hasStarred=false hasPages=false for an empty input', () => {
    const result = buildMultiPageBranch([], new Set(), ALL_OPEN)
    expect(result.hasStarred).toBe(false)
    expect(result.hasPages).toBe(false)
    expect(result.groupedRows).toEqual([])
  })

  // The server orders the pages; a namespace root sits where its
  // first page arrived, and the flat rows keep their places around it.
  it('keeps the server order, a namespace root at its first page', () => {
    const pages = [
      makePage({ id: 'P1', content: 'zeta' }),
      makePage({ id: 'P2', content: 'work/b' }),
      makePage({ id: 'P3', content: 'alpha' }),
      makePage({ id: 'P4', content: 'work/a' }),
    ]
    const result = buildMultiPageBranch(pages, new Set(), ALL_OPEN)
    expect(outline(result.groupedRows)).toEqual([
      '== pages 4',
      'zeta P1',
      'v work',
      '  b P2',
      '  a P4',
      'alpha P3',
    ])
  })
})

describe('matchedPageCount (E7)', () => {
  it('single-page branch reports the flat page count', () => {
    const result = buildSinglePageBranch([makePage({ id: 'P1', content: 'Solo' })])
    expect(result.matchedPageCount).toBe(1)
  })

  it('empty single-page branch reports zero', () => {
    expect(buildSinglePageBranch([]).matchedPageCount).toBe(0)
  })

  it('counts each matched page once, folded away or shown twice', () => {
    const pages = [
      makePage({ id: 'P1', content: 'work/a' }),
      makePage({ id: 'P2', content: 'work/b' }),
      makePage({ id: 'P3', content: 'home' }),
      makePage({ id: 'P4', content: 'team/y' }),
    ]
    const result = buildMultiPageBranch(pages, new Set(['P4']), {
      folded: new Set(['work']),
      expandAll: false,
    })
    expect(outline(result.groupedRows)).toEqual([
      '== starred 1',
      'team/y P4',
      '== pages 4',
      '> work',
      'home P3',
      'v team',
      '  y P4',
    ])
    expect(result.matchedPageCount).toBe(4)
  })
})

describe('duplicate titles (#4709)', () => {
  /** The page of each row that shows one. */
  const reachableIds = (rows: readonly PageBrowserRow[]): string[] =>
    rows.flatMap((row) => (row.kind === 'page' ? [row.page.id] : []))

  it('gives every duplicate-title page a row of its own', () => {
    const pages = [
      makePage({ id: 'P1', content: 'Agaric' }),
      makePage({ id: 'P2', content: 'Agaric' }),
      makePage({ id: 'P3', content: 'iadm' }),
    ]
    const result = buildMultiPageBranch(pages, new Set(), ALL_OPEN)
    // Header + one row per page.
    expect(result.groupedRows.filter((r) => r.kind === 'page')).toHaveLength(3)
    expect(reachableIds(result.groupedRows).toSorted()).toEqual(['P1', 'P2', 'P3'])
  })

  it('keeps a nested duplicate reachable inside its folder', () => {
    const pages = [
      makePage({ id: 'P1', content: 'DevEx/workstations/avature' }),
      makePage({ id: 'P2', content: 'DevEx/workstations/avature' }),
    ]
    const result = buildMultiPageBranch(pages, new Set(), ALL_OPEN)
    expect(reachableIds(result.groupedRows).toSorted()).toEqual(['P1', 'P2'])
  })

  it('matchedPageCount counts DISTINCT pages, and every one of them has a row', () => {
    // The count chip and the SR result count are driven by
    // `matchedPageCount`. It was already the honest distinct count — the
    // defect was on the other side of the equation: the tree dropped
    // duplicate-title pages, so the chip promised more matches than the
    // list could show. Pin the two against each other rather than
    // restating the implementation.
    const pages = [
      makePage({ id: 'P1', content: 'Agaric' }),
      makePage({ id: 'P2', content: 'Agaric' }),
      makePage({ id: 'P3', content: 'work/dup' }),
      makePage({ id: 'P4', content: 'work/dup' }),
      makePage({ id: 'P5', content: 'work/solo' }),
    ]
    const result = buildMultiPageBranch(pages, new Set(), ALL_OPEN)
    expect(result.matchedPageCount).toBe(5)
    const ids = reachableIds(result.groupedRows)
    // Distinct — no page counted twice by the rows either.
    expect(new Set(ids).size).toBe(result.matchedPageCount)
    expect(ids).toHaveLength(result.matchedPageCount)
  })

  it('flags the duplicate flat rows so the row renderer can disambiguate them', () => {
    const pages = [
      makePage({ id: 'P1', content: 'Agaric' }),
      makePage({ id: 'P2', content: 'Agaric' }),
      makePage({ id: 'P3', content: 'iadm' }),
    ]
    const result = buildMultiPageBranch(pages, new Set(), ALL_OPEN)
    const flagFor = (id: string) =>
      result.groupedRows.find((r) => r.kind === 'page' && r.page.id === id) as
        | Extract<(typeof result.groupedRows)[number], { kind: 'page' }>
        | undefined
    expect(flagFor('P1')?.duplicateTitle).toBe(true)
    expect(flagFor('P2')?.duplicateTitle).toBe(true)
    // The unique title is NOT flagged — the cue stays off the common row.
    expect(flagFor('P3')?.duplicateTitle).toBeUndefined()
  })
})

describe('pageBrowserRowKey', () => {
  // The virtualizer keys rows with it: two rows sharing a key share one DOM
  // node and one measured size.
  it('keys every row apart, bookmarked, namespaced and duplicate titles included', async () => {
    const titles = ['a', 'b', 'a/x', 'a/x/y', 'b/', '/c', 'folder:a']
    await fc.assert(
      fc.property(
        fc.array(fc.record({ title: fc.constantFrom(...titles), starred: fc.boolean() }), {
          maxLength: 10,
        }),
        (specs) => {
          const pages = specs.map((s, i) => makePage({ id: `P${i}`, content: s.title }))
          const starred = new Set(pages.filter((_, i) => specs[i]?.starred).map((p) => p.id))
          const keys = buildMultiPageBranch(pages, starred, ALL_OPEN).groupedRows.map(
            pageBrowserRowKey,
          )
          expect(new Set(keys).size).toBe(keys.length)
        },
      ),
    )
  })
})

describe('usePageBrowserGrouping (hook)', () => {
  it('selects the single-page branch for a one-page non-namespaced vault', () => {
    const p = makePage({ id: 'P1', content: 'Solo' })
    const { result } = renderHook(() =>
      usePageBrowserGrouping({
        filteredPages: [p],
        starredIds: new Set(),
        isSinglePageVault: true,
        folders: ALL_OPEN,
      }),
    )
    // Single-page branch: no header rows.
    expect(result.current.groupedRows).toHaveLength(1)
    expect(result.current.groupedRows[0]).toMatchObject({ kind: 'page' })
    expect(result.current.hasStarred).toBe(false)
  })

  it('follows a page starred meanwhile', () => {
    const pages = [
      makePage({ id: 'P1', content: 'Alpha' }),
      makePage({ id: 'P2', content: 'Bravo' }),
    ]
    const { result, rerender } = renderHook(
      ({ starredIds }) =>
        usePageBrowserGrouping({
          filteredPages: pages,
          starredIds,
          isSinglePageVault: false,
          folders: ALL_OPEN,
        }),
      { initialProps: { starredIds: new Set<string>() } },
    )
    expect(outline(result.current.groupedRows)).toEqual(['== pages 2', 'Alpha P1', 'Bravo P2'])
    rerender({ starredIds: new Set(['P2']) })
    expect(outline(result.current.groupedRows)).toEqual([
      '== starred 1',
      'Bravo P2',
      '== pages 1',
      'Alpha P1',
    ])
  })

  it('selects the multi-page branch otherwise', () => {
    const a = makePage({ id: 'P1', content: 'Alpha' })
    const b = makePage({ id: 'P2', content: 'Bravo' })
    const { result } = renderHook(() =>
      usePageBrowserGrouping({
        filteredPages: [a, b],
        starredIds: new Set(),
        isSinglePageVault: false,
        folders: ALL_OPEN,
      }),
    )
    // Multi-page branch — pages header present.
    expect(result.current.groupedRows[0]).toMatchObject({ kind: 'header', section: 'pages' })
  })
})
