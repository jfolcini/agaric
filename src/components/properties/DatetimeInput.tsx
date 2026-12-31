/**
 * DatetimeInput — the editor of a `datetime` value: the date editor behind a
 * button (`DateField`) and a `TimeInput`, both in the device's time zone.
 * Once both are set, picking a day, or leaving the time, pressing Enter in it or
 * confirming a phone's clock, commits the canonical UTC value
 * (`localPartsToDatetime`) when it differs from `value`.
 */

import type React from 'react'
import { useEffect, useEffectEvent, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { DateField } from '@/components/properties/DateField'
import { TimeInput } from '@/components/ui/time-input'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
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
  /**
   * A day picked before a time is written with the time it is then, not lost when the user stops
   * there: at once, or for a value that is added and not changed later, as the fields are left.
   */
  dayAlone?: 'at-once' | 'on-leaving' | undefined
  /** A write is running: the time turns read-only, not disabled, so it keeps the focus. */
  busy?: boolean | undefined
}

export function DatetimeInput({
  value,
  ariaLabel,
  onCommit,
  dayAlone,
  busy,
}: DatetimeInputProps): React.ReactElement {
  const { t } = useTranslation()
  const parts = value === null ? { date: '', time: '' } : datetimeToLocalParts(value)
  const day = useSavedDraft(parts.date)
  const time = useSavedDraft(parts.time)

  // A ref: leaving the time commits what was typed in it, and the blur of both follows at once.
  const lone = useRef('')

  const commit = (onDay: string, at: string): void => {
    const isSending = day.isSending || time.isSending
    day.send(onDay)
    time.send(at)
    const canonical = localPartsToDatetime(onDay, at)
    lone.current = canonical === null && dayAlone === 'on-leaving' ? onDay : ''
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

  /** A picked day is written only by leaving the fields. */
  const waiting = dayAlone === 'on-leaving' && day.value !== ''
  const writeLoneDay = (): void => {
    if (lone.current !== '') commit(lone.current, localTimeNow())
  }
  const fieldsRef = useRef<HTMLDivElement>(null)
  const phoneLayout = usePhoneLayout()
  const onBlur = (e: React.FocusEvent<HTMLElement>): void => {
    const fields = e.currentTarget
    if (!fields.contains(e.target) || fields.contains(e.relatedTarget)) return
    // Another window took the focus, and gives it back.
    if (document.activeElement === e.target) return
    // Into the date's own editor, to pick another.
    if (fields.querySelector('[aria-expanded="true"]')) return
    writeLoneDay()
  }
  // The end of the app blurs nothing while another window has the focus.
  const onPageHide = useEffectEvent(writeLoneDay)
  // A press outside the open date editor takes the focus from there, and not from the fields. Heard
  // before the click, which can delete the property. A phone's editor is a sheet, which gives the
  // focus back to its button.
  const onMouseDown = useEffectEvent((e: MouseEvent) => {
    const opener = fieldsRef.current?.querySelector('[aria-expanded="true"]')
    if (!opener || phoneLayout) return
    const editor = document.getElementById(opener.getAttribute('aria-controls') ?? '')
    const pressed = e.target as Node
    if (!fieldsRef.current?.contains(pressed) && !editor?.contains(pressed)) writeLoneDay()
  })
  useEffect(() => {
    const listeners = new AbortController()
    const { signal } = listeners
    window.addEventListener('pagehide', () => onPageHide(), { signal })
    window.addEventListener('mousedown', (e) => onMouseDown(e), { signal, capture: true })
    return () => listeners.abort()
  }, [])

  return (
    /* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- the blur and Escape bubble up from the two fields; the wrapper takes no focus itself */
    <div
      className="flex min-w-0 flex-1 items-center gap-1"
      ref={fieldsRef}
      onBlur={onBlur}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !e.currentTarget.contains(e.target as Node)) return
        time.drop()
        if (!waiting) return
        day.drop()
        lone.current = ''
      }}
    >
      <DateField
        className="w-auto min-w-24 flex-1"
        value={day.value}
        ariaLabel={t('property.datetimeDateLabel', { label: ariaLabel })}
        onPick={(picked) =>
          commit(picked, time.value === '' && dayAlone === 'at-once' ? localTimeNow() : time.value)
        }
        unsaved={waiting}
      />
      <TimeInput
        size="sm"
        className="shrink-0"
        value={time.value}
        readOnly={busy}
        onTime={(read) => commit(day.value, read)}
        data-unsaved={time.value !== parts.time || waiting || undefined}
        aria-label={t('property.datetimeTimeLabel', { label: ariaLabel })}
      />
    </div>
  )
}
