// @vitest-environment jsdom
// Pinned to jsdom for the same reason as `BacklinkFilterBuilder.test.tsx`: this
// file renders the REAL filter builder, whose "active filters" path crashes
// deep in the runner under happy-dom.

/**
 * #3733 notes 1, 2 and 4 — the reference panel's numbers must never contradict
 * its rows.
 *
 * #3316 item 1 set out to stop the header asserting a count the list does not
 * show. Two reachable states were not covered by it, and are pinned here
 * against the RENDERED output rather than against the query cache, because the
 * cache shape is an implementation detail and the contradiction is what the
 * user sees:
 *
 *  1. The optimistic "Link it" removal decremented `total_count` only. With a
 *     filter active, "Showing {filtered} of {total}" kept counting the row it
 *     had just removed — "Showing 4 of 39" over 3 rows — until the next
 *     refetch healed it.
 *  2. `groupLimit` is part of the query key, so the first expand switched the
 *     observer to an empty cache entry, `totalCount` fell back to 0, and the
 *     header read "No unlinked references" (now a count of 0) over a panel that had just said 12.
 *
 * Note 4 (also #3732 item 1's sibling) is a class-string concern: under
 * windowing `last:border-b-0` matches the last MOUNTED row, so the divider
 * disappears mid-group. jsdom computes no Tailwind, so the class list is the
 * assertion.
 *
 * The virtualizer window is a lever here (`virtualWindow.size`), unlike in
 * `UnlinkedReferences.test.tsx` which lays out every row. The windowing itself
 * is pinned by
 * `src/components/common/__tests__/CollapsibleGroupList.virtualization.test.tsx`.
 */

import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { EnteringIntersectionObserver } from '@/__tests__/helpers/viewport-observer-mocks'
import { mockReactVirtual } from '@/__tests__/mocks/react-virtual'

/** `null` = lay out every row. Set to a number to window. Reset per test. */
const virtualWindow = vi.hoisted(() => ({ size: null as number | null }))
vi.mock('@tanstack/react-virtual', () => mockReactVirtual({ windowSize: () => virtualWindow.size }))

// `listUnlinkedReferences` retired its hand-written wrapper (#4411) —
// `useUnlinkedReferences` dispatches `commands.listUnlinkedReferences`, so the
// spy resolves/rejects with the bare `GroupedBacklinkResponse` and the shim
// below adds the `{ status: 'ok', data }` envelope `unwrap` expects.
const {
  mockEditBlock,
  mockGetPageAliases,
  mockListPropertyDefs,
  mockListPropertyKeys,
  mockListTagsByPrefix,
  mockListUnlinkedReferences,
} = vi.hoisted(() => ({
  mockListPropertyDefs: vi.fn(),
  mockListPropertyKeys: vi.fn(),
  mockListTagsByPrefix: vi.fn(),
  mockListUnlinkedReferences: vi.fn(),
  mockGetPageAliases: vi.fn(),
  mockEditBlock: vi.fn(),
}))

vi.mock('@/lib/bindings', async () => {
  const actual = await vi.importActual<typeof import('@/lib/bindings')>('@/lib/bindings')
  return {
    ...actual,
    commands: {
      ...actual.commands,
      listPropertyKeys: mockListPropertyKeys,
      // The sort's property group, counted by the deferred-load test.
      listPropertyDefs: (...args: unknown[]) => {
        mockListPropertyDefs(...args)
        return Promise.resolve({
          status: 'ok',
          data: { items: [], next_cursor: null, has_more: false, total_count: null },
        })
      },
      listTagsByPrefix: mockListTagsByPrefix,
      listUnlinkedReferences: (...args: unknown[]) =>
        mockListUnlinkedReferences(...args).then((data: unknown) => ({ status: 'ok', data })),
      // #5422 — the collapsed, unfiltered panel asks for the count only: the
      // list stub's limit-1 answer with no groups, read through its
      // implementation so it records no list call.
      countUnlinkedReferences: async (pageId: unknown, scope: unknown) => {
        const listed = await mockListUnlinkedReferences.getMockImplementation()?.(
          pageId,
          null,
          null,
          null,
          1,
          scope,
        )
        return { status: 'ok', data: { ...listed, groups: [], next_cursor: null, has_more: false } }
      },
      getPageAliases: (...args: unknown[]) =>
        mockGetPageAliases(...args).then((data: unknown) => ({ status: 'ok', data })),
      editBlock: (...args: unknown[]) =>
        mockEditBlock(...args).then((data: unknown) => ({ status: 'ok', data })),
    },
  }
})

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock('@/components/pages/PageLink', () => ({
  PageLink: ({ title, children }: { title: string; children?: React.ReactNode }) => (
    <button type="button">{children ?? title}</button>
  ),
}))

