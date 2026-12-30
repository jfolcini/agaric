/**
 * Mock `run_advanced_query` FLAT-path `FilterExpr` interpreter.
 *
 * The mock now INTERPRETS the wire `FilterExpr` tree against the seeded block
 * store instead of returning an always-empty page. Two layers are covered:
 *   1. `metaRowMatchesExpr` — the pure And/Or/Not/Leaf boolean composition over
 *      the conformance-guarded per-primitive matrix (`metaRowMatchesFilter`).
 *      The per-primitive faithfulness is pinned elsewhere
 *      (`filter-primitive-conformance.test.ts`); this asserts ONLY the
 *      combinator identities (empty-And ⇒ TRUE, empty-Or ⇒ FALSE, Not ⇒
 *      complement).
 *   2. The `run_advanced_query` handler end-to-end: space scoping, the matched
 *      block rows, and keyset pagination.
 *   3. `Not` over each leaf the mock once answered with a silent `true` (#6054
 *      D2), and the leaves the advanced-query surface refuses.
 */

import { beforeEach, describe, expect, it } from 'vitest'

import { setSpace } from '@/lib/tauri-mock/__tests__/mock-store-helpers'
import {
  dispatch,
  metaRowMatchesExpr,
  metaRowMatchesFilter,
  type PageMetaRow,
} from '@/lib/tauri-mock/handlers'
import {
  blockTags,
  blocks,
  makeBlock,
  opLog,
  properties,
  propertyDefs,
  seedBlocks,
} from '@/lib/tauri-mock/seed'

const SPACE_A = 'SPACE_A'.padStart(26, '0')
const SPACE_B = 'SPACE_B'.padStart(26, '0')

/** Deterministic 26-char block id from a short numeric-ish label. */
function id(label: string): string {
  return label.padStart(26, '0')
}

/** Reset every mock store to empty (mirrors the conformance harness). */
function clearMock(): void {
  seedBlocks()
  blocks.clear()
  properties.clear()
  blockTags.clear()
  propertyDefs.clear()
  opLog.length = 0
}

/** A minimal `PageMetaRow` carrying just the priority the composition tests read. */
function rowWithPriority(rowId: string, priority: string | null): PageMetaRow {
  return {
    id: rowId,
    blockType: 'page',
    content: null,
    parentId: null,
    position: null,
    deletedAt: null,
    todoState: null,
    priority,
    dueDate: null,
    scheduledDate: null,
    pageId: rowId,
    lastModifiedAt: null,
    inboundLinkCount: 0,
    childBlockCount: 0,
    hasOutboundLink: false,
  }
}

const HIGH = { type: 'Leaf', primitive: { type: 'Priority', values: ['high'] } }
const LOW = { type: 'Leaf', primitive: { type: 'Priority', values: ['low'] } }

describe('metaRowMatchesExpr — boolean composition', () => {
  const high = rowWithPriority(id('1'), 'high')
  const low = rowWithPriority(id('2'), 'low')

  it('Leaf delegates to the per-primitive matcher', () => {
    expect(metaRowMatchesExpr(high, HIGH)).toBe(true)
    expect(metaRowMatchesExpr(low, HIGH)).toBe(false)
  })

  it('empty And is TRUE; empty Or is FALSE (engine identities)', () => {
    expect(metaRowMatchesExpr(high, { type: 'And', children: [] })).toBe(true)
    expect(metaRowMatchesExpr(high, { type: 'Or', children: [] })).toBe(false)
  })

  it('And requires every child; Or requires at least one', () => {
    expect(metaRowMatchesExpr(high, { type: 'And', children: [HIGH, LOW] })).toBe(false)
    expect(metaRowMatchesExpr(high, { type: 'Or', children: [HIGH, LOW] })).toBe(true)
    expect(metaRowMatchesExpr(low, { type: 'Or', children: [HIGH, LOW] })).toBe(true)
  })

  it('Not is the set complement', () => {
    expect(metaRowMatchesExpr(high, { type: 'Not', child: HIGH })).toBe(false)
    expect(metaRowMatchesExpr(low, { type: 'Not', child: HIGH })).toBe(true)
  })
})

