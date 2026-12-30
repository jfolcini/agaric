/**
 * Tests for JournalControls component.
 *
 * Validates:
 *  - Renders mode tabs, prev/next buttons, today, agenda, calendar
 *  - prev/next mutates currentDate based on mode
 *  - calendar dropdown opens on icon click
 *  - a11y compliance
 */

import { invoke } from '@tauri-apps/api/core'
import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { format } from 'date-fns'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { emptyPage } from '@/__tests__/fixtures'
import { stubInvoke } from '@/__tests__/helpers/invoke'
import { JournalControls } from '@/components/journal/JournalControls'
import { __resetCalendarPageDatesForTests } from '@/hooks/useCalendarPageDates'
import { useDropDay } from '@/hooks/useDropDay'
import { formatWeekRange, MIN_JOURNAL_DATE } from '@/lib/date-utils'
import { i18n } from '@/lib/i18n'
import { resetAllShortcuts, setCustomShortcut } from '@/lib/keyboard-config'
import { useJournalStore } from '@/stores/journal'
import { useSpaceStore } from '@/stores/space'

// Calendar mock — the real react-day-picker Calendar warns about unrecognised
// props on a plain <div>; we only care that *something* is rendered.
vi.mock('@/components/ui/calendar', () => ({
  Calendar: () => <div data-testid="mock-calendar">Calendar</div>,
}))

const mockedInvoke = vi.mocked(invoke)

/** Count of `list_journal_pages_in_range` IPC round trips so far. */
function pageRangeFetchCount(): number {
  return mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'list_journal_pages_in_range').length
}

/** The texts of the date chip; CSS shows one of them. */
const shownTexts = () =>
  [...screen.getByTestId('date-display').children].map((el) =>
    el.textContent?.replaceAll(/\s/g, ' '),
  )

beforeEach(() => {
  vi.clearAllMocks()
  resetAllShortcuts()
  __resetCalendarPageDatesForTests()
  // b1 — `list_journal_pages_in_range` is required-active; seed an active
  // space so the calendar-highlight mount fetch runs.
  // Before the date: a switch of space brings that space's own.
  useSpaceStore.setState({
    currentSpaceId: 'SPACE_TEST',
    availableSpaces: [{ id: 'SPACE_TEST', name: 'Test', accent_color: null }],
    isReady: true,
  })
  useJournalStore.setState({
    mode: 'daily',
    currentDate: new Date(2025, 5, 15),
    scrollToDate: null,
    scrollToPanel: null,
  })
  // The two commands the controls fire on mount: the calendar-highlight page
  // fetch (a flat `BlockRow[]`, no pagination envelope) and the dropdown's
  // per-date agenda counts. Anything else fails by name.
  stubInvoke(mockedInvoke, {
    list_journal_pages_in_range: () => [],
    query_by_property: () => emptyPage,
    list_template_page_ids_in_space: () => [],
    count_agenda_batch_by_source: () => ({}),
  })
})

