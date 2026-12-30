/**
 * Tests for the Toaster (sonner) component.
 *
 * Validates:
 *  - displayName is set
 *  - Ref forwarding
 *  - Where the focus goes after a toast's button is pressed
 */

import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import * as React from 'react'
import { toast } from 'sonner'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { uncaughtErrors } from '@/__tests__/helpers/uncaught-errors'
import { Toaster } from '@/components/ui/sonner'

vi.mock('sonner', async (importActual) => await importActual<typeof import('sonner')>())

// Sonner replays the toasts still up to a new `Toaster`.
afterEach(() => {
  act(() => void toast.dismiss())
})

describe('Toaster', () => {
  it('has displayName', () => {
    expect(Toaster.displayName).toBe('Toaster')
  })

  it('renders without errors', () => {
    const { container } = render(<Toaster />)
    // Sonner renders a section or list element as the toaster root
    expect(container.querySelector('section, ol, ul')).not.toBeNull()
  })

  it('forwards ref', () => {
    const ref = React.createRef<HTMLElement>()
    render(<Toaster ref={ref} />)
    expect(ref.current).toBeInstanceOf(HTMLElement)
  })

  it('has no accessibility violations', async () => {
    const { container } = render(<Toaster />)
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('says when a new toast is on the page, once for each', async () => {
    const shown = vi.fn(() => screen.getAllByRole('listitem').length)
    render(<Toaster onShown={shown} />)
    act(() => void toast('First', { id: 'first' }))
    await waitFor(() => expect(shown).toHaveLastReturnedWith(1))
    act(() => void toast('First, again', { id: 'first' }))
    act(() => void toast('Second'))
    await waitFor(() => expect(shown).toHaveLastReturnedWith(2))
    expect(shown).toHaveBeenCalledTimes(2)
  })

  it('takes a click on a toast’s text', async () => {
    const errors = uncaughtErrors()
    render(<Toaster />)
    act(() => {
      toast('Saved')
    })
    await userEvent.click(await screen.findByText('Saved'))
    expect(errors).toEqual([])
  })

  it('gives the focus back when Undo is pressed, and leaves it alone when the toast has gone', async () => {
    const user = userEvent.setup()
    render(
      <>
        <button type="button">Before</button>
        <button type="button">After</button>
        <Toaster />
      </>,
    )
    const button = (name: string) => screen.getByRole('button', { name })
    button('Before').focus()
    act(() => {
      toast('Done', { action: { label: 'Undo', onClick: () => {} } })
    })
    await user.click(await screen.findByRole('button', { name: 'Undo' }))
    expect(button('Before')).toHaveFocus()

    button('After').focus()
    await waitFor(() => expect(screen.queryByText('Done')).toBeNull())
    expect(button('After')).toHaveFocus()
  })
})
