import { act, renderHook, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useHistoryDiffToggle } from '@/hooks/useHistoryDiffToggle'
import type { DiffSpan, HistoryEntry } from '@/lib/bindings'

const { mockComputeEditDiff } = vi.hoisted(() => ({ mockComputeEditDiff: vi.fn() }))

vi.mock('@/lib/bindings', () => ({
  commands: {
    computeEditDiff: (...args: unknown[]) => mockComputeEditDiff(...args),
  },
}))

/** Wrap a value in the `Result`-shaped IPC envelope `commands.*` returns. */
const ok = <T>(data: T) => ({ status: 'ok' as const, data })

vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

import { logger } from '@/lib/logger'

const mockedComputeEditDiff = mockComputeEditDiff
const mockedToastError = vi.mocked(toast.error)
const mockedLoggerWarn = vi.mocked(logger.warn)

function makeEntry(overrides: Partial<HistoryEntry> = {}): HistoryEntry {
  return {
    device_id: 'dev-1',
    seq: 1,
    op_type: 'edit_block',
    payload: JSON.stringify({ to_text: 'hello' }),
    created_at: 1704067200000,
    is_replicated: false,
    is_undo: false,
    agent: null,
    ...overrides,
  }
}

const fakeDiff: DiffSpan[] = [{ tag: 'Equal', value: 'hello' }]

