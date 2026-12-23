/**
 * DateChipEditor — inline date editor for agenda date chips.
 *
 * Renders inside a Popover with:
 *   - A text input that accepts natural language dates (via parseDate)
 *   - Quick option buttons: Today, Tomorrow, Next week, Clear
 *   - A choice is written by `setRowTaskDates`, with its toast and Undo
 *   - Calls onSuccess so the parent can close the popover and refresh
 */

import type React from 'react'
import { useId } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { FieldError } from '@/components/ui/field-error'
import { Input } from '@/components/ui/input'
import { type RowTask, setRowTaskDates } from '@/hooks/block-value-write'
import { useDateInput } from '@/hooks/useDateInput'
import { dayFromToday } from '@/lib/date-utils'
import { parseDate } from '@/lib/parse-date'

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
  const { t } = useTranslation()
  const errorId = useId()

  // Date input hook — manages input state + NL preview.
  // Seed with currentDate so opening the editor on a block that already
  // Has a due/scheduled date pre-fills the input.
  const { dateInput, datePreview, isParsing, handleChange } = useDateInput({
    initialValue: currentDate ?? '',
  })

  // The date the editor opened on needs no parsing, and typing is judged once
  // the debounced parse has run.
  const edited = dateInput !== currentDate
  const parseError = edited && !isParsing && dateInput.length > 0 && datePreview === null

  const applyDate = async (date: string | null) => {
    const field = dateType === 'due' ? 'due_date' : 'scheduled_date'
    if (await setRowTaskDates(task, { [field]: date })) onSuccess?.()
  }

  return (
    <div className="space-y-2" data-testid="date-chip-editor">
      {/* Natural language text input */}
      <div>
        <Input
          type="text"
          placeholder={t('dateChip.placeholder')}
          value={dateInput}
          onChange={handleChange}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || !edited) return
            // Not `datePreview`: until the debounced parse runs it is the previous text's date.
            const typed = parseDate(dateInput)
            if (typed === null) return
            e.preventDefault()
            void applyDate(typed)
          }}
          aria-label={t('dateChip.inputLabel')}
          aria-invalid={parseError}
          aria-describedby={parseError ? errorId : undefined}
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- date-chip editor opens inside a Popover; focus the natural-language date input on open so the user can type a date immediately
          autoFocus
        />
        {edited && datePreview !== null && (
          <p className="mt-1 text-xs text-muted-foreground">
            {t('datePicker.parsed')} <strong>{datePreview}</strong> ({t('datePicker.pressEnter')})
          </p>
        )}
        {parseError && (
          // Comes and goes with every pause while a date is typed, so not announced.
          <FieldError id={errorId} role={undefined}>
            {t('property.dateParseError')}
          </FieldError>
        )}
      </div>

      {/* Quick option buttons */}
      <div className="flex flex-wrap gap-1">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => void applyDate(dayFromToday(0))}
          data-testid="quick-today"
        >
          {t('dateChip.today')}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => void applyDate(dayFromToday(1))}
          data-testid="quick-tomorrow"
        >
          {t('dateChip.tomorrow')}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => void applyDate(dayFromToday(7))}
          data-testid="quick-next-week"
        >
          {t('dateChip.nextWeek')}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => void applyDate(null)}
          data-testid="quick-clear"
        >
          {t('dateChip.clear')}
        </Button>
      </div>
    </div>
  )
}
