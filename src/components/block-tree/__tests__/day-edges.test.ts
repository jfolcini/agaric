/**
 * day-edges: which day the arrow keys go on into from the edge of a journal day,
 * and what happens when its notes are not drawn or read yet.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const stores = vi.hoisted(() => new Map<string, unknown>())
vi.mock('@/stores/page-blocks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/stores/page-blocks')>()),
  getPageStore: (pageId: string) => stores.get(pageId),
}))

import { stepToNextDay, treeHasLines } from '@/components/block-tree/day-edges'

const leave = vi.fn()
const scrolled = vi.fn()
let given: (() => void)[] = []

/** Lines in the tree of `pageId`; the returned mock hears where the caret is put. */
function lines(pageId: string) {
  const enter = vi.fn()
  given.push(treeHasLines(pageId, enter))
  return enter
}
const editorIn = (pageId: string) =>
  document.querySelector(`[data-day-page="${pageId}"] textarea`) as Element

beforeEach(() => {
  vi.clearAllMocks()
  const day = (id: string) => `<div data-day-page="${id}"><textarea></textarea></div>`
  document.body.innerHTML = `<div role="tabpanel">${['MON', 'TUE', 'WED'].map(day).join('')}</div>
    <aside>${day('BESIDE')}</aside>`
  vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
    scrolled((this as HTMLElement).dataset['dayPage'])
  })
})
afterEach(() => {
  for (const take of given) take()
  given = []
  stores.clear()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('stepToNextDay', () => {
  it('goes to the first line of the day below and the last of the one above, saving first', () => {
    const [monday, , wednesday] = [lines('MON'), lines('TUE'), lines('WED')]
    stepToNextDay(editorIn('TUE'), 1, 40, leave)
    expect(wednesday).toHaveBeenCalledExactlyOnceWith('first', 40)
    expect(leave.mock.invocationCallOrder[0]).toBeLessThan(
      wednesday.mock.invocationCallOrder[0] as number,
    )
    stepToNextDay(editorIn('TUE'), -1, undefined, leave)
    expect(monday).toHaveBeenCalledExactlyOnceWith('last', undefined)
    expect(leave).toHaveBeenCalledTimes(2)
  })

  it('passes over a day read without a line, and stays where no other has one', () => {
    const [monday, wednesday] = [lines('MON'), lines('WED')]
    stores.set('TUE', { getState: () => ({ loading: false, blocks: [] }) })
    stepToNextDay(editorIn('MON'), 1, 0, leave)
    expect(wednesday).toHaveBeenCalledOnce()
    leave.mockClear()
    // Neither past the last day into the side pane, nor from there into the journal.
    const beside = lines('BESIDE')
    stepToNextDay(editorIn('WED'), 1, 0, leave)
    stepToNextDay(editorIn('BESIDE'), -1, 0, leave)
    expect(beside).not.toHaveBeenCalled()
    expect(monday).not.toHaveBeenCalled()
    expect(leave).not.toHaveBeenCalled()
  })

  it('scrolls to a day not drawn yet and goes in once it has lines', () => {
    stepToNextDay(editorIn('MON'), 1, 40, leave)
    expect(scrolled.mock.calls).toEqual([['TUE']])
    expect(leave).not.toHaveBeenCalled()
    lines('WED')
    expect(leave).not.toHaveBeenCalled()
    const tuesday = lines('TUE')
    expect(leave).toHaveBeenCalledOnce()
    expect(tuesday).toHaveBeenCalledExactlyOnceWith('first', 40)
    // Once: its lines change as they are written.
    expect(lines('TUE')).not.toHaveBeenCalled()
  })

  it.each([
    ['key', () => new KeyboardEvent('keydown', { key: 'a' })],
    ['press', () => new Event('pointerdown')],
  ])('leaves the caret alone after a %s in between', (_name, event) => {
    stepToNextDay(editorIn('MON'), 1, 40, leave)
    window.dispatchEvent(event())
    expect(lines('TUE')).not.toHaveBeenCalled()
    expect(leave).not.toHaveBeenCalled()
  })
})
