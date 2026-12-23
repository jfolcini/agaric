/**
 * Tests for GestureCoachMark, which `useWelcomeGate` mounts once the first line
 * is written: what it says, when it opens, and that it is told once.
 */

import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { GestureCoachMark } from '@/components/mobile/GestureCoachMark'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { useBlockStore } from '@/stores/blocks'

vi.mock('@/hooks/usePhoneLayout', () => ({ usePhoneLayout: vi.fn(() => true) }))

// Asserted by value, so a renamed key is caught here.
const SEEN_KEY = 'agaric-gesture-coachmark-seen'

const queryCard = () => screen.queryByRole('dialog', { name: 'Two gestures worth knowing' })

beforeEach(() => {
  localStorage.clear()
  vi.mocked(usePhoneLayout).mockReturnValue(true)
  useBlockStore.setState({ focusedBlockId: null })
})

describe('GestureCoachMark', () => {
  it('names the two gestures, and not the capture button, which is on screen', () => {
    render(<GestureCoachMark />)

    expect(queryCard()).toBeInTheDocument()
    expect(screen.getAllByRole('listitem').map((row) => row.textContent)).toEqual([
      'Swipe a lineSwipe right to indent, short-swipe left to outdent, or swipe further left to reveal delete.',
      'Hold a lineHold a line, then drag to move it, or let go to open its menu.',
    ])
  })

  it('is a bottom sheet on a phone and a dialog on a tablet', () => {
    const phone = render(<GestureCoachMark />)
    expect(queryCard()).toHaveAttribute('data-slot', 'sheet-content')
    phone.unmount()

    vi.mocked(usePhoneLayout).mockReturnValue(false)
    render(<GestureCoachMark />)
    expect(queryCard()).toHaveAttribute('data-slot', 'dialog-content')
  })

  it('waits for the caret to leave the line, so nobody typing loses the keyboard', () => {
    useBlockStore.setState({ focusedBlockId: 'B1' })
    render(<GestureCoachMark />)
    expect(queryCard()).not.toBeInTheDocument()

    act(() => useBlockStore.setState({ focusedBlockId: null }))
    expect(queryCard()).toBeInTheDocument()
  })

  it.each([
    [
      'Got it',
      (user: ReturnType<typeof userEvent.setup>) =>
        user.click(screen.getByRole('button', { name: 'Got it' })),
    ],
    ['Escape', (user: ReturnType<typeof userEvent.setup>) => user.keyboard('{Escape}')],
  ])('is over once %s closes it, also after another line', async (_, close) => {
    render(<GestureCoachMark />)
    await close(userEvent.setup())
    await waitFor(() => expect(queryCard()).not.toBeInTheDocument())
    expect(localStorage.getItem(SEEN_KEY)).toBe('true')

    act(() => useBlockStore.setState({ focusedBlockId: 'B1' }))
    act(() => useBlockStore.setState({ focusedBlockId: null }))
    expect(queryCard()).not.toBeInTheDocument()
  })

  it('has no a11y violations', async () => {
    const { baseElement } = render(<GestureCoachMark />)
    expect(queryCard()).toBeInTheDocument()
    expect(await axe(baseElement)).toHaveNoViolations()
  })
})
