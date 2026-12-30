/**
 * Tests for AgendaResults component.
 *
 * Validates:
 *  1. Renders block items with task checkboxes, priority badges, content
 *  2. Shows due date chip when block has due_date
 *  3. Shows source page breadcrumb from pageTitles
 *  4. Click on item calls onNavigateToPage
 *  5. Empty state without filters shows "No dated tasks found"
 *  6. Empty state with filters shows "No blocks match" + clear button
 *  7. Load more button appears when hasMore=true
 *  8. A11y audit passes (axe)
 */

import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { format, subDays } from 'date-fns'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { mockReactVirtual } from '@/__tests__/mocks/react-virtual'

// Mirror the PageBrowser mock so
// jsdom's zero-height scroll container doesn't collapse the virtual list
// to zero rows. The mock returns every row so existing assertions
// querying by content / role still see the full list.
vi.mock('@tanstack/react-virtual', () => mockReactVirtual())

let mockInvalidationKey = 0
vi.mock('@/hooks/useBlockPropertyEvents', () => ({
  useBlockPropertyEvents: vi.fn(() => ({ invalidationKey: mockInvalidationKey })),
}))

vi.mock('lucide-react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('lucide-react')>()),
  Circle: (props: Record<string, unknown>) => <svg data-testid="icon-todo" {...props} />,
  Clock: (props: Record<string, unknown>) => <svg data-testid="icon-doing" {...props} />,
  CheckCircle2: (props: Record<string, unknown>) => <svg data-testid="icon-done" {...props} />,
  Loader2: (props: Record<string, unknown>) => <svg data-testid="loader-spinner" {...props} />,
  Link2: (props: Record<string, unknown>) => <svg data-testid="icon-link2" {...props} />,
  CalendarDays: (props: Record<string, unknown>) => <svg data-testid="calendar-days" {...props} />,
  CalendarCheck: (props: Record<string, unknown>) => (
    <svg data-testid="icon-calendar-check" {...props} />
  ),
  FilterX: (props: Record<string, unknown>) => <svg data-testid="icon-filter-x" {...props} />,
  CalendarClock: (props: Record<string, unknown>) => (
    <svg data-testid="calendar-clock" {...props} />
  ),
  Flag: (props: Record<string, unknown>) => <svg data-testid="flag" {...props} />,
  AlertCircle: (props: Record<string, unknown>) => (
    <svg data-testid="icon-alert-circle" {...props} />
  ),
  Check: (props: Record<string, unknown>) => <svg data-testid="icon-check" {...props} />,
  X: (props: Record<string, unknown>) => <svg data-testid="icon-x" {...props} />,
}))

vi.mock('@/components/RichContentRenderer', () => ({
  renderRichContent: vi.fn((markdown: string) => markdown),
}))

vi.mock('@/hooks/useRichContentCallbacks', () => ({
  useRichContentCallbacks: vi.fn(() => ({
    resolveBlockTitle: vi.fn(() => undefined),
    resolveBlockStatus: vi.fn(() => 'active' as const),
    resolveTagName: vi.fn(() => undefined),
    resolveTagStatus: vi.fn(() => 'active' as const),
  })),
  useTagClickHandler: vi.fn(() => vi.fn()),
}))

const mockGetProperties = vi.fn().mockResolvedValue([])
const mockGetBatchProperties = vi.fn().mockResolvedValue({})
const mockBatchResolve = vi.fn().mockResolvedValue([])

// `useBatchPropertyRows` (via `BatchPropertiesProvider`)
// now calls `commands.getBatchProperties` from `@/lib/bindings` directly
// instead of the hand-written wrapper. Route the same spy through both
// surfaces, wrapping the resolved value in the `{status:'ok', data}`
// envelope that `unwrap` expects.
const mockedMoveLateTasks = vi.hoisted(() =>
  vi.fn<typeof import('@/hooks/block-value-write').moveLateTasks>(async () => true),
)
vi.mock('@/hooks/block-value-write', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/block-value-write')>()),
  moveLateTasks: mockedMoveLateTasks,
}))

// `DependencyIndicator` moved its blocking-task title lookup
// onto `commands.batchResolve`, so route that spy through the generated
// surface too (leaving it on the wrapper alone would have let the real
// binding fire while `mockBatchResolve`'s stubbed title sat unused).
vi.mock('@/lib/bindings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/bindings')>()
  return {
    ...actual,
    commands: {
      ...actual.commands,
      // Opening a page stamps it for the Pages view's "Last opened" sort.
      recordPageOpen: () => Promise.resolve({ status: 'ok', data: null }),
      getProperties: (...args: unknown[]) =>
        mockGetProperties(...args).then((data: unknown) => ({ status: 'ok', data })),
      getBatchProperties: (...args: unknown[]) =>
        mockGetBatchProperties(...args).then((data: unknown) => ({ status: 'ok', data })),
      batchResolve: (...args: unknown[]) =>
        mockBatchResolve(...args).then((data: unknown) => ({ status: 'ok', data })),
    },
  }
})

import { makeBlock as _makeBlock } from '@/__tests__/fixtures'
import { seedPageIcons } from '@/__tests__/helpers/page-icons'
import {
  AgendaResults,
  type AgendaResultsProps,
  groupI18nKey,
} from '@/components/agenda/AgendaResults'
import type { AgendaGroup, SpecialLabel } from '@/lib/agenda-sort'
import { dayFromToday, formatJournalTitle } from '@/lib/date-utils'
import { i18n, t } from '@/lib/i18n'
import { TASK_STATE_LABEL_KEYS } from '@/lib/task-states'
import { useNavigationStore } from '@/stores/navigation'
import { useSpaceStore } from '@/stores/space'
import { selectPageStack, useTabsStore } from '@/stores/tabs'

/** Shared factory + domain defaults for AgendaResults tests. */
const makeBlock = (overrides: Parameters<typeof _makeBlock>[0] = {}) =>
  _makeBlock({
    id: 'B1',
    block_type: 'block',
    content: 'test block',
    parent_id: 'PAGE1',
    todo_state: 'TODO',
    ...overrides,
  })

const noopFn = () => {}

function defaultProps(overrides: Partial<AgendaResultsProps> = {}): AgendaResultsProps {
  return {
    blocks: [],
    loading: false,
    hasMore: false,
    onLoadMore: noopFn,
    hasActiveFilters: false,
    onClearFilters: noopFn,
    pageTitles: new Map(),
    ...overrides,
  }
}

