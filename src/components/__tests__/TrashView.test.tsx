/**
 * Tests for TrashView component.
 *
 * Validates:
 *  - Initial load calls listTrash
 *  - Renders block items with restore/purge controls
 *  - Restore passes deleted_at_ref to restoreBlock
 *  - Purge requires explicit confirmation (two-click)
 *  - Cursor-based pagination (load more)
 *  - Empty state rendering
 *  - Multi-select: checkbox renders, click toggles selection
 *  - Shift+Click range selection
 *  - Selection toolbar appears with correct count
 *  - Batch restore calls restoreBlock for each selected
 *  - Batch purge shows confirmation dialog
 *  - Original location breadcrumbs render with parent page title
 *  - Breadcrumbs name a page in the Trash too, and say "a deleted page" when it is gone
 *  - a11y compliance
 */

import { invoke } from '@tauri-apps/api/core'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'

import { emptyPage, makeBlock } from '@/__tests__/fixtures'
import { type TypedInvokeHandlers, deferred, mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { mockReactVirtual } from '@/__tests__/mocks/react-virtual'
import { TrashView } from '@/components/TrashView'
import { invalidateDomains } from '@/hooks/derived-caches'
import type { AppError } from '@/lib/app-error'
import { TOMBSTONE_RETENTION_DAYS } from '@/lib/bindings'
import { matchesSearchFolded } from '@/lib/fold-for-search'
import {
  _resetGraphStructureEventsForTest,
  getGraphStructureKey,
} from '@/lib/graph-structure-events'
import { t } from '@/lib/i18n'
import { MAX_BATCH_BLOCK_IDS } from '@/lib/ipc-helpers'
import { logger } from '@/lib/logger'
import { useNavigationStore } from '@/stores/navigation'
import { keyFor, useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'
import { useTabsStore } from '@/stores/tabs'
import { useUndoStore } from '@/stores/undo'

vi.mock('@/components/RichContentRenderer', () => ({
  renderRichContent: vi.fn((markdown: string) => markdown),
}))

// TrashListView is now virtualized via `@tanstack/react-virtual`.
// jsdom gives the scroll container zero height, so the real
// `useVirtualizer` collapses the window to zero rows and every
// content/row assertion below would see an empty list. Mock the
// virtualizer to lay out all rows (mirrors DonePanel / PageBrowser
// tests) so these existing assertions keep exercising the full list.
vi.mock('@tanstack/react-virtual', () => mockReactVirtual())

vi.mock('@/hooks/useRichContentCallbacks', () => ({
  useRichContentCallbacks: vi.fn(() => ({
    resolveBlockTitle: vi.fn(() => undefined),
    resolveBlockStatus: vi.fn(() => 'active' as const),
    resolveTagName: vi.fn(() => undefined),
    resolveTagStatus: vi.fn(() => 'active' as const),
  })),
  useTagClickHandler: vi.fn(() => vi.fn()),
}))

vi.mock('@/lib/announcer', () => ({
  announce: vi.fn(),
}))

const mockedInvoke = vi.mocked(invoke)

/**
 * Install a COMMAND-KEYED `invoke` implementation for one test.
 *
 * The hand-rolled `mockImplementation` dispatchers this replaced all
 * ended in `return undefined`, which `unwrap` reports as a successful empty
 * response for every command the test forgot to model. Anything unlisted here
 * now fails the test by name instead.
 */
function stubInvoke(handlers: Readonly<TypedInvokeHandlers>) {
  mockedInvoke.mockImplementation(mockInvokeCommands(handlers))
}

/**
 * `list_trash` handler for the chunked-drain tests: page 1 is the one row the
 * view renders, page 2 (reached only by the cursor walk inside
 * `purgeAllDeletedInSpace` / `restoreAllDeletedInSpace`, never loaded by the
 * view) brings the drain to `MAX_BATCH_BLOCK_IDS + 1` ids, i.e. two chunks.
 * Rendering that many rows is what made these tests cost seconds each.
 */
function listTrashWithUnloadedTail(args: Readonly<Record<string, unknown>>) {
  if (args['cursor'] == null) {
    return {
      items: [makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 })],
      next_cursor: 'tail',
      has_more: true,
      total_count: null,
    }
  }
  return {
    items: Array.from({ length: MAX_BATCH_BLOCK_IDS }, (_, i) =>
      makeBlock({ id: `F${i}`, content: `filler ${i}`, deleted_at: 1736899200000 }),
    ),
    next_cursor: null,
    has_more: false,
    total_count: null,
  }
}

/** What is still in the Trash once a purge or restore of all of it failed part way. */
const LEFT_OVER = {
  items: [makeBlock({ id: 'F0', content: 'left over', deleted_at: 1736899200000 })],
  next_cursor: null,
  has_more: false,
  total_count: null,
}

/**
 * Helper: mock invoke to return items on list_trash and empty [] on batch_resolve.
 * Returns the page so callers can reference it.
 */
function mockListAndResolve(items: ReturnType<typeof makeBlock>[], hasMore = false) {
  // `PageResponse` always carries `total_count`; this literal omitted it.
  const page = {
    items,
    next_cursor: hasMore ? 'cursor_next' : null,
    has_more: hasMore,
    total_count: null,
  }
  stubInvoke({
    list_trash: () => page,
    search_trash: (args) => {
      const found = items.filter((b) => matchesSearchFolded(b.content ?? '', String(args['query'])))
      return {
        items: found.map((b) => ({ ...b, inside: null })),
        next_cursor: null,
        has_more: false,
        total_count: found.length,
      }
    },
    batch_resolve: () => [],
    trash_descendant_counts: () => ({}),
  })
  return page
}

beforeEach(() => {
  vi.clearAllMocks()
  useResolveStore.setState({ cache: new Map(), version: 0, _preloaded: false })
  // `useResolveStore.set` keys entries by `${currentSpaceId}::${ulid}`.
  // Pin a deterministic test space so the `cache.get` assertions below
  // can compose the same prefix.
  useSpaceStore.setState({
    currentSpaceId: 'SPACE_TEST',
    availableSpaces: [{ id: 'SPACE_TEST', name: 'Test', accent_color: null }],
    isReady: true,
  })
})

