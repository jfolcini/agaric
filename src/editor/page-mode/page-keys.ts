/**
 * Page mode's keys. Enter in a block's own paragraph or heading splits
 * the block; Backspace at its start joins it to the block before, and
 * Delete at its end joins the next one's, both past the blocks a collapsed
 * block hides, which they leave alone. Tab and Shift+Tab move a block and the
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
 * make each block the selection touches that heading (`headingBlocks`).
 */

import { Extension } from '@tiptap/core'
import {
  joinBackward as baseJoinBackward,
  joinTextblockBackward,
  joinTextblockForward,
} from '@tiptap/pm/commands'
import { Fragment, type Node as PMNode, type NodeType, type ResolvedPos } from '@tiptap/pm/model'
import {
  type Command,
  EditorState,
  Plugin,
  Selection,
  TextSelection,
  type Transaction,
} from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

import { atTagPickerPluginKey, hashTagPickerPluginKey } from '@/editor/extensions/at-tag-picker'
import { blockLinkPickerPluginKey } from '@/editor/extensions/block-link-picker'
import { blockRefPickerPluginKey } from '@/editor/extensions/block-ref-picker'
import { emojiPickerPluginKey } from '@/editor/extensions/emoji-picker'
import { propertyPickerPluginKey } from '@/editor/extensions/property-picker'
import { queryPickerPluginKey } from '@/editor/extensions/query-picker'
import { openSlashPicker, slashCommandPluginKey } from '@/editor/extensions/slash-command'
import { fenceToCode } from '@/editor/fence-to-code'
import { parse, serialize } from '@/editor/markdown-serializer'
import {
  hiddenBlocks,
  isCollapsed,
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
import { blockIdOf } from '@/editor/token-ids'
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
import { headingChordLevel, matchesShortcutBinding } from '@/lib/keyboard-config'
import { notify } from '@/lib/notify'
import { focusTitleAbove } from '@/lib/page-title-focus'
import { computeSelectionRoots, type TreeItem } from '@/lib/tree-utils'

const pickerKeys = [
  atTagPickerPluginKey,
  hashTagPickerPluginKey,
  blockLinkPickerPluginKey,
  blockRefPickerPluginKey,
  slashCommandPluginKey,
  propertyPickerPluginKey,
  queryPickerPluginKey,
  emojiPickerPluginKey,
]

/** Whether a picker is open in `state`: its Enter, Tab and Escape are its own. */
export function pickerOpen(state: EditorState): boolean {
  return pickerKeys.some(
    (key) => (key.getState(state) as { active?: boolean } | undefined)?.active === true,
  )
}

/** Whether `$pos` sits in one of its block's own textblocks, not one inside a list or table. */
export function inOwnTextblock($pos: ResolvedPos): boolean {
  return $pos.depth === 2 && $pos.parent.isTextblock
}

/** Enter: split the block at the cursor; past a heading's end the new block is a paragraph. A typed fence becomes code. */
export const splitPageBlock: Command = (state, dispatch) => {
  if (inOwnTextblock(state.selection.$from) && fenceToCode(state, dispatch)) return true
  const tr = state.tr.deleteSelection()
  const { $from } = tr.selection
  if (!inOwnTextblock($from) || $from.parent.type.spec.code === true) return false
  const atEnd = $from.parentOffset === $from.parent.content.size
  const paragraph = state.schema.nodes['paragraph'] as NodeType
  const typesAfter = [
    { type: $from.node(1).type, attrs: { blockId: null, depth: depthOf($from.node(1)) } },
    atEnd ? { type: paragraph } : null,
  ]
  dispatch?.(tr.split($from.pos, 2, typesAfter).scrollIntoView())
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
 * Backspace at the start of a block: join it to the block before, its own
 * paragraph's or heading's text to the text there, and a list or quote it
 * opens with whole, as ProseMirror's join does. After the blocks a collapsed
 * block hides, it joins that block, as block mode's merge does, and they stay
 * under it, unseen and unchanged. The block crosses them as a copy, since
 * ProseMirror has no move step, so an undo after a peer's edit to its text
 * loses that edit; moving the hidden blocks instead would put the loss on them.
 */
export const joinBackward: Command = (state, dispatch, view) => {
  const { $from, empty } = state.selection
  const index = $from.index(0)
  if (!empty || index === 0 || $from.pos !== firstTokenPos($from.node(1), $from.before(1))) {
    return false
  }
  const join = inOwnTextblock($from) ? joinTextblockBackward : baseJoinBackward
  const above = shownAbove(state, index)
  if (above === index - 1) return join(state, dispatch, view)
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
    dispatch &&
      ((joined) => {
        for (const step of joined.steps) tr.step(step)
        tr.setSelection(TextSelection.create(tr.doc, joined.selection.from))
        dispatch(tr.scrollIntoView())
      }),
  )
}

/**
 * Delete at the end of a block's last textblock: join the next block's text to
 * it; a collapsed block's, the next block shown, not the first it hides, as
 * Backspace at that block's start does.
 */
const joinForward: Command = (state, dispatch, view) => {
  const { $from, empty } = state.selection
  if (!empty || !inOwnTextblock($from)) return false
  const atEnd = $from.parentOffset === $from.parent.content.size
  if (!atEnd || $from.index(1) !== $from.node(1).childCount - 1) return false
  const index = $from.index(0)
  const hides = isCollapsed(state, blockIdOf($from.node(1)) as string)
  const next = hides ? subtreeEnd(state.doc, index) : index + 1
  if (next === index + 1) return joinTextblockForward(state, dispatch, view)
  if (next < state.doc.childCount) {
    const at = startOf(state.doc, next)
    const selection = TextSelection.create(state.doc, firstTokenPos(state.doc.child(next), at))
    joinBackward(state.apply(state.tr.setSelection(selection)), dispatch, view)
  }
  return true
}

/**
 * A heading chord: each block the selection touches whose text opens with a
 * paragraph or a heading opens with a heading of `level` instead, as block
 * mode's chord writes `# `. A list block's style goes with it (`leftTheirList`).
 */
function headingBlocks(view: EditorView, level: number): void {
  const { state } = view
  const heading = state.schema.nodes['heading'] as NodeType
  const first = state.doc.resolve(state.selection.from).index(0)
  const last = state.doc.resolve(state.selection.to).index(0)
  const tr = state.tr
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
      tr.setSelection(TextSelection.near(tr.doc.resolve(from + content.size), -1))
    }
  })
  if (tr.docChanged) view.dispatch(tr.scrollIntoView())
}

