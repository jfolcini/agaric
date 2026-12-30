/**
 * selection-shares: the trees that hold a part of one selection, the one of them that draws the
 * bar, and an act on them all as one undo step. The bar over two days of the Stream is
 * `e2e/nothing-moves.spec.ts`'s.
 */

import { renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  actOnShares,
  type SelectionShare,
  sharesBeside,
  useSelectionShares,
} from '@/components/block-tree/selection-shares'
import { holdUndoWhile } from '@/stores/undo-holds'

vi.mock('@/stores/undo-holds', () => ({
  holdUndoWhile: vi.fn((_page: string | null, writes: () => Promise<void>) => writes()),
}))

beforeEach(() => {
  vi.mocked(holdUndoWhile).mockClear()
})

function share(pageId: string, selectedBlockIds: string[]): SelectionShare {
  return {
    pageId,
    selectedBlockIds,
    words: 7,
    batchInProgress: false,
    batchDeleteConfirm: false,
    onBatchSetTodo: vi.fn(),
    onBatchSetPriority: vi.fn(),
    onBatchSetDate: vi.fn(),
    onBatchAddTag: vi.fn(),
    onMoveToPage: vi.fn(),
    onMoveTo: vi.fn(() => Promise.resolve(true)),
    onCopy: vi.fn(() => Promise.resolve(true)),
    onBatchDelete: vi.fn(),
    countInside: () => 0,
    onSetBatchDeleteConfirm: vi.fn(),
    onClearSelection: vi.fn(),
  }
}

const MONDAY = share('MONDAY', ['A', 'B'])
const TUESDAY = share('TUESDAY', ['C'])

const mount = (own: SelectionShare, active = true) =>
  renderHook((props) => useSelectionShares(props.own, props.active), {
    initialProps: { own, active },
  })

describe('useSelectionShares', () => {
  it('gives every share to one tree, and the bar to the next when that one goes', () => {
    const monday = mount(MONDAY)
    const tuesday = mount(TUESDAY)
    const wednesday = mount(share('WEDNESDAY', []), false)
    expect(monday.result.current).toEqual([MONDAY, TUESDAY])
    expect(tuesday.result.current).toBeNull()
    expect(wednesday.result.current).toBeNull()

    monday.rerender({ own: MONDAY, active: false })
    expect(monday.result.current).toBeNull()
    expect(tuesday.result.current).toEqual([TUESDAY])
  })

  it('keeps its place as its share changes', () => {
    const monday = mount(MONDAY)
    mount(TUESDAY)
    const less = share('MONDAY', ['A'])
    monday.rerender({ own: less, active: true })
    expect(monday.result.current).toEqual([less, TUESDAY])
  })
})

describe('sharesBeside', () => {
  it('names the other shares for selected blocks, and none for blocks beside the selection', () => {
    mount(MONDAY)
    mount(TUESDAY)
    expect(sharesBeside('MONDAY', ['A', 'B'])).toEqual([TUESDAY])
    expect(sharesBeside('MONDAY', ['A', 'NOT_SELECTED'])).toEqual([])
    expect(sharesBeside('WEDNESDAY', ['X'])).toEqual([])
  })
})

describe('actOnShares', () => {
  it('acts on one share as it is, which records its own undo step', async () => {
    const act = vi.fn()
    await actOnShares([MONDAY], act)
    expect(act).toHaveBeenCalledExactlyOnceWith(MONDAY)
    expect(holdUndoWhile).not.toHaveBeenCalled()
  })

  it('acts on several as one undo step on all their pages', async () => {
    const act = vi.fn()
    await actOnShares([MONDAY, TUESDAY], act)
    expect(act.mock.calls.map(([on]) => on)).toEqual([MONDAY, TUESDAY])
    expect(holdUndoWhile).toHaveBeenCalledExactlyOnceWith('MONDAY', expect.any(Function), [
      'TUESDAY',
    ])
  })
})