describe('a task dragged to the header (#7616)', () => {
  /** What `useDropDay` sends an element a task is held on. */
  const hold = (el: Element) => act(async () => el.dispatchEvent(new Event('drop-hold')) as never)

  it('lands on the day before or after from the arrows, in the Day view alone', () => {
    useJournalStore.setState({ currentDate: new Date(2025, 5, 15) })
    const { rerender } = render(<JournalControls />)
    expect(screen.getByRole('button', { name: 'Previous day' })).toHaveAttribute(
      'data-drop-date',
      '2025-06-14',
    )
    expect(screen.getByRole('button', { name: 'Next day' })).toHaveAttribute(
      'data-drop-date',
      '2025-06-16',
    )
    useJournalStore.setState({ mode: 'weekly' })
    rerender(<JournalControls />)
    expect(screen.getByRole('button', { name: 'Next week' })).not.toHaveAttribute('data-drop-date')
    expect(screen.getByRole('button', { name: 'Previous week' })).not.toHaveAttribute(
      'data-drop-date',
    )
  })

  it('turns the week or the month from the arrows, as far as the journal goes', async () => {
    useJournalStore.setState({ mode: 'weekly' })
    render(<JournalControls />)
    const shown = () => format(useJournalStore.getState().currentDate, 'yyyy-MM-dd')
    await hold(screen.getByRole('button', { name: 'Next week' }))
    expect(shown()).toBe('2025-06-22')
    await hold(screen.getByRole('button', { name: 'Previous week' }))
    await hold(screen.getByRole('button', { name: 'Previous week' }))
    expect(shown()).toBe('2025-06-08')
    act(() => {
      useJournalStore.setState({ mode: 'monthly' })
    })
    await hold(screen.getByRole('button', { name: 'Next month' }))
    expect(shown()).toBe('2025-07-08')

    act(() => {
      useJournalStore.setState({ currentDate: MIN_JOURNAL_DATE })
    })
    await hold(screen.getByRole('button', { name: 'Previous month' }))
    expect(useJournalStore.getState().currentDate).toEqual(MIN_JOURNAL_DATE)
  })

  it('turns no page in Day, nor under what is dragged from the notes', async () => {
    render(<JournalControls />)
    await hold(screen.getByRole('button', { name: 'Next day' }))
    act(() => {
      useJournalStore.setState({ mode: 'weekly' })
    })
    const held = document.createElement('div')
    held.className = 'block-held'
    document.body.append(held)
    await hold(screen.getByRole('button', { name: 'Next week' }))
    held.remove()
    expect(useJournalStore.getState().currentDate).toEqual(new Date(2025, 5, 15))
  })

  it.each(['daily', 'agenda'] as const)(
    'opens the calendar when held on its button in %s, until the drag is over',
    async (mode) => {
      useJournalStore.setState({ mode })
      render(<JournalControls />)
      const drag = renderHook(() => useDropDay(true, null))
      await hold(screen.getByRole('button', { name: /open calendar picker/i }))
      expect(await screen.findByTestId('mock-calendar')).toBeInTheDocument()
      // A finger's comes before the `touchend` that drops, which reads the calendar's day.
      await act(async () => document.dispatchEvent(new Event('pointerup')) as never)
      expect(screen.getByTestId('mock-calendar')).toBeInTheDocument()
      await act(async () => drag.unmount())
      await waitFor(() => expect(screen.queryByTestId('mock-calendar')).not.toBeInTheDocument())

      // Opened by a click, it stays through the next one.
      await userEvent.setup().click(screen.getByRole('button', { name: /open calendar picker/i }))
      await act(async () => renderHook(() => useDropDay(true, null)).unmount())
      expect(await screen.findByTestId('mock-calendar')).toBeInTheDocument()
    },
  )
})

