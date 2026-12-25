/**
 * Tests for SuggestionList component.
 *
 * Validates:
 *  - Rendering items as option buttons
 *  - Default selection state (first item)
 *  - Empty state ("No results")
 *  - Click to select an item
 *  - Pointer enter updates selection
 *  - Imperative ref keyboard navigation (ArrowDown, ArrowUp, Enter)
 *  - Wrap-around navigation (last→first, first→last)
 *  - "Create" item styling with isCreate flag
 *  - Selection reset when items change
 *  - a11y compliance
 */

import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import type { PickerItem, SuggestionListRef } from '@/editor/SuggestionList'
import { SuggestionList } from '@/editor/SuggestionList'
import { _resetHardwareKeyboardLatchForTests } from '@/hooks/useHasHardwareKeyboard'
import { useIsTouch } from '@/hooks/useIsTouch'
import { __resetPlatformCacheForTests } from '@/lib/platform'

vi.mock('@/hooks/useIsTouch', () => ({ useIsTouch: vi.fn(() => false) }))

const sampleItems: PickerItem[] = [
  { id: '1', label: 'Alpha' },
  { id: '2', label: 'Beta' },
  { id: '3', label: 'Gamma' },
]

function makeKeyEvent(key: string): KeyboardEvent {
  return new KeyboardEvent('keydown', { key })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(useIsTouch).mockReturnValue(false)
  _resetHardwareKeyboardLatchForTests()
})

describe('the `[[` picker’s hint about headings', () => {
  const hint = 'Type # after a page’s name for its headings'
  const list = (triggerChar: string, query: string) => (
    <SuggestionList items={sampleItems} command={vi.fn()} triggerChar={triggerChar} query={query} />
  )

  it('shows once a name is typed, and goes when the `#` is', async () => {
    const { container, rerender } = render(list('[[', 'Al'))
    expect(screen.getByText(hint)).toBeInTheDocument()
    expect(await axe(container)).toHaveNoViolations()
    rerender(list('[[', 'Al#'))
    expect(screen.queryByText(hint)).not.toBeInTheDocument()
    rerender(list('[[', ''))
    expect(screen.queryByText(hint)).not.toBeInTheDocument()
  })

  it('does not show in another picker', () => {
    render(list('((', 'Al'))
    expect(screen.queryByText(hint)).not.toBeInTheDocument()
  })
})

