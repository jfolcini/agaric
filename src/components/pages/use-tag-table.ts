/** How a tag's page shows its table: kept on the tag as JSON, in one property of the app's own. */

import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'

import { TAG_FIELDS_KEY, useTagRows } from '@/components/pages/use-tag-fields'
import { unwrap } from '@/lib/app-error'
import type { PropertyRow, SortKey } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { TAG_TABLE_KEY } from '@/lib/block-utils'
import { readSortKeys } from '@/lib/column-sort'
import { logger } from '@/lib/logger'
import { queryClient } from '@/lib/query-client'
import { reportIpcError } from '@/lib/report-ipc-error'

export interface TagTable {
  /** Empty: newest first. */
  sort: SortKey[]
}

const PLAIN: TagTable = { sort: [] }

export function readTagTable(value: string | null | undefined): TagTable {
  if (value == null) return PLAIN
  try {
    const parsed: unknown = JSON.parse(value)
    if (typeof parsed !== 'object' || parsed === null) return PLAIN
    const { sort } = parsed as Partial<Record<keyof TagTable, unknown>>
    return { sort: readSortKeys(sort) }
  } catch (err) {
    logger.warn('useTagTable', 'a tag table cannot be read; it shows as if none was set', {}, err)
    return PLAIN
  }
}

const isPlain = ({ sort }: TagTable): boolean => sort.length === 0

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
          if (isPlain(next)) unwrap(await commands.deleteProperty(tagId, TAG_TABLE_KEY))
          else unwrap(await commands.setProperty(tagId, TAG_TABLE_KEY, textValue(next)))
        } catch (err) {
          reportIpcError('useTagTable', 'taggedItems.tableSaveFailed', err, t, { tagId })
          void queryClient.invalidateQueries({ queryKey, exact: true })
        }
      }
      lastWrite = lastWrite.then(write)
    },
    [tagId, t],
  )
  return [data, change]
}
