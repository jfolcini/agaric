import { invoke } from '@tauri-apps/api/core'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makeBlock, makeBlockRow, makePropertyRow } from '@/__tests__/fixtures'
import { mockInvokeCommands, strictInvokeFallback, stubInvoke } from '@/__tests__/helpers/invoke'
import { seedPageIcons } from '@/__tests__/helpers/page-icons'
import { toast } from '@/__tests__/mocks/sonner'
import type { TableColumn } from '@/components/query/ColumnHeadings'
import { QueryResultTable } from '@/components/query/QueryResultTable'
import type { BlockRow } from '@/lib/bindings'
import { unresolvedBlockLabel } from '@/lib/block-title'
import { i18n } from '@/lib/i18n'
import { useNavigationStore } from '@/stores/navigation'
import { useSpaceStore } from '@/stores/space'
import { selectPageStack, useTabsStore } from '@/stores/tabs'

vi.mock('@tauri-apps/api/core', async () => {
  const helpers = await import('@/__tests__/helpers/invoke')
  return {
    invoke: helpers.ignoreUnsetOptions(vi.fn(helpers.strictInvokeFallback)),
  }
})

/** Target of the `[[…]]` link in the #4719 rows below. */
const LINKED_PAGE_ID = '01KP36KDG2ABCDEFGHJKMNPQRS'

// The content cell renders through the resolve store; stub the hook so the
// chip has a title to show without standing a store up.
vi.mock('@/hooks/useRichContentCallbacks', () => ({
  useRichContentCallbacks: vi.fn(() => ({
    resolveBlockTitle: vi.fn((id: string) =>
      id === LINKED_PAGE_ID ? 'Quarterly Plan' : undefined,
    ),
    resolveBlockStatus: vi.fn(() => 'active' as const),
    resolveTagName: vi.fn(() => undefined),
    resolveTagStatus: vi.fn(() => 'active' as const),
  })),
  useTagClickHandler: vi.fn(() => vi.fn()),
}))

/** The `resolveBlockTitle` PROP: same cache, so it agrees with the chips. */
const resolveTitleProp = (id: string): string =>
  id === LINKED_PAGE_ID ? 'Quarterly Plan' : unresolvedBlockLabel(id)

const defaultColumns: TableColumn[] = [
  { key: 'content', label: 'Content' },
  { key: 'todo_state', label: 'State' },
]

beforeEach(() => {
  vi.clearAllMocks()
  useNavigationStore.setState({
    currentView: 'journal',
    selectedBlockId: null,
  })
  useTabsStore.setState({
    tabs: [{ id: '0', pageStack: [], label: '' }],
    activeTabIndex: 0,
  })
  useSpaceStore.setState({ currentSpaceId: null })
})