describe('TrashView', () => {
  it('calls listTrash on mount', async () => {
    stubInvoke({
      list_trash: () => emptyPage,
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)

    await waitFor(() => {
      // The IPC carries a canonical `SpaceScope`; the active space
      // ULID is wrapped into `{ kind: 'active', space_id }` by `toSpaceScope`.
      expect(mockedInvoke).toHaveBeenCalledWith('list_trash', {
        cursor: null,
        limit: 50,
        scope: { kind: 'active', space_id: 'SPACE_TEST' },
        includeEmpty: false,
      })
    })
  })

  it('renders empty state when no deleted blocks', async () => {
    stubInvoke({
      list_trash: () => emptyPage,
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)

    expect(
      await screen.findByText(/Nothing in trash\. Deleted items will appear here\./),
    ).toBeInTheDocument()
  })

  it('leads to the edit history, with the bin empty too', async () => {
    const user = userEvent.setup()
    useNavigationStore.setState({ currentView: 'trash' })
    stubInvoke({ list_trash: () => emptyPage, trash_descendant_counts: () => ({}) })
    render(<TrashView />)
    await screen.findByText(/Nothing in trash/)
    expect(screen.getByText(t('trash.editHistoryHint'))).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: t('trash.editHistoryButton') }))
    expect(useNavigationStore.getState().currentView).toBe('history')
  })

  // Space switching is an in-place store update (no route remount), so
  // `staleTime: 0` is what makes returning to a previously-visited space re-hit
  // the backend rather than serving its (possibly stale) cached trash.
  it('refetches trash on returning to a previously-visited space (staleTime: 0)', async () => {
    const callsBySpace: Record<string, number> = {}
    stubInvoke({
      list_trash: (args) => {
        const sid = (args as { scope: { space_id: string } }).scope.space_id
        callsBySpace[sid] = (callsBySpace[sid] ?? 0) + 1
        return { items: [], next_cursor: null, has_more: false, total_count: null }
      },
      batch_resolve: () => [],
      trash_descendant_counts: () => ({}),
    })
    useSpaceStore.setState({
      availableSpaces: [
        { id: 'SPACE_A', name: 'A', accent_color: null },
        { id: 'SPACE_B', name: 'B', accent_color: null },
      ],
      currentSpaceId: 'SPACE_A',
      isReady: true,
    })

    render(<TrashView />)
    await waitFor(() => expect(callsBySpace['SPACE_A']).toBe(1))

    await act(async () => {
      useSpaceStore.setState({ currentSpaceId: 'SPACE_B' })
    })
    await waitFor(() => expect(callsBySpace['SPACE_B']).toBe(1))

    // Return to A: its cached entry is immediately stale, so a background refetch
    // fires (the pre-#2639 cache-hit would have left this at 1).
    await act(async () => {
      useSpaceStore.setState({ currentSpaceId: 'SPACE_A' })
    })
    await waitFor(() => expect(callsBySpace['SPACE_A']).toBe(2))
  })

  it('shows a block trashed elsewhere once the structure domain is invalidated', async () => {
    const items = [makeBlock({ id: 'B1', content: 'trashed here', deleted_at: 1736899200000 })]
    stubInvoke({
      list_trash: () => ({
        items: [...items],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }),
      batch_resolve: () => [],
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)
    expect(await screen.findByText('trashed here')).toBeInTheDocument()

    items.push(makeBlock({ id: 'B2', content: 'trashed elsewhere', deleted_at: 1736899300000 }))
    act(() => invalidateDomains(['structure']))

    expect(await screen.findByText('trashed elsewhere')).toBeInTheDocument()
  })

  it('keeps the empty state, with no skeleton, while a structure change refetches', async () => {
    let release: (() => void) | undefined
    let calls = 0
    stubInvoke({
      list_trash: async () => {
        calls += 1
        if (calls > 1) {
          await new Promise<void>((resolve) => {
            release = resolve
          })
        }
        return emptyPage
      },
      trash_descendant_counts: () => ({}),
    })

    const { container } = render(<TrashView />)
    const empty = await screen.findByText(/Nothing in trash\. Deleted items will appear here\./)

    act(() => invalidateDomains(['structure']))
    await waitFor(() => expect(calls).toBe(2))

    expect(empty).toBeInTheDocument()
    expect(container.querySelector('.trash-view-loading')).toBeNull()
    await act(async () => release?.())
  })

  it('renders deleted blocks with restore and purge buttons', async () => {
    mockListAndResolve([
      makeBlock({ id: 'B1', content: 'deleted item 1', deleted_at: 1736899200000 }),
      makeBlock({ id: 'B2', content: 'deleted item 2', deleted_at: 1736812800000 }),
    ])

    render(<TrashView />)

    // Wait for items to render
    expect(await screen.findByText('deleted item 1')).toBeInTheDocument()
    expect(screen.getByText('deleted item 2')).toBeInTheDocument()

    // Each item should have a restore button
    const restoreBtns = screen.getAllByTestId('trash-restore-btn')
    expect(restoreBtns).toHaveLength(2)

    // Each item should have a purge button
    const purgeBtns = screen.getAllByTestId('trash-purge-btn')
    expect(purgeBtns).toHaveLength(2)
  })

  // One copy each time: the empty state carries the line when no rows do.
  it.each([
    {
      bin: 'a filled',
      items: [makeBlock({ id: 'B1', content: 'item', deleted_at: 1 })],
      shows: 'item',
    },
    { bin: 'an empty', items: [], shows: t('trash.emptyMessage') },
  ])('says in $bin bin how long a deleted item is kept', async ({ items, shows }) => {
    mockListAndResolve(items)
    render(<TrashView />)
    await screen.findByText(shows)

    expect(
      screen.getAllByText(t('trash.retention', { days: TOMBSTONE_RETENTION_DAYS })),
    ).toHaveLength(1)
  })

  it('restore calls restoreBlock with correct deleted_at_ref', async () => {
    const user = userEvent.setup()
    const block = makeBlock({ id: 'B1', content: 'item', deleted_at: 1736942400000 })
    stubInvoke({
      list_trash: () => ({ items: [block], next_cursor: null, has_more: false, total_count: null }),
      batch_resolve: () => [],
      restore_block: () => ({ block_id: 'B1', restored_count: 1, op_refs: [] }),
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)

    const restoreBtn = await screen.findByTestId('trash-restore-btn')
    await user.click(restoreBtn)

    // The second invoke call should be restore_block with the deleted_at_ref
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('restore_block', {
        blockId: 'B1',
        deletedAtRef: 1736942400000,
      })
    })
  })

  it('purge requires two-click confirmation', async () => {
    const user = userEvent.setup()
    const block = makeBlock({ id: 'B1', content: 'to purge', deleted_at: 1736899200000 })
    mockListAndResolve([block])

    render(<TrashView />)

    // First click: should show confirmation, NOT call purge_block
    const purgeBtn = await screen.findByRole('button', { name: /^Delete for good$/i })
    await user.click(purgeBtn)

    // After first click, confirmation dialog should appear
    expect(screen.getByText(/^Delete “.+” for good\?$/)).toBeInTheDocument()

    // Clicking Cancel should close it
    const noBtn = screen.getByRole('button', { name: 'Cancel' })
    await user.click(noBtn)

    expect(screen.queryByText(/^Delete “.+” for good\?$/)).not.toBeInTheDocument()
  })

  it('names the item in plain words before deleting it for good', async () => {
    const user = userEvent.setup()
    mockListAndResolve([
      makeBlock({
        id: 'B1',
        content: '**Call** the [plumber](https://example.com)\nabout the sink',
        todo_state: 'TODO',
        deleted_at: 1736899200000,
      }),
      makeBlock({
        id: 'P1',
        block_type: 'page',
        content: '2025-06-15',
        deleted_at: 1736899200000,
      }),
    ])
    render(<TrashView />)

    const purges = await screen.findAllByRole('button', { name: /^Delete for good$/i })
    await user.click(purges[0] as HTMLElement)
    expect(screen.getByText('Delete “Call the plumber” for good?')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    await user.click(purges[1] as HTMLElement)
    expect(screen.getByText('Delete “Sun, Jun 15, 2025” for good?')).toBeInTheDocument()
  })

  // Destructive dialogs must not confirm on a reflex Enter on open.
  it('reflex Enter on purge dialog dismisses without calling purgeBlock', async () => {
    const user = userEvent.setup()
    const block = makeBlock({ id: 'B1', content: 'to purge', deleted_at: 1736899200000 })
    mockListAndResolve([block])

    render(<TrashView />)

    // Open the destructive purge confirmation.
    const purgeBtn = await screen.findByRole('button', { name: /^Delete for good$/i })
    await user.click(purgeBtn)
    expect(screen.getByText(/^Delete “.+” for good\?$/)).toBeInTheDocument()

    // Cancel is auto-focused for destructive — reflex Enter dismisses.
    await user.keyboard('{Enter}')

    await waitFor(() => {
      expect(screen.queryByText(/^Delete “.+” for good\?$/)).not.toBeInTheDocument()
    })

    // purge_block MUST NOT have been called.
    expect(mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'purge_block')).toHaveLength(0)
  })

  it('pressing Escape dismisses the purge confirmation', async () => {
    const user = userEvent.setup()
    const block = makeBlock({ id: 'B1', content: 'to purge', deleted_at: 1736899200000 })
    mockListAndResolve([block])

    render(<TrashView />)

    // First click: shows confirmation
    const purgeBtn = await screen.findByRole('button', { name: /^Delete for good$/i })
    await user.click(purgeBtn)

    expect(screen.getByText(/^Delete “.+” for good\?$/)).toBeInTheDocument()

    // Press Escape to dismiss
    await user.keyboard('{Escape}')

    expect(screen.queryByText(/^Delete “.+” for good\?$/)).not.toBeInTheDocument()
  })

  it('purge executes once confirmed', async () => {
    useUndoStore.setState({ passedOver: false })
    const user = userEvent.setup()
    const block = makeBlock({ id: 'B1', content: 'to purge', deleted_at: 1736899200000 })
    stubInvoke({
      list_trash: () => ({ items: [block], next_cursor: null, has_more: false, total_count: null }),
      batch_resolve: () => [],
      purge_block: () => ({ block_id: 'B1', purged_count: 1 }),
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)

    // First click shows confirmation
    const purgeBtn = await screen.findByRole('button', { name: /^Delete for good$/i })
    await user.click(purgeBtn)

    // Second click (Yes) executes purge
    const yesBtn = screen.getByRole('button', { name: 'Delete for good' })
    await user.click(yesBtn)

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('purge_block', { blockId: 'B1' })
    })
    expect(useUndoStore.getState().passedOver).toBe(true)
  })

  it("purging a page drops its earlier-trashed blocks' rows too (#5297)", async () => {
    const user = userEvent.setup()
    const page = makeBlock({
      id: 'P1',
      block_type: 'page',
      content: 'Page P',
      deleted_at: 1736899300000,
    })
    const earlier = makeBlock({
      id: 'B1',
      content: 'block B',
      parent_id: 'P1',
      deleted_at: 1736899200000,
    })
    let purged = false
    stubInvoke({
      list_trash: () => ({
        items: purged ? [] : [page, earlier],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }),
      batch_resolve: () => [],
      purge_block: () => {
        // The backend erases the whole subtree, whatever each row's deleted_at.
        purged = true
        return { block_id: 'P1', purged_count: 2 }
      },
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)
    expect(await screen.findByText('block B')).toBeInTheDocument()

    await user.click(
      screen.getAllByRole('button', { name: /^Delete for good$/i })[0] as HTMLElement,
    )
    await user.click(screen.getByRole('button', { name: 'Delete for good' }))

    await waitFor(() => {
      expect(screen.queryByText('block B')).not.toBeInTheDocument()
    })
  })

  it('shows Load More button when has_more is true', async () => {
    mockListAndResolve(
      [makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 })],
      true,
    )

    render(<TrashView />)

    const loadMoreBtn = await screen.findByRole('button', { name: /Load more/i })
    expect(loadMoreBtn).toBeInTheDocument()
  })

  it('loads next page with cursor when Load More is clicked', async () => {
    const user = userEvent.setup()
    const page1 = {
      items: [makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 })],
      next_cursor: 'cursor_page2',
      has_more: true,
      total_count: null,
    }
    const page2 = {
      items: [makeBlock({ id: 'B2', content: 'item 2', deleted_at: 1736812800000 })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    let callCount = 0
    stubInvoke({
      list_trash: () => {
        callCount++
        return callCount === 1 ? page1 : page2
      },
      batch_resolve: () => [],
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)

    const loadMoreBtn = await screen.findByRole('button', { name: /Load more/i })
    await user.click(loadMoreBtn)

    // Second call should use the cursor from page 1
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('list_trash', {
        cursor: 'cursor_page2',
        limit: 50,
        scope: { kind: 'active', space_id: 'SPACE_TEST' },
        includeEmpty: false,
      })
    })

    // Both items should now be rendered
    expect(await screen.findByText('item 1')).toBeInTheDocument()
    expect(screen.getByText('item 2')).toBeInTheDocument()
  })

  it('Load More pressed while the Trash is read again shows the change and the next page', async () => {
    const user = userEvent.setup()
    let content = 'item 1'
    let reading = Promise.resolve()
    stubInvoke({
      list_trash: async ({ cursor }) => {
        const block = cursor
          ? makeBlock({ id: 'B2', content: 'item 2', deleted_at: 1736812800000 })
          : makeBlock({ id: 'B1', content, deleted_at: 1736899200000 })
        await reading
        return {
          items: [block],
          next_cursor: cursor ? null : 'cursor_page2',
          has_more: !cursor,
          total_count: null,
        }
      },
      batch_resolve: () => [],
      trash_descendant_counts: () => ({}),
    })
    render(<TrashView />)
    await screen.findByText('item 1')

    content = 'item 1, edited'
    const read = deferred<void>()
    reading = read.promise
    act(() => invalidateDomains(['structure']))
    await user.click(screen.getByRole('button', { name: /Load more/i }))
    await act(async () => read.resolve())

    expect(await screen.findByText('item 2')).toBeInTheDocument()
    expect(screen.getByText('item 1, edited')).toBeInTheDocument()
  })

  it('Load More keeps the cursor on its row', async () => {
    const user = userEvent.setup()
    const page1 = {
      items: [
        makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 }),
        makeBlock({ id: 'B2', content: 'item 2', deleted_at: 1736812800000 }),
      ],
      next_cursor: 'cursor_page2',
      has_more: true,
      total_count: null,
    }
    const page2 = {
      items: [makeBlock({ id: 'B3', content: 'item 3', deleted_at: 1736726400000 })],
      next_cursor: null,
      has_more: false,
      total_count: null,
    }
    stubInvoke({
      list_trash: (args) => (args['cursor'] == null ? page1 : page2),
      batch_resolve: () => [],
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)
    await screen.findByText('item 1')
    const grid = screen.getByRole('grid')
    await user.keyboard('{ArrowDown}')
    expect(grid).toHaveAttribute('aria-activedescendant', 'trash-item-B2')

    await user.click(screen.getByRole('button', { name: /Load more/i }))
    await screen.findByText('item 3')

    expect(grid).toHaveAttribute('aria-activedescendant', 'trash-item-B2')
  })

  // The shared LoadMoreButton replaced a hand-rolled <Button> that
  // only swapped its label, leaving a screen reader with no busy state.
  it('Load More button reports aria-busy while a page is in flight', async () => {
    const user = userEvent.setup()
    let releasePage2: (() => void) | undefined
    let callCount = 0
    stubInvoke({
      list_trash: async () => {
        callCount++
        if (callCount === 1) {
          return {
            items: [makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 })],
            next_cursor: 'cursor_page2',
            has_more: true,
            total_count: null,
          }
        }
        await new Promise<void>((resolve) => {
          releasePage2 = resolve
        })
        return {
          items: [makeBlock({ id: 'B2', content: 'item 2', deleted_at: 1736812800000 })],
          next_cursor: null,
          has_more: false,
          total_count: null,
        }
      },
      batch_resolve: () => [],
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)

    await user.click(await screen.findByRole('button', { name: /Load more/i }))

    const busyBtn = await screen.findByRole('button', { name: /Loading/i })
    expect(busyBtn).toHaveAttribute('aria-busy', 'true')

    await act(async () => {
      releasePage2?.()
    })
    expect(await screen.findByText('item 2')).toBeInTheDocument()
  })

  it('hides Load More button when no more pages', async () => {
    stubInvoke({
      list_trash: () => emptyPage,
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)

    await screen.findByText(/Nothing in trash\. Deleted items will appear here\./)
    expect(screen.queryByRole('button', { name: /Load more/i })).not.toBeInTheDocument()
  })

  it('removes block from list after successful restore', async () => {
    useUndoStore.setState({ passedOver: false })
    const user = userEvent.setup()
    const block = makeBlock({ id: 'B1', content: 'to restore', deleted_at: 1736899200000 })
    let restored = false
    stubInvoke({
      list_trash: () => ({
        items: restored ? [] : [block],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }),
      batch_resolve: () => [],
      restore_block: () => {
        restored = true
        return { block_id: 'B1', restored_count: 1, op_refs: [] }
      },
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)

    expect(await screen.findByText('to restore')).toBeInTheDocument()

    const restoreBtn = screen.getByTestId('trash-restore-btn')
    await user.click(restoreBtn)

    // Block should be removed from the list
    await waitFor(() => {
      expect(screen.queryByText('to restore')).not.toBeInTheDocument()
    })
    expect(useUndoStore.getState().passedOver).toBe(true)
  })

  // A block trashed before its page lists as its own row, and its
  // restore brings the page back too (the ancestor walk). The page's row
  // must leave the list.
  it('restoring a block that brings its page back drops the page row (#5295)', async () => {
    const user = userEvent.setup()
    const block = makeBlock({
      id: 'B1',
      content: 'block B',
      parent_id: 'P1',
      deleted_at: 1736899200000,
    })
    const page = makeBlock({
      id: 'P1',
      block_type: 'page',
      content: 'Page P',
      deleted_at: 1736899300000,
    })
    let restored = false
    stubInvoke({
      list_trash: () => ({
        items: restored ? [] : [block, page],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }),
      batch_resolve: () => [],
      restore_block: () => {
        restored = true
        return { block_id: 'B1', restored_count: 1, op_refs: [] }
      },
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)
    expect(await screen.findByText('Page P')).toBeInTheDocument()
    await user.click(screen.getAllByTestId('trash-restore-btn')[0] as HTMLElement)

    await waitFor(() => {
      expect(screen.queryByText('Page P')).not.toBeInTheDocument()
    })
    expect(mockedInvoke).toHaveBeenCalledWith('restore_block', {
      blockId: 'B1',
      deletedAtRef: 1736899200000,
    })
  })

  // A restore puts a node and its `[[links]]` back in the graph, so
  // the graph view, the reference panels and the journal badge counts have to
  // refetch. Asserted on a CONTENT block deliberately: links live on ordinary
  // rows, so a bump nested in the page/tag branch above would miss the common
  // case while still passing a page-shaped test.
  it('bumps the graph-structure counter on a restore, content blocks included', async () => {
    const user = userEvent.setup()
    const block = makeBlock({
      id: 'B1',
      content: 'a plain block with a [[Link]]',
      block_type: 'content',
      deleted_at: 1736899200000,
    })
    stubInvoke({
      list_trash: () => ({ items: [block], next_cursor: null, has_more: false, total_count: null }),
      batch_resolve: () => [],
      restore_block: () => ({ block_id: 'B1', restored_count: 1, op_refs: [] }),
      trash_descendant_counts: () => ({}),
    })

    _resetGraphStructureEventsForTest()
    render(<TrashView />)
    await user.click(await screen.findByTestId('trash-restore-btn'))

    await waitFor(() => expect(getGraphStructureKey()).toBe(1))
  })

  // ── Error handling ──────────────────────────────────────────────────

  // This test used to assert the DEFECT: a failed `list_trash` ended
  // with `loading === false` and `blocks === []`, which is byte-identical to an
  // empty trash, so the view painted "Nothing in trash. Deleted items will
  // appear here." over the failure. A user could reasonably read that as "my
  // deleted items were purged", and the only error signal was a ~4s toast.
  it('shows an error state with a retry instead of the empty state on a failed load', async () => {
    stubInvoke({
      list_trash: () => Promise.reject(new Error('DB error')),
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)

    const errorCard = await screen.findByTestId('list-error-state')
    expect(errorCard).toHaveAttribute('role', 'alert')
    expect(errorCard).toHaveTextContent('Failed to load trash')
    expect(screen.getByTestId('list-error-state-retry')).toBeInTheDocument()
    expect(
      screen.queryByText(/Nothing in trash\. Deleted items will appear here\./),
    ).not.toBeInTheDocument()

    // The card is the failure's one report: no toast beside it.
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('retries the failed trash load when Retry is clicked', async () => {
    const user = userEvent.setup()
    const block = makeBlock({ id: 'B1', content: 'recovered item', deleted_at: 1736899200000 })
    let attempt = 0
    stubInvoke({
      list_trash: () => {
        attempt += 1
        if (attempt === 1) throw new Error('DB error')
        return { items: [block], next_cursor: null, has_more: false, total_count: null }
      },
      batch_resolve: () => [],
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)

    await user.click(await screen.findByTestId('list-error-state-retry'))

    expect(await screen.findByText('recovered item')).toBeInTheDocument()
    expect(screen.queryByTestId('list-error-state')).not.toBeInTheDocument()
  })

  it('handles failed restore gracefully', async () => {
    const user = userEvent.setup()
    const block = makeBlock({ id: 'B1', content: 'item', deleted_at: 1736899200000 })
    stubInvoke({
      list_trash: () => ({ items: [block], next_cursor: null, has_more: false, total_count: null }),
      batch_resolve: () => [],
      restore_block: () => {
        throw new Error('Restore failed')
      },
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)

    const restoreBtn = await screen.findByTestId('trash-restore-btn')
    await user.click(restoreBtn)

    // Block should still be in the list (restore failed, so don't remove it)
    await waitFor(() => {
      expect(screen.getByText('item')).toBeInTheDocument()
    })

    // Should show error toast
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('Failed to restore block')
    })
  })

  it('handles failed purge gracefully', async () => {
    const user = userEvent.setup()
    const block = makeBlock({ id: 'B1', content: 'item', deleted_at: 1736899200000 })
    stubInvoke({
      list_trash: () => ({ items: [block], next_cursor: null, has_more: false, total_count: null }),
      batch_resolve: () => [],
      purge_block: () => {
        throw new Error('Purge failed')
      },
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)

    // First click shows confirmation
    const purgeBtn = await screen.findByRole('button', { name: /^Delete for good$/i })
    await user.click(purgeBtn)

    // Second click (Yes) triggers purge which fails
    const yesBtn = screen.getByRole('button', { name: 'Delete for good' })
    await user.click(yesBtn)

    // Block should still be in the list (purge failed)
    await waitFor(() => {
      expect(screen.getByText('item')).toBeInTheDocument()
    })

    // Should show error toast
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith("Couldn't delete the item")
    })
  })

  it.each([
    {
      what: 'a block, to its page',
      row: makeBlock({ id: 'B1', content: 'to restore', page_id: 'P1', deleted_at: 1736899200000 }),
      says: 'Restored to Projects',
      opens: ['P1', 'Projects', 'B1'],
    },
    {
      what: 'a page, by its title',
      row: makeBlock({
        id: 'P2',
        block_type: 'page',
        content: 'Garden',
        page_id: 'P2',
        deleted_at: 1736899200000,
      }),
      says: 'Restored “Garden”',
      opens: ['P2', 'Garden', undefined],
    },
  ])('a restore says what came back and opens it: $what', async ({ row, says, opens }) => {
    const user = userEvent.setup()
    const navigateToPage = vi
      .spyOn(useTabsStore.getState(), 'navigateToPage')
      .mockImplementation(() => undefined)
    const projects = makeBlock({ id: 'P1', block_type: 'page', content: 'Projects' })
    stubInvoke({
      list_trash: () => ({ items: [row], next_cursor: null, has_more: false, total_count: null }),
      batch_resolve: () => [
        { id: projects.id, title: projects.content, block_type: 'page', deleted: false },
      ],
      restore_block: () => ({ block_id: row.id, restored_count: 1, op_refs: [] }),
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)
    await screen.findByTestId('trash-item')
    await user.click(screen.getByTestId('trash-restore-btn'))

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledExactlyOnceWith(says, expect.anything()),
    )
    const [[, options] = []] = vi.mocked(toast.success).mock.calls
    const { label, onClick } = (options as { action: { label: string; onClick: () => void } })
      .action
    expect(label).toBe('Open')
    onClick()
    expect(navigateToPage).toHaveBeenCalledExactlyOnceWith(...opens)
    navigateToPage.mockRestore()
  })

  it('a block whose page is in the Trash too is restored to that page, which comes back with it', async () => {
    const user = userEvent.setup()
    const row = makeBlock({ id: 'B1', content: 'Seeds', page_id: 'P1', deleted_at: 1 })
    stubInvoke({
      list_trash: () => ({ items: [row], next_cursor: null, has_more: false, total_count: null }),
      batch_resolve: () => [{ id: 'P1', title: 'Garden', block_type: 'page', deleted: true }],
      restore_block: () => ({ block_id: 'B1', restored_count: 1, op_refs: [] }),
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)
    await screen.findByText(/Garden \(deleted\)/)
    await user.click(screen.getByTestId('trash-restore-btn'))

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledExactlyOnceWith(
        'Restored to Garden',
        expect.objectContaining({ action: expect.objectContaining({ label: 'Open' }) }),
      ),
    )
  })

  it('a restored tag is named, with nothing to open', async () => {
    const user = userEvent.setup()
    const tag = makeBlock({ id: 'T1', block_type: 'tag', content: 'urgent', deleted_at: 1 })
    stubInvoke({
      list_trash: () => ({ items: [tag], next_cursor: null, has_more: false, total_count: null }),
      restore_block: () => ({ block_id: 'T1', restored_count: 1, op_refs: [] }),
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)
    await user.click(await screen.findByTestId('trash-restore-btn'))

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledExactlyOnceWith('Restored “urgent”', undefined),
    )
  })

  it('names what each row is in plain words', async () => {
    stubInvoke({
      list_trash: () => ({
        items: [
          makeBlock({ id: 'B1', content: 'a', deleted_at: 3 }),
          makeBlock({ id: 'P1', block_type: 'page', content: 'b', deleted_at: 2 }),
          makeBlock({ id: 'T1', block_type: 'tag', content: 'c', deleted_at: 1 }),
        ],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }),
      trash_descendant_counts: () => ({}),
    })
    render(<TrashView />)
    const rows = await screen.findAllByTestId('trash-item')
    expect(rows.map((row) => within(row).queryByText(/^(Block|Page|Tag)$/)?.textContent)).toEqual([
      'Block',
      'Page',
      'Tag',
    ])
  })

  it('shows success toast after successful purge', async () => {
    const user = userEvent.setup()
    const block = makeBlock({ id: 'B1', content: 'to purge', deleted_at: 1736899200000 })
    stubInvoke({
      list_trash: () => ({ items: [block], next_cursor: null, has_more: false, total_count: null }),
      batch_resolve: () => [],
      purge_block: () => ({ block_id: 'B1', purged_count: 1 }),
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)

    const purgeBtn = await screen.findByRole('button', { name: /^Delete for good$/i })
    await user.click(purgeBtn)

    const yesBtn = screen.getByRole('button', { name: 'Delete for good' })
    await user.click(yesBtn)

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith('Block permanently deleted')
    })
  })

  // ── Resolve cache updates ───────────────────────────────────────────

  it('updates resolve cache when restoring a page block', async () => {
    const user = userEvent.setup()
    const block = {
      ...makeBlock({ id: 'P1', content: 'My Page', deleted_at: 1736942400000 }),
      block_type: 'page',
    }
    stubInvoke({
      list_trash: () => ({ items: [block], next_cursor: null, has_more: false, total_count: null }),
      batch_resolve: () => [],
      restore_block: () => ({ block_id: 'P1', restored_count: 1, op_refs: [] }),
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)

    const restoreBtn = await screen.findByTestId('trash-restore-btn')
    await user.click(restoreBtn)

    await waitFor(() => {
      const entry = useResolveStore.getState().cache.get(keyFor('SPACE_TEST', 'P1'))
      expect(entry).toEqual({ title: 'My Page', deleted: false, resolved: true })
    })
  })

  it('does not update resolve cache when restoring a content block', async () => {
    const user = userEvent.setup()
    const block = makeBlock({
      id: 'C1',
      content: 'content text',
      deleted_at: 1736942400000,
    })
    let restored = false
    stubInvoke({
      list_trash: () => ({
        items: restored ? [] : [block],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }),
      batch_resolve: () => [],
      restore_block: () => {
        restored = true
        return { block_id: 'C1', restored_count: 1, op_refs: [] }
      },
      trash_descendant_counts: () => ({}),
    })

    const versionBefore = useResolveStore.getState().version

    render(<TrashView />)

    const restoreBtn = await screen.findByTestId('trash-restore-btn')
    await user.click(restoreBtn)

    // Wait for the block to be removed from the list (restore succeeded)
    await waitFor(() => {
      expect(screen.queryByText('content text')).not.toBeInTheDocument()
    })

    // Cache version should not have changed (no set() called for content blocks)
    expect(useResolveStore.getState().version).toBe(versionBefore)
  })

  // ── Multi-select ────────────────────────────────────────────────────

  it('renders checkboxes on each trash item', async () => {
    mockListAndResolve([
      makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 }),
      makeBlock({ id: 'B2', content: 'item 2', deleted_at: 1736812800000 }),
    ])

    render(<TrashView />)

    await screen.findByText('item 1')
    const checkboxes = screen.getAllByTestId('trash-item-checkbox')
    expect(checkboxes).toHaveLength(2)
    // All unchecked initially
    for (const cb of checkboxes) {
      expect(cb).not.toBeChecked()
    }
  })

  it('click on checkbox toggles selection', async () => {
    const user = userEvent.setup()
    mockListAndResolve([makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 })])

    render(<TrashView />)

    await screen.findByText('item 1')
    const checkbox = screen.getByTestId('trash-item-checkbox')

    // Click to select
    await user.click(checkbox)
    expect(checkbox).toBeChecked()

    // Click again to deselect
    await user.click(checkbox)
    expect(checkbox).not.toBeChecked()
  })

  it('clicking a row toggles selection', async () => {
    const user = userEvent.setup()
    mockListAndResolve([makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 })])

    render(<TrashView />)

    const item = await screen.findByTestId('trash-item')
    await user.click(item)

    const checkbox = screen.getByTestId('trash-item-checkbox')
    expect(checkbox).toBeChecked()
  })

  it('Shift+Click range-selects items', async () => {
    const user = userEvent.setup()
    mockListAndResolve([
      makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 }),
      makeBlock({ id: 'B2', content: 'item 2', deleted_at: 1736812800000 }),
      makeBlock({ id: 'B3', content: 'item 3', deleted_at: 1736726400000 }),
    ])

    render(<TrashView />)

    await screen.findByText('item 1')
    const items = screen.getAllByTestId('trash-item')

    // Click first item
    await user.click(items[0] as HTMLElement)

    // Shift+click third item
    await user.keyboard('{Shift>}')
    await user.click(items[2] as HTMLElement)
    await user.keyboard('{/Shift}')

    // All three checkboxes should be checked
    const checkboxes = screen.getAllByTestId('trash-item-checkbox')
    expect(checkboxes[0] as HTMLElement).toBeChecked()
    expect(checkboxes[1] as HTMLElement).toBeChecked()
    expect(checkboxes[2] as HTMLElement).toBeChecked()
  })

  it('selection toolbar appears with correct count', async () => {
    const user = userEvent.setup()
    mockListAndResolve([
      makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 }),
      makeBlock({ id: 'B2', content: 'item 2', deleted_at: 1736812800000 }),
    ])

    render(<TrashView />)

    await screen.findByText('item 1')

    // No toolbar initially
    expect(screen.queryByRole('toolbar')).not.toBeInTheDocument()

    // Select one item
    const checkboxes = screen.getAllByTestId('trash-item-checkbox')
    await user.click(checkboxes[0] as HTMLElement)

    // Toolbar should appear with "1 selected"
    const toolbar = screen.getByRole('toolbar')
    expect(toolbar).toBeInTheDocument()
    expect(within(toolbar).getByText('1 selected')).toBeInTheDocument()

    // Select another
    await user.click(checkboxes[1] as HTMLElement)
    expect(within(toolbar).getByText('2 selected')).toBeInTheDocument()
  })

  it('selection toolbar has Select all, Clear selection, Restore selected, Delete selected for good buttons', async () => {
    const user = userEvent.setup()
    mockListAndResolve([makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 })])

    render(<TrashView />)

    await screen.findByText('item 1')
    const checkbox = screen.getByTestId('trash-item-checkbox')
    await user.click(checkbox)

    expect(screen.getByRole('button', { name: /^Select all$/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Clear selection$/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Restore selected$/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Delete selected for good$/i })).toBeInTheDocument()
  })

  // Batch restore is one IPC. The previous version of
  // this test pinned a per-row `restore_block` loop; that path is now
  // collapsed into a single `restore_blocks_by_ids` call.
  it('batch restore fires ONE restore_blocks_by_ids IPC for all selected', async () => {
    useUndoStore.setState({ passedOver: false })
    const user = userEvent.setup()
    // Nothing else in this view bumps the counter, so a reset here
    // makes the assertion at the end of this test the batch restore's alone.
    _resetGraphStructureEventsForTest()
    const blocks = [
      makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 }),
      makeBlock({ id: 'B2', content: 'item 2', deleted_at: 1736812800000 }),
    ]
    stubInvoke({
      list_trash: () => ({ items: blocks, next_cursor: null, has_more: false, total_count: null }),
      batch_resolve: () => [],
      restore_blocks_by_ids: () => ({ affected_count: 2 }),
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)

    await screen.findByText('item 1')

    // Select both items
    const checkboxes = screen.getAllByTestId('trash-item-checkbox')
    await user.click(checkboxes[0] as HTMLElement)
    await user.click(checkboxes[1] as HTMLElement)

    // Click Restore selected
    const restoreSelectedBtn = screen.getByRole('button', { name: /Restore selected/i })
    await user.click(restoreSelectedBtn)

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('restore_blocks_by_ids', {
        blockIds: ['B1', 'B2'],
      })
    })

    // Per-row restore_block must NOT be called
    expect(mockedInvoke).not.toHaveBeenCalledWith('restore_block', expect.anything())

    // Should show batch toast
    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith('2 blocks restored')
    })

    // The restored blocks are graph nodes/edges again.
    await waitFor(() => expect(getGraphStructureKey()).toBe(1))
    expect(useUndoStore.getState().passedOver).toBe(true)
  })

  // `trash.batchRestored` had the same missing-plural defect; pins
  // the singular wording for a 1-item batch restore.
  it('shows singular batch restore toast when exactly 1 item is selected', async () => {
    const user = userEvent.setup()
    const blocks = [makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 })]
    stubInvoke({
      list_trash: () => ({ items: blocks, next_cursor: null, has_more: false, total_count: null }),
      batch_resolve: () => [],
      restore_blocks_by_ids: () => ({ affected_count: 1 }),
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)

    await screen.findByText('item 1')
    await user.click(screen.getByTestId('trash-item-checkbox'))
    await user.click(screen.getByRole('button', { name: /Restore selected/i }))

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith('1 block restored')
    })
  })

  // Batch purge is one IPC. Previous test pinned a
  // per-row `purge_block` loop; collapsed to `purge_blocks_by_ids`.
  it('batch purge shows confirmation then fires ONE purge_blocks_by_ids IPC', async () => {
    useUndoStore.setState({ passedOver: false })
    const user = userEvent.setup()
    const blocks = [
      makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 }),
      makeBlock({ id: 'B2', content: 'item 2', deleted_at: 1736812800000 }),
    ]
    stubInvoke({
      list_trash: () => ({ items: blocks, next_cursor: null, has_more: false, total_count: null }),
      batch_resolve: () => [],
      purge_blocks_by_ids: () => ({ affected_count: 2 }),
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)

    await screen.findByText('item 1')

    // Select both items
    const checkboxes = screen.getAllByTestId('trash-item-checkbox')
    await user.click(checkboxes[0] as HTMLElement)
    await user.click(checkboxes[1] as HTMLElement)

    // Click Delete selected for good
    const purgeSelectedBtn = screen.getByRole('button', { name: /Delete selected for good/i })
    await user.click(purgeSelectedBtn)

    // Confirmation dialog should appear
    expect(screen.getByText(/Delete 2 items for good\?/)).toBeInTheDocument()

    // Confirm
    const yesBtn = screen.getByRole('button', { name: 'Delete for good' })
    await user.click(yesBtn)

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('purge_blocks_by_ids', {
        blockIds: ['B1', 'B2'],
      })
    })

    // Per-row purge_block must NOT be called
    expect(mockedInvoke).not.toHaveBeenCalledWith('purge_block', expect.anything())

    // Should show batch toast
    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith('2 blocks permanently deleted')
    })
    expect(useUndoStore.getState().passedOver).toBe(true)
  })

  // `trash.batchPurgeTitle` / `trash.batchPurged` had the same
  // missing-plural defect; pins the singular wording (dialog title AND
  // success toast) for a 1-item batch purge.
  it('shows singular batch purge dialog title and toast when exactly 1 item is selected', async () => {
    const user = userEvent.setup()
    const blocks = [makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 })]
    stubInvoke({
      list_trash: () => ({ items: blocks, next_cursor: null, has_more: false, total_count: null }),
      batch_resolve: () => [],
      purge_blocks_by_ids: () => ({ affected_count: 1 }),
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)

    await screen.findByText('item 1')
    await user.click(screen.getByTestId('trash-item-checkbox'))
    await user.click(screen.getByRole('button', { name: /Delete selected for good/i }))

    expect(screen.getByText('Delete 1 item for good?')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Delete for good' }))

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith('1 block permanently deleted')
    })
  })

  it('Clear selection clears selection and hides toolbar', async () => {
    const user = userEvent.setup()
    mockListAndResolve([makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 })])

    render(<TrashView />)

    await screen.findByText('item 1')
    const checkbox = screen.getByTestId('trash-item-checkbox')
    await user.click(checkbox)

    expect(screen.getByRole('toolbar')).toBeInTheDocument()

    const clearBtn = screen.getByRole('button', { name: /Clear selection/i })
    await user.click(clearBtn)

    expect(screen.queryByRole('toolbar')).not.toBeInTheDocument()
    expect(checkbox).not.toBeChecked()
  })

  it('Select all selects all visible items', async () => {
    const user = userEvent.setup()
    mockListAndResolve([
      makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 }),
      makeBlock({ id: 'B2', content: 'item 2', deleted_at: 1736812800000 }),
    ])

    render(<TrashView />)

    await screen.findByText('item 1')

    // Select one to reveal toolbar
    const checkboxes = screen.getAllByTestId('trash-item-checkbox')
    await user.click(checkboxes[0] as HTMLElement)

    // Click Select all
    const selectAllBtn = screen.getByRole('button', { name: /^Select all$/i })
    await user.click(selectAllBtn)

    // Both should be checked
    for (const cb of checkboxes) {
      expect(cb).toBeChecked()
    }
    expect(within(screen.getByRole('toolbar')).getByText('2 selected')).toBeInTheDocument()
  })

  it('Select all reads the pages that are not loaded yet, and selects them too', async () => {
    const user = userEvent.setup()
    const pageOf = (id: string, next: string | null) => ({
      items: [makeBlock({ id, content: `item ${id}`, deleted_at: 1736899200000 })],
      next_cursor: next,
      has_more: next !== null,
      total_count: null,
    })
    stubInvoke({
      list_trash: ({ cursor }) =>
        cursor == null
          ? pageOf('B1', 'second')
          : pageOf(
              ...((cursor === 'second' ? ['B2', 'third'] : ['B3', null]) as [
                string,
                string | null,
              ]),
            ),
      batch_resolve: () => [],
      trash_descendant_counts: () => ({}),
    })
    render(<TrashView />)
    await screen.findByText('item B1')
    await user.click(screen.getByTestId('trash-item-checkbox'))
    await user.click(screen.getByRole('button', { name: /^Select all$/i }))
    expect(await screen.findByText('3 selected')).toBeInTheDocument()
    for (const box of screen.getAllByTestId('trash-item-checkbox')) expect(box).toBeChecked()
  })

  // ── Original location breadcrumbs ───────────────────────────────────

  it('renders breadcrumbs with owning page title', async () => {
    const blocks = [
      makeBlock({
        id: 'B1',
        content: 'child block',
        deleted_at: 1736899200000,
        page_id: 'P1',
      }),
    ]
    stubInvoke({
      list_trash: () => ({ items: blocks, next_cursor: null, has_more: false, total_count: null }),
      batch_resolve: () => [
        { id: 'P1', title: 'My Parent Page', block_type: 'page', deleted: false },
      ],
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)

    // Wait for breadcrumb to appear
    const breadcrumb = await screen.findByTestId('trash-item-breadcrumb')
    expect(breadcrumb).toHaveTextContent('from: My Parent Page')
  })

  it('names the owning page, marked deleted, when it is in the Trash too', async () => {
    const blocks = [
      makeBlock({
        id: 'B1',
        content: 'orphan block',
        deleted_at: 1736899200000,
        page_id: 'P_DELETED',
      }),
    ]
    stubInvoke({
      list_trash: () => ({ items: blocks, next_cursor: null, has_more: false, total_count: null }),
      batch_resolve: () => [
        { id: 'P_DELETED', title: 'Old Page', block_type: 'page', deleted: true },
      ],
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)

    const breadcrumb = await screen.findByTestId('trash-item-breadcrumb')
    expect(breadcrumb).toHaveTextContent('from: Old Page (deleted)')
  })

  it('says "a deleted page" when the owning page is not found in batch resolve', async () => {
    const blocks = [
      makeBlock({
        id: 'B1',
        content: 'orphan block',
        deleted_at: 1736899200000,
        page_id: 'P_MISSING',
      }),
    ]
    stubInvoke({
      list_trash: () => ({ items: blocks, next_cursor: null, has_more: false, total_count: null }),
      batch_resolve: () => [], // page not found,
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)

    const breadcrumb = await screen.findByTestId('trash-item-breadcrumb')
    expect(breadcrumb).toHaveTextContent('from: a deleted page')
  })

  it('does not render breadcrumb when block has no page_id', async () => {
    mockListAndResolve([
      makeBlock({
        id: 'B1',
        content: 'root block',
        deleted_at: 1736899200000,
        page_id: null,
      }),
    ])

    render(<TrashView />)

    await screen.findByText('root block')
    expect(screen.queryByTestId('trash-item-breadcrumb')).not.toBeInTheDocument()
  })

  // ── a11y ────────────────────────────────────────────────────────────

  it('trash items use responsive stacking for mobile', async () => {
    mockListAndResolve([
      makeBlock({ id: 'B1', content: 'responsive item', deleted_at: 1736899200000 }),
    ])

    render(<TrashView />)

    const trashItem = await screen.findByTestId('trash-item')
    expect(trashItem.className).toContain('flex-col')
    expect(trashItem.className).toContain('sm:flex-row')
  })

  it('has no a11y violations', async () => {
    mockListAndResolve([
      makeBlock({ id: 'B1', content: 'accessible item', deleted_at: 1736899200000 }),
    ])

    render(<TrashView />)

    await screen.findByText('accessible item')

    await waitFor(async () => {
      const results = await axe(document.body)
      expect(results).toHaveNoViolations()
    })
  })

  it('has no a11y violations with selection toolbar visible', async () => {
    const user = userEvent.setup()
    mockListAndResolve([
      makeBlock({ id: 'B1', content: 'accessible item', deleted_at: 1736899200000 }),
    ])

    render(<TrashView />)

    await screen.findByText('accessible item')

    // Select an item to show toolbar
    const checkbox = screen.getByTestId('trash-item-checkbox')
    await user.click(checkbox)

    await waitFor(async () => {
      const results = await axe(document.body)
      expect(results).toHaveNoViolations()
    })
  })

  // ── Filter / search ─────────────────────────────────────────────────

  it('renders filter input when items exist', async () => {
    mockListAndResolve([makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 })])

    render(<TrashView />)

    await screen.findByText('item 1')
    expect(screen.getByTestId('trash-filter-input')).toBeInTheDocument()
  })

  it('does not render filter input when trash is empty', async () => {
    stubInvoke({
      list_trash: () => emptyPage,
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)

    await screen.findByText(/Nothing in trash/)
    expect(screen.queryByTestId('trash-filter-input')).not.toBeInTheDocument()
  })

  it('typing filters items by content match', async () => {
    const user = userEvent.setup()
    mockListAndResolve([
      makeBlock({ id: 'B1', content: 'apple pie', deleted_at: 1736899200000 }),
      makeBlock({ id: 'B2', content: 'banana split', deleted_at: 1736812800000 }),
      makeBlock({ id: 'B3', content: 'cherry tart', deleted_at: 1736726400000 }),
    ])

    render(<TrashView />)

    await screen.findByText('apple pie')
    const input = screen.getByTestId('trash-filter-input')
    await user.type(input, 'apple')

    await waitFor(() => {
      expect(screen.getByText('apple pie')).toBeInTheDocument()
      expect(screen.queryByText('banana split')).not.toBeInTheDocument()
      expect(screen.queryByText('cherry tart')).not.toBeInTheDocument()
    })
  })

  it('empty filter shows all items', async () => {
    const user = userEvent.setup()
    mockListAndResolve([
      makeBlock({ id: 'B1', content: 'apple pie', deleted_at: 1736899200000 }),
      makeBlock({ id: 'B2', content: 'banana split', deleted_at: 1736812800000 }),
    ])

    render(<TrashView />)

    await screen.findByText('apple pie')
    const input = screen.getByTestId('trash-filter-input')

    // Type then clear
    await user.type(input, 'apple')
    await waitFor(() => {
      expect(screen.queryByText('banana split')).not.toBeInTheDocument()
    })

    await user.clear(input)
    await waitFor(() => {
      expect(screen.getByText('apple pie')).toBeInTheDocument()
      expect(screen.getByText('banana split')).toBeInTheDocument()
    })
  })

  it('no-match shows empty state with clear button', async () => {
    const user = userEvent.setup()
    mockListAndResolve([makeBlock({ id: 'B1', content: 'apple pie', deleted_at: 1736899200000 })])

    render(<TrashView />)

    await screen.findByText('apple pie')
    const input = screen.getByTestId('trash-filter-input')
    await user.type(input, 'xyz')

    await waitFor(() => {
      expect(screen.getByText('No matching deleted items')).toBeInTheDocument()
    })
    expect(screen.getByTestId('trash-clear-filter-btn')).toBeInTheDocument()
  })

  it('searches the backend, and says what it found inside an item', async () => {
    const user = userEvent.setup()
    stubInvoke({
      list_trash: () => ({
        items: [makeBlock({ id: 'B1', content: 'Loaded', deleted_at: 1736899200000 })],
        next_cursor: 'more',
        has_more: true,
        total_count: null,
      }),
      search_trash: () => ({
        items: [
          {
            ...makeBlock({
              id: 'P9',
              block_type: 'page',
              content: 'Not loaded',
              deleted_at: 1736812800000,
            }),
            inside: 'call the **plumber**',
          },
        ],
        next_cursor: null,
        has_more: false,
        total_count: 1,
      }),
      batch_resolve: () => [],
      trash_descendant_counts: () => ({}),
    })
    render(<TrashView />)
    await screen.findByText('Loaded')

    await user.type(screen.getByTestId('trash-filter-input'), 'plumber')

    expect(await screen.findByText('Not loaded')).toBeInTheDocument()
    expect(screen.getByTestId('trash-item-inside')).toHaveTextContent('Inside: call the plumber')
    expect(screen.queryByText('Loaded')).not.toBeInTheDocument()
    expect(screen.getByTestId('trash-filter-count')).toHaveTextContent('1 item found')
  })

  it('keeps the search field when nothing is found, and offers nothing for the whole bin', async () => {
    const user = userEvent.setup()
    mockListAndResolve([makeBlock({ id: 'B1', content: 'apple pie', deleted_at: 1736899200000 })])
    render(<TrashView />)
    await screen.findByText('apple pie')

    await user.type(screen.getByTestId('trash-filter-input'), 'xyz')

    await screen.findByText('No matching deleted items')
    expect(screen.getByTestId('trash-filter-input')).toHaveFocus()
    expect(screen.queryByTestId('trash-empty-trash-btn')).not.toBeInTheDocument()
    expect(screen.queryByTestId('trash-restore-all-btn')).not.toBeInTheDocument()
  })

  it('clear button resets filter', async () => {
    const user = userEvent.setup()
    mockListAndResolve([makeBlock({ id: 'B1', content: 'apple pie', deleted_at: 1736899200000 })])

    render(<TrashView />)

    await screen.findByText('apple pie')
    const input = screen.getByTestId('trash-filter-input')
    await user.type(input, 'xyz')

    await waitFor(() => {
      expect(screen.getByText('No matching deleted items')).toBeInTheDocument()
    })

    const clearBtn = screen.getByTestId('trash-clear-filter-btn')
    await user.click(clearBtn)

    await waitFor(() => {
      expect(screen.getByText('apple pie')).toBeInTheDocument()
    })
    expect(input).toHaveValue('')
  })

  // SearchInput clear (✕) button on the filter input itself
  // (distinct from the empty-state `trash-clear-filter-btn`).
  it('SearchInput clear (✕) button resets filter and list', async () => {
    const user = userEvent.setup()
    mockListAndResolve([
      makeBlock({ id: 'B1', content: 'apple pie', deleted_at: 1736899200000 }),
      makeBlock({ id: 'B2', content: 'banana split', deleted_at: 1736812800000 }),
    ])

    const { container } = render(<TrashView />)

    await screen.findByText('apple pie')
    const input = screen.getByTestId('trash-filter-input') as HTMLInputElement

    // No clear button while empty
    expect(container.querySelector('[data-testid="search-input-clear"]')).toBeNull()

    await user.type(input, 'apple')

    await waitFor(() => {
      expect(screen.queryByText('banana split')).not.toBeInTheDocument()
    })

    const clearButton = container.querySelector(
      '[data-testid="search-input-clear"]',
    ) as HTMLButtonElement | null
    expect(clearButton).not.toBeNull()

    // a11y on the filtered state including the visible clear button.
    const axeResults = await axe(container)
    expect(axeResults).toHaveNoViolations()

    await user.click(clearButton as HTMLButtonElement)

    // Filter is cleared: both items visible, input empty, ✕ button gone
    await waitFor(() => {
      expect(input.value).toBe('')
      expect(screen.getByText('apple pie')).toBeInTheDocument()
      expect(screen.getByText('banana split')).toBeInTheDocument()
      expect(container.querySelector('[data-testid="search-input-clear"]')).toBeNull()
    })
  })

  it('filtered count shows correctly', async () => {
    const user = userEvent.setup()
    mockListAndResolve([
      makeBlock({ id: 'B1', content: 'apple pie', deleted_at: 1736899200000 }),
      makeBlock({ id: 'B2', content: 'apple tart', deleted_at: 1736812800000 }),
      makeBlock({ id: 'B3', content: 'banana split', deleted_at: 1736726400000 }),
    ])

    render(<TrashView />)

    await screen.findByText('apple pie')
    const input = screen.getByTestId('trash-filter-input')
    await user.type(input, 'apple')

    await waitFor(() => {
      const count = screen.getByTestId('trash-filter-count')
      expect(count).toHaveTextContent('2 items found')
    })
  })

  it('filter is case-insensitive', async () => {
    const user = userEvent.setup()
    mockListAndResolve([
      makeBlock({ id: 'B1', content: 'Apple Pie', deleted_at: 1736899200000 }),
      makeBlock({ id: 'B2', content: 'banana split', deleted_at: 1736812800000 }),
    ])

    render(<TrashView />)

    await screen.findByText('Apple Pie')
    const input = screen.getByTestId('trash-filter-input')
    await user.type(input, 'apple')

    await waitFor(() => {
      expect(screen.getByText('Apple Pie')).toBeInTheDocument()
      expect(screen.queryByText('banana split')).not.toBeInTheDocument()
    })
  })

  it('has no a11y violations with filter input', async () => {
    const user = userEvent.setup()
    mockListAndResolve([
      makeBlock({ id: 'B1', content: 'apple pie', deleted_at: 1736899200000 }),
      makeBlock({ id: 'B2', content: 'banana split', deleted_at: 1736812800000 }),
    ])

    render(<TrashView />)

    await screen.findByText('apple pie')
    const input = screen.getByTestId('trash-filter-input')
    await user.type(input, 'apple')

    await waitFor(async () => {
      const results = await axe(document.body)
      expect(results).toHaveNoViolations()
    })
  })

  // ── Empty Trash / Restore All header buttons ───────────────────────

  it('renders Empty Trash and Restore All header buttons when items exist', async () => {
    mockListAndResolve([makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 })])

    render(<TrashView />)

    await screen.findByText('item 1')
    expect(screen.getByTestId('trash-empty-trash-btn')).toBeInTheDocument()
    expect(screen.getByTestId('trash-restore-all-btn')).toBeInTheDocument()
  })

  it('does not render Empty Trash and Restore All header buttons when trash is empty', async () => {
    stubInvoke({
      list_trash: () => emptyPage,
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)

    await screen.findByText(/Nothing in trash/)
    expect(screen.queryByTestId('trash-empty-trash-btn')).not.toBeInTheDocument()
    expect(screen.queryByTestId('trash-restore-all-btn')).not.toBeInTheDocument()
  })

  it('opens confirmation dialog when Empty Trash is clicked', async () => {
    const user = userEvent.setup()
    mockListAndResolve([makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 })])

    render(<TrashView />)

    await screen.findByText('item 1')
    const emptyTrashBtn = screen.getByTestId('trash-empty-trash-btn')
    // The red button is the dialog's; the one that opens it is not.
    expect(emptyTrashBtn).not.toHaveClass('bg-destructive')
    await user.click(emptyTrashBtn)

    expect(screen.getByText('Empty the Trash?')).toBeInTheDocument()
    expect(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: t('trash.emptyTrashButton'),
      }),
    ).toHaveClass('bg-destructive')
    // Dialog description shows the count of trashed items.
    expect(screen.getByText('1 item is deleted for good.')).toBeInTheDocument()
  })

  // Confirmation dialog shows the count of items that will be purged.
  it('empty-trash dialog uses singular form when 1 item is loaded', async () => {
    const user = userEvent.setup()
    mockListAndResolve([makeBlock({ id: 'B1', content: 'only item', deleted_at: 1736899200000 })])

    render(<TrashView />)

    await screen.findByText('only item')
    await user.click(screen.getByTestId('trash-empty-trash-btn'))

    expect(screen.getByText('1 item is deleted for good.')).toBeInTheDocument()
    expect(screen.queryByText('1 items are deleted for good.')).not.toBeInTheDocument()
  })

  it('empty-trash dialog uses plural form when multiple items are loaded', async () => {
    const user = userEvent.setup()
    mockListAndResolve([
      makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 }),
      makeBlock({ id: 'B2', content: 'item 2', deleted_at: 1736812800000 }),
      makeBlock({ id: 'B3', content: 'item 3', deleted_at: 1736726400000 }),
    ])

    render(<TrashView />)

    await screen.findByText('item 1')
    await user.click(screen.getByTestId('trash-empty-trash-btn'))

    expect(screen.getByText('3 items are deleted for good.')).toBeInTheDocument()
  })

  // When more pages remain, the dialog must NOT claim a precise count
  // (the purge drains the whole space's trash, not just the loaded pages).
  it('empty-trash dialog uses paginated copy when more pages remain', async () => {
    const user = userEvent.setup()
    mockListAndResolve(
      [
        makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 }),
        makeBlock({ id: 'B2', content: 'item 2', deleted_at: 1736812800000 }),
      ],
      true, // hasMore = true
    )

    render(<TrashView />)

    await screen.findByText('item 1')
    await user.click(screen.getByTestId('trash-empty-trash-btn'))

    // Paginated copy makes clear we're purging everything, not just the loaded set.
    expect(screen.getByText('Everything in it is deleted for good.')).toBeInTheDocument()
    // The non-paginated copy must NOT appear, since it would understate the purge.
    expect(screen.queryByText('2 items are deleted for good.')).not.toBeInTheDocument()
  })

  // Empty Trash must scope to the active space: it must purge
  // exactly the ids the space-scoped `list_trash` reported (mirroring the
  // per-row / multi-select `purge_blocks_by_ids` path), not some other set.
  it('calls purge_blocks_by_ids with the space-scoped ids on Empty Trash confirmation', async () => {
    useUndoStore.setState({ passedOver: false })
    const user = userEvent.setup()
    stubInvoke({
      list_trash: () => ({
        items: [
          makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 }),
          makeBlock({ id: 'B2', content: 'item 2', deleted_at: 1736812800000 }),
        ],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }),
      batch_resolve: () => [],
      purge_blocks_by_ids: () => ({ affected_count: 2 }),
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)

    await screen.findByText('item 1')
    const emptyTrashBtn = screen.getByTestId('trash-empty-trash-btn')
    await user.click(emptyTrashBtn)

    // Confirm the dialog
    const yesBtn = screen.getByRole('button', { name: 'Empty Trash' })
    await user.click(yesBtn)

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('purge_blocks_by_ids', {
        blockIds: ['B1', 'B2'],
      })
    })
    expect(useUndoStore.getState().passedOver).toBe(true)
  })

  // #2544 (core regression) — models a real two-space backend: `list_trash`
  // filters its fixture by the requested `scope.space_id`, so a block
  // trashed in a DIFFERENT space than the active one must never appear in
  // the ids handed to `purge_blocks_by_ids`. Before the fix, Empty Trash
  // called the unscoped `purge_all_deleted` command, which would have
  // purged 'OTHER_SPACE_BLOCK' too.
  it('never includes another space’s trashed block id when emptying the active space’s trash', async () => {
    const user = userEvent.setup()
    const trashFixture = [
      {
        ...makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 }),
        space: 'SPACE_TEST',
      },
      {
        ...makeBlock({
          id: 'OTHER_SPACE_BLOCK',
          content: 'other space item',
          deleted_at: 1736812800000,
        }),
        space: 'SPACE_OTHER',
      },
    ]
    stubInvoke({
      list_trash: (args) => {
        const { scope } = args as { scope: { kind: string; space_id?: string } }
        const items = trashFixture.filter((b) => b.space === scope.space_id)
        return { items, next_cursor: null, has_more: false, total_count: null }
      },
      batch_resolve: () => [],
      purge_blocks_by_ids: () => ({ affected_count: 1 }),
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)

    await screen.findByText('item 1')
    await user.click(screen.getByTestId('trash-empty-trash-btn'))
    await user.click(screen.getByRole('button', { name: 'Empty Trash' }))

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('purge_blocks_by_ids', { blockIds: ['B1'] })
    })
    // The other space's tombstone must never be sent to purge.
    expect(mockedInvoke).not.toHaveBeenCalledWith(
      'purge_blocks_by_ids',
      expect.objectContaining({ blockIds: expect.arrayContaining(['OTHER_SPACE_BLOCK']) }),
    )
  })

  // A busy trash spans multiple `list_trash` pages beyond what the
  // view has loaded (`hasMore`); Empty Trash must still purge every page's
  // worth of ids for the active space, not just the first loaded page.
  // Empty Trash's own space-scoped drain (`collectAllTrashRootIds`) walks
  // the cursor chain independently of the view's own mount-time load, so
  // the mock routes on the `cursor` argument rather than call order: both
  // the initial mount load AND the drain's own first page land on the
  // `cursor: null` branch, then the drain's follow-up page lands on
  // `cursor: 'CUR'`.
  it('drains every list_trash page for the active space before purging', async () => {
    const user = userEvent.setup()
    stubInvoke({
      list_trash: (args) => {
        const { cursor, scope } = args as { cursor: string | null; scope: unknown }
        expect(scope).toEqual({ kind: 'active', space_id: 'SPACE_TEST' })
        if (cursor == null) {
          return {
            items: [makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 })],
            next_cursor: 'CUR',
            has_more: true,
            total_count: null,
          }
        }
        return {
          items: [makeBlock({ id: 'B2', content: 'item 2', deleted_at: 1736812800000 })],
          next_cursor: null,
          has_more: false,
          total_count: null,
        }
      },
      batch_resolve: () => [],
      purge_blocks_by_ids: () => ({ affected_count: 2 }),
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)

    await screen.findByText('item 1')
    await user.click(screen.getByTestId('trash-empty-trash-btn'))
    await user.click(screen.getByRole('button', { name: 'Empty Trash' }))

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('purge_blocks_by_ids', {
        blockIds: ['B1', 'B2'],
      })
    })
  })

  // The backend's count takes in the empty blocks the Trash does not list: a
  // number other than the dialog's would read as data loss.
  it('says the Trash was emptied, not how many rows went', async () => {
    const user = userEvent.setup()
    stubInvoke({
      list_trash: () => ({
        items: [makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 })],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }),
      batch_resolve: () => [],
      purge_blocks_by_ids: () => ({ affected_count: 5 }),
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)

    await screen.findByText('item 1')
    await user.click(screen.getByTestId('trash-empty-trash-btn'))
    await user.click(screen.getByRole('button', { name: 'Empty Trash' }))

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith('Trash emptied')
    })
  })

  it('shows error toast on empty trash failure', async () => {
    const user = userEvent.setup()
    stubInvoke({
      list_trash: () => ({
        items: [makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 })],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }),
      batch_resolve: () => [],
      purge_blocks_by_ids: () => {
        throw new Error('DB error')
      },
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)

    await screen.findByText('item 1')
    await user.click(screen.getByTestId('trash-empty-trash-btn'))
    await user.click(screen.getByRole('button', { name: 'Empty Trash' }))

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('Failed to empty trash')
    })
  })

  // `purgeAllDeletedInSpace` chunks the purge into
  // `MAX_BATCH_BLOCK_IDS`-sized batches, each its OWN committed
  // transaction. A later chunk failing must surface what the earlier,
  // already-committed chunk(s) removed instead of the plain
  // `emptyTrashFailed` toast, which implies nothing happened at all.
  it('shows partial-progress toast (not the generic failure) when a later empty-trash chunk fails', async () => {
    const user = userEvent.setup()
    // Two purge_blocks_by_ids chunks: MAX_BATCH_BLOCK_IDS (succeeds), then 1 (fails).
    let purgeCalls = 0
    stubInvoke({
      list_trash: (args) => (purgeCalls === 0 ? listTrashWithUnloadedTail(args) : LEFT_OVER),
      batch_resolve: () => [],
      purge_blocks_by_ids: () => {
        purgeCalls += 1
        if (purgeCalls === 1) return { affected_count: MAX_BATCH_BLOCK_IDS }
        throw new Error('db error on second chunk')
      },
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)

    await screen.findByText('item 1')
    await user.click(screen.getByTestId('trash-empty-trash-btn'))
    await user.click(screen.getByRole('button', { name: 'Empty Trash' }))

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        `Removed ${MAX_BATCH_BLOCK_IDS} items before an error interrupted emptying trash`,
      )
    })
    // NOT the generic "nothing happened" copy.
    expect(toast.error).not.toHaveBeenCalledWith('Failed to empty trash')
    expect(purgeCalls).toBe(2)
    // The list shows what is still in the Trash.
    expect(await screen.findByText('left over')).toBeInTheDocument()
    expect(screen.queryByText('item 1')).not.toBeInTheDocument()
  })

  // Pins the singular wording for a 1-item partial purge.
  // Mirrors the multi-chunk shape of the test above (two
  // `purge_blocks_by_ids` chunks) but has the FIRST (successful) chunk
  // report `affected_count: 1` so the partial-progress toast renders the
  // singular form.
  it('shows singular partial-progress toast when exactly 1 item was removed before the error', async () => {
    const user = userEvent.setup()
    let purgeCalls = 0
    stubInvoke({
      list_trash: listTrashWithUnloadedTail,
      batch_resolve: () => [],
      purge_blocks_by_ids: () => {
        purgeCalls += 1
        if (purgeCalls === 1) return { affected_count: 1 }
        throw new Error('db error on second chunk')
      },
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)

    await screen.findByText('item 1')
    await user.click(screen.getByTestId('trash-empty-trash-btn'))
    await user.click(screen.getByRole('button', { name: 'Empty Trash' }))

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        'Removed 1 item before an error interrupted emptying trash',
      )
    })
    expect(purgeCalls).toBe(2)
  })

  // The toast is the one channel a screen reader hears (sonner's live
  // region), so a 1-item partial purge says it once, in the singular.
  it('a 1-item partial purge is voiced once, by the singular toast', async () => {
    const { announce } = await import('@/lib/announcer')
    const mockedAnnounce = vi.mocked(announce)
    const user = userEvent.setup()
    let purgeCalls = 0
    stubInvoke({
      list_trash: listTrashWithUnloadedTail,
      batch_resolve: () => [],
      purge_blocks_by_ids: () => {
        purgeCalls += 1
        if (purgeCalls === 1) return { affected_count: 1 }
        throw new Error('db error on second chunk')
      },
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)

    await screen.findByText('item 1')
    await user.click(screen.getByTestId('trash-empty-trash-btn'))
    await user.click(screen.getByRole('button', { name: 'Empty Trash' }))

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        'Removed 1 item before an error interrupted emptying trash',
      )
    })
    expect(mockedAnnounce).not.toHaveBeenCalled()
    expect(toast.error).not.toHaveBeenCalledWith(expect.stringContaining('Removed 1 items'))
  })

  it('opens confirmation dialog when Restore All header is clicked', async () => {
    const user = userEvent.setup()
    mockListAndResolve([makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 })])

    render(<TrashView />)

    await screen.findByText('item 1')
    const restoreAllBtn = screen.getByTestId('trash-restore-all-btn')
    await user.click(restoreAllBtn)

    expect(screen.getByText('Restore everything in the Trash?')).toBeInTheDocument()
    expect(screen.getByText('Each item goes back where it was.')).toBeInTheDocument()
  })

  // Restore All must scope to the active space: it must restore
  // exactly the ids the space-scoped `list_trash` reported.
  it('calls restore_blocks_by_ids with the space-scoped ids on Restore All confirmation', async () => {
    useUndoStore.setState({ passedOver: false })
    const user = userEvent.setup()
    // See the batch-restore test: the reset makes the counter
    // assertion at the end this restore's alone.
    _resetGraphStructureEventsForTest()
    stubInvoke({
      list_trash: () => ({
        items: [
          makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 }),
          makeBlock({ id: 'B2', content: 'item 2', deleted_at: 1736812800000 }),
        ],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }),
      batch_resolve: () => [],
      restore_blocks_by_ids: () => ({ affected_count: 2 }),
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)

    await screen.findByText('item 1')
    const restoreAllBtn = screen.getByTestId('trash-restore-all-btn')
    await user.click(restoreAllBtn)

    // Confirm the dialog
    const dialog = screen.getByRole('alertdialog')
    const restoreBtn = within(dialog).getByRole('button', { name: 'Restore all' })
    await user.click(restoreBtn)

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('restore_blocks_by_ids', {
        blockIds: ['B1', 'B2'],
      })
    })
    // Everything it brought back is in the graph again.
    await waitFor(() => expect(getGraphStructureKey()).toBe(1))
    expect(useUndoStore.getState().passedOver).toBe(true)
  })

  // #2544 (core regression) — mirrors the Empty Trash cross-space test:
  // `list_trash` filters its fixture by the requested `scope.space_id`, so
  // a block trashed in a DIFFERENT space must never be resurrected by
  // Restore All. Before the fix, this called the unscoped
  // `restore_all_deleted` command, which would have restored
  // 'OTHER_SPACE_BLOCK' too.
  it('never includes another space’s trashed block id when restoring the active space’s trash', async () => {
    const user = userEvent.setup()
    const trashFixture = [
      {
        ...makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 }),
        space: 'SPACE_TEST',
      },
      {
        ...makeBlock({
          id: 'OTHER_SPACE_BLOCK',
          content: 'other space item',
          deleted_at: 1736812800000,
        }),
        space: 'SPACE_OTHER',
      },
    ]
    stubInvoke({
      list_trash: (args) => {
        const { scope } = args as { scope: { kind: string; space_id?: string } }
        const items = trashFixture.filter((b) => b.space === scope.space_id)
        return { items, next_cursor: null, has_more: false, total_count: null }
      },
      batch_resolve: () => [],
      restore_blocks_by_ids: () => ({ affected_count: 1 }),
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)

    await screen.findByText('item 1')
    await user.click(screen.getByTestId('trash-restore-all-btn'))
    const dialog = screen.getByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: 'Restore all' }))

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('restore_blocks_by_ids', { blockIds: ['B1'] })
    })
    // The other space's tombstone must never be sent to restore.
    expect(mockedInvoke).not.toHaveBeenCalledWith(
      'restore_blocks_by_ids',
      expect.objectContaining({ blockIds: expect.arrayContaining(['OTHER_SPACE_BLOCK']) }),
    )
  })

  // Mirrors the Empty Trash drain test: Restore All must walk every
  // `list_trash` page for the active space, not just the first loaded page.
  // See the Empty Trash drain test above for why this routes on the
  // `cursor` argument rather than call order.
  it('drains every list_trash page for the active space before restoring', async () => {
    const user = userEvent.setup()
    stubInvoke({
      list_trash: (args) => {
        const { cursor, scope } = args as { cursor: string | null; scope: unknown }
        expect(scope).toEqual({ kind: 'active', space_id: 'SPACE_TEST' })
        if (cursor == null) {
          return {
            items: [makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 })],
            next_cursor: 'CUR',
            has_more: true,
            total_count: null,
          }
        }
        return {
          items: [makeBlock({ id: 'B2', content: 'item 2', deleted_at: 1736812800000 })],
          next_cursor: null,
          has_more: false,
          total_count: null,
        }
      },
      batch_resolve: () => [],
      restore_blocks_by_ids: () => ({ affected_count: 2 }),
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)

    await screen.findByText('item 1')
    await user.click(screen.getByTestId('trash-restore-all-btn'))
    const dialog = screen.getByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: 'Restore all' }))

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('restore_blocks_by_ids', {
        blockIds: ['B1', 'B2'],
      })
    })
  })

  it('shows success toast with count after restore all', async () => {
    const user = userEvent.setup()
    stubInvoke({
      list_trash: () => ({
        items: [makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 })],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }),
      batch_resolve: () => [],
      restore_blocks_by_ids: () => ({ affected_count: 3 }),
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)

    await screen.findByText('item 1')
    await user.click(screen.getByTestId('trash-restore-all-btn'))
    const dialog = screen.getByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: 'Restore all' }))

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith('3 items restored')
    })
  })

  // Pins the
  // singular wording for a 1-item restore-all.
  it('shows singular success toast when restore all affects exactly 1 item', async () => {
    const user = userEvent.setup()
    stubInvoke({
      list_trash: () => ({
        items: [makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 })],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }),
      batch_resolve: () => [],
      restore_blocks_by_ids: () => ({ affected_count: 1 }),
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)

    await screen.findByText('item 1')
    await user.click(screen.getByTestId('trash-restore-all-btn'))
    const dialog = screen.getByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: 'Restore all' }))

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith('1 item restored')
    })
  })

  it('shows error toast on restore all failure', async () => {
    const user = userEvent.setup()
    stubInvoke({
      list_trash: () => ({
        items: [makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 })],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }),
      batch_resolve: () => [],
      restore_blocks_by_ids: () => {
        throw new Error('DB error')
      },
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)

    await screen.findByText('item 1')
    await user.click(screen.getByTestId('trash-restore-all-btn'))
    const dialog = screen.getByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: 'Restore all' }))

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('Failed to restore all items')
    })
  })

  // `restoreAllDeletedInSpace` chunks the drain and each
  // chunk is its own committed transaction, so a later chunk failing leaves the
  // earlier chunk's rows restored. The failure toast is still the right toast,
  // but the chips and the prefetch expiry both have to learn about the rows
  // that ARE back, or they keep hiding pages that are no longer in the trash.
  // And the toast has to say so too: "Failed to restore all items" over a
  // thousand rows that DID come back is the same understatement
  // `trash.emptyTrashPartial` exists to stop on the purge side.
  it('refreshes the chips and the graph counter when an early restore-all chunk committed before a later one failed', async () => {
    const { announce } = await import('@/lib/announcer')
    const mockedAnnounce = vi.mocked(announce)
    const user = userEvent.setup()
    _resetGraphStructureEventsForTest()
    let restoreCalls = 0
    stubInvoke({
      list_trash: (args) => (restoreCalls === 0 ? listTrashWithUnloadedTail(args) : LEFT_OVER),
      batch_resolve: (args) =>
        ((args['ids'] as string[] | undefined) ?? [])
          .filter((id) => id === 'B1')
          .map((id) => ({ id, title: 'item 1', block_type: 'content', deleted: false })),
      restore_blocks_by_ids: () => {
        restoreCalls += 1
        if (restoreCalls === 1) return { affected_count: MAX_BATCH_BLOCK_IDS }
        throw new Error('db error on second chunk')
      },
      trash_descendant_counts: () => ({}),
    })
    // The committed chunk's chips are back too.
    useResolveStore.getState().set('B1', 'item 1', true)

    render(<TrashView />)

    await screen.findByText('item 1')
    await user.click(screen.getByTestId('trash-restore-all-btn'))
    const dialog = screen.getByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: 'Restore all' }))

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        `Restored ${MAX_BATCH_BLOCK_IDS} items before an error interrupted restoring all`,
      )
    })
    expect(mockedAnnounce).not.toHaveBeenCalled()
    expect(toast.error).not.toHaveBeenCalledWith('Failed to restore all items')
    expect(restoreCalls).toBe(2)
    // What the failure path used to skip.
    await waitFor(() => expect(getGraphStructureKey()).toBe(1))
    await waitFor(() => expect(useResolveStore.getState().resolveStatus('B1')).toBe('active'))
    // The list shows what is still in the Trash.
    expect(await screen.findByText('left over')).toBeInTheDocument()
    expect(screen.queryByText('item 1')).not.toBeInTheDocument()
  })

  it('relabeled batch buttons say Restore selected / Delete selected for good', async () => {
    const user = userEvent.setup()
    mockListAndResolve([makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 })])

    render(<TrashView />)

    await screen.findByText('item 1')

    // Select an item to show the toolbar
    const checkbox = screen.getByTestId('trash-item-checkbox')
    await user.click(checkbox)

    const toolbar = screen.getByRole('toolbar')
    expect(within(toolbar).getByRole('button', { name: /^Restore selected$/i })).toBeInTheDocument()
    expect(
      within(toolbar).getByRole('button', { name: /^Delete selected for good$/i }),
    ).toBeInTheDocument()
  })

  // ── descendant-count badge ──────────────────────────────

  it('fetches descendant counts for every visible trash root', async () => {
    const block1 = makeBlock({
      id: 'R1',
      content: 'root with kids',
      deleted_at: 1736899200000,
    })
    const block2 = makeBlock({
      id: 'R2',
      content: 'lonely root',
      deleted_at: 1736812800000,
    })
    stubInvoke({
      list_trash: () => ({
        items: [block1, block2],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }),
      batch_resolve: () => [],
      trash_descendant_counts: (args) => {
        expect(args).toEqual({ rootIds: ['R1', 'R2'] })
        return { R1: 3 }
      },
    })

    render(<TrashView />)

    await screen.findByText('root with kids')
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('trash_descendant_counts', {
        rootIds: ['R1', 'R2'],
      })
    })
  })

  it('renders +N blocks badge only on roots with cascade-deleted descendants', async () => {
    const blockWithKids = makeBlock({
      id: 'R1',
      content: 'root with kids',
      deleted_at: 1736899200000,
    })
    const lonelyBlock = makeBlock({
      id: 'R2',
      content: 'lonely root',
      deleted_at: 1736812800000,
    })
    stubInvoke({
      list_trash: () => ({
        items: [blockWithKids, lonelyBlock],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }),
      batch_resolve: () => [],
      trash_descendant_counts: () => ({ R1: 3 }),
    })

    render(<TrashView />)

    await screen.findByText('root with kids')

    // Exactly one badge rendered — for R1 (count 3), not R2 (not in map).
    const badges = await screen.findAllByTestId('trash-descendant-badge')
    expect(badges).toHaveLength(1)
    expect(badges[0]).toHaveTextContent('+3 blocks')
  })

  it('renders singular "+1 block" for roots with exactly one descendant', async () => {
    const single = makeBlock({ id: 'R1', content: 'root + 1', deleted_at: 1736899200000 })
    stubInvoke({
      list_trash: () => ({
        items: [single],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }),
      batch_resolve: () => [],
      trash_descendant_counts: () => ({ R1: 1 }),
    })

    render(<TrashView />)

    const badge = await screen.findByTestId('trash-descendant-badge')
    expect(badge).toHaveTextContent('+1 block')
  })

  it('renders no batch-count badge when counts returns empty map', async () => {
    const block = makeBlock({ id: 'R1', content: 'root', deleted_at: 1736899200000 })
    stubInvoke({
      list_trash: () => ({ items: [block], next_cursor: null, has_more: false, total_count: null }),
      batch_resolve: () => [],
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)

    await screen.findByText('root')
    expect(screen.queryByTestId('trash-descendant-badge')).not.toBeInTheDocument()
  })

  it('per-row restore fires with the root id when badge is visible', async () => {
    const user = userEvent.setup()
    const block = makeBlock({
      id: 'R1',
      content: 'root with kids',
      deleted_at: 1736899200000,
    })
    stubInvoke({
      list_trash: () => ({ items: [block], next_cursor: null, has_more: false, total_count: null }),
      batch_resolve: () => [],
      trash_descendant_counts: () => ({ R1: 5 }),
      restore_block: () => ({ block_id: 'R1', restored_count: 6, op_refs: [] }),
    })

    render(<TrashView />)

    // Badge is rendered; action target is still the root id.
    await screen.findByTestId('trash-descendant-badge')
    await user.click(screen.getByTestId('trash-restore-btn'))

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('restore_block', {
        blockId: 'R1',
        deletedAtRef: 1736899200000,
      })
    })
  })

  it('logs warning and keeps list usable when count fetch fails', async () => {
    const block = makeBlock({ id: 'R1', content: 'root', deleted_at: 1736899200000 })
    stubInvoke({
      list_trash: () => ({ items: [block], next_cursor: null, has_more: false, total_count: null }),
      batch_resolve: () => [],
      trash_descendant_counts: () => {
        throw new Error('DB unavailable')
      },
    })

    render(<TrashView />)

    // List still renders, no badge.
    await screen.findByText('root')
    expect(screen.queryByTestId('trash-descendant-badge')).not.toBeInTheDocument()
  })
})

