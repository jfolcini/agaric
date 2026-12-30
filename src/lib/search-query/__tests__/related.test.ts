/** `on-page:(…)` and `parent:(…)`: a filter that holds a query for another block. */

import { describe, expect, it } from 'vitest'

import type { FilterExpr, Relation } from '@/lib/bindings'
import { compileQueryText, compileQueryTextWithTags, filterToQueryText } from '@/lib/query-text'
import { parse, parseQuery, serialize } from '@/lib/search-query'

const TAG = '01HZ00000000000000000000T1'
const PAGE = '01HZ00000000000000000000P1'
const tags = [{ tag_id: TAG, name: 'client' }]

const leaf = (primitive: Extract<FilterExpr, { type: 'Leaf' }>['primitive']): FilterExpr => ({
  type: 'Leaf',
  primitive,
})
const and = (...children: FilterExpr[]): FilterExpr => ({ type: 'And', children })
const or = (...children: FilterExpr[]): FilterExpr => ({ type: 'Or', children })
const state = (value: string) =>
  leaf({ type: 'State', values: [value], is_null: false, exclude: false })
const client = leaf({ type: 'Tag', tag: TAG })
const onPage = (matcher: FilterExpr) => leaf({ type: 'Related', by: { type: 'Page' }, matcher })
const related = (by: Relation, matcher: FilterExpr) => leaf({ type: 'Related', by, matcher })
const parent = (matcher: FilterExpr) => leaf({ type: 'HasParentMatching', matcher })

const filterOf = (text: string): FilterExpr => {
  const read = compileQueryTextWithTags(text, tags)
  if (!read.ok) throw new Error(JSON.stringify(read.problems))
  return read.filter
}
const problemsOf = (text: string) => {
  const read = compileQueryTextWithTags(text, tags)
  return read.ok ? [] : read.problems
}

