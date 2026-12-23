/**
 * The journal's titles: one row at the head of the view, at one height in every
 * mode that shows one. The day's is `DayHeader` (`DayPageEditor`), which adds
 * its actions; the week and the month name their range here. Stream's first day
 * is its visible heading, so its title is for assistive tech alone. The Agenda's
 * sits above its filter bar (`AgendaView`).
 */

import type React from 'react'
import { useTranslation } from 'react-i18next'

import { ViewHeader } from '@/components/layout/ViewHeader'
import { FeaturePageHeader, type FeaturePageHeaderProps } from '@/components/ui/feature-page-header'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { capitalized, dateFormatter, getWeekRange } from '@/lib/date-utils'
import { cn } from '@/lib/utils'
import type { JournalMode } from '@/stores/journal'

type JournalHeaderProps = Omit<FeaturePageHeaderProps, 'className' | 'large' | 'ref'> & {
  /** Month's grid and Week's columns take the pane's width, so the title starts where they do. */
  fullWidth?: boolean
}

export function JournalHeader({
  fullWidth = false,
  ...header
}: JournalHeaderProps): React.ReactElement {
  const phoneLayout = usePhoneLayout()
  const row = (
    <FeaturePageHeader
      {...header}
      large
      // Below `md` it is out of the flow; a phone on its side shows it, with no outlet under it.
      className={cn('journal-page-header [&_h1]:font-note', phoneLayout && 'mb-4')}
    />
  )
  // The phone's top bar names the date, so a title with no menu shows nothing
  // there and takes no room above the view.
  if (phoneLayout && header.kebab == null) return row
  return (
    <ViewHeader>
      {/* Capped and centred like the column below the outlet, without the outlet's
          hairline: the title is the page's own, not a bar over it. */}
      <div className={cn('border-b-0!', !fullWidth && 'outline-column max-w-reading mx-auto')}>
        {row}
      </div>
    </ViewHeader>
  )
}

/** The title of the modes that show many days. */
export function JournalModeTitle({
  mode,
  date,
  fullWidth,
}: {
  mode: Exclude<JournalMode, 'daily' | 'agenda'>
  date: Date
  /** The view under it takes the pane's width, not the reading column's. */
  fullWidth: boolean
}): React.ReactElement {
  const { t } = useTranslation()
  if (mode === 'stream') return <h1 className="sr-only">{t('journal.streamTab')}</h1>

  const { start, end } = getWeekRange(date)
  const parts =
    mode === 'weekly'
      ? dateFormatter({ day: 'numeric', month: 'long', year: 'numeric' }).formatRangeToParts(
          start,
          end,
        )
      : dateFormatter({ month: 'long', year: 'numeric' }).formatToParts(date)
  return (
    <JournalHeader
      fullWidth={fullWidth}
      title={parts.map(({ type, value }, i) =>
        type === 'year' ? (
          <span key={value} className="text-muted-foreground">
            {value}
          </span>
        ) : i === 0 ? (
          capitalized(value)
        ) : (
          value
        ),
      )}
    />
  )
}
