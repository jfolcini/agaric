import { act, renderHook } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { deferred } from '@/__tests__/helpers/invoke'
import { usePageMode } from '@/editor/page-mode/use-page-mode'
import { useBlockStore } from '@/stores/blocks'
import { createPageBlockStore, PageBlockContext } from '@/stores/page-blocks'

describe('usePageMode, while it waits for a save and a read', () => {
  beforeEach(() => {
    useBlockStore.setState({ focusedBlockId: null })
  })

  /** Page mode on PAGE with its caret in block B; `answer` answers the read `changeMode` and `afterFlush` wait for. */
  function pageMode() {
    const read = deferred<void>()
    const store = createPageBlockStore('PAGE')
    store.setState({ load: vi.fn(() => read.promise) })
    const view = renderHook(({ pageId }) => usePageMode(pageId), {
      initialProps: { pageId: 'PAGE' },
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(PageBlockContext.Provider, { value: store }, children),
    })
    view.result.current.editorRef.current = {
      flush: async () => true,
      cursor: () => ({ blockId: 'B', pos: 0 }),
    }
    return { ...view, answer: () => act(async () => read.resolve()) }
  }
  const focused = () => useBlockStore.getState().focusedBlockId

  it('puts the caret where it was once Blocks shows', async () => {
    const { answer, result } = pageMode()
    await act(async () => result.current.changeMode('blocks'))
    expect(focused()).toBeNull()
    await answer()
    expect(focused()).toBe('B')
  })

  it.each([
    ['closed', (view: ReturnType<typeof pageMode>) => view.unmount()],
    [
      'left for another page',
      (view: ReturnType<typeof pageMode>) => view.rerender({ pageId: 'NEXT' }),
    ],
  ])('leaves the caret alone once the page is %s', async (_how, leave) => {
    for (const wait of ['changeMode', 'afterFlush'] as const) {
      const view = pageMode()
      const then = vi.fn()
      const { changeMode, afterFlush } = view.result.current
      await act(async () => {
        if (wait === 'changeMode') changeMode('blocks')
        else
          afterFlush(() => {
            then()
            // As a canvas left for page mode does.
            changeMode('page')
          })
      })
      leave(view)
      useBlockStore.setState({ focusedBlockId: 'ON_THE_NEXT_PAGE' })
      await view.answer()
      expect(focused(), wait).toBe('ON_THE_NEXT_PAGE')
      expect(then).toHaveBeenCalledTimes(wait === 'afterFlush' ? 1 : 0)
    }
  })
})
