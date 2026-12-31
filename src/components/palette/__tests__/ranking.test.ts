/**
 * Unit tests for `mergeAndRankGroups` extracted from CommandPalette.tsx.
 * The component-level CommandPalette.test.tsx already exercises
 * caps + surplus through the rendered DOM; these tests pin the pure
 * merge/rank/cap/score behaviour directly so a regression surfaces here
 * without a full React render.
 */

import { describe, expect, it } from 'vitest'

import { mergeAndRankGroups } from '@/components/palette/ranking'
import type { SearchBlockRow } from '@/lib/bindings'

function pageRow(id: string, content: string): SearchBlockRow {
  return {
    id,
    block_type: 'page',
    content,
    parent_id: null,
    page_id: null,
    position: 0,
    deleted_at: null,
    todo_state: null,
    priority: null,
    due_date: null,
    scheduled_date: null,
    snippet: null,
    match_offsets: [],
  } as SearchBlockRow
}

function blockRow(id: string, content: string, pageId: string): SearchBlockRow {
  return {
    id,
    block_type: 'content',
    content,
    parent_id: null,
    page_id: pageId,
    position: 0,
    deleted_at: null,
    todo_state: null,
    priority: null,
    due_date: null,
    scheduled_date: null,
    snippet: null,
    match_offsets: [],
  } as SearchBlockRow
}