describe('QueryResultTable', () => {
  it('shows a page’s icon before its title, which stays the name', () => {
    useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
    seedPageIcons('SPACE_1', { P1: '🌱' })
    stubInvoke(vi.mocked(invoke), {
      list_property_defs: () => ({ items: [], next_cursor: null, has_more: false, total_count: 0 }),
    })
    render(
      <QueryResultTable
        results={[
          makeBlock({
            id: 'P1',
            block_type: 'page',
            content: 'Plan',
            parent_id: null,
            page_id: 'P1',
          }),
        ]}
        columns={defaultColumns}
        pageTitles={new Map()}
        sort={[]}
        onSort={vi.fn()}
      />,
    )
    expect(screen.getByRole('button', { name: 'Plan' })).toHaveTextContent('🌱Plan')
  })

  it('stands a number at the right of its column, under its heading, and a text at the left', async () => {
    stubInvoke(vi.mocked(invoke), {
      list_property_defs: () => ({
        items: [
          { key: 'cost', value_type: 'number', options: null, created_at: '', builtin: false },
          { key: 'client', value_type: 'text', options: null, created_at: '', builtin: false },
        ],
        next_cursor: null,
        has_more: false,
        total_count: 2,
      }),
    })
    useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
    render(
      <QueryResultTable
        results={[makeBlock({ id: 'B1', content: 'Offer' })]}
        columns={[
          { key: 'content', label: 'Title' },
          { key: 'prop:cost', label: 'Cost', propKey: 'cost' },
          { key: 'prop:client', label: 'Client', propKey: 'client' },
        ]}
        pageTitles={new Map()}
        sort={[]}
        customProps={
          new Map([
            [
              'B1',
              new Map([
                ['cost', '412'],
                ['client', 'Ann'],
              ]),
            ],
          ])
        }
        propertyRows={{
          B1: [
            makePropertyRow({ key: 'cost', value_num: 412 }),
            makePropertyRow({ key: 'client', value_text: 'Ann' }),
          ],
        }}
      />,
    )
    const cellOf = async (value: string) => (await screen.findByText(value)).closest('td')
    await waitFor(async () => expect(await cellOf('412')).toHaveClass('text-right'))
    expect(await cellOf('Ann')).not.toHaveClass('text-right')
    expect(screen.getByRole('columnheader', { name: 'Cost' })).toHaveAttribute('data-end')
    expect(screen.getByRole('columnheader', { name: 'Client' })).not.toHaveAttribute('data-end')
  })

  it('renders a table with correct column headers', () => {
    const columns: TableColumn[] = [
      { key: 'content', label: 'Content' },
      { key: 'todo_state', label: 'State' },
      { key: 'priority', label: 'Priority' },
    ]

    render(
      <QueryResultTable
        results={[makeBlock({ todo_state: 'TODO', priority: '1', parent_id: 'P1', page_id: 'P1' })]}
        columns={columns}
        pageTitles={new Map([['P1', 'Project Page']])}
        sort={[]}
        onSort={vi.fn()}
      />,
    )

    const table = screen.getByRole('table')
    expect(within(table).getByText('Content')).toBeInTheDocument()
    expect(within(table).getByText('State')).toBeInTheDocument()
    expect(within(table).getByText('Priority')).toBeInTheDocument()
    expect(within(table).getByText('Page')).toBeInTheDocument()
  })

  it('takes the Page column header from the catalog (#6548)', () => {
    i18n.addResource('en', 'translation', 'query.column.page', '__PAGE_COLUMN__')
    try {
      render(
        <QueryResultTable
          results={[makeBlock({ parent_id: 'P1', page_id: 'P1' })]}
          columns={defaultColumns}
          pageTitles={new Map([['P1', 'Project Page']])}
          sort={[]}
          onSort={vi.fn()}
        />,
      )
      expect(
        within(screen.getByRole('table')).getByRole('columnheader', { name: '__PAGE_COLUMN__' }),
      ).toBeInTheDocument()
    } finally {
      i18n.addResource('en', 'translation', 'query.column.page', 'Page')
    }
  })

  it('has no Page column when no row would name a page in it', () => {
    const page = makeBlock({ id: 'P1', content: 'Dune', page_id: 'P1', parent_id: null })
    const untitled = makeBlock({ id: 'B2', content: 'Loose', page_id: 'P9', parent_id: 'P9' })
    const inPage = makeBlock({ id: 'B1', content: 'Read it', page_id: 'P1', parent_id: 'P1' })
    const table = (results: (typeof page)[]) => (
      <QueryResultTable
        results={results}
        columns={defaultColumns}
        pageTitles={new Map([['P1', 'Dune']])}
        sort={[]}
        onSort={vi.fn()}
      />
    )
    const headings = () => screen.getAllByRole('columnheader').map((th) => th.textContent)
    const { rerender } = render(table([page, untitled]))
    expect(headings()).toEqual(['Content', 'State'])
    expect(screen.getAllByRole('cell')).toHaveLength(4)

    // One row in a page brings it back, blank for the others.
    rerender(table([page, inPage]))
    expect(headings()).toEqual(['Content', 'State', 'Page'])
    expect(screen.getAllByRole('cell').map((td) => td.textContent)).toEqual([
      'Dune',
      '—',
      '',
      'Read it',
      '—',
      'Dune',
    ])
  })

  it('renders data rows with correct cell values', () => {
    const results = [
      makeBlock({ id: 'B1', content: 'Task Alpha', todo_state: 'TODO' }),
      makeBlock({ id: 'B2', content: 'Task Beta', todo_state: 'DONE' }),
    ]

    render(
      <QueryResultTable
        results={results}
        columns={defaultColumns}
        pageTitles={new Map()}
        sort={[]}
        onSort={vi.fn()}
      />,
    )

    const table = screen.getByRole('table')
    expect(within(table).getByText('Task Alpha')).toBeInTheDocument()
    expect(within(table).getByText('Task Beta')).toBeInTheDocument()
    expect(within(table).getByText('TODO')).toBeInTheDocument()
    expect(within(table).getByText('DONE')).toBeInTheDocument()
  })

  it('renders empty table body when no results', () => {
    render(
      <QueryResultTable
        results={[]}
        columns={defaultColumns}
        pageTitles={new Map()}
        sort={[]}
        onSort={vi.fn()}
      />,
    )

    const table = screen.getByRole('table')
    // Header row exists, but no data rows
    const rows = within(table).getAllByRole('row')
    expect(rows).toHaveLength(1) // only header row
  })

  it('tells the sort when clicking a column header', async () => {
    const onSort = vi.fn()
    const user = userEvent.setup()

    render(
      <QueryResultTable
        results={[makeBlock({ todo_state: 'TODO' })]}
        columns={defaultColumns}
        pageTitles={new Map()}
        sort={[]}
        onSort={onSort}
      />,
    )

    await user.click(screen.getByRole('button', { name: 'Sort by Content' }))
    expect(onSort).toHaveBeenCalledWith([
      { source: { type: 'Column', name: 'content' }, desc: false },
    ])

    await user.click(screen.getByRole('button', { name: 'Sort by State' }))
    expect(onSort).toHaveBeenCalledWith([
      { source: { type: 'Column', name: 'taskState' }, desc: false },
    ])
  })

  it('ticks a task in its content cell, and draws no checkbox for a block that is none', async () => {
    stubInvoke(vi.mocked(invoke), {
      set_todo_state: ({ blockId }) => ({
        ...makeBlockRow({ id: blockId as string }),
        op_refs: [],
      }),
      get_property: () => null,
      get_block: ({ blockId }) => makeBlockRow({ id: blockId as string }),
    })
    const onNavigate = vi.fn()
    const { container } = render(
      <QueryResultTable
        results={[
          makeBlock({ id: 'A', content: 'Task A', todo_state: 'DOING', page_id: 'P1' }),
          makeBlock({ id: 'B', content: 'A note', page_id: 'P1' }),
        ]}
        columns={defaultColumns}
        pageTitles={new Map()}
        sort={[]}
        onSort={vi.fn()}
        onNavigate={onNavigate}
      />,
    )
    const rows = screen.getAllByRole('row')
    expect(within(rows[2] as HTMLElement).queryByTestId('task-marker')).toBeNull()
    const checkbox = within(rows[1] as HTMLElement).getByTestId('task-marker')
    expect(checkbox).toHaveAccessibleName('Task A In progress')
    expect(await axe(container)).toHaveNoViolations()

    await userEvent.setup().click(checkbox)
    await waitFor(() =>
      expect(vi.mocked(toast)).toHaveBeenCalledWith(i18n.t('taskRow.done', { text: 'Task A' })),
    )
    expect(vi.mocked(invoke)).toHaveBeenCalledWith('set_todo_state', {
      blockId: 'A',
      state: 'DONE',
      skipOccurrence: false,
    })
    expect(onNavigate).not.toHaveBeenCalled()
  })

  it('triggers sort on Enter / Space when column header has keyboard focus', async () => {
    const onSort = vi.fn()
    const user = userEvent.setup()

    render(
      <QueryResultTable
        results={[makeBlock({ todo_state: 'TODO' })]}
        columns={defaultColumns}
        pageTitles={new Map()}
        sort={[]}
        onSort={onSort}
      />,
    )

    const contentSortBtn = screen.getByRole('button', { name: 'Sort by Content' })
    contentSortBtn.focus()
    expect(contentSortBtn).toHaveFocus()

    await user.keyboard('{Enter}')
    expect(onSort).toHaveBeenCalledWith([
      { source: { type: 'Column', name: 'content' }, desc: false },
    ])

    onSort.mockClear()
    const statusSortBtn = screen.getByRole('button', { name: 'Sort by State' })
    statusSortBtn.focus()
    await user.keyboard(' ')
    expect(onSort).toHaveBeenCalledWith([
      { source: { type: 'Column', name: 'taskState' }, desc: false },
    ])
  })

  it('does not have role="grid" on the table', () => {
    render(
      <QueryResultTable
        results={[makeBlock({ todo_state: 'TODO' })]}
        columns={defaultColumns}
        pageTitles={new Map()}
        sort={[]}
        onSort={vi.fn()}
      />,
    )

    expect(screen.queryByRole('grid')).not.toBeInTheDocument()
    expect(screen.getByRole('table')).toBeInTheDocument()
  })

  it('shows ascending aria-sort on active sort column', () => {
    render(
      <QueryResultTable
        results={[makeBlock({ todo_state: 'TODO' })]}
        columns={defaultColumns}
        pageTitles={new Map()}
        sort={[{ source: { type: 'Column', name: 'content' }, desc: false }]}
        onSort={vi.fn()}
      />,
    )

    const contentHeader = screen.getByText('Content').closest('th')
    expect(contentHeader).toHaveAttribute('aria-sort', 'ascending')

    const stateHeader = screen.getByText('State').closest('th')
    expect(stateHeader).toHaveAttribute('aria-sort', 'none')
  })

  it('shows descending aria-sort on active sort column', () => {
    render(
      <QueryResultTable
        results={[makeBlock({ todo_state: 'TODO' })]}
        columns={defaultColumns}
        pageTitles={new Map()}
        sort={[{ source: { type: 'Column', name: 'content' }, desc: true }]}
        onSort={vi.fn()}
      />,
    )

    const contentHeader = screen.getByText('Content').closest('th')
    expect(contentHeader).toHaveAttribute('aria-sort', 'descending')
  })

  it('calls onNavigate when clicking a content cell', async () => {
    const onNavigate = vi.fn()
    const user = userEvent.setup()

    render(
      <QueryResultTable
        results={[makeBlock({ id: 'B1', content: 'Navigate me', parent_id: 'P1', page_id: 'P1' })]}
        columns={[{ key: 'content', label: 'Content' }]}
        pageTitles={new Map()}
        sort={[]}
        onSort={vi.fn()}
        onNavigate={onNavigate}
      />,
    )

    const link = screen.getByText('Navigate me').closest('button') as HTMLElement
    expect(link).toHaveClass('focus-ring-visible')
    await user.click(link)

    expect(onNavigate).toHaveBeenCalledWith('P1')
  })

  it('does not call onNavigate when parent_id is null', async () => {
    const onNavigate = vi.fn()
    const user = userEvent.setup()

    render(
      <QueryResultTable
        results={[makeBlock({ id: 'B1', content: 'No parent', parent_id: null, page_id: null })]}
        columns={[{ key: 'content', label: 'Content' }]}
        pageTitles={new Map()}
        sort={[]}
        onSort={vi.fn()}
        onNavigate={onNavigate}
      />,
    )

    const link = screen.getByText('No parent')
    await user.click(link.closest('button') as HTMLElement)

    expect(onNavigate).not.toHaveBeenCalled()
  })

  it('renders page title link in Page column when available', () => {
    const pageTitles = new Map([['P1', 'Project Page']])

    render(
      <QueryResultTable
        results={[makeBlock({ id: 'B1', content: 'Task', parent_id: 'P1', page_id: 'P1' })]}
        columns={[{ key: 'content', label: 'Content' }]}
        pageTitles={pageTitles}
        sort={[]}
        onSort={vi.fn()}
      />,
    )

    expect(screen.getByRole('link', { name: 'Project Page' })).toBeInTheDocument()
  })

  // An indented result's `parent_id` is a block; only `page_id` names its page.
  it('the Page link of an indented result opens its page, not its parent block', async () => {
    const user = userEvent.setup()
    // Opening a page stamps it for the Pages view's "Last opened" sort.
    vi.mocked(invoke).mockImplementation(mockInvokeCommands({ record_page_open: () => null }))
    try {
      render(
        <QueryResultTable
          results={[makeBlock({ id: 'B1', content: 'Task', parent_id: 'PARENT', page_id: 'P1' })]}
          columns={[{ key: 'content', label: 'Content' }]}
          pageTitles={new Map([['P1', 'Project Page']])}
          sort={[]}
          onSort={vi.fn()}
        />,
      )

      await user.click(screen.getByRole('link', { name: 'Project Page' }))

      expect(selectPageStack(useTabsStore.getState())).toEqual([
        { pageId: 'P1', title: 'Project Page' },
      ])
    } finally {
      vi.mocked(invoke).mockImplementation(strictInvokeFallback)
    }
  })

  it('renders empty Page cell when no page title available', () => {
    render(
      <QueryResultTable
        results={[makeBlock({ id: 'B1', content: 'Task', parent_id: 'P1', page_id: 'P1' })]}
        columns={[{ key: 'content', label: 'Content' }]}
        pageTitles={new Map()}
        sort={[]}
        onSort={vi.fn()}
      />,
    )

    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })

  it('uses resolveBlockTitle when provided', () => {
    const resolveBlockTitle = vi.fn().mockReturnValue('Resolved Title')

    render(
      <QueryResultTable
        results={[makeBlock({ id: 'B1', content: 'Raw content' })]}
        columns={[{ key: 'content', label: 'Content' }]}
        pageTitles={new Map()}
        sort={[]}
        onSort={vi.fn()}
        resolveBlockTitle={resolveBlockTitle}
      />,
    )

    expect(resolveBlockTitle).toHaveBeenCalledWith('B1')
    expect(screen.getByText('Resolved Title')).toBeInTheDocument()
    expect(screen.queryByText('Raw content')).not.toBeInTheDocument()
  })

  it('renders non-content columns as plain spans', () => {
    const columns: TableColumn[] = [
      { key: 'content', label: 'Content' },
      { key: 'due_date', label: 'Due Date' },
    ]

    render(
      <QueryResultTable
        results={[makeBlock({ id: 'B1', content: 'Task', due_date: '2025-06-01' })]}
        columns={columns}
        pageTitles={new Map()}
        sort={[]}
        onSort={vi.fn()}
      />,
    )

    expect(screen.getByText('Jun 1, 2025')).toBeInTheDocument()
  })

  it('shows a date in short, and a priority as its badge does', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 31, 23, 59) })
    onTestFinished(() => void vi.useRealTimers())
    render(
      <QueryResultTable
        results={[
          makeBlock({ id: 'B1', content: 'This year', due_date: '2026-02-14', priority: '1' }),
          makeBlock({ id: 'B2', content: 'Next year', due_date: '2027-01-01' }),
        ]}
        columns={[
          { key: 'content', label: 'Content' },
          { key: 'due_date', label: 'Due' },
          { key: 'priority', label: 'Priority' },
          { key: 'bought', label: 'Bought', propKey: 'bought' },
          { key: 'made', label: 'Made', propKey: 'made' },
        ]}
        pageTitles={new Map()}
        sort={[]}
        onSort={vi.fn()}
        propertyRows={{
          B1: [
            makePropertyRow({ key: 'bought', value_date: '2026-03-01' }),
            makePropertyRow({ key: 'made', value_text: '2026-03-01' }),
          ],
        }}
        customProps={
          new Map([
            [
              'B1',
              new Map([
                ['bought', '2026-03-01'],
                ['made', '2026-03-01'],
              ]),
            ],
          ])
        }
      />,
    )
    const cells = screen
      .getAllByRole('row')
      .slice(1)
      .map((row) =>
        within(row)
          .getAllByRole('cell')
          .slice(1)
          .map((cell) => cell.textContent),
      )
    // A text stays as it was written.
    expect(cells).toEqual([
      ['Feb 14', 'P1', 'Mar 1', '2026-03-01'],
      ['Jan 1, 2027', '—', '—', '—'],
    ])
  })

  // Missing values must render as an em-dash placeholder, not blank.
  it('renders em-dash placeholder for null property values', () => {
    const columns: TableColumn[] = [
      { key: 'content', label: 'Content' },
      { key: 'priority', label: 'Priority' },
      { key: 'due_date', label: 'Due Date' },
    ]

    render(
      <QueryResultTable
        results={[
          makeBlock({
            id: 'B1',
            content: 'Sparse task',
            priority: null,
            due_date: null,
          }),
        ]}
        columns={columns}
        pageTitles={new Map()}
        sort={[]}
        onSort={vi.fn()}
      />,
    )

    // Two missing cells (priority + due_date) should render the em-dash.
    const placeholders = screen.getAllByText('\u2014')
    expect(placeholders).toHaveLength(2)
  })

  it('renders custom-property column values from the customProps map', () => {
    const columns: TableColumn[] = [
      { key: 'content', label: 'Content' },
      { key: 'prop:area', label: 'area', propKey: 'area' },
    ]
    const customProps = new Map([['B1', new Map([['area', 'frontend']])]])

    render(
      <QueryResultTable
        results={[makeBlock({ id: 'B1', content: 'Task' })]}
        columns={columns}
        pageTitles={new Map()}
        sort={[]}
        onSort={vi.fn()}
        customProps={customProps}
      />,
    )

    const table = screen.getByRole('table')
    expect(within(table).getByText('area')).toBeInTheDocument()
    expect(within(table).getByText('frontend')).toBeInTheDocument()
  })

  it('renders em-dash for a custom-property column with no value on the block', () => {
    const columns: TableColumn[] = [
      { key: 'content', label: 'Content' },
      { key: 'prop:area', label: 'area', propKey: 'area' },
    ]

    render(
      <QueryResultTable
        results={[makeBlock({ id: 'B1', content: 'Task' })]}
        columns={columns}
        pageTitles={new Map()}
        sort={[]}
        onSort={vi.fn()}
        customProps={new Map()}
      />,
    )

    expect(screen.getByText('—')).toBeInTheDocument()
  })

  it('renders em-dash placeholder for empty-string property values', () => {
    const columns: TableColumn[] = [
      { key: 'content', label: 'Content' },
      { key: 'priority', label: 'Priority' },
    ]

    render(
      <QueryResultTable
        results={[
          makeBlock({
            id: 'B1',
            content: 'Empty-string task',
            priority: '',
          }),
        ]}
        columns={columns}
        pageTitles={new Map()}
        sort={[]}
        onSort={vi.fn()}
      />,
    )

    expect(screen.getByText('\u2014')).toBeInTheDocument()
  })

  it('every cell is a touch target high on a coarse pointer', () => {
    const columns: TableColumn[] = [{ key: 'content', label: 'Content' }]
    const { container } = render(
      <QueryResultTable
        results={[
          makeBlock({
            id: 'B1',
            content: 'Task',
            todo_state: 'TODO',
            parent_id: 'P1',
            page_id: 'P1',
          }),
        ]}
        columns={columns}
        pageTitles={new Map([['P1', 'Page']])}
        sort={[]}
        onSort={vi.fn()}
      />,
    )

    const cells = container.querySelectorAll('tbody td')
    expect(cells.length).toBeGreaterThanOrEqual(2)
    for (const cell of cells) {
      expect((cell as HTMLElement).className).toContain('coarse:h-(--touch-target)')
    }
  })

  // Header sort buttons must hit the 44 px touch-target floor
  // on coarse-pointer devices.
  it('header sort buttons carry the touch-target utility', () => {
    render(
      <QueryResultTable
        results={[makeBlock({ todo_state: 'TODO' })]}
        columns={defaultColumns}
        pageTitles={new Map()}
        sort={[]}
        onSort={vi.fn()}
      />,
    )

    const sortButtons = [
      screen.getByRole('button', { name: 'Sort by Content' }),
      screen.getByRole('button', { name: 'Sort by State' }),
    ]
    for (const btn of sortButtons) {
      const cls = btn.className
      expect(cls.includes('touch-target') || cls.includes('coarse:h-(--touch-target)')).toBe(true)
    }
  })

  it('has no a11y violations', async () => {
    const columns: TableColumn[] = [
      { key: 'content', label: 'Content' },
      { key: 'todo_state', label: 'State' },
    ]

    const { container } = render(
      <QueryResultTable
        results={[
          makeBlock({
            id: 'B1',
            content: 'Accessible task',
            todo_state: 'TODO',
            parent_id: 'P1',
            page_id: 'P1',
          }),
        ]}
        columns={columns}
        pageTitles={new Map([['P1', 'Page']])}
        sort={[]}
        onSort={vi.fn()}
      />,
    )

    const axeResults = await axe(container)
    expect(axeResults).toHaveNoViolations()
  })
})

