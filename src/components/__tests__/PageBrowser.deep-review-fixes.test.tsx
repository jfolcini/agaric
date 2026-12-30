// @vitest-environment jsdom
// Split from the PageBrowser.test.tsx monolith. Concern: deep-review
// fixes.

import { invoke } from '@tauri-apps/api/core'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { makeBlockRow } from '@/__tests__/fixtures'
import { mockInvokeCommands, pageRowInvokeFallback } from '@/__tests__/helpers/invoke'
import { type HeldView, savedViewInvokeHandlers } from '@/__tests__/helpers/saved-views'
import { mockReactVirtual } from '@/__tests__/mocks/react-virtual'
import { PageBrowser } from '@/components/PageBrowser'
import type { TagCacheRow } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { usePageBrowserFiltersStore } from '@/stores/pageBrowserFilters'
import { useResolveStore } from '@/stores/resolve'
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
const mockedToastError = vi.mocked(toast.error)
const mockedToastSuccess = vi.mocked(toast.success)

beforeEach(() => {
  vi.clearAllMocks()
  capturedEstimateSizes.length = 0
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
  // Default fallback: resolve_page_by_alias returns null (no alias match)
  mockedInvoke.mockImplementation((cmd: string, args?: unknown) => {
    if (cmd === 'resolve_page_by_alias') return Promise.resolve(null)
    return pageRowInvokeFallback(cmd, args)
  })
})

