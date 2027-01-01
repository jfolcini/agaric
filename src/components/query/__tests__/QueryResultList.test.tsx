import { invoke } from '@tauri-apps/api/core'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makeBlock, makeBlockRow } from '@/__tests__/fixtures'
import { stubInvoke } from '@/__tests__/helpers/invoke'
import { CTRL_Q, keyReachesWindow } from '@/__tests__/helpers/keys'
import { seedPageIcons } from '@/__tests__/helpers/page-icons'
import { toast } from '@/__tests__/mocks/sonner'
import { QueryResultList } from '@/components/query/QueryResultList'
import type { BlockRow } from '@/lib/bindings'
import { unresolvedBlockLabel } from '@/lib/block-title'
import { t } from '@/lib/i18n'
import { useNavigationStore } from '@/stores/navigation'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'

vi.mock('@tauri-apps/api/core', async () => {
  const { ignoreUnsetOptions, strictInvokeFallback } = await import('@/__tests__/helpers/invoke')
  return {
    invoke: ignoreUnsetOptions(vi.fn(strictInvokeFallback)),
  }
})

/** Target of the `[[…]]` link in the #4719 rows below. */
const LINKED_PAGE_ID = '01KP36KDG2ABCDEFGHJKMNPQRS'
/** A link target whose page is NAMESPACED: the chip shows the leaf only. */
const NAMESPACED_PAGE_ID = '01KP36KDG2NAMESPACEDPAGE01'

// The row body renders through the resolve store; stub the hook so the chip
// has a title to show without standing a store up.
vi.mock('@/hooks/useRichContentCallbacks', () => ({
  useRichContentCallbacks: vi.fn(() => ({
    resolveBlockTitle: vi.fn((id: string) =>
      id === LINKED_PAGE_ID
        ? 'Quarterly Plan'
        : id === NAMESPACED_PAGE_ID
          ? 'Work/Quarterly Plan'
          : undefined,
    ),
    resolveBlockStatus: vi.fn(() => 'active' as const),
    resolveTagName: vi.fn(() => undefined),
    resolveTagStatus: vi.fn(() => 'active' as const),
  })),
  useTagClickHandler: vi.fn(() => vi.fn()),
}))

/** The `resolveBlockTitle` PROP: same cache, so it agrees with the chips. */
const resolveTitleProp = (id: string): string =>
  id === LINKED_PAGE_ID
    ? 'Quarterly Plan'
    : id === NAMESPACED_PAGE_ID
      ? 'Work/Quarterly Plan'
      : unresolvedBlockLabel(id)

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
})

