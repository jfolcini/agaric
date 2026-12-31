/**
 * A filter the builder makes, saved in a query block and read back, answers
 * the same (#7855). The block holds the search syntax where that can say the
 * filter, and a `v2:` payload where it cannot; both are read here as the block
 * reads them. The answers are compared row by row: comparing the trees would
 * only repeat the check the writer makes of itself.
 *
 * The vault and most conditions are those of `query_random_filters.json`, where
 * every kind of filter finds some rows and not all, so a kind the syntax gains
 * is drawn here once that fixture is drawn again.
 */

import * as fc from 'fast-check'
import { beforeAll, describe, expect, it } from 'vitest'

import { viewQueryBlock } from '@/components/AdvancedQuery/view-query-block'
import type { FilterExpr, FilterPrimitive, PropertyValue, Relation } from '@/lib/bindings'
import { decodeInlineQueryPayload } from '@/lib/inline-query-spec'
import { compileQueryTextWithTags, isLegacyQueryText } from '@/lib/query-text'
import { CONFORMANCE_SPACE_ID, expandQueryArgs } from '@/lib/tauri-mock/__tests__/conformance-query'
import type { Fixture } from '@/lib/tauri-mock/__tests__/conformance-replay'
import { replayFixtureInSpace } from '@/lib/tauri-mock/__tests__/conformance-replay'
import { buildPageMetaRow, metaRowMatchesExpr } from '@/lib/tauri-mock/handlers/shared'
import { blocks, properties } from '@/lib/tauri-mock/seed'

import fixtureJson from '../../../conformance/fixtures/query_random_filters.json'

const fixture = fixtureJson as unknown as Fixture

const primitivesOf = (expr: FilterExpr): FilterPrimitive[] => {
  if (expr.type === 'Leaf') return [expr.primitive]
  return (expr.type === 'Not' ? [expr.child] : expr.children).flatMap(primitivesOf)
}

const DRAWN = (fixture.queries ?? []).flatMap(({ args }) =>
  primitivesOf((expandQueryArgs(args, []) as { request: { filter: FilterExpr } }).request.filter),
)

const DAY = '2026-03-01'
/** Texts the syntax might misread: spaces, quotes, a filter's shape, an `OR`, a word it knows, a number, a day. */
const WORDS = [
  'two words',
  'a "quoted" word',
  'tag:x',
  'x type:y',
  'OR',
  '(x)',
  'this-page',
  'today',
  '3',
  '1..3',
  DAY,
  '',
]

const oneOf = <T>(values: readonly T[]) => fc.constantFrom(...values)

const value: fc.Arbitrary<PropertyValue> = fc.oneof(
  { weight: 4, arbitrary: oneOf(WORDS).map((text) => ({ type: 'Text' as const, value: text })) },
  fc.constant<PropertyValue>({ type: 'Num', value: 3 }),
  { weight: 3, arbitrary: fc.constant<PropertyValue>({ type: 'Date', value: DAY }) },
)

const awkward: fc.Arbitrary<FilterPrimitive> = fc
  .tuple(oneOf(['Eq', 'Ne', 'Lt', 'Gt', 'Lte', 'Gte', 'Contains', 'StartsWith'] as const), value)
  .map(([type, operand]) => ({
    type: 'HasProperty',
    key: 'words',
    predicate: { type, value: operand },
  }))

const onTheDay = oneOf<FilterPrimitive>([
  { type: 'DueDate', predicate: { type: 'On', date: DAY } },
  { type: 'Scheduled', predicate: { type: 'On', date: DAY } },
])

const relation = fc.constantFrom<Relation>(
  { type: 'Page' },
  { type: 'LinksTo' },
  { type: 'LinkedFrom' },
  { type: 'Below' },
  { type: 'Property', key: 'author' },
  { type: 'Property', key: 'people' },
)

