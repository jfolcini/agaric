/**
 * Page mode's keys. Enter in a block's own paragraph or heading splits
 * the block, or at the end of one whose sub-lines show opens the first of
 * those; past the end of a quote or a code block it leaves for a block of its
 * own. Backspace at a block's start joins it to the block before, and
 * Delete at its end joins the next one's, both past the blocks a collapsed
 * block hides, which they leave alone; the first Backspace at the start of code or a
 * quote makes it plain text where it is. At a divider, an equation or an image
 * they select it, and at a table they go into it (`edgeOf`). A selected divider
 * or image is not typed over: Enter, or a letter, starts a line under it
 * (`underSelected`). Down at a table, divider, equation or code block that ends
 * the page writes on under it. Tab and Shift+Tab move a block and the
 * blocks under it a level in or out, by block mode's own rules
 * (`block-tree-ops.ts`); with *Tab indents blocks* off, Tab is left to move
 * focus and the indent and dedent shortcuts do it, as in block mode. Arrows
 * cross blocks on their own: the page is one editable surface. Escape leaves
 * the text for the box around it (`SURFACE`), focused and ringed, as block
 * mode leaves its block's row; Tab from there goes back to the caret. Inside a
 * list, a table or a code block the keys keep their meaning there, and an open
 * picker keeps its own keys. A key pressed on a chip or a control in the
 * document is that control's, as the keys act at the caret, which is
 * elsewhere; Escape on a chip still leaves the text. Alt+Enter at a page link
 * or block ref follows it, as block mode's does. Block mode's heading chords
 * make each block the selection touches that heading (`headingBlocks`), and its list chords
 * turn them into list items as the toolbar's Turn into does.
 */

import { Extension } from '@tiptap/core'
import {
  chainCommands,
  joinBackward as baseJoinBackward,
  joinTextblockBackward,
  joinTextblockForward,
  lift,
  setBlockType,
} from '@tiptap/pm/commands'
import { Fragment, type Node as PMNode, type NodeType, type ResolvedPos } from '@tiptap/pm/model'
import {
  type Command,
  EditorState,
  NodeSelection,
  Plugin,
  PluginKey,
  Selection,
  TextSelection,
  type Transaction,
} from '@tiptap/pm/state'
import { cellAround, CellSelection, TableMap } from '@tiptap/pm/tables'
import type { EditorView } from '@tiptap/pm/view'

import { atTagPickerPluginKey, hashTagPickerPluginKey } from '@/editor/extensions/at-tag-picker'
import { blockLinkPickerPluginKey } from '@/editor/extensions/block-link-picker'
import { blockRefPickerPluginKey } from '@/editor/extensions/block-ref-picker'
import { emojiPickerPluginKey } from '@/editor/extensions/emoji-picker'
import {
  propertyChoicePluginKey,
  propertyPickerPluginKey,
} from '@/editor/extensions/property-picker'
import { queryPickerPluginKey } from '@/editor/extensions/query-picker'
import { openSlashPicker, slashCommandPluginKey } from '@/editor/extensions/slash-command'
import { fenceToCode } from '@/editor/fence-to-code'
import { parse, serialize } from '@/editor/markdown-serializer'
import {
  carriedEnd,
  foldAt,
  hiddenBlocks,
  isCollapsed,
  pageCollapseKey,
  unfoldLanded,
  withSections,
} from '@/editor/page-mode/page-collapse'
import {
  blockDocJson,
  depthOf,
  firstTokenPos,
  insideListOrTable,
  restoreSelection,
  selectionEnds,
  startOf,
  subtreeEnd,
} from '@/editor/page-mode/page-document'
import { readDomSelection } from '@/editor/read-dom-selection'
import { linkAtCaret } from '@/editor/revealed-markers'
import { onWrittenMathBlock, selectedMath } from '@/editor/selected-math'
import { deleteSelected, tableAround, tableCaret } from '@/editor/table-edit'
import { blockIdOf } from '@/editor/token-ids'
import { pickerHasChoice } from '@/editor/use-block-keyboard'
import { announce } from '@/lib/announcer'
import {
  computeDedentedBlocks,
  computeIndentedBlocks,
  findPrevSiblingAt,
  indentTooDeep,
} from '@/lib/block-tree-ops'
import { type BlockTypeToken, convertBlockContent } from '@/lib/block-type-convert'
import { isTabIndentEnabled } from '@/lib/editor-preferences'
import { t } from '@/lib/i18n'
import { matchesShortcutBinding, turnIntoChord } from '@/lib/keyboard-config'
import { notify } from '@/lib/notify'
import { focusTitleAbove } from '@/lib/page-title-focus'
import { isMac } from '@/lib/platform'
import { computeSelectionRoots, type TreeItem } from '@/lib/tree-utils'
import { dispatchBlockCommand } from '@/stores/block-command-bus'

const pickerKeys = [
  atTagPickerPluginKey,
  hashTagPickerPluginKey,
  blockLinkPickerPluginKey,
  blockRefPickerPluginKey,
  slashCommandPluginKey,
  propertyPickerPluginKey,
  propertyChoicePluginKey,
  queryPickerPluginKey,
  emojiPickerPluginKey,
]

