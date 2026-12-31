/**
 * Eviction policy of the shared read-path client. Keys carry typed
 * text (a query, a search, a filter set), so an entry nothing observes is
 * collected; the two property lists, keyed by space and property key, stay
 * for the session. Every read is a local IPC call, so the browser's online
 * state never holds one back.
 */

import { onlineManager } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

const { mockedRun } = vi.hoisted(() => ({ mockedRun: vi.fn() }))
vi.mock('@/lib/bindings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/bindings')>()
  return {
    ...actual,
    commands: {
      ...actual.commands,
      batchResolve: () => Promise.resolve({ status: 'ok', data: [] }),
      runAdvancedQuery: (...args: unknown[]) =>
        mockedRun(...args).then((data: unknown) => ({ status: 'ok', data })),
    },
  }
})

import { makeBlockRow } from '@/__tests__/fixtures'
import { useAdvancedQuery } from '@/hooks/useAdvancedQuery'
import { logger } from '@/lib/logger'
import { propertyKeysQueryKey } from '@/lib/property-keys-cache'
import { propertyValuesQueryKey } from '@/lib/property-values-cache'
import { queryClient } from '@/lib/query-client'
import { useSpaceStore } from '@/stores/space'

const FIVE_MINUTES = 5 * 60 * 1000
const ONE_DAY = 24 * 60 * 60 * 1000

function advancedQueriesFor(fulltext: string) {
  return queryClient
    .getQueryCache()
    .findAll({ queryKey: ['advancedQuery'], predicate: (q) => q.queryKey.includes(fulltext) })
}

beforeEach(() => {
  useSpaceStore.setState({ currentSpaceId: 'SPACE_A' })
  mockedRun.mockResolvedValue({ rows: [], nextCursor: null, hasMore: false, totalCount: 0 })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('queryClient eviction', () => {
  it('collects an advanced query nothing observes once the default gcTime passes', async () => {
    const { result, rerender } = renderHook(
      ({ fulltext }: { fulltext: string }) => useAdvancedQuery({ filters: [], fulltext }),
      { initialProps: { fulltext: 'alpha' } },
    )
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(advancedQueriesFor('alpha')).toHaveLength(1)

    vi.useFakeTimers()
    rerender({ fulltext: 'beta' })

    vi.advanceTimersByTime(FIVE_MINUTES - 1)
    expect(advancedQueriesFor('alpha')).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(advancedQueriesFor('alpha')).toHaveLength(0)
  })

  it('keeps the property key and value lists for the session', () => {
    vi.useFakeTimers()
    queryClient.setQueryData(propertyKeysQueryKey('SPACE_A'), ['status'])
    queryClient.setQueryData(propertyValuesQueryKey('status', 'SPACE_A'), ['active'])

    vi.advanceTimersByTime(ONE_DAY)

    expect(queryClient.getQueryData(propertyKeysQueryKey('SPACE_A'))).toEqual(['status'])
    expect(queryClient.getQueryData(propertyValuesQueryKey('status', 'SPACE_A'))).toEqual([
      'active',
    ])
  })
})

describe('queryClient network mode', () => {
  it('runs a read while the browser reports the network offline', async () => {
    mockedRun.mockResolvedValue({
      rows: [makeBlockRow({ id: 'BLOCK_OFFLINE', content: 'still here' })],
      nextCursor: null,
      hasMore: false,
      totalCount: 1,
    })
    // WebKitGTK fires `offline` from the OS network monitor; TanStack's
    // default network mode would park every query until `online` came back.
    onlineManager.setOnline(false)
    try {
      const { result } = renderHook(() => useAdvancedQuery({ filters: [], fulltext: 'offline' }))
      await waitFor(() =>
        expect(result.current.results.map((row) => row.id)).toEqual(['BLOCK_OFFLINE']),
      )
    } finally {
      onlineManager.setOnline(true)
    }
  })
})

describe('queryClient failures', () => {
  const failing = (err: unknown) =>
    queryClient.query({ queryKey: ['pageRows', 'P1'], queryFn: () => Promise.reject(err) })

  it('logs a failed read once, by the name of its query, and rejects', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    onTestFinished(() => warn.mockRestore())
    const failure = new Error('backend down')

    await expect(failing(failure)).rejects.toBe(failure)

    expect(warn.mock.calls).toEqual([
      ['queryClient', 'reading pageRows failed', { queryKey: ['pageRows', 'P1'] }, failure],
    ])
  })

  it('does not log a read that was cancelled', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    onTestFinished(() => warn.mockRestore())
    const cancelled = { kind: 'cancelled', message: 'superseded' }

    await expect(failing(cancelled)).rejects.toBe(cancelled)

    expect(warn).not.toHaveBeenCalled()
  })
})
