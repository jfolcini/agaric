/**
 * Tests for EmptyState component.
 *
 * Validates:
 *  - Renders with just a message
 *  - Renders with icon + message + description
 *  - Renders with action button
 *  - Compact variant applies smaller padding
 *  - Icon sits in a muted circle and the section has no border
 *  - A look's drawing takes the icon's place, where it has one
 *  - a11y compliance
 */

import { render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { axe } from 'vitest-axe'

import { EmptyState } from '@/components/common/EmptyState'

function TestIcon({ className }: { className?: string }) {
  return <svg className={className} data-testid="test-icon" aria-hidden="true" />
}

describe('EmptyState', () => {
  it('renders with just a message', () => {
    render(<EmptyState message="Nothing here yet" />)

    expect(screen.getByText('Nothing here yet')).toBeInTheDocument()
  })

  it('exposes a region landmark with the message as accessible name', () => {
    render(<EmptyState message="Nothing here yet" />)

    const region = screen.getByRole('region', { name: 'Nothing here yet' })
    expect(region).toBeInTheDocument()
    expect(region.tagName).toBe('SECTION')
    expect(region).toHaveAttribute('aria-label', 'Nothing here yet')
  })

  it('renders with icon, message, and description', () => {
    render(
      <EmptyState
        icon={TestIcon}
        message="No items found"
        description="Try adjusting your search"
      />,
    )

    expect(screen.getByText('No items found')).toBeInTheDocument()
    expect(screen.getByText('Try adjusting your search')).toBeInTheDocument()
    expect(screen.getByTestId('test-icon')).toBeInTheDocument()
  })

  it('renders with an action button', () => {
    render(<EmptyState message="Empty list" action={<button type="button">Add item</button>} />)

    expect(screen.getByText('Empty list')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add item' })).toBeInTheDocument()
  })

  // A ghost or outline button takes the text colour around it, and in the muted
  // colour of the message it looked disabled.
  it('gives the action a row of its own in the ordinary text colour', () => {
    render(<EmptyState message="Empty list" action={<button type="button">Add item</button>} />)

    const row = screen.getByRole('button', { name: 'Add item' }).parentElement
    expect(row).toHaveAttribute('data-slot', 'empty-state-action')
    expect(row).toHaveClass('mt-3', 'text-foreground')
  })

  it.each([undefined, false])('has no action row for %s', (action) => {
    const { container } = render(<EmptyState message="Empty list" action={action} />)

    expect(container.querySelector('[data-slot="empty-state-action"]')).toBeNull()
  })

  it('renders the message as an h2 heading by default', () => {
    render(<EmptyState message="Nothing here yet" />)

    const heading = screen.getByRole('heading', { name: 'Nothing here yet', level: 2 })
    expect(heading).toBeInTheDocument()
    expect(heading.tagName).toBe('H2')
  })

  it('renders the message at a configurable heading level', () => {
    render(<EmptyState message="Nothing here yet" headingLevel="h3" />)

    const heading = screen.getByRole('heading', { name: 'Nothing here yet', level: 3 })
    expect(heading).toBeInTheDocument()
    expect(heading.tagName).toBe('H3')
    // The default h2 must not be emitted when a level is provided.
    expect(screen.queryByRole('heading', { level: 2 })).not.toBeInTheDocument()
  })

  it('renders the message as a non-heading element when headingLevel is "p"', () => {
    render(<EmptyState message="Nothing here yet" headingLevel="p" />)

    expect(screen.getByText('Nothing here yet').tagName).toBe('P')
    // No heading should be emitted so the surrounding outline stays coherent.
    expect(screen.queryByRole('heading')).not.toBeInTheDocument()
  })

  it('applies compact styling with smaller padding', () => {
    const { container } = render(<EmptyState message="Compact state" compact />)
    const wrapper = container.firstElementChild as HTMLElement

    expect(wrapper.className).toContain('p-6')
    expect(wrapper.className).not.toContain('p-8')
  })

  it('applies default padding when not compact', () => {
    const { container } = render(<EmptyState message="Default state" />)
    const wrapper = container.firstElementChild as HTMLElement

    expect(wrapper.className).toContain('p-8')
    expect(wrapper.className).not.toContain('p-6')
  })

  it('renders a 24 px icon in a 48 px muted circle and the section has no border', () => {
    const { container } = render(<EmptyState icon={TestIcon} message="No items found" />)
    const section = container.firstElementChild as HTMLElement
    const circle = screen.getByTestId('test-icon').parentElement as HTMLElement

    expect(circle).toHaveClass('size-12', '[&>svg]:size-6', 'rounded-full', 'bg-muted')
    expect(circle.parentElement).toBe(section)
    // `toHaveClass` matches whole tokens, so each border utility is named.
    expect(section).not.toHaveClass('border')
    expect(section).not.toHaveClass('border-dashed')
  })

  it('renders a 20 px icon in a 40 px circle when compact', () => {
    render(<EmptyState icon={TestIcon} message="No items found" compact />)
    const circle = screen.getByTestId('test-icon').parentElement as HTMLElement

    expect(circle).toHaveClass('size-10', '[&>svg]:size-5', 'rounded-full', 'bg-muted')
  })

  it('does not render icon when not provided', () => {
    render(<EmptyState message="No icon" />)

    expect(screen.queryByTestId('test-icon')).not.toBeInTheDocument()
  })

  it('does not render description when not provided', () => {
    render(<EmptyState message="No description" />)

    // Only the message paragraph should be present
    expect(screen.getByText('No description')).toBeInTheDocument()
    expect(screen.queryByText('Try adjusting')).not.toBeInTheDocument()
  })

  it('has no a11y violations', async () => {
    const { container } = render(
      <EmptyState
        icon={TestIcon}
        message="No items found"
        description="Adjust your search criteria"
        action={<button type="button">Reset filters</button>}
      />,
    )

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  it('has no a11y violations in compact mode', async () => {
    const { container } = render(<EmptyState message="Select an item to see details" compact />)

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  it('has no a11y violations with a non-heading message element', async () => {
    const { container } = render(
      <EmptyState message="No linked references" description="Nothing yet" headingLevel="p" />,
    )

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  describe('picture (#7594)', () => {
    afterEach(() => localStorage.clear())

    it('is the drawing the look has for the screen, in place of the icon', async () => {
      localStorage.setItem('agaric:look', 'spore')
      const drawings = (['trash', 'agenda', 'pages'] as const).map((picture) => {
        const { container, unmount } = render(
          <EmptyState icon={TestIcon} picture={picture} message="Nothing here yet" />,
        )
        expect(screen.queryByTestId('test-icon')).not.toBeInTheDocument()
        expect(container.querySelector('.rounded-full')).toBeNull()
        const drawing = container.querySelector(`[data-empty-picture="${picture}"] > svg`)
        expect(drawing).toHaveAttribute('aria-hidden', 'true')
        unmount()
        return drawing?.outerHTML
      })
      expect(new Set(drawings).size).toBe(3)

      const { container } = render(<EmptyState picture="trash" message="Nothing here yet" />)
      await waitFor(async () => {
        expect(await axe(container)).toHaveNoViolations()
      })
    })

    it('is the icon in Plain, and in a theme that has no look', () => {
      localStorage.setItem('agaric:look', 'plain')
      const circle = () => screen.getByTestId('test-icon').parentElement
      const { unmount } = render(
        <EmptyState icon={TestIcon} picture="trash" message="Nothing here yet" />,
      )
      expect(circle()).toHaveClass('size-12', 'bg-muted')
      unmount()
      localStorage.setItem('agaric:look', 'spore')
      localStorage.setItem('theme-preference', 'dracula')
      render(<EmptyState icon={TestIcon} picture="trash" message="Nothing here yet" compact />)
      expect(circle()).toHaveClass('size-10', 'bg-muted')
    })
  })
})