/** Whether a picker is open in `state`: its Escape is its own, and Enter and Tab too while it `pickerHasChoice`. */
export function pickerOpen(state: EditorState): boolean {
  return pickerKeys.some(
    (key) => (key.getState(state) as { active?: boolean } | undefined)?.active === true,
  )
}

/** Whether `$pos` sits in one of its block's own textblocks, not one inside a list or table. */
export function inOwnTextblock($pos: ResolvedPos): boolean {
  return $pos.depth === 2 && $pos.parent.isTextblock
}

/** Whether the caret is in an empty block under another one: Enter moves it out a level. */
function inEmptyNestedBlock({ selection: { $from, empty } }: EditorState): boolean {
  if (!empty || !inOwnTextblock($from)) return false
  const block = $from.node(1)
  return depthOf(block) > 0 && serialize(blockDocJson(block)).trim() === ''
}

/** The depth of a new line right under the block at `index` of `doc`: that of its sub-lines where they show. */
function depthUnder(state: EditorState, doc: PMNode, index: number): number {
  const block = doc.child(index)
  const shows =
    subtreeEnd(doc, index) > index + 1 && !isCollapsed(state, blockIdOf(block) as string)
  return depthOf(block) + (shows ? 1 : 0)
}

/** Open an empty line right under the block at `index` of `tr`'s document, with the caret in it. */
function openLineUnder(state: EditorState, tr: Transaction, index: number): Transaction {
  const { pageBlock, paragraph } = state.schema.nodes as Record<string, NodeType>
  const attrs = { blockId: null, depth: depthUnder(state, tr.doc, index) }
  const at = startOf(tr.doc, index + 1)
  tr.insert(at, (pageBlock as NodeType).create(attrs, (paragraph as NodeType).create()))
  return tr.setSelection(TextSelection.create(tr.doc, at + 2)).scrollIntoView()
}

/**
 * An empty line under the divider, the image or the display equation just written that `state` has
 * selected; null for any other selection.
 */
function underSelected(state: EditorState): Transaction | null {
  const { selection } = state
  const name = 'node' in selection ? (selection.node as PMNode).type.name : null
  const takesLine = name === 'horizontalRule' || name === 'image' || onWrittenMathBlock(state)
  if (!takesLine) return null
  return openLineUnder(state, state.tr, selection.$from.index(0))
}

/**
 * What Enter takes away to leave a quote or a code block at its end: the quote's empty last
 * paragraph, or the two blank lines its code ends with. Null where the caret stays in it.
 */
function leftBehind({ selection }: EditorState): { from: number; to: number } | null {
  const { $from, empty } = selection
  const { parent } = $from
  if (!empty || $from.index(1) !== $from.node(1).childCount - 1) return null
  if ($from.depth === 2) {
    // Only code holds line breaks as text.
    const atEnd = $from.parentOffset === parent.content.size
    // The last of them may hold the indent of the line above.
    const blank = /\n\n[ \t]*$/.exec(parent.textContent)
    if (!atEnd || blank === null) return null
    return { from: $from.pos - blank[0].length, to: $from.pos }
  }
  // Of what holds paragraphs, only a quote holds them as its own.
  if ($from.depth !== 3 || parent.content.size > 0) return null
  const quote = $from.node(2)
  if (quote.childCount === 1 || $from.index(2) !== quote.childCount - 1) return null
  return { from: $from.before(), to: $from.after() }
}

/**
 * Enter: split the block at the cursor; past a heading's end the new block is a paragraph, and at
 * the end of a block whose sub-lines show it is the first of them, so they keep their parent. At a
 * heading's start the empty block left above is a paragraph. A typed fence becomes code. In a quote or a code block, only where Enter leaves it; a selected
 * equation has an Enter of its own (`MathKeys`), but for one just written (`underSelected`).
 */
export const splitPageBlock: Command = (state, dispatch, view) => {
  const under = underSelected(state)
  if (under !== null) {
    dispatch?.(under)
    return true
  }
  if (selectedMath(state) !== null) return false
  if (inOwnTextblock(state.selection.$from) && fenceToCode(state, dispatch)) return true
  const left = leftBehind(state)
  if (left !== null) {
    const tr = state.tr.delete(left.from, left.to)
    dispatch?.(openLineUnder(state, tr, state.selection.$from.index(0)))
    return true
  }
  const tr = state.tr.deleteSelection()
  const { $from } = tr.selection
  if (!inOwnTextblock($from) || $from.parent.type.spec.code === true) return false
  const atEnd = $from.parentOffset === $from.parent.content.size
  const block = $from.node(1)
  const atBlockEnd = atEnd && $from.index(1) === block.childCount - 1
  const depth = atBlockEnd ? depthUnder(state, tr.doc, $from.index(0)) : depthOf(block)
  const paragraph = state.schema.nodes['paragraph'] as NodeType
  const typesAfter = [
    { type: block.type, attrs: { blockId: null, depth } },
    atEnd ? { type: paragraph } : null,
  ]
  tr.split($from.pos, 2, typesAfter)
  if (!atEnd && $from.pos === firstTokenPos(block, $from.before(1))) {
    tr.setNodeMarkup($from.before(), paragraph)
    // The caret's place in the DOM is the same after, so ProseMirror would not
    // set it again, and Chromium types in the line above when that is the page's first.
    if (dispatch) view?.dom.ownerDocument.getSelection()?.removeAllRanges()
  }
  dispatch?.(tr.scrollIntoView())
  return true
}

