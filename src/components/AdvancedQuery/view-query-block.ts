/** A saved query as the `{{query …}}` line that lists the same blocks (*Copy as query block*). */

import { encodeInlineQueryPayload } from '@/lib/inline-query-spec'
import { filterToQueryText } from '@/lib/query-text'
import { parseQuerySpec } from '@/stores/advancedQuery'

/** What a view can have that a query block cannot. */
export type ViewOnlyPart = 'order' | 'groups' | 'summaries' | 'board'

export interface ViewQueryBlock {
  line: string
  /** What the view has and the line leaves out. */
  leftOut: ViewOnlyPart[]
}

/**
 * The line for the saved view `payload`, or `null` when no line holds both its
 * words and its conditions: the coded form has no place for words. Throws, as
 * opening the view does, when the payload cannot be read.
 */
export function viewQueryBlock(payload: unknown): ViewQueryBlock | null {
  const spec = parseQuerySpec(payload)
  const text = filterToQueryText(spec.filter, spec.fulltext)
  if (text === null && spec.fulltext.trim() !== '') return null
  const query = text ?? encodeInlineQueryPayload({ filter: spec.filter, table: false })
  const has: Record<ViewOnlyPart, boolean> = {
    order: spec.sort.length > 0,
    groups: spec.group_by !== null,
    summaries: spec.aggregates.length > 0,
    board: spec.view === 'board',
  }
  return {
    line: `{{query ${query}}}`,
    leftOut: (['order', 'groups', 'summaries', 'board'] as const).filter((part) => has[part]),
  }
}
