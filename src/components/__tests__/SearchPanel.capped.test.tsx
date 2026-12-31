/**
 * Tests for SearchPanel — the capped (5000) result notice.
 *
 * The cap arithmetic itself is unit-tested in
 * `src/components/SearchPanel/__tests__/useSearchResults.capped.test.ts`
 * (it moved into `useSearchResults` with the TanStack migration).
 * This file covers ONLY the notice rendering: `capped` flows from
 * `useSearchResults` → SearchPanel, which renders
 * `{capped && (<div data-testid="search-capped-notice">…)}`.
 *
 * We mock `useSearchResults` so the hook returns a controlled value, and
 * assert the notice's presence/absence + its localised copy.
 */

import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { mockReactVirtual } from '@/__tests__/mocks/react-virtual'
import { groupResultsByPage } from '@/components/search/SearchResultGroups'
import { SearchPanel } from '@/components/SearchPanel'
import type { SearchBlockRow } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { useNavigationStore } from '@/stores/navigation'
import { useSearchHistoryStore } from '@/stores/search-history'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'

// Mirror the main SearchPanel.test.tsx virtualizer mock so
// jsdom's zero-height scroll container doesn't collapse the virtual window.
vi.mock('@tanstack/react-virtual', () => mockReactVirtual())

// Mock resolvePageByAlias separately so alias-resolution calls don't
// consume values from the FIFO invoke mock queue.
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

// Controlled `useSearchResults` so we drive `capped` directly: this test mocks
// the results hook the panel consumes (driving `capped` + `results`); the cap
// arithmetic itself is pinned by
// `useSearchResults.capped.test.ts`. `cappedValue` / `mockedItems` are mutated
// per-test before each render.
let cappedValue = false
let mockedItems: SearchBlockRow[] = []
vi.mock('@/components/SearchPanel/useSearchResults', () => ({
  useSearchResults: () => ({
    results: mockedItems,
    searchLoading: false,
    hasMore: false,
    loadMore: vi.fn(),
    reload: vi.fn(),
    error: null,
    capped: cappedValue,
    setItems: vi.fn(),
    regexError: null,
    groups: groupResultsByPage(mockedItems, new Map(), 'Tags'),
    visibleRows: [],
    focusedIndex: -1,
    handleListKeyDown: vi.fn(),
    expandedGroups: {},
    handleToggleGroup: vi.fn(),
    handleResultClick: vi.fn(),
    loadingResultId: null,
    recentPages: [],
    handleRecentClick: vi.fn(),
  }),
}))

const makeSearchResult = (): SearchBlockRow => ({
  id: 'BLOCK1',
  block_type: 'content',
  content: 'capped content',
  parent_id: null,
  // page_id: null so no `batchResolve` IPC fires for breadcrumb resolution.
  page_id: null,
  position: 1,
  deleted_at: null,
  todo_state: null,
  priority: null,
  due_date: null,
  scheduled_date: null,
})

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  cappedValue = false
  mockedItems = []
  mockResolvePageByAlias.mockResolvedValue(null)
  useNavigationStore.setState({
    currentView: 'search',
    selectedBlockId: null,
  })
  useTabsStore.setState({
    tabs: [{ id: '0', pageStack: [], label: '' }],
    activeTabIndex: 0,
  })
  useSearchHistoryStore.setState({ bySpace: {}, historyEnabled: true })
  // Phase 2 — SearchPanel gates on `useSpaceStore.isReady`; seed it so
  // the render gets past the loading skeleton.
  useSpaceStore.setState({
    currentSpaceId: 'SPACE_TEST',
    availableSpaces: [
      { id: 'SPACE_TEST', name: 'Test', accent_color: null },
      { id: 'SPACE_OTHER', name: 'Other', accent_color: null },
    ],
    isReady: true,
  })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('SearchPanel — capped notice', () => {
  it('renders the capped notice when useSearchResults reports capped: true', () => {
    cappedValue = true
    mockedItems = [makeSearchResult()]

    render(<SearchPanel />)

    const notice = screen.getByTestId('search-capped-notice')
    expect(notice).toBeInTheDocument()
    expect(notice).toHaveTextContent(t('search.cappedNotice'))
    // The rest is not listed, so neither number is the whole.
    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    fireEvent.change(input, { target: { value: 'capped' } })
    fireEvent.submit(input)
    const first = t('search.firstMatches', { count: 1 })
    expect(screen.getByTestId('search-result-count-summary')).toHaveTextContent(first)
    expect(screen.getByTestId('search-results-status')).toHaveTextContent(first)
  })

  it('does not render the capped notice when capped: false', () => {
    cappedValue = false
    mockedItems = [makeSearchResult()]

    render(<SearchPanel />)

    expect(screen.queryByTestId('search-capped-notice')).toBeNull()
  })

  it('has no a11y violations in the capped state', async () => {
    cappedValue = true
    mockedItems = [makeSearchResult()]

    let container!: HTMLElement
    await act(async () => {
      ;({ container } = render(<SearchPanel />))
    })

    expect(screen.getByTestId('search-capped-notice')).toBeInTheDocument()
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })
})