/** The page's blocks as the flat tree block mode's tree operations read (`block-tree-ops.ts`). */
export function treeRows(doc: PMNode): TreeItem[] {
  const rows: TreeItem[] = []
  const atDepth: string[] = []
  doc.forEach((node) => {
    const id = blockIdOf(node) as string
    const depth = depthOf(node)
    rows.push({ id, depth, parent_id: atDepth[depth - 1] ?? null })
    atDepth[depth] = id
  })
  return rows
}

/** The blocks the selection spans, none under another of them: the ones Tab and Shift+Tab move. */
export function selectedRoots(state: EditorState, rows: readonly TreeItem[]): string[] {
  const { doc, selection } = state
  const first = doc.resolve(selection.from).index(0)
  const last = doc.resolve(selection.to).index(0)
  return computeSelectionRoots(
    rows,
    rows.slice(first, last + 1).map((row) => row.id),
  )
}

/**
 * Make `tr`'s document hold `rows`, block mode's tree after one block's move:
 * the run of blocks that moved goes to its new place, and each block whose
 * depth changed gets its new depth as an attribute. Never more than that, so
 * an undo rebased past a change made elsewhere does not bring back copies.
 */
export function applyRows(tr: Transaction, rows: readonly TreeItem[]): void {
  const idAt = (index: number) => blockIdOf(tr.doc.child(index))
  // One run moved later: it starts where the orders first differ.
  const i = rows.findIndex((row, index) => row.id !== idAt(index))
  if (i !== -1) {
    const at = rows.findIndex((row) => row.id === idAt(i))
    let length = 0
    while (idAt(i + length) === rows[at + length]?.id) length += 1
    const from = startOf(tr.doc, i)
    const nodes: PMNode[] = []
    for (let k = i; k < i + length; k += 1) nodes.push(tr.doc.child(k))
    tr.delete(from, startOf(tr.doc, i + length))
    tr.insert(startOf(tr.doc, at), nodes)
  }
  let offset = 0
  rows.forEach((row, index) => {
    const node = tr.doc.child(index)
    if (depthOf(node) !== row.depth) tr.setNodeAttribute(offset, 'depth', row.depth)
    offset += node.nodeSize
  })
}

/**
 * Each of the blocks `pick` names, with the blocks under it, moves in under the
 * sibling before it, as block mode's `indent` does: nothing past the backend's
 * deepest level, and a block with no sibling before it stays. A collapsed
 * heading takes the siblings it hides along (`withSections`).
 */
export const indentIds =
  (pick: (state: EditorState) => string[]): Command =>
  (state, dispatch) => {
    const tr = state.tr
    const ends = selectionEnds(state.doc, state.selection)
    let moved = false
    for (const id of withSections(state, pick(state))) {
      const rows = treeRows(tr.doc)
      const prevSibling = findPrevSiblingAt(
        rows,
        rows.findIndex((row) => row.id === id),
      )
      if (prevSibling === null) continue
      if (indentTooDeep(rows, id, prevSibling)) {
        if (dispatch) notify.error(t('error.maxNestingReached'), { id: 'max-nesting-reached' })
        break
      }
      applyRows(tr, computeIndentedBlocks(rows, id, prevSibling))
      moved = true
    }
    if (dispatch) {
      announce(t(moved ? 'announce.blockIndented' : 'announce.moveFailed'))
      if (moved) dispatch(unfoldLanded(state, restoreSelection(tr, ends).scrollIntoView()))
    }
    return true
  }

/** Tab: the selected blocks (`indentIds`). */
export const indentBlocks = indentIds((state) => selectedRoots(state, treeRows(state.doc)))

/**
 * Each of the blocks `pick` names, with the blocks under it, moves out to just
 * after its parent's blocks, as block mode's `dedent` does: the blocks
 * that followed it under the parent stay there, but for the siblings a
 * collapsed heading hides, which go with it (`withSections`). Last first, so a run of
 * siblings keeps its order.
 */
export const outdentIds =
  (pick: (state: EditorState) => string[]): Command =>
  (state, dispatch) => {
    const tr = state.tr
    const ends = selectionEnds(state.doc, state.selection)
    let moved = false
    for (const id of withSections(state, pick(state)).toReversed()) {
      const rows = treeRows(tr.doc)
      // `withSections` keeps only the document's own ids, so the row is there.
      const parentId = (rows.find((row) => row.id === id) as TreeItem).parent_id
      if (parentId === null) continue
      // `applyRows` reads the rows' order and depths, never their parents.
      applyRows(tr, computeDedentedBlocks(rows, id, parentId, null))
      moved = true
    }
    if (dispatch) {
      announce(t(moved ? 'announce.blockDedented' : 'announce.moveFailed'))
      if (moved) dispatch(unfoldLanded(state, restoreSelection(tr, ends).scrollIntoView()))
    }
    return true
  }

