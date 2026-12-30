/**
 * DateEditor — the one editor of a date: a field that reads typed words
 * (`readDateField`), the quick picks, and the calendar. A task row, a block, a
 * property and a query table's cell all open this one, in a popover, a dialog
 * or a sheet. It writes nothing: the caller takes the day and closes its surface.
 */

import type React from 'react'
import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import { FieldError } from '@/components/ui/field-error'
import { Input } from '@/components/ui/input'
import { useDebouncedCallback } from '@/hooks/useDebouncedCallback'
import { useIsTouch } from '@/hooks/useIsTouch'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { useWeekStart } from '@/hooks/useWeekStart'
import { dayFromToday, formatDate, formatDateDisplay, nextWeekDay } from '@/lib/date-utils'
import { readDateField } from '@/lib/typed-day'
import { cn } from '@/lib/utils'
import { parseISODate } from '@/stores/journal'

const QUICK_PICKS = [
  { labelKey: 'dateChip.today', day: () => dayFromToday(0) },
  { labelKey: 'dateChip.tomorrow', day: () => dayFromToday(1) },
  { labelKey: 'dateChip.nextWeek', day: nextWeekDay },
]

/** How long after it opened a press may still be the second of the double click that opened it. */
const OPENING_MS = 350

/** A double click's second click was aimed at what lay there before; only the month arrows take it. */
function dropSecondClick(e: React.MouseEvent): void {
  if (e.detail > 1 && !(e.target as Element).closest('nav')) e.stopPropagation()
}

export interface DateEditorProps {
  /** The date it edits (YYYY-MM-DD), selected and in view in the calendar. */
  value: string | null
  /** What the field opens on, selected. */
  word?: string | undefined
  onPick: (date: string) => void
  /** Offers *Clear*, and takes `no date` or `none` for it. */
  onClear?: (() => void) | undefined
}

export function DateEditor({
  value,
  word = '',
  onPick,
  onClear,
}: DateEditorProps): React.ReactElement {
  const { t } = useTranslation()
  const { weekStartsOn } = useWeekStart()
  const errorId = useId()
  const [text, setText] = useState(word)
  /** The text as it stood when the typing paused: "tomo" on its way to "tomorrow" is no error. */
  const [paused, setPaused] = useState<string>()
  const { schedule: judgeAfterPause } = useDebouncedCallback(setPaused)
  const typed = readDateField(text)
  const clears =
    onClear !== undefined &&
    ['no date', 'none', t('agenda.noDate').toLowerCase()].includes(text.trim().toLowerCase())
  const typedDay = parseISODate(typed ?? '')
  const unreadable = typed === null && !clears && text.trim() !== '' && paused === text
  const ownDay = parseISODate(value ?? '')
  const [month, setMonth] = useState(() => typedDay ?? ownDay ?? new Date())
  // A phone's keyboard would cover the last weeks of the month, so there the
  // sheet it opened in takes the focus, and the keyboard comes with a tap.
  const isTouch = useIsTouch()
  const isPhone = usePhoneLayout() && isTouch
  const [opening, setOpening] = useState(true)
  useEffect(() => {
    const timer = setTimeout(() => setOpening(false), OPENING_MS)
    return () => clearTimeout(timer)
  }, [])
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (isPhone) ref.current?.closest<HTMLElement>('[data-slot="sheet-content"]')?.focus()
  }, [isPhone])

  return (
    <div
      ref={ref}
      data-testid="date-editor"
      className={cn(opening && 'pointer-events-none')}
      onClickCapture={dropSecondClick}
    >
      <Input
        type="text"
        placeholder={t('dateChip.placeholder')}
        value={text}
        // The word it opened on: a first key writes another day.
        onFocus={(e) => text === word && e.target.select()}
        onChange={(e) => {
          const day = e.target.value === '' ? value : readDateField(e.target.value)
          setMonth(parseISODate(day ?? '') ?? month)
          setText(e.target.value)
          judgeAfterPause(e.target.value)
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            // The day the calendar's own keys start from: the selected one, or today.
            ref.current?.querySelector<HTMLElement>('[data-day] button[tabindex="0"]')?.focus()
            return
          }
          if (e.key !== 'Enter') return
          e.preventDefault()
          if (clears) onClear()
          else if (typed === null) setPaused(text)
          else onPick(typed)
        }}
        aria-label={t('dateChip.inputLabel')}
        aria-invalid={unreadable}
        aria-describedby={unreadable ? errorId : undefined}
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- it opens on demand in a popover, dialog or sheet, to type a date at once
        autoFocus={!isPhone}
      />
      {/* As high without a word in it, so nothing moves while a date is typed. */}
      <div className="mt-1.5 h-4 text-xs coarse:h-5 coarse:text-sm">
        {(typedDay || clears) && (
          <p className="truncate text-muted-foreground">
            {t('datePicker.typed', {
              date: typedDay ? formatDateDisplay(typedDay) : t('agenda.noDate'),
            })}
          </p>
        )}
        {unreadable && (
          // Comes and goes with every pause while a date is typed, so not announced.
          <FieldError id={errorId} role={undefined} className="mt-0">
            {t('property.dateParseError')}
          </FieldError>
        )}
      </div>
      <div className="flex flex-wrap gap-1">
        {QUICK_PICKS.map(({ labelKey, day }) => (
          <Button key={labelKey} variant="ghost" size="sm" onClick={() => onPick(day())}>
            {t(labelKey)}
          </Button>
        ))}
        {onClear && (
          <Button variant="ghost" size="sm" onClick={onClear}>
            {t('dateChip.clear')}
          </Button>
        )}
      </div>
      <div className="flex justify-center border-t border-border/60">
        <Calendar
          mode="single"
          // Picking the selected day again keeps it rather than deselecting it.
          required
          selected={typedDay ?? ownDay ?? undefined}
          month={month}
          onMonthChange={setMonth}
          // As high in every month: it can stand over the date it edits.
          fixedWeeks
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
