/**
 * Tests for useListKeyboardNavigation hook and its pure helpers.
 *
 * Validates:
 *  - ArrowDown increments focusedIndex
 *  - ArrowUp decrements focusedIndex
 *  - Wrapping behavior (wrap: true wraps, wrap: false clamps)
 *  - Vim keys (j/k) when vim: true (ignored in horizontal mode)
 *  - Home/End when homeEnd: true
 *  - PageUp/PageDown when pageUpDown: true
 *  - onSelect called on Enter / Space (skipped when onSelect not provided or the key's
 *    default is already prevented)
 *  - focusedIndex resets when itemCount changes
 *  - Every key returns false when itemCount === 0
 *  - Returns true for handled keys, false for unhandled
 *  - resolveNavOptions applies defaults and preserves explicit values
 */

import { act, createEvent, fireEvent, renderHook } from '@testing-library/react'
import { flushSync } from 'react-dom'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { listenersLeftBy } from '@/__tests__/helpers/listeners'
import {
  isListCursorShown,
  resolveNavOptions,
  stopRowKeys,
  useKeepListFocus,
  useListKeyboardNavigation,
  useRovingRowFocus,
} from '@/hooks/useListKeyboardNavigation'
import { syncPointerAttribute } from '@/lib/input-modality'

function keyEvent(key: string): KeyboardEvent {
  return new KeyboardEvent('keydown', { key })
}

