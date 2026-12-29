/** How a tag's page shows its table: kept on the tag as JSON, in one property of the app's own. */

import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'

import { TAG_FIELDS_KEY, useTagRows } from '@/components/pages/use-tag-fields'
import { unwrap } from '@/lib/app-error'
import type { PropertyRow, SortKey } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { TAG_TABLE_KEY } from '@/lib/block-utils'
import { type ColumnFilter, readColumnFilters } from '@/lib/column-filter'
import { readSortKeys, withoutKeys } from '@/lib/column-sort'
import { logger } from '@/lib/logger'
import { queryClient } from '@/lib/query-client'
import { reportIpcError } from '@/lib/report-ipc-error'
import { useUndoStore } from '@/stores/undo'
import { holdUndo } from '@/stores/undo-holds'

export interface TagTable {
  /** Empty: newest first. */
  sort: SortKey[]
  /** The keys in the order of the columns; one the tag offers that is not here stands after them. */
  order: string[]
  /** The keys without a column. The tag still offers them. */
  hidden: string[]
  /** Kept with the rest, so a visit finds the rows as they were left; the chips above say so. */
  filters: ColumnFilter[]
  /** Whether what carries a tag nested under this one is listed too. */
  nested: boolean
}

const PLAIN: TagTable = { sort: [], order: [], hidden: [], filters: [], nested: false }

/** `keys`, the ones the tag offers, as `table` has their columns: in its order, without the hidden. */
export function shownKeys(keys: readonly string[], { order, hidden }: TagTable): string[] {
  const placed = order.filter((key) => keys.includes(key))
  return [...placed, ...keys.filter((key) => !placed.includes(key))].filter(
    (key) => !hidden.includes(key),
  )
}

/** `table` with columns for `shown` in that order, and none for the rest of `keys`; `null` for the tag's own. */
export function withColumns(
  table: TagTable,
  keys: readonly string[],
  shown: string[] | null,
): TagTable {
  if (shown === null) return { ...table, order: [], hidden: [] }
  const hidden = keys.filter((key) => !shown.includes(key))
  return { ...table, sort: withoutKeys(table.sort, hidden), order: shown, hidden }
}

export function readTagTable(value: string | null | undefined): TagTable {
  if (value == null) return PLAIN
  try {
    const parsed: unknown = JSON.parse(value)
    if (typeof parsed !== 'object' || parsed === null) return PLAIN
    const { sort, order, hidden, filters, nested } = parsed as Partial<
      Record<keyof TagTable, unknown>
    >
    return {
      sort: readSortKeys(sort),
      order: readKeys(order),
      hidden: readKeys(hidden),
      filters: readColumnFilters(filters),
      nested: nested === true,
    }
  } catch (err) {
    logger.warn('useTagTable', 'a tag table cannot be read; it shows as if none was set', {}, err)
    return PLAIN
  }
}

function readKeys(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((key): key is string => typeof key === 'string') : []
}

const isPlain = ({ nested, ...parts }: TagTable): boolean =>
  !nested && Object.values(parts).every((part) => part.length === 0)

const tableRow = (rows: PropertyRow[]): TagTable =>
  readTagTable(rows.find((row) => row.key === TAG_TABLE_KEY)?.value_text)

const textValue = (table: TagTable) => ({
  value_text: JSON.stringify(table),
  value_num: null,
  value_date: null,
  value_ref: null,
  value_bool: null,
})

/** Writes go one at a time: of two quick presses the later one stands. */
let lastWrite: Promise<unknown> = Promise.resolve()

/** `tagId`'s table, and a change to it, which shows before it is written. */
export function useTagTable(tagId: string): [TagTable, (next: TagTable) => void] {
  const { t } = useTranslation()
  const { data = PLAIN } = useTagRows(tagId, tableRow)
  const change = useCallback(
    (next: TagTable) => {
      const queryKey = [...TAG_FIELDS_KEY, tagId]
      // A read under way would bring the old one back.
      void queryClient.cancelQueries({ queryKey, exact: true })
      queryClient.setQueryData<PropertyRow[]>(queryKey, (rows = []) => [
        ...rows.filter((row) => row.key !== TAG_TABLE_KEY),
        ...(isPlain(next) ? [] : [{ key: TAG_TABLE_KEY, ...textValue(next) }]),
      ])
      const write = async () => {
        try {
          const { op_refs } = isPlain(next)
            ? unwrap(await commands.deleteProperty(tagId, TAG_TABLE_KEY))
            : unwrap(await commands.setProperty(tagId, TAG_TABLE_KEY, textValue(next)))
          useUndoStore.getState().onNewAction(tagId, op_refs, undefined, { merge: false })
        } catch (err) {
          reportIpcError('useTagTable', 'taggedItems.tableSaveFailed', err, t, { tagId })
          void queryClient.invalidateQueries({ queryKey, exact: true })
        }
      }
      lastWrite = lastWrite.then(write).finally(holdUndo(null))
    },
    [tagId, t],
  )
  return [data, change]
}
