/** The conditions the query builder can make, typed: comparisons, ranges, page references, `NOT`. */

import { describe, expect, it } from 'vitest'

import type { FilterExpr } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { parse, parseQuery, removeFilterAt, serialize } from '@/lib/search-query'
import {
  chipPageId,
  compileFilterTree,
  pageTitleOf,
  searchTree,
} from '@/lib/search-query/compile-filter'
import { pageRef, readOrdered, shiftDay } from '@/lib/search-query/property-value'

const PAGE = '01HZPAGE0000000000000000AA'
const PAGES = new Map([['Ursula K. Le Guin', PAGE]])

/** What `text` runs as one tree, tags aside. */
function compiled(text: string): FilterExpr {
  const ast = parse(text)
  const tree = searchTree(ast)
  if (tree === null) throw new Error(`${text} needs no tree`)
  return compileFilterTree(tree, () => null, new Date(2026, 0, 15), PAGES)
}

const property = (predicate: unknown, key = 'rating') => ({
  type: 'Leaf',
  primitive: { type: 'HasProperty', key, predicate },
})
const and = (...children: unknown[]) => ({ type: 'And', children })
const not = (child: unknown) => ({ type: 'Not', child })
const errorOf = (text: string): string | null => {
  const [token] = parse(text).filters
  return token?.kind === 'invalid' ? token.error : null
}

describe('how a typed value is read', () => {
  it.each([
    ['100.5', 100.5],
    ['.25', 0.25],
    ['1e5', 100000],
  ])('%s is a number', (raw, value) => {
    expect(readOrdered(raw)).toEqual({ type: 'Num', value })
  })

  it.each(['0x10', ' 5', '5 '])('%j is no number', (raw) => {
    expect(readOrdered(raw)).toBeNull()
  })

  it('a page has its brackets on both sides', () => {
    expect(pageRef('[[Plans]]')).toBe('Plans')
    expect(pageRef('Plans]]')).toBeNull()
  })

  it('the last day the engine reads has a day before it', () => {
    expect(shiftDay('9999-12-31', -1)).toBe('9999-12-30')
  })

  it('a single bracket does not hold its spaces', () => {
    const ast = parse('prop:a=[one two]]')
    expect(ast.filters).toMatchObject([{ kind: 'prop', key: 'a', value: '[one' }])
    expect(ast.freeText).toBe('two]]')
  })

  it.each([
    ['links-to:[[Plans]]', 'Plans', null],
    ['linked-from:[[Plans]]', 'Plans', null],
    ['prop:a=[[Plans]]', 'Plans', null],
    ['not-prop:a=[[Plans]]', 'Plans', null],
    [`linked-from:[[${PAGE}]]`, null, PAGE],
    ['prop:a="[[Plans]]"', null, null],
    ['prop:a~=[[Plans]]', null, null],
    ['tag:#Plans', null, null],
  ])('%s names the page %s, or the chip %s', (text, title, chip) => {
    const [token] = parse(text).filters
    if (token === undefined) throw new Error('no filter')
    expect([pageTitleOf(token), chipPageId(token)]).toEqual([title, chip])
  })
})

