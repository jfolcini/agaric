/**
 * The rows `useVirtualizedGroupedRows` draws as its scroller comes and changes, on the real
 * virtualizer: a list that comes in late must leave the page where it was scrolled to.
 */

import { renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'

import { useVirtualizedGroupedRows } from '@/hooks/useVirtualizedGroupedRows'

const ROW = 40
const items = Array.from({ length: 100 }, (_, i) => ({ id: `row-${i}` }))
const listRef = { current: null }

/** A scroller of `height`, already scrolled to `scrollTop`. */
function scrolledTo(scrollTop: number, height = 5 * ROW): HTMLDivElement {
  const el = document.createElement('div')
  Object.defineProperties(el, {
    clientHeight: { value: height },
    clientWidth: { value: 300 },
  })
  el.scrollTo = ((to: ScrollToOptions) => {
    el.scrollTop = to.top ?? el.scrollTop
  }) as typeof el.scrollTo
  el.scrollTop = scrollTop
  return el
}

function renderRows(scroller: HTMLDivElement | null) {
  const view = renderHook(
    (props: { scroller: HTMLDivElement | null }) =>
      useVirtualizedGroupedRows({
        groups: null,
        ungroupedItems: items,
        getGroupKey: String,
        getGroupItems: () => [],
        headerHeight: ROW,
        itemHeight: ROW,
        focusedIndex: -1,
        listRef,
        ...props,
      }),
    { initialProps: { scroller } },
  )
  return {
    show: (next: HTMLDivElement) => view.rerender({ scroller: next }),
    drawn: () => view.result.current.virtualizer.getVirtualItems().map((row) => row.index),
  }
}

it('draws nothing without a scroller, then the rows where the page is, which stays there', () => {
  const page = scrolledTo(50 * ROW)
  const { show, drawn } = renderRows(null)
  expect(drawn()).toEqual([])

  show(page)
  expect(page.scrollTop).toBe(50 * ROW)
  expect(drawn()).toContain(50)
  expect(drawn()).not.toContain(0)
})

it('leaves another scroller where that one is', () => {
  const { show, drawn } = renderRows(scrolledTo(50 * ROW))
  expect(drawn()).toContain(50)

  const other = scrolledTo(20 * ROW)
  show(other)
  expect(other.scrollTop).toBe(20 * ROW)
  expect(drawn()).toContain(20)
  expect(drawn()).not.toContain(50)
})