describe('QueryResultList', () => {
  afterEach(() => {
    localStorage.clear()
  })

  it('renders a list of results', () => {
    const results = [
      makeBlock({ id: 'B1', content: 'First task' }),
      makeBlock({ id: 'B2', content: 'Second task' }),
    ]

    render(<QueryResultList results={results} pageTitles={new Map()} />)

    expect(screen.getByRole('list')).toBeInTheDocument()
    expect(screen.getByText('First task')).toBeInTheDocument()
    expect(screen.getByText('Second task')).toBeInTheDocument()
  })

  it('renders empty list when no results', () => {
    render(<QueryResultList results={[]} pageTitles={new Map()} />)

    const list = screen.getByRole('list')
    expect(list).toBeInTheDocument()
    expect(list?.children).toHaveLength(0)
  })

  it('draws the task checkbox when todo_state is present, and names the row with it (#6544)', () => {
    const results = [
      makeBlock({ id: 'B1', content: 'TODO task', todo_state: 'TODO' }),
      makeBlock({ id: 'B2', content: 'DONE task', todo_state: 'DONE' }),
      makeBlock({ id: 'B3', content: 'DOING task', todo_state: 'DOING' }),
    ]

    render(<QueryResultList results={results} pageTitles={new Map()} />)

    for (const state of ['TODO', 'DONE', 'DOING']) {
      const row = screen.getByRole('listitem', { name: `${state} ${state} task` })
      expect(within(row).getByTestId(`task-checkbox-${state.toLowerCase()}`)).toBeInTheDocument()
    }
    // Each checkbox is announced with its own task's text.
    const checkboxes = screen.getAllByTestId('task-marker')
    expect(checkboxes).toHaveLength(3)
    for (const [i, text] of ['TODO task', 'DONE task', 'DOING task'].entries()) {
      expect(checkboxes[i]).toHaveAccessibleName(new RegExp(`^${text} `))
    }
  })

  it('draws no task checkbox when todo_state is null', () => {
    const results = [makeBlock({ id: 'B1', content: 'No state' })]

    render(<QueryResultList results={results} pageTitles={new Map()} />)

    expect(screen.getByText('No state')).toBeInTheDocument()
    expect(screen.queryByTestId(/^task-checkbox-/)).not.toBeInTheDocument()
  })

  it('marks a tag, a page, a journal page and a block with its type icon, a task with neither (#7040)', () => {
    const results = [
      makeBlock({ id: 'B1', content: 'work', block_type: 'tag' }),
      makeBlock({ id: 'B2', content: 'Roadmap', block_type: 'page' }),
      makeBlock({ id: 'B3', content: '2031-04-05', block_type: 'page' }),
      makeBlock({ id: 'B4', content: 'A note' }),
      makeBlock({ id: 'B5', content: 'A task', todo_state: 'TODO' }),
    ]

    render(<QueryResultList results={results} pageTitles={new Map()} />)

    const types = screen
      .getAllByRole('listitem')
      .map((row) => within(row).queryByTestId('query-result-type')?.getAttribute('data-type'))
    expect(types).toEqual(['tag', 'page', 'journal', 'block', undefined])
  })

  it('calls onNavigate when clicking a result with page_id', async () => {
    const onNavigate = vi.fn()
    const results = [makeBlock({ id: 'B1', content: 'Click me', parent_id: 'P1', page_id: 'P1' })]
    const user = userEvent.setup()

    render(<QueryResultList results={results} pageTitles={new Map()} onNavigate={onNavigate} />)

    const item = screen.getByText('Click me')
    await user.click(item.closest('li') as HTMLElement)

    expect(onNavigate).toHaveBeenCalledWith('P1')
  })

  it('does not call onNavigate when page_id is null', async () => {
    const onNavigate = vi.fn()
    const results = [makeBlock({ id: 'B1', content: 'No parent', parent_id: null, page_id: null })]
    const user = userEvent.setup()

    render(<QueryResultList results={results} pageTitles={new Map()} onNavigate={onNavigate} />)

    const item = screen.getByText('No parent')
    await user.click(item.closest('li') as HTMLElement)

    expect(onNavigate).not.toHaveBeenCalled()
  })

  it('renders page title as plain text when pageTitles map has the page_id', () => {
    const results = [makeBlock({ id: 'B1', content: 'With page', parent_id: 'P1', page_id: 'P1' })]
    const pageTitles = new Map([['P1', 'My Page']])
    useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
    seedPageIcons('SPACE_1', { P1: '🌱' })

    render(<QueryResultList results={results} pageTitles={pageTitles} />)

    // Plain text, not a nested `role="link"`: see QueryResultList.tsx.
    const pageName = screen.getByText('My Page')
    expect(pageName.querySelector('[data-page-icon]')).toHaveTextContent('🌱')
    expect(screen.getByRole('listitem')).toHaveAccessibleName('With page My Page')
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })

  it('shows a page’s icon in the place of the page glyph', () => {
    const results = ['P1', 'P2'].map((id) =>
      makeBlock({ id, block_type: 'page', content: `Page ${id}`, parent_id: null, page_id: id }),
    )
    useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
    seedPageIcons('SPACE_1', { P1: '🌱' })
    render(<QueryResultList results={results} pageTitles={new Map()} />)
    const [withIcon, without] = screen.getAllByRole('listitem') as [HTMLElement, HTMLElement]
    expect(withIcon).toHaveTextContent(/^🌱Page P1$/)
    expect(withIcon).toHaveAccessibleName('Page P1')
    expect(within(withIcon).queryByTestId('query-result-type')).not.toBeInTheDocument()
    expect(within(without).getByTestId('query-result-type')).toHaveAttribute('data-type', 'page')
  })

  it('shows a journal page in the journal date format, in the row and its name (#6544)', () => {
    localStorage.setItem('journal-date-format', 'dd/MM/yyyy')
    const results = [makeBlock({ id: 'B1', content: 'Task', parent_id: 'DAY', page_id: 'DAY' })]

    render(<QueryResultList results={results} pageTitles={new Map([['DAY', '2026-11-11']])} />)

    expect(screen.getByText('11/11/2026')).toBeInTheDocument()
    expect(screen.getByRole('listitem')).toHaveAccessibleName(/11\/11\/2026$/)
  })

  it('does not render page title when pageTitles map lacks page_id', () => {
    const results = [
      makeBlock({ id: 'B1', content: 'No page link', parent_id: 'P1', page_id: 'P1' }),
    ]

    render(<QueryResultList results={results} pageTitles={new Map()} />)

    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })

  it('uses resolveBlockTitle when provided', () => {
    const results = [makeBlock({ id: 'B1', content: 'Raw content' })]
    const resolveBlockTitle = vi.fn().mockReturnValue('Resolved Title')

    render(
      <QueryResultList
        results={results}
        pageTitles={new Map()}
        resolveBlockTitle={resolveBlockTitle}
      />,
    )

    expect(resolveBlockTitle).toHaveBeenCalledWith('B1')
    expect(screen.getByText('Resolved Title')).toBeInTheDocument()
    expect(screen.queryByText('Raw content')).not.toBeInTheDocument()
  })

  it('falls back to truncated content when resolveBlockTitle returns empty', () => {
    const results = [makeBlock({ id: 'B1', content: 'Fallback content' })]
    const resolveBlockTitle = vi.fn().mockReturnValue('')

    render(
      <QueryResultList
        results={results}
        pageTitles={new Map()}
        resolveBlockTitle={resolveBlockTitle}
      />,
    )

    expect(screen.getByText('Fallback content')).toBeInTheDocument()
  })

  it('has no a11y violations', async () => {
    // `parent_id`/`page_id` set and a matching `pageTitles` entry, so
    // the row renders its page-title span. The old fixture set both to
    // `null`, which suppressed that span.
    const results = [
      makeBlock({
        id: 'B1',
        content: 'Accessible item',
        todo_state: 'TODO',
        parent_id: 'P1',
        page_id: 'P1',
      }),
    ]

    const { container } = render(
      <QueryResultList results={results} pageTitles={new Map([['P1', 'My Page']])} />,
    )

    const axeResults = await axe(container)
    expect(axeResults).toHaveNoViolations()
  })

  it('supports arrow-key navigation', async () => {
    const results = [
      makeBlock({ id: 'B1', content: 'First' }),
      makeBlock({ id: 'B2', content: 'Second' }),
      makeBlock({ id: 'B3', content: 'Third' }),
    ]
    const user = userEvent.setup()

    render(<QueryResultList results={results} pageTitles={new Map()} />)

    await user.tab()

    // Initially first item is focused
    const rows = screen.getAllByRole('listitem')
    expect(rows[0]).toHaveFocus()
    // The visible cursor is `list-cursor` on the row (tint and edge bar at rest, ring
    // gated in CSS on the row's keyboard focus — not evaluable in jsdom).
    expect(rows[0]).toHaveClass('list-cursor')
    expect(rows[1]).not.toHaveClass('list-cursor')

    // ArrowDown moves to second item
    await user.keyboard('{ArrowDown}')
    expect(rows[1]).toHaveFocus()
    expect(rows[1]).toHaveClass('list-cursor')
    expect(rows[0]).not.toHaveClass('list-cursor')

    // ArrowDown again moves to third item
    await user.keyboard('{ArrowDown}')
    expect(rows[2]).toHaveFocus()

    // ArrowUp moves back to second item
    await user.keyboard('{ArrowUp}')
    expect(rows[1]).toHaveFocus()
  })

  it('navigates on Enter key', async () => {
    const onNavigate = vi.fn()
    const results = [
      makeBlock({ id: 'B1', content: 'First', parent_id: 'P1', page_id: 'P1' }),
      makeBlock({ id: 'B2', content: 'Second', parent_id: 'P2', page_id: 'P2' }),
    ]
    const user = userEvent.setup()

    render(<QueryResultList results={results} pageTitles={new Map()} onNavigate={onNavigate} />)

    await user.tab()

    await user.keyboard('{ArrowDown}')
    await user.keyboard('{Enter}')

    expect(onNavigate).toHaveBeenCalledWith('P2')
  })

  it('has one row and its checkbox in the Tab order, and the arrow keys go on from either', async () => {
    const onNavigate = vi.fn()
    const results = ['A', 'B', 'C'].map((id) =>
      makeBlock({ id, content: `Task ${id}`, todo_state: 'TODO', page_id: 'P1' }),
    )
    const user = userEvent.setup()
    render(<QueryResultList results={results} pageTitles={new Map()} onNavigate={onNavigate} />)
    const rows = screen.getAllByRole('listitem')
    const checkboxes = screen.getAllByTestId('task-marker')

    await user.tab()
    expect(rows[0]).toHaveFocus()
    await user.tab()
    expect(checkboxes[0]).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(rows[1]).toHaveFocus()
    await user.tab()
    expect(checkboxes[1]).toHaveFocus()
    await user.tab()
    expect(document.body).toHaveFocus()
    expect(onNavigate).not.toHaveBeenCalled()
  })

  it.each(['click', 'Enter', 'Space'])(
    'a checkbox’s %s sets its task’s state and opens no page',
    async (how) => {
      stubInvoke(vi.mocked(invoke), {
        set_todo_state: ({ blockId }) => ({
          ...makeBlockRow({ id: blockId as string }),
          op_refs: [],
        }),
        get_property: () => null,
        get_block: ({ blockId }) => makeBlockRow({ id: blockId as string }),
      })
      const onNavigate = vi.fn()
      const user = userEvent.setup()
      render(
        <QueryResultList
          results={[makeBlock({ id: 'A', content: 'Task A', todo_state: 'TODO', page_id: 'P1' })]}
          pageTitles={new Map()}
          onNavigate={onNavigate}
        />,
      )
      const checkbox = screen.getByTestId('task-marker')
      if (how === 'click') await user.click(checkbox)
      else {
        checkbox.focus()
        await user.keyboard(how === 'Enter' ? '{Enter}' : ' ')
      }
      await waitFor(() =>
        expect(vi.mocked(toast)).toHaveBeenCalledWith(t('taskRow.done', { text: 'Task A' })),
      )
      expect(vi.mocked(invoke)).toHaveBeenCalledWith('set_todo_state', {
        blockId: 'A',
        state: 'DONE',
        skipOccurrence: false,
      })
      expect(onNavigate).not.toHaveBeenCalled()
    },
  )

  it('shows a task’s priority and dates, names its row with them, and changes them there', async () => {
    const task = makeBlock({
      id: 'A',
      content: 'Task A',
      todo_state: 'TODO',
      priority: '1',
      due_date: '2099-08-09',
      page_id: 'P1',
      parent_id: 'P1',
    })
    stubInvoke(vi.mocked(invoke), {
      get_block: () => makeBlockRow(task),
      set_property_batch: () => ({ updated: 1, op_refs: [] }),
    })
    const onNavigate = vi.fn()
    const user = userEvent.setup()
    const { container } = render(
      <QueryResultList
        results={[task, makeBlock({ id: 'B', content: 'Task B', priority: '2' })]}
        pageTitles={new Map([['P1', 'Roadmap']])}
        onNavigate={onNavigate}
      />,
    )
    const rowA = screen.getByRole('listitem', { name: /^TODO Task A P1 .*Aug.* Roadmap$/ })
    expect(rowA).toHaveTextContent(/Task A.*P1.*Aug 9.*Roadmap/)
    expect(await axe(container)).toHaveNoViolations()

    // From the keyboard: the row, its checkbox, its priority, its date.
    await user.tab()
    await user.tab()
    await user.tab()
    const badge = within(rowA).getByTestId('priority-badge')
    expect(badge).toHaveFocus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(vi.mocked(toast)).toHaveBeenCalledWith('“Task A” is priority 2'))
    await user.tab()
    expect(within(rowA).getByRole('button', { name: /Aug/ })).toHaveFocus()
    await user.keyboard('{Enter}')
    const editor = await screen.findByTestId('due-date-popover')
    // A click in the row's React tree but outside the row, as on a sheet's scrim.
    fireEvent.click(editor.parentElement as HTMLElement)
    await user.keyboard('{Escape}')
    expect(onNavigate).not.toHaveBeenCalled()

    // The other row's marks are not in the Tab order; the arrow keys reach its row from here.
    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('listitem', { name: 'Task B P2' })).toHaveFocus()
    expect(within(rowA).getByTestId('priority-badge')).toHaveAttribute('tabindex', '-1')
  })

  it('No date in a task’s menu takes its date away, and a task without one has no such row', async () => {
    stubInvoke(vi.mocked(invoke), { set_property_batch: () => ({ updated: 1, op_refs: [] }) })
    render(
      <QueryResultList
        results={[
          makeBlock({ id: 'A', content: 'Task A', todo_state: 'TODO', page_id: 'P1' }),
          makeBlock({
            id: 'B',
            content: 'Task B',
            todo_state: 'TODO',
            page_id: 'P1',
            due_date: '2099-08-09',
          }),
        ]}
        pageTitles={new Map([['P1', 'Roadmap']])}
      />,
    )
    const [undated, dated] = screen.getAllByRole('listitem') as [HTMLElement, HTMLElement]
    fireEvent.contextMenu(undated)
    await screen.findByRole('menuitem', { name: t('taskRow.menuPickDate') })
    expect(screen.queryByRole('menuitem', { name: t('agenda.noDate') })).toBeNull()
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())

    fireEvent.contextMenu(dated)
    fireEvent.click(await screen.findByRole('menuitem', { name: t('agenda.noDate') }))
    await waitFor(() =>
      expect(vi.mocked(invoke)).toHaveBeenCalledWith('set_property_batch', {
        blockIds: ['B'],
        key: 'due_date',
        value: null,
      }),
    )
  })

  it('keeps the keys of a date picked from the menu from the list, and leaves the app its own', async () => {
    stubInvoke(vi.mocked(invoke), {})
    render(
      <QueryResultList
        results={['A', 'B'].map((id) =>
          makeBlock({ id, content: id, todo_state: 'TODO', page_id: 'P' }),
        )}
        pageTitles={new Map()}
      />,
    )
    const [first, second] = screen.getAllByRole('listitem') as [HTMLElement, HTMLElement]
    fireEvent.contextMenu(first)
    fireEvent.click(await screen.findByRole('menuitem', { name: t('taskRow.menuPickDate') }))
    const field = await screen.findByRole('textbox', { name: t('dateChip.inputLabel') })
    expect(keyReachesWindow(field, CTRL_Q)).toBe(true)
    // Ctrl+End is the field's too: it moves the caret.
    expect(keyReachesWindow(field, { key: 'End', ctrlKey: true })).toBe(false)
    expect(second).toHaveAttribute('tabindex', '-1')
  })

  it('goes on from the row whose date was clicked, not from the cursor', async () => {
    stubInvoke(vi.mocked(invoke), {})
    const user = userEvent.setup()
    render(
      <QueryResultList
        results={['A', 'B', 'C', 'D'].map((id) =>
          makeBlock({ id, content: `Task ${id}`, todo_state: 'TODO', due_date: '2099-08-09' }),
        )}
        pageTitles={new Map()}
      />,
    )
    const rows = screen.getAllByRole('listitem')
    const date = within(rows[2] as HTMLElement).getByRole('button', { name: /Aug/ })
    await user.click(date)
    await screen.findByTestId('due-date-popover')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(date).toHaveFocus())

    await user.keyboard('{ArrowDown}')
    expect(rows[3]).toHaveFocus()
  })

  it('keeps the cursor on its row when a task before it leaves the list', async () => {
    const [a, b, c] = ['A', 'B', 'C'].map((id) => makeBlock({ id, content: `Task ${id}` }))
    const user = userEvent.setup()
    const list = (results: BlockRow[]) => (
      <QueryResultList results={results} pageTitles={new Map()} />
    )
    const { rerender } = render(list([a, b, c] as BlockRow[]))
    await user.tab()
    await user.keyboard('{ArrowDown}')
    rerender(list([b, c] as BlockRow[]))
    expect(screen.getAllByRole('listitem').map((row) => row.tabIndex)).toEqual([0, -1])
  })

  it.each([
    ['B', '{ArrowDown}', 'C'],
    ['C', '{End}', 'B'],
  ])(
    'when row %s leaves the list from under the focus, a neighbour takes it',
    async (gone, keys, next) => {
      const rows = ['A', 'B', 'C'].map((id) =>
        makeBlock({ id, content: `Task ${id}`, todo_state: 'TODO' }),
      )
      const user = userEvent.setup()
      const list = (results: BlockRow[]) => (
        <QueryResultList results={results} pageTitles={new Map()} />
      )
      const { rerender } = render(list(rows))
      await user.tab()
      await user.keyboard(`${keys}{Tab}`)
      expect(document.activeElement).toBe(
        screen.getAllByTestId('task-marker')[gone === 'B' ? 1 : 2],
      )
      rerender(list(rows.filter((row) => row.id !== gone)))
      expect(screen.getByText(`Task ${next}`).closest('li')).toHaveFocus()
    },
  )

  it('a row the focus had left goes without taking it back', async () => {
    const rows = ['A', 'B'].map((id) => makeBlock({ id, content: `Task ${id}` }))
    const user = userEvent.setup()
    const list = (results: BlockRow[]) => (
      <QueryResultList results={results} pageTitles={new Map()} />
    )
    const { rerender } = render(list(rows))
    await user.tab()
    await user.click(document.body)
    expect(document.body).toHaveFocus()
    rerender(list(rows.slice(1)))
    expect(document.body).toHaveFocus()
  })

  it('Space opens a row without scrolling the page', () => {
    const onNavigate = vi.fn()
    render(
      <QueryResultList
        results={[makeBlock({ id: 'A', content: 'A note', page_id: 'P1' })]}
        pageTitles={new Map()}
        onNavigate={onNavigate}
      />,
    )
    expect(fireEvent.keyDown(screen.getByRole('listitem'), { key: ' ' })).toBe(false)
    expect(onNavigate).toHaveBeenCalledExactlyOnceWith('P1')
  })

  it('wraps around on arrow keys', async () => {
    const results = [
      makeBlock({ id: 'B1', content: 'First' }),
      makeBlock({ id: 'B2', content: 'Second' }),
      makeBlock({ id: 'B3', content: 'Third' }),
    ]
    const user = userEvent.setup()

    render(<QueryResultList results={results} pageTitles={new Map()} />)

    await user.tab()

    const rows = screen.getAllByRole('listitem')

    // ArrowDown past last item wraps to first
    await user.keyboard('{ArrowDown}')
    await user.keyboard('{ArrowDown}')
    await user.keyboard('{ArrowDown}')
    expect(rows[0]).toHaveFocus()

    // ArrowUp from first item wraps to last
    await user.keyboard('{ArrowUp}')
    expect(rows[2]).toHaveFocus()
  })

  // =========================================================================
  // Home/End and PageUp/PageDown keyboard navigation
  // =========================================================================

  it('Home key moves focus to first result, End to last', async () => {
    const results = [
      makeBlock({ id: 'B1', content: 'First' }),
      makeBlock({ id: 'B2', content: 'Second' }),
      makeBlock({ id: 'B3', content: 'Third' }),
    ]
    const user = userEvent.setup()

    render(<QueryResultList results={results} pageTitles={new Map()} />)

    await user.tab()

    const rows = screen.getAllByRole('listitem')

    // Move to second item
    await user.keyboard('{ArrowDown}')
    expect(rows[1]).toHaveFocus()

    // End key should jump to last item
    await user.keyboard('{End}')
    expect(rows[2]).toHaveFocus()

    // Home key should jump to first item
    await user.keyboard('{Home}')
    expect(rows[0]).toHaveFocus()
  })

  it('PageDown/PageUp navigate through results', async () => {
    const results = Array.from({ length: 15 }, (_, i) =>
      makeBlock({ id: `B${i}`, content: `Item ${i}` }),
    )
    const user = userEvent.setup()

    render(<QueryResultList results={results} pageTitles={new Map()} />)

    await user.tab()

    const rows = screen.getAllByRole('listitem')

    // PageDown should jump forward by 10
    await user.keyboard('{PageDown}')
    expect(rows[10]).toHaveFocus()

    // PageUp should jump back by 10
    await user.keyboard('{PageUp}')
    expect(rows[0]).toHaveFocus()
  })

  it('list aria-label resolves via t()', () => {
    const results = [makeBlock({ id: 'B1', content: 'i18n test' })]
    render(<QueryResultList results={results} pageTitles={new Map()} />)
    const list = screen.getByRole('list', { name: t('query.resultsListLabel') })
    expect(list).toBeInTheDocument()
  })
})

