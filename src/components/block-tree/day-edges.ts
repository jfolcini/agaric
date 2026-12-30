/**
 * The arrow keys at the edge of a journal day: in the week's list and in Stream
 * they go on into the next written day on the screen, as within one text.
 */

import { getPageStore, isFirstLoad } from '@/stores/page-blocks'

/** Puts the caret on the first or last line of a tree, at `caretX` where one is given. */
type Enter = (line: 'first' | 'last', caretX: number | undefined) => void

/** By page, the trees with a line in them. */
const trees = new Map<string, Enter>()

/** A step into a day still to be read. */
let waiting: { pageId: string; enter: (into: Enter) => void } | null = null
const stopWaiting = () => {
  waiting = null
}

/** The tree of page `pageId` has lines the caret can go to. The returned function takes it back. */
export function treeHasLines(pageId: string, enter: Enter): () => void {
  trees.set(pageId, enter)
  if (waiting?.pageId === pageId) waiting.enter(enter)
  return () => {
    if (trees.get(pageId) === enter) trees.delete(pageId)
  }
}

/**
 * From `editor`, at an edge of its day, `step` days on, over those without a
 * line. `leave` saves what is edited, once there is a line to go to. A day not
 * drawn yet is scrolled to, which draws it, and takes the caret when its notes
 * are in, unless a key or a press came first: that one is for the line it was made in.
 * A blank line left this way goes, as after a click elsewhere, and the days below move up by it.
 */
export function stepToNextDay(
  editor: Element,
  step: 1 | -1,
  caretX: number | undefined,
  leave: () => void,
): void {
  const own = editor.closest<HTMLElement>('[data-day-page]')
  // The journal's own days, not one in the side pane.
  const journal = own?.closest('[role="tabpanel"]')
  if (!own || !journal) return
  const line = step === 1 ? 'first' : 'last'
  const go = (enter: Enter) => {
    stopWaiting()
    leave()
    enter(line, caretX)
  }
  const days = [...journal.querySelectorAll<HTMLElement>('[data-day-page]')]
  if (step === -1) days.reverse()
  const ahead = days.slice(days.indexOf(own) + 1)
  for (const day of ahead) {
    const pageId = day.dataset['dayPage'] ?? ''
    const enter = trees.get(pageId)
    if (enter) return go(enter)
    const store = getPageStore(pageId)
    if (store && !isFirstLoad(store.getState())) continue
    waiting = { pageId, enter: go }
    window.addEventListener('keydown', stopWaiting, { capture: true, once: true })
    window.addEventListener('pointerdown', stopWaiting, { capture: true, once: true })
    day.scrollIntoView({ block: 'nearest' })
    return
  }
}
