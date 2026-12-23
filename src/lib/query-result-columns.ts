/**
 * The values and the saved column choice of an inline query's table.
 *
 * The four reserved block fields (`todo_state`, `priority`, `due_date`,
 * `scheduled_date`) are read straight off `BlockRow`. Arbitrary *custom*
 * properties live in the separate `block_props` table and are not carried on
 * `BlockRow`, so they are fetched per result block via `getBatchProperties`
 * and mapped here to display and sort values.
 */

import type { BlockRow, PropertyRow } from '@/lib/bindings'
import { isInternalPropertyKey } from '@/lib/block-utils'
import { formatDatetimeForDisplay } from '@/lib/datetime-value'
import { decodeInlineQueryPayload, encodeInlineQueryPayload } from '@/lib/inline-query-spec'
import { APP_MANAGED_BUILTIN_KEYS } from '@/lib/property-save-utils'

/** Prefix that marks a custom-property column key, keeping it distinct from
 * `BlockRow` field keys (so a custom property literally named `content` or
 * `priority` cannot collide with a structural / reserved column). */
export const CUSTOM_COLUMN_PREFIX = 'prop:'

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

/** The value a block sorts by under a column: its own field, or its property,
 * a number as one, a page by its title (`titleOf`, which answers any other
 * text as it is), a list by its first item. */
export function columnSortValue(
  block: BlockRow,
  columnKey: string,
  propertyRows: Record<string, PropertyRow[]>,
  titleOf: (id: string) => string,
): string | number | null {
  if (!columnKey.startsWith(CUSTOM_COLUMN_PREFIX)) {
    return (block[columnKey as keyof BlockRow] as string | null) ?? null
  }
  const propKey = columnKey.slice(CUSTOM_COLUMN_PREFIX.length)
  const row = propertyRows[block.id]?.find((r) => r.key === propKey)
  if (!row) return null
  const value = row.value_list?.[0] ?? row.value_num ?? propertyRowDisplay(row)
  return typeof value === 'string' ? titleOf(value) : value
}

/** A text query names its columns as `columns:a,b`, beside `table:true`. */
const TEXT_COLUMNS_PARAM = /(?:^|\s)columns:(\S*)/

/** The table columns a `{{query}}` payload names in order, or `null` to derive them. */
export function readQueryColumns(expression: string): string[] | null {
  const structured = decodeInlineQueryPayload(expression)
  if (structured) return structured.columns ?? null
  const match = TEXT_COLUMNS_PARAM.exec(expression)
  return match ? (match[1] ?? '').split(',').filter((key) => key !== '') : null
}

/** `expression` naming `columns` as its table columns, or naming none when `null`. */
export function writeQueryColumns(expression: string, columns: string[] | null): string {
  const structured = decodeInlineQueryPayload(expression)
  if (structured) {
    const { filter, table } = structured
    return encodeInlineQueryPayload(columns ? { filter, table, columns } : { filter, table })
  }
  const text = expression.replace(TEXT_COLUMNS_PARAM, '').trim()
  return columns ? `${text} columns:${columns.join(',')}` : text
}