// The Toaster is a polite live region, so a toast is already announced; a
// second `announce()` of the same event makes a screen reader say it twice.
describe('TrashView screen reader feedback is the toast alone', () => {
  it('toasts the batch restore count after Restore selected, without a second announcement', async () => {
    const { announce } = await import('@/lib/announcer')
    const mockedAnnounce = vi.mocked(announce)
    const user = userEvent.setup()
    const blocks = [
      makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 }),
      makeBlock({ id: 'B2', content: 'item 2', deleted_at: 1736812800000 }),
    ]
    stubInvoke({
      list_trash: () => ({ items: blocks, next_cursor: null, has_more: false, total_count: null }),
      batch_resolve: () => [],
      // Single-IPC batch restore.
      restore_blocks_by_ids: () => ({ affected_count: 2 }),
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)
    await screen.findByText('item 1')
    const checkboxes = screen.getAllByTestId('trash-item-checkbox')
    await user.click(checkboxes[0] as HTMLElement)
    await user.click(checkboxes[1] as HTMLElement)
    await user.click(screen.getByRole('button', { name: /Restore selected/i }))

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith('2 blocks restored')
    })
    expect(mockedAnnounce).not.toHaveBeenCalled()
  })

  it('toasts the batch purge count after confirmation, without a second announcement', async () => {
    const { announce } = await import('@/lib/announcer')
    const mockedAnnounce = vi.mocked(announce)
    const user = userEvent.setup()
    const blocks = [
      makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 }),
      makeBlock({ id: 'B2', content: 'item 2', deleted_at: 1736812800000 }),
    ]
    stubInvoke({
      list_trash: () => ({ items: blocks, next_cursor: null, has_more: false, total_count: null }),
      batch_resolve: () => [],
      // Single-IPC batch purge.
      purge_blocks_by_ids: () => ({ affected_count: 2 }),
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)
    await screen.findByText('item 1')
    const checkboxes = screen.getAllByTestId('trash-item-checkbox')
    await user.click(checkboxes[0] as HTMLElement)
    await user.click(checkboxes[1] as HTMLElement)
    await user.click(screen.getByRole('button', { name: /Delete selected for good/i }))
    await user.click(screen.getByRole('button', { name: 'Delete for good' }))

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith('2 blocks permanently deleted')
    })
    expect(mockedAnnounce).not.toHaveBeenCalled()
  })

  // Batch restore failure must surface the error (a toast, mirroring
  // the single-item path) AND keep the selection so the user can retry,
  // rather than silently clearing it.
  it('batch restore failure shows error toast and keeps the selection', async () => {
    const { announce } = await import('@/lib/announcer')
    const mockedAnnounce = vi.mocked(announce)
    const mockedToastError = vi.mocked(toast.error)
    const user = userEvent.setup()
    const blocks = [
      makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 }),
      makeBlock({ id: 'B2', content: 'item 2', deleted_at: 1736812800000 }),
    ]
    stubInvoke({
      list_trash: () => ({ items: blocks, next_cursor: null, has_more: false, total_count: null }),
      batch_resolve: () => [],
      restore_blocks_by_ids: () => {
        throw new Error('DB error')
      },
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)
    await screen.findByText('item 1')
    const checkboxes = screen.getAllByTestId('trash-item-checkbox')
    await user.click(checkboxes[0] as HTMLElement)
    await user.click(checkboxes[1] as HTMLElement)
    await user.click(screen.getByRole('button', { name: /Restore selected/i }))

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith('Failed to restore selected blocks')
    })
    expect(mockedAnnounce).not.toHaveBeenCalled()
    expect(vi.mocked(toast.success)).not.toHaveBeenCalled()

    // Selection preserved (toolbar still shows 2 selected, both rows checked).
    const toolbar = screen.getByRole('toolbar')
    expect(within(toolbar).getByText('2 selected')).toBeInTheDocument()
    for (const cb of screen.getAllByTestId('trash-item-checkbox')) {
      expect(cb).toBeChecked()
    }

    // And the LISTING is refreshed. The backend now refuses a live
    // id, so the likeliest cause of this failure is a stale listing (another
    // window restored one of these rows). Without a reload every retry hits
    // the same stale rows and fails identically, which is the shape the
    // restore handler's comment in `TrashView.tsx` explicitly avoids.
    // Asserted as "more than the initial load", so it cannot pass on the
    // mount fetch alone.
    await waitFor(() => {
      const listCalls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'list_trash')
      expect(listCalls.length).toBeGreaterThan(1)
    })
  })

  // Batch purge failure: same contract (error toast, dialog closes,
  // selection preserved).
  it('batch purge failure shows error toast and keeps the selection', async () => {
    const { announce } = await import('@/lib/announcer')
    const mockedAnnounce = vi.mocked(announce)
    const mockedToastError = vi.mocked(toast.error)
    const user = userEvent.setup()
    const blocks = [
      makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 }),
      makeBlock({ id: 'B2', content: 'item 2', deleted_at: 1736812800000 }),
    ]
    stubInvoke({
      list_trash: () => ({ items: blocks, next_cursor: null, has_more: false, total_count: null }),
      batch_resolve: () => [],
      purge_blocks_by_ids: () => {
        throw new Error('DB error')
      },
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)
    await screen.findByText('item 1')
    const checkboxes = screen.getAllByTestId('trash-item-checkbox')
    await user.click(checkboxes[0] as HTMLElement)
    await user.click(checkboxes[1] as HTMLElement)
    await user.click(screen.getByRole('button', { name: /Delete selected for good/i }))
    await user.click(screen.getByRole('button', { name: 'Delete for good' }))

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith("Couldn't delete the selected items")
    })
    expect(mockedAnnounce).not.toHaveBeenCalled()
    expect(vi.mocked(toast.success)).not.toHaveBeenCalled()

    // Confirmation dialog closed, but selection preserved for retry.
    expect(screen.queryByText(/Delete 2 items for good\?/i)).not.toBeInTheDocument()
    const toolbar = screen.getByRole('toolbar')
    expect(within(toolbar).getByText('2 selected')).toBeInTheDocument()
    for (const cb of screen.getAllByTestId('trash-item-checkbox')) {
      expect(cb).toBeChecked()
    }
  })

  // `purge_blocks_by_ids` rejects the whole batch with
  // `invalid_operation` when it contains an already-restored (live) id: the
  // listing this selection came from is stale. Unlike the generic failure
  // above, a retry of the same selection would fail identically, so this
  // path must refresh the listing and clear the stale selection instead of
  // the generic toast + kept-selection contract.
  it('batch purge InvalidOperation refreshes the listing and clears the stale selection', async () => {
    const { announce } = await import('@/lib/announcer')
    const mockedAnnounce = vi.mocked(announce)
    const mockedToastError = vi.mocked(toast.error)
    const user = userEvent.setup()
    const blocks = [
      makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 }),
      makeBlock({ id: 'B2', content: 'item 2', deleted_at: 1736812800000 }),
    ]
    let listTrashCalls = 0
    stubInvoke({
      list_trash: () => {
        listTrashCalls += 1
        return { items: blocks, next_cursor: null, has_more: false, total_count: null }
      },
      batch_resolve: () => [],
      purge_blocks_by_ids: () => {
        // B2 was restored elsewhere between the listing render and this purge.
        const rejection: AppError = {
          kind: 'invalid_operation',
          message: 'batch contains a live block',
        }
        throw rejection
      },
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)
    await screen.findByText('item 1')
    const listTrashCallsBeforePurge = listTrashCalls
    const checkboxes = screen.getAllByTestId('trash-item-checkbox')
    await user.click(checkboxes[0] as HTMLElement)
    await user.click(checkboxes[1] as HTMLElement)
    await user.click(screen.getByRole('button', { name: /Delete selected for good/i }))
    await user.click(screen.getByRole('button', { name: 'Delete for good' }))

    await waitFor(() => {
      expect(mockedToastError).toHaveBeenCalledWith(
        'The trash listing was out of date and has been refreshed',
      )
    })
    expect(mockedAnnounce).not.toHaveBeenCalled()
    // NOT the generic failure copy — a retry-worded toast would be
    // misleading here since the same selection would fail identically.
    expect(mockedToastError).not.toHaveBeenCalledWith("Couldn't delete the selected items")
    expect(vi.mocked(toast.success)).not.toHaveBeenCalled()

    // The listing was refreshed…
    await waitFor(() => {
      expect(listTrashCalls).toBeGreaterThan(listTrashCallsBeforePurge)
    })
    // …and the stale selection cleared (no toolbar, nothing checked).
    expect(screen.queryByRole('toolbar')).not.toBeInTheDocument()
  })

  it('toasts the trash emptied count on Empty Trash success, without a second announcement', async () => {
    const { announce } = await import('@/lib/announcer')
    const mockedAnnounce = vi.mocked(announce)
    const user = userEvent.setup()
    stubInvoke({
      list_trash: () => ({
        items: [makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 })],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }),
      batch_resolve: () => [],
      purge_blocks_by_ids: () => ({ affected_count: 5 }),
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)
    await screen.findByText('item 1')
    await user.click(screen.getByTestId('trash-empty-trash-btn'))
    await user.click(screen.getByRole('button', { name: 'Empty Trash' }))

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith('Trash emptied')
    })
    expect(mockedAnnounce).not.toHaveBeenCalled()
  })

  it('toasts the failure when empty trash backend rejects, without a second announcement', async () => {
    const { announce } = await import('@/lib/announcer')
    const mockedAnnounce = vi.mocked(announce)
    const user = userEvent.setup()
    stubInvoke({
      list_trash: () => ({
        items: [makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 })],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }),
      batch_resolve: () => [],
      purge_blocks_by_ids: () => {
        throw new Error('DB error')
      },
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)
    await screen.findByText('item 1')
    await user.click(screen.getByTestId('trash-empty-trash-btn'))
    await user.click(screen.getByRole('button', { name: 'Empty Trash' }))

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('Failed to empty trash')
    })
    expect(mockedAnnounce).not.toHaveBeenCalled()
  })
})

