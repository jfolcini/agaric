import { describe, expect, it } from 'vitest'

import { viewQueryBlock, type ViewQueryBlock } from '@/components/AdvancedQuery/view-query-block'
import { needsBlockPath } from '@/editor/extensions/html-paste'
import { parseLine, serialize } from '@/editor/markdown-serializer'
import type { FilterExpr, FilterPrimitive } from '@/lib/bindings'
import { decodeInlineQueryPayload } from '@/lib/inline-query-spec'
import { unescapeQueryText } from '@/lib/query-text'
import type { SavedQuerySpec } from '@/stores/advancedQuery'

const TODO: FilterPrimitive = { type: 'State', values: ['TODO'], is_null: false, exclude: false }
const leaf = (primitive: FilterPrimitive): FilterExpr => ({ type: 'Leaf', primitive })
const all = (...children: FilterExpr[]): FilterExpr => ({ type: 'And', children })
/** An age only the coded form can name. */
const OLD = all(leaf({ type: 'LastEdited', spec: { type: 'OlderThan', days: 45 } }))

const view = (spec: Partial<SavedQuerySpec>): SavedQuerySpec => ({
  filter: all(leaf(TODO)),
  sort: [],
  fulltext: '',
  group_by: null,
  aggregates: [],
  ...spec,
})

/** The block of a view that fits in one. */
function blockOf(payload: unknown): ViewQueryBlock {
  const block = viewQueryBlock(payload)
  if (typeof block === 'string') throw new Error(block)
  return block
}

/** What a `v2:` line holds. */
const coded = (line: string | undefined) =>
  decodeInlineQueryPayload(line?.slice('{{query '.length, -2) ?? '')

/** The query a block reads once `line` is pasted, which reads it as Markdown (`pasteOneLine`). */
function pastedQuery(line: string | undefined): string {
  if (line === undefined || needsBlockPath(line)) return 'rewritten by the block path'
  const stored = serialize({
    type: 'doc',
    content: [{ type: 'paragraph', content: parseLine(line) }],
  })
  return unescapeQueryText(stored.slice('{{query '.length, -2))
}

const property = (value: string): FilterExpr =>
  all(
    leaf({
      type: 'HasProperty',
      key: 'fn',
      predicate: { type: 'Eq', value: { type: 'Text', value } },
    }),
  )

