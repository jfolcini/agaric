/**
 * Integration tests for Phase 1 — page-grouped search result
 * rendering, `<mark>` snippet highlighting, and the result count summary.
 *
 * These cases live in a new file (not `SearchPanel.test.tsx`) so the
 * Page-grouping surface stays auditable in isolation as / 54 /
 * 55 / 53 extend it.
 */

import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { mockReactVirtual } from '@/__tests__/mocks/react-virtual'
import { SearchPanel } from '@/components/SearchPanel'
import { t } from '@/lib/i18n'
import { useNavigationStore } from '@/stores/navigation'
import { useSearchHistoryStore } from '@/stores/search-history'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'

// The per-group result listbox is now virtualized
// (`@tanstack/react-virtual`). jsdom gives the scroll container zero
// height, which would collapse the virtual window to zero rows; mirror the
// AgendaResults / HistoryView test mock so the virtualizer yields every row
// and the existing role/option/`aria-activedescendant` assertions still see
// the full list. `measureElement` is a no-op (jsdom can't measure layout).
vi.mock('@tanstack/react-virtual', () => mockReactVirtual())

const mockResolvePageByAlias = vi.hoisted(() => vi.fn().mockResolvedValue(null))
vi.mock('@/lib/bindings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/bindings')>()
  return {
    ...actual,
    commands: {
      ...actual.commands,
      resolvePageByAlias: (...args: unknown[]) =>
        mockResolvePageByAlias(...args).then((data: unknown) => ({ status: 'ok', data })),
    },
  }
})

const mockedInvoke = vi.mocked(invoke)
const emptyPage = { items: [], next_cursor: null, has_more: false, total_count: null }

// The backend `snippet()` highlight sentinels (PUA U+E000 open /
// U+E001 close) that `SnippetHighlight` parses into `<mark>` nodes.
const OPEN = '\u{E000}'
const CLOSE = '\u{E001}'

interface SearchRowOverrides {
  id?: string
  block_type?: string
  content?: string | null
  parent_id?: string | null
  page_id?: string | null
  snippet?: string | null
}

function makeSearchRow(o: SearchRowOverrides = {}) {
  return {
    id: o.id ?? 'BLK',
    block_type: o.block_type ?? 'content',
    content: o.content ?? null,
    parent_id: o.parent_id ?? null,
    page_id: o.page_id ?? null,
    position: 0,
    deleted_at: null,
    todo_state: null,
    priority: null,
    due_date: null,
    scheduled_date: null,
    snippet: o.snippet ?? null,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  useNavigationStore.setState({ currentView: 'search', selectedBlockId: null })
  useTabsStore.setState({
    tabs: [{ id: '0', pageStack: [], label: '' }],
    activeTabIndex: 0,
  })
  useSpaceStore.setState({
    currentSpaceId: 'SPACE_TEST',
    availableSpaces: [{ id: 'SPACE_TEST', name: 'Test', accent_color: null }],
    isReady: true,
  })
})

function typeAndSubmit(input: HTMLElement, value: string) {
  fireEvent.change(input, { target: { value } })
  const form = input.closest('form')
  if (form) fireEvent.submit(form)
}