describe('prop: comparisons', () => {
  it.each([
    ['prop:rating>=4', { type: 'Gte', value: { type: 'Num', value: 4 } }],
    ['prop:rating<=4.5', { type: 'Lte', value: { type: 'Num', value: 4.5 } }],
    ['prop:rating>=1.5e+10', { type: 'Gte', value: { type: 'Num', value: 1.5e10 } }],
    [
      'prop:rating=3..3',
      { type: 'Between', from: { type: 'Num', value: 3 }, to: { type: 'Num', value: 3 } },
    ],
    [
      'prop:rating=2026-01-01..2026-01-01',
      {
        type: 'Between',
        from: { type: 'Date', value: '2026-01-01' },
        to: { type: 'Date', value: '2026-01-01' },
      },
    ],
    ['prop:rating>4', { type: 'Gt', value: { type: 'Num', value: 4 } }],
    ['prop:rating<2026-01-01', { type: 'Lt', value: { type: 'Date', value: '2026-01-01' } }],
    ['prop:rating~=12', { type: 'Contains', value: { type: 'Text', value: '12' } }],
    ['prop:rating^=12', { type: 'StartsWith', value: { type: 'Text', value: '12' } }],
    ['prop:rating^="a b"', { type: 'StartsWith', value: { type: 'Text', value: 'a b' } }],
    ['prop:rating="2026"', { type: 'Eq', value: { type: 'Text', value: '2026' } }],
    [
      'prop:rating=1..5',
      { type: 'Between', from: { type: 'Num', value: 1 }, to: { type: 'Num', value: 5 } },
    ],
    [
      'prop:rating=2026-01-01..2026-06-30',
      {
        type: 'Between',
        from: { type: 'Date', value: '2026-01-01' },
        to: { type: 'Date', value: '2026-06-30' },
      },
    ],
    ['prop:rating=[[Ursula K. Le Guin]]', { type: 'Eq', value: { type: 'Ref', value: PAGE } }],
    [`prop:rating=[[${PAGE}]]`, { type: 'Eq', value: { type: 'Ref', value: PAGE } }],
  ])('%s', (text, predicate) => {
    expect(compiled(text)).toEqual(and(property(predicate)))
    expect(serialize(parse(text))).toBe(text)
  })

  it('not-prop: is what the same prop: does not find', () => {
    expect(compiled('not-prop:rating>=4')).toEqual(
      and(not(property({ type: 'Gte', value: { type: 'Num', value: 4 } }))),
    )
    expect(compiled('not-prop:rating=1..5')).toEqual(
      and(
        not(
          property({
            type: 'Between',
            from: { type: 'Num', value: 1 },
            to: { type: 'Num', value: 5 },
          }),
        ),
      ),
    )
    expect(compiled('not-prop:rating=[[Ursula K. Le Guin]]')).toEqual(
      and(property({ type: 'Ne', value: { type: 'Ref', value: PAGE } })),
    )
  })

  it('a page no title names matches nothing', () => {
    expect(compiled('prop:rating=[[Nobody]]')).toEqual(and({ type: 'Or', children: [] }))
    expect(compiled('not-prop:rating=[[Nobody]]')).toEqual(and(not({ type: 'Or', children: [] })))
  })

  it.each([
    ['prop:rating>=high', t('searchQuery.orderedValueExpected', { op: '>=', value: 'high' })],
    ['prop:rating>', t('searchQuery.orderedValueExpected', { op: '>', value: '' })],
    ['prop:rating>="4"', t('searchQuery.orderedValueExpected', { op: '>=', value: '"4"' })],
    ['prop:rating~=', t('searchQuery.valueRequired', { prefix: 'prop:rating~=' })],
    ['prop:rating~=""', t('searchQuery.valueRequired', { prefix: 'prop:rating~=' })],
    ['prop:rating=5..1', t('searchQuery.rangeInvalid', { value: '5..1' })],
    ['prop:rating>=1e999', t('searchQuery.orderedValueExpected', { op: '>=', value: '1e999' })],
    ['prop:rating=..5', t('searchQuery.rangeInvalid', { value: '..5' })],
    ['prop:rating=5..', t('searchQuery.rangeInvalid', { value: '5..' })],
    ['prop:rating=1..2026-01-01', t('searchQuery.rangeInvalid', { value: '1..2026-01-01' })],
    [
      'prop:rating=2026-06-30..2026-02-31',
      t('searchQuery.rangeInvalid', { value: '2026-06-30..2026-02-31' }),
    ],
    [
      'prop:rating>=[[Ursula K. Le Guin]]',
      t('searchQuery.orderedValueExpected', { op: '>=', value: '[[Ursula K. Le Guin]]' }),
    ],
    ['prop:rating=[[ ]]', t('searchQuery.pageExpected', { prefix: 'prop:rating=' })],
    ['prop:>=4', t('searchQuery.propKeyEmpty', { prefix: 'prop' })],
    ['prop:rating~4', t('searchQuery.propExpectedKeyEqualsValue', { prefix: 'prop' })],
  ])('refuses %s, naming it', (text, error) => {
    expect(errorOf(text)).toBe(error)
    expect(serialize(parse(text))).toBe(text)
  })

  it('a value with two dots that is no number or date stays text', () => {
    const ast = parse('prop:path=a..b')
    expect(ast.filters).toEqual([{ kind: 'prop', key: 'path', value: 'a..b', span: [0, 14] }])
    expect(searchTree(ast)).toBeNull()
  })
})

