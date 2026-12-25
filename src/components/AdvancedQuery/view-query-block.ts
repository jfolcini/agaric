/** A saved query as the `{{query …}}` line that lists the same blocks (*Copy as query block*). */

import { needsBlockPath } from '@/editor/extensions/html-paste'
import { parseLine, serialize } from '@/editor/markdown-serializer'
import type { InlineNode } from '@/editor/types'
import type { SortKey } from '@/lib/bindings'
import { encodeInlineQueryPayload } from '@/lib/inline-query-spec'
import {
  readQueryColumns,
  readQuerySort,
  writeQueryColumns,
  writeQueryFilters,
  writeQuerySort,
} from '@/lib/query-result-columns'
import { filterToQueryText, unescapeQueryText } from '@/lib/query-text'
import { parseQuerySpec, type SavedQuerySpec } from '@/stores/advancedQuery'

/** Why no line holds a view, as the i18n key that says it: its words by themselves, or only beside its conditions. */
export type ViewUnfit = 'copyUnfitWords' | 'copyUnfit'

/** What a view can have that a query block cannot. */
export type ViewOnlyPart = 'columns' | 'order' | 'groups' | 'summaries' | 'board'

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

const queryLine = (query: string): string => `{{query ${query}}}`

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)
const directed = (sort: SortKey[]): SortKey[] =>
  sort.map(({ source, desc }) => ({ source, desc: desc ?? false }))

/** The order a query with words has anyway. */
const BEST_FIRST: SortKey[] = [{ source: { type: 'Relevance' }, desc: false }]

/** The query a block reads from `query`'s line once it is pasted; `null` when a paste changes it. */
function pastedQuery(query: string): string | null {
  const line = pastable(queryLine(query))
  return line && line.slice('{{query '.length, -2)
}

/**
 * The readable line for a view, and what of its table no word of it holds;
 * `null` when no such line holds its conditions.
 */
function readableBlock(spec: SavedQuerySpec): ViewQueryBlock | null {
  const { columns } = spec
  const sort = same(directed(spec.sort), BEST_FIRST) ? [] : spec.sort
  const conditions = filterToQueryText(spec.filter, spec.fulltext)
  if (conditions === null) return null
  let query = spec.view === 'table' ? `${conditions} table:true` : conditions
  if (spec.filters) query = writeQueryFilters(query, spec.filters)
  const leftOut: ViewOnlyPart[] = []
  const add = (part: ViewOnlyPart, next: string, holds: (pasted: string) => boolean): void => {
    const pasted = pastedQuery(next)
    if (pasted !== null && holds(pasted)) query = next
    else leftOut.push(part)
  }
  if (columns) {
    add('columns', writeQueryColumns(query, columns), (pasted) =>
      same(readQueryColumns(pasted), columns),
    )
  }
  if (sort.length > 0) {
    add('order', writeQuerySort(query, sort), (pasted) =>
      same(directed(readQuerySort(pasted)), directed(sort)),
    )
  }
  const line = pastable(queryLine(query))
  return line === null ? null : { line, leftOut }
}

/**
 * The line for the saved view `payload`, or why no line holds its words: the
 * coded form has no place for them. Throws, as opening the view does, when the
 * payload cannot be read.
 */
export function viewQueryBlock(payload: unknown): ViewQueryBlock | ViewUnfit {
  const spec = parseQuerySpec(payload)
  const { filter, fulltext, view, columns, filters } = spec
  const words = fulltext.trim() !== ''
  const readable = readableBlock(spec)
  if (readable === null && words) {
    const alone = filterToQueryText({ type: 'And', children: [] }, fulltext)
    const wordsAlone = alone && pastable(queryLine(alone))
    return wordsAlone === null ? 'copyUnfitWords' : 'copyUnfit'
  }
  const has: Partial<Record<ViewOnlyPart, boolean>> = {
    // A table shows no groups.
    groups: spec.group_by !== null && view !== 'table',
    summaries: spec.aggregates.length > 0,
    board: view === 'board',
  }
  const unshown = (['groups', 'summaries', 'board'] as const).filter((part) => has[part])
  if (readable !== null && (words || readable.leftOut.length === 0)) {
    return { line: readable.line, leftOut: [...readable.leftOut, ...unshown] }
  }
  // An order by relevance needs words to be relevant to.
  const sort = spec.sort.filter(({ source }) => source.type !== 'Relevance')
  const coded = encodeInlineQueryPayload({
    filter,
    table: view === 'table',
    ...(columns ? { columns } : {}),
    ...(sort.length > 0 ? { sort } : {}),
    ...(filters ? { filters } : {}),
  })
  return { line: queryLine(coded), leftOut: unshown }
}