/** Shift+Tab: the selected blocks (`outdentIds`). */
export const outdentBlocks = outdentIds((state) => selectedRoots(state, treeRows(state.doc)))

/** The index of the block shown above the block at `index`, past the blocks a collapsed block hides. */
function shownAbove(state: EditorState, index: number): number {
  const hidden = hiddenBlocks(state)
  let above = index - 1
  while (hidden.has(blockIdOf(state.doc.child(above)) as string)) above -= 1
  return above
}

/**
 * What stands at the start (`side` 1) or the end (-1) of the block at `index`, where text can not
 * join it: a divider, an equation or an image, selected, or a table, the caret in its nearest
 * cell. Null for text.
 */
function edgeOf(doc: PMNode, index: number, side: 1 | -1): Selection | null {
  const edge = startOf(doc, side === 1 ? index : index + 1)
  const found = Selection.findFrom(doc.resolve(edge), side)
  if (found === null || 'node' in found) return found
  const { $head } = found
  const next = side === 1 ? $head.nodeAfter : $head.nodeBefore
  if (next?.type.name === 'image') {
    return NodeSelection.create(doc, side === 1 ? $head.pos : $head.pos - next.nodeSize)
  }
  return $head.node(2).type.spec['tableRole'] === undefined ? null : found
}

/** Backspace or Delete at a neighbour text can not join (`edgeOf`): go to it, taking an empty line along unless it `keeps`. */
function toEdge(
  state: EditorState,
  edge: Selection,
  dispatch: ((tr: Transaction) => void) | undefined,
  keeps = false,
): true {
  const tr = state.tr.setSelection(edge)
  const { $from } = state.selection
  const index = $from.index(0)
  if (!keeps && isEmptyLine($from.node(1)) && subtreeEnd(state.doc, index) === index + 1) {
    tr.delete($from.before(1), $from.after(1))
  }
  dispatch?.(tr.scrollIntoView())
  return true
}

const pageKeysKey = new PluginKey()

/**
 * Whether deleting `block` would lose more than its text: what `PageKeysOptions.carries` counts, or
 * a link to it on this page.
 */
function carriesMore(state: EditorState, block: PMNode, withKind = false): boolean {
  const id = blockIdOf(block) as string
  const carries = pageKeysKey.get(state)?.spec['carries'] as PageKeysOptions['carries']
  if (carries?.(id, withKind) === true) return true
  let linked = false
  state.doc.descendants((node) => {
    linked ||= node.attrs['id'] === id || node.text?.includes(id) === true
    return !linked
  })
  return linked
}

/** What a block with no text can hold. */
const TEXTLESS = new Set(['paragraph', 'heading', 'codeBlock', 'blockquote', 'hardBreak'])

/**
 * Whether `block` shows no text: a heading or a quote begun and left is as empty as a blank line. A
 * callout shows its title, so it is one only `withCallouts`, and code shows the room made in it.
 */
function isEmptyLine(block: PMNode, withCallouts = false): boolean {
  let empty = true
  block.descendants((node) => {
    empty &&= node.isText
      ? node.textContent.trim() === ''
      : TEXTLESS.has(node.type.name) &&
        (withCallouts || !node.attrs['calloutType']) &&
        (node.type.spec.code !== true || node.content.size === 0)
    return empty
  })
  return empty
}

const isFramed = (line: PMNode): boolean =>
  ['heading', 'blockquote'].includes(line.child(0).type.name)

/**
 * Whether `line` over `block` is empty and `joinEmptyLine` is to join the two: not where neither
 * carries anything, and the text is just to be the line's heading or quote.
 */
function joinsEmpty(state: EditorState, line: PMNode, block: PMNode): boolean {
  if (!isFramed(line)) return isEmptyLine(line)
  if (isEmptyLine(line) && carriesMore(state, block, true)) return true
  return isEmptyLine(line, true) && carriesMore(state, line, true)
}

/** `block`'s content as the text of the empty `line`, in its heading or quote if it has one. */
function contentIn(line: PMNode, block: PMNode): Fragment {
  const [frame, text] = [line.child(0), block.child(0)]
  if (!isFramed(line) || text.type.name !== 'paragraph') return block.content
  const inner = frame.isTextblock ? text.content : Fragment.from(text)
  return block.content.replaceChild(0, frame.copy(inner))
}

/**
 * Join the block at `index` to the empty line at `above`, so that neither loses what it carries.
 * The line goes where it carries nothing, and the block stays whole; its text goes into the line
 * where only that carries something, or is a task or list item; where both do, only the caret goes there.
 */
