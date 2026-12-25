/**
 * A filter the builder makes, saved in a query block and read back, answers
 * the same (#7855). The block holds the search syntax where that can say the
 * filter, and a `v2:` payload where it cannot; both are read here as the block
 * reads them. The answers are compared row by row: comparing the trees would
 * only repeat the check the writer makes of itself.
 */

import * as fc from 'fast-check'
import { beforeEach, describe, expect, it } from 'vitest'

import { viewQueryBlock } from '@/components/AdvancedQuery/view-query-block'
import type {
  DatePredicate,
  FilterExpr,
  FilterPrimitive,
  PropertyPredicate,
  PropertyValue,
} from '@/lib/bindings'
import { decodeInlineQueryPayload } from '@/lib/inline-query-spec'
import { compileQueryTextWithTags, isLegacyQueryText } from '@/lib/query-text'
import { buildPageMetaRow, metaRowMatchesExpr } from '@/lib/tauri-mock/handlers/shared'
import { blocks, blockTags, properties } from '@/lib/tauri-mock/seed'

const PAGE = '01ARZ3NDEKTSV4RRFFQ69G5FA0'
const TAGS = ['01ARZ3NDEKTSV4RRFFQ69G5FB0', '01ARZ3NDEKTSV4RRFFQ69G5FB1']
const STATES = ['TODO', 'DOING', 'DONE', 'CANCELLED']
const DAYS = ['2026-01-05', '2026-02-28', '2026-03-01']
/** Words a text might misread: spaces, quotes, a filter's shape, an `OR`, a number, a day. */
const VALUES = [
  'Ann',
  'two words',
  'a "quoted" word',
  'tag:x',
  'x type:y',
  'OR',
  '(x)',
  '3',
  DAYS[0] ?? '',
  '',
]
const KEYS = ['author', 'rating', 'due_date']

const oneOf = <T>(values: readonly T[]) => fc.constantFrom(...values)

const is = <T extends string>(type: T) => fc.constant(type)

const members = <T extends string>(type: T, values: readonly string[]) =>
  fc.record({
    type: is(type),
    values: fc.uniqueArray(oneOf(values), { maxLength: 2 }),
    is_null: fc.boolean(),
    exclude: fc.boolean(),
  })

const day: fc.Arbitrary<DatePredicate> = fc.oneof(
  fc.constant<DatePredicate>({ type: 'IsNull' }),
  fc.record({ type: is('Between'), from: oneOf(DAYS), to: oneOf(DAYS) }),
  fc.record({
    type: oneOf(['Before', 'OnOrBefore', 'On', 'OnOrAfter', 'After'] as const),
    date: oneOf(DAYS),
  }),
)

const value: fc.Arbitrary<PropertyValue> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ type: is('Text'), value: oneOf(VALUES) }) },
  { weight: 1, arbitrary: fc.record({ type: is('Num'), value: oneOf([3, 3.5, -1]) }) },
  { weight: 1, arbitrary: fc.record({ type: is('Date'), value: oneOf(DAYS) }) },
)

const predicate: fc.Arbitrary<PropertyPredicate> = fc.oneof(
  oneOf<PropertyPredicate>([{ type: 'Exists' }, { type: 'NotExists' }]),
  // The two a text can say, whose value it may read as another type.
  { weight: 3, arbitrary: fc.record({ type: oneOf(['Eq', 'Ne'] as const), value }) },
  fc.record({
    type: oneOf(['Lt', 'Gt', 'Lte', 'Gte', 'Contains', 'StartsWith'] as const),
    value,
  }),
)

const leaf: fc.Arbitrary<FilterExpr> = fc
  .oneof<fc.Arbitrary<FilterPrimitive>[]>(
    fc.record({ type: is('Tag'), tag: oneOf(TAGS) }),
    members('State', STATES),
    members('Priority', ['1', '2', '3']),
    fc.record({ type: is('HasProperty'), key: oneOf(KEYS), predicate }),
    fc.record({ type: is('DueDate'), predicate: day }),
    fc.record({ type: is('Scheduled'), predicate: day }),
    fc.record({
      type: is('BlockType'),
      values: fc.uniqueArray(oneOf(['content', 'page', 'tag'])),
      exclude: fc.boolean(),
    }),
    fc.record({
      type: is('PathGlob'),
      pattern: oneOf(['work*', 'Alpha', 'a, b']),
      exclude: fc.boolean(),
    }),
  )
  .map((primitive) => ({ type: 'Leaf', primitive }))