describe('PageBrowser', () => {
  describe('deep-review fixes', () => {
    beforeEach(() => {
      // Reset the global resolve cache so the tag-name fixture doesn't
      // leak across tests.
      useResolveStore.setState({ cache: new Map(), version: 0, _preloaded: false })
    })

    function metaPage(id: string, content: string) {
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

    // ── #5294 — a saved view's tag chips from another space ─────────────
    // A tag chip holds a tag id, which matches nothing in another space.
    describe('#5294: applying a saved view', () => {
      async function applyTaggedView(listSpaceTags: () => Promise<TagCacheRow[]>): Promise<void> {
        const user = userEvent.setup()
        const held = new Map<string, HeldView>([
          [
            'VIEW_1',
            {
              name: 'Tagged',
              payload: {
                kind: 'pages',
                sort: 'alphabetical',
                filters: [
                  { type: 'Tag', tag: 'TAG_HERE' },
                  { type: 'Tag', tag: 'TAG_ELSEWHERE' },
                ],
              },
              deletedAt: null,
            },
          ],
        ])
        mockedInvoke.mockImplementation(
          mockInvokeCommands(
            {
              ...savedViewInvokeHandlers(held),
              resolve_page_by_alias: () => null,
              list_all_tags_in_space: listSpaceTags,
              list_pages_with_metadata: () => ({
                items: [metaPage('P1', 'Apple')],
                next_cursor: null,
                has_more: false,
                total_count: 1,
              }),
            },
            { fallback: pageRowInvokeFallback },
          ),
        )

        render(<PageBrowser />)
        await screen.findByText('Apple')
        await user.click(await screen.findByTestId('saved-views-trigger'))
        await user.click(
          await screen.findByRole('button', {
            name: t('pageBrowser.savedViews.apply', { name: 'Tagged' }),
          }),
        )
      }

      function appliedTagIds(): string[] {
        return (usePageBrowserFiltersStore.getState().filtersBySpace['SPACE_TEST'] ?? []).flatMap(
          (f) => (f.type === 'Tag' ? [f.tag] : []),
        )
      }

      it('drops the tag chips whose tag is not in the active space', async () => {
        await applyTaggedView(() =>
          Promise.resolve([{ tag_id: 'TAG_HERE', name: 'here', usage_count: 1, updated_at: '' }]),
        )

        await waitFor(() => expect(appliedTagIds()).toEqual(['TAG_HERE']))
      })

      it('applies every chip when the space tags cannot be listed', async () => {
        await applyTaggedView(() => Promise.reject(new Error('backend down')))

        await waitFor(() => expect(appliedTagIds()).toEqual(['TAG_HERE', 'TAG_ELSEWHERE']))
      })

      it('names the applied view on its trigger, with no toast to repeat it', async () => {
        await applyTaggedView(() =>
          Promise.resolve([
            { tag_id: 'TAG_HERE', name: 'here', usage_count: 1, updated_at: '' },
            { tag_id: 'TAG_ELSEWHERE', name: 'elsewhere', usage_count: 1, updated_at: '' },
          ]),
        )

        await waitFor(() =>
          expect(screen.getByTestId('saved-views-trigger')).toHaveTextContent('Tagged'),
        )
        expect(mockedToastSuccess).not.toHaveBeenCalled()
      })

      it('replaces the default journal chip of a space with nothing stored (#5370)', async () => {
        usePageBrowserFiltersStore.setState({ filtersBySpace: {}, nextAddId: 0 })
        await applyTaggedView(() =>
          Promise.resolve([{ tag_id: 'TAG_HERE', name: 'here', usage_count: 1, updated_at: '' }]),
        )

        await waitFor(() =>
          expect(usePageBrowserFiltersStore.getState().filtersBySpace['SPACE_TEST']).toEqual([
            { type: 'Tag', tag: 'TAG_HERE', _addId: 1 },
          ]),
        )
      })
    })

    // ── #3339 — saved-view delete is undoable ───────────────────────────
    // The delete button sits one row-item away from the apply target, so a
    // mis-click offers an Undo besides the Trash.
    it('#3339: deleting a saved view moves it to the Trash and offers an Undo that restores it', async () => {
      const user = userEvent.setup()
      const held = new Map<string, HeldView>([
        [
          'VIEW_1',
          {
            name: 'My view',
            payload: { kind: 'pages', sort: 'alphabetical', filters: [{ type: 'Orphan' }] },
            deletedAt: null,
          },
        ],
      ])
      mockedInvoke.mockImplementation(
        mockInvokeCommands(
          {
            ...savedViewInvokeHandlers(held),
            // What an undo reads again.
            batch_resolve: () => [],
            get_block: () => makeBlockRow({ id: 'VIEW_1', block_type: 'page', content: 'My view' }),
            list_all_tags_in_space: () => [],
            list_spaces: () => useSpaceStore.getState().availableSpaces,
            resolve_page_by_alias: () => null,
            list_pages_with_metadata: () => ({
              items: [metaPage('P1', 'Apple')],
              next_cursor: null,
              has_more: false,
              total_count: 1,
            }),
          },
          { fallback: pageRowInvokeFallback },
        ),
      )

      render(<PageBrowser />)
      await screen.findByText('Apple')

      await user.click(await screen.findByTestId('saved-views-trigger'))
      await user.click(
        await screen.findByRole('button', {
          name: t('pageBrowser.savedViews.delete', { name: 'My view' }),
        }),
      )

      await waitFor(() => {
        expect(mockedToastSuccess).toHaveBeenCalledWith(
          t('pageBrowser.savedViews.deleted', { name: 'My view' }),
          expect.objectContaining({
            action: expect.objectContaining({ label: t('action.undo') }),
          }),
        )
      })

      // The view page is in the Trash…
      expect(held.get('VIEW_1')?.deletedAt).not.toBeNull()

      // …until Undo restores it, the same page and tuple.
      const call = mockedToastSuccess.mock.calls.at(-1)
      const undo = (call?.[1] as { action?: { onClick?: () => void } } | undefined)?.action
      undo?.onClick?.()

      await waitFor(() => expect(held.get('VIEW_1')?.deletedAt).toBeNull())
      expect(await screen.findByTestId('saved-views-trigger')).toBeInTheDocument()
    })

    it('a saved view the space already names is refused with a toast', async () => {
      const user = userEvent.setup()
      mockedInvoke.mockImplementation(
        mockInvokeCommands(
          {
            ...savedViewInvokeHandlers(new Map()),
            resolve_page_by_alias: () => null,
            list_all_pages_in_space: () => [
              {
                id: 'P1',
                content: 'Apple',
                todo_state: null,
                priority: null,
                due_date: null,
                scheduled_date: null,
              },
            ],
            list_pages_with_metadata: () => ({
              items: [metaPage('P1', 'Apple')],
              next_cursor: null,
              has_more: false,
              total_count: 1,
            }),
            create_page_in_space: () => {
              throw new Error('a taken name must not reach the create')
            },
          },
          { fallback: pageRowInvokeFallback },
        ),
      )

      render(<PageBrowser />)
      await screen.findByText('Apple')
      await user.click(await screen.findByTestId('saved-views-trigger'))
      await user.click(
        await screen.findByRole('button', { name: t('pageBrowser.savedViews.saveCurrentView') }),
      )
      await user.type(await screen.findByRole('textbox', { name: 'Name' }), 'apple')
      await user.click(screen.getByRole('button', { name: t('pageBrowser.savedViews.save') }))

      const field = screen.getByRole('textbox', { name: 'Name' })
      await waitFor(() =>
        expect(field).toHaveAccessibleDescription(
          t('pageBrowser.savedViews.nameTaken', { name: 'apple' }),
        ),
      )
      expect(field).toHaveFocus()
      expect(field).toHaveValue('apple')
    })

    it('a saved view named like a date is refused under the name, saying why', async () => {
      const user = userEvent.setup()
      mockedInvoke.mockImplementation(
        mockInvokeCommands(
          {
            ...savedViewInvokeHandlers(new Map()),
            resolve_page_by_alias: () => null,
            list_all_pages_in_space: () => [],
            list_pages_with_metadata: () => ({
              items: [metaPage('P1', 'Apple')],
              next_cursor: null,
              has_more: false,
              total_count: 1,
            }),
            create_page_in_space: () => {
              throw new Error('a date name must not reach the create')
            },
          },
          { fallback: pageRowInvokeFallback },
        ),
      )

      render(<PageBrowser />)
      await screen.findByText('Apple')
      await user.click(await screen.findByTestId('saved-views-trigger'))
      await user.click(
        await screen.findByRole('button', { name: t('pageBrowser.savedViews.saveCurrentView') }),
      )
      await user.type(await screen.findByRole('textbox', { name: 'Name' }), '2031-04-05')
      await user.click(screen.getByRole('button', { name: t('pageBrowser.savedViews.save') }))

      const field = screen.getByRole('textbox', { name: 'Name' })
      await waitFor(() =>
        expect(field).toHaveAccessibleDescription(
          t('pageBrowser.savedViews.nameIsDate', { name: '2031-04-05' }),
        ),
      )
      expect(field).toHaveFocus()
      expect(field).toHaveValue('2031-04-05')
    })

    it('a saved view the backend fails to save is reported', async () => {
      const user = userEvent.setup()
      mockedInvoke.mockImplementation(
        mockInvokeCommands(
          {
            ...savedViewInvokeHandlers(new Map()),
            resolve_page_by_alias: () => null,
            list_all_pages_in_space: () => Promise.reject(new Error('backend down')),
            list_pages_with_metadata: () => ({
              items: [metaPage('P1', 'Apple')],
              next_cursor: null,
              has_more: false,
              total_count: 1,
            }),
          },
          { fallback: pageRowInvokeFallback },
        ),
      )

      render(<PageBrowser />)
      await screen.findByText('Apple')
      await user.click(await screen.findByTestId('saved-views-trigger'))
      await user.click(
        await screen.findByRole('button', { name: t('pageBrowser.savedViews.saveCurrentView') }),
      )
      await user.type(await screen.findByRole('textbox', { name: 'Name' }), 'Fresh')
      await user.click(screen.getByRole('button', { name: t('pageBrowser.savedViews.save') }))

      await waitFor(() =>
        expect(mockedToastError).toHaveBeenCalledWith(t('pageBrowser.savedViews.saveFailed')),
      )
    })

    it('a tag chip shows the resolved tag name, not the raw id', async () => {
      const user = userEvent.setup()
      // Seed the global resolve cache with a tag id → name mapping (tags
      // are preloaded into this cache on boot in production).
      useResolveStore.getState().set('01TAGURGENT', 'urgent', false)
      mockedInvoke.mockImplementation((cmd: string, args?: unknown) => {
        if (cmd === 'resolve_page_by_alias') return Promise.resolve(null)
        if (cmd === 'list_all_tags_in_space')
          return Promise.resolve([
            { tag_id: '01TAGURGENT', name: 'urgent', usage_count: 1, updated_at: null },
          ])
        if (cmd === 'list_pages_with_metadata') {
          return Promise.resolve({
            items: [metaPage('P1', 'Apple')],
            next_cursor: null,
            has_more: false,
            total_count: 1,
          })
        }
        return pageRowInvokeFallback(cmd, args)
      })

      render(<PageBrowser />)
      await screen.findByText('Apple')

      // Add a Tag chip carrying the seeded tag id.
      await user.click(screen.getByRole('button', { name: 'Add filter' }))
      await user.click(await screen.findByText(t('pageBrowser.filter.facetTag')))
      await user.click(await screen.findByRole('option', { name: 'urgent' }))

      // The chip label uses the resolved name ("tag: urgent"), not the id.
      await waitFor(() => {
        expect(
          screen.getByText(t('pageBrowser.filter.summaryTag', { tag: 'urgent' })),
        ).toBeInTheDocument()
      })
      expect(
        screen.queryByText(t('pageBrowser.filter.summaryTag', { tag: '01TAGURGENT' })),
      ).not.toBeInTheDocument()
    })

    it('a page-valued property chip and its removal announcement show the page title', async () => {
      const user = userEvent.setup()
      useResolveStore.getState().set('01PAGEROADMAP', 'Roadmap', false)
      usePageBrowserFiltersStore.setState({
        filtersBySpace: {
          SPACE_TEST: [
            {
              type: 'HasProperty',
              key: 'owner',
              predicate: { type: 'Eq', value: { type: 'Ref', value: '01PAGEROADMAP' } },
              _addId: 1,
            },
          ],
        },
        nextAddId: 1,
      })
      mockedInvoke.mockImplementation(
        mockInvokeCommands(
          {
            resolve_page_by_alias: () => null,
            list_pages_with_metadata: () => ({
              items: [metaPage('P1', 'Apple')],
              next_cursor: null,
              has_more: false,
              total_count: 1,
            }),
          },
          { fallback: pageRowInvokeFallback },
        ),
      )

      render(<PageBrowser />)
      await screen.findByText('Apple')

      const chip = screen.getByRole('group', {
        name: t('pageBrowser.filter.filterGroup', { label: 'owner = Roadmap' }),
      })
      await user.click(
        within(chip).getByRole('button', {
          name: t('pageBrowser.filter.removeFilter', { label: 'owner = Roadmap' }),
        }),
      )
      await waitFor(() =>
        expect(screen.getByTestId('filter-announcement')).toHaveTextContent(
          t('pageBrowser.filter.announceRemoved', { label: 'owner = Roadmap' }),
        ),
      )
    })

    it('an unresolved tag id falls back to the raw id (no broken placeholder)', async () => {
      const user = userEvent.setup()
      mockedInvoke.mockImplementation((cmd: string, args?: unknown) => {
        if (cmd === 'resolve_page_by_alias') return Promise.resolve(null)
        if (cmd === 'list_all_tags_in_space')
          return Promise.resolve([
            { tag_id: '01UNKNOWNTAG', name: 'mystery', usage_count: 1, updated_at: null },
          ])
        if (cmd === 'list_pages_with_metadata') {
          return Promise.resolve({
            items: [metaPage('P1', 'Apple')],
            next_cursor: null,
            has_more: false,
            total_count: 1,
          })
        }
        return pageRowInvokeFallback(cmd, args)
      })

      render(<PageBrowser />)
      await screen.findByText('Apple')

      await user.click(screen.getByRole('button', { name: 'Add filter' }))
      await user.click(await screen.findByText(t('pageBrowser.filter.facetTag')))
      await user.click(await screen.findByRole('option', { name: 'mystery' }))

      // Unresolved → raw id, not the resolve store's `[[…]]` placeholder.
      await waitFor(() => {
        expect(
          screen.getByText(t('pageBrowser.filter.summaryTag', { tag: '01UNKNOWNTAG' })),
        ).toBeInTheDocument()
      })
    })

    // ── count chip + SR count use the DISTINCT matched-page count ──
    it('count chip counts distinct pages, not grouped rows, in a namespaced vault', async () => {
      // Three pages in a folder make four rows; the count chip
      // numerator must report 3 (distinct pages).
      mockedInvoke.mockImplementation((cmd: string, args?: unknown) => {
        if (cmd === 'resolve_page_by_alias') return Promise.resolve(null)
        if (cmd === 'list_pages_with_metadata') {
          return Promise.resolve({
            items: [metaPage('P1', 'work/a'), metaPage('P2', 'work/b'), metaPage('P3', 'work/c')],
            next_cursor: null,
            has_more: false,
            total_count: 3,
          })
        }
        return pageRowInvokeFallback(cmd, args)
      })

      render(<PageBrowser />)
      const chip = await screen.findByTestId('page-browser-count')
      // Unfiltered total form: "3 pages" (countAll). Driven by total_count,
      // unaffected by the grouped-row collapse — kept here as a guardrail.
      expect(chip).toHaveTextContent(t('pageBrowser.countAll', { count: 3 }))
    })

    it('SR result announcement counts distinct pages under a text query', async () => {
      // Three pages in one folder. A free-text query matching all three must
      // announce "3 results", not the row count.
      const user = userEvent.setup()
      mockedInvoke.mockImplementation((cmd: string, args?: unknown) => {
        if (cmd === 'resolve_page_by_alias') return Promise.resolve(null)
        if (cmd === 'list_pages_with_metadata') {
          return Promise.resolve({
            items: [
              metaPage('P1', 'work/alpha'),
              metaPage('P2', 'work/beta'),
              metaPage('P3', 'work/gamma'),
            ],
            next_cursor: null,
            has_more: false,
            total_count: 3,
          })
        }
        return pageRowInvokeFallback(cmd, args)
      })

      render(<PageBrowser />)
      await screen.findByText(t('pageBrowser.countAll', { count: 3 }))

      // Add an Empty page chip so the SR announcement effect arms + appends a
      // result count once the (settled) refetch completes. The text query
      // "work" matches all three loaded pages.
      const searchInput = screen.getByLabelText(t('pageBrowser.searchPlaceholder'))
      await user.type(searchInput, 'work')
      await user.click(screen.getByRole('button', { name: 'Add filter' }))
      await user.click(await screen.findByText('Empty page'))

      const liveRegion = screen.getByTestId('filter-announcement')
      // The settled count appended to the announcement is the DISTINCT
      // matched-page count (3), never the collapsed grouped-row count.
      await waitFor(() => {
        expect(liveRegion).toHaveTextContent(t('pageBrowser.filter.announceResults', { count: 3 }))
      })
    })

    // ── text-query count chip shares a basis (loaded / loaded) ────
    it('text-query count chip uses the loaded count as the denominator', async () => {
      // Server filtered total is 10, but only 2 pages are loaded; a text
      // query narrows the loaded set to 1. The chip must read "1 of 2"
      // (loaded basis), NOT "1 of 10" (mixing loaded numerator with the
      // server total denominator).
      const user = userEvent.setup()
      mockedInvoke.mockImplementation((cmd: string, args?: unknown) => {
        if (cmd === 'resolve_page_by_alias') return Promise.resolve(null)
        if (cmd === 'list_pages_with_metadata') {
          return Promise.resolve({
            items: [metaPage('P1', 'Apple'), metaPage('P2', 'Banana')],
            next_cursor: null,
            has_more: true,
            // Server says there are 10 matching in total (only 2 loaded).
            total_count: 10,
          })
        }
        return pageRowInvokeFallback(cmd, args)
      })

      render(<PageBrowser />)
      await screen.findByText('Apple')

      const searchInput = screen.getByLabelText(t('pageBrowser.searchPlaceholder'))
      await user.type(searchInput, 'Apple')

      await waitFor(() => {
        // 1 matched (Apple) of 2 loaded — both loaded basis.
        expect(screen.getByTestId('page-browser-count')).toHaveTextContent(
          t('pageBrowser.countFiltered', { loaded: 1, total: 2 }),
        )
      })
      // It must NOT pair the loaded numerator with the server total (10).
      expect(screen.getByTestId('page-browser-count')).not.toHaveTextContent(
        t('pageBrowser.countFiltered', { loaded: 1, total: 10 }),
      )
    })

    // ── delete decrements the count chip exactly once ─────────────
    it('deleting a page decrements the count chip by exactly one', async () => {
      const user = userEvent.setup()
      mockedInvoke.mockImplementation((cmd: string, args?: unknown) => {
        if (cmd === 'resolve_page_by_alias') return Promise.resolve(null)
        if (cmd === 'list_pages_with_metadata') {
          return Promise.resolve({
            items: [metaPage('P1', 'Apple'), metaPage('P2', 'Banana')],
            next_cursor: null,
            has_more: false,
            total_count: 2,
          })
        }
        // This arm used to resolve `undefined`, which is
        // indistinguishable from "no mock registered". Model the real
        // `delete_block` response instead.
        if (cmd === 'delete_block') {
          return Promise.resolve({
            block_id: 'P1',
            deleted_at: '2025-01-15T00:00:00Z',
            descendants_affected: 0,
            affected_page_ids: [],
            op_refs: [],
          })
        }
        return pageRowInvokeFallback(cmd, args)
      })

      render(<PageBrowser />)
      await screen.findByText('Apple')
      expect(screen.getByTestId('page-browser-count')).toHaveTextContent(
        t('pageBrowser.countAll', { count: 2 }),
      )

      fireEvent.contextMenu(screen.getByText('Apple'))
      await user.click(await screen.findByRole('menuitem', { name: 'Delete' }))
      await user.click(await screen.findByRole('button', { name: 'Move to Trash' }))

      // Count drops from 2 → 1 (a single decrement, not two). A
      // double-decrement (the earlier in-updater bug under StrictMode)
      // would land on 0.
      await waitFor(() => {
        expect(screen.getByTestId('page-browser-count')).toHaveTextContent(
          t('pageBrowser.countAll', { count: 1 }),
        )
      })
    })

    // ── clear-all announces a dedicated message ───────────────────
    it('clearing all chips announces a single clear-all message', async () => {
      const user = userEvent.setup()
      mockedInvoke.mockImplementation((cmd: string, args?: unknown) => {
        if (cmd === 'resolve_page_by_alias') return Promise.resolve(null)
        if (cmd === 'list_pages_with_metadata') {
          return Promise.resolve({
            items: [metaPage('P1', 'Apple')],
            next_cursor: null,
            has_more: false,
            total_count: 1,
          })
        }
        return pageRowInvokeFallback(cmd, args)
      })

      render(<PageBrowser />)
      await screen.findByText('Apple')

      // Add two chips (Empty page + No links in or out).
      await user.click(screen.getByRole('button', { name: 'Add filter' }))
      await user.click(await screen.findByText('Empty page'))
      await waitFor(() => {
        expect(screen.getByRole('group', { name: 'Filter: Empty page' })).toBeInTheDocument()
      })
      await user.click(screen.getByRole('button', { name: 'Add filter' }))
      await user.click(await screen.findByText('No links in or out'))
      await waitFor(() => {
        expect(
          screen.getByRole('group', { name: 'Filter: No links in or out' }),
        ).toBeInTheDocument()
      })

      const liveRegion = screen.getByTestId('filter-announcement')
      // Clear all → a single dedicated message, NOT a per-chip removal.
      await user.click(screen.getByRole('button', { name: t('filter.clearAll') }))
      await waitFor(() => {
        expect(liveRegion).toHaveTextContent(t('pageBrowser.filter.announceCleared'))
      })
      // It must not announce only the first removed chip.
      expect(liveRegion).not.toHaveTextContent(
        t('pageBrowser.filter.announceRemoved', { label: 'Empty page' }),
      )
    })

    // ── InvalidFilter code surfaces a specific toast ──────────────
    it('an InvalidFilter-coded rejection shows a specific toast, not the generic load-failed one', async () => {
      const user = userEvent.setup()
      mockedInvoke.mockImplementation((cmd: string, args?: unknown) => {
        if (cmd === 'resolve_page_by_alias') return Promise.resolve(null)
        if (cmd === 'list_pages_with_metadata') {
          const filters =
            (args as { filter?: { filters?: Array<{ type?: string }> } } | undefined)?.filter
              ?.filters ?? []
          // An active filter triggers the backend's InvalidFilter rejection.
          if (filters.length > 0) {
            return Promise.reject({
              kind: 'validation',
              code: 'InvalidFilter',
              message: 'disallowed primitive for this surface',
            })
          }
          return Promise.resolve({
            items: [metaPage('P1', 'Apple')],
            next_cursor: null,
            has_more: false,
            total_count: 1,
          })
        }
        return pageRowInvokeFallback(cmd, args)
      })

      render(<PageBrowser />)
      await screen.findByText('Apple')

      // Add a chip → the metadata refetch rejects with InvalidFilter.
      await user.click(screen.getByRole('button', { name: 'Add filter' }))
      await user.click(await screen.findByText('Empty page'))

      // The specific invalid-filter toast fires.
      await waitFor(() => {
        expect(mockedToastError).toHaveBeenCalledWith(t('pageBrowser.filter.invalidFilter'))
      })
      // And NOT the generic load-failed toast (no double-toast).
      expect(mockedToastError).not.toHaveBeenCalledWith(
        expect.stringContaining(t('pageBrowser.loadFailed')),
      )
    })

    // ── a11y — chip row with a resolved tag chip ────────────────────────
    it('has no a11y violations with a resolved tag chip present', async () => {
      const user = userEvent.setup()
      useResolveStore.getState().set('01TAGURGENT', 'urgent', false)
      mockedInvoke.mockImplementation((cmd: string, args?: unknown) => {
        if (cmd === 'resolve_page_by_alias') return Promise.resolve(null)
        if (cmd === 'list_all_tags_in_space')
          return Promise.resolve([
            { tag_id: '01TAGURGENT', name: 'urgent', usage_count: 1, updated_at: null },
          ])
        if (cmd === 'list_pages_with_metadata') {
          return Promise.resolve({
            items: [metaPage('P1', 'Apple')],
            next_cursor: null,
            has_more: false,
            total_count: 1,
          })
        }
        return pageRowInvokeFallback(cmd, args)
      })

      const { container } = render(<PageBrowser />)
      await screen.findByText('Apple')

      await user.click(screen.getByRole('button', { name: 'Add filter' }))
      await user.click(await screen.findByText(t('pageBrowser.filter.facetTag')))
      await user.click(await screen.findByRole('option', { name: 'urgent' }))
      await screen.findByText(t('pageBrowser.filter.summaryTag', { tag: 'urgent' }))

      await waitFor(
        async () => {
          expect(await axe(container)).toHaveNoViolations()
        },
        { timeout: 5000 },
      )
    })
  })
})