describe('date ranges', () => {
  it.each([
    ['due:2026-01-01..2026-01-31', 'DueDate'],
    ['scheduled:2026-01-01..2026-01-31', 'Scheduled'],
  ])('%s', (text, type) => {
    expect(compiled(text)).toEqual(
      and({
        type: 'Leaf',
        primitive: {
          type,
          predicate: { type: 'Between', from: '2026-01-01', to: '2026-01-31' },
        },
      }),
    )
    expect(serialize(parse(text))).toBe(text)
  })

  it.each([
    '2026-01-31..2026-01-01',
    '2026-01-01..',
    '..2026-01-01',
    'today..2026-01-01',
    'soon..later',
    '1..5',
  ])('refuses due:%s', (value) => {
    expect(errorOf(`due:${value}`)).toContain(t('searchQuery.rangeInvalid', { value }))
  })

  it.each(['prop', 'not-prop'])('asks for the key and value of a bare %s:', (prefix) => {
    expect(errorOf(`${prefix}:`)).toBe(t('searchQuery.propKeyValueRequired', { prefix }))
  })

  it('names the filter it refuses', () => {
    expect(parse('due:soon').filters).toMatchObject([{ kind: 'invalid', source: 'due:soon' }])
  })
})

describe('created:', () => {
  it.each([
    ['created:2026-01-31', { after: '2026-01-31', before: '2026-02-01' }],
    ['created:=2026-01-31', { after: '2026-01-31', before: '2026-02-01' }],
    ['created:>=2026-01-31', { after: '2026-01-31', before: null }],
    ['created:>2026-01-31', { after: '2026-02-01', before: null }],
    ['created:<2026-01-31', { after: null, before: '2026-01-31' }],
    ['created:<=2026-12-31', { after: null, before: '2027-01-01' }],
    ['created:2026-01-01..2026-01-31', { after: '2026-01-01', before: '2026-02-01' }],
    ['created:2026-01-01..9999-12-31', { after: '2026-01-01', before: '9999-12-31' }],
  ])('%s', (text, bounds) => {
    expect(compiled(text)).toEqual(and({ type: 'Leaf', primitive: { type: 'Created', ...bounds } }))
    expect(serialize(parse(text))).toBe(text)
  })

  it('refuses what is no date', () => {
    expect(errorOf('created:')).toBe(t('searchQuery.valueRequired', { prefix: 'created:' }))
    expect(errorOf('created:soon')).toContain(t('searchQuery.unknownDate', { value: 'soon' }))
    expect(errorOf('created:>soon')).toContain(
      t('searchQuery.dateExpectedAfterOperator', { op: '>', rest: 'soon' }),
    )
  })
})

