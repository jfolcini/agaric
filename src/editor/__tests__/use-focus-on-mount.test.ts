import { renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { useFocusOnMount } from '@/editor/use-focus-on-mount'
import type { RovingEditorHandle } from '@/editor/use-roving-editor'
import { useBlockStore } from '@/stores/blocks'

afterEach(() => useBlockStore.getState().setFocused(null))

function focusCalls(activeBlockId: string | null, hasFocus: boolean): number {
  const focus = vi.fn()
  const roving = { activeBlockId, editor: { view: { hasFocus: () => hasFocus, focus } } }
  useBlockStore.getState().setFocused('A')
  renderHook(() => useFocusOnMount(roving as unknown as RovingEditorHandle))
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
