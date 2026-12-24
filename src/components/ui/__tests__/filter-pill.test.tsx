/**
 * Tests for the FilterPill UI primitive.
 *
 * Validates:
 *  - Renders with label + group role
 *  - Calls `onRemove` when the remove button is clicked
 *  - Keyboard: Delete and Backspace on the remove button trigger `onRemove`
 *  - Remove button has an accessible `aria-label` (icon-only button)
 *  - Touch sizing: the remove button keeps the pill's size, its 44 px target
 *    an invisible hit area (`touch-hit-area`)
 *  - a11y: `axe(container)` clean
 */

import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Fragment, useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { FilterPill } from '@/components/ui/filter-pill'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'

const defaultProps = {
  label: 'status = TODO',
  onRemove: vi.fn(),
  removeAriaLabel: 'Remove filter status = TODO',
}

describe('FilterPill', () => {
  // -- Rendering --------------------------------------------------------------

  it('renders the label and a group with default aria-label', () => {
    render(<FilterPill {...defaultProps} />)

    expect(screen.getByText('status = TODO')).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'status = TODO' })).toBeInTheDocument()
  })

  // A filter pill is a control: control radius, never a pill shape, and its
  // remove button stays concentric inside it.
  it('takes the control radius and a concentric remove button, never rounded-full', () => {
    render(<FilterPill {...defaultProps} />)

    const pill = screen.getByRole('group', { name: 'status = TODO' })
    const remove = screen.getByRole('button', { name: 'Remove filter status = TODO' })
    expect(pill).toHaveClass('rounded-md')
    expect(pill).not.toHaveClass('rounded-full')
    expect(remove).toHaveClass('rounded-sm')
    expect(remove).not.toHaveClass('rounded-full')
  })

  it('keeps a tag’s own corner', () => {
    render(<FilterPill {...defaultProps} tone="tag" />)

    const pill = screen.getByRole('group', { name: 'status = TODO' })
    expect(pill).toHaveClass('rounded-sm')
    expect(pill).not.toHaveClass('rounded-md')
  })

  it('uses groupAriaLabel when provided (overrides label)', () => {
    render(<FilterPill {...defaultProps} groupAriaLabel="Filter: status = TODO" />)

    expect(screen.getByRole('group', { name: 'Filter: status = TODO' })).toBeInTheDocument()
  })

  // -- Remove button accessibility --------------------------------------------

  it('renders the remove button with a non-empty aria-label (icon-only)', () => {
    render(<FilterPill {...defaultProps} />)

    const removeBtn = screen.getByRole('button', { name: 'Remove filter status = TODO' })
    // The button only contains an icon — its accessible name comes from aria-label.
    expect(removeBtn).toHaveAttribute('aria-label', 'Remove filter status = TODO')
    expect(removeBtn.textContent?.trim()).toBe('')
  })

  // -- Click + keyboard handling ----------------------------------------------

  it('calls onRemove when the remove button is clicked', async () => {
    const user = userEvent.setup()
    const onRemove = vi.fn()
    render(<FilterPill {...defaultProps} onRemove={onRemove} />)

    await user.click(screen.getByRole('button', { name: 'Remove filter status = TODO' }))

    expect(onRemove).toHaveBeenCalledTimes(1)
  })

  it('calls onRemove on Delete key on the remove button', async () => {
    const user = userEvent.setup()
    const onRemove = vi.fn()
    render(<FilterPill {...defaultProps} onRemove={onRemove} />)

    const removeBtn = screen.getByRole('button', { name: 'Remove filter status = TODO' })
    removeBtn.focus()
    await user.keyboard('{Delete}')

    expect(onRemove).toHaveBeenCalledTimes(1)
  })

  it('calls onRemove on Backspace key on the remove button', async () => {
    const user = userEvent.setup()
    const onRemove = vi.fn()
    render(<FilterPill {...defaultProps} onRemove={onRemove} />)

    const removeBtn = screen.getByRole('button', { name: 'Remove filter status = TODO' })
    removeBtn.focus()
    await user.keyboard('{Backspace}')

    expect(onRemove).toHaveBeenCalledTimes(1)
  })

  it('does NOT call onRemove on unrelated keys (e.g. ArrowLeft)', async () => {
    const user = userEvent.setup()
    const onRemove = vi.fn()
    render(<FilterPill {...defaultProps} onRemove={onRemove} />)

    const removeBtn = screen.getByRole('button', { name: 'Remove filter status = TODO' })
    removeBtn.focus()
    await user.keyboard('{ArrowLeft}')

    expect(onRemove).not.toHaveBeenCalled()
  })

  // -- Long-value truncation ----------------------------------------------

  it('caps the pill width and truncates a long label', () => {
    const longLabel = `path: ${'Projects/Sub'.repeat(20)}`
    const { container } = render(<FilterPill {...defaultProps} label={longLabel} />)

    // The badge wrapper is width-capped and can shrink inside a flex-wrap row.
    const badge = container.querySelector('[data-slot="filter-pill"]') as HTMLElement
    expect(badge.className).toContain('max-w-[min(16rem,100%)]')
    expect(badge.className).toContain('min-w-0')

    // The label text lives in a truncating span (not raw badge text), so the
    // long value clips with an ellipsis instead of stretching the pill.
    const labelSpan = screen.getByText(longLabel)
    expect(labelSpan.tagName).toBe('SPAN')
    expect(labelSpan.className).toContain('truncate')
  })

  it('the label is a TruncatedText carrying the full value', () => {
    const longLabel = `tag: ${'verylongtag'.repeat(8)}`
    render(<FilterPill {...defaultProps} label={longLabel} />)

    expect(screen.getByText(longLabel)).toHaveAttribute('data-slot', 'truncated-text')
  })

  it('the remove button stays shrink-0 so only the label clips', () => {
    render(<FilterPill {...defaultProps} />)

    const removeBtn = screen.getByRole('button', { name: 'Remove filter status = TODO' })
    expect(removeBtn.className).toContain('shrink-0')
  })

  // -- Touch-target sizing (44 px coarse-pointer minimum) ---------------------

  it('remove button keeps the pill’s size, its 44 px target an invisible hit area', () => {
    render(<FilterPill {...defaultProps} />)

    const removeBtn = screen.getByRole('button', { name: 'Remove filter status = TODO' })
    expect(removeBtn.className).toContain('touch-hit-area')
    expect(removeBtn.className).not.toContain('coarse:min-h-(--touch-target)')
  })

  it('remove button uses normalized focus-visible ring classes', () => {
    render(<FilterPill {...defaultProps} />)

    const removeBtn = screen.getByRole('button', { name: 'Remove filter status = TODO' })
    expect(removeBtn.className).toContain('focus-ring-visible')
  })

  // The visible X icon scales up on coarse pointers so the tap area
  // matches the 44 px button (visual–affordance mismatch fix).
  it('inner X icon grows a step on coarse pointers', () => {
    const { container } = render(<FilterPill {...defaultProps} />)

    const svg = container.querySelector('button svg')
    expect(svg).toBeInTheDocument()
    const cls = svg?.getAttribute('class') ?? ''
    expect(cls).toContain('coarse:size-3.5')
  })

  // -- Prop forwarding ------------------------------------------------

  it('forwards data-testid, extra aria-*, id, and handlers onto the group element', async () => {
    const user = userEvent.setup()
    const onPointerEnter = vi.fn()
    const { container } = render(
      <FilterPill
        {...defaultProps}
        data-testid="status-pill"
        id="pill-1"
        aria-describedby="hint"
        onPointerEnter={onPointerEnter}
      />,
    )

    const group = screen.getByRole('group', { name: 'status = TODO' })
    expect(group).toHaveAttribute('data-testid', 'status-pill')
    expect(group).toHaveAttribute('id', 'pill-1')
    expect(group).toHaveAttribute('aria-describedby', 'hint')

    await user.hover(group)
    expect(onPointerEnter).toHaveBeenCalledTimes(1)

    // a11y stays clean with forwarded attributes.
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('keeps managed convenience props when extra props are forwarded', () => {
    const { container } = render(
      <FilterPill {...defaultProps} data-testid="status-pill" className="extra-class" />,
    )

    const badge = container.querySelector('[data-slot="filter-pill"]') as HTMLElement
    // Forwarded prop applied …
    expect(badge).toHaveAttribute('data-testid', 'status-pill')
    // … while managed role/aria-label/className-merge still hold.
    expect(badge).toHaveAttribute('role', 'group')
    expect(badge).toHaveAttribute('aria-label', 'status = TODO')
    expect(badge.className).toContain('extra-class')
    expect(badge.className).toContain('filter-pill')
  })

  // -- A body that does something ---------------------------------------------

  it('is a popover’s trigger by its text, and still removable by its ×', async () => {
    const user = userEvent.setup()
    const onRemove = vi.fn()
    const { container } = render(
      <Popover>
        <PopoverTrigger asChild>
          <FilterPill {...defaultProps} onRemove={onRemove} aria-label="Edit filter" />
        </PopoverTrigger>
        <PopoverContent aria-label="Values">values</PopoverContent>
      </Popover>,
    )
    const body = screen.getByRole('button', { name: 'Edit filter' })
    expect(body).toHaveAttribute('aria-expanded', 'false')
    // The group keeps its own name; the button's name does not spill onto it.
    expect(screen.getByRole('group', { name: 'status = TODO' })).toContainElement(body)
    expect(await axe(container)).toHaveNoViolations()

    await user.click(screen.getByRole('button', { name: 'Remove filter status = TODO' }))
    expect(onRemove).toHaveBeenCalledOnce()
    expect(screen.queryByText('values')).not.toBeInTheDocument()

    await user.click(body)
    expect(screen.getByText('values')).toBeInTheDocument()
    expect(onRemove).toHaveBeenCalledOnce()
  })

  // -- The focus of a × that goes away -----------------------------------------

  describe('the focus on the × of a pill that is removed', () => {
    const onFocusLost = vi.fn()
    /** A row of pills with a word between them, and a field elsewhere on the page. */
    function Row({ start }: { start: string[] }) {
      const [labels, setLabels] = useState(start)
      return (
        <>
          {labels.map((label) => (
            <Fragment key={label}>
              <FilterPill
                label={label}
                removeAriaLabel={`Remove ${label}`}
                onRemove={() => setLabels((all) => all.filter((l) => l !== label))}
                onFocusLost={onFocusLost}
              />
              <button type="button">and</button>
            </Fragment>
          ))}
          <input aria-label="Elsewhere" />
        </>
      )
    }
    const cross = (label: string) => screen.getByRole('button', { name: `Remove ${label}` })
    beforeEach(() => onFocusLost.mockClear())

    it('goes to the next pill’s ×, past what stands between them', async () => {
      const user = userEvent.setup()
      render(<Row start={['a', 'b', 'c']} />)
      cross('a').focus()
      await user.keyboard('{Delete}')
      expect(cross('b')).toHaveFocus()
      await user.keyboard('{Enter}')
      expect(cross('c')).toHaveFocus()
      expect(onFocusLost).not.toHaveBeenCalled()
    })

    it('is the owner’s to place where no pill follows', async () => {
      const user = userEvent.setup()
      render(<Row start={['a', 'b', 'c']} />)
      const last = screen.getByRole('group', { name: 'c' })
      cross('c').focus()
      await user.keyboard('{Backspace}')
      expect(onFocusLost).toHaveBeenCalledExactlyOnceWith(last)
    })

    it('stays where it went when it had left the × by then', () => {
      render(<Row start={['a', 'b', 'c']} />)
      const field = screen.getByRole('textbox', { name: 'Elsewhere' })
      field.focus()
      fireEvent.click(cross('a'))
      expect(screen.queryByRole('group', { name: 'a' })).toBeNull()
      expect(field).toHaveFocus()
      fireEvent.click(cross('c'))
      expect(onFocusLost).not.toHaveBeenCalled()
    })

    it('is nobody’s to place when the view goes, and not the pill', () => {
      const { unmount } = render(<Row start={['a']} />)
      cross('a').focus()
      unmount()
      expect(onFocusLost).not.toHaveBeenCalled()
    })
  })

  // -- a11y -------------------------------------------------------------------

  it('has no a11y violations', async () => {
    const { container } = render(<FilterPill {...defaultProps} />)

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })
})