describe('metaRowMatchesFilter — answers a generated filter showed wrong (#7855)', () => {
  const editedAt = (lastModifiedAt: string | null): PageMetaRow => ({
    ...rowWithPriority(id('1'), null),
    lastModifiedAt,
  })
  const between = (start: string, end: string) => ({
    type: 'LastEdited',
    spec: { type: 'Range', start, end },
  })

  it('a last-edited range ending on a day holds that whole day', () => {
    const row = editedAt(new Date(2026, 2, 1, 23, 59).toISOString())
    expect(metaRowMatchesFilter(row, between('2026-03-01', '2026-03-01'))).toBe(true)
    expect(metaRowMatchesFilter(row, between('2026-02-01', '2026-02-28'))).toBe(false)
  })

  it('a last-edited range compares instants, whatever offset they are written in', () => {
    const row = editedAt('2026-03-01T22:30:00.000Z')
    const from = '2026-03-01T00:00:00Z'
    expect(metaRowMatchesFilter(row, between(from, '2026-03-02T00:00:00+02:00'))).toBe(false)
    expect(metaRowMatchesFilter(row, between(from, '2026-03-01T23:00:00Z'))).toBe(true)
  })

  it('a block with no stamp was last edited before any day asked for', () => {
    const spec = (type: string) => ({ type: 'LastEdited', spec: { type, days: 7 } })
    expect(metaRowMatchesFilter(editedAt(null), spec('OlderThan'))).toBe(true)
    expect(metaRowMatchesFilter(editedAt(null), spec('Rolling'))).toBe(false)
  })

  it('a page name with nothing in it leaves nothing out, a block on no page included', () => {
    const onNoPage = { ...rowWithPriority(id('1'), null), blockType: 'content', pageId: null }
    const named = (pattern: string) => ({ type: 'PathGlob', pattern, exclude: false })
    expect(metaRowMatchesFilter(onNoPage, named(' , '))).toBe(true)
    expect(metaRowMatchesFilter(onNoPage, named('*'))).toBe(false)
  })
})

