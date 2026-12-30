/**
 * The journal calendar's dismiss paths (WCAG 2.4.3), driven through its
 * opener `JournalControls`, which owns the `Popover`: Escape and a date select
 * return focus to the trigger, and an outside click closes it without
 * swallowing the click. On a phone the same picker is a bottom sheet.
 */

import { invoke } from '@tauri-apps/api/core'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { format } from 'date-fns'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { emptyPage } from '@/__tests__/fixtures'
import { stubInvoke } from '@/__tests__/helpers/invoke'
import { JournalControls } from '@/components/journal/JournalControls'
import { __resetCalendarPageDatesForTests } from '@/hooks/useCalendarPageDates'
import { useIsMobile } from '@/hooks/useIsMobile'
import { logger } from '@/lib/logger'
import { useJournalStore } from '@/stores/journal'
import { useSpaceStore } from '@/stores/space'

// A minimal Calendar with one day button, for the date-select dismiss path.
vi.mock('@/components/ui/calendar', () => ({
  Calendar: ({ onSelect }: { onSelect?: (day: Date) => void }) => (
    <div data-testid="mock-calendar">
      <button type="button" onClick={() => onSelect?.(new Date(2025, 5, 20))}>
        pick-day
      </button>
    </div>
  ),
}))

vi.mock('@/hooks/useIsMobile', () => ({ useIsMobile: vi.fn(() => false) }))

const mockedInvoke = vi.mocked(invoke)

const trigger = () => screen.getByRole('button', { name: /open calendar picker/i })

async function openCalendar(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  await user.click(trigger())
  // The dropdown is lazy: it mounts once its chunk resolves.
  return screen.findByRole('dialog', { name: /date picker/i })
}

const shownDate = () => format(useJournalStore.getState().currentDate, 'yyyy-MM-dd')

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(useIsMobile).mockReturnValue(false)
  __resetCalendarPageDatesForTests()
  // The agenda-count IPC carries the active space.
  // Before the date: a switch of space brings that space's own.
  useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
  useJournalStore.setState({
    mode: 'daily',
    currentDate: new Date(2025, 5, 15),
    scrollToDate: null,
    scrollToPanel: null,
  })
  // The two reads the dropdown fires for the displayed month: per-date agenda
  // counts by source, and the journal pages to highlight.
  stubInvoke(mockedInvoke, {
    count_agenda_batch_by_source: () => ({}),
    list_journal_pages_in_range: () => [],
    query_by_property: () => emptyPage,
    list_template_page_ids_in_space: () => [],
  })
})

describe('JournalCalendarDropdown dismissal (#1101)', () => {
  it('returns focus to the trigger when closed via Escape', async () => {
    const user = userEvent.setup()
    render(<JournalControls />)
    await openCalendar(user)

    await user.keyboard('{Escape}')

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
    expect(trigger()).toHaveFocus()
  })

  it('returns focus to the trigger when closed via a date select', async () => {
    const user = userEvent.setup()
    render(<JournalControls />)
    await openCalendar(user)

    await user.click(screen.getByRole('button', { name: 'pick-day' }))

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
    expect(shownDate()).toBe('2025-06-20')
    expect(trigger()).toHaveFocus()
  })

  it('closes on a click outside and lets that click through', async () => {
    const user = userEvent.setup()
    render(<JournalControls />)
    await openCalendar(user)

    await user.click(screen.getByRole('button', { name: /previous day/i }))

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
    expect(shownDate()).toBe('2025-06-14')
  })

  it('has no a11y violations while open', async () => {
    const user = userEvent.setup()
    render(<JournalControls />)
    const dialog = await openCalendar(user)
    await waitFor(() => expect(dialog).toHaveAttribute('aria-busy', 'false'))

    expect(await axe(dialog)).toHaveNoViolations()
  })
})

describe('JournalCalendarDropdown IPC error path (#1270)', () => {
  it('logs a warning and keeps rendering when the agenda-count fetch rejects', async () => {
    const user = userEvent.setup()
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    stubInvoke(mockedInvoke, {
      count_agenda_batch_by_source: () => Promise.reject(new Error('agenda fetch failed')),
      list_journal_pages_in_range: () => [],
      query_by_property: () => emptyPage,
      list_template_page_ids_in_space: () => [],
    })

    render(<JournalControls />)
    // The dropdown still opens — the rejection is caught, not propagated.
    await openCalendar(user)
    await waitFor(() => {
      expect(warnSpy).toHaveBeenCalledWith(
        'JournalCalendarDropdown',
        'Failed to load agenda counts for calendar',
        undefined,
        expect.any(Error),
      )
    })

    warnSpy.mockRestore()
  })
})

// The anchored panel is wider than a 360 px phone, so a phone gets the
// same picker as a bottom sheet.
describe('JournalCalendarDropdown on a phone (#5925)', () => {
  beforeEach(() => {
    vi.mocked(useIsMobile).mockReturnValue(true)
  })

  it('opens as a bottom sheet titled Date picker', async () => {
    const user = userEvent.setup()
    render(<JournalControls />)

    const sheet = await openCalendar(user)
    expect(sheet).toHaveAttribute('data-slot', 'sheet-content')
    expect(sheet).toContainElement(screen.getByTestId('mock-calendar'))
    expect(sheet).toContainElement(screen.getByTestId('calendar-legend'))
  })

  it('selects a date and closes, returning focus to the trigger', async () => {
    const user = userEvent.setup()
    render(<JournalControls />)
    await openCalendar(user)

    await user.click(screen.getByRole('button', { name: 'pick-day' }))

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
    expect(shownDate()).toBe('2025-06-20')
    expect(trigger()).toHaveFocus()
  })

  it("closes from the sheet's close button", async () => {
    const user = userEvent.setup()
    render(<JournalControls />)
    await openCalendar(user)

    await user.click(screen.getByRole('button', { name: 'Close' }))

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
  })

  it('has no a11y violations while open', async () => {
    const user = userEvent.setup()
    render(<JournalControls />)

    const sheet = await openCalendar(user)
    await waitFor(() => expect(sheet).toHaveAttribute('aria-busy', 'false'))

    expect(await axe(sheet)).toHaveNoViolations()
  })
})
