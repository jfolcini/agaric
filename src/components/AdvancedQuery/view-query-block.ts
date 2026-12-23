/** A saved query as the `{{query …}}` line that lists the same blocks (*Copy as query block*). */

import { needsBlockPath } from '@/editor/extensions/html-paste'
import { parseLine, serialize } from '@/editor/markdown-serializer'
import type { InlineNode } from '@/editor/types'
import { encodeInlineQueryPayload } from '@/lib/inline-query-spec'
import { filterToQueryText, unescapeQueryText } from '@/lib/query-text'
import { parseQuerySpec } from '@/stores/advancedQuery'

/** What a view can have that a query block cannot. */
export type ViewOnlyPart = 'order' | 'groups' | 'summaries' | 'board'

export interface ViewQueryBlock {
  line: string
  /** What the view has and the line leaves out. */
  leftOut: ViewOnlyPart[]
}

const stored = (content: InlineNode[]): string =>
  serialize({ type: 'doc', content: [{ type: 'paragraph', content }] })

/**
 * `line`, escaped as the editor stores it typed where a paste, which reads it as
 * Markdown, would change it (`__init__`); `null` when a paste changes that too.
 */
function pastable(line: string): string | null {
  const keeps = (form: string): boolean =>
    !needsBlockPath(form) && unescapeQueryText(stored(parseLine(form))) === line
  return [line, stored([{ type: 'text', text: line }])].find(keeps) ?? null
}

/**
 * The line for the saved view `payload`, or `null` when no line holds both its
 * words and its conditions: the coded form has no place for words. Throws, as
 * opening the view does, when the payload cannot be read.
 */
export function viewQueryBlock(payload: unknown): ViewQueryBlock | null {
  const spec = parseQuerySpec(payload)
  const text = filterToQueryText(spec.filter, spec.fulltext)
  const readable = text === null ? null : pastable(`{{query ${text}}}`)
  if (readable === null && spec.fulltext.trim() !== '') return null
  const coded = encodeInlineQueryPayload({ filter: spec.filter, table: false })
  const has: Record<ViewOnlyPart, boolean> = {
    order: spec.sort.length > 0,
    groups: spec.group_by !== null,
    summaries: spec.aggregates.length > 0,
    board: spec.view === 'board',
  }
  return {
    line: readable ?? `{{query ${coded}}}`,
    leftOut: (['order', 'groups', 'summaries', 'board'] as const).filter((part) => has[part]),
  }
}
