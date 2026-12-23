/** LazyOverlay: when it mounts what it holds, and when that is a new one. */

import { render, screen } from '@testing-library/react'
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
