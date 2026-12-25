/** The rows a tag is on directly, newest first unless its table sorts, a page of them at a time. */

import { ofType, useQueryRows } from '@/components/pages/use-query-rows'
import type { FilterExpr, SortKey } from '@/lib/bindings'

/** Every query about what a tag is on starts with this. */
export const TAGGED_ITEMS_KEY = ['taggedItems'] as const

/**
 * Which of a tag's rows: its pages, its blocks, or, for a tag with fields
 * (`keys`), its table (the pages, and the blocks with a value in a field), in
 * its own order when `sort` gives one, and the blocks that leaves.
 */
export type TaggedPart =
  | { kind: 'page' | 'content' }
  | { kind: 'rest'; keys: readonly string[] }
  | { kind: 'table'; keys: readonly string[]; sort: SortKey[] }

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

/** The rows of `part` that carry `tagId` directly; the table's come with their properties. */
export function useTaggedRows(tagId: string, part: TaggedPart) {
  return useQueryRows(
    [...TAGGED_ITEMS_KEY, tagId, part],
    [{ type: 'Leaf', primitive: { type: 'TagOrRef', tag: tagId } }, ...partFilter(part)],
    part.kind === 'table',
    'sort' in part ? part.sort : [],
  )
}
