import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { RepeatCancelDialog } from '@/components/dialogs/RepeatCancelDialog'
import { useIsMobile } from '@/hooks/useIsMobile'
import { askRepeatCancel, type RepeatCancel } from '@/lib/repeat-cancel'

vi.mock('@/hooks/useIsMobile', () => ({ useIsMobile: vi.fn(() => false) }))

async function ask(): Promise<Promise<RepeatCancel | null>[]> {
  render(<RepeatCancelDialog />)
  let answer: Promise<RepeatCancel | null> = Promise.resolve(null)
  act(() => {
    answer = askRepeatCancel()
  })
  await screen.findByTestId('repeat-cancel-dialog')
  // Boxed: an async function would await the answer itself.
  return [answer]
}

describe.each([
  ['desktop', false],
  ['phone', true],
])('RepeatCancelDialog on %s', (_name, isMobile) => {
  beforeEach(() => {
    vi.mocked(useIsMobile).mockReturnValue(isMobile)
  })

  it('shows nothing until a question is asked', () => {
    render(<RepeatCancelDialog />)
    expect(screen.queryByTestId('repeat-cancel-dialog')).not.toBeInTheDocument()
  })

  it.each([
    ['Skip this occurrence', 'skip_occurrence'],
    ['End the series', 'end_series'],
    ['Keep the task', null],
  ])('answers %s with %s and closes', async (button, expected) => {
    const [answer] = await ask()

    await userEvent.click(screen.getByRole('button', { name: button }))

    expect(await answer).toBe(expected)
    await waitFor(() =>
      expect(screen.queryByTestId('repeat-cancel-dialog')).not.toBeInTheDocument(),
    )
  })

  it('answers Escape as a dismissal', async () => {
    const [answer] = await ask()

    await userEvent.keyboard('{Escape}')

    expect(await answer).toBeNull()
  })

  it('takes no answer from the keys of someone still typing', async () => {
    const answered = vi.fn()
    const [answer] = await ask()
    void answer?.then(answered)

    await userEvent.keyboard(' {Enter}')

    expect(screen.getByTestId('repeat-cancel-dialog')).toBeInTheDocument()
    expect(answered).not.toHaveBeenCalled()
    await userEvent.keyboard('{Escape}')
    expect(await answer).toBeNull()
  })

  it('does not end the edit of the block it asks about', async () => {
    const [answer] = await ask()
    expect(screen.getByTestId('repeat-cancel-dialog')).toHaveAttribute('data-editor-portal', '')
    await userEvent.keyboard('{Escape}')
    expect(await answer).toBeNull()
  })

  it('has no a11y violations', async () => {
    const [answer] = await ask()
    expect(await axe(document.body, { rules: { region: { enabled: false } } })).toHaveNoViolations()
    await userEvent.keyboard('{Escape}')
    expect(await answer).toBeNull()
  })
})