describe('useHistoryDiffToggle', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('starts with empty expandedKeys, diffCache, loadingDiffs', () => {
    const { result } = renderHook(() => useHistoryDiffToggle<number>((entry) => entry.seq))
    expect(result.current.expandedKeys.size).toBe(0)
    expect(result.current.diffCache.size).toBe(0)
    expect(result.current.loadingDiffs.size).toBe(0)
  })

  it('expands an entry and fetches diff', async () => {
    mockedComputeEditDiff.mockResolvedValue(ok(fakeDiff))

    const { result } = renderHook(() => useHistoryDiffToggle<number>((entry) => entry.seq))

    const entry = makeEntry({ seq: 42 })

    await act(async () => {
      await result.current.handleToggleDiff(entry)
    })

    expect(result.current.expandedKeys.has(42)).toBe(true)
    expect(result.current.diffCache.get(42)).toEqual(fakeDiff)
    expect(result.current.loadingDiffs.has(42)).toBe(false)
    expect(mockedComputeEditDiff).toHaveBeenCalledWith('dev-1', 42)
  })

  it('collapses an already-expanded entry', async () => {
    mockedComputeEditDiff.mockResolvedValue(ok(fakeDiff))

    const { result } = renderHook(() => useHistoryDiffToggle<number>((entry) => entry.seq))

    const entry = makeEntry({ seq: 10 })

    // Expand
    await act(async () => {
      await result.current.handleToggleDiff(entry)
    })
    expect(result.current.expandedKeys.has(10)).toBe(true)

    // Collapse
    await act(async () => {
      await result.current.handleToggleDiff(entry)
    })
    expect(result.current.expandedKeys.has(10)).toBe(false)
  })

  it('uses cached diff when re-expanding (does not call computeEditDiff again)', async () => {
    mockedComputeEditDiff.mockResolvedValue(ok(fakeDiff))

    const { result } = renderHook(() => useHistoryDiffToggle<number>((entry) => entry.seq))

    const entry = makeEntry({ seq: 5 })

    // Expand
    await act(async () => {
      await result.current.handleToggleDiff(entry)
    })
    expect(mockedComputeEditDiff).toHaveBeenCalledTimes(1)

    // Collapse
    await act(async () => {
      await result.current.handleToggleDiff(entry)
    })

    // Re-expand — should use cache
    await act(async () => {
      await result.current.handleToggleDiff(entry)
    })
    expect(mockedComputeEditDiff).toHaveBeenCalledTimes(1)
    expect(result.current.expandedKeys.has(5)).toBe(true)
    expect(result.current.diffCache.get(5)).toEqual(fakeDiff)
  })

  it('shows loading state during fetch', async () => {
    let resolveFetch!: (v: { status: 'ok'; data: DiffSpan[] | null }) => void
    mockedComputeEditDiff.mockImplementation(
      () =>
        new Promise<{ status: 'ok'; data: DiffSpan[] | null }>((r) => {
          resolveFetch = r
        }),
    )

    const { result } = renderHook(() => useHistoryDiffToggle<number>((entry) => entry.seq))

    const entry = makeEntry({ seq: 7 })

    let togglePromise: Promise<void>
    act(() => {
      togglePromise = result.current.handleToggleDiff(entry)
    })

    // While the fetch is in-flight, loadingDiffs should contain the key
    await waitFor(() => {
      expect(result.current.loadingDiffs.has(7)).toBe(true)
    })

    // Resolve the fetch
    await act(async () => {
      resolveFetch(ok(fakeDiff))
      await togglePromise
    })

    expect(result.current.loadingDiffs.has(7)).toBe(false)
  })

  it('on error: removes from expandedKeys and shows toast', async () => {
    mockedComputeEditDiff.mockRejectedValue(new Error('Network error'))

    const { result } = renderHook(() => useHistoryDiffToggle<number>((entry) => entry.seq))

    const entry = makeEntry({ seq: 99 })

    await act(async () => {
      await result.current.handleToggleDiff(entry)
    })

    // Error recovery: key should be removed from expandedKeys
    expect(result.current.expandedKeys.has(99)).toBe(false)
    expect(result.current.loadingDiffs.has(99)).toBe(false)
    expect(mockedToastError).toHaveBeenCalledWith(
      'Failed to load diff',
      expect.objectContaining({ id: 'history-load-diff-failed' }),
    )
  })

  it('works with number keys (HistoryPanel pattern)', async () => {
    mockedComputeEditDiff.mockResolvedValue(ok(fakeDiff))

    const { result } = renderHook(() => useHistoryDiffToggle<number>((entry) => entry.seq))

    const entry = makeEntry({ seq: 100 })

    await act(async () => {
      await result.current.handleToggleDiff(entry)
    })

    expect(result.current.expandedKeys.has(100)).toBe(true)
    expect(result.current.diffCache.has(100)).toBe(true)
  })

  it('works with string keys (HistoryView pattern)', async () => {
    mockedComputeEditDiff.mockResolvedValue(ok(fakeDiff))

    const { result } = renderHook(() =>
      useHistoryDiffToggle<string>((entry) => `${entry.device_id}:${entry.seq}`),
    )

    const entry = makeEntry({ device_id: 'dev-abc', seq: 3 })
    const expectedKey = 'dev-abc:3'

    await act(async () => {
      await result.current.handleToggleDiff(entry)
    })

    expect(result.current.expandedKeys.has(expectedKey)).toBe(true)
    expect(result.current.diffCache.get(expectedKey)).toEqual(fakeDiff)
  })

  it('handles null diff result (does not add to cache)', async () => {
    mockedComputeEditDiff.mockResolvedValue(ok(null))

    const { result } = renderHook(() => useHistoryDiffToggle<number>((entry) => entry.seq))

    const entry = makeEntry({ seq: 20 })

    await act(async () => {
      await result.current.handleToggleDiff(entry)
    })

    expect(result.current.expandedKeys.has(20)).toBe(true)
    expect(result.current.diffCache.has(20)).toBe(false)
    expect(result.current.loadingDiffs.has(20)).toBe(false)
  })

  it('handleToggleDiff identity stable across state changes', async () => {
    mockedComputeEditDiff.mockResolvedValue(ok(fakeDiff))

    // Stable keyFn — consumers pass a memoized keyFn so the callback's only
    // Remaining dep is stable. The point of is that expandedKeys /
    // diffCache changes alone must not churn the callback identity.
    const keyFn = (entry: HistoryEntry): number => entry.seq
    const { result } = renderHook(() => useHistoryDiffToggle<number>(keyFn))

    const initialCallback = result.current.handleToggleDiff

    // Toggle one key — expandedKeys and diffCache both change
    await act(async () => {
      await result.current.handleToggleDiff(makeEntry({ seq: 1 }))
    })
    expect(result.current.expandedKeys.has(1)).toBe(true)
    expect(result.current.diffCache.has(1)).toBe(true)
    expect(result.current.handleToggleDiff).toBe(initialCallback)

    // Toggle another key — state changes again, callback identity must hold
    await act(async () => {
      await result.current.handleToggleDiff(makeEntry({ seq: 2 }))
    })
    expect(result.current.expandedKeys.has(2)).toBe(true)
    expect(result.current.diffCache.has(2)).toBe(true)
    expect(result.current.handleToggleDiff).toBe(initialCallback)
  })

  it('#1633: handleToggleDiff identity stable across inline keyFn churn', async () => {
    mockedComputeEditDiff.mockResolvedValue(ok(fakeDiff))

    // Reproduce the real call sites: a freshly-allocated inline arrow on every
    // render. The hook must not churn handleToggleDiff just because keyFn's
    // identity changed.
    const { result, rerender } = renderHook(() =>
      useHistoryDiffToggle<number>((entry) => entry.seq),
    )

    const initialCallback = result.current.handleToggleDiff

    // Re-render with a brand-new keyFn identity (same behavior).
    rerender()
    expect(result.current.handleToggleDiff).toBe(initialCallback)

    // Latest keyFn is still used: toggle resolves the correct key.
    await act(async () => {
      await result.current.handleToggleDiff(makeEntry({ seq: 42 }))
    })
    expect(result.current.expandedKeys.has(42)).toBe(true)
    expect(result.current.diffCache.has(42)).toBe(true)
    expect(result.current.handleToggleDiff).toBe(initialCallback)
  })

  it('logs warning when computeEditDiff rejects', async () => {
    const rejection = new Error('compute failed')
    mockedComputeEditDiff.mockRejectedValue(rejection)

    const { result } = renderHook(() => useHistoryDiffToggle<number>((entry) => entry.seq))

    const entry = makeEntry({ seq: 77 })

    await act(async () => {
      await result.current.handleToggleDiff(entry)
    })

    expect(mockedLoggerWarn).toHaveBeenCalledWith(
      'useHistoryDiffToggle',
      'computeEditDiff failed',
      undefined,
      rejection,
    )
    // Regression guard: existing toast.error behaviour preserved.
    expect(mockedToastError).toHaveBeenCalledWith(
      'Failed to load diff',
      expect.objectContaining({ id: 'history-load-diff-failed' }),
    )
  })
})
