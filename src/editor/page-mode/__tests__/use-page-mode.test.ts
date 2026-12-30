import { act, renderHook } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { deferred } from '@/__tests__/helpers/invoke'
import { usePageMode } from '@/editor/page-mode/use-page-mode'
import { useBlockStore } from '@/stores/blocks'
import { createPageBlockStore, PageBlockContext } from '@/stores/page-blocks'

describe('usePageMode, switched from Page to Blocks', () => {
  beforeEach(() => {
    useBlockStore.setState({ focusedBlockId: null })
  })

  /** The switch pressed with page mode's caret in block B; `read` answers the page read it waits for. */
  async function switchToBlocks() {
    const read = deferred<void>()
    const store = createPageBlockStore('PAGE')
    store.setState({ load: vi.fn(() => read.promise) })
    const view = renderHook(() => usePageMode('PAGE'), {
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(PageBlockContext.Provider, { value: store }, children),
    })
    view.result.current.editorRef.current = {
      flush: async () => true,
      cursor: () => ({ blockId: 'B', pos: 0 }),
    }
    await act(async () => view.result.current.changeMode('blocks'))
    return { ...view, answer: () => act(async () => read.resolve()) }
  }

  it('puts the caret where it was', async () => {
    const { answer } = await switchToBlocks()
    expect(useBlockStore.getState().focusedBlockId).toBeNull()
    await answer()
    expect(useBlockStore.getState().focusedBlockId).toBe('B')
  })

  it('leaves the caret alone once the page was left, or the block opens at the next visit', async () => {
    const { answer, unmount } = await switchToBlocks()
    unmount()
    await answer()
    expect(useBlockStore.getState().focusedBlockId).toBeNull()
  })
})