describe('block-type:, links-to: and linked-from:', () => {
  it('repeats of block-type: are alternatives', () => {
    const text = 'block-type:page block-type:tag not-block-type:todo'
    expect(compiled(text)).toEqual(
      and(
        { type: 'Leaf', primitive: { type: 'BlockType', values: ['page', 'tag'], exclude: false } },
        { type: 'Leaf', primitive: { type: 'BlockType', values: ['todo'], exclude: true } },
      ),
    )
    expect(serialize(parse(text))).toBe(text)
  })

  it('names a page by its title or its chip', () => {
    const text = `links-to:[[Ursula K. Le Guin]] linked-from:[[${PAGE}]]`
    expect(compiled(text)).toEqual(
      and(
        { type: 'Leaf', primitive: { type: 'LinksTo', target: PAGE } },
        { type: 'Leaf', primitive: { type: 'LinkedFrom', source: PAGE } },
      ),
    )
    expect(serialize(parse(text))).toBe(text)
  })

  it.each(['links-to:', 'linked-from:'])('%s a page no title names matches nothing', (prefix) => {
    expect(compiled(`${prefix}[[Nobody]]`)).toEqual(and({ type: 'Or', children: [] }))
  })

  it('refuses an unknown type and a page without brackets', () => {
    expect(errorOf('block-type:heading')).toBe(
      t('searchQuery.unknownBlockType', { value: 'heading' }),
    )
    expect(errorOf('block-type:')).toBe(t('searchQuery.valueRequired', { prefix: 'block-type:' }))
    expect(errorOf('links-to:Ursula')).toBe(t('searchQuery.pageExpected', { prefix: 'links-to:' }))
    expect(errorOf('links-to:[[Ursula')).toBe(
      t('searchQuery.pageExpected', { prefix: 'links-to:' }),
    )
    expect(errorOf('linked-from:')).toBe(t('searchQuery.pageExpected', { prefix: 'linked-from:' }))
  })
})

describe('NOT before a filter or a group', () => {
  const todo = {
    type: 'Leaf',
    primitive: { type: 'State', values: ['TODO'], is_null: false, exclude: false },
  }
  const high = {
    type: 'Leaf',
    primitive: { type: 'Priority', values: ['1'], is_null: false, exclude: false },
  }

  it.each([
    ['NOT state:TODO', not(todo)],
    ['priority:1 NOT state:TODO', and(high, not(todo))],
    ['NOT (state:TODO priority:1)', not(and(todo, high))],
    ['NOT (state:TODO OR priority:1)', not({ type: 'Or', children: [todo, high] })],
    ['priority:1 OR NOT state:TODO', { type: 'Or', children: [high, not(todo)] }],
    ['NOT NOT state:TODO', not(not(todo))],
  ])('%s', (text, tree) => {
    expect(compiled(text)).toEqual(tree)
    expect(serialize(parse(text))).toBe(text)
  })

  it('takes any case, as OR does, and leaves the words beside it to the text search', () => {
    const ast = parse('cats not state:TODO dogs')
    expect(ast.freeText).toBe('cats dogs')
    expect(serialize(ast)).toBe('NOT state:TODO cats dogs')
  })

  it('counts inside a group beside a filter without one', () => {
    expect(compiled('(state:TODO NOT state:TODO)')).toEqual(and(todo, not(todo)))
  })

  it('before a word it stays the text search’s own', () => {
    expect(parse('state:TODO cats NOT dogs')).toEqual({
      filters: [{ kind: 'state', value: 'TODO', span: [0, 10] }],
      freeText: 'cats NOT dogs',
    })
    expect(parse('state:TODO cats NOT (dogs)').freeText).toBe('cats NOT (dogs)')
    expect(parse('state:TODO "NOT" priority:1').freeText).toBe('"NOT"')
    expect(parse('NOT').freeText).toBe('NOT')
    expect(parse('cats NOT )').freeText).toBe('cats NOT )')
    expect(parse('cats NOT (dogs').freeText).toBe('cats NOT (dogs')
  })

  it('stays with its words beside a NOT before a filter', () => {
    expect(parse('cats NOT dogs NOT state:TODO').freeText).toBe('cats NOT dogs')
    expect(parse('NOT state:TODO cats NOT').freeText).toBe('cats NOT')
  })

  it('is no text before an unclosed group that holds a word and a filter', () => {
    expect(parse('NOT (cats state:TODO').freeText).toBe('cats')
  })

  it('an unclosed group of filters is flagged, not read without its NOT', () => {
    expect(parse('NOT (state:TODO tag:#a').filters[0]).toMatchObject({
      kind: 'invalid',
      source: '(',
      error: t('searchQuery.unbalancedParen'),
    })
  })

  it('removing the filter takes its NOT with it', () => {
    expect(serialize(removeFilterAt(parse('priority:1 NOT state:TODO cats'), 1))).toBe(
      'priority:1 cats',
    )
    expect(serialize(removeFilterAt(parse('NOT (state:TODO priority:1)'), 0))).toBe(
      'NOT priority:1',
    )
  })
})

