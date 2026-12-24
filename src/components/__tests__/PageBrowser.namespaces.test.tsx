// @vitest-environment jsdom
// Split from the PageBrowser.test.tsx monolith. Concern: the
// pages in folders.

import { invoke } from '@tauri-apps/api/core'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makePage } from '@/__tests__/fixtures'
import { pageList, stubPageRowInvoke } from '@/__tests__/helpers/invoke'
import { uncaughtErrors } from '@/__tests__/helpers/uncaught-errors'
import { mockReactVirtual } from '@/__tests__/mocks/react-virtual'
import { PageBrowser } from '@/components/PageBrowser'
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
const { scrollToOffsetMock } = vi.hoisted(() => ({
  scrollToOffsetMock: vi.fn(),
}))

// Mock @tanstack/react-virtual via the shared helper
// (src/__tests__/mocks/react-virtual.ts) to render all items (jsdom has
// zero-height containers). `onEstimateSize` captures each estimator so the
// size assertions can replay it; `scrollToOffset` uses the hoisted spy so the
// scroll-restoration test can assert it fired with the saved offset
// (PageBrowser pagination UX 2026-05-14).
vi.mock('@tanstack/react-virtual', () =>
  mockReactVirtual({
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

beforeEach(() => {
  vi.clearAllMocks()
  capturedEstimateSizes.length = 0
  scrollToOffsetMock.mockClear()
  // PageBrowser pagination UX — scroll-restoration tests
  // round-trip values through sessionStorage; isolate each test.
  sessionStorage.clear()
  localStorage.removeItem('page-browser-sort')
  localStorage.removeItem('agaric:pages-folded:SPACE_TEST')
  localStorage.removeItem('agaric:pages-folded:SPACE_OTHER')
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
  it('has no a11y violations', async () => {
    stubPageRowInvoke(mockedInvoke, {
      list_pages_with_metadata: () =>
        pageList([makePage({ id: 'P1', content: 'Accessible page' })]),
    })

    const { container } = render(<PageBrowser />)

    // Wait for the rendered page before auditing — wrapping axe() in
    // waitFor() retries the (slow) audit each tick and reliably blows
    // past the 1s default. Direct findByText is the settle signal.
    await screen.findByText('Accessible page')
    const results = await axe(container)
    expect(results).toHaveNoViolations()
  })
  describe('namespaced pages tree view', () => {
    it('renders flat list when no pages have namespaces', async () => {
      stubPageRowInvoke(mockedInvoke, {
        list_pages_with_metadata: () =>
          pageList([
            makePage({ id: 'P1', content: 'First page' }),
            makePage({ id: 'P2', content: 'Second page' }),
          ]),
      })

      render(<PageBrowser />)

      expect(await screen.findByText('First page')).toBeInTheDocument()
      expect(screen.getByText('Second page')).toBeInTheDocument()
      const grid = screen.getByRole('grid')
      const listItems = within(grid)
        .getAllByRole('row')
        .filter((r) => r.hasAttribute('data-page-item'))
      expect(listItems).toHaveLength(2)
    })

    it('renders tree structure for namespaced pages', async () => {
      stubPageRowInvoke(mockedInvoke, {
        list_pages_with_metadata: () =>
          pageList([
            makePage({ id: 'P1', content: 'work/project-a' }),
            makePage({ id: 'P2', content: 'work/project-b' }),
            makePage({ id: 'P3', content: 'personal/journal' }),
          ]),
      })

      render(<PageBrowser />)

      // Namespace folders should appear
      expect(await screen.findByText('work')).toBeInTheDocument()
      expect(screen.getByText('personal')).toBeInTheDocument()

      // Leaf page names should appear (just the segment, not full path)
      expect(screen.getByText('project-a')).toBeInTheDocument()
      expect(screen.getByText('project-b')).toBeInTheDocument()
      expect(screen.getByText('journal')).toBeInTheDocument()
    })

    it('namespace folders are collapsible', async () => {
      const user = userEvent.setup()
      stubPageRowInvoke(mockedInvoke, {
        list_pages_with_metadata: () =>
          pageList([
            makePage({ id: 'P1', content: 'work/project-a' }),
            makePage({ id: 'P2', content: 'work/project-b' }),
          ]),
      })

      render(<PageBrowser />)

      // Wait for tree to render — children should be visible (expanded by default)
      expect(await screen.findByText('project-a')).toBeInTheDocument()
      expect(screen.getByText('project-b')).toBeInTheDocument()

      // Click the "work" folder button to collapse it
      const workFolder = screen.getByText('work')
      await user.click(workFolder)

      // Children should be hidden
      expect(screen.queryByText('project-a')).not.toBeInTheDocument()
      expect(screen.queryByText('project-b')).not.toBeInTheDocument()

      // Folder label still visible
      expect(screen.getByText('work')).toBeInTheDocument()

      // Click again to expand
      await user.click(workFolder)

      // Children should reappear
      expect(screen.getByText('project-a')).toBeInTheDocument()
      expect(screen.getByText('project-b')).toBeInTheDocument()
    })

    it('namespace folders stay collapsible under the default journal chip (#5370)', async () => {
      usePageBrowserFiltersStore.setState({ filtersBySpace: {}, nextAddId: 0 })
      const user = userEvent.setup()
      stubPageRowInvoke(mockedInvoke, {
        list_pages_with_metadata: () =>
          pageList([
            makePage({ id: 'P1', content: 'work/project-a' }),
            makePage({ id: 'P2', content: 'work/project-b' }),
          ]),
      })

      render(<PageBrowser />)

      expect(await screen.findByText('project-a')).toBeInTheDocument()
      expect(
        screen.getByRole('group', { name: 'Filter: Exclude journal pages' }),
      ).toBeInTheDocument()
      await user.click(screen.getByText('work'))
      expect(screen.queryByText('project-a')).not.toBeInTheDocument()
    })

    it('fires onPageSelect with full path when a tree leaf is clicked', async () => {
      const user = userEvent.setup()
      const onPageSelect = vi.fn()
      stubPageRowInvoke(mockedInvoke, {
        list_pages_with_metadata: () =>
          pageList([makePage({ id: 'P1', content: 'work/project-a' })]),
      })

      render(<PageBrowser onPageSelect={onPageSelect} />)

      const leaf = await screen.findByText('project-a')
      await user.click(leaf)

      expect(onPageSelect).toHaveBeenCalledWith('P1', 'work/project-a')
    })

    it('renders hybrid node (page with children) as navigable folder', async () => {
      const user = userEvent.setup()
      const onPageSelect = vi.fn()
      stubPageRowInvoke(mockedInvoke, {
        list_pages_with_metadata: () =>
          pageList([
            makePage({ id: 'P1', content: 'work' }),
            makePage({ id: 'P2', content: 'work/project-a' }),
          ]),
      })

      render(<PageBrowser onPageSelect={onPageSelect} />)

      // "work" should be visible as a clickable name
      const workName = await screen.findByText('work')
      expect(workName).toBeInTheDocument()

      // "project-a" child should be visible (expanded by default)
      expect(screen.getByText('project-a')).toBeInTheDocument()

      // Clicking the "work" name should navigate to the work page
      await user.click(workName)
      expect(onPageSelect).toHaveBeenCalledWith('P1', 'work')
    })

    it('hybrid node can be collapsed to hide children', async () => {
      const user = userEvent.setup()
      stubPageRowInvoke(mockedInvoke, {
        list_pages_with_metadata: () =>
          pageList([
            makePage({ id: 'P1', content: 'work' }),
            makePage({ id: 'P2', content: 'work/project-a' }),
          ]),
      })

      render(<PageBrowser />)

      // Children should be visible initially
      expect(await screen.findByText('project-a')).toBeInTheDocument()

      const chevronBtn = screen.getByRole('button', { name: 'Pages in work' })
      await user.click(chevronBtn)

      // Children should be hidden
      expect(screen.queryByText('project-a')).not.toBeInTheDocument()

      // Folder label still visible
      expect(screen.getByText('work')).toBeInTheDocument()

      // Click again to expand
      await user.click(chevronBtn)
      expect(screen.getByText('project-a')).toBeInTheDocument()
    })

    it('remembers which folders are folded, per space', async () => {
      const user = userEvent.setup()
      stubPageRowInvoke(mockedInvoke, {
        list_pages_with_metadata: () =>
          pageList([
            makePage({ id: 'P1', content: 'work/project-a' }),
            makePage({ id: 'P2', content: 'home/garden' }),
          ]),
      })
      const { unmount } = render(<PageBrowser />)
      await user.click(await screen.findByRole('button', { name: 'work' }))
      expect(screen.queryByText('project-a')).not.toBeInTheDocument()
      unmount()

      const second = render(<PageBrowser />)
      expect(await screen.findByText('garden')).toBeInTheDocument()
      expect(screen.queryByText('project-a')).not.toBeInTheDocument()
      second.unmount()

      useSpaceStore.setState({ currentSpaceId: 'SPACE_OTHER' })
      render(<PageBrowser />)
      expect(await screen.findByText('project-a')).toBeInTheDocument()

      // A switch with the list open: the fold is the new space's.
      act(() => {
        useSpaceStore.setState({ currentSpaceId: 'SPACE_TEST' })
      })
      await waitFor(() => expect(screen.queryByText('project-a')).not.toBeInTheDocument())
      await user.click(screen.getByRole('button', { name: 'work' }))
      expect(screen.getByText('project-a')).toBeInTheDocument()
      act(() => {
        useSpaceStore.setState({ currentSpaceId: 'SPACE_OTHER' })
      })
      await user.click(await screen.findByRole('button', { name: 'home' }))
      act(() => {
        useSpaceStore.setState({ currentSpaceId: 'SPACE_TEST' })
      })
      expect(await screen.findByText('garden')).toBeInTheDocument()
    })

    it('unfolding a folder leaves the other folded ones folded', async () => {
      const user = userEvent.setup()
      stubPageRowInvoke(mockedInvoke, {
        list_pages_with_metadata: () =>
          pageList([
            makePage({ id: 'P1', content: 'work/project-a' }),
            makePage({ id: 'P2', content: 'home/garden' }),
          ]),
      })
      render(<PageBrowser />)
      await user.click(await screen.findByRole('button', { name: 'work' }))
      await user.click(screen.getByRole('button', { name: 'home' }))
      await user.click(screen.getByRole('button', { name: 'work' }))
      expect(screen.getByText('project-a')).toBeInTheDocument()
      expect(screen.queryByText('garden')).not.toBeInTheDocument()
    })

    it('reads no page index for a list with no folder in it', async () => {
      stubPageRowInvoke(mockedInvoke, {
        list_pages_with_metadata: () =>
          pageList([
            makePage({ id: 'P1', content: 'one' }),
            makePage({ id: 'P2', content: 'two' }),
          ]),
      })
      render(<PageBrowser />)
      await screen.findByText('two')
      expect(mockedInvoke).not.toHaveBeenCalledWith('list_all_pages_in_space', expect.anything())
    })

    it('says how many pages a folder holds, over the whole space and not the pages listed', async () => {
      stubPageRowInvoke(mockedInvoke, {
        list_pages_with_metadata: () => pageList([makePage({ id: 'P1', content: 'work/a' })]),
        list_all_pages_in_space: (args) =>
          (args as { scope: { space_id: string } }).scope.space_id === 'SPACE_TEST'
            ? ['work', 'work/a', 'work/b', 'work/deep/c', 'workshop'].map((content, i) =>
                makePage({ id: `P${i + 1}`, content }),
              )
            : [],
      })
      render(<PageBrowser />)
      expect(await screen.findByRole('button', { name: /^work\s*3 pages$/ })).toBeInTheDocument()
    })

    it('Enter on a folder folds it, and on a page in it opens the page', async () => {
      const onPageSelect = vi.fn()
      stubPageRowInvoke(mockedInvoke, {
        list_pages_with_metadata: () =>
          pageList([makePage({ id: 'P1', content: 'work/project-a' })]),
      })
      render(<PageBrowser onPageSelect={onPageSelect} />)
      await screen.findByText('project-a')

      fireEvent.keyDown(document, { key: 'Enter' })
      expect(screen.queryByText('project-a')).not.toBeInTheDocument()
      expect(onPageSelect).not.toHaveBeenCalled()

      fireEvent.keyDown(document, { key: 'Enter' })
      fireEvent.keyDown(document, { key: 'ArrowDown' })
      fireEvent.keyDown(document, { key: 'Enter' })
      expect(onPageSelect.mock.calls).toEqual([['P1', 'work/project-a']])
    })

    it('Enter on a page is no error where nothing opens one', async () => {
      stubPageRowInvoke(mockedInvoke, {
        list_pages_with_metadata: () =>
          pageList([makePage({ id: 'P1', content: 'work/project-a' })]),
      })
      const errors = uncaughtErrors()
      render(<PageBrowser />)
      await screen.findByText('project-a')
      fireEvent.keyDown(document, { key: 'ArrowDown' })
      fireEvent.keyDown(document, { key: 'Enter' })
      expect(errors).toEqual([])
    })

    it('blanks in the search field find nothing, so a folded folder stays folded', async () => {
      const user = userEvent.setup()
      stubPageRowInvoke(mockedInvoke, {
        list_pages_with_metadata: () =>
          pageList([makePage({ id: 'P1', content: 'work/project-a' })]),
      })
      render(<PageBrowser />)
      await screen.findByText('project-a')
      await user.click(screen.getByRole('button', { name: 'work' }))
      await user.type(screen.getByPlaceholderText('Search pages...'), '  ')
      expect(screen.getByRole('button', { name: 'work' })).toHaveAttribute('aria-expanded', 'false')
      expect(screen.queryByText('project-a')).not.toBeInTheDocument()
    })

    it('a search opens a folded folder on its matches, and folds nothing', async () => {
      const user = userEvent.setup()
      stubPageRowInvoke(mockedInvoke, {
        list_pages_with_metadata: () =>
          pageList([
            makePage({ id: 'P1', content: 'work/project-a' }),
            makePage({ id: 'P2', content: 'work/other' }),
          ]),
      })
      render(<PageBrowser />)
      const folder = await screen.findByRole('button', { name: 'work' })
      await user.click(folder)
      expect(screen.queryByText('project-a')).not.toBeInTheDocument()

      await user.type(screen.getByPlaceholderText('Search pages...'), 'project')
      const grid = screen.getByRole('grid')
      expect(within(grid).getByText('project', { selector: 'mark' })).toBeInTheDocument()
      expect(within(grid).getByRole('button', { name: 'work' })).toBeDisabled()
      fireEvent.keyDown(document, { key: 'Enter' })
      await user.clear(screen.getByPlaceholderText('Search pages...'))
      expect(within(grid).getByRole('button', { name: 'work' })).toHaveAttribute(
        'aria-expanded',
        'false',
      )
    })

    it('ticks, bookmarks and deletes a page in a folder from its row', async () => {
      const user = userEvent.setup()
      stubPageRowInvoke(mockedInvoke, {
        list_pages_with_metadata: () =>
          pageList([
            makePage({ id: 'P1', content: 'work/project-a' }),
            makePage({ id: 'P2', content: 'work/project-b' }),
          ]),
      })
      render(<PageBrowser />)
      const row = (await screen.findByText('project-a')).closest('[role="row"]') as HTMLElement
      expect(within(row).getByRole('button', { name: /bookmark page/i })).toBeInTheDocument()
      await user.click(within(row).getByRole('checkbox'))
      expect(within(row).getByRole('checkbox')).toBeChecked()

      fireEvent.contextMenu(screen.getByText('project-a'))
      await user.click(await screen.findByRole('menuitem', { name: 'Delete' }))
      expect(await screen.findByText('Move “work/project-a” to the Trash?')).toBeInTheDocument()
    })
  })
})