/** Up from the page's first line: into its title. */
function toTitle(state: EditorState, view: EditorView): boolean {
  const { $head, empty } = state.selection
  if (!empty || $head.start() !== Selection.atStart(state.doc).from) return false
  return view.endOfTextblock('up') && focusTitleAbove(view.dom)
}

/** The attribute on the box around page mode's text: where Escape leaves the focus. */
export const SURFACE = 'data-page-mode-surface'

/** Escape: leave the text, which saves it, for the box around it. */
function leaveText(view: EditorView): boolean {
  view.dom.closest<HTMLElement>(`[${SURFACE}]`)?.focus({ preventScroll: true })
  return true
}

export interface PageKeysOptions {
  /** Follows a page link or block ref, as a click on it does: Alt+Enter at one calls it. */
  onNavigate: (linkId: string) => void
}

export const PageKeys = Extension.create<PageKeysOptions>({
  name: 'pageKeys',
  // Ahead of the base keymap and the list, table and code-block keys.
  priority: 1000,
  addKeyboardShortcuts() {
    const run =
      (command: Command, when: (state: EditorState) => boolean = () => true) =>
      () => {
        const { state, view } = this.editor
        if (pickerOpen(state) || !when(state)) return false
        return command(state, view.dispatch, view)
      }
    const tabIndents = ({ selection: { $from, $to } }: EditorState) =>
      !insideListOrTable($from) &&
      !($from.parent.type.spec.code === true && $from.sameParent($to)) &&
      isTabIndentEnabled()
    return {
      Enter: run(splitPageBlock),
      Backspace: run(joinBackward),
      Delete: run(joinForward),
      Tab: run(indentBlocks, tabIndents),
      'Shift-Tab': run(outdentBlocks, tabIndents),
      ArrowUp: run((state, _dispatch, view) => toTitle(state, view as EditorView)),
      Escape: run((_state, _dispatch, view) => leaveText(view as EditorView)),
    }
  },
  addProseMirrorPlugins() {
    const { editor, options } = this
    return [
      new Plugin({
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
          // The rebindable shortcuts, which still indent where Tab is left to move focus.
          handleKeyDown(view, event) {
            if (pickerOpen(view.state)) return false
            // Block mode's chord for Turn into: the slash picker on `/turn`, in the caret's block.
            if (matchesShortcutBinding(event, 'turnIntoBlock')) {
              openSlashPicker(editor, 'turn')
              return true
            }
            const level = headingChordLevel(event)
            if (level !== null) {
              headingBlocks(view, level)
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
