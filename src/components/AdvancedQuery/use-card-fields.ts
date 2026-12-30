/** What a board's card says of the columns chosen for the query's table. */

import { useTranslation } from 'react-i18next'

import { useRefTitles } from '@/components/properties/useRefTitle'
import { useSpacePropertyDefs } from '@/hooks/useSpacePropertyDefs'
import { useToday } from '@/hooks/useToday'
import type { PropertyRow } from '@/lib/bindings'
import { nearDateWords } from '@/lib/datetime-value'
import { formatPropertyName } from '@/lib/property-utils'
import { isExcludedColumnKey, propertyRowDisplay } from '@/lib/query-result-columns'
import { useResolveStore } from '@/stores/resolve'

const MAX_FIELDS = 3

/** The first three of `columns` a card has room for: not a task field, which it shows as marks, nor what the board is grouped by. */
export function cardFieldKeys(columns: readonly string[] | null, grouped?: string): string[] {
  return (columns ?? [])
    .filter((key) => !isExcludedColumnKey(key) && key !== grouped)
    .slice(0, MAX_FIELDS)
}

/** The values of `keys` that `rows` hold, each as `Name: value`. */
export function useCardFields(keys: readonly string[], rows: readonly PropertyRow[]): string[] {
  const { t } = useTranslation()
  const today = useToday()
  const defs = useSpacePropertyDefs()
  const held = keys.flatMap((key) => rows.find((row) => row.key === key) ?? [])
  const targets = (row: PropertyRow): string[] =>
    defs?.get(row.key)?.value_type === 'ref'
      ? (row.value_list ?? (row.value_ref ? [row.value_ref] : [])).map(String)
      : []
  // Asks for the titles the store lacks, and renders again once they are there.
  useRefTitles(held.flatMap(targets))
  const { resolveTitle } = useResolveStore.getState()
  const text = (row: PropertyRow): string | null => {
    const pages = targets(row)
    if (pages.length > 0) return pages.map((id) => resolveTitle(id)).join(', ')
    if (row.value_date !== null) return nearDateWords(row.value_date, today).text
    if (row.value_bool !== null) {
      return t(row.value_bool ? 'property.booleanTrue' : 'property.booleanFalse')
    }
    return propertyRowDisplay(row)
  }
  return held.flatMap((row) => {
    const value = text(row)
    return value === null || value === '' ? [] : [`${formatPropertyName(row.key, t)}: ${value}`]
  })
}