describe('searchTree', () => {
  it('is null for a query the flat search fields hold', () => {
    expect(searchTree(parse('tag:#a prop:rating=4 due:2026-01-01 cats'))).toBeNull()
  })

  it('holds a block type left out, which has no flat field', () => {
    expect(compiled('not-block-type:page')).toEqual(
      and({ type: 'Leaf', primitive: { type: 'BlockType', values: ['page'], exclude: true } }),
    )
  })

  it('compiles to no condition when nothing in it can run', () => {
    const ast = parse('links-to:nowhere')
    expect(compileFilterTree({ ...ast, expr: { kind: 'token', index: 0 } }, () => null)).toEqual(
      and(),
    )
  })

  it('leaves out of an OR the side whose page is not known', () => {
    const tree = searchTree(parse('links-to:nowhere OR state:TODO'))
    if (tree === null) throw new Error('no tree')
    expect(compileFilterTree(tree, () => null)).toEqual({
      type: 'Or',
      children: [
        {
          type: 'Leaf',
          primitive: { type: 'State', values: ['TODO'], is_null: false, exclude: false },
        },
      ],
    })
  })

  it('takes every filter of the query once one needs it', () => {
    expect(searchTree(parse('state:TODO prop:rating>=4 cats'))?.expr).toEqual({
      kind: 'and',
      children: [
        { kind: 'token', index: 0 },
        { kind: 'token', index: 1 },
      ],
    })
  })
})

describe('today and this-page', () => {
  const day = (value: string) => ({ type: 'Date', value })

  it.each([
    ['prop:rating=today', { type: 'Eq', value: day('2026-01-15') }],
    ['prop:rating<=today', { type: 'Lte', value: day('2026-01-15') }],
    [
      'prop:rating=today..2026-02-01',
      { type: 'Between', from: day('2026-01-15'), to: day('2026-02-01') },
    ],
    ['prop:rating="today"', { type: 'Eq', value: { type: 'Text', value: 'today' } }],
    ['prop:rating~=today', { type: 'Contains', value: { type: 'Text', value: 'today' } }],
    ['prop:rating^=today', { type: 'StartsWith', value: { type: 'Text', value: 'today' } }],
    ['prop:rating="this-page"', { type: 'Eq', value: { type: 'Text', value: 'this-page' } }],
  ])('%s', (text, predicate) => {
    expect(compiled(text)).toEqual(and(property(predicate)))
    expect(serialize(parse(text))).toBe(text)
  })

  it('a range from today to a day gone by holds no day', () => {
    expect(compiled('prop:rating=today..2026-01-01')).toEqual(and({ type: 'Or', children: [] }))
  })

  it.each(['links-to:this-page', 'linked-from:this-page', 'prop:client=this-page'])(
    '%s has no page in the search box, and keeps its text in a query block',
    (text) => {
      expect(errorOf(text)).toBe(t('searchQuery.thisPageNotInSearch'))
      const read = parseQuery(text)
      expect(read.filters[0]?.kind).not.toBe('invalid')
      expect(serialize(read)).toBe(text)
    },
  )

  it('a range with today at one end and a word at the other is text', () => {
    expect(errorOf('prop:rating=high..today')).toBeNull()
  })

  it('a page titled this-page is named in brackets', () => {
    expect(errorOf('links-to:[[this-page]]')).toBeNull()
  })
})
