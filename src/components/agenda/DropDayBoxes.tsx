/**
 * The days of a virtual list, each one box behind its heading and its rows, so a
 * task can be dropped anywhere on it (`useDropDay`).
 */

import type { VirtualItem } from '@tanstack/react-virtual'
import type React from 'react'

import { DROP_DAY_CLASS } from '@/hooks/useDropDay'
import type { VirtualGroupedRow } from '@/hooks/useVirtualizedGroupedRows'
import { cn } from '@/lib/utils'

export function DropDayBoxes<TGroup, TItem>({
  rows,
  measurements,
  dayOf,
  offset = 0,
}: {
  rows: readonly VirtualGroupedRow<TGroup, TItem>[]
  /** The virtualizer's `measurementsCache`: where every row is, drawn or not. */
  measurements: readonly VirtualItem[]
  /** A group's `data-drop-date`; `null` for no day, `undefined` for one inside the group above it. */
  dayOf: (group: TGroup) => string | null | undefined
  /** What the virtualizer's places have above the list. */
  offset?: number
}): React.ReactElement {
  const boxes: { day: string; start: number; end: number }[] = []
  let open: (typeof boxes)[number] | null = null
  rows.forEach((row, index) => {
    const place = measurements[index]
    if (!place) return
    const day = row.kind === 'group-header' ? dayOf(row.group) : undefined
    if (day === null) open = null
    else if (day !== undefined) {
      open = { day, start: place.start, end: place.end }
      boxes.push(open)
    } else if (open) open.end = place.end
  })
  return (
    <>
      {boxes.map(({ day, start, end }) => (
        <li
          key={day}
          aria-hidden="true"
          data-drop-date={day}
          className={cn(
            'absolute inset-x-0 rounded-lg ring-inset data-drop-over:z-10',
            DROP_DAY_CLASS,
          )}
          style={{ top: start - offset, height: end - start }}
        />
      ))}
    </>
  )
}
