/** A saved query as the `{{query …}}` line that lists the same blocks (*Copy as query block*). */

import { needsBlockPath } from '@/editor/extensions/html-paste'
import { parseLine, serialize } from '@/editor/markdown-serializer'
import type { InlineNode } from '@/editor/types'
import type { FilterExpr } from '@/lib/bindings'
import { encodeInlineQueryPayload } from '@/lib/inline-query-spec'
import { filterToQueryText, unescapeQueryText } from '@/lib/query-text'
import { parseQuerySpec } from '@/stores/advancedQuery'

/** Why no line holds a view, as the i18n key that says it: its words by themselves, or only beside its conditions. */
export type ViewUnfit = 'copyUnfitWords' | 'copyUnfit'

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

/** The readable line for `filter` and `fulltext`, `null` when no such line holds them. */
function readableLine(filter: FilterExpr, fulltext: string): string | null {
  const text = filterToQueryText(filter, fulltext)
  return text === null ? null : pastable(`{{query ${text}}}`)
}

/**
 * The line for the saved view `payload`, or why no line holds its words: the
 * coded form has no place for them. Throws, as opening the view does, when the
 * payload cannot be read.
 */
export function viewQueryBlock(payload: unknown): ViewQueryBlock | ViewUnfit {
  const spec = parseQuerySpec(payload)
  const readable = readableLine(spec.filter, spec.fulltext)
  if (readable === null && spec.fulltext.trim() !== '') {
    const wordsAlone = readableLine({ type: 'And', children: [] }, spec.fulltext)
    return wordsAlone === null ? 'copyUnfitWords' : 'copyUnfit'
  }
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
