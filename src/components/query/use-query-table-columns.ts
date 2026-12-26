/**
 * The columns of an inline query table: the ones its query names, in
 * that order, or else the ones the loaded rows hold a value for; and the picker's props,
 * which write the choice into the query.
 */

import type { TFunction } from 'i18next'
import { useCallback, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { columnKey, type TableColumn } from '@/components/query/ColumnHeadings'
import type { QueryColumnPickerProps } from '@/components/query/QueryColumnPicker'
import type { BlockRow } from '@/lib/bindings'
import { CUSTOM_COLUMN_PREFIX, withoutKeys } from '@/lib/column-sort'
import { formatPropertyName } from '@/lib/property-utils'
import {
  queryMatches,
  readQueryColumns,
  readQueryFilters,
  readQuerySort,
  writeQueryColumns,
  writeQuerySort,
} from '@/lib/query-result-columns'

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
  return { key: `${CUSTOM_COLUMN_PREFIX}${key}`, label: formatPropertyName(key), propKey: key }
}

export function useQueryTableColumns({
  expression,
  results,
  customProps,
  writeExpression,
}: {
  expression: string
  results: BlockRow[]
  customProps: Map<string, Map<string, string>>
  /** Writes the block's new query; resolves whether it did. */
  writeExpression: (next: string) => Promise<boolean>
}): { columns: TableColumn[]; picker: QueryColumnPickerProps } {
  // `t` is in every memo below: its identity changes with the language, and the headings follow it.
  const { t } = useTranslation()
  const chosen = useMemo(() => readQueryColumns(expression), [expression])
  // A derived column stays while the table does, so the one whose last value was just removed
  // does not vanish under the pointer; a query that matches something else starts over.
  const matches = queryMatches(expression)
  const [seen, setSeen] = useState<{ matches: string; keys: ReadonlySet<string> }>({
    matches,
    keys: new Set(),
  })
  const same = seen.matches === matches
  const next = new Set([
    ...(same ? seen.keys : []),
    ...heldKeys(results, customProps),
    // Asked to be empty, it is held by no row, and its heading still offers the rest.
    ...readQueryFilters(expression).map(({ column }) => column),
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
  const onChange = useCallback(
    (keys: string[] | null) => {
      const hidden =
        keys === null
          ? []
          : columns
              .slice(1)
              .map(columnKey)
              .filter((key) => !keys.includes(key))
      const sort = withoutKeys(readQuerySort(expression), hidden)
      void writeExpression(writeQuerySort(writeQueryColumns(expression, keys), sort))
    },
    [columns, expression, writeExpression],
  )
  return {
    columns,
    picker: {
      columns: columns.filter((col) => col.key !== 'content'),
      pickable,
      named: chosen !== null,
      onChange,
    },
  }
}
