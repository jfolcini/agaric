/**
 * useBlockDragSelect: what is left of a drag once Escape ended it. What dragging selects needs a
 * layout, and is `e2e/copy-blocks.spec.ts`'s.
 */

import { fireEvent, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { makeBlock } from '@/__tests__/fixtures'
import { useBlockDragSelect } from '@/components/block-tree/use-block-drag-select'
import { useBlockStore } from '@/stores/blocks'
import { createPageBlockStore } from '@/stores/page-blocks'

const store = createPageBlockStore('PAGE_1')
vi.mock('@/stores/page-blocks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/stores/page-blocks')>()),
  forEachPageStore: (fn: (pageId: string, page: typeof store) => void) => fn('PAGE_1', store),
}))

const mouse = { pointerType: 'mouse', button: 0, bubbles: true }
let row: HTMLElement

beforeEach(() => {
  store.setState({ blocks: [makeBlock({ id: 'A' })] })
  document.body.innerHTML = '<ul class="block-tree"><li data-block-id="A"></li></ul>'
  row = document.querySelector('li') as HTMLElement
  document.elementFromPoint = () => null
})
afterEach(() => {
  useBlockStore.getState().clearSelected()
  document.body.innerHTML = ''
})

describe('a drag beside the text ended by Escape', () => {
  const clicked = vi.fn()

  function dragThenEscape(): void {
    clicked.mockClear()
    renderHook(() => useBlockDragSelect(store))
    row.addEventListener('click', clicked)
    fireEvent.pointerDown(row, mouse)
    fireEvent.pointerMove(row, { ...mouse, clientX: 10, clientY: 10 })
    expect(document.documentElement).toHaveClass('block-drag-selecting')
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(document.documentElement).not.toHaveClass('block-drag-selecting')
  }

  it('takes the click its release makes', () => {
    dragThenEscape()
    fireEvent.pointerUp(row, mouse)
    fireEvent.click(row)
    expect(clicked).not.toHaveBeenCalled()
  })

  it('leaves the next click alone when the window never heard the release', () => {
    dragThenEscape()
    fireEvent.pointerDown(row, mouse)
    fireEvent.pointerUp(row, mouse)
    fireEvent.click(row)
    expect(clicked).toHaveBeenCalledOnce()
  })
})
