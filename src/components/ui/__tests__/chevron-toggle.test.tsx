/**
 * Tests for the ChevronToggle component.
 *
 * Validates:
 *  - Renders ChevronRight icon when collapsed
 *  - Applies rotate-90 when expanded
 *  - Swaps the collapsed glyph for a solid caret under `solidWhenCollapsed`
 *  - Renders Spinner when loading=true
 *  - Supports sm and md size variants
 *  - Has no a11y violations
 */

import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { axe } from 'vitest-axe'

import { ChevronToggle } from '@/components/ui/chevron-toggle'

describe('ChevronToggle', () => {
  it('renders ChevronRight icon when collapsed', () => {
    const { container } = render(<ChevronToggle isExpanded={false} />)

    const svg = container.querySelector('svg')
    expect(svg).toBeInTheDocument()
    // ChevronRight renders a <polyline> or <path> — just verify it's an SVG
    expect(svg?.tagName).toBe('svg')
    // Should NOT have rotate-90
    expect(svg?.getAttribute('class') ?? '').not.toContain('rotate-90')
  })

  it('applies rotate-90 when expanded', () => {
    const { container } = render(<ChevronToggle isExpanded />)

    const svg = container.querySelector('svg')
    expect(svg).toBeInTheDocument()
    const classes = svg?.getAttribute('class') ?? ''
    expect(classes).toContain('rotate-90')
  })

  it('renders Loader2 spinner when loading is true', () => {
    const { container } = render(<ChevronToggle isExpanded={false} loading />)

    const svg = container.querySelector('svg')
    expect(svg).toBeInTheDocument()
    const classes = svg?.getAttribute('class') ?? ''
    expect(classes).toContain('animate-spin')
    // Should NOT have rotate-90 since it's a spinner
    expect(classes).not.toContain('rotate-90')
  })

  it('renders spinner instead of chevron when loading, even if expanded', () => {
    const { container } = render(<ChevronToggle isExpanded loading />)

    const svg = container.querySelector('svg')
    const classes = svg?.getAttribute('class') ?? ''
    expect(classes).toContain('animate-spin')
    expect(classes).not.toContain('rotate-90')
  })

  it('supports sm size variant (default)', () => {
    const { container } = render(<ChevronToggle isExpanded={false} size="sm" />)

    const svg = container.querySelector('svg')
    const classes = svg?.getAttribute('class') ?? ''
    expect(classes).toContain('h-3')
    expect(classes).toContain('w-3')
  })

  it('supports md size variant', () => {
    const { container } = render(<ChevronToggle isExpanded={false} size="md" />)

    const svg = container.querySelector('svg')
    const classes = svg?.getAttribute('class') ?? ''
    expect(classes).toContain('h-3.5')
    expect(classes).toContain('w-3.5')
  })

  it('defaults to sm size when no size prop provided', () => {
    const { container } = render(<ChevronToggle isExpanded={false} />)

    const svg = container.querySelector('svg')
    const classes = svg?.getAttribute('class') ?? ''
    expect(classes).toContain('h-3')
    expect(classes).toContain('w-3')
  })

  it('merges custom className', () => {
    const { container } = render(<ChevronToggle isExpanded={false} className="my-custom" />)

    const svg = container.querySelector('svg')
    const classes = svg?.getAttribute('class') ?? ''
    expect(classes).toContain('my-custom')
  })

  // -- solidWhenCollapsed (#216 C4) -------------------------------------------

  it('renders a solid (filled) caret when collapsed and solidWhenCollapsed is set', () => {
    const { container } = render(<ChevronToggle isExpanded={false} solidWhenCollapsed />)

    const svg = container.querySelector('svg') as SVGElement
    expect(svg).toHaveAttribute('data-solid', 'true')
    const classes = svg.getAttribute('class') ?? ''
    expect(classes).toContain('fill-current')
    // The solid state is a SHAPE cue, never a rotation.
    expect(classes).not.toContain('rotate-90')
  })

  it('keeps the outline chevron when expanded, even with solidWhenCollapsed', () => {
    const { container } = render(<ChevronToggle isExpanded solidWhenCollapsed />)

    const svg = container.querySelector('svg') as SVGElement
    expect(svg).not.toHaveAttribute('data-solid')
    const classes = svg.getAttribute('class') ?? ''
    expect(classes).not.toContain('fill-current')
    expect(classes).toContain('rotate-90')
  })

  it('leaves the collapsed glyph unfilled when solidWhenCollapsed is absent', () => {
    const { container } = render(<ChevronToggle isExpanded={false} />)

    const svg = container.querySelector('svg') as SVGElement
    expect(svg).not.toHaveAttribute('data-solid')
    expect(svg.getAttribute('class') ?? '').not.toContain('fill-current')
  })

  it('the spinner wins over solidWhenCollapsed while loading', () => {
    const { container } = render(<ChevronToggle isExpanded={false} loading solidWhenCollapsed />)

    const svg = container.querySelector('svg') as SVGElement
    expect(svg).not.toHaveAttribute('data-solid')
    expect(svg.getAttribute('class') ?? '').toContain('animate-spin')
  })

  it('marks the glyph shown after a toggle to turn into place, and not the first one', () => {
    const { container, rerender } = render(<ChevronToggle isExpanded={false} solidWhenCollapsed />)
    const glyph = () => container.querySelector('svg') as SVGElement
    expect(glyph()).not.toHaveAttribute('data-turned')

    rerender(<ChevronToggle isExpanded solidWhenCollapsed />)
    expect(glyph()).not.toHaveAttribute('data-solid')
    expect(glyph()).toHaveAttribute('data-turned', 'true')

    rerender(<ChevronToggle isExpanded={false} solidWhenCollapsed />)
    expect(glyph()).toHaveAttribute('data-solid', 'true')
    expect(glyph()).toHaveAttribute('data-turned', 'true')
  })

  it('leaves the turn to the transition where one glyph only rotates', () => {
    const { container, rerender } = render(<ChevronToggle isExpanded={false} />)
    rerender(<ChevronToggle isExpanded />)
    expect(container.querySelector('svg')).not.toHaveAttribute('data-turned')
  })

  it('has no a11y violations with the solid collapsed caret', async () => {
    const { container } = render(
      <button type="button" aria-label="Toggle">
        <ChevronToggle isExpanded={false} solidWhenCollapsed />
      </button>,
    )
    expect(await axe(container)).toHaveNoViolations()
  })

  // -- Prop forwarding (#1091) ------------------------------------------------

  it('forwards data-testid and aria-* onto the chevron icon', () => {
    const { container } = render(
      <ChevronToggle isExpanded={false} data-testid="row-chevron" aria-hidden="true" />,
    )

    const svg = container.querySelector('svg') as SVGElement
    expect(svg).toHaveAttribute('data-testid', 'row-chevron')
    expect(svg).toHaveAttribute('aria-hidden', 'true')
    // Managed defaults still present.
    expect(svg).toHaveAttribute('data-slot', 'chevron-toggle')
  })

  it('forwards data-testid and aria-* onto the spinner when loading', () => {
    const { container } = render(
      <ChevronToggle isExpanded={false} loading data-testid="row-chevron" aria-hidden="true" />,
    )

    const svg = container.querySelector('svg') as SVGElement
    expect(svg).toHaveAttribute('data-testid', 'row-chevron')
    expect(svg).toHaveAttribute('aria-hidden', 'true')
    expect(svg.getAttribute('class') ?? '').toContain('animate-spin')
  })

  it('has no a11y violations when collapsed', async () => {
    const { container } = render(
      <button type="button" aria-label="Toggle">
        <ChevronToggle isExpanded={false} />
      </button>,
    )
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('has no a11y violations when expanded', async () => {
    const { container } = render(
      <button type="button" aria-label="Toggle">
        <ChevronToggle isExpanded />
      </button>,
    )
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('has no a11y violations when loading', async () => {
    const { container } = render(
      <button type="button" aria-label="Toggle">
        <ChevronToggle isExpanded={false} loading />
      </button>,
    )
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })
})