const { filter } = fc.letrec<{ filter: FilterExpr }>((tie) => ({
  filter: fc.oneof(
    { depthSize: 'small', withCrossShrink: true },
    leaf,
    fc.record({
      type: oneOf(['And', 'Or'] as const),
      children: fc.array(tie('filter'), { minLength: 1, maxLength: 3 }),
    }),
    fc.record({ type: is('Not'), child: tie('filter') }),
  ),
}))

/** Every row that differs in what a leaf above reads, by turns. */
const ROWS = Array.from({ length: 60 }, (_, n) => ({
  id: `01ARZ3NDEKTSV4RRFFQ69G5${String(n).padStart(3, '0')}`,
  block_type: 'content',
  content: `row ${n}`,
  parent_id: PAGE,
  page_id: PAGE,
  todo_state: [null, ...STATES][n % 5] ?? null,
  priority: [null, '1', '2', '3'][n % 4] ?? null,
  due_date: [null, ...DAYS][(n >> 1) % 4] ?? null,
  scheduled_date: [null, ...DAYS][(n >> 2) % 4] ?? null,
  deleted_at: null,
}))

beforeEach(() => {
  blocks.clear()
  properties.clear()
  blockTags.clear()
  const base = { parent_id: null, deleted_at: null }
  blocks.set(PAGE, { ...base, id: PAGE, block_type: 'page', page_id: PAGE, content: 'Alpha' })
  for (const [n, id] of TAGS.entries()) {
    blocks.set(id, { ...base, id, block_type: 'tag', page_id: null, content: `tag${n}` })
  }
  for (const [n, row] of ROWS.entries()) {
    blocks.set(row.id, row)
    blockTags.set(row.id, new Set(TAGS.filter((_, t) => (n >> t) % 2 === 1)))
    const held = new Map<string, Record<string, unknown>>()
    const text = [...VALUES, undefined][n % (VALUES.length + 1)]
    if (text !== undefined) held.set('author', { key: 'author', value_text: text })
    const number = [3, 3.5, -1, undefined][n % 4]
    if (number !== undefined) held.set('rating', { key: 'rating', value_num: number })
    properties.set(row.id, held)
  }
})

function answer(expr: FilterExpr): string[] {
  return [...blocks.values()]
    .filter((b) =>
      metaRowMatchesExpr(buildPageMetaRow(b, [], []), expr as unknown as Record<string, unknown>),
    )
    .map((b) => b['id'] as string)
}

/** The filter a block with this line runs. */
function readBack(line: string): FilterExpr {
  const expression = line.slice('{{query '.length, -'}}'.length)
  const structured = decodeInlineQueryPayload(expression)
  if (structured !== null) return structured.filter
  if (isLegacyQueryText(expression)) throw new Error(`read as the older form: ${expression}`)
  const compiled = compileQueryTextWithTags(expression, [])
  if (!compiled.ok) throw new Error(`the block refuses its own text: ${expression}`)
  return compiled.filter
}

describe('a filter saved in a query block', () => {
  it('answers the same when the block is read back', async () => {
    const forms = { text: 0, coded: 0 }
    await fc.assert(
      fc.property(filter, (saved) => {
        const block = viewQueryBlock({ filter: saved })
        if (typeof block === 'string') throw new Error(`no line for the filter: ${block}`)
        forms[block.line.startsWith('{{query v2:') ? 'coded' : 'text'] += 1
        expect(answer(readBack(block.line)), block.line).toEqual(answer(saved))
      }),
      { numRuns: 3000 },
    )
    // Neither form can stand in for the other.
    expect(forms.text).toBeGreaterThan(50)
    expect(forms.coded).toBeGreaterThan(50)
  })
})
