/**
 * Tests for useTrashBreadcrumbs — owning-page resolution via the
 * `batchResolve` IPC, with cancellation on prop change and a
 * deletedPage fallback for purged or missing pages.
 */

import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The hook now calls the generated `commands.batchResolve`, so
// mocking only the hand-written wrapper no longer intercepts. Back the
// generated surface instead, resolving the same typed-result envelope `unwrap`
// expects.
const mockedBatchResolve = vi.hoisted(() => vi.fn())

vi.mock('@/lib/bindings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/bindings')>()
  return {
    ...actual,
    commands: {
      ...actual.commands,
      batchResolve: (...args: unknown[]) =>
        mockedBatchResolve(...args).then((data: unknown) => ({ status: 'ok', data })),
    },
  }
})

vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

import { makeBlock } from '@/__tests__/fixtures'
import { useTrashBreadcrumbs } from '@/hooks/useTrashBreadcrumbs'
import type { BlockRow, ResolvedBlock } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { useSpaceStore } from '@/stores/space'

const mockedLoggerWarn = vi.mocked(logger.warn)

beforeEach(() => {
  vi.clearAllMocks()
  // Breadcrumb resolution carries the active space.
  useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
})

describe('useTrashBreadcrumbs', () => {
  it('names a journal day as the rest of the app does', async () => {
    mockedBatchResolve.mockResolvedValue([
      { id: 'D', title: '2026-11-04', block_type: 'page', deleted: false },
    ] satisfies ResolvedBlock[])
    const blocks: BlockRow[] = [makeBlock({ id: 'A', page_id: 'D' })]
    const { result } = renderHook(() => useTrashBreadcrumbs(blocks))
    await waitFor(() =>
      expect(result.current.getPageLabel(blocks[0] as BlockRow)).toBe('Wed, Nov 4, 2026'),
    )
  })

  it('dispatches nothing while there is no active space, then resolves once one hydrates', async () => {
    useSpaceStore.setState({ currentSpaceId: null })
    mockedBatchResolve.mockResolvedValue([
      { id: 'P1', title: 'Page One', block_type: 'page', deleted: false },
    ] satisfies ResolvedBlock[])
    const blocks: BlockRow[] = [makeBlock({ id: 'A', page_id: 'P1' })]
    const { result, rerender } = renderHook(() => useTrashBreadcrumbs(blocks))
    rerender()

    expect(mockedBatchResolve).not.toHaveBeenCalled()
    expect(result.current.getPageLabel(blocks[0] as BlockRow)).toBe(undefined)

    // Hydration is the trigger: the same blocks resolve once a space is known.
    act(() => {
      useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
    })
    await waitFor(() => {
      expect(result.current.getPageLabel(blocks[0] as BlockRow)).toBe('Page One')
    })
    expect(mockedBatchResolve).toHaveBeenCalledWith(['P1'], { kind: 'active', space_id: 'SPACE_1' })
  })

  it('returns null for blocks without a page_id and never invokes batchResolve', () => {
    const blocks: BlockRow[] = [makeBlock({ id: 'A', page_id: null })]
    const { result } = renderHook(() => useTrashBreadcrumbs(blocks))

    expect(result.current.getPageLabel(blocks[0] as BlockRow)).toBe(null)
    expect(mockedBatchResolve).not.toHaveBeenCalled()
  })

  it('returns the resolved page title after batchResolve fulfills', async () => {
    mockedBatchResolve.mockResolvedValueOnce([
      { id: 'P1', title: 'Project Alpha', block_type: 'page', deleted: false },
    ])
    const blocks: BlockRow[] = [makeBlock({ id: 'A', page_id: 'P1' })]

    const { result } = renderHook(() => useTrashBreadcrumbs(blocks))

    expect(mockedBatchResolve).toHaveBeenCalledWith(['P1'], { kind: 'active', space_id: 'SPACE_1' })
    // Before resolve flushes: page map empty, so neither has a name yet.
    expect(result.current.getPageLabel(blocks[0] as BlockRow)).toBe(undefined)
    expect(result.current.getPageTitle(blocks[0] as BlockRow)).toBe(null)

    await waitFor(() => {
      expect(result.current.getPageLabel(blocks[0] as BlockRow)).toBe('Project Alpha')
    })
  })

  it('returns the deletedPage fallback when the page is missing from the resolved set', async () => {
    mockedBatchResolve.mockResolvedValueOnce([])
    const blocks: BlockRow[] = [makeBlock({ id: 'A', page_id: 'GONE' })]

    const { result } = renderHook(() => useTrashBreadcrumbs(blocks))

    await waitFor(() => {
      expect(result.current.getPageLabel(blocks[0] as BlockRow)).toBe(t('trash.deletedPage'))
    })
  })

  // A page in the Trash too keeps its title.
  it('names a page that is in the Trash too, marked deleted', async () => {
    mockedBatchResolve.mockResolvedValueOnce([
      { id: 'P1', title: 'Project Alpha', block_type: 'page', deleted: true },
    ] satisfies ResolvedBlock[])
    const blocks: BlockRow[] = [makeBlock({ id: 'A', page_id: 'P1' })]

    const { result } = renderHook(() => useTrashBreadcrumbs(blocks))

    await waitFor(() => {
      expect(result.current.getPageLabel(blocks[0] as BlockRow)).toBe(
        t('trash.deletedPageNamed', { page: 'Project Alpha' }),
      )
    })
  })

  it('gives a deleted page no origin of its own, only the blocks deleted from it', async () => {
    mockedBatchResolve.mockResolvedValueOnce([
      { id: 'P1', title: 'Trip ideas', block_type: 'page', deleted: true },
    ] satisfies ResolvedBlock[])
    const page = makeBlock({ id: 'P1', page_id: 'P1', block_type: 'page', content: 'Trip ideas' })
    const child = makeBlock({ id: 'A', page_id: 'P1' })
    const blocks = [page, child]
    const { result } = renderHook(() => useTrashBreadcrumbs(blocks))

    await waitFor(() => {
      expect(result.current.getPageLabel(child)).toBe(
        t('trash.deletedPageNamed', { page: 'Trip ideas' }),
      )
    })
    expect(result.current.getPageTitle(child)).toBe('Trip ideas')
    expect(result.current.getPageLabel(page)).toBe(null)
    expect(result.current.getPageTitle(page)).toBe(null)
  })

  it('calls a live page without a title untitled, not deleted', async () => {
    mockedBatchResolve.mockResolvedValueOnce([
      { id: 'P1', title: null, block_type: 'page', deleted: false },
    ] satisfies ResolvedBlock[])
    const blocks: BlockRow[] = [makeBlock({ id: 'A', page_id: 'P1' })]

    const { result } = renderHook(() => useTrashBreadcrumbs(blocks))

    await waitFor(() => {
      expect(result.current.getPageLabel(blocks[0] as BlockRow)).toBe(t('common.untitled'))
    })
  })

  it('cancels an in-flight resolve when blockIds change before it settles', async () => {
    let resolveFirst: (value: ResolvedBlock[]) => void = () => {}
    mockedBatchResolve.mockImplementationOnce(
      () =>
        new Promise<ResolvedBlock[]>((resolve) => {
          resolveFirst = resolve
        }),
    )
    mockedBatchResolve.mockResolvedValueOnce([
      { id: 'P2', title: 'Second Parent', block_type: 'page', deleted: false },
    ])

    const initial: BlockRow[] = [makeBlock({ id: 'A', page_id: 'P1' })]
    const { result, rerender } = renderHook(
      ({ blocks }: { blocks: BlockRow[] }) => useTrashBreadcrumbs(blocks),
      { initialProps: { blocks: initial } },
    )

    const next: BlockRow[] = [makeBlock({ id: 'B', page_id: 'P2' })]
    rerender({ blocks: next })

    // Resolve the cancelled (first) promise with stale data — it must be
    // ignored, leaving the map populated only by the second resolve.
    resolveFirst([{ id: 'P1', title: 'Stale First', block_type: 'page', deleted: false }])

    await waitFor(() => {
      expect(result.current.getPageLabel(next[0] as BlockRow)).toBe('Second Parent')
    })
    expect(mockedBatchResolve).toHaveBeenCalledTimes(2)
  })

  it('logs a warning and leaves the page map empty when batchResolve rejects', async () => {
    mockedBatchResolve.mockRejectedValueOnce(new Error('ipc-fail'))
    const blocks: BlockRow[] = [makeBlock({ id: 'A', page_id: 'P1' })]

    const { result } = renderHook(() => useTrashBreadcrumbs(blocks))

    await waitFor(() => {
      expect(mockedLoggerWarn).toHaveBeenCalledWith(
        'TrashView',
        'breadcrumb resolution failed',
        undefined,
        expect.any(Error),
      )
    })

    // No name is coming, so the row has no line to keep for one.
    expect(result.current.getPageLabel(blocks[0] as BlockRow)).toBe(null)
  })
})
