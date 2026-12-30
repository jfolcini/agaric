/**
 * Tauri mock handlers -- search and query, as a thin stub.
 *
 * The specs that test what search and the query engine return run on the real
 * backend (the bridge), so the mock answers only what the UI needs to work:
 * search is a substring match on a block's text in the index's fold, and the
 * query commands evaluate tag and property filters. Results come in id order;
 * there is no ranking, sorting, search toggle, search filter or grouping.
 */

import { matchesFtsIndex } from '@/lib/tauri-mock/fts-text'
import {
  buildPageMetaRow,
  assertQueryFilterLeaves,
  datetimeDay,
  isQueryBlock,
  fbqTagFilterMatches,
  listCandidates,
  propertyEqMatches,
  sameValueOf,
  metaRowMatchesExpr,
  ownerSpaceOf,
  pageRequestLimit,
  readActiveSpaceScope,
  type TypedHandlers,
  validationRejection,
} from '@/lib/tauri-mock/handlers/shared'
import { isSavedViewPage } from '@/lib/tauri-mock/page-names'
import { blocks, properties } from '@/lib/tauri-mock/seed'

/** `MAX_SEARCH_RESULTS`: the search commands refuse a larger page. */
const SEARCH_MAX_RESULTS = 100

type Row = Record<string, unknown>

/** Live blocks in id order. */
function liveBlocks(): Row[] {
  return [...blocks.values()]
    .filter((b) => !b['deleted_at'])
    .toSorted((x, y) => (x['id'] as string).localeCompare(y['id'] as string))
}

/** Does the block's text (a page's title is its content) hold `query`, in any case, accents ignored? */
function holdsText(b: Row, query: string): boolean {
  return matchesFtsIndex((b['content'] as string | null) ?? '', query)
}

/**
 * The spaces `SearchFilter.scope` names, or `null` for `all_spaces`. The
 * backend's `SearchScope` deserializer refuses an omitted scope and an empty
 * `spaces` list.
 */
function readSearchScope(filter: Row): string[] | null {
  const scope = filter['scope'] as { kind?: string; space_ids?: string[] } | undefined
  if (scope?.kind === 'all_spaces') return null
  if (scope?.kind !== 'spaces' || !scope.space_ids?.length) {
    throw validationRejection('search scope must be `all_spaces` or a non-empty `spaces` list')
  }
  return scope.space_ids
}

/** The live blocks in the search's scope whose text holds `query`; none for a blank query. */
function searchMatches(query: string, filter: Row): Row[] {
  const spaceIds = readSearchScope(filter)
  const needle = query.trim()
  if (needle === '') return []
  return liveBlocks().filter(
    (b) =>
      (spaceIds === null || spaceIds.includes(ownerSpaceOf(b) ?? '')) &&
      !isSavedViewPage(b) &&
      holdsText(b, needle),
  )
}

/** The page of id-ordered `rows` after `cursor`, which is the id of the last row served. */
function idPage(
  rows: Row[],
  cursor: string | null | undefined,
  limit: number,
): { items: Row[]; nextCursor: string | null; hasMore: boolean } {
  const rest = cursor == null ? rows : rows.filter((b) => (b['id'] as string) > cursor)
  const items = rest.slice(0, limit)
  const hasMore = rest.length > limit
  return { items, nextCursor: hasMore ? (items.at(-1)?.['id'] as string) : null, hasMore }
}

/** The block's values for `key`: its property's scalar and list items, or a reserved column. */
function heldPropertyValues(b: Row, key: string): string[] {
  const prop = properties.get(b['id'] as string)?.get(key)
  if (prop) {
    return [prop['value_text'], prop['value_date'], ...listCandidates(prop, false)].filter(
      (v): v is string => typeof v === 'string',
    )
  }
  const column = ['todo_state', 'priority', 'due_date', 'scheduled_date'].includes(key)
    ? b[key]
    : null
  return typeof column === 'string' ? [column] : []
}

/**
 * A `PropertyFilter` read as equality: the block holds `valueText`, `valueDate`
 * or one of `valueTextIn`, or with no value at all, holds the key. Any other
 * operator or a date range matches nothing.
 */
function propertyEquals(b: Row, pf: Row): boolean {
  if (((pf['operator'] as string | undefined) ?? 'eq').toLowerCase() !== 'eq') return false
  if (pf['valueDateRange'] != null) return false
  const held = heldPropertyValues(b, pf['key'] as string)
  const prop = properties.get(b['id'] as string)?.get(pf['key'] as string)
  const [text, date] = [pf['valueText'], pf['valueDate']]
  const value =
    typeof text === 'string'
      ? { type: 'Text', value: text }
      : typeof date === 'string'
        ? datetimeDay(date)
        : null
  if (prop && value) {
    return propertyEqMatches(prop, value, sameValueOf(b, pf['key'] as string, value))
  }
  const valueTextIn = (pf['valueTextIn'] as string[] | undefined) ?? []
  const wanted =
    valueTextIn.length > 0
      ? valueTextIn
      : [pf['valueText'], pf['valueDate']].filter((v): v is string => typeof v === 'string')
  return wanted.length === 0 ? held.length > 0 : held.some((v) => wanted.includes(v))
}