// =========================================================================
// Sub-fix 2/3/8: descendant badge stability, batch toolbar
// keyboard shortcuts, and large-batch restore confirmation.
// =========================================================================

describe('TrashView  batch toolbar interaction', () => {
  // -- sub-fix 2: badge testid + nowrap utility ----------------------------
  it('descendant badge carries the stable testid and whitespace-nowrap', async () => {
    const block = makeBlock({
      id: 'R1',
      content: 'root with kids',
      deleted_at: 1736899200000,
    })
    stubInvoke({
      list_trash: () => ({ items: [block], next_cursor: null, has_more: false, total_count: null }),
      batch_resolve: () => [],
      trash_descendant_counts: () => ({ R1: 4 }),
    })

    render(<TrashView />)

    const badge = await screen.findByTestId('trash-descendant-badge')
    expect(badge).toHaveTextContent('+4 blocks')
    // The defensive whitespace-nowrap utility is on the badge regardless of
    // any future Badge variant changes.
    expect(badge.className).toContain('whitespace-nowrap')
  })

  // -- sub-fix 3: keyboard shortcuts ---------------------------------------
  // The shortcuts listen on `document`; the cursor ring is gated on the grid's
  // :focus-visible, so a navigation key brings DOM focus to the grid.
  it('an arrow key pressed with focus outside the list moves DOM focus onto the grid', async () => {
    const user = userEvent.setup()
    stubInvoke({
      list_trash: () => ({
        items: [
          makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 }),
          makeBlock({ id: 'B2', content: 'item 2', deleted_at: 1736812800000 }),
        ],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }),
      batch_resolve: () => [],
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)
    await screen.findByText('item 1')
    const grid = screen.getByRole('grid')
    expect(grid).not.toHaveFocus()

    await user.keyboard('{ArrowDown}')

    expect(grid).toHaveFocus()
    expect(grid).toHaveAttribute('aria-activedescendant', 'trash-item-B2')
  })

  it('Shift+R triggers batch restore (gated by the >5 confirm)', async () => {
    const user = userEvent.setup()
    const blocks = [
      makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 }),
      makeBlock({ id: 'B2', content: 'item 2', deleted_at: 1736812800000 }),
    ]
    stubInvoke({
      list_trash: () => ({ items: blocks, next_cursor: null, has_more: false, total_count: null }),
      batch_resolve: () => [],
      trash_descendant_counts: () => ({}),
      // Single-IPC batch restore.
      restore_blocks_by_ids: () => ({ affected_count: 2 }),
    })

    render(<TrashView />)
    await screen.findByText('item 1')

    // Select both items via the row checkboxes.
    const checkboxes = screen.getAllByTestId('trash-item-checkbox')
    await user.click(checkboxes[0] as HTMLElement)
    await user.click(checkboxes[1] as HTMLElement)

    // The keydown handler ignores events while focus is in an INPUT — move
    // focus to the document body to mimic the user releasing the checkbox.
    ;(document.activeElement as HTMLElement)?.blur()

    // Selection ≤ 5 → Shift+R restores immediately, no confirmation dialog.
    await user.keyboard('{Shift>}R{/Shift}')

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('restore_blocks_by_ids', {
        blockIds: ['B1', 'B2'],
      })
    })
  })

  it('Shift+Delete opens the batch purge confirmation dialog', async () => {
    const user = userEvent.setup()
    const blocks = [makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 })]
    stubInvoke({
      list_trash: () => ({ items: blocks, next_cursor: null, has_more: false, total_count: null }),
      batch_resolve: () => [],
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)
    await screen.findByText('item 1')

    await user.click(screen.getByTestId('trash-item-checkbox'))
    ;(document.activeElement as HTMLElement)?.blur()

    // Trigger the shortcut.
    await user.keyboard('{Shift>}{Delete}{/Shift}')

    // Batch purge confirmation should be visible.
    expect(await screen.findByText(/Delete 1 items? for good/i)).toBeInTheDocument()
  })

  it('with nothing selected, Shift+R restores the row under the cursor and Shift+Delete does nothing', async () => {
    const user = userEvent.setup()
    const blocks = [makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 })]
    stubInvoke({
      list_trash: () => ({ items: blocks, next_cursor: null, has_more: false, total_count: null }),
      batch_resolve: () => [],
      trash_descendant_counts: () => ({}),
      restore_block: () => ({ block_id: 'B1', restored_count: 1, op_refs: [] }),
    })

    render(<TrashView />)
    await screen.findByText('item 1')

    await user.keyboard('{Home}{Shift>}R{/Shift}')
    await user.keyboard('{Shift>}{Delete}{/Shift}')

    await waitFor(() =>
      expect(mockedInvoke).toHaveBeenCalledWith(
        'restore_block',
        expect.objectContaining({ blockId: 'B1' }),
      ),
    )
    expect(mockedInvoke).not.toHaveBeenCalledWith('purge_blocks_by_ids', expect.anything())
    expect(screen.queryByText(/Delete \d+ items for good\?/i)).not.toBeInTheDocument()
  })

  it('aria-keyshortcuts are advertised on the batch action buttons', async () => {
    const user = userEvent.setup()
    const block = makeBlock({ id: 'B1', content: 'item 1', deleted_at: 1736899200000 })
    stubInvoke({
      list_trash: () => ({ items: [block], next_cursor: null, has_more: false, total_count: null }),
      batch_resolve: () => [],
      trash_descendant_counts: () => ({}),
    })

    render(<TrashView />)
    await screen.findByText('item 1')

    await user.click(screen.getByTestId('trash-item-checkbox'))

    expect(screen.getByTestId('trash-batch-restore-btn')).toHaveAttribute(
      'aria-keyshortcuts',
      'Shift+R',
    )
    expect(screen.getByTestId('trash-batch-purge-btn')).toHaveAttribute(
      'aria-keyshortcuts',
      'Shift+Delete',
    )
  })

  // -- sub-fix 8: large-batch restore confirmation -------------------------
  it('large batch restore (>5) opens a confirmation dialog before restoring', async () => {
    const user = userEvent.setup()
    const blocks = Array.from({ length: 6 }, (_, i) =>
      makeBlock({ id: `B${i}`, content: `item ${i}`, deleted_at: 1736899200000 }),
    )
    let restoreCalls = 0
    stubInvoke({
      list_trash: () => ({ items: blocks, next_cursor: null, has_more: false, total_count: null }),
      batch_resolve: () => [],
      trash_descendant_counts: () => ({}),
      restore_blocks_by_ids: () => {
        restoreCalls++
        return { affected_count: 6 }
      },
    })

    render(<TrashView />)
    await screen.findByText('item 0')

    // Click the first checkbox to mount the batch toolbar (Select all lives there).
    const checkboxes = screen.getAllByTestId('trash-item-checkbox')
    await user.click(checkboxes[0] as HTMLElement)
    await user.click(screen.getByRole('button', { name: /^Select all$/i }))

    // Click Restore — this should open the confirmation dialog, NOT restore yet.
    await user.click(screen.getByTestId('trash-batch-restore-btn'))

    // Dialog open, no restore call yet.
    expect(await screen.findByTestId('trash-batch-restore-confirm')).toBeInTheDocument()
    expect(restoreCalls).toBe(0)

    // Confirm — now the actual batch restore fires.
    await user.click(screen.getByTestId('trash-batch-restore-yes'))

    // Single IPC for the entire batch.
    await waitFor(() => {
      expect(restoreCalls).toBe(1)
    })
  })

  it('small batch restore (<=5) skips the confirmation dialog', async () => {
    const user = userEvent.setup()
    const blocks = Array.from({ length: 3 }, (_, i) =>
      makeBlock({ id: `B${i}`, content: `item ${i}`, deleted_at: 1736899200000 }),
    )
    stubInvoke({
      list_trash: () => ({ items: blocks, next_cursor: null, has_more: false, total_count: null }),
      batch_resolve: () => [],
      trash_descendant_counts: () => ({}),
      restore_blocks_by_ids: () => ({ affected_count: 3 }),
    })

    render(<TrashView />)
    await screen.findByText('item 0')

    // Select all 3 items.
    const checkboxes = screen.getAllByTestId('trash-item-checkbox')
    for (const cb of checkboxes) {
      await user.click(cb as HTMLElement)
    }

    // Click Restore — should fire immediately (no confirmation dialog).
    await user.click(screen.getByTestId('trash-batch-restore-btn'))

    expect(screen.queryByTestId('trash-batch-restore-confirm')).not.toBeInTheDocument()
    // Single batch IPC for the whole selection.
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('restore_blocks_by_ids', {
        blockIds: ['B0', 'B1', 'B2'],
      })
    })
  })

  it('cancelling the large-batch restore dialog leaves selection untouched', async () => {
    const user = userEvent.setup()
    const blocks = Array.from({ length: 6 }, (_, i) =>
      makeBlock({ id: `B${i}`, content: `item ${i}`, deleted_at: 1736899200000 }),
    )
    stubInvoke({
      list_trash: () => ({ items: blocks, next_cursor: null, has_more: false, total_count: null }),
      batch_resolve: () => [],
      trash_descendant_counts: () => ({}),
      restore_blocks_by_ids: () => ({ affected_count: 6 }),
    })

    render(<TrashView />)
    await screen.findByText('item 0')

    const checkboxes = screen.getAllByTestId('trash-item-checkbox')
    await user.click(checkboxes[0] as HTMLElement)
    await user.click(screen.getByRole('button', { name: /^Select all$/i }))

    await user.click(screen.getByTestId('trash-batch-restore-btn'))
    expect(await screen.findByTestId('trash-batch-restore-confirm')).toBeInTheDocument()

    // Cancel.
    await user.click(screen.getByTestId('trash-batch-restore-no'))

    await waitFor(() => {
      expect(screen.queryByTestId('trash-batch-restore-confirm')).not.toBeInTheDocument()
    })
    expect(mockedInvoke).not.toHaveBeenCalledWith('restore_blocks_by_ids', expect.anything())
  })
})

