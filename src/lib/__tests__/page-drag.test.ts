import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  carriesPage,
  dragPageOver,
  droppedPageId,
  dropPageAt,
  leavePageDrag,
  setPageDragData,
} from '@/lib/page-drag'

const PAGE = '01HZ00000000000000000PAGE1'

describe('page-drag', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('carries the page, and its link as plain text', () => {
    const data = new DataTransfer()
    setPageDragData(data, PAGE)
    expect(carriesPage(data)).toBe(true)
    expect(droppedPageId(data)).toBe(PAGE)
    expect(data.getData('text/plain')).toBe(`[[${PAGE}]]`)
  })

  it('reads no page from a drag of something else', () => {
    const data = new DataTransfer()
    data.setData('text/plain', 'hello')
    expect(carriesPage(data)).toBe(false)
    expect(droppedPageId(data)).toBeNull()
    expect(carriesPage(null)).toBe(false)
  })

  // happy-dom's DragEvent keeps neither the point nor the data it is built
  // with; the bookmark spec in `e2e/page-link-drag.spec.ts` drops a real one.
  it('drops the page on the element at the point', () => {
    const target = document.createElement('div')
    document.body.append(target)
    const drop = vi.fn()
    target.addEventListener('drop', drop)
    const at = vi.spyOn(document, 'elementFromPoint').mockReturnValue(target)

    dropPageAt(PAGE, 12, 34)

    expect(at).toHaveBeenCalledWith(12, 34)
    expect(drop).toHaveBeenCalledTimes(1)
    target.remove()
  })

  it('tells what it is dragged over, and what it leaves', () => {
    const heard: string[] = []
    const [a, b] = ['a', 'b'].map((name) => {
      const el = document.createElement('div')
      for (const type of ['dragover', 'dragleave']) {
        el.addEventListener(type, () => heard.push(`${name} ${type}`))
      }
      return el
    })
    const at = vi.spyOn(document, 'elementFromPoint')
    for (const el of [a, a, b, null]) {
      at.mockReturnValue(el ?? null)
      dragPageOver(PAGE, 1, 1)
    }
    expect(heard).toEqual(['a dragover', 'a dragover', 'a dragleave', 'b dragover', 'b dragleave'])

    at.mockReturnValue(a ?? null)
    dragPageOver(PAGE, 1, 1)
    leavePageDrag(PAGE)
    leavePageDrag(PAGE)
    expect(heard.slice(5)).toEqual(['a dragover', 'a dragleave'])
  })

  it('drops nothing on a point over nothing', () => {
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(null)
    expect(() => dropPageAt(PAGE, 1, 1)).not.toThrow()
  })
})