function joinEmptyLine(state: EditorState, above: number, index: number): Transaction {
  const { doc, tr } = state
  const line = doc.child(above)
  const block = doc.child(index)
  const lineStart = startOf(doc, above)
  // A folded line has blocks between the two, which going it would let out.
  const keeps = above !== index - 1 || carriesMore(state, line) || !isEmptyLine(line)
  if (keeps && carriesMore(state, block)) {
    return tr.setSelection(Selection.near(doc.resolve(lineStart + 2)))
  }
  const goes = !keeps && (carriesMore(state, block, true) || !carriesMore(state, line, true))
  // One under the line comes to its level, and any that joins it; the block's sub-lines follow.
  const shift = depthOf(line) - depthOf(block)
  if (goes ? shift < 0 : shift !== 0) {
    for (let i = index; i < subtreeEnd(doc, index); i += 1) {
      tr.setNodeAttribute(startOf(doc, i), 'depth', depthOf(doc.child(i)) + shift)
    }
  }
  if (goes) return tr.delete(lineStart, lineStart + line.nodeSize)
  tr.delete(startOf(doc, index), startOf(doc, index + 1))
  tr.replaceWith(lineStart + 1, lineStart + 1 + line.content.size, contentIn(line, block))
  return tr.setSelection(
    TextSelection.create(tr.doc, firstTokenPos(tr.doc.child(above), lineStart)),
  )
}

/** `dispatch` of a join that also opens `line`'s fold where the block at `index`, joined to it, brings blocks. */
function unfolding(
  state: EditorState,
  line: PMNode,
  index: number,
  dispatch: ((tr: Transaction) => void) | undefined,
): typeof dispatch {
  if (dispatch === undefined || foldAt(state, index) === null) return dispatch
  return (tr) => dispatch(tr.docChanged ? tr.setMeta(pageCollapseKey, [blockIdOf(line)]) : tr)
}

/**
 * Backspace at the start of a block: join it to the block before, its own
 * paragraph's or heading's text to the text there, and a list or quote it
 * opens with whole, as ProseMirror's join does. After the blocks a collapsed
 * block hides, it joins that block, as block mode's merge does, and they stay
 * under it, unchanged; one that brings blocks or a section of its own unfolds
 * it, so they stay in view. The block crosses them as a copy, since ProseMirror
 * has no move step, so an undo after a peer's edit to its text loses that edit;
 * moving the hidden blocks instead would put the loss on them.
 */
export const joinBackward: Command = (state, dispatch, view) => {
  const { $from, empty } = state.selection
  const index = $from.index(0)
  if (!empty || index === 0 || $from.pos !== firstTokenPos($from.node(1), $from.before(1))) {
    return false
  }
  const above = shownAbove(state, index)
  const edge = edgeOf(state.doc, above, -1)
  if (edge !== null) return toEdge(state, edge, dispatch)
  const line = state.doc.child(above)
  const send = unfolding(state, line, index, dispatch)
  if (joinsEmpty(state, line, $from.node(1))) {
    send?.(joinEmptyLine(state, above, index).scrollIntoView())
    return true
  }
  const join = inOwnTextblock($from) ? joinTextblockBackward : baseJoinBackward
  if (above === index - 1) return join(state, send, view)
  // ProseMirror joins a block to the one just before it: the block goes there first.
  const tr = state.tr
  const block = $from.node(1)
  tr.delete(startOf(tr.doc, index), startOf(tr.doc, index + 1))
  const at = startOf(tr.doc, above + 1)
  tr.insert(at, block)
  const moved = EditorState.create({
    doc: tr.doc,
    selection: TextSelection.create(tr.doc, firstTokenPos(block, at)),
  })
  return join(
    moved,
    send &&
      ((joined) => {
        for (const step of joined.steps) tr.step(step)
        tr.setSelection(TextSelection.create(tr.doc, joined.selection.from))
        send(tr.scrollIntoView())
      }),
  )
}

/** Backspace at the start of a block that opens with code or a quote: plain text in its place, as at a heading's. */
const leaveCodeOrQuote: Command = (state, dispatch, view) => {
  const { $from, empty } = state.selection
  if (!empty || $from.pos !== firstTokenPos($from.node(1), $from.before(1))) return false
  if ($from.parent.type.spec.code === true) {
    return setBlockType(state.schema.nodes['paragraph'] as NodeType)(state, dispatch)
  }
  return $from.node(2).type.name === 'blockquote' && lift(state, dispatch, view)
}

const deleteBack = chainCommands(leaveCodeOrQuote, joinBackward)

/** The index of the block Delete at the caret would join to the caret's; null where it joins none. */
function joinedByDelete(state: EditorState): number | null {
  const { $from, empty } = state.selection
  if (!empty || tableCaret(state) !== null) return null
  // Only the ends of what holds the caret's text stand between it and the block's end.
  if ($from.pos + $from.depth - 1 !== $from.end(1)) return null
  const index = $from.index(0)
  const hides = isCollapsed(state, blockIdOf($from.node(1)) as string)
  return hides ? carriedEnd(state, index) : index + 1
}

