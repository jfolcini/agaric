/**
 * Tests for DonePanel component.
 *
 * Validates:
 *  1. Renders with items showing count header ("Completed 3")
 *  2. Returns null / does not render when no items (totalCount 0)
 *  3. Groups by source page with page titles
 *  4. Sort blocks by ID descending within groups
 *  5. Shows nothing while the first read is in flight
 *  6. Shows source page breadcrumb from batchResolve
 *  7. Click navigates to source page
 *  8. Shows each block's checkbox, which opens the task again, its priority and its dates
 *  9. "Load more" button when hasMore=true
 *  10. Collapse/expand toggle works
 *  11. Re-fetches on date prop change
 *  12. A11y audit passes (axe)
 */

import { invoke } from '@tauri-apps/api/core'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makeBlockRow } from '@/__tests__/fixtures'
import { stubInvoke } from '@/__tests__/helpers/invoke'
import { mockReactVirtual } from '@/__tests__/mocks/react-virtual'
import { toast } from '@/__tests__/mocks/sonner'
import { recordGraphStructureChange } from '@/lib/graph-structure-events'
import { t } from '@/lib/i18n'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'

// `queryByProperty` / `batchResolve` retired their hand-written
// wrappers; the panel calls `commands.*` and unwraps the `Result` envelope, so
// the spies resolve raw data and the mock wraps it in `{ status: 'ok', data }`.
const { mockedQueryByProperty, mockedBatchResolve } = vi.hoisted(() => ({
  mockedQueryByProperty: vi.fn(),
  mockedBatchResolve: vi.fn(),
}))
vi.mock('@/lib/bindings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/bindings')>()
  return {
    ...actual,
    commands: {
      ...actual.commands,
      queryByProperty: (...args: unknown[]) =>
        mockedQueryByProperty(...args).then((data: unknown) => ({ status: 'ok', data })),
      batchResolve: (...args: unknown[]) =>
        mockedBatchResolve(...args).then((data: unknown) => ({ status: 'ok', data })),
    },
  }
})

// Mirror the PageBrowser mock so
// jsdom's zero-height scroll container doesn't collapse the virtual
// list to zero rows. Returns every row so existing assertions querying
// by content / role / test-id still see the full list.
vi.mock('@tanstack/react-virtual', () => mockReactVirtual())

vi.mock('@/hooks/useBlockPropertyEvents', () => ({
  useBlockPropertyEvents: vi.fn(() => ({ invalidationKey: 0 })),
}))

