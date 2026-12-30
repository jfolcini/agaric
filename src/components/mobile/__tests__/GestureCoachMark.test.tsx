/**
 * Tests for GestureCoachMark, which `useWelcomeGate` mounts once the first line
 * is written: what it says, when it opens, and that it is told once.
 */

import { act, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { GestureCoachMark } from '@/components/mobile/GestureCoachMark'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { useBlockStore } from '@/stores/blocks'
import { useSearchSheetStore } from '@/stores/useSearchSheetStore'

vi.mock('@/hooks/usePhoneLayout', () => ({ usePhoneLayout: vi.fn(() => true) }))

// Asserted by value, so a renamed key is caught here.
const SEEN_KEY = 'agaric-gesture-coachmark-seen'

const queryCard = () => screen.queryByRole('dialog', { name: 'Two gestures worth knowing' })

/** Give the sheet the time to come. */
const wait = (): void =>
  act(() => {
    vi.advanceTimersByTime(5000)
  })

const renderCard = (behind?: ReactNode) => {
  const view = render(
    <>
      {behind}
      <GestureCoachMark />
    </>,
  )
  wait()
  return view
}

afterEach(() => vi.useRealTimers())

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  vi.mocked(usePhoneLayout).mockReturnValue(true)
  useBlockStore.setState({ focusedBlockId: null })
})

describe('GestureCoachMark', () => {
  it('names the two gestures, and not the capture button, which is on screen', () => {
    renderCard()

    expect(queryCard()).toBeInTheDocument()
    expect(screen.getAllByRole('listitem').map((row) => row.textContent)).toEqual([
      'Swipe a lineSwipe right to indent, short-swipe left to outdent, or swipe further left to reveal delete.',
      'Hold a lineHold a line, then drag to move it, or let go to open its menu.',
    ])
  })

  it('is a bottom sheet on a phone and a dialog on a tablet', () => {
    const phone = renderCard()
    expect(queryCard()).toHaveAttribute('data-slot', 'sheet-content')
    phone.unmount()

    vi.mocked(usePhoneLayout).mockReturnValue(false)
    renderCard()
    expect(queryCard()).toHaveAttribute('data-slot', 'dialog-content')
  })

  it('waits for the caret to leave the line, so nobody typing loses the keyboard', () => {
    useBlockStore.setState({ focusedBlockId: 'B1' })
    renderCard()
    expect(queryCard()).not.toBeInTheDocument()

    act(() => useBlockStore.setState({ focusedBlockId: null }))
    wait()
    expect(queryCard()).toBeInTheDocument()
  })

  it.each([
    ['a dialog', <div key="d" role="alertdialog" aria-label="Search" />],
    ['a menu', <div key="m" role="menu" />],
    ['a line held', <div key="l" className="sortable-block-overlay" />],
  ])('waits while there is %s', (_, overlay) => {
    const { rerender } = renderCard(overlay)
    expect(queryCard()).not.toBeInTheDocument()

    rerender(
      <>
        {null}
        <GestureCoachMark />
      </>,
    )
    wait()
    expect(queryCard()).toBeInTheDocument()
  })

  it('does not come between a menu and what the menu opens', () => {
    const { rerender } = renderCard(<div role="menu" />)
    const show = (behind: ReactNode) =>
      rerender(
        <>
          {behind}
          <GestureCoachMark />
        </>,
      )

    show(null)
    // Half a second: one look falls in it, whenever the menu closed.
    act(() => {
      vi.advanceTimersByTime(500)
    })
    show(<div role="alertdialog" aria-label="Delete page?" />)
    wait()

    expect(queryCard()).not.toBeInTheDocument()
  })

  it('waits for the search from the moment it is asked for, before its sheet is there', () => {
    act(() => useSearchSheetStore.getState().open$('in-page'))
    renderCard()
    expect(queryCard()).not.toBeInTheDocument()

    act(() => useSearchSheetStore.getState().close())
    wait()
    expect(queryCard()).toBeInTheDocument()
  })

  it('waits while a field has the focus', () => {
    render(<input aria-label="Filter" />)
    const field = screen.getByLabelText('Filter')
    act(() => field.focus())
    renderCard()
    expect(queryCard()).not.toBeInTheDocument()

    act(() => field.blur())
    wait()
    expect(queryCard()).toBeInTheDocument()
  })

  it.each([
    ['Got it', () => fireEvent.click(screen.getByRole('button', { name: 'Got it' }))],
    ['Escape', () => fireEvent.keyDown(document.body, { key: 'Escape' })],
  ])('is over once %s closes it, also after another line', (_, close) => {
    renderCard()
    close()
    wait()
    expect(queryCard()).not.toBeInTheDocument()
    expect(localStorage.getItem(SEEN_KEY)).toBe('true')

    act(() => useBlockStore.setState({ focusedBlockId: 'B1' }))
    act(() => useBlockStore.setState({ focusedBlockId: null }))
    wait()
    expect(queryCard()).not.toBeInTheDocument()
  })

  it('has no a11y violations', async () => {
    const { baseElement } = renderCard()
    expect(queryCard()).toBeInTheDocument()
    vi.useRealTimers()
    expect(await axe(baseElement)).toHaveNoViolations()
  })
})