/**
 * The block Delete at the end of the caret's text would join to it, whose
 * checkbox the first Delete takes off. None from an empty block that goes and
 * leaves the block below whole (`joinEmptyLine`), nor where it goes to what text can not join.
 */
export function blockDeleteJoins(state: EditorState): string | null {
  const next = joinedByDelete(state)
  if (next === null || next >= state.doc.childCount) return null
  const block = state.selection.$from.node(1)
  const below = state.doc.child(next)
  const keeps = next > state.selection.$from.index(0) + 1 || carriesMore(state, block)
  const joins = !joinsEmpty(state, block, below) || (keeps && !carriesMore(state, below))
  if (!joins || edgeOf(state.doc, next, 1)) return null
  return blockIdOf(below)
}

/** Whether Backspace at the start of the caret's block goes to a neighbour text can not join (`edgeOf`). */
export function isUnderEdge(state: EditorState): boolean {
  const index = state.selection.$from.index(0)
  return index > 0 && edgeOf(state.doc, shownAbove(state, index), -1) !== null
}

/**
 * Delete at the end of a block's last textblock: join the next block's text to
 * it; a collapsed block's, the next block shown, not the first it hides, as
 * Backspace at that block's start does.
 */
const joinForward: Command = (state, dispatch, view) => {
  const next = joinedByDelete(state)
  if (next === null) return false
  const edge = edgeOf(state.doc, next, 1)
  const block = state.selection.$from.node(1)
  if (edge !== null) return toEdge(state, edge, dispatch, carriesMore(state, block))
  if (next === state.selection.$from.index(0) + 1 && !isEmptyLine(block, true))
    return joinTextblockForward(state, unfolding(state, block, next, dispatch), view)
  if (next < state.doc.childCount) {
    const at = startOf(state.doc, next)
    const selection = TextSelection.create(state.doc, firstTokenPos(state.doc.child(next), at))
    joinBackward(state.apply(state.tr.setSelection(selection)), dispatch, view)
  }
  return true
}

/** How much inline content `block` holds before `offset` in it. */
function textBefore(block: PMNode, offset: number): number {
  let size = 0
  block.descendants((node, pos) => {
    if (node.isTextblock) size += Math.max(0, Math.min(offset - pos - 1, node.content.size))
    return !node.isTextblock
  })
  return size
}

/** The offset in `block` with `size` of its inline content before it, `textBefore`'s inverse. */
function posAtText(block: PMNode, size: number): number {
  let left = size
  let found = -1
  block.descendants((node, pos) => {
    if (found < 0 && node.isTextblock) {
      if (left <= node.content.size) found = pos + 1 + left
      else left -= node.content.size
    }
    return !node.isTextblock
  })
  return found
}

/** Put the caret in an empty line that ends the page: a new one unless the last already is. */
export const writeAtEnd: Command = (state, dispatch) => {
  const { tr } = state
  const { pageBlock, paragraph } = state.schema.nodes as Record<string, NodeType>
  const blank = (pageBlock as NodeType).create(null, (paragraph as NodeType).create())
  const last = tr.doc.child(tr.doc.childCount - 1)
  if (!last.content.eq(blank.content)) tr.insert(tr.doc.content.size, blank)
  dispatch?.(tr.setSelection(Selection.atEnd(tr.doc)).scrollIntoView())
  return true
}

/** What a page can end in that no key leaves downwards. */
const CLOSED_ENDS = new Set(['table', 'horizontalRule', 'math_block', 'codeBlock'])

/** Whether the last block shown ends in one of `CLOSED_ENDS`. */
export function endsClosed(state: EditorState): boolean {
  const last = state.doc.child(shownAbove(state, state.doc.childCount))
  return CLOSED_ENDS.has((last.lastChild as PMNode).type.name)
}

/** Down at the end of a page that ends in a table, divider, equation or code block: write on under it. */
const leavePageEnd: Command = (state, dispatch, view) => {
  const { selection } = state
  const { $from } = selection
  if (!endsClosed(state) || $from.depth < 1) return false
  if ($from.index(0) !== shownAbove(state, state.doc.childCount)) return false
  if ($from.index(1) !== $from.node(1).childCount - 1) return false
  const cell = tableCaret(state)
  if (cell !== null && cell.row < cell.rows - 1) return false
  const onBlock = 'node' in selection && (selection.node as PMNode).isBlock
  if (!onBlock && !(selection.empty && view?.endOfTextblock('down') === true)) return false
  return writeAtEnd(state, dispatch)
}

/**
 * A heading chord: each block the selection touches whose text opens with a
 * paragraph or a heading opens with a heading of `level` instead, as block
 * mode's chord writes `# `. A list block's style goes with it (`leftTheirList`).
 */