describe('run_advanced_query — FLAT FilterExpr interpretation', () => {
  const PAGE_A = id('A0')
  const B1 = id('B1') // high
  const B2 = id('B2') // low
  const B3 = id('B3') // high + tag T1
  const TAG_T1 = id('T1')
  const PAGE_B = id('C0')
  const B4 = id('B4') // high, but in SPACE_B

  beforeEach(() => {
    clearMock()
    // Space A: a page + three child blocks.
    blocks.set(PAGE_A, makeBlock(PAGE_A, 'page', 'Page A', null, 1))
    setSpace(PAGE_A, SPACE_A)
    for (const [blockId, priority] of [
      [B1, 'high'],
      [B2, 'low'],
      [B3, 'high'],
    ] as const) {
      const b = makeBlock(blockId, 'text', null, PAGE_A, 1)
      b['page_id'] = PAGE_A
      b['priority'] = priority
      blocks.set(blockId, b)
    }
    blockTags.set(B3, new Set([TAG_T1]))

    // Space B: a page + one high-priority block (must never leak into Space A).
    blocks.set(PAGE_B, makeBlock(PAGE_B, 'page', 'Page B', null, 1))
    setSpace(PAGE_B, SPACE_B)
    const b4 = makeBlock(B4, 'text', null, PAGE_B, 1)
    b4['page_id'] = PAGE_B
    b4['priority'] = 'high'
    blocks.set(B4, b4)
  })

  function runIds(filter: Record<string, unknown> | undefined): string[] {
    const res = dispatch('run_advanced_query', {
      request: { spaceId: SPACE_A, ...(filter ? { filter } : {}) },
    }) as { rows: Array<Record<string, unknown>> }
    return res.rows.map((r) => r['id'] as string).toSorted()
  }

  it('a filterless query returns every block in the space (incl. the page)', () => {
    expect(runIds(undefined)).toEqual([PAGE_A, B1, B2, B3].toSorted())
  })

  it('scopes to the requested space (Space B blocks never appear)', () => {
    expect(runIds(undefined)).not.toContain(B4)
  })

  // #3821 defect 1 — `blockType` on the row the `FilterExpr` interpreter
  // evaluates against must mirror the block's REAL `block_type`, not a
  // hardcoded `'page'` constant (which made `BlockType` a no-op: every row
  // compared equal to the filter's `'page'` value regardless of its actual
  // type). PAGE_A is a `page`; B1/B2/B3 are `text` children.
  it('a BlockType leaf filters to matching blocks (not a no-op over block_type)', () => {
    expect(runIds({ type: 'Leaf', primitive: { type: 'BlockType', values: ['page'] } })).toEqual([
      PAGE_A,
    ])
    expect(runIds({ type: 'Leaf', primitive: { type: 'BlockType', values: ['text'] } })).toEqual(
      [B1, B2, B3].toSorted(),
    )
    // No `values: ['tag']` leg: the space seeds no `tag` block, so it returns
    // `[]` with AND without the fix — decoration, not coverage. (A
    // page/text PARTITION assertion is vacuous here for the same reason:
    // under the bug `['page']` matches all four and `['text']` matches none,
    // so the union still equals the filterless set. Both legs above are
    // individually discriminating, which is what actually pins the fix.)
  })

  it('a Priority leaf filters to matching blocks', () => {
    expect(runIds({ type: 'Leaf', primitive: { type: 'Priority', values: ['high'] } })).toEqual(
      [B1, B3].toSorted(),
    )
  })

  it('And intersects a priority leaf with a tag leaf', () => {
    expect(
      runIds({
        type: 'And',
        children: [
          { type: 'Leaf', primitive: { type: 'Priority', values: ['high'] } },
          { type: 'Leaf', primitive: { type: 'Tag', tag: TAG_T1 } },
        ],
      }),
    ).toEqual([B3])
  })

  it('Or unions two leaves', () => {
    expect(
      runIds({
        type: 'Or',
        children: [
          { type: 'Leaf', primitive: { type: 'Priority', values: ['low'] } },
          { type: 'Leaf', primitive: { type: 'Tag', tag: TAG_T1 } },
        ],
      }),
    ).toEqual([B2, B3].toSorted())
  })

  it('Not returns the complement within the space', () => {
    // Not(priority=high) ⇒ the page (null priority) + the low block.
    expect(
      runIds({
        type: 'Not',
        child: { type: 'Leaf', primitive: { type: 'Priority', values: ['high'] } },
      }),
    ).toEqual([PAGE_A, B2].toSorted())
  })

  it('keyset-paginates over the id order', () => {
    const page1 = dispatch('run_advanced_query', {
      request: { spaceId: SPACE_A, limit: 2 },
    }) as {
      rows: Array<Record<string, unknown>>
      hasMore: boolean
      nextCursor: string | null
      totalCount: number | null
    }
    expect(page1.rows).toHaveLength(2)
    expect(page1.hasMore).toBe(true)
    expect(page1.nextCursor).not.toBeNull()
    expect(page1.totalCount).toBe(4)

    const page2 = dispatch('run_advanced_query', {
      request: { spaceId: SPACE_A, limit: 2, cursor: page1.nextCursor },
    }) as { rows: Array<Record<string, unknown>>; hasMore: boolean; totalCount: number | null }
    expect(page2.rows).toHaveLength(2)
    expect(page2.hasMore).toBe(false)
    expect(page2.totalCount).toBeNull()

    // The two pages together cover the full filtered set with no overlap.
    const all = [...page1.rows, ...page2.rows].map((r) => r['id'] as string).toSorted()
    expect(all).toEqual([PAGE_A, B1, B2, B3].toSorted())
  })
})

