/**
 * A query block returns what the search box returns for the same text.
 *
 * `conformance/fixtures/query_text_tokens_match_search.json` and
 * `query_text_conditions_match_search.json` hold, per text, the
 * request the search box sends and the one a query block sends, with the rows
 * the backend answers each with. Here each text is shown to produce exactly
 * those two requests, and the two recorded answers to be the same rows.
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'

import { invoke } from '@tauri-apps/api/core'
import { describe, expect, it, vi } from 'vitest'

import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { astFilterParams, treeFilterParams } from '@/components/SearchPanel/searchFilterParams'
import { searchBlocks } from '@/lib/ipc-helpers'
import { compileQueryTextWithTags } from '@/lib/query-text'
import { astToFilterProjection, parse } from '@/lib/search-query'
import { searchTree } from '@/lib/search-query/compile-filter'

interface Step {
  name: string
  args: Record<string, unknown>
}

interface Fixture {
  queries: Step[]
  expected_queries: Array<{ name: string; rows: string[] }>
}

const read = (name: string): Fixture =>
  JSON.parse(
    readFileSync(
      path.resolve(import.meta.dirname, `../../../conformance/fixtures/${name}.json`),
      'utf8',
    ),
  ) as Fixture

const TOKENS = read('query_text_tokens_match_search')
const CONDITIONS = read('query_text_conditions_match_search')

const RELATED = read('query_related_blocks')
const LINKED = read('query_linked_page_blocks')
const BELOW = read('query_below_blocks')

const SPACE = '0000000000000000000000SPACE'
const TAGS = [{ tag_id: 'S8', name: 'urgent' }]
const PAGES = new Map([['Ursula K. Le Guin', '000000000000000000000000S1']])
// `block_due_overdue` is `due:overdue` as it compiles on this day.
const TODAY = new Date(2026, 0, 1)

function step(fixture: Fixture, name: string): Step {
  const found = fixture.queries.find((q) => q.name === name)
  if (!found) throw new Error(`no step ${name}`)
  return found
}

function rows(fixture: Fixture, name: string): string[] {
  const found = fixture.expected_queries.find((q) => q.name === name)
  if (!found) throw new Error(`no recorded answer for ${name}`)
  return found.rows.toSorted()
}

/** A request without the fields that say nothing: the wire's defaults, and its scope. */
function stated(filter: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(filter).filter(
      ([key, value]) =>
        key !== 'scope' &&
        value != null &&
        value !== false &&
        !(Array.isArray(value) && value.length === 0),
    ),
  )
}

/** The `search_blocks` request the search box sends for `text`. */
async function searchRequest(text: string) {
  const ast = parse(text)
  const projection = astToFilterProjection(ast)
  const tagIds = projection.tagNames.flatMap(
    (name) => TAGS.find((tag) => tag.name === name)?.tag_id ?? [],
  )
  const tree = searchTree(ast)
  const params = tree
    ? treeFilterParams(tree, new Map(TAGS.map((tag) => [tag.name, tag.tag_id])), PAGES)
    : astFilterParams(projection, tagIds)
  vi.mocked(invoke).mockImplementation(
    mockInvokeCommands({
      search_blocks: () => ({ items: [], next_cursor: null, has_more: false, total_count: null }),
    }),
  )
  await searchBlocks({
    query: ast.freeText,
    ...params,
    spaceId: SPACE,
  })
  const sent = vi.mocked(invoke).mock.lastCall?.[1] as {
    query: string
    filter: Record<string, unknown>
  }
  return { query: sent.query, filter: stated(sent.filter) }
}

async function expectSameRows(
  fixture: Fixture,
  text: string,
  name: string,
  expected: string[],
): Promise<void> {
  const search = step(fixture, `search_${name}`).args as {
    query: string
    filter: Record<string, unknown>
  }
  expect(await searchRequest(text)).toEqual({ query: search.query, filter: stated(search.filter) })

  const compiled = compileQueryTextWithTags(text, TAGS, TODAY, PAGES)
  if (!compiled.ok) throw new Error(`"${text}" did not compile`)
  const { filter, fulltext = '' } = step(fixture, `block_${name}`).args['request'] as {
    filter: unknown
    fulltext?: string
  }
  expect({ filter: compiled.filter, fulltext: compiled.fulltext }).toEqual({ filter, fulltext })

  expect(rows(fixture, `search_${name}`)).toEqual(expected)
  expect(rows(fixture, `block_${name}`)).toEqual(expected)
}

