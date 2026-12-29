/**
 * Where in-page find starts and where it leaves you: from the caret or the top
 * of what is on the screen, to the match, selected in the editor that holds it.
 */

import type { Editor } from '@tiptap/core'

import type { TextPoint, TextSpan } from '@/editor/click-caret'
import { parse } from '@/editor/markdown-serializer'
import {
  blockPointAt,
  type BlockFindMatch,
  type BlockPoint,
  findTextPieces,
  type MarkdownNode,
} from '@/lib/in-page-find/block-text'
import { collectTextNodes, type FindMatch } from '@/lib/in-page-find/matcher'
import { replaceableRanges } from '@/lib/in-page-find/replace'
import { documentRange, pageModeEditorIn } from '@/lib/in-page-find/replace-in-editor'
import { scrollParentY } from '@/lib/scroll-parent'

/** The place a new query looks on from. */
export interface FindStart {
  /** In a page of block trees. */
  block: BlockPoint | null
  /** In a page find walks as DOM text. */
  point: Range | null
  /** The scroll place before a match moved it, to go back to when the words are gone. */
  scrollTop: number | null
}

/** What `rect` has to reach into to be on the screen. */
function visibleBox(container: HTMLElement): { top: number; bottom: number } {
  return scrollParentY(container)?.getBoundingClientRect() ?? { top: 0, bottom: innerHeight }
}

/** The caret, or the start of the selection, when it is in `container` and on the screen. */
function visibleCaret(container: HTMLElement): Range | null {
  const selection = getSelection()
  if (selection === null || selection.rangeCount === 0) return null
  const caret = selection.getRangeAt(0).cloneRange()
  const { startContainer: node } = caret
  if (!container.contains(node)) return null
  caret.collapse(true)
  let rect = caret.getBoundingClientRect()
  // A caret in an empty line has no box of its own.
  if (rect.height === 0) {
    rect = (node instanceof Element ? node : node.parentElement)?.getBoundingClientRect() ?? rect
  }
  const { top, bottom } = visibleBox(container)
  return rect.bottom > top && rect.top < bottom ? caret : null
}

/** Where find starts in `container`: the caret when it is on the screen, else the top of what is. */
export function findStart(container: HTMLElement, hasBlocks: boolean): FindStart {
  const caret = visibleCaret(container)
  const start: FindStart = { block: null, point: caret, scrollTop: null }
  const { top } = visibleBox(container)
  if (hasBlocks) {
    start.block = caret && blockPointAt(caret)
    if (start.block !== null) return start
    const row = [...container.querySelectorAll('li[data-block-id]')].find(
      (el) => el.getBoundingClientRect().bottom > top,
    )
    const blockId = row?.getAttribute('data-block-id')
    if (blockId != null) start.block = { blockId, offset: 0 }
    return start
  }
  if (caret !== null) return start
  const range = document.createRange()
  for (const text of collectTextNodes(container)) {
    range.selectNodeContents(text)
    if (range.getBoundingClientRect().bottom <= top) continue
    range.collapse(true)
    start.point = range
    break
  }
  return start
}

/**
 * A match takes the page away from where it is; it goes back there once the
 * words are found nowhere or are deleted again.
 */
export function keepScroll(container: HTMLElement, start: FindStart, found: boolean): void {
  const scroller = scrollParentY(container)
  if (scroller === null) return
  if (found) {
    start.scrollTop ??= scroller.scrollTop
  } else if (start.scrollTop !== null) {
    scroller.scrollTop = start.scrollTop
    start.scrollTop = null
  }
}

/** The start a step to a match makes. */
export function startAtMatch(match: BlockFindMatch | FindMatch): FindStart {
  if ('blockId' in match) {
    const block = { blockId: match.blockId, offset: match.start }
    return { block, point: null, scrollTop: null }
  }
  const point = document.createRange()
  point.setStart(match.node, match.start)
  return { block: null, point, scrollTop: null }
}

/** The index of the first of `matches` (in document order) at or after `point`; -1 when none is. */
export function domIndexFrom(matches: readonly FindMatch[], point: Range | null): number {
  // The page can be another one than the point was taken in.
  if (!point?.startContainer.isConnected) return matches.length > 0 ? 0 : -1
  return matches.findIndex(({ node, start }) => point.comparePoint(node, start) >= 0)
}

/**
 * A match over `content`'s find text (`blockFindText`) as text of its document,
 * for the editor to select; the point after it when a chip is in it, which a key
 * typed on a selection would replace whole.
 */
export function blockMatchSpan(
  content: string,
  match: { start: number; end: number },
  resolveTitle: (id: string) => string,
): TextSpan {
  const { pieces } = findTextPieces(parse(content) as MarkdownNode, resolveTitle)
  const textBefore = (at: number): number =>
    pieces.reduce(
      (n, { start, end, node }) =>
        node?.text === undefined ? n : n + Math.max(0, Math.min(at, end) - start),
      0,
    )
  const isText = replaceableRanges(content, [match], resolveTitle).skipped === 0
  const to: TextPoint = { textOffset: textBefore(match.end), bias: isText ? 'before' : 'after' }
  return { from: isText ? { textOffset: textBefore(match.start), bias: 'after' } : to, to }
}

function selectInEditor(editor: Editor, match: FindMatch): void {
  const range =
    documentRange(editor, match) ?? editor.view.posAtDOM(match.endNode ?? match.node, match.end, 1)
  editor.commands.setTextSelection(range)
  // Not the `focus` command, which scrolls: the match is on the screen.
  editor.view.focus()
}

/** Select `match` in the page-mode editor or the title that holds it; false when it is in neither. */
export function selectDomMatch(container: Element, match: FindMatch): boolean {
  const { node, start, end } = match
  const editor = pageModeEditorIn(container)
  if (editor?.view.dom.contains(node)) {
    selectInEditor(editor, match)
    return true
  }
  const field = node.parentElement?.closest<HTMLElement>('[contenteditable="true"]')
  if (!field || !container.contains(field)) return false
  field.focus({ preventScroll: true })
  getSelection()?.setBaseAndExtent(node, start, match.endNode ?? node, end)
  return true
}
