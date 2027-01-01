/**
 * Where a click on a block's static render landed, as a point in the block's
 * text, and where that point is in the editor's document once the block is
 * mounted. Arrow Up / Down into a block reads its landing the same way.
 *
 * The static render and the editor draw the same document differently (a
 * chip's label, the list marker, a highlighted code block's spans), so the
 * click is read from the static DOM before the mount and mapped after it, not
 * through `posAtCoords` on a render the click never saw. A DOM text node counts
 * when it continues the document's text runs (`parse(content)`); any other text
 * (a chip's label, the list marker, the space between paragraphs) counts
 * nothing. Chips and block boundaries take no characters, so `bias` says which
 * side of one the click was on: a click at the start of uncounted text (the
 * left edge of a chip) is before it, any other after it. A chip label that
 * begins the text run after it, or is a whole later run, is taken for that
 * run; a click on the text it skips then lands after it or at the end. A cell
 * with no text, an equation and a blank line hold no text run to count from, so a
 * click on one carries which it was (`ClickedNode`).
 */

import type { Node as PMNode } from '@tiptap/pm/model'

import { parse } from '@/editor/markdown-serializer'

/** A table cell with no text, an equation, a chip, or the break ending a line, by its place among its kind in the block. */
type ClickedNode =
  | { table: number; row: number; col: number }
  | { equation: number }
  | { chip: number }
  | { lineBreak: number }

export interface TextPoint {
  /** How many characters of the document's text runs come before the point. */
  textOffset: number
  /** `'after'` at a run's start, the point belongs to that run; `'before'`, to the run it ends. */
  bias: 'before' | 'after'
  /** What was clicked, where the click was on no text; it places the caret instead of the text. */
  on?: ClickedNode
}

/** Text highlighted in a block; a null end is the block's own. */
export interface TextSpan {
  from: TextPoint | null
  to: TextPoint | null
}

interface DocJson {
  type?: string
  text?: string
  content?: DocJson[]
}

function textRuns(node: DocJson, runs: string[] = []): string[] {
  if (node.type === 'text' && node.text) runs.push(node.text)
  for (const child of node.content ?? []) textRuns(child, runs)
  return runs
}

/** Where the text that makes `after` of `before` ends; null when their text is the same. */
export function endOfChange(before: string, after: string): TextPoint | null {
  const [was, is] = [before, after].map((content) => textRuns(parse(content) as DocJson).join(''))
  if (was === undefined || is === undefined || was === is) return null
  // Taken off or put back at the end, where the common ending would match letters of the text itself.
  // `after`: past a chip the text left ends in.
  if (was.startsWith(is) || is.startsWith(was)) return { textOffset: is.length, bias: 'after' }
  const shorter = Math.min(was.length, is.length)
  let kept = 0
  while (kept < shorter && was.at(-1 - kept) === is.at(-1 - kept)) kept += 1
  // Text put in the place of other text can share its last letters: "one" for "X three".
  const replaced = !was.startsWith(is.slice(0, shorter - kept))
  const inWord = (text: string) => /[\p{L}\p{N}\p{M}]{2}/u.test(text.slice(-kept - 1).slice(0, 2))
  while (replaced && kept > 0 && (inWord(was) || inWord(is))) kept -= 1
  let textOffset = is.length - kept
  // A sentence taken from between two others can have ended with either full stop: with its own,
  // and the caret is past the one that stays.
  let end = 0
  while (end < shorter && was[end] === is[end]) end += 1
  end += Math.max(0, is.length - was.length)
  while (textOffset < end && /[\p{Po}\p{Pe}\p{Pf}]/u.test(is.charAt(textOffset))) textOffset += 1
  return { textOffset, bias: textOffset === 0 ? 'after' : 'before' }
}

/** The browser's own answer: Chromium and Firefox name it a position, WebKit a range. */
function browserCaretAt(x: number, y: number): { node: Node; offset: number } | null {
  const position = document.caretPositionFromPoint?.(x, y)
  if (position) return { node: position.offsetNode, offset: position.offset }
  // oxlint-disable-next-line typescript/no-deprecated -- the fallback for WebKit builds that lack caretPositionFromPoint
  const range = document.caretRangeFromPoint?.(x, y)
  return range ? { node: range.startContainer, offset: range.startOffset } : null
}