describe('useListKeyboardNavigation', () => {
  it('ArrowDown increments focusedIndex', () => {
    const { result } = renderHook(() => useListKeyboardNavigation({ itemCount: 5 }))

    expect(result.current.focusedIndex).toBe(0)

    act(() => {
      result.current.handleKeyDown(keyEvent('ArrowDown'))
    })

    expect(result.current.focusedIndex).toBe(1)
  })

  // The focus of a jump still scrolling to its row is on the row it left.
  it('a key on a row moves from the cursor, a key on a control in one from that row', () => {
    const row = document.createElement('li')
    row.tabIndex = -1
    row.dataset['rowIndex'] = '1'
    const control = document.createElement('button')
    row.append(control)
    document.body.append(row)
    onTestFinished(() => row.remove())
    const { result } = renderHook(() => useListKeyboardNavigation({ itemCount: 9, homeEnd: true }))
    row.addEventListener('keydown', (e) => result.current.handleKeyDown(e))
    fireEvent.keyDown(row, { key: 'End' })
    fireEvent.keyDown(row, { key: 'ArrowUp' })
    expect(result.current.focusedIndex).toBe(7)

    fireEvent.keyDown(control, { key: 'ArrowDown' })
    expect(result.current.focusedIndex).toBe(2)
    expect(row).toHaveFocus()
  })

  it('ArrowUp decrements focusedIndex', () => {
    const { result } = renderHook(() => useListKeyboardNavigation({ itemCount: 5 }))

    // Move down first
    act(() => {
      result.current.handleKeyDown(keyEvent('ArrowDown'))
      result.current.handleKeyDown(keyEvent('ArrowDown'))
    })
    expect(result.current.focusedIndex).toBe(2)

    act(() => {
      result.current.handleKeyDown(keyEvent('ArrowUp'))
    })

    expect(result.current.focusedIndex).toBe(1)
  })

  describe('wrapping behavior', () => {
    it('wrap: true wraps ArrowDown at the end to 0', () => {
      const { result } = renderHook(() => useListKeyboardNavigation({ itemCount: 3, wrap: true }))

      // Go to end
      act(() => {
        result.current.handleKeyDown(keyEvent('ArrowDown'))
        result.current.handleKeyDown(keyEvent('ArrowDown'))
      })
      expect(result.current.focusedIndex).toBe(2)

      // Should wrap to 0
      act(() => {
        result.current.handleKeyDown(keyEvent('ArrowDown'))
      })
      expect(result.current.focusedIndex).toBe(0)
    })

    it('wrap: true wraps ArrowUp at 0 to end', () => {
      const { result } = renderHook(() => useListKeyboardNavigation({ itemCount: 3, wrap: true }))

      expect(result.current.focusedIndex).toBe(0)

      // Should wrap to end
      act(() => {
        result.current.handleKeyDown(keyEvent('ArrowUp'))
      })
      expect(result.current.focusedIndex).toBe(2)
    })

    it('wrap: false clamps ArrowDown at the end', () => {
      const { result } = renderHook(() => useListKeyboardNavigation({ itemCount: 3, wrap: false }))

      // Go to end
      act(() => {
        result.current.handleKeyDown(keyEvent('ArrowDown'))
        result.current.handleKeyDown(keyEvent('ArrowDown'))
      })
      expect(result.current.focusedIndex).toBe(2)

      // Should stay at 2 (clamped)
      act(() => {
        result.current.handleKeyDown(keyEvent('ArrowDown'))
      })
      expect(result.current.focusedIndex).toBe(2)
    })

    it('wrap: false clamps ArrowUp at 0', () => {
      const { result } = renderHook(() => useListKeyboardNavigation({ itemCount: 3, wrap: false }))

      expect(result.current.focusedIndex).toBe(0)

      // Should stay at 0 (clamped)
      act(() => {
        result.current.handleKeyDown(keyEvent('ArrowUp'))
      })
      expect(result.current.focusedIndex).toBe(0)
    })
  })

  describe('Vim keys', () => {
    it('j moves down when vim: true', () => {
      const { result } = renderHook(() => useListKeyboardNavigation({ itemCount: 5, vim: true }))

      act(() => {
        result.current.handleKeyDown(keyEvent('j'))
      })

      expect(result.current.focusedIndex).toBe(1)
    })

    it('the J and K keys of a Greek keyboard move too', () => {
      const { result } = renderHook(() => useListKeyboardNavigation({ itemCount: 5, vim: true }))
      const press = (key: string, code: string) =>
        act(() => {
          result.current.handleKeyDown(new KeyboardEvent('keydown', { key, code }))
        })
      press('ξ', 'KeyJ')
      press('ξ', 'KeyJ')
      expect(result.current.focusedIndex).toBe(2)
      press('κ', 'KeyK')
      expect(result.current.focusedIndex).toBe(1)
    })

    it('k moves up when vim: true', () => {
      const { result } = renderHook(() => useListKeyboardNavigation({ itemCount: 5, vim: true }))

      // Move down first
      act(() => {
        result.current.handleKeyDown(keyEvent('j'))
        result.current.handleKeyDown(keyEvent('j'))
      })
      expect(result.current.focusedIndex).toBe(2)

      act(() => {
        result.current.handleKeyDown(keyEvent('k'))
      })
      expect(result.current.focusedIndex).toBe(1)
    })

    it('j/k are ignored when vim: false', () => {
      const { result } = renderHook(() => useListKeyboardNavigation({ itemCount: 5, vim: false }))

      let handled = false
      act(() => {
        handled = result.current.handleKeyDown(keyEvent('j'))
      })
      expect(handled).toBe(false)
      expect(result.current.focusedIndex).toBe(0)

      act(() => {
        handled = result.current.handleKeyDown(keyEvent('k'))
      })
      expect(handled).toBe(false)
      expect(result.current.focusedIndex).toBe(0)
    })
  })

  describe('Home/End keys', () => {
    it('Home goes to 0 when homeEnd: true', () => {
      const { result } = renderHook(() =>
        useListKeyboardNavigation({ itemCount: 5, homeEnd: true }),
      )

      // Move to index 3
      act(() => {
        result.current.handleKeyDown(keyEvent('ArrowDown'))
        result.current.handleKeyDown(keyEvent('ArrowDown'))
        result.current.handleKeyDown(keyEvent('ArrowDown'))
      })
      expect(result.current.focusedIndex).toBe(3)

      act(() => {
        result.current.handleKeyDown(keyEvent('Home'))
      })
      expect(result.current.focusedIndex).toBe(0)
    })

    it('End goes to last item when homeEnd: true', () => {
      const { result } = renderHook(() =>
        useListKeyboardNavigation({ itemCount: 5, homeEnd: true }),
      )

      expect(result.current.focusedIndex).toBe(0)

      act(() => {
        result.current.handleKeyDown(keyEvent('End'))
      })
      expect(result.current.focusedIndex).toBe(4)
    })

    it('Home/End are ignored when homeEnd: false', () => {
      const { result } = renderHook(() =>
        useListKeyboardNavigation({ itemCount: 5, homeEnd: false }),
      )

      let handled = false
      act(() => {
        handled = result.current.handleKeyDown(keyEvent('Home'))
      })
      expect(handled).toBe(false)

      act(() => {
        handled = result.current.handleKeyDown(keyEvent('End'))
      })
      expect(handled).toBe(false)
    })
  })

  describe('PageUp/PageDown keys', () => {
    it('PageDown jumps by pageSize (default 10)', () => {
      const { result } = renderHook(() =>
        useListKeyboardNavigation({ itemCount: 30, pageUpDown: true }),
      )

      expect(result.current.focusedIndex).toBe(0)

      act(() => {
        result.current.handleKeyDown(keyEvent('PageDown'))
      })
      expect(result.current.focusedIndex).toBe(10)
    })

    it('PageUp jumps by pageSize (default 10)', () => {
      const { result } = renderHook(() =>
        useListKeyboardNavigation({ itemCount: 30, pageUpDown: true }),
      )

      // Move to index 20
      act(() => {
        result.current.handleKeyDown(keyEvent('PageDown'))
        result.current.handleKeyDown(keyEvent('PageDown'))
      })
      expect(result.current.focusedIndex).toBe(20)

      act(() => {
        result.current.handleKeyDown(keyEvent('PageUp'))
      })
      expect(result.current.focusedIndex).toBe(10)
    })

    it('PageDown clamps at the end (does not wrap)', () => {
      const { result } = renderHook(() =>
        useListKeyboardNavigation({ itemCount: 15, pageUpDown: true, wrap: true }),
      )

      // Move to index 10
      act(() => {
        result.current.handleKeyDown(keyEvent('PageDown'))
      })
      expect(result.current.focusedIndex).toBe(10)

      // PageDown again — should clamp at 14, not wrap
      act(() => {
        result.current.handleKeyDown(keyEvent('PageDown'))
      })
      expect(result.current.focusedIndex).toBe(14)
    })

    it('PageUp clamps at 0 (does not wrap)', () => {
      const { result } = renderHook(() =>
        useListKeyboardNavigation({ itemCount: 15, pageUpDown: true, wrap: true }),
      )

      // Move to index 5 via arrow keys
      act(() => {
        result.current.handleKeyDown(keyEvent('ArrowDown'))
        result.current.handleKeyDown(keyEvent('ArrowDown'))
        result.current.handleKeyDown(keyEvent('ArrowDown'))
        result.current.handleKeyDown(keyEvent('ArrowDown'))
        result.current.handleKeyDown(keyEvent('ArrowDown'))
      })
      expect(result.current.focusedIndex).toBe(5)

      // PageUp should clamp at 0, not wrap
      act(() => {
        result.current.handleKeyDown(keyEvent('PageUp'))
      })
      expect(result.current.focusedIndex).toBe(0)
    })

    it('PageDown with custom pageSize', () => {
      const { result } = renderHook(() =>
        useListKeyboardNavigation({ itemCount: 30, pageUpDown: true, pageSize: 5 }),
      )

      act(() => {
        result.current.handleKeyDown(keyEvent('PageDown'))
      })
      expect(result.current.focusedIndex).toBe(5)

      act(() => {
        result.current.handleKeyDown(keyEvent('PageDown'))
      })
      expect(result.current.focusedIndex).toBe(10)
    })

    it('PageUp/PageDown ignored when pageUpDown: false', () => {
      const { result } = renderHook(() =>
        useListKeyboardNavigation({ itemCount: 30, pageUpDown: false }),
      )

      let handled = false
      act(() => {
        handled = result.current.handleKeyDown(keyEvent('PageDown'))
      })
      expect(handled).toBe(false)
      expect(result.current.focusedIndex).toBe(0)

      act(() => {
        handled = result.current.handleKeyDown(keyEvent('PageUp'))
      })
      expect(handled).toBe(false)
      expect(result.current.focusedIndex).toBe(0)
    })

    it('PageUp/PageDown work with small list (fewer items than pageSize)', () => {
      const { result } = renderHook(() =>
        useListKeyboardNavigation({ itemCount: 3, pageUpDown: true }),
      )

      // PageDown should clamp to last item
      act(() => {
        result.current.handleKeyDown(keyEvent('PageDown'))
      })
      expect(result.current.focusedIndex).toBe(2)

      // PageUp should clamp to 0
      act(() => {
        result.current.handleKeyDown(keyEvent('PageUp'))
      })
      expect(result.current.focusedIndex).toBe(0)
    })

    it('handleKeyDown returns true for PageUp/PageDown when enabled', () => {
      const { result } = renderHook(() =>
        useListKeyboardNavigation({ itemCount: 30, pageUpDown: true }),
      )

      let handled = false

      act(() => {
        handled = result.current.handleKeyDown(keyEvent('PageDown'))
      })
      expect(handled).toBe(true)

      act(() => {
        handled = result.current.handleKeyDown(keyEvent('PageUp'))
      })
      expect(handled).toBe(true)
    })
  })

  describe('onSelect', () => {
    it('calls onSelect with focusedIndex on Enter', () => {
      const onSelect = vi.fn()
      const { result } = renderHook(() => useListKeyboardNavigation({ itemCount: 5, onSelect }))

      // Move to index 2
      act(() => {
        result.current.handleKeyDown(keyEvent('ArrowDown'))
        result.current.handleKeyDown(keyEvent('ArrowDown'))
      })
      expect(result.current.focusedIndex).toBe(2)

      act(() => {
        result.current.handleKeyDown(keyEvent('Enter'))
      })

      expect(onSelect).toHaveBeenCalledTimes(1)
      expect(onSelect).toHaveBeenCalledWith(2)
    })

    it('calls onSelect with focusedIndex on Space', () => {
      const onSelect = vi.fn()
      const { result } = renderHook(() => useListKeyboardNavigation({ itemCount: 5, onSelect }))

      act(() => {
        result.current.handleKeyDown(keyEvent('ArrowDown'))
      })

      act(() => {
        result.current.handleKeyDown(keyEvent(' '))
      })

      expect(onSelect).toHaveBeenCalledTimes(1)
      expect(onSelect).toHaveBeenCalledWith(1)
    })

    it('does not call onSelect on Enter when not provided', () => {
      const { result } = renderHook(() => useListKeyboardNavigation({ itemCount: 5 }))

      let handled = false
      act(() => {
        handled = result.current.handleKeyDown(keyEvent('Enter'))
      })
      expect(handled).toBe(false)
    })

    it('does not call onSelect on Space when not provided', () => {
      const { result } = renderHook(() => useListKeyboardNavigation({ itemCount: 5 }))

      let handled = false
      act(() => {
        handled = result.current.handleKeyDown(keyEvent(' '))
      })
      expect(handled).toBe(false)
    })

    it.each(['ctrlKey', 'metaKey', 'altKey', 'shiftKey'])(
      'does not call onSelect on Enter with %s',
      (modifier) => {
        const onSelect = vi.fn()
        const { result } = renderHook(() => useListKeyboardNavigation({ itemCount: 5, onSelect }))
        const event = new KeyboardEvent('keydown', { key: 'Enter', [modifier]: true })
        expect(result.current.handleKeyDown(event)).toBe(false)
        expect(onSelect).not.toHaveBeenCalled()
      },
    )

    // A row that acted on the key itself has prevented its default; selecting the
    // cursor row too would act twice.
    it.each(['Enter', ' '])('does not call onSelect on %j once its default is prevented', (key) => {
      const onSelect = vi.fn()
      const { result } = renderHook(() => useListKeyboardNavigation({ itemCount: 5, onSelect }))
      const event = new KeyboardEvent('keydown', { key, cancelable: true })
      event.preventDefault()

      let handled = true
      act(() => {
        handled = result.current.handleKeyDown(event)
      })

      expect(onSelect).not.toHaveBeenCalled()
      expect(handled).toBe(false)
    })
  })

  it('resets focusedIndex when itemCount changes', () => {
    const { result, rerender } = renderHook(
      ({ itemCount }) => useListKeyboardNavigation({ itemCount }),
      { initialProps: { itemCount: 5 } },
    )

    // Move to index 3
    act(() => {
      result.current.handleKeyDown(keyEvent('ArrowDown'))
      result.current.handleKeyDown(keyEvent('ArrowDown'))
      result.current.handleKeyDown(keyEvent('ArrowDown'))
    })
    expect(result.current.focusedIndex).toBe(3)

    // Change itemCount
    rerender({ itemCount: 10 })

    expect(result.current.focusedIndex).toBe(0)
  })

  // With a `resetKey` (the logical-list identity, e.g. the search
  // query), a plain `itemCount` change must CLAMP focus into the new range
  // rather than snapping it back to 0. Only a `resetKey` change resets to 0.
  describe('rowKeys: the cursor stays on its row', () => {
    it.each([
      ['as rows above it leave', 'ABCDE', 'CDE', 'C'],
      ['as rows come above it', 'CDE', 'ABCDE', 'E'],
      ['as the list moves it', 'ABCDE', 'CABDE', 'C'],
      ['or goes to the next that stays when it leaves too', 'ABCDE', 'DE', 'D'],
      ['or to the one before when none after it stays', 'ABCDE', 'AB', 'B'],
      ['or to the first of a list with none of them', 'ABCDE', 'XYZ', 'X'],
      ['or to the start of an empty list', 'ABCDE', '', undefined],
    ])('%s', (_when, before, now, expected) => {
      const { result, rerender } = renderHook(
        ({ rows }) =>
          useListKeyboardNavigation({
            itemCount: rows.length,
            rowKeys: rows.split(''),
            resetKey: 'q',
          }),
        { initialProps: { rows: before } },
      )
      act(() => result.current.setFocusedIndex(2))
      rerender({ rows: now })
      expect(now[result.current.focusedIndex]).toBe(expected)
    })

    it('through two reads that come one right after the other', () => {
      const { result, rerender } = renderHook(
        ({ rowKeys }) =>
          useListKeyboardNavigation({ itemCount: rowKeys.length, rowKeys, resetKey: 'q' }),
        { initialProps: { rowKeys: ['A', 'B', 'C', 'D'] } },
      )
      act(() => result.current.setFocusedIndex(2))
      act(() => {
        flushSync(() => rerender({ rowKeys: ['B', 'C', 'D'] }))
        flushSync(() => rerender({ rowKeys: ['C', 'D'] }))
      })
      expect(result.current.focusedIndex).toBe(0)
    })

    it('but one not moved yet stays on the first row, where Tab enters the list', () => {
      const { result, rerender } = renderHook(
        ({ rowKeys }) => useListKeyboardNavigation({ itemCount: rowKeys.length, rowKeys }),
        { initialProps: { rowKeys: ['C', 'D'] } },
      )
      rerender({ rowKeys: ['A', 'C', 'D'] })
      expect(result.current.focusedIndex).toBe(0)
      rerender({ rowKeys: ['D', 'A', 'C'] })
      expect(result.current.focusedIndex).toBe(0)
    })
  })

  describe('resetKey: query-change reset vs itemCount clamp', () => {
    it('clamps (does NOT reset) focusedIndex when itemCount shrinks — group collapse', () => {
      const { result, rerender } = renderHook(
        ({ itemCount }) => useListKeyboardNavigation({ itemCount, resetKey: 'query-1' }),
        { initialProps: { itemCount: 10 } },
      )

      // Move focus to index 7.
      act(() => {
        for (let i = 0; i < 7; i++) result.current.handleKeyDown(keyEvent('ArrowDown'))
      })
      expect(result.current.focusedIndex).toBe(7)

      // A group collapses → itemCount shrinks to 5 (query unchanged).
      // Focus must clamp to the new last index (4), NOT reset to 0.
      rerender({ itemCount: 5 })
      expect(result.current.focusedIndex).toBe(4)
    })

    it('retains focusedIndex when itemCount grows — Load-More', () => {
      const { result, rerender } = renderHook(
        ({ itemCount }) => useListKeyboardNavigation({ itemCount, resetKey: 'query-1' }),
        { initialProps: { itemCount: 5 } },
      )

      // Move focus to index 3.
      act(() => {
        for (let i = 0; i < 3; i++) result.current.handleKeyDown(keyEvent('ArrowDown'))
      })
      expect(result.current.focusedIndex).toBe(3)

      // Load-More appends rows → itemCount grows to 12 (query unchanged).
      // Focus stays exactly where the user left it (3), not reset to 0.
      rerender({ itemCount: 12 })
      expect(result.current.focusedIndex).toBe(3)
    })

    it('resets focusedIndex to 0 when the resetKey (query) changes', () => {
      const { result, rerender } = renderHook(
        ({ itemCount, resetKey }) => useListKeyboardNavigation({ itemCount, resetKey }),
        { initialProps: { itemCount: 10, resetKey: 'query-1' } },
      )

      // Move focus to index 6.
      act(() => {
        for (let i = 0; i < 6; i++) result.current.handleKeyDown(keyEvent('ArrowDown'))
      })
      expect(result.current.focusedIndex).toBe(6)

      // New query → resetKey changes → reset to 0 (even though itemCount
      // also changes here, as it does on a real new search).
      rerender({ itemCount: 8, resetKey: 'query-2' })
      expect(result.current.focusedIndex).toBe(0)
    })

    it('does not reset on the initial render even though resetKey is set', () => {
      const { result } = renderHook(() =>
        useListKeyboardNavigation({ itemCount: 5, resetKey: 'query-1' }),
      )
      // Initial focus is 0; the resetKey effect must not fight that.
      expect(result.current.focusedIndex).toBe(0)
      act(() => {
        result.current.handleKeyDown(keyEvent('ArrowDown'))
      })
      expect(result.current.focusedIndex).toBe(1)
    })

    it('clamp parks focus at 0 when itemCount drops to 0 (keyed)', () => {
      const { result, rerender } = renderHook(
        ({ itemCount }) => useListKeyboardNavigation({ itemCount, resetKey: 'query-1' }),
        { initialProps: { itemCount: 5 } },
      )
      act(() => {
        for (let i = 0; i < 3; i++) result.current.handleKeyDown(keyEvent('ArrowDown'))
      })
      expect(result.current.focusedIndex).toBe(3)

      rerender({ itemCount: 0 })
      expect(result.current.focusedIndex).toBe(0)
    })

    it('without resetKey, itemCount change still resets to 0 (legacy contract preserved)', () => {
      // Guards the in-place-filter consumers (CodeLanguageSelector,
      // HistoryView) that rely on reset-to-0 and pass NO resetKey.
      const { result, rerender } = renderHook(
        ({ itemCount }) => useListKeyboardNavigation({ itemCount }),
        { initialProps: { itemCount: 10 } },
      )
      act(() => {
        for (let i = 0; i < 4; i++) result.current.handleKeyDown(keyEvent('ArrowDown'))
      })
      expect(result.current.focusedIndex).toBe(4)

      rerender({ itemCount: 6 })
      expect(result.current.focusedIndex).toBe(0)
    })
  })

  describe('horizontal mode', () => {
    it('ArrowRight increments in horizontal mode', () => {
      const { result } = renderHook(() =>
        useListKeyboardNavigation({ itemCount: 5, horizontal: true }),
      )

      expect(result.current.focusedIndex).toBe(0)

      act(() => {
        result.current.handleKeyDown(keyEvent('ArrowRight'))
      })

      expect(result.current.focusedIndex).toBe(1)
    })

    it('ArrowLeft decrements in horizontal mode', () => {
      const { result } = renderHook(() =>
        useListKeyboardNavigation({ itemCount: 5, horizontal: true }),
      )

      // Move right first
      act(() => {
        result.current.handleKeyDown(keyEvent('ArrowRight'))
        result.current.handleKeyDown(keyEvent('ArrowRight'))
      })
      expect(result.current.focusedIndex).toBe(2)

      act(() => {
        result.current.handleKeyDown(keyEvent('ArrowLeft'))
      })

      expect(result.current.focusedIndex).toBe(1)
    })

    it('ArrowUp is ignored in horizontal mode', () => {
      const { result } = renderHook(() =>
        useListKeyboardNavigation({ itemCount: 5, horizontal: true }),
      )

      let handled = false
      act(() => {
        handled = result.current.handleKeyDown(keyEvent('ArrowUp'))
      })
      expect(handled).toBe(false)
      expect(result.current.focusedIndex).toBe(0)
    })

    it('ArrowDown is ignored in horizontal mode', () => {
      const { result } = renderHook(() =>
        useListKeyboardNavigation({ itemCount: 5, horizontal: true }),
      )

      let handled = false
      act(() => {
        handled = result.current.handleKeyDown(keyEvent('ArrowDown'))
      })
      expect(handled).toBe(false)
      expect(result.current.focusedIndex).toBe(0)
    })

    it('wraps ArrowRight from last to first in horizontal mode', () => {
      const { result } = renderHook(() =>
        useListKeyboardNavigation({ itemCount: 3, horizontal: true, wrap: true }),
      )

      // Go to end
      act(() => {
        result.current.handleKeyDown(keyEvent('ArrowRight'))
        result.current.handleKeyDown(keyEvent('ArrowRight'))
      })
      expect(result.current.focusedIndex).toBe(2)

      act(() => {
        result.current.handleKeyDown(keyEvent('ArrowRight'))
      })
      expect(result.current.focusedIndex).toBe(0)
    })

    it('wraps ArrowLeft from first to last in horizontal mode', () => {
      const { result } = renderHook(() =>
        useListKeyboardNavigation({ itemCount: 3, horizontal: true, wrap: true }),
      )

      expect(result.current.focusedIndex).toBe(0)

      act(() => {
        result.current.handleKeyDown(keyEvent('ArrowLeft'))
      })
      expect(result.current.focusedIndex).toBe(2)
    })

    it('vim j/k are ignored in horizontal mode', () => {
      const { result } = renderHook(() =>
        useListKeyboardNavigation({ itemCount: 5, horizontal: true, vim: true }),
      )

      let handled = false
      act(() => {
        handled = result.current.handleKeyDown(keyEvent('j'))
      })
      expect(handled).toBe(false)

      act(() => {
        handled = result.current.handleKeyDown(keyEvent('k'))
      })
      expect(handled).toBe(false)
    })
  })

  describe('return value for handled/unhandled keys', () => {
    it('returns true for handled keys', () => {
      const onSelect = vi.fn()
      const { result } = renderHook(() =>
        useListKeyboardNavigation({
          itemCount: 5,
          vim: true,
          homeEnd: true,
          onSelect,
        }),
      )

      let handled = false

      act(() => {
        handled = result.current.handleKeyDown(keyEvent('ArrowDown'))
      })
      expect(handled).toBe(true)

      act(() => {
        handled = result.current.handleKeyDown(keyEvent('ArrowUp'))
      })
      expect(handled).toBe(true)

      act(() => {
        handled = result.current.handleKeyDown(keyEvent('j'))
      })
      expect(handled).toBe(true)

      act(() => {
        handled = result.current.handleKeyDown(keyEvent('k'))
      })
      expect(handled).toBe(true)

      act(() => {
        handled = result.current.handleKeyDown(keyEvent('Home'))
      })
      expect(handled).toBe(true)

      act(() => {
        handled = result.current.handleKeyDown(keyEvent('End'))
      })
      expect(handled).toBe(true)

      act(() => {
        handled = result.current.handleKeyDown(keyEvent('Enter'))
      })
      expect(handled).toBe(true)
    })

    it('returns false for unhandled keys', () => {
      const { result } = renderHook(() => useListKeyboardNavigation({ itemCount: 5 }))

      let handled = false

      act(() => {
        handled = result.current.handleKeyDown(keyEvent('Tab'))
      })
      expect(handled).toBe(false)

      act(() => {
        handled = result.current.handleKeyDown(keyEvent('Escape'))
      })
      expect(handled).toBe(false)

      act(() => {
        handled = result.current.handleKeyDown(keyEvent('a'))
      })
      expect(handled).toBe(false)
    })

    it('returns false for all keys when itemCount is 0', () => {
      const onSelect = vi.fn()
      const { result } = renderHook(() =>
        useListKeyboardNavigation({
          itemCount: 0,
          vim: true,
          homeEnd: true,
          pageUpDown: true,
          onSelect,
        }),
      )

      const keys = [
        'ArrowDown',
        'ArrowUp',
        'ArrowLeft',
        'ArrowRight',
        'j',
        'k',
        'Home',
        'End',
        'PageUp',
        'PageDown',
        'Enter',
        ' ',
      ]

      for (const key of keys) {
        let handled = true
        act(() => {
          handled = result.current.handleKeyDown(keyEvent(key))
        })
        expect(handled, `expected false for key "${key}"`).toBe(false)
      }

      expect(onSelect).not.toHaveBeenCalled()
    })
  })
})