describe('a filter on another block, typed', () => {
  it.each<[string, FilterExpr]>([
    ['on-page:(tag:#client)', and(onPage(and(client)))],
    ['parent:(state:TODO)', and(parent(and(state('TODO'))))],
    ['links-to:(tag:#client)', and(related({ type: 'LinksTo' }, and(client)))],
    [
      'NOT below:(state:TODO)',
      { type: 'Not', child: related({ type: 'Below' }, and(state('TODO'))) },
    ],
    ['linked-from:(tag:#client)', and(related({ type: 'LinkedFrom' }, and(client)))],
    ['prop:author:(tag:#client)', and(related({ type: 'Property', key: 'author' }, and(client)))],
    [
      'prop:author:(links-to:(tag:#client))',
      and(
        related(
          { type: 'Property', key: 'author' },
          and(related({ type: 'LinksTo' }, and(client))),
        ),
      ),
    ],
    ['state:TODO on-page:(tag:#client)', and(state('TODO'), onPage(and(client)))],
    ['on-page:(tag:#client OR state:DONE)', and(onPage(or(client, state('DONE'))))],
    [
      'on-page:(parent:(state:TODO) NOT state:DONE)',
      and(onPage(and(parent(and(state('TODO'))), { type: 'Not', child: state('DONE') }))),
    ],
    ['NOT on-page:(tag:#client)', { type: 'Not', child: onPage(and(client)) }],
    ['(state:TODO OR on-page:(tag:#client))', or(state('TODO'), onPage(and(client)))],
    [
      '(on-page:(tag:#client) OR state:TODO) state:DOING',
      and(state('DOING'), or(onPage(and(client)), state('TODO'))),
    ],
    [
      'on-page:(prop:note=":) ok" state:TODO)',
      and(
        onPage(
          and(
            state('TODO'),
            leaf({
              type: 'HasProperty',
              key: 'note',
              predicate: { type: 'Eq', value: { type: 'Text', value: ':) ok' } },
            }),
          ),
        ),
      ),
    ],
  ])('%s', (text, filter) => {
    expect(filterOf(text)).toEqual(filter)
    const { filters } = parseQuery(text)
    expect(filters.every((f) => f.kind !== 'invalid')).toBe(true)
    expect(serialize(parseQuery(serialize(parseQuery(text))))).toBe(serialize(parseQuery(text)))
  })

  it.each([
    ['state:TODO on-page:(stat:x)', 'stat:x', 21],
    ['on-page:(parent:(tag:#nobody))', 'tag:#nobody', 18],
    ['on-page:(links-to:[[Nowhere]])', 'links-to:[[Nowhere]]', 10],
    ['on-page:()', 'on-page:()', 1],
    ['on-page:(cats)', 'on-page:(cats)', 1],
    ['on-page:', 'on-page:', 1],
    ['below:', 'below:', 1],
    ['links-to:(state:TODO', 'links-to:(state:TODO', 1],
    ['prop:author:()', 'prop:author:()', 1],
    ['state:TODO prop:author:(stat:x)', 'stat:x', 25],
    ['on-page:work', 'on-page:work', 1],
    ['on-page:(state:TODO', 'on-page:(state:TODO', 1],
    ['on-page:(state:TODO)x', 'on-page:(state:TODO)x', 1],
  ])('%s names %s at column %i', (text, token, column) => {
    expect(problemsOf(text)).toEqual([expect.objectContaining({ token, column })])
  })

  it.each([
    ['on-page:', 'on-page'],
    ['below:work', 'below'],
    ['prop:author:()', 'prop:author'],
  ])('%s asks for a filter in its parentheses', (text, word) => {
    expect(problemsOf(text)[0]?.message).toContain(`write a filter in parentheses after '${word}:'`)
  })

  it('says which words are no filter', () => {
    expect(problemsOf('on-page:(cats state:TODO)')[0]?.message).toContain("'cats'")
  })

  it('looks up the tags and pages named inside', async () => {
    const read = await compileQueryText('on-page:(tag:#client links-to:[[Acme]])', {
      listTags: async () => tags,
      findPage: async (title) => (title === 'Acme' ? PAGE : null),
    })
    expect(read).toEqual(
      expect.objectContaining({
        ok: true,
        filter: and(onPage(and(client, leaf({ type: 'LinksTo', target: PAGE })))),
      }),
    )
  })

  it('an edited: day inside keeps the text from the builder, as one outside does', () => {
    expect(compileQueryTextWithTags('on-page:(edited:2026-01-05)', [])).toMatchObject({
      textOnly: true,
    })
    expect(compileQueryTextWithTags('on-page:(due:today)', [])).toMatchObject({ textOnly: false })
    expect(compileQueryTextWithTags('NOT on-page:(edited:2026-01-05)', [])).toMatchObject({
      textOnly: true,
    })
  })

  it('in a group with an OR it leaves nothing of itself to the text search', () => {
    const { filters, freeText } = parseQuery('((on-page:(state:TODO) OR tag:#a) tag:#b)')
    expect(filters.map(({ kind }) => kind)).toEqual(['related', 'tag', 'tag'])
    expect(freeText).toBe('')
    expect(filters[0]?.span).toEqual([2, 22])
  })

  it.each([
    ['not-prop:author:(prop:country=Spain)', 'author:(prop:country'],
    ['prop:author(prop:country=Spain)', 'author(prop:country'],
  ])('%s is no property of that odd name', (text, key) => {
    expect(problemsOf(text)).toEqual([
      expect.objectContaining({ token: text, message: expect.stringContaining(key) }),
    ])
  })

  it('a `)` in the title of a page closes nothing', () => {
    expect(problemsOf('on-page:(links-to:[[Smile :) twice]] state:TODO)')).toEqual([
      expect.objectContaining({ token: 'links-to:[[Smile :) twice]]' }),
    ])
  })

  it('the search box refuses it and says where it works', () => {
    const { filters } = parse('cats on-page:(tag:#client)')
    expect(filters).toEqual([
      expect.objectContaining({
        kind: 'invalid',
        source: 'on-page:(tag:#client)',
        error: expect.stringContaining('on-page:(…) works in a query block'),
      }),
    ])
  })
})

describe('the builder saves it as text', () => {
  it.each([
    [and(onPage(client)), `on-page:(#[${TAG}])`],
    [and(related({ type: 'LinksTo' }, client)), `links-to:(#[${TAG}])`],
    [and(related({ type: 'Below' }, client)), `below:(#[${TAG}])`],
    [and(related({ type: 'LinkedFrom' }, client)), `linked-from:(#[${TAG}])`],
    [and(related({ type: 'Property', key: 'author' }, client)), `prop:author:(#[${TAG}])`],
    [and(parent(and(state('TODO'), client))), `parent:(state:TODO #[${TAG}])`],
    [
      and(state('TODO'), { type: 'Not', child: onPage(or(client, state('DONE'))) }),
      `state:TODO NOT on-page:(#[${TAG}] OR state:DONE)`,
    ],
  ] as Array<[FilterExpr, string]>)('%j', (filter, text) => {
    expect(filterToQueryText(filter)).toBe(text)
  })

  it('but not for a property whose name the text cannot hold', () => {
    const by: Relation = { type: 'Property', key: 'my author' }
    expect(filterToQueryText(and(related(by, client)))).toBeNull()
  })

  it('but not over a filter with no text of its own', () => {
    expect(filterToQueryText(and(onPage(leaf({ type: 'Orphan' }))))).toBeNull()
  })
})
