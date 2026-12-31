import { isSameMonth, isWithinInterval } from 'date-fns'

import { formatDate, getWeekRange } from '@/lib/date-utils'
import { useJournalStore } from '@/stores/journal'

/** Whether the week is scrolled to where the name of `day` is off the screen. */
function isOffScreen(day: string): boolean {
  const heading = document.querySelector(`#journal-${day} h2`)
  const pane = heading?.closest('[data-slot="main-content"]')
  if (!heading || !pane) return false
  // What a phone's bottom bar covers.
  const covered = Number.parseFloat(getComputedStyle(pane).scrollPaddingBottom) || 0
  const [shown, name] = [pane.getBoundingClientRect(), heading.getBoundingClientRect()]
  return name.top < shown.top - 1 || name.bottom > shown.bottom - covered
}

/**
 * Jump to today. Week and Month go to the period today is in and scroll to it; with today on the
 * screen, as from the agenda and the stream, which have no day to scroll to, Today lands on
 * today's daily page, where the writing happens.
 */
export function goToToday(): void {
  const { mode, currentDate, navigateToDate, goToDateAndScroll } = useJournalStore.getState()
  const today = new Date()
  const day = formatDate(today)
  const elsewhere =
    mode === 'weekly'
      ? !isWithinInterval(today, getWeekRange(currentDate)) || isOffScreen(day)
      : mode === 'monthly' && !isSameMonth(today, currentDate)
  if (elsewhere) {
    goToDateAndScroll(today, day)
    return
  }
  navigateToDate(today, 'daily')
  useJournalStore.setState({ caretInBlankToday: true })
}
