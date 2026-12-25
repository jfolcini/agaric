/**
 * The values, the saved column choice and the saved sort of an inline query's table.
 *
 * The four reserved block fields (`todo_state`, `priority`, `due_date`,
 * `scheduled_date`) are read straight off `BlockRow`. Arbitrary *custom*
 * properties live in the separate `block_props` table and are not carried on
 * `BlockRow`, so they are fetched per result block via `getBatchProperties`
 * and mapped here to display values.
 */

import type { PropertyRow, SortKey } from '@/lib/bindings'
import { isInternalPropertyKey } from '@/lib/block-utils'
import { parseSortWord, sortWord } from '@/lib/column-sort'
import { formatDatetimeForDisplay } from '@/lib/datetime-value'
import { decodeInlineQueryPayload, encodeInlineQueryPayload } from '@/lib/inline-query-spec'
import { APP_MANAGED_BUILTIN_KEYS } from '@/lib/property-save-utils'
import { unescapeQueryText } from '@/lib/query-text'

/** Keys never surfaced as a custom column: the reserved block fields (columns
 * of their own), the app's bookkeeping keys, and the space
 * membership. */
export function isExcludedColumnKey(key: string): boolean {
  return APP_MANAGED_BUILTIN_KEYS.has(key) || isInternalPropertyKey(key)
}

/** Render a property row to a display string, or `null` when it carries no
 * value. Mirrors the typed-column precedence used elsewhere (text → num →
 * date → ref → bool); a list is its items joined, and a datetime
 * its local date and time, as its chip shows it. */
export function propertyRowDisplay(row: PropertyRow): string | null {
  if (row.value_list != null) {
    return row.value_list.map((item) => formatDatetimeForDisplay(String(item))).join(', ')
  }
  if (row.value_text != null && row.value_text !== '') return row.value_text
  if (row.value_num != null) return String(row.value_num)
  if (row.value_date != null && row.value_date !== '')
    return formatDatetimeForDisplay(row.value_date)
  if (row.value_ref != null && row.value_ref !== '') return row.value_ref
  if (row.value_bool != null) return row.value_bool ? 'true' : 'false'
  return null
}

/** Build a per-block map of custom-property key → display value from a
 * `getBatchProperties` result, dropping reserved/internal keys and rows with
 * no displayable value. */
export function buildCustomPropsMap(
  batch: Record<string, PropertyRow[]>,
): Map<string, Map<string, string>> {
  const byBlock = new Map<string, Map<string, string>>()
  for (const [blockId, rows] of Object.entries(batch)) {
    const props = new Map<string, string>()
    for (const row of rows) {
      if (isExcludedColumnKey(row.key)) continue
      const display = propertyRowDisplay(row)
      if (display == null) continue
      props.set(row.key, display)
    }
    if (props.size > 0) byBlock.set(blockId, props)
  }
  return byBlock
}

/** A text query names its columns as `columns:a,b`, beside `table:true`. */
const TEXT_COLUMNS_PARAM = /(?:^|\s)columns:(\S*)/

/** The table columns a `{{query}}` payload names in order, or `null` to derive them. */
export function readQueryColumns(expression: string): string[] | null {
  const structured = decodeInlineQueryPayload(expression)
  if (structured) return structured.columns ?? null
  const match = TEXT_COLUMNS_PARAM.exec(unescapeQueryText(expression))
  return match ? (match[1] ?? '').split(',').filter((key) => key !== '') : null
}

/** `expression` naming `columns` as its table columns, or naming none when `null`. */
export function writeQueryColumns(expression: string, columns: string[] | null): string {
  const structured = decodeInlineQueryPayload(expression)
  if (structured) {
    const { columns: _, ...rest } = structured
    return encodeInlineQueryPayload(columns ? { ...rest, columns } : rest)
  }
  const text = expression.replace(TEXT_COLUMNS_PARAM, '').trim()
  return columns ? `${text} columns:${columns.join(',')}` : text
}

/** A text query's sort, beside its columns. */
const TEXT_SORT_PARAM = /(?:^|\s)sort:(\S*)/

/** What a `{{query}}` payload sorts its table by; empty for the engine's own order. */
export function readQuerySort(expression: string): SortKey[] {
  const structured = decodeInlineQueryPayload(expression)
  if (structured) return structured.sort ?? []
  return parseSortWord(TEXT_SORT_PARAM.exec(unescapeQueryText(expression))?.[1] ?? '')
}

export function writeQuerySort(expression: string, sort: SortKey[]): string {
  const structured = decodeInlineQueryPayload(expression)
  if (structured) {
    const { sort: _, ...rest } = structured
    return encodeInlineQueryPayload(sort.length > 0 ? { ...rest, sort } : rest)
  }
  const text = expression.replace(TEXT_SORT_PARAM, '').trim()
  return sort.length > 0 ? `${text} sort:${sortWord(sort)}` : text
}

/** `expression` without its table's columns and sort: what it matches. */
export function queryMatches(expression: string): string {
  return writeQueryColumns(writeQuerySort(expression, []), null)
}