function headingBlocks(view: EditorView, level: number): void {
  const ends = [view.state.selection.anchor, view.state.selection.head] as const
  const { state } = view
  const heading = state.schema.nodes['heading'] as NodeType
  const first = state.doc.resolve(state.selection.from).index(0)
  const last = state.doc.resolve(state.selection.to).index(0)
  const tr = state.tr
  const replaced: { block: PMNode; pos: number; from: number }[] = []
  state.doc.forEach((block, pos, index) => {
    const opening = block.child(0)
    if (index < first || index > last) return
    if (opening.type.name === 'paragraph' || opening.type === heading) {
      tr.setNodeMarkup(tr.mapping.map(pos + 1), heading, { level })
    } else if (['blockquote', 'bulletList', 'orderedList'].includes(opening.type.name)) {
      const text = convertBlockContent(
        serialize(blockDocJson(block)),
        `h${level}` as BlockTypeToken,
      )
      const content = Fragment.fromJSON(state.schema, parse(text).content)
      const from = tr.mapping.map(pos + 1)
      tr.replaceWith(from, from + block.content.size, content)
      replaced.push({ block, pos, from })
    }
  })
  if (!tr.docChanged) return
  // A block written anew holds the same text in other nodes: the selection's ends
  // in it stay on that text.
  const [anchor, head] = ends.map((end) => {
    const at = replaced.find(({ block, pos }) => end > pos && end < pos + block.nodeSize)
    if (at === undefined) return tr.mapping.map(end)
    const start = at.from - 1
    return (
      start + 1 + posAtText(tr.doc.nodeAt(start) as PMNode, textBefore(at.block, end - at.pos - 1))
    )
  }) as [number, number]
  tr.setSelection(TextSelection.between(tr.doc.resolve(anchor), tr.doc.resolve(head)))
  view.dispatch(tr.scrollIntoView())
}

/** What a key does, with the editor's own dispatch and view: never asked as a check. */
type KeyCommand = (
  state: EditorState,
  dispatch: (tr: Transaction) => void,
  view: EditorView,
) => boolean

/** Up from the page's first line: into its title. */
const toTitle: KeyCommand = (state, _dispatch, view) => {
  const { $head, empty } = state.selection
  if (!empty || $head.start() !== Selection.atStart(state.doc).from) return false
  return view.endOfTextblock('up') && focusTitleAbove(view.dom)
}

/**
 * Shift+Down (`dir` 1) or Shift+Up (-1) with the other end of the selection outside the table
 * this end is in or comes to: past the table, which prosemirror-tables would take cells of alone.
 */
function extendPastTable(dir: 1 | -1): KeyCommand {
  return ({ doc, selection: { $anchor, $head }, tr }, dispatch, view) => {
    // Everything is selected.
    if ($head.depth === 0) return false
    let table = tableAround($head, $anchor)
    if (table === null && view.endOfTextblock(dir === 1 ? 'down' : 'up')) {
      const side = dir === 1 ? $head.after() : $head.before()
      const next = Selection.findFrom(doc.resolve(side), dir, true)
      table = next && tableAround(next.$head, $anchor)
    }
    if (table === null) return false
    let past: Selection | null = null
    let edge = 0
    // Tables in a row have no line between them to stop at.
    while (table !== null) {
      edge = dir === 1 ? table.end : table.start
      past = Selection.findFrom(doc.resolve(edge), dir, true)
      table = past && tableAround(past.$head, $anchor)
    }
    const { $head: $to } = past ?? Selection.near(doc.resolve(edge), -dir)
    const selection = overTable(doc, $anchor, $to)
    if (selection) dispatch(tr.setSelection(selection).scrollIntoView())
    return true
  }
}

/**
 * The selection from `$anchor` to `$head`, one of which may be in a table. prosemirror-tables
 * narrows one that ends at the start of a textblock to a single cell or line, so its later end
 * steps back to the text before; all cells where only a table is left, null where nothing is.
 */
function overTable(doc: PMNode, $anchor: ResolvedPos, $head: ResolvedPos): Selection | null {
  if (tableAround($anchor, $head) === null && tableAround($head, $anchor) === null) {
    return TextSelection.create(doc, $anchor.pos, $head.pos)
  }
  const $from = $anchor.min($head)
  let $to = $anchor.max($head)
  const down = $from === $anchor
  while ($to.parentOffset === 0) {
    const before = Selection.findFrom(doc.resolve($to.before()), -1, true)
    if (before === null || before.head <= $from.pos) return null
    $to = before.$head
  }
  const $cell = cellAround($from)
  if ($cell && tableAround($from, $to) === null) {
    const start = $cell.start(-1)
    const { map } = TableMap.get($cell.node(-1))
    const top = start + (map.at(0) as number)
    const bottom = start + (map.at(-1) as number)
    return CellSelection.create(doc, down ? top : bottom, down ? bottom : top)
  }
  return TextSelection.create(doc, (down ? $from : $to).pos, (down ? $to : $from).pos)
}

/** The attribute on the box around page mode's text: where Escape leaves the focus. */
export const SURFACE = 'data-page-mode-surface'

/** Escape: leave the text, which saves it, for the box around it. */
const leaveText: KeyCommand = (_state, _dispatch, view) => {
  view.dom.closest<HTMLElement>(`[${SURFACE}]`)?.focus({ preventScroll: true })
  return true
}

