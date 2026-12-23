import { invoke } from '@tauri-apps/api/core'
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { makeBlockRow } from '@/__tests__/fixtures'
import { mockInvokeCommands } from '@/__tests__/helpers/invoke'
import { useFirstBlocks } from '@/hooks/useFirstBlocks'
import type { BlockRow } from '@/lib/bindings'
import { recordBlockPropertyChange } from '@/lib/block-property-events'
import { recordGraphStructureChange } from '@/lib/graph-structure-events'
import { logger } from '@/lib/logger'
import { useResolveStore } from '@/stores/resolve'
import { useSpaceStore } from '@/stores/space'

const LINKED = '01ABCDEFGHJKLMNPQRSTUVWXYZ'

const reads = () =>
  vi.mocked(invoke).mock.calls.filter(([command]) => command === 'first_child_for_blocks')

beforeEach(() => {
  vi.clearAllMocks()
  useSpaceStore.setState({ currentSpaceId: 'SPACE_1' })
  useResolveStore.setState({ cache: new Map(), version: 0 })
})

describe('useFirstBlocks', () => {
  it('reads all pages in one call, and answers once the names in their text are known', async () => {
    let name: () => void = () => {}
    vi.mocked(invoke).mockImplementation(
      mockInvokeCommands({
        first_child_for_blocks: () => ({
          P1: makeBlockRow({ id: 'B1', content: `See [[${LINKED}]]` }),
        }),
        batch_resolve: () =>
          new Promise((resolve) => {
            name = () =>
              resolve([{ id: LINKED, title: 'Budget', block_type: 'page', deleted: false }])
          }),
      }),
    )
    const { result } = renderHook(() => useFirstBlocks(['P1', 'P2']))

    await waitFor(() =>
      expect(vi.mocked(invoke).mock.calls.map(([command]) => command)).toEqual([
        'first_child_for_blocks',
        'batch_resolve',
      ]),
    )
    expect(reads()[0]?.[1]).toEqual({ blockIds: ['P1', 'P2'] })
    expect(result.current).toEqual({})

    await act(async () => name())
    await waitFor(() => expect(result.current['P1']?.id).toBe('B1'))
    expect(useResolveStore.getState().resolveTitle(LINKED)).toBe('Budget')
  })

  it('reads again when the pages or the graph change, not when the list is only rebuilt', async () => {
    vi.mocked(invoke).mockImplementation(mockInvokeCommands({ first_child_for_blocks: () => ({}) }))
    const { rerender } = renderHook(({ ids }) => useFirstBlocks(ids), {
      initialProps: { ids: ['P1'] },
    })
    await waitFor(() => expect(reads()).toHaveLength(1))

    rerender({ ids: ['P1'] })
    expect(reads()).toHaveLength(1)
    rerender({ ids: ['P1', 'P2'] })
    await waitFor(() => expect(reads()).toHaveLength(2))
    act(() => recordGraphStructureChange())
    await waitFor(() => expect(reads()).toHaveLength(3))
    act(() => recordBlockPropertyChange())
    await waitFor(() => expect(reads()).toHaveLength(4))
  })

  it('keeps the answer for the pages shown now when an earlier read ends last', async () => {
    let answerFirst: (rows: Record<string, BlockRow>) => void = () => {}
    vi.mocked(invoke).mockImplementation(
      mockInvokeCommands({
        first_child_for_blocks: (args) =>
          (args['blockIds'] as string[])[0] === 'P1'
            ? new Promise((resolve) => {
                answerFirst = resolve
              })
            : { P2: makeBlockRow({ id: 'B2', content: 'two' }) },
      }),
    )
    const { result, rerender } = renderHook(({ ids }) => useFirstBlocks(ids), {
      initialProps: { ids: ['P1'] },
    })
    rerender({ ids: ['P2'] })
    await waitFor(() => expect(Object.keys(result.current)).toEqual(['P2']))
    await act(async () => answerFirst({ P1: makeBlockRow({ id: 'B1', content: 'one' }) }))
    expect(Object.keys(result.current)).toEqual(['P2'])
  })

  it('reads nothing without pages, or before the space is known', () => {
    renderHook(() => useFirstBlocks([]))
    useSpaceStore.setState({ currentSpaceId: null })
    renderHook(() => useFirstBlocks(['P1']))
    expect(vi.mocked(invoke)).not.toHaveBeenCalled()
  })

  it('logs a failed read and has no words', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const failure = new Error('no')
    vi.mocked(invoke).mockImplementation(
      mockInvokeCommands({ first_child_for_blocks: () => Promise.reject(failure) }),
    )
    const { result } = renderHook(() => useFirstBlocks(['P1']))
    await waitFor(() => expect(warn).toHaveBeenCalled())
    expect(result.current).toEqual({})
    warn.mockRestore()
  })
})
