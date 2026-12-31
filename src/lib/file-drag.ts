/** Files dragged from the file manager onto a block. */

import { isWebKitGtk } from '@/lib/platform'

/** Marks the block a file held over it goes to, at rest or being written in. */
export const FILE_DROP_RING = 'ring-2 ring-ring bg-ring/5'

const FILE_DROP_CLASSES = FILE_DROP_RING.split(' ')

/** Marks the drag of a picture of the page. */
const OWN_PICTURE_TYPE = 'application/x-agaric-picture'

/**
 * Take a picture of the page nowhere in the window: Chromium gives it as a file too, so the line it
 * is let go on would attach it again. It can still be dragged out to another program: only a drag that
 * has the file is marked, as WebKitGTK leaves the picture out of one that the page puts data in.
 */
export function refuseOwnPictures(): void {
  window.addEventListener('dragstart', (e) => {
    if (e.target instanceof HTMLImageElement && e.dataTransfer?.files.length)
      e.dataTransfer.setData(OWN_PICTURE_TYPE, 'true')
  })
  window.addEventListener(
    'dragover',
    (e) => {
      if (e.dataTransfer?.types.includes(OWN_PICTURE_TYPE) !== true) return
      e.preventDefault()
      e.stopImmediatePropagation()
      e.dataTransfer.dropEffect = 'none'
    },
    { capture: true },
  )
}

/**
 * Whether a drag carries files: its types are all a `dragover` may read of it. WebKitGTK names
 * files as addresses, and a link as an address and text.
 */
export function carriesFiles({ types }: DataTransfer): boolean {
  if (types.includes('Files')) return true
  return isWebKitGtk() && types.includes('text/uri-list') && !types.includes('text/plain')
}

/** A line of the notes, page mode's or block mode's. */
const LINE = '[data-page-block-id], li[data-block-id]'

/** The line `target` is in, a line that an embed shows being part of the one that embeds it. */
function lineOf(target: Element): Element | null {
  let line = target.closest(LINE)
  for (let outer = line; outer; outer = outer.parentElement?.closest(LINE) ?? null) line = outer
  return line
}

/** The line nearest to a file held beside or below the lines, null where it is over something else. */
function lineBeside(target: Element, y: number): Element | null {
  // Around the lines is what holds them, and what is under them to write on at the end.
  const area = target.closest('[data-slot="under-lines"]')?.parentElement ?? target
  const view = area.closest('#main-content')?.getBoundingClientRect()
  if (view === undefined) return null
  let nearest: Element | null = null
  let least = Infinity
  for (const line of area.querySelectorAll(`:is(${LINE}):not([data-slot="below-notes"] *)`)) {
    if (lineOf(line) !== line) continue
    const { top, bottom } = line.getBoundingClientRect()
    // Out of sight or folded, it could show no ring.
    if (bottom <= view.top || top >= view.bottom) continue
    if (nearest === null && y < top) return null
    const distance = Math.max(top - y, y - bottom, 0)
    if (distance < least) {
      nearest = line
      least = distance
    }
  }
  return nearest
}

/**
 * Give a file held or let go beside or below the lines to the nearest one, which takes it as one
 * over its text. Page mode's lines are drawn by its editor, so their mark is put on here.
 */
export function takeFilesBesideLines(): void {
  const passed = new WeakSet<Event>()
  let held: Element | null = null
  let marked: Element | null = null

  const pass = (type: string, e: DragEvent, line: Element): void => {
    const to = line.querySelector('[data-testid="block-frame"]') ?? line
    const { left, right, top, bottom } = to.getBoundingClientRect()
    const event = new DragEvent(type, {
      bubbles: true,
      cancelable: true,
      dataTransfer: e.dataTransfer,
      clientX: Math.min(Math.max(e.clientX, left + 1), right - 1),
      clientY: Math.min(Math.max(e.clientY, top + 1), bottom - 1),
    })
    passed.add(event)
    to.dispatchEvent(event)
  }
  const mark = (line: Element | null): void => {
    const page = line?.matches('[data-page-block-id]') === true ? line : null
    if (page === marked) return
    marked?.classList.remove(...FILE_DROP_CLASSES)
    page?.classList.add(...FILE_DROP_CLASSES)
    marked = page
  }
  const letGo = (e: DragEvent): void => {
    if (held !== null) pass('dragleave', e, held)
    held = null
    mark(null)
  }
  const onDrag = (e: DragEvent): void => {
    const { dataTransfer } = e
    // Over an editable title it is the text.
    const target = e.target instanceof Element ? e.target : (e.target as Node).parentElement
    if (passed.has(e) || dataTransfer === null || target === null) return
    if (!carriesFiles(dataTransfer)) return
    const over = lineOf(target)
    let beside: Element | null = null
    // The indent of a line in block mode is its row's, outside what takes the file.
    if (target.matches('li[data-block-id], .sortable-block')) beside = over
    else if (over === null) beside = lineBeside(target, e.clientY)
    if (held !== beside) letGo(e)
    held = beside
    if (e.type === 'dragover') mark(beside ?? over)
    else letGo(e)
    if (beside === null) return
    e.preventDefault()
    e.stopImmediatePropagation()
    pass(e.type, e, beside)
  }
  window.addEventListener('dragover', onDrag, { capture: true })
  window.addEventListener('drop', onDrag, { capture: true })
  window.addEventListener('dragleave', (e) => {
    if (!passed.has(e) && e.relatedTarget === null) letGo(e)
  })
}