describe('TrashView  purge button tooltip', () => {
  it('purge button is wrapped in a Tooltip and shows the localised content on hover', async () => {
    const user = userEvent.setup()
    mockListAndResolve([
      makeBlock({ id: 'B1', content: 'deleted item', deleted_at: 1736899200000 }),
    ])

    render(<TrashView />)

    const purgeBtn = await screen.findByTestId('trash-purge-btn')
    await user.hover(purgeBtn)

    const tooltip = await screen.findByRole('tooltip')
    expect(tooltip).toHaveTextContent('Permanently delete (cannot be undone)')
  })

  it('purge tooltip mentions "cannot be undone"', async () => {
    const user = userEvent.setup()
    mockListAndResolve([
      makeBlock({ id: 'B1', content: 'deleted item', deleted_at: 1736899200000 }),
    ])

    render(<TrashView />)

    const purgeBtn = await screen.findByTestId('trash-purge-btn')
    await user.hover(purgeBtn)

    const tooltip = await screen.findByRole('tooltip')
    expect(tooltip.textContent ?? '').toMatch(/cannot be undone/i)
  })

  it("restore button's existing tooltip is unchanged", async () => {
    const user = userEvent.setup()
    mockListAndResolve([
      makeBlock({ id: 'B1', content: 'deleted item', deleted_at: 1736899200000 }),
    ])

    render(<TrashView />)

    const restoreBtn = await screen.findByTestId('trash-restore-btn')
    await user.hover(restoreBtn)

    const tooltip = await screen.findByRole('tooltip')
    expect(tooltip).toHaveTextContent('Restore this block from trash')
  })
})