// ---------------------------------------------------------------------------
// resolveNavOptions — pure helper
// ---------------------------------------------------------------------------

describe('resolveNavOptions', () => {
  it('applies all defaults when only itemCount is provided', () => {
    const resolved = resolveNavOptions({ itemCount: 7 })
    expect(resolved).toEqual({
      itemCount: 7,
      horizontal: false,
      wrap: true,
      vim: false,
      homeEnd: false,
      pageUpDown: false,
      pageSize: 10,
      onSelect: undefined,
    })
  })

  it('preserves explicit false values (does not replace with defaults)', () => {
    const resolved = resolveNavOptions({
      itemCount: 3,
      horizontal: false,
      wrap: false,
      vim: false,
      homeEnd: false,
      pageUpDown: false,
    })
    expect(resolved.horizontal).toBe(false)
    expect(resolved.wrap).toBe(false)
    expect(resolved.vim).toBe(false)
    expect(resolved.homeEnd).toBe(false)
    expect(resolved.pageUpDown).toBe(false)
  })

  it('preserves explicit true values', () => {
    const resolved = resolveNavOptions({
      itemCount: 3,
      horizontal: true,
      wrap: true,
      vim: true,
      homeEnd: true,
      pageUpDown: true,
    })
    expect(resolved.horizontal).toBe(true)
    expect(resolved.wrap).toBe(true)
    expect(resolved.vim).toBe(true)
    expect(resolved.homeEnd).toBe(true)
    expect(resolved.pageUpDown).toBe(true)
  })

  it('preserves custom pageSize', () => {
    const resolved = resolveNavOptions({ itemCount: 100, pageSize: 25 })
    expect(resolved.pageSize).toBe(25)
  })

  it('allows pageSize: 0 to override the default', () => {
    const resolved = resolveNavOptions({ itemCount: 100, pageSize: 0 })
    expect(resolved.pageSize).toBe(0)
  })

  it('passes through onSelect reference unchanged', () => {
    const onSelect = vi.fn()
    const resolved = resolveNavOptions({ itemCount: 5, onSelect })
    expect(resolved.onSelect).toBe(onSelect)
  })

  it('leaves onSelect undefined when not provided', () => {
    const resolved = resolveNavOptions({ itemCount: 5 })
    expect(resolved.onSelect).toBeUndefined()
  })
})