describe('AgendaResults', () => {
  afterEach(() => {
    localStorage.clear()
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mockInvalidationKey = 0
    mockGetProperties.mockResolvedValue([])
    mockGetBatchProperties.mockResolvedValue({})
    mockBatchResolve.mockResolvedValue([])
    useNavigationStore.setState({
      currentView: 'journal',
      selectedBlockId: null,
    })
    useTabsStore.setState({
      tabs: [{ id: '0', pageStack: [], label: '' }],
      activeTabIndex: 0,
    })
  })

  // 1. Renders block items with task checkboxes, priority badges, content
  it('renders block items with task checkboxes, priority badges, and content', () => {
    const blocks = [
      makeBlock({ id: 'B1', todo_state: 'TODO', priority: '1', content: 'Buy groceries' }),
      makeBlock({ id: 'B2', todo_state: 'DOING', priority: '2', content: 'Write report' }),
      makeBlock({ id: 'B3', todo_state: 'DONE', priority: '3', content: 'Ship feature' }),
    ]

    render(<AgendaResults {...defaultProps({ blocks })} />)

    // All three items are rendered
    expect(screen.getByText('Buy groceries')).toBeInTheDocument()
    expect(screen.getByText('Write report')).toBeInTheDocument()
    expect(screen.getByText('Ship feature')).toBeInTheDocument()

    // The block's own task checkbox, named with its state and its text
    for (const [state, text] of [
      ['TODO', 'Buy groceries'],
      ['DOING', 'Write report'],
      ['DONE', 'Ship feature'],
    ] as const) {
      const marker = screen.getByRole('button', {
        name: `${text} ${t(TASK_STATE_LABEL_KEYS[state])}`,
      })
      expect(within(marker).getByTestId(`task-checkbox-${state.toLowerCase()}`)).toBeInTheDocument()
    }

    // Priority badges
    expect(screen.getByText('P1')).toBeInTheDocument()
    expect(screen.getByText('P2')).toBeInTheDocument()
    expect(screen.getByText('P3')).toBeInTheDocument()
  })

  // 2. Shows due date chip when block has due_date
  it('shows due date chip when block has due_date', () => {
    const blocks = [
      makeBlock({ id: 'B1', content: 'Deadline task', due_date: '2025-04-15' }),
      makeBlock({ id: 'B2', content: 'No deadline' }),
    ]

    render(<AgendaResults {...defaultProps({ blocks })} />)

    expect(screen.getByRole('button', { name: /Due Tuesday, April 15, 2025/ })).toBeInTheDocument()

    // The no-deadline block should NOT have a date chip
    const noDueDateItem = screen.getByText('No deadline').closest('li')
    expect(noDueDateItem).not.toBeNull()
    expect(noDueDateItem?.querySelector('.agenda-results-due')).toBeNull()
  })

  it('leaves the date a heading says out of its rows, and says it under Overdue and in the other groupings', () => {
    const day = (offset: number) => dayFromToday(offset)
    const blocks = [
      makeBlock({ id: 'LATE', content: 'late', due_date: day(-1) }),
      makeBlock({ id: 'PLAN', content: 'planned', scheduled_date: day(0), due_date: day(3) }),
      makeBlock({ id: 'TOMORROW', content: 'tomorrow', due_date: day(1) }),
      makeBlock({ id: 'DATED', content: 'dated', due_date: day(5) }),
    ]
    const chips = () =>
      Object.fromEntries(
        screen
          .getAllByTestId('agenda-results-item')
          .map((row) => [
            row.querySelector('.agenda-results-text')?.textContent,
            [...row.querySelectorAll('[data-date-kind]')].map((chip) =>
              chip.getAttribute('data-date-kind'),
            ),
          ]),
      )
    const { rerender } = render(<AgendaResults {...defaultProps({ blocks, groupBy: 'date' })} />)
    expect(chips()).toEqual({ late: ['due'], planned: ['due'], tomorrow: [], dated: [] })
    rerender(<AgendaResults {...defaultProps({ blocks, groupBy: 'state' })} />)
    expect(chips()).toEqual({
      late: ['due'],
      planned: ['due', 'scheduled'],
      tomorrow: ['due'],
      dated: ['due'],
    })
  })

  it('groups and sorts an open undated task by the day its page is of', () => {
    const blocks = [
      makeBlock({ id: 'NOTE', content: 'on a note', page_id: 'NOTE_PAGE' }),
      makeBlock({ id: 'DAY', content: 'on tomorrow’s page', page_id: 'DAY_PAGE' }),
      makeBlock({ id: 'TODAY', content: 'due today', due_date: dayFromToday(0) }),
    ]
    const pageTitles = new Map([
      ['NOTE_PAGE', 'Notes'],
      ['DAY_PAGE', dayFromToday(1)],
    ])
    render(<AgendaResults {...defaultProps({ blocks, pageTitles, groupBy: 'date' })} />)
    expect(screen.getAllByTestId('agenda-group-header').map((h) => h.textContent)).toEqual([
      'Today 1',
      'Tomorrow 1',
      'No date 1',
    ])
    expect(
      screen
        .getAllByTestId('agenda-results-item')
        .map((row) => row.querySelector('.agenda-results-text')?.textContent),
    ).toEqual(['due today', 'on tomorrow’s page', 'on a note'])
  })

  // 3. Shows source page breadcrumb from pageTitles
  it('shows source page breadcrumb from pageTitles', () => {
    const blocks = [
      makeBlock({ id: 'B1', parent_id: 'PAGE1', page_id: 'PAGE1', content: 'Task A' }),
      makeBlock({ id: 'B2', parent_id: 'PAGE2', page_id: 'PAGE2', content: 'Task B' }),
    ]
    const pageTitles = new Map([
      ['PAGE1', 'Daily Notes'],
      ['PAGE2', 'Work Projects'],
    ])

    render(<AgendaResults {...defaultProps({ blocks, pageTitles })} />)

    expect(screen.getByText(/Daily Notes/)).toBeInTheDocument()
    expect(screen.getByText(/Work Projects/)).toBeInTheDocument()
  })

  // 3b. Shows "Untitled" when pageTitles has no entry
  it('shows "Untitled" breadcrumb when page title is not resolved', () => {
    const blocks = [
      makeBlock({ id: 'B1', parent_id: 'UNKNOWN', page_id: 'UNKNOWN', content: 'Orphan' }),
    ]

    render(<AgendaResults {...defaultProps({ blocks, pageTitles: new Map() })} />)

    expect(screen.getByText(/Untitled/)).toBeInTheDocument()
  })

  // 4. Click on item calls onNavigateToPage
  it('calls onNavigateToPage when an item is clicked', async () => {
    const user = userEvent.setup()
    const onNavigateToPage = vi.fn()
    const blocks = [
      makeBlock({ id: 'B1', parent_id: 'PAGE1', page_id: 'PAGE1', content: 'Clickable task' }),
    ]
    const pageTitles = new Map([['PAGE1', 'My Page']])

    render(<AgendaResults {...defaultProps({ blocks, pageTitles, onNavigateToPage })} />)

    await user.click(screen.getByText('Clickable task'))

    expect(onNavigateToPage).toHaveBeenCalledWith('PAGE1', 'My Page', 'B1')
  })

  // 4b. Keyboard navigation (Enter)
  it('calls onNavigateToPage on Enter key', async () => {
    const user = userEvent.setup()
    const onNavigateToPage = vi.fn()
    const blocks = [
      makeBlock({ id: 'B1', parent_id: 'PAGE1', page_id: 'PAGE1', content: 'Keyboard task' }),
    ]
    const pageTitles = new Map([['PAGE1', 'Page Title']])

    render(<AgendaResults {...defaultProps({ blocks, pageTitles, onNavigateToPage })} />)

    const item = screen.getByText('Keyboard task').closest('li')
    expect(item).not.toBeNull()
    item?.focus()
    await user.keyboard('{Enter}')

    expect(onNavigateToPage).toHaveBeenCalledWith('PAGE1', 'Page Title', 'B1')
  })

  // 5. Empty state without filters shows "No open tasks"
  it('shows "No open tasks" empty state when no filters active', () => {
    render(<AgendaResults {...defaultProps({ blocks: [], hasActiveFilters: false })} />)

    expect(screen.getByText(/No open tasks/)).toBeInTheDocument()
  })

  // 6. Empty state with filters shows "No blocks match" + clear button
  it('shows "No blocks match" + clear button when filters are active', async () => {
    const user = userEvent.setup()
    const onClearFilters = vi.fn()

    render(
      <AgendaResults {...defaultProps({ blocks: [], hasActiveFilters: true, onClearFilters })} />,
    )

    expect(screen.getByText(/No blocks match your filters\./)).toBeInTheDocument()

    const clearBtn = screen.getByRole('button', { name: /show open tasks/i })
    expect(clearBtn).toBeInTheDocument()

    await user.click(clearBtn)
    expect(onClearFilters).toHaveBeenCalledOnce()
  })

  // 6b. Error state renders a distinct error card (NOT the benign
  // "No open tasks" empty state) so a backend failure is distinguishable
  // from a genuinely empty agenda; Retry re-invokes onRetry.
  it('#1345: renders error card (not empty state) and Retry re-runs the query', async () => {
    const user = userEvent.setup()
    const onRetry = vi.fn()

    render(<AgendaResults {...defaultProps({ blocks: [], error: true, onRetry })} />)

    // The distinct error card is shown.
    const errorCard = screen.getByTestId('agenda-error-state')
    expect(errorCard).toBeInTheDocument()
    expect(errorCard).toHaveAttribute('role', 'alert')
    expect(errorCard).toHaveTextContent(t('agenda.loadFailed'))

    // The benign empty-state copy must NOT be shown.
    expect(screen.queryByText(t('agenda.noTasks'))).not.toBeInTheDocument()

    // Retry re-runs the query.
    const retryBtn = screen.getByTestId('agenda-error-retry')
    await user.click(retryBtn)
    expect(onRetry).toHaveBeenCalledOnce()
  })

  // 6c. Error card takes precedence over the active-filter empty
  // state too (a failed filtered query is still a failure, not "no match").
  it('#1345: error card overrides the active-filter empty state', () => {
    render(<AgendaResults {...defaultProps({ blocks: [], error: true, hasActiveFilters: true })} />)

    expect(screen.getByTestId('agenda-error-state')).toBeInTheDocument()
    expect(screen.queryByText(t('agenda.noMatch'))).not.toBeInTheDocument()
  })

  // 6d. A11y audit on the error card render.
  it('#1345: a11y: no violations on the error card', async () => {
    const { container } = render(
      <AgendaResults {...defaultProps({ blocks: [], error: true, onRetry: vi.fn() })} />,
    )

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  // 7. Load more button appears when hasMore=true
  it('shows load more button when hasMore is true', async () => {
    const user = userEvent.setup()
    const onLoadMore = vi.fn()
    const blocks = [makeBlock({ id: 'B1', content: 'First batch' })]

    render(<AgendaResults {...defaultProps({ blocks, hasMore: true, onLoadMore })} />)

    const loadMoreBtn = screen.getByRole('button', { name: /load more tasks/i })
    expect(loadMoreBtn).toBeInTheDocument()

    await user.click(loadMoreBtn)
    expect(onLoadMore).toHaveBeenCalledOnce()
  })

  it.each(['{Enter}', ' '])(
    'loads more, and opens no task, on "%s" on the button (#8049)',
    async (key) => {
      const user = userEvent.setup()
      const onLoadMore = vi.fn()
      const onNavigateToPage = vi.fn()
      const blocks = [makeBlock({ id: 'B1', page_id: 'P1', content: 'First batch' })]
      render(
        <AgendaResults
          {...defaultProps({ blocks, hasMore: true, onLoadMore, onNavigateToPage })}
        />,
      )
      screen.getByRole('button', { name: /load more tasks/i }).focus()
      await user.keyboard(key)
      expect(onLoadMore).toHaveBeenCalledOnce()
      expect(onNavigateToPage).not.toHaveBeenCalled()
    },
  )

  // 7b. Hides load more when hasMore=false
  it('hides load more button when hasMore is false', () => {
    const blocks = [makeBlock({ id: 'B1', content: 'Only batch' })]

    render(<AgendaResults {...defaultProps({ blocks, hasMore: false })} />)

    expect(screen.queryByRole('button', { name: /load more/i })).not.toBeInTheDocument()
  })

  // ── #3291 partial-order warning ──────────────────────────────────────
  // Sorting and grouping run client-side over the fetched window, and every
  // backing query paginates `ORDER BY b.id ASC` — so while `hasMore` is true
  // the top item is the best of what was LOADED, not of the agenda. The pair
  // below is load-bearing as a pair: the appearance test alone would pass a
  // component that shows the notice unconditionally.
  const NOTICE = 'agenda-partial-order-notice'

  it('#3291: warns that the visible order covers only the loaded tasks', () => {
    const blocks = [
      makeBlock({ id: 'B1', content: 'Loaded task', priority: '2' }),
      makeBlock({ id: 'B2', content: 'Another loaded task', priority: '3' }),
    ]

    render(<AgendaResults {...defaultProps({ blocks, hasMore: true, sortBy: 'priority' })} />)

    const notice = screen.getByTestId(NOTICE)
    expect(notice).toHaveTextContent(t('agenda.partialOrderNotice'))
    // The copy must name the remedy, not just the defect. Asserted against
    // the resolved string rather than the key so a catalog entry that goes
    // missing (t() then echoes the key back, matching the assertion above
    // vacuously) still reddens here.
    expect(notice).toHaveTextContent(/load more/i)
    // Non-blocking polite live region (mirrors the SearchPanel capped
    // notice) — it must be announced, not merely painted.
    expect(notice).toHaveRole('status')
  })

  it('#3291: shows no warning once every matching task is loaded', () => {
    const blocks = [makeBlock({ id: 'B1', content: 'Complete set', priority: '2' })]

    render(<AgendaResults {...defaultProps({ blocks, hasMore: false, sortBy: 'priority' })} />)

    expect(screen.queryByTestId(NOTICE)).not.toBeInTheDocument()
  })

  // The deliberate decision: the DEFAULT date sort is warned about
  // too. `query_by_property` / `list_undated_tasks` / `filtered_blocks_query`
  // all end in `ORDER BY b.id ASC`, so the fetched window is the oldest-created
  // matches — uncorrelated with due date. An implementation gated on
  // `sortBy !== 'date'` would look right and be wrong; this test is what
  // distinguishes them.
  it('#3291: warns under the default date sort/group as well', () => {
    const blocks = [
      makeBlock({ id: 'B1', content: 'Dated task', due_date: '2025-06-15' }),
      makeBlock({ id: 'B2', content: 'Undated task' }),
    ]

    render(
      <AgendaResults
        {...defaultProps({ blocks, hasMore: true, sortBy: 'date', groupBy: 'date' })}
      />,
    )

    expect(screen.getByTestId(NOTICE)).toHaveTextContent(t('agenda.partialOrderNotice'))
  })

  it('#3291: shows no warning when there are no results to mis-order', () => {
    render(<AgendaResults {...defaultProps({ blocks: [], hasMore: true, sortBy: 'priority' })} />)

    expect(screen.queryByTestId(NOTICE)).not.toBeInTheDocument()
  })

  // The copy tells the user to load more; following that instruction to
  // exhaustion must retire the warning.
  it('#3291: the warning clears after the remaining tasks are loaded', async () => {
    const user = userEvent.setup()
    const onLoadMore = vi.fn()
    const blocks = [makeBlock({ id: 'B1', content: 'First batch', priority: '2' })]

    const { rerender } = render(
      <AgendaResults
        {...defaultProps({ blocks, hasMore: true, sortBy: 'priority', onLoadMore })}
      />,
    )
    expect(screen.getByTestId(NOTICE)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /load more tasks/i }))
    expect(onLoadMore).toHaveBeenCalledOnce()

    const allBlocks = [...blocks, makeBlock({ id: 'B2', content: 'Second batch', priority: '1' })]
    rerender(
      <AgendaResults
        {...defaultProps({ blocks: allBlocks, hasMore: false, sortBy: 'priority', onLoadMore })}
      />,
    )

    expect(screen.getByText('Second batch')).toBeInTheDocument()
    expect(screen.queryByTestId(NOTICE)).not.toBeInTheDocument()
  })

  // No separate axe audit for the notice: the pre-existing `a11y: no
  // violations` case below already renders with `hasMore: true`, so it
  // already runs axe over the notice. A dedicated one could not fail unless
  // that one did — coverage-shaped, but with no discriminating power.

  // 7c. Loading skeleton on initial load
  it('shows loading skeleton during initial load', () => {
    const { container } = render(<AgendaResults {...defaultProps({ blocks: [], loading: true })} />)

    expect(container.querySelector('[data-slot="skeleton"]')).toBeInTheDocument()
    expect(container.querySelector('[aria-busy="true"]')).toBeInTheDocument()
  })

  // 7d. Screen reader announces result count
  it('announces result count via role="status"', () => {
    const blocks = [
      makeBlock({ id: 'B1', content: 'Task 1' }),
      makeBlock({ id: 'B2', content: 'Task 2' }),
    ]

    render(<AgendaResults {...defaultProps({ blocks })} />)

    // `getAllByRole`, not `getByRole`: with `hasMore: true` this component
    // renders TWO polite live regions — this sr-only count and the #3291
    // partial-order notice — and the singular query throws on multiple
    // matches. This case passes `hasMore: false`, so it sees one today; the
    // plural form keeps it from becoming a trap for whoever next flips that
    // prop for an unrelated reason.
    const [statusRegion] = screen.getAllByRole('status')
    expect(statusRegion).toHaveTextContent('2 results')
  })

  // 8. A11y audit passes (axe)
  it('a11y: no violations', async () => {
    const blocks = [
      makeBlock({
        id: 'B1',
        todo_state: 'TODO',
        priority: '1',
        content: 'accessible task',
        due_date: '2025-06-15',
      }),
      makeBlock({ id: 'B2', todo_state: 'DOING', content: 'in-progress task' }),
      makeBlock({ id: 'B3', todo_state: 'DONE', content: 'done task' }),
    ]
    const pageTitles = new Map([['PAGE1', 'Page Title']])

    const { container } = render(
      <AgendaResults {...defaultProps({ blocks, pageTitles, hasMore: true })} />,
    )

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  // 9. Date group headers with groupBy=date
  it('renders date group headers when groupBy=date', () => {
    const now = new Date()
    const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
    const overdueDate = format(subDays(new Date(), 30), 'yyyy-MM-dd')
    const blocks = [
      makeBlock({ id: 'B1', due_date: todayStr, todo_state: 'TODO' }),
      makeBlock({ id: 'B2', due_date: overdueDate, todo_state: 'TODO' }),
    ]

    render(<AgendaResults {...defaultProps({ blocks })} groupBy="date" />)

    // Should see group headers
    expect(screen.getAllByTestId('agenda-group-header').map((h) => h.textContent)).toEqual([
      expect.stringContaining('Overdue'),
      expect.stringContaining('Today'),
    ])
  })

  it('has Move to today beside Overdue alone, for the tasks under it', async () => {
    const blocks = [
      makeBlock({ id: 'NOW', due_date: format(new Date(), 'yyyy-MM-dd'), todo_state: 'TODO' }),
      makeBlock({ id: 'LATE', due_date: '2020-01-02', todo_state: 'TODO' }),
      makeBlock({ id: 'LATER', scheduled_date: '2020-01-03', todo_state: 'TODO' }),
    ]
    const { container } = render(<AgendaResults {...defaultProps({ blocks })} groupBy="date" />)
    const button = screen.getByRole('button', { name: 'Move to today' })
    expect(
      within(button.closest('li') as HTMLElement).getByTestId('agenda-group-header'),
    ).toHaveTextContent('Overdue')
    expect(await axe(container)).toHaveNoViolations()

    await userEvent.setup().click(button)
    expect(mockedMoveLateTasks.mock.calls.map(([tasks]) => tasks.map((task) => task.id))).toEqual([
      ['LATE', 'LATER'],
    ])
  })

  // `GROUP_I18N` (the label → i18n-key lookup for grouped headers)
  // used to be a plain `Record<string, string>` object literal indexed by
  // the raw, unsanitized `group.label`. `{}['constructor']` resolves
  // through the prototype chain to `Object.prototype.constructor`, a
  // function, which is truthy — so the header called `t(aFunction)`
  // instead of falling back to the raw label. Verified at runtime (not
  // just by reading): real i18next's `t()` given that function returns
  // `''`, so the header lost its heading text entirely.
  //
  // Driven through `groupBy="page"`, NOT `groupBy="date"`, and that choice
  // is load-bearing. A DATE bucket carries `special: null`, so
  // `groupI18nKey` early-returns before the lookup is ever touched — a
  // date-driven version of this test stays GREEN with the `Map` reverted
  // to a `Record` and therefore proves nothing. The non-date groupers
  // (`page`/`state`/`priority`) set no `special`, so their labels are the
  // only ones that still reach the lookup, which makes a page TITLED
  // `constructor` the live hazard.
  it('renders "constructor" as a literal group label, not Object.prototype.constructor (#3845)', () => {
    const blocks = [makeBlock({ id: 'B1', page_id: 'PCTOR', todo_state: 'TODO' })]

    render(
      <AgendaResults
        {...defaultProps({ blocks, pageTitles: new Map([['PCTOR', 'constructor']]) })}
        groupBy="page"
      />,
    )

    const header = screen.getByTestId('agenda-group-header')
    expect(header).toHaveTextContent('constructor')
  })

  it.each([
    ['page', 'No page', 'agenda.noPage'],
    ['priority', 'No priority', 'agenda.noPriority'],
    ['state', 'No state', 'agenda.noState'],
  ] as const)(
    'by %s, translates the "%s" group and no page of that title',
    (groupBy, words, key) => {
      const blocks = [
        makeBlock({ id: 'B1', page_id: null, todo_state: null, priority: null }),
        makeBlock({ id: 'B2', page_id: 'P2', todo_state: 'TODO', priority: '1' }),
      ]
      const props = defaultProps({ blocks, pageTitles: new Map([['P2', words]]) })
      const headers = () =>
        screen.getAllByTestId('agenda-group-header').map((h) => h.textContent?.replace(/ \d+$/, ''))
      i18n.addResource('en', 'translation', key, 'Translated')
      try {
        const { unmount } = render(<AgendaResults {...props} groupBy={groupBy} />)
        expect(headers()).toContain('Translated')
        unmount()
        render(<AgendaResults {...props} groupBy="page" />)
        expect(headers()).toContain(words)
      } finally {
        i18n.addResource('en', 'translation', key, words)
      }
    },
  )

  it('renders flat list when groupBy=none', () => {
    const overdueDate = format(subDays(new Date(), 30), 'yyyy-MM-dd')
    const blocks = [
      makeBlock({ id: 'B1', due_date: overdueDate, todo_state: 'TODO', content: 'Task A' }),
      makeBlock({ id: 'B2', due_date: '2025-12-01', todo_state: 'TODO', content: 'Task B' }),
    ]

    render(<AgendaResults {...defaultProps({ blocks })} groupBy="none" />)

    // Should NOT see group headers
    expect(screen.queryByText('Overdue')).not.toBeInTheDocument()
    // Both tasks should be in the flat list
    expect(screen.getByText('Task A')).toBeInTheDocument()
    expect(screen.getByText('Task B')).toBeInTheDocument()
  })

  it('sorts blocks by date > state > priority even in flat mode', () => {
    const blocks = [
      makeBlock({
        id: 'B2',
        due_date: '2025-06-20',
        todo_state: 'TODO',
        priority: '2',
        content: 'Later task',
      }),
      makeBlock({
        id: 'B1',
        due_date: '2025-06-15',
        todo_state: 'TODO',
        priority: '1',
        content: 'Earlier task',
      }),
    ]

    render(<AgendaResults {...defaultProps({ blocks })} />)

    const items = screen.getAllByRole('listitem')
    expect(items[0]).toHaveTextContent('Earlier task')
    expect(items[1]).toHaveTextContent('Later task')
  })

  it('renders priority group headers when groupBy is priority', () => {
    const blocks = [
      makeBlock({ id: 'B1', priority: '1', content: 'Urgent' }),
      makeBlock({ id: 'B2', priority: '2', content: 'Medium' }),
      makeBlock({ id: 'B3', priority: '3', content: 'Low' }),
      makeBlock({ id: 'B4', priority: null, content: 'None' }),
    ]

    const { container } = render(<AgendaResults {...defaultProps({ blocks })} groupBy="priority" />)

    const headers = container.querySelectorAll('.agenda-group-header')
    const labels = [...headers].map((h) => h.textContent?.replace(/ \d+$/, ''))
    expect(labels).toEqual(['P1', 'P2', 'P3', 'No priority'])

    // Count badges
    const badges = screen.getAllByText('1')
    expect(badges.length).toBe(4)
  })

  it('renders state group headers when groupBy is state', () => {
    const blocks = [
      makeBlock({ id: 'B1', todo_state: 'DOING', content: 'In progress' }),
      makeBlock({ id: 'B2', todo_state: 'TODO', content: 'Pending' }),
      makeBlock({ id: 'B3', todo_state: 'DONE', content: 'Finished' }),
      makeBlock({ id: 'B4', todo_state: null, content: 'Unset' }),
    ]

    const { container } = render(<AgendaResults {...defaultProps({ blocks })} groupBy="state" />)

    const headers = container.querySelectorAll('.agenda-group-header')
    const labels = [...headers].map((h) => h.textContent?.replace(/ \d+$/, ''))
    expect(labels).toEqual(['DOING', 'TODO', 'DONE', 'No state'])

    // Count badges
    const badges = screen.getAllByText('1')
    expect(badges.length).toBe(4)
  })

  it('renders group headers with the SectionGroupHeader primitive as <h2>, keeping the group colour', () => {
    const blocks = [
      makeBlock({ id: 'B1', todo_state: 'DOING', content: 'In progress' }),
      makeBlock({ id: 'B2', todo_state: null, content: 'Unset' }),
    ]

    render(<AgendaResults {...defaultProps({ blocks })} groupBy="state" />)

    const [doing, noState] = screen.getAllByTestId('agenda-group-header')
    for (const header of [doing, noState]) {
      expect(header?.tagName).toBe('H2')
      expect(header).toHaveAttribute('data-slot', 'section-group-header')
    }
    // The per-group colour replaces the primitive's default muted text.
    expect(doing).toHaveClass('text-status-pending-foreground')
    expect(doing).not.toHaveClass('text-muted-foreground')
    expect(noState).toHaveClass('text-muted-foreground')
  })

  it('groups by page when groupBy is page', () => {
    const blocks = [
      makeBlock({
        id: 'B1',
        page_id: '01AAAAAAAAAAAAAAAAAAAAPAGE',
        content: 'Task in Project A',
        todo_state: 'TODO',
      }),
      makeBlock({
        id: 'B2',
        page_id: '01BBBBBBBBBBBBBBBBBBBBPAGE',
        content: 'Task in Project B',
        todo_state: 'DOING',
      }),
      makeBlock({
        id: 'B3',
        page_id: '01AAAAAAAAAAAAAAAAAAAAPAGE',
        content: 'Another task in Project A',
        todo_state: 'DONE',
      }),
    ]
    const pageTitles = new Map([
      ['01AAAAAAAAAAAAAAAAAAAAPAGE', 'Project A'],
      ['01BBBBBBBBBBBBBBBBBBBBPAGE', 'Project B'],
    ])

    seedPageIcons('SPACE_1', { '01AAAAAAAAAAAAAAAAAAAAPAGE': '🌱' })
    useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
    const { container, rerender } = render(
      <AgendaResults {...defaultProps({ blocks, pageTitles })} groupBy="page" />,
    )

    const headers = container.querySelectorAll('.agenda-group-header')
    const labels = [...headers].map((h) => h.textContent?.replace(/^🌱| \d+$/g, ''))
    expect(labels).toEqual(['Project A', 'Project B'])
    expect([...headers].map((h) => h.querySelector('[data-page-icon]')?.textContent)).toEqual([
      '🌱',
      undefined,
    ])

    // Project A has 2 blocks, Project B has 1
    expect(screen.getByText('2')).toHaveAttribute('data-variant', 'metadata')
    expect(screen.getByText('1')).toHaveAttribute('data-variant', 'metadata')

    // Another grouping's heading names no page, so it has no icon.
    rerender(<AgendaResults {...defaultProps({ blocks, pageTitles })} groupBy="state" />)
    expect(container.querySelectorAll('.agenda-group-header').length).toBe(3)
    expect(container.querySelector('.agenda-group-header [data-page-icon]')).toBeNull()
  })

  it('a journal page reads as the journal header does, in its group header and its rows’ link (#6544)', async () => {
    localStorage.clear()
    const user = userEvent.setup()
    const today = format(new Date(), 'yyyy-MM-dd')
    const journalHeader = formatJournalTitle(today, 'locale')
    expect(journalHeader).not.toBe(today)
    const blocks = [makeBlock({ id: 'B1', page_id: 'DAY', content: 'Task today' })]
    const pageTitles = new Map([['DAY', today]])

    const { rerender } = render(
      <AgendaResults {...defaultProps({ blocks, pageTitles })} groupBy="page" />,
    )

    expect(screen.getByTestId('agenda-group-header')).toHaveTextContent(`${journalHeader} 1`)
    // The heading names the page, so its rows do not.
    expect(screen.queryByRole('link', { name: journalHeader })).toBeNull()
    rerender(<AgendaResults {...defaultProps({ blocks, pageTitles })} groupBy="date" />)
    useNavigationStore.setState({ currentView: 'pages' })
    await user.click(screen.getByRole('link', { name: journalHeader }))
    // Only the display changes: the stored ISO title still routes to that journal day.
    expect(useNavigationStore.getState().currentView).toBe('journal')
    expect(selectPageStack(useTabsStore.getState())).toHaveLength(0)
  })

  it('a journal page follows the configured journal date format (#6544)', () => {
    localStorage.setItem('journal-date-format', 'dd/MM/yyyy')
    const blocks = [makeBlock({ id: 'B1', page_id: 'DAY', content: 'Task' })]
    const pageTitles = new Map([['DAY', '2026-11-11']])

    const { rerender } = render(
      <AgendaResults {...defaultProps({ blocks, pageTitles })} groupBy="page" />,
    )
    expect(screen.getByTestId('agenda-group-header')).toHaveTextContent('11/11/2026 1')

    rerender(<AgendaResults {...defaultProps({ blocks, pageTitles })} groupBy="date" />)
    expect(screen.getByRole('link', { name: '11/11/2026' })).toBeInTheDocument()
  })

  it('shows "No page" group for blocks without page_id', () => {
    const blocks = [
      makeBlock({
        id: 'B1',
        page_id: '01AAAAAAAAAAAAAAAAAAAAPAGE',
        content: 'Task with page',
        todo_state: 'TODO',
      }),
      makeBlock({
        id: 'B2',
        page_id: null,
        content: 'Orphan task',
        todo_state: 'TODO',
      }),
    ]
    const pageTitles = new Map([['01AAAAAAAAAAAAAAAAAAAAPAGE', 'My Page']])

    const { container } = render(
      <AgendaResults {...defaultProps({ blocks, pageTitles })} groupBy="page" />,
    )

    const headers = container.querySelectorAll('.agenda-group-header')
    const labels = [...headers].map((h) => h.textContent?.replace(/ \d+$/, ''))
    expect(labels).toEqual(['My Page', 'No page'])
  })

  it('a11y: no violations with page grouping', async () => {
    const blocks = [
      makeBlock({ id: 'B1', page_id: '01AAAAAAAAAAAAAAAAAAAAPAGE', todo_state: 'TODO' }),
      makeBlock({ id: 'B2', page_id: '01BBBBBBBBBBBBBBBBBBBBPAGE', todo_state: 'DOING' }),
      makeBlock({ id: 'B3', page_id: '01AAAAAAAAAAAAAAAAAAAAPAGE', todo_state: 'DONE' }),
    ]
    const pageTitles = new Map([
      ['01AAAAAAAAAAAAAAAAAAAAPAGE', 'Project A'],
      ['01BBBBBBBBBBBBBBBBBBBBPAGE', 'Project B'],
    ])

    const { container } = render(
      <AgendaResults {...defaultProps({ blocks, pageTitles })} groupBy="page" />,
    )

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('a11y: no violations with "No page" group', async () => {
    const blocks = [
      makeBlock({ id: 'B1', page_id: '01AAAAAAAAAAAAAAAAAAAAPAGE', todo_state: 'TODO' }),
      makeBlock({ id: 'B2', page_id: null, todo_state: 'DOING' }),
    ]
    const pageTitles = new Map([['01AAAAAAAAAAAAAAAAAAAAPAGE', 'My Page']])

    const { container } = render(
      <AgendaResults {...defaultProps({ blocks, pageTitles })} groupBy="page" />,
    )

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  // 12. sortBy="priority" sorts blocks by priority first
  it('sortBy="priority" sorts blocks by priority first', () => {
    const blocks = [
      makeBlock({ id: 'B1', priority: '3', due_date: '2025-06-10', content: 'Low prio' }),
      makeBlock({ id: 'B2', priority: '1', due_date: '2025-06-20', content: 'High prio' }),
    ]

    render(<AgendaResults {...defaultProps({ blocks })} groupBy="none" sortBy="priority" />)

    const items = screen.getAllByRole('listitem')
    // priority-first: P1 before P3, regardless of date
    expect(items[0]).toHaveTextContent('High prio')
    expect(items[1]).toHaveTextContent('Low prio')
  })

  it.each(['date', 'priority', 'state', 'page'] as const)(
    'sorts within a group by what is chosen (group by %s)',
    (groupBy) => {
      const task = { due_date: '2099-01-05', todo_state: 'TODO', priority: '2' }
      // In one group each time, and led by another task in every other sort.
      const own = {
        date: { due_date: '2099-01-05', todo_state: 'DONE' },
        priority: { due_date: '2099-01-04' },
        state: { due_date: '2099-01-09' },
        page: { due_date: '2099-01-09', todo_state: 'DONE' },
      }[groupBy]
      const sortBy = groupBy === 'priority' ? 'date' : 'priority'
      const blocks = [
        makeBlock({ id: 'A', content: 'second', ...task }),
        makeBlock({
          id: 'B',
          content: 'first',
          ...task,
          ...own,
          ...(sortBy === 'priority' && { priority: '1' }),
        }),
      ]
      render(<AgendaResults {...defaultProps({ blocks })} groupBy={groupBy} sortBy={sortBy} />)
      expect(screen.getAllByTestId('agenda-results-item').map((r) => r.textContent)).toEqual([
        expect.stringContaining('first'),
        expect.stringContaining('second'),
      ])
    },
  )

  // 13. sortBy="state" sorts blocks by state first
  it('sortBy="state" sorts blocks by state first', () => {
    const blocks = [
      makeBlock({ id: 'B1', todo_state: 'DONE', due_date: '2025-06-10', content: 'Finished task' }),
      makeBlock({ id: 'B2', todo_state: 'DOING', due_date: '2025-06-20', content: 'Active task' }),
      makeBlock({ id: 'B3', todo_state: 'TODO', due_date: '2025-06-15', content: 'Pending task' }),
    ]

    render(<AgendaResults {...defaultProps({ blocks })} groupBy="none" sortBy="state" />)

    const items = screen.getAllByRole('listitem')
    // state-first: DOING > TODO > DONE
    expect(items[0]).toHaveTextContent('Active task')
    expect(items[1]).toHaveTextContent('Pending task')
    expect(items[2]).toHaveTextContent('Finished task')
  })

  // 14. Clicking page title in breadcrumb navigates to the page via PageLink
  it('clicking page title in breadcrumb navigates to the page', async () => {
    const user = userEvent.setup()
    const blocks = [
      makeBlock({
        id: 'B1',
        parent_id: 'PAGE1',
        page_id: 'PAGE1',
        content: 'Task with breadcrumb',
      }),
    ]
    const pageTitles = new Map([['PAGE1', 'My Project Page']])

    render(<AgendaResults {...defaultProps({ blocks, pageTitles })} />)

    const pageLink = screen.getByRole('link', { name: 'My Project Page' })
    await user.click(pageLink)

    const navState = useNavigationStore.getState()
    expect(navState.currentView).toBe('page-editor')
    expect(selectPageStack(useTabsStore.getState())).toHaveLength(1)
    expect(selectPageStack(useTabsStore.getState())[0]?.pageId).toBe('PAGE1')
    expect(selectPageStack(useTabsStore.getState())[0]?.title).toBe('My Project Page')
  })

  // 15. Dependency indicator renders in metadata when block has blocked_by property
  it('renders dependency indicator when block has blocked_by property', async () => {
    mockGetBatchProperties.mockResolvedValue({
      B1: [
        {
          key: 'blocked_by',
          value_text: null,
          value_num: null,
          value_date: null,
          value_ref: 'BLOCKER1',
        },
      ],
    })
    mockBatchResolve.mockResolvedValue([
      { id: 'BLOCKER1', content: 'Blocking task', block_type: 'block', deleted: false },
    ])

    const blocks = [makeBlock({ id: 'B1', content: 'Blocked task' })]
    render(<AgendaResults {...defaultProps({ blocks })} />)

    await waitFor(() => {
      expect(screen.getByTestId('dependency-indicator')).toBeInTheDocument()
    })

    expect(screen.getByTestId('icon-link2')).toBeInTheDocument()
  })

  // 16. No dependency indicator when block has no blocked_by property
  it('does not render dependency indicator when block has no blocked_by property', async () => {
    mockGetBatchProperties.mockResolvedValue({ B1: [] })

    const blocks = [makeBlock({ id: 'B1', content: 'Normal task' })]
    render(<AgendaResults {...defaultProps({ blocks })} />)

    await waitFor(() => {
      expect(mockGetBatchProperties).toHaveBeenCalledWith(['B1'])
    })

    expect(screen.queryByTestId('dependency-indicator')).not.toBeInTheDocument()
  })

  // A single `getBatchProperties` IPC fires for N
  // agenda rows — replaces the previous N per-row `getProperties` IPCs.
  it('fires one getBatchProperties IPC for N rendered rows', async () => {
    mockGetBatchProperties.mockResolvedValue({})
    const blocks = Array.from({ length: 50 }, (_, i) =>
      makeBlock({ id: `B${i + 1}`, content: `Task ${i + 1}` }),
    )
    render(<AgendaResults {...defaultProps({ blocks })} />)

    await waitFor(() => {
      expect(mockGetBatchProperties).toHaveBeenCalled()
    })

    // Exactly one batch IPC for all 50 rows (was 50 separate IPCs).
    expect(mockGetBatchProperties).toHaveBeenCalledTimes(1)
    const expectedIds = blocks.map((b) => b.id)
    expect(mockGetBatchProperties).toHaveBeenCalledWith(expectedIds)
    // Regression guard: the per-block fallback path must NOT fire when
    // the provider is mounted at the AgendaResults parent.
    expect(mockGetProperties).not.toHaveBeenCalled()
  })

  // Properties batch must be invalidated on a
  // property-change event so the dependency indicator picks up fresh
  // Data after a property edit. moved the
  // invalidation signal from a `propertiesCacheRef.clear()` effect to
  // the `BatchPropertiesProvider`'s `invalidationKey` prop.
  it('refetches batch properties on block:properties-changed event', async () => {
    mockGetBatchProperties.mockResolvedValue({})

    const blocks = [makeBlock({ id: 'B1', content: 'Cached task' })]
    const { rerender } = render(<AgendaResults {...defaultProps({ blocks })} />)

    // Initial mount fires one batch IPC for the visible rows.
    await waitFor(() => {
      expect(mockGetBatchProperties).toHaveBeenCalledWith(['B1'])
    })
    expect(mockGetBatchProperties).toHaveBeenCalledTimes(1)

    // Re-rendering with the same blocks (same membership) does NOT
    // refetch — the provider's stable membership key ignores reference
    // changes when contents are identical.
    rerender(<AgendaResults {...defaultProps({ blocks })} />)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(mockGetBatchProperties).toHaveBeenCalledTimes(1)

    // Simulate a `block:properties-changed` event: the hook bumps
    // invalidationKey, which must trigger a batch refetch.
    mockInvalidationKey = 1
    rerender(<AgendaResults {...defaultProps({ blocks })} />)
    await waitFor(() => {
      expect(mockGetBatchProperties).toHaveBeenCalledTimes(2)
    })
  })

  it('keeps the keyboard on its row when a tick reloads the tasks, and starts over on other filters', async () => {
    const user = userEvent.setup()
    const load = () => ['B1', 'B2', 'B3'].map((id) => makeBlock({ id, content: `Task ${id}` }))
    const open = [{ dimension: 'status' as const, values: ['TODO'] }]
    const props = (filters: typeof open) => ({ ...defaultProps({ blocks: load() }), filters })
    const { rerender } = render(<AgendaResults {...props(open)} />)
    const tabStop = () => document.querySelector('[data-block-list-item][tabindex="0"]')
    act(() => (tabStop() as HTMLElement).focus())
    await user.keyboard('{ArrowDown}{ArrowDown}')
    expect(tabStop()).toHaveTextContent('Task B3')

    rerender(<AgendaResults {...props([...open])} />)
    expect(tabStop()).toHaveTextContent('Task B3')
    expect(tabStop()).toHaveFocus()

    rerender(<AgendaResults {...props([{ dimension: 'status', values: ['DONE'] }])} />)
    expect(tabStop()).toHaveTextContent('Task B1')
  })

  it.each([
    ['checkbox', '.task-marker'],
    ['priority', '.priority-badge'],
    ['date', '.due-date-chip'],
    ['reschedule button', '.reschedule-btn'],
  ])('an arrow key on a row’s %s goes to the row beside that one', async (_name, control) => {
    const user = userEvent.setup()
    const blocks = ['B1', 'B2', 'B3', 'B4'].map((id) =>
      makeBlock({
        id,
        content: `Task ${id}`,
        todo_state: 'TODO',
        priority: '1',
        due_date: control === '.reschedule-btn' ? null : '2025-06-15',
      }),
    )
    render(<AgendaResults {...defaultProps({ blocks })} />)
    const rows = screen.getAllByTestId('agenda-results-item')
    const press = async (row: number, key: string) => {
      act(() => rows[row]?.querySelector<HTMLElement>(control)?.focus())
      await user.keyboard(key)
    }

    // The cursor is still on the first row.
    await press(2, '{ArrowDown}')
    expect(rows[3]).toHaveFocus()
    expect(rows[3]).toHaveAttribute('tabindex', '0')

    await press(2, '{ArrowUp}')
    expect(rows[1]).toHaveFocus()

    // Beside the cursor's own row.
    await press(0, '{ArrowDown}')
    expect(rows[1]).toHaveFocus()
    expect(rows.filter((row) => row.tabIndex === 0)).toEqual([rows[1]])
  })

  it('has the keys as it opens: an arrow goes to its first row, and Enter opens none', async () => {
    const user = userEvent.setup()
    const onNavigateToPage = vi.fn()
    const blocks = ['B1', 'B2', 'B3'].map((id) => makeBlock({ id, content: `Task ${id}` }))
    const props = { ...defaultProps({ blocks: [] }), onNavigateToPage }
    const { rerender } = render(<AgendaResults {...props} />)
    expect(document.body).toHaveFocus()
    rerender(<AgendaResults {...props} blocks={blocks} />)
    expect(screen.getByText('Task B1').closest('.agenda-results')).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(onNavigateToPage).not.toHaveBeenCalled()
    await user.keyboard('{ArrowDown}')
    expect(screen.getAllByTestId('agenda-results-item')[0]).toHaveFocus()
  })

  it('takes the focus from no field', () => {
    const field = document.createElement('input')
    document.body.append(field)
    onTestFinished(() => field.remove())
    field.focus()
    render(<AgendaResults {...defaultProps({ blocks: [makeBlock({ id: 'B1' })] })} />)
    expect(field).toHaveFocus()
  })

  it('starts over in another space, whose filters can be the same', async () => {
    const user = userEvent.setup()
    const blocks = ['B1', 'B2', 'B3'].map((id) => makeBlock({ id, content: `Task ${id}` }))
    render(<AgendaResults {...defaultProps({ blocks })} />)
    const tabStop = () => document.querySelector('[data-block-list-item][tabindex="0"]')
    act(() => (tabStop() as HTMLElement).focus())
    await user.keyboard('{ArrowDown}{ArrowDown}')
    expect(tabStop()).toHaveTextContent('Task B3')

    const { currentSpaceId } = useSpaceStore.getState()
    onTestFinished(() => {
      useSpaceStore.setState({ currentSpaceId })
    })
    act(() => {
      useSpaceStore.setState({ currentSpaceId: 'SPACE_OTHER' })
    })
    expect(tabStop()).toHaveTextContent('Task B1')
  })

  // The due date chip is the one date chip: its 44 px target is the
  // invisible hit area, never a taller painted pill.
  it('due date chip takes its touch target from the hit area', () => {
    const blocks = [makeBlock({ id: 'B1', content: 'Has deadline', due_date: '2025-04-15' })]

    render(<AgendaResults {...defaultProps({ blocks })} />)

    const chip = document.querySelector('.agenda-results-due')
    expect(chip).toHaveAttribute('data-date-kind', 'due')
    expect(chip).toHaveClass('touch-hit-area')
    expect(chip?.className).not.toContain('coarse:')
  })

  // Agenda items no longer truncate content with line-clamp-2
  it('agenda content span has no line-clamp-2', () => {
    const longContent =
      'A long agenda item that would previously have been clamped to two lines'.repeat(3)
    const blocks = [makeBlock({ id: 'B1', content: longContent })]

    render(<AgendaResults {...defaultProps({ blocks })} />)

    const contentSpan = screen.getByText(longContent)
    expect(contentSpan.className).not.toContain('line-clamp-2')
  })
})

describe('groupI18nKey (#3845)', () => {
  // The i18n lookup is not observable through a rendered header: the app
  // pins a single locale, so `t('agenda.today')` renders the literal
  // string "Today" — identical to the raw label a date bucket would show.
  // Testing the decision directly is what makes it covered rather than
  // merely written. (An earlier draft of this PR asserted the rendered
  // text instead; that test passed with the fix reverted.)
  const LOOKUP = new Map<SpecialLabel, string>([
    ['Overdue', 'agenda.overdue'],
    ['Today', 'agenda.today'],
    ['No page', 'agenda.noPage'],
  ])
  const group = (over: Partial<AgendaGroup>): AgendaGroup =>
    ({ label: 'x', blocks: [], ...over }) as AgendaGroup

  it('translates a genuine special bucket', () => {
    expect(groupI18nKey(group({ label: 'Today', special: 'Today' }), LOOKUP)).toBe('agenda.today')
  })

  it('NEVER translates a date bucket, even one labelled like a special', () => {
    // The whole point. `special: null` marks a groupByDate DATE bucket;
    // its label spelling "Today" must not resolve to agenda.today.
    expect(groupI18nKey(group({ label: 'Today', special: null }), LOOKUP)).toBeUndefined()
  })

  it('never translates a label without a discriminant: it is the user’s own', () => {
    expect(groupI18nKey(group({ label: 'No page' }), LOOKUP)).toBeUndefined()
  })
})