import { UnlinkedReferences } from '@/components/backlinks/UnlinkedReferences'
import { TooltipProvider } from '@/components/ui/tooltip'
import { _resetPropertyKeysCacheForTest } from '@/hooks/usePropertyKeysCache'
import type { GroupedBacklinkResponse } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { queryClient } from '@/lib/query-client'
import { useSpaceStore } from '@/stores/space'

const mockedListUnlinked = mockListUnlinkedReferences
const mockedEditBlock = mockEditBlock
const mockedGetPageAliases = mockGetPageAliases

const PAGE_TITLE = 'Alpha'

function makeBlocks(ids: string[]) {
  return ids.map((id, i) => ({
    id,
    block_type: 'content' as const,
    content: `${PAGE_TITLE} mention ${id}`,
    parent_id: 'P1',
    position: i,
    deleted_at: null,
    todo_state: null,
    priority: null,
    due_date: null,
    scheduled_date: null,
    page_id: null,
  }))
}

function makeResponse(opts: { ids: string[]; total: number; filtered: number }) {
  return {
    groups: [{ page_id: 'P1', page_title: 'Page One', blocks: makeBlocks(opts.ids) }],
    next_cursor: null,
    has_more: false,
    total_count: opts.total,
    filtered_count: opts.filtered,
    truncated: false,
  }
}

beforeEach(() => {
  // #5415 — every space-scoped IPC carries the active space.
  useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
  vi.clearAllMocks()
  // The panel fetches once it nears the viewport (#5445); here it is always on screen.
  vi.stubGlobal('IntersectionObserver', EnteringIntersectionObserver)
  virtualWindow.size = null
  queryClient.clear()
  _resetPropertyKeysCacheForTest()
  mockListTagsByPrefix.mockResolvedValue({ status: 'ok', data: [] })
  mockListPropertyKeys.mockResolvedValue({ status: 'ok', data: [] })
  mockedGetPageAliases.mockResolvedValue([])
  mockedEditBlock.mockResolvedValue({
    id: 'B1',
    block_type: 'content',
    content: '',
    parent_id: 'P1',
    position: 0,
    deleted_at: null,
    todo_state: null,
    priority: null,
    due_date: null,
    scheduled_date: null,
    page_id: null,
    op_refs: [],
  } as never)
})

function renderPanel() {
  return render(
    <TooltipProvider>
      <UnlinkedReferences pageId="PAGE1" pageTitle={PAGE_TITLE} />
    </TooltipProvider>,
  )
}

/** Rows currently committed to the DOM. */
function rowCount(container: HTMLElement): number {
  return container.querySelectorAll('.unlinked-reference-item').length
}

/**
 * The `filtered`/`total` pair the panel is currently ASSERTING, read back out
 * of the rendered aria-live line rather than out of the cache.
 */
function shownCounts(): { filtered: number; total: number } {
  const line = screen.getByText(/Showing \d+ of \d+/)
  const m = /Showing (\d+) of (\d+)/.exec(line.textContent ?? '')
  if (!m) throw new Error(`unparsable count line: ${line.textContent}`)
  return { filtered: Number(m[1]), total: Number(m[2]) }
}

async function expand(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: /^Incoming mentions/ }))
}

