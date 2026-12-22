/**
 * DateChip — the one drawing of a due or a scheduled date: on a
 * block, in a task row and as a day's count in the Week headers.
 *
 * Each kind has one glyph (`DATE_ICONS`), and colour is for urgency alone. A
 * due date is red once past, amber today and neutral later (`dueDateColor`); a
 * scheduled date is never late, so it is neutral whatever its day, told apart
 * from a due date by its glyph. An overdue date also fills its flag, so the
 * state does not rest on colour alone. A closed task's date is neutral.
 */

import type React from 'react'
import { useTranslation } from 'react-i18next'

import { DATE_ICONS } from '@/lib/date-icons'
import { dueDateColor, formatCompactDate, getTodayString } from '@/lib/date-utils'
import { cn } from '@/lib/utils'

export type DateKind = keyof typeof DATE_ICONS

const KIND = {
  due: { chipClass: 'due-date-chip', labelKey: 'block.dueDate' },
  scheduled: { chipClass: 'scheduled-chip', labelKey: 'block.scheduledDate' },
} as const satisfies Record<DateKind, { chipClass: string; labelKey: string }>

const DUE_COLOR = 'bg-date-due text-date-due-foreground'
const NEUTRAL = 'bg-secondary text-secondary-foreground'

interface DateChipProps extends Omit<React.ComponentProps<'button'>, 'type'> {
  kind: DateKind
  /** The day, YYYY-MM-DD: the chip's text, and what colours a due date. */
  date?: string | undefined
  /** The date of a finished or cancelled task, which is never urgent. */
  closed?: boolean | undefined
  /**
   * Replaces the date as the chip's text (a count); name the button with
   * `aria-label`. Without an `onClick` the chip is plain text and drops the
   * other button props, `aria-label` included.
   */
  children?: React.ReactNode
}

/** A button when it is given an `onClick` (a picker's trigger passes one), text otherwise. */
export function DateChip({
  kind,
  date,
  closed = false,
  children,
  className,
  onClick,
  ...props
}: DateChipProps): React.ReactElement {
  const { t } = useTranslation()
  const Icon = DATE_ICONS[kind]
  const { chipClass, labelKey } = KIND[kind]
  const compact = date === undefined ? undefined : formatCompactDate(date)
  const label = compact === undefined ? undefined : t(labelKey, { date: compact })
  const overdue = kind === 'due' && !closed && date !== undefined && date < getTodayString()
  const color =
    kind === 'scheduled' || closed ? NEUTRAL : date === undefined ? DUE_COLOR : dueDateColor(date)
  const classes = cn(
    chipClass,
    'inline-flex shrink-0 items-center gap-0.5 rounded-sm px-1.5 py-0.5 text-block-chip font-medium leading-none tabular-nums select-none',
    color,
    className,
  )
  const icon = (
    <Icon
      className="size-[calc(var(--agaric-font-size,1rem)*0.875)] flex-shrink-0"
      fill={overdue ? 'currentColor' : 'none'}
      aria-hidden="true"
    />
  )
  if (!onClick) {
    return (
      <span className={classes} data-date-kind={kind}>
        {icon}
        {children ?? (
          <>
            <time dateTime={date} aria-hidden="true">
              {compact}
            </time>
            <span className="sr-only">{label}</span>
          </>
        )}
      </span>
    )
  }
  return (
    <button
      type="button"
      className={cn(
        classes,
        'touch-hit-area cursor-pointer hover:ring-1 hover:ring-ring focus-ring-visible',
      )}
      data-date-kind={kind}
      aria-label={label}
      onClick={onClick}
      {...props}
    >
      {icon}
      {children ?? <time dateTime={date}>{compact}</time>}
    </button>
  )
}