/** Mirror of `names_template_property`: does the filter ask for template pages? */
function namesTemplateProperty(expr: Row, positive: boolean): boolean {
  switch (expr['type']) {
    case 'Leaf': {
      const p = expr['primitive'] as Row
      if ('matcher' in p) return namesTemplateProperty(p['matcher'] as Row, positive)
      if (p['type'] !== 'HasProperty') return false
      const asked = (p['predicate'] as Row)['type'] as string
      const absent = asked === 'NotExists' || asked === 'Ne'
      return ['template', 'journal-template'].includes(p['key'] as string) && positive !== absent
    }
    case 'Not': {
      return namesTemplateProperty(expr['child'] as Row, !positive)
    }
    default: {
      return (expr['children'] as Row[]).some((c) => namesTemplateProperty(c, positive))
    }
  }
}

/** Is `b` on a template page, or a task on a journal template's? */
export function isTemplateBlock(b: Row): boolean {
  const page = properties.get(b['page_id'] as string)
  const isOn = (key: string) => page?.get(key)?.['value_text'] === 'true'
  return isOn('template') || (isOn('journal-template') && b['todo_state'] != null)
}

export const searchHandlers = {
  run_advanced_query: (args) => {
    const request = ((args as Row)['request'] ?? {}) as Row
    const cursor = request['cursor'] as string | null | undefined
    const filter = (request['filter'] as Row | undefined) ?? { type: 'And', children: [] }
    assertQueryFilterLeaves(filter)
    const limit = pageRequestLimit(request['limit'])
    if (request['groupBy'] != null) {
      return { rows: [], groups: [], nextCursor: null, hasMore: false, totalCount: 0 }
    }
    const fulltext = ((request['fulltext'] as string | null | undefined) ?? '').trim()
    const withTemplates = namesTemplateProperty(filter, true)
    const matched = liveBlocks().filter(
      (b) =>
        ownerSpaceOf(b) === request['spaceId'] &&
        !isSavedViewPage(b) &&
        (withTemplates || !isTemplateBlock(b)) &&
        metaRowMatchesExpr(buildPageMetaRow(b, [], []), filter) &&
        (fulltext === '' || (holdsText(b, fulltext) && !isQueryBlock(b['content']))),
    )
    const page = idPage(matched, cursor, limit)
    return {
      rows: page.items,
      nextCursor: page.nextCursor,
      hasMore: page.hasMore,
      totalCount: cursor == null ? matched.length : null,
    }
  },

  search_blocks: (args) => {
    const a = args as Row
    const limit = pageRequestLimit(a['limit'])
    if (limit > SEARCH_MAX_RESULTS) {
      throw validationRejection(`search limit must be in [1, ${SEARCH_MAX_RESULTS}]; got ${limit}`)
    }
    const matched = searchMatches((a['query'] as string | null) ?? '', (a['filter'] as Row) ?? {})
    const page = idPage(matched, a['cursor'] as string | null | undefined, limit)
    return {
      items: page.items,
      next_cursor: page.nextCursor,
      has_more: page.hasMore,
      total_count: null,
    }
  },

  search_blocks_partitioned: (args) => {
    const a = args as Row
    const pageLimit = a['pageLimit'] as number
    const blockLimit = a['blockLimit'] as number
    const inRange = (n: number) => Number.isInteger(n) && n >= 0 && n <= SEARCH_MAX_RESULTS
    if (!inRange(pageLimit) || !inRange(blockLimit)) {
      throw validationRejection(
        `partitioned search limits must each be in [0, ${SEARCH_MAX_RESULTS}]; ` +
          `got page_limit=${pageLimit}, block_limit=${blockLimit}`,
      )
    }
    const matched = searchMatches((a['query'] as string | null) ?? '', (a['filter'] as Row) ?? {})
    const partition = (rows: Row[], limit: number) => ({
      items: rows.slice(0, limit),
      next_cursor: null,
      has_more: rows.length > limit,
      total_count: null,
    })
    return {
      pages: partition(
        matched.filter((b) => b['block_type'] === 'page'),
        pageLimit,
      ),
      blocks: partition(matched, blockLimit),
    }
  },

  filtered_blocks_query: (args) => {
    const a = args as Row
    const propertyFilters = (a['propertyFilters'] as Row[] | null) ?? []
    const tagFilters = (a['tagFilters'] as Row | null) ?? null
    const spaceId = readActiveSpaceScope('filtered_blocks_query', a)
    const limit = pageRequestLimit(a['limit'])
    const matched = liveBlocks().filter(
      (b) =>
        ownerSpaceOf(b) === spaceId &&
        !isSavedViewPage(b) &&
        propertyFilters.every((pf) => propertyEquals(b, pf)) &&
        fbqTagFilterMatches(b, tagFilters),
    )
    const page = idPage(matched, a['cursor'] as string | null | undefined, limit)
    return {
      items: page.items,
      next_cursor: page.nextCursor,
      has_more: page.hasMore,
      total_count: null,
    }
  },
} satisfies Pick<
  TypedHandlers,
  'run_advanced_query' | 'search_blocks' | 'search_blocks_partitioned' | 'filtered_blocks_query'
>
