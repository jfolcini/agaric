// @vitest-environment jsdom
// Split from the PageBrowser.test.tsx monolith. Concern: text
// search/filter, the SearchInput clear button, and compound filter chips.

import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { emptyPage, makePage } from '@/__tests__/fixtures'
import {
  type CommandReturns,
  deferred,
  pageList,
  stubPageRowInvoke,
} from '@/__tests__/helpers/invoke'
import { mockReactVirtual } from '@/__tests__/mocks/react-virtual'
import { PageBrowser } from '@/components/PageBrowser'
import { t } from '@/lib/i18n'
import { type NewPageRequest, OPEN_NEW_PAGE_DIALOG_EVENT } from '@/lib/overlay-events'
import { usePageBrowserFiltersStore } from '@/stores/pageBrowserFilters'
import { useSpaceStore } from '@/stores/space'

// Capture every `estimateSize` callback passed to `useVirtualizer` so the
// Referential-stability test can assert the function identity
// is unchanged across re-renders that don't change `groupedRows`.
//
// The captured signature is the production one (`(index: number) => number`),
// but the mock invokes it without args throughout this test file (legacy
// Zero-arg invocation predates the change). The `(...args: never[])`
// type lets both calling conventions type-check cleanly without `any`.
type EstimateSizeFn = (...args: never[]) => number
const capturedEstimateSizes: Array<EstimateSizeFn> = []

// PageBrowser pagination UX — `vi.mock` is hoisted to
// the top of the file before module-level `const`s, so a mock that
// references a captured spy has to declare the spy via
// `vi.hoisted(…)` (which IS hoisted alongside the mocks).
const { scrollToOffsetMock, visibleRows } = vi.hoisted(() => ({
  scrollToOffsetMock: vi.fn(),
  visibleRows: { limit: null as number | null },
}))

// Mock @tanstack/react-virtual via the shared helper
// (src/__tests__/mocks/react-virtual.ts) to render all items (jsdom has
// zero-height containers). `onEstimateSize` captures each estimator so the
// size assertions can replay it; `scrollToOffset` uses the hoisted spy so the
// scroll-restoration test can assert it fired with the saved offset
// (PageBrowser pagination UX 2026-05-14).
vi.mock('@tanstack/react-virtual', () =>
  mockReactVirtual({
    windowSize: () => visibleRows.limit,
    onEstimateSize: (estimateSize) => capturedEstimateSizes.push(estimateSize as EstimateSizeFn),
    scrollToOffset: scrollToOffsetMock,
  }),
)

// Radix Select is mocked globally via the shared mock in src/test-setup.ts
// (see src/__tests__/mocks/ui-select.tsx).

// Recent-pages moved from `lib/recent-pages` to the zustand store.
// Override only the snapshot reader the PageBrowser sort/grouping uses;
// keep every other store export real (the full PageBrowser render pulls in
// `useRecentPagesStore`, `QuickAccessBar`, etc.).
vi.mock('@/stores/recent-pages', async (importActual) => {
  const actual = await importActual<typeof import('@/stores/recent-pages')>()
  return { ...actual, getRecentPagesForSpace: vi.fn(() => []) }
})

const mockedInvoke = vi.mocked(invoke)

/** A Pages row's title span, by the full title it shows (a filter highlight splits its text). */
function pageTitleSpan(title: string): Element | null {
  return document.querySelector(`[data-page-title="${title}"]`)
}

type PageList = CommandReturns['list_pages_with_metadata']

const listPageCalls = () =>
  mockedInvoke.mock.calls.filter(([command]) => command === 'list_pages_with_metadata')

beforeEach(() => {
  vi.clearAllMocks()
  capturedEstimateSizes.length = 0
  visibleRows.limit = null
  scrollToOffsetMock.mockClear()
  // PageBrowser pagination UX — scroll-restoration tests
  // round-trip values through sessionStorage; isolate each test.
  sessionStorage.clear()
  localStorage.removeItem('page-browser-sort')
  // Compound-filter chips now live in a module-global per-space store that
  // persists to localStorage; reset both the in-memory slice and the
  // persisted key so chips added in one test don't leak into the next.
  localStorage.removeItem('agaric:page-browser-filters')
  // An empty slice, not an absent one: absent is the default journal chip.
  usePageBrowserFiltersStore.setState({ filtersBySpace: { SPACE_TEST: [] }, nextAddId: 0 })
  // PageBrowser now gates its render and page query
  // on `useSpaceStore.isReady`. Seed the store so tests exercise the
  // real code path rather than the loading skeleton.
  useSpaceStore.setState({
    currentSpaceId: 'SPACE_TEST',
    availableSpaces: [
      { id: 'SPACE_TEST', name: 'Test', accent_color: null },
      { id: 'SPACE_OTHER', name: 'Other', accent_color: null },
    ],
    isReady: true,
  })
  stubPageRowInvoke(mockedInvoke)
})

