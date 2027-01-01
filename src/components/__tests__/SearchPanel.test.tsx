/**
 * Tests for SearchPanel component.
 *
 * Validates:
 *  - Search input rendering
 *  - Form submit search
 *  - Button click search
 *  - Empty results state
 *  - Loading state
 *  - Debounced search on input change
 *  - Pagination (Load more)
 *  - Clearing results when input cleared
 *  - Search button disabled when empty
 *  - a11y compliance
 */

import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { emptyPage, makeBlockRow } from '@/__tests__/fixtures'
import {
  type CommandReturns,
  type TypedInvokeHandlers,
  deferred,
  mockInvokeCommands,
} from '@/__tests__/helpers/invoke'
import { mockReactVirtual } from '@/__tests__/mocks/react-virtual'
import { SearchPanel } from '@/components/SearchPanel'
import { TEXT_QUIET_MS } from '@/components/SearchPanel/useSearchResults'
import { useTrashFilter } from '@/hooks/useTrashFilter'
import { recordBlockPropertyChange } from '@/lib/block-property-events'
import {
  DEBOUNCE_MS as STRUCTURE_DEBOUNCE_MS,
  recordGraphStructureChange,
} from '@/lib/graph-structure-events'
import { t } from '@/lib/i18n'
import { OPEN_NEW_PAGE_DIALOG_EVENT } from '@/lib/overlay-events'
import { consumePrefetchedPageSubtree } from '@/lib/prefetch-page-subtree'
import { queryClient } from '@/lib/query-client'
import { useNavigationStore } from '@/stores/navigation'
import { type PageRef, useRecentPagesStore } from '@/stores/recent-pages'
import { useResolveStore } from '@/stores/resolve'
import { useSearchHistoryStore } from '@/stores/search-history'
import { useSpaceStore } from '@/stores/space'
import { selectPageStack, useTabsStore } from '@/stores/tabs'
import { useCommandPaletteStore } from '@/stores/useCommandPaletteStore'
import { useInPageFindStore } from '@/stores/useInPageFindStore'

// The per-group result listbox is now virtualized
// (`@tanstack/react-virtual`). jsdom gives the scroll container zero
// height, which would collapse the virtual window to zero rows; mirror the
// AgendaResults / HistoryView test mock so the virtualizer yields every row
// and the existing `getAllByRole('option')` / keyboard-roving assertions
// (which capture `options` once and index into them) still see every row.
vi.mock('@tanstack/react-virtual', () => mockReactVirtual())

// Mock resolvePageByAlias separately so alias-resolution calls
// don't consume values from the FIFO invoke mock queue.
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

type SearchPage = CommandReturns['search_blocks']
type SearchRow = SearchPage['items'][number]

/**
 * A complete {@link SearchRow}.
 *
 * The four TODO/date columns below are NOT optional on
 * `SearchBlockRow`; this factory omitted all four, so every row the panel
 * rendered in a test was missing fields the backend always sends.
 */
const makeSearchResult = (overrides: Partial<SearchRow> = {}): SearchRow => ({
  id: 'BLOCK1',
  block_type: 'content',
  content: 'test content',
  parent_id: null,
  page_id: null,
  position: 1,
  deleted_at: null,
  todo_state: null,
  priority: null,
  due_date: null,
  scheduled_date: null,
  ...overrides,
})

/** The `search_blocks` envelope for a set of rows. */
function searchPage(items: SearchRow[], rest: Partial<SearchPage> = {}): SearchPage {
  return { items, next_cursor: null, has_more: false, total_count: null, ...rest }
}