/** The DOM point under `x, y`. */
export function caretAt(x: number, y: number): { node: Node; offset: number } | null {
  const at = browserCaretAt(x, y)
  const chip = document.elementFromPoint(x, y)?.closest(CHIP)
  if (at === null || chip == null) return at
  const range = document.createRange()
  range.selectNode(chip)
  // Over a chip's icon, its `::before`, WebKitGTK answers with the start of the block.
  return range.comparePoint(at.node, at.offset) < 0 ? { node: chip, offset: 0 } : at
}

/**
 * Whitespace that ends a text node and takes no room (a block's trailing space,
 * collapsed by the render) cannot be clicked past, so a click beyond it reads
 * before it; the point moves past it.
 */
function pastCollapsedSpace(at: { node: Node; offset: number }): { node: Node; offset: number } {
  const { node, offset } = at
  if (node.nodeType !== Node.TEXT_NODE) return at
  const length = (node as Text).length
  if (offset >= length || (node as Text).data.slice(offset).trim() !== '') return at
  const rest = document.createRange()
  rest.setStart(node, offset)
  rest.setEnd(node, length)
  return rest.getBoundingClientRect().width === 0 ? { node, offset: length } : at
}

/**
 * The point in `content`'s text at DOM point `at` inside `root`, its static
 * render; `null` when no text of the render matches the document's.
 */
export function textPointAt(
  root: Node,
  content: string,
  at: { node: Node; offset: number },
): TextPoint | null {
  const runs = textRuns(parse(content) as DocJson)
  const runStart: number[] = []
  let total = 0
  for (const run of runs) {
    runStart.push(total)
    total += run.length
  }
  let run = 0
  let inRun = 0
  /**
   * Where `data` sits in the text runs: it continues the current run, which a
   * highlighted code block splits over nodes, or is a whole later one, when
   * the render leaves runs out (a diagram's source). Whitespace alone never
   * opens a run: it is the space between paragraphs or after a link, and
   * taking it for a run's leading space loses the rest of that run.
   */
  const match = (data: string): number | null => {
    if (data === '' || run >= runs.length || (inRun === 0 && data.trim() === '')) return null
    let found = -1
    if ((runs[run] as string).startsWith(data, inRun)) found = run
    else if (inRun === 0) found = runs.indexOf(data, run + 1)
    if (found < 0) return null
    run = found
    const start = (runStart[run] as number) + inRun
    inRun += data.length
    if (inRun === (runs[run] as string).length) {
      run++
      inRun = 0
    }
    return start
  }

  const point = document.createRange()
  point.setStart(at.node, at.offset)
  const towardNext = at.offset > 0
  let previousEnd: number | null = null
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const text = node as Text
    const start = match(text.data)
    if (start === null) continue
    if (text === at.node) {
      return { textOffset: start + at.offset, bias: towardNext ? 'before' : 'after' }
    }
    if (point.comparePoint(text, 0) >= 0) {
      return towardNext || previousEnd === null
        ? { textOffset: start, bias: 'after' }
        : { textOffset: previousEnd, bias: 'before' }
    }
    previousEnd = start + text.length
  }
  if (previousEnd === null) return null
  return towardNext
    ? { textOffset: total, bias: 'after' }
    : { textOffset: previousEnd, bias: 'before' }
}

/** An equation as `KatexMath` renders it. */
const EQUATION = '.katex-display-wrapper, .katex-inline-wrapper, .katex-error-fallback'

/** The cell with no text or the equation `element` is in, in `root`, a static render. */
export function clickedNode(root: Element, element: Element | null): ClickedNode | null {
  if (element === null || !root.contains(element)) return null
  const equation = element.closest(EQUATION)
  if (equation !== null) {
    return { equation: [...root.querySelectorAll(EQUATION)].indexOf(equation) }
  }
  const cell = element.closest<HTMLTableCellElement>('td, th')
  const table = cell?.closest('table')
  if (cell == null || table == null || cell.textContent.trim() !== '') return null
  return {
    table: [...root.querySelectorAll('table')].indexOf(table),
    row: (cell.parentElement as HTMLTableRowElement).rowIndex,
    col: cell.cellIndex,
  }
}

