/** The rows a tag is on, newest first, a page of them at a time. */

import { ofType, useQueryRows } from '@/components/pages/use-query-rows'
import type { FilterExpr } from '@/lib/bindings'

/** Every query about what a tag is on starts with this. */
export const TAGGED_ITEMS_KEY = ['taggedItems'] as const

/**
 * Which of a tag's rows: its pages, its blocks, or, for a tag with fields
 * (`keys`), its table (the pages, and the blocks with a value in a field) and
 * the blocks that leaves.
 */
export type TaggedPart =
  | { kind: 'page' | 'content' }
  | { kind: 'table' | 'rest'; keys: readonly string[] }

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

/**
 * The rows of `part` that carry `tagId` directly, or with `nested` a tag nested
 * under it; the table's come with their properties.
 */
export function useTaggedRows(tagId: string, part: TaggedPart, nested = false) {
  return useQueryRows(
    [...TAGGED_ITEMS_KEY, tagId, part, nested],
    [carries(tagId, nested), ...partFilter(part)],
    part.kind === 'table',
  )
}