describe('cursor paint (data-list-cursor)', () => {
  const painted = () => document.documentElement.hasAttribute('data-list-cursor')

  // Earlier tests' keys painted it; a pointer press starts each test at rest.
  beforeEach(() => {
    fireEvent.pointerDown(document.body)
  })
  afterEach(() => {
    fireEvent.pointerDown(document.body)
  })

  it('stays unpainted at rest and after Enter, paints on a key that moves the cursor', () => {
    const onSelect = vi.fn()
    const { result } = renderHook(() => useListKeyboardNavigation({ itemCount: 5, onSelect }))
    expect(painted()).toBe(false)
    act(() => {
      result.current.handleKeyDown(keyEvent('Enter'))
    })
    expect(onSelect).toHaveBeenCalledWith(0)
    expect(painted()).toBe(false)
    act(() => {
      result.current.handleKeyDown(keyEvent('ArrowDown'))
    })
    expect(painted()).toBe(true)
  })

  it('a pointer press unpaints it, and the next key paints it again', () => {
    const { result } = renderHook(() => useListKeyboardNavigation({ itemCount: 5, vim: true }))
    act(() => {
      result.current.handleKeyDown(keyEvent('j'))
    })
    expect(painted()).toBe(true)
    fireEvent.pointerDown(document.body)
    expect(painted()).toBe(false)
    act(() => {
      result.current.handleKeyDown(keyEvent('k'))
    })
    expect(painted()).toBe(true)
  })
})