/**
 * The content cell used to render `resolveBlockDisplay`'s plain
 * `title`, and that string comes from `truncateContent`, which strips a
 * `[[ULID]]`'s brackets and leaves the ULID. The fallback is the NORMAL path
 * for a cross-page query row, so a cell whose block reads
 * `follow up on [[01KP36…]]` showed the raw id. The cell renders rich content
 * now, matching `QueryResultList` — the two share `QueryResultRowContent`.
 */
describe('QueryResultTable — rich content cell (#4719)', () => {
  const linkedRow = () =>
    makeBlock({
      id: 'B1',
      parent_id: 'P1',
      page_id: 'P1',
      todo_state: 'TODO',
      content: `follow up on [[${LINKED_PAGE_ID}]]`,
    })

  // No `pageTitles` entry, so no `PageLink` in the row — the file's other axe
  // test omits it too, and it is beside the point here.
  const renderLinkedRow = () =>
    render(
      <QueryResultTable
        results={[linkedRow()]}
        columns={defaultColumns}
        pageTitles={new Map()}
        sort={[]}
        onSort={vi.fn()}
        resolveBlockTitle={resolveTitleProp}
      />,
    )

  it('renders the link target as a titled chip, never as a bare ULID', () => {
    const { container } = renderLinkedRow()

    expect(screen.getByTestId('block-link-chip')).toHaveTextContent('Quarterly Plan')
    expect(container.textContent).not.toContain(LINKED_PAGE_ID)
  })

  it('keeps a correct accessible name on the cell button', () => {
    // The button's label is an element tree now, so the name comes from
    // `aria-label` — which resolves the same reference the chip does, so it
    // still CONTAINS the visible text (WCAG 2.5.3).
    //
    // Asserted on the ATTRIBUTE: the chip resolves to the same string, so the
    // computed name matches from the button's text content alone and a
    // role-name query would stay green with the `aria-label` deleted.
    renderLinkedRow()

    const cellButton = screen.getByTestId('block-link-chip').closest('button')
    expect(cellButton).toHaveAttribute('aria-label', 'follow up on Quarterly Plan')
  })

  it('resolves the name with no resolveBlockTitle prop — the AdvancedQuery path', () => {
    // The prop is optional and two callers of the sibling list omit it while
    // their rows still resolve chips; substituting the name through the prop
    // alone left such a cell named after the raw ULID beside a chip reading
    // "Quarterly Plan". See the `QueryResultList` twin.
    render(
      <QueryResultTable
        results={[linkedRow()]}
        columns={defaultColumns}
        pageTitles={new Map()}
        sort={[]}
        onSort={vi.fn()}
      />,
    )

    const cellButton = screen.getByTestId('block-link-chip').closest('button')
    expect(cellButton).toHaveAttribute('aria-label', 'follow up on Quarterly Plan')
    expect(cellButton?.getAttribute('aria-label')).not.toContain(LINKED_PAGE_ID)
  })

  it('the cell button still navigates', async () => {
    // The rich body must not swallow the click: the chips are inert
    // (`interactive: false`), so the click reaches the button.
    const onNavigate = vi.fn()
    const user = userEvent.setup()
    render(
      <QueryResultTable
        results={[linkedRow()]}
        columns={defaultColumns}
        pageTitles={new Map()}
        sort={[]}
        onSort={vi.fn()}
        resolveBlockTitle={resolveTitleProp}
        onNavigate={onNavigate}
      />,
    )

    await user.click(screen.getByTestId('block-link-chip'))

    expect(onNavigate).toHaveBeenCalledWith('P1')
  })

  it('has no a11y violations with a rich content cell', async () => {
    // Guards the NEW markup (a rich body nested inside the cell's <button>),
    // so it is green on the pre-fix code by construction. Falsifiable against
    // the plausible WRONG fix, exactly as its `QueryResultList` twin: the
    // markdown link renders `role="link"` unconditionally and picks up
    // `tabIndex={0}` when the surface is interactive, so dropping
    // `interactive: false` nests a focusable link inside the <button> and axe
    // reports `nested-interactive`.
    const { container } = render(
      <QueryResultTable
        results={[
          makeBlock({
            id: 'B1',
            parent_id: 'P1',
            page_id: 'P1',
            todo_state: 'TODO',
            content: `follow up on [[${LINKED_PAGE_ID}]] see [docs](https://example.com)`,
          }),
        ]}
        columns={defaultColumns}
        pageTitles={new Map()}
        sort={[]}
        onSort={vi.fn()}
        resolveBlockTitle={resolveTitleProp}
      />,
    )

    const axeResults = await axe(container)
    expect(axeResults).toHaveNoViolations()
  })

  it('when a ticked task leaves the table from under the focus, the row in its place takes it', () => {
    const [a, b, page] = [
      makeBlock({ id: 'A', content: 'Task A', todo_state: 'TODO' }),
      makeBlock({ id: 'B', content: 'Task B', todo_state: 'TODO' }),
      makeBlock({ id: 'C', content: 'Plain C' }),
    ] as const
    const table = (results: BlockRow[]) => (
      <QueryResultTable
        results={results}
        columns={defaultColumns}
        pageTitles={new Map()}
        sort={[]}
        onSort={vi.fn()}
      />
    )
    const { rerender } = render(table([a, b, page]))
    screen.getAllByTestId('task-marker')[0]?.focus()

    rerender(table([b, page]))
    expect(screen.getByTestId('task-marker')).toHaveFocus()

    // A row with no checkbox takes it on its title; the last row's place is the one before it.
    rerender(table([page]))
    expect(screen.getByRole('button', { name: 'Plain C' })).toHaveFocus()
  })
})