/**
 * `y`, or the middle of the line of `root` nearest to it when `y` is on none. Above and below its
 * lines the browser puts the caret at an end of the block, not under the pointer. A blank line
 * holds a `br` and no text, and a picture is a line too.
 */
export function onLineOfText(root: Node, y: number): number {
  let nearest = y
  let distance = Infinity
  const range = document.createRange()
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (node instanceof Element && !node.matches('br, img')) continue
    range.selectNode(node)
    for (const { top, bottom } of range.getClientRects()) {
      const off = Math.max(top - y, y - bottom)
      if (off <= 0) return y
      if (off >= distance) continue
      distance = off
      nearest = (top + bottom) / 2
    }
  }
  return nearest
}

/** The point in `content`'s text under the click at `x, y` on `root`, its static render. */
export function textPointAtClick(
  root: Element,
  content: string,
  x: number,
  y: number,
): TextPoint | null {
  const pressed = document.elementFromPoint(x, y)
  // A cell's lines are not its neighbours'.
  const line = onLineOfText(pressed?.closest('td, th') ?? root, y)
  return pointUnder(root, content, x, line, clickedNode(root, pressed))
}

/** Which `br` of `root` comes next after `at`, a point in no text: on a blank line, or beside a picture; else -1. */
function breakAfter(root: Element, at: { node: Node; offset: number }): number {
  let next = at.node.childNodes[at.offset] ?? null
  for (let node: Node | null = at.node; next === null && node !== root && node !== null;) {
    next = node.nextSibling
    node = node.parentNode
  }
  return next instanceof HTMLBRElement ? [...root.querySelectorAll('br')].indexOf(next) : -1
}

/** The point at `x, y`, which is `on` where that is a node without text. */
function pointUnder(
  root: Element,
  content: string,
  x: number,
  y: number,
  on: ClickedNode | null,
): TextPoint | null {
  if (on !== null) return { textOffset: 0, bias: 'after', on }
  const at = caretAt(x, y)
  if (at === null || !root.contains(at.node)) return null
  const lineBreak = at.node instanceof Text ? -1 : breakAfter(root, at)
  if (lineBreak >= 0) return { textOffset: 0, bias: 'after', on: { lineBreak } }
  return textPointAt(root, content, pastCollapsedSpace(at))
}

/**
 * The point in `content`'s text at viewport `x` on the first or last line of
 * `root`, its static render, as a click there would read it: where Arrow Down
 * or Arrow Up lands keeping the caret's x. `x` is held inside `root`. On an equation it is
 * the text beside it, as only a click opens one's LaTeX.
 * `null` when the render shows none of the document's text.
 */
export function textPointAtLine(
  root: Element,
  content: string,
  x: number,
  line: 'first' | 'last',
): TextPoint | null {
  const texts: Text[] = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if ((node as Text).data.trim() !== '') texts.push(node as Text)
  }
  const text = line === 'first' ? texts[0] : texts.at(-1)
  if (text === undefined) return null
  const range = document.createRange()
  range.selectNodeContents(text)
  const rects = [...range.getClientRects()]
  const rect = line === 'first' ? rects[0] : rects.at(-1)
  if (rect === undefined) return null
  const box = root.getBoundingClientRect()
  const left = Math.min(Math.max(x, box.left + 1), box.right - 1)
  const y = (rect.top + rect.bottom) / 2
  const on = clickedNode(root, document.elementFromPoint(left, y))
  return pointUnder(root, content, left, y, on !== null && 'equation' in on ? null : on)
}

/** The position of the `index`th node of `doc` that `is` says, or null. */
function nthNode(doc: PMNode, index: number, is: (name: string) => boolean): number | null {
  let left = index
  let found: number | null = null
  doc.descendants((node, pos) => {
    if (found === null && is(node.type.name) && left-- === 0) found = pos
    return found === null
  })
  return found
}

