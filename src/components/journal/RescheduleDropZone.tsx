/**
 * RescheduleDropZone — native HTML5 drop target for rescheduling tasks.
 *
 * Wraps a DaySection in the weekly view. Accepts blocks dragged
 * via native drag with 'application/x-block-reschedule' data type.
 * On drop, moves the dates that put the row where it was (`placedBy`), or a
 * block of the notes' own choice of one, to this day. A row dragged
 * from this day is not taken: a press on its text that moves a little is a
 * drag too, and would date the task.
 *
 * Coexists with dnd-kit (which handles same-page block reordering) because
 * this uses native HTML5 drag/drop events, not dnd-kit's pointer system.
 *
 * ## Keyboard accessibility
 *
 * Drag-and-drop is intentionally pointer-only — keyboard users do **not**
 * need to interact with this drop zone. The keyboard-equivalent path for
 * rescheduling a task lives on the date chip itself:
 *
 *   1. Tab / arrow-navigate to the task's due-date chip
 *      (`DateChip` → opens a Popover containing `DateChipEditor`).
 *   2. The popover exposes:
 *        - A natural-language `Input` (`today`, `+3d`, `Apr 15`, …)
 *        - Quick-action `Button`s (Today, Tomorrow, Next week, Clear)
 *      All controls are reachable with Tab / Enter / Space.
 *   3. Pressing Enter on the input or activating any quick action calls
 *      `setDueDate` / `setScheduledDate` — the same backend command this
 *      drop zone calls — and triggers a screen-reader announcement.
 */

import type React from 'react'
import { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  RESCHEDULE_FIELDS,
  RESCHEDULE_FIELDS_DRAG_TYPE,
  useBlockReschedule,
} from '@/hooks/useBlockReschedule'
import { notify } from '@/lib/notify'
import { reportIpcError } from '@/lib/report-ipc-error'
import { cn } from '@/lib/utils'

interface RescheduleDropZoneProps {
  dateStr: string
  children: React.ReactNode
  className?: string | undefined
}

/** Custom MIME type used to identify reschedule drag operations. */
export const RESCHEDULE_DRAG_TYPE = 'application/x-block-reschedule'

/** Names the day a drag started on: a `dragover` can read a drag's types, not its data. */
const dragFromDayType = (dateStr: string) => `${RESCHEDULE_DRAG_TYPE}-from-${dateStr}`

export function RescheduleDropZone({
  dateStr,
  children,
  className,
}: RescheduleDropZoneProps): React.ReactElement {
  const { t } = useTranslation()
  const [isOver, setIsOver] = useState(false)
  const { reschedule } = useBlockReschedule()

  const fromThisDay = dragFromDayType(dateStr)

  const handleDragOver = (e: React.DragEvent) => {
    const { types } = e.dataTransfer
    if (types.includes(RESCHEDULE_DRAG_TYPE) && !types.includes(fromThisDay)) {
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
      setIsOver(true)
    }
  }

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    // Only clear highlight when leaving the container entirely (not entering a child)
    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
      setIsOver(false)
    }
  }, [])

  const handleDrop = useCallback(
    async (e: React.DragEvent) => {
      // An open editor in this day takes any drop, which then bubbles here.
      if (e.dataTransfer.types.includes(fromThisDay)) return
      e.preventDefault()
      setIsOver(false)
      const blockId = e.dataTransfer.getData(RESCHEDULE_DRAG_TYPE)
      if (!blockId) return
      const placedBy = e.dataTransfer.getData(RESCHEDULE_FIELDS_DRAG_TYPE).split(',')
      const fields = RESCHEDULE_FIELDS.filter((field) => placedBy.includes(field))
      try {
        await reschedule(blockId, dateStr, fields.length > 0 ? fields : undefined)
        notify.success(t('journal.rescheduled', { date: dateStr }))
      } catch (err) {
        reportIpcError('RescheduleDropZone', 'journal.rescheduleFailed', err, t, {
          blockId,
          dateStr,
        })
      }
    },
    [dateStr, fromThisDay, reschedule, t],
  )

  return (
    <div
      onDragStart={(e) => e.dataTransfer.setData(fromThisDay, dateStr)}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={(e) => void handleDrop(e)}
      data-testid={`reschedule-drop-zone-${dateStr}`}
      className={cn(
        'transition-colors rounded-lg',
        isOver && 'ring-2 ring-ring bg-ring/5',
        className,
      )}
    >
      {children}
    </div>
  )
}