describe('TrashView  batch restore threshold tooltip', () => {
  it('batch-restore button tooltip surfaces the >5 confirmation threshold', async () => {
    const user = userEvent.setup()
    mockListAndResolve([
      makeBlock({ id: 'B1', content: 'deleted item', deleted_at: 1736899200000 }),
    ])

    render(<TrashView />)
    await screen.findByText('deleted item')

    // Selection toolbar (and the batch-restore button) only mounts when at
    // least one row is selected.
    await user.click(screen.getByTestId('trash-item-checkbox'))

    const batchRestoreBtn = await screen.findByTestId('trash-batch-restore-btn')
    await user.hover(batchRestoreBtn)

    const tooltip = await screen.findByRole('tooltip')
    expect(tooltip).toHaveTextContent('Confirms restore for more than 5 items')
  })
})

// A chip whose target the restore brought back (the row itself or a
// descendant its cascade restored) goes live.
describe('TrashView restores — chips', () => {
  /** The row restored, plus a chip-cached child of it the listing never shows. */
  function stubRestore(handlers: Readonly<TypedInvokeHandlers>) {
    stubInvoke({
      list_trash: () => ({
        items: [makeBlock({ id: 'R1', content: 'restorable', deleted_at: 1736899200000 })],
        next_cursor: null,
        has_more: false,
        total_count: null,
      }),
      trash_descendant_counts: () => ({}),
      batch_resolve: (args) =>
        ((args['ids'] as string[] | undefined) ?? [])
          .filter((id) => id === 'R1' || id === 'R1_CHILD')
          .map((id) => ({ id, title: id, block_type: 'content', deleted: false })),
      ...handlers,
    })
    useResolveStore.getState().set('R1', 'R1', true)
    useResolveStore.getState().set('R1_CHILD', 'R1_CHILD', true)
  }

  async function expectChipsLive() {
    await waitFor(() => {
      expect(useResolveStore.getState().resolveStatus('R1_CHILD')).toBe('active')
    })
    expect(useResolveStore.getState().resolveStatus('R1')).toBe('active')
  }

  it('single restore', async () => {
    const user = userEvent.setup()
    stubRestore({ restore_block: () => ({ block_id: 'R1', restored_count: 2, op_refs: [] }) })
    render(<TrashView />)

    await user.click(await screen.findByTestId('trash-restore-btn'))

    await expectChipsLive()
  })

  it('batch restore', async () => {
    const user = userEvent.setup()
    stubRestore({ restore_blocks_by_ids: () => ({ affected_count: 2 }) })
    render(<TrashView />)

    await user.click(await screen.findByTestId('trash-item-checkbox'))
    await user.click(screen.getByRole('button', { name: /Restore selected/i }))

    await expectChipsLive()
  })

  it('Restore all', async () => {
    const user = userEvent.setup()
    stubRestore({ restore_blocks_by_ids: () => ({ affected_count: 2 }) })
    render(<TrashView />)

    await screen.findByText('restorable')
    await user.click(screen.getByTestId('trash-restore-all-btn'))
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Restore all' }),
    )

    await expectChipsLive()
  })

  it('a failed restore leaves the chips deleted', async () => {
    const user = userEvent.setup()
    stubRestore({ restore_block: () => Promise.reject(new Error('restore failed')) })
    render(<TrashView />)

    await user.click(await screen.findByTestId('trash-restore-btn'))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to restore block'))
    expect(useResolveStore.getState().resolveStatus('R1_CHILD')).toBe('deleted')
  })

  // The backend refuses to revive a tag whose name a live tag now
  // holds, and the toast shows the refusal's own words.
  const nameTakenToast = "a tag named 'restorable' already exists in this space"
  const nameTaken = () =>
    Promise.reject({ kind: 'validation', code: 'DuplicatePageTitle', message: nameTakenToast })

  it('a restore refused for a taken tag name says why', async () => {
    const user = userEvent.setup()
    stubRestore({ restore_block: nameTaken })
    render(<TrashView />)

    await user.click(await screen.findByTestId('trash-restore-btn'))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(nameTakenToast))
  })

  it('a batch restore refused for a taken tag name says why', async () => {
    const user = userEvent.setup()
    stubRestore({ restore_blocks_by_ids: nameTaken })
    render(<TrashView />)

    await screen.findByText('restorable')
    await user.click(screen.getAllByTestId('trash-item-checkbox')[0] as HTMLElement)
    await user.click(screen.getByRole('button', { name: /Restore selected/i }))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(nameTakenToast))
  })

  it('a restore-all refused for a taken tag name says why', async () => {
    const user = userEvent.setup()
    stubRestore({ restore_blocks_by_ids: nameTaken })
    render(<TrashView />)

    await screen.findByText('restorable')
    await user.click(screen.getByTestId('trash-restore-all-btn'))
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Restore all' }),
    )

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(nameTakenToast))
  })

  it('any other refusal keeps the generic copy', async () => {
    const user = userEvent.setup()
    stubRestore({
      restore_block: () => Promise.reject({ kind: 'validation', message: 'deleted_at mismatch' }),
    })
    render(<TrashView />)

    await user.click(await screen.findByTestId('trash-restore-btn'))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to restore block'))
  })
})