const { filter } = fc.letrec<{ filter: FilterExpr }>((tie) => ({
  filter: fc.oneof(
    { depthSize: 'small', withCrossShrink: true },
    fc
      .oneof({ weight: 6, arbitrary: oneOf(DRAWN) }, { weight: 2, arbitrary: awkward }, onTheDay)
      .map((primitive): FilterExpr => ({ type: 'Leaf', primitive })),
    fc.record({
      type: oneOf(['And', 'Or'] as const),
      children: fc.array(tie('filter'), { minLength: 1, maxLength: 3 }),
    }),
    fc.record({ type: fc.constant('Not' as const), child: tie('filter') }),
    fc.tuple(fc.option(relation), tie('filter')).map(([by, matcher]): FilterExpr => ({
      type: 'Leaf',
      primitive: by ? { type: 'Related', by, matcher } : { type: 'HasParentMatching', matcher },
    })),
  ),
}))

beforeAll(() => {
  replayFixtureInSpace(fixture)
  for (const [n, word] of WORDS.entries()) {
    const id = `01KDVG5M02000000000000W${String(n).padStart(3, '0')}`
    blocks.set(id, {
      id,
      block_type: 'content',
      content: '',
      parent_id: null,
      page_id: null,
      space_id: CONFORMANCE_SPACE_ID,
      deleted_at: null,
      due_date: word === 'today' ? DAY : null,
      scheduled_date: word === 'this-page' ? DAY : null,
    })
    properties.set(id, new Map([['words', { key: 'words', value_text: word }]]))
  }
})

function answer(expr: FilterExpr): string[] {
  return [...blocks.values()]
    .filter((b) =>
      metaRowMatchesExpr(buildPageMetaRow(b, [], []), expr as unknown as Record<string, unknown>),
    )
    .map((b) => b['id'] as string)
}

/** The filter a block on `thisPage` runs on `DAY` from this text. */
function readText(expression: string, thisPage: string): FilterExpr {
  if (isLegacyQueryText(expression)) throw new Error(`read as the older form: ${expression}`)
  const today = new Date(`${DAY}T12:00:00`)
  const compiled = compileQueryTextWithTags(expression, [], today, new Map([['', thisPage]]))
  if (!compiled.ok) throw new Error(`the block refuses its own text: ${expression}`)
  return compiled.filter
}

/** `text` with the page `page` and the day `DAY` as the words that stand for them. */
function inWords(text: string, page: string): string {
  return text
    .replaceAll(`[[${page}]]`, 'this-page')
    .replaceAll(new RegExp(`((?:due|scheduled):)${DAY}(?=[\\s)]|$)`, 'g'), '$1today')
    .replaceAll(new RegExp(`(prop:\\w+(?:[<>]=?|=))${DAY}(?=[\\s).]|$)`, 'g'), '$1today')
    .replaceAll(new RegExp(`(prop:\\w+=[\\w-]+\\.\\.)${DAY}(?=[\\s)]|$)`, 'g'), '$1today')
}

describe('a filter saved in a query block', () => {
  it.each([1, 2, 3, 4, 5, 6])('answers the same when the block is read back, part %i', async () => {
    const forms = { text: 0, coded: 0, thisPage: 0, today: 0, dueToday: 0 }
    await fc.assert(
      fc.property(filter, (saved) => {
        const block = viewQueryBlock({ filter: saved })
        if (typeof block === 'string') throw new Error(`no line for the filter: ${block}`)
        const expression = block.line.slice('{{query '.length, -'}}'.length)
        const expected = answer(saved)
        const structured = decodeInlineQueryPayload(expression)
        if (structured !== null) {
          forms.coded += 1
          expect(answer(structured.filter), expression).toEqual(expected)
          return
        }
        forms.text += 1
        const page = /\[\[(\w{26})\]\]/.exec(expression)?.[1] ?? ''
        expect(answer(readText(expression, page)), expression).toEqual(expected)
        const words = inWords(expression, page)
        if (words.includes('this-page')) forms.thisPage += 1
        if (/prop:\w+[<>=]+(?:\S*\.\.)?today/.test(words)) forms.today += 1
        if (/(?:due|scheduled):today/.test(words)) forms.dueToday += 1
        expect(answer(readText(words, page)), words).toEqual(expected)
      }),
      { numRuns: 500 },
    )
    // No form can stand in for another.
    for (const [form, drawn] of Object.entries(forms)) expect(drawn, form).toBeGreaterThan(0)
  })
})