describe('a query block and the search box, text by text', () => {
  it.each([
    ['path:alpha', 'path', ['B1', 'B2', 'B3', 'B4']],
    ['not-path:alpha', 'not_path', ['B5', 'B6', 'B7', 'B8']],
    ['under:#urgent', 'under', ['B2', 'B3', 'B7']],
    ['launch', 'text', ['B2', 'B6']],
    ['state:TODO launch', 'text_and_state', ['B2']],
    ['la', 'short_text', ['B2', 'B4', 'B6']],
    ['launch pl', 'text_and_short', ['B2']],
    ['due:overdue', 'due_overdue', ['B2']],
    ['edited:7d', 'edited', ['B2', 'B3', 'B4', 'B6', 'B7']],
    ['edited:older OR state:TODO', 'edited_or', ['B1', 'B2', 'B5', 'B8']],
    // An OR between filters: one `filterExpr` in the search box.
    ['path:beta OR tag:#urgent', 'or', ['B2', 'B5', 'B6', 'B7']],
    ['state:TODO tag:#urgent OR path:beta', 'or_precedence', ['B2', 'B5', 'B6', 'B7']],
    ['launch (state:TODO OR state:DONE)', 'or_beside_text', ['B2', 'B6']],
  ])('%s', (text, name, expected) => expectSameRows(TOKENS, text, name, expected))

  const ALL = ['B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7', 'B8']
  it.each([
    ['prop:stars>=4', 'prop_order', ['B3', 'B4']],
    ['prop:stars=4..4.5', 'prop_range', ['B3']],
    // One of the scores 0 and 9 is at least 1 and the other at most 5: neither is in the range.
    ['prop:scores=1..5', 'prop_range_of_list', []],
    ['prop:scores=5..9', 'prop_range_in_list', ['B6']],
    ['prop:finished=2026-01-01..2026-06-30', 'prop_dates', ['B3']],
    ['prop:author=[[Ursula K. Le Guin]]', 'prop_page', ['B3']],
    ['prop:read=true', 'prop_ticked', ['B3']],
    ['not-prop:read=false', 'prop_not_unticked', ['B1', 'B2', 'B3', 'B5', 'B6', 'B7', 'B8']],
    ['prop:note~=ALOUD', 'prop_contains', ['B5']],
    ['prop:note^=READ', 'prop_starts', ['B5']],
    ['not-prop:stars>=5', 'prop_not_order', ['B1', 'B2', 'B3', 'B5', 'B6', 'B7', 'B8']],
    ['due:2026-01-01..2026-01-15', 'due_range', ['B4']],
    ['created:1969-12-31..1970-01-01', 'created', ALL],
    ['created:>1970-01-01', 'created_after', []],
    ['block-type:page', 'block_type', ['B1', 'B2']],
    // B8 is a query block naming the page, which is no link to it.
    ['links-to:[[Ursula K. Le Guin]]', 'links_to', ['B3']],
    ['linked-from:[[Ursula K. Le Guin]]', 'linked_from', ['B2']],
    ['NOT state:TODO prop:stars>=4', 'not', ['B3']],
    ['prop:stars>=4 NOT (state:TODO prop:read=true)', 'not_group', ['B3', 'B4']],
  ])('%s', (text, name, expected) => expectSameRows(CONDITIONS, text, name, expected))
})

/** `text` compiles to the request of the step `name`, which the backend answers with `expected`. */
function expectRows(fixture: Fixture, text: string, name: string, expected: string[]): void {
  const compiled = compileQueryTextWithTags(text, TAGS, TODAY, PAGES)
  if (!compiled.ok) throw new Error(`"${text}" did not compile`)
  const { filter } = step(fixture, name).args['request'] as { filter: unknown }
  expect(compiled.filter).toEqual(filter)
  expect(rows(fixture, name)).toEqual(expected)
}

describe('a query block with a filter on another block', () => {
  it.each([
    ['on-page:(prop:city=Porto)', 'on_page', ['B1', 'B3', 'B4']],
    ['state:TODO on-page:(prop:city=Porto)', 'on_page_and', ['B3']],
    ['NOT on-page:(prop:city=Porto)', 'on_page_not', ['B2', 'B5', 'B6']],
    ['on-page:(prop:city=Porto OR path:umb)', 'on_page_or', ['B1', 'B2', 'B3', 'B4', 'B5', 'B6']],
    ['parent:(state:TODO)', 'parent', ['B4']],
    ['parent:(on-page:(prop:city=Porto) state:TODO)', 'parent_on_page', ['B4']],
  ])('%s', (text, name, expected) => expectRows(RELATED, text, name, expected))

  it.each([
    ['links-to:(prop:city=Porto)', 'links_to', ['B3']],
    ['NOT links-to:(prop:city=Porto)', 'links_to_not', ['B1', 'B2', 'B4', 'B5', 'B6', 'B7', 'B9']],
    ['linked-from:(prop:city=Porto)', 'linked_from', ['B2']],
    ['prop:client:(prop:city=Porto)', 'property', ['B6']],
    ['prop:people:(prop:city=Porto)', 'property_list', ['B7']],
  ])('%s', (text, name, expected) => expectRows(LINKED, text, name, expected))

  it.each([
    ['below:(state:TODO)', 'below', ['B1', 'B2']],
    ['block-type:page NOT below:(state:TODO)', 'pages_with_none', ['B4', 'B6']],
  ])('%s', (text, name, expected) => expectRows(BELOW, text, name, expected))
})
