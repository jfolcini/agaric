/**
 * Tests for useHistorySelection — wraps useListMultiSelect with
 * HistoryEntry-specific keying, non-reversible filtering, and the
 * `getSelectedEntries()` helper that materialises the selected
 * HistoryEntry[] sorted newest-first for the revert IPC.
 */

import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { entryKey, isRevertible, useHistorySelection } from '@/hooks/useHistorySelection'
import type { HistoryEntry } from '@/lib/bindings'

function makeEntry(
  seq: number,
  opType: string,
  createdAt: number,
  deviceId = 'DEVICE01',
  isReplicated = false,
): HistoryEntry {
  return {
    device_id: deviceId,
    seq,
    op_type: opType,
    payload: '{}',
    created_at: createdAt,
    is_replicated: isReplicated,
    is_undo: false,
    agent: null,
  }
}

describe('useHistorySelection', () => {
  it('starts with an empty selection', () => {
    const e0 = makeEntry(1, 'edit_block', 1736942400000)
    const { result } = renderHook(() => useHistorySelection([e0]))
    expect(result.current.selectedIds.size).toBe(0)
    expect(result.current.getSelectedEntries()).toEqual([])
  })

  it('toggleSelectedIndex selects then deselects the entry at the given row', () => {
    const e0 = makeEntry(1, 'edit_block', 1736942400000)
    const e1 = makeEntry(2, 'create_block', 1736938800000)
    const { result } = renderHook(() => useHistorySelection([e0, e1]))

    act(() => {
      result.current.toggleSelectedIndex(1)
    })
    expect(result.current.selectedIds.has(entryKey(e1))).toBe(true)

    act(() => {
      result.current.toggleSelectedIndex(1)
    })
    expect(result.current.selectedIds.has(entryKey(e1))).toBe(false)
  })

  it('selectAll selects every reversible entry but skips non-reversible ones', () => {
    const e0 = makeEntry(1, 'edit_block', 1736942400000)
    const e1 = makeEntry(2, 'purge_block', 1736938800000)
    const e2 = makeEntry(3, 'delete_attachment', 1736935200000)
    const e3 = makeEntry(4, 'create_block', 1736931600000)
    const { result } = renderHook(() => useHistorySelection([e0, e1, e2, e3]))

    act(() => {
      result.current.selectAll()
    })

    expect(result.current.selectedIds.size).toBe(2)
    expect(result.current.selectedIds.has(entryKey(e0))).toBe(true)
    expect(result.current.selectedIds.has(entryKey(e1))).toBe(false)
    expect(result.current.selectedIds.has(entryKey(e2))).toBe(false)
    expect(result.current.selectedIds.has(entryKey(e3))).toBe(true)
  })

  it('clearSelection empties the selection', () => {
    const e0 = makeEntry(1, 'edit_block', 1736942400000)
    const e1 = makeEntry(2, 'create_block', 1736938800000)
    const e2 = makeEntry(3, 'edit_block', 1736935200000)
    const { result } = renderHook(() => useHistorySelection([e0, e1, e2]))

    act(() => {
      result.current.selectAll()
    })
    expect(result.current.selectedIds.size).toBe(3)

    act(() => {
      result.current.clearSelection()
    })
    expect(result.current.selectedIds.size).toBe(0)
  })

  it('getSelectedEntries returns selected entries sorted newest-first', () => {
    const newest = makeEntry(1, 'edit_block', 1736942400000)
    const middle = makeEntry(2, 'create_block', 1736938800000)
    const oldest = makeEntry(3, 'edit_block', 1736935200000)
    const { result } = renderHook(() => useHistorySelection([newest, middle, oldest]))

    act(() => {
      // Select oldest first, then newest — order of selection should
      // not affect the returned order.
      result.current.toggleSelectedIndex(2)
      result.current.toggleSelectedIndex(0)
    })

    const selected = result.current.getSelectedEntries()
    expect(selected).toHaveLength(2)
    expect(selected[0]?.seq).toBe(newest.seq)
    expect(selected[1]?.seq).toBe(oldest.seq)
  })

  it('handleRowClick with shift extends the selection range, skipping non-reversible rows', () => {
    const e0 = makeEntry(1, 'edit_block', 1736942400000)
    const e1 = makeEntry(2, 'purge_block', 1736938800000) // skipped
    const e2 = makeEntry(3, 'edit_block', 1736935200000)
    const { result } = renderHook(() => useHistorySelection([e0, e1, e2]))

    act(() => {
      // First click anchors at row 0 (no shift = simple toggle).
      result.current.handleRowClick(0, { shiftKey: false } as unknown as React.MouseEvent)
    })
    expect(result.current.selectedIds.size).toBe(1)

    act(() => {
      // Shift-click row 2 — selects 0..2, skipping the non-reversible row 1.
      result.current.handleRowClick(2, { shiftKey: true } as unknown as React.MouseEvent)
    })

    expect(result.current.selectedIds.size).toBe(2)
    expect(result.current.selectedIds.has(entryKey(e0))).toBe(true)
    expect(result.current.selectedIds.has(entryKey(e1))).toBe(false)
    expect(result.current.selectedIds.has(entryKey(e2))).toBe(true)
  })

  it('toggleSelectedIndex on a non-reversible row is a no-op', () => {
    const e0 = makeEntry(1, 'purge_block', 1736942400000)
    const e1 = makeEntry(2, 'delete_attachment', 1736938800000)
    const { result } = renderHook(() => useHistorySelection([e0, e1]))

    act(() => {
      result.current.toggleSelectedIndex(0)
      result.current.toggleSelectedIndex(1)
    })

    expect(result.current.selectedIds.size).toBe(0)
  })

  it('selectAll skips a foreign (is_replicated) entry', () => {
    const e0 = makeEntry(1, 'edit_block', 1736942400000)
    const e1 = makeEntry(2, 'edit_block', 1736938800000, 'DEVICE01', true) // foreign, skipped
    const e2 = makeEntry(3, 'create_block', 1736935200000)
    const { result } = renderHook(() => useHistorySelection([e0, e1, e2]))

    act(() => {
      result.current.selectAll()
    })

    expect(result.current.selectedIds.size).toBe(2)
    expect(result.current.selectedIds.has(entryKey(e0))).toBe(true)
    expect(result.current.selectedIds.has(entryKey(e1))).toBe(false)
    expect(result.current.selectedIds.has(entryKey(e2))).toBe(true)
  })
})

describe('isRevertible', () => {
  it('returns true for a normal local op', () => {
    expect(isRevertible(makeEntry(1, 'edit_block', 1736942400000))).toBe(true)
  })

  it('returns false for a purge_block op', () => {
    expect(isRevertible(makeEntry(1, 'purge_block', 1736942400000))).toBe(false)
  })

  it('returns false for a delete_attachment op', () => {
    expect(isRevertible(makeEntry(1, 'delete_attachment', 1736942400000))).toBe(false)
  })

  it('returns false for a replicated (foreign) entry', () => {
    expect(isRevertible(makeEntry(1, 'edit_block', 1736942400000, 'DEVICE01', true))).toBe(false)
  })
})

describe('entryKey', () => {
  it('encodes device_id and seq', () => {
    expect(entryKey(makeEntry(42, 'edit_block', 1736942400000, 'DEV2'))).toBe('DEV2:42')
  })
})
