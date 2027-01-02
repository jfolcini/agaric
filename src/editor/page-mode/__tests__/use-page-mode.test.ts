import { act, renderHook, waitFor } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { deferred } from '@/__tests__/helpers/invoke'
import { loadPageMode } from '@/editor/page-mode/PageModeSlot'
import { usePageMode } from '@/editor/page-mode/use-page-mode'
import { useBlockStore } from '@/stores/blocks'
import { createPageBlockStore, PageBlockContext } from '@/stores/page-blocks'

vi.mock('@/editor/page-mode/PageModeSlot', () => ({ loadPageMode: vi.fn(async () => {}) }))

describe('usePageMode, while it waits for the code, a save and a read', () => {
  beforeEach(() => {
    vi.mocked(loadPageMode).mockReset()
    useBlockStore.setState({ focusedBlockId: null })
  })

  /** Page mode on `pageId` with its caret in block B; `answer` answers the read `changeMode` and `afterFlush` wait for. */
  function pageMode(pageId = 'PAGE') {
    const read = deferred<void>()
    const store = createPageBlockStore(pageId)
    store.setState({ load: vi.fn(() => read.promise) })
    const view = renderHook((props) => usePageMode(props.pageId), {
      initialProps: { pageId },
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

  it('loads page mode once the page is open, before it is asked for', async () => {
    pageMode()
    await waitFor(() => expect(loadPageMode).toHaveBeenCalledOnce())
  })

  it.each(['resolve', 'reject'] as const)(
    'stays in block mode, its caret in place, until the load of page mode ends (%s)',
    async (ends) => {
      // Its own page: the mode chosen for one is remembered.
      const { result } = pageMode(`PAGE_${ends}`)
      const code = deferred<void>()
      vi.mocked(loadPageMode).mockReturnValue(code.promise as never)
      useBlockStore.setState({ focusedBlockId: 'B' })
      await act(async () => result.current.changeMode('page'))
      // Pressed again, as nothing shows yet: one switch all the same.
      await act(async () => result.current.changeMode('page'))
      expect(result.current.mode).toBe('blocks')
      expect(focused()).toBe('B')

      await act(async () => code[ends](undefined as never))
      expect(result.current.mode).toBe('page')
      expect(result.current.opening?.cursor?.blockId).toBe('B')
      expect(focused()).toBeNull()
    },
  )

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