/** Drive the REAL BacklinkFilterBuilder to apply a BlockType filter. */
async function applyBlockTypeFilter(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: /Add filter/i }))
  // The add-filter row is lazy (#5441).
  await user.selectOptions(await screen.findByLabelText('Filter category'), 'type')
  await user.selectOptions(screen.getByLabelText('Block type value'), 'page')
  await user.click(screen.getByRole('button', { name: /Apply filter/i }))
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('UnlinkedReferences — the count must agree with the rows', () => {
  // #3733 note 1.
  it('"Link it" under an active filter leaves "Showing N of M" agreeing with the rows', async () => {
    const user = userEvent.setup()
    // Any refetch answers with each linked row gone, as the backend would.
    mockedListUnlinked.mockImplementation(async (_pageId, filters) => {
      const linked = mockedEditBlock.mock.calls.length
      return filters
        ? makeResponse({
            ids: ['B1', 'B2', 'B3', 'B4'].slice(linked),
            total: 40 - linked,
            filtered: 4 - linked,
          })
        : makeResponse({ ids: ['B1'], total: 40 - linked, filtered: 40 - linked })
    })

    const { container } = renderPanel()
    await expand(user)
    await applyBlockTypeFilter(user)

    await waitFor(() => {
      expect(rowCount(container)).toBe(4)
    })
    expect(shownCounts()).toEqual({ filtered: 4, total: 40 })

    // Link the first row away.
    await user.click(screen.getAllByRole('button', { name: /^Link it:/i })[0] as HTMLElement)

    await waitFor(() => {
      expect(rowCount(container)).toBe(3)
    })
    // THE property: the number the panel asserts is the number of rows it shows.
    const shown = shownCounts()
    expect(shown.filtered).toBe(rowCount(container))
    // …and the unfiltered total still drops by exactly one.
    expect(shown).toEqual({ filtered: 3, total: 39 })
  })

  // #3733 note 2.
  it('expanding does not flash a count of 0 over a known count', async () => {
    const user = userEvent.setup()
    let releaseExpanded: ((v: GroupedBacklinkResponse) => void) | undefined
    mockedListUnlinked.mockImplementation(async (_pageId, _filters, _sort, _cursor, limit) => {
      // The collapsed panel's count (#5422) is this limit-1 answer's counts;
      // expanding re-keys the query to the full page.
      if (Number(limit) === 1) return makeResponse({ ids: ['B1'], total: 12, filtered: 12 })
      return new Promise<GroupedBacklinkResponse>((resolve) => {
        releaseExpanded = resolve
      })
    })

    renderPanel()

    const twelve = `${t('unlinkedRefs.panelLabel')} 12`
    await screen.findByRole('button', { name: twelve })

    await expand(user)

    // The expand fetch is in flight — the count was already known, so nothing
    // may claim there are none.
    await waitFor(() => {
      expect(mockedListUnlinked).toHaveBeenCalledWith(
        expect.anything(),
        null,
        null,
        null,
        20,
        expect.anything(),
      )
    })
    expect(
      screen.queryByRole('button', { name: `${t('unlinkedRefs.panelLabel')} 0` }),
    ).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: twelve })).toBeInTheDocument()

    releaseExpanded?.(makeResponse({ ids: ['B1', 'B2'], total: 12, filtered: 12 }))
    await waitFor(() => {
      expect(screen.getByRole('button', { name: new RegExp(twelve, 'i') })).toBeInTheDocument()
    })
  })

  // #3738 note 1 — the count carry across the `groupLimit` re-key also spans a
  // FAILED expand (`data` is `undefined` for an errored key exactly as it is for
  // a pending one), so the panel no longer vanishes on a failed expand. Keeping
  // it is the deliberate choice — a panel that disappears under the click that
  // opened it, leaving only a toast, is worse. What it must not do is pair the
  // carried count with an empty-state that claims there is nothing there.
  describe('a failed expand', () => {
    /** Collapsed fetch succeeds with a count; the expanded one rejects. */
    function mockFailingExpand() {
      mockedListUnlinked.mockImplementation(async (_pageId, _filters, _sort, _cursor, limit) => {
        if (Number(limit) === 1) return makeResponse({ ids: ['B1'], total: 12, filtered: 12 })
        throw new Error('expand failed')
      })
    }

    it('keeps the measured count and says the load failed, rather than "no results"', async () => {
      const user = userEvent.setup()
      mockFailingExpand()

      renderPanel()
      const twelve = `${t('unlinkedRefs.panelLabel')} 12`
      await screen.findByRole('button', { name: new RegExp(twelve, 'i') })

      await expand(user)

      // The error card and the loading placeholder are the SAME DOM node:
      // `ListViewState` returns a bare <div> in one slot for both the skeleton
      // and `empty`, so React patches that element in place instead of swapping
      // it. A handle captured the moment `data-testid` appears therefore reads
      // back as "Loading…" (testid gone) if the panel re-enters loading before
      // the assertion runs — which is how this reddened on CI, under a
      // graph-structure bump leaked from the "Link it" test (`src/test-setup.ts`
      // now disarms the counters between tests). Wait for the settled TEXT,
      // re-querying each time; no explicit timeout, the suite's 8 s
      // `asyncUtilTimeout` already covers a loaded box.
      await waitFor(() =>
        expect(screen.getByTestId('list-error-state')).toHaveTextContent(
          t('unlinkedRefs.loadFailed'),
        ),
      )
      expect(screen.getByTestId('list-error-state')).toHaveAttribute('role', 'alert')
      expect(screen.getByRole('button', { name: t('action.retry') })).toBeInTheDocument()
      // THE property: the panel never asserts an emptiness nobody measured.
      expect(screen.queryByText(t('unlinkedRefs.noResults'))).not.toBeInTheDocument()
      // …and the count it did measure is still the one on the header.
      expect(screen.getByRole('button', { name: new RegExp(twelve, 'i') })).toBeInTheDocument()
    })

    it('reports the failed expand once, in its alert and not as a toast', async () => {
      const { toast } = await import('sonner')
      const user = userEvent.setup()
      mockFailingExpand()

      renderPanel()
      await screen.findByRole('button', {
        name: new RegExp(`${t('unlinkedRefs.panelLabel')} 12`, 'i'),
      })
      await expand(user)

      await waitFor(() =>
        expect(screen.getByTestId('list-error-state')).toHaveTextContent(
          t('unlinkedRefs.loadFailed'),
        ),
      )
      expect(toast.error).not.toHaveBeenCalled()
    })

    it('Retry re-runs the fetch and the rows arrive', async () => {
      const user = userEvent.setup()
      let expandFails = true
      mockedListUnlinked.mockImplementation(async (_pageId, _filters, _sort, _cursor, limit) => {
        if (Number(limit) === 1) return makeResponse({ ids: ['B1'], total: 12, filtered: 12 })
        if (expandFails) throw new Error('expand failed')
        return makeResponse({ ids: ['B1', 'B2'], total: 12, filtered: 12 })
      })

      const { container } = renderPanel()
      await screen.findByRole('button', {
        name: new RegExp(`${t('unlinkedRefs.panelLabel')} 12`, 'i'),
      })
      await expand(user)
      await screen.findByTestId('list-error-state')

      expandFails = false
      await user.click(screen.getByRole('button', { name: t('action.retry') }))

      await waitFor(() => {
        expect(rowCount(container)).toBe(2)
      })
      expect(screen.queryByTestId('list-error-state')).not.toBeInTheDocument()
    })
  })

  // #3738 note 8 — the optimistic "Link it" removal rewrote only the
  // currently-keyed cache entry, so the collapsed (limit-1) entry kept the
  // pre-link count. Collapsing the panel re-keys onto that entry, so the header
  // ticked back up until the refetch landed.
  it('"Link it" while expanded also decrements the collapsed panel\'s count', async () => {
    const user = userEvent.setup()
    let collapsedFetches = 0
    let releaseCollapsed: (() => void) | undefined
    mockedListUnlinked.mockImplementation(async (_pageId, _filters, _sort, _cursor, limit) => {
      if (Number(limit) === 1) {
        collapsedFetches += 1
        if (collapsedFetches === 1) return makeResponse({ ids: ['B1'], total: 40, filtered: 40 })
        await new Promise<void>((resolve) => {
          releaseCollapsed = resolve
        })
        return makeResponse({ ids: ['B1'], total: 39, filtered: 39 })
      }
      return makeResponse({ ids: ['B1', 'B2'], total: 40, filtered: 40 })
    })

    const { container } = renderPanel()
    const forty = `${t('unlinkedRefs.panelLabel')} 40`
    await screen.findByRole('button', { name: new RegExp(forty, 'i') })

    await expand(user)
    await waitFor(() => {
      expect(rowCount(container)).toBe(2)
    })

    await user.click(screen.getAllByRole('button', { name: /^Link it:/i })[0] as HTMLElement)

    const thirtyNine = `${t('unlinkedRefs.panelLabel')} 39`
    await screen.findByRole('button', { name: new RegExp(thirtyNine, 'i') })

    // Collapse: the panel re-keys onto the limit-1 entry and reads it again.
    await user.click(screen.getByRole('button', { name: new RegExp(thirtyNine, 'i') }))
    await waitFor(() => {
      expect(rowCount(container)).toBe(0)
    })
    await waitFor(() => {
      expect(collapsedFetches).toBe(2)
    })

    // Until that read lands, the header renders the cached entry.
    expect(screen.getByRole('button', { name: new RegExp(thirtyNine, 'i') })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: new RegExp(forty, 'i') })).not.toBeInTheDocument()
    await act(async () => releaseCollapsed?.())
  })

  // #3733 note 4 / #3732's sibling concern.
  describe('row divider under windowing', () => {
    it('keeps the divider on the last MOUNTED row when the group continues', async () => {
      const user = userEvent.setup()
      virtualWindow.size = 3
      mockedListUnlinked.mockResolvedValue(
        makeResponse({ ids: ['B1', 'B2', 'B3', 'B4', 'B5'], total: 5, filtered: 5 }),
      )

      const { container } = renderPanel()
      await expand(user)
      await waitFor(() => {
        expect(rowCount(container)).toBe(3)
      })

      const rows = container.querySelectorAll('.unlinked-reference-item')
      const lastMounted = [...rows].at(-1) as HTMLElement
      expect(lastMounted.getAttribute('data-backlink-item')).toBe('B3')
      expect(lastMounted).toHaveClass('border-b')
      expect(lastMounted).not.toHaveClass('border-b-0')
      // The `last:` variant would resolve against the WINDOW, so it must be gone.
      expect(lastMounted.className).not.toMatch(/(?:^|\s)last:border-b-0(?:\s|$)/)
    })

    it('drops the divider on the real last row of the group', async () => {
      const user = userEvent.setup()
      mockedListUnlinked.mockResolvedValue(
        makeResponse({ ids: ['B1', 'B2', 'B3'], total: 3, filtered: 3 }),
      )

      const { container } = renderPanel()
      await expand(user)
      await waitFor(() => {
        expect(rowCount(container)).toBe(3)
      })

      expect(container.querySelector('[data-backlink-item="B3"]')).toHaveClass('border-b-0')
      expect(container.querySelector('[data-backlink-item="B2"]')).not.toHaveClass('border-b-0')
    })
  })
})

describe('UnlinkedReferences — the sort loads property definitions on first touch', () => {
  it('expanding the panel lists no property definitions until the sort is opened', async () => {
    const user = userEvent.setup()
    mockedListUnlinked.mockResolvedValue(makeResponse({ ids: ['B1'], total: 1, filtered: 1 }))

    renderPanel()
    await expand(user)
    await screen.findByRole('button', { name: /^Link it:/i })
    expect(mockListPropertyDefs).not.toHaveBeenCalled()

    await user.click(screen.getByRole('combobox', { name: 'Sort by' }))
    await waitFor(() => {
      expect(mockListPropertyDefs).toHaveBeenCalledTimes(1)
    })
  })
})
