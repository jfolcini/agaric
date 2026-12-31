/**
 * TimeInput — a time of the day typed as text, read on Enter and on leaving.
 * WebKit's own time field starts the hour anew where the minutes are typed, so
 * 0830 became 23:00 there. A phone keeps its own field, which opens the clock and
 * gives the time once, when the clock is confirmed.
 */

import type React from 'react'
import { useState } from 'react'

import { Input } from '@/components/ui/input'
import { isMobilePlatform } from '@/lib/platform'
import { parseTimeText } from '@/lib/time-text'
import { cn } from '@/lib/utils'

type TimeInputProps = Omit<
  React.ComponentProps<typeof Input>,
  'type' | 'value' | 'defaultValue' | 'onChange' | 'onBlur'
> & {
  /** `HH:MM`, or empty for none. */
  value: string
  /** Gets `HH:MM`, or empty for a cleared field. Text that is no time leaves `value` as it was. */
  onTime: (time: string) => void
  /** Marks a change the parent has not saved yet, as the text being typed is (`unsaved-field.ts`). */
  'data-unsaved'?: true | undefined
}

export function TimeInput({ value, onTime, onKeyDown, className, ...props }: TimeInputProps) {
  const [draft, setDraft] = useState<string | null>(null)

  if (isMobilePlatform()) {
    return (
      <Input
        {...props}
        type="time"
        className={cn('w-auto', className)}
        value={value}
        onChange={(e) => onTime(e.target.value)}
        onKeyDown={onKeyDown}
      />
    )
  }

  const read = (): void => {
    const typed = draft?.trim()
    setDraft(null)
    onTime(typed === '' ? '' : (parseTimeText(typed ?? value) ?? value))
  }

  return (
    <Input
      autoComplete="off"
      placeholder="--:--"
      {...props}
      type="text"
      className={cn('w-24', className)}
      value={draft ?? value}
      data-unsaved={draft !== null || props['data-unsaved'] || undefined}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={read}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          read()
        }
        if (e.key === 'Escape') setDraft(null)
        onKeyDown?.(e)
      }}
    />
  )
}