/**
 * The row used to render `resolveBlockDisplay`'s plain `title`, and
 * that string comes from `truncateContent`, which strips a `[[ULID]]`'s
 * brackets and leaves the ULID. The fallback is the NORMAL path for a
 * cross-page query row, so `follow up on [[01KP36…]]` read as
 * `follow up on 01KP36KDG2ABCDEFGHJKMNPQRS` with no way to tell what it
 * pointed at. The row renders rich content now, as every other surface does.
 */
describe('QueryResultList — rich row content (#4719)', () => {
  const linkedRow = () =>
    makeBlock({
      id: 'B1',
      parent_id: 'P1',
      page_id: 'P1',
      content: `follow up on [[${LINKED_PAGE_ID}]]`,
    })

  // No `pageTitles` entry, so no page-title span in the row: these fixtures
  // are about the rich-content chip, and the page-title span is
  // covered separately.
  const renderLinkedRow = () =>
    render(
      <QueryResultList
        results={[linkedRow()]}
        pageTitles={new Map()}
        resolveBlockTitle={resolveTitleProp}
      />,
    )

  it('renders the link target as a titled chip, never as a bare ULID', () => {
    const { container } = renderLinkedRow()

    expect(screen.getByTestId('block-link-chip')).toHaveTextContent('Quarterly Plan')
    // Not merely "the chip is right": the id must be gone from the row
    // ENTIRELY, which is the symptom the issue reports.
    expect(container.textContent).not.toContain(LINKED_PAGE_ID)
  })

  it('keeps a correct accessible name on the row', () => {
    // The visible text is now an element tree, so the name comes from
    // `aria-label`. It resolves the same reference the chip does, so it still
    // CONTAINS the visible text (WCAG 2.5.3) instead of naming the row after
    // the raw id the chip no longer shows.
    //
    // Asserted on the ATTRIBUTE, not via `getByRole({ name })`: with the chip
    // resolving to the same string, the computed name matches from the row's
    // text content alone, so a role-name query passes with no `aria-label` at
    // all and would not see it deleted.
    renderLinkedRow()

    const row = screen.getByTestId('query-result-item')
    expect(row).toHaveAttribute('aria-label', 'follow up on Quarterly Plan')
  })

  it('names the row from aria-label, not from the chip text it abbreviates', () => {
    // The case where the two genuinely differ, so the ROLE-NAME query below
    // can only be satisfied by `aria-label`: a namespaced target renders the
    // chip as its LEAF (`getPageDisplayName(…, 'leaf')`) while the name keeps
    // the full path — a superset, which still satisfies 2.5.3.
    render(
      <QueryResultList
        results={[
          makeBlock({
            id: 'B1',
            parent_id: 'P1',
            page_id: 'P1',
            content: `follow up on [[${NAMESPACED_PAGE_ID}]]`,
          }),
        ]}
        pageTitles={new Map()}
        resolveBlockTitle={resolveTitleProp}
      />,
    )

    expect(screen.getByTestId('block-link-chip')).toHaveTextContent('Quarterly Plan')
    expect(screen.getByTestId('block-link-chip')).not.toHaveTextContent('Work/')
    expect(
      screen.getByRole('listitem', { name: 'follow up on Work/Quarterly Plan' }),
    ).toBeInTheDocument()
  })

  it('names the row with the badge and page it also shows, not the body alone', () => {
    // An `aria-label` REPLACES the contents as the accessible name, and the
    // row contains three visible things. Before the label existed
    // the computed name was "TODO call the plumber My Page"; naming the row
    // after the body alone drops the state and the page from what a screen
    // reader announces.
    render(
      <QueryResultList
        results={[
          makeBlock({
            id: 'B1',
            parent_id: 'P1',
            page_id: 'P1',
            todo_state: 'TODO',
            content: 'call the plumber',
          }),
        ]}
        pageTitles={new Map([['P1', 'My Page']])}
      />,
    )

    expect(screen.getByTestId('query-result-item')).toHaveAttribute(
      'aria-label',
      'TODO call the plumber My Page',
    )
  })

  it('omits the page from the name when the row does not show one', () => {
    // The counterweight: the page arm of the label mirrors the render
    // condition, so a row with no parent page is not named after one.
    render(
      <QueryResultList
        results={[
          makeBlock({
            id: 'B1',
            parent_id: null,
            page_id: 'P1',
            todo_state: null,
            content: 'call the plumber',
          }),
        ]}
        pageTitles={new Map([['P1', 'My Page']])}
      />,
    )

    expect(screen.getByTestId('query-result-item')).toHaveAttribute(
      'aria-label',
      'call the plumber',
    )
  })

  it('resolves the name with no resolveBlockTitle prop — the AdvancedQuery path', () => {
    // `AdvancedQueryView` and `GroupedResults` render this list WITHOUT the
    // prop, and their rows still resolve chips through
    // `useRichContentCallbacks`. Substituting the name through the prop alone
    // therefore left those rows named "follow up on 01KP36KDG2…" beside a chip
    // reading "Quarterly Plan" — the reported bug surviving in the accessible
    // name on half the call sites.
    render(
      <QueryResultList
        results={[
          makeBlock({
            id: 'B1',
            parent_id: 'P1',
            page_id: 'P1',
            content: `follow up on [[${LINKED_PAGE_ID}]]`,
          }),
        ]}
        pageTitles={new Map()}
      />,
    )

    const row = screen.getByTestId('query-result-item')
    expect(row).toHaveAttribute('aria-label', 'follow up on Quarterly Plan')
    expect(row.getAttribute('aria-label')).not.toContain(LINKED_PAGE_ID)
  })

  it('has no a11y violations with a rich row body', async () => {
    const { container } = render(
      <QueryResultList
        results={[
          makeBlock({
            id: 'B1',
            parent_id: 'P1',
            page_id: 'P1',
            content: `follow up on [[${LINKED_PAGE_ID}]] see [docs](https://example.com)`,
          }),
        ]}
        pageTitles={new Map()}
        resolveBlockTitle={resolveTitleProp}
      />,
    )

    const axeResults = await axe(container)
    expect(axeResults).toHaveNoViolations()
  })
})
