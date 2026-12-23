import { describe, expect, it } from 'vitest'

import { viewQueryBlock } from '@/components/AdvancedQuery/view-query-block'
import { needsBlockPath } from '@/editor/extensions/html-paste'
import { parseLine, serialize } from '@/editor/markdown-serializer'
import type { FilterExpr, FilterPrimitive } from '@/lib/bindings'
import { decodeInlineQueryPayload } from '@/lib/inline-query-spec'
import { unescapeQueryText } from '@/lib/query-text'
import type { SavedQuerySpec } from '@/stores/advancedQuery'

const TODO: FilterPrimitive = { type: 'State', values: ['TODO'], is_null: false, exclude: false }
const leaf = (primitive: FilterPrimitive): FilterExpr => ({ type: 'Leaf', primitive })
const all = (...children: FilterExpr[]): FilterExpr => ({ type: 'And', children })
const NOT_TODO = all({ type: 'Not', child: leaf(TODO) })

const view = (spec: Partial<SavedQuerySpec>): SavedQuerySpec => ({
  filter: all(leaf(TODO)),
  sort: [],
  fulltext: '',
  group_by: null,
  aggregates: [],
  ...spec,
})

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
    expect(viewQueryBlock(view({}))).toEqual({ line: '{{query state:TODO}}', leftOut: [] })
    expect(viewQueryBlock(view({ fulltext: 'budget' }))).toEqual({
      line: '{{query budget state:TODO}}',
      leftOut: [],
    })
    expect(viewQueryBlock(view({ filter: all(), fulltext: '"annual budget"' }))?.line).toBe(
      '{{query "annual budget"}}',
    )
  })

  it('keeps the date the view has', () => {
    const filter = all(leaf({ type: 'DueDate', predicate: { type: 'On', date: '2026-01-05' } }))
    expect(viewQueryBlock(view({ filter }))?.line).toBe('{{query due:2026-01-05}}')
  })

  it.each<[string, FilterExpr]>([
    ['a not', NOT_TODO],
    [
      'a span of dates',
      all(
        leaf({
          type: 'DueDate',
          predicate: { type: 'Between', from: '2026-01-01', to: '2026-01-05' },
        }),
      ),
    ],
    ['links to a page', all(leaf({ type: 'LinksTo', target: '01ARZ3NDEKTSV4RRFFQ69G5FAV' }))],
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
    const block = viewQueryBlock(view({ filter }))
    expect(block?.line).toMatch(/^\{\{query v2:[\w-]+\}\}$/)
    expect(coded(block?.line)).toEqual({ filter, table: false })
    expect(block?.leftOut).toEqual([])
  })

  it('names the order, groups, summaries and board it leaves out, and keeps the filter', () => {
    const sort: SavedQuerySpec['sort'] = [{ source: { type: 'Column', name: 'created' } }]
    const group_by: SavedQuerySpec['group_by'] = { key: { type: 'State' } }
    const aggregates: SavedQuerySpec['aggregates'] = [{ op: 'count', target: null }]
    const everything = { sort, group_by, aggregates, view: 'board' } as const
    const named = (part: Partial<SavedQuerySpec>) => viewQueryBlock(view(part))
    expect(named({ sort })?.leftOut).toEqual(['order'])
    expect(named({ group_by })?.leftOut).toEqual(['groups'])
    expect(named({ aggregates })?.leftOut).toEqual(['summaries'])
    expect(named(everything)).toEqual({
      line: '{{query state:TODO}}',
      leftOut: ['order', 'groups', 'summaries', 'board'],
    })
    expect(named({ ...everything, filter: NOT_TODO })?.leftOut).toHaveLength(4)
  })

  it('has no line for words beside conditions only the coded form holds', () => {
    expect(viewQueryBlock(view({ filter: NOT_TODO, fulltext: 'budget' }))).toBeNull()
    expect(viewQueryBlock(view({ filter: NOT_TODO, fulltext: '  ' }))).not.toBeNull()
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
    const block = viewQueryBlock(view({ filter: all(), fulltext }))
    expect(pastedQuery(block?.line)).toBe(fulltext)
  })

  it('writes a tag as its chip', () => {
    const tag = '01ARZ3NDEKTSV4RRFFQ69G5FAV'
    expect(viewQueryBlock(view({ filter: all(leaf({ type: 'Tag', tag })) }))?.line).toBe(
      `{{query #[${tag}]}}`,
    )
  })

  it('keeps a value that holds Markdown through a paste, as readable text', () => {
    const block = viewQueryBlock(view({ filter: property('__init__.py') }))
    expect(block?.line).toBe(String.raw`{{query prop:fn=\_\_init\_\_.py}}`)
    expect(pastedQuery(block?.line)).toBe('prop:fn=__init__.py')
  })

  it('writes a value naming a page, which a paste makes a link, in the coded form, and has no line for such words', () => {
    const filter = property('[[Quick]]')
    expect(coded(viewQueryBlock(view({ filter }))?.line)).toEqual({ filter, table: false })
    expect(viewQueryBlock(view({ filter: all(), fulltext: '[[Quick]]' }))).toBeNull()
  })

  it('has no line for search words that read as a filter', () => {
    expect(viewQueryBlock(view({ filter: all(), fulltext: 'state:TODO' }))).toBeNull()
  })

  it('reads a view from before boards, and one with nothing but its filter', () => {
    const { view: _none, ...before } = view({ group_by: { key: { type: 'State' } } })
    expect(viewQueryBlock(before)?.leftOut).toEqual(['groups'])
    expect(viewQueryBlock({ filter: all(leaf(TODO)) })).toEqual({
      line: '{{query state:TODO}}',
      leftOut: [],
    })
  })

  it('throws on a view that cannot be read, as opening it does', () => {
    expect(() => viewQueryBlock({ sort: [] })).toThrow('missing a valid filter')
    expect(() => viewQueryBlock(null)).toThrow('missing a valid filter')
  })
})