/**
 * A confirmed bulk action that resolves with a count of 0 while rows are
 * listed reports a failure instead of staying silent, and logs one listed id
 * so the log shows its shape. The backend canonicalises the ids it receives
 * and matches them byte for byte, so a stored id that is not canonical is
 * listed but never matched; the call then resolves `{ affected_count: 0 }`.
 * The real-backend repro is `e2e-tauri/trash-bulk-noncanonical-ids.e2e.ts`.
 */
describe('TrashView bulk action that changes nothing', () => {
  const BLOCKS = [
    makeBlock({ id: 'b1', content: 'item 1', deleted_at: 1736899200000 }),
    makeBlock({ id: 'b2', content: 'item 2', deleted_at: 1736812800000 }),
  ]

  beforeEach(() => {
    stubInvoke({
      list_trash: () => ({ items: BLOCKS, next_cursor: null, has_more: false, total_count: null }),
      batch_resolve: () => [],
      trash_descendant_counts: () => ({}),
      purge_blocks_by_ids: () => ({ affected_count: 0 }),
      restore_blocks_by_ids: () => ({ affected_count: 0 }),
    })
  })

  async function selectBoth(user: ReturnType<typeof userEvent.setup>): Promise<void> {
    const [first, second] = screen.getAllByTestId('trash-item-checkbox')
    await user.click(first as HTMLElement)
    await user.click(second as HTMLElement)
  }

  it('Empty trash reports a failure and logs a listed id', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const user = userEvent.setup()
    render(<TrashView />)
    await screen.findByText('item 1')
    await user.click(screen.getByTestId('trash-empty-trash-btn'))
    await user.click(screen.getByRole('button', { name: 'Empty Trash' }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to empty trash'))
    expect(toast.success).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith('TrashView', 'empty trash changed nothing', {
      listed: 2,
      sample: 'b1',
    })
  })

  it('Restore all reports a failure and logs a listed id', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const user = userEvent.setup()
    render(<TrashView />)
    await screen.findByText('item 1')
    await user.click(screen.getByTestId('trash-restore-all-btn'))
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Restore all' }),
    )
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to restore all items'))
    expect(toast.success).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith('TrashView', 'restore all changed nothing', {
      listed: 2,
      sample: 'b1',
    })
  })

  it('batch purge reports a failure and logs a listed id', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const user = userEvent.setup()
    render(<TrashView />)
    await screen.findByText('item 1')
    await selectBoth(user)
    await user.click(screen.getByTestId('trash-batch-purge-btn'))
    await user.click(screen.getByRole('button', { name: 'Delete for good' }))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Couldn't delete the selected items"),
    )
    expect(toast.success).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith('TrashView', 'batch purge changed nothing', {
      listed: 2,
      sample: 'b1',
    })
  })

  it('batch restore reports a failure and logs a listed id', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const user = userEvent.setup()
    render(<TrashView />)
    await screen.findByText('item 1')
    await selectBoth(user)
    await user.click(screen.getByTestId('trash-batch-restore-btn'))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Failed to restore selected blocks'),
    )
    expect(toast.success).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith('TrashView', 'batch restore changed nothing', {
      listed: 2,
      sample: 'b1',
    })
  })

  it('has no a11y violations', async () => {
    const { container } = render(<TrashView />)
    await screen.findByText('item 1')
    expect(await axe(container)).toHaveNoViolations()
  })
})