describe('PageBrowser', () => {
  describe('search/filter', () => {
    it('search filters pages and shows only matches', async () => {
      const user = userEvent.setup()
      stubPageRowInvoke(mockedInvoke, {
        list_pages_with_metadata: () =>
          pageList([
            makePage({ id: 'P1', content: 'Meeting notes' }),
            makePage({ id: 'P2', content: 'Shopping list' }),
            makePage({ id: 'P3', content: 'Meeting agenda' }),
          ]),
      })

      render(<PageBrowser />)

      await screen.findByText('Meeting notes')

      const searchInput = screen.getByPlaceholderText('Search pages...')
      await user.type(searchInput, 'Meeting')

      // Matching pages visible (found by full title despite the highlight)
      expect(pageTitleSpan('Meeting notes')).toBeInTheDocument()
      expect(pageTitleSpan('Meeting agenda')).toBeInTheDocument()
      // Non-matching page hidden
      expect(pageTitleSpan('Shopping list')).not.toBeInTheDocument()
    })

    it('a finger that scrolls the list takes the focus off the search field', async () => {
      stubPageRowInvoke(mockedInvoke, {
        list_pages_with_metadata: () => pageList([makePage({ id: 'A', content: 'Alpha' })]),
      })
      render(<PageBrowser />)
      const row = await screen.findByText('Alpha')
      const search = screen.getByPlaceholderText('Search pages...')
      act(() => search.focus())
      fireEvent.touchMove(row)
      expect(search).not.toHaveFocus()
    })

    it('finds a match past the first loaded pages, and says "none" only once all are loaded', async () => {
      const user = userEvent.setup()
      const page2 = deferred<PageList>()
      const page3 = deferred<PageList>()
      const byCursor: Record<string, Promise<PageList>> = { c2: page2.promise, c3: page3.promise }
      stubPageRowInvoke(mockedInvoke, {
        list_pages_with_metadata: (args) =>
          byCursor[String(args['cursor'])] ??
          pageList(
            Array.from({ length: 20 }, (_, i) => makePage({ id: `A${i}`, content: `Alpha ${i}` })),
            { next_cursor: 'c2', has_more: true, total_count: 22 },
          ),
      })
      // Only the first rows are on screen, so nothing but the filter asks for more.
      visibleRows.limit = 5

      render(<PageBrowser />)
      await screen.findByText('Alpha 0')
      expect(listPageCalls()).toHaveLength(1)

      await user.type(screen.getByPlaceholderText('Search pages...'), 'zeb')
      expect(listPageCalls()).toHaveLength(2)
      expect(screen.queryByText('No matching pages')).not.toBeInTheDocument()

      await act(async () =>
        page2.resolve(
          pageList([makePage({ id: 'B', content: 'Beta' })], {
            next_cursor: 'c3',
            has_more: true,
            total_count: 22,
          }),
        ),
      )
      await waitFor(() => expect(listPageCalls()).toHaveLength(3))
      expect(screen.queryByText('No matching pages')).not.toBeInTheDocument()

      await act(async () =>
        page3.resolve(pageList([makePage({ id: 'Z', content: 'Zebra' })], { total_count: 22 })),
      )
      await waitFor(() => expect(pageTitleSpan('Zebra')).toBeInTheDocument())

      await user.type(screen.getByPlaceholderText('Search pages...'), 'x')
      expect(screen.getByText('No matching pages')).toBeInTheDocument()
      expect(listPageCalls()).toHaveLength(3)
    })

    it('stops when a later page fails to load, and Retry finds the match', async () => {
      const user = userEvent.setup()
      let failing = true
      stubPageRowInvoke(mockedInvoke, {
        list_pages_with_metadata: (args) => {
          if (args['cursor'] == null) {
            return pageList([makePage({ id: 'A', content: 'Alpha' })], {
              next_cursor: 'c2',
              has_more: true,
              total_count: 2,
            })
          }
          // Bounded, so a retry loop fails the count below instead of hanging.
          if (failing && listPageCalls().length < 20) {
            return Promise.reject(new Error('write pool busy'))
          }
          return pageList([makePage({ id: 'Z', content: 'Zebra' })], { total_count: 2 })
        },
      })

      render(<PageBrowser />)
      await screen.findByTestId('page-browser-error-state')
      await user.keyboard('{Shift}') // Lets a retry loop run on.
      expect(listPageCalls()).toHaveLength(2)

      await user.type(screen.getByPlaceholderText('Search pages...'), 'zeb')
      fireEvent.scroll(screen.getByRole('grid'))
      expect(listPageCalls()).toHaveLength(2)
      expect(screen.queryByText('No matching pages')).not.toBeInTheDocument()

      failing = false
      await user.click(screen.getByTestId('page-browser-error-state-retry'))
      await waitFor(() => expect(pageTitleSpan('Zebra')).toBeInTheDocument())
      expect(screen.queryByTestId('page-browser-error-state')).not.toBeInTheDocument()
    })

    it('keeps the search text when the view remounts, as opening a result and going back does', async () => {
      const user = userEvent.setup()
      stubPageRowInvoke(mockedInvoke, {
        list_pages_with_metadata: () =>
          pageList([
            makePage({ id: 'P1', content: 'Meeting notes' }),
            makePage({ id: 'P2', content: 'Shopping list' }),
          ]),
      })

      const { unmount } = render(<PageBrowser />)
      await screen.findByText('Shopping list')
      await user.type(screen.getByPlaceholderText('Search pages...'), 'Meeting')
      unmount()

      render(<PageBrowser />)

      expect(screen.getByPlaceholderText('Search pages...')).toHaveValue('Meeting')
      expect(await screen.findByText('Meeting')).toBeInTheDocument()
      expect(pageTitleSpan('Shopping list')).not.toBeInTheDocument()
    })

    it('search filters namespaced pages and expands matching ancestors', async () => {
      const user = userEvent.setup()
      stubPageRowInvoke(mockedInvoke, {
        list_pages_with_metadata: () =>
          pageList([
            makePage({ id: 'P1', content: 'work/project-a' }),
            makePage({ id: 'P2', content: 'work/project-b' }),
            makePage({ id: 'P3', content: 'personal/journal' }),
          ]),
      })

      render(<PageBrowser />)

      await screen.findByText('project-a')

      const searchInput = screen.getByPlaceholderText('Search pages...')
      await user.type(searchInput, 'project-a')

      // Matching page should be visible (the grid, not the create row above it)
      const grid = screen.getByRole('grid')
      expect(within(grid).getByText(/project-a/)).toBeInTheDocument()
      // Ancestor folder should be visible
      expect(within(grid).getByText('work')).toBeInTheDocument()
      // Non-matching pages should not be visible
      expect(screen.queryByText('project-b')).not.toBeInTheDocument()
      expect(screen.queryByText('journal')).not.toBeInTheDocument()
      expect(screen.queryByText('personal')).not.toBeInTheDocument()
    })

    it('search with no matches shows empty state', async () => {
      const user = userEvent.setup()
      stubPageRowInvoke(mockedInvoke, {
        list_pages_with_metadata: () =>
          pageList([makePage({ id: 'P1', content: 'Meeting notes' })]),
      })

      render(<PageBrowser />)

      await screen.findByText('Meeting notes')

      const searchInput = screen.getByPlaceholderText('Search pages...')
      await user.type(searchInput, 'zzz-nonexistent')

      expect(screen.queryByText('Meeting notes')).not.toBeInTheDocument()
      expect(screen.getByText('No matching pages')).toBeInTheDocument()
    })

    it('search is case-insensitive', async () => {
      const user = userEvent.setup()
      stubPageRowInvoke(mockedInvoke, {
        list_pages_with_metadata: () =>
          pageList([makePage({ id: 'P1', content: 'Meeting Notes' })]),
      })

      render(<PageBrowser />)

      await screen.findByText('Meeting Notes')

      const searchInput = screen.getByPlaceholderText('Search pages...')
      await user.type(searchInput, 'meeting')

      expect(pageTitleSpan('Meeting Notes')).toBeInTheDocument()
    })

    // Unicode-aware filter regression tests. Plain
    // `.toLowerCase().includes(...)` fails these cases; the filter
    // now delegates to `matchesSearchFolded` in `@/lib/fold-for-search`.

    it('search matches Turkish İstanbul when query is lowercase istanbul', async () => {
      const user = userEvent.setup()
      stubPageRowInvoke(mockedInvoke, {
        list_pages_with_metadata: () =>
          pageList([
            makePage({ id: 'P1', content: 'İstanbul' }),
            makePage({ id: 'P2', content: 'Ankara' }),
          ]),
      })

      render(<PageBrowser />)
      await screen.findByText('İstanbul')

      const searchInput = screen.getByPlaceholderText('Search pages...')
      await user.type(searchInput, 'istanbul')

      expect(pageTitleSpan('İstanbul')).toBeInTheDocument()
      expect(screen.queryByText('Ankara')).not.toBeInTheDocument()
    })

    it('search matches German Straße when query is ASCII strasse', async () => {
      const user = userEvent.setup()
      stubPageRowInvoke(mockedInvoke, {
        list_pages_with_metadata: () =>
          pageList([
            makePage({ id: 'P1', content: 'Straße' }),
            makePage({ id: 'P2', content: 'München' }),
          ]),
      })

      render(<PageBrowser />)
      await screen.findByText('Straße')

      const searchInput = screen.getByPlaceholderText('Search pages...')
      await user.type(searchInput, 'strasse')

      expect(pageTitleSpan('Straße')).toBeInTheDocument()
      expect(screen.queryByText('München')).not.toBeInTheDocument()
    })

    it('search matches accented café when query omits the accent', async () => {
      const user = userEvent.setup()
      stubPageRowInvoke(mockedInvoke, {
        list_pages_with_metadata: () =>
          pageList([
            makePage({ id: 'P1', content: 'café meeting' }),
            makePage({ id: 'P2', content: 'lunch' }),
          ]),
      })

      render(<PageBrowser />)
      await screen.findByText('café meeting')

      const searchInput = screen.getByPlaceholderText('Search pages...')
      await user.type(searchInput, 'cafe')

      expect(pageTitleSpan('café meeting')).toBeInTheDocument()
      expect(screen.queryByText('lunch')).not.toBeInTheDocument()
    })

    it('clearing search shows all pages again', async () => {
      const user = userEvent.setup()
      stubPageRowInvoke(mockedInvoke, {
        list_pages_with_metadata: () =>
          pageList([
            makePage({ id: 'P1', content: 'Meeting notes' }),
            makePage({ id: 'P2', content: 'Shopping list' }),
          ]),
      })

      render(<PageBrowser />)

      await screen.findByText('Meeting notes')

      const searchInput = screen.getByPlaceholderText('Search pages...')
      await user.type(searchInput, 'Meeting')

      expect(screen.queryByText('Shopping list')).not.toBeInTheDocument()

      await user.clear(searchInput)

      expect(screen.getByText('Meeting notes')).toBeInTheDocument()
      expect(screen.getByText('Shopping list')).toBeInTheDocument()
    })

    // -----------------------------------------------------------------
    // Alias-resolution stale-fetch guard. When a slow
    // promise resolves AFTER a newer query has been issued, the older
    // result must be discarded so `aliasMatchId` reflects the latest
    // query — not the older in-flight one.
    // -----------------------------------------------------------------

    it('alias resolution discards stale promise resolution', async () => {
      const user = userEvent.setup()

      // Two pages: `Apple` (P_APPLE) and `Banana` (P_BANANA). The alias
      // resolver below returns the page id matching the query, with an
      // intentional out-of-order resolution: the older `App` query
      // resolves AFTER the newer `Banana` query.
      type AliasMatch = CommandReturns['resolve_page_by_alias']
      let resolveApp!: (v: AliasMatch) => void
      let resolveBanana!: (v: AliasMatch) => void
      const aliasCalls: string[] = []
      stubPageRowInvoke(mockedInvoke, {
        list_pages_with_metadata: () =>
          pageList([
            makePage({ id: 'P_APPLE', content: 'Apple' }),
            makePage({ id: 'P_BANANA', content: 'Banana' }),
          ]),
        resolve_page_by_alias: (args) => {
          const query = args['alias'] as string | undefined
          aliasCalls.push(query ?? '')
          if (query === 'App') {
            return new Promise<AliasMatch>((resolve) => {
              resolveApp = resolve
            })
          }
          if (query === 'Banana') {
            return new Promise<AliasMatch>((resolve) => {
              resolveBanana = resolve
            })
          }
          return null
        },
      })

      render(<PageBrowser />)
      await screen.findByText('Apple')

      const searchInput = screen.getByPlaceholderText('Search pages...')

      // Type the first (stale) query.
      await user.type(searchInput, 'App')
      await waitFor(() => {
        expect(aliasCalls.includes('App')).toBe(true)
      })

      // Replace it with a newer query — this fires a second IPC and
      // increments `aliasReqIdRef`, marking the in-flight `App` promise
      // as stale.
      await user.clear(searchInput)
      await user.type(searchInput, 'Banana')
      await waitFor(() => {
        expect(aliasCalls.includes('Banana')).toBe(true)
      })

      // Resolve the newer query first → this is the truthy result and
      // should set `aliasMatchId` to `P_BANANA`.
      await act(async () => {
        resolveBanana(['P_BANANA', 'Banana'])
      })

      // Now resolve the OLDER `App` query with `P_APPLE`. Without the
      // stale-fetch guard this would overwrite `aliasMatchId` and the
      // `App` page would briefly be highlighted in the filtered list,
      // which is impossible because the search input no longer contains
      // `App`. With the guard, the old result is discarded.
      await act(async () => {
        resolveApp(['P_APPLE', 'Apple'])
      })

      // After both promises settle, the live filter still reads
      // `Banana`, so only `Banana` is visible. The stale `Apple` match
      // never leaks through.
      expect(pageTitleSpan('Banana')).toBeInTheDocument()
      expect(screen.queryByText('Apple')).not.toBeInTheDocument()
    })
  })
  describe('keys in the search box', () => {
    const SEARCH = 'Search pages...'

    function renderPages(
      pages: Array<[id: string, content: string]>,
      paging: Partial<PageList> = {},
    ) {
      stubPageRowInvoke(mockedInvoke, {
        list_pages_with_metadata: () =>
          pageList(
            pages.map(([id, content]) => makePage({ id, content })),
            paging,
          ),
      })
      const onPageSelect = vi.fn()
      render(<PageBrowser onPageSelect={onPageSelect} />)
      return { user: userEvent.setup(), onPageSelect }
    }

    it('Enter opens the first page found, and the arrows choose another while typing goes on', async () => {
      const { user, onPageSelect } = renderPages([
        ['P1', 'Shopping list'],
        ['P2', 'Meeting agenda'],
        ['P3', 'Meeting notes'],
      ])
      await screen.findByText('Shopping list')
      const search = screen.getByPlaceholderText(SEARCH)

      await user.type(search, 'meet{Enter}')
      expect(onPageSelect).toHaveBeenLastCalledWith('P2', 'Meeting agenda')

      // The first shows the cursor on the first page found.
      await user.keyboard('{ArrowDown}{ArrowDown}')
      expect(search).toHaveFocus()
      const row = document.getElementById(search.getAttribute('aria-activedescendant') ?? '')
      expect(row).toHaveTextContent('Meeting notes')
      await user.keyboard('{Enter}')
      expect(onPageSelect).toHaveBeenLastCalledWith('P3', 'Meeting notes')

      await user.keyboard('ing')
      expect(search).toHaveValue('meeting')
    })

    it('Enter opens the page under a folder row, which has no page to open', async () => {
      const { user, onPageSelect } = renderPages([
        ['P1', 'Shopping list'],
        ['P2', 'work/plan'],
      ])
      await screen.findByText('Shopping list')
      await user.type(screen.getByPlaceholderText(SEARCH), 'plan{Enter}')
      expect(onPageSelect.mock.calls).toEqual([['P2', 'work/plan']])
    })

    it('Enter in the empty box opens a page only once the arrows have chosen it', async () => {
      const { user, onPageSelect } = renderPages([
        ['P1', 'Alpha'],
        ['P2', 'Beta'],
      ])
      await screen.findByText('Alpha')
      await user.click(screen.getByPlaceholderText(SEARCH))
      await user.keyboard('{Enter}')
      expect(onPageSelect).not.toHaveBeenCalled()
      await user.keyboard('{ArrowDown}{Enter}')
      expect(onPageSelect.mock.calls).toEqual([['P1', 'Alpha']])
    })

    it('Enter offers to create a page once every page is loaded and none matches', async () => {
      const opened: string[] = []
      const listener = (e: Event) => opened.push((e as CustomEvent<NewPageRequest>).detail.title)
      window.addEventListener(OPEN_NEW_PAGE_DIALOG_EVENT, listener)
      const page2 = deferred<PageList>()
      stubPageRowInvoke(mockedInvoke, {
        list_pages_with_metadata: (args) =>
          args['cursor'] === 'c2'
            ? page2.promise
            : pageList([makePage({ id: 'P1', content: 'Alpha' })], {
                next_cursor: 'c2',
                has_more: true,
                total_count: 2,
              }),
      })
      const user = userEvent.setup()
      render(<PageBrowser />)
      try {
        await screen.findByText('Alpha')
        await user.type(screen.getByPlaceholderText(SEARCH), 'zebra{Enter}')
        expect(opened).toEqual([])

        await act(async () => {
          page2.resolve(pageList([makePage({ id: 'P2', content: 'Beta' })], { total_count: 2 }))
          await page2.promise
        })
        await screen.findByText(t('pageBrowser.noMatches'))
        await user.keyboard('{Enter}')
        expect(opened).toEqual(['zebra'])
      } finally {
        window.removeEventListener(OPEN_NEW_PAGE_DIALOG_EVENT, listener)
      }
    })
  })
  describe('SearchInput clear button', () => {
    it('filter-search input shows clear button when non-empty and clearing restores full list', async () => {
      const user = userEvent.setup()
      stubPageRowInvoke(mockedInvoke, {
        list_pages_with_metadata: () =>
          pageList([
            makePage({ id: 'P1', content: 'Meeting notes' }),
            makePage({ id: 'P2', content: 'Shopping list' }),
          ]),
      })

      render(<PageBrowser />)

      await screen.findByText('Meeting notes')

      const searchInput = screen.getByPlaceholderText('Search pages...') as HTMLInputElement
      expect(screen.queryByTestId('search-input-clear')).not.toBeInTheDocument()

      await user.type(searchInput, 'Meeting')
      expect(searchInput.value).toBe('Meeting')
      // Filter applied — non-matching page hidden.
      expect(pageTitleSpan('Shopping list')).not.toBeInTheDocument()

      const clearBtn = screen.getByTestId('search-input-clear')
      expect(clearBtn).toBeInTheDocument()

      await user.click(clearBtn)
      expect(searchInput.value).toBe('')
      expect(screen.queryByTestId('search-input-clear')).not.toBeInTheDocument()
      // Filter cleared — both pages are visible again.
      expect(screen.getByText('Meeting notes')).toBeInTheDocument()
      expect(screen.getByText('Shopping list')).toBeInTheDocument()
    })

    it('has no a11y violations when a clear button is visible on the filter input', async () => {
      const user = userEvent.setup()
      stubPageRowInvoke(mockedInvoke, {
        list_pages_with_metadata: () =>
          pageList([makePage({ id: 'P1', content: 'Meeting notes' })]),
      })

      render(<PageBrowser />)
      await screen.findByText('Meeting notes')

      const searchInput = screen.getByPlaceholderText('Search pages...')
      await user.type(searchInput, 'Meet')
      expect(screen.getByTestId('search-input-clear')).toBeInTheDocument()

      // Scope the a11y audit to the SearchInput wrapper containing the
      // visible clear button. The surrounding page-list uses `role="row"`
      // rows containing nested buttons (star / select / delete) which
      // pre-dates this migration and is orthogonal to the SearchInput
      // clear-button affordance under test here. axe cold-load under
      // parallel-worker contention benefits from the waitFor + larger
      // per-test timeout (see AGENTS.md).
      const clearBtn = screen.getByTestId('search-input-clear')
      const searchWrapper = clearBtn.closest('[data-slot="search-input"]') as HTMLElement | null
      expect(searchWrapper).not.toBeNull()

      await waitFor(
        async () => {
          const results = await axe(searchWrapper as HTMLElement)
          expect(results).toHaveNoViolations()
        },
        { timeout: 5000 },
      )
    }, 10000)
  })
  describe('compound filters', () => {
    function metaPage(id: string, content: string): PageList['items'][number] {
      return {
        id,
        blockType: 'page',
        content,
        parentId: null,
        position: null,
        deletedAt: null,
        todoState: null,
        priority: null,
        dueDate: null,
        scheduledDate: null,
        pageId: id,
        lastModifiedAt: null,
        inboundLinkCount: 0,
        childBlockCount: 0,
      }
    }

    /** Pull the `filter.filters` array from the most-recent metadata call. */
    function lastMetadataFilters(): unknown[] {
      const calls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'list_pages_with_metadata')
      const last = calls.at(-1)
      const arg = last?.[1] as { filter?: { filters?: unknown[] } } | undefined
      return arg?.filter?.filters ?? []
    }

    it('threads an Empty page chip into the metadata IPC and clears it on remove', async () => {
      const user = userEvent.setup()
      // P2-D — vary the mock return on the `filters` arg so this exercises
      // one real narrowing case at the React level (not just IPC wiring):
      // unfiltered returns both pages; with an Empty page chip the server reply
      // narrows to the stub page only. (The full filter→SQL semantics are
      // covered backend-side in the Rust suite.)
      stubPageRowInvoke(mockedInvoke, {
        list_pages_with_metadata: (args) => {
          const filters =
            (args['filter'] as { filters?: Array<{ type?: string }> } | undefined)?.filters ?? []
          const hasStub = filters.some((f) => f.type === 'Stub')
          const items = hasStub
            ? [metaPage('P1', 'Apple')]
            : [metaPage('P1', 'Apple'), metaPage('P2', 'Banana')]
          return { items, next_cursor: null, has_more: false, total_count: items.length }
        },
      })

      render(<PageBrowser />)
      // Unfiltered: both pages are present.
      await screen.findByText('Apple')
      expect(screen.getByText('Banana')).toBeInTheDocument()

      // Open the Add-Filter popover and pick the Pages-only "Empty page" filter.
      await user.click(screen.getByRole('button', { name: 'Add filter' }))
      await user.click(await screen.findByText('Empty page'))

      // The IPC should now be called with a Stub primitive.
      await waitFor(() => {
        expect(lastMetadataFilters()).toContainEqual({ type: 'Stub' })
      })

      // The varied mock narrows the result: Banana drops, Apple stays.
      await waitFor(() => {
        expect(screen.queryByText('Banana')).not.toBeInTheDocument()
      })
      expect(screen.getByText('Apple')).toBeInTheDocument()

      // A chip renders for the active filter.
      expect(screen.getByRole('group', { name: 'Filter: Empty page' })).toBeInTheDocument()

      // Remove the chip → the next IPC call carries no filters and the
      // narrowed-out page returns.
      await user.click(screen.getByRole('button', { name: 'Remove filter Empty page' }))
      await waitFor(() => {
        expect(lastMetadataFilters()).toEqual([])
      })
      await screen.findByText('Banana')
    })

    it('renders the no-match state (not the empty-space state) when a chip narrows to zero', async () => {
      // P0-B — with an empty text box but an active chip, a zero-row
      // server reply must render the "No matching pages" no-match state,
      // NOT the "No pages yet / Create your first page" empty-space state
      // (which falsely tells a user with a full graph it's empty).
      const user = userEvent.setup()
      stubPageRowInvoke(mockedInvoke, {
        list_pages_with_metadata: (args) => {
          const filters =
            (args['filter'] as { filters?: Array<{ type?: string }> } | undefined)?.filters ?? []
          // Unfiltered shows one page so the chip-row (and Add-filter
          // button) are reachable; the Empty page chip narrows to zero rows.
          const items = filters.length > 0 ? [] : [metaPage('P1', 'Apple')]
          return { items, next_cursor: null, has_more: false, total_count: items.length }
        },
      })

      const { container } = render(<PageBrowser />)
      await screen.findByText('Apple')

      // Add an Empty page chip → server returns zero rows.
      await user.click(screen.getByRole('button', { name: 'Add filter' }))
      await user.click(await screen.findByText('Empty page'))

      // The no-match message renders.
      await screen.findByText(t('pageBrowser.noMatches'))

      // The empty-space state is NOT shown.
      expect(screen.queryByText(t('pageBrowser.noPages'))).not.toBeInTheDocument()
      expect(screen.queryByText(t('pageBrowser.createFirst'))).not.toBeInTheDocument()

      // The remove-filter control is present so the user can widen again.
      expect(screen.getByRole('button', { name: 'Remove filter Empty page' })).toBeInTheDocument()

      // a11y audit of the chip-only zero-result view.
      await waitFor(async () => {
        const results = await axe(container)
        expect(results).toHaveNoViolations()
      })
    })

    it('renders the no-match state when a chip beside the default journal chip narrows to zero (#5370)', async () => {
      usePageBrowserFiltersStore.setState({
        filtersBySpace: {
          SPACE_TEST: [
            {
              type: 'PathGlob',
              pattern: '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]',
              exclude: true,
              _addId: 1,
            },
            { type: 'Stub', _addId: 2 },
          ],
        },
        nextAddId: 2,
      })
      stubPageRowInvoke(mockedInvoke, { list_pages_with_metadata: () => emptyPage })

      render(<PageBrowser />)

      await screen.findByText(t('pageBrowser.noMatches'))
      expect(screen.queryByText(t('pageBrowser.noPages'))).not.toBeInTheDocument()
    })

    it('announces filter add and remove in a polite live region', async () => {
      const user = userEvent.setup()
      stubPageRowInvoke(mockedInvoke, {
        list_pages_with_metadata: (args) => {
          const filters =
            (args['filter'] as { filters?: Array<{ type?: string }> } | undefined)?.filters ?? []
          const hasStub = filters.some((f) => f.type === 'Stub')
          const items = hasStub
            ? [metaPage('P1', 'Apple')]
            : [metaPage('P1', 'Apple'), metaPage('P2', 'Banana')]
          return { items, next_cursor: null, has_more: false, total_count: items.length }
        },
      })

      render(<PageBrowser />)
      await screen.findByText('Apple')

      const liveRegion = screen.getByTestId('filter-announcement')
      // Nothing announced before any chip interaction.
      expect(liveRegion).toHaveTextContent('')

      // Add an Empty page chip → "Filter added: Empty page. 1 result."
      await user.click(screen.getByRole('button', { name: 'Add filter' }))
      await user.click(await screen.findByText('Empty page'))
      await waitFor(() => {
        expect(liveRegion).toHaveTextContent(
          t('pageBrowser.filter.announceAdded', { label: 'Empty page' }),
        )
      })
      await waitFor(() => {
        expect(liveRegion).toHaveTextContent(t('pageBrowser.filter.announceResults', { count: 1 }))
      })

      // Remove the chip → "Filter removed: Empty page. 2 results."
      await user.click(screen.getByRole('button', { name: 'Remove filter Empty page' }))
      await waitFor(() => {
        expect(liveRegion).toHaveTextContent(
          t('pageBrowser.filter.announceRemoved', { label: 'Empty page' }),
        )
      })
      await waitFor(() => {
        expect(liveRegion).toHaveTextContent(t('pageBrowser.filter.announceResults', { count: 2 }))
      })
    })
  })
})