describe('SuggestionList', () => {
  it('renders items as buttons with role="option"', () => {
    const command = vi.fn()
    render(<SuggestionList items={sampleItems} command={command} />)

    const options = screen.getAllByRole('option')
    expect(options).toHaveLength(3)
    expect(options[0]).toHaveTextContent('Alpha')
    expect(options[1]).toHaveTextContent('Beta')
    expect(options[2]).toHaveTextContent('Gamma')
  })

  it('first item is selected by default (aria-selected=true)', () => {
    const command = vi.fn()
    render(<SuggestionList items={sampleItems} command={command} />)

    const options = screen.getAllByRole('option')
    expect(options[0]).toHaveAttribute('aria-selected', 'true')
    expect(options[1]).toHaveAttribute('aria-selected', 'false')
    expect(options[2]).toHaveAttribute('aria-selected', 'false')
  })

  it('shows "No results" when items array is empty', () => {
    const command = vi.fn()
    render(<SuggestionList items={[]} command={command} />)

    expect(screen.getByText('No results')).toBeInTheDocument()
    expect(screen.queryByRole('option')).not.toBeInTheDocument()
  })

  it('#216 C1 — empty-state live region carries the listbox label for AT context', () => {
    const command = vi.fn()
    const { rerender } = render(<SuggestionList items={[]} command={command} label="Tags" />)
    // The aria-live status names its origin, so AT announces "Tags: No results".
    expect(screen.getByText('No results')).toHaveAttribute('aria-label', 'Tags')
    // Falls back to the generic listbox label when no label prop is given.
    rerender(<SuggestionList items={[]} command={command} />)
    expect(screen.getByText('No results')).toHaveAttribute('aria-label', 'Suggestions')
  })

  it('clicking an item calls command with that item', async () => {
    const user = userEvent.setup()
    const command = vi.fn()
    render(<SuggestionList items={sampleItems} command={command} />)

    const betaBtn = screen.getByText('Beta')
    await user.click(betaBtn)

    expect(command).toHaveBeenCalledOnce()
    expect(command).toHaveBeenCalledWith(sampleItems[1])
  })

  // Selecting an item must not pull focus out of the editor.
  // The item button calls preventDefault on pointerdown so the editor's
  // contenteditable keeps the selection, matching the bubble-menu mark
  // buttons; the actual selection then fires on click/mouseup.
  it('#924 — item button preventDefaults pointerdown to keep editor focus', () => {
    const command = vi.fn()
    render(<SuggestionList items={sampleItems} command={command} />)

    const option = screen.getAllByRole('option')[0] as HTMLElement
    const event = new MouseEvent('pointerdown', { bubbles: true, cancelable: true })
    const prevented = !option.dispatchEvent(event)

    // preventDefault() was called → dispatchEvent returns false.
    expect(prevented).toBe(true)
    // pointerdown must NOT trigger selection — that happens on click.
    expect(command).not.toHaveBeenCalled()
  })

  it('pointer enter updates selected index', async () => {
    const user = userEvent.setup()
    const command = vi.fn()
    render(<SuggestionList items={sampleItems} command={command} />)

    // Initially first item is selected
    const options = screen.getAllByRole('option')
    expect(options[0]).toHaveAttribute('aria-selected', 'true')

    // Hover over second item
    await user.hover(options[1] as HTMLElement)

    expect(options[1]).toHaveAttribute('aria-selected', 'true')
    expect(options[0]).toHaveAttribute('aria-selected', 'false')
  })

  it('ArrowDown via imperative ref moves selection down', () => {
    const ref = createRef<SuggestionListRef>()
    const command = vi.fn()
    render(<SuggestionList ref={ref} items={sampleItems} command={command} />)

    // First item selected by default
    expect(screen.getByText('Alpha')).toHaveAttribute('aria-selected', 'true')

    // ArrowDown → Beta
    act(() => {
      const handled = ref.current?.onKeyDown({ event: makeKeyEvent('ArrowDown') })
      expect(handled).toBe(true)
    })

    expect(screen.getByText('Beta')).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('Alpha')).toHaveAttribute('aria-selected', 'false')
  })

  it('ArrowDown wraps from last to first', () => {
    const ref = createRef<SuggestionListRef>()
    const command = vi.fn()
    render(<SuggestionList ref={ref} items={sampleItems} command={command} />)

    // Move to last item (ArrowDown twice: 0→1→2)
    act(() => {
      ref.current?.onKeyDown({ event: makeKeyEvent('ArrowDown') })
    })
    act(() => {
      ref.current?.onKeyDown({ event: makeKeyEvent('ArrowDown') })
    })

    expect(screen.getByText('Gamma')).toHaveAttribute('aria-selected', 'true')

    // One more ArrowDown should wrap to first
    act(() => {
      ref.current?.onKeyDown({ event: makeKeyEvent('ArrowDown') })
    })

    expect(screen.getByText('Alpha')).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('Gamma')).toHaveAttribute('aria-selected', 'false')
  })

  it('ArrowUp wraps from first to last', () => {
    const ref = createRef<SuggestionListRef>()
    const command = vi.fn()
    render(<SuggestionList ref={ref} items={sampleItems} command={command} />)

    // First item selected by default
    expect(screen.getByText('Alpha')).toHaveAttribute('aria-selected', 'true')

    // ArrowUp at first item should wrap to last
    act(() => {
      const handled = ref.current?.onKeyDown({ event: makeKeyEvent('ArrowUp') })
      expect(handled).toBe(true)
    })

    expect(screen.getByText('Gamma')).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('Alpha')).toHaveAttribute('aria-selected', 'false')
  })

  it('Enter via imperative ref calls command with selected item', () => {
    const ref = createRef<SuggestionListRef>()
    const command = vi.fn()
    render(<SuggestionList ref={ref} items={sampleItems} command={command} />)

    // Move to Beta (ArrowDown once)
    act(() => {
      ref.current?.onKeyDown({ event: makeKeyEvent('ArrowDown') })
    })

    // Press Enter
    act(() => {
      const handled = ref.current?.onKeyDown({ event: makeKeyEvent('Enter') })
      expect(handled).toBe(true)
    })

    expect(command).toHaveBeenCalledOnce()
    expect(command).toHaveBeenCalledWith(sampleItems[1])
  })

  it('shows a day that has no page yet like a page, not as a Create row', () => {
    const items: PickerItem[] = [
      { id: '__create_day__', label: 'Fri, Dec 25, 2026', title: '2026-12-25', isCreate: true },
    ]
    render(<SuggestionList items={items} command={vi.fn()} />)
    const row = screen.getByRole('option')
    expect(row).toHaveTextContent(/^Fri, Dec 25, 2026$/)
    expect(row).not.toHaveClass('border-t')
  })

  it('renders "Create" item styling with isCreate=true', () => {
    const command = vi.fn()
    const items: PickerItem[] = [
      { id: '1', label: 'Existing Page' },
      { id: 'create-new', label: 'My New Page', isCreate: true },
    ]

    render(<SuggestionList items={items} command={command} />)

    // The create button (2nd option) should contain "Create <strong>label</strong>"
    const createBtn = screen.getAllByRole('option')[1] as HTMLElement
    expect(createBtn).toHaveTextContent('Create My New Page')

    // Verify the strong element for the label
    const strongEl = createBtn.querySelector('strong')
    expect(strongEl).toBeInTheDocument()
    expect(strongEl).toHaveTextContent('My New Page')

    // Verify the Plus icon (lucide-react) is rendered with text-primary
    const plusIcon = createBtn.querySelector('.text-primary')
    expect(plusIcon).toBeInTheDocument()

    // The create row renders like a normal row (clean `[[`-picker look):
    // only a subtle top divider when mid-list, with the `+`/Plus + "Create"
    // affordance carrying the meaning. The heavy left primary-accent bar and
    // accent background were dropped so the `@` and `[[` pickers match.
    expect(createBtn.className).toContain('border-t')
    expect(createBtn.className).not.toContain('border-l-2')
    expect(createBtn.className).not.toContain('border-l-primary')
    expect(createBtn.className).not.toContain('bg-accent/15')
  })

  it('resets selected index when items change', () => {
    const ref = createRef<SuggestionListRef>()
    const command = vi.fn()
    const { rerender } = render(<SuggestionList ref={ref} items={sampleItems} command={command} />)

    // Move selection to index 2 (Gamma)
    act(() => {
      ref.current?.onKeyDown({ event: makeKeyEvent('ArrowDown') })
    })
    act(() => {
      ref.current?.onKeyDown({ event: makeKeyEvent('ArrowDown') })
    })

    expect(screen.getByText('Gamma')).toHaveAttribute('aria-selected', 'true')

    // Re-render with new items
    const newItems: PickerItem[] = [
      { id: '4', label: 'Delta' },
      { id: '5', label: 'Epsilon' },
    ]
    rerender(<SuggestionList ref={ref} items={newItems} command={command} />)

    // Selection should reset to first item
    expect(screen.getByText('Delta')).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('Epsilon')).toHaveAttribute('aria-selected', 'false')
  })

  it('selects the first of as many new results, and Enter picks it', () => {
    const ref = createRef<SuggestionListRef>()
    const command = vi.fn()
    const { rerender } = render(
      <SuggestionList ref={ref} items={sampleItems} query="a" command={command} />,
    )
    act(() => {
      ref.current?.onKeyDown({ event: makeKeyEvent('End') })
    })

    // While the next results load, the renderer sends the new query with the old items.
    rerender(<SuggestionList ref={ref} items={sampleItems} query="al" command={command} />)
    act(() => {
      ref.current?.onKeyDown({ event: makeKeyEvent('End') })
    })
    const next: PickerItem[] = ['Alder', 'Alloy', 'Almond'].map((label) => ({ id: label, label }))
    rerender(<SuggestionList ref={ref} items={next} query="al" command={command} />)

    expect(screen.getByText('Alder')).toHaveAttribute('aria-selected', 'true')
    act(() => {
      ref.current?.onKeyDown({ event: makeKeyEvent('Enter') })
    })
    expect(command).toHaveBeenCalledExactlyOnceWith(next[0])
  })

  it('unrecognised key returns false from onKeyDown', () => {
    const ref = createRef<SuggestionListRef>()
    const command = vi.fn()
    render(<SuggestionList ref={ref} items={sampleItems} command={command} />)

    let handled: boolean | undefined
    act(() => {
      handled = ref.current?.onKeyDown({ event: makeKeyEvent('Tab') })
    })

    expect(handled).toBe(false)
    // Selection unchanged
    expect(screen.getByText('Alpha')).toHaveAttribute('aria-selected', 'true')
  })

  it('has no a11y violations', async () => {
    const command = vi.fn()
    const { container } = render(<SuggestionList items={sampleItems} command={command} />)

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  // -- Touch target spec matches docs/UX.md "Touch Target Sizing" --------

  it('list items declare both coarse:min-h-(--touch-target) and touch-target classes', async () => {
    const command = vi.fn()
    const { container } = render(<SuggestionList items={sampleItems} command={command} />)

    // Every option carries the documented coarse-pointer 44px floor verbatim
    // *and* keeps the `touch-target` utility for any other styling it provides.
    const options = screen.getAllByRole('option')
    expect(options.length).toBeGreaterThan(0)
    for (const option of options) {
      expect(option.className).toContain('coarse:min-h-(--touch-target)')
      expect(option.className).toContain('touch-target')
    }

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('scrolls the selected item into view on keyboard navigation', () => {
    const ref = createRef<SuggestionListRef>()
    const command = vi.fn()
    render(<SuggestionList ref={ref} items={sampleItems} command={command} />)

    // Mock scrollIntoView on all option elements
    const options = screen.getAllByRole('option')
    const scrollSpies = options.map((option) => {
      const spy = vi.fn()
      option.scrollIntoView = spy
      return spy
    })

    // ArrowDown → Beta becomes selected
    act(() => {
      ref.current?.onKeyDown({ event: makeKeyEvent('ArrowDown') })
    })

    // The newly selected item (Beta) should have scrollIntoView called
    expect(scrollSpies[1]).toHaveBeenCalledWith({ block: 'nearest' })
  })

  // -- ARIA label ---------------------------------------------------------------

  it('renders default aria-label "Suggestions" on the listbox when no label prop is passed', () => {
    const command = vi.fn()
    render(<SuggestionList items={sampleItems} command={command} />)

    const listbox = screen.getByRole('listbox')
    expect(listbox).toHaveAttribute('aria-label', 'Suggestions')
  })

  it('renders custom aria-label on the listbox when label prop is provided', () => {
    const command = vi.fn()
    render(<SuggestionList items={sampleItems} command={command} label="Tags" />)

    const listbox = screen.getByRole('listbox')
    expect(listbox).toHaveAttribute('aria-label', 'Tags')
  })

  // -- Empty state hardening ---------------------------------------------------

  it('onKeyDown returns false for all keys when items are empty', () => {
    const ref = createRef<SuggestionListRef>()
    const command = vi.fn()
    render(<SuggestionList ref={ref} items={[]} command={command} />)

    for (const key of ['ArrowUp', 'ArrowDown', 'Enter']) {
      let handled: boolean | undefined
      act(() => {
        handled = ref.current?.onKeyDown({ event: makeKeyEvent(key) })
      })
      expect(handled).toBe(false)
    }

    expect(command).not.toHaveBeenCalled()
  })

  it('"No results" element has status role and aria-live="polite"', () => {
    const command = vi.fn()
    render(<SuggestionList items={[]} command={command} />)

    const el = screen.getByRole('status')
    expect(el).toHaveTextContent('No results')
    expect(el).toHaveAttribute('aria-live', 'polite')
  })

  // -- Popup animation --------------------------------------------------

  it('popup container has "suggestion-list" class for CSS animation', () => {
    const command = vi.fn()
    const { container } = render(<SuggestionList items={sampleItems} command={command} />)

    // The animation/popover shell class is applied to the outer popup container
    // (ancestor of the listbox). moved the inner list inside a ScrollArea
    // so the animation now lives on the outer shell rather than the listbox.
    const popup = container.querySelector('.suggestion-list')
    expect(popup).toBeInTheDocument()

    // Sanity: the listbox is inside the popup shell.
    const listbox = screen.getByRole('listbox')
    expect(popup).toContainElement(listbox)
  })

  // -- ScrollArea wrapper replaces bare overflow-y-auto -----------------

  it('wraps the list in a ScrollArea (no bare overflow-y-auto)', () => {
    const command = vi.fn()
    const { container } = render(<SuggestionList items={sampleItems} command={command} />)

    // The list is rendered inside a ScrollArea viewport (Radix primitive).
    const viewport = container.querySelector('[data-slot="scroll-area-viewport"]')
    expect(viewport).toBeInTheDocument()

    // The listbox role lives on a child of the viewport.
    const listbox = screen.getByRole('listbox')
    expect(viewport).toContainElement(listbox)

    // No element should carry a bare `overflow-y-auto` class anymore.
    const anyOverflowY = container.querySelector('.overflow-y-auto')
    expect(anyOverflowY).toBeNull()
  })

  it('keeps the scroll wrapper at viewport width so a long breadcrumb truncates instead of clipping', () => {
    const { container } = render(<SuggestionList items={sampleItems} command={vi.fn()} />)

    expect(container.querySelector('[data-slot="scroll-area-viewport"]')).toHaveClass(
      '[&>div]:!block',
    )
  })

  it('gives the list and the empty state one fixed width so the popup does not resize while typing', () => {
    const { container, rerender } = render(<SuggestionList items={sampleItems} command={vi.fn()} />)
    expect(container.querySelector('.suggestion-list')).toHaveClass('w-[22rem]')

    rerender(<SuggestionList items={[]} command={vi.fn()} />)
    expect(container.querySelector('.suggestion-empty')).toHaveClass('w-[22rem]')
  })

  it('keyboard navigation still scrolls the selected item into view under ScrollArea', () => {
    const ref = createRef<SuggestionListRef>()
    const command = vi.fn()
    render(<SuggestionList ref={ref} items={sampleItems} command={command} />)

    const options = screen.getAllByRole('option')
    const scrollSpies = options.map((option) => {
      const spy = vi.fn()
      option.scrollIntoView = spy
      return spy
    })

    act(() => {
      ref.current?.onKeyDown({ event: makeKeyEvent('ArrowDown') })
    })

    // scrollIntoView is called on the newly selected option. The browser
    // resolves the nearest scroll container — the ScrollArea viewport — on its
    // own; the component doesn't need to identify the scrolling ancestor.
    expect(scrollSpies[1]).toHaveBeenCalledWith({ block: 'nearest' })
  })

  // -- "Create new" prominence ------------------------------------------

  it('"Create new" item renders a Plus SVG icon with text-primary class', () => {
    const command = vi.fn()
    const items: PickerItem[] = [
      { id: '1', label: 'Existing Page' },
      { id: 'create-new', label: 'My New Page', isCreate: true },
    ]

    render(<SuggestionList items={items} command={command} />)

    const createBtn = screen.getAllByRole('option')[1] as HTMLElement

    // Should contain an SVG (lucide Plus icon) with text-primary
    const svgIcon = createBtn.querySelector('svg.text-primary')
    expect(svgIcon).toBeInTheDocument()
  })

  // -- Category grouping and icons --------------------------------------

  it('renders category headers when items have categories', () => {
    const command = vi.fn()
    const items: PickerItem[] = [
      { id: '1', label: 'TODO', category: 'slashCommand.categories.tasks' },
      { id: '2', label: 'DOING', category: 'slashCommand.categories.tasks' },
      { id: '3', label: 'DATE', category: 'slashCommand.categories.dates' },
    ]

    render(<SuggestionList items={items} command={command} />)

    const categoryHeaders = screen.getAllByTestId('suggestion-category')
    expect(categoryHeaders).toHaveLength(2)
    expect(categoryHeaders[0]).toHaveTextContent('Tasks')
    expect(categoryHeaders[1]).toHaveTextContent('Dates')
  })

  it('each category names its group of options, with no a11y violations', async () => {
    const command = vi.fn()
    const items: PickerItem[] = [
      { id: '1', label: 'TODO', category: 'slashCommand.categories.tasks' },
      { id: '2', label: 'DATE', category: 'slashCommand.categories.dates' },
    ]

    const { container } = render(<SuggestionList items={items} command={command} />)

    // A listbox owns options and groups of options only: a heading in it is
    // not one (`aria-required-children`), so the category is the group's name.
    expect(screen.getByRole('group', { name: 'Tasks' })).toContainElement(
      screen.getByRole('option', { name: 'TODO' }),
    )
    expect(screen.getByRole('group', { name: 'Dates' })).toContainElement(
      screen.getByRole('option', { name: 'DATE' }),
    )
    // Keyboard nav only iterates the interactive `role="option"` items.
    for (const header of screen.getAllByTestId('suggestion-category')) {
      expect(header).not.toHaveAttribute('tabindex')
    }
    expect(await axe(container)).toHaveNoViolations()
  })

  it('keyboard nav skips category headers and only iterates option items', () => {
    const ref = createRef<SuggestionListRef>()
    const command = vi.fn()
    const items: PickerItem[] = [
      { id: '1', label: 'TODO', category: 'slashCommand.categories.tasks' },
      { id: '2', label: 'DATE', category: 'slashCommand.categories.dates' },
    ]

    render(<SuggestionList ref={ref} items={items} command={command} />)

    // First option selected by default; ArrowDown moves directly to the second
    // option, never lingering on the heading between groups.
    expect(screen.getByText('TODO')).toHaveAttribute('aria-selected', 'true')

    act(() => {
      ref.current?.onKeyDown({ event: makeKeyEvent('ArrowDown') })
    })

    expect(screen.getByText('DATE')).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('TODO')).toHaveAttribute('aria-selected', 'false')

    // Wrap back to first — still skipping headings.
    act(() => {
      ref.current?.onKeyDown({ event: makeKeyEvent('ArrowDown') })
    })

    expect(screen.getByText('TODO')).toHaveAttribute('aria-selected', 'true')
  })

  it('renders icons inline before item labels', () => {
    const command = vi.fn()
    const MockIcon = ({ className }: { className?: string | undefined }) => (
      <svg data-testid="mock-icon" className={className} />
    )
    const items: PickerItem[] = [
      { id: '1', label: 'TODO', icon: MockIcon, category: 'slashCommand.categories.tasks' },
    ]

    render(<SuggestionList items={items} command={command} />)

    const icon = screen.getByTestId('mock-icon')
    expect(icon).toBeInTheDocument()
    const cls = icon.getAttribute('class') ?? ''
    expect(cls).toContain('h-4')
    expect(cls).toContain('w-4')
    expect(cls).toContain('text-muted-foreground')
  })

  it('does not show empty category headers when filtering removes all items in a group', () => {
    const command = vi.fn()
    // Simulate a filtered result where only "Tasks" items match
    const items: PickerItem[] = [
      { id: '1', label: 'TODO', category: 'slashCommand.categories.tasks' },
    ]

    render(<SuggestionList items={items} command={command} />)

    const categoryHeaders = screen.getAllByTestId('suggestion-category')
    expect(categoryHeaders).toHaveLength(1)
    expect(categoryHeaders[0]).toHaveTextContent('Tasks')
    // "Dates" category should not appear at all
    expect(screen.queryByText('Dates')).not.toBeInTheDocument()
  })

  it('keyboard navigation works across category groups', () => {
    const ref = createRef<SuggestionListRef>()
    const command = vi.fn()
    const items: PickerItem[] = [
      { id: '1', label: 'TODO', category: 'slashCommand.categories.tasks' },
      { id: '2', label: 'DATE', category: 'slashCommand.categories.dates' },
      { id: '3', label: 'LINK', category: 'slashCommand.categories.references' },
    ]

    render(<SuggestionList ref={ref} items={items} command={command} />)

    // First item selected by default
    const options = screen.getAllByRole('option')
    expect(options[0]).toHaveAttribute('aria-selected', 'true')

    // ArrowDown moves to next item across categories
    act(() => {
      ref.current?.onKeyDown({ event: makeKeyEvent('ArrowDown') })
    })
    expect(options[1]).toHaveAttribute('aria-selected', 'true')

    // ArrowDown again
    act(() => {
      ref.current?.onKeyDown({ event: makeKeyEvent('ArrowDown') })
    })
    expect(options[2]).toHaveAttribute('aria-selected', 'true')

    // Enter selects the item
    act(() => {
      ref.current?.onKeyDown({ event: makeKeyEvent('Enter') })
    })
    expect(command).toHaveBeenCalledWith(items[2])
  })

  it('the arrow keys walk the rows as drawn when a category comes back later in the list', () => {
    const ref = createRef<SuggestionListRef>()
    const command = vi.fn()
    const items: PickerItem[] = [
      { id: '1', label: 'TODO', category: 'slashCommand.categories.tasks' },
      { id: '2', label: 'DATE', category: 'slashCommand.categories.dates' },
      { id: '3', label: 'DONE', category: 'slashCommand.categories.tasks' },
      { id: '4', label: 'DUE', category: 'slashCommand.categories.dates' },
    ]
    render(<SuggestionList ref={ref} items={items} command={command} />)
    const options = screen.getAllByRole('option')
    expect(options.map((o) => o.textContent)).toEqual(['TODO', 'DONE', 'DATE', 'DUE'])

    for (const [i, id] of ['3', '2', '4'].entries()) {
      act(() => {
        ref.current?.onKeyDown({ event: makeKeyEvent('ArrowDown') })
      })
      expect(options[i + 1]).toHaveAttribute('aria-selected', 'true')
      act(() => {
        ref.current?.onKeyDown({ event: makeKeyEvent('Enter') })
      })
      expect(command.mock.lastCall?.[0].id).toBe(id)
    }
  })

  it('renders separator between category groups but not before the first group', () => {
    const command = vi.fn()
    const items: PickerItem[] = [
      { id: '1', label: 'TODO', category: 'slashCommand.categories.tasks' },
      { id: '2', label: 'DATE', category: 'slashCommand.categories.dates' },
      { id: '3', label: 'CODE', category: 'slashCommand.categories.structure' },
    ]

    const { container } = render(<SuggestionList items={items} command={command} />)

    // A rule between groups (2 for 3 groups), drawn only: a separator is no child of a listbox.
    expect(container.querySelectorAll('[data-slot="separator"]')).toHaveLength(2)
    expect(screen.queryByRole('separator')).not.toBeInTheDocument()
  })

  it('does not render category headers for items without categories', () => {
    const command = vi.fn()
    // Plain items without categories (like tag picker items)
    render(<SuggestionList items={sampleItems} command={command} />)

    expect(screen.queryByTestId('suggestion-category')).not.toBeInTheDocument()
    expect(screen.queryByRole('separator')).not.toBeInTheDocument()
  })

  // -- Breadcrumbs -------------------------------------------------------

  it('renders breadcrumb text below the label when present', () => {
    const command = vi.fn()
    const items: PickerItem[] = [{ id: '1', label: 'standup', breadcrumb: 'work / meetings' }]

    render(<SuggestionList items={items} command={command} />)

    expect(screen.getByText('standup')).toBeInTheDocument()
    const breadcrumb = screen.getByTestId('suggestion-breadcrumb')
    expect(breadcrumb).toBeInTheDocument()
    expect(breadcrumb).toHaveTextContent('work / meetings')
    expect(breadcrumb.className).toContain('text-xs')
    expect(breadcrumb.className).toContain('text-muted-foreground')
  })

  it('does not render breadcrumb when not present', () => {
    const command = vi.fn()
    const items: PickerItem[] = [{ id: '1', label: 'Simple Item' }]

    render(<SuggestionList items={items} command={command} />)

    expect(screen.getByText('Simple Item')).toBeInTheDocument()
    expect(screen.queryByTestId('suggestion-breadcrumb')).not.toBeInTheDocument()
  })

  it('renders icon with breadcrumb together', () => {
    const command = vi.fn()
    const MockIcon = ({ className }: { className?: string | undefined }) => (
      <svg data-testid="breadcrumb-icon" className={className} />
    )
    const items: PickerItem[] = [
      { id: '1', label: 'standup', breadcrumb: 'work / meetings', icon: MockIcon },
    ]

    render(<SuggestionList items={items} command={command} />)

    expect(screen.getByTestId('breadcrumb-icon')).toBeInTheDocument()
    expect(screen.getByText('standup')).toBeInTheDocument()
    expect(screen.getByTestId('suggestion-breadcrumb')).toHaveTextContent('work / meetings')
  })

  // -- Descriptions (the slash menu) -------------------------------------

  // A slash command is its name, then what it does, muted; a screen
  // reader still hears the one sentence the row used to be.
  it('renders a description muted after the name, read as "name — description"', async () => {
    const command = vi.fn()
    const items: PickerItem[] = [{ id: 'todo', label: 'TODO', description: 'Mark as to-do' }]

    const { container } = render(<SuggestionList items={items} command={command} />)

    const option = screen.getByRole('option')
    expect(option).toHaveAccessibleName('TODO — Mark as to-do')
    const description = screen.getByTestId('suggestion-description')
    expect(description).toHaveTextContent(/^Mark as to-do$/)
    expect(description.className).toContain('text-muted-foreground')
    expect(await axe(container)).toHaveNoViolations()
  })

  it('renders no description node for an item without one', () => {
    const command = vi.fn()
    render(<SuggestionList items={[{ id: '1', label: 'Heading 4' }]} command={command} />)

    expect(screen.getByRole('option')).toHaveAccessibleName('Heading 4')
    expect(screen.queryByTestId('suggestion-description')).not.toBeInTheDocument()
  })

  // -- Truncated labels and breadcrumbs reveal their full text ---------

  it('truncates the label of an item with a breadcrumb with its full text', () => {
    const command = vi.fn()
    const items: PickerItem[] = [
      { id: '1', label: 'work/2024/q1/very-long-name', breadcrumb: 'workspace / personal' },
    ]

    render(<SuggestionList items={items} command={command} />)

    const labelEl = screen.getByText('work/2024/q1/very-long-name')
    expect(labelEl).toHaveAttribute('data-slot', 'truncated-text')
  })

  it('truncates the breadcrumb with its full text', () => {
    const command = vi.fn()
    const items: PickerItem[] = [
      { id: '1', label: 'standup', breadcrumb: 'workspace / team / very / deep / path' },
    ]

    render(<SuggestionList items={items} command={command} />)

    const breadcrumb = screen.getByTestId('suggestion-breadcrumb')
    expect(breadcrumb).toHaveAttribute('data-slot', 'truncated-text')
    expect(breadcrumb).toHaveTextContent('workspace / team / very / deep / path')
  })

  it("truncates an emoji item's shortcode with its full text", () => {
    const command = vi.fn()
    const items: PickerItem[] = [{ id: '1', label: 'grinning_face', emoji: '😀' }]

    render(<SuggestionList items={items} command={command} />)

    expect(screen.getByText(':grinning_face')).toHaveAttribute('data-slot', 'truncated-text')
  })

  it('does not add title attribute to items without a breadcrumb', () => {
    const command = vi.fn()
    const items: PickerItem[] = [{ id: '1', label: 'simple label' }]

    render(<SuggestionList items={items} command={command} />)

    // The label is rendered inline (no breadcrumb structure). It must not
    // carry a stray `title`.
    const labelEl = screen.getByText('simple label')
    expect(labelEl).not.toHaveAttribute('title')
  })

  // =========================================================================
  // Home/End and PageUp/PageDown keyboard navigation
  // =========================================================================

  it('Home key moves selection to first item, End to last via imperative ref', () => {
    const ref = createRef<SuggestionListRef>()
    const command = vi.fn()
    render(<SuggestionList ref={ref} items={sampleItems} command={command} />)

    // Move to last item
    act(() => {
      ref.current?.onKeyDown({ event: makeKeyEvent('ArrowDown') })
    })
    act(() => {
      ref.current?.onKeyDown({ event: makeKeyEvent('ArrowDown') })
    })
    expect(screen.getByText('Gamma')).toHaveAttribute('aria-selected', 'true')

    // Home should go to first
    act(() => {
      const handled = ref.current?.onKeyDown({ event: makeKeyEvent('Home') })
      expect(handled).toBe(true)
    })
    expect(screen.getByText('Alpha')).toHaveAttribute('aria-selected', 'true')

    // End should go to last
    act(() => {
      const handled = ref.current?.onKeyDown({ event: makeKeyEvent('End') })
      expect(handled).toBe(true)
    })
    expect(screen.getByText('Gamma')).toHaveAttribute('aria-selected', 'true')
  })

  it('PageDown/PageUp navigate through items via imperative ref', () => {
    const ref = createRef<SuggestionListRef>()
    const command = vi.fn()
    const manyItems: PickerItem[] = Array.from({ length: 15 }, (_, i) => ({
      id: String(i),
      label: `Item ${i}`,
    }))
    render(<SuggestionList ref={ref} items={manyItems} command={command} />)

    // First item selected by default
    expect(screen.getByText('Item 0')).toHaveAttribute('aria-selected', 'true')

    // PageDown should jump forward by 10
    act(() => {
      const handled = ref.current?.onKeyDown({ event: makeKeyEvent('PageDown') })
      expect(handled).toBe(true)
    })
    expect(screen.getByText('Item 10')).toHaveAttribute('aria-selected', 'true')

    // PageUp should jump back by 10
    act(() => {
      const handled = ref.current?.onKeyDown({ event: makeKeyEvent('PageUp') })
      expect(handled).toBe(true)
    })
    expect(screen.getByText('Item 0')).toHaveAttribute('aria-selected', 'true')
  })

  // -- Create-new row matches the clean `[[` list look -------------------------

  it('"Create new" row drops the heavy left-accent bar + accent background', () => {
    const command = vi.fn()
    const items: PickerItem[] = [
      { id: '1', label: 'Existing Page' },
      { id: 'create-new', label: 'My New Page', isCreate: true },
    ]

    render(<SuggestionList items={items} command={command} />)

    const createBtn = screen.getAllByRole('option')[1] as HTMLElement
    // Mid-list create row keeps a subtle top divider only.
    expect(createBtn.className).toContain('border-t')
    expect(createBtn.className).not.toContain('border-l-2')
    expect(createBtn.className).not.toContain('border-l-primary')
    expect(createBtn.className).not.toContain('bg-accent/15')
    // The create affordance is still identifiable by its Plus icon + label.
    expect(createBtn.querySelector('svg.text-primary')).toBeInTheDocument()
    expect(createBtn).toHaveTextContent('Create My New Page')
  })

  it('non-create items do NOT receive any create-row accent classes', () => {
    const command = vi.fn()
    const items: PickerItem[] = [
      { id: '1', label: 'Existing Page' },
      { id: 'create-new', label: 'My New Page', isCreate: true },
    ]

    render(<SuggestionList items={items} command={command} />)

    const existingBtn = screen.getAllByRole('option')[0] as HTMLElement
    expect(existingBtn.className).not.toContain('border-l-primary')
    expect(existingBtn.className).not.toContain('bg-accent/15')
  })

  // -- Context-aware empty state ---------------------------------------

  it('empty state for `[[` trigger says to type a name for a page', () => {
    const command = vi.fn()
    render(<SuggestionList items={[]} command={command} triggerChar="[[" />)

    expect(screen.getByRole('status')).toHaveTextContent('Type a name to link a page or make one')
  })

  it('empty state for `@` trigger says to type a name for a tag', () => {
    const command = vi.fn()
    render(<SuggestionList items={[]} command={command} triggerChar="@" />)

    expect(screen.getByRole('status')).toHaveTextContent('Type a name to make a tag')
  })

  it('empty state for `((` trigger explains block refs need an existing block', () => {
    const command = vi.fn()
    render(<SuggestionList items={[]} command={command} triggerChar="((" />)

    expect(screen.getByRole('status')).toHaveTextContent(
      'No results — block references can only point at existing blocks',
    )
  })

  it('empty state for `((` below the 2-char threshold shows the keep-typing hint (#213 PR 2)', () => {
    const command = vi.fn()
    const { rerender } = render(
      <SuggestionList items={[]} command={command} triggerChar="((" query="a" />,
    )
    expect(screen.getByRole('status')).toHaveTextContent('Type at least 2 characters to search')

    // Mirrors the resolver's trailing-')' strip: "a))" normalises to "a".
    rerender(<SuggestionList items={[]} command={command} triggerChar="((" query="a))" />)
    expect(screen.getByRole('status')).toHaveTextContent('Type at least 2 characters to search')

    // Empty / whitespace-only queries are also below threshold (picker just opened).
    rerender(<SuggestionList items={[]} command={command} triggerChar="((" query="" />)
    expect(screen.getByRole('status')).toHaveTextContent('Type at least 2 characters to search')
    rerender(<SuggestionList items={[]} command={command} triggerChar="((" query="  " />)
    expect(screen.getByRole('status')).toHaveTextContent('Type at least 2 characters to search')
  })

  it('empty state for `((` at/above the threshold shows the no-match message, not the hint (#213 PR 2)', () => {
    const command = vi.fn()
    render(<SuggestionList items={[]} command={command} triggerChar="((" query="abc" />)
    expect(screen.getByRole('status')).toHaveTextContent(
      'No results — block references can only point at existing blocks',
    )
  })

  it('empty state for unmapped triggers (e.g. "/", "::") falls back to "No results"', () => {
    const command = vi.fn()
    const { rerender } = render(<SuggestionList items={[]} command={command} triggerChar="/" />)
    expect(screen.getByRole('status')).toHaveTextContent('No results')
    expect(screen.getByRole('status').textContent).toBe('No results')

    rerender(<SuggestionList items={[]} command={command} triggerChar="::" />)
    expect(screen.getByRole('status').textContent).toBe('No results')
  })

  it('empty state with no triggerChar prop falls back to "No results"', () => {
    const command = vi.fn()
    render(<SuggestionList items={[]} command={command} />)
    expect(screen.getByRole('status').textContent).toBe('No results')
  })

  // -- Inline keyboard hint footer -------------------------------------

  it('renders an aria-hidden footer with navigate/select/close hints', () => {
    const command = vi.fn()
    render(<SuggestionList items={sampleItems} command={command} />)

    const footer = screen.getByTestId('suggestion-list-footer')
    expect(footer).toBeInTheDocument()
    expect(footer).toHaveAttribute('aria-hidden', 'true')
    expect(footer).toHaveTextContent('↑↓ navigate')
    // D6: Tab also confirms the highlighted item, so the footer now
    // advertises both Enter (↵) and Tab (⇥).
    expect(footer).toHaveTextContent('↵ or ⇥ select')
    expect(footer).toHaveTextContent('Esc to close')
  })

  // -- Keyboard-only on touch ------------------------------------------

  it('a touch screen with no hardware keyboard shows no key footer and no shortcut chips', () => {
    vi.mocked(useIsTouch).mockReturnValue(true)
    render(
      <SuggestionList
        items={[{ id: 'bold', label: 'BOLD', keys: 'Ctrl + B' }]}
        command={vi.fn()}
      />,
    )
    expect(screen.queryByTestId('suggestion-list-footer')).not.toBeInTheDocument()
    expect(screen.queryByTestId('suggestion-shortcut-bold')).not.toBeInTheDocument()
  })

  it('a touch screen gets the key footer and chips back once a hardware key is pressed', () => {
    vi.mocked(useIsTouch).mockReturnValue(true)
    render(
      <SuggestionList
        items={[{ id: 'bold', label: 'BOLD', keys: 'Ctrl + B' }]}
        command={vi.fn()}
      />,
    )
    act(() => {
      document.dispatchEvent(makeKeyEvent('a'))
    })
    expect(screen.getByTestId('suggestion-list-footer')).toBeInTheDocument()
    expect(screen.getByTestId('suggestion-shortcut-bold')).toBeInTheDocument()
  })

  // -- #1007: hover state matches the canonical context-menu token ------------

  it('selected row uses the canonical full accent token (#1007)', () => {
    const command = vi.fn()
    render(<SuggestionList items={sampleItems} command={command} />)
    const selected = screen.getAllByRole('option')[0] as HTMLElement
    expect(selected).toHaveAttribute('aria-selected', 'true')
    expect(selected.className).toContain('bg-accent')
    expect(selected.className).toContain('text-accent-foreground')
  })

  it('unselected rows use the canonical full hover token, not a muted opacity (#1007)', () => {
    const command = vi.fn()
    render(<SuggestionList items={sampleItems} command={command} />)
    const unselected = screen.getAllByRole('option')[1] as HTMLElement
    expect(unselected).toHaveAttribute('aria-selected', 'false')
    expect(unselected.className).toContain('hover:bg-accent')
    expect(unselected.className).toContain('hover:text-accent-foreground')
    // The old muted `hover:bg-accent/50` divergence must be gone.
    expect(unselected.className).not.toContain('hover:bg-accent/50')
  })

  // -- #1009: list scales up on coarse pointers -------------------------------

  it('scales the list text up on coarse pointers so label/breadcrumb/kbd grow in lockstep (#1009)', () => {
    const command = vi.fn()
    render(<SuggestionList items={sampleItems} command={command} />)
    const list = screen.getByTestId('suggestion-list')
    expect(list.className).toContain('coarse:text-base')
  })

  // -- #211: per-row keyboard shortcut chips -----------------------------

  describe('per-row keyboard shortcut (#211)', () => {
    const originalPlatform = navigator.platform
    function setPlatform(value: string): void {
      Object.defineProperty(navigator, 'platform', { value, configurable: true })
      __resetPlatformCacheForTests()
    }
    afterEach(() => {
      setPlatform(originalPlatform)
    })
    /** The catalog's `Ctrl` is the platform mod key. */
    const MOD_BY_PLATFORM = [
      ['Linux x86_64', 'Ctrl+', 'Shift+'],
      ['Win32', 'Ctrl+', 'Shift+'],
      ['MacIntel', '⌘', '⇧'],
    ] as const
    const chipTexts = (testId: string): string[] =>
      Array.from(screen.getByTestId(testId).querySelectorAll('kbd')).map((k) => k.textContent ?? '')

    it.each(MOD_BY_PLATFORM)(
      'renders a static `keys` chord as a keycap (Bold/Italic have no catalog id) on %s',
      (platform, mod) => {
        setPlatform(platform)
        const command = vi.fn()
        render(
          <SuggestionList
            items={[{ id: 'bold', label: 'BOLD', keys: 'Ctrl + B' }]}
            command={command}
          />,
        )
        const chip = screen.getByTestId('suggestion-shortcut-bold')
        expect(chip).toBeInTheDocument()
        expect(chip).toHaveAttribute('aria-hidden', 'true')
        expect(chipTexts('suggestion-shortcut-bold')).toEqual([`${mod}B`])
      },
    )

    it.each(MOD_BY_PLATFORM)(
      'resolves a live `shortcutId` from the keyboard catalog on %s',
      (platform, mod, shift) => {
        setPlatform(platform)
        const command = vi.fn()
        // `strikethrough` defaults to Ctrl + Shift + S in the catalog.
        render(
          <SuggestionList
            items={[{ id: 'strike', label: 'STRIKE', shortcutId: 'strikethrough' }]}
            command={command}
          />,
        )
        expect(chipTexts('suggestion-shortcut-strike')).toEqual([`${mod}${shift}S`])
      },
    )

    it('prefers `shortcutId` over `keys` when both are set', () => {
      const command = vi.fn()
      render(
        <SuggestionList
          items={[{ id: 'code-mark', label: 'CODE', shortcutId: 'inlineCode', keys: 'Ctrl + Z' }]}
          command={command}
        />,
      )
      const chip = screen.getByTestId('suggestion-shortcut-code-mark')
      // inlineCode = Ctrl + Shift + K; the stray `keys: Ctrl + Z` must be ignored.
      expect(chip).toHaveTextContent('K')
      expect(chip).not.toHaveTextContent('Z')
    })

    it('renders no shortcut chip for items without keys/shortcutId', () => {
      const command = vi.fn()
      render(<SuggestionList items={[{ id: 'plain', label: 'Plain' }]} command={command} />)
      expect(screen.queryByTestId('suggestion-shortcut-plain')).not.toBeInTheDocument()
    })
  })
})