describe('listRef (document-level consumers)', () => {
  function mountList(): { list: HTMLDivElement; cleanup: () => void } {
    const list = document.createElement('div')
    list.tabIndex = -1
    document.body.append(list)
    return { list, cleanup: () => list.remove() }
  }

  it('a handled key moves DOM focus onto the list container', () => {
    const { list, cleanup } = mountList()
    const { result } = renderHook(() =>
      useListKeyboardNavigation({ itemCount: 3, listRef: { current: list } }),
    )

    act(() => {
      result.current.handleKeyDown(keyEvent('ArrowDown'))
    })

    expect(document.activeElement).toBe(list)
    cleanup()
  })

  it('the first key down shows the cursor on row 0 and scrolls to it, the second moves it', () => {
    const { list, cleanup } = mountList()
    Object.assign(list.style, { height: '10px', overflow: 'auto' })
    list.scrollTop = 40
    const { result } = renderHook(() =>
      useListKeyboardNavigation({ itemCount: 3, listRef: { current: list } }),
    )
    const press = (key: string) => act(() => void result.current.handleKeyDown(keyEvent(key)))

    press('ArrowDown')
    expect(result.current.focusedIndex).toBe(0)
    expect(isListCursorShown()).toBe(true)
    expect(list.scrollTop).toBe(0)
    press('ArrowDown')
    expect(result.current.focusedIndex).toBe(1)
    cleanup()
  })

  it.each([
    ['from a row a click chose', () => {}, 1],
    ['from where the focus ring already shows it', (list: HTMLElement) => list.focus(), 0],
  ])('the first key down moves the cursor %s', (_where, before, from) => {
    const { list, cleanup } = mountList()
    const { result } = renderHook(() =>
      useListKeyboardNavigation({ itemCount: 3, listRef: { current: list } }),
    )
    before(list)
    act(() => result.current.setFocusedIndex(from))
    act(() => void result.current.handleKeyDown(keyEvent('ArrowDown')))
    expect(result.current.focusedIndex).toBe(from + 1)
    cleanup()
  })

  // Rows as a list draws them, each with a control in it, the cursor on the first.
  function mountRows(indexed: boolean) {
    const { list, cleanup } = mountList()
    list.tabIndex = 0
    for (let i = 0; i < 4; i++) {
      const row = document.createElement('div')
      row.tabIndex = -1
      if (i === 0) row.className = 'list-cursor'
      if (indexed) row.dataset['rowIndex'] = String(i)
      row.append(document.createElement('button'))
      list.append(row)
    }
    const { result } = renderHook(() =>
      useListKeyboardNavigation({ itemCount: 4, listRef: { current: list } }),
    )
    const down = (target: HTMLElement) => {
      const event = keyEvent('ArrowDown')
      Object.defineProperty(event, 'target', { value: target })
      act(() => void result.current.handleKeyDown(event))
      return result.current.focusedIndex
    }
    const row = (i: number) => list.children[i] as HTMLElement
    const button = (i: number) => row(i).firstElementChild as HTMLElement
    return { list, row, button, down, cleanup }
  }

  it('the first key down shows the cursor though a control in a row has the focus', () => {
    const { row, button, down, cleanup } = mountRows(false)
    const scrolled = vi.spyOn(row(0), 'scrollIntoView')
    button(2).focus()
    expect(down(button(2))).toBe(0)
    expect(scrolled).toHaveBeenCalledWith({ block: 'nearest' })
    expect(down(button(2))).toBe(1)
    cleanup()
  })

  it('the first key down moves the cursor while the focus on a row rings it', () => {
    const { row, down, cleanup } = mountRows(false)
    row(1).focus()
    expect(down(row(1))).toBe(1)
    cleanup()
  })

  it('a key down on a control goes on from its row, and does not scroll to the first', () => {
    const { list, button, down, cleanup } = mountRows(true)
    list.scrollTop = 40
    button(2).focus()
    expect(down(button(2))).toBe(3)
    expect(list.scrollTop).toBe(40)
    cleanup()
  })

  it('the first key down after a press shows the cursor, though it gives the list a ring', () => {
    syncPointerAttribute()
    const { list, down, cleanup } = mountRows(false)
    fireEvent.pointerDown(list)
    list.focus()
    // A chord in between brings out no ring.
    fireEvent.keyDown(list, { key: 'c', ctrlKey: true })
    fireEvent.keyDown(list, { key: 'ArrowDown' })
    expect(down(list)).toBe(0)
    fireEvent.keyDown(list, { key: 'ArrowDown' })
    expect(down(list)).toBe(1)
    cleanup()
  })

  it('an unhandled key leaves DOM focus where it was', () => {
    const { list, cleanup } = mountList()
    const { result } = renderHook(() =>
      useListKeyboardNavigation({ itemCount: 3, listRef: { current: list } }),
    )

    act(() => {
      result.current.handleKeyDown(keyEvent('x'))
    })

    expect(document.activeElement).toBe(document.body)
    cleanup()
  })

  it('a handled key leaves focus inside a popover, which would dismiss on focus-outside', () => {
    const { list, cleanup } = mountList()
    const popper = document.createElement('div')
    popper.setAttribute('data-radix-popper-content-wrapper', '')
    const facet = document.createElement('button')
    popper.append(facet)
    document.body.append(popper)
    facet.focus()
    const { result } = renderHook(() =>
      useListKeyboardNavigation({ itemCount: 3, listRef: { current: list } }),
    )

    act(() => {
      result.current.handleKeyDown(keyEvent('ArrowDown'))
    })

    expect(document.activeElement).toBe(facet)
    popper.remove()
    cleanup()
  })
})

