/** The rows a tag is on, newest first unless its table sorts, a page of them at a time. */

import { ofType, useQueryRows } from '@/components/pages/use-query-rows'
import type { TagTable } from '@/components/pages/use-tag-table'
import { useToday } from '@/hooks/useToday'
import type { FilterExpr } from '@/lib/bindings'
import { withColumnFilters } from '@/lib/column-filter'

/** Every query about what a tag is on starts with this. */
export const TAGGED_ITEMS_KEY = ['taggedItems'] as const

/**
 * Which of a tag's rows: its pages, its blocks, or, for a tag with fields
 * (`keys`), its table (the pages, and the blocks with a value in a field), in
 * its own order when `sort` gives one and only those `filters` keep, and the
 * blocks with no value in a field. These two also list, with `nested`, what
 * carries a tag nested under it.
 */
export type TaggedPart =
  | { kind: 'page' | 'content' }
  | ({ kind: 'rest'; keys: readonly string[] } & Pick<TagTable, 'nested'>)
  | ({ kind: 'table'; keys: readonly string[] } & Pick<TagTable, 'sort' | 'filters' | 'nested'>)

function partFilter(part: TaggedPart): FilterExpr[] {
  if (!('keys' in part)) return [ofType(part.kind)]
  const filled = part.keys.map((key): FilterExpr => ({
    type: 'Leaf',
    primitive: { type: 'HasProperty', key, predicate: { type: 'Exists' } },
  }))
  return part.kind === 'table'
    ? [ofType('page', 'content'), { type: 'Or', children: [ofType('page'), ...filled] }]
    : [ofType('content'), { type: 'Not', child: { type: 'Or', children: filled } }]
}

/** What carries `tagId`, or with `nested` a tag nested under it too. */
function carries(tagId: string, nested: boolean): FilterExpr {
  const own: FilterExpr = { type: 'Leaf', primitive: { type: 'TagOrRef', tag: tagId } }
  if (!nested) return own
  // `Tag` leaves out a query block that names the tag, which `own` lists.
  return { type: 'Or', children: [own, { type: 'Leaf', primitive: { type: 'Tag', tag: tagId } }] }
}

/** The rows of `part` for `tagId`; the table's come with their properties. */
export function useTaggedRows(tagId: string, part: TaggedPart) {
  const today = useToday()
  const carried: FilterExpr = {
    type: 'And',
    children: [carries(tagId, 'nested' in part && part.nested), ...partFilter(part)],
  }
  return useQueryRows(
    // The day too: a filter such as *this week* asks for another then.
    [...TAGGED_ITEMS_KEY, tagId, part, today],
    withColumnFilters(carried, 'filters' in part ? part.filters : []),
    part.kind === 'table',
    'sort' in part ? part.sort : [],
  )
}