describe('viewQueryBlock', () => {
  it('writes conditions the search syntax can say as readable text, words first', () => {
    expect(blockOf(view({}))).toEqual({ line: '{{query state:TODO}}', leftOut: [] })
    expect(blockOf(view({ fulltext: 'budget' }))).toEqual({
      line: '{{query budget state:TODO}}',
      leftOut: [],
    })
    expect(blockOf(view({ filter: all(), fulltext: '"annual budget"' })).line).toBe(
      '{{query "annual budget"}}',
    )
  })

  it('keeps the date the view has', () => {
    const filter = all(leaf({ type: 'DueDate', predicate: { type: 'On', date: '2026-01-05' } }))
    expect(blockOf(view({ filter })).line).toBe('{{query due:2026-01-05}}')
  })

  it.each<[string, FilterExpr]>([
    ['{{query NOT state:TODO}}', all({ type: 'Not', child: leaf(TODO) })],
    [
      '{{query links-to:[[01ARZ3NDEKTSV4RRFFQ69G5FAV]]}}',
      all(leaf({ type: 'LinksTo', target: '01ARZ3NDEKTSV4RRFFQ69G5FAV' })),
    ],
  ])('writes %s as text', (line, filter) => {
    expect(blockOf(view({ filter })).line).toBe(line)
  })

  it.each<[string, FilterExpr]>([
    ['an age without a word', OLD],
    [
      'a value with quotes',
      all(
        leaf({
          type: 'HasProperty',
          key: 'k',
          predicate: { type: 'Eq', value: { type: 'Text', value: 'a "b" c' } },
        }),
      ),
    ],
    ['no condition at all', all()],
  ])('writes %s in the coded form', (_name, filter) => {
    const block = blockOf(view({ filter }))
    expect(block.line).toMatch(/^\{\{query v2:[\w-]+\}\}$/)
    expect(coded(block.line)).toEqual({ filter, table: false })
    expect(block.leftOut).toEqual([])
  })

  const RATING: SavedQuerySpec['sort'] = [
    { source: { type: 'Property', key: 'rating' }, desc: true },
  ]
  const CREATED: SavedQuerySpec['sort'] = [{ source: { type: 'Column', name: 'created' } }]

  it('carries the table, its columns, order and filters as words', () => {
    const table: Partial<SavedQuerySpec> = {
      view: 'table',
      columns: ['rating', 'due_date'],
      sort: RATING,
      filters: [{ column: 'rating', op: 'gte', values: ['4'] }],
    }
    expect(blockOf(view({ ...table, fulltext: 'budget' }))).toEqual({
      line: '{{query budget state:TODO table:true filters:rating:gte:4 columns:rating,due_date sort:rating:desc}}',
      leftOut: [],
    })
    // No columns at all is a choice too, not the ones the rows hold.
    expect(blockOf(view({ view: 'table', columns: [] })).line).toBe(
      '{{query state:TODO table:true columns:}}',
    )
    expect(coded(blockOf(view({ ...table, filter: OLD })).line)).toEqual({
      filter: OLD,
      table: true,
      columns: table.columns,
      sort: RATING,
      filters: table.filters,
    })
  })

  it('keeps what only the coded form holds, and beside search words says it is gone', () => {
    const named: Partial<SavedQuerySpec> = {
      columns: ['first, last', 'rating'],
      view: 'table',
      sort: CREATED,
    }
    expect(coded(blockOf(view(named)).line)).toEqual({
      filter: all(leaf(TODO)),
      table: true,
      columns: named.columns,
      sort: CREATED,
    })
    expect(blockOf(view({ ...named, fulltext: 'budget' }))).toEqual({
      line: '{{query budget state:TODO table:true}}',
      leftOut: ['columns', 'order'],
    })
  })

  it('keeps an order by relevance only beside the words it goes by', () => {
    const sort: SavedQuerySpec['sort'] = [{ source: { type: 'Relevance' }, desc: true }]
    expect(coded(blockOf(view({ sort })).line)).toEqual({ filter: all(leaf(TODO)), table: false })
    expect(blockOf(view({ sort, fulltext: 'budget' })).leftOut).toEqual(['order'])
  })

  it('says nothing of best-first, the order words have anyway', () => {
    const sort: SavedQuerySpec['sort'] = [{ source: { type: 'Relevance' }, desc: false }]
    expect(blockOf(view({ sort, fulltext: 'budget' }))).toEqual({
      line: '{{query budget state:TODO}}',
      leftOut: [],
    })
  })

  it('keeps words that look like a filter of the headings', () => {
    expect(blockOf(view({ filter: all(), fulltext: '"a filters:b c"' })).line).toBe(
      '{{query "a filters:b c"}}',
    )
  })

  it('says nothing of the groups a table does not show', () => {
    expect(blockOf(view({ view: 'table', group_by: { key: { type: 'State' } } })).leftOut).toEqual(
      [],
    )
  })

  it('names the groups, summaries and board it leaves out, and keeps the filter', () => {
    const group_by: SavedQuerySpec['group_by'] = { key: { type: 'State' } }
    const aggregates: SavedQuerySpec['aggregates'] = [{ op: 'count', target: null }]
    const everything = { group_by, aggregates, view: 'board' } as const
    const named = (part: Partial<SavedQuerySpec>) => blockOf(view(part))
    expect(named({ group_by }).leftOut).toEqual(['groups'])
    expect(named({ aggregates }).leftOut).toEqual(['summaries'])
    expect(named(everything)).toEqual({
      line: '{{query state:TODO}}',
      leftOut: ['groups', 'summaries', 'board'],
    })
    expect(named({ ...everything, filter: OLD }).leftOut).toHaveLength(3)
  })

  it('has no line for words beside conditions only the coded form holds', () => {
    expect(viewQueryBlock(view({ filter: OLD, fulltext: 'budget' }))).toBe('copyUnfit')
    expect(blockOf(view({ filter: OLD, fulltext: '  ' })).line).toContain('v2:')
  })

  it.each([
    '__init__',
    '_draft_',
    '$$x$$',
    '**bold** plan',
    'a*b*c',
    'https://a.b/_x_',
    '`code`',
    '^^x^^',
    '<https://a.b>',
  ])('keeps the words %s through a paste', (fulltext) => {
    const block = blockOf(view({ filter: all(), fulltext }))
    expect(pastedQuery(block.line)).toBe(fulltext)
  })

  it('writes a tag as its chip', () => {
    const tag = '01ARZ3NDEKTSV4RRFFQ69G5FAV'
    expect(blockOf(view({ filter: all(leaf({ type: 'Tag', tag })) })).line).toBe(
      `{{query #[${tag}]}}`,
    )
  })

  it('keeps a value that holds Markdown through a paste, as readable text', () => {
    const block = blockOf(view({ filter: property('__init__.py') }))
    expect(block.line).toBe(String.raw`{{query prop:fn=\_\_init\_\_.py}}`)
    expect(pastedQuery(block.line)).toBe('prop:fn=__init__.py')
  })

  it('writes a value naming a page, which a paste makes a link, in the coded form, and has no line for such words', () => {
    const filter = property('[[Quick]]')
    expect(coded(blockOf(view({ filter })).line)).toEqual({ filter, table: false })
    expect(viewQueryBlock(view({ filter: all(), fulltext: '[[Quick]]' }))).toBe('copyUnfitWords')
  })

  it('names the words when they fit in no block, whatever conditions stand beside them', () => {
    const conditions = all(
      leaf({ type: 'State', values: ['TODO'], is_null: false, exclude: false }),
    )
    for (const filter of [conditions, OLD]) {
      expect(viewQueryBlock(view({ filter, fulltext: '[[Quick]]' }))).toBe('copyUnfitWords')
      expect(viewQueryBlock(view({ filter, fulltext: 'state:TODO' }))).toBe('copyUnfitWords')
    }
  })

  it('has no line for search words that read as a filter', () => {
    expect(viewQueryBlock(view({ filter: all(), fulltext: 'state:TODO' }))).toBe('copyUnfitWords')
  })

  it('reads a view from before boards, and one with nothing but its filter', () => {
    const { view: _none, ...before } = view({ group_by: { key: { type: 'State' } } })
    expect(blockOf(before).leftOut).toEqual(['groups'])
    expect(blockOf({ filter: all(leaf(TODO)) })).toEqual({
      line: '{{query state:TODO}}',
      leftOut: [],
    })
  })

  it('throws on a view that cannot be read, as opening it does', () => {
    expect(() => blockOf({ sort: [] })).toThrow('missing a valid filter')
    expect(() => blockOf(null)).toThrow('missing a valid filter')
  })
})
