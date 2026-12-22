/**
 * MonthlyDayCell — compact day cell for the monthly calendar grid.
 * Shows date number, a mark when the day has a page, colored count dots, and
 * handles click-to-navigate.
 */

import { format } from 'date-fns'
import type React from 'react'

import { getDateLocale } from '@/lib/date-locale'
import { getSourceColor } from '@/lib/date-property-colors'
import type { DayEntry } from '@/lib/date-utils'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'

interface MonthlyDayCellProps {
  entry: DayEntry
  isToday: boolean
  isCurrentMonth: boolean
  agendaCount: number
  agendaCountsBySource?: Record<string, number>
  backlinkCount: number
  onNavigateToDate: (dateStr: string) => void
  /**
   * Roving tabindex: MonthlyView drives a single tab stop across the
   * grid. When provided, this overrides the default ("0 for the current month,
   * -1 for adjacent") so only the one roving cell is tabbable. Adjacent-month
   * cells are inert and always stay -1.
   */
  tabIndex?: number
  /** Notify the grid which cell took focus so it can track the roving origin. */
  onFocus?: (e: React.FocusEvent<HTMLDivElement>) => void
  /** Roving-focus target ref (React 19 ref-as-prop), set by MonthlyView. */
  ref?: React.Ref<HTMLDivElement>
}

export function MonthlyDayCell({
  entry,
  isToday,
  isCurrentMonth,
  agendaCount,
  agendaCountsBySource,
  backlinkCount,
  onNavigateToDate,
  tabIndex,
  onFocus,
  ref,
}: MonthlyDayCellProps): React.ReactElement {
  const dayNumber = entry.date.getDate()
  const totalCount = agendaCount + backlinkCount
  const fullDate = format(entry.date, 'EEEE, MMMM d, yyyy', { locale: getDateLocale() })

  // The decorative mark and dots are aria-hidden, and the explicit aria-label
  // below overrides any inner text, so a screen-reader user gets no indication
  // of a day's density. Surface the page and the counts in the label.
  const labelParts = [fullDate]
  if (entry.pageId) labelParts.push(t('journal.dayCellHasNotes'))
  if (agendaCount > 0) {
    labelParts.push(t('journal.dayCellAgendaCount', { count: agendaCount }))
  }
  if (backlinkCount > 0) {
    labelParts.push(t('journal.dayCellBacklinkCount', { count: backlinkCount }))
  }
  const ariaLabel = labelParts.join(', ')

  const handleClick = () => {
    if (isCurrentMonth) onNavigateToDate(entry.dateStr)
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if ((e.key === 'Enter' || e.key === ' ') && isCurrentMonth) {
      e.preventDefault()
      onNavigateToDate(entry.dateStr)
    }
  }

  // Roving tabindex: the grid passes an explicit `tabIndex` so exactly
  // one in-month cell is a tab stop. Adjacent-month cells are inert (never a
  // tab stop). When no `tabIndex` is supplied (e.g. a standalone render) fall
  // back to the historical "0 for current month, -1 for adjacent" behaviour.
  const resolvedTabIndex = !isCurrentMonth ? -1 : (tabIndex ?? 0)

  return (
    <div
      ref={ref}
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- ARIA grid cell on a CSS-grid div; a real <td> requires <table>/<tr> ancestry that would break the calendar grid layout
      role="gridcell"
      aria-label={ariaLabel}
      tabIndex={resolvedTabIndex}
      data-date={entry.dateStr}
      className={cn(
        'relative bg-background p-1.5 min-h-[80px] coarse:min-h-16 transition-colors focus-ring-visible',
        isCurrentMonth && 'cursor-pointer hover:bg-accent/30 active:bg-accent/50',
        !isCurrentMonth && '[&>*]:opacity-40 pointer-events-none',
      )}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      onFocus={onFocus}
    >
      {/* Date number, and at the end of its line the mark of a day with a page */}
      <div className="flex items-center justify-between">
        <span
          className={cn(
            // The whole cell is the tap target, so the marker needs no 44 px size of
            // its own; at 44 px it overflowed a phone-width cell.
            'inline-flex items-center justify-center text-sm font-medium size-7 shrink-0 rounded-full',
            isToday && 'bg-foreground text-background font-semibold',
          )}
        >
          {dayNumber}
        </span>
        {entry.pageId && (
          <span
            data-testid="day-has-page"
            // Square and grey, apart from the round, coloured dots of the counts. On
            // a 360 px phone it keeps off today's disc by going into the cell's padding.
            className="size-1.5 shrink-0 max-sm:-mr-0.75 rounded-[1px] bg-foreground/60 forced-colors:bg-[CanvasText]"
            aria-hidden="true"
          />
        )}
      </div>

      {/* Count dots — use the -foreground color tokens for WCAG contrast
          against the cell background in both light and dark modes. */}
      {totalCount > 0 && (
        <div className="flex flex-wrap items-center gap-0.5 mt-1">
          {agendaCountsBySource &&
            Object.entries(agendaCountsBySource).map(([source, count]) => {
              if (count <= 0) return null
              const color = getSourceColor(source)
              // Derive a bg-* class from the high-contrast text-*-foreground
              // class (e.g. "text-date-due-foreground" → "bg-date-due-foreground").
              // The foreground tokens are designed for readable text on the pill
              // background, which gives us L~0.39-0.48 in light mode and L~0.80-0.84
              // in dark mode — both meet WCAG 3:1 contrast on cell bg.
              const textClass = color.light.split(' ').find((c) => c.startsWith('text-'))
              const bgClass = textClass
                ? textClass.replace(/^text-/, 'bg-')
                : (color.light.split(' ').find((c) => c.startsWith('bg-')) ?? 'bg-muted-foreground')
              return (
                <span
                  key={source}
                  className={cn('w-1.5 h-1.5 rounded-full', bgClass)}
                  aria-hidden="true"
                />
              )
            })}
          {backlinkCount > 0 && (
            // Full opacity muted-foreground so backlink dots are visible in both modes.
            <span className="w-1.5 h-1.5 rounded-full bg-muted-foreground" aria-hidden="true" />
          )}
          {/* Total count, right after its dots so it reads as theirs (#7040). */}
          <span className="ml-0.5 text-xs coarse:text-sm text-muted-foreground">{totalCount}</span>
        </div>
      )}
    </div>
  )
}
