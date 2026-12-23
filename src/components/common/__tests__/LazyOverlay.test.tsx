/** LazyOverlay: when it mounts what it holds, and when that is a new one. */

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { axe } from 'vitest-axe'

import { LazyOverlay } from '@/components/common/LazyOverlay'

function Field({ open }: { open: boolean }) {
  const [text, setText] = useState('')
  return (
    <input
      aria-label="Field"
      data-open={open}
      value={text}
      onChange={(e) => setText(e.target.value)}
    />
  )
}

const overlay = (open: boolean) => (
  <LazyOverlay open={open} name="Test" nameKey="errorBoundary.section.newPage">
    <Field open={open} />
  </LazyOverlay>
)

describe('LazyOverlay', () => {
  it('mounts on the first opening and stays, with its text, while closed', async () => {
    const { container, rerender } = render(overlay(false))
    expect(screen.queryByLabelText('Field')).toBeNull()

    rerender(overlay(true))
    await userEvent.type(screen.getByLabelText('Field'), 'Milk')
    rerender(overlay(false))

    expect(screen.getByLabelText('Field')).toHaveValue('Milk')
    expect(screen.getByLabelText('Field')).toHaveAttribute('data-open', 'false')
    expect(await axe(container)).toHaveNoViolations()
  })

  it('does not leave the focus in one that closes', async () => {
    const dialog = (open: boolean) => (
      <LazyOverlay open={open} name="Test" nameKey="errorBoundary.section.newPage">
        {/* oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- the role is what the hook looks for on a Radix overlay */}
        <div role="dialog" aria-label="Test" data-state={open ? 'open' : 'closed'}>
          <Field open={open} />
        </div>
      </LazyOverlay>
    )
    const { rerender } = render(dialog(true))
    await userEvent.click(screen.getByLabelText('Field'))
    rerender(dialog(false))

    await waitFor(() => expect(document.body).toHaveFocus())
    expect(screen.getByLabelText('Field')).toBeInTheDocument()
  })

  it('opens a new one each time', async () => {
    const { rerender } = render(overlay(true))
    await userEvent.type(screen.getByLabelText('Field'), 'Milk')
    // A render while it is open is no opening.
    rerender(overlay(true))
    expect(screen.getByLabelText('Field')).toHaveValue('Milk')

    rerender(overlay(false))
    rerender(overlay(true))
    expect(screen.getByLabelText('Field')).toHaveValue('')
  })
})
