/**
 * PhoneNavBar — where a touch phone goes from every view, and when it gives its place away. What it
 * looks like, and what it covers, is measured in `e2e/phone-nav-bar.spec.ts`.
 */

import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { BatchActionToolbar } from '@/components/common/BatchActionToolbar'
import { usePinToolbar } from '@/components/FormattingToolbar/pinned-toolbar'
import { PhoneNavBar } from '@/components/mobile/PhoneNavBar'
import { useIsTouch } from '@/hooks/useIsTouch'
import { useIsShortScreen, usePhoneLayout } from '@/hooks/usePhoneLayout'
import { formatDate } from '@/lib/date-utils'
import { setPinnedSearchScope } from '@/lib/pinned-search-scope'
import { useJournalStore } from '@/stores/journal'
import { useNavigationStore, type View } from '@/stores/navigation'
import { useSearchSheetStore } from '@/stores/useSearchSheetStore'

vi.mock('@/hooks/useIsTouch', () => ({ useIsTouch: vi.fn() }))
vi.mock('@/hooks/usePhoneLayout', () => ({ usePhoneLayout: vi.fn(), useIsShortScreen: vi.fn() }))

const NO_LIST = { current: null }

beforeEach(() => {
  vi.mocked(useIsTouch).mockReturnValue(true)
  vi.mocked(usePhoneLayout).mockReturnValue(true)
  vi.mocked(useIsShortScreen).mockReturnValue(false)
  localStorage.clear()
  useNavigationStore.setState({ currentView: 'journal' })
  useJournalStore.getState().navigateToDate(new Date(2020, 0, 15), 'daily')
  useSearchSheetStore.setState({ open: false, mode: 'in-page', query: '' })
})
afterEach(() => localStorage.clear())

/** The bar over a view whose scroller, and a list inside it, are scrolled down. */
function renderOverScrolledView() {
  const setQuickCaptureOpen = vi.fn()
  const view = render(
    <>
      <div id="main-content" data-testid="view">
        <div data-slot="scroll-area-viewport" data-testid="list" />
      </div>
      <PhoneNavBar setQuickCaptureOpen={setQuickCaptureOpen} />
    </>,
  )
  for (const id of ['view', 'list']) screen.getByTestId(id).scrollTop = 300
  const scrolled = () => ['view', 'list'].map((id) => screen.getByTestId(id).scrollTop)
  return { ...view, scrolled, setQuickCaptureOpen }
}

const bar = () => screen.getByTestId('phone-nav-bar')
const cell = (name: string) => screen.getByRole('button', { name })
const lit = () =>
  screen
    .getAllByRole('button')
    .filter((b) => b.getAttribute('aria-current') === 'page')
    .map((b) => b.textContent)

