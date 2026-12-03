/**
 * Slider: the thumb carries the name and the spoken value, the keyboard moves
 * it, and it has no a11y violations. Its touch target is checked in
 * `e2e/attachments.spec.ts`.
 */

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { Slider } from '@/components/ui/slider'

describe('Slider', () => {
  it('names its thumb and reads out its value', () => {
    render(<Slider aria-label="Seek" aria-valuetext="0:33 of 1:15" value={[33]} max={75} />)

    const thumb = screen.getByRole('slider', { name: 'Seek' })
    expect(thumb).toHaveAttribute('aria-valuenow', '33')
    expect(thumb).toHaveAttribute('aria-valuemax', '75')
    expect(thumb).toHaveAttribute('aria-valuetext', '0:33 of 1:15')
  })

  it('moves by a step on an arrow key, and to the end on End', async () => {
    const user = userEvent.setup()
    const onValueChange = vi.fn()
    render(<Slider aria-label="Seek" value={[10]} max={75} onValueChange={onValueChange} />)

    screen.getByRole('slider').focus()
    await user.keyboard('{ArrowRight}')
    expect(onValueChange).toHaveBeenLastCalledWith([11])
    await user.keyboard('{End}')
    expect(onValueChange).toHaveBeenLastCalledWith([75])
  })

  it('does not move while disabled', async () => {
    const user = userEvent.setup()
    const onValueChange = vi.fn()
    render(
      <Slider aria-label="Seek" value={[10]} max={75} disabled onValueChange={onValueChange} />,
    )

    screen.getByRole('slider').focus()
    await user.keyboard('{ArrowRight}')
    expect(onValueChange).not.toHaveBeenCalled()
  })

  it('has no a11y violations', async () => {
    const { container } = render(<Slider aria-label="Seek" value={[5]} max={10} />)
    expect(await axe(container)).toHaveNoViolations()
  })
})