describe('useRovingRowFocus', () => {
  it('takes focus from the previous cursor row and scrolls itself into view', () => {
    const previous = document.createElement('li')
    previous.setAttribute('data-block-list-item', '')
    previous.tabIndex = -1
    const row = document.createElement('li')
    row.tabIndex = 0
    const scrollIntoView = vi.fn()
    row.scrollIntoView = scrollIntoView
    document.body.append(previous, row)
    previous.focus()
    const { result, rerender } = renderHook(
      ({ isCursor }) => useRovingRowFocus<HTMLLIElement>(isCursor),
      {
        initialProps: { isCursor: false },
      },
    )
    result.current.current = row

    rerender({ isCursor: true })

    expect(document.activeElement).toBe(row)
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })
    previous.remove()
    row.remove()
  })
})

describe('useKeepListFocus', () => {
  // The week as a list: a day with its note's blocks and its tasks, then *Overdue*, and beside
  // it what the page has more of.
  function mountWeek(focused: string) {
    const week = document.createElement('div')
    week.innerHTML = `
      <section id="day">
        <ul class="block-tree"><li id="block"><p tabindex="-1"></p></li></ul>
        <ul><li tabindex="0" id="task-1"></li><li tabindex="0" id="task-2"></li></ul>
      </section>
      <section id="overdue"><button type="button"></button></section>
      <ul>
        <li id="heading"><button type="button"></button></li>
        <li tabindex="0" id="task-3"></li>
        <li tabindex="0" id="task-4"></li>
        <li id="last-heading"><button type="button"></button></li>
      </ul>`
    document.body.innerHTML = `
      <button type="button" id="menu"></button>
      <ul><li tabindex="0" id="elsewhere"></li></ul>`
    document.body.append(week)
    const { rerender } = renderHook(() => useKeepListFocus({ current: week }))
    focus(focused)
    return {
      afterRemoving(removed: string) {
        document.querySelector(removed)?.remove()
        rerender()
        return document.activeElement?.id
      },
    }
  }
  function focus(selector: string) {
    const el = document.querySelector<HTMLElement>(selector)
    el?.focus()
    expect(document.activeElement).toBe(el)
  }
  /** What `focusout` puts off has run. */
  const settled = () => act(async () => {})
  afterEach(() => document.body.replaceChildren())

  it('gives the focus to the next row when one above it leaves too', () => {
    const week = mountWeek('#task-2')
    document.querySelector('#task-1')?.remove()
    expect(week.afterRemoving('#task-2')).toBe('task-3')
  })

  it('gives the focus on in a list that sits in a note’s block, as a query’s results do', () => {
    document.body.innerHTML = `
      <ul class="block-tree"><li>
        <ul id="results"><li tabindex="0" id="row-1"></li><li tabindex="0" id="row-2"></li></ul>
      </li></ul>`
    const results = document.querySelector<HTMLElement>('#results')
    const { rerender } = renderHook(() => useKeepListFocus({ current: results }))
    const row = document.querySelector<HTMLElement>('#row-1')
    row?.focus()
    row?.remove()
    rerender()
    expect(document.activeElement?.id).toBe('row-2')
  })

  it.each([
    ['a row', '#task-1', '#task-1', 'task-2'],
    ['a section with the heading it holds', '#overdue button', '#overdue', 'task-3'],
    ['a heading that is an item of the list', '#heading button', '#heading', 'task-3'],
    ['the last row', '#task-4', '#task-4', 'task-3'],
    ['a heading with no row after it', '#last-heading button', '#last-heading', 'task-4'],
  ])(
    'gives the focus of %s that left to the row after it, or else the last',
    (_what, focused, removed, next) => {
      expect(mountWeek(focused).afterRemoving(removed)).toBe(next)
    },
  )

  it.each([
    ['a note’s block', '#block'],
    ['the day with its note, as another week shows', '#day'],
  ])('leaves the focus alone when %s left with it', (_what, removed) => {
    expect(mountWeek('#block p').afterRemoving(removed)).toBe('')
  })

  // A browser fires `focusout` as it takes the row away; happy-dom does not.
  it('gives the focus on when the row left as it lost it', async () => {
    const week = mountWeek('#task-1')
    const row = document.querySelector<HTMLElement>('#task-1')
    row?.blur()
    row?.remove()
    await settled()
    expect(week.afterRemoving('#task-1')).toBe('task-2')
  })

  it('goes by the row the focus moved to last', async () => {
    const week = mountWeek('#task-1')
    focus('#task-3')
    await settled()
    expect(week.afterRemoving('#task-3')).toBe('task-4')
  })

  it('leaves the focus alone when a row leaves after a click on blank space', async () => {
    const week = mountWeek('#task-1')
    document.querySelector<HTMLElement>('#task-1')?.blur()
    await settled()
    expect(week.afterRemoving('#task-1')).toBe('')
  })

  it.each(['#menu', '#elsewhere'])(
    'leaves the focus alone when %s, outside the list, had it and left',
    async (outside) => {
      const week = mountWeek('#task-1')
      focus(outside)
      document.querySelector<HTMLElement>(outside)?.blur()
      document.querySelector(outside)?.remove()
      await settled()
      expect(week.afterRemoving(outside)).toBe('')
    },
  )

  it('gives the focus to nothing when no row is left, or the list left with its last', () => {
    const list = document.createElement('ul')
    list.innerHTML = '<li tabindex="0" id="only"></li>'
    document.body.append(list)
    const ref: { current: HTMLElement | null } = { current: list }
    const { rerender } = renderHook(() => useKeepListFocus(ref))
    focus('#only')
    list.replaceChildren()
    rerender()
    ref.current = null
    rerender()
    expect(document.activeElement).toBe(document.body)
  })

  it('hears a focus while its list is not there yet', () => {
    document.body.innerHTML = '<ul><li tabindex="0" id="elsewhere"></li></ul>'
    renderHook(() => useKeepListFocus({ current: null }))
    focus('#elsewhere')
  })

  it('moves the focus without scrolling the list', () => {
    const week = mountWeek('#task-1')
    const next = document.querySelector<HTMLElement>('#task-2') as HTMLElement
    const focused = vi.spyOn(next, 'focus')
    week.afterRemoving('#task-1')
    expect(focused.mock.calls).toEqual([[{ preventScroll: true }]])
  })

  it('stops listening once unmounted', () => {
    expect(
      listenersLeftBy(document, () =>
        renderHook(() => useKeepListFocus({ current: null })).unmount(),
      ),
    ).toEqual([])
  })
})

