/**
 * Tests for useTrashListShortcuts — keyboard shortcuts
 * (Shift+R restore, Shift+Delete purge, Space toggle, Ctrl+A
 * select-all, Escape clear-selection) installed at the document level.
 */

import { fireEvent, renderHook } from '@testing-library/react'
import type { RefObject } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { makeBlock } from '@/__tests__/fixtures'
import { showListCursor } from '@/hooks/useListKeyboardNavigation'
import { useTrashListShortcuts } from '@/hooks/useTrashListShortcuts'
import type { BlockRow } from '@/lib/bindings'

interface Opts {
  listRef: RefObject<HTMLElement | null>
  blocks: BlockRow[]
  focusedIndex: number
  selectedSize: number
  navHandleKeyDown: (e: KeyboardEvent) => boolean
  toggleSelection: (id: string) => void
  selectAll: () => void
  clearSelection: () => void
  requestBatchRestore: () => void
  restoreRow: (block: BlockRow) => void
  requestBatchPurge: () => void
}

const blocks: BlockRow[] = [makeBlock({ id: 'A' }), makeBlock({ id: 'B' }), makeBlock({ id: 'C' })]

function makeOpts(overrides: Partial<Opts> = {}): Opts {
  return {
    listRef: { current: null },
    blocks,
    focusedIndex: 0,
    selectedSize: 0,
    navHandleKeyDown: vi.fn(() => false),
    toggleSelection: vi.fn(),
    selectAll: vi.fn(),
    clearSelection: vi.fn(),
    requestBatchRestore: vi.fn(),
    restoreRow: vi.fn(),
    requestBatchPurge: vi.fn(),
    ...overrides,
  }
}

beforeEach(() => {
  document.documentElement.removeAttribute('data-list-cursor')
  vi.clearAllMocks()
})

describe('useTrashListShortcuts', () => {
  it('Shift+R restores the row under the cursor, or the selection when there is one', () => {
    const noSel = makeOpts({ selectedSize: 0, focusedIndex: 1 })
    const { rerender } = renderHook((p: Opts) => useTrashListShortcuts(p), {
      initialProps: noSel,
    })

    // Until a key moves it the cursor is not painted, and nobody knows which row it is on.
    fireEvent.keyDown(document, { key: 'R', shiftKey: true })
    expect(noSel.restoreRow).not.toHaveBeenCalled()
    showListCursor()
    // Held, the key would restore the rows that move up in its place.
    fireEvent.keyDown(document, { key: 'R', shiftKey: true })
    fireEvent.keyDown(document, { key: 'R', shiftKey: true, repeat: true })
    expect(noSel.requestBatchRestore).not.toHaveBeenCalled()
    expect(noSel.restoreRow).toHaveBeenCalledExactlyOnceWith(blocks[1])

    const withSel = makeOpts({ selectedSize: 2 })
    rerender(withSel)

    fireEvent.keyDown(document, { key: 'R', shiftKey: true })
    expect(withSel.requestBatchRestore).toHaveBeenCalledTimes(1)
    expect(withSel.restoreRow).not.toHaveBeenCalled()
  })

  it('Shift with the R key of a Russian keyboard restores', () => {
    const opts = makeOpts({ selectedSize: 2 })
    renderHook(() => useTrashListShortcuts(opts))
    fireEvent.keyDown(document, { key: 'К', code: 'KeyR', shiftKey: true })
    expect(opts.requestBatchRestore).toHaveBeenCalledTimes(1)
  })

  it('Shift+Delete fires requestBatchPurge only when selectedSize > 0', () => {
    const noSel = makeOpts({ selectedSize: 0 })
    const { rerender } = renderHook((p: Opts) => useTrashListShortcuts(p), {
      initialProps: noSel,
    })

    fireEvent.keyDown(document, { key: 'Delete', shiftKey: true })
    expect(noSel.requestBatchPurge).not.toHaveBeenCalled()

    const withSel = makeOpts({ selectedSize: 1 })
    rerender(withSel)

    fireEvent.keyDown(document, { key: 'Delete', shiftKey: true })
    expect(withSel.requestBatchPurge).toHaveBeenCalledTimes(1)
  })

  it('Space toggles the focused block via toggleSelection', () => {
    const opts = makeOpts({ focusedIndex: 1 })
    renderHook(() => useTrashListShortcuts(opts))

    fireEvent.keyDown(document.body, { key: ' ' })

    expect(opts.toggleSelection).toHaveBeenCalledTimes(1)
    expect(opts.toggleSelection).toHaveBeenCalledWith('B')
  })

  it('Ctrl+A fires selectAll', () => {
    const opts = makeOpts()
    renderHook(() => useTrashListShortcuts(opts))

    fireEvent.keyDown(document, { key: 'a', ctrlKey: true })

    expect(opts.selectAll).toHaveBeenCalledTimes(1)
  })

  it('Escape fires clearSelection only when selection is non-empty', () => {
    const noSel = makeOpts({ selectedSize: 0 })
    const { rerender } = renderHook((p: Opts) => useTrashListShortcuts(p), {
      initialProps: noSel,
    })

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(noSel.clearSelection).not.toHaveBeenCalled()

    const withSel = makeOpts({ selectedSize: 3 })
    rerender(withSel)

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(withSel.clearSelection).toHaveBeenCalledTimes(1)
  })
})