describe(' Phase 1 — SearchPanel page grouping', () => {
  it('reaches a page that a new answer leaves alone in the group folded before', async () => {
    const page = makeSearchRow({ id: 'PAGE_A', block_type: 'page', content: 'Alpha' })
    const block = makeSearchRow({ id: 'B1', page_id: 'PAGE_A', content: 'alpha in it' })
    let items = [page, block]
    mockedInvoke.mockImplementation(async (cmd: string) =>
      cmd === 'search_blocks' ? { ...emptyPage, items } : emptyPage,
    )
    render(<SearchPanel />)
    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    typeAndSubmit(input, 'Alpha')
    expect(await screen.findAllByRole('option')).toHaveLength(2)
    await userEvent.click(screen.getByRole('button', { expanded: true }))
    expect(screen.queryAllByRole('option')).toHaveLength(0)

    items = [page]
    await userEvent.click(screen.getByTestId('search-toggle-case-sensitive'))
    const row = await screen.findByRole('option')
    act(() => input.focus())
    await userEvent.keyboard('{ArrowDown}')
    expect(row).toHaveAttribute('aria-selected', 'true')
    expect(row.closest('[role="listbox"]')).toHaveFocus()
  })

  it('remembers the search a result is opened from, also when the row was there before', async () => {
    const page = makeSearchRow({ id: 'PAGE_A', block_type: 'page', content: 'Alpha beta' })
    mockedInvoke.mockImplementation(async (cmd: string) =>
      cmd === 'search_blocks' ? { ...emptyPage, items: [page] } : emptyPage,
    )
    useSearchHistoryStore.setState({ bySpace: {}, historyEnabled: true })
    render(<SearchPanel />)
    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    fireEvent.change(input, { target: { value: 'alpha' } })
    await screen.findByRole('option')
    fireEvent.change(input, { target: { value: 'alpha beta' } })
    await waitFor(() =>
      expect(mockedInvoke).toHaveBeenLastCalledWith(
        'search_blocks',
        expect.objectContaining({ query: 'alpha beta' }),
      ),
    )
    await act(async () => {})
    fireEvent.click(screen.getByRole('option'))
    expect(useSearchHistoryStore.getState().bySpace['SPACE_TEST']).toEqual(['alpha beta'])
  })

  it('renders 3 listboxes for 9 matches across 3 pages with correct per-group counts', async () => {
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'search_blocks') {
        return {
          items: [
            makeSearchRow({
              id: 'B1',
              page_id: 'PAGE_A',
              snippet: `first ${OPEN}alpha${CLOSE} hit`,
            }),
            makeSearchRow({ id: 'B2', page_id: 'PAGE_A', snippet: `second ${OPEN}alpha${CLOSE}` }),
            makeSearchRow({ id: 'B3', page_id: 'PAGE_A', snippet: `third ${OPEN}alpha${CLOSE}` }),
            makeSearchRow({ id: 'B4', page_id: 'PAGE_B', snippet: `${OPEN}alpha${CLOSE} in B` }),
            makeSearchRow({ id: 'B5', page_id: 'PAGE_B', snippet: `more ${OPEN}alpha${CLOSE}` }),
            makeSearchRow({ id: 'B6', page_id: 'PAGE_C', snippet: `${OPEN}alpha${CLOSE}` }),
            makeSearchRow({ id: 'B7', page_id: 'PAGE_C', snippet: `${OPEN}alpha${CLOSE}` }),
            makeSearchRow({ id: 'B8', page_id: 'PAGE_C', snippet: `${OPEN}alpha${CLOSE}` }),
            makeSearchRow({ id: 'B9', page_id: 'PAGE_C', snippet: `${OPEN}alpha${CLOSE}` }),
          ],
          next_cursor: null,
          has_more: false,
          total_count: null,
        }
      }
      if (cmd === 'batch_resolve') {
        return [
          { id: 'PAGE_A', title: 'Project Alpha', block_type: 'page', deleted: false },
          { id: 'PAGE_B', title: 'Daily 2026-05-12', block_type: 'page', deleted: false },
          { id: 'PAGE_C', title: 'Roadmap', block_type: 'page', deleted: false },
        ]
      }
      return emptyPage
    })

    render(<SearchPanel />)
    typeAndSubmit(screen.getByPlaceholderText(t('search.searchPlaceholder')), 'alpha')

    await waitFor(() => {
      const listboxes = screen.getAllByRole('listbox')
      expect(listboxes).toHaveLength(3)
    })

    // Per-group counts surface through the group header labels.
    expect(screen.getByText(t('search.matchCountInGroupPlural', { count: 3 }))).toBeInTheDocument()
    expect(screen.getByText(t('search.matchCountInGroupPlural', { count: 2 }))).toBeInTheDocument()
    expect(screen.getByText(t('search.matchCountInGroupPlural', { count: 4 }))).toBeInTheDocument()
  })

  it('renders the result count summary above the first group', async () => {
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'search_blocks') {
        return {
          items: [
            makeSearchRow({ id: 'B1', page_id: 'PAGE_A', snippet: `${OPEN}x${CLOSE}` }),
            makeSearchRow({ id: 'B2', page_id: 'PAGE_A', snippet: `${OPEN}x${CLOSE}` }),
            makeSearchRow({ id: 'B3', page_id: 'PAGE_B', snippet: `${OPEN}x${CLOSE}` }),
          ],
          next_cursor: null,
          has_more: false,
          total_count: null,
        }
      }
      if (cmd === 'batch_resolve') {
        return [
          { id: 'PAGE_A', title: 'A', block_type: 'page', deleted: false },
          { id: 'PAGE_B', title: 'B', block_type: 'page', deleted: false },
        ]
      }
      return emptyPage
    })

    render(<SearchPanel />)
    typeAndSubmit(screen.getByPlaceholderText(t('search.searchPlaceholder')), 'x')

    await waitFor(() => {
      const summary = screen.getByTestId('search-result-count-summary')
      expect(summary).toHaveTextContent('3 matches in 2 pages')
    })
  })

  it('renders <mark> highlight spans inside matching block rows', async () => {
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'search_blocks') {
        return {
          items: [
            makeSearchRow({
              id: 'B1',
              page_id: 'PAGE_A',
              snippet: `reviewed the ${OPEN}alpha${CLOSE} plan`,
            }),
          ],
          next_cursor: null,
          has_more: false,
          total_count: null,
        }
      }
      if (cmd === 'batch_resolve') {
        return [{ id: 'PAGE_A', title: 'Diary', block_type: 'page', deleted: false }]
      }
      return emptyPage
    })

    render(<SearchPanel />)
    typeAndSubmit(screen.getByPlaceholderText(t('search.searchPlaceholder')), 'alpha')

    const option = await screen.findByRole('option')
    const mark = option.querySelector('mark.search-result-mark')
    expect(mark).not.toBeNull()
    expect(mark?.textContent).toBe('alpha')
  })

  it('clicking a block row navigates to that block (parent page resolved)', async () => {
    const user = userEvent.setup()
    mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === 'search_blocks') {
        return {
          items: [
            makeSearchRow({
              id: 'BLK1',
              parent_id: 'PAGE_A',
              page_id: 'PAGE_A',
              snippet: `${OPEN}alpha${CLOSE} body`,
            }),
          ],
          next_cursor: null,
          has_more: false,
          total_count: null,
        }
      }
      if (cmd === 'batch_resolve') {
        return [{ id: 'PAGE_A', title: 'Project Alpha', block_type: 'page', deleted: false }]
      }
      if (cmd === 'get_block') {
        const a = args as { blockId: string }
        if (a.blockId === 'PAGE_A') {
          return {
            id: 'PAGE_A',
            block_type: 'page',
            content: 'Project Alpha',
            parent_id: null,
            position: 0,
            deleted_at: null,
          }
        }
      }
      return emptyPage
    })

    render(<SearchPanel />)
    typeAndSubmit(screen.getByPlaceholderText(t('search.searchPlaceholder')), 'alpha')

    const option = await screen.findByRole('option')
    await user.click(option)

    await waitFor(() => {
      expect(useNavigationStore.getState().currentView).toBe('page-editor')
      expect(useTabsStore.getState().tabs[0]?.pageStack[0]?.pageId).toBe('PAGE_A')
    })
  })

  it('clicking a page group header navigates to that page', async () => {
    const user = userEvent.setup()
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'search_blocks') {
        return {
          items: [
            makeSearchRow({
              id: 'BLK1',
              page_id: 'PAGE_A',
              snippet: `${OPEN}alpha${CLOSE}`,
            }),
          ],
          next_cursor: null,
          has_more: false,
          total_count: null,
        }
      }
      if (cmd === 'batch_resolve') {
        return [{ id: 'PAGE_A', title: 'Project Alpha', block_type: 'page', deleted: false }]
      }
      return emptyPage
    })

    render(<SearchPanel />)
    typeAndSubmit(screen.getByPlaceholderText(t('search.searchPlaceholder')), 'alpha')

    const pageLink = await screen.findByRole('link', { name: 'Project Alpha' })
    await user.click(pageLink)

    await waitFor(() => {
      expect(useTabsStore.getState().tabs[0]?.pageStack[0]?.pageId).toBe('PAGE_A')
    })
  })

  it('group collapse state is preserved across re-renders', async () => {
    const user = userEvent.setup()
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'search_blocks') {
        return {
          items: [
            makeSearchRow({
              id: 'B1',
              page_id: 'PAGE_A',
              snippet: `${OPEN}x${CLOSE}`,
            }),
            makeSearchRow({
              id: 'B2',
              page_id: 'PAGE_B',
              snippet: `${OPEN}x${CLOSE}`,
            }),
          ],
          next_cursor: null,
          has_more: false,
          total_count: null,
        }
      }
      if (cmd === 'batch_resolve') {
        return [
          { id: 'PAGE_A', title: 'A', block_type: 'page', deleted: false },
          { id: 'PAGE_B', title: 'B', block_type: 'page', deleted: false },
        ]
      }
      return emptyPage
    })

    render(<SearchPanel />)
    typeAndSubmit(screen.getByPlaceholderText(t('search.searchPlaceholder')), 'x')

    await waitFor(() => {
      expect(screen.getAllByRole('listbox')).toHaveLength(2)
    })

    // Collapse the first group by clicking its chevron button.
    const expanders = screen.getAllByRole('button', { name: t('group.collapseGroup') })
    expect(expanders.length).toBeGreaterThan(0)
    if (expanders[0]) await user.click(expanders[0])

    // After collapse: only the second listbox remains, and the now-
    // collapsed group surfaces a "show" button (aria-label flips to
    // `group.expandGroup`).
    await waitFor(() => {
      expect(screen.getAllByRole('listbox')).toHaveLength(1)
    })
    expect(screen.getAllByRole('button', { name: t('group.expandGroup') }).length).toBe(1)
  })

  it('resets group collapse state when the query changes', async () => {
    const user = userEvent.setup()
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'search_blocks') {
        return {
          items: [
            makeSearchRow({
              id: 'B1',
              page_id: 'PAGE_A',
              snippet: `${OPEN}x${CLOSE}`,
            }),
            makeSearchRow({
              id: 'B2',
              page_id: 'PAGE_B',
              snippet: `${OPEN}x${CLOSE}`,
            }),
          ],
          next_cursor: null,
          has_more: false,
          total_count: null,
        }
      }
      if (cmd === 'batch_resolve') {
        return [
          { id: 'PAGE_A', title: 'A', block_type: 'page', deleted: false },
          { id: 'PAGE_B', title: 'B', block_type: 'page', deleted: false },
        ]
      }
      return emptyPage
    })

    render(<SearchPanel />)
    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    typeAndSubmit(input, 'x')

    await waitFor(() => {
      expect(screen.getAllByRole('listbox')).toHaveLength(2)
    })

    const expanders = screen.getAllByRole('button', { name: t('group.collapseGroup') })
    if (expanders[0]) await user.click(expanders[0])
    await waitFor(() => {
      expect(screen.getAllByRole('listbox')).toHaveLength(1)
    })

    // Re-issue the search with a new query — expand state must reset.
    typeAndSubmit(input, 'y')
    await waitFor(() => {
      // Both groups should be expanded again (defaultExpanded=true
      // gates on `expandedGroups[id] ?? true`).
      expect(screen.getAllByRole('listbox')).toHaveLength(2)
    })
  })

  it('names a page found by its name once, on the row Enter takes', async () => {
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'search_blocks') {
        return {
          items: [
            makeSearchRow({
              id: 'PAGE_A',
              block_type: 'page',
              content: 'Project Alpha',
              page_id: null,
              snippet: 'Project \u{E000}Alpha\u{E001}',
            }),
          ],
          next_cursor: null,
          has_more: false,
          total_count: null,
        }
      }
      return emptyPage
    })

    render(<SearchPanel />)
    typeAndSubmit(screen.getByPlaceholderText(t('search.searchPlaceholder')), 'alpha')

    const row = await screen.findByRole('option')
    expect(row).toHaveTextContent('Project Alpha')
    expect(row).toHaveAttribute('aria-selected', 'true')
    const region = screen.getByTestId('search-result-region')
    expect(region.textContent?.split('Project Alpha')).toHaveLength(2)
    expect(within(region).queryByRole('button')).toBeNull()
  })

  it('outer region carries role=region and the localised aria-label', async () => {
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'search_blocks') {
        return {
          items: [
            makeSearchRow({
              id: 'B1',
              page_id: 'PAGE_A',
              snippet: `${OPEN}x${CLOSE}`,
            }),
          ],
          next_cursor: null,
          has_more: false,
          total_count: null,
        }
      }
      if (cmd === 'batch_resolve') {
        return [{ id: 'PAGE_A', title: 'A', block_type: 'page', deleted: false }]
      }
      return emptyPage
    })

    render(<SearchPanel />)
    typeAndSubmit(screen.getByPlaceholderText(t('search.searchPlaceholder')), 'x')

    await waitFor(() => {
      expect(
        screen.getByRole('region', { name: t('search.resultsRegionLabel') }),
      ).toBeInTheDocument()
    })
  })

  it('listbox carries aria-activedescendant pointing at the focused row', async () => {
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'search_blocks') {
        return {
          items: [
            makeSearchRow({ id: 'B1', page_id: 'PAGE_A', snippet: `${OPEN}x${CLOSE}` }),
            makeSearchRow({ id: 'B2', page_id: 'PAGE_A', snippet: `${OPEN}x${CLOSE}` }),
          ],
          next_cursor: null,
          has_more: false,
          total_count: null,
        }
      }
      if (cmd === 'batch_resolve') {
        return [{ id: 'PAGE_A', title: 'A', block_type: 'page', deleted: false }]
      }
      return emptyPage
    })

    render(<SearchPanel />)
    typeAndSubmit(screen.getByPlaceholderText(t('search.searchPlaceholder')), 'x')

    await waitFor(() => {
      const lb = screen.getByRole('listbox')
      expect(lb).toHaveAttribute('aria-activedescendant', 'search-result-B1')
    })
  })

  it('axe: page-grouped result tree has no a11y violations', async () => {
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'search_blocks') {
        return {
          items: [
            makeSearchRow({
              id: 'B1',
              page_id: 'PAGE_A',
              snippet: `first ${OPEN}alpha${CLOSE}`,
            }),
            makeSearchRow({
              id: 'B2',
              page_id: 'PAGE_B',
              snippet: `second ${OPEN}alpha${CLOSE}`,
            }),
          ],
          next_cursor: null,
          has_more: false,
          total_count: null,
        }
      }
      if (cmd === 'batch_resolve') {
        return [
          { id: 'PAGE_A', title: 'Project Alpha', block_type: 'page', deleted: false },
          { id: 'PAGE_B', title: 'Diary', block_type: 'page', deleted: false },
        ]
      }
      return emptyPage
    })

    const { container } = render(<SearchPanel />)
    typeAndSubmit(screen.getByPlaceholderText(t('search.searchPlaceholder')), 'alpha')

    await waitFor(() => {
      expect(screen.getAllByRole('listbox')).toHaveLength(2)
    })

    // Let any deferred effects (breadcrumb resolution) settle.
    await act(async () => {
      await Promise.resolve()
    })

    const region = screen.getByRole('region', { name: t('search.resultsRegionLabel') })
    expect(within(region).getAllByRole('listbox')).toHaveLength(2)

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  // `resetKey={debouncedQuery}` wires the query-change signal into
  // `useListKeyboardNavigation`: a plain `itemCount` change (Load-More
  // append) must CLAMP the existing focus rather than snap it back to row 0,
  // while a NEW query resets focus to the first row.
  it('keeps result focus across Load-More and resets it on a new query', async () => {
    const user = userEvent.setup()
    mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === 'search_blocks') {
        const cursor = (args as { cursor?: string | null } | undefined)?.cursor ?? null
        if (cursor == null) {
          return {
            items: [
              makeSearchRow({ id: 'B1', page_id: 'PAGE_A', snippet: `${OPEN}x${CLOSE}` }),
              makeSearchRow({ id: 'B2', page_id: 'PAGE_A', snippet: `${OPEN}x${CLOSE}` }),
            ],
            next_cursor: 'C1',
            has_more: true,
            total_count: null,
          }
        }
        return {
          items: [
            makeSearchRow({ id: 'B3', page_id: 'PAGE_A', snippet: `${OPEN}x${CLOSE}` }),
            makeSearchRow({ id: 'B4', page_id: 'PAGE_A', snippet: `${OPEN}x${CLOSE}` }),
          ],
          next_cursor: null,
          has_more: false,
          total_count: null,
        }
      }
      if (cmd === 'batch_resolve') {
        return [{ id: 'PAGE_A', title: 'A', block_type: 'page', deleted: false }]
      }
      return emptyPage
    })

    render(<SearchPanel />)
    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    typeAndSubmit(input, 'x')

    // Initial focus parks on the first row.
    const listbox = await screen.findByRole('listbox')
    await waitFor(() => {
      expect(listbox).toHaveAttribute('aria-activedescendant', 'search-result-B1')
    })

    // Move focus down to the 2nd row (index 1).
    fireEvent.keyDown(listbox, { key: 'ArrowDown' })
    await waitFor(() => {
      expect(listbox).toHaveAttribute('aria-activedescendant', 'search-result-B2')
    })

    // Load-More appends B3/B4 (itemCount 2 → 4, query unchanged). Focus must
    // be RETAINED on B2, not reset to B1 (the pre-`resetKey` regression).
    await user.click(await screen.findByRole('button', { name: /Load more/i }))
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /Load more/i })).not.toBeInTheDocument()
    })
    expect(screen.getByRole('listbox')).toHaveAttribute('aria-activedescendant', 'search-result-B2')

    // A NEW query resets focus to the first row.
    typeAndSubmit(input, 'y')
    await waitFor(() => {
      expect(screen.getByRole('listbox')).toHaveAttribute(
        'aria-activedescendant',
        'search-result-B1',
      )
    })
  })
})
