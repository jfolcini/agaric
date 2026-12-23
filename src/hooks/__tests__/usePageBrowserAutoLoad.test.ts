/** When the Pages list asks for its next page by itself. */
import { fireEvent, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { usePageBrowserAutoLoad } from '@/hooks/usePageBrowserAutoLoad'

type Params = Parameters<typeof usePageBrowserAutoLoad>[0]

/** Renders the hook over a list 1000 px tall in a 200 px viewport. */
function setup(params: Partial<Params>) {
  const list = document.createElement('div')
  Object.defineProperty(list, 'scrollHeight', { value: 1000 })
  Object.defineProperty(list, 'clientHeight', { value: 200 })
  const loadMore = vi.fn()
  const { rerender } = renderHook(
    (over: Partial<Params>) =>
      usePageBrowserAutoLoad({
        listRef: { current: list },
        hasMore: true,
        isError: false,
        loading: false,
        loadMore,
        lastVisibleIndex: 0,
        virtualItemCount: 50,
        ...over,
      }),
    { initialProps: params },
  )
  return { list, loadMore, rerender }
}

const HELD_BACK: [string, Partial<Params>][] = [
  ['there is no next page', { hasMore: false }],
  ['a page is loading', { loading: true }],
  ['the last page failed', { isError: true }],
]

describe('usePageBrowserAutoLoad', () => {
  it.each<[string, Partial<Params>, number]>([
    ['the last visible row is far from the end', { lastVisibleIndex: 44 }, 0],
    ['the last visible row is five from the end', { lastVisibleIndex: 45 }, 1],
    ['there are no rows to show', { lastVisibleIndex: undefined, virtualItemCount: 0 }, 1],
    ['the rows are not measured yet', { lastVisibleIndex: undefined }, 0],
  ])('when %s, loads %o → %i', (_when, params, calls) => {
    expect(setup(params).loadMore).toHaveBeenCalledTimes(calls)
  })

  it('goes on loading while the pages it gets leave no rows to show', () => {
    const none = { lastVisibleIndex: undefined, virtualItemCount: 0 }
    const { loadMore, rerender } = setup(none)
    rerender({ ...none, loading: true })
    expect(loadMore).toHaveBeenCalledTimes(1)
    rerender(none)
    expect(loadMore).toHaveBeenCalledTimes(2)
  })

  it('loads when scrolled to within 300 px of the end', () => {
    const { list, loadMore } = setup({})
    list.scrollTop = 499
    fireEvent.scroll(list)
    expect(loadMore).not.toHaveBeenCalled()
    list.scrollTop = 500
    fireEvent.scroll(list)
    expect(loadMore).toHaveBeenCalledTimes(1)
  })

  it.each(HELD_BACK)('does not load while %s', (_when, params) => {
    const { list, loadMore } = setup({ lastVisibleIndex: 49, ...params })
    list.scrollTop = 800
    fireEvent.scroll(list)
    expect(loadMore).not.toHaveBeenCalled()
  })
})
