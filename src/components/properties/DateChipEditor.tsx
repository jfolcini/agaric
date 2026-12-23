/**
 * DateChipEditor — the date editor of a task row's due or scheduled chip: a
 * choice is written by `setRowTaskDates`, with its toast and Undo.
 */

import type React from 'react'

import { DateEditor } from '@/components/common/DateEditor'
import { type RowTask, setRowTaskDates } from '@/hooks/block-value-write'

export type DateType = 'due' | 'scheduled'

export interface DateChipEditorProps {
  task: RowTask
  /** Which date field to modify. */
  dateType: DateType
  /** Current date value (YYYY-MM-DD or null). */
  currentDate: string | null
  /** Called after a successful update — parent should close popover and refresh. */
  onSuccess?: () => void
}

export function DateChipEditor({
  task,
  dateType,
  currentDate,
  onSuccess,
}: DateChipEditorProps): React.ReactElement {
  const applyDate = async (date: string | null): Promise<void> => {
    const field = dateType === 'due' ? 'due_date' : 'scheduled_date'
    if (await setRowTaskDates(task, { [field]: date })) onSuccess?.()
  }
  return (
    <DateEditor
      value={currentDate}
      onPick={(date) => void applyDate(date)}
      onClear={() => void applyDate(null)}
    />
  )
}