/** Deletes a selection that goes from a line into a table. */
const deleteOverTable: KeyCommand = (state, dispatch) => {
  const { $from, $to } = state.selection
  if (tableAround($to, $from) === null) return false
  dispatch(deleteSelected(state).scrollIntoView())
  return true
}

/** `command` on Backspace and the keys that delete back a word or a line: at a block's start they do what it does. */
export function onBackspaces<T>(command: T): Record<string, T> {
  const keys = [
    'Backspace',
    'Shift-Backspace',
    'Mod-Backspace',
    ...(isMac() ? ['Alt-Backspace'] : []),
  ]
  return Object.fromEntries(keys.map((key) => [key, command]))
}

/** `command` on Delete and the keys that delete ahead a word or a line: at a block's end they do what it does. */
export function onDeletes<T>(command: T): Record<string, T> {
  const keys = ['Delete', 'Mod-Delete', ...(isMac() ? ['Alt-Delete'] : [])]
  return Object.fromEntries(keys.map((key) => [key, command]))
}

export interface PageKeysOptions {
  /** Follows a page link or block ref, as a click on it does: Alt+Enter at one calls it. */
  onNavigate: (linkId: string) => void
  /**
   * Whether block `id` holds a date, a priority, a property, a tag, a file or a link to it from
   * another page; `withKind` counts a checkbox and a list style too.
   */
  carries?: ((id: string, withKind: boolean) => boolean) | undefined
}

export const PageKeys = Extension.create<PageKeysOptions>({
  name: 'pageKeys',
  // Ahead of the base keymap and the list, table and code-block keys.
  priority: 1000,
  addKeyboardShortcuts() {
    const picking = () => pickerHasChoice(this.editor)
    const run =
      (
        command: KeyCommand,
        when: (state: EditorState) => boolean = () => true,
        busy: (state: EditorState, view: EditorView) => boolean = pickerOpen,
      ) =>
      () => {
        const { state, view } = this.editor
        if (busy(state, view) || !when(state)) return false
        return command(state, view.dispatch, view)
      }
    const tabIndents = ({ selection: { $from, $to } }: EditorState) =>
      !insideListOrTable($from) &&
      !($from.parent.type.spec.code === true && $from.sameParent($to)) &&
      isTabIndentEnabled()
    return {
      Enter: run(
        (state, dispatch, view) =>
          (inEmptyNestedBlock(state) ? outdentBlocks : splitPageBlock)(state, dispatch, view),
        undefined,
        picking,
      ),
      ...onBackspaces(run((...at) => deleteOverTable(...at) || deleteBack(...at))),
      ...onDeletes(run((...at) => deleteOverTable(...at) || joinForward(...at))),
      ArrowDown: run(leavePageEnd),
      Tab: run(indentBlocks, tabIndents, picking),
      'Shift-Tab': run(outdentBlocks, tabIndents, picking),
      ArrowUp: run(toTitle),
      'Shift-ArrowDown': run(extendPastTable(1)),
      'Shift-ArrowUp': run(extendPastTable(-1)),
      Escape: run(leaveText),
    }
  },
  addProseMirrorPlugins() {
    const { editor, options } = this
    return [
      new Plugin({
        key: pageKeysKey,
        carries: options.carries,
        props: {
          handleDOMEvents: {
            keydown: (view, event) => {
              // Before the keymaps read the caret.
              // oxlint-disable-next-line typescript/no-deprecated -- Safari's IME-confirm Enter and Android soft keyboards are marked only by keyCode 229
              if (!event.isComposing && event.keyCode !== 229) readDomSelection(view)
              // True skips ProseMirror's handling, keymaps included, and keeps the key's default:
              // a key on a chip is the chip's, but Escape leaves the text from there too.
              return !view.hasFocus() && event.key !== 'Escape'
            },
          },
          // A letter over a selected divider or image goes on a line under it.
          handleTextInput(view, _from, _to, text) {
            const under = underSelected(view.state)
            if (under === null) return false
            view.dispatch(under.insertText(text))
            return true
          },
          // The rebindable shortcuts, which still indent where Tab is left to move focus.
          handleKeyDown(view, event) {
            if (pickerOpen(view.state)) return false
            // Block mode's chord for Turn into: the slash picker on `/turn`, in the caret's block.
            if (matchesShortcutBinding(event, 'turnIntoBlock')) {
              openSlashPicker(editor, 'turn')
              return true
            }
            const type = turnIntoChord(event)
            if (type !== null) {
              if (type.startsWith('h')) headingBlocks(view, Number(type.slice(1)))
              else dispatchBlockCommand('TURN_INTO_BLOCK', { type })
              return true
            }
            const link = matchesShortcutBinding(event, 'followLink')
              ? linkAtCaret(view.state)
              : null
            if (link !== null) {
              options.onNavigate(link)
              return true
            }
            let command: Command | null = null
            if (matchesShortcutBinding(event, 'indentBlock')) command = indentBlocks
            else if (matchesShortcutBinding(event, 'dedentBlock')) command = outdentBlocks
            if (command === null) return false
            return command(view.state, view.dispatch, view)
          },
        },
      }),
    ]
  },
})
