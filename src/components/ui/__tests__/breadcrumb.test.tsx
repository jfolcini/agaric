/**
 * Tests for the Breadcrumb primitive.
 *
 * Covers:
 *  - Returns null when there are no items and no home button
 *  - Renders all items + Home + chevron separators in the right order
 *  - Final item is rendered as a non-clickable span with `aria-current="page"`
 *  - Intermediate items invoke their onSelect handler
 *  - Per-crumb truncation: intermediate `max-w-[160px]`, active `max-w-[280px]`
 * Text-link styling: non-active crumbs do NOT carry `rounded-sm`
 *    or the form-control `focus-ring-visible`; hover/focus indicate
 *    via underline + outline-hidden instead.
 * Toolbar density `min-h-6`.
 * Keyboard navigation — ArrowLeft / ArrowRight / Home / End on the
 *    `role="toolbar"` container (now lives in the primitive, not BlockZoomBar)
 *  - Overflow popover triggers when items > 5 (and not at exactly 5)
 *  - Overflow popover lists the collapsed middle crumbs and invokes their handlers
 * Axe(container) audit passes (incl. after the focus-style change)
 */

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import {
  Breadcrumb,
  type BreadcrumbCrumb,
  BreadcrumbHome,
  BreadcrumbItem,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb'
import { t } from '@/lib/i18n'

describe('Breadcrumb', () => {
  const baseItems: BreadcrumbCrumb[] = [
    { id: 'A', label: 'Alpha', onSelect: vi.fn() },
    { id: 'B', label: 'Beta', onSelect: vi.fn() },
    { id: 'C', label: 'Gamma' },
  ]

  it('returns null when items is empty and no home is provided', () => {
    const { container } = render(<Breadcrumb items={[]} ariaLabel="Trail" />)
    expect(container.innerHTML).toBe('')
  })

  it('still renders when items is empty but a home button is provided', () => {
    render(
      <Breadcrumb items={[]} ariaLabel="Trail" home={{ onClick: vi.fn(), ariaLabel: 'Home' }} />,
    )
    expect(screen.getByRole('navigation', { name: 'Trail' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Home' })).toBeInTheDocument()
  })

  it('renders nav with aria-label and toolbar with aria-orientation', () => {
    render(<Breadcrumb items={baseItems} ariaLabel="My trail" />)
    const nav = screen.getByRole('navigation', { name: 'My trail' })
    expect(nav).toBeInTheDocument()
    const toolbar = screen.getByRole('toolbar', { name: 'My trail' })
    expect(toolbar).toBeInTheDocument()
    expect(toolbar).toHaveAttribute('aria-orientation', 'horizontal')
  })

  it('renders all crumb labels', () => {
    render(<Breadcrumb items={baseItems} ariaLabel="Trail" />)
    expect(screen.getByText('Alpha')).toBeInTheDocument()
    expect(screen.getByText('Beta')).toBeInTheDocument()
    expect(screen.getByText('Gamma')).toBeInTheDocument()
  })

  it('renders chevron separators between visible crumbs', () => {
    const { container } = render(<Breadcrumb items={baseItems} ariaLabel="Trail" />)
    const seps = container.querySelectorAll('[data-slot="breadcrumb-separator"]')
    // 3 items, no home → 2 separators between them
    expect(seps.length).toBe(2)
  })

  it('inserts a separator after the home button when home is provided', () => {
    const { container } = render(
      <Breadcrumb
        items={baseItems}
        ariaLabel="Trail"
        home={{ onClick: vi.fn(), ariaLabel: 'Home' }}
      />,
    )
    const seps = container.querySelectorAll('[data-slot="breadcrumb-separator"]')
    // home + 3 items → 3 separators
    expect(seps.length).toBe(3)
  })

  it('uses ChevronRight (not slash) for separators', () => {
    const { container } = render(<Breadcrumb items={baseItems} ariaLabel="Trail" />)
    // Negative assertion — the previous slash-based design must be gone.
    expect(container.textContent).not.toContain('/')
  })

  it('renders the final crumb as a non-clickable span with aria-current="page"', () => {
    render(<Breadcrumb items={baseItems} ariaLabel="Trail" />)
    const last = screen.getByText('Gamma').parentElement
    expect(last?.tagName).toBe('SPAN')
    expect(last).toHaveAttribute('aria-current', 'page')
  })

  it('ends in a link where the trail stops at the parent', () => {
    const items = baseItems.map((item) => ({ ...item, onSelect: vi.fn() }))
    render(<Breadcrumb items={items} endsAtParent ariaLabel="Trail" />)
    const last = screen.getByRole('button', { name: 'Gamma' })
    expect(last).not.toHaveAttribute('aria-current')
    fireEvent.click(last)
    expect(items.at(-1)?.onSelect).toHaveBeenCalledOnce()
  })

  it('does not mark intermediate crumbs with aria-current', () => {
    render(<Breadcrumb items={baseItems} ariaLabel="Trail" />)
    const first = screen.getByText('Alpha').closest('button')
    expect(first).not.toBeNull()
    expect(first).not.toHaveAttribute('aria-current')
  })

  it('applies font-medium to the active crumb', () => {
    render(<Breadcrumb items={baseItems} ariaLabel="Trail" />)
    const last = screen.getByText('Gamma').parentElement
    expect(last?.className).toContain('font-medium')
  })

  it('does not apply font-medium to intermediate crumbs', () => {
    render(<Breadcrumb items={baseItems} ariaLabel="Trail" />)
    const first = screen.getByText('Alpha').closest('button') as HTMLButtonElement
    expect(first.className).not.toContain('font-medium')
  })

  it('invokes onSelect when an intermediate crumb is clicked', async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    const items: BreadcrumbCrumb[] = [
      { id: 'A', label: 'Alpha', onSelect },
      { id: 'B', label: 'Beta' },
    ]
    render(<Breadcrumb items={items} ariaLabel="Trail" />)
    await user.click(screen.getByText('Alpha'))
    expect(onSelect).toHaveBeenCalledTimes(1)
  })

  it('does nothing when the active crumb is clicked (it is a span)', async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    const items: BreadcrumbCrumb[] = [
      { id: 'A', label: 'Alpha' },
      { id: 'B', label: 'Beta', onSelect },
    ]
    render(<Breadcrumb items={items} ariaLabel="Trail" />)
    // Beta is the last/active span — clicking it must not fire onSelect.
    await user.click(screen.getByText('Beta'))
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('forwards extra dataAttributes onto the rendered crumb element', () => {
    const items: BreadcrumbCrumb[] = [
      {
        id: 'A',
        label: 'Alpha',
        onSelect: vi.fn(),
        dataAttributes: { 'data-zoom-crumb': 'A' },
      },
      { id: 'B', label: 'Beta', dataAttributes: { 'data-zoom-crumb': 'B' } },
    ]
    const { container } = render(<Breadcrumb items={items} ariaLabel="Trail" />)
    expect(container.querySelectorAll('[data-zoom-crumb]').length).toBe(2)
  })

  describe('truncation', () => {
    it('caps intermediate crumbs at max-w-[160px] and truncates the label as TruncatedText', () => {
      const label = 'A really really really long ancestor crumb that overflows'
      const items: BreadcrumbCrumb[] = [
        { id: 'A', label, onSelect: vi.fn() },
        { id: 'B', label: 'final' },
      ]
      render(<Breadcrumb items={items} ariaLabel="Trail" />)
      const text = screen.getByText(label)
      expect(text).toHaveAttribute('data-slot', 'truncated-text')
      expect(text.closest('button')?.className).toContain('max-w-[160px]')
    })

    it('caps the active final crumb at max-w-[280px] and truncates the label as TruncatedText', () => {
      const label = 'A really really really long anchor crumb that the user is on'
      const items: BreadcrumbCrumb[] = [
        { id: 'A', label: 'first', onSelect: vi.fn() },
        { id: 'B', label },
      ]
      render(<Breadcrumb items={items} ariaLabel="Trail" />)
      const text = screen.getByText(label)
      expect(text).toHaveAttribute('data-slot', 'truncated-text')
      expect(text.closest('[aria-current="page"]')?.className).toContain('max-w-[280px]')
    })
  })

  describe(' text-link styling', () => {
    it('non-active crumbs use hover:underline (not hover:text-foreground / hover:bg)', () => {
      const items: BreadcrumbCrumb[] = [
        { id: 'A', label: 'Alpha', onSelect: vi.fn() },
        { id: 'B', label: 'final' },
      ]
      render(<Breadcrumb items={items} ariaLabel="Trail" />)
      const btn = screen.getByText('Alpha').closest('button') as HTMLButtonElement
      expect(btn.className).toContain('hover:underline')
      expect(btn.className).not.toContain('hover:text-foreground')
      expect(btn.className).not.toContain('hover:bg-')
    })

    it('non-active crumbs use focus-visible:underline + focus-visible:outline-hidden (no 3px ring)', () => {
      const items: BreadcrumbCrumb[] = [
        { id: 'A', label: 'Alpha', onSelect: vi.fn() },
        { id: 'B', label: 'final' },
      ]
      render(<Breadcrumb items={items} ariaLabel="Trail" />)
      const btn = screen.getByText('Alpha').closest('button') as HTMLButtonElement
      expect(btn.className).toContain('focus-visible:underline')
      expect(btn.className).toContain('focus-visible:outline-hidden')
      expect(btn.className).not.toContain('focus-ring-visible')
    })

    it('non-active crumbs do NOT carry rounded-sm or px-1 padding (no button-bar look)', () => {
      const items: BreadcrumbCrumb[] = [
        { id: 'A', label: 'Alpha', onSelect: vi.fn() },
        { id: 'B', label: 'final' },
      ]
      render(<Breadcrumb items={items} ariaLabel="Trail" />)
      const btn = screen.getByText('Alpha').closest('button') as HTMLButtonElement
      expect(btn.className).not.toContain('rounded-sm')
      expect(btn.className).not.toContain('px-1')
    })

    // Icon-only triggers (Home, overflow `…`) get the standard 3 px
    // form-control focus ring + a hover-chip instead of `hover:underline` /
    // `focus-visible:underline`. The underline rule has no visible effect on a
    // single icon glyph, so hover/focus state would otherwise be invisible.
    // Text-link crumb segments above keep the underline treatment.
    it('home icon button uses the icon-button treatment (rounded-sm hover-chip + 3 px focus ring)', () => {
      render(
        <Breadcrumb
          items={baseItems}
          ariaLabel="Trail"
          home={{ onClick: vi.fn(), ariaLabel: 'Home' }}
        />,
      )
      const homeBtn = screen.getByRole('button', { name: 'Home' })
      expect(homeBtn.className).toContain('rounded-sm')
      expect(homeBtn.className).toContain('hover:bg-accent/40')
      expect(homeBtn.className).toContain('focus-ring-visible')
      // The text-link styling that has no effect on a single icon must be gone.
      expect(homeBtn.className).not.toContain('hover:underline')
      expect(homeBtn.className).not.toContain('focus-visible:underline')
    })

    it('overflow trigger uses the icon-button treatment (rounded-sm hover-chip + 3 px focus ring)', () => {
      const items = Array.from({ length: 7 }, (_, i) => ({
        id: `id-${i}`,
        label: `Crumb${i}`,
        ...(i === 6 ? {} : { onSelect: vi.fn() }),
      }))
      render(<Breadcrumb items={items} ariaLabel="Trail" />)
      const trigger = screen.getByRole('button', { name: /show hidden breadcrumbs/i })
      expect(trigger.className).toContain('rounded-sm')
      expect(trigger.className).toContain('hover:bg-accent/40')
      expect(trigger.className).toContain('focus-ring-visible')
      expect(trigger.className).not.toContain('hover:underline')
      expect(trigger.className).not.toContain('focus-visible:underline')
    })

    it('toolbar uses min-h-6 density', () => {
      render(<Breadcrumb items={baseItems} ariaLabel="Trail" />)
      const toolbar = screen.getByRole('toolbar', { name: 'Trail' })
      expect(toolbar.className).toContain('min-h-6')
      expect(toolbar.className).not.toContain('min-h-7')
    })

    it('final crumb is rendered as a span (not a button) with aria-current="page"', () => {
      render(<Breadcrumb items={baseItems} ariaLabel="Trail" />)
      const last = screen.getByText('Gamma').parentElement
      expect(last?.tagName).toBe('SPAN')
      expect(last).toHaveAttribute('aria-current', 'page')
      // And the same text is not exposed as a button anywhere.
      expect(screen.queryByRole('button', { name: 'Gamma' })).not.toBeInTheDocument()
    })
  })

  describe('overflow', () => {
    function makeTrail(n: number): BreadcrumbCrumb[] {
      return Array.from({ length: n }, (_, i) => ({
        id: `id-${i}`,
        label: `Crumb${i}`,
        ...(i === n - 1 ? {} : { onSelect: vi.fn() }),
      }))
    }

    it('does not show the overflow trigger at exactly 5 crumbs', () => {
      render(<Breadcrumb items={makeTrail(5)} ariaLabel="Trail" />)
      expect(
        screen.queryByRole('button', { name: /show hidden breadcrumbs/i }),
      ).not.toBeInTheDocument()
    })

    it('renders the overflow trigger when items > 5', () => {
      render(<Breadcrumb items={makeTrail(6)} ariaLabel="Trail" />)
      expect(screen.getByRole('button', { name: /show hidden breadcrumbs/i })).toBeInTheDocument()
    })

    it('keeps the head crumb + last 2 visible when overflowing', () => {
      render(<Breadcrumb items={makeTrail(7)} ariaLabel="Trail" />)
      // Visible: Crumb0, Crumb5, Crumb6
      expect(screen.getByText('Crumb0')).toBeInTheDocument()
      expect(screen.getByText('Crumb5')).toBeInTheDocument()
      expect(screen.getByText('Crumb6')).toBeInTheDocument()
      // Hidden inside the popover (not yet open):
      expect(screen.queryByText('Crumb1')).not.toBeInTheDocument()
      expect(screen.queryByText('Crumb2')).not.toBeInTheDocument()
      expect(screen.queryByText('Crumb3')).not.toBeInTheDocument()
      expect(screen.queryByText('Crumb4')).not.toBeInTheDocument()
    })

    it('opens the popover and reveals the collapsed crumbs on click', async () => {
      const user = userEvent.setup()
      render(<Breadcrumb items={makeTrail(7)} ariaLabel="Trail" />)
      const trigger = screen.getByRole('button', { name: /show hidden breadcrumbs/i })
      await user.click(trigger)
      expect(await screen.findByText('Crumb1')).toBeInTheDocument()
      expect(screen.getByText('Crumb2')).toBeInTheDocument()
      expect(screen.getByText('Crumb3')).toBeInTheDocument()
      expect(screen.getByText('Crumb4')).toBeInTheDocument()
    })

    it('forwards onSelect when a hidden crumb is selected from the popover', async () => {
      const user = userEvent.setup()
      const middleSelect = vi.fn()
      const items: BreadcrumbCrumb[] = [
        { id: 'A', label: 'A', onSelect: vi.fn() },
        { id: 'B', label: 'B', onSelect: vi.fn() },
        { id: 'C', label: 'C', onSelect: middleSelect },
        { id: 'D', label: 'D', onSelect: vi.fn() },
        { id: 'E', label: 'E', onSelect: vi.fn() },
        { id: 'F', label: 'F' },
      ]
      render(<Breadcrumb items={items} ariaLabel="Trail" />)
      await user.click(screen.getByRole('button', { name: /show hidden breadcrumbs/i }))
      const hiddenC = await screen.findByText('C')
      await user.click(hiddenC)
      expect(middleSelect).toHaveBeenCalledTimes(1)
    })
  })

  // The overflow popover claims role="menu" / role="menuitem", so it
  // must actually implement the APG menu pattern: focus moves into the menu
  // on open and ArrowDown / ArrowUp / Home / End rove focus across the
  // menuitems (the toolbar's ArrowLeft/ArrowRight handler only queries
  // `data-breadcrumb-crumb`, which the portaled menuitems don't carry).
  describe('#759 overflow popover menu semantics (APG menu pattern)', () => {
    /** 6-crumb trail → middle crumbs B, C, D collapse into the popover. */
    function makeOverflowItems(onMiddleSelect?: () => void): BreadcrumbCrumb[] {
      return [
        { id: 'A', label: 'A', onSelect: vi.fn() },
        { id: 'B', label: 'B', onSelect: vi.fn() },
        { id: 'C', label: 'C', onSelect: onMiddleSelect ?? vi.fn() },
        { id: 'D', label: 'D', onSelect: vi.fn() },
        { id: 'E', label: 'E', onSelect: vi.fn() },
        { id: 'F', label: 'F' },
      ]
    }

    async function openMenu(user: ReturnType<typeof userEvent.setup>) {
      await user.click(screen.getByRole('button', { name: t('breadcrumb.showHidden') }))
      await screen.findByRole('menu')
      return screen.getAllByRole('menuitem')
    }

    it('routes the default trigger label through the i18n catalog', () => {
      render(<Breadcrumb items={makeOverflowItems()} ariaLabel="Trail" />)
      expect(screen.getByRole('button', { name: t('breadcrumb.showHidden') })).toBeInTheDocument()
    })

    it('trigger advertises the popup with aria-haspopup="menu"', () => {
      render(<Breadcrumb items={makeOverflowItems()} ariaLabel="Trail" />)
      const trigger = screen.getByRole('button', { name: t('breadcrumb.showHidden') })
      expect(trigger).toHaveAttribute('aria-haspopup', 'menu')
      expect(trigger).toHaveAttribute('aria-expanded', 'false')
    })

    it('exposes the collapsed crumbs as menuitems inside a labelled menu', async () => {
      const user = userEvent.setup()
      render(<Breadcrumb items={makeOverflowItems()} ariaLabel="Trail" />)
      const menuitems = await openMenu(user)
      expect(screen.getByRole('menu', { name: t('breadcrumb.showHidden') })).toBeInTheDocument()
      expect(menuitems).toHaveLength(3)
      expect(menuitems.map((el) => el.textContent)).toEqual(['B', 'C', 'D'])
      // A long collapsed crumb is cut in the menu; its label is a TruncatedText.
      expect(within(menuitems[0] as HTMLElement).getByText('B')).toHaveAttribute(
        'data-slot',
        'truncated-text',
      )
    })

    it('moves focus to the first menuitem when the menu opens', async () => {
      const user = userEvent.setup()
      render(<Breadcrumb items={makeOverflowItems()} ariaLabel="Trail" />)
      const menuitems = await openMenu(user)
      await waitFor(() => expect(menuitems[0]).toHaveFocus())
    })

    it('removes menuitems from the Tab order (roving focus, tabindex="-1")', async () => {
      const user = userEvent.setup()
      render(<Breadcrumb items={makeOverflowItems()} ariaLabel="Trail" />)
      const menuitems = await openMenu(user)
      for (const item of menuitems) {
        expect(item).toHaveAttribute('tabindex', '-1')
      }
    })

    it('ArrowDown roves focus forward and wraps at the end', async () => {
      const user = userEvent.setup()
      render(<Breadcrumb items={makeOverflowItems()} ariaLabel="Trail" />)
      const menuitems = await openMenu(user)
      await waitFor(() => expect(menuitems[0]).toHaveFocus())
      await user.keyboard('{ArrowDown}')
      expect(menuitems[1]).toHaveFocus()
      await user.keyboard('{ArrowDown}')
      expect(menuitems[2]).toHaveFocus()
      await user.keyboard('{ArrowDown}')
      expect(menuitems[0]).toHaveFocus()
    })

    it('ArrowUp roves focus backward and wraps at the start', async () => {
      const user = userEvent.setup()
      render(<Breadcrumb items={makeOverflowItems()} ariaLabel="Trail" />)
      const menuitems = await openMenu(user)
      await waitFor(() => expect(menuitems[0]).toHaveFocus())
      await user.keyboard('{ArrowUp}')
      expect(menuitems[2]).toHaveFocus()
      await user.keyboard('{ArrowUp}')
      expect(menuitems[1]).toHaveFocus()
    })

    it('Home / End jump to the first / last menuitem', async () => {
      const user = userEvent.setup()
      render(<Breadcrumb items={makeOverflowItems()} ariaLabel="Trail" />)
      const menuitems = await openMenu(user)
      await waitFor(() => expect(menuitems[0]).toHaveFocus())
      await user.keyboard('{End}')
      expect(menuitems[2]).toHaveFocus()
      await user.keyboard('{Home}')
      expect(menuitems[0]).toHaveFocus()
    })

    it('ArrowLeft / ArrowRight inside the menu do not yank focus to the toolbar', async () => {
      // React portals bubble through the REACT tree: keydowns on the portaled
      // menuitems reach the toolbar's roving-focus handler, which (without
      // its containment guard) would focus a toolbar crumb and dismiss the
      // menu on any key it handles that the menu's own handler doesn't stop.
      const user = userEvent.setup()
      render(<Breadcrumb items={makeOverflowItems()} ariaLabel="Trail" />)
      const menuitems = await openMenu(user)
      await waitFor(() => expect(menuitems[0]).toHaveFocus())
      await user.keyboard('{ArrowRight}')
      expect(menuitems[0]).toHaveFocus()
      expect(screen.getByRole('menu')).toBeInTheDocument()
      await user.keyboard('{ArrowLeft}')
      expect(menuitems[0]).toHaveFocus()
      expect(screen.getByRole('menu')).toBeInTheDocument()
    })

    it('Enter on an arrow-focused menuitem selects the crumb and closes the menu', async () => {
      const user = userEvent.setup()
      const onMiddleSelect = vi.fn()
      render(<Breadcrumb items={makeOverflowItems(onMiddleSelect)} ariaLabel="Trail" />)
      const menuitems = await openMenu(user)
      await waitFor(() => expect(menuitems[0]).toHaveFocus())
      await user.keyboard('{ArrowDown}') // B → C
      await user.keyboard('{Enter}')
      expect(onMiddleSelect).toHaveBeenCalledTimes(1)
      await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument())
    })

    it('passes axe with the menu open', async () => {
      const user = userEvent.setup()
      render(<Breadcrumb items={makeOverflowItems()} ariaLabel="Trail" />)
      await openMenu(user)
      // The popover content is portaled to document.body, so audit the body.
      const results = await axe(document.body)
      expect(results).toHaveNoViolations()
    })
  })

  describe(' keyboard navigation', () => {
    it('ArrowRight moves focus to the next button', async () => {
      const user = userEvent.setup()
      render(
        <Breadcrumb
          items={baseItems}
          ariaLabel="Trail"
          home={{ onClick: vi.fn(), ariaLabel: 'Home' }}
        />,
      )
      const buttons = screen.getAllByRole('button')
      // Order: home, Alpha, Beta. Gamma is the active span (not a button).
      ;(buttons[0] as HTMLButtonElement).focus()
      expect(document.activeElement).toBe(buttons[0])
      await user.keyboard('{ArrowRight}')
      expect(document.activeElement).toBe(buttons[1])
      await user.keyboard('{ArrowRight}')
      expect(document.activeElement).toBe(buttons[2])
    })

    it('ArrowLeft moves focus to the previous button', async () => {
      const user = userEvent.setup()
      render(
        <Breadcrumb
          items={baseItems}
          ariaLabel="Trail"
          home={{ onClick: vi.fn(), ariaLabel: 'Home' }}
        />,
      )
      const buttons = screen.getAllByRole('button')
      ;(buttons[2] as HTMLButtonElement).focus()
      await user.keyboard('{ArrowLeft}')
      expect(document.activeElement).toBe(buttons[1])
      await user.keyboard('{ArrowLeft}')
      expect(document.activeElement).toBe(buttons[0])
    })

    it('ArrowLeft clamps at the first button', async () => {
      const user = userEvent.setup()
      render(
        <Breadcrumb
          items={baseItems}
          ariaLabel="Trail"
          home={{ onClick: vi.fn(), ariaLabel: 'Home' }}
        />,
      )
      const buttons = screen.getAllByRole('button')
      ;(buttons[0] as HTMLButtonElement).focus()
      await user.keyboard('{ArrowLeft}')
      expect(document.activeElement).toBe(buttons[0])
    })

    it('ArrowRight clamps at the last button', async () => {
      const user = userEvent.setup()
      render(
        <Breadcrumb
          items={baseItems}
          ariaLabel="Trail"
          home={{ onClick: vi.fn(), ariaLabel: 'Home' }}
        />,
      )
      const buttons = screen.getAllByRole('button')
      const lastIdx = buttons.length - 1
      ;(buttons[lastIdx] as HTMLButtonElement).focus()
      await user.keyboard('{ArrowRight}')
      expect(document.activeElement).toBe(buttons[lastIdx])
    })

    it('Home jumps focus to the first button', async () => {
      const user = userEvent.setup()
      render(
        <Breadcrumb
          items={baseItems}
          ariaLabel="Trail"
          home={{ onClick: vi.fn(), ariaLabel: 'Home' }}
        />,
      )
      const buttons = screen.getAllByRole('button')
      ;(buttons[2] as HTMLButtonElement).focus()
      await user.keyboard('{Home}')
      expect(document.activeElement).toBe(buttons[0])
    })

    it('End jumps focus to the last button', async () => {
      const user = userEvent.setup()
      render(
        <Breadcrumb
          items={baseItems}
          ariaLabel="Trail"
          home={{ onClick: vi.fn(), ariaLabel: 'Home' }}
        />,
      )
      const buttons = screen.getAllByRole('button')
      ;(buttons[0] as HTMLButtonElement).focus()
      await user.keyboard('{End}')
      expect(document.activeElement).toBe(buttons.at(-1))
    })

    it('does not capture unrelated keys', async () => {
      const user = userEvent.setup()
      render(
        <Breadcrumb
          items={baseItems}
          ariaLabel="Trail"
          home={{ onClick: vi.fn(), ariaLabel: 'Home' }}
        />,
      )
      const buttons = screen.getAllByRole('button')
      ;(buttons[0] as HTMLButtonElement).focus()
      const before = document.activeElement
      await user.keyboard('x')
      expect(document.activeElement).toBe(before)
    })
  })

  describe('a11y', () => {
    it('passes axe with a basic trail', async () => {
      const { container } = render(<Breadcrumb items={baseItems} ariaLabel="Trail" />)
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })

    it('passes axe with home + overflow', async () => {
      const items = Array.from({ length: 8 }, (_, i) => ({
        id: `id-${i}`,
        label: `Crumb${i}`,
        ...(i === 7 ? {} : { onSelect: vi.fn() }),
      }))
      const { container } = render(
        <Breadcrumb
          items={items}
          ariaLabel="Trail"
          home={{ onClick: vi.fn(), ariaLabel: 'Home' }}
        />,
      )
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })

    // The principled deviation from the AGENTS.md focus-ring rule
    // (text-link `focus-visible:underline` instead of the form-control 3 px
    // ring) must not introduce any axe violation. Focus an intermediate
    // crumb so the focus-visible style is engaged at audit time.
    it('passes axe with the  text-link focus style (focused crumb)', async () => {
      const { container } = render(
        <Breadcrumb
          items={baseItems}
          ariaLabel="Trail"
          home={{ onClick: vi.fn(), ariaLabel: 'Home' }}
        />,
      )
      const buttons = screen.getAllByRole('button')
      ;(buttons[1] as HTMLButtonElement).focus()
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })
})

// ── Lower-level pieces (compositional tests) ────────────────────────────

describe('BreadcrumbSeparator', () => {
  it('renders an svg with data-slot="breadcrumb-separator"', () => {
    const { container } = render(<BreadcrumbSeparator />)
    const sep = container.querySelector('[data-slot="breadcrumb-separator"]')
    expect(sep).not.toBeNull()
    expect(sep?.tagName.toLowerCase()).toBe('svg')
    expect(sep).toHaveAttribute('aria-hidden', 'true')
  })
})

describe('BreadcrumbHome', () => {
  it('forwards aria-label and click handler', async () => {
    const user = userEvent.setup()
    const onClick = vi.fn()
    render(<BreadcrumbHome onClick={onClick} ariaLabel="Go home" />)
    const btn = screen.getByRole('button', { name: 'Go home' })
    await user.click(btn)
    expect(onClick).toHaveBeenCalledTimes(1)
  })
})

describe('BreadcrumbItem', () => {
  it('renders as a button when not active', () => {
    const onSelect = vi.fn()
    render(<BreadcrumbItem label="Item" isActive={false} onSelect={onSelect} />)
    expect(screen.getByRole('button', { name: 'Item' })).toBeInTheDocument()
  })

  it('renders as a span with aria-current when active', () => {
    render(<BreadcrumbItem label="Active" isActive />)
    const node = screen.getByText('Active').parentElement
    expect(node?.tagName).toBe('SPAN')
    expect(node).toHaveAttribute('aria-current', 'page')
  })
})