/** Command-keyed `invoke`, with the search itself resolving empty by default. */
function stubInvoke(handlers: Readonly<TypedInvokeHandlers> = {}) {
  mockedInvoke.mockImplementation(
    // Opening a page stamps it for the Pages view's "Last opened" sort.
    mockInvokeCommands({
      search_blocks: () => emptyPage,
      record_page_open: () => null,
      ...handlers,
    }),
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  stubInvoke()
  localStorage.clear()
  // useSearchResults now reads through the module-level TanStack
  // singleton (`useInfiniteQuery`). Clear it between tests so a prior test's
  // cached search pages can't bleed into the next render (mirrors the
  // DonePanel migration's test isolation).
  queryClient.clear()
  // Re-establish default after clearAllMocks resets it
  mockResolvePageByAlias.mockResolvedValue(null)
  useNavigationStore.setState({
    currentView: 'search',
    selectedBlockId: null,
  })
  useTabsStore.setState({
    tabs: [{ id: '0', pageStack: [], label: '' }],
    activeTabIndex: 0,
  })
  // The search-history store is a module singleton; its in-memory state
  // leaks across tests (localStorage.clear() only drops the persisted
  // copy). Reset it so a prior test's searches don't render the history
  // dropdown over an auto-focused empty input.
  useSearchHistoryStore.setState({ bySpace: {}, historyEnabled: true })
  useResolveStore.setState({ cache: new Map(), version: 0, _preloaded: false })
  // Recent-pages is now the single zustand store source of truth
  // (was `lib/recent-pages` raw localStorage). Reset its in-memory state so
  // a prior test's slices don't leak; `rawKeysMerged: true` skips the
  // raw-key migration during the per-test renders.
  useRecentPagesStore.setState({
    recentPages: [],
    recentPagesBySpace: {},
    rawKeysMerged: true,
  })
  // SearchPanel now gates on `useSpaceStore.isReady`
  // and passes `currentSpaceId` to `searchBlocks`. Seed the store so
  // tests exercise the real code path (not the loading skeleton).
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

/**
 * Helper: set query via fireEvent.change and immediately submit the form.
 * This avoids userEvent timing issues with the debounce timer.
 */
function typeAndSubmit(input: HTMLElement, value: string) {
  fireEvent.change(input, { target: { value } })
  const form = input.closest('form')
  if (form) fireEvent.submit(form)
}

/**
 * Seed the recent-pages store's `SPACE_TEST` slice (the active
 * space in this suite). Replaces the former raw `recent_pages:SPACE_TEST`
 * localStorage seeding now that the store is the single source of truth.
 */
function seedRecentPages(entries: PageRef[]): void {
  useRecentPagesStore.setState((s) => ({
    recentPages: entries,
    recentPagesBySpace: { ...s.recentPagesBySpace, SPACE_TEST: entries },
  }))
}

/** #1149 — read the `SPACE_TEST` slice back as `{ id }`-keyed entries. */
function readRecentPages(): Array<{ id: string; title: string }> {
  const slice = useRecentPagesStore.getState().recentPagesBySpace['SPACE_TEST'] ?? []
  return slice.map((p) => ({ id: p.pageId, title: p.title }))
}

/**
 * Custom text matcher for content broken up by child elements (e.g., <mark> highlights).
 * RTL's getByText only checks direct text node children; this checks full textContent.
 * Returns the innermost element whose textContent equals the given text.
 */
function textContent(text: string) {
  return (_content: string, element: Element | null) => {
    if (!element) return false
    const hasMatch = element.textContent === text
    // Only match the innermost element — exclude parents whose children also match.
    const childAlsoMatches = Array.from(element.children).some(
      (child) => child.textContent === text,
    )
    return hasMatch && !childAlsoMatches
  }
}

/** Block ids of the rendered result rows, sorted. */
function resultIds(): string[] {
  return screen
    .queryAllByTestId(/^search-result-row-/)
    .map((row) => row.getAttribute('data-testid')?.replace('search-result-row-', '') ?? '')
    .toSorted()
}

describe('SearchPanel', () => {
  it('renders search input', () => {
    render(<SearchPanel />)
    expect(screen.getByPlaceholderText(t('search.searchPlaceholder'))).toBeInTheDocument()
  })

  // Placeholder must mention the 3-character minimum so users see
  // the requirement before they type, not only after.
  it('placeholder does not promise a hard character minimum', () => {
    render(<SearchPanel />)
    const input = screen.getByLabelText(t('search.searchLabel')) as HTMLInputElement
    expect(input.placeholder).toBe(t('search.searchPlaceholder'))
    // Search fires at 1 char, so the placeholder must not advertise a gate.
    expect(input.placeholder).not.toMatch(/3\+/)
  })

  // The filter syntax is explained at the field for good, not by a toast on the first visit.
  it('describes the input with the filter-syntax hint, kept while typing, with no toast', () => {
    stubInvoke({ list_all_tags_in_space: () => [] })
    render(<SearchPanel />)
    const input = screen.getByLabelText(t('search.searchLabel'))
    const hint = `${t('search.filterSyntaxIntro')} ${t('search.filterHelpKey')}`
    expect(input).toHaveAccessibleDescription(hint)

    fireEvent.change(input, { target: { value: 'tag:#work' } })

    expect(input).toHaveAccessibleDescription(hint)
    expect(vi.mocked(toast)).not.toHaveBeenCalled()
  })

  it('shows no results before first search', () => {
    render(<SearchPanel />)
    expect(screen.queryByText(/^No matches for/)).not.toBeInTheDocument()
    expect(screen.queryByText('Searching...')).not.toBeInTheDocument()
  })

  // A block written just before the search can miss the index; Enter again retries.
  it('a second Enter on the same query searches again and shows what appeared since', async () => {
    let indexed: SearchRow[] = []
    stubInvoke({ search_blocks: () => searchPage(indexed) })
    render(<SearchPanel />)
    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    const searchCalls = () => mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'search_blocks')

    typeAndSubmit(input, 'test')
    await waitFor(() => expect(searchCalls()).toHaveLength(1))
    expect(await screen.findByText(/^No matches for/)).toBeInTheDocument()

    indexed = [makeSearchResult()]
    const form = input.closest('form')
    if (!form) throw new Error('no search form')
    fireEvent.submit(form)

    await waitFor(() => expect(searchCalls()).toHaveLength(2))
    expect(await screen.findByText(textContent('test content'))).toBeInTheDocument()
  })

  it('searches via form submit', async () => {
    stubInvoke({
      search_blocks: () => searchPage([makeSearchResult()]),
    })

    render(<SearchPanel />)

    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    typeAndSubmit(input, 'test')

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('search_blocks', {
        query: 'test',
        cursor: null,
        limit: 50,
        filter: {
          parentId: null,
          tagIds: [],
          scope: { kind: 'spaces', space_ids: ['SPACE_TEST'] },
          includePageGlobs: [],
          excludePageGlobs: [],
          caseSensitive: false,
          wholeWord: false,
          isRegex: false,
          blockTypeFilter: null,
          stateFilter: [],
          priorityFilter: [],
          dueFilter: null,
          scheduledFilter: null,
          propertyFilters: [],
          excludedPropertyFilters: [],
          excludedStateFilter: [],
          excludedPriorityFilter: [],
          tagsMatchInlineAndInherited: false,
          weekStartsOnSunday: false,
        },
      })
    })

    await waitFor(() => {
      expect(screen.getByText(textContent('test content'))).toBeInTheDocument()
    })
  })

  it('keeps the query and its results when the panel remounts, as opening a result and going back does', async () => {
    stubInvoke({
      search_blocks: () => searchPage([makeSearchResult()]),
    })

    const { unmount } = render(<SearchPanel />)
    typeAndSubmit(screen.getByPlaceholderText(t('search.searchPlaceholder')), 'test')
    await screen.findByText(textContent('test content'))
    unmount()

    render(<SearchPanel />)

    expect(screen.getByPlaceholderText(t('search.searchPlaceholder'))).toHaveValue('test')
    expect(await screen.findByText(textContent('test content'))).toBeInTheDocument()
  })

  it('searches via button click', async () => {
    const user = userEvent.setup()

    stubInvoke({
      search_blocks: () => searchPage([makeSearchResult({ id: 'B2', content: 'button result' })]),
    })

    render(<SearchPanel />)

    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    fireEvent.change(input, { target: { value: 'query' } })

    const searchBtn = screen.getByRole('button', { name: t('search.searchButton') })
    await user.click(searchBtn)

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('search_blocks', {
        query: 'query',
        cursor: null,
        limit: 50,
        filter: {
          parentId: null,
          tagIds: [],
          scope: { kind: 'spaces', space_ids: ['SPACE_TEST'] },
          includePageGlobs: [],
          excludePageGlobs: [],
          caseSensitive: false,
          wholeWord: false,
          isRegex: false,
          blockTypeFilter: null,
          stateFilter: [],
          priorityFilter: [],
          dueFilter: null,
          scheduledFilter: null,
          propertyFilters: [],
          excludedPropertyFilters: [],
          excludedStateFilter: [],
          excludedPriorityFilter: [],
          tagsMatchInlineAndInherited: false,
          weekStartsOnSunday: false,
        },
      })
    })

    await waitFor(() => {
      expect(screen.getByText('button result')).toBeInTheDocument()
    })
  })

  it('names the words that match nothing and offers a page of that name', async () => {
    const asked = vi.fn()
    window.addEventListener(OPEN_NEW_PAGE_DIALOG_EVENT, asked)
    stubInvoke()
    render(<SearchPanel />)

    typeAndSubmit(screen.getByPlaceholderText(t('search.searchPlaceholder')), 'zebra')

    expect(await screen.findByText('No matches for “zebra”.')).toBeInTheDocument()
    expect(screen.queryByTestId('search-no-results-clear-filters')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Create page “zebra”' }))
    window.removeEventListener(OPEN_NEW_PAGE_DIALOG_EVENT, asked)
    expect(asked.mock.calls[0]?.[0].detail).toMatchObject({ title: 'zebra' })
  })

  it('offers to clear the filters where nothing passes them, and no page', async () => {
    stubInvoke()
    render(<SearchPanel />)
    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    typeAndSubmit(input, 'zebra state:DONE')

    fireEvent.click(await screen.findByTestId('search-no-results-clear-filters'))
    expect(input).toHaveValue('zebra')
    expect(await screen.findByTestId('search-no-results-create-page')).toBeInTheDocument()
  })

  it('opening a result remembers the search, without Enter', async () => {
    stubInvoke({
      search_blocks: () => ({
        ...emptyPage,
        items: [makeSearchResult({ id: 'B1', content: 'red roses', page_id: 'P1' })],
      }),
      get_block: () => makeBlockRow({ id: 'P1', block_type: 'page', content: 'Garden' }),
      batch_resolve: () => [],
    })
    render(<SearchPanel />)
    fireEvent.change(screen.getByPlaceholderText(t('search.searchPlaceholder')), {
      target: { value: 'roses' },
    })
    const row = await screen.findByText(textContent('red roses'))
    expect(useSearchHistoryStore.getState().bySpace['SPACE_TEST'] ?? []).toEqual([])

    fireEvent.click(row)
    await waitFor(() =>
      expect(useSearchHistoryStore.getState().bySpace['SPACE_TEST']).toEqual(['roses']),
    )
  })

  it.each([
    ['red roses', 'red roses in June', 'red roses'],
    ['"red roses"', 'red roses in June', 'red roses'],
    ['june red', 'red roses in June', 'red'],
    // As the block spells them.
    ['cancion', 'una red de Canción', 'Canción'],
  ])('hands the words of %s to find with the block opened', async (typed, content, words) => {
    stubInvoke({
      search_blocks: () => ({
        ...emptyPage,
        items: [
          {
            ...makeSearchResult({ id: 'B1', content, page_id: 'P1' }),
            snippet: content.replace('red', '\u{E000}red\u{E001}'),
          },
        ],
      }),
      get_block: () => makeBlockRow({ id: 'P1', block_type: 'page', content: 'Garden' }),
      batch_resolve: () => [],
    })
    render(<SearchPanel />)
    typeAndSubmit(screen.getByPlaceholderText(t('search.searchPlaceholder')), typed)
    fireEvent.click(await screen.findByRole('option'))
    await waitFor(() => expect(useInPageFindStore.getState().query).toBe(words))
  })

  it('looks in the Trash for the words that match nothing', async () => {
    stubInvoke()
    render(<SearchPanel />)
    typeAndSubmit(screen.getByPlaceholderText(t('search.searchPlaceholder')), '"red roses" june')
    fireEvent.click(await screen.findByRole('button', { name: 'Look in the Trash' }))
    expect(useNavigationStore.getState().currentView).toBe('trash')
    const visit = renderHook(() => useTrashFilter())
    expect(visit.result.current).toMatchObject({
      filterText: 'red roses june',
      debouncedFilter: 'red roses june',
    })
    // For one visit: later it would hide what was deleted since.
    visit.unmount()
    expect(renderHook(() => useTrashFilter()).result.current.filterText).toBe('')
  })

  it('does not send there a search whose OR or NOT the Trash cannot read', async () => {
    stubInvoke()
    render(<SearchPanel />)
    typeAndSubmit(screen.getByPlaceholderText(t('search.searchPlaceholder')), 'roses or tulips')
    await screen.findByTestId('search-no-results-create-page')
    expect(screen.queryByRole('button', { name: 'Look in the Trash' })).toBeNull()
  })

  it('shows skeleton loaders while loading', () => {
    // Never resolve to keep loading state
    stubInvoke({ search_blocks: () => new Promise<SearchPage>(() => {}) })

    const { container } = render(<SearchPanel />)

    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    typeAndSubmit(input, 'slow')

    const skeletons = container.querySelectorAll('[data-slot="skeleton"]')
    expect(skeletons.length).toBe(2)
  })

  it('paginates with "Load more"', async () => {
    const user = userEvent.setup()

    const page1 = {
      items: [makeSearchResult({ id: 'B1', content: 'first result' })],
      next_cursor: 'cursor_abc',
      has_more: true,
      total_count: null,
    }
    const page2 = {
      items: [makeSearchResult({ id: 'B2', content: 'second result' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }

    let fetches = 0
    stubInvoke({
      search_blocks: () => {
        fetches += 1
        return fetches === 1 ? page1 : page2
      },
    })

    render(<SearchPanel />)

    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    typeAndSubmit(input, 'result')

    const loadMoreBtn = await screen.findByRole('button', { name: /Load more/i })
    expect(loadMoreBtn).toBeInTheDocument()
    expect(screen.getByTestId('search-results-count')).toHaveTextContent('First 1 match')

    await user.click(loadMoreBtn)

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('search_blocks', {
        query: 'result',
        cursor: 'cursor_abc',
        limit: 50,
        filter: {
          parentId: null,
          tagIds: [],
          scope: { kind: 'spaces', space_ids: ['SPACE_TEST'] },
          includePageGlobs: [],
          excludePageGlobs: [],
          caseSensitive: false,
          wholeWord: false,
          isRegex: false,
          blockTypeFilter: null,
          stateFilter: [],
          priorityFilter: [],
          dueFilter: null,
          scheduledFilter: null,
          propertyFilters: [],
          excludedPropertyFilters: [],
          excludedStateFilter: [],
          excludedPriorityFilter: [],
          tagsMatchInlineAndInherited: false,
          weekStartsOnSunday: false,
        },
      })
    })

    // Both results should be rendered (accumulated)
    await waitFor(() => {
      expect(screen.getByText(textContent('first result'))).toBeInTheDocument()
      expect(screen.getByText(textContent('second result'))).toBeInTheDocument()
    })

    // Load More should disappear after last page
    expect(screen.queryByRole('button', { name: /Load more/i })).not.toBeInTheDocument()
  })

  it('debounces search on input change', async () => {
    vi.useFakeTimers()

    stubInvoke({
      search_blocks: () => searchPage([makeSearchResult()]),
    })

    render(<SearchPanel />)

    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    fireEvent.change(input, { target: { value: 'debounce' } })

    // Not yet called — debounce timer hasn't fired
    expect(mockedInvoke).not.toHaveBeenCalled()

    // Advance past the 300ms debounce and flush promises
    await act(async () => {
      vi.advanceTimersByTime(300)
    })

    expect(mockedInvoke).toHaveBeenCalledWith('search_blocks', {
      query: 'debounce',
      cursor: null,
      limit: 50,
      filter: {
        parentId: null,
        tagIds: [],
        scope: { kind: 'spaces', space_ids: ['SPACE_TEST'] },
        includePageGlobs: [],
        excludePageGlobs: [],
        caseSensitive: false,
        wholeWord: false,
        isRegex: false,
        blockTypeFilter: null,
        stateFilter: [],
        priorityFilter: [],
        dueFilter: null,
        scheduledFilter: null,
        propertyFilters: [],
        excludedPropertyFilters: [],
        excludedStateFilter: [],
        excludedPriorityFilter: [],
        tagsMatchInlineAndInherited: false,
        weekStartsOnSunday: false,
      },
    })
  })

  it('clears results when input cleared', async () => {
    stubInvoke({
      search_blocks: () => searchPage([makeSearchResult()]),
    })

    render(<SearchPanel />)

    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    typeAndSubmit(input, 'test')

    await waitFor(() => {
      expect(screen.getByText(textContent('test content'))).toBeInTheDocument()
    })

    // Clear the input — triggers onChange with empty value, which resets results
    fireEvent.change(input, { target: { value: '' } })

    await waitFor(() => {
      expect(screen.queryByText(textContent('test content'))).not.toBeInTheDocument()
      expect(screen.queryByText(/^No matches for/)).not.toBeInTheDocument()
    })
  })

  // SearchInput clear (✕) button appears when the field has content
  // and clearing it resets the input value (and in turn the results).
  it('shows clear button when typing and resets on click', async () => {
    const user = userEvent.setup()
    stubInvoke({
      search_blocks: () => searchPage([makeSearchResult()]),
    })

    const { container } = render(<SearchPanel />)

    const input = screen.getByPlaceholderText(t('search.searchPlaceholder')) as HTMLInputElement

    // Clear button is absent while the field is empty
    expect(container.querySelector('[data-testid="search-input-clear"]')).toBeNull()

    // Type without submitting: the clear button appears as soon as value is non-empty
    fireEvent.change(input, { target: { value: 'hello' } })
    expect(input.value).toBe('hello')

    const clearButton = container.querySelector(
      '[data-testid="search-input-clear"]',
    ) as HTMLButtonElement | null
    expect(clearButton).not.toBeNull()

    // a11y: the input + clear-button combination has no violations (pre-results state)
    const axeResults = await axe(container)
    expect(axeResults).toHaveNoViolations()

    // Now submit to populate results, then click the clear button
    typeAndSubmit(input, 'test')

    await waitFor(() => {
      expect(screen.getByText(textContent('test content'))).toBeInTheDocument()
    })

    const clearButtonAfterSearch = container.querySelector(
      '[data-testid="search-input-clear"]',
    ) as HTMLButtonElement | null
    expect(clearButtonAfterSearch).not.toBeNull()

    await user.click(clearButtonAfterSearch as HTMLButtonElement)

    // Query + results reset, clear button disappears
    await waitFor(() => {
      expect(input.value).toBe('')
      expect(screen.queryByText(textContent('test content'))).not.toBeInTheDocument()
      expect(container.querySelector('[data-testid="search-input-clear"]')).toBeNull()
    })
  })

  it('has no a11y violations', async () => {
    const { container } = render(<SearchPanel />)

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('disables search button when input is empty', () => {
    render(<SearchPanel />)

    const searchBtn = screen.getByRole('button', { name: t('search.searchButton') })
    expect(searchBtn).toBeDisabled()
  })

  it('opens the search help dialog from the ? button', async () => {
    const user = userEvent.setup()
    render(<SearchPanel />)
    expect(screen.queryByTestId('search-help-dialog')).toBeNull()
    await user.click(screen.getByTestId('search-help-button'))
    expect(await screen.findByTestId('search-help-dialog')).toBeInTheDocument()
    // The help content is reachable (filter-syntax section heading).
    expect(screen.getByText(t('search.help.section.filterSyntax'))).toBeInTheDocument()
  })

  // An IconButton, so a press-and-hold names it on touch.
  it('the ? button shows its name on hover', async () => {
    const user = userEvent.setup()
    render(<SearchPanel />)
    const help = screen.getByTestId('search-help-button')
    expect(help).toHaveAttribute('data-slot', 'icon-button')

    await user.hover(help)

    expect((await screen.findAllByRole('tooltip'))[0]).toHaveTextContent(
      t('search.helpButtonLabel'),
    )
  })

  it('does not search for whitespace-only input', () => {
    render(<SearchPanel />)

    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    fireEvent.change(input, { target: { value: '   ' } })
    const form = input.closest('form')
    if (form) fireEvent.submit(form)

    expect(mockedInvoke).not.toHaveBeenCalled()
  })

  it('does not crash on search error', async () => {
    stubInvoke({ search_blocks: () => Promise.reject(new Error('backend error')) })

    render(<SearchPanel />)

    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    typeAndSubmit(input, 'fail')

    // Wait for the rejected promise to settle — component should not crash
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledOnce()
    })

    // Generic errors now render a visible error state
    // (the raw message reaches `error` so the regex parser can work; no
    // toast clobbering it).
    await waitFor(() => {
      expect(screen.getByTestId('search-error-state')).toBeInTheDocument()
    })

    // No results shown
    expect(screen.queryByText(/^No matches for/)).not.toBeInTheDocument()
  })

  // The generic search-failure card must offer a recovery
  // affordance ("Try again"), mirroring the zero-results "Clear filters".
  it('renders a Try again button in the error card and re-fires the query', async () => {
    const user = userEvent.setup()

    // First search fails, the retry succeeds.
    let attempts = 0
    stubInvoke({
      search_blocks: () => {
        attempts += 1
        if (attempts === 1) return Promise.reject(new Error('backend error'))
        return searchPage([makeSearchResult({ content: 'recovered result' })])
      },
    })

    render(<SearchPanel />)

    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    typeAndSubmit(input, 'flaky')

    const errorState = await screen.findByTestId('search-error-state')
    const retry = within(errorState).getByTestId('search-error-retry')
    expect(retry).toHaveTextContent(t('search.errorRetryButton'))

    await user.click(retry)

    // The retry re-fires the same query and the results now render.
    await waitFor(() => {
      expect(screen.getByText(textContent('recovered result'))).toBeInTheDocument()
    })
    // search_blocks was called twice for 'flaky' (initial + retry).
    const flakyCalls = mockedInvoke.mock.calls.filter(
      ([cmd, args]) =>
        cmd === 'search_blocks' && (args as { query?: string } | undefined)?.query === 'flaky',
    )
    expect(flakyCalls.length).toBeGreaterThanOrEqual(2)
  })

  it('error card with Try again button has no a11y violations', async () => {
    stubInvoke({ search_blocks: () => Promise.reject(new Error('backend error')) })

    const { container } = render(<SearchPanel />)

    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    typeAndSubmit(input, 'fail')

    await screen.findByTestId('search-error-state')

    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })

  it('has a search landmark', () => {
    render(<SearchPanel />)

    expect(screen.getByRole('search')).toBeInTheDocument()
  })

  it('navigates to parent page when clicking a result with parent_id', async () => {
    const user = userEvent.setup()

    // Command-aware mock (mirrors the recent-pages test below) instead
    // of a positional `mockResolvedValueOnce` queue. When the result renders,
    // the breadcrumb effect fires `batch_resolve`; under batch pollution that
    // interleaved invoke could steal a queued `get_block` once-value, leaving
    // the click's `getBlock` to read a leaked default → title 'Untitled'.
    // Routing by command makes the test order-independent and hermetic.
    const searchResults = {
      items: [
        makeSearchResult({
          id: 'CHILD1',
          parent_id: 'PARENT1',
          page_id: 'PARENT1',
          content: 'child content',
          block_type: 'content',
        }),
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    stubInvoke({
      search_blocks: () => searchResults,
      // `get_block` returns a full `BlockRow`.
      get_block: () =>
        makeBlockRow({
          id: 'PARENT1',
          block_type: 'page',
          content: 'Parent Page Title',
          position: 0,
        }),
      batch_resolve: () => [],
    })

    render(<SearchPanel />)

    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    typeAndSubmit(input, 'child')

    await waitFor(() => {
      expect(screen.getByText(textContent('child content'))).toBeInTheDocument()
    })

    await user.click(screen.getByText(textContent('child content')))

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('get_block', { blockId: 'PARENT1' })
    })

    const navState = useNavigationStore.getState()
    expect(navState.currentView).toBe('page-editor')
    expect(selectPageStack(useTabsStore.getState())[0]?.pageId).toBe('PARENT1')
    expect(selectPageStack(useTabsStore.getState())[0]?.title).toBe('Parent Page Title')
    expect(navState.selectedBlockId).toBe('CHILD1')
  })

  it('navigates without waiting on get_block when the parent title is cached', async () => {
    const user = userEvent.setup()
    stubInvoke({
      search_blocks: () =>
        searchPage([
          makeSearchResult({
            id: 'CHILD1',
            parent_id: 'PARENT1',
            page_id: 'PARENT1',
            content: 'child content',
            block_type: 'content',
          }),
        ]),
      get_block: () => deferred<CommandReturns['get_block']>().promise,
      batch_resolve: () => [],
    })
    useResolveStore.getState().set('PARENT1', 'Cached Parent', false)

    render(<SearchPanel />)
    typeAndSubmit(screen.getByPlaceholderText(t('search.searchPlaceholder')), 'child')
    await user.click(await screen.findByText(textContent('child content')))

    const navState = useNavigationStore.getState()
    expect(navState.currentView).toBe('page-editor')
    expect(selectPageStack(useTabsStore.getState())[0]).toMatchObject({
      pageId: 'PARENT1',
      title: 'Cached Parent',
    })
    expect(navState.selectedBlockId).toBe('CHILD1')
    expect(readRecentPages()).toEqual([{ id: 'PARENT1', title: 'Cached Parent' }])
    expect(mockedInvoke).not.toHaveBeenCalledWith('get_block', expect.anything())
  })

  // An indented result's `parent_id` is a block; only `page_id` names its page.
  it.each([
    ['looked up', false],
    ['cached', true],
  ])('opens the page of an indented result, its title %s', async (_case, cached) => {
    const user = userEvent.setup()
    stubInvoke({
      search_blocks: () =>
        searchPage([
          makeSearchResult({
            id: 'CHILD1',
            parent_id: 'PARENT_BLOCK',
            page_id: 'PAGE1',
            content: 'nested content',
          }),
        ]),
      get_block: (args) =>
        args['blockId'] === 'PAGE1'
          ? makeBlockRow({ id: 'PAGE1', block_type: 'page', content: 'Owning Page' })
          : Promise.reject(new Error(`unexpected get_block ${String(args['blockId'])}`)),
      batch_resolve: () => [],
    })
    if (cached) useResolveStore.getState().set('PAGE1', 'Owning Page', false)

    render(<SearchPanel />)
    typeAndSubmit(screen.getByPlaceholderText(t('search.searchPlaceholder')), 'nested')
    await user.click(await screen.findByText(textContent('nested content')))

    await waitFor(() => {
      expect(selectPageStack(useTabsStore.getState())).toEqual([
        { pageId: 'PAGE1', title: 'Owning Page' },
      ])
    })
    expect(useNavigationStore.getState().selectedBlockId).toBe('CHILD1')
    expect(readRecentPages()).toEqual([{ id: 'PAGE1', title: 'Owning Page' }])
  })

  it('does not open the parent block of a result on no page', async () => {
    const user = userEvent.setup()
    stubInvoke({
      search_blocks: () =>
        searchPage([
          makeSearchResult({ id: 'ORPHAN1', parent_id: 'PARENT_BLOCK', content: 'orphan block' }),
        ]),
    })

    render(<SearchPanel />)
    typeAndSubmit(screen.getByPlaceholderText(t('search.searchPlaceholder')), 'orphan')
    await user.click(await screen.findByText(textContent('orphan block')))

    expect(toast.error).toHaveBeenCalledWith(t('search.noParentPage'))
    expect(selectPageStack(useTabsStore.getState())).toHaveLength(0)
  })

  it('navigates directly when clicking a page-type result', async () => {
    const user = userEvent.setup()

    // search_blocks returns a page block
    stubInvoke({
      search_blocks: () =>
        searchPage([
          makeSearchResult({
            id: 'PAGE1',
            parent_id: null,
            content: 'My Page',
            block_type: 'page',
          }),
        ]),
    })

    render(<SearchPanel />)

    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    typeAndSubmit(input, 'page')

    // a page-type hit now appears twice in the
    // grouped layout: once as the page-link group header (clickable)
    // and once as the `role="option"` row body. Click the row itself
    // (the option, which is now a click-handling `<li>`) so we
    // exercise `handleResultClick`; the header path is exercised by
    // the breadcrumb test.
    const option = await screen.findByRole('option')
    await user.click(option)

    await waitFor(() => {
      const navState = useNavigationStore.getState()
      expect(navState.currentView).toBe('page-editor')
      expect(selectPageStack(useTabsStore.getState())[0]?.pageId).toBe('PAGE1')
      expect(selectPageStack(useTabsStore.getState())[0]?.title).toBe('My Page')
      expect(navState.selectedBlockId).toBeNull()
    })
  })

  it('does not navigate when clicking a root block with no parent', async () => {
    const user = userEvent.setup()

    // search_blocks returns a root block with no parent_id
    stubInvoke({
      search_blocks: () =>
        searchPage([
          makeSearchResult({
            id: 'ROOT1',
            parent_id: null,
            content: 'root block',
            block_type: 'content',
          }),
        ]),
    })

    render(<SearchPanel />)

    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    typeAndSubmit(input, 'root')

    await waitFor(() => {
      expect(screen.getByText(textContent('root block'))).toBeInTheDocument()
    })

    await user.click(screen.getByText(textContent('root block')))

    // Navigation should not have changed
    const navState = useNavigationStore.getState()
    expect(navState.currentView).toBe('search')
    expect(selectPageStack(useTabsStore.getState())).toHaveLength(0)
  })

  it('shows toast when parent lookup fails on result click', async () => {
    const user = userEvent.setup()

    // Command-aware mock: `get_block` always rejects so the breadcrumb
    // `batch_resolve` (which fires when results render) can't steal a queued
    // rejection and leave the click's lookup resolving silently → no toast.
    const searchResults = {
      items: [
        makeSearchResult({
          id: 'CHILD1',
          parent_id: 'PARENT1',
          page_id: 'PARENT1',
          content: 'child block',
          block_type: 'content',
        }),
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    stubInvoke({
      search_blocks: () => searchResults,
      get_block: () => Promise.reject(new Error('fail')),
      batch_resolve: () => [],
    })

    render(<SearchPanel />)

    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    typeAndSubmit(input, 'child')

    await waitFor(() => {
      expect(screen.getByText(textContent('child block'))).toBeInTheDocument()
    })

    await user.click(screen.getByText(textContent('child block')))

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(t('search.loadResultsFailed'))
    })
  })

  // `navGenerationRef` guard. Clicking result B while result A's
  // `getBlock(parent_id)` is still in flight must let B win: when A's
  // (older) lookup finally resolves it is superseded and must NOT navigate
  // nor clobber the spinner. Determinism comes from controlled deferreds —
  // A's `get_block` is resolved *after* B's and only after B has already
  // navigated, so there's no timing race.
  it('a stale result click does not supersede a newer one (navGenerationRef guard)', async () => {
    const user = userEvent.setup()

    // Two results in two distinct pages so both rows render and each owns a
    // separate parent lookup.
    const searchResults = searchPage([
      makeSearchResult({
        id: 'CHILD_A',
        parent_id: 'PARENT_A',
        page_id: 'PARENT_A',
        content: 'content A',
        block_type: 'content',
      }),
      makeSearchResult({
        id: 'CHILD_B',
        parent_id: 'PARENT_B',
        page_id: 'PARENT_B',
        content: 'content B',
        block_type: 'content',
      }),
    ])

    // Controlled deferreds for the two parent lookups, keyed by blockId.
    type Block = CommandReturns['get_block']
    let resolveA!: (v: Block) => void
    let resolveB!: (v: Block) => void
    const pendingA = new Promise<Block>((res) => {
      resolveA = res
    })
    const pendingB = new Promise<Block>((res) => {
      resolveB = res
    })
    const parentA = makeBlockRow({
      id: 'PARENT_A',
      block_type: 'page',
      content: 'Parent A Title',
      position: 0,
    })
    const parentB = makeBlockRow({
      id: 'PARENT_B',
      block_type: 'page',
      content: 'Parent B Title',
      position: 0,
    })
    stubInvoke({
      search_blocks: () => searchResults,
      batch_resolve: () => [],
      get_block: (args) => (args['blockId'] === 'PARENT_A' ? pendingA : pendingB),
    })

    // Count navigations by wrapping the store action the hook reads at render.
    const realNavigate = useTabsStore.getState().navigateToPage
    const navigateSpy = vi.fn(realNavigate)
    useTabsStore.setState({ navigateToPage: navigateSpy })

    render(<SearchPanel />)

    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    typeAndSubmit(input, 'content')

    await waitFor(() => {
      expect(screen.getByText(textContent('content A'))).toBeInTheDocument()
      expect(screen.getByText(textContent('content B'))).toBeInTheDocument()
    })

    // Click A (gen 1) then B (gen 2). Both parent lookups are now in flight.
    await user.click(screen.getByText(textContent('content A')))
    await user.click(screen.getByText(textContent('content B')))

    // Resolve B (the newer click) first — it owns the latest generation.
    await act(async () => {
      resolveB(parentB)
      await pendingB
    })

    await waitFor(() => {
      expect(selectPageStack(useTabsStore.getState())[0]?.pageId).toBe('PARENT_B')
    })

    // Now resolve A (the stale click) — its generation is superseded, so it
    // must NOT navigate (page stack stays on B) nor re-trigger navigation.
    await act(async () => {
      resolveA(parentA)
      await pendingA
    })

    // Give any (incorrect) follow-up navigation a chance to land.
    await Promise.resolve()

    // Exactly one navigation occurred, and it landed on B's parent.
    expect(navigateSpy).toHaveBeenCalledTimes(1)
    expect(navigateSpy).toHaveBeenCalledWith('PARENT_B', 'Parent B Title', 'CHILD_B')
    expect(selectPageStack(useTabsStore.getState())[0]?.pageId).toBe('PARENT_B')
  })

  // =========================================================================
  // #58: Edge-case tests for SearchPanel
  // =========================================================================

  it('does not invoke search for explicitly empty query on submit', async () => {
    render(<SearchPanel />)

    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    typeAndSubmit(input, '')

    expect(mockedInvoke).not.toHaveBeenCalled()
    // Should not show "No results found." since no search was performed
    expect(screen.queryByText(/^No matches for/)).not.toBeInTheDocument()
  })

  it('handles very long search query (>500 chars)', async () => {
    const longQuery = 'a'.repeat(501)
    stubInvoke()

    render(<SearchPanel />)

    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    typeAndSubmit(input, longQuery)

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('search_blocks', {
        query: longQuery,
        cursor: null,
        limit: 50,
        filter: {
          parentId: null,
          tagIds: [],
          scope: { kind: 'spaces', space_ids: ['SPACE_TEST'] },
          includePageGlobs: [],
          excludePageGlobs: [],
          caseSensitive: false,
          wholeWord: false,
          isRegex: false,
          blockTypeFilter: null,
          stateFilter: [],
          priorityFilter: [],
          dueFilter: null,
          scheduledFilter: null,
          propertyFilters: [],
          excludedPropertyFilters: [],
          excludedStateFilter: [],
          excludedPriorityFilter: [],
          tagsMatchInlineAndInherited: false,
          weekStartsOnSunday: false,
        },
      })
    })

    await waitFor(() => {
      expect(screen.getByText(/^No matches for/)).toBeInTheDocument()
    })
  })

  it('handles special characters in search query', async () => {
    stubInvoke()

    render(<SearchPanel />)

    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    typeAndSubmit(input, '<script>alert("xss")</script>')

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('search_blocks', {
        query: '<script>alert("xss")</script>',
        cursor: null,
        limit: 50,
        filter: {
          parentId: null,
          tagIds: [],
          scope: { kind: 'spaces', space_ids: ['SPACE_TEST'] },
          includePageGlobs: [],
          excludePageGlobs: [],
          caseSensitive: false,
          wholeWord: false,
          isRegex: false,
          blockTypeFilter: null,
          stateFilter: [],
          priorityFilter: [],
          dueFilter: null,
          scheduledFilter: null,
          propertyFilters: [],
          excludedPropertyFilters: [],
          excludedStateFilter: [],
          excludedPriorityFilter: [],
          tagsMatchInlineAndInherited: false,
          weekStartsOnSunday: false,
        },
      })
    })

    // Component should not crash — verify it's still mounted
    expect(screen.getByPlaceholderText(t('search.searchPlaceholder'))).toBeInTheDocument()
  })

  it.each([
    [
      'due:tomorrow',
      { op: { op: 'eq', date: '2026-03-12' } },
      { op: { op: 'eq', date: '2026-03-13' } },
    ],
    ['due:today', { named: 'today' }, { named: 'today' }],
  ])('asks for another day once midnight has passed: %s', async (query, before, after) => {
    vi.useFakeTimers({ now: new Date(2026, 2, 11, 23, 59, 50) })
    stubInvoke({ search_blocks: () => searchPage([]) })
    const asked = () =>
      mockedInvoke.mock.calls
        .filter(([cmd]) => cmd === 'search_blocks')
        .map(([, args]) => (args as { filter: { dueFilter: unknown } }).filter.dueFilter)

    render(<SearchPanel />)
    fireEvent.change(screen.getByPlaceholderText(t('search.searchPlaceholder')), {
      target: { value: query },
    })
    await act(async () => {
      vi.advanceTimersByTime(300)
    })
    expect(asked()).toEqual([before])

    await act(async () => {
      vi.advanceTimersByTime(11_000)
    })
    expect(asked()).toEqual([before, after])
  })

  it('debounces rapid-fire typing and only fires for the final value', async () => {
    vi.useFakeTimers()

    stubInvoke({
      search_blocks: () => searchPage([makeSearchResult({ content: 'final result' })]),
    })

    render(<SearchPanel />)

    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))

    // Rapid-fire typing: each change restarts the debounce
    fireEvent.change(input, { target: { value: 'h' } })
    fireEvent.change(input, { target: { value: 'he' } })
    fireEvent.change(input, { target: { value: 'hel' } })
    fireEvent.change(input, { target: { value: 'hell' } })
    fireEvent.change(input, { target: { value: 'hello' } })

    // Before debounce fires: no calls
    expect(mockedInvoke).not.toHaveBeenCalled()

    // Advance past the 300ms debounce
    await act(async () => {
      vi.advanceTimersByTime(300)
    })

    // Only one call with the final value
    expect(mockedInvoke).toHaveBeenCalledTimes(1)
    expect(mockedInvoke).toHaveBeenCalledWith('search_blocks', {
      query: 'hello',
      cursor: null,
      limit: 50,
      filter: {
        parentId: null,
        tagIds: [],
        scope: { kind: 'spaces', space_ids: ['SPACE_TEST'] },
        includePageGlobs: [],
        excludePageGlobs: [],
        caseSensitive: false,
        wholeWord: false,
        isRegex: false,
        blockTypeFilter: null,
        stateFilter: [],
        priorityFilter: [],
        dueFilter: null,
        scheduledFilter: null,
        propertyFilters: [],
        excludedPropertyFilters: [],
        excludedStateFilter: [],
        excludedPriorityFilter: [],
        tagsMatchInlineAndInherited: false,
        weekStartsOnSunday: false,
      },
    })
  })

  it('reads every page again in place once the text has stood still, and never as loading', async () => {
    const user = userEvent.setup()
    let edited = ''
    const asked: (string | null)[] = []
    stubInvoke({
      search_blocks: ({ cursor }) => {
        asked.push(cursor as string | null)
        return cursor === null
          ? searchPage([makeSearchResult({ id: 'B1', content: `one${edited}` })], {
              next_cursor: 'P2',
              has_more: true,
            })
          : searchPage([makeSearchResult({ id: 'B2', content: `two${edited}` })])
      },
    })
    render(<SearchPanel />)
    typeAndSubmit(screen.getByPlaceholderText(t('search.searchPlaceholder')), 'result')
    await user.click(await screen.findByRole('button', { name: /Load more/i }))
    expect(await screen.findByText(textContent('two'))).toBeInTheDocument()
    expect(asked).toEqual([null, 'P2'])

    vi.useFakeTimers()
    onTestFinished(() => void vi.useRealTimers())
    edited = ' edited'
    for (let pause = 0; pause < 3; pause++) {
      recordGraphStructureChange()
      await act(() => vi.advanceTimersByTimeAsync(TEXT_QUIET_MS - 1))
      expect(asked).toEqual([null, 'P2'])
    }
    await act(() => vi.advanceTimersByTimeAsync(STRUCTURE_DEBOUNCE_MS + 1))
    expect(asked).toEqual([null, 'P2', null, 'P2'])
    await act(() => vi.advanceTimersByTimeAsync(1))
    expect(screen.getByText(textContent('one edited'))).toBeInTheDocument()
    expect(screen.getByText(textContent('two edited'))).toBeInTheDocument()
  })

  it('a failed search read again is searching, not a search without results', async () => {
    let fail = true
    let done = () => {}
    stubInvoke({
      search_blocks: async () => {
        if (fail) throw new Error('busy')
        await new Promise<void>((resolve) => {
          done = resolve
        })
        return searchPage([makeSearchResult({ id: 'B1', content: 'result one' })])
      },
    })
    render(<SearchPanel />)
    typeAndSubmit(screen.getByPlaceholderText(t('search.searchPlaceholder')), 'result')
    await screen.findByRole('button', { name: /Try again|Retry/i })
    fail = false
    act(() => recordBlockPropertyChange())
    await waitFor(() => expect(screen.queryByText(/Search failed/)).not.toBeInTheDocument())
    expect(screen.queryByText(/No matches/)).not.toBeInTheDocument()
    await act(async () => done())
    expect(await screen.findByText(textContent('result one'))).toBeInTheDocument()
  })

  it('a re-read under way keeps the rows, shows no skeleton and leaves Load more alone', async () => {
    let answer: SearchPage | Promise<SearchPage> = searchPage(
      [makeSearchResult({ id: 'B1', content: 'one' })],
      { next_cursor: 'P2', has_more: true },
    )
    let asked = 0
    stubInvoke({
      search_blocks: () => {
        asked += 1
        return answer
      },
    })
    const { container } = render(<SearchPanel />)
    typeAndSubmit(screen.getByPlaceholderText(t('search.searchPlaceholder')), 'result')
    const more = await screen.findByRole('button', { name: /Load more/i })
    await waitFor(() => expect(more).toBeEnabled())
    answer = new Promise(() => {})
    act(() => recordBlockPropertyChange())
    await waitFor(() => expect(asked).toBe(2))
    expect(screen.getByRole('button', { name: /Load more/i })).toBeEnabled()
    expect(screen.getByText(textContent('one'))).toBeInTheDocument()
    expect(container.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(0)
  })

  it('pagination: clicking Load more appends results and hides button when exhausted', async () => {
    const user = userEvent.setup()

    const page1 = {
      items: [makeSearchResult({ id: 'P1', content: 'page one result' })],
      next_cursor: 'cursor_1',
      has_more: true,
      total_count: null,
    }
    const page2 = {
      items: [makeSearchResult({ id: 'P2', content: 'page two result' })],
      next_cursor: 'cursor_2',
      has_more: true,
      total_count: null,
    }
    const page3 = {
      items: [makeSearchResult({ id: 'P3', content: 'page three result' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }

    const pages = [page1, page2, page3]
    let fetches = 0
    stubInvoke({ search_blocks: () => pages[fetches++] ?? page3 })

    render(<SearchPanel />)

    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    typeAndSubmit(input, 'page')

    // Wait for first page
    await waitFor(() => {
      expect(screen.getByText(textContent('page one result'))).toBeInTheDocument()
    })

    // Load more (page 2)
    let loadMoreBtn = screen.getByRole('button', { name: /Load more/i })
    await user.click(loadMoreBtn)

    await waitFor(() => {
      expect(screen.getByText(textContent('page two result'))).toBeInTheDocument()
    })

    // Load more (page 3 — last page)
    loadMoreBtn = screen.getByRole('button', { name: /Load more/i })
    await user.click(loadMoreBtn)

    await waitFor(() => {
      expect(screen.getByText(textContent('page three result'))).toBeInTheDocument()
    })

    // All three results visible, Load more button gone
    expect(screen.getByText(textContent('page one result'))).toBeInTheDocument()
    expect(screen.getByText(textContent('page two result'))).toBeInTheDocument()
    expect(screen.getByText(textContent('page three result'))).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Load more/i })).not.toBeInTheDocument()
  })

  it('shows spinner during loading state (not just typing)', () => {
    // Never resolve to keep loading state
    stubInvoke({ search_blocks: () => new Promise<SearchPage>(() => {}) })

    const { container } = render(<SearchPanel />)

    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    typeAndSubmit(input, 'loading')

    // Spinner should be visible because loading is true (form submit sets loading immediately)
    const spinner = container.querySelector('.animate-spin')
    expect(spinner).toBeInTheDocument()
  })

  it('disables result row during click loading', async () => {
    const user = userEvent.setup()

    // Command-aware mock. `get_block` returns a controllable pending
    // promise so the click's loading state persists; routing by command keeps
    // the breadcrumb `batch_resolve` from consuming that pending promise (a
    // positional once-queue would let it, and the click would then resolve
    // instantly → the loading state never appears).
    let resolveGetBlock!: (value: CommandReturns['get_block']) => void
    const getBlockPending = new Promise<CommandReturns['get_block']>((resolve) => {
      resolveGetBlock = resolve
    })
    const searchResults = {
      items: [
        makeSearchResult({
          id: 'CHILD1',
          parent_id: 'PARENT1',
          page_id: 'PARENT1',
          content: 'child block',
          block_type: 'content',
        }),
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    stubInvoke({
      search_blocks: () => searchResults,
      get_block: () => getBlockPending,
      batch_resolve: () => [],
    })

    render(<SearchPanel />)

    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    typeAndSubmit(input, 'child')

    await waitFor(() => {
      expect(screen.getByText(textContent('child block'))).toBeInTheDocument()
    })

    // the row is a `role="option"<li>` (not a
    // `<button>`); "disabled" surfaces via `aria-disabled` rather than
    // the disabled DOM property.
    const resultRow = screen.getByRole('option')
    await user.click(resultRow)

    await waitFor(() => {
      expect(resultRow).toHaveAttribute('aria-disabled', 'true')
    })

    // Resolve the pending get_block call
    resolveGetBlock(
      makeBlockRow({ id: 'PARENT1', block_type: 'page', content: 'Parent Page', position: 0 }),
    )

    await waitFor(() => {
      expect(resultRow).not.toHaveAttribute('aria-disabled', 'true')
    })
  })

  it('search input is auto-focused on mount', () => {
    render(<SearchPanel />)
    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    expect(input).toHaveFocus()
  })

  it('results container has role=listbox', async () => {
    stubInvoke({
      search_blocks: () => searchPage([makeSearchResult()]),
    })

    render(<SearchPanel />)
    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    typeAndSubmit(input, 'test')

    await waitFor(() => {
      expect(screen.getByRole('listbox')).toBeInTheDocument()
    })
  })

  // the flat listbox was replaced with per-group
  // listboxes (one per page), wrapped in a `role="region"` with the
  // localised label.
  it('names the results region, and each listbox by its page', async () => {
    stubInvoke({
      search_blocks: () =>
        searchPage([makeSearchResult({ block_type: 'page', content: 'Owning Page' })]),
    })

    render(<SearchPanel />)
    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    typeAndSubmit(input, 'test')

    await waitFor(() => {
      expect(
        screen.getByRole('region', { name: t('search.resultsRegionLabel') }),
      ).toBeInTheDocument()
    })
    expect(screen.getByRole('listbox', { name: 'Matches in Owning Page' })).toBeInTheDocument()
  })

  // =========================================================================
  // Recent pages tests
  // =========================================================================

  it('shows recent pages when query is empty and the store has entries', () => {
    seedRecentPages([
      { pageId: 'P1', title: 'Page One', visitedAt: '2024-01-01T00:00:00.000Z' },
      { pageId: 'P2', title: 'Page Two', visitedAt: '2024-01-01T00:00:00.000Z' },
      { pageId: 'P3', title: '2026-11-04', visitedAt: '2024-01-01T00:00:00.000Z' },
    ])

    render(<SearchPanel />)

    expect(screen.getByText(t('search.recentTitle'))).toBeInTheDocument()
    expect(screen.getByText('Page One')).toBeInTheDocument()
    expect(screen.getByText('Page Two')).toBeInTheDocument()
    expect(screen.getByText('Wed, Nov 4, 2026')).toBeInTheDocument()
  })

  it('does not show recent section when the store is empty', () => {
    render(<SearchPanel />)

    expect(screen.queryByText(t('search.recentTitle'))).not.toBeInTheDocument()
  })

  it('hides recent section when user types a query', () => {
    seedRecentPages([{ pageId: 'P1', title: 'Page One', visitedAt: '2024-01-01T00:00:00.000Z' }])

    render(<SearchPanel />)
    expect(screen.getByText(t('search.recentTitle'))).toBeInTheDocument()

    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    fireEvent.change(input, { target: { value: 'search' } })

    expect(screen.queryByText(t('search.recentTitle'))).not.toBeInTheDocument()
  })

  it('navigates to page when clicking a recent item', async () => {
    const user = userEvent.setup()

    seedRecentPages([{ pageId: 'P1', title: 'Page One', visitedAt: '2024-01-01T00:00:00.000Z' }])

    render(<SearchPanel />)
    await user.click(screen.getByText('Page One'))

    const navState = useNavigationStore.getState()
    expect(navState.currentView).toBe('page-editor')
    expect(selectPageStack(useTabsStore.getState())[0]?.pageId).toBe('P1')
    expect(selectPageStack(useTabsStore.getState())[0]?.title).toBe('Page One')
  })

  // Blurring the input closes the history dropdown above the Recent list,
  // which in a browser moves the card from under the pointer before the click.
  it('pressing a recent item keeps the input focused and the history dropdown open', async () => {
    const user = userEvent.setup()
    seedRecentPages([{ pageId: 'P1', title: 'Page One', visitedAt: '2024-01-01T00:00:00.000Z' }])
    useSearchHistoryStore.setState({ bySpace: { SPACE_TEST: ['alpha'] }, historyEnabled: true })

    render(<SearchPanel />)
    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    input.focus()
    expect(await screen.findByTestId('search-history-dropdown')).toBeInTheDocument()

    const card = screen.getByRole('button', { name: 'Page One' })
    await user.pointer({ keys: '[MouseLeft>]', target: card })
    expect(input).toHaveFocus()
    expect(screen.getByTestId('search-history-dropdown')).toBeInTheDocument()

    await user.pointer({ keys: '[/MouseLeft]', target: card })
    expect(useNavigationStore.getState().currentView).toBe('page-editor')
    expect(selectPageStack(useTabsStore.getState())[0]?.pageId).toBe('P1')
  })

  it('updates recent pages in the store when clicking a search result (page type)', async () => {
    const user = userEvent.setup()

    stubInvoke({
      search_blocks: () =>
        searchPage([
          makeSearchResult({
            id: 'PAGE1',
            parent_id: null,
            content: 'My Page',
            block_type: 'page',
          }),
        ]),
    })

    render(<SearchPanel />)

    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    typeAndSubmit(input, 'page')

    // click the row itself (the option, a
    // click-handling `<li>`), not the page-link header, so we
    // exercise `handleResultClick` and its recent-page bookkeeping.
    const option = await screen.findByRole('option')
    await user.click(option)

    const stored = readRecentPages()
    expect(stored).toHaveLength(1)
    expect(stored[0]?.id).toBe('PAGE1')
    expect(stored[0]?.title).toBe('My Page')
  })

  it('updates recent pages in the store when clicking a search result (child block)', async () => {
    const user = userEvent.setup()

    // Dispatch by command name rather than queue-order. SearchPanel's
    // useEffect at `src/components/SearchPanel.tsx:170` fires
    // `batchResolve(parentIds)` for breadcrumb resolution after results
    // render, and the click handler then fires `get_block` for the
    // parent fetch. Order between those two invokes is microtask-
    // dependent, so a `mockResolvedValueOnce` queue races with vitest
    // worker concurrency and flakes under cross-file runs (observed
    // during prek's vitest hook even though the test passes in
    // isolation). Mirrors the alias-match test at line 1874+.
    const searchResults = {
      items: [
        makeSearchResult({
          id: 'CHILD1',
          parent_id: 'PARENT1',
          page_id: 'PARENT1',
          content: 'child content',
          block_type: 'content',
        }),
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    stubInvoke({
      search_blocks: () => searchResults,
      // `get_block` returns a full `BlockRow`.
      get_block: () =>
        makeBlockRow({
          id: 'PARENT1',
          block_type: 'page',
          content: 'Parent Page Title',
          position: 0,
        }),
      batch_resolve: () => [],
    })

    render(<SearchPanel />)

    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    typeAndSubmit(input, 'child')

    await waitFor(() => {
      expect(screen.getByText(textContent('child content'))).toBeInTheDocument()
    })

    await user.click(screen.getByText(textContent('child content')))

    await waitFor(() => {
      const stored = readRecentPages()
      expect(stored).toHaveLength(1)
      expect(stored[0]?.id).toBe('PARENT1')
      expect(stored[0]?.title).toBe('Parent Page Title')
    })
  })

  it('moves existing page to top of recent list on re-visit', async () => {
    const user = userEvent.setup()

    seedRecentPages([
      { pageId: 'P1', title: 'First', visitedAt: '2024-01-01T00:00:00.000Z' },
      { pageId: 'P2', title: 'Second', visitedAt: '2024-01-01T00:00:00.000Z' },
    ])

    render(<SearchPanel />)
    await user.click(screen.getByText('Second'))

    const stored = readRecentPages()
    expect(stored[0]?.id).toBe('P2')
    expect(stored[1]?.id).toBe('P1')
  })

  it('caps recent pages at 10 entries', () => {
    const pages: PageRef[] = Array.from({ length: 10 }, (_, i) => ({
      pageId: `P${i}`,
      title: `Page ${i}`,
      visitedAt: '2024-01-01T00:00:00.000Z',
    }))
    seedRecentPages(pages)

    // SPACE_TEST is the active space, so the store's `addRecentPage` writes here.
    useRecentPagesStore.getState().addRecentPage('NEW1', 'New Page')

    const stored = readRecentPages()
    expect(stored).toHaveLength(10)
    expect(stored[0]?.id).toBe('NEW1')
  })

  // --- PageLink breadcrumb navigation ---
  it('announces the result count sr-only while the visible count is the match summary', async () => {
    stubInvoke({
      search_blocks: () =>
        searchPage([makeSearchResult(), makeSearchResult({ id: 'B2', content: 'second result' })]),
    })

    render(<SearchPanel />)

    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    typeAndSubmit(input, 'test')

    await waitFor(() => {
      expect(screen.getByText(t('search.resultsCount', { count: 2 }))).toBeInTheDocument()
    })

    // The status text only feeds the live region; the visible count is the
    // "N matches in M pages" summary, so showing both would state it twice.
    const countSpan = screen.getByText(t('search.resultsCount', { count: 2 }))
    expect(countSpan).toHaveClass('sr-only')
    expect(countSpan.closest('output')).toBe(screen.getByTestId('search-results-status'))
    expect(screen.getByTestId('search-result-count-summary')).not.toHaveClass('sr-only')
  })

  it('renders search results with rich content (no mark highlight)', async () => {
    stubInvoke({
      search_blocks: () => searchPage([makeSearchResult({ content: 'the test content here' })]),
    })

    render(<SearchPanel />)

    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    typeAndSubmit(input, 'test')

    await waitFor(() => {
      expect(screen.getByText(textContent('the test content here'))).toBeInTheDocument()
    })

    // Rich content rendering replaces HighlightMatch; <mark> is no longer used
    const mark = document.querySelector('mark')
    expect(mark).not.toBeInTheDocument()
  })

  it('clicking page title in breadcrumb navigates to the page', async () => {
    const user = userEvent.setup()
    const parentSubtree: CommandReturns['load_page_subtree'] = {
      blocks: [
        makeBlockRow({
          id: 'CHILD1',
          parent_id: 'PARENT1',
          page_id: 'PARENT1',
          content: 'child with breadcrumb',
        }),
      ],
      truncated: false,
      total: 1,
    }

    // search_blocks returns a block with parent_id; batch_resolve returns the
    // parent page title.
    stubInvoke({
      load_page_subtree: () => parentSubtree,
      search_blocks: () =>
        searchPage([
          makeSearchResult({
            id: 'CHILD1',
            parent_id: 'PARENT1',
            page_id: 'PARENT1',
            content: 'child with breadcrumb',
            block_type: 'content',
          }),
        ]),
      batch_resolve: () => [
        { id: 'PARENT1', title: 'Breadcrumb Page', block_type: 'page', deleted: false },
      ],
    })

    render(<SearchPanel />)

    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    typeAndSubmit(input, 'child')

    // Wait for the breadcrumb to appear
    const pageLink = await screen.findByRole('link', { name: 'Breadcrumb Page' })
    await user.click(pageLink)

    const navState = useNavigationStore.getState()
    expect(navState.currentView).toBe('page-editor')
    expect(selectPageStack(useTabsStore.getState())).toHaveLength(1)
    expect(selectPageStack(useTabsStore.getState())[0]?.pageId).toBe('PARENT1')
    expect(selectPageStack(useTabsStore.getState())[0]?.title).toBe('Breadcrumb Page')
    expect(mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'batch_resolve')).toEqual([
      ['batch_resolve', { ids: ['PARENT1'], scope: { kind: 'active', space_id: 'SPACE_TEST' } }],
    ])
    // The click hovered and focused the title, whose dwell timer warms the page
    // being opened. Wait for it: left pending, it lands inside this test
    // only on a machine slow enough to outlast the dwell.
    await waitFor(() => {
      expect(mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'load_page_subtree')).toEqual([
        [
          'load_page_subtree',
          { rootBlockId: 'PARENT1', scope: { kind: 'active', space_id: 'SPACE_TEST' } },
        ],
      ])
    })
    await expect(consumePrefetchedPageSubtree('SPACE_TEST', 'PARENT1')).resolves.toEqual(
      parentSubtree,
    )
  })

  it('shows a breadcrumb title the resolve store holds without batch_resolve (#5439)', async () => {
    stubInvoke({
      search_blocks: () =>
        searchPage([
          makeSearchResult({
            id: 'CHILD1',
            parent_id: 'PARENT1',
            page_id: 'PARENT1',
            content: 'child with breadcrumb',
            block_type: 'content',
          }),
        ]),
    })
    useResolveStore.getState().set('PARENT1', 'Cached Breadcrumb', false)

    render(<SearchPanel />)
    typeAndSubmit(screen.getByPlaceholderText(t('search.searchPlaceholder')), 'child')

    expect(await screen.findByRole('link', { name: 'Cached Breadcrumb' })).toBeInTheDocument()
    expect(mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'batch_resolve')).toHaveLength(0)

    act(() => useResolveStore.getState().set('PARENT1', 'Renamed', false))
    expect(await screen.findByText('Renamed')).toBeInTheDocument()
    expect(screen.queryByText('Cached Breadcrumb')).not.toBeInTheDocument()
  })

  // SearchPanel must dedupe parentIds before invoking
  // batchResolve. Without
  // the `[...new Set(...)]` wrap, a results page with N children of the
  // same parent page would resolve the parent N times.
  it('dedupes parent page_ids before calling batchResolve', async () => {
    // 5 blocks share 3 distinct page_ids: PAGE_A x3, PAGE_B x1, PAGE_C x1.
    const searchResults = {
      items: [
        makeSearchResult({ id: 'B1', page_id: 'PAGE_A', content: 'one' }),
        makeSearchResult({ id: 'B2', page_id: 'PAGE_A', content: 'two' }),
        makeSearchResult({ id: 'B3', page_id: 'PAGE_A', content: 'three' }),
        makeSearchResult({ id: 'B4', page_id: 'PAGE_B', content: 'four' }),
        makeSearchResult({ id: 'B5', page_id: 'PAGE_C', content: 'five' }),
      ],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    stubInvoke({ search_blocks: () => searchResults, batch_resolve: () => [] })

    render(<SearchPanel />)

    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    typeAndSubmit(input, 'test')

    await waitFor(() => {
      expect(mockedInvoke.mock.calls.some(([cmd]) => cmd === 'batch_resolve')).toBe(true)
    })

    const batchResolveCalls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'batch_resolve')
    expect(batchResolveCalls).toHaveLength(1)
    const args = batchResolveCalls[0]?.[1] as { ids: string[] }
    expect(args.ids).toHaveLength(3)
    expect([...args.ids].toSorted()).toEqual(['PAGE_A', 'PAGE_B', 'PAGE_C'])
  })

  // Soft-deleted / missing parents are never cached in
  // `pageTitles`, so before the `attemptedBreadcrumbIdsRef` guard every
  // `loadMore` re-fired `batchResolve` for them. After the fix each
  // unresolvable id costs exactly one `batchResolve` IPC until a title
  // changes, even as more pages accumulate matching results.
  it('does not re-fire batchResolve for unresolvable parent page_ids across loadMore (#153)', async () => {
    const user = userEvent.setup()

    const page1 = {
      items: [makeSearchResult({ id: 'B1', page_id: 'GHOST', content: 'first' })],
      next_cursor: 'cursor_p2',
      has_more: true,
      total_count: null,
    }
    const page2 = {
      items: [makeSearchResult({ id: 'B2', page_id: 'GHOST', content: 'second' })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }

    let searchCall = 0
    stubInvoke({
      search_blocks: () => {
        searchCall += 1
        return searchCall === 1 ? page1 : page2
      },
      // `batch_resolve` returns an empty array — GHOST is unresolvable.
      batch_resolve: () => [],
    })

    render(<SearchPanel />)

    const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
    typeAndSubmit(input, 'gho')

    // Page 1 → first (and only) batchResolve fires for GHOST.
    await waitFor(() => {
      expect(mockedInvoke.mock.calls.some(([cmd]) => cmd === 'batch_resolve')).toBe(true)
    })
    const initialBatchCalls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'batch_resolve')
    expect(initialBatchCalls).toHaveLength(1)
    expect((initialBatchCalls[0]?.[1] as { ids: string[] } | undefined)?.ids).toEqual(['GHOST'])

    // Load page 2 — same unresolvable GHOST page_id.
    const loadMoreBtn = await screen.findByRole('button', { name: /Load more/i })
    await user.click(loadMoreBtn)

    await waitFor(() => {
      expect(screen.getByText(textContent('second'))).toBeInTheDocument()
    })

    // batchResolve must NOT have fired again — the attempted-set guards
    // it. Without #153 this would be 2 calls.
    const allBatchCalls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'batch_resolve')
    expect(allBatchCalls).toHaveLength(1)
  })

  // =========================================================================
  // Keyboard navigation tests
  // =========================================================================

  describe('keyboard navigation', () => {
    it('supports ArrowDown/ArrowUp through results', async () => {
      const user = userEvent.setup()

      // results are page-grouped now. Share a
      // `page_id` so both rows land in the same listbox; the
      // keyboard-nav assertion is unchanged.
      stubInvoke({
        search_blocks: () =>
          searchPage([
            makeSearchResult({ id: 'B1', content: 'result1', page_id: 'P_NAV' }),
            makeSearchResult({ id: 'B2', content: 'result2', page_id: 'P_NAV' }),
          ]),
        // The page ids below name no real page, so the breadcrumb
        // effect's `batch_resolve` comes back empty. It used to be answered by
        // the previous test's leaked catch-all (`vi.clearAllMocks()` does not
        // reset implementations), which handed it a `PageResponse` where
        // `ResolvedBlock[]` was expected and put the breadcrumb path in its
        // error branch for the whole suite.
        batch_resolve: () => [],
      })

      render(<SearchPanel />)

      const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
      typeAndSubmit(input, 'test')

      await waitFor(() => {
        expect(screen.getByRole('listbox')).toBeInTheDocument()
      })

      const listbox = screen.getByRole('listbox')
      listbox.focus()

      const options = screen.getAllByRole('option')

      // Initial state: focusedIndex=0, first item selected
      expect(options[0]).toHaveAttribute('aria-selected', 'true')
      expect(options[1]).toHaveAttribute('aria-selected', 'false')

      // Press ArrowDown — second item should be focused (0→1)
      await user.keyboard('{ArrowDown}')

      expect(options[0]).toHaveAttribute('aria-selected', 'false')
      expect(options[1]).toHaveAttribute('aria-selected', 'true')

      // Press ArrowUp — first item should be focused again (1→0)
      await user.keyboard('{ArrowUp}')

      expect(options[0]).toHaveAttribute('aria-selected', 'true')
      expect(options[1]).toHaveAttribute('aria-selected', 'false')
    })

    it('navigates to result on Enter key', async () => {
      const user = userEvent.setup()

      stubInvoke({
        search_blocks: () =>
          searchPage([
            makeSearchResult({
              id: 'B1',
              content: 'enter result',
              parent_id: 'PARENT1',
              page_id: 'PARENT1',
              block_type: 'content',
            }),
          ]),
        batch_resolve: () => [],
        // `get_block` returns a full `BlockRow`; the literal here was
        // missing `todo_state` / `priority` / `due_date` / `scheduled_date` /
        // `page_id`.
        get_block: () =>
          makeBlockRow({
            id: 'PARENT1',
            block_type: 'page',
            content: 'Parent Page',
            position: 0,
          }),
      })

      render(<SearchPanel />)

      const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
      typeAndSubmit(input, 'enter')

      await waitFor(() => {
        expect(screen.getByRole('listbox')).toBeInTheDocument()
      })

      const listbox = screen.getByRole('listbox')
      listbox.focus()

      // ArrowDown to select first item, then Enter to navigate
      await user.keyboard('{ArrowDown}')
      await user.keyboard('{Enter}')

      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenCalledWith('get_block', { blockId: 'PARENT1' })
      })

      await waitFor(() => {
        const navState = useNavigationStore.getState()
        expect(navState.currentView).toBe('page-editor')
        expect(selectPageStack(useTabsStore.getState())[0]?.pageId).toBe('PARENT1')
      })
    })

    it('highlights focused result visually', async () => {
      const user = userEvent.setup()

      // share `page_id` so both rows are in one
      // listbox (page-grouped layout).
      stubInvoke({
        search_blocks: () =>
          searchPage([
            makeSearchResult({ id: 'B1', content: 'highlight result', page_id: 'P_HL' }),
            makeSearchResult({ id: 'B2', content: 'other result', page_id: 'P_HL' }),
          ]),
        // The page ids below name no real page, so the breadcrumb
        // effect's `batch_resolve` comes back empty. It used to be answered by
        // the previous test's leaked catch-all (`vi.clearAllMocks()` does not
        // reset implementations), which handed it a `PageResponse` where
        // `ResolvedBlock[]` was expected and put the breadcrumb path in its
        // error branch for the whole suite.
        batch_resolve: () => [],
      })

      render(<SearchPanel />)

      const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
      typeAndSubmit(input, 'highlight')

      await waitFor(() => {
        expect(screen.getByRole('listbox')).toBeInTheDocument()
      })

      const options = screen.getAllByRole('option')

      // Initial state: focusedIndex=0, the first item carries the list cursor
      expect(options[0]).toHaveClass('list-cursor')
      expect(options[1]).not.toHaveClass('list-cursor')

      const listbox = screen.getByRole('listbox')
      listbox.focus()

      // Press ArrowDown — the cursor moves to the second item (0→1)
      await user.keyboard('{ArrowDown}')

      expect(options[0]).not.toHaveClass('list-cursor')
      expect(options[1]).toHaveClass('list-cursor')
    })
  })

  // =========================================================================
  // Home/End and PageUp/PageDown keyboard navigation
  // =========================================================================

  describe('Home/End and PageUp/PageDown navigation', () => {
    it('Home key moves focus to first result, End to last', async () => {
      const user = userEvent.setup()

      // single page-group so Home/End walk the same
      // listbox (the keyboard hook is per-group; Home/End within one
      // group covers the same behaviour).
      stubInvoke({
        search_blocks: () =>
          searchPage([
            makeSearchResult({ id: 'B1', content: 'first', page_id: 'P_HE' }),
            makeSearchResult({ id: 'B2', content: 'second', page_id: 'P_HE' }),
            makeSearchResult({ id: 'B3', content: 'third', page_id: 'P_HE' }),
          ]),
        // The page ids below name no real page, so the breadcrumb
        // effect's `batch_resolve` comes back empty. It used to be answered by
        // the previous test's leaked catch-all (`vi.clearAllMocks()` does not
        // reset implementations), which handed it a `PageResponse` where
        // `ResolvedBlock[]` was expected and put the breadcrumb path in its
        // error branch for the whole suite.
        batch_resolve: () => [],
      })

      render(<SearchPanel />)

      const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
      typeAndSubmit(input, 'test')

      await waitFor(() => {
        expect(screen.getByRole('listbox')).toBeInTheDocument()
      })

      const listbox = screen.getByRole('listbox')
      listbox.focus()

      const options = screen.getAllByRole('option')

      // Move to second item first
      await user.keyboard('{ArrowDown}')
      expect(options[1]).toHaveAttribute('aria-selected', 'true')

      // End key should jump to last result
      await user.keyboard('{End}')
      expect(options[2]).toHaveAttribute('aria-selected', 'true')

      // Home key should jump to first result
      await user.keyboard('{Home}')
      expect(options[0]).toHaveAttribute('aria-selected', 'true')
    })

    it('PageDown/PageUp navigate through results', async () => {
      const user = userEvent.setup()

      // single page-group so all 15 rows share one
      // listbox.
      const items = Array.from({ length: 15 }, (_, i) =>
        makeSearchResult({ id: `B${i}`, content: `result ${i}`, page_id: 'P_PG' }),
      )

      stubInvoke({ search_blocks: () => searchPage(items), batch_resolve: () => [] })

      render(<SearchPanel />)

      const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
      typeAndSubmit(input, 'test')

      await waitFor(() => {
        expect(screen.getByRole('listbox')).toBeInTheDocument()
      })

      const listbox = screen.getByRole('listbox')
      listbox.focus()

      const options = screen.getAllByRole('option')

      // PageDown should jump forward by 10
      await user.keyboard('{PageDown}')
      expect(options[10]).toHaveAttribute('aria-selected', 'true')

      // PageUp should jump back by 10
      await user.keyboard('{PageUp}')
      expect(options[0]).toHaveAttribute('aria-selected', 'true')
    })
  })

  // The search form used to live inside a `sticky top-0` wrapper.
  // It's now hoisted to the App-level outlet via <ViewHeader>. The form
  // must still render (via ViewHeader's inline fallback in isolated tests)
  // but the stale sticky classes must be gone from this component's subtree.
  describe(' header outlet migration', () => {
    it('has no sticky top-0 element and still renders the search form', () => {
      const { container } = render(<SearchPanel />)
      expect(screen.getByPlaceholderText(t('search.searchPlaceholder'))).toBeInTheDocument()
      expect(screen.getByRole('search')).toBeInTheDocument()
      const sticky = container.querySelector('.sticky.top-0')
      expect(sticky).toBeNull()
    })
  })

  // scoping + loading gate. SearchPanel now consults
  // `useSpaceStore.isReady` before firing `searchBlocks`, and passes
  // `currentSpaceId` through so the backend filters results to the
  // active space. When the store hasn't hydrated yet the component
  // renders a `LoadingSkeleton` instead of the search form.
  describe('space scoping (Phase 2)', () => {
    it('renders a loading skeleton when the space store has not hydrated', () => {
      useSpaceStore.setState({
        currentSpaceId: null,
        availableSpaces: [],
        isReady: false,
      })

      const { container } = render(<SearchPanel />)

      const skeletons = container.querySelectorAll('[data-slot="skeleton"]')
      expect(skeletons).toHaveLength(3)
      expect(container.querySelector('[aria-busy="true"]')).toBeInTheDocument()
      // The search form must NOT render while the skeleton is up —
      // otherwise a quick keystroke would fire `searchBlocks` with a
      // null `spaceId` and leak cross-space matches.
      expect(screen.queryByPlaceholderText(t('search.searchPlaceholder'))).not.toBeInTheDocument()
    })

    it('does not fire searchBlocks while the store is unhydrated', async () => {
      useSpaceStore.setState({
        currentSpaceId: null,
        availableSpaces: [],
        isReady: false,
      })

      render(<SearchPanel />)

      // Tick once so any queued effects have a chance to run.
      await act(async () => {
        await Promise.resolve()
      })

      const searchCalls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'search_blocks')
      expect(searchCalls).toHaveLength(0)
    })

    it('passes the current spaceId through to searchBlocks after hydration', async () => {
      // The default `beforeEach` already seeded the store with
      // `currentSpaceId: 'SPACE_TEST'` + `isReady: true`, but we set
      // a distinct id here to make the assertion less ambiguous.
      useSpaceStore.setState({
        currentSpaceId: 'SPACE_WORK',
        availableSpaces: [{ id: 'SPACE_WORK', name: 'Work', accent_color: null }],
        isReady: true,
      })
      stubInvoke()

      render(<SearchPanel />)

      const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
      typeAndSubmit(input, 'scoped')

      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenCalledWith(
          'search_blocks',
          expect.objectContaining({
            query: 'scoped',
            // The active space as a one-element `SearchScope`.
            filter: expect.objectContaining({
              scope: { kind: 'spaces', space_ids: ['SPACE_WORK'] },
            }),
          }),
        )
      })
    })
  })

  // =========================================================================
  // SearchPanel consolidation (6 sub-fixes)
  // =========================================================================
  describe(' consolidation', () => {
    // Sub-fix 1: Switch to shared LoadMoreButton (aria-busy when loading).
    it('uses the shared LoadMoreButton with aria-busy when fetching more', async () => {
      const user = userEvent.setup()

      const page1 = {
        items: [makeSearchResult({ id: 'B1', content: 'first' })],
        next_cursor: 'cursor_1',
        has_more: true,
        total_count: null,
      }
      let fetches = 0
      stubInvoke({
        search_blocks: () => {
          fetches += 1
          // Stall the SECOND fetch so the button stays in its loading state.
          return fetches === 1 ? page1 : new Promise<SearchPage>(() => {})
        },
      })

      render(<SearchPanel />)

      const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
      typeAndSubmit(input, 'pageload')

      const loadMoreBtn = await screen.findByRole('button', { name: /Load more/i })

      // Idle state: aria-busy should be 'false' (LoadMoreButton primitive sets it).
      expect(loadMoreBtn).toHaveAttribute('aria-busy', 'false')

      await user.click(loadMoreBtn)

      // Loading state: aria-busy must flip to 'true'.
      await waitFor(() => {
        expect(loadMoreBtn).toHaveAttribute('aria-busy', 'true')
      })
      expect(loadMoreBtn.querySelector('[data-slot="spinner"]')).not.toBeNull()
    })

    // Sub-fix 2: aria-live on a separate status div above the listbox,
    // NOT wrapping the listbox.
    it('puts aria-live on a separate status div, not wrapping the listbox', async () => {
      stubInvoke({
        search_blocks: () =>
          searchPage([makeSearchResult({ id: 'B1', content: 'live region result' })]),
      })

      render(<SearchPanel />)

      const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
      typeAndSubmit(input, 'live')

      const listbox = await screen.findByRole('listbox')
      // The listbox itself must not be (or be wrapped by) an aria-live region.
      expect(listbox).not.toHaveAttribute('aria-live')
      expect(listbox.closest('[aria-live]')).toBeNull()

      // A separate status div with aria-live="polite" exists.
      const status = screen.getByTestId('search-results-status')
      expect(status).toHaveAttribute('aria-live', 'polite')
      expect(status).toHaveRole('status')
      // Status must be a sibling of (not contain) the listbox.
      expect(status.contains(listbox)).toBe(false)
    })

    // Sub-fix 3: Distinct typing vs searching indicators.
    it('shows a typing indicator while debouncing and a Searching label while fetching', async () => {
      vi.useFakeTimers()

      // Stall the fetch so we observe the searching state.
      stubInvoke({ search_blocks: () => new Promise<SearchPage>(() => {}) })

      render(<SearchPanel />)
      const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))

      // While debounce is pending → typing indicator, NOT searching.
      fireEvent.change(input, { target: { value: 'hello' } })
      expect(screen.getByTestId('search-typing-indicator')).toBeInTheDocument()
      expect(screen.getByTestId('search-typing-indicator')).toHaveTextContent(t('search.typing'))
      expect(screen.queryByTestId('search-fetching-indicator')).not.toBeInTheDocument()

      // Advance past 300ms debounce → fetching kicks off.
      await act(async () => {
        vi.advanceTimersByTime(300)
      })

      // Now the fetching indicator with Searching label shows; typing is gone.
      const fetching = screen.getByTestId('search-fetching-indicator')
      // The one spinner: only a phone draws it in the field.
      expect(document.querySelectorAll('[data-slot="spinner"]')).toHaveLength(1)
      expect(fetching).toBeInTheDocument()
      expect(fetching).toHaveTextContent(t('search.searching'))
      expect(screen.queryByTestId('search-typing-indicator')).not.toBeInTheDocument()
    })

    // Sub-fix 5: Alias-match overlay is rendered inside the ResultCard
    // (via the children slot) and not absolutely positioned.
    it('renders the alias-match label inside the ResultCard, not as an absolute overlay', async () => {
      // The alias-resolution effect re-runs when `results` reference changes
      // after the search completes — use a persistent mock so both calls
      // resolve to the alias hit.
      mockResolvePageByAlias.mockResolvedValue(['ALIASPAGE', null])
      const aliasBlock = makeBlockRow({
        id: 'ALIASPAGE',
        block_type: 'page',
        content: 'Aliased Page',
        position: 0,
      })
      // search_blocks (empty), then get_block resolves the alias hit on
      // every effect re-run.
      stubInvoke({ get_block: () => aliasBlock, batch_resolve: () => [] })

      render(<SearchPanel />)

      const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
      typeAndSubmit(input, 'shortname')

      const aliasContainer = await screen.findByTestId('alias-match')
      const aliasLabel = await screen.findByTestId('alias-match-label')

      // Label sits inside the ResultCard's CardButton (not an absolute sibling).
      const card = aliasContainer.querySelector('button')
      expect(card).not.toBeNull()
      expect(card?.contains(aliasLabel)).toBe(true)

      // No absolute positioning class on the alias label or its parent inside the container.
      expect(aliasLabel.className).not.toMatch(/\babsolute\b/)
      expect(aliasContainer.querySelector('.absolute')).toBeNull()
    })

    // Sub-fix 6: Results count is rendered inside an aria-live="polite"
    // status region (the same one from sub-fix 2).
    it('announces the results count via the aria-live status region', async () => {
      stubInvoke({
        search_blocks: () =>
          searchPage([
            makeSearchResult({ id: 'B1', content: 'one' }),
            makeSearchResult({ id: 'B2', content: 'two' }),
          ]),
      })

      render(<SearchPanel />)

      const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
      typeAndSubmit(input, 'count')

      const status = await screen.findByTestId('search-results-status')
      expect(status).toHaveAttribute('aria-live', 'polite')
      expect(status).toHaveRole('status')

      await waitFor(() => {
        expect(status).toHaveTextContent(t('search.resultsCount', { count: 2 }))
      })

      // The visible count node is a child of the status region.
      const count = screen.getByTestId('search-results-count')
      expect(status.contains(count)).toBe(true)
    })
  })

  // =========================================================================
  // Aria-live region must produce text in zero-result and
  // search-cleared states (not stay empty). Pre-search stays silent.
  // =========================================================================
  describe(' aria-live status text', () => {
    it('announces "No results" when a search returns zero results', async () => {
      stubInvoke()

      render(<SearchPanel />)

      const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
      typeAndSubmit(input, 'nothing-matches')

      const status = await screen.findByTestId('search-results-status')

      await waitFor(() => {
        const count = screen.getByTestId('search-results-count')
        expect(count).toHaveTextContent(t('search.statusNoResults'))
        expect(status.contains(count)).toBe(true)
        // The visible "No results" is the EmptyState; the status text only announces.
        expect(count).toHaveClass('sr-only')
      })
    })

    it('announces "Search cleared" after clearing a previous search', async () => {
      stubInvoke({
        search_blocks: () =>
          searchPage([makeSearchResult({ id: 'B1', content: 'previous result' })]),
      })

      render(<SearchPanel />)

      const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
      typeAndSubmit(input, 'previous')

      // Wait for the search to complete and the count to be announced.
      // `search.resultsCount` interpolated {{count}} with no
      // _one/_other plural forms, so count === 1 rendered "1 results found".
      // Hardcoded literal (not re-derived via t()) so a regression in the
      // catalog's plural forms reddens this.
      await waitFor(() => {
        expect(screen.getByTestId('search-results-count')).toHaveTextContent('1 result found')
      })

      // Clear the input — the live region should flip to "Search cleared".
      fireEvent.change(input, { target: { value: '' } })

      await waitFor(() => {
        const count = screen.getByTestId('search-results-count')
        expect(count).toHaveTextContent(t('search.statusCleared'))
        expect(count).toHaveClass('sr-only')
      })

      const status = screen.getByTestId('search-results-status')
      expect(status).toHaveAttribute('aria-live', 'polite')
    })

    it('keeps the live region empty before any search has been performed', () => {
      render(<SearchPanel />)

      const status = screen.getByTestId('search-results-status')
      // No inner count node should be rendered pre-search.
      expect(status.querySelector('[data-testid="search-results-count"]')).toBeNull()
      expect(status).toHaveTextContent('')
    })
  })

  // CR-A11Y — keyboard-reachable per-row history delete.
  //
  // Previously the per-row delete affordance was mouse-only (a focusable
  // <button> inside `role="option"` trips axe), so AT users could only
  // bulk-clear. Now the input keeps DOM focus (combobox-with-listbox), the
  // listbox carries `aria-activedescendant`, Up/Down rove `activeIndex`, and
  // Delete/Backspace on the input removes the active row.
  describe('CR-A11Y #151 — keyboard per-row history delete', () => {
    // Seed the per-space MRU. `bySpace[*][0]` is the most-recent entry —
    // ArrowUp from an empty input recalls index 0 first.
    function seedHistory(entries: string[]) {
      useSearchHistoryStore.setState({
        bySpace: { SPACE_TEST: entries },
        historyEnabled: true,
      })
    }

    it('Arrow keys rove aria-activedescendant on the history listbox', async () => {
      const user = userEvent.setup()
      seedHistory(['alpha', 'beta', 'gamma'])

      render(<SearchPanel />)
      const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
      // Auto-focused on mount + empty => the dropdown shows.
      input.focus()

      const listbox = await screen.findByTestId('search-history-list')
      // Pre-recall: no active descendant.
      expect(listbox).not.toHaveAttribute('aria-activedescendant')

      // ArrowUp recalls the most-recent entry (index 0).
      await user.keyboard('{ArrowUp}')
      const listboxId = listbox.getAttribute('id')
      expect(listbox).toHaveAttribute('aria-activedescendant', `${listboxId}-opt-0`)
      expect(screen.getByTestId('search-history-entry-0')).toHaveAttribute('aria-selected', 'true')

      // Another ArrowUp walks to the older entry (index 1).
      await user.keyboard('{ArrowUp}')
      expect(listbox).toHaveAttribute('aria-activedescendant', `${listboxId}-opt-1`)
      expect(screen.getByTestId('search-history-entry-1')).toHaveAttribute('aria-selected', 'true')
    })

    it('Delete on the active row removes it via the per-space store', async () => {
      const user = userEvent.setup()
      seedHistory(['alpha', 'beta', 'gamma'])

      render(<SearchPanel />)
      const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
      input.focus()
      await screen.findByTestId('search-history-list')

      // Rove to index 1 ('beta'), then delete it.
      await user.keyboard('{ArrowUp}{ArrowUp}')
      await user.keyboard('{Delete}')

      // Store no longer contains the deleted entry.
      await waitFor(() => {
        const remaining = useSearchHistoryStore.getState().bySpace['SPACE_TEST']
        expect(remaining).toEqual(['alpha', 'gamma'])
      })

      // Recall resets to typing mode and the input is empty again so the
      // (shorter) dropdown stays open with the surviving rows.
      expect((input as HTMLInputElement).value).toBe('')
      const remainingRows = screen.getAllByRole('option')
      expect(remainingRows).toHaveLength(2)
      expect(screen.getByTestId('search-history-list')).not.toHaveAttribute('aria-activedescendant')
    })

    it('Backspace on the active row deletes it too', async () => {
      const user = userEvent.setup()
      seedHistory(['alpha', 'beta'])

      render(<SearchPanel />)
      const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
      input.focus()
      await screen.findByTestId('search-history-list')

      await user.keyboard('{ArrowUp}') // recall 'alpha' (index 0)
      await user.keyboard('{Backspace}')

      await waitFor(() => {
        expect(useSearchHistoryStore.getState().bySpace['SPACE_TEST']).toEqual(['beta'])
      })
    })

    it('Delete/Backspace with no active row does not delete history', async () => {
      const user = userEvent.setup()
      seedHistory(['alpha', 'beta'])

      render(<SearchPanel />)
      const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
      input.focus()
      await screen.findByTestId('search-history-list')

      // No ArrowUp first — nothing is roved/active. A bare Backspace on the
      // empty input must not nuke a history row.
      await user.keyboard('{Backspace}')
      await user.keyboard('{Delete}')

      expect(useSearchHistoryStore.getState().bySpace['SPACE_TEST']).toEqual(['alpha', 'beta'])
    })

    it('Delete with no highlighted row edits the text', async () => {
      const user = userEvent.setup()
      seedHistory(['alpha', 'beta'])

      render(<SearchPanel />)
      const input = screen.getByPlaceholderText(t('search.searchPlaceholder')) as HTMLInputElement
      input.focus()
      await screen.findByTestId('search-history-list')

      await user.type(input, 'abc')
      await user.keyboard('{Home}{Delete}')

      expect(input.value).toBe('bc')
      expect(useSearchHistoryStore.getState().bySpace['SPACE_TEST']).toEqual(['alpha', 'beta'])
    })

    it('history dropdown has no axe violations while a row is active', async () => {
      const user = userEvent.setup()
      seedHistory(['alpha', 'beta'])

      const { container } = render(<SearchPanel />)
      const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
      input.focus()
      await screen.findByTestId('search-history-list')
      await user.keyboard('{ArrowUp}')

      const results = await axe(container as any)
      expect(results).toHaveNoViolations()
    })
  })

  // The dedicated Search view's no-results state offers a one-click
  // recovery when filter chips over-constrain to zero results.
  describe('no-results recovery action (#1103)', () => {
    it('shows a "Clear filters" button when filters are active and zero results', async () => {
      // `list_all_tags_in_space` returns `TagCacheRow[]`: no `color`, and
      // `usage_count` / `updated_at` are not optional.
      stubInvoke({
        list_all_tags_in_space: () => [
          { tag_id: 'TAG_WIP', name: 'wip', usage_count: 1, updated_at: '2025-01-01T00:00:00Z' },
        ],
      })
      render(<SearchPanel />)

      const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
      typeAndSubmit(input, 'tag:wip foo')

      await waitFor(() => {
        expect(screen.getByText(/^No matches for/)).toBeInTheDocument()
      })

      // The recovery button is present because a filter chip is active.
      expect(screen.getByTestId('search-no-results-clear-filters')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: t('search.clearFilters') })).toBeInTheDocument()
    })

    it('clicking "Clear filters" clears the active filters and re-runs the search (#5738)', async () => {
      const user = userEvent.setup()
      // `list_all_tags_in_space` returns `TagCacheRow[]`: no `color`, and
      // `usage_count` / `updated_at` are not optional.
      stubInvoke({
        list_all_tags_in_space: () => [
          { tag_id: 'TAG_WIP', name: 'wip', usage_count: 1, updated_at: '2025-01-01T00:00:00Z' },
        ],
        // The tag filter matches nothing; the free text alone finds one block.
        search_blocks: (args) =>
          (args['filter'] as { tagIds: string[] }).tagIds.length > 0
            ? emptyPage
            : searchPage([makeSearchResult({ id: 'B_FOO', content: 'foo block' })]),
      })
      render(<SearchPanel />)

      const input = screen.getByPlaceholderText(t('search.searchPlaceholder')) as HTMLInputElement
      typeAndSubmit(input, 'tag:wip foo')

      // The chip renders from the parsed AST.
      await waitFor(() => {
        const chipBar = screen.getByTestId('filter-chip-bar')
        expect(within(chipBar).getByText('tag:#wip')).toBeInTheDocument()
      })

      // Await the settled empty state (the recovery button appears once
      // the tag-resolved search resolves) before clicking; `findByTestId` polls
      // instead of reading a transient pre-search frame.
      await user.click(await screen.findByTestId('search-no-results-clear-filters'))

      // handleClearAllFilters resets the query to the live free text, dropping
      // the filter token → the chip (and the recovery button) disappear. The
      // chip bar itself persists because it always renders its trailing
      // "Add filter" popover, so assert on the chip, not the bar.
      await waitFor(() => {
        expect(input.value).toBe('foo')
      })
      expect(screen.queryByText('tag:#wip')).not.toBeInTheDocument()
      expect(screen.queryByTestId('search-no-results-clear-filters')).not.toBeInTheDocument()
      // The search re-ran without the filter: the block the tag hid renders.
      await waitFor(() => {
        expect(resultIds()).toEqual(['B_FOO'])
      })
      expect(screen.queryByText(/^No matches for/)).not.toBeInTheDocument()
    })

    it('shows only the message (no button) when there are no active filters', async () => {
      stubInvoke()
      render(<SearchPanel />)

      const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
      typeAndSubmit(input, 'nothing')

      await waitFor(() => {
        expect(screen.getByText(/^No matches for/)).toBeInTheDocument()
      })

      // No filters were typed → no recovery action; behavior identical to before.
      expect(screen.queryByTestId('search-no-results-clear-filters')).not.toBeInTheDocument()
      expect(
        screen.queryByRole('button', { name: t('search.clearFilters') }),
      ).not.toBeInTheDocument()
    })

    it('no-results state with an active filter has no axe violations', async () => {
      // `list_all_tags_in_space` returns `TagCacheRow[]`: no `color`, and
      // `usage_count` / `updated_at` are not optional.
      stubInvoke({
        list_all_tags_in_space: () => [
          { tag_id: 'TAG_WIP', name: 'wip', usage_count: 1, updated_at: '2025-01-01T00:00:00Z' },
        ],
      })
      const { container } = render(<SearchPanel />)

      const input = screen.getByPlaceholderText(t('search.searchPlaceholder'))
      typeAndSubmit(input, 'tag:wip foo')

      await waitFor(() => {
        expect(screen.getByTestId('search-no-results-clear-filters')).toBeInTheDocument()
      })

      const results = await axe(container as any)
      expect(results).toHaveNoViolations()
    })
  })

  // A chip edit commits the query at once, like Enter; the results
  // must change without the user pressing Enter.
  describe('filter-chip edits re-run the search (#5738)', () => {
    /** `path:Projects` keeps `B_PROJECTS`; without it `quokka` also finds `B_NOTES`. */
    function stubPathScopedSearch() {
      stubInvoke({
        search_blocks: (args) => {
          const { includePageGlobs } = args['filter'] as { includePageGlobs: string[] }
          return searchPage(
            includePageGlobs.includes('Projects')
              ? [makeSearchResult({ id: 'B_PROJECTS', content: 'quokka projects' })]
              : [
                  makeSearchResult({ id: 'B_NOTES', content: 'quokka notes' }),
                  makeSearchResult({ id: 'B_PROJECTS', content: 'quokka projects' }),
                ],
          )
        },
      })
    }

    const removeChipButton = (token: string) =>
      screen.getByRole('button', { name: t('search.removeFilter', { token }) })

    it('adding a page-path chip from Add filter scopes the results without Enter', async () => {
      const user = userEvent.setup()
      stubPathScopedSearch()
      render(<SearchPanel />)
      const input = screen.getByPlaceholderText(t('search.searchPlaceholder')) as HTMLInputElement
      typeAndSubmit(input, 'quokka')
      await waitFor(() => {
        expect(resultIds()).toEqual(['B_NOTES', 'B_PROJECTS'])
      })

      await user.click(screen.getByRole('button', { name: t('filters.addFilter') }))
      await user.click(
        await screen.findByRole('button', {
          name: (name) => name.startsWith(t('search.filterCategory.pathInclude')),
        }),
      )
      await user.type(
        screen.getByRole('textbox', { name: t('pageBrowser.filter.facetPath') }),
        'Projects',
      )
      await user.click(screen.getByRole('button', { name: t('filters.add') }))

      expect(input.value).toBe('path:Projects quokka')
      await waitFor(() => {
        expect(resultIds()).toEqual(['B_PROJECTS'])
      })
    })

    it('removing a chip re-runs the search without its filter', async () => {
      const user = userEvent.setup()
      stubPathScopedSearch()
      render(<SearchPanel />)
      typeAndSubmit(
        screen.getByPlaceholderText(t('search.searchPlaceholder')),
        'path:Projects quokka',
      )
      await waitFor(() => {
        expect(resultIds()).toEqual(['B_PROJECTS'])
      })

      await user.click(removeChipButton('path:Projects'))

      await waitFor(() => {
        expect(resultIds()).toEqual(['B_NOTES', 'B_PROJECTS'])
      })
    })

    it('Clear all re-runs the search with the free text alone', async () => {
      const user = userEvent.setup()
      stubPathScopedSearch()
      render(<SearchPanel />)
      typeAndSubmit(
        screen.getByPlaceholderText(t('search.searchPlaceholder')),
        'path:Projects quokka',
      )
      await waitFor(() => {
        expect(resultIds()).toEqual(['B_PROJECTS'])
      })

      await user.click(screen.getByRole('button', { name: t('filter.clearAll') }))

      await waitFor(() => {
        expect(resultIds()).toEqual(['B_NOTES', 'B_PROJECTS'])
      })
    })

    it('Clear all drops the filters an OR joins and keeps the words', async () => {
      const user = userEvent.setup()
      stubInvoke()
      render(<SearchPanel />)
      const input = screen.getByLabelText(t('search.searchLabel'))
      typeAndSubmit(input, '(state:TODO OR state:DOING) cats')

      await user.click(await screen.findByRole('button', { name: t('filter.clearAll') }))

      expect(input).toHaveValue('cats')
      expect(screen.queryByRole('button', { name: t('filter.clearAll') })).not.toBeInTheDocument()
    })

    it('a chip under a NOT says so, and removing it takes the NOT with it', async () => {
      const user = userEvent.setup()
      stubInvoke()
      render(<SearchPanel />)
      const input = screen.getByLabelText(t('search.searchLabel'))
      typeAndSubmit(input, 'cats priority:1 NOT state:TODO')

      await user.click(
        await screen.findByRole('button', {
          name: t('search.removeFilter', { token: 'NOT state:TODO' }),
        }),
      )

      expect(input).toHaveValue('priority:1 cats')
    })

    it('removing the only chip of a filter-only query clears the results and announces it', async () => {
      const user = userEvent.setup()
      stubPathScopedSearch()
      render(<SearchPanel />)
      typeAndSubmit(screen.getByPlaceholderText(t('search.searchPlaceholder')), 'path:Projects')
      await waitFor(() => {
        expect(resultIds()).toEqual(['B_PROJECTS'])
      })

      await user.click(removeChipButton('path:Projects'))

      await waitFor(() => {
        expect(screen.getByTestId('search-results-count')).toHaveTextContent(
          t('search.statusCleared'),
        )
      })
      expect(resultIds()).toEqual([])
      expect(screen.queryByText(/^No matches for/)).not.toBeInTheDocument()
    })

    it('a chip removed while typed text is still debouncing is not undone by that debounce', async () => {
      vi.useFakeTimers()
      stubPathScopedSearch()
      render(<SearchPanel />)

      // Typing schedules the debounced search; the chip renders from the live query.
      fireEvent.change(screen.getByPlaceholderText(t('search.searchPlaceholder')), {
        target: { value: 'path:Projects quokka' },
      })
      fireEvent.click(removeChipButton('path:Projects'))
      // Past the debounce window. A search a stale debounce starts renders only
      // after this act commits it, so a second act lets that search settle too.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(400)
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(400)
      })

      expect(resultIds()).toEqual(['B_NOTES', 'B_PROJECTS'])
      expect(screen.queryByTestId('search-typing-indicator')).not.toBeInTheDocument()
    })
  })
})

