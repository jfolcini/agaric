import { renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'

import { useFocusOnMount } from '@/editor/use-focus-on-mount'
import type { RovingEditorHandle } from '@/editor/use-roving-editor'

function focusCalls(activeBlockId: string | null, hasFocus: boolean): number {
  const focus = vi.fn()
  const roving = { activeBlockId, editor: { view: { hasFocus: () => hasFocus, focus } } }
  renderHook(() => useFocusOnMount(roving as unknown as RovingEditorHandle, 'A'))
  return focus.mock.calls.length
}

it('focuses the editor in the focused block, unless it has the focus already', () => {
  expect(focusCalls('A', false)).toBe(1)
  expect(focusCalls('A', true)).toBe(0)
})

it("leaves another tree's editor alone", () => {
  expect(focusCalls('B', false)).toBe(0)
  expect(focusCalls(null, false)).toBe(0)
})

it('waits for an editor and a focused block', () => {
  const focus = vi.fn()
  const editor = { view: { hasFocus: () => false, focus } }
  const at = (roving: object, focused: string | null) => ({
    roving: roving as RovingEditorHandle,
    focused,
  })
  const { rerender } = renderHook(({ roving, focused }) => useFocusOnMount(roving, focused), {
    initialProps: at({ activeBlockId: 'A', editor: null }, 'A'),
  })
  rerender(at({ activeBlockId: null, editor }, null))
  expect(focus).not.toHaveBeenCalled()

  rerender(at({ activeBlockId: 'A', editor }, 'A'))
  expect(focus).toHaveBeenCalledTimes(1)
})
