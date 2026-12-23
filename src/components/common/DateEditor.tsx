/**
 * DateEditor — the one editor of a date: a field that reads typed words
 * (`readDateField`), the quick picks, and the calendar. A task row, a block, a
 * property and a query table's cell all open this one, in a popover, a dialog
 * or a sheet. It writes nothing: the caller takes the day and closes its surface.
 */

import type React from 'react'
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import { FieldError } from '@/components/ui/field-error'
import { Input } from '@/components/ui/input'
import { useDebouncedCallback } from '@/hooks/useDebouncedCallback'
import { useWeekStart } from '@/hooks/useWeekStart'
import { dayFromToday, formatDate } from '@/lib/date-utils'
import { readDateField } from '@/lib/typed-day'
import { parseISODate } from '@/stores/journal'

const QUICK_PICKS = [
  { labelKey: 'dateChip.today', days: 0 },
  { labelKey: 'dateChip.tomorrow', days: 1 },
  { labelKey: 'dateChip.nextWeek', days: 7 },
]

export interface DateEditorProps {
  /** The date it edits (YYYY-MM-DD), selected and in view in the calendar. */
  value: string | null
  onPick: (date: string) => void
  /** Offers *Clear*. */
  onClear?: (() => void) | undefined
}

export function DateEditor({ value, onPick, onClear }: DateEditorProps): React.ReactElement {
  const { t } = useTranslation()
  const { weekStartsOn } = useWeekStart()
  const errorId = useId()
  const [text, setText] = useState('')
  /** The text as it stood when the typing paused: "tomo" on its way to "tomorrow" is no error. */
  const [paused, setPaused] = useState('')
  const { schedule: judgeAfterPause } = useDebouncedCallback(setPaused)
  const typed = readDateField(text)
  const unreadable = typed === null && text.trim() !== '' && paused === text
  const selected = (value === null ? null : parseISODate(value)) ?? undefined

  return (
    <div className="space-y-2" data-testid="date-editor">
      <div>
        <Input
          type="text"
          placeholder={t('dateChip.placeholder')}
          value={text}
          onChange={(e) => {
            setText(e.target.value)
            judgeAfterPause(e.target.value)
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return
            e.preventDefault()
            if (typed === null) setPaused(text)
            else onPick(typed)
          }}
          aria-label={t('dateChip.inputLabel')}
          aria-invalid={unreadable}
          aria-describedby={unreadable ? errorId : undefined}
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- it opens on demand in a popover, dialog or sheet, to type a date at once
          autoFocus
        />
        {typed !== null && (
          <p className="mt-1 text-xs text-muted-foreground">
            {t('datePicker.parsed')} <strong className="text-foreground">{typed}</strong> (
            {t('datePicker.pressEnter')})
          </p>
        )}
        {unreadable && (
          // Comes and goes with every pause while a date is typed, so not announced.
          <FieldError id={errorId} role={undefined}>
            {t('property.dateParseError')}
          </FieldError>
        )}
      </div>
      <div className="flex flex-wrap gap-1">
        {QUICK_PICKS.map(({ labelKey, days }) => (
          <Button
            key={labelKey}
            variant="ghost"
            size="sm"
            onClick={() => onPick(dayFromToday(days))}
          >
            {t(labelKey)}
          </Button>
        ))}
        {onClear && (
          <Button variant="ghost" size="sm" onClick={onClear}>
            {t('dateChip.clear')}
          </Button>
        )}
      </div>
      <div className="flex justify-center border-t border-border/60 pt-1">
        <Calendar
          mode="single"
          // Picking the selected day again keeps it rather than deselecting it.
          required
          selected={selected}
          {...(selected !== undefined && { defaultMonth: selected })}
          weekStartsOn={weekStartsOn}
          showOutsideDays
          onSelect={(day) => onPick(formatDate(day))}
          className="p-0"
          classNames={{
            // Calmer "today" marker than the shared accent fill.
            today: 'rounded-md font-semibold ring-1 ring-inset ring-foreground',
          }}
        />
      </div>
    </div>
  )
}