describe('run_advanced_query — Not over every leaf it admits (#6054 D2)', () => {
  const PAGE = id('P0')
  const PARENT = id('P1') // TODO, parent of CHILD
  const CHILD = id('P2')
  const LINKER = id('P3') // links to CHILD
  // A literal ULID dated 2025-06-15; the padded ids date to the epoch.
  const DATED = '01JXRE5J000000000000000001'

  beforeEach(() => {
    clearMock()
    blocks.set(PAGE, makeBlock(PAGE, 'page', 'Page', null, 1))
    setSpace(PAGE, SPACE_A)
    for (const [blockId, parent, content] of [
      [PARENT, PAGE, 'parent'],
      [CHILD, PARENT, 'child'],
      [LINKER, PAGE, `see [[${CHILD}]]`],
      [DATED, PAGE, 'dated'],
    ] as const) {
      const b = makeBlock(blockId, 'content', content, parent, 1)
      b['page_id'] = PAGE
      blocks.set(blockId, b)
    }
    ;(blocks.get(PARENT) as Record<string, unknown>)['todo_state'] = 'TODO'
  })

  function runIds(filter: Record<string, unknown>): string[] {
    const res = dispatch('run_advanced_query', {
      request: { spaceId: SPACE_A, filter },
    }) as { rows: Array<Record<string, unknown>> }
    return res.rows.map((r) => r['id'] as string).toSorted()
  }

  const leaf = (primitive: Record<string, unknown>) => ({ type: 'Leaf', primitive })
  const not = (child: Record<string, unknown>) => ({ type: 'Not', child })

  it('Created refuses a bound that is not a date, under a Not too', () => {
    expect(() => runIds(not(leaf({ type: 'Created', after: '2025-13-01', before: null })))).toThrow(
      expect.objectContaining({ kind: 'validation', code: 'InvalidDateFilter' }),
    )
  })

  it('metaRowMatchesFilter refuses a Search-only leaf rather than matching every row', () => {
    expect(() => metaRowMatchesFilter(rowWithPriority(PAGE, null), { type: 'Regex' })).toThrow(
      expect.objectContaining({ kind: 'validation', code: 'InvalidFilter' }),
    )
  })

  it('LinkedFrom a page matches what a live block on it links to, not a trashed one (#7343)', () => {
    // The title row, a child (LINKER → CHILD) and a grandchild each hold a link.
    ;(blocks.get(PAGE) as Record<string, unknown>)['content'] = `Page [[${LINKER}]]`
    ;(blocks.get(CHILD) as Record<string, unknown>)['content'] = `see [[${DATED}]]`
    const TRASHED = id('P4')
    const trashed = makeBlock(TRASHED, 'content', `see [[${PARENT}]]`, PAGE, 2)
    trashed['page_id'] = PAGE
    trashed['deleted_at'] = '2026-01-01T00:00:00Z'
    blocks.set(TRASHED, trashed)
    expect(runIds(leaf({ type: 'LinkedFrom', source: PAGE }))).toEqual(
      [CHILD, DATED, LINKER].toSorted(),
    )
  })

  it('a block left live on a trashed page is on no page that passes a filter', () => {
    const page = makeBlock(id('P'), 'page', 'Gone', null, 0)
    const child = makeBlock(id('C'), 'content', 'still here', id('P'), 0)
    blocks.set(id('P'), page)
    blocks.set(id('C'), child)
    setSpace(id('P'), SPACE_A)
    setSpace(id('C'), SPACE_A)
    const onAPage = leaf({
      type: 'Related',
      by: { type: 'Page' },
      matcher: leaf({ type: 'BlockType', values: ['page'] }),
    })
    expect(runIds(onAPage)).toContain(id('C'))
    page['deleted_at'] = '2026-01-01T00:00:00Z'
    expect(runIds(onAPage)).not.toContain(id('C'))
  })

  it('a link to a page moved to another space passes no filter on that page', () => {
    const link = makeBlock(id('L'), 'content', `see [[${id('P')}]]`, null, 0)
    blocks.set(id('P'), makeBlock(id('P'), 'page', 'Moved', null, 0))
    blocks.set(id('L'), link)
    setSpace(id('P'), SPACE_A)
    setSpace(id('L'), SPACE_A)
    const linksToAPage = leaf({
      type: 'Related',
      by: { type: 'LinksTo' },
      matcher: { type: 'And', children: [] },
    })
    expect(runIds(linksToAPage)).toEqual([id('L')])
    setSpace(id('P'), SPACE_B)
    expect(runIds(linksToAPage)).toEqual([])
  })

  it('a tag is on no page, whatever it holds as its page id', () => {
    const tag = makeBlock(id('T'), 'tag', 'work', null, 9)
    tag['page_id'] = id('T')
    blocks.set(id('T'), tag)
    setSpace(id('T'), SPACE_A)
    const onAPage = leaf({
      type: 'Related',
      by: { type: 'Page' },
      matcher: { type: 'And', children: [] },
    })
    expect(runIds(leaf({ type: 'BlockType', values: ['tag'] }))).toEqual([id('T')])
    expect(runIds(onAPage)).toEqual([PAGE, PARENT, CHILD, LINKER, DATED].toSorted())
  })

  it('a parent asked for as a template brings the blocks of template pages in', () => {
    const template = { type: 'HasProperty', key: 'template', predicate: { type: 'Exists' } }
    properties.set(PAGE, new Map([['template', { value_text: 'true' }]]))
    expect(runIds(leaf({ type: 'ChildOf', parent: PAGE }))).toEqual([])
    expect(runIds(leaf({ type: 'HasParentMatching', matcher: leaf(template) }))).toContain(PARENT)
  })

  it('a page whose template property says false is no template', () => {
    properties.set(PAGE, new Map([['template', { value_text: 'false' }]]))
    expect(runIds(leaf({ type: 'ChildOf', parent: PAGE }))).toContain(PARENT)
  })

  it('a journal template hides its tasks and keeps its notes', () => {
    properties.set(PAGE, new Map([['journal-template', { value_text: 'true' }]]))
    const onPage = leaf({ type: 'ChildOf', parent: PAGE })
    expect(runIds(onPage)).toEqual([LINKER, DATED].toSorted())
    const named = { type: 'HasProperty', key: 'journal-template', predicate: { type: 'Exists' } }
    expect(runIds({ type: 'Or', children: [onPage, leaf(named)] })).toEqual(
      [PAGE, PARENT, LINKER, DATED].toSorted(),
    )
  })

  it('asking for blocks with no template property leaves the templates out', () => {
    properties.set(PAGE, new Map([['template', { value_text: 'true' }]]))
    const none = { type: 'HasProperty', key: 'template', predicate: { type: 'NotExists' } }
    expect(runIds(leaf(none))).toEqual([])
    const some = { type: 'HasProperty', key: 'template', predicate: { type: 'Exists' } }
    expect(runIds({ type: 'Not', child: leaf(some) })).toEqual([])
    expect(runIds({ type: 'Not', child: leaf(none) })).toEqual([PAGE])
  })

  it('a page saved as a view is in no query or search command', () => {
    properties.set(PAGE, new Map([['saved_view', { value_text: '{}' }]]))
    const everything = { type: 'And', children: [] }
    expect(runIds(everything)).not.toContain(PAGE)
    const idsFrom = (command: string, args: object) =>
      (dispatch(command, args) as { items: Array<{ id: string }> }).items.map((b) => b.id)
    const queried = idsFrom('filtered_blocks_query', {
      scope: { kind: 'active', space_id: SPACE_A },
    })
    expect(queried).toContain(PARENT)
    expect(queried).not.toContain(PAGE)
    const search = {
      query: blocks.get(PAGE)?.['content'],
      filter: { scope: { kind: 'all_spaces' } },
    }
    expect(idsFrom('search_blocks', search)).toEqual([])
    properties.delete(PAGE)
    expect(idsFrom('search_blocks', search)).toEqual([PAGE])
  })

  it('filtered_blocks_query finds a text in another case', () => {
    properties.set(PARENT, new Map([['series', { key: 'series', value_text: 'Dune' }]]))
    const { items } = dispatch('filtered_blocks_query', {
      propertyFilters: [{ key: 'series', operator: 'eq', valueText: 'DUNE' }],
      scope: { kind: 'active', space_id: SPACE_A },
    }) as { items: Array<Record<string, unknown>> }
    expect(items.map((b) => b['id'])).toEqual([PARENT])
  })

  it('a tag in the Trash is no longer one the text names', () => {
    const tag = '01KE70EHG00000000000000T01'
    const block = '01KE70EHG00000000000000B01'
    const tagRow = makeBlock(tag, 'tag', 'work', null, 9)
    blocks.set(tag, tagRow)
    blocks.set(block, makeBlock(block, 'content', `on #[${tag}]`, PAGE, 9))
    setSpace(tag, SPACE_A)
    setSpace(block, SPACE_A)
    const tagged = leaf({ type: 'TagOrRef', tag })
    expect(runIds(tagged)).toEqual([block])
    tagRow['deleted_at'] = '2026-01-01T00:00:00Z'
    expect(runIds(tagged)).toEqual([])
  })

  it('refuses a leaf the surface does not admit, under a Not and inside a matcher', () => {
    const invalidFilter = expect.objectContaining({ kind: 'validation', code: 'InvalidFilter' })
    expect(() => runIds(not(leaf({ type: 'Regex', pattern: 'x' })))).toThrow(invalidFilter)
    expect(() =>
      runIds(leaf({ type: 'HasParentMatching', matcher: leaf({ type: 'Orphan' }) })),
    ).toThrow(invalidFilter)
  })
})