describe('JournalControls', () => {
  it('renders the four mode tabs', () => {
    render(<JournalControls />)
    expect(screen.getByRole('tab', { name: /daily view/i })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /weekly view/i })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /monthly view/i })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /agenda view/i })).toBeInTheDocument()
  })

  // Below lg the five tabs give way to one menu button, which is what leaves
  // the phone row room for Back / Forward and a readable date.
  it('below lg the mode tabs give way to a menu that switches mode', async () => {
    const user = userEvent.setup()
    render(<JournalControls />)

    expect(screen.getByRole('tablist').className).toContain('max-lg:hidden')
    const trigger = screen.getByRole('button', { name: 'Journal view mode: Day' })
    expect(trigger.className).toContain('lg:hidden')

    await user.click(trigger)
    const current = await screen.findByRole('button', { name: 'Day' })
    expect(current.lastElementChild).toHaveClass('lucide-check', 'ml-auto')
    // Its name is said once, not again by the list in it.
    expect(
      within(screen.getByRole('dialog', { name: 'Journal view mode' })).getByRole('list'),
    ).not.toHaveAttribute('aria-label')
    await user.click(screen.getByRole('button', { name: 'Week' }))

    expect(useJournalStore.getState().mode).toBe('weekly')
    expect(screen.getByRole('button', { name: 'Journal view mode: Week' })).toBeInTheDocument()
  })

  it('marks the active mode tab aria-selected', () => {
    render(<JournalControls />)
    expect(screen.getByRole('tab', { name: /daily view/i })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    expect(screen.getByRole('tab', { name: /weekly view/i })).toHaveAttribute(
      'aria-selected',
      'false',
    )
  })

  it('switching to weekly tab updates the store mode', async () => {
    const user = userEvent.setup()
    render(<JournalControls />)

    await user.click(screen.getByRole('tab', { name: /weekly view/i }))

    expect(useJournalStore.getState().mode).toBe('weekly')
  })

  it('clicking prev moves currentDate one day back in daily mode', async () => {
    const user = userEvent.setup()
    render(<JournalControls />)

    await user.click(screen.getByRole('button', { name: /previous day/i }))

    expect(format(useJournalStore.getState().currentDate, 'yyyy-MM-dd')).toBe('2025-06-14')
  })

  it('clicking next moves currentDate one day forward in daily mode', async () => {
    const user = userEvent.setup()
    render(<JournalControls />)

    await user.click(screen.getByRole('button', { name: /next day/i }))

    expect(format(useJournalStore.getState().currentDate, 'yyyy-MM-dd')).toBe('2025-06-16')
  })

  it('shows custom navigation bindings in tooltips and aria-keyshortcuts', async () => {
    setCustomShortcut('prevDayWeekMonth', 'Ctrl + Shift + Arrow Left')
    const user = userEvent.setup()
    render(<JournalControls />)

    const previous = screen.getByRole('button', { name: /previous day/i })
    await user.hover(previous)

    expect(await screen.findByText('Ctrl+Shift+←')).toBeInTheDocument()
    expect(previous).toHaveAttribute('aria-keyshortcuts', 'Control+Shift+ArrowLeft')
    expect(screen.getByRole('button', { name: /next day/i })).toHaveAttribute(
      'aria-keyshortcuts',
      'Alt+ArrowRight',
    )
    expect(screen.getByRole('button', { name: /go to today/i })).toHaveAttribute(
      'aria-keyshortcuts',
      'Alt+T',
    )
  })

  // The binding is IconButton's `shortcut`, after the name in the tooltip.
  it.each([
    [/previous day/i, 'Previous day', 'Alt+←'],
    [/next day/i, 'Next day', 'Alt+→'],
  ])('%s shows its name and binding on hover', async (role, name, keys) => {
    const user = userEvent.setup()
    render(<JournalControls />)
    const button = screen.getByRole('button', { name: role })
    expect(button).toHaveAttribute('data-slot', 'icon-button')

    await user.hover(button)

    const tip = (await screen.findAllByRole('tooltip'))[0]
    expect(tip).toHaveTextContent(name)
    expect(tip?.querySelector('kbd')).toHaveTextContent(keys)
  })

  it('renders the calendar trigger', () => {
    render(<JournalControls />)
    expect(screen.getByRole('button', { name: /open calendar picker/i })).toBeInTheDocument()
  })

  it('clicking the calendar trigger opens the dropdown dialog', async () => {
    const user = userEvent.setup()
    render(<JournalControls />)

    await user.click(screen.getByRole('button', { name: /open calendar picker/i }))

    // The dropdown is lazy: it mounts once its chunk resolves.
    expect(await screen.findByRole('dialog', { name: /date picker/i })).toBeInTheDocument()
  })

  // SR users need a signal that the calendar trigger opens a popover
  // and whether it is currently open.
  it('calendar trigger has aria-haspopup="dialog" and aria-expanded reflects open state', async () => {
    const user = userEvent.setup()
    render(<JournalControls />)

    const trigger = screen.getByRole('button', { name: /open calendar picker/i })
    expect(trigger).toHaveAttribute('aria-haspopup', 'dialog')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')

    await user.click(trigger)

    expect(trigger).toHaveAttribute('aria-expanded', 'true')
  })

  // The calendar-highlight fetch moved OUT of this component and into
  // `JournalCalendarDropdown`, so it runs once when the dropdown opens rather
  // than on mount of the controls.
  it('fetches the page list once when the calendar dropdown opens', async () => {
    const user = userEvent.setup()
    render(<JournalControls />)

    await user.click(screen.getByRole('button', { name: /calendar/i }))

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith(
        'list_journal_pages_in_range',
        expect.objectContaining({ scope: { kind: 'active', space_id: 'SPACE_TEST' } }),
      )
    })
    const fetchCalls = mockedInvoke.mock.calls.filter(
      ([cmd]) => cmd === 'list_journal_pages_in_range',
    )
    expect(fetchCalls).toHaveLength(1)
  })

  // Closing the dropdown UNMOUNTS it (both call sites render it as
  // `{calendarOpen && <JournalCalendarDropdown …>}`), which is what keeps its
  // `displayedMonth` state honest across opens. The dedupe used to be
  // in-flight only, so that unmount/remount cycle cost a fresh IPC on every
  // reopen. Pin the COUNT: a fix that re-fetched but rendered identical dots
  // would be invisible here otherwise.
  it('re-opening the calendar dropdown does not re-fetch the highlight range (#3626)', async () => {
    const user = userEvent.setup()
    render(<JournalControls />)
    const trigger = screen.getByRole('button', { name: /open calendar picker/i })

    await user.click(trigger)
    await screen.findByTestId('mock-calendar')
    await waitFor(() => {
      expect(pageRangeFetchCount()).toBe(1)
    })

    await user.click(trigger)
    // Unmounted, not merely hidden — "fix the refetch by hiding instead of
    // unmounting" would silently reintroduce the stale month #3340 fixed.
    await waitFor(() => {
      expect(screen.queryByTestId('mock-calendar')).not.toBeInTheDocument()
    })
    expect(screen.queryByRole('dialog', { name: /date picker/i })).not.toBeInTheDocument()

    await user.click(trigger)
    await screen.findByTestId('mock-calendar')

    expect(pageRangeFetchCount()).toBe(1)
  })

  it('does not fetch the page list when no space is active (b1)', async () => {
    // b1 — required-active: with no active space the fetch is skipped
    // rather than dispatching a Global scope (which the backend rejects).
    useSpaceStore.setState({ currentSpaceId: null })
    const user = userEvent.setup()

    render(<JournalControls />)
    // Open the dropdown — without this the assertion would be vacuous now
    // that nothing fetches the page list before it mounts.
    await user.click(screen.getByRole('button', { name: /calendar/i }))
    await screen.findByTestId('mock-calendar')

    expect(mockedInvoke).not.toHaveBeenCalledWith('list_journal_pages_in_range', expect.anything())
  })

  // The header root used to be `flex-col sm:flex-row`, which — nested inside
  // the App header's own below-sm stack — gave a phone THREE rows: mode tabs,
  // date stepper, then the search trigger alone. It is now a single row at
  // every width (measured at 360px: 44px tall, down from 96-112px, with the
  // search trigger on the same row). Assertions are on the className flags —
  // jsdom applies no media queries, so the responsive utilities are the
  // observable contract here; `e2e/mobile-overflow.spec.ts` is what proves the
  // row actually fits.
  it('journal-header root is a single row at every width', () => {
    render(<JournalControls />)

    const root = screen.getByTestId('journal-header')
    // No `flex-col` in any form — a stacked variant is the bug being pinned.
    expect(root.className).not.toMatch(/(?:^|:)flex-col/)
    expect(root.className).toContain('items-center')
    // `min-w-0` is what lets the date chip shrink instead of pushing the row
    // wider than the viewport.
    expect(root.className).toContain('min-w-0')
  })

  // The row fits at 360px only because every control except the date is a
  // fixed width (the mode tabs are a menu there, see above). Losing that
  // re-overflows the row (and fails the e2e overflow sweep).
  it('the date chip is the one item on the row that shrinks', () => {
    render(<JournalControls />)

    // The date chip is the ONE elastic item: `shrink` (the Button base is
    // `shrink-0`) + `min-w-0` + a truncating label, so a long date can never
    // push the row past the viewport.
    const chip = screen.getByRole('button', { name: /open calendar picker/i })
    const chipClasses = chip.className.split(/\s+/)
    expect(chipClasses).toContain('shrink')
    // twMerge must have dropped the Button base's own `shrink-0` (the
    // `[&_svg]:shrink-0` arbitrary variant is a different, unrelated class).
    expect(chipClasses).not.toContain('shrink-0')
    expect(chipClasses).toContain('min-w-0')
  })

  // The date readout is also the calendar trigger — the standalone calendar
  // IconButton it replaced cost another 44px on the phone row, and the date is
  // what a user taps at anyway. Its accessible name keeps BOTH the full date
  // and the picker verb, so every `/open calendar picker/i` query still
  // resolves and a SR user still hears the unabbreviated date.
  it.each([
    ['daily', ['Sun, Jun 15', 'Jun 15'], 'Sun, Jun 15, 2025'],
    ['monthly', ['Jun 2025'], 'June 2025'],
  ] as const)('in %s mode the calendar trigger shows %s and is named %s', (mode, texts, full) => {
    useJournalStore.setState({ mode, currentDate: new Date(2025, 5, 15) })
    render(<JournalControls />)

    const chip = screen.getByRole('button', { name: /open calendar picker/i })
    expect(chip).toHaveAttribute('aria-haspopup', 'dialog')
    expect(shownTexts()).toEqual(texts)
    expect(chip).toHaveAccessibleName(`${full} · Open calendar picker`)
  })

  it('a day of this month needs no month on a phone, across a new year too', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 31, 23, 59) })
    onTestFinished(() => void vi.useRealTimers())
    useJournalStore.setState({ mode: 'daily', currentDate: new Date(2026, 11, 2) })
    render(<JournalControls />)
    expect(shownTexts()).toEqual(['Wed 2', 'Wed, Dec 2', 'Dec 2'])
    act(() => {
      useJournalStore.setState({ currentDate: new Date(2027, 0, 1) })
    })
    expect(shownTexts()).toEqual(['Fri, Jan 1', 'Jan 1'])
  })

  // CSS shows one of the texts; `e2e/phone-top-bar.spec.ts` measures which.
  it.each([
    ['within a month', new Date(2025, 5, 15), 'Jun 9–15', '9–15', 'max-[360px]'],
    ['across two', new Date(2026, 8, 30), 'Sep 28–Oct 4', '9/28–10/4', 'coarse:max-[412px]'],
    ['across two years', new Date(2026, 11, 30), 'Dec 28, 2026–Jan 3, 2027', '12/28–1/3', 'max-sm'],
  ])('a week %s has a shorter text for a phone', (_, currentDate, long, short, below) => {
    useJournalStore.setState({ mode: 'weekly', currentDate })
    render(<JournalControls />)

    const [full, brief] = screen.getByTestId('date-display').children
    expect(full?.textContent?.replaceAll(/\s/g, ' ')).toBe(long)
    expect(brief).toHaveTextContent(short)
    expect(full).toHaveClass(`${below}:hidden`)
    expect(brief).toHaveClass('hidden', `${below}:inline`)
    expect(screen.getByRole('button', { name: /open calendar picker/i })).toHaveAccessibleName(
      `${formatWeekRange(currentDate)} · Open calendar picker`,
    )
  })

  it('orders the short date as its language does', async () => {
    await i18n.changeLanguage('de')
    try {
      useJournalStore.setState({ mode: 'daily', currentDate: new Date(2025, 10, 15) })
      render(<JournalControls />)
      expect(shownTexts()).toEqual(['Sa., 15. Nov.', '15. Nov.'])
    } finally {
      await i18n.changeLanguage('en')
    }
  })

  it('mutes Today, and marks it as the current date, on today’s page only', () => {
    useJournalStore.setState({ mode: 'daily', currentDate: new Date() })
    render(<JournalControls />)
    const today = screen.getByRole('button', { name: /go to today/i })
    expect(today).toHaveAttribute('aria-current', 'date')
    expect(today).toHaveClass('text-muted-foreground')

    act(() => {
      useJournalStore.setState({ currentDate: new Date(2025, 5, 15) })
    })
    expect(today).not.toHaveAttribute('aria-current')
    expect(today).not.toHaveClass('text-muted-foreground')

    // A week shows many days: Today still scrolls to one of them.
    act(() => {
      useJournalStore.setState({ mode: 'weekly', currentDate: new Date() })
    })
    expect(today).not.toHaveAttribute('aria-current')
  })

  // Today is always on the header row: an icon below md, where the word
  // would squeeze the date chip, and the word from md up. The calendar
  // dropdown no longer carries a second copy.
  it('Today stays on the header row and the dropdown has no duplicate', async () => {
    const user = userEvent.setup()
    useJournalStore.setState({ mode: 'weekly', currentDate: new Date(2025, 5, 15) })
    render(<JournalControls />)

    const today = screen.getByRole('button', { name: /go to today/i })
    expect(today.className).not.toMatch(/(?:^|\s)max-sm:hidden/)
    // The word from 640 px of a window with a mouse, by touch from 768 px; else the house.
    expect(today.querySelector('svg')).toHaveClass('sm:hidden', 'coarse:max-md:block')
    expect(within(today).getByText('Today')).toHaveClass('max-sm:hidden', 'coarse:max-md:hidden')

    await user.click(screen.getByRole('button', { name: /open calendar picker/i }))
    const dialog = await screen.findByRole('dialog', { name: /date picker/i })
    expect(within(dialog).queryByRole('button', { name: /^today$/i })).not.toBeInTheDocument()

    await user.click(today)
    // Weekly mode scrolls to today rather than switching mode.
    expect(useJournalStore.getState().scrollToDate).toBe(format(new Date(), 'yyyy-MM-dd'))
  })

  // Agenda and stream have no day to scroll to, so Today lands on today's
  // daily page.
  it.each(['agenda', 'stream'] as const)(
    'Today in %s mode switches to daily on today',
    async (mode) => {
      const user = userEvent.setup()
      useJournalStore.setState({ mode, currentDate: new Date(2025, 5, 15) })
      render(<JournalControls />)

      await user.click(screen.getByRole('button', { name: /go to today/i }))

      const state = useJournalStore.getState()
      expect(state.mode).toBe('daily')
      expect(format(state.currentDate, 'yyyy-MM-dd')).toBe(format(new Date(), 'yyyy-MM-dd'))
      expect(screen.getByRole('tab', { name: /daily view/i })).toHaveAttribute(
        'aria-selected',
        'true',
      )
    },
  )

  it('hides the prev/next nav in agenda mode', () => {
    useJournalStore.setState({
      mode: 'agenda',
      currentDate: new Date(2025, 5, 15),
      scrollToDate: null,
      scrollToPanel: null,
    })
    render(<JournalControls />)

    expect(screen.queryByRole('button', { name: /previous day/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /next day/i })).not.toBeInTheDocument()
  })

  it('has no a11y violations', async () => {
    // The active tab's aria-controls references the mode panel that JournalPage
    // renders in a separate subtree (App header vs. main). Provide a matching
    // panel stub so the cross-tree reference resolves under axe.
    const { container } = render(
      <>
        <JournalControls />
        <div role="tabpanel" id="journal-panel-daily" aria-labelledby="journal-tab-daily" />
      </>,
    )
    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  // Roving keyboard navigation across the role="tablist" mode switcher.
  // WAI-ARIA tabs with MANUAL activation (APG): arrow keys / Home / End move
  // DOM focus ONLY (no mode change → no eager view mount / IPC), and
  // Enter/Space activates the focused tab. Tabs are ordered daily, weekly,
  // monthly, stream, agenda.
  describe('roving keyboard navigation (tablist, manual activation)', () => {
    it('ArrowRight moves focus to the next tab WITHOUT switching mode', async () => {
      const user = userEvent.setup()
      render(<JournalControls />)

      const dailyTab = screen.getByRole('tab', { name: /daily view/i })
      dailyTab.focus()
      await user.keyboard('{ArrowRight}')

      // Mode unchanged — focus moved only.
      expect(useJournalStore.getState().mode).toBe('daily')
      const weeklyTab = screen.getByRole('tab', { name: /weekly view/i })
      expect(weeklyTab).toHaveFocus()
      // The tab stop stays with the selection (APG manual activation), on daily.
      expect(dailyTab).toHaveAttribute('tabindex', '0')
      expect(weeklyTab).toHaveAttribute('tabindex', '-1')
      expect(dailyTab).toHaveAttribute('aria-selected', 'true')
      expect(weeklyTab).toHaveAttribute('aria-selected', 'false')
    })

    it('Enter activates the focused (roving) tab', async () => {
      const user = userEvent.setup()
      render(<JournalControls />)

      const dailyTab = screen.getByRole('tab', { name: /daily view/i })
      dailyTab.focus()
      await user.keyboard('{ArrowRight}')
      expect(useJournalStore.getState().mode).toBe('daily')

      await user.keyboard('{Enter}')

      expect(useJournalStore.getState().mode).toBe('weekly')
      const weeklyTab = screen.getByRole('tab', { name: /weekly view/i })
      expect(weeklyTab).toHaveAttribute('aria-selected', 'true')
    })

    it('Space activates the focused (roving) tab', async () => {
      const user = userEvent.setup()
      render(<JournalControls />)

      const dailyTab = screen.getByRole('tab', { name: /daily view/i })
      dailyTab.focus()
      await user.keyboard('{ArrowRight}{ArrowRight}')
      expect(useJournalStore.getState().mode).toBe('daily')

      await user.keyboard('[Space]')

      expect(useJournalStore.getState().mode).toBe('monthly')
    })

    it('clicking a tab activates it immediately', async () => {
      const user = userEvent.setup()
      render(<JournalControls />)

      await user.click(screen.getByRole('tab', { name: /monthly view/i }))

      expect(useJournalStore.getState().mode).toBe('monthly')
    })

    it('ArrowLeft moves focus to the previous tab without switching mode', async () => {
      const user = userEvent.setup()
      useJournalStore.setState({ mode: 'monthly', currentDate: new Date(2025, 5, 15) })
      render(<JournalControls />)

      const monthlyTab = screen.getByRole('tab', { name: /monthly view/i })
      monthlyTab.focus()
      await user.keyboard('{ArrowLeft}')

      expect(useJournalStore.getState().mode).toBe('monthly')
      expect(screen.getByRole('tab', { name: /weekly view/i })).toHaveFocus()
    })

    it('ArrowLeft from the first tab wraps focus to the last', async () => {
      const user = userEvent.setup()
      render(<JournalControls />)

      const dailyTab = screen.getByRole('tab', { name: /daily view/i })
      dailyTab.focus()
      await user.keyboard('{ArrowLeft}')

      expect(useJournalStore.getState().mode).toBe('daily')
      expect(screen.getByRole('tab', { name: /agenda view/i })).toHaveFocus()
    })

    it('ArrowRight from the last tab wraps focus to the first', async () => {
      const user = userEvent.setup()
      useJournalStore.setState({ mode: 'agenda', currentDate: new Date(2025, 5, 15) })
      render(<JournalControls />)

      const agendaTab = screen.getByRole('tab', { name: /agenda view/i })
      agendaTab.focus()
      await user.keyboard('{ArrowRight}')

      expect(useJournalStore.getState().mode).toBe('agenda')
      expect(screen.getByRole('tab', { name: /daily view/i })).toHaveFocus()
    })

    it('Home moves focus to the first tab and End to the last (no mode change)', async () => {
      const user = userEvent.setup()
      useJournalStore.setState({ mode: 'weekly', currentDate: new Date(2025, 5, 15) })
      render(<JournalControls />)

      const weeklyTab = screen.getByRole('tab', { name: /weekly view/i })
      weeklyTab.focus()
      await user.keyboard('{End}')

      expect(useJournalStore.getState().mode).toBe('weekly')
      expect(screen.getByRole('tab', { name: /agenda view/i })).toHaveFocus()

      await user.keyboard('{Home}')

      expect(useJournalStore.getState().mode).toBe('weekly')
      expect(screen.getByRole('tab', { name: /daily view/i })).toHaveFocus()
    })

    it('tabs reference their panel via aria-controls', () => {
      render(<JournalControls />)
      const dailyTab = screen.getByRole('tab', { name: /daily view/i })
      expect(dailyTab).toHaveAttribute('aria-controls', 'journal-panel-daily')
      expect(dailyTab).toHaveAttribute('id', 'journal-tab-daily')
    })
  })
})
