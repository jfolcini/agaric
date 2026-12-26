import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { parse, serialize } from '@/editor/markdown-serializer'
import type { FilterExpr, PropertyDefinition } from '@/lib/bindings'
import {
  addColumnFilter,
  type ColumnFilter,
  type ColumnFilterOp,
  type ColumnKind,
  columnKind,
  filterWord,
  opsOfKind,
  pageValue,
  parseFilterWord,
  readColumnFilters,
  valueCount,
  withColumnFilters,
} from '@/lib/column-filter'
import { unescapeQueryText } from '@/lib/query-text'

const PAGE = '01HZ0000000000000000000PAG'
/** A Friday. */
const TODAY = new Date(2026, 11, 25)
const BASE: FilterExpr = { type: 'Leaf', primitive: { type: 'Tag', tag: 'T' } }

const filter = (column: string, op: ColumnFilterOp, ...values: string[]): ColumnFilter => ({
  column,
  op,
  values,
})

/** What `one` adds beside the query's own filter. */
function compiled(one: ColumnFilter): FilterExpr | undefined {
  const all = withColumnFilters(BASE, [one], TODAY)
  if (all.type !== 'And') throw new Error('nothing was added')
  expect(all.children[0]).toEqual(BASE)
  expect(all.children).toHaveLength(2)
  return all.children[1]
}

const has = (key: string, predicate: unknown) => ({
  type: 'Leaf',
  primitive: { type: 'HasProperty', key, predicate },
})
const leaf = (primitive: unknown) => ({ type: 'Leaf', primitive })

describe('withColumnFilters', () => {
  it('leaves the query as it is when no heading filters', () => {
    expect(withColumnFilters(BASE, [])).toBe(BASE)
  })

  const num = (value: number) => ({ type: 'Num', value })
  const day = (value: string) => ({ type: 'Date', value })
  const text = (value: string) => ({ type: 'Text', value })

  it.each<[ColumnFilter, unknown]>([
    [filter('note', 'contains', 'a b'), { type: 'Contains', value: text('a b') }],
    [filter('note', 'is', 'a'), { type: 'Eq', value: text('a') }],
    [filter('note', 'starts', 'a'), { type: 'StartsWith', value: text('a') }],
    [filter('n', 'eq', '4'), { type: 'Eq', value: num(4) }],
    [filter('n', 'ne', '4'), { type: 'Ne', value: num(4) }],
    [filter('n', 'lt', '-4.5'), { type: 'Lt', value: num(-4.5) }],
    [filter('n', 'lte', '4'), { type: 'Lte', value: num(4) }],
    [filter('n', 'gt', '4'), { type: 'Gt', value: num(4) }],
    [filter('n', 'gte', '4'), { type: 'Gte', value: num(4) }],
    [filter('n', 'between', '1', '3'), { type: 'Between', from: num(1), to: num(3) }],
    [filter('d', 'on', '2026-12-01'), { type: 'Eq', value: day('2026-12-01') }],
    [filter('d', 'before', '2026-12-01'), { type: 'Lt', value: day('2026-12-01') }],
    [filter('d', 'after', '2026-12-01'), { type: 'Gt', value: day('2026-12-01') }],
    [
      filter('d', 'during', '2026-12-01', '2026-12-03'),
      { type: 'Between', from: day('2026-12-01'), to: day('2026-12-03') },
    ],
    [
      filter('d', 'within', 'today'),
      { type: 'Between', from: day('2026-12-25'), to: day('2026-12-25') },
    ],
    [filter('d', 'within', 'overdue'), { type: 'Lt', value: day('2026-12-25') }],
    [filter('b', 'checked'), { type: 'Eq', value: { type: 'Text', value: 'true' } }],
    // One nobody touched is not checked, so not `Eq false`.
    [filter('b', 'unchecked'), { type: 'Ne', value: { type: 'Text', value: 'true' } }],
    [filter('p', 'page', pageValue(PAGE)), { type: 'Eq', value: { type: 'Ref', value: PAGE } }],
    [filter('p', 'not-page', pageValue(PAGE)), { type: 'Ne', value: { type: 'Ref', value: PAGE } }],
    [filter('note', 'set'), { type: 'Exists' }],
    [filter('note', 'empty'), { type: 'NotExists' }],
  ])('asks the engine for $column $op $values', (one, predicate) => {
    expect(compiled(one)).toEqual(has(one.column, predicate))
  })

  it('reads a word on the day the table is', () => {
    const range = (today: Date) =>
      withColumnFilters(BASE, [filter('d', 'within', 'this-week')], today)
    expect(range(TODAY)).not.toEqual(range(new Date(2026, 11, 1)))
    expect(compiled(filter('d', 'within', 'this-week'))).toMatchObject({
      primitive: { predicate: { type: 'Between' } },
    })
  })

  it('matches any one of several options, and none of them for a row without a value', () => {
    const any = {
      type: 'Or',
      children: [
        has('shelf', { type: 'Eq', value: text('read') }),
        has('shelf', { type: 'Eq', value: text('dropped') }),
      ],
    }
    expect(compiled(filter('shelf', 'any', 'read', 'dropped'))).toEqual(any)
    expect(compiled(filter('shelf', 'none', 'read', 'dropped'))).toEqual({
      type: 'Not',
      child: any,
    })
  })

  it.each([
    ['todo_state', 'State'],
    ['priority', 'Priority'],
  ])('reads %s from its column', (column, type) => {
    const field = (over: object) =>
      leaf({ type, values: [], is_null: false, exclude: false, ...over })
    expect(compiled(filter(column, 'any', 'A', 'B'))).toEqual(field({ values: ['A', 'B'] }))
    expect(compiled(filter(column, 'none', 'A'))).toEqual(field({ values: ['A'], exclude: true }))
    expect(compiled(filter(column, 'empty'))).toEqual(field({ is_null: true }))
    expect(compiled(filter(column, 'set'))).toEqual(field({ is_null: true, exclude: true }))
  })

  it.each([
    ['due_date', 'DueDate'],
    ['scheduled_date', 'Scheduled'],
  ])('reads %s from its column', (column, type) => {
    const field = (predicate: object) => leaf({ type, predicate })
    expect(compiled(filter(column, 'on', '2026-12-01'))).toEqual(
      field({ type: 'On', date: '2026-12-01' }),
    )
    expect(compiled(filter(column, 'before', '2026-12-01'))).toEqual(
      field({ type: 'Before', date: '2026-12-01' }),
    )
    expect(compiled(filter(column, 'after', '2026-12-01'))).toEqual(
      field({ type: 'After', date: '2026-12-01' }),
    )
    expect(compiled(filter(column, 'during', '2026-12-01', '2026-12-03'))).toEqual(
      field({ type: 'Between', from: '2026-12-01', to: '2026-12-03' }),
    )
    expect(compiled(filter(column, 'empty'))).toEqual(field({ type: 'IsNull' }))
    expect(compiled(filter(column, 'set'))).toEqual({
      type: 'Not',
      child: field({ type: 'IsNull' }),
    })
  })
})

