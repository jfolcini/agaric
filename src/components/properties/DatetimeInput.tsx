/**
 * DatetimeInput — the editor of a `datetime` value: the date editor behind a
 * button (`DateField`) and a native time input, both in the device's time zone.
 * Once both are set, picking a day, or leaving the time or pressing Enter in
 * it, commits the canonical UTC value (`localPartsToDatetime`) when it differs
 * from `value`.
 */

import type React from 'react'
import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { DateField } from '@/components/properties/DateField'
import { Input } from '@/components/ui/input'
import { useSavedDraft } from '@/hooks/useSavedDraft'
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
  const day = useSavedDraft(parts.date)
  const time = useSavedDraft(parts.time)

  const commit = (onDay: string, at: string): void => {
    const isSending = day.isSending || time.isSending
    day.send(onDay)
    time.send(at)
    const canonical = localPartsToDatetime(onDay, at)
    if (canonical === null) return
    if (canonical === value && !isSending) {
      day.drop()
      time.drop()
      return
    }
    void onCommit(canonical)?.then((written) => {
      if (!written) return
      day.drop()
      time.drop()
    })
  }

  // A day picked for a new value and given no time is not lost with the editor.
  const leave = useRef(() => {})
  useEffect(() => {
    leave.current = () => {
      if (value !== null || day.value === '' || time.value !== '') return
      const canonical = localPartsToDatetime(day.value, localTimeNow())
      if (canonical !== null) void onCommit(canonical)
    }
  })
  useEffect(() => () => leave.current(), [])

  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <DateField
        className="w-auto min-w-24 flex-1"
        value={day.value}
        ariaLabel={t('property.datetimeDateLabel', { label: ariaLabel })}
        onPick={(picked) =>
          commit(picked, time.value === '' && dayAlone ? localTimeNow() : time.value)
        }
      />
      <Input
        size="sm"
        className="w-auto shrink-0"
        type="time"
        value={time.value}
        readOnly={busy}
        onChange={(e) => time.type(e.target.value)}
        onBlur={() => commit(day.value, time.value)}
        data-unsaved={time.value !== parts.time || undefined}
        onKeyDown={(e) => {
          if (e.key === 'Escape') time.drop()
          if (e.key !== 'Enter') return
          e.preventDefault()
          commit(day.value, time.value)
        }}
        aria-label={t('property.datetimeTimeLabel', { label: ariaLabel })}
      />
    </div>
  )
}
