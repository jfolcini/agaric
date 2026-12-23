import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { axe } from 'vitest-axe'

import { Button } from '@/components/ui/button'
import { SectionHeading } from '@/components/ui/section-heading'

describe('SectionHeading', () => {
  it('takes its level and its look apart', () => {
    render(
      <>
        <SectionHeading level={2} size="sub">
          Notes
        </SectionHeading>
        <SectionHeading level={3} size="section">
          Tips
        </SectionHeading>
      </>,
    )
    expect(screen.getByRole('heading', { level: 2, name: 'Notes' })).toHaveClass(
      'text-sm',
      'font-semibold',
    )
    expect(screen.getByRole('heading', { level: 3, name: 'Tips' })).toHaveClass(
      'text-base',
      'font-semibold',
    )
  })

  it('names its count, zero included', () => {
    render(
      <SectionHeading level={2} size="sub" count={0}>
        Paired devices
      </SectionHeading>,
    )
    expect(screen.getByRole('heading', { name: 'Paired devices 0' })).toBeInTheDocument()
  })

  it('keeps the action beside the heading, not in its name', async () => {
    const { container } = render(
      <SectionHeading level={2} size="sub" className="mb-2" action={<Button>Sync all</Button>}>
        Paired devices
      </SectionHeading>,
    )
    const heading = screen.getByRole('heading', { name: 'Paired devices' })
    expect(heading).not.toContainElement(screen.getByRole('button', { name: 'Sync all' }))
    // The space below belongs to the row, not to the heading in it.
    expect(heading).not.toHaveClass('mb-2')
    expect(heading.parentElement).toHaveClass('mb-2')
    expect(await axe(container)).toHaveNoViolations()
  })
})
