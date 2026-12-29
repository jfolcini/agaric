/**
 * The columns of a query's table: the ones chosen, in that order, or else the
 * ones the loaded rows hold a value for; and the picker's props, which make the
 * choice.
 */

import type { TFunction } from 'i18next'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { columnKey, type TableColumn } from '@/components/query/ColumnHeadings'
import type { QueryColumnPickerProps } from '@/components/query/QueryColumnPicker'
import type { BlockRow } from '@/lib/bindings'
import type { ColumnFilter } from '@/lib/column-filter'
import { CUSTOM_COLUMN_PREFIX } from '@/lib/column-sort'
import { formatPropertyName } from '@/lib/property-utils'

/** The task fields that can be columns, in their order, each with its heading's i18n key. */
const KNOWN_PROPERTY_KEYS: { key: keyof BlockRow; labelKey: string }[] = [
  { key: 'todo_state', labelKey: 'query.column.status' },
  { key: 'priority', labelKey: 'query.column.priority' },
  { key: 'due_date', labelKey: 'query.column.dueDate' },
  { key: 'scheduled_date', labelKey: 'query.column.scheduled' },
]

/** The property keys a loaded row holds a value for. */
function heldKeys(results: BlockRow[], customProps: Map<string, Map<string, string>>): string[] {
  return [
    ...KNOWN_PROPERTY_KEYS.map(({ key }) => key).filter((key) => results.some((row) => row[key])),
    ...results.flatMap((row) => [...(customProps.get(row.id)?.keys() ?? [])]),
  ]
}

/** The columns of `keys`: the task fields in their order, then the custom properties by key. */
function orderedColumns(keys: ReadonlySet<string>, t: TFunction): TableColumn[] {
  const known = KNOWN_PROPERTY_KEYS.map(({ key }): string => key)
  const custom = [...keys].filter((key) => !known.includes(key))
  return [
    ...known.filter((key) => keys.has(key)),
    ...custom.toSorted((a, b) => a.localeCompare(b)),
  ].map((key) => namedColumn(key, t))
}

/** The column for a property key: a known field, or a custom property. */
export function namedColumn(key: string, t: TFunction): TableColumn {
  const known = KNOWN_PROPERTY_KEYS.find((k) => k.key === key)
  if (known) return { key, label: t(known.labelKey) }
  return { key: `${CUSTOM_COLUMN_PREFIX}${key}`, label: formatPropertyName(key, t), propKey: key }
}

export function useQueryTableColumns({
  chosen,
  filters,
  matches,
  results,
  customProps,
  onChange,
}: {
  /** The property keys the query names as its columns, or `null` to derive them. Stable while unchanged. */
  chosen: string[] | null
  filters: readonly ColumnFilter[]
  /** What the query matches, without its table's view of it. */
  matches: string
  results: BlockRow[]
  customProps: Map<string, Map<string, string>>
  /** Told the chosen columns, and the ones that were shown and are not any more. */
  onChange: (keys: string[] | null, hidden: string[]) => void
}): { columns: TableColumn[]; picker: QueryColumnPickerProps } {
  // `t` is in every memo below: its identity changes with the language, and the headings follow it.
  const { t } = useTranslation()
  // A derived column stays while the table does, so the one whose last value was just removed
  // does not vanish under the pointer; a query that matches something else starts over.
  const [seen, setSeen] = useState<{ matches: string; keys: ReadonlySet<string> }>({
    matches,
    keys: new Set(),
  })
  const same = seen.matches === matches
  const next = new Set([
    ...(same ? seen.keys : []),
    ...heldKeys(results, customProps),
    // Asked to be empty, it is held by no row, and its heading still offers the rest.
    ...filters.map(({ column }) => column),
  ])
  if (!same || next.size > seen.keys.size) setSeen({ matches, keys: next })
  const columns = useMemo(
    () => [
      { key: 'content', label: t('query.column.content') },
      // A query that names its columns shows exactly those, in its order.
      ...(chosen?.map((key) => namedColumn(key, t)) ?? orderedColumns(seen.keys, t)),
    ],
    [seen, t, chosen],
  )
  // The picker offers every task field too, and any named column no loaded row holds.
  const pickable = useMemo(
    () =>
      orderedColumns(
        new Set([...KNOWN_PROPERTY_KEYS.map(({ key }) => key), ...seen.keys, ...(chosen ?? [])]),
        t,
      ),
    [seen, t, chosen],
  )
  const change = (keys: string[] | null) => {
    const shown = keys ?? columns.map(columnKey)
    onChange(
      keys,
      columns
        .slice(1)
        .map(columnKey)
        .filter((key) => !shown.includes(key)),
    )
  }
  return {
    columns,
    picker: {
      columns: columns.filter((col) => col.key !== 'content'),
      pickable,
      named: chosen !== null,
      onChange: change,
    },
  }
}
