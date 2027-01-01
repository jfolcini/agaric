/**
 * Tests for BlockListItem component.
 *
 * Validates:
 *  1. Renders truncated content text
 *  2. Renders metadata slot before content
 *  3. Renders breadcrumb with PageLink
 *  5. Hides breadcrumb when pageId is null/undefined
 *  6. Calls onClick handler on click
 *  7. Calls onKeyDown handler on keydown
 *  8. Applies custom className to li
 *  9. Applies contentClassName and breadcrumbClassName
 * 10. Applies data-testid via testId prop
 * 11. Uses custom contentMaxLength and emptyContentFallback
 * 12. Names the page with nothing before it
 * 13. Shows fallback for null/empty content
 * 14. A11y: li has tabIndex=0 for keyboard navigation
 * 15. A11y audit passes (axe)
 */

import { invoke } from '@tauri-apps/api/core'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { cloneElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

const mockNavigateToPage = vi.fn()
// The commands a row writes its dates and priority with, answering with the
// `{ status, data }` envelope the production `unwrap` reads.
const mockGetBlock = vi.fn()
const mockSet = vi.fn()
vi.mock('@/lib/bindings', async () => {
  const actual = await vi.importActual<typeof import('@/lib/bindings')>('@/lib/bindings')
  return {
    ...actual,
    commands: {
      ...actual.commands,
      getBlock: (...args: unknown[]) => mockGetBlock(...args),
      setPropertyBatch: (...args: unknown[]) => mockSet(...args),
    },
  }
})

// Mock Calendar to hold its props, for simulated date selection. By element: each date chip of a
// row has a calendar too, and the last to load is any of them.
interface CalendarProps {
  onSelect?: (day: Date | undefined) => void
  selected?: Date
  month?: Date
  weekStartsOn?: number
}
const mockCalendarProps = new WeakMap<Element, CalendarProps>()
vi.mock('@/components/ui/calendar', () => ({
  Calendar: (props: CalendarProps) => (
    <div
      ref={(el) => {
        if (el) mockCalendarProps.set(el, props)
      }}
      data-testid="mock-calendar"
    >
      Calendar
    </div>
  ),
}))

// Mock Popover components — render children inline, controlled by open prop
vi.mock('@/components/ui/popover', () => ({
  Popover: ({
    children,
    open,
    onOpenChange: _onOpenChange,
  }: {
    children: React.ReactNode
    open?: boolean
    onOpenChange?: (open: boolean) => void
  }) => (
    <div data-testid="popover" data-open={String(!!open)}>
      {children}
    </div>
  ),
  PopoverTrigger: ({
    children,
    asChild: _asChild,
  }: {
    children: React.ReactNode
    asChild?: boolean
    // A trigger hands its child an `onClick`, by which a date chip knows it is a button.
  }) =>
    cloneElement(children as React.ReactElement<{ onClick: () => void }>, { onClick: () => {} }),
  PopoverContent: ({
    children,
    onKeyDown,
  }: {
    children: React.ReactNode
    align?: string
    className?: string
    onClick?: (e: React.MouseEvent) => void
    onKeyDown?: (e: React.KeyboardEvent) => void
  }) => (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- stands for the popover
    <div data-testid="popover-content" onKeyDown={onKeyDown}>
      {children}
    </div>
  ),
}))

vi.mock('@/components/RichContentRenderer', () => ({
  renderRichContent: vi.fn((markdown: string) => markdown),
}))

vi.mock('@/hooks/useRichContentCallbacks', () => ({
  useRichContentCallbacks: vi.fn(() => ({
    resolveBlockTitle: vi.fn((id: string) => (id === 'PAGE1' ? 'My Page' : undefined)),
    resolveBlockStatus: vi.fn(() => 'active' as const),
    resolveTagName: vi.fn((id: string) => (id === 'TAG1' ? 'project' : undefined)),
    resolveTagStatus: vi.fn(() => 'active' as const),
  })),
  useTagClickHandler: vi.fn(() => vi.fn()),
}))

vi.mock('@/components/pages/PageLink', () => ({
  PageLink: ({ pageId, title, children }: PageLinkProps) => (
    <span
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- test mock mirrors PageLink's ARIA link role (a span, not an anchor)
      role="link"
      tabIndex={0}
      data-testid={`page-link-${pageId}`}
      onClick={(e) => {
        e.stopPropagation()
        mockNavigateToPage(pageId, title)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') mockNavigateToPage(pageId, title)
      }}
    >
      {children ?? title}
    </span>
  ),
}))

import { toast } from 'sonner'

import { makeBlock, makeBlockRow } from '@/__tests__/fixtures'
import { stubInvoke } from '@/__tests__/helpers/invoke'
import { CTRL_Q, keyReachesWindow } from '@/__tests__/helpers/keys'
import { BlockListItem, type BlockListItemProps } from '@/components/editor/BlockListItem'
import type { PageLinkProps } from '@/components/pages/PageLink'
import { renderRichContent } from '@/components/RichContentRenderer'
import { SidePaneProvider, useSidePane } from '@/hooks/useSidePane'
import { dayFromToday, formatFullDate, nextWeekDay } from '@/lib/date-utils'
import { t } from '@/lib/i18n'
import { useTabsStore } from '@/stores/tabs'
import { latestUndoEntry, useUndoStore } from '@/stores/undo'

/** The calendar of the row's reschedule button, once it has loaded. */
async function rescheduleCalendar(): Promise<CalendarProps | undefined> {
  const popover = screen.getByTestId('reschedule-btn').closest('[data-testid="popover"]')
  return mockCalendarProps.get(await within(popover as HTMLElement).findByTestId('mock-calendar'))
}

function defaultProps(overrides: Partial<BlockListItemProps> = {}): BlockListItemProps {
  return {
    content: 'Test block content',
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  useUndoStore.setState({ pages: new Map() })
  mockGetBlock.mockReset()
  mockSet.mockReset()
  mockSet.mockResolvedValue({ status: 'ok', data: { updated: 1, op_refs: [] } })
  localStorage.clear()
})

describe('BlockListItem', () => {
  afterEach(() => {
    localStorage.clear()
  })

  it.each(['a middle click', 'Ctrl+click'])(
    '%s on the row opens its page in a background tab, on its block (#8049)',
    async (how) => {
      useTabsStore.setState({
        tabs: [{ id: '0', pageStack: [], label: '' }],
        activeTabIndex: 0,
      })
      const onClick = vi.fn()
      render(
        <ul>
          <BlockListItem
            {...defaultProps({ onClick, blockId: 'B1', pageId: 'PAGE1', pageTitle: 'My Page' })}
          />
        </ul>,
      )
      const row = screen.getByText('Test block content')
      if (how === 'Ctrl+click') fireEvent.click(row, { ctrlKey: true })
      else await userEvent.setup().pointer({ keys: '[MouseMiddle]', target: row })

      const { tabs, activeTabIndex } = useTabsStore.getState()
      expect(tabs[1]).toMatchObject({ blockId: 'B1', pageStack: [{ pageId: 'PAGE1' }] })
      expect(activeTabIndex).toBe(0)
      expect(onClick).not.toHaveBeenCalled()
    },
  )

  it('Shift+click on the row opens its page in the side pane (#8049)', async () => {
    const onClick = vi.fn()
    function Shown() {
      return <output aria-label="Side pane">{useSidePane()?.pageId}</output>
    }
    render(
      <SidePaneProvider>
        <ul>
          <BlockListItem
            {...defaultProps({ onClick, blockId: 'B1', pageId: 'PAGE1', pageTitle: 'My Page' })}
          />
        </ul>
        <Shown />
      </SidePaneProvider>,
    )
    fireEvent.click(screen.getByText('Test block content'), { shiftKey: true })
    expect(screen.getByRole('status', { name: 'Side pane' })).toHaveTextContent('PAGE1')
    expect(onClick).not.toHaveBeenCalled()
  })

  // 1. Renders truncated content text
  it('renders truncated content text', () => {
    render(
      <ul>
        <BlockListItem {...defaultProps({ content: 'Hello world task' })} />
      </ul>,
    )

    expect(screen.getByText('Hello world task')).toBeInTheDocument()
  })

  // 3. Renders breadcrumb with PageLink
  it('renders breadcrumb with PageLink by default', () => {
    render(
      <ul>
        <BlockListItem
          {...defaultProps({
            pageId: 'PAGE1',
            pageTitle: 'My Page',
          })}
        />
      </ul>,
    )

    expect(screen.getByTestId('page-link-PAGE1')).toBeInTheDocument()
    expect(screen.getByText('My Page')).toBeInTheDocument()
  })

  it('names a page in a namespace by its own name, with the path in the tooltip (#8028)', () => {
    render(
      <ul>
        <BlockListItem
          {...defaultProps({ pageId: 'PAGE1', pageTitle: 'Private & Shared/Projects/Kitchen' })}
        />
      </ul>,
    )

    const link = screen.getByTestId('page-link-PAGE1')
    expect(link).toHaveTextContent(/^Kitchen$/)
    expect(within(link).getByTitle('Private & Shared/Projects/Kitchen')).toBeInTheDocument()
  })

  // 5. Hides breadcrumb when pageId is null/undefined
  it('hides breadcrumb when pageId is null', () => {
    render(
      <ul>
        <BlockListItem
          {...defaultProps({
            pageId: null,
            pageTitle: 'Hidden Page',
          })}
        />
      </ul>,
    )

    expect(screen.queryByText(/Hidden Page/)).not.toBeInTheDocument()
  })

  it('hides breadcrumb when pageId is undefined', () => {
    render(
      <ul>
        <BlockListItem {...defaultProps()} />
      </ul>,
    )

    // No breadcrumb span rendered at all
    const li = screen.getByRole('listitem')
    expect(li.querySelectorAll('span').length).toBe(1) // only the content span
  })

  // 6. Calls onClick handler on click
  it('calls onClick handler on click', async () => {
    const user = userEvent.setup()
    const onClick = vi.fn()

    render(
      <ul>
        <BlockListItem {...defaultProps({ onClick })} />
      </ul>,
    )

    await user.click(screen.getByRole('listitem'))
    expect(onClick).toHaveBeenCalledOnce()
  })

  // 7. Calls onKeyDown handler on keydown
  it('calls onKeyDown handler on keydown', async () => {
    const user = userEvent.setup()
    const onKeyDown = vi.fn()

    render(
      <ul>
        <BlockListItem {...defaultProps({ onKeyDown })} />
      </ul>,
    )

    const li = screen.getByRole('listitem')
    li.focus()
    await user.keyboard('{Enter}')

    expect(onKeyDown).toHaveBeenCalled()
    expect(onKeyDown.mock.calls[0]?.[0].key).toBe('Enter')
  })

  // 8. Applies custom className to li
  it('applies custom className to li', () => {
    render(
      <ul>
        <BlockListItem {...defaultProps({ className: 'custom-item hover:bg-accent/50' })} />
      </ul>,
    )

    const li = screen.getByRole('listitem')
    expect(li.className).toContain('custom-item')
    expect(li.className).toContain('hover:bg-accent/50')
    // Base classes still present
    expect(li.className).toContain('flex')
    expect(li.className).toContain('cursor-pointer')
  })

  // 9. Applies contentClassName and breadcrumbClassName
  it('applies contentClassName and breadcrumbClassName', () => {
    render(
      <ul>
        <BlockListItem
          {...defaultProps({
            pageId: 'P1',
            pageTitle: 'Page',
            contentClassName: 'my-content-class',
            breadcrumbClassName: 'my-breadcrumb-class',
          })}
        />
      </ul>,
    )

    const contentSpan = screen.getByText('Test block content')
    expect(contentSpan.className).toContain('my-content-class')
    // Base classes still present (line-clamp-2 is NOT a base class — callers
    // Opt in via contentClassName;).
    expect(contentSpan.className).toContain('text-block-sm')
    expect(contentSpan.className).not.toContain('line-clamp-2')

    const breadcrumbSpan = screen.getByText(/Page/).closest('span')
    // Go up to parent span that has the breadcrumb class (not the inner PageLink span)
    const outerBreadcrumb = breadcrumbSpan?.closest('.my-breadcrumb-class') ?? breadcrumbSpan
    expect(outerBreadcrumb?.className).toContain('my-breadcrumb-class')
  })

  // 10. Applies data-testid via testId prop
  it('applies data-testid via testId prop', () => {
    render(
      <ul>
        <BlockListItem {...defaultProps({ testId: 'my-test-id' })} />
      </ul>,
    )

    expect(screen.getByTestId('my-test-id')).toBeInTheDocument()
  })

  // 11. Full content rendering — NO built-in line-clamp
  it('renders full content without line-clamp by default', () => {
    const longContent = 'A'.repeat(50)

    render(
      <ul>
        <BlockListItem {...defaultProps({ content: longContent, contentMaxLength: 10 })} />
      </ul>,
    )

    const contentSpan = screen.getByText(longContent)
    expect(contentSpan).toBeInTheDocument()
    // Line-clamp is opt-in via contentClassName, not a base class.
    expect(contentSpan.className).not.toContain('line-clamp-2')
  })

  // Follow-up: line-clamp is still available when callers opt in
  it('applies line-clamp when caller passes contentClassName="line-clamp-2"', () => {
    render(
      <ul>
        <BlockListItem
          {...defaultProps({ content: 'pill content', contentClassName: 'line-clamp-2' })}
        />
      </ul>,
    )

    const contentSpan = screen.getByText('pill content')
    expect(contentSpan.className).toContain('line-clamp-2')
  })

  // Touch min-height on the list-item container
  it('applies touch min-height utility on the li for 44px tap targets', () => {
    render(
      <ul>
        <BlockListItem {...defaultProps()} />
      </ul>,
    )

    const li = screen.getByRole('listitem')
    // The touch-only minimum-height utility ensures embedded pills don't get clipped.
    expect(li.className).toContain('coarse:min-h-(--touch-target)')
  })

  it('shows custom emptyContentFallback for null content', () => {
    render(
      <ul>
        <BlockListItem
          {...defaultProps({
            content: null,
            emptyContentFallback: '(no content)',
          })}
        />
      </ul>,
    )

    expect(screen.getByText('(no content)')).toBeInTheDocument()
  })

  // 12. The page's name stands alone
  it('names the page with nothing before it', () => {
    render(
      <ul>
        <BlockListItem {...defaultProps({ pageId: 'P1', pageTitle: 'Arrow Page' })} />
      </ul>,
    )

    expect(screen.getByText('Arrow Page', { exact: true })).toBeInTheDocument()
  })

  // 13. Shows fallback for null/empty content
  it('shows default "(empty)" for null content', () => {
    render(
      <ul>
        <BlockListItem {...defaultProps({ content: null })} />
      </ul>,
    )

    expect(screen.getByText('(empty)')).toBeInTheDocument()
  })

  it('shows default "(empty)" for empty string content', () => {
    render(
      <ul>
        <BlockListItem {...defaultProps({ content: '' })} />
      </ul>,
    )

    expect(screen.getByText('(empty)')).toBeInTheDocument()
  })

  // 14. A11y: li is tab-reachable (tabIndex=0) when `isFocused` is omitted.
  // Consumers without a roving model omit
  // `isFocused`, and those rows MUST stay reachable so keyboard users aren't
  // stranded. Only an explicit `isFocused === false` removes a row from the
  // Tab order (the roving case — see the "roving tabindex" describe below).
  it('li has tabIndex=0 for keyboard focus when isFocused is omitted', () => {
    render(
      <ul>
        <BlockListItem {...defaultProps()} />
      </ul>,
    )

    const li = screen.getByRole('listitem')
    expect(li).toHaveAttribute('tabindex', '0')
  })

  // 15. A11y audit passes (axe)
  it('a11y: no violations', async () => {
    const { container } = render(
      <ul>
        <BlockListItem
          {...defaultProps({
            taskState: 'TODO',
            pageId: 'P1',
            pageTitle: 'Test Page',
          })}
        />
      </ul>,
    )

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  // 18. No data-testid rendered when testId is not provided
  it('does not render data-testid when testId is omitted', () => {
    render(
      <ul>
        <BlockListItem {...defaultProps()} />
      </ul>,
    )

    const li = screen.getByRole('listitem')
    expect(li.getAttribute('data-testid')).toBeNull()
  })

  // 19. Delegates content rendering to renderRichContent
  it('renders content via renderRichContent (mock returns raw markdown)', () => {
    render(
      <ul>
        <BlockListItem {...defaultProps({ content: '**bold** and [[link]]' })} />
      </ul>,
    )

    expect(screen.getByText('**bold** and [[link]]')).toBeInTheDocument()
  })

  it.each([
    ['DONE', true],
    ['CANCELLED', true],
    ['TODO', false],
    ['DOING', false],
    [null, false],
  ])('strikes the text of a %s task through: %s', (taskState, struck) => {
    render(
      <ul>
        <BlockListItem {...defaultProps({ content: 'Buy milk', taskState })} />
      </ul>,
    )
    const text = screen.getByText('Buy milk').closest('.line-through.text-muted-foreground')
    expect(text !== null).toBe(struck)
  })

  it('has the hand cursor, not the grab one', () => {
    render(
      <ul>
        <BlockListItem {...defaultProps()} />
      </ul>,
    )

    const li = screen.getByRole('listitem')
    expect(li).toHaveClass('cursor-pointer')
    expect(li).not.toHaveClass('cursor-grab')
  })
})

// ─── isFocused prop ────────────────────────────────────────────────────────
describe('BlockListItem — isFocused prop', () => {
  // The keyboard cursor is the `list-cursor` @utility (src/index.css): a tint at
  // rest, with the ring gated in CSS on keyboard focus being in the list. jsdom
  // cannot evaluate that gate (`:focus-visible` / `:has()` against the Tailwind
  // stylesheet), so these pin the class contract; the gate itself was checked in
  // a real browser.
  it('applies the list-cursor recipe, not an inline ring, when isFocused is true', () => {
    render(
      <ul>
        <BlockListItem {...defaultProps({ isFocused: true })} />
      </ul>,
    )

    const li = screen.getByRole('listitem')
    expect(li.className).toContain('list-cursor')
    expect(li.className).not.toContain('ring-2')
  })

  it('does not apply the list-cursor recipe when isFocused is false', () => {
    render(
      <ul>
        <BlockListItem {...defaultProps({ isFocused: false })} />
      </ul>,
    )

    const li = screen.getByRole('listitem')
    expect(li.className).not.toContain('list-cursor')
  })

  it('does not apply the list-cursor recipe by default (prop omitted)', () => {
    render(
      <ul>
        <BlockListItem {...defaultProps()} />
      </ul>,
    )

    const li = screen.getByRole('listitem')
    expect(li.className).not.toContain('list-cursor')
  })
})

// ─── roving tabindex ────────────────────────────────────────────────
describe('BlockListItem — roving tabindex (#1520)', () => {
  // A focused roving row is the single tab stop.
  it('is the tab stop (tabIndex=0) when isFocused is true', () => {
    render(
      <ul>
        <BlockListItem {...defaultProps({ isFocused: true })} />
      </ul>,
    )

    const li = screen.getByRole('listitem')
    expect(li).toHaveAttribute('tabindex', '0')
  })

  // An explicitly-unfocused roving row roves OUT of the Tab order.
  it('roves out of the Tab order (tabIndex=-1) when isFocused is false', () => {
    render(
      <ul>
        <BlockListItem {...defaultProps({ isFocused: false })} />
      </ul>,
    )

    const li = screen.getByRole('listitem')
    expect(li).toHaveAttribute('tabindex', '-1')
  })

  // Non-roving consumers (omit isFocused) keep every row reachable so
  // keyboard users aren't stranded.
  it('stays tab-reachable (tabIndex=0) when isFocused is omitted', () => {
    render(
      <ul>
        <BlockListItem {...defaultProps()} />
      </ul>,
    )

    const li = screen.getByRole('listitem')
    expect(li).toHaveAttribute('tabindex', '0')
  })

  // The core fix: in a roving list, exactly one row is the tab stop and the
  // rest are -1 — no doubled keyboard model.
  it('exposes exactly ONE tab stop across a roving list', () => {
    render(
      <ul>
        <BlockListItem {...defaultProps({ content: 'row 0', isFocused: false })} />
        <BlockListItem {...defaultProps({ content: 'row 1', isFocused: true })} />
        <BlockListItem {...defaultProps({ content: 'row 2', isFocused: false })} />
      </ul>,
    )

    const rows = screen.getAllByRole('listitem')
    const tabStops = rows.filter((r) => r.getAttribute('tabindex') === '0')
    const roved = rows.filter((r) => r.getAttribute('tabindex') === '-1')
    expect(tabStops).toHaveLength(1)
    expect(roved).toHaveLength(2)
    expect(tabStops[0]).toHaveTextContent('row 1')
  })

  // DOM focus follows the cursor, so the `list-cursor` ring (gated on the row's
  // :focus-visible) stays on it across sub-lists, and the next key still reaches
  // the list after a virtualiser unmounts the row focus started on.
  function RovingList({ cursor }: { cursor: number }) {
    return (
      <ul>
        {[0, 1].map((i) => (
          <BlockListItem
            key={i}
            {...defaultProps({ content: `row ${i}`, isFocused: cursor === i })}
          />
        ))}
      </ul>
    )
  }

  it('moves DOM focus onto the new cursor row when the cursor leaves the focused row', () => {
    const { rerender } = render(<RovingList cursor={0} />)
    const rows = screen.getAllByRole('listitem')
    rows[0]?.focus()

    rerender(<RovingList cursor={1} />)

    expect(rows[1]).toHaveFocus()
  })

  it('leaves focus alone when it is outside the list (e.g. #main-content at boot)', () => {
    const outside = (cursor: number) => (
      <>
        <div tabIndex={-1} data-testid="outside" />
        <RovingList cursor={cursor} />
      </>
    )
    const { rerender } = render(outside(0))
    screen.getByTestId('outside').focus()

    rerender(outside(1))

    expect(screen.getByTestId('outside')).toHaveFocus()
  })
})

// ─── reschedule button ─────────────────────────────────────────────────────
describe('BlockListItem — reschedule button', () => {
  it('renders reschedule button when blockId is provided', () => {
    render(
      <ul>
        <BlockListItem {...defaultProps({ blockId: 'block-1' })} />
      </ul>,
    )

    expect(screen.getByTestId('reschedule-btn')).toBeInTheDocument()
  })

  it('keeps Enter and Space, which would open the row’s block', async () => {
    const onKeyDown = vi.fn()
    render(
      <ul>
        <BlockListItem {...defaultProps({ blockId: 'block-1', onKeyDown })} />
      </ul>,
    )
    screen.getByTestId('reschedule-btn').focus()
    await userEvent.setup().keyboard('{Enter} ')
    expect(onKeyDown).not.toHaveBeenCalled()
  })

  it('does not render reschedule button when blockId is absent', () => {
    render(
      <ul>
        <BlockListItem {...defaultProps()} />
      </ul>,
    )

    expect(screen.queryByTestId('reschedule-btn')).not.toBeInTheDocument()
  })

  it('renders calendar popover content when blockId is provided', async () => {
    render(
      <ul>
        <BlockListItem {...defaultProps({ blockId: 'block-1' })} />
      </ul>,
    )

    // The mocked Popover always renders children inline; the Calendar is lazy
    const calendar = await screen.findByTestId('mock-calendar')
    expect(keyReachesWindow(calendar, { key: 'Enter' })).toBe(false)
    expect(keyReachesWindow(calendar, CTRL_Q)).toBe(true)
  })
})

describe('BlockListItem — the calendar of an undated task', () => {
  const renderRow = (overrides: Partial<BlockListItemProps>) =>
    render(
      <ul>
        <BlockListItem {...defaultProps(overrides)} />
      </ul>,
    )

  it('shows for a mouse on hover and keyboard focus', () => {
    renderRow({ blockId: 'block-1', taskState: 'TODO' })
    const button = screen.getByTestId('reschedule-btn')
    expect(button).toHaveClass('hover-reveal')
    expect(button).not.toHaveClass('not-coarse:hidden')
  })

  it.each([
    ['a due date', { taskState: 'TODO', dueDate: '2025-06-15' }],
    ['a scheduled date', { taskState: 'TODO', scheduledDate: '2025-06-15' }],
    ['no task state', { taskState: null }],
  ])('stays touch-only on a row with %s', (_name, overrides) => {
    renderRow({ blockId: 'block-1', ...overrides })
    expect(screen.getByTestId('reschedule-btn')).toHaveClass('not-coarse:hidden')
  })

  it('is there without a list that placed it, and dates the block and tells the list', async () => {
    const onDateChanged = vi.fn()
    renderRow({ dueDateBlockId: 'block-1', taskState: 'TODO', onDateChanged })

    const calendar = await rescheduleCalendar()
    act(() => calendar?.onSelect?.(new Date(2025, 5, 15)))
    await waitFor(() => expect(onDateChanged).toHaveBeenCalledTimes(1))
    expect(mockSet).toHaveBeenCalledWith(['block-1'], 'due_date', '2025-06-15')
  })

  it.each([
    ['it has a due date', { dueDate: '2025-06-15' }],
    ['it has a scheduled date', { scheduledDate: '2025-06-15' }],
    ['it is no task', { taskState: null }],
  ])('is absent from a row no list placed when %s', (_name, overrides) => {
    renderRow({ dueDateBlockId: 'block-1', taskState: 'TODO', ...overrides })
    expect(screen.queryByTestId('reschedule-btn')).not.toBeInTheDocument()
  })
})

describe('BlockListItem — what the calendar opens on', () => {
  const calendarOf = async (overrides: Partial<BlockListItemProps>) => {
    render(
      <ul>
        <BlockListItem {...defaultProps({ blockId: 'block-1', ...overrides })} />
      </ul>,
    )
    return rescheduleCalendar()
  }

  it('starts the week as the setting says, on Monday unless set', async () => {
    expect((await calendarOf({}))?.weekStartsOn).toBe(1)
  })

  it('starts the week on Sunday when set so', async () => {
    localStorage.setItem('week-start-preference', '0')
    expect((await calendarOf({}))?.weekStartsOn).toBe(0)
  })

  it.each([
    ['the due date', { dueDate: '2025-06-15', scheduledDate: '2025-07-01' }, new Date(2025, 5, 15)],
    ['the scheduled date', { scheduledDate: '2025-07-01' }, new Date(2025, 6, 1)],
  ])('selects and shows %s', async (_name, dates, day) => {
    const calendar = await calendarOf(dates)
    expect(calendar?.selected).toEqual(day)
    expect(calendar?.month).toEqual(day)
  })

  it('selects nothing on an undated row, and shows this month', async () => {
    const calendar = await calendarOf({})
    expect(calendar?.selected).toBeUndefined()
    expect(calendar?.month?.toDateString()).toBe(new Date().toDateString())
  })
})

// ─── a day picked in the calendar ──────────────────────────────────────────
describe('BlockListItem — a day picked in the calendar', () => {
  const pick = async (overrides: Partial<BlockListItemProps>) => {
    render(
      <ul>
        <BlockListItem {...defaultProps({ blockId: 'block-1', ...overrides })} />
      </ul>,
    )
    const calendar = await rescheduleCalendar()
    act(() => calendar?.onSelect?.(new Date(2025, 5, 15)))
  }

  it.each([
    ['the due date', { dueDate: '2025-01-01', scheduledDate: '2025-01-02' }, 'due_date'],
    [
      'the scheduled date when it is the only one',
      { scheduledDate: '2025-01-02' },
      'scheduled_date',
    ],
  ])('replaces %s, and only that', async (_name, dates, field) => {
    await pick(dates)
    await waitFor(() => expect(mockSet).toHaveBeenCalled())
    expect(mockSet.mock.calls).toEqual([[['block-1'], field, '2025-06-15']])
  })

  it('does not tell the list of a date that was not written', async () => {
    mockSet.mockRejectedValue(new Error('set due failed'))
    const onDateChanged = vi.fn()
    await pick({ onDateChanged })
    await waitFor(() =>
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith('Failed to reschedule task'),
    )
    expect(onDateChanged).not.toHaveBeenCalled()
  })
})

// ─── a11y — reschedule ─────────────────────────────────────────────────────
describe('BlockListItem — a11y reschedule', () => {
  it('passes axe audit with reschedule button visible', async () => {
    const { container } = render(
      <ul>
        <BlockListItem
          {...defaultProps({
            blockId: 'block-1',
            taskState: 'TODO',
            pageId: 'P1',
            pageTitle: 'Test Page',
          })}
        />
      </ul>,
    )

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })
})

// One task row: checkbox, then title, then metadata.
describe('BlockListItem — one task row (#7040)', () => {
  function renderTask(overrides: Partial<BlockListItemProps> = {}) {
    return render(
      <ul>
        <BlockListItem
          {...defaultProps({
            content: 'Ship it',
            blockId: 'BLOCK1',
            taskState: 'TODO',
            priority: '1',
            dueDate: '2099-08-09',
            scheduledDate: '2099-08-01',
            pageId: 'PAGE1',
            pageTitle: 'My Page',
            ...overrides,
          })}
        />
      </ul>,
    )
  }

  it('reads checkbox, title, priority, due, scheduled, then source page', () => {
    const { container } = renderTask()
    const row = container.querySelector('li') as HTMLElement
    const parts = [
      screen.getByTestId('task-marker'),
      screen.getByText('Ship it'),
      screen.getByText('P1'),
      row.querySelector('[data-date-kind="due"]') as HTMLElement,
      row.querySelector('[data-date-kind="scheduled"]') as HTMLElement,
      screen.getByTestId('page-link-PAGE1'),
    ]
    for (const [i, part] of parts.entries()) {
      const next = parts[i + 1]
      if (!next) break
      expect(
        part.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING,
        `part ${i} comes before part ${i + 1}`,
      ).toBeTruthy()
    }
  })

  it('Ctrl+Enter and Ctrl+L on the row, or on its checkbox, step its state; on a link in it they do not', async () => {
    const written: unknown[] = []
    stubInvoke(vi.mocked(invoke), {
      set_todo_state: ({ blockId, state }) => {
        written.push(state)
        return { ...makeBlockRow({ id: blockId as string }), op_refs: [] }
      },
      get_property: () => null,
    })
    mockGetBlock.mockResolvedValue({
      status: 'ok',
      data: makeBlockRow({ id: 'BLOCK1', todo_state: 'TODO' }),
    })
    const onKeyDown = vi.fn()
    renderTask({ onKeyDown })
    const user = userEvent.setup()
    screen.getByRole('listitem').focus()
    await user.keyboard('{Control>}{Enter}{/Control}')
    await waitFor(() => expect(written).toEqual(['DOING']))
    await user.keyboard('{Control>}l{/Control}')
    await waitFor(() => expect(written).toHaveLength(2))
    screen.getByTestId('task-marker').focus()
    await user.keyboard('{Control>}{Enter}{/Control}')
    // Each steps on from the state the row shows, not to the DONE a press of the checkbox gives.
    await waitFor(() => expect(written).toEqual(['DOING', 'DONE', 'CANCELLED']))
    const keys = () => onKeyDown.mock.calls.map(([e]) => e.key).filter((key) => key !== 'Control')
    expect(keys()).toEqual([])

    screen.getByTestId('page-link-PAGE1').focus()
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(mockNavigateToPage).toHaveBeenCalledTimes(1)
    expect(written).toHaveLength(3)
  })

  it('Ctrl+Enter on a row that is no task makes none of it', async () => {
    const onKeyDown = vi.fn()
    renderTask({ taskState: null, onKeyDown })
    screen.getByRole('listitem').focus()
    await userEvent.setup().keyboard('{Control>}{Enter}{/Control}')
    expect(onKeyDown).toHaveBeenLastCalledWith(expect.objectContaining({ key: 'Enter' }))
    expect(mockGetBlock).not.toHaveBeenCalled()
  })

  it('a link in its text that leads nowhere says so', async () => {
    mockGetBlock.mockResolvedValue({
      status: 'error',
      error: { kind: 'not_found', message: 'block' },
    })
    renderTask()
    const options = vi.mocked(renderRichContent).mock.lastCall?.[1]
    options?.onNavigate?.('GONE')
    await waitFor(() =>
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith(t('blockTree.linkTargetNotFound')),
    )
  })

  it('a click on its checkbox names the task in a toast and is a step of its page’s undo', async () => {
    stubInvoke(vi.mocked(invoke), {
      set_todo_state: ({ blockId }) => ({
        ...makeBlockRow({ id: blockId as string }),
        op_refs: [{ device_id: 'DEV', seq: 7 }],
      }),
      get_property: () => null,
      // Re-read after a write on the page.
      list_spaces: () => [],
    })
    mockGetBlock.mockResolvedValue({ status: 'ok', data: makeBlockRow({ id: 'BLOCK1' }) })
    const onClick = vi.fn()
    renderTask({ onClick })
    await userEvent.setup().click(screen.getByTestId('task-marker'))
    await waitFor(() =>
      expect(vi.mocked(toast)).toHaveBeenCalledWith(
        t('taskRow.done', { text: 'Ship it' }),
        expect.objectContaining({ action: expect.objectContaining({ label: t('action.undo') }) }),
      ),
    )
    expect(latestUndoEntry('PAGE1')?.refs).toEqual([{ device_id: 'DEV', seq: 7 }])
    expect(onClick).not.toHaveBeenCalled()
  })

  it.each([
    ['1', '{Enter}', '2', t('taskRow.priority', { text: 'Ship it', priority: '2' })],
    ['3', ' ', '1', t('taskRow.priority', { text: 'Ship it', priority: '1' })],
  ])(
    'its priority %s, pressed with "%s", goes to %s and names the task',
    async (from, key, to, message) => {
      mockGetBlock.mockResolvedValue({
        status: 'ok',
        data: makeBlockRow({ id: 'BLOCK1', priority: from }),
      })
      const onClick = vi.fn()
      const onKeyDown = vi.fn()
      renderTask({ priority: from, onClick, onKeyDown })
      const badge = screen.getByRole('button', {
        name: t('block.priorityCycle', { level: `P${from}` }),
      })
      badge.focus()
      await userEvent.setup().keyboard(key)
      await waitFor(() => expect(vi.mocked(toast)).toHaveBeenCalledWith(message))
      expect(mockSet.mock.calls).toEqual([[['BLOCK1'], 'priority', to]])
      // The row opens its block on a click, Enter and Space; these are the badge's.
      expect(onClick).not.toHaveBeenCalled()
      expect(onKeyDown).not.toHaveBeenCalled()
      await userEvent.setup().keyboard('{ArrowDown}')
      expect(onKeyDown).toHaveBeenCalledTimes(1)
    },
  )

  it('its priority is no button on a row that names no block', () => {
    renderTask({ blockId: '' })
    expect(screen.getByTestId('priority-badge').tagName).toBe('SPAN')
  })

  it.each([
    ['a block that is no task', { taskState: null }],
    ['a row that names no block', { blockId: '' }],
  ])('draws no checkbox for %s', (_name, overrides) => {
    renderTask(overrides)
    expect(screen.queryByTestId('task-marker')).not.toBeInTheDocument()
  })

  it('names each date chip by its kind', () => {
    renderTask()
    expect(
      screen.getByRole('button', {
        name: new RegExp(
          t('block.dueDate', { date: formatFullDate(new Date('2099-08-09T00:00')) }),
        ),
      }),
    ).toHaveAttribute('data-date-kind', 'due')
    expect(
      screen.getByRole('button', {
        name: new RegExp(
          t('block.scheduledDate', { date: formatFullDate(new Date('2099-08-01T00:00')) }),
        ),
      }),
    ).toHaveAttribute('data-date-kind', 'scheduled')
  })

  it('draws no chip for a date or a priority the task does not have', () => {
    const { container } = render(
      <ul>
        <BlockListItem
          {...defaultProps({ content: 'Ship it', blockId: 'BLOCK1', taskState: 'TODO' })}
        />
      </ul>,
    )
    expect(screen.getByTestId('task-marker')).toBeInTheDocument()
    expect(container.querySelector('[data-date-kind]')).toBeNull()
    expect(screen.queryByTestId('priority-badge')).not.toBeInTheDocument()
  })

  it('leaves out the chip its heading says, and offers the calendar in its place (#7590)', async () => {
    const { container } = renderTask({ dueDate: '2099-08-09', headingDate: '2099-08-09' })
    expect(container.querySelector('[data-date-kind="due"]')).toBeNull()
    expect(container.querySelector('[data-date-kind="scheduled"]')).toBeInTheDocument()
    const calendar = screen.getByTestId('reschedule-btn')
    expect(calendar).not.toHaveClass('not-coarse:hidden')
    await userEvent.setup().click(calendar)
    // On the date left out, which a pick replaces.
    expect((await rescheduleCalendar())?.selected).toEqual(new Date(2099, 7, 9))
  })

  it('moves the scheduled date its heading says, beside a due date still shown (#7590)', async () => {
    const { container } = renderTask({ headingDate: '2099-08-01' })
    expect(container.querySelector('[data-date-kind="scheduled"]')).toBeNull()
    expect(container.querySelector('[data-date-kind="due"]')).toBeInTheDocument()
    const calendar = screen.getByTestId('reschedule-btn')
    expect(calendar).not.toHaveClass('not-coarse:hidden')
    await userEvent.setup().click(calendar)
    const shown = await rescheduleCalendar()
    expect(shown?.selected).toEqual(new Date(2099, 7, 1))
    act(() => shown?.onSelect?.(new Date(2099, 7, 3)))
    await waitFor(() =>
      expect(mockSet).toHaveBeenCalledWith(['BLOCK1'], 'scheduled_date', '2099-08-03'),
    )
    expect(mockSet).toHaveBeenCalledTimes(1)
  })

  it('clears the date the calendar button moves, and offers no Clear without one', async () => {
    const { unmount } = renderTask({
      dueDate: '2099-08-09',
      scheduledDate: null,
      headingDate: '2099-08-09',
    })
    const user = userEvent.setup()
    await user.click(screen.getByTestId('reschedule-btn'))
    expect((await rescheduleCalendar())?.selected).toEqual(new Date(2099, 7, 9))
    await user.click(await screen.findByRole('button', { name: t('dateChip.clear') }))
    await waitFor(() => expect(mockSet).toHaveBeenCalledWith(['BLOCK1'], 'due_date', null))
    expect(mockSet).toHaveBeenCalledTimes(1)
    unmount()

    renderTask({ dueDate: null, scheduledDate: null, headingDate: '2099-08-09' })
    await user.click(screen.getByTestId('reschedule-btn'))
    expect(await screen.findByTestId('mock-calendar')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: t('dateChip.clear') })).not.toBeInTheDocument()
  })

  it('moves the due date its heading says, not a plan on another day (#7590)', async () => {
    renderTask({ dueDate: '2099-08-09', headingDate: '2099-08-09' })
    await userEvent.setup().click(screen.getByTestId('reschedule-btn'))
    const shown = await rescheduleCalendar()
    expect(shown?.selected).toEqual(new Date(2099, 7, 9))
    act(() => shown?.onSelect?.(new Date(2099, 7, 12)))
    await waitFor(() => expect(mockSet).toHaveBeenCalledWith(['BLOCK1'], 'due_date', '2099-08-12'))
    expect(mockSet).toHaveBeenCalledTimes(1)
  })

  it('opens on and moves the date its list placed it by, which its heading need not say (#7591)', async () => {
    // Planned for a day gone by and due later, so listed today.
    renderTask({
      dueDate: '2099-08-09',
      scheduledDate: '2099-08-01',
      headingDate: '2099-08-04',
      placed: { task: makeBlock(), fields: ['scheduled_date'] },
    })
    await userEvent.setup().click(screen.getByTestId('reschedule-btn'))
    const shown = await rescheduleCalendar()
    expect(shown?.selected).toEqual(new Date(2099, 7, 1))
    act(() => shown?.onSelect?.(new Date(2099, 7, 5)))
    await waitFor(() =>
      expect(mockSet).toHaveBeenCalledWith(['BLOCK1'], 'scheduled_date', '2099-08-05'),
    )
    expect(mockSet).toHaveBeenCalledTimes(1)
  })

  it('moves both dates when its heading says both, or the row would stay under it', async () => {
    const day = '2099-08-01'
    renderTask({ dueDate: day, scheduledDate: day, headingDate: day })
    await userEvent.setup().click(screen.getByTestId('reschedule-btn'))
    const shown = await rescheduleCalendar()
    expect(shown?.selected).toEqual(new Date(2099, 7, 1))
    act(() => shown?.onSelect?.(new Date(2099, 7, 3)))
    await waitFor(() =>
      expect(mockSet).toHaveBeenCalledWith(['BLOCK1'], 'scheduled_date', '2099-08-03'),
    )
    expect(mockSet).toHaveBeenCalledWith(['BLOCK1'], 'due_date', '2099-08-03')
  })

  it.each([
    ['TODO', 1],
    ['DOING', 1],
    ['DONE', 0],
    ['CANCELLED', 0],
  ])('a %s row without a date has %i calendar buttons', (taskState, buttons) => {
    render(
      <ul>
        <BlockListItem {...defaultProps({ dueDateBlockId: 'BLOCK1', taskState })} />
      </ul>,
    )
    expect(screen.queryAllByTestId('reschedule-btn')).toHaveLength(buttons)
  })

  it.each(['DONE', 'CANCELLED'])("a %s task's past dates do not look overdue", (taskState) => {
    const { container } = renderTask({ taskState, dueDate: '2000-01-01' })
    expect(container.querySelector('[data-date-kind="due"]')).toHaveClass('bg-chip')
  })

  it('the reschedule button keeps its size, its 44 px target an invisible hit area', () => {
    renderTask()
    const button = screen.getByTestId('reschedule-btn')
    expect(button).toHaveClass('touch-hit-area')
    expect(button).not.toHaveClass('touch-target')
  })

  // The taps themselves: `e2e/phone-touch-targets.spec.ts`.
  it('on a phone a date takes no tap on the title above it', () => {
    const { container } = renderTask()
    const due = container.querySelector('[data-date-kind="due"]')
    const scheduled = container.querySelector('[data-date-kind="scheduled"]')
    for (const control of [
      due,
      scheduled,
      screen.getByTestId('priority-badge'),
      screen.getByTestId('reschedule-btn'),
    ]) {
      expect(control).toHaveClass('two-line:touch-hit-below')
    }
    expect(due).toHaveClass('agenda-results-due')
    expect(scheduled).not.toHaveClass('agenda-results-due')
  })

  describe('its menu', () => {
    const openMenu = async (overrides: Partial<BlockListItemProps> = {}) => {
      const user = userEvent.setup()
      renderTask({ onClick: vi.fn(), ...overrides })
      await user.pointer({ keys: '[MouseRight]', target: screen.getByText('Ship it') })
      await screen.findByRole('menu')
      return user
    }
    const labels = () => screen.getAllByRole('menuitem').map((item) => item.textContent)

    it('offers its days, its priority, its end and its page', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date(2099, 2, 11, 12) })
      await openMenu()
      vi.useRealTimers()
      expect(labels()).toEqual([
        'Due today Wed, Mar 11',
        'Tomorrow Thu, Mar 12',
        'Next week Mon, Mar 16',
        'Pick a date…',
        'No date',
        'Priority P1 → P2',
        'No priority',
        'Cancel task',
        'Open in new tab',
      ])
    })

    it('goes by the new day in a list left open past midnight', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date(2099, 2, 11, 23) })
      const user = await openMenu()
      await user.keyboard('{Escape}')
      vi.setSystemTime(new Date(2099, 2, 12, 8))
      fireEvent.focus(window)
      await user.pointer({ keys: '[MouseRight]', target: screen.getByText('Ship it') })
      await screen.findByRole('menu')
      expect(labels().slice(0, 3)).toEqual([
        'Due today Thu, Mar 12',
        'Tomorrow Fri, Mar 13',
        'Next week Mon, Mar 16',
      ])
      await user.click(screen.getByRole('menuitem', { name: /^Due today/ }))
      vi.useRealTimers()
      await waitFor(() =>
        expect(mockSet.mock.calls).toEqual([[['BLOCK1'], 'due_date', '2099-03-12']]),
      )
    })

    it('takes the priority off in one step', async () => {
      const user = await openMenu()
      await user.click(screen.getByRole('menuitem', { name: 'No priority' }))
      await waitFor(() => expect(mockSet.mock.calls).toEqual([[['BLOCK1'], 'priority', null]]))
    })

    it('has one entry for no priority where the next step is that', async () => {
      await openMenu({ priority: '3' })
      expect(labels()).toContain('Priority P3 → Clear')
      expect(labels()).not.toContain('No priority')
    })

    it('says no due date where it moves the scheduled one, and cancels no closed task', async () => {
      await openMenu({ dueDate: null, taskState: 'DONE' })
      expect(labels()[0]).toMatch(/^Today /)
      expect(labels()).not.toContain('Cancel task')
    })

    it('goes by the state the list last read', async () => {
      const user = userEvent.setup()
      const row = (taskState: string) => (
        <BlockListItem
          content="Ship it"
          blockId="BLOCK1"
          pageId="PAGE1"
          taskState={taskState}
          onClick={vi.fn()}
        />
      )
      const { rerender } = render(row('TODO'))
      rerender(row('DONE'))
      await user.pointer({ keys: '[MouseRight]', target: screen.getByText('Ship it') })
      await screen.findByRole('menu')
      expect(labels()).not.toContain('Cancel task')
    })

    it('is the page’s alone on a row that names no block', async () => {
      await openMenu({ blockId: '' })
      expect(labels()).toEqual(['Open in new tab'])
    })

    it.each([
      [/^Due today/, () => dayFromToday(0)],
      [/^Tomorrow/, () => dayFromToday(1)],
      [/^Next week/, nextWeekDay],
    ])('%s moves the date the row stands under', async (name, day) => {
      const onDateChanged = vi.fn()
      const user = await openMenu({ onDateChanged })
      await user.click(screen.getByRole('menuitem', { name }))
      await waitFor(() => expect(onDateChanged).toHaveBeenCalledTimes(1))
      expect(mockSet.mock.calls).toEqual([[['BLOCK1'], 'due_date', day()]])
    })

    it('No date takes away every date it has, and is not there without one', async () => {
      const onDateChanged = vi.fn()
      const user = await openMenu({
        onDateChanged,
        dueDate: '2099-01-02',
        scheduledDate: '2099-01-05',
      })
      await user.click(screen.getByRole('menuitem', { name: 'No date' }))
      await waitFor(() => expect(onDateChanged).toHaveBeenCalledTimes(1))
      expect(mockSet.mock.calls).toEqual([
        [['BLOCK1'], 'due_date', null],
        [['BLOCK1'], 'scheduled_date', null],
      ])
      cleanup()
      await openMenu({ dueDate: null, scheduledDate: null })
      expect(labels()).not.toContain('No date')
    })

    it('Tomorrow moves the scheduled date of a row its list placed by it', async () => {
      const user = await openMenu({
        placed: { task: makeBlock({ id: 'BLOCK1' }), fields: ['scheduled_date'] },
      })
      await user.click(screen.getByRole('menuitem', { name: /^Tomorrow/ }))
      await waitFor(() => expect(mockSet).toHaveBeenCalled())
      expect(mockSet.mock.calls).toEqual([[['BLOCK1'], 'scheduled_date', dayFromToday(1)]])
    })

    it('Pick a date… opens the calendar, on a row that shows no button for it too', async () => {
      const user = await openMenu({ blockId: '', dueDateBlockId: 'BLOCK1' })
      expect(screen.queryByTestId('reschedule-btn')).not.toBeInTheDocument()
      await user.click(screen.getByRole('menuitem', { name: 'Pick a date…' }))
      expect(await screen.findByTestId('reschedule-btn')).toBeInTheDocument()
      expect(screen.getByTestId('reschedule-btn').closest('[data-open]')).toHaveAttribute(
        'data-open',
        'true',
      )
      expect((await rescheduleCalendar())?.selected).toEqual(new Date(2099, 7, 9))
    })

    it('Priority steps it, and Cancel task cancels it', async () => {
      mockGetBlock.mockResolvedValue({
        status: 'ok',
        data: makeBlockRow({ id: 'BLOCK1', priority: '1' }),
      })
      const setState = vi.fn(({ blockId }) => ({
        ...makeBlockRow({ id: blockId as string }),
        op_refs: [],
      }))
      stubInvoke(vi.mocked(invoke), {
        set_todo_state: setState,
        get_property: () => null,
        list_spaces: () => [],
      })
      const user = await openMenu()
      await user.click(screen.getByRole('menuitem', { name: 'Priority P1 → P2' }))
      await waitFor(() => expect(mockSet.mock.calls).toEqual([[['BLOCK1'], 'priority', '2']]))

      await user.pointer({ keys: '[MouseRight]', target: screen.getByText('Ship it') })
      await user.click(await screen.findByRole('menuitem', { name: 'Cancel task' }))
      await waitFor(() =>
        expect(setState).toHaveBeenCalledWith(expect.objectContaining({ state: 'CANCELLED' })),
      )
    })
  })

  it('has no a11y violations as a full task row', async () => {
    const { container } = renderTask()
    await waitFor(async () => {
      expect(await axe(container)).toHaveNoViolations()
    })
  })
})
