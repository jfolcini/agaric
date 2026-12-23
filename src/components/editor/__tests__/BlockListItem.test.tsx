// @vitest-environment jsdom
// The dragStart assertion relies on `fireEvent.dragStart(li, { dataTransfer })`
// passing the test's dataTransfer reference through to the component. jsdom honours
// this; happy-dom's DragEvent constructor reconstructs a fresh DataTransfer and
// discards the test's object, so component mutations never surface back.

/**
 * Tests for BlockListItem component.
 *
 * Validates:
 *  1. Renders truncated content text
 *  2. Renders metadata slot before content
 *  3. Renders breadcrumb with PageLink when breadcrumbAsLink=true (default)
 *  4. Renders breadcrumb as plain text when breadcrumbAsLink=false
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
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

const mockNavigateToPage = vi.fn()
// Mock the IPC commands used by handleDateSelect.
//
// `useBlockReschedule` calls the generated bindings directly, so the
// seam this suite stubs is `commands.*`, not the retired hand-written
// wrapper. Spreading `actual.commands` keeps every other command real, and
// the stubs resolve the `{ status, data }` envelope so the production
// `unwrap` runs for real instead of being bypassed by a wrapper-level mock.
const mockGetBlock = vi.fn()
const mockSetDueDate = vi.fn()
const mockSetScheduledDate = vi.fn()
vi.mock('@/lib/bindings', async () => {
  const actual = await vi.importActual<typeof import('@/lib/bindings')>('@/lib/bindings')
  return {
    ...actual,
    commands: {
      ...actual.commands,
      getBlock: (...args: unknown[]) => mockGetBlock(...args),
      setDueDate: (...args: unknown[]) => mockSetDueDate(...args),
      setScheduledDate: (...args: unknown[]) => mockSetScheduledDate(...args),
    },
  }
})

// Mock Calendar to capture onSelect for simulated date selection
let mockCalendarOnSelect: ((day: Date | undefined) => void) | undefined
let mockCalendarProps: { selected?: Date; defaultMonth?: Date; weekStartsOn?: number } | undefined
vi.mock('@/components/ui/calendar', () => ({
  Calendar: (
    props: { onSelect?: (day: Date | undefined) => void } & NonNullable<typeof mockCalendarProps>,
  ) => {
    mockCalendarOnSelect = props.onSelect
    mockCalendarProps = props
    return <div data-testid="mock-calendar">Calendar</div>
  },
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
  }) => <>{children}</>,
  PopoverContent: ({
    children,
  }: {
    children: React.ReactNode
    align?: string
    className?: string
    onClick?: (e: React.MouseEvent) => void
    onKeyDown?: (e: React.KeyboardEvent) => void
  }) => <div data-testid="popover-content">{children}</div>,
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
  PageLink: ({ pageId, title }: { pageId: string; title: string; className?: string }) => (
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
      {title}
    </span>
  ),
}))

vi.mock('@/lib/announcer', () => ({
  announce: vi.fn(),
}))

import { toast } from 'sonner'

import { makeBlockRow } from '@/__tests__/fixtures'
import { stubInvoke } from '@/__tests__/helpers/invoke'
import { BlockListItem, type BlockListItemProps } from '@/components/editor/BlockListItem'
import { announce } from '@/lib/announcer'
import { formatFullDate } from '@/lib/date-utils'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { latestUndoEntry, useUndoStore } from '@/stores/undo'

const mockedAnnounce = vi.mocked(announce)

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
  mockSetDueDate.mockReset()
  mockSetScheduledDate.mockReset()
  mockCalendarOnSelect = undefined
  mockCalendarProps = undefined
  localStorage.clear()
})

describe('BlockListItem', () => {
  afterEach(() => {
    localStorage.clear()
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

  // 3. Renders breadcrumb with PageLink when breadcrumbAsLink=true (default)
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

  // 4. Renders breadcrumb as plain text when breadcrumbAsLink=false
  it('renders breadcrumb as plain text when breadcrumbAsLink=false', () => {
    render(
      <ul>
        <BlockListItem
          {...defaultProps({
            pageId: 'PAGE1',
            pageTitle: 'Plain Page',
            breadcrumbAsLink: false,
          })}
        />
      </ul>,
    )

    expect(screen.getByText(/Plain Page/)).toBeInTheDocument()
    expect(screen.queryByTestId('page-link-PAGE1')).not.toBeInTheDocument()
  })

  it('shows a journal page breadcrumb in the journal date format (#6544)', () => {
    localStorage.setItem('journal-date-format', 'dd/MM/yyyy')
    render(
      <ul>
        <BlockListItem
          {...defaultProps({ pageId: 'DAY', pageTitle: '2026-11-11', breadcrumbAsLink: false })}
        />
      </ul>,
    )

    expect(screen.getByText(/11\/11\/2026/)).toBeInTheDocument()
    expect(screen.queryByText(/2026-11-11/)).not.toBeInTheDocument()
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
        <BlockListItem
          {...defaultProps({ pageId: 'P1', pageTitle: 'Arrow Page', breadcrumbAsLink: false })}
        />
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

  // 20. Draggable: li is not draggable when blockId is not provided
  it('is not draggable when blockId is omitted', () => {
    render(
      <ul>
        <BlockListItem {...defaultProps()} />
      </ul>,
    )

    const li = screen.getByRole('listitem')
    expect(li).not.toHaveAttribute('draggable', 'true')
  })

  // 21. Draggable: li is draggable when blockId is provided
  it('is draggable when blockId is provided', () => {
    render(
      <ul>
        <BlockListItem {...defaultProps({ blockId: 'block-123' })} />
      </ul>,
    )

    const li = screen.getByRole('listitem')
    expect(li).toHaveAttribute('draggable', 'true')
  })

  // 22. Draggable: has cursor-grab class when blockId is provided
  it('has cursor-grab class when blockId is provided', () => {
    render(
      <ul>
        <BlockListItem {...defaultProps({ blockId: 'block-123' })} />
      </ul>,
    )

    const li = screen.getByRole('listitem')
    expect(li.className).toContain('cursor-grab')
  })

  // 23. Draggable: onDragStart sets correct MIME type and blockId
  it('sets reschedule MIME type and blockId on dragStart', () => {
    render(
      <ul>
        <BlockListItem {...defaultProps({ blockId: 'block-xyz' })} />
      </ul>,
    )

    const li = screen.getByRole('listitem')
    const setData = vi.fn()
    const dataTransfer = {
      setData,
      effectAllowed: 'uninitialized',
    }

    fireEvent.dragStart(li, { dataTransfer })

    expect(setData).toHaveBeenCalledWith('application/x-block-reschedule', 'block-xyz')
    expect(dataTransfer.effectAllowed).toBe('move')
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
    expect(await screen.findByTestId('mock-calendar')).toBeInTheDocument()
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

  it('is there without drag, and dates the block and tells the list', async () => {
    mockGetBlock.mockResolvedValue({
      status: 'ok',
      data: { id: 'block-1', due_date: null, scheduled_date: null },
    })
    mockSetDueDate.mockResolvedValue({ status: 'ok', data: {} })
    const onDateChanged = vi.fn()
    renderRow({ dueDateBlockId: 'block-1', taskState: 'TODO', onDateChanged })
    expect(screen.getByRole('listitem')).toHaveAttribute('draggable', 'false')

    await waitFor(() => expect(mockCalendarOnSelect).toBeDefined())
    act(() => mockCalendarOnSelect?.(new Date(2025, 5, 15)))
    await waitFor(() => expect(onDateChanged).toHaveBeenCalledTimes(1))
    expect(mockSetDueDate).toHaveBeenCalledWith('block-1', '2025-06-15')
  })

  it.each([
    ['it has a due date', { dueDate: '2025-06-15' }],
    ['it has a scheduled date', { scheduledDate: '2025-06-15' }],
    ['it is no task', { taskState: null }],
  ])('is absent from a row without drag when %s', (_name, overrides) => {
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
    await waitFor(() => expect(mockCalendarProps).toBeDefined())
    return mockCalendarProps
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
    expect(calendar?.defaultMonth).toEqual(day)
  })

  it('selects nothing on an undated row', async () => {
    const calendar = await calendarOf({})
    expect(calendar?.selected).toBeUndefined()
    expect(calendar).not.toHaveProperty('defaultMonth')
  })
})

// ─── handleDateSelect ──────────────────────────────────────────────────────
describe('BlockListItem — handleDateSelect', () => {
  it('calls getBlock then setDueDate on date selection (block has due_date)', async () => {
    mockGetBlock.mockResolvedValue({
      status: 'ok',
      data: { id: 'block-1', due_date: '2025-01-01', scheduled_date: null },
    })
    mockSetDueDate.mockResolvedValue({ status: 'ok', data: {} })

    render(
      <ul>
        <BlockListItem {...defaultProps({ blockId: 'block-1' })} />
      </ul>,
    )

    // Simulate date selection via the captured Calendar onSelect
    await waitFor(() => expect(mockCalendarOnSelect).toBeDefined())
    await waitFor(async () => {
      ;(mockCalendarOnSelect as (d: Date) => void)(new Date(2025, 5, 15))
    })

    await waitFor(() => {
      expect(mockGetBlock).toHaveBeenCalledWith('block-1')
      expect(mockSetDueDate).toHaveBeenCalledWith('block-1', '2025-06-15')
      expect(mockSetScheduledDate).not.toHaveBeenCalled()
    })
  })

  it('calls setScheduledDate when block has scheduled_date and no due_date', async () => {
    mockGetBlock.mockResolvedValue({
      status: 'ok',
      data: { id: 'block-1', due_date: null, scheduled_date: '2025-01-01' },
    })
    mockSetScheduledDate.mockResolvedValue({ status: 'ok', data: {} })

    render(
      <ul>
        <BlockListItem {...defaultProps({ blockId: 'block-1' })} />
      </ul>,
    )

    await waitFor(() => expect(mockCalendarOnSelect).toBeDefined())
    await waitFor(async () => {
      ;(mockCalendarOnSelect as (d: Date) => void)(new Date(2025, 2, 10))
    })

    await waitFor(() => {
      expect(mockGetBlock).toHaveBeenCalledWith('block-1')
      expect(mockSetScheduledDate).toHaveBeenCalledWith('block-1', '2025-03-10')
      expect(mockSetDueDate).not.toHaveBeenCalled()
    })
  })

  it('shows success toast on successful reschedule', async () => {
    mockGetBlock.mockResolvedValue({
      status: 'ok',
      data: { id: 'block-1', due_date: '2025-01-01', scheduled_date: null },
    })
    mockSetDueDate.mockResolvedValue({ status: 'ok', data: {} })

    render(
      <ul>
        <BlockListItem {...defaultProps({ blockId: 'block-1' })} />
      </ul>,
    )

    await waitFor(() => expect(mockCalendarOnSelect).toBeDefined())
    await waitFor(async () => {
      ;(mockCalendarOnSelect as (d: Date) => void)(new Date(2025, 0, 20))
    })

    await waitFor(() => {
      expect(vi.mocked(toast.success)).toHaveBeenCalledWith(expect.stringContaining('2025-01-20'))
    })
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled()
    expect(mockedAnnounce).not.toHaveBeenCalled()
  })

  it('shows error toast when getBlock fails and setDueDate also fails', async () => {
    mockGetBlock.mockRejectedValue(new Error('network error'))
    // After getBlock fails, useScheduledDate stays false so setDueDate is called.
    // Make setDueDate also fail to trigger the catch block.
    mockSetDueDate.mockRejectedValue(new Error('set failed'))

    render(
      <ul>
        <BlockListItem {...defaultProps({ blockId: 'block-1' })} />
      </ul>,
    )

    await waitFor(() => expect(mockCalendarOnSelect).toBeDefined())
    await waitFor(async () => {
      ;(mockCalendarOnSelect as (d: Date) => void)(new Date(2025, 0, 1))
    })

    await waitFor(() => {
      expect(vi.mocked(toast.error)).toHaveBeenCalled()
    })
  })

  it('shows error toast when setDueDate fails', async () => {
    mockGetBlock.mockResolvedValue({
      status: 'ok',
      data: { id: 'block-1', due_date: '2025-01-01', scheduled_date: null },
    })
    mockSetDueDate.mockRejectedValue(new Error('set due failed'))
    const logged = vi.spyOn(logger, 'error').mockReturnValue(undefined)

    render(
      <ul>
        <BlockListItem {...defaultProps({ blockId: 'block-1' })} />
      </ul>,
    )

    await waitFor(() => expect(mockCalendarOnSelect).toBeDefined())
    await waitFor(async () => {
      ;(mockCalendarOnSelect as (d: Date) => void)(new Date(2025, 0, 5))
    })

    await waitFor(() => {
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith('Failed to reschedule task')
    })
    expect(logged).toHaveBeenLastCalledWith(
      'BlockListItem',
      expect.any(String),
      { blockId: 'block-1', dateStr: '2025-01-05' },
      expect.any(Error),
    )
    logged.mockRestore()
    expect(mockedAnnounce).not.toHaveBeenCalled()
  })

  it('calls onReschedule callback and skips IPC when provided', async () => {
    const onReschedule = vi.fn()

    render(
      <ul>
        <BlockListItem {...defaultProps({ blockId: 'block-1', onReschedule })} />
      </ul>,
    )

    await waitFor(() => expect(mockCalendarOnSelect).toBeDefined())
    await waitFor(async () => {
      ;(mockCalendarOnSelect as (d: Date) => void)(new Date(2025, 7, 25))
    })

    await waitFor(() => {
      expect(onReschedule).toHaveBeenCalledWith('block-1', '2025-08-25')
    })

    // IPC should NOT be called when onReschedule is provided
    expect(mockGetBlock).not.toHaveBeenCalled()
    expect(mockSetDueDate).not.toHaveBeenCalled()
    expect(mockSetScheduledDate).not.toHaveBeenCalled()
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
    expect(container.querySelector('[data-variant="priority"]')).toBeNull()
  })

  it('leaves out the chip its heading says, and offers the calendar in its place (#7590)', async () => {
    const { container } = renderTask({ dueDate: '2099-08-09', headingDate: '2099-08-09' })
    expect(container.querySelector('[data-date-kind="due"]')).toBeNull()
    expect(container.querySelector('[data-date-kind="scheduled"]')).toBeInTheDocument()
    const calendar = screen.getByTestId('reschedule-btn')
    expect(calendar).not.toHaveClass('not-coarse:hidden')
    await userEvent.setup().click(calendar)
    // On the date left out, which a pick replaces.
    await waitFor(() => expect(mockCalendarProps?.selected).toEqual(new Date(2099, 7, 9)))
  })

  it('moves the scheduled date its heading says, beside a due date still shown (#7590)', async () => {
    mockSetScheduledDate.mockResolvedValue({ status: 'ok', data: {} })
    const { container } = renderTask({ headingDate: '2099-08-01' })
    expect(container.querySelector('[data-date-kind="scheduled"]')).toBeNull()
    expect(container.querySelector('[data-date-kind="due"]')).toBeInTheDocument()
    const calendar = screen.getByTestId('reschedule-btn')
    expect(calendar).not.toHaveClass('not-coarse:hidden')
    await userEvent.setup().click(calendar)
    await waitFor(() => expect(mockCalendarProps?.selected).toEqual(new Date(2099, 7, 1)))
    act(() => mockCalendarOnSelect?.(new Date(2099, 7, 3)))
    await waitFor(() => expect(mockSetScheduledDate).toHaveBeenCalledWith('BLOCK1', '2099-08-03'))
    expect(mockSetDueDate).not.toHaveBeenCalled()
  })

  it('moves the due date its heading says, not a plan on another day (#7590)', async () => {
    mockSetDueDate.mockResolvedValue({ status: 'ok', data: {} })
    renderTask({ dueDate: '2099-08-09', headingDate: '2099-08-09' })
    await userEvent.setup().click(screen.getByTestId('reschedule-btn'))
    await waitFor(() => expect(mockCalendarProps?.selected).toEqual(new Date(2099, 7, 9)))
    act(() => mockCalendarOnSelect?.(new Date(2099, 7, 12)))
    await waitFor(() => expect(mockSetDueDate).toHaveBeenCalledWith('BLOCK1', '2099-08-12'))
    expect(mockSetScheduledDate).not.toHaveBeenCalled()
  })

  it('opens on and moves the date its list placed it by, which its heading need not say (#7591)', async () => {
    mockSetScheduledDate.mockResolvedValue({ status: 'ok', data: {} })
    // Planned for a day gone by and due later, so listed today.
    renderTask({
      dueDate: '2099-08-09',
      scheduledDate: '2099-08-01',
      headingDate: '2099-08-04',
      placedBy: ['scheduled_date'],
    })
    await userEvent.setup().click(screen.getByTestId('reschedule-btn'))
    await waitFor(() => expect(mockCalendarProps?.selected).toEqual(new Date(2099, 7, 1)))
    act(() => mockCalendarOnSelect?.(new Date(2099, 7, 5)))
    await waitFor(() => expect(mockSetScheduledDate).toHaveBeenCalledWith('BLOCK1', '2099-08-05'))
    expect(mockSetDueDate).not.toHaveBeenCalled()
  })

  it('moves both dates when its heading says both, or the row would stay under it', async () => {
    mockSetScheduledDate.mockResolvedValue({ status: 'ok', data: {} })
    mockSetDueDate.mockResolvedValue({ status: 'ok', data: {} })
    const day = '2099-08-01'
    renderTask({ dueDate: day, scheduledDate: day, headingDate: day })
    await userEvent.setup().click(screen.getByTestId('reschedule-btn'))
    await waitFor(() => expect(mockCalendarProps?.selected).toEqual(new Date(2099, 7, 1)))
    act(() => mockCalendarOnSelect?.(new Date(2099, 7, 3)))
    await waitFor(() => expect(mockSetScheduledDate).toHaveBeenCalledWith('BLOCK1', '2099-08-03'))
    expect(mockSetDueDate).toHaveBeenCalledWith('BLOCK1', '2099-08-03')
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
    expect(container.querySelector('[data-date-kind="due"]')).toHaveClass('bg-secondary')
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
    for (const control of [due, scheduled, screen.getByTestId('reschedule-btn')]) {
      expect(control).toHaveClass('two-line:touch-hit-below')
    }
    expect(due).toHaveClass('agenda-results-due')
    expect(scheduled).not.toHaveClass('agenda-results-due')
  })

  it('has no a11y violations as a full task row', async () => {
    const { container } = renderTask()
    await waitFor(async () => {
      expect(await axe(container)).toHaveNoViolations()
    })
  })
})
