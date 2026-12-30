/** What the places of the navigation history are called, in the app's language. */

import { format } from 'date-fns'

import { getDateLocale } from '@/lib/date-locale'
import { capitalized, displayPageTitle, formatFullDate, formatWeekRange } from '@/lib/date-utils'
import { t } from '@/lib/i18n'
import { NAV_ITEMS } from '@/lib/nav-items'
import { type JournalMode, parseISODate } from '@/stores/journal'
import type { NavLocation } from '@/stores/navigation'
import { useResolveStore } from '@/stores/resolve'

function journalName(mode: JournalMode, isoDate: string): string {
  if (mode === 'stream') return t('journal.streamTab')
  if (mode === 'agenda') return t('journal.agendaTab')
  const date = parseISODate(isoDate) ?? new Date()
  if (mode === 'daily') return capitalized(formatFullDate(date))
  if (mode === 'weekly') return formatWeekRange(date)
  return capitalized(format(date, 'MMMM yyyy', { locale: getDateLocale() }))
}

/** What a place is called: a view's name, a page's title now, or the journal's day, week or month. */
export function locationName(loc: NavLocation): string {
  if (loc.kind === 'journal') return journalName(loc.mode, loc.date)
  if (loc.kind === 'view') {
    return t(NAV_ITEMS.find((item) => item.id === loc.view)?.labelKey ?? '')
  }
  const resolve = useResolveStore.getState()
  return displayPageTitle(resolve.has(loc.pageId) ? resolve.resolveTitle(loc.pageId) : loc.title)
}
