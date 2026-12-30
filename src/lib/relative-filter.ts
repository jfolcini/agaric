/**
 * What a filter says by a word and not by a value: `this-week` in the place of
 * a day, `this-page` in the place of a page. The query builders keep the word in
 * the filter, so a saved view or a query block means it anew each time it is read.
 */

import type { FilterExpr, FilterPrimitive } from '@/lib/bindings'
import { DATE_WORDS } from '@/lib/column-filter'
import { THIS_PAGE } from '@/lib/search-query/property-value'
import { resolveNamedDate } from '@/lib/search-query/resolve-date'

export const isDateWord = (date: string): boolean =>
  (DATE_WORDS as readonly string[]).includes(date)

function readLeaf(leaf: FilterPrimitive, today: Date, thisPage: string): FilterPrimitive {
  const page = (id: string): string => (id === THIS_PAGE ? thisPage : id)
  if (leaf.type === 'DueDate' || leaf.type === 'Scheduled') {
    const { predicate } = leaf
    const read = predicate.type === 'On' ? resolveNamedDate(predicate.date, today) : null
    return read ? { ...leaf, predicate: read } : leaf
  }
  if (leaf.type === 'LinksTo') return { ...leaf, target: page(leaf.target) }
  if (leaf.type === 'LinkedFrom') return { ...leaf, source: page(leaf.source) }
  if (leaf.type === 'HasProperty') {
    const { predicate } = leaf
    if (!('value' in predicate) || predicate.value.type !== 'Ref') return leaf
    const value = { ...predicate.value, value: page(predicate.value.value) }
    return { ...leaf, predicate: { ...predicate, value } }
  }
  if (leaf.type === 'HasParentMatching' || leaf.type === 'Related') {
    return { ...leaf, matcher: withRelativeRead(leaf.matcher, today, thisPage) }
  }
  return leaf
}

/** `expr` as the engine runs it on `today`, on the page `thisPage`; away from a page, `this-page` is none. */
export function withRelativeRead(
  expr: FilterExpr,
  today: Date,
  thisPage: string = THIS_PAGE,
): FilterExpr {
  if (expr.type === 'Leaf') {
    return { type: 'Leaf', primitive: readLeaf(expr.primitive, today, thisPage) }
  }
  if (expr.type === 'Not') {
    return { type: 'Not', child: withRelativeRead(expr.child, today, thisPage) }
  }
  return {
    type: expr.type,
    children: expr.children.map((child) => withRelativeRead(child, today, thisPage)),
  }
}