describe('the word of a text query', () => {
  it('reads as it is written, a page as its link', () => {
    const filters = [
      filter('rating', 'gte', '4'),
      filter('shelf', 'any', 'to read', 'a|b,c:d'),
      filter('author', 'page', pageValue(PAGE)),
      filter('done', 'checked'),
    ]
    const word = filterWord(filters)
    expect(word).toBe(
      `rating:gte:4,shelf:any:to%20read|a%7Cb%2Cc%3Ad,author:page:[[${PAGE}]],done:checked`,
    )
    expect(parseFilterWord(word)).toEqual(filters)
  })

  // What the editor writes back once the block was edited, read as the query reads it.
  const edited = (text: string): string => unescapeQueryText(serialize(parse(text)))

  it.each(['_draft_', '__init__', '_a|b_', 'due_date'])(
    'comes back from the editor with %s',
    (value) => {
      const word = filterWord([filter('author', 'any', ...value.split('|'))])
      expect(edited(`tag:#x table:true filters:${word}`)).toBe(`tag:#x table:true filters:${word}`)
    },
  )

  it('leaves a key readable whose _ is inside a word', () => {
    expect(filterWord([filter('due_date', 'within', 'this-week')])).toBe(
      'due_date:within:this-week',
    )
  })

  it('has nothing Markdown or the search would read in it, whatever the text', () => {
    const op = fc.constantFrom<ColumnFilterOp>('contains', 'is', 'starts', 'eq', 'on')
    void fc.assert(
      fc.property(
        fc.string({ unit: 'grapheme', minLength: 1 }),
        op,
        fc.string({ unit: 'grapheme', minLength: 1 }),
        (column, one, value) => {
          const word = filterWord([filter(column, one, value)])
          expect(word).not.toMatch(/[\s*~()"{}[\]`<>\\]/)
          expect(edited(word)).toBe(word)
          expect(parseFilterWord(word)).toEqual([filter(column, one, value)])
        },
      ),
    )
  })

  it.each(['rating:gte', 'rating:between:1', 'rating:near:4', 'rating:gte:%', 'a:checked:b', ''])(
    'reads no filter in %s',
    (word) => {
      expect(parseFilterWord(word)).toEqual([])
    },
  )
})

describe('readColumnFilters', () => {
  it('keeps what a heading could have written and drops the rest', () => {
    const good = filter('rating', 'gte', '4')
    expect(
      readColumnFilters([good, null, { column: 'a', op: 'gte', values: [4] }, { op: 'set' }, 'x']),
    ).toEqual([good])
    expect(readColumnFilters({ column: 'a' })).toEqual([])
  })
})

describe('addColumnFilter', () => {
  it('adds one more to the same column, and the same one once', () => {
    const above = filter('rating', 'gte', '3')
    const below = filter('rating', 'lte', '5')
    expect(addColumnFilter([above], below)).toEqual([above, below])
    expect(addColumnFilter([above, below], { ...above })).toEqual([below, above])
  })
})

describe('the kinds of columns', () => {
  it.each<[string | null, ColumnKind]>([
    ['text', 'text'],
    ['url', 'text'],
    ['number', 'number'],
    ['date', 'date'],
    ['datetime', 'date'],
    ['select', 'options'],
    ['boolean', 'checkbox'],
    ['ref', 'page'],
    [null, 'text'],
  ])('a %s key asks as %s', (type, kind) => {
    const def = type === null ? undefined : ({ value_type: type } as PropertyDefinition)
    expect(columnKind(def)).toBe(kind)
    expect(opsOfKind(kind).slice(-2)).toEqual(['set', 'empty'])
  })

  it.each<[ColumnFilterOp, number | 'many']>([
    ['any', 'many'],
    ['none', 'many'],
    ['between', 2],
    ['during', 2],
    ['checked', 0],
    ['empty', 0],
    ['on', 1],
    ['page', 1],
  ])('%s takes %s values', (op, count) => {
    expect(valueCount(op)).toBe(count)
  })
})
