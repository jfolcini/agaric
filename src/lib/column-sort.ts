/**
 * A table's sort as its headings set it: the engine's `SortKey[]`, read and
 * changed by column, and as the `sort:` word of a text query.
 */

import type { SortColumn, SortKey, SortSource } from '@/lib/bindings'

/** Marks a custom property's column, so one named `content` or `priority` is no other column. */
export const CUSTOM_COLUMN_PREFIX = 'prop:'

const DESC = ':desc'

/** The columns that are no custom property, by the engine's name for each. */
const FIELD_COLUMNS: ReadonlyMap<string, SortColumn> = new Map([
  ['content', 'content'],
  ['todo_state', 'taskState'],
  ['priority', 'priority'],
  ['due_date', 'dueDate'],
  ['scheduled_date', 'scheduledDate'],
])

function columnSource(column: string): SortSource {
  const name = FIELD_COLUMNS.get(column)
  if (name) return { type: 'Column', name }
  const key = column.startsWith(CUSTOM_COLUMN_PREFIX)
    ? column.slice(CUSTOM_COLUMN_PREFIX.length)
    : column
  return { type: 'Property', key }
}

/** The column `source` sorts, or `null` for one no table has. */
function sourceColumn(source: SortSource): string | null {
  if (source.type === 'Property') return `${CUSTOM_COLUMN_PREFIX}${source.key}`
  if (source.type === 'Relevance') return null
  for (const [column, name] of FIELD_COLUMNS) if (name === source.name) return column
  return null
}

/** Where `column` stands in `sort`, from 0; -1 when it does not sort. */
export function sortPlace(sort: readonly SortKey[], column: string): number {
  return sort.findIndex((key) => sourceColumn(key.source) === column)
}

/**
 * `sort` without the columns for the property `keys`, which a table hides: no heading would say
 * they order it. `content` is a property too here, as the text's own column is never hidden.
 */
export function withoutKeys(sort: readonly SortKey[], keys: readonly string[]): SortKey[] {
  const gone = new Set(
    keys.map((key) =>
      key === 'content' ? `${CUSTOM_COLUMN_PREFIX}${key}` : sourceColumn(columnSource(key)),
    ),
  )
  return sort.filter(({ source }) => !gone.has(sourceColumn(source)))
}

/**
 * `sort` after a press on `column`'s heading: ascending, then descending, then
 * not at all. The press sorts by that column alone; with `add` the others stay,
 * and a new one orders the ties they leave.
 */
export function pressHeading(sort: readonly SortKey[], column: string, add: boolean): SortKey[] {
  // A plain press on one of several starts over with it alone.
  const from = add || (sort.length === 1 && sortPlace(sort, column) === 0) ? sort : []
  const held = from[sortPlace(from, column)]
  if (!held) return [...from, { source: columnSource(column), desc: false }]
  if (held.desc) return from.filter((key) => key !== held)
  return from.map((key) => (key === held ? { source: key.source, desc: true } : key))
}

/** `value` as a sort, or none when it is no sort the engine reads. */
export function readSortKeys(value: unknown): SortKey[] {
  return Array.isArray(value) && value.every(isSortKey) ? value : []
}

function isSortKey(value: unknown): value is SortKey {
  if (typeof value !== 'object' || value === null) return false
  const { source, desc } = value as { source?: Partial<Record<string, unknown>>; desc?: unknown }
  if (desc !== undefined && typeof desc !== 'boolean') return false
  if (source?.['type'] === 'Property') return typeof source['key'] === 'string'
  return source?.['type'] === 'Relevance' || typeof source?.['name'] === 'string'
}

/** `rating:desc,due_date`: each column in order, a task field and `content` by name, else a property. */
export function sortWord(sort: readonly SortKey[]): string {
  return sort
    .flatMap(({ source, desc }) => {
      const column = sourceColumn(source)
      if (column === null) return []
      const key = source.type === 'Property' ? source.key : column
      return `${FIELD_COLUMNS.has(key) ? column : key}${desc ? DESC : ''}`
    })
    .join(',')
}

export function parseSortWord(word: string): SortKey[] {
  return word
    .split(',')
    .filter((item) => item !== '')
    .map((item) => {
      const desc = item.endsWith(DESC)
      return { source: columnSource(desc ? item.slice(0, -DESC.length) : item), desc }
    })
}

/** `sort` with `column` in direction `desc`, in its place among the others, or alone when it did not sort. */
export function sortDirection(sort: readonly SortKey[], column: string, desc: boolean): SortKey[] {
  const key = { source: columnSource(column), desc }
  const place = sortPlace(sort, column)
  return place < 0 ? [key] : sort.with(place, key)
}