describe('stopRowKeys', () => {
  const isStopped = (init: KeyboardEventInit): boolean => {
    const e = createEvent.keyDown(document.body, init)
    const stopped = vi.spyOn(e, 'stopPropagation')
    stopRowKeys(e as unknown as React.KeyboardEvent)
    return stopped.mock.calls.length > 0
  }

  it.each(['a', '?', 'Enter', ' ', 'ArrowDown', 'Home', 'PageUp', 'Escape', 'Tab', 'Delete'])(
    'stops a plain %j',
    (key) => {
      expect(isStopped({ key })).toBe(true)
      expect(isStopped({ key, shiftKey: true })).toBe(true)
    },
  )

  it.each(['Enter', ' ', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'])(
    'stops %j with a modifier, which a row or a list hears too',
    (key) => {
      expect(isStopped({ key, ctrlKey: true })).toBe(true)
      expect(isStopped({ key, metaKey: true })).toBe(true)
      expect(isStopped({ key, altKey: true })).toBe(true)
    },
  )

  it.each([
    { key: 'q', ctrlKey: true },
    { key: 'o', metaKey: true },
    { key: '2', altKey: true },
    { key: 'Tab', ctrlKey: true },
    { key: 'ArrowLeft', ctrlKey: true, altKey: true },
    { key: 'F6' },
    { key: 'F11' },
  ])('lets %o through to the app', (init) => {
    expect(isStopped(init)).toBe(false)
  })
})