describe('SearchPanel: a query set to what the field already holds (#8320)', () => {
  const input = () => screen.getByPlaceholderText(t('search.searchPlaceholder'))

  afterEach(() => {
    useCommandPaletteStore.setState({ pendingViewQuery: null })
  })

  it('keeps the letters in order after an empty handoff into an empty field', async () => {
    useCommandPaletteStore.setState({ pendingViewQuery: '' })
    const user = userEvent.setup()
    render(<SearchPanel />)

    await user.type(input(), 'garden')

    expect(input()).toHaveValue('garden')
  })

  it('keeps the letters in order after ArrowDown on the empty field', async () => {
    useSearchHistoryStore.setState({ bySpace: { SPACE_TEST: ['alpha'] } })
    const user = userEvent.setup()
    render(<SearchPanel />)

    await user.type(input(), '{ArrowDown}garden')

    expect(input()).toHaveValue('garden')
  })

  it('leaves the caret to the typing after the recalled entry is picked from the list', async () => {
    useSearchHistoryStore.setState({ bySpace: { SPACE_TEST: ['alpha'] } })
    const user = userEvent.setup()
    render(<SearchPanel />)
    await user.type(input(), '{ArrowUp}')
    await user.click(screen.getByTestId('search-history-entry-0'))

    await user.type(input(), 'xy', { initialSelectionStart: 0, initialSelectionEnd: 0 })

    expect(input()).toHaveValue('xyalpha')
  })

  it('leaves the caret to the typing after a completion equal to the word', async () => {
    const user = userEvent.setup()
    render(<SearchPanel />)
    await user.type(input(), 'state:TODO x')
    await user.type(input(), '{ArrowLeft}', { initialSelectionStart: 11 })
    await screen.findByTestId('autocomplete-item-TODO')
    await user.keyboard('{Enter}')

    await user.keyboard('ab')

    expect(input()).toHaveValue('state:TODOab x')
  })
})
