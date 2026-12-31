/** The properties of a table's rows that `BlockRow` does not carry, as stored and as shown. */

import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { unwrap } from '@/lib/app-error'
import { type BlockRow, commands, type PropertyRow } from '@/lib/bindings'
import { buildCustomPropsMap } from '@/lib/query-result-columns'
import { reportIpcError } from '@/lib/report-ipc-error'

interface RowProperties {
  propertyRows: Record<string, PropertyRow[]>
  customProps: Map<string, Map<string, string>>
  /** The `updatedAt` of the rows last read for, or `null` before the first read is over. */
  readAt: number | null
}

const NO_PROPERTIES: RowProperties = { propertyRows: {}, customProps: new Map(), readAt: null }

/** Read for `results` while `enabled`, again each time they were (`updatedAt`). */
export function useRowProperties(
  results: BlockRow[],
  enabled: boolean,
  updatedAt: number,
  blockId?: string,
): RowProperties & { reading: boolean } {
  const { t } = useTranslation()
  const [properties, setProperties] = useState(NO_PROPERTIES)
  useEffect(() => {
    if (!enabled || results.length === 0) {
      // A filter that leaves no row does not make the table wait again for the next ones.
      // oxlint-disable-next-line react/set-state-in-effect -- drops the property columns when the table view turns off or empties; they come from the `getBatchProperties` IPC this effect dispatches, not from render inputs; see #4407
      setProperties(({ readAt }) => ({ ...NO_PROPERTIES, readAt: enabled ? readAt : null }))
      return
    }
    let cancelled = false
    void commands
      .getBatchProperties([...new Set(results.map((b) => b.id))])
      .then(unwrap)
      .then((batch) => {
        if (cancelled) return
        setProperties({
          propertyRows: batch,
          customProps: buildCustomPropsMap(batch),
          readAt: updatedAt,
        })
      })
      .catch((err) => {
        // A property-fetch failure should not blank the table; fall back to
        // the fixed columns and surface the error to the IPC reporter.
        if (!cancelled) setProperties({ ...NO_PROPERTIES, readAt: updatedAt })
        reportIpcError('useRowProperties', 'queryBuilder.propertiesFailed', err, t, { blockId })
      })
    return () => {
      cancelled = true
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- keyed on every read, not on `results`: a property-only change leaves the ids, and so `results`, alone
  }, [enabled, updatedAt, t, blockId])
  return {
    ...properties,
    /** The first read is not over: a table shown now would get its columns after its rows. */
    reading: enabled && results.length > 0 && properties.readAt === null,
  }
}