// Search or create: a query that names no page offers to create it.
describe('PageBrowser search or create', () => {
  function stubWithPages(aliasMatch: [string, string] | null = null) {
    stubPageRowInvoke(mockedInvoke, {
      list_pages_with_metadata: () =>
        pageList([
          makePage({ id: 'P1', content: 'Meeting notes' }),
          makePage({ id: 'P2', content: 'Shopping list' }),
        ]),
      resolve_page_by_alias: () => aliasMatch,
    })
  }

  async function search(query: string) {
    const user = userEvent.setup()
    const view = render(<PageBrowser />)
    await screen.findByText('Meeting notes')
    await user.type(screen.getByPlaceholderText(t('pageBrowser.searchPlaceholder')), query)
    return { user, view }
  }

  function createRow(name: string) {
    return screen.queryByRole('button', { name: t('pageBrowser.createPageNamed', { name }) })
  }

  it('a query naming no page offers Create page, which opens the dialog pre-filled', async () => {
    stubWithPages()
    const opened: string[] = []
    const listener = (e: Event) => opened.push((e as CustomEvent<NewPageRequest>).detail.title)
    window.addEventListener(OPEN_NEW_PAGE_DIALOG_EVENT, listener)
    try {
      const { user, view } = await search('  Meeting  ')
      const row = createRow('Meeting')
      expect(row).toBeInTheDocument()
      // It comes after the results.
      expect(
        (row as HTMLElement).compareDocumentPosition(pageTitleSpan('Meeting notes') as Element),
      ).toBe(Node.DOCUMENT_POSITION_PRECEDING)
      expect(await axe(view.container)).toHaveNoViolations()

      await user.click(row as HTMLElement)
    } finally {
      window.removeEventListener(OPEN_NEW_PAGE_DIALOG_EVENT, listener)
    }
    expect(opened).toEqual(['Meeting'])
  })

  it('offers no create row when the query is a page title, ignoring case', async () => {
    stubWithPages()
    await search('meeting NOTES')
    expect(pageTitleSpan('Meeting notes')).toBeInTheDocument()
    expect(createRow('meeting NOTES')).not.toBeInTheDocument()
  })

  it("offers no create row when the query is a page's alias", async () => {
    stubWithPages(['P2', 'Shopping list'])
    await search('groceries')
    await waitFor(() => expect(pageTitleSpan('Shopping list')).toBeInTheDocument())
    expect(createRow('groceries')).not.toBeInTheDocument()
  })

  it('finds a name by its words in any order, not by one of them alone', async () => {
    stubWithPages()
    await search('notes meet')
    expect(pageTitleSpan('Meeting notes')).toBeInTheDocument()
    await waitFor(() => expect(pageTitleSpan('Shopping list')).toBeNull())
    fireEvent.change(screen.getByPlaceholderText(t('pageBrowser.searchPlaceholder')), {
      target: { value: 'notes list' },
    })
    await waitFor(() => expect(pageTitleSpan('Meeting notes')).toBeNull())
  })

  it('offers to open the journal day typed, with a click and with Enter', async () => {
    stubPageRowInvoke(mockedInvoke, {
      list_pages_with_metadata: () => pageList([makePage({ id: 'P1', content: 'Meeting notes' })]),
      resolve_page_by_alias: () => null,
      get_journal_page_by_date: (args) =>
        (args as { date: string }).date === '2026-11-20'
          ? makePage({ id: 'DAY', content: '2026-11-20' })
          : null,
    })
    const onPageSelect = vi.fn()
    const user = userEvent.setup()
    render(<PageBrowser onPageSelect={onPageSelect} />)
    await screen.findByText('Meeting notes')
    const field = screen.getByPlaceholderText(t('pageBrowser.searchPlaceholder'))
    await user.type(field, '2026-11-20')
    await user.click(await screen.findByRole('button', { name: 'Open “Fri, Nov 20, 2026”' }))
    await user.type(field, '{Enter}')
    expect(onPageSelect.mock.calls).toEqual([
      ['DAY', '2026-11-20'],
      ['DAY', '2026-11-20'],
    ])
    expect(createRow('2026-11-20')).not.toBeInTheDocument()

    await user.clear(field)
    await user.type(field, '2026-11-21')
    await waitFor(() => expect(createRow('2026-11-21')).toBeInTheDocument())
  })

  it('offers no create row with an empty query', async () => {
    stubWithPages()
    render(<PageBrowser />)
    await screen.findByText('Meeting notes')
    expect(screen.queryByTestId('page-browser-create-row')).not.toBeInTheDocument()
  })
})