describe('mergeAndRankGroups', () => {
  it('seeds a page-name-match group from each pages-partition row', () => {
    const out = mergeAndRankGroups([pageRow('P1', 'Home')], [], 'home', {})
    expect(out).toHaveLength(1)
    expect(out[0]?.pageId).toBe('P1')
    expect(out[0]?.hasPageNameMatch).toBe(true)
    expect(out[0]?.matches).toHaveLength(0)
  })

  it('attaches block hits to the group keyed by page_id', () => {
    const out = mergeAndRankGroups(
      [pageRow('P1', 'Home')],
      [blockRow('B1', 'a hit', 'P1')],
      'hit',
      {},
    )
    expect(out).toHaveLength(1)
    expect(out[0]?.matches.map((m) => m.id)).toEqual(['B1'])
  })

  it('seeds a content-only group when no page row exists for a block', () => {
    const out = mergeAndRankGroups([], [blockRow('B1', 'orphan', 'P9')], 'orphan', {})
    expect(out).toHaveLength(1)
    expect(out[0]?.pageId).toBe('P9')
    expect(out[0]?.hasPageNameMatch).toBe(false)
    expect(out[0]?.pageTitle).toBe('Untitled')
  })

  // A block row names only its page; the caller knows the page's title.
  it("titles a content-only group from the caller's page titles", () => {
    const out = mergeAndRankGroups([], [blockRow('B1', 'orphan', 'P9')], 'orphan', {
      P9: '2026-11-25',
    })
    expect(out[0]?.pageTitle).toBe('2026-11-25')
    expect(out[0]?.hasPageNameMatch).toBe(false)
  })

  it('caps matches per group at 2 and reports surplus', () => {
    const blocks = [
      blockRow('B1', 'one', 'P1'),
      blockRow('B2', 'two', 'P1'),
      blockRow('B3', 'three', 'P1'),
      blockRow('B4', 'four', 'P1'),
    ]
    const out = mergeAndRankGroups([pageRow('P1', 'Home')], blocks, 'home', {})
    expect(out[0]?.matches).toHaveLength(2)
    expect(out[0]?.surplus).toBe(2)
  })

  it('caps the number of page-groups at 8', () => {
    const pages = Array.from({ length: 12 }, (_, i) => pageRow(`P${i}`, `Page ${i}`))
    const out = mergeAndRankGroups(pages, [], 'page', {})
    expect(out).toHaveLength(8)
  })

  it('orders by the 4-band rule: exact title outranks prefix outranks contains', () => {
    const pages = [
      pageRow('CONTAINS', 'xx report yy'),
      pageRow('EXACT', 'report'),
      pageRow('PREFIX', 'report card'),
    ]
    const out = mergeAndRankGroups(pages, [], 'report', {})
    expect(out.map((g) => g.pageId)).toEqual(['EXACT', 'PREFIX', 'CONTAINS'])
  })

  it('ranks a page by the better of its title and its alias, and names the alias', () => {
    const alias = { id: 'GIFTS', alias: 'Xmas', title: 'Christmas presents' }
    const out = mergeAndRankGroups(
      [pageRow('PARTY', 'Xmas party'), pageRow('GIFTS', 'Christmas presents')],
      [],
      'xmas',
      {},
      [alias],
    )
    expect(out.map((g) => [g.pageId, g.alias])).toEqual([
      ['GIFTS', 'Xmas'],
      ['PARTY', undefined],
    ])
    // A page nothing else found has its alias's title.
    const [alone] = mergeAndRankGroups([], [], 'xmas', {}, [alias])
    expect(alone).toMatchObject({ pageId: 'GIFTS', pageTitle: 'Christmas presents', matches: [] })
    // An alias never ranks its page below its own title.
    const byTitle = mergeAndRankGroups(
      [pageRow('OTHER', 'Christmas presents list'), pageRow('GIFTS', 'Christmas presents')],
      [],
      'christmas presents',
      {},
      [alias],
    )
    expect(byTitle.map((g) => g.pageId)).toEqual(['GIFTS', 'OTHER'])
  })

  it('ranks a page in a folder by its own name too', () => {
    const out = mergeAndRankGroups(
      [pageRow('HOLDS', 'Old recipes list'), pageRow('LEAF', 'Home/Recipes')],
      [],
      'recipes',
      {},
    )
    expect(out.map((g) => g.pageId)).toEqual(['LEAF', 'HOLDS'])
  })

  it('keeps a page of the very name before those that have it in a folder', () => {
    const inFolders = Array.from({ length: 8 }, (_, i) => pageRow(`C${i}`, `Client ${i}/HR`))
    const recent = new Set(['C0'])
    for (const whole of [pageRow('HR', 'HR'), pageRow('HR', 'hr')]) {
      const out = mergeAndRankGroups([...inFolders, whole], [], 'hr', {}, [], recent)
      expect(out.map((g) => g.pageId).slice(0, 2)).toEqual(['HR', 'C0'])
    }
    const aliased = [{ id: 'STAFF', alias: 'HR', title: 'Staff' }]
    const out = mergeAndRankGroups(inFolders, [], 'hr', {}, aliased)
    expect(out[0]?.pageId).toBe('STAFF')
  })

  it('puts a recent page before the others it matches as well as, and no higher', () => {
    const rows = ['Road', 'Roads', 'Roadmap for the year', 'The road'].map((title) =>
      pageRow(title, title),
    )
    const order = (recent: string[]) =>
      mergeAndRankGroups(rows, [], 'road', {}, [], new Set(recent)).map((g) => g.pageId)
    expect(order([])).toEqual(['Road', 'Roads', 'Roadmap for the year', 'The road'])
    expect(order(['Roadmap for the year', 'The road'])).toEqual([
      'Road',
      'Roadmap for the year',
      'Roads',
      'The road',
    ])
  })

  it('ranks a title as if neither it nor the text had marks, unless the marks are all there is', () => {
    const first = (titles: string[], query: string) =>
      mergeAndRankGroups(
        titles.map((title) => pageRow(title, title)),
        [],
        query,
        {},
      )[0]?.pageId
    expect(first(['whats nexus', "What's next?"], 'whats next')).toBe("What's next?")
    expect(first(['Nodejs notes', 'Node.js'], 'nodejs')).toBe('Node.js')
    expect(first(['C', 'C++'], 'c++')).toBe('C++')
  })

  it('promotes a page row to title-match when a block row preceded it', () => {
    // Block hits for P1 arrive first (content-only group), then the
    // page-title row promotes the same group to hasPageNameMatch.
    const out = mergeAndRankGroups(
      [pageRow('P1', 'Home')],
      [blockRow('B1', 'body', 'P1')],
      'home',
      {},
    )
    expect(out[0]?.hasPageNameMatch).toBe(true)
    expect(out[0]?.pageTitle).toBe('Home')
  })
})
