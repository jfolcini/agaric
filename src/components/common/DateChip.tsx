/**
 * DateChip — the one drawing of a due or a scheduled date: on a
 * block, in a task row and as a day's count in the Week headers.
 *
 * Near today it says the day in a word, and how late an open task is; the full
 * date is in its tooltip and its name.
 *
 * Each kind has one glyph (`DATE_ICONS`), and colour is for urgency alone. A
 * due date is red once past, amber today and neutral later (`dueDateColor`); a
 * scheduled date is never late, so it is neutral whatever its day, told apart
 * from a due date by its glyph. An overdue date also fills its flag, so the
 * state does not rest on colour alone. A closed task's date is neutral.
 */

import { differenceInCalendarDays, isValid, parseISO } from 'date-fns'
import type { TFunction } from 'i18next'
import type React from 'react'
import { useTranslation } from 'react-i18next'

import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useToday } from '@/hooks/useToday'
import { DATE_ICONS } from '@/lib/date-icons'
import { capitalized, dueDateColor, formatFullDate, formatNearDay } from '@/lib/date-utils'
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
  /** The date of a finished or cancelled task, which is never urgent or late. */
  closed?: boolean | undefined
  /**
   * Replaces the date as the chip's text (a count); name the button with
   * `aria-label`. Without an `onClick` the chip is plain text and drops the
   * other button props, `aria-label` included.
   */
  children?: React.ReactNode
}

/** What a chip says of `date`, seen from `today`. */
function chipWords(
  date: string,
  today: string,
  closed: boolean,
  labelKey: (typeof KIND)[DateKind]['labelKey'],
  t: TFunction,
): { text: string; label: string; name: string; daysLate: number } {
  const day = parseISO(date)
  if (!isValid(day)) return { text: date, label: date, name: date, daysLate: 0 }
  const daysLate = closed ? 0 : differenceInCalendarDays(parseISO(today), day)
  const text =
    daysLate > 1 ? capitalized(t('block.daysAgo', { count: daysLate })) : formatNearDay(date, today)
  const label = t(labelKey, { date: formatFullDate(day) })
  // The name holds the words on the chip, which the full date may not.
  const named = label.toLocaleLowerCase().includes(text.toLocaleLowerCase())
  return { text, label, name: named ? label : `${text}, ${label}`, daysLate }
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
  const Icon = DATE_ICONS[kind]
  const { chipClass, labelKey } = KIND[kind]
  const { t } = useTranslation()
  const today = useToday()
  const said = date === undefined ? undefined : chipWords(date, today, closed, labelKey, t)
  const overdue = kind === 'due' && said !== undefined && said.daysLate > 0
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
  const chip = onClick ? (
    <button
      type="button"
      className={cn(
        classes,
        'touch-hit-area cursor-pointer hover:ring-1 hover:ring-ring focus-ring-visible',
      )}
      data-date-kind={kind}
      aria-label={said?.name}
      onClick={onClick}
      {...props}
    >
      {icon}
      {children ?? <time dateTime={date}>{said?.text}</time>}
    </button>
  ) : (
    <span className={classes} data-date-kind={kind}>
      {icon}
      {children ?? (
        <>
          <time dateTime={date} aria-hidden="true">
            {said?.text}
          </time>
          <span className="sr-only">{said?.name}</span>
        </>
      )}
    </span>
  )
  if (said === undefined) return chip
  return (
    <Tooltip>
      <TooltipTrigger asChild>{chip}</TooltipTrigger>
      <TooltipContent>{said.label}</TooltipContent>
    </Tooltip>
  )
}