vi.mock('lucide-react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('lucide-react')>()),
  ChevronRight: (props: Record<string, unknown>) => <svg data-testid="chevron-right" {...props} />,
  ChevronDown: (props: Record<string, unknown>) => <svg data-testid="chevron-down" {...props} />,
  Check: (props: Record<string, unknown>) => <svg data-testid="check" {...props} />,
  Loader2: (props: Record<string, unknown>) => <svg data-testid="loader-spinner" {...props} />,
  CalendarDays: (props: Record<string, unknown>) => <svg data-testid="calendar-days" {...props} />,
  CalendarClock: (props: Record<string, unknown>) => (
    <svg data-testid="calendar-clock" {...props} />
  ),
  Flag: (props: Record<string, unknown>) => <svg data-testid="flag" {...props} />,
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

const mockNavigateToPage = vi.fn()

vi.mock('@/components/pages/PageLink', () => ({
  PageLink: ({
    pageId,
    title,
    className,
  }: {
    pageId: string
    title: string
    className?: string
  }) => (
    <button
      type="button"
      data-testid={`page-link-${pageId}`}
      className={className}
      onClick={(e) => {
        e.stopPropagation()
        mockNavigateToPage(pageId, title)
      }}
    >
      {title}
    </button>
  ),
}))

import { makeBlock } from '@/__tests__/fixtures'
import { DonePanel } from '@/components/agenda/DonePanel'
import { useBlockPropertyEvents } from '@/hooks/useBlockPropertyEvents'
import { queryClient } from '@/lib/query-client'

const emptyResponse = {
  items: [],
  next_cursor: null,
  has_more: false,
  total_count: null,
}

beforeEach(() => {
  vi.clearAllMocks()
  // Isolate the module-level TanStack singleton between tests: clear
  // cached pages so each render refetches through the mocked IPC.
  queryClient.clear()
  mockNavigateToPage.mockClear()
  mockedQueryByProperty.mockResolvedValue(emptyResponse)
  mockedBatchResolve.mockResolvedValue([])
  vi.mocked(useBlockPropertyEvents).mockReturnValue({ invalidationKey: 0 })
  // An ACTIVE space, so the scope assertions below distinguish
  // `toSpaceScope(currentSpaceId)` from a hardcoded `{ kind: 'global' }`.
  useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
  // Titles a test resolves are written back to the shared cache.
  useResolveStore.setState({ cache: new Map(), version: 0 })
})

/** The panel header's accessible name: its label, then its count. */
const doneHeader = (count: number) => `${t('donePanel.title')} ${count}`

describe('DonePanel', () => {
  // No active space: nothing is listed and nothing is dispatched.
  it('dispatches nothing and renders nothing while there is no active space', async () => {
    useSpaceStore.setState({ currentSpaceId: null })

    const { container } = render(<DonePanel date="2025-06-15" />)
    await waitFor(() => {
      expect(container.querySelector('[aria-busy="true"]')).toBeNull()
    })

    expect(mockedQueryByProperty).not.toHaveBeenCalled()
    expect(mockedBatchResolve).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: doneHeader(0) })).not.toBeInTheDocument()
  })

  // 1. Renders with items showing count header ("Completed 3")
  it('renders header with correct count', async () => {
    mockedQueryByProperty.mockResolvedValue({
      items: [makeBlock({ id: 'B1' }), makeBlock({ id: 'B2' }), makeBlock({ id: 'B3' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    render(<DonePanel date="2025-06-15" />)

    expect(await screen.findByRole('button', { name: doneHeader(3) })).toBeInTheDocument()
  })

  it('leaves the page to scroll the list, and stands the first row at its top', async () => {
    mockedQueryByProperty.mockResolvedValue({ ...emptyResponse, items: [makeBlock({ id: 'B1' })] })
    const rect = vi
      .spyOn(HTMLUListElement.prototype, 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(0, 100, 300, 40))
    render(
      <div data-slot="scroll-area-viewport" data-testid="page">
        <DonePanel date="2025-06-15" />
      </div>,
    )

    const list = await screen.findByRole('list')
    expect(list.closest('[data-slot="scroll-area-viewport"]')).toBe(screen.getByTestId('page'))
    expect(list.firstElementChild).toHaveStyle({ transform: 'translateY(0px)' })
    rect.mockRestore()
  })

  // 1b. Singular count
  it('renders singular count header ("Completed 1")', async () => {
    mockedQueryByProperty.mockResolvedValue({
      items: [makeBlock({ id: 'B1' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    render(<DonePanel date="2025-06-15" />)

    expect(await screen.findByRole('button', { name: doneHeader(1) })).toBeInTheDocument()
  })

  // 2. Empty panels are clutter (live UX review): the panel renders nothing
  // (returns null) when it has no items — no EmptyState placeholder.
  it('renders nothing when no items', async () => {
    mockedQueryByProperty.mockResolvedValue(emptyResponse)

    const { container } = render(<DonePanel date="2025-06-15" />)

    // Wait for loading → empty transition. React 19 flushes this on a
    // later microtask, so wait on the IPC call to settle, then assert the
    // panel collapsed to nothing.
    await waitFor(() => {
      expect(mockedQueryByProperty).toHaveBeenCalled()
    })
    await waitFor(() => {
      expect(container.querySelector('.done-panel')).not.toBeInTheDocument()
    })
    // No EmptyState placeholder is rendered when the panel is empty.
    expect(screen.queryByText(t('donePanel.noneYet'))).not.toBeInTheDocument()
  })

  // 3. Groups by source page with page titles
  it('groups blocks by source page with page titles', async () => {
    mockedQueryByProperty.mockResolvedValue({
      items: [
        makeBlock({ id: 'B1', parent_id: 'PAGE1', page_id: 'PAGE1', content: 'block in alpha' }),
        makeBlock({ id: 'B2', parent_id: 'PAGE2', page_id: 'PAGE2', content: 'block in beta' }),
        makeBlock({ id: 'B3', parent_id: 'PAGE1', page_id: 'PAGE1', content: 'another in alpha' }),
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })
    mockedBatchResolve.mockResolvedValue([
      { id: 'PAGE1', title: 'Alpha Page', block_type: 'page', deleted: false },
      { id: 'PAGE2', title: 'Beta Page', block_type: 'page', deleted: false },
    ])

    render(<DonePanel date="2025-06-15" />)

    await screen.findByRole('button', { name: doneHeader(3) })

    // Group headers should show page titles with counts, sorted alphabetically.
    // Page titles land via a separate async `batchResolve` state update that
    // the header-count await above does NOT cover, so poll — asserted
    // synchronously this races to "Untitled 2" under scheduling jitter.
    const section = screen.getByLabelText(t('donePanel.completedItems'))
    await waitFor(() => {
      const groupHeaders = section.querySelectorAll('.done-panel-group-header')
      expect(groupHeaders).toHaveLength(2)
      expect(groupHeaders[0]).toHaveTextContent('Alpha Page 2')
      expect(groupHeaders[1]).toHaveTextContent('Beta Page 1')
    })
  })

  // The group header is the shared SectionGroupHeader label, same as
  // DuePanel's — not a panel-local `bg-muted` override.
  it('group headers use the SectionGroupHeader label without a bg-muted override', async () => {
    mockedQueryByProperty.mockResolvedValue({
      items: [makeBlock({ id: 'A1', parent_id: 'PAGE1', page_id: 'PAGE1', content: 'one' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })
    mockedBatchResolve.mockResolvedValue([
      { id: 'PAGE1', title: 'Alpha Page', block_type: 'page', deleted: false },
    ])

    render(<DonePanel date="2025-06-15" />)

    await screen.findByRole('button', { name: doneHeader(1) })

    const section = screen.getByLabelText(t('donePanel.completedItems'))
    const header = section.querySelector('.done-panel-group-header')
    expect(header).toHaveAttribute('data-slot', 'section-group-header')
    expect(header).not.toHaveClass('bg-muted')
  })

  // 4. Sort blocks by ID descending within groups
  it('sorts blocks by ID descending within groups', async () => {
    mockedQueryByProperty.mockResolvedValue({
      items: [
        makeBlock({ id: 'AAA', parent_id: 'PAGE1', page_id: 'PAGE1', content: 'first created' }),
        makeBlock({ id: 'CCC', parent_id: 'PAGE1', page_id: 'PAGE1', content: 'third created' }),
        makeBlock({ id: 'BBB', parent_id: 'PAGE1', page_id: 'PAGE1', content: 'second created' }),
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })
    mockedBatchResolve.mockResolvedValue([
      { id: 'PAGE1', title: 'Test Page', block_type: 'page', deleted: false },
    ])

    render(<DonePanel date="2025-06-15" />)

    await screen.findByRole('button', { name: doneHeader(3) })

    // Blocks should be sorted by ID descending: CCC > BBB > AAA
    const items = screen.getAllByText(/first created|second created|third created/)
    expect(items).toHaveLength(3)
    expect(items[0]).toHaveTextContent('third created')
    expect(items[1]).toHaveTextContent('second created')
    expect(items[2]).toHaveTextContent('first created')
  })

  // 5. Shows nothing while the first read is in flight
  it('shows nothing while the first read is in flight', async () => {
    // Never-resolving promise to keep loading state
    mockedQueryByProperty.mockImplementation(() => new Promise(() => {}))

    render(<DonePanel date="2025-06-15" />)

    await waitFor(() => {
      expect(mockedQueryByProperty).toHaveBeenCalled()
    })
    expect(screen.getByTestId('panel-unread')).not.toBeVisible()
    expect(screen.queryByRole('region')).not.toBeInTheDocument()
  })

  // 6. The page's heading names it, from batchResolve; its rows do not again
  it('heads a page’s tasks with its title from batchResolve, and no row repeats it', async () => {
    mockedQueryByProperty.mockResolvedValue({
      items: [makeBlock({ id: 'B1', parent_id: 'PAGE1', page_id: 'PAGE1' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })
    mockedBatchResolve.mockResolvedValue([
      { id: 'PAGE1', title: 'My Page Title', block_type: 'page', deleted: false },
    ])

    render(<DonePanel date="2025-06-15" />)

    // `findByText` throws on two.
    expect(await screen.findByText('My Page Title')).toBeInTheDocument()
    expect(mockedBatchResolve).toHaveBeenCalledTimes(1)
    expect(mockedBatchResolve).toHaveBeenCalledWith(['PAGE1'], {
      kind: 'active',
      space_id: 'SPACE_1',
    })
  })

  it('waits for the page’s title rather than say “Untitled” first', async () => {
    mockedQueryByProperty.mockResolvedValue({
      items: [makeBlock({ id: 'B1', parent_id: 'PAGE1', page_id: 'PAGE1' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })
    let answer = (_rows: unknown[]) => {}
    mockedBatchResolve.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve
      }),
    )
    render(<DonePanel date="2025-06-15" />)
    await waitFor(() => expect(mockedBatchResolve).toHaveBeenCalledTimes(1))
    await act(async () => {})
    expect(screen.queryByText(t('donePanel.untitled'))).not.toBeInTheDocument()

    answer([{ id: 'PAGE1', title: 'My Page Title', block_type: 'page', deleted: false }])
    expect(await screen.findByText('My Page Title')).toBeInTheDocument()
  })

  it('shows a page title the resolve store holds without calling batchResolve (#5439)', async () => {
    mockedQueryByProperty.mockResolvedValue({
      items: [makeBlock({ id: 'B1', parent_id: 'PAGE1', page_id: 'PAGE1' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })
    useResolveStore.getState().batchSet([{ id: 'PAGE1', title: 'Cached Title', deleted: false }])

    render(<DonePanel date="2025-06-15" />)

    // `findByText` throws on two.
    expect(await screen.findByText('Cached Title')).toBeInTheDocument()
    expect(mockedBatchResolve).toHaveBeenCalledTimes(0)
  })

  // 7. Click navigates to source page
  it('click navigates to source page', async () => {
    const user = userEvent.setup()
    const onNavigate = vi.fn()
    mockedQueryByProperty.mockResolvedValue({
      items: [
        makeBlock({ id: 'BLOCK_1', parent_id: 'PAGE1', page_id: 'PAGE1', content: 'click me' }),
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })
    mockedBatchResolve.mockResolvedValue([
      { id: 'PAGE1', title: 'Source Page', block_type: 'page', deleted: false },
    ])

    render(<DonePanel date="2025-06-15" onNavigateToPage={onNavigate} />)

    const blockItem = await screen.findByText('click me')
    const li = blockItem.closest('li') as HTMLElement
    await user.click(li)

    expect(onNavigate).toHaveBeenCalledWith('PAGE1', 'Source Page', 'BLOCK_1')
  })

  // 8. Each block's checkbox
  it('shows each block’s checkbox, ticked, and its priority and dates', async () => {
    mockedQueryByProperty.mockResolvedValue({
      items: [
        makeBlock({
          id: 'B1',
          content: 'done task one',
          todo_state: 'DONE',
          priority: '1',
          due_date: '2025-06-14',
          scheduled_date: '2025-06-12',
        }),
        makeBlock({ id: 'B2', content: 'done task two', todo_state: 'DONE' }),
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    render(<DonePanel date="2025-06-15" />)

    await screen.findByRole('button', { name: doneHeader(2) })

    expect(screen.getAllByTestId('task-checkbox-done')).toHaveLength(2)
    expect(screen.getByTestId('priority-badge')).toHaveTextContent('P1')
    expect(screen.getByRole('button', { name: /Due Saturday/ })).toBeVisible()
    expect(screen.getByRole('button', { name: /Scheduled .*Thursday/ })).toBeVisible()
  })

  it('a checkbox opens its task again, saying so, and does not open its page', async () => {
    stubInvoke(vi.mocked(invoke), {
      set_todo_state: ({ blockId }) => ({
        ...makeBlockRow({ id: blockId as string }),
        op_refs: [],
      }),
      get_property: () => null,
      get_block: ({ blockId }) => makeBlockRow({ id: blockId as string }),
    })
    mockedQueryByProperty.mockResolvedValue({
      items: [makeBlock({ id: 'B1', content: 'done task', todo_state: 'DONE', page_id: 'P1' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })
    const user = userEvent.setup()
    render(<DonePanel date="2025-06-15" />)

    await user.click(await screen.findByTestId('task-marker'))

    await waitFor(() =>
      expect(vi.mocked(toast)).toHaveBeenCalledWith(t('taskRow.reopened', { text: 'done task' })),
    )
    expect(vi.mocked(invoke)).toHaveBeenCalledWith('set_todo_state', {
      blockId: 'B1',
      state: 'TODO',
      skipOccurrence: false,
    })
    expect(mockNavigateToPage).not.toHaveBeenCalled()
  })

  // 9. "Load more" button when hasMore=true
  it('shows load more button and fetches next page', async () => {
    const user = userEvent.setup()
    const page1 = {
      items: [makeBlock({ id: 'B1', content: 'first block' })],
      next_cursor: 'cursor_page2',
      has_more: true,
      total_count: null,
    }
    const page2 = {
      items: [makeBlock({ id: 'B2', content: 'second block' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    let callCount = 0
    mockedQueryByProperty.mockImplementation(async () => {
      callCount++
      return callCount === 1 ? page1 : page2
    })

    render(<DonePanel date="2025-06-15" />)

    const loadMoreBtn = await screen.findByRole('button', {
      name: /load more completed items/i,
    })
    expect(loadMoreBtn).toBeInTheDocument()

    await user.click(loadMoreBtn)

    await waitFor(() => {
      expect(mockedQueryByProperty).toHaveBeenCalledWith(
        expect.objectContaining({ cursor: 'cursor_page2' }),
        { kind: 'active', space_id: 'SPACE_1' },
      )
    })
  })

  it('keeps the pages loaded when a text changes, and shows what each now reads', async () => {
    const user = userEvent.setup()
    let second = 'second block'
    mockedQueryByProperty.mockImplementation(async ({ cursor }: { cursor: string | null }) => ({
      items: [
        cursor === null
          ? makeBlock({ id: 'B1', content: 'first block' })
          : makeBlock({ id: 'B2', content: second }),
      ],
      next_cursor: cursor === null ? 'cursor_page2' : null,
      has_more: cursor === null,
      total_count: null,
    }))
    render(<DonePanel date="2025-06-15" />)
    await user.click(await screen.findByRole('button', { name: /load more completed items/i }))
    expect(await screen.findByText('second block')).toBeInTheDocument()

    second = 'second block, rewritten'
    act(() => recordGraphStructureChange())
    expect(await screen.findByText('second block, rewritten')).toBeInTheDocument()
    expect(screen.getByText('first block')).toBeInTheDocument()
  })

  it('says so when reading again fails, and Retry brings the rows back', async () => {
    const user = userEvent.setup()
    mockedQueryByProperty.mockResolvedValue({
      items: [makeBlock({ id: 'B1', content: 'first block' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })
    render(<DonePanel date="2025-06-15" />)
    expect(await screen.findByText('first block')).toBeInTheDocument()

    mockedQueryByProperty.mockRejectedValueOnce(new Error('disk I/O error'))
    act(() => recordGraphStructureChange())
    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to load completed items.')
    expect(screen.queryByText('first block')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Retry loading completed items' }))
    expect(await screen.findByText('first block')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('loads more, and opens no task, on Enter on the button (#8049)', async () => {
    const user = userEvent.setup()
    const onNavigateToPage = vi.fn()
    mockedQueryByProperty.mockResolvedValue({
      items: [makeBlock({ id: 'B1', page_id: 'P1', content: 'first block' })],
      next_cursor: 'cursor_page2',
      has_more: true,
      total_count: null,
    })
    render(<DonePanel date="2025-06-15" onNavigateToPage={onNavigateToPage} />)

    ;(await screen.findByRole('button', { name: /load more completed items/i })).focus()
    await user.keyboard('{Enter}')
    await waitFor(() => {
      expect(mockedQueryByProperty).toHaveBeenCalledWith(
        expect.objectContaining({ cursor: 'cursor_page2' }),
        expect.anything(),
      )
    })
    expect(onNavigateToPage).not.toHaveBeenCalled()
  })

  it('keeps the load-more button busy while the next page loads', async () => {
    const user = userEvent.setup()
    mockedQueryByProperty.mockResolvedValueOnce({
      items: [makeBlock({ id: 'B1', content: 'first block' })],
      next_cursor: 'cursor_page2',
      has_more: true,
      total_count: null,
    })
    mockedQueryByProperty.mockImplementationOnce(() => new Promise(() => {}))

    render(<DonePanel date="2025-06-15" />)

    await user.click(await screen.findByRole('button', { name: t('donePanel.loadMoreLabel') }))

    expect(await screen.findByRole('button', { name: t('donePanel.loadingMore') })).toHaveAttribute(
      'aria-busy',
      'true',
    )
  })

  // 9b. Hides load more when no more
  it('hides load more when no more', async () => {
    mockedQueryByProperty.mockResolvedValue({
      items: [makeBlock({ id: 'B1', content: 'only block' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    render(<DonePanel date="2025-06-15" />)

    await screen.findByText('only block')

    expect(screen.queryByRole('button', { name: /load more/i })).not.toBeInTheDocument()
  })

  // 10. Collapse/expand toggle works
  it('collapse/expand toggle works', async () => {
    const user = userEvent.setup()
    mockedQueryByProperty.mockResolvedValue({
      items: [makeBlock({ id: 'B1', content: 'visible block' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    render(<DonePanel date="2025-06-15" />)

    // Content should be visible (expanded by default)
    expect(await screen.findByText('visible block')).toBeInTheDocument()

    const section = screen.getByLabelText(t('donePanel.completedItems'))
    expect(section.querySelector('.done-panel-content')).toBeInTheDocument()

    // Click header to collapse
    const header = screen.getByRole('button', { name: doneHeader(1) })
    await user.click(header)

    // Content should be hidden
    expect(section.querySelector('.done-panel-content')).not.toBeInTheDocument()

    // Click header to expand again
    await user.click(header)

    // Content should be visible again
    expect(section.querySelector('.done-panel-content')).toBeInTheDocument()
  })

  // A TODO toggle elsewhere bumps the property counter; the panel
  // refetches but keeps the user's collapse.
  it('stays collapsed across a block-property change', async () => {
    const user = userEvent.setup()
    mockedQueryByProperty.mockResolvedValue({
      items: [makeBlock({ id: 'B1', content: 'visible block' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })
    const { rerender } = render(<DonePanel date="2025-06-15" />)
    expect(await screen.findByText('visible block')).toBeInTheDocument()
    const section = screen.getByLabelText(t('donePanel.completedItems'))
    await user.click(screen.getByRole('button', { name: doneHeader(1) }))
    expect(section.querySelector('.done-panel-content')).not.toBeInTheDocument()
    expect(mockedQueryByProperty).toHaveBeenCalledTimes(1)

    vi.mocked(useBlockPropertyEvents).mockReturnValue({ invalidationKey: 1 })
    rerender(<DonePanel date="2025-06-15" />)

    await waitFor(() => {
      expect(mockedQueryByProperty).toHaveBeenCalledTimes(2)
    })
    await act(async () => {})
    expect(section.querySelector('.done-panel-content')).not.toBeInTheDocument()
  })

  // 11. Re-fetches on date prop change
  it('re-fetches on date prop change', async () => {
    mockedQueryByProperty.mockResolvedValue({
      items: [makeBlock({ id: 'B1' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    const { rerender } = render(<DonePanel date="2025-06-15" />)

    await waitFor(() => {
      expect(mockedQueryByProperty).toHaveBeenCalledWith(
        expect.objectContaining({ key: 'completed_at', valueDate: '2025-06-15' }),
        { kind: 'active', space_id: 'SPACE_1' },
      )
    })

    mockedQueryByProperty.mockClear()
    mockedBatchResolve.mockClear()

    mockedQueryByProperty.mockResolvedValue({
      items: [makeBlock({ id: 'B2' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    rerender(<DonePanel date="2025-06-16" />)

    await waitFor(() => {
      expect(mockedQueryByProperty).toHaveBeenCalledWith(
        expect.objectContaining({ key: 'completed_at', valueDate: '2025-06-16' }),
        { kind: 'active', space_id: 'SPACE_1' },
      )
    })
  })

  // 12. A11y audit passes (axe)
  it('a11y: no violations', async () => {
    mockedQueryByProperty.mockResolvedValue({
      items: [makeBlock({ id: 'B1', todo_state: 'DONE', content: 'accessible block' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })
    mockedBatchResolve.mockResolvedValue([
      { id: 'PAGE1', title: 'Page Title', block_type: 'page', deleted: false },
    ])

    const { container } = render(<DonePanel date="2025-06-15" />)

    await screen.findByText('accessible block')

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  // ---------------------------------------------------------------------------
  // Group header page title navigation (#)
  // ---------------------------------------------------------------------------

  // 13. clicking page title in group header navigates to that page
  it('clicking page title in group header navigates to that page', async () => {
    const user = userEvent.setup()
    mockedQueryByProperty.mockResolvedValue({
      items: [makeBlock({ id: 'B1', parent_id: 'PAGE1', page_id: 'PAGE1', content: 'done task' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })
    mockedBatchResolve.mockResolvedValue([
      { id: 'PAGE1', title: 'My Project', block_type: 'page', deleted: false },
    ])

    render(<DonePanel date="2025-06-15" />)

    // Wait for group to render — PageLink renders title as a button
    const pageLink = await screen.findByTestId('page-link-PAGE1')
    expect(pageLink).toHaveTextContent('My Project')

    await user.click(pageLink)

    expect(mockNavigateToPage).toHaveBeenCalledWith('PAGE1', 'My Project')
  })

  // ---------------------------------------------------------------------------
  // Error-path tests
  // ---------------------------------------------------------------------------

  // 14. queryByProperty rejects on initial load → renders a distinct
  // error + retry state (NOT the empty `null`, which is indistinguishable from
  // "no completed items today").
  it('renders an error + retry state when queryByProperty rejects on initial load', async () => {
    mockedQueryByProperty.mockRejectedValueOnce(new Error('backend error'))

    const { container } = render(<DonePanel date="2025-06-15" />)

    // The error state renders (a real panel, not the empty `null`).
    expect(await screen.findByText(t('donePanel.loadError'))).toBeInTheDocument()
    expect(container.querySelector('.done-panel')).toBeInTheDocument()
    expect(container.querySelector('.done-panel-error')).toBeInTheDocument()
    // It is NOT the empty `noneYet` placeholder.
    expect(screen.queryByText(t('donePanel.noneYet'))).not.toBeInTheDocument()
    // A retry affordance is present.
    expect(screen.getByRole('button', { name: t('donePanel.retryLabel') })).toBeInTheDocument()
    // batchResolve should not have been called since queryByProperty failed first
    expect(mockedBatchResolve).not.toHaveBeenCalled()
  })

  // 14b. Retry affordance re-runs the load; a subsequent success replaces the
  // error state with the loaded items.
  it('retry re-runs the load and renders items on success', async () => {
    const user = userEvent.setup()
    mockedQueryByProperty.mockRejectedValueOnce(new Error('backend error')).mockResolvedValueOnce({
      items: [makeBlock({ id: 'B1', content: 'recovered task' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    render(<DonePanel date="2025-06-15" />)

    // Error state first.
    const retryBtn = await screen.findByRole('button', { name: t('donePanel.retryLabel') })

    await user.click(retryBtn)

    // Re-loads and shows the items; the error message is gone.
    expect(await screen.findByText('recovered task')).toBeInTheDocument()
    expect(screen.queryByText(t('donePanel.loadError'))).not.toBeInTheDocument()
    expect(mockedQueryByProperty).toHaveBeenCalledTimes(2)
  })

  // 14c. The error/retry state is accessible.
  it('a11y: error + retry state has no violations', async () => {
    mockedQueryByProperty.mockRejectedValueOnce(new Error('backend error'))

    const { container } = render(<DonePanel date="2025-06-15" />)

    await screen.findByText(t('donePanel.loadError'))

    await waitFor(async () => {
      const results = await axe(container)
      expect(results).toHaveNoViolations()
    })
  })

  // 15. batchResolve rejects on initial load → blocks shown with Untitled group header
  it('shows blocks with Untitled group when batchResolve rejects on initial load', async () => {
    mockedQueryByProperty.mockResolvedValueOnce({
      items: [makeBlock({ id: 'B1', parent_id: 'PAGE1', page_id: 'PAGE1', content: 'done task' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })
    mockedBatchResolve.mockRejectedValueOnce(new Error('resolve error'))

    render(<DonePanel date="2025-06-15" />)

    // Block should be visible (setBlocks was called before batchResolve)
    expect(await screen.findByText('done task')).toBeInTheDocument()

    // Group header should show "Untitled" because batchResolve failed
    await waitFor(() => {
      const groupHeaders = document.querySelectorAll('.done-panel-group-header')
      expect(groupHeaders).toHaveLength(1)
      expect(groupHeaders[0]).toHaveTextContent(`${t('donePanel.untitled')} 1`)
    })
  })

  // 16. queryByProperty rejects on load more → existing blocks preserved
  it('preserves existing blocks when queryByProperty rejects on load more', async () => {
    const user = userEvent.setup()

    mockedQueryByProperty
      .mockResolvedValueOnce({
        items: [makeBlock({ id: 'B1', content: 'existing block' })],
        next_cursor: 'cursor_2',
        has_more: true,
        total_count: null,
      })
      .mockRejectedValueOnce(new Error('network error'))

    render(<DonePanel date="2025-06-15" />)

    const loadMoreBtn = await screen.findByRole('button', {
      name: /load more completed items/i,
    })

    await user.click(loadMoreBtn)

    await waitFor(() => {
      expect(mockedQueryByProperty).toHaveBeenCalledTimes(2)
    })

    // Existing block should still be visible
    expect(screen.getByText('existing block')).toBeInTheDocument()
    // Header still shows correct count from initial load
    expect(screen.getByRole('button', { name: doneHeader(1) })).toBeInTheDocument()
  })

  // 17. batchResolve rejects on load more → new blocks added, old titles preserved
  it('shows new blocks with Untitled when batchResolve rejects on load more', async () => {
    const user = userEvent.setup()

    mockedQueryByProperty
      .mockResolvedValueOnce({
        items: [
          makeBlock({ id: 'B1', parent_id: 'PAGE1', page_id: 'PAGE1', content: 'first block' }),
        ],
        next_cursor: 'cursor_2',
        has_more: true,
        total_count: null,
      })
      .mockResolvedValueOnce({
        items: [
          makeBlock({ id: 'B2', parent_id: 'PAGE2', page_id: 'PAGE2', content: 'second block' }),
        ],
        next_cursor: null,
        has_more: false,
        total_count: null,
      })
    mockedBatchResolve
      .mockResolvedValueOnce([
        { id: 'PAGE1', title: 'Resolved Page', block_type: 'page', deleted: false },
      ])
      .mockRejectedValueOnce(new Error('resolve error'))

    render(<DonePanel date="2025-06-15" />)

    await screen.findByText('first block')

    const loadMoreBtn = screen.getByRole('button', {
      name: /load more completed items/i,
    })
    await user.click(loadMoreBtn)

    // Both blocks should be visible
    await waitFor(() => {
      expect(screen.getByText('first block')).toBeInTheDocument()
      expect(screen.getByText('second block')).toBeInTheDocument()
    })

    // PAGE1 group still has its resolved title from initial load
    const section = screen.getByLabelText(t('donePanel.completedItems'))
    const groupHeaders = section.querySelectorAll('.done-panel-group-header')
    expect(groupHeaders).toHaveLength(2)
    // Groups sorted alphabetically: "Resolved Page" < "Untitled"
    expect(groupHeaders[0]).toHaveTextContent('Resolved Page 1')
    expect(groupHeaders[1]).toHaveTextContent(`${t('donePanel.untitled')} 1`)
  })

  // 18. empty-content rejection lives in the backend
  // now. The panel must pass `contentNonEmpty: true` on every fetch so
  // the backend can drop those rows server-side; cursor accounting and
  // totalCount then reflect the post-filter set authoritatively.
  it('passes contentNonEmpty: true so the backend filters empty content', async () => {
    mockedQueryByProperty.mockResolvedValue({
      items: [
        // Mock returns whatever the test wants; the FE no longer
        // post-filters, so the displayed count matches what the
        // backend returned.
        makeBlock({ id: 'B1', content: 'real done task' }),
        makeBlock({ id: 'B2', content: 'another done task' }),
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    render(<DonePanel date="2025-06-15" />)

    expect(await screen.findByRole('button', { name: doneHeader(2) })).toBeInTheDocument()
    expect(mockedQueryByProperty).toHaveBeenCalledWith(
      expect.objectContaining({ contentNonEmpty: true }),
      { kind: 'active', space_id: 'SPACE_1' },
    )
  })

  // 19. excludePageId is forwarded as
  // `excludeParentId` to the backend. Cursor pagination, has_more,
  // and totalCount now reflect the post-filter set authoritatively.
  it('forwards excludePageId as excludeParentId to the backend', async () => {
    mockedQueryByProperty.mockResolvedValue({
      items: [
        makeBlock({ id: 'B2', parent_id: 'PAGE_2', page_id: 'PAGE_2', content: 'other-page task' }),
        makeBlock({ id: 'B3', parent_id: 'PAGE_3', page_id: 'PAGE_3', content: 'third-page task' }),
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })
    mockedBatchResolve.mockResolvedValue([
      { id: 'PAGE_2', title: 'Other Page', block_type: 'page', deleted: false },
      { id: 'PAGE_3', title: 'Third Page', block_type: 'page', deleted: false },
    ])

    render(<DonePanel date="2026-04-13" excludePageId="PAGE_1" />)

    expect(await screen.findByRole('button', { name: doneHeader(2) })).toBeInTheDocument()
    expect(mockedQueryByProperty).toHaveBeenCalledWith(
      expect.objectContaining({ excludeParentId: 'PAGE_1', contentNonEmpty: true }),
      { kind: 'active', space_id: 'SPACE_1' },
    )
  })

  // 20. totalCount reflects the backend response
  // size, not a post-filter remainder. Pinning this prevents a
  // future regression where the FE re-introduces a post-filter that
  // would silently desync `totalCount` from `hasMore`.
  it('totalCount reflects backend response size (no FE post-filter)', async () => {
    mockedQueryByProperty.mockResolvedValue({
      items: [
        makeBlock({ id: 'B1', content: 'task one' }),
        makeBlock({ id: 'B2', content: 'task two' }),
        makeBlock({ id: 'B3', content: 'task three' }),
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    })

    render(<DonePanel date="2025-06-15" excludePageId="PAGE_X" />)

    // Header reflects the 3 items the backend returned, even though a
    // Pre- build would have post-filtered some out.
    expect(await screen.findByRole('button', { name: doneHeader(3) })).toBeInTheDocument()
  })

  // 21. A late-resolving load-more must NOT graft the previous day's cursor
  // page onto the new day's list once the date prop has changed. The
  // generation guard drops the stale response.
  it('drops a stale load-more response after the date prop changes (#2210)', async () => {
    const user = userEvent.setup()

    const stalePage = {
      items: [makeBlock({ id: 'STALE', content: 'stale prev-day block' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }

    // Controllable deferred so the day-A load-more stays pending until we
    // explicitly resolve it — after the date has already switched to day B.
    let resolveLoadMore: (value: typeof stalePage) => void = () => {}
    const loadMorePromise = new Promise<typeof stalePage>((resolve) => {
      resolveLoadMore = resolve
    })

    mockedQueryByProperty.mockImplementation(async (params) => {
      if (params.cursor) {
        // Day-A load-more: resolves late, under the deferred above.
        return loadMorePromise
      }
      if (params.valueDate === '2025-06-16') {
        // Fresh mount load for day B.
        return {
          items: [makeBlock({ id: 'NEWDAY', content: 'new-day block' })],
          next_cursor: null,
          has_more: false,
          total_count: null,
        }
      }
      // Initial mount load for day A — advertises a second page.
      return {
        items: [makeBlock({ id: 'DAYA', content: 'day-A block' })],
        next_cursor: 'cursor_dayA_p2',
        has_more: true,
        total_count: null,
      }
    })

    const { rerender } = render(<DonePanel date="2025-06-15" />)

    // Kick off the load-more; its response stays pending on the deferred.
    const loadMoreBtn = await screen.findByRole('button', {
      name: /load more completed items/i,
    })
    await user.click(loadMoreBtn)

    // Switch to day B before the load-more resolves → new generation.
    rerender(<DonePanel date="2025-06-16" />)
    expect(await screen.findByText('new-day block')).toBeInTheDocument()

    // Now resolve the stale day-A load-more page, and deterministically flush
    // its response all the way through the hook before asserting. A bare
    // `waitFor` with a negative assertion is a false green here: its first
    // check runs synchronously, BEFORE the resolution's microtask chain lands,
    // so it would pass even with the stale-response guard removed. A macrotask
    // hop drains the whole microtask queue plus React's scheduled render, so
    // if the guard were gone the grafted STALE row WOULD be in the DOM below.
    await act(async () => {
      resolveLoadMore(stalePage)
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    // The stale prev-day page must be dropped, not grafted onto day B's list.
    expect(screen.queryByText('stale prev-day block')).not.toBeInTheDocument()
    // Day B's content stays intact.
    expect(screen.getByText('new-day block')).toBeInTheDocument()
  })
})