/** The position in `doc` of the equation `point` is a click on, or null. */
export function equationAt(doc: PMNode, { on }: TextPoint): number | null {
  if (on === undefined || !('equation' in on)) return null
  return nthNode(doc, on.equation, (name) => name === 'math_block' || name === 'math_inline')
}

/** Where `on` is in `doc`: before a break or a chip, or in a cell's text; null for an equation. */
function posOfClickedNode(doc: PMNode, on: ClickedNode): number | null {
  if ('lineBreak' in on) return nthNode(doc, on.lineBreak, (name) => name === 'hardBreak')
  if ('chip' in on) {
    return nthNode(doc, on.chip, (name) => ['block_link', 'block_ref', 'tag_ref'].includes(name))
  }
  if (!('table' in on)) return null
  const start = nthNode(doc, on.table, (name) => name === 'table')
  const table = start === null ? null : doc.nodeAt(start)
  const row = table?.maybeChild(on.row)
  if (start === null || table == null || row == null || row.childCount <= on.col) return null
  let pos = start + 1
  for (let i = 0; i < on.row; i += 1) pos += table.child(i).nodeSize
  pos += 1
  for (let i = 0; i < on.col; i += 1) pos += row.child(i).nodeSize
  // Past the opening of the cell and of its paragraph.
  return pos + 2
}

/**
 * The position of `point` in `doc`; past the end of its text, the end of its
 * last textblock, after any chip there. `null` when `doc` has no textblock.
 */
export function posAtTextPoint(doc: PMNode, point: TextPoint): number | null {
  const { textOffset, bias, on } = point
  const onNode = on === undefined ? null : posOfClickedNode(doc, on)
  if (onNode !== null) return onNode
  let start = 0
  let found: number | null = null
  let lastEnd: number | null = null
  doc.descendants((node, pos) => {
    if (found !== null) return false
    if (node.isTextblock) lastEnd = pos + node.nodeSize - 1
    if (!node.isText) return true
    const end = start + node.nodeSize
    const inside =
      bias === 'after'
        ? textOffset >= start && textOffset < end
        : textOffset > start && textOffset <= end
    if (inside) found = pos + textOffset - start
    start = end
    return false
  })
  return found ?? lastEnd
}

/** A page link, a block reference or a tag, as the static render and the editor draw it. */
export const CHIP = '.block-link-chip, .block-ref-chip, .tag-ref-chip'

/** What the page's highlight covers of `content`, whose static render is `root`; null where it covers none. */
export function highlightIn(root: Element, content: string): TextSpan | null {
  const selection = getSelection()
  if (selection === null || selection.isCollapsed) return null
  const range = selection.getRangeAt(0)
  if (!range.intersectsNode(root)) return null
  const at = (node: Node, offset: number): TextPoint | null => {
    if (!root.contains(node)) return null
    const chip = (node instanceof Element ? node : node.parentElement)?.closest(CHIP)
    if (chip == null) return textPointAt(root, content, { node, offset })
    const place = [...root.querySelectorAll(CHIP)].indexOf(chip)
    return { textOffset: 0, bias: 'after', on: { chip: place } }
  }
  return {
    from: at(range.startContainer, range.startOffset),
    to: at(range.endContainer, range.endOffset),
  }
}

/** The positions of `span` in `doc`; a chip it starts or ends in is in it whole. */
export function posOfSpan(doc: PMNode, { from, to }: TextSpan): { from: number; to: number } {
  let start: number | null = null
  doc.descendants((node, pos) => {
    if (node.isTextblock) start ??= pos + 1
    return start === null
  })
  const end = posAtTextPoint(doc, to ?? { textOffset: Infinity, bias: 'after' })
  const lastChip = to?.on !== undefined && 'chip' in to.on ? 1 : 0
  return {
    from: (from === null ? start : posAtTextPoint(doc, from)) ?? 0,
    to: end === null ? doc.content.size : end + lastChip,
  }
}