describe('PhoneNavBar', () => {
  // Android's web view multiplies `html`'s 16 px by its text size, and so every rem of text.
  it.each([
    ['as they are at the usual text size', '16px', '0.75rem'],
    ['with a text size of 1.15', '18.4px', '0.75rem'],
    ['no further than 1.15 times at 2', '32px', '0.43125rem'],
  ])('its names grow %s', (_name, root, size) => {
    document.documentElement.style.fontSize = root
    onTestFinished(() => document.documentElement.removeAttribute('style'))
    render(<PhoneNavBar setQuickCaptureOpen={vi.fn()} />)
    expect(bar().style.fontSize).toBe(size)
  })

  it('lists Journal, Agenda, Quick capture, Pages and Search', () => {
    render(<PhoneNavBar setQuickCaptureOpen={vi.fn()} />)
    expect(
      screen.getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent),
    ).toEqual(['Journal', 'Agenda', 'Quick capture', 'Pages', 'Search'])
    expect(screen.getByRole('navigation', { name: 'Main navigation' })).toBe(bar())
    expect(cell('Search')).toHaveAttribute('aria-haspopup', 'dialog')
    expect(cell('Pages')).not.toHaveAttribute('aria-haspopup')
  })

  it('shows a press from the moment the finger is down', () => {
    render(<PhoneNavBar setQuickCaptureOpen={vi.fn()} />)
    for (const name of ['Pages', 'Quick capture']) {
      expect(cell(name)).not.toHaveAttribute('data-pressed')
      for (const end of ['pointerUp', 'pointerCancel'] as const) {
        fireEvent.pointerDown(cell(name))
        expect(cell(name)).toHaveAttribute('data-pressed')
        fireEvent[end](cell(name))
        expect(cell(name)).not.toHaveAttribute('data-pressed')
      }
    }
  })

  it.each([
    ['a tablet', true, false],
    ['a narrow mouse window', false, true],
  ])('is absent on %s', (_, touch, phoneLayout) => {
    vi.mocked(useIsTouch).mockReturnValue(touch)
    vi.mocked(usePhoneLayout).mockReturnValue(phoneLayout)
    render(<PhoneNavBar setQuickCaptureOpen={vi.fn()} />)
    expect(screen.queryByTestId('phone-nav-bar')).toBeNull()
  })

  it.each<[View, string[]]>([
    ['journal', ['Journal']],
    ['pages', ['Pages']],
    ['page-editor', ['Pages']],
    ['search', ['Search']],
    ['settings', []],
    ['trash', []],
    ['tags', []],
    ['graph', []],
  ])('on %s lights %j', (currentView, expected) => {
    useNavigationStore.setState({ currentView })
    render(<PhoneNavBar setQuickCaptureOpen={vi.fn()} />)
    expect(lit()).toEqual(expected)
  })

  it('on the agenda lights Agenda, not Journal, and neither once it is left', () => {
    useJournalStore.getState().setMode('agenda')
    render(<PhoneNavBar setQuickCaptureOpen={vi.fn()} />)
    expect(lit()).toEqual(['Agenda'])
    act(() => useNavigationStore.getState().setView('trash'))
    expect(lit()).toEqual([])
  })

  it.each([
    ['Journal', 'journal', 'daily'],
    ['Agenda', 'journal', 'agenda'],
    ['Pages', 'pages', 'daily'],
  ])('%s goes there from another view', async (name, view, mode) => {
    useNavigationStore.setState({ currentView: 'trash' })
    const { scrolled } = renderOverScrolledView()
    await userEvent.setup().click(cell(name))
    expect(useNavigationStore.getState().currentView).toBe(view)
    expect(useJournalStore.getState().mode).toBe(mode)
    // It leaves the day it was on, and the scroll of the view it left.
    expect(formatDate(useJournalStore.getState().currentDate)).toBe('2020-01-15')
    expect(scrolled()).toEqual([300, 300])
  })

  it('Journal leaves the agenda for a day', async () => {
    useJournalStore.getState().setMode('agenda')
    render(<PhoneNavBar setQuickCaptureOpen={vi.fn()} />)
    await userEvent.setup().click(cell('Journal'))
    expect(useJournalStore.getState().mode).toBe('daily')
  })

  it('Journal leaves the agenda for the week it was opened from', async () => {
    useJournalStore.getState().setMode('weekly')
    useJournalStore.getState().setMode('agenda')
    render(<PhoneNavBar setQuickCaptureOpen={vi.fn()} />)
    await userEvent.setup().click(cell('Journal'))
    expect(useJournalStore.getState().mode).toBe('weekly')
  })

  it('Journal from another view comes back to the week it was on', async () => {
    useJournalStore.getState().setMode('weekly')
    useNavigationStore.setState({ currentView: 'trash' })
    render(<PhoneNavBar setQuickCaptureOpen={vi.fn()} />)
    await userEvent.setup().click(cell('Journal'))
    expect(useJournalStore.getState().mode).toBe('weekly')
  })

  it('the lit Journal scrolls to the top and goes to today', async () => {
    const { scrolled } = renderOverScrolledView()
    await userEvent.setup().click(cell('Journal'))
    expect(scrolled()).toEqual([0, 0])
    expect(formatDate(useJournalStore.getState().currentDate)).toBe(formatDate(new Date()))
  })

  it('the lit Agenda scrolls to the top and stays', async () => {
    useJournalStore.getState().setMode('agenda')
    const { scrolled } = renderOverScrolledView()
    await userEvent.setup().click(cell('Agenda'))
    expect(scrolled()).toEqual([0, 0])
    expect(useJournalStore.getState().mode).toBe('agenda')
  })

  it('the lit Pages scrolls an open page to the top first, then goes on to the list', async () => {
    useNavigationStore.setState({ currentView: 'page-editor' })
    const { scrolled } = renderOverScrolledView()
    const user = userEvent.setup()
    await user.click(cell('Pages'))
    expect(scrolled()).toEqual([0, 0])
    expect(useNavigationStore.getState().currentView).toBe('page-editor')
    await user.click(cell('Pages'))
    expect(useNavigationStore.getState().currentView).toBe('pages')
  })

  it('Search opens the search sheet on All pages, or on the scope pinned there', async () => {
    const user = userEvent.setup()
    render(<PhoneNavBar setQuickCaptureOpen={vi.fn()} />)
    await user.click(cell('Search'))
    expect(useSearchSheetStore.getState()).toMatchObject({ open: true, mode: 'all-pages' })
    expect(useNavigationStore.getState().currentView).toBe('journal')

    act(() => useSearchSheetStore.getState().close())
    setPinnedSearchScope('in-page')
    await user.click(cell('Search'))
    expect(useSearchSheetStore.getState()).toMatchObject({ open: true, mode: 'in-page' })
  })

  it('the lit Search scrolls to the top and opens no sheet', async () => {
    useNavigationStore.setState({ currentView: 'search' })
    const { scrolled } = renderOverScrolledView()
    expect(cell('Search')).not.toHaveAttribute('aria-haspopup')
    await userEvent.setup().click(cell('Search'))
    expect(scrolled()).toEqual([0, 0])
    expect(useSearchSheetStore.getState().open).toBe(false)
  })

  it('Quick capture opens the dialog', async () => {
    const { setQuickCaptureOpen } = renderOverScrolledView()
    await userEvent.setup().click(cell('Quick capture'))
    expect(setQuickCaptureOpen.mock.calls).toEqual([[true]])
  })

  it('hides while a field has focus', async () => {
    render(
      <>
        <input />
        <PhoneNavBar setQuickCaptureOpen={vi.fn()} />
      </>,
    )
    const field = screen.getByRole('textbox')
    act(() => field.focus())
    expect(bar()).toHaveClass('invisible')
    act(() => field.blur())
    await vi.waitFor(() => expect(bar()).not.toHaveClass('invisible'))
  })

  it('hides while the formatting toolbar is pinned', () => {
    function PinnedToolbar(): null {
      usePinToolbar(true)
      return null
    }
    const { rerender } = render(<PhoneNavBar setQuickCaptureOpen={vi.fn()} />)
    expect(bar()).not.toHaveClass('invisible')
    rerender(
      <>
        <PhoneNavBar setQuickCaptureOpen={vi.fn()} />
        <PinnedToolbar />
      </>,
    )
    expect(bar()).toHaveClass('invisible')
  })

  it("hides while rows are selected, for the selection's own bar", () => {
    const { rerender } = render(<PhoneNavBar setQuickCaptureOpen={vi.fn()} />)
    rerender(
      <>
        <PhoneNavBar setQuickCaptureOpen={vi.fn()} />
        <BatchActionToolbar onClear={vi.fn()} selectedCount={1} listRef={NO_LIST}>
          {null}
        </BatchActionToolbar>
      </>,
    )
    expect(bar()).toHaveClass('invisible')
    rerender(<PhoneNavBar setQuickCaptureOpen={vi.fn()} />)
    expect(bar()).not.toHaveClass('invisible')
  })

  it.each([
    ['upright it stays', false, false],
    ['on its side it slides away', true, true],
  ])('while the view scrolls down, %s', (_, short, hidden) => {
    vi.mocked(useIsShortScreen).mockReturnValue(short)
    renderOverScrolledView()
    const view = screen.getByTestId('view')
    fireEvent.touchStart(view)
    fireEvent.scroll(view)
    expect(bar().classList.contains('invisible')).toBe(hidden)
    expect(bar().classList.contains('translate-y-full')).toBe(hidden)
  })

  it('on its side keeps the labels for screen readers only', () => {
    vi.mocked(useIsShortScreen).mockReturnValue(true)
    render(<PhoneNavBar setQuickCaptureOpen={vi.fn()} />)
    expect(screen.getByText('Journal')).toHaveClass('sr-only')
    expect(cell('Journal')).toBeInTheDocument()
  })

  it.each([false, true])('has no a11y violations (on its side: %s)', async (short) => {
    vi.mocked(useIsShortScreen).mockReturnValue(short)
    const { container } = render(<PhoneNavBar setQuickCaptureOpen={vi.fn()} />)
    expect(await axe(container)).toHaveNoViolations()
  })
})
