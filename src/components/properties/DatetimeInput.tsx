/**
 * DatetimeInput — the editor of a `datetime` value: the date editor behind a
 * button (`DateField`) and a native time input, both in the device's time zone.
 * Once both are set, picking a day, or leaving the time or pressing Enter in
 * it, commits the canonical UTC value (`localPartsToDatetime`) when it differs
 * from `value`.
 */

import type React from 'react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { DateField } from '@/components/properties/DateField'
import { Input } from '@/components/ui/input'
import { datetimeToLocalParts, localPartsToDatetime } from '@/lib/datetime-value'

const localTimeNow = (): string => new Date().toTimeString().slice(0, 5)

export interface DatetimeInputProps {
  /** The canonical value, or null for none. */
  value: string | null
  /** The value's name; each control's label adds which part it is. */
  ariaLabel: string
  /** A promise resolving `true` clears both fields, for the next value. */
  onCommit: (canonical: string) => void | Promise<boolean>
  /** A day picked before a time is written with the time it is now, not lost when the user stops there. */
  dayAlone?: boolean | undefined
  /** A write is running: the time turns read-only, not disabled, so it keeps the focus. */
  busy?: boolean | undefined
}

export function DatetimeInput({
  value,
  ariaLabel,
  onCommit,
  dayAlone = false,
  busy,
}: DatetimeInputProps): React.ReactElement {
  const { t } = useTranslation()
  const parts = value === null ? { date: '', time: '' } : datetimeToLocalParts(value)
  const [day, setDay] = useState(parts.date)
  const [time, setTime] = useState(parts.time)
  // One effect per part: saving a picked day must not reset the time being typed.
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- resyncs the draft to a new saved value; a plain derive would discard the user's edit; see #4407
    setDay(parts.date)
  }, [parts.date])
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- as the day's
    setTime(parts.time)
  }, [parts.time])

  const commit = (onDay: string, at: string): void => {
    const canonical = localPartsToDatetime(onDay, at)
    if (canonical === null || canonical === value) return
    void onCommit(canonical)?.then((written) => {
      if (!written) return
      setDay('')
      setTime('')
    })
  }

  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <DateField
        className="w-auto min-w-24 flex-1"
        value={day}
        ariaLabel={t('property.datetimeDateLabel', { label: ariaLabel })}
        onPick={(picked) => {
          const at = time === '' && dayAlone ? localTimeNow() : time
          setDay(picked)
          setTime(at)
          commit(picked, at)
        }}
      />
      <Input
        size="sm"
        className="w-auto shrink-0"
        type="time"
        value={time}
        readOnly={busy}
        onChange={(e) => setTime(e.target.value)}
        onBlur={() => commit(day, time)}
        data-unsaved={time !== parts.time || undefined}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setTime(parts.time)
          if (e.key !== 'Enter') return
          e.preventDefault()
          commit(day, time)
        }}
        aria-label={t('property.datetimeTimeLabel', { label: ariaLabel })}
      />
    </div>
  )
}
