/**
 * RelativeTime — "3h ago" that swaps in place to the exact date and time.
 *
 * A hover tooltip on an unfocusable span would show phone and keyboard
 * users only "3h ago", so this is a small
 * and again back. The swap is announced, since the button's name is its text.
 *
 * It sits inside selectable rows (History, Trash), so a press on it does not reach
 * the row.
 */

import type React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { useMinuteClock } from '@/hooks/useMinuteClock'
import { formatTimestamp } from '@/lib/format'
import { formatRelativeTime } from '@/lib/format-relative-time'
import { cn } from '@/lib/utils'

export interface RelativeTimeProps {
  /** ISO 8601 string or epoch milliseconds. */
  value: string | number
  className?: string
  tabIndex?: number
}

export function RelativeTime({
  value,
  className,
  tabIndex,
}: RelativeTimeProps): React.ReactElement {
  const { t } = useTranslation()
  const [exact, setExact] = useState(false)
  // Re-renders each minute, so "3m ago" ages while the list stays open.
  const now = useMinuteClock()
  const date = new Date(value)
  return (
    <button
      type="button"
      data-slot="relative-time"
      aria-live="polite"
      tabIndex={tabIndex}
      className={cn(
        'w-fit bg-transparent p-0 text-xs text-muted-foreground tabular-nums cursor-pointer hover:text-foreground touch-hit-area focus-ring-visible',
        className,
      )}
      onClick={(e) => {
        e.stopPropagation()
        setExact((v) => !v)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
      }}
    >
      <time {...(Number.isNaN(date.getTime()) ? {} : { dateTime: date.toISOString() })}>
        {exact ? formatTimestamp(value, 'full') : formatRelativeTime(value, t, now)}
      </time>
    </button>
  )
}
