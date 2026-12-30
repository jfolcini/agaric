/**
 * JournalControls — mode switcher + prev/next/today + calendar rendered in
 * the App header for the journal view.
 *
 * Extracted from `JournalPage.tsx` under.
 */

import {
  addDays,
  addMonths,
  addWeeks,
  format,
  isAfter,
  isBefore,
  isSameMonth,
  isSameYear,
  parseISO,
  subDays,
  subMonths,
  subWeeks,
} from 'date-fns'
import { Calendar as CalendarIcon, ChevronLeft, ChevronRight, House } from 'lucide-react'
import type React from 'react'
import { Suspense, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'

import { JournalModeMenu } from '@/components/journal/JournalModeMenu'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { Kbd } from '@/components/ui/kbd'
import { Popover, PopoverTrigger } from '@/components/ui/popover'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { DROP_DAY_CLASS, onceDragEnds, useDropHold } from '@/hooks/useDropDay'
import { useToday } from '@/hooks/useToday'
import { getDateLocale } from '@/lib/date-locale'
import {
  dateFormatter,
  formatDate,
  formatDateDisplay,
  formatWeekRange,
  getMaxJournalDate,
  getWeekRange,
  MIN_JOURNAL_DATE,
} from '@/lib/date-utils'
import { getShortcutKeys, toAriaKeyshortcuts } from '@/lib/keyboard-config'
import { lazyPart } from '@/lib/lazy-with-preload'
import { cn } from '@/lib/utils'
import { useJournalStore } from '@/stores/journal'

// Lazy: the calendar (react-day-picker) loads when it is first opened.
const JournalCalendarDropdown = lazyPart(() =>
  import('@/components/journal/JournalCalendarDropdown').then((m) => ({
    default: m.JournalCalendarDropdown,
  })),
)

const SHORT_DAY = { day: 'numeric', month: 'short' } as const

/** The arrows: the one touch target under 44 px, and only on the narrowest phones. */
const STEP = 'coarse:max-[360px]:w-9! coarse:max-[360px]:min-w-9!'

const JOURNAL_MODES = ['daily', 'weekly', 'monthly', 'stream', 'agenda'] as const
type JournalMode = (typeof JOURNAL_MODES)[number]

/**
 * Stable DOM id for a mode tab. Shared with the rendered view panel
 * (`JournalPage`) so the tab's `aria-controls` and the panel's
 * `aria-labelledby` reference each other across the two subtrees (the
 * tablist lives in the App header, the panel in `JournalPage`).
 */
export function journalTabId(mode: string): string {
  return `journal-tab-${mode}`
}

/** Stable DOM id for the rendered view panel of a mode. See `journalTabId`. */
export function journalPanelId(mode: string): string {
  return `journal-panel-${mode}`
}

export function JournalControls(): React.ReactElement {
  const { t } = useTranslation()
  const { mode, currentDate, openMode, setCurrentDate, navigateToDate, goToToday } =
    useJournalStore(
      useShallow((s) => ({
        mode: s.mode,
        currentDate: s.currentDate,
        openMode: s.openMode,
        setCurrentDate: s.setCurrentDate,
        navigateToDate: s.navigateToDate,
        goToToday: s.goToToday,
      })),
    )
  const today = useToday()
  const [calendarOpen, setCalendarOpen] = useState(false)
  // A dragged task opens the calendar for one drop.
  const openForDrop = useDropHold(() => {
    if (calendarOpen) return
    setCalendarOpen(true)
    onceDragEnds(() => setCalendarOpen(false))
  })
  /** The day an arrow goes to, where a task can be dropped. */
  const dayAtStep = (days: number) =>
    mode === 'daily' ? formatDate(addDays(currentDate, days)) : undefined
  function goPrev() {
    if (mode === 'daily') setCurrentDate(subDays(currentDate, 1))
    else if (mode === 'weekly') setCurrentDate(subWeeks(currentDate, 1))
    else setCurrentDate(subMonths(currentDate, 1))
  }

  function goNext() {
    if (mode === 'daily') setCurrentDate(addDays(currentDate, 1))
    else if (mode === 'weekly') setCurrentDate(addWeeks(currentDate, 1))
    else setCurrentDate(addMonths(currentDate, 1))
  }

  const canGoPrev = isAfter(currentDate, MIN_JOURNAL_DATE)
  // getMaxJournalDate() is evaluated per render so the +12-month
  // horizon tracks the wall clock instead of freezing at module load.
  const canGoNext = isBefore(currentDate, getMaxJournalDate())

  // A held task turns the week or the month; in Day the arrows are days themselves. A drag from
  // the notes would end as its week leaves the screen.
  const turnsPage = () => mode !== 'daily' && document.querySelector('.block-held') === null
  const holdPrev = useDropHold(() => turnsPage() && canGoPrev && goPrev())
  const holdNext = useDropHold(() => turnsPage() && canGoNext && goNext())

  function getFullDate(): string {
    if (mode === 'daily') return formatDateDisplay(currentDate)
    if (mode === 'weekly') return formatWeekRange(currentDate)
    return format(currentDate, 'MMMM yyyy', { locale: getDateLocale() })
  }

  /** What the stepper shows: the title says the rest, and the date is its name too. */
  function getShortDate(): string {
    if (mode === 'daily') return dateFormatter(SHORT_DAY).format(currentDate)
    if (mode === 'weekly') {
      const { start, end } = getWeekRange(currentDate)
      // A phone's top bar has no room for the spaces `Intl` sets around the dash.
      return dateFormatter(SHORT_DAY)
        .formatRange(start, end)
        .replace(/\s*–\s*/, '–')
    }
    return dateFormatter({ month: 'short', year: 'numeric' }).format(currentDate)
  }

  /**
   * The day; under `md`, where no title says its weekday, "Wed, Nov 25". A phone says
   * "Wed 25" in this month, and "Oct 13" in another where the weekday has no room:
   * under 360 px, beside the bookmark from 400, and in Portuguese ("ter., 13 de out.").
   */
  function getDayTexts(): { text: string; className: string }[] {
    const weekday = dateFormatter({ weekday: 'short' }).format(currentDate)
    const long = dateFormatter({ ...SHORT_DAY, weekday: 'short' }).format(currentDate)
    const day = getShortDate()
    if (isSameMonth(currentDate, parseISO(today))) {
      return [
        { text: `${weekday} ${currentDate.getDate()}`, className: 'sm:hidden' },
        { text: long, className: 'max-sm:hidden md:hidden' },
        { text: day, className: 'max-md:hidden' },
      ]
    }
    return long.length > 14
      ? [
          { text: long, className: 'coarse:max-sm:hidden md:hidden' },
          { text: day, className: 'hidden coarse:max-sm:inline md:inline' },
        ]
      : [
          {
            text: long,
            className: 'coarse:max-[360px]:hidden coarse:min-[400px]:max-[430px]:hidden md:hidden',
          },
          {
            text: day,
            className:
              'hidden coarse:max-[360px]:inline coarse:min-[400px]:max-[430px]:inline md:inline',
          },
        ]
  }

  /** The week's range; its days or two numeric dates where a narrow bar has no room for it. */
  function getWeekTexts(): { text: string; className: string }[] {
    const range = getShortDate()
    const either = (text: string, long: string, short: string) => [
      { text: range, className: long },
      { text, className: short },
    ]
    const { start, end } = getWeekRange(currentDate)
    if (isSameMonth(start, end)) {
      return either(
        `${start.getDate()}–${end.getDate()}`,
        'max-[360px]:hidden',
        'hidden max-[360px]:inline',
      )
    }
    const numeric = dateFormatter({ day: 'numeric', month: 'numeric' })
    const text = `${numeric.format(start)}–${numeric.format(end)}`
    // A range over two years names both of them, which no bar as narrow has room for.
    return isSameYear(start, end)
      ? either(
          text,
          'max-[360px]:hidden coarse:max-[412px]:hidden coarse:md:max-[820px]:hidden',
          'hidden max-[360px]:inline coarse:max-[412px]:inline coarse:md:max-[820px]:inline',
        )
      : either(text, 'max-sm:hidden', 'hidden max-sm:inline')
  }

  /** The date's texts, of which each width shows one. */
  const dateTexts =
    mode === 'daily'
      ? getDayTexts()
      : mode === 'weekly'
        ? getWeekTexts()
        : [{ text: getShortDate(), className: '' }]

  const onToday = today === formatDate(currentDate) && mode === 'daily'

  const navLabels = {
    prev:
      mode === 'daily'
        ? t('journal.prevDay')
        : mode === 'weekly'
          ? t('journal.prevWeek')
          : t('journal.prevMonth'),
    next:
      mode === 'daily'
        ? t('journal.nextDay')
        : mode === 'weekly'
          ? t('journal.nextWeek')
          : t('journal.nextMonth'),
  }

  // Agenda and stream have no per-day date cursor: agenda is a task
  // panel, the stream scrolls a fixed today→past column. Both hide the
  // prev/next date stepper + date display (the stepper would have nothing to
  // move). The calendar picker stays available in both.
  const hidesDateNav = mode === 'agenda' || mode === 'stream'
  const modeLabels: Record<JournalMode, string> = {
    daily: t('journal.dayTab'),
    weekly: t('journal.weekTab'),
    monthly: t('journal.monthTab'),
    stream: t('journal.streamTab'),
    agenda: t('journal.agendaTab'),
  }
  const modeViewLabels: Record<JournalMode, string> = {
    daily: t('journal.dailyView'),
    weekly: t('journal.weeklyView'),
    monthly: t('journal.monthlyView'),
    stream: t('journal.streamView'),
    agenda: t('journal.agendaView'),
  }
  const previousShortcut = getShortcutKeys('prevDayWeekMonth')
  const nextShortcut = getShortcutKeys('nextDayWeekMonth')
  const todayShortcut = getShortcutKeys('goToToday')

  return (
    // ONE row at every width. A phone's has no slack: its 44 px targets stand edge to edge,
    // and below 360 px the arrows and the date give way
    // (`phone-top-bar.spec.ts` holds it in every language).
    <div
      className="flex min-w-0 flex-1 items-center gap-2 max-lg:gap-1 max-[420px]:gap-0 coarse:max-sm:gap-0"
      data-testid="journal-header"
    >
      {/* Mode switcher: tabs from lg up; below it one menu button, because the
          five tabs next to the date stepper and Today leave the date chip no
          room on a phone or a touch tablet. Manual activation:
          arrow keys move focus only, so passing a tab does not mount its view
          (Agenda fires IPC on mount); Enter, Space or a click selects. */}
      <Tabs
        value={mode}
        onValueChange={(next) => openMode(next as JournalMode)}
        activationMode="manual"
        className="contents"
      >
        {/* The header's own border is the line under these tabs: they take the
            bar's height and reach over that border by its 1 px. */}
        <TabsList
          className="-mb-px h-12 shrink-0 items-stretch border-b-0 max-lg:hidden"
          aria-label={t('journal.viewModeLabel')}
        >
          {JOURNAL_MODES.map((m) => (
            <TabsTrigger
              key={m}
              value={m}
              className="mb-0 focus-visible:-outline-offset-3"
              // The panel is JournalPage's, outside this tree, so the ids are ours.
              id={journalTabId(m)}
              aria-controls={journalPanelId(m)}
              aria-label={modeViewLabels[m]}
            >
              {modeLabels[m]}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <JournalModeMenu
        className="lg:hidden"
        modes={JOURNAL_MODES}
        mode={mode}
        labels={modeLabels}
        onSelect={openMode}
      />

      <div className="flex-1 max-[440px]:hidden coarse:max-sm:hidden" />

      {/* Date navigation — prev/next/date-display hidden in agenda mode (no
          date context), but Today + calendar stay visible so the user can
          jump back into dated views. The calendar opens from the date chip in
          dated modes and from the standalone icon in agenda/stream: one
          Popover, whichever of the two is mounted is its trigger. */}
      <Popover
        open={calendarOpen}
        onOpenChange={setCalendarOpen}
        sheetTitle={t('journal.datePickerLabel')}
      >
        <div className="flex min-w-0 items-center gap-1 max-[420px]:gap-0 coarse:max-sm:gap-0">
          {/* Surface the current configurable bindings so users discover the
            shortcuts without opening the KeyboardShortcuts sheet. */}
          {!hidesDateNav && (
            <>
              <IconButton
                ref={holdPrev}
                variant="ghost"
                size="icon-xs"
                ariaLabel={navLabels.prev}
                aria-keyshortcuts={toAriaKeyshortcuts(previousShortcut)}
                tooltip={navLabels.prev}
                shortcut={previousShortcut}
                onClick={goPrev}
                disabled={!canGoPrev}
                className={cn(STEP, DROP_DAY_CLASS)}
                data-drop-date={dayAtStep(-1)}
              >
                <ChevronLeft />
              </IconButton>
              {/* The date IS the calendar trigger. It used to be inert text
                with a separate calendar IconButton pinned to the end of the
                row; that button cost a further 44px on a phone, and the date
                was already the thing a user taps at. Merging them is what
                buys the row its last control. In agenda/stream (no date
                chip) the standalone icon below takes over. */}
              <PopoverTrigger asChild>
                <Button
                  ref={openForDrop}
                  variant="ghost"
                  size="xs"
                  // `shrink` (the Button base is `shrink-0`): what the row cannot
                  // afford comes out of the date's text, which truncates.
                  className="min-w-0 shrink gap-1 text-sm font-medium max-sm:px-0! coarse:h-(--touch-target) coarse:min-w-(--touch-target)"
                  aria-label={`${getFullDate()} · ${t('journal.openCalendar')}`}
                >
                  {/* A touch tablet has no room for it beside the sidebar. */}
                  <CalendarIcon className="max-sm:hidden coarse:max-lg:hidden" aria-hidden="true" />
                  <span
                    className="truncate text-center max-[360px]:text-xs lg:min-w-14"
                    data-testid="date-display"
                  >
                    {dateTexts.map(({ text, className }) => (
                      <span key={className} className={className}>
                        {text}
                      </span>
                    ))}
                  </span>
                </Button>
              </PopoverTrigger>
              <IconButton
                ref={holdNext}
                variant="ghost"
                size="icon-xs"
                ariaLabel={navLabels.next}
                aria-keyshortcuts={toAriaKeyshortcuts(nextShortcut)}
                tooltip={navLabels.next}
                shortcut={nextShortcut}
                onClick={goNext}
                disabled={!canGoNext}
                className={cn(STEP, DROP_DAY_CLASS)}
                data-drop-date={dayAtStep(1)}
              >
                <ChevronRight />
              </IconButton>
            </>
          )}
          {/* Always shown, on every mode and date: today's page is where most
            writing happens, so the way back to it never moves or vanishes.
            Below `sm`, by touch below `md`, it is a ghost icon: the word squeezes
            the date chip to one letter on a 360px phone. `!` because the outline variant's own
            classes otherwise win on source order. */}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="outline"
                size="xs"
                className={cn(
                  'sm:max-lg:px-2! max-[420px]:px-1! coarse:max-md:h-(--touch-target) coarse:min-w-(--touch-target)',
                  'max-sm:border-transparent! max-sm:bg-transparent! max-sm:shadow-none! max-sm:active:bg-accent/80!',
                  'coarse:max-md:border-transparent! coarse:max-md:bg-transparent! coarse:max-md:shadow-none! coarse:max-md:active:bg-accent/80!',
                  onToday && 'text-muted-foreground',
                )}
                aria-current={onToday ? 'date' : undefined}
                onClick={goToToday}
                aria-label={t('journal.goToToday')}
                aria-keyshortcuts={toAriaKeyshortcuts(todayShortcut)}
              >
                <House className="size-4 sm:hidden coarse:max-md:block" aria-hidden="true" />
                <span className="max-sm:hidden coarse:max-md:hidden">{t('journal.today')}</span>
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {t('journal.goToToday')}{' '}
              <Kbd keys={todayShortcut} className="ml-1" aria-hidden="true" />
            </TooltipContent>
          </Tooltip>
          {/* Agenda / stream have no date chip to hang the picker on, so they
            keep the standalone calendar icon. Every other mode reaches the
            same dropdown through the date chip above. */}
          {hidesDateNav && (
            <PopoverTrigger asChild>
              <IconButton
                ref={openForDrop}
                variant="ghost"
                size="icon-xs"
                ariaLabel={t('journal.openCalendar')}
                tooltip={t('journal.openCalendar')}
              >
                <CalendarIcon />
              </IconButton>
            </PopoverTrigger>
          )}
          {calendarOpen && (
            <Suspense fallback={null}>
              <JournalCalendarDropdown
                currentDate={currentDate}
                onSelectDate={(day) => {
                  navigateToDate(day, 'daily')
                  setCalendarOpen(false)
                }}
                onSelectWeek={(dates) => {
                  if (dates.length > 0) {
                    openMode('weekly', dates[0] as Date)
                    setCalendarOpen(false)
                  }
                }}
              />
            </Suspense>
          )}
        </div>
      </Popover>
    </div>
  )
}
